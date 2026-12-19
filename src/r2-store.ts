import { fetchH3Media, H3ApiError, isH3JobId, isMediaType, mediaContentType } from "./h3-client.ts";
import type { Env, H3CreateJobPayload, H3JobId, H3UpstreamJob, LibraryPage, StoredJobImageMeta, StoredJobInput, StoredJobMeta } from "./types.ts";

export const MAX_VIDEO_BYTES = 256 * 1024 * 1024;
export const MAX_POSTER_BYTES = 16 * 1024 * 1024;
const MAX_META_BYTES = 65536;
const MULTIPART_CHUNK_BYTES = 6 * 1024 * 1024; // 6 MiB (>= R2 5 MiB min part size)
const textEncoder = new TextEncoder();

function serializeJobMeta(meta: StoredJobMeta): string {
  const full = String(meta.prompt || "").slice(0, 16000);
  meta.prompt = full;
  let json = JSON.stringify(meta);
  if (textEncoder.encode(json).byteLength <= MAX_META_BYTES) return json;
  let lo = 0;
  let hi = full.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    meta.prompt = full.slice(0, mid);
    if (textEncoder.encode(JSON.stringify(meta)).byteLength <= MAX_META_BYTES) lo = mid;
    else hi = mid - 1;
  }
  if (lo > 0 && full.charCodeAt(lo - 1) >= 0xD800 && full.charCodeAt(lo - 1) <= 0xDBFF) lo--;
  meta.prompt = full.slice(0, lo);
  json = JSON.stringify(meta);
  return json;
}

export function r2VideoKey(h3JobId: H3JobId): string {
  return `h3/jobs/${h3JobId}/video.mp4`;
}

export function r2PosterKey(h3JobId: H3JobId): string {
  return `h3/jobs/${h3JobId}/poster.webp`;
}

export function r2MetaKey(h3JobId: H3JobId): string {
  return `h3/jobs/${h3JobId}/meta.json`;
}

export function r2CtxKey(h3JobId: H3JobId): string {
  return `h3/jobs/${h3JobId}/ctx.json`;
}

export function cleanCharacterName(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().slice(0, 96) : "";
}

function sanitizeRefUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const text = raw.trim();
  if (!text || text.length > 1024) return "";
  if (text.startsWith("/image/api/")) return text;
  try {
    const parsed = new URL(text);
    return parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

export function sanitizeJobInput(
  raw: unknown,
  fallbackPayload?: H3CreateJobPayload | null,
): StoredJobInput | null {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const base = fallbackPayload && typeof fallbackPayload === "object" ? fallbackPayload : {};
  const pickStr = (value: unknown, max: number): string =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, max) : "";
  const pickInt = (value: unknown): number | null =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
  const pickPos = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
  const pickStrList = (value: unknown, maxItems: number, maxLen: number): string[] => Array.isArray(value)
    ? value.slice(0, maxItems).filter((item): item is string => typeof item === "string" && Boolean(item.trim())).map((item) => item.trim().slice(0, maxLen))
    : [];
  const pickLabelList = (value: unknown, limit: number, maxLen: number): string[] => Array.isArray(value)
    ? value.slice(0, limit).map((item) => (typeof item === "string" ? item.trim().slice(0, maxLen) : ""))
    : [];

  const input: StoredJobInput = {};
  const preset = pickStr(base.preset ?? source.preset, 256);
  const workflowId = pickStr(base.workflow_id ?? source.workflow_id, 256);
  const video = pickStr(base.video ?? source.video, 512);
  if (preset) input.preset = preset;
  if (workflowId) input.workflow_id = workflowId;
  if (video) input.video = video;

  const width = pickInt(base.width ?? source.width);
  const height = pickInt(base.height ?? source.height);
  const seconds = pickPos(base.seconds ?? source.seconds);
  const samplerSteps = pickInt(base.sampler_steps ?? source.sampler_steps);
  const interpolate = typeof base.interpolate === "boolean" ? base.interpolate
    : (typeof source.interpolate === "boolean" ? source.interpolate : null);
  if (width !== null) input.width = width;
  if (height !== null) input.height = height;
  if (seconds !== null) input.seconds = seconds;
  if (samplerSteps !== null) input.sampler_steps = samplerSteps;
  if (interpolate !== null) input.interpolate = interpolate;

  const images = pickStrList(base.images ?? source.images, 20, 512);
  if (images.length) {
    input.images = images;
    const imageRoles = pickLabelList(source.imageRoles, images.length, 128);
    if (imageRoles.some(Boolean)) input.imageRoles = imageRoles;
    if (Array.isArray(source.imageMeta)) {
      const imageMeta: StoredJobImageMeta[] = source.imageMeta.slice(0, images.length).map((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return {};
        const record = entry as Record<string, unknown>;
        const item: StoredJobImageMeta = {};
        const role = pickStr(record.role, 128);
        const label = pickStr(record.label, 128);
        const character = pickStr(record.character, 96);
        const key = pickStr(record.key, 256);
        const url = sanitizeRefUrl(record.url);
        if (role) item.role = role;
        if (label) item.label = label;
        if (character) item.character = character;
        if (key && key.startsWith("rp-images/characters/")) item.key = key;
        if (url) item.url = url;
        if (record.fromFrame === true) item.fromFrame = true;
        return item;
      });
      if (imageMeta.some((item) => Object.keys(item).length > 0)) input.imageMeta = imageMeta;
    }
  }

  const refVideos = pickStrList(base.ref_videos ?? source.ref_videos, 20, 512);
  if (refVideos.length) {
    input.ref_videos = refVideos;
    const names = pickLabelList(source.refVideoNames, refVideos.length, 128);
    if (names.some(Boolean)) input.refVideoNames = names;
  }

  const refAudios = pickStrList(base.ref_audios ?? source.ref_audios, 20, 512);
  if (refAudios.length) {
    input.ref_audios = refAudios;
    const names = pickLabelList(source.refAudioNames, refAudios.length, 128);
    if (names.some(Boolean)) input.refAudioNames = names;
  }

  if (!Object.keys(input).length) return null;
  if (textEncoder.encode(JSON.stringify(input)).byteLength > 12288 && input.imageMeta) {
    input.imageMeta = input.imageMeta.map(({ url: _u, ...rest }) => rest);
  }
  if (textEncoder.encode(JSON.stringify(input)).byteLength > 12288) {
    delete input.imageMeta;
  }
  return textEncoder.encode(JSON.stringify(input)).byteLength <= 12288 ? input : null;
}

export interface ParsedByteRange {
  start: number;
  end: number;
  length: number;
}

/**
 * Parse a single HTTP Range header (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`).
 * Returns:
 * - `null` if no Range header was sent
 * - `"invalid"` if the header is malformed or unsatisfiable (caller should return 416)
 * - `{ start, end, length }` for a valid inclusive byte range
 */
export function parseSingleByteRange(
  rangeHeader: string | null,
  totalSize: number,
): ParsedByteRange | "invalid" | null {
  if (rangeHeader === null) return null;
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) return "invalid";

  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) return "invalid";
  const spec = trimmed.slice(6).trim();
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return "invalid";

  const [, startRaw, endRaw] = match;
  if (!startRaw && !endRaw) return "invalid";

  let start: number;
  let end: number;

  if (!startRaw && endRaw) {
    // Suffix range: bytes=-500
    const suffixLength = Number(endRaw);
    if (suffixLength <= 0) return "invalid";
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number(startRaw);
    end = endRaw ? Number(endRaw) : totalSize - 1;
    if (start >= totalSize) {
      return "invalid";
    }
    if (end >= totalSize) end = totalSize - 1;
    if (end < start) return "invalid";
  }

  return { start, end, length: end - start + 1 };
}

