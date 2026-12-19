import { collectBlob, readChunks } from "./body.ts";
import type { H3CreateJobPayload, H3JobId, H3PresetFamily, H3PresetInfo, H3UpstreamJob } from "./types.ts";

export function isH3JobId(value: unknown): value is H3JobId {
  return typeof value === "number" ? Number.isSafeInteger(value) && value > 0
    : typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

export function isMediaType(kind: "video" | "poster", raw?: string | null): boolean {
  const type = raw?.split(";")[0].trim().toLowerCase() ?? "";
  return !type || type === "application/octet-stream" ||
    (kind === "poster" ? /^image\/(?:avif|gif|jpeg|png|webp)$/.test(type) :
      /^video\/(?:mp4|webm|quicktime|ogg)$/.test(type));
}

export function mediaContentType(kind: "video" | "poster", raw?: string | null): string {
  const type = raw?.split(";")[0].trim().toLowerCase() ?? "";
  if (kind === "poster") return /^image\/(?:avif|gif|jpeg|png|webp)$/.test(type) ? type : "image/webp";
  return /^video\/(?:mp4|webm|quicktime|ogg)$/.test(type) ? type : "video/mp4";
}

export const H3_UPLOAD_MAX_BYTES = {
  image: 20 * 1024 * 1024,
  video: 64 * 1024 * 1024,
  audio: 40 * 1024 * 1024,
} as const;

export type H3UploadKind = keyof typeof H3_UPLOAD_MAX_BYTES;

export const H3_DEFAULT_PRESETS: H3PresetInfo[] = [
  {
    name: "standard_portrait",
    label: "15 秒竖屏（768×1344）",
    family: "recipe",
    inputKind: "text",
    maxImages: 7,
    maxRefVideos: 3,
    maxRefAudios: 3,
    defaultSeconds: 15,
    durations: [15],
    width: 768,
    height: 1344,
    available: true,
    description: "满血 768P 竖屏 15 秒，适合手机全屏观看，支持最多 7 张参考图。",
  },
  {
    name: "standard",
    label: "15 秒横屏（1344×768）",
    family: "recipe",
    inputKind: "text",
    maxImages: 7,
    maxRefVideos: 3,
    maxRefAudios: 3,
    defaultSeconds: 15,
    durations: [15],
    width: 1344,
    height: 768,
    available: true,
    description: "满血 768P 横屏 15 秒电影感画幅，支持最多 7 张参考图。",
  },
  {
    name: "plus_30_portrait",
    label: "30 秒竖屏（672×1184）",
    family: "recipe",
    inputKind: "text",
    maxImages: 9,
    maxRefVideos: 3,
    maxRefAudios: 3,
    defaultSeconds: 30,
    durations: [30],
    width: 672,
    height: 1184,
    available: true,
    description: "30 秒竖屏多镜头完整短片，支持最多 9 张参考图。",
  },
  {
    name: "plus_30",
    label: "30 秒横屏（1184×672）",
    family: "recipe",
    inputKind: "text",
    maxImages: 9,
    maxRefVideos: 3,
    maxRefAudios: 3,
    defaultSeconds: 30,
    durations: [30],
    width: 1184,
    height: 672,
    available: true,
    description: "30 秒横屏多镜头完整短片，支持最多 9 张参考图。",
  },
];

const PREFERRED_PRESET_META: Record<string, { order: number; label: string; description: string }> = {
  standard_portrait: {
    order: 0,
    label: "15 秒竖屏（768×1344）",
    description: "满血 768P 竖屏 15 秒，适合手机全屏观看。",
  },
  easy_15_portrait: {
    order: 0,
    label: "15 秒竖屏（768×1344）",
    description: "满血 768P 竖屏 15 秒，适合手机全屏观看。",
  },
  standard: {
    order: 1,
    label: "15 秒横屏（1344×768）",
    description: "满血 768P 横屏 15 秒电影画幅。",
  },
  easy_15: {
    order: 1,
    label: "15 秒横屏（1344×768）",
    description: "满血 768P 横屏 15 秒电影画幅。",
  },
  plus_30_portrait: {
    order: 2,
    label: "30 秒竖屏（672×1184）",
    description: "30 秒竖屏多镜头短片。",
  },
  dmad_30_portrait: {
    order: 2,
    label: "30 秒竖屏（672×1184）",
    description: "30 秒竖屏多镜头短片。",
  },
  plus_30: {
    order: 3,
    label: "30 秒横屏（1184×672）",
    description: "30 秒横屏多镜头短片。",
  },
  dmad_30: {
    order: 3,
    label: "30 秒横屏（1184×672）",
    description: "30 秒横屏多镜头短片。",
  },
};

export class H3ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "H3ApiError";
    this.status = status;
    this.code = code;
  }
}

