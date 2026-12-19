import { ADDON_JS, ADDON_VERSION } from "./addon-script.ts";
import { studio, studioReady } from "./films.ts";
import { standalone } from "./standalone.ts";
import {
  BASE_COOKIE_NAME,
  buildAuthCookieHeader,
  buildClearAuthCookieHeader,
  buildH3CookieHeader,
  CARD_COOKIE_NAME,
  constantTimeEqual,
  isRequestAuthorized,
  readDecodedCookieValue,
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
  isH3JobId,
  isMediaType,
  mediaContentType,
  normalizeH3BaseUrl,
  uploadH3Asset,
  validateUserH3BaseUrl,
} from "./h3-client.ts";
import { reserveJob, upstreamJobId } from "./job-routing.ts";
import { uploadMultipartToH3 } from "./multipart-upload.ts";
import { proxyRpHubRequest } from "./proxy.ts";
import {
  cleanCharacterName,
  deleteJobFromR2,
  isJobDeletedFromR2,
  isJobPersistedInR2,
  listR2Library,
  persistH3JobToR2,
  r2CtxKey,
  r2MetaKey,
  readArchive,
  runPool,
  sanitizeJobInput,
  serveR2Media,
} from "./r2-store.ts";
import type { Env, H3CreateJobPayload, H3JobId, H3UpstreamJob, StoredJobInput, StoredJobMeta } from "./types.ts";

function json(value: unknown, status = 200, cookies?: string | string[]): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  for (const item of Array.isArray(cookies) ? cookies : cookies ? [cookies] : []) {
    if (item) headers.append("Set-Cookie", item);
  }
  return Response.json(value, { status, headers });
}

