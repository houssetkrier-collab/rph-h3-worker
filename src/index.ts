import { ADDON_JS, ADDON_VERSION } from "./addon-script.ts";
import {
  buildAuthCookieHeader,
  buildClearAuthCookieHeader,
  constantTimeEqual,
  isRequestAuthorized,
  signAuthSessionToken,
} from "./auth.ts";
import { collectBlob, readChunks } from "./body.ts";
import {
  assertSafeExternalImageUrl,
  cancelH3Job,
  createH3Job,
  deleteH3Job,
  fetchH3Media,
  fetchH3Presets,
  getH3Job,
  H3ApiError,
  H3_UPLOAD_MAX_BYTES,
  isMediaType,
  mediaContentType,
  uploadH3Asset,
} from "./h3-client.ts";
import { uploadMultipartToH3 } from "./multipart-upload.ts";
import { proxyRpHubRequest } from "./proxy.ts";
import {
  deleteJobFromR2,
  isJobDeletedFromR2,
  isJobPersistedInR2,
  listR2Library,
  persistH3JobToR2,
  readJobMetaFromR2,
  serveR2Media,
} from "./r2-store.ts";
import type { Env, H3CreateJobPayload, H3UpstreamJob, StoredJobMeta } from "./types.ts";

function json(value: unknown, status = 200, cookie?: string): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json(value, { status, headers });
}

function errorResponse(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function redact(value: string, env: Env): string {
  for (const secret of [env.H3_CARD_CODE?.trim(), env.ACCESS_TOKEN?.trim()]) {
    if (secret) {
      const uri = encodeURIComponent(secret);
      const form = new URLSearchParams({ secret }).toString().slice(7);
      const lowerHex = (value: string) => value.replace(/%[A-F0-9]{2}/g, (hex) => hex.toLowerCase());
      for (const encoded of new Set([secret, uri, form, lowerHex(uri), lowerHex(form)])) {
        value = value.replaceAll(encoded, "[已隐藏]");
      }
    }
  }
  return value;
}

function h3Json(value: unknown, env: Env): Response {
  return new Response(JSON.stringify(value, (_key, item) => (
    typeof item === "string" ? redact(item, env) : item
  )), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    if (!request.body) throw new Error();
    const body = await collectBlob(readChunks(request.body), 256 * 1024, () =>
      new H3ApiError(413, "request_too_large", "JSON 请求超出大小限制"));
    value = JSON.parse(await body.text());
  } catch (error) {
    if (error instanceof H3ApiError) throw error;
    throw new H3ApiError(400, "invalid_json", "请求需要有效的 JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new H3ApiError(400, "invalid_json", "请求需要 JSON 对象");
  }
  return value as Record<string, unknown>;
}

function buildJobPayload(body: Record<string, unknown>): H3CreateJobPayload {
  const payload: H3CreateJobPayload = {};
  const invalid = (field: string) => new H3ApiError(400, "invalid_job", `任务参数 ${field} 无效`);

  for (const field of ["preset", "workflow_id", "prompt", "video"] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== "string") throw invalid(field);
    payload[field] = value.trim();
  }
  if (!payload.preset && !payload.workflow_id) throw invalid("preset / workflow_id");

  for (const field of ["width", "height", "seconds", "sampler_steps"] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 ||
        (field !== "seconds" && !Number.isSafeInteger(value))) throw invalid(field);
    payload[field] = value;
  }
  for (const field of ["images", "ref_videos", "ref_audios"] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && item.trim())) {
      throw invalid(field);
    }
    payload[field] = value.map((item: string) => item.trim());
  }
  if (body.interpolate !== undefined) {
    if (typeof body.interpolate !== "boolean") throw invalid("interpolate");
    payload.interpolate = body.interpolate;
  }
  return payload;
}