async function putStreamToR2Multipart(
  bucket: R2Bucket,
  key: string,
  stream: ReadableStream<Uint8Array>,
  contentType: string,
  maxBytes: number,
): Promise<void> {
  const reader = stream.getReader();
  let upload: R2MultipartUpload | undefined;
  const uploadedParts: R2UploadedPart[] = [];
  const part = new Uint8Array(MULTIPART_CHUNK_BYTES);
  let pendingSize = 0;
  let totalBytes = 0;
  let partNumber = 1;

  const flushPart = async () => {
    if (pendingSize === 0) return;
    upload ??= await bucket.createMultipartUpload(key, { httpMetadata: { contentType } });
    const uploaded = await upload.uploadPart(partNumber++, part.subarray(0, pendingSize));
    pendingSize = 0;
    uploadedParts.push(uploaded);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        throw new H3ApiError(413, "media_too_large", "媒体体积超出持久化上限");
      }
      for (let offset = 0; offset < value.byteLength;) {
        const size = Math.min(value.byteLength - offset, part.byteLength - pendingSize);
        part.set(value.subarray(offset, offset + size), pendingSize);
        pendingSize += size;
        offset += size;
        if (pendingSize === part.byteLength) await flushPart();
      }
    }

    if (!totalBytes) throw new H3ApiError(502, "empty_media", "H3 返回的媒体为空");
    if (!upload) {
      await bucket.put(key, part.subarray(0, pendingSize), { httpMetadata: { contentType } });
      return;
    }

    await flushPart();
    await upload.complete(uploadedParts);
  } catch (error) {
    await upload?.abort().catch(() => undefined);
    throw error;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function putMediaResponseToR2(
  bucket: R2Bucket,
  key: string,
  response: Response,
  kind: "video" | "poster",
  maxBytes: number,
): Promise<void> {
  const rawType = response.headers.get("content-type");
  const contentType = mediaContentType(kind, rawType);
  const declaredRaw = response.headers.get("content-length");
  const declared = declaredRaw ? Number(declaredRaw) : NaN;

  if (response.status !== 200 || !response.body || !isMediaType(kind, rawType)) {
    await response.body?.cancel();
    throw new H3ApiError(502, "invalid_media", "H3 返回的媒体格式无效");
  }
  const encoded = response.headers.get("Content-Encoding");
  if (!encoded && Number.isSafeInteger(declared) && declared > 0) {
    if (declared > maxBytes) {
      await response.body.cancel();
      throw new H3ApiError(413, "media_too_large", "媒体体积超出持久化上限");
    }
    await bucket.put(key, response.body, {
      httpMetadata: { contentType },
    });
    return;
  }

  await putStreamToR2Multipart(bucket, key, response.body, contentType, maxBytes);
}

export async function isJobDeletedFromR2(bucket: R2Bucket, h3JobId: H3JobId): Promise<boolean> {
  return (await bucket.head(r2MetaKey(h3JobId)))?.customMetadata?.deleted === "1";
}

export async function isJobPersistedInR2(bucket: R2Bucket, h3JobId: H3JobId): Promise<boolean> {
  const [video, meta] = await Promise.all([bucket.head(r2VideoKey(h3JobId)), bucket.head(r2MetaKey(h3JobId))]);
  return Boolean(video?.size && meta && meta.customMetadata?.deleted !== "1");
}

export async function readJobMetaFromR2(bucket: R2Bucket, h3JobId: H3JobId, rejectDeleted = false): Promise<StoredJobMeta | null> {
  const obj = await bucket.get(r2MetaKey(h3JobId));
  if (!obj || obj.customMetadata?.deleted === "1" || obj.size > MAX_META_BYTES) {
    await obj?.body.cancel();
    if (rejectDeleted && obj?.customMetadata?.deleted === "1") throw new H3ApiError(404, "job_deleted", "任务已删除");
    return null;
  }
  try {
    const meta = await obj.json<StoredJobMeta>();
    return isH3JobId(meta?.h3JobId) && String(meta.h3JobId) === String(h3JobId) ? meta : null;
  } catch {
    return null;
  }
}

export async function readArchive(bucket: R2Bucket, id: H3JobId): Promise<StoredJobMeta | null> {
  const meta = await readJobMetaFromR2(bucket, id, true);
  return meta && (await bucket.head(r2VideoKey(id)))?.size ? meta : null;
}

async function readJobCtxFromR2(bucket: R2Bucket, h3JobId: H3JobId): Promise<{ characterName?: string; input?: StoredJobInput } | null> {
  const obj = await bucket.get(r2CtxKey(h3JobId));
  if (!obj || obj.size > 16384) {
    await obj?.body.cancel();
    return null;
  }
  try {
    return await obj.json<{ characterName?: string; input?: StoredJobInput }>();
  } catch {
    return null;
  }
}

export async function runPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  let next = 0;
  let error: unknown;
  const results = new Array<R>(items.length);
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, async () => {
    while (next < items.length && error === undefined) {
      const i = next++;
      try {
        results[i] = await fn(items[i]);
      } catch (e) {
        error ??= e;
      }
    }
  }));
  if (error !== undefined) throw error;
  return results;
}