export function normalizeH3BaseUrl(raw?: string): string {
  const text = (raw ?? "").trim();
  if (!text) throw new H3ApiError(503, "invalid_h3_config", "请先配置 H3 接口地址");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new H3ApiError(503, "invalid_h3_config", "H3 服务地址配置无效");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new H3ApiError(503, "invalid_h3_config", "H3 服务地址配置无效");
  }
  return url.origin + url.pathname.replace(/\/+$/, "").replace(/\/(?:api\/v1|v1)$/i, "");
}

export function validateUserH3BaseUrl(raw?: string, siteOrigin = ""): string {
  const text = (raw ?? "").trim();
  if (!text) return "";
  let parsed: URL;
  try {
    parsed = assertSafeExternalImageUrl(text);
    if (parsed.search || parsed.hash) throw new Error();
  } catch {
    throw new H3ApiError(400, "invalid_base_url", "H3 接口地址需为有效的公网 HTTPS 域名");
  }
  if (siteOrigin && parsed.origin === siteOrigin) {
    throw new H3ApiError(400, "invalid_base_url", "不能将当前站点地址作为 H3 接口地址");
  }
  try {
    return normalizeH3BaseUrl(parsed.href);
  } catch {
    throw new H3ApiError(400, "invalid_base_url", "H3 接口地址需为有效的公网 HTTPS 域名");
  }
}

function apiUrl(baseUrl: string, path: string): string {
  return `${normalizeH3BaseUrl(baseUrl)}/api/v1${path.startsWith("/") ? path : `/${path}`}`;
}

function authHeaders(cardCode: string, extra?: Record<string, string>): HeadersInit {
  return {
    Authorization: `Bearer ${cardCode}`,
    ...extra,
  };
}

async function upstreamError(response: Response): Promise<H3ApiError> {
  await response.body?.cancel().catch(() => undefined);
  // A rejected card is an upstream failure, so the addon keeps its unlock state.
  if (response.status === 401 || response.status === 403) {
    return new H3ApiError(502, "h3_auth_failed", "H3 服务鉴权失败，请联系管理员");
  }
  const status = response.status >= 400 ? response.status : 502;
  return new H3ApiError(status, "h3_upstream_error", "H3 接口请求失败（HTTP " + response.status + "）");
}

async function readJsonOrThrow<T>(response: Response): Promise<T> {
  if (!response.ok) throw await upstreamError(response);
  if (!response.body) throw new H3ApiError(502, "h3_invalid_response", "H3 返回了空响应");
  const data = await collectBlob(readChunks(response.body), 1024 * 1024, () =>
    new H3ApiError(502, "h3_invalid_response", "H3 响应超出大小限制"));
  return JSON.parse(await data.text()) as T;
}

function normalizeFamily(value: unknown): H3PresetFamily | null {
  if (
    value === "direct" ||
    value === "recipe" ||
    value === "upscale" ||
    value === "motion" ||
    value === "template"
  ) {
    return value;
  }
  return null;
}