async function externalImage(rawUrl: string): Promise<{ file: Blob; filename: string }> {
  const maxBytes = H3_UPLOAD_MAX_BYTES.image;
  const tooLarge = () => new H3ApiError(413, "file_too_large", "参考图片最大为 20 MB");
  const unavailable = () => new H3ApiError(502, "image_fetch_failed", "无法读取外部图片");
  const signal = AbortSignal.timeout(20_000);
  let url = assertSafeExternalImageUrl(rawUrl);
  for (let hop = 0; hop <= 4; hop++) {
    const response = await fetch(url, { redirect: "manual", signal }).catch(() => { throw unavailable(); });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("Location");
      if (!location || hop === 4) throw unavailable();
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, url);
      } catch {
        throw unavailable();
      }
      url = assertSafeExternalImageUrl(nextUrl.href);
      continue;
    }

    const type = (response.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
    if (!response.ok || !response.body || !type.startsWith("image/")) {
      await response.body?.cancel();
      if (response.ok && !type.startsWith("image/")) {
        throw new H3ApiError(415, "invalid_image", "链接需要直接指向图片");
      }
      throw unavailable();
    }
    if (Number(response.headers.get("Content-Length")) > maxBytes) {
      await response.body.cancel();
      throw tooLarge();
    }
    let file: Blob;
    try {
      file = await collectBlob(readChunks(response.body), maxBytes, tooLarge, type);
    } catch (error) {
      if (error instanceof H3ApiError) throw error;
      throw unavailable();
    }
    const extension = type === "image/jpeg" ? "jpg" : type.slice(6).split("+")[0].replace(/[^a-z0-9]/g, "");
    return { file, filename: `reference.${extension || "img"}` };
  }
  throw unavailable();
}

async function upload(request: Request, baseUrl: string, cardCode: string) {
  const contentType = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  if (contentType === "application/json") {
    const body = await readJsonObject(request);
    if (body.kind !== "image" || typeof body.imageUrl !== "string") {
      throw new H3ApiError(400, "invalid_upload", "请提供 HTTPS 图片链接和 image 类型");
    }
    return uploadH3Asset(baseUrl, cardCode, { ...await externalImage(body.imageUrl), kind: "image" });
  }
  if (contentType === "multipart/form-data") {
    return uploadMultipartToH3(request, baseUrl, cardCode);
  }
  throw new H3ApiError(415, "unsupported_content_type", "请使用 multipart/form-data 或 application/json");
}

function jobFromMeta(meta: StoredJobMeta): H3UpstreamJob {
  return {
    id: meta.h3JobId,
    status: "done",
    preset: meta.preset,
    workflow_id: "",
    prompt: meta.prompt,
    width: meta.width,
    height: meta.height,
    seconds: meta.seconds,
    sampler_steps: null,
    interpolate: null,
    progress: "",
    error: "",
    has_video: true,
    has_poster: meta.hasPoster,
    created_at: meta.createdAt,
    started_at: "",
    finished_at: "",
    client_request_id: "",
  };
}

function jobDetails(job: H3UpstreamJob, persisted: boolean): object {
  const mediaUrl = `/__h3/media/${job.id}`;
  return {
    job,
    storage: persisted ? "r2" : "upstream",
    persisted,
    videoUrl: job.has_video ? `${mediaUrl}?kind=video` : null,
    downloadUrl: job.has_video ? `${mediaUrl}?kind=video&download=1` : null,
    posterUrl: job.has_poster ? `${mediaUrl}?kind=poster` : null,
  };
}

async function readJob(
  env: Env,
  ctx: ExecutionContext,
  baseUrl: string,
  cardCode: string,
  id: number,
): Promise<object> {
  let job: H3UpstreamJob;
  const bucket = env.H3_MEDIA;
  if (bucket && await isJobDeletedFromR2(bucket, id)) {
    throw new H3ApiError(404, "job_deleted", "任务已删除");
  }
  try {
    if (!cardCode) throw new H3ApiError(503, "card_not_configured", "H3 服务尚未配置");
    job = await getH3Job(baseUrl, cardCode, id);
  } catch (error) {
    if (bucket && (!cardCode || (error instanceof H3ApiError && error.status === 404))) {
      const meta = await readJobMetaFromR2(bucket, id);
      if (meta && await isJobPersistedInR2(bucket, id)) return jobDetails(jobFromMeta(meta), true);
    }
    throw error;
  }
  let persisted = false;
  if (bucket && job.status === "done" && job.has_video) {
    persisted = await isJobPersistedInR2(bucket, id);
    if (!persisted) ctx.waitUntil(persistH3JobToR2(env, baseUrl, cardCode, job).catch(() => undefined));
  }
  return jobDetails(job, persisted);
}