export async function persistH3JobToR2(
  env: Env,
  baseUrl: string,
  cardCode: string,
  job: Pick<H3UpstreamJob, "id" | "preset" | "workflow_id" | "prompt" | "width" | "height" | "seconds" | "sampler_steps" | "interpolate" | "has_poster" | "created_at">,
  extraCharacter = "",
  extraInput: unknown = null,
  upstreamId: H3JobId = job.id,
): Promise<StoredJobMeta | null> {
  const bucket = env.H3_MEDIA;
  if (!bucket) return null;

  const videoKey = r2VideoKey(job.id);
  const posterKey = r2PosterKey(job.id);
  const metaKey = r2MetaKey(job.id);
  const deleted = () => new H3ApiError(404, "job_deleted", "任务已删除");
  if (await isJobDeletedFromR2(bucket, job.id)) throw deleted();

  try {
    // Skip if video already exists in R2
    const existingVideo = await bucket.head(videoKey);
    if (!existingVideo?.size) {
      const videoRes = await fetchH3Media(baseUrl, cardCode, upstreamId, "video", true);
      await putMediaResponseToR2(bucket, videoKey, videoRes, "video", MAX_VIDEO_BYTES);
    }

    let hasSavedPoster = false;
    if (job.has_poster) {
      const existingPoster = await bucket.head(posterKey);
      if (existingPoster) {
        hasSavedPoster = true;
      } else {
        try {
          const posterRes = await fetchH3Media(baseUrl, cardCode, upstreamId, "poster");
          await putMediaResponseToR2(bucket, posterKey, posterRes, "poster", MAX_POSTER_BYTES);
          hasSavedPoster = true;
        } catch {
          // Poster failure should not fail video persistence
        }
      }
    }

    const storedCtx = await readJobCtxFromR2(bucket, job.id);
    const characterName = cleanCharacterName(extraCharacter || storedCtx?.characterName || "");
    const input = sanitizeJobInput(storedCtx?.input) || sanitizeJobInput(extraInput) || null;
    const workflowId = String(job.workflow_id || input?.workflow_id || "").slice(0, 256);
    const samplerSteps = job.sampler_steps ?? input?.sampler_steps ?? null;
    const interpolate = typeof job.interpolate === "boolean" ? job.interpolate
      : (typeof input?.interpolate === "boolean" ? input.interpolate : null);

    const meta: StoredJobMeta = {
      h3JobId: job.id,
      preset: job.preset || job.workflow_id || input?.preset || input?.workflow_id || "standard",
      ...(workflowId ? { workflowId } : {}),
      prompt: (job.prompt || "").slice(0, 16000),
      characterName,
      width: job.width ?? input?.width ?? null,
      height: job.height ?? input?.height ?? null,
      seconds: job.seconds ?? input?.seconds ?? null,
      ...(samplerSteps !== null ? { samplerSteps } : {}),
      ...(interpolate !== null ? { interpolate } : {}),
      ...(input ? { input } : {}),
      hasPoster: hasSavedPoster,
      videoKey,
      videoBytes: (await bucket.head(videoKey))?.size ?? null,
      posterKey: hasSavedPoster ? posterKey : null,
      createdAt: job.created_at || new Date().toISOString(),
      persistedAt: new Date().toISOString(),
    };

    const serializedMeta = serializeJobMeta(meta);
    const published = await bucket.put(metaKey, serializedMeta, {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
      onlyIf: { etagDoesNotMatch: "*" },
    });
    if (published) return meta;
    if (await isJobDeletedFromR2(bucket, job.id)) throw deleted();
    return await readJobMetaFromR2(bucket, job.id) ?? meta;
  } finally {
    if (await isJobDeletedFromR2(bucket, job.id)) {
      await bucket.delete([videoKey, posterKey, r2CtxKey(job.id)]);
      throw deleted();
    }
  }
}

