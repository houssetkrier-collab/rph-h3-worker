import { collectBlob, readChunks } from "./body.ts";
import { H3ApiError, assertSafeExternalImageUrl } from "./h3-client.ts";

export type Provider = { url: string; key: string; model: string; kind: "chat" | "gpt" | "seedream" };
export const MiB = 1024 * 1024;
export function fail(message: string, status = 400, code = "studio_invalid"): never {
  throw new H3ApiError(status, code, message);
}
export function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
export function field(raw: unknown, max: number, label: string, optional = false): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if ((!text && !optional) || text.length > max || text.includes("\0")) fail(label + "缺失或过长");
  return text;
}
function sameSiteHost(target: URL, origin: string): boolean {
  if (target.origin === origin) return true;
  const host = target.hostname.toLowerCase().replace(/\.$/, "");
  const siteHost = new URL(origin).hostname.toLowerCase().replace(/\.$/, "");
  return Boolean(host && host === siteHost);
}
export function provider(value: unknown, origin: string, listing = false): Provider {
  const v = obj(value);
  const kind = v.kind;
  if (kind !== "chat" && kind !== "gpt" && kind !== "seedream") fail("请选择接口协议");
  const raw = field(v.url, 768, "接口地址");
  if (/[?#\\]/.test(raw)) fail("地址不能包含查询参数或片段");
  const u = assertSafeExternalImageUrl(raw);
  if (sameSiteHost(u, origin)) fail("第三方接口不能指向本站");
  let root = u.pathname
    .replace(/\/+$/, "")
    .replace(/\/(?:chat\/completions|models|images\/(?:generations|edits))$/i, "");
  if (!root && /^ark\.[a-z0-9-]+\.volces\.com$/i.test(u.hostname)) root = "/api/v3";
  else if (
    !/\/(?:v\d+(?:beta)?(?:\/openai)?|openai)$/i.test(root) &&
    !/\/(?:chat\/completions|models|images\/(?:generations|edits))\/?$/i.test(u.pathname)
  )
    root += "/v1";
  const key = field(v.key, 1536, "API Key", true);
  if (/[^\x21-\x7e]/.test(key)) fail("API Key 格式无效");
  return { kind, url: u.origin + root, key, model: listing ? "" : field(v.model, 200, "模型 ID") };
}
export function encode64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof native === "function") return native.call(bytes);
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
export function decode64(value: string, max: number): Uint8Array<ArrayBuffer> {
  if (value.length > Math.ceil(max / 3) * 4) fail("文件超过限制", 413);
  try {
    const native = (Uint8Array as unknown as { fromBase64?: (input: string) => Uint8Array<ArrayBuffer> }).fromBase64;
    const out =
      typeof native === "function"
        ? native(value)
        : (() => {
            const str = atob(value);
            const buf = new Uint8Array(str.length);
            for (let i = 0; i < str.length; i++) buf[i] = str.charCodeAt(i);
            return buf;
          })();
    if (out.length > max) fail("文件超过限制", 413);
    return out;
  } catch (e) {
    if (e instanceof H3ApiError) throw e;
    return fail("无效的图片或编码");
  }
}
export function picture(bytes: Uint8Array<ArrayBuffer>, max = 12 * MiB): Blob {
  if (!bytes.length || bytes.length > max) fail("图片为空或超出大小限制", 413);
  const sig = String.fromCharCode(...bytes.subarray(0, 12));
  const type = sig.startsWith("\x89PNG\r\n\x1a\n")
    ? "image/png"
    : sig.startsWith("\xff\xd8\xff")
      ? "image/jpeg"
      : sig.startsWith("RIFF") && sig.endsWith("WEBP")
        ? "image/webp"
        : "";
  if (!type || bytes.length < 24) fail("仅接受 PNG、JPEG 或 WebP 图片");
  return new Blob([bytes], { type });
}
export async function bounded(res: Response, limit: number): Promise<Blob> {
  if (!res.body || Number(res.headers.get("Content-Length")) > limit) {
    await res.body?.cancel();
    fail("接口未返回内容或响应过大", 502);
  }
  return collectBlob(readChunks(res.body), limit, () => new H3ApiError(502, "provider_limit", "上游响应过大"));
}
async function call(p: Provider, path: string, payload?: FormData | Record<string, unknown>) {
  const headers = new Headers();
  if (p.key) headers.set("Authorization", "Bearer " + p.key);
  if (payload && !(payload instanceof FormData)) headers.set("Content-Type", "application/json");
  const response = await fetch(p.url + path, {
    method: payload ? "POST" : "GET",
    headers,
    redirect: "manual",
    body: payload instanceof FormData ? payload : payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(payload ? 260000 : 20000),
  }).catch(() => fail(payload ? "上游响应中断，请核对是否已扣费" : "无法连接模型目录", 502, "provider_transport"));
  if (!response.ok) {
    await response.body?.cancel();
    const status = response.status;
    const hint =
      status === 401 || status === 403
        ? "请核对密钥和权限"
        : status === 404 || status === 405
          ? "请核对接口路径，也可以手填模型 ID"
          : status === 429
            ? "额度不足或请求受限"
            : "请检查协议和参数";
    fail(
      "上游 HTTP " + status + "，" + hint,
      502,
      status >= 400 && status < 500 && status !== 408 ? "provider_rejected" : "provider_unknown",
    );
  }
  return response;
}
async function jsonFrom(response: Response, limit: number): Promise<unknown> {
  const text = await (await bounded(response, limit)).text();
  try {
    return JSON.parse(text);
  } catch {
    return fail("上游未返回 JSON，请确认 API 根地址", 502);
  }
}
export async function models(p: Provider) {
  const data = await jsonFrom(await call(p, "/models"), 2 * MiB);
  const list = Array.isArray(data) ? data : (obj(data).data ?? obj(data).models);
  if (!Array.isArray(list)) fail("目录格式不兼容，可手填模型 ID", 502);
  const unique = new Set<string>();
  const items = [];
  for (const item of list) {
    const v = obj(item);
    const raw = typeof item === "string" ? item : (v.id ?? v.name);
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || id.length > 200 || /[\x00-\x1f]/.test(id) || unique.has(id) || (p.key && id.includes(p.key)))
      continue;
    unique.add(id);
    const domain = typeof v.domain === "string" ? v.domain.slice(0, 64) : "";
    items.push({ id, domain: p.key && domain.includes(p.key) ? "" : domain });
    if (items.length === 2000) break;
  }
  if (!items.length) fail("目录没有可用模型，可手填模型 ID", 502);
  return { items, truncated: items.length === 2000 };
}
export async function chat(
  p: Provider,
  system: string,
  input: string,
  limit: number,
  photos: Blob[] = [],
): Promise<string> {
  const content: unknown[] = [{ type: "text", text: input }];
  for (const image of photos)
    content.push({
      type: "image_url",
      image_url: { url: "data:" + image.type + ";base64," + encode64(new Uint8Array(await image.arrayBuffer())) },
    });
  const response = await call(p, "/chat/completions", {
    model: p.model,
    stream: false,
    messages: [
      { role: "system", content: system },
      { role: "user", content: photos.length ? content : input },
    ],
  });
  const v = obj(await jsonFrom(response, MiB));
  const choice = obj(Array.isArray(v.choices) ? v.choices[0] : null);
  const reply = obj(choice.message).content;
  if (choice.finish_reason && String(choice.finish_reason).toLowerCase() !== "stop")
    fail("模型输出未完整结束，请核对后重试", 502);
  if (typeof reply !== "string" || !reply.trim() || reply.length > limit || (p.key && reply.includes(p.key)))
    fail("分镜内容缺失或超长", 502);
  return reply.trim();
}
export async function generate(
  p: Provider,
  prompt: string,
  refs: Blob[],
  vertical: boolean,
  origin: string,
): Promise<Blob> {
  if (p.kind === "chat") fail("请选择图片协议");
  if (refs.length > 4 || refs.reduce((sum, img) => sum + img.size, 0) > 12 * MiB)
    fail("编辑最多 4 张输入图，合计不超过 12 MiB");
  let response: Response;
  if (p.kind === "seedream") {
    const images = [];
    for (const ref of refs)
      images.push("data:" + ref.type + ";base64," + encode64(new Uint8Array(await ref.arrayBuffer())));
    response = await call(p, "/images/generations", {
      model: p.model,
      prompt: prompt + (vertical ? "\n竖幅 9:16。" : "\n横幅 16:9。"),
      size: "2K",
      response_format: "url",
      ...(images.length ? { image: images.length === 1 ? images[0] : images } : {}),
    });
  } else {
    const params = { model: p.model, prompt, size: vertical ? "1024x1536" : "1536x1024" };
    if (refs.length) {
      const form = new FormData();
      for (const [k, v] of Object.entries(params)) form.set(k, v);
      refs.forEach((b, i) =>
        form.append(refs.length === 1 ? "image" : "image[]", b, "ref" + i + "." + b.type.split("/")[1]),
      );
      response = await call(p, "/images/edits", form);
    } else response = await call(p, "/images/generations", { ...params, n: 1 });
  }
  const readImage = async (r: Response) =>
    picture(new Uint8Array(await (await bounded(r, 12 * MiB)).arrayBuffer()));
  if (response.headers.get("content-type")?.startsWith("image/")) return readImage(response);
  const entries = obj(await jsonFrom(response, 17 * MiB)).data;
  const entry = obj(Array.isArray(entries) ? entries[0] : null);
  if (typeof entry.b64_json === "string") return picture(decode64(entry.b64_json, 12 * MiB));
  if (typeof entry.url === "string") {
    if (/^data:image\/(?:png|webp|jpe?g);base64,/i.test(entry.url))
      return picture(decode64(entry.url.slice(entry.url.indexOf(",") + 1), 12 * MiB));
    let raw = entry.url;
    for (let i = 0; i < 4; i++) {
      const target = assertSafeExternalImageUrl(raw);
      if (sameSiteHost(target, origin)) fail("拒绝回源到本站");
      const res = await fetch(target.href, { redirect: "manual", signal: AbortSignal.timeout(35000) });
      if (res.ok) return readImage(res);
      await res.body?.cancel();
      const loc = res.headers.get("Location");
      if (res.status < 300 || res.status >= 400 || !loc) break;
      raw = new URL(loc, target).href;
    }
  }
  return fail("未取回有效图片，请核对计费和接口返回格式", 502);
}