async function readMedia(
  request: Request,
  baseUrl: string,
  cardCode: string,
  id: number,
  kind: "video" | "poster",
  download: boolean,
  env: Env,
): Promise<Response> {
  const stored = env.H3_MEDIA && await serveR2Media(request, env.H3_MEDIA, id, kind, download);
  if (stored) return stored;
  if (!cardCode) throw new H3ApiError(503, "card_not_configured", "H3 服务尚未配置");
  const method = request.method === "HEAD" ? "HEAD" : "GET";
  const response = await fetchH3Media(baseUrl, cardCode, id, kind, download,
    method === "GET" ? request.headers.get("Range") : null, method, request.headers.get("If-Range"));
  const rawType = response.headers.get("Content-Type");
  if (response.status !== 416 && (![200, 206].includes(response.status) || !isMediaType(kind, rawType))) {
    await response.body?.cancel();
    throw new H3ApiError(502, "invalid_media", "H3 返回的媒体格式无效");
  }
  const contentType = mediaContentType(kind, rawType);
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
  });
  for (const name of ["Content-Range", "Accept-Ranges", "ETag", "Last-Modified"]) {
    const value = response.headers.get(name);
    if (value && redact(value, env) === value) headers.set(name, value);
  }
  if (response.status !== 416 && !response.headers.has("Content-Encoding")) {
    const length = response.headers.get("Content-Length");
    if (length && /^\d+$/.test(length)) headers.set("Content-Length", length);
  }
  if (download) {
    const extension = kind === "video" ? "mp4" : contentType.split("/")[1].replace(/^jpeg$/, "jpg");
    headers.set("Content-Disposition", `attachment; filename="rph-h3-${id}.${extension}"`);
  }
  const omitBody = method === "HEAD" || response.status === 416;
  if (omitBody) await response.body?.cancel();
  return new Response(omitBody ? null : response.body, { status: response.status, headers });
}

