import { H3ApiError, isH3JobId } from "./h3-client.ts";
import { r2CtxKey, r2MetaKey, r2VideoKey } from "./r2-store.ts";
import type { H3JobId, StoredJobInput } from "./types.ts";

async function fingerprint(...parts: string[]): Promise<string> {
  const value = new TextEncoder().encode(JSON.stringify(parts));
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", value));
  return Array.from(bytes.slice(0, 20), (b) => b.toString(16).padStart(2, "0")).join("");
}

// A redirect prevents an operation on an older archive from reaching a reused upstream ID.
const redirectKey = (owner: string, source: string) => "h3/routes/" + owner + "/" + source;

export async function reserveJob(
  bucket: R2Bucket, base: string, card: string, upstreamId: H3JobId, requestKey: string,
  characterName: string, input: StoredJobInput | null,
): Promise<H3JobId> {
  const source = String(upstreamId);
  const owner = await fingerprint(base, card);
  const submission = await fingerprint(owner, source, requestKey);
  const context = JSON.stringify({ characterName, ...(input ? { input } : {}) });

  // Keep the original URL whenever possible. A conditional write arbitrates simultaneous creations.
  async function claim(id: H3JobId): Promise<"new" | "replay" | null> {
    const [meta, video, ctx] = await Promise.all([
      bucket.head(r2MetaKey(id)), bucket.head(r2VideoKey(id)), bucket.head(r2CtxKey(id)),
    ]);
    if (meta?.customMetadata?.deleted && meta.customMetadata.submission === submission) {
      throw new H3ApiError(410, "job_deleted", "该次提交的任务已删除，请另建任务。");
    }
    if (ctx) return ctx.customMetadata?.submission === submission ? "replay" : null;
    if (meta || video) return null; // Includes legacy archives and deletion markers.
    const saved = await bucket.put(r2CtxKey(id), context, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/json; charset=utf-8" },
      customMetadata: { owner, source, submission },
    });
    if (saved) return "new";
    return (await bucket.head(r2CtxKey(id)))?.customMetadata?.submission === submission ? "replay" : null;
  }

  if (await claim(upstreamId)) return upstreamId;
  const alias = "rph_" + submission;
  const state = await claim(alias);
  if (!state) throw new H3ApiError(409, "job_id_conflict", "该任务编号已被占用或删除，请检查成片库。");
  // Replaying an older submission must never reassign the live upstream route.
  await bucket.put(redirectKey(owner, source), "", {
    customMetadata: { alias },
    ...(state === "replay" ? { onlyIf: { etagDoesNotMatch: "*" } } : {}),
  });
  return alias;
}

// R2 and the browser use local IDs. Only the owning H3 connection sees the provider ID.
export async function upstreamJobId(
  bucket: R2Bucket | undefined, base: string, card: string, id: H3JobId,
  knownRoute?: Record<string, string>,
): Promise<H3JobId> {
  if (!bucket) return id;
  const owner = await fingerprint(base, card);
  const route = knownRoute ?? (await bucket.head(r2CtxKey(id)))?.customMetadata;
  const source = route?.source || String(id);
  if (!isH3JobId(source) || (route?.owner && route.owner !== owner)) {
    throw new H3ApiError(409, "job_account_mismatch", "请切换回创建此任务时使用的 H3 接口与卡密。");
  }
  const current = (await bucket.head(redirectKey(owner, source)))?.customMetadata?.alias;
  if (current && current !== String(id)) {
    throw new H3ApiError(409, "job_id_reused", "上游编号已被另一项任务使用，仅可访问已归档的成片。");
  }
  return source;
}