export async function deleteJobFromR2(bucket: R2Bucket, h3JobId: H3JobId, route?: Record<string, string>): Promise<void> {
  // A tombstone also prevents an in-flight auto-save from republishing a deleted job.
  await bucket.put(r2MetaKey(h3JobId), "", { customMetadata: { ...route, deleted: "1" } });
  await bucket.delete([r2VideoKey(h3JobId), r2PosterKey(h3JobId), r2CtxKey(h3JobId)]);
}

export async function listR2Library(
  bucket: R2Bucket,
  options: { limit?: number; cursor?: string | null; character?: string; q?: string; redact?: (value: string) => string } = {},
): Promise<LibraryPage> {
  const limit = Math.min(30, Math.max(1, Number.isSafeInteger(options.limit) ? Number(options.limit) : 20));
  // R2 lists upload times with the object keys. A time + ID boundary survives deletion of the last seen entry.
  const boundary = /^(\d{1,15})\.([A-Za-z0-9_-]{1,64})$/.exec(options.cursor || "");
  const legacyCursor = /^[1-9]\d*$/.test(options.cursor || "") ? Number(options.cursor) : null;
  const characterFilter = cleanCharacterName(options.character || "");
  const query = String(options.q || "").trim().toLowerCase();
  const mask = options.redact ?? ((value: string) => value);
  let cursor: string | undefined;
  let totalsTruncated = false;
  const archivedAt = new Map<string, number>();
  const videoSizes = new Map<string, number>();

  for (let page = 0; page < 10; page++) {
    const listed = await bucket.list({
      prefix: "h3/jobs/",
      cursor,
      limit: 1000,
    });
    for (const item of listed.objects) {
      const m = /^h3\/jobs\/([^/]+)\/(meta\.json|video\.mp4)$/.exec(item.key);
      if (!m || !isH3JobId(m[1])) continue;
      const id = m[1];
      if (m[2] === "video.mp4") videoSizes.set(id, item.size);
      else if (item.size > 0) archivedAt.set(id, item.uploaded?.getTime() || 0);
    }
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
    if (page === 9) totalsTruncated = true;
  }

  const newestFirst = (a: string, b: string, timeB = archivedAt.get(b)!) =>
    timeB - archivedAt.get(a)! || (a < b ? 1 : a > b ? -1 : 0);
  const ids = [...archivedAt.keys()].sort(newestFirst);
  const totalVideoBytes = ids.reduce((sum, id) => sum + (videoSizes.get(id) || 0), 0);
  const eligible = boundary ? ids.filter((id) => newestFirst(id, boundary[2], Number(boundary[1])) > 0)
    : legacyCursor ? ids.filter((id) => /^[1-9]\d*$/.test(id) && Number(id) < legacyCursor) : ids;

  let items: StoredJobMeta[];
  let lastScannedId: string | null = null;
  if (!characterFilter && !query) {
    const pageIds = eligible.slice(0, limit);
    const loaded = await runPool(pageIds, 6, (id) => readJobMetaFromR2(bucket, id));
    items = loaded.filter((item): item is StoredJobMeta => item !== null);
    lastScannedId = pageIds.length ? pageIds[pageIds.length - 1] : null;
  } else {
    items = [];
    let scanned = 0;
    const maxReads = 35;
    for (let offset = 0; offset < eligible.length && items.length < limit && scanned < maxReads;) {
      const batch = eligible.slice(offset, offset + Math.min(6, limit - items.length + 2, maxReads - scanned));
      offset += batch.length;
      scanned += batch.length;
      const loaded = await runPool(batch, 6, (id) => readJobMetaFromR2(bucket, id));
      for (let i = 0; i < batch.length; i++) {
        lastScannedId = batch[i];
        const meta = loaded[i];
        if (!meta) continue;
        if (characterFilter && cleanCharacterName(meta.characterName || "") !== characterFilter) continue;
        if (query && ![meta.prompt, meta.characterName].some((v) => mask(String(v || "")).toLowerCase().includes(query))) continue;
        items.push(meta);
        if (items.length >= limit) break;
      }
    }
  }
  const hasMore = Boolean(lastScannedId && eligible.at(-1) !== lastScannedId);
  const enriched = items.map((meta) => ({
    ...meta,
    archivedAt: archivedAt.get(String(meta.h3JobId))!,
    videoBytes: videoSizes.get(String(meta.h3JobId)) ?? meta.videoBytes ?? null,
  }));
  const characters = [...new Set(enriched.map((meta) => cleanCharacterName(meta.characterName || "")).filter(Boolean))].sort();
  return {
    items: enriched,
    totalCount: ids.length,
    totalVideoBytes,
    totalsTruncated,
    characters,
    hasMore,
    nextCursor: hasMore && lastScannedId ? archivedAt.get(lastScannedId) + "." + lastScannedId : null,
  };
}