export function normalizeH3Presets(rawList: Array<Record<string, unknown>>): H3PresetInfo[] {
  const items: H3PresetInfo[] = [];

  for (const raw of rawList) {
    if (!raw || typeof raw !== "object") continue;
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    const family = normalizeFamily(raw.family);
    if (!name || !family) continue;

    const preferred = Object.hasOwn(PREFERRED_PRESET_META, name) ? PREFERRED_PRESET_META[name] : undefined;
    const fallback = H3_DEFAULT_PRESETS.find((item) => item.name === name);
    const durations = Array.isArray(raw.durations)
      ? raw.durations.filter((d): d is number => typeof d === "number" && Number.isFinite(d))
      : fallback?.durations ?? [];

    items.push({
      name,
      label:
        preferred?.label ||
        (typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : name),
      family,
      inputKind: raw.input_kind === "video" || family === "upscale" ? "video" : "text",
      maxImages: typeof raw.max_images === "number" ? raw.max_images : fallback?.maxImages ?? 0,
      maxRefVideos:
        typeof raw.max_ref_videos === "number" ? raw.max_ref_videos : fallback?.maxRefVideos ?? 0,
      maxRefAudios:
        typeof raw.max_ref_audios === "number" ? raw.max_ref_audios : fallback?.maxRefAudios ?? 0,
      defaultSeconds:
        typeof raw.default_seconds === "number"
          ? raw.default_seconds
          : fallback?.defaultSeconds ?? durations[0] ?? 15,
      durations,
      width: typeof raw.width === "number" ? raw.width : typeof raw.canvas_width === "number" ? raw.canvas_width : fallback?.width,
      height: typeof raw.height === "number" ? raw.height : typeof raw.canvas_height === "number" ? raw.canvas_height : fallback?.height,
      available: typeof raw.available === "boolean" ? raw.available : true,
      description: preferred?.description ?? fallback?.description ?? `${name}（${family}）`,
    });
  }

  // Deduplicate preferred alias pairs (standard/easy_15, plus_30/dmad_30) and sort preferred first
  const seenSlots = new Set<number>();
  const preferredList: Array<{ order: number; item: H3PresetInfo }> = [];
  const otherList: H3PresetInfo[] = [];
  const extraList: H3PresetInfo[] = [];

  for (const item of items) {
    if (item.family === "motion" || item.family === "upscale") {
      if (item.available) extraList.push(item);
      continue;
    }
    const meta = Object.hasOwn(PREFERRED_PRESET_META, item.name) ? PREFERRED_PRESET_META[item.name] : undefined;
    if (meta) {
      const current = preferredList.find((entry) => entry.order === meta.order);
      if (current && item.available && (!current.item.available || item.name === H3_DEFAULT_PRESETS[meta.order].name)) {
        current.item = item;
      } else if (!seenSlots.has(meta.order)) {
        seenSlots.add(meta.order);
        preferredList.push({ order: meta.order, item });
      }
    } else if (item.available) {
      otherList.push(item);
    }
  }

  preferredList.sort((a, b) => a.order - b.order);
  return [
    ...preferredList.map((entry) => entry.item),
    ...otherList.filter((item) => item.inputKind !== "video"),
    ...otherList.filter((item) => item.inputKind === "video"),
    ...extraList,
  ];
}

const PRESET_CACHE_MS = 60_000;
const presetCache = new Map<string, { until: number; value: { presets: H3PresetInfo[]; source: "live" | "fallback" } }>();

