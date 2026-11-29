import { fetchH3Media, H3ApiError, isMediaType, mediaContentType } from "./h3-client.ts";
import type { Env, H3UpstreamJob, LibraryPage, StoredJobMeta } from "./types.ts";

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

export function r2VideoKey(h3JobId: number): string {
  return `h3/jobs/${h3JobId}/video.mp4`;
}

export function r2PosterKey(h3JobId: number): string {
  return `h3/jobs/${h3JobId}/poster.webp`;
}

export function r2MetaKey(h3JobId: number): string {
  return `h3/jobs/${h3JobId}/meta.json`;
}

export function r2CtxKey(h3JobId: number): string {
  return `h3/jobs/${h3JobId}/ctx.json`;
}

export function cleanCharacterName(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().slice(0, 96) : "";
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

async function putMediaResponseToR2(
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

export async function isJobDeletedFromR2(bucket: R2Bucket, h3JobId: number): Promise<boolean> {
  return (await bucket.head(r2MetaKey(h3JobId)))?.customMetadata?.deleted === "1";
}

export async function isJobPersistedInR2(bucket: R2Bucket, h3JobId: number): Promise<boolean> {
  const [video, meta] = await Promise.all([bucket.head(r2VideoKey(h3JobId)), bucket.head(r2MetaKey(h3JobId))]);
  return Boolean(video?.size && meta && meta.customMetadata?.deleted !== "1");
}

export async function readJobMetaFromR2(bucket: R2Bucket, h3JobId: number): Promise<StoredJobMeta | null> {
  const obj = await bucket.get(r2MetaKey(h3JobId));
  if (!obj || obj.customMetadata?.deleted === "1" || obj.size > MAX_META_BYTES) {
    await obj?.body.cancel();
    return null;
  }
  try {
    const meta = await obj.json<StoredJobMeta>();
    return meta?.h3JobId === h3JobId ? meta : null;
  } catch {
    return null;
  }
}

async function readJobCtxFromR2(bucket: R2Bucket, h3JobId: number): Promise<{ characterName?: string } | null> {
  const obj = await bucket.get(r2CtxKey(h3JobId));
  if (!obj || obj.size > 4096) {
    await obj?.body.cancel();
    return null;
  }
  try {
    return await obj.json<{ characterName?: string }>();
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
  job: Pick<H3UpstreamJob, "id" | "preset" | "workflow_id" | "prompt" | "width" | "height" | "seconds" | "has_poster" | "created_at">,
  extraCharacter = "",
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
      const videoRes = await fetchH3Media(baseUrl, cardCode, job.id, "video", true);
      await putMediaResponseToR2(bucket, videoKey, videoRes, "video", MAX_VIDEO_BYTES);
    }

    let hasSavedPoster = false;
    if (job.has_poster) {
      const existingPoster = await bucket.head(posterKey);
      if (existingPoster) {
        hasSavedPoster = true;
      } else {
        try {
          const posterRes = await fetchH3Media(baseUrl, cardCode, job.id, "poster");
          await putMediaResponseToR2(bucket, posterKey, posterRes, "poster", MAX_POSTER_BYTES);
          hasSavedPoster = true;
        } catch {
          // Poster failure should not fail video persistence
        }
      }
    }

    const storedCtx = extraCharacter ? null : await readJobCtxFromR2(bucket, job.id);
    const characterName = cleanCharacterName(extraCharacter || storedCtx?.characterName || "");

    const meta: StoredJobMeta = {
      h3JobId: job.id,
      preset: job.preset || job.workflow_id || "standard",
      prompt: (job.prompt || "").slice(0, 16000),
      characterName,
      width: job.width ?? null,
      height: job.height ?? null,
      seconds: job.seconds ?? null,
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

export async function deleteJobFromR2(bucket: R2Bucket, h3JobId: number): Promise<void> {
  // A tombstone also prevents an in-flight auto-save from republishing a deleted job.
  await bucket.put(r2MetaKey(h3JobId), "", { customMetadata: { deleted: "1" } });
  await bucket.delete([r2VideoKey(h3JobId), r2PosterKey(h3JobId), r2CtxKey(h3JobId)]);
}

export async function listR2Library(
  bucket: R2Bucket,
  options: { limit?: number; cursor?: number | null; character?: string; q?: string; redact?: (value: string) => string } = {},
): Promise<LibraryPage> {
  const limit = Math.min(30, Math.max(1, Number.isSafeInteger(options.limit) ? Number(options.limit) : 20));
  const afterCursor = Number.isSafeInteger(options.cursor) && Number(options.cursor) > 0 ? Number(options.cursor) : null;
  const characterFilter = cleanCharacterName(options.character || "");
  const query = String(options.q || "").trim().toLowerCase();
  const mask = options.redact ?? ((value: string) => value);
  let cursor: string | undefined;
  let totalsTruncated = false;
  const ids: number[] = [];
  const videoSizes = new Map<number, number>();

  for (let page = 0; page < 10; page++) {
    const listed = await bucket.list({
      prefix: "h3/jobs/",
      cursor,
      limit: 1000,
    });
    for (const item of listed.objects) {
      const m = /^h3\/jobs\/([1-9]\d*)\/(meta\.json|video\.mp4)$/.exec(item.key);
      if (!m || !Number.isSafeInteger(Number(m[1]))) continue;
      const id = Number(m[1]);
      if (m[2] === "video.mp4") videoSizes.set(id, item.size);
      else if (item.size > 0) ids.push(id);
    }
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
    if (page === 9) totalsTruncated = true;
  }

  ids.sort((a, b) => b - a);
  const totalVideoBytes = ids.reduce((sum, id) => sum + (videoSizes.get(id) || 0), 0);
  const eligible = afterCursor ? ids.filter((id) => id < afterCursor) : ids;

  let items: StoredJobMeta[];
  let lastScannedId: number | null = null;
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
  const hasMore = Boolean(lastScannedId && eligible.some((id) => id < lastScannedId!));
  const enriched = items.map((meta) => ({ ...meta, videoBytes: videoSizes.get(meta.h3JobId) ?? meta.videoBytes ?? null }));
  const characters = [...new Set(enriched.map((meta) => cleanCharacterName(meta.characterName || "")).filter(Boolean))].sort();
  return {
    items: enriched,
    totalCount: ids.length,
    totalVideoBytes,
    totalsTruncated,
    characters,
    hasMore,
    nextCursor: hasMore ? lastScannedId : null,
  };
}

export async function serveR2Media(
  request: Request,
  bucket: R2Bucket,
  h3JobId: number,
  kind: "video" | "poster",
  download: boolean,
): Promise<Response | null> {
  const key = kind === "poster" ? r2PosterKey(h3JobId) : r2VideoKey(h3JobId);
  if (await isJobDeletedFromR2(bucket, h3JobId)) {
    throw new H3ApiError(404, "job_deleted", "任务已删除");
  }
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