export async function serveR2Media(
  request: Request,
  bucket: R2Bucket,
  h3JobId: H3JobId,
  kind: "video" | "poster",
  download: boolean,
): Promise<Response | null> {
  const key = kind === "poster" ? r2PosterKey(h3JobId) : r2VideoKey(h3JobId);
  if (await isJobDeletedFromR2(bucket, h3JobId)) {
    throw new H3ApiError(404, "job_deleted", "任务已删除");
  }
  return servePrivateMedia(request, bucket, key, kind, download, String(h3JobId));
}

export async function servePrivateMedia(
  request: Request, bucket: R2Bucket, key: string, kind: "video" | "poster", download: boolean, h3JobId: string,
): Promise<Response | null> {
  const range = request.method === "GET" ? request.headers.get("Range") : null;
  const ifRange = request.headers.get("If-Range");

  for (let attempt = 0; attempt < 2; attempt++) {
    const head = await bucket.head(key);
    if (!head) return null;
    const totalSize = head.size;
    const modified = head.uploaded?.toUTCString();
    const contentType = mediaContentType(kind, head.httpMetadata?.contentType);
    const headers = new Headers({
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      ETag: head.httpEtag,
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
    });
    if (modified) headers.set("Last-Modified", modified);
    if (download) {
      const extension = kind === "video" ? "mp4" : contentType.split("/")[1].replace(/^jpeg$/, "jpg");
      headers.set("Content-Disposition", 'attachment; filename="rph-h3-' + h3JobId + "." + extension + '"');
    }

    // RFC 7233 requires ignoring Range on HEAD and unknown range units.
    // The Worker serves single ranges and falls back to a full response for valid lists.
    const single = range && /^bytes=/i.test(range) &&
      !/^bytes=(?:\s*(?:\d+-\d*|-\d+)\s*,)+\s*(?:\d+-\d*|-\d+)\s*$/i.test(range) &&
      (ifRange === null || ifRange === head.httpEtag || ifRange === modified);
    const parsed = single ? parseSingleByteRange(range, totalSize) : null;
    if (parsed === "invalid") {
      headers.set("Content-Range", "bytes */" + totalSize);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Length", String(parsed?.length ?? totalSize));
    if (parsed) {
      headers.set("Content-Range", "bytes " + parsed.start + "-" + parsed.end + "/" + totalSize);
    }
    if (request.method === "HEAD") return new Response(null, { headers });

    const object = await bucket.get(key, {
      onlyIf: { etagMatches: head.etag },
      range: parsed ? { offset: parsed.start, length: parsed.length } : undefined,
    });
    if (!object) return null;
    if ("body" in object) return new Response(object.body, { status: parsed ? 206 : 200, headers });
    // The object was replaced between head and get. Re-evaluate the range against the new size.
  }
  throw new H3ApiError(503, "media_changed", "媒体正在更新，请稍后重试");
}