async function presetCacheKey(baseUrl: string, cardCode: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(cardCode));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${baseUrl}:${hex}`;
}

export async function fetchH3Presets(
  baseUrl: string,
  cardCode: string,
  bypassCache = false,
  strict = false,
): Promise<{ presets: H3PresetInfo[]; source: "live" | "fallback" }> {
  const normalizedBase = normalizeH3BaseUrl(baseUrl);
  const key = await presetCacheKey(normalizedBase, cardCode);
  if (!bypassCache && !strict) {
    const hit = presetCache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
  }
  const response = await fetch(apiUrl(normalizedBase, "/presets"), {
    headers: authHeaders(cardCode),
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  const data = await readJsonOrThrow<{ presets?: Array<Record<string, unknown>> }>(response);
  if (strict && (!data || typeof data !== "object" || !Array.isArray(data.presets))) {
    throw new H3ApiError(400, "invalid_base_url", "该地址未返回有效的 H3 预设列表，请核对接口地址");
  }
  const rawList = Array.isArray(data?.presets) ? data.presets : [];
  const presets = normalizeH3Presets(rawList);
  if (strict && !presets.some((item) => item.available && item.inputKind === "text")) {
    throw new H3ApiError(400, "no_available_presets", "接口未返回可用的视频生成预设，请检查 H3 地址、卡密权限或服务状态。");
  }
  const result: { presets: H3PresetInfo[]; source: "live" | "fallback" } = rawList.length === 0
    ? { presets: H3_DEFAULT_PRESETS, source: "fallback" }
    : { presets, source: "live" };
  for (const [k, entry] of presetCache) {
    if (entry.until <= Date.now()) presetCache.delete(k);
  }
  if (presetCache.size >= 8) {
    const oldest = presetCache.keys().next().value;
    if (oldest) presetCache.delete(oldest);
  }
  presetCache.set(key, { until: Date.now() + PRESET_CACHE_MS, value: result });
  return result;
}

export async function uploadH3Asset(
  baseUrl: string,
  cardCode: string,
  input: {
    file: Blob;
    filename: string;
    kind: H3UploadKind;
  },
): Promise<{ ref: string; name: string; size: number; seconds: number | null }> {
  const maxBytes = H3_UPLOAD_MAX_BYTES[input.kind];
  if (input.file.size === 0) {
    throw new H3ApiError(400, "empty_upload", "上传文件为空");
  }
  if (input.file.size > maxBytes) {
    throw new H3ApiError(413, "file_too_large", `文件体积超出限制（最大 ${Math.round(maxBytes / 1024 / 1024)}MB）`);
  }

  const mime = input.file.type || "application/octet-stream";

  // 1. Try H3 three-step presigned direct upload
  try {
    const presignRes = await fetch(apiUrl(baseUrl, "/uploads/presign"), {
      method: "POST",
      headers: authHeaders(cardCode, { "Content-Type": "application/json" }),
      redirect: "manual",
      body: JSON.stringify({
        name: input.filename,
        size: input.file.size,
        mime,
        kind: input.kind,
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (presignRes.ok) {
      const presign = await readJsonOrThrow<{
        url?: string;
        urls?: string[];
        key?: string;
        contentType?: string;
      }>(presignRes);
      const putUrls = (Array.isArray(presign.urls) && presign.urls.length > 0 ? presign.urls : [presign.url]).slice(0, 5).filter(
        (u): u is string => typeof u === "string" && u.length > 0,
      );
      if (presign.key && putUrls.length > 0) {
        let putOk = false;
        const putContentType = presign.contentType || mime;
        for (const targetUrl of putUrls) {
          try {
            const target = assertSafeExternalImageUrl(targetUrl);
            const putRes = await fetch(target, {
              method: "PUT",
              redirect: "manual",
              headers: { "Content-Type": putContentType },
              body: input.file,
              signal: AbortSignal.timeout(90_000),
            });
            await putRes.body?.cancel();
            if (putRes.ok) {
              putOk = true;
              break;
            }
          } catch {
            // Try next mirror URL
          }
        }
        if (putOk) {
          const commitRes = await fetch(apiUrl(baseUrl, "/uploads/commit"), {
            method: "POST",
            headers: authHeaders(cardCode, { "Content-Type": "application/json" }),
            redirect: "manual",
            body: JSON.stringify({
              key: presign.key,
              name: input.filename,
              kind: input.kind,
            }),
            signal: AbortSignal.timeout(20_000),
          });
          const committed = await readJsonOrThrow<{ item: H3UploadedAsset }>(commitRes);
          return uploadResult(committed.item, input.filename, () => input.file.size);
        }
      }
    } else {
      if ([400, 401, 403, 413, 415, 422, 429].includes(presignRes.status)) {
        throw await upstreamError(presignRes);
      }
      await presignRes.body?.cancel();
    }
  } catch (error) {
    if (error instanceof H3ApiError && (error.code === "h3_auth_failed" || error.status < 500)) {
      throw error;
    }
    // Fall through to multipart upload
  }

  // 2. Fallback to multipart upload
  const formData = new FormData();
  const blob = input.file;
  if (input.kind === "image") {
    formData.append("files", blob, input.filename);
  } else {
    formData.append("file", blob, input.filename);
  }
  return uploadH3Multipart(baseUrl, cardCode, input.kind, input.filename, () => blob.size, formData);
}

export async function uploadH3Multipart(
  baseUrl: string,
  cardCode: string,
  kind: H3UploadKind,
  filename: string,
  size: () => number,
  body: FormData | ReadableStream<Uint8Array>,
  boundary?: string,
): Promise<{ ref: string; name: string; size: number; seconds: number | null }> {
  const endpointPath = kind === "image" ? "/uploads" : "/uploads/" + kind;
  const response = await fetch(apiUrl(baseUrl, endpointPath), {
    method: "POST",
    headers: authHeaders(cardCode, boundary ? { "Content-Type": "multipart/form-data; boundary=" + boundary } : undefined),
    redirect: "manual",
    body,
    signal: AbortSignal.timeout(90_000),
  });

  const data = await readJsonOrThrow<{ item?: H3UploadedAsset; items?: H3UploadedAsset[] }>(response);
  return uploadResult(kind === "image" ? data.items?.[0] : data.item, filename, size);
}

interface H3UploadedAsset {
  ref: string;
  name?: string;
  size?: number;
  seconds?: number | null;
}

function uploadResult(item: H3UploadedAsset | undefined, filename: string, size: () => number) {
  if (typeof item?.ref !== "string" || !item.ref) {
    throw new H3ApiError(502, "upload_invalid", "上传成功但未返回素材 ref");
  }
  return {
    ref: item.ref,
    name: typeof item.name === "string" && item.name ? item.name : filename,
    size: typeof item.size === "number" && item.size >= 0 ? item.size : size(),
    seconds: typeof item.seconds === "number" && item.seconds >= 0 ? item.seconds : null,
  };
}

export function assertSafeExternalImageUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new H3ApiError(400, "invalid_url", "图片链接格式无效");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
    throw new H3ApiError(400, "unsafe_url", "仅支持抓取 HTTPS 图片链接");
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !host.includes(".") ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".onion") ||
    !host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /^(\d{1,3}\.){3}\d{1,3}$/.test(host) ||
    host.includes(":")
  ) {
    throw new H3ApiError(400, "unsafe_host", "不允许抓取本地或 IP 直连地址");
  }
  return parsed;
}

export async function createH3Job(
  baseUrl: string,
  cardCode: string,
  payload: H3CreateJobPayload,
  idempotencyKey: string,
): Promise<{ job: H3UpstreamJob; replayed: boolean }> {
  const response = await fetch(apiUrl(baseUrl, "/jobs"), {
    method: "POST",
    headers: authHeaders(cardCode, {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    }),
    redirect: "manual",
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });
  const data = await readJsonOrThrow<{ job: H3UpstreamJob; replayed: boolean }>(response);
  return { job: normalizeJob(data.job), replayed: data.replayed === true };
}

function normalizeJob(job: H3UpstreamJob, expectedId?: H3JobId): H3UpstreamJob {
  if (!job || !isH3JobId(job.id) ||
      (expectedId !== undefined && String(job.id) !== String(expectedId)) ||
      !["pending", "running", "done", "failed", "cancelled"].includes(job.status)) {
    throw new H3ApiError(502, "h3_invalid_job", "H3 返回的任务数据无效");
  }
  const string = (value: unknown) => typeof value === "string" ? value : "";
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  return {
    id: job.id,
    status: job.status,
    preset: string(job.preset),
    workflow_id: string(job.workflow_id),
    prompt: string(job.prompt),
    width: number(job.width),
    height: number(job.height),
    seconds: number(job.seconds),
    sampler_steps: number(job.sampler_steps),
    interpolate: typeof job.interpolate === "boolean" ? job.interpolate : null,
    progress: string(job.progress),
    error: string(job.error),
    has_video: job.has_video === true,
    has_poster: job.has_poster === true,
    created_at: string(job.created_at),
    started_at: string(job.started_at),
    finished_at: string(job.finished_at),
    client_request_id: string(job.client_request_id),
  };
}

export async function getH3Job(
  baseUrl: string,
  cardCode: string,
  h3JobId: H3JobId,
): Promise<H3UpstreamJob> {
  const response = await fetch(apiUrl(baseUrl, `/jobs/${h3JobId}`), {
    headers: authHeaders(cardCode),
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  const data = await readJsonOrThrow<{ job: H3UpstreamJob }>(response);
  return normalizeJob(data.job, h3JobId);
}

export async function cancelH3Job(
  baseUrl: string,
  cardCode: string,
  h3JobId: H3JobId,
): Promise<H3UpstreamJob> {
  const response = await fetch(apiUrl(baseUrl, `/jobs/${h3JobId}/cancel`), {
    method: "POST",
    headers: authHeaders(cardCode),
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  const data = await readJsonOrThrow<{ job: H3UpstreamJob }>(response);
  return normalizeJob(data.job, h3JobId);
}

export async function deleteH3Job(baseUrl: string, cardCode: string, h3JobId: H3JobId): Promise<void> {
  const response = await fetch(apiUrl(baseUrl, `/jobs/${h3JobId}`), {
    method: "DELETE",
    headers: authHeaders(cardCode),
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return;
  }
  if (!response.ok) {
    throw await upstreamError(response);
  }
  await response.body?.cancel();
}

export async function fetchH3Media(
  baseUrl: string,
  cardCode: string,
  h3JobId: H3JobId,
  kind: "video" | "poster",
  download = false,
  rangeHeader?: string | null,
  method: "GET" | "HEAD" = "GET",
  ifRange?: string | null,
): Promise<Response> {
  const suffix =
    kind === "video"
      ? `/jobs/${h3JobId}/video${download ? "?download=1" : ""}`
      : `/jobs/${h3JobId}/poster`;
  const rangeHeaders: Record<string, string> = {};
  if (rangeHeader) rangeHeaders.Range = rangeHeader;
  if (rangeHeader && ifRange) rangeHeaders["If-Range"] = ifRange;
  const h3Url = apiUrl(baseUrl, suffix);
  const requestH3 = (verb: string) => fetch(h3Url, {
    method: verb, headers: authHeaders(cardCode, rangeHeaders), redirect: "manual", signal: AbortSignal.timeout(30_000),
  });
  let response = await requestH3(method);

  if (method === "HEAD" && [404, 405, 501].includes(response.status)) {
    await response.body?.cancel();
    response = await requestH3("GET");
  }
  let currentUrl = h3Url;
  const signal = AbortSignal.timeout(120_000);
  for (let hop = 0; [301, 302, 303, 307, 308].includes(response.status); hop++) {
    const location = response.headers.get("Location");
    await response.body?.cancel();
    if (!location || hop === 4) throw new H3ApiError(502, "invalid_redirect", "H3 返回的成片地址无效");
    try {
      currentUrl = assertSafeExternalImageUrl(new URL(location, currentUrl).href).href;
    } catch {
      throw new H3ApiError(502, "invalid_redirect", "H3 返回的成片地址无效");
    }
    // Signed object URLs and their redirects never receive the H3 card code.
    const options = { headers: rangeHeaders, redirect: "manual", signal } as const;
    response = await fetch(currentUrl, { ...options, method });
    if (method === "HEAD" && [403, 404, 405, 501].includes(response.status)) {
      // Some object stores sign GET only.
      await response.body?.cancel();
      response = await fetch(currentUrl, { ...options, method: "GET" });
    }
  }

  if (!response.ok && response.status !== 416) {
    throw await upstreamError(response);
  }
  return response;
}