export async function handleRequest(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  try {
    if (path !== "/__h3" && !path.startsWith("/__h3/")) {
      return await proxyRpHubRequest(request, env, ADDON_VERSION);
    }
    if (method === "GET" && path === "/__h3/addon.js") {
      return new Response(ADDON_JS, {
        headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-cache" },
      });
    }
    const accessToken = env.ACCESS_TOKEN?.trim() ?? "";
    const cardCode = env.H3_CARD_CODE?.trim() ?? "";
    const secure = url.protocol === "https:";
    if (method !== "GET" && method !== "HEAD") {
      const origin = request.headers.get("Origin");
      if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
        return errorResponse(403, "invalid_origin", "请从当前站点操作");
      }
    }
    if (method === "GET" && path === "/__h3/api/status") {
      return json({
        authRequired: Boolean(accessToken),
        authenticated: await isRequestAuthorized(request, env),
        cardConfigured: Boolean(cardCode),
        r2Enabled: Boolean(env.H3_MEDIA),
        addonVersion: ADDON_VERSION,
      });
    }
    if (method === "POST" && path === "/__h3/api/auth") {
      if (!accessToken) return json({ authenticated: true });
      const { passphrase } = await readJsonObject(request);
      if (typeof passphrase !== "string" || !await constantTimeEqual(passphrase.trim(), accessToken)) {
        return errorResponse(401, "invalid_passphrase", "口令不正确");
      }
      const token = await signAuthSessionToken(accessToken);
      return json({ authenticated: true }, 200, buildAuthCookieHeader(token, secure));
    }
    if (method === "POST" && path === "/__h3/api/logout") {
      return json({ authenticated: !accessToken }, 200, buildClearAuthCookieHeader(secure));
    }
    if (!await isRequestAuthorized(request, env)) return errorResponse(401, "unauthorized", "请先输入访问口令");

    const baseUrl = env.H3_BASE_URL ?? "";
    const requireCard = () => {
      if (!cardCode) throw new H3ApiError(503, "card_not_configured", "H3 服务尚未配置");
      return cardCode;
    };
    const bucket = env.H3_MEDIA;
    if (method === "GET" && path === "/__h3/api/library") {
      return h3Json({ r2Enabled: Boolean(bucket), items: bucket ? await listR2Library(bucket) : [] }, env);
    }
    if (method === "GET" && path === "/__h3/api/presets") {
      return h3Json(await fetchH3Presets(baseUrl, requireCard()), env);
    }
    if (method === "POST" && path === "/__h3/api/uploads") {
      return h3Json(await upload(request, baseUrl, requireCard()), env);
    }
    if (method === "POST" && path === "/__h3/api/jobs") {
      const body = await readJsonObject(request);
      const key = body.idempotencyKey;
      if (key !== undefined && (typeof key !== "string" || (key && !/^[\x21-\x7E]{1,255}$/.test(key)))) {
        throw new H3ApiError(400, "invalid_idempotency_key", "任务防重复标识无效");
      }
      return h3Json(await createH3Job(baseUrl, requireCard(), buildJobPayload(body), key || crypto.randomUUID()), env);
    }

    const jobPath = /^\/__h3\/api\/jobs\/([1-9]\d*)(?:\/(cancel|persist))?$/.exec(path);
    if (jobPath && Number.isSafeInteger(Number(jobPath[1]))) {
      const id = Number(jobPath[1]);
      const action = jobPath[2];
      if (method === "GET" && !action) {
        return h3Json(await readJob(env, ctx, baseUrl, cardCode, id), env);
      }
      if (method === "POST" && action === "cancel") {
        return h3Json({ job: await cancelH3Job(baseUrl, requireCard(), id) }, env);
      }
      if (method === "POST" && action === "persist") {
        if (!bucket) return errorResponse(400, "r2_disabled", "未绑定 R2 存储桶");
        if (await isJobDeletedFromR2(bucket, id)) return errorResponse(404, "job_deleted", "任务已删除");
        if (await isJobPersistedInR2(bucket, id)) {
          const meta = await readJobMetaFromR2(bucket, id);
          if (meta) return h3Json(jobDetails(jobFromMeta(meta), true), env);
        }
        const job = await getH3Job(baseUrl, requireCard(), id);
        if (job.status !== "done" || !job.has_video) {
          return errorResponse(400, "job_not_ready", "任务尚未生成可保存的成片");
        }
        const meta = await persistH3JobToR2(env, baseUrl, cardCode, job);
        return h3Json(jobDetails({ ...job, has_poster: meta?.hasPoster ?? false }, true), env);
      }
      if (method === "DELETE" && !action) {
        if (cardCode) await deleteH3Job(baseUrl, cardCode, id);
        else if (!bucket) requireCard();
        if (bucket) await deleteJobFromR2(bucket, id);
        return json({ deleted: true });
      }
    }

    const mediaPath = /^\/__h3\/media\/([1-9]\d*)$/.exec(path);
    if (mediaPath && Number.isSafeInteger(Number(mediaPath[1])) && (method === "GET" || method === "HEAD")) {
      const kind = url.searchParams.get("kind") ?? "video";
      if (kind !== "video" && kind !== "poster") return errorResponse(400, "invalid_media_kind", "媒体类型无效");
      return await readMedia(request, baseUrl, cardCode, Number(mediaPath[1]), kind, url.searchParams.get("download") === "1", env);
    }
    return errorResponse(404, "not_found", "接口不存在");
  } catch (error) {
    if (error instanceof H3ApiError && error.status >= 400 && error.status <= 599) {
      return errorResponse(error.status, redact(error.code, env), redact(error.message, env));
    }
    return errorResponse(502, "request_failed", "请求失败，请稍后重试");
  }
}

export default {
  async fetch(request, env, ctx) {
    const response = await handleRequest(request, env, ctx);
    if (request.method === "HEAD" && response.body) {
      await response.body.cancel();
      return new Response(null, response);
    }
    return response;
  },
} satisfies ExportedHandler<Env>;