function errorResponse(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function redact(value: string, env: Env, extraSecret?: string): string {
  for (const secret of [env.H3_CARD_CODE?.trim(), env.ACCESS_TOKEN?.trim(), extraSecret?.trim()]) {
    if (secret) {
      const uri = encodeURIComponent(secret);
      const form = new URLSearchParams({ secret }).toString().slice(7);
      const lowerHex = (text: string) => text.replace(/%[A-F0-9]{2}/g, (hex) => hex.toLowerCase());
      for (const encoded of new Set([secret, uri, form, lowerHex(uri), lowerHex(form)])) {
        value = value.replaceAll(encoded, "[已隐藏]");
      }
    }
  }
  return value;
}

function h3Json(value: unknown, env: Env, extraSecret?: string, status = 200, cookies?: string | string[]): Response {
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  for (const item of Array.isArray(cookies) ? cookies : cookies ? [cookies] : []) {
    if (item) headers.append("Set-Cookie", item);
  }
  return new Response(JSON.stringify(value, (_key, item) => (
    typeof item === "string" ? redact(item, env, extraSecret) : item
  )), { status, headers });
}

async function readJsonObject(request: Request, maxBytes = 256 * 1024): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    if (!request.body) throw new Error();
    const body = await collectBlob(readChunks(request.body), maxBytes, () =>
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

async function externalImage(rawUrl: string, siteOrigin = ""): Promise<{ file: Blob; filename: string }> {
  const maxBytes = H3_UPLOAD_MAX_BYTES.image;
  const tooLarge = () => new H3ApiError(413, "file_too_large", "参考图片最大为 20 MB");
  const unavailable = () => new H3ApiError(502, "image_fetch_failed", "无法读取外部图片");
  const signal = AbortSignal.timeout(20_000);
  let url = assertSafeExternalImageUrl(rawUrl);
  for (let hop = 0; hop <= 4; hop++) {
    if (siteOrigin && (url.origin === siteOrigin || url.hostname.toLowerCase().replace(/\.$/, "") === new URL(siteOrigin).hostname.toLowerCase().replace(/\.$/, ""))) {
      throw new H3ApiError(400, "unsafe_host", "站内参考图请直接上传");
    }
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

async function upload(request: Request, baseUrl: string, cardCode: string, siteOrigin = "") {
  const contentType = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  if (contentType === "application/json") {
    const body = await readJsonObject(request);
    if (body.kind !== "image" || typeof body.imageUrl !== "string") {
      throw new H3ApiError(400, "invalid_upload", "请提供 HTTPS 图片链接和 image 类型");
    }
    return uploadH3Asset(baseUrl, cardCode, { ...await externalImage(body.imageUrl, siteOrigin), kind: "image" });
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
    workflow_id: meta.workflowId || "",
    prompt: meta.prompt,
    width: meta.width,
    height: meta.height,
    seconds: meta.seconds,
    sampler_steps: meta.samplerSteps ?? null,
    interpolate: typeof meta.interpolate === "boolean" ? meta.interpolate : null,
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

function jobDetails(job: H3UpstreamJob, persisted: boolean, characterName = "", input: StoredJobInput | null = null): object {
  const mediaUrl = `/__h3/media/${job.id}`;
  return {
    job,
    storage: persisted ? "r2" : "upstream",
    persisted,
    characterName,
    ...(input ? { input } : {}),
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
  id: string,
): Promise<object> {
  const bucket = env.H3_MEDIA;
  if (bucket) {
    const meta = await readArchive(bucket, id);
    if (meta) return jobDetails(jobFromMeta(meta), true, meta.characterName ?? "", meta.input ?? null);
  }
  if (!baseUrl || !cardCode) throw new H3ApiError(503, "card_not_configured", "H3 服务尚未配置");
  const source = await upstreamJobId(bucket, baseUrl, cardCode, id);
  const job = await getH3Job(baseUrl, cardCode, source);
  if (String(source) !== id) job.id = id;
  if (bucket && job.status === "done" && job.has_video) {
    ctx.waitUntil(persistH3JobToR2(env, baseUrl, cardCode, job, "", null, source).catch(() => undefined));
  }
  return jobDetails(job, false);
}

async function deleteJob(bucket: R2Bucket | undefined, base: string, card: string, id: H3JobId): Promise<void> {
  const meta = (await bucket?.head(r2MetaKey(id)))?.customMetadata;
  const deleted = meta?.deleted === "1";
  const route = deleted ? meta : (await bucket?.head(r2CtxKey(id)))?.customMetadata ?? {};
  if (deleted && !route.source) return;
  let source: H3JobId | undefined;
  if (base && card) {
    try {
      source = await upstreamJobId(bucket, base, card, id, route);
    } catch (error) {
      // An archived copy can still be removed without touching another provider's live job.
      if (!(bucket && error instanceof H3ApiError && error.status === 409 && (deleted || await isJobPersistedInR2(bucket, id)))) throw error;
    }
  } else if (!bucket) {
    throw new H3ApiError(503, "card_not_configured", "H3 服务尚未配置");
  }
  if (bucket && !deleted) await deleteJobFromR2(bucket, id, route);
  if (source === undefined) return;
  try {
    await deleteH3Job(base, card, source);
  } catch (error) {
    if (!(bucket && error instanceof H3ApiError && error.code === "h3_auth_failed")) throw error;
  }
}

async function readMedia(
  request: Request,
  baseUrl: string,
  cardCode: string,
  id: string,
  kind: "video" | "poster",
  download: boolean,
  env: Env,
): Promise<Response> {
  const stored = env.H3_MEDIA && await serveR2Media(request, env.H3_MEDIA, id, kind, download);
  if (stored) return stored;
  if (!cardCode) throw new H3ApiError(503, "card_not_configured", "H3 服务尚未配置");
  const method = request.method === "HEAD" ? "HEAD" : "GET";
  const source = await upstreamJobId(env.H3_MEDIA, baseUrl, cardCode, id);
  const response = await fetchH3Media(baseUrl, cardCode, source, kind, download,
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
  const allowedHeaders: Record<string, RegExp> = {
    "Content-Range": /^bytes (?:\d+-\d+|\*)\/(?:\d+|\*)$/i,
    "Accept-Ranges": /^(?:bytes|none)$/i,
    "ETag": /^(?:W\/)?"[!#-~]*"$/,
    "Last-Modified": /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/,
  };
  for (const [name, format] of Object.entries(allowedHeaders)) {
    const value = response.headers.get(name);
    if (value && format.test(value) && redact(value, env, cardCode) === value && !/(?:\/\/|%2f%2f|[?&].*=)/i.test(value)) {
      headers.set(name, value);
    }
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
  let activeSecret = "";
  try {
    if (path !== "/__h3" && !path.startsWith("/__h3/")) {
      return await proxyRpHubRequest(request, env, ADDON_VERSION);
    }
    if (method === "GET" && path === "/__h3/studio") return standalone();
    if (method === "GET" && path === "/__h3/addon.js") {
      return new Response(ADDON_JS, {
        headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-cache" },
      });
    }
    const accessToken = env.ACCESS_TOKEN?.trim() ?? "";
    const envCard = env.H3_CARD_CODE?.trim() ?? "";
    const cookieHeader = request.headers.get("Cookie");
    const cookieCard = readDecodedCookieValue(cookieHeader, CARD_COOKIE_NAME);
    const rawCookieBase = readDecodedCookieValue(cookieHeader, BASE_COOKIE_NAME);
    let cookieBase = "";
    if (rawCookieBase) {
      try { cookieBase = validateUserH3BaseUrl(rawCookieBase, url.origin); } catch { cookieBase = ""; }
    }
    activeSecret = cookieCard || envCard;
    const secure = url.protocol === "https:";
    const resolveDefaultBase = () => {
      const raw = (env.H3_BASE_URL ?? "").trim();
      return raw ? normalizeH3BaseUrl(raw) : "";
    };

    if (method !== "GET" && method !== "HEAD") {
      const origin = request.headers.get("Origin");
      const fetchSite = request.headers.get("Sec-Fetch-Site")?.toLowerCase() ?? "";
      if (fetchSite === "cross-site" || (origin !== null && origin !== url.origin && fetchSite !== "same-origin")) {
        return errorResponse(403, "invalid_origin", "请从当前站点操作");
      }
    }
    if (method === "GET" && path === "/__h3/api/status") {
      const authed = await isRequestAuthorized(request, env);
      let serverBase = "";
      try { serverBase = resolveDefaultBase(); } catch { serverBase = ""; }
      const activeBase = cookieBase || serverBase;
      const hasCustomBase = Boolean(cookieBase && cookieBase !== serverBase);
      const statusCard = hasCustomBase ? cookieCard : (cookieCard || envCard);
      const statusSource = cookieCard ? "local" : (!hasCustomBase && serverBase && envCard) ? "server" : "none";
      return json({
        authRequired: Boolean(accessToken),
        authenticated: authed,
        cardConfigured: Boolean(activeBase && statusCard),
        cardSource: statusSource,
        baseUrl: authed ? activeBase : "",
        defaultBaseUrl: authed ? serverBase : "",
        serverCardConfigured: Boolean(serverBase && envCard),
        r2Enabled: Boolean(env.H3_MEDIA),
        addonVersion: ADDON_VERSION,
        ...(authed && studioReady(env) ? {studioReady:true} : {}),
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
    if (path.startsWith("/__h3/api/studio/runner/")) return await studio(request, env);
    if (!await isRequestAuthorized(request, env)) return errorResponse(401, "unauthorized", "请先输入访问口令");

    if (method === "POST" && path === "/__h3/api/chat-proxy") {
      if (!accessToken) {
        return errorResponse(403, "proxy_auth_required", "使用服务端分镜转发需先配置站点访问口令");
      }
      const body = await readJsonObject(request, 4 * 1024 * 1024);
      const rawEndpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
      const rawKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
      if (!rawEndpoint) throw new H3ApiError(400, "invalid_endpoint", "请填写有效的 HTTPS 分镜接口地址");
      if (rawKey && (rawKey.length > 512 || /[\r\n\0]/.test(rawKey))) {
        throw new H3ApiError(400, "invalid_api_key", "分镜 API 密钥格式无效");
      }
      if (!body.payload || typeof body.payload !== "object" || Array.isArray(body.payload)) {
        throw new H3ApiError(400, "invalid_payload", "分镜请求体必须是 JSON 对象");
      }
      let targetUrl: URL;
      try {
        targetUrl = assertSafeExternalImageUrl(rawEndpoint);
        if (targetUrl.hash) throw new Error();
      } catch {
        throw new H3ApiError(400, "invalid_endpoint", "分镜接口地址需为有效的公网 HTTPS 地址");
      }
      if (targetUrl.origin === url.origin) {
        throw new H3ApiError(400, "invalid_endpoint", "不能将当前站点地址作为分镜转发目标");
      }
      const headers = new Headers({ "Content-Type": "application/json" });
      if (rawKey) headers.set("Authorization", `Bearer ${rawKey}`);
      const upstream = await fetch(targetUrl.href, {
        method: "POST",
        headers,
        body: JSON.stringify(body.payload),
        redirect: "manual",
        signal: AbortSignal.timeout(150_000),
      }).catch(() => {
        throw new H3ApiError(502, "proxy_fetch_failed", "无法连接到目标分镜接口");
      });
      if ([301, 302, 303, 307, 308].includes(upstream.status)) {
        await upstream.body?.cancel().catch(() => undefined);
        return errorResponse(502, "proxy_redirect_blocked", "分镜转发不支持跨站重定向，请填写最终接口地址");
      }
      const contentType = upstream.headers.get("Content-Type") || "application/json; charset=utf-8";
      const isJson = /^[^;]+[+/]json\b/i.test(contentType);
      if (!upstream.ok && upstream.body && (isJson || /^text\/(?!event-stream\b)/i.test(contentType))) {
        const errBlob = await collectBlob(readChunks(upstream.body), 256 * 1024, () =>
          new H3ApiError(502, "proxy_error_too_large", "上游错误响应过大")).catch(() => null);
        const detail = errBlob ? await errBlob.text() : "";
        let text = "";
        if (isJson && detail) {
          try {
            text = JSON.stringify(JSON.parse(detail), (_k, v) => (
              typeof v === "string" ? redact(v, env, rawKey || activeSecret) : v
            ));
          } catch {
            text = redact(detail, env, rawKey || activeSecret);
          }
        } else {
          text = redact(detail, env, rawKey || activeSecret);
        }
        return new Response(text, {
          status: upstream.status,
          headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
        });
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
      });
    }

    const defaultBaseUrl = resolveDefaultBase();
    if ((path === "/__h3/api/config" || path === "/__h3/api/card") && (method === "POST" || method === "DELETE")) {
      const body = method === "DELETE" ? { clear: true } : await readJsonObject(request);
      const clearAll = method === "DELETE" || body.clear === true ||
        (body.cardCode === "" && (body.baseUrl === undefined || body.baseUrl === ""));
      if (clearAll) {
        return json({
          ok: true,
          cardConfigured: Boolean(defaultBaseUrl && envCard),
          cardSource: (defaultBaseUrl && envCard) ? "server" : "none",
          baseUrl: defaultBaseUrl,
          defaultBaseUrl,
          serverCardConfigured: Boolean(defaultBaseUrl && envCard),
        }, 200, [
          buildH3CookieHeader(CARD_COOKIE_NAME, "", secure),
          buildH3CookieHeader(BASE_COOKIE_NAME, "", secure),
        ]);
      }
      if (body.cardCode !== undefined && typeof body.cardCode !== "string") {
        return errorResponse(400, "invalid_card", "卡密格式无效");
      }
      if (body.baseUrl !== undefined && typeof body.baseUrl !== "string") {
        return errorResponse(400, "invalid_base_url", "接口地址格式无效");
      }
      const nextCard = typeof body.cardCode === "string" ? body.cardCode.trim() : "";
      if (nextCard && (nextCard.length > 512 || /[\r\n\0]/.test(nextCard))) {
        return errorResponse(400, "invalid_card", "卡密格式无效");
      }
      const validatedBase = typeof body.baseUrl === "string" ? validateUserH3BaseUrl(body.baseUrl, url.origin) : cookieBase;
      const effectiveBase = validatedBase || defaultBaseUrl;
      if (!effectiveBase) {
        return errorResponse(400, "invalid_base_url", "请填写 H3 接口地址");
      }
      const isCustomBase = effectiveBase !== defaultBaseUrl;
      // 严禁把服务端环境变量 H3_CARD_CODE 发往用户自定义域名。
      const effectiveCard = isCustomBase ? (nextCard || cookieCard) : (nextCard || cookieCard || envCard);
      if (!effectiveCard) {
        return errorResponse(400, "invalid_card", isCustomBase ? "使用自定义 H3 接口地址时请填写对应的 H3 卡密" : "请填写 H3 卡密");
      }
      activeSecret = effectiveCard;
      let verified;
      try {
        verified = await fetchH3Presets(effectiveBase, effectiveCard, true, true);
      } catch (error) {
        if (error instanceof H3ApiError && error.code === "h3_auth_failed") {
          return errorResponse(400, "invalid_card", "H3 卡密无效或已过期，请核对后重试");
        }
        throw error;
      }
      const cookies: string[] = [];
      if (nextCard) cookies.push(buildH3CookieHeader(CARD_COOKIE_NAME, nextCard, secure));
      cookies.push(buildH3CookieHeader(BASE_COOKIE_NAME, validatedBase && validatedBase !== defaultBaseUrl ? validatedBase : "", secure));
      return h3Json({
        ok: true,
        cardConfigured: true,
        cardSource: (nextCard || cookieCard) ? "local" : "server",
        baseUrl: effectiveBase,
        defaultBaseUrl,
        serverCardConfigured: Boolean(envCard),
        presets: verified.presets,
        source: verified.source,
      }, env, effectiveCard, 200, cookies);
    }

    const baseUrl = cookieBase || defaultBaseUrl;
    const hasCustomBase = baseUrl !== defaultBaseUrl;
    const runtimeCard = hasCustomBase ? cookieCard : (cookieCard || envCard);
    activeSecret = runtimeCard;
    if (path.startsWith("/__h3/api/studio/")) return await studio(request, env, baseUrl, runtimeCard);
    const requireCard = () => {
      if (!runtimeCard) throw new H3ApiError(503, "card_not_configured", "H3 服务尚未配置");
      return runtimeCard;
    };
    const bucket = env.H3_MEDIA;
    if (method === "GET" && path === "/__h3/api/library") {
      if (!bucket) return h3Json({ r2Enabled: false, items: [], nextCursor: null, hasMore: false, totalCount: 0, totalVideoBytes: 0, totalsTruncated: false, characters: [] }, env, activeSecret);
      const rawLimit = Number(url.searchParams.get("limit") || 20);
      const character = url.searchParams.get("character") || "";
      const q = url.searchParams.get("q") || "";
      const page = await listR2Library(bucket, {
        limit: Number.isSafeInteger(rawLimit) && rawLimit > 0 ? rawLimit : 20,
        cursor: url.searchParams.get("cursor"),
        character,
        q,
        redact: (value) => redact(value, env, activeSecret),
      });
      return h3Json({ r2Enabled: true, ...page }, env, activeSecret);
    }
    if (method === "GET" && path === "/__h3/api/presets") {
      const fresh = url.searchParams.get("fresh") === "1";
      return h3Json(await fetchH3Presets(baseUrl, requireCard(), fresh), env, activeSecret);
    }
    if (method === "POST" && path === "/__h3/api/uploads") {
      return h3Json(await upload(request, baseUrl, requireCard(), url.origin), env, activeSecret);
    }
    if (method === "POST" && path === "/__h3/api/jobs") {
      const body = await readJsonObject(request);
      const key = body.idempotencyKey;
      if (key !== undefined && (typeof key !== "string" || (key && !/^[\x21-\x7E]{1,255}$/.test(key)))) {
        throw new H3ApiError(400, "invalid_idempotency_key", "任务防重复标识无效");
      }
      const characterName = cleanCharacterName(body.characterName);
      const payload = buildJobPayload(body);
      const requestKey = key || crypto.randomUUID();
      const created = await createH3Job(baseUrl, requireCard(), payload, requestKey);
      const storedInput = sanitizeJobInput(body, payload);
      if (bucket) {
        try {
          created.job.id = await reserveJob(bucket, baseUrl, runtimeCard, created.job.id, requestKey, characterName, storedInput);
        } catch (error) {
          if (error instanceof H3ApiError) throw error;
          throw new H3ApiError(503, "job_route_failed", "H3 已接单，但未能登记任务 " + created.job.id + "。请保留本页和原参数重试。");
        }
      }
      return h3Json({ ...created, characterName, ...(storedInput ? { input: storedInput } : {}) }, env, activeSecret);
    }

    if (method === "POST" && path === "/__h3/api/jobs/batch-delete") {
      const body = await readJsonObject(request);
      if (!Array.isArray(body.ids) || !body.ids.length || !body.ids.every(isH3JobId)) {
        return errorResponse(400, "invalid_ids", "请选择有效的任务");
      }
      if (body.ids.length > 12) return errorResponse(400, "invalid_ids", "每次最多删除 12 条任务");
      const ids = body.ids.filter((id, i, all) => all.findIndex((other) => String(other) === String(id)) === i);
      const results = await runPool(ids, 4, async (id) => {
        try {
          await deleteJob(bucket, baseUrl, runtimeCard, id);
          return { id };
        } catch (error) {
          return { id, error: error instanceof H3ApiError ? error.message : "删除失败，请稍后重试" };
        }
      });
      return h3Json(
        {
          ok: true,
          deleted: results.filter((item) => !item.error).map((item) => item.id),
          failed: results.filter((item) => item.error),
        },
        env,
        activeSecret,
      );
    }

    const jobPath = /^\/__h3\/api\/jobs\/([^/]+)(?:\/(cancel|persist))?$/.exec(path);
    if (jobPath && isH3JobId(jobPath[1])) {
      const id = jobPath[1];
      const action = jobPath[2];
      if (method === "GET" && !action) {
        return h3Json(await readJob(env, ctx, baseUrl, runtimeCard, id), env, activeSecret);
      }
      if (method === "POST" && action === "cancel") {
        if (bucket && await isJobDeletedFromR2(bucket, id)) return errorResponse(404, "job_deleted", "任务已删除");
        const source = await upstreamJobId(bucket, baseUrl, requireCard(), id);
        const job = await cancelH3Job(baseUrl, runtimeCard, source);
        if (String(source) !== id) job.id = id;
        return h3Json({ job }, env, activeSecret);
      }
      if (method === "POST" && action === "persist") {
        if (!bucket) return errorResponse(400, "r2_disabled", "未绑定 R2 存储桶");
        const archived = await readArchive(bucket, id);
        if (archived) return h3Json(jobDetails(jobFromMeta(archived), true, archived.characterName ?? "", archived.input ?? null), env, activeSecret);
        const source = await upstreamJobId(bucket, baseUrl, requireCard(), id);
        const job = await getH3Job(baseUrl, runtimeCard, source);
        if (String(source) !== id) job.id = id;
        if (job.status !== "done" || !job.has_video) {
          return errorResponse(400, "job_not_ready", "任务尚未生成可保存的成片");
        }
        const body = await readJsonObject(request).catch(() => ({} as Record<string, unknown>));
        const charName = cleanCharacterName(body.characterName);
        const meta = await persistH3JobToR2(env, baseUrl, runtimeCard, job, charName, body.input ?? null, source);
        return h3Json(jobDetails({
          ...job,
          workflow_id: meta?.workflowId || job.workflow_id,
          sampler_steps: meta?.samplerSteps ?? job.sampler_steps,
          interpolate: typeof meta?.interpolate === "boolean" ? meta.interpolate : job.interpolate,
          has_poster: meta?.hasPoster ?? false,
        }, true, meta?.characterName ?? charName, meta?.input ?? null), env, activeSecret);
      }
      if (method === "DELETE" && !action) {
        await deleteJob(bucket, baseUrl, runtimeCard, id);
        return json({ deleted: true });
      }
    }

    const mediaPath = /^\/__h3\/media\/([^/]+)$/.exec(path);
    if (mediaPath && isH3JobId(mediaPath[1]) && (method === "GET" || method === "HEAD")) {
      const kind = url.searchParams.get("kind") ?? "video";
      if (kind !== "video" && kind !== "poster") return errorResponse(400, "invalid_media_kind", "媒体类型无效");
      return await readMedia(request, baseUrl, runtimeCard, mediaPath[1], kind, url.searchParams.get("download") === "1", env);
    }
    return errorResponse(404, "not_found", "接口不存在");
  } catch (error) {
    if (error instanceof H3ApiError && error.status >= 400 && error.status <= 599) {
      return errorResponse(error.status, redact(error.code, env, activeSecret), redact(error.message, env, activeSecret));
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
