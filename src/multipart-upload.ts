import { collectBlob, readChunks } from "./body.ts";
import { H3ApiError, H3_UPLOAD_MAX_BYTES, uploadH3Asset, uploadH3Multipart, type H3UploadKind } from "./h3-client.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const invalidForm = () => new H3ApiError(400, "invalid_form", "上传表单格式无效，请提供 kind 和 file");

// Keep only the possible start of a delimiter between reads, including across chunk boundaries.
class MultipartReader {
  private buffer = new Uint8Array(0);
  private readonly input: AsyncGenerator<Uint8Array>;

  constructor(input: AsyncGenerator<Uint8Array>) {
    this.input = input;
  }

  private async fill() {
    const next = await this.input.next();
    if (next.done) throw invalidForm();
    if (!this.buffer.length) {
      this.buffer = next.value;
      return;
    }
    const joined = new Uint8Array(this.buffer.length + next.value.length);
    joined.set(this.buffer);
    joined.set(next.value, this.buffer.length);
    this.buffer = joined;
  }

  async take(count: number): Promise<Uint8Array> {
    while (this.buffer.length < count) await this.fill();
    const result = this.buffer.subarray(0, count);
    this.buffer = this.buffer.subarray(count);
    return result;
  }

  async *until(marker: Uint8Array, partBoundary = false): AsyncGenerator<Uint8Array> {
    const width = marker.length + (partBoundary ? 2 : 0);
    while (true) {
      const last = this.buffer.length - width;
      for (let offset = this.buffer.indexOf(marker[0]); offset >= 0 && offset <= last;
        offset = this.buffer.indexOf(marker[0], offset + 1)) {
        if (!marker.every((byte, index) => byte === this.buffer[offset + index])) continue;
        const end = offset + marker.length;
        if (partBoundary && !((this.buffer[end] === 45 && this.buffer[end + 1] === 45) ||
            (this.buffer[end] === 13 && this.buffer[end + 1] === 10))) continue;
        const content = this.buffer.subarray(0, offset);
        this.buffer = this.buffer.subarray(end);
        if (content.length) yield content;
        return;
      }
      if (last >= 0) yield await this.take(last + 1);
      await this.fill();
    }
  }

  async close() {
    await this.input.return(undefined);
  }
}

function parseKind(value: string): H3UploadKind {
  if (value === "image" || value === "video" || value === "audio") return value;
  throw invalidForm();
}

function mediaKind(type: string, filename: string): H3UploadKind {
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  if (/\.(?:mp4|mov|m4v|webm|mkv|avi)$/i.test(filename)) return "video";
  if (/\.(?:mp3|m4a|wav|aac|ogg|opus|flac)$/i.test(filename)) return "audio";
  return "image";
}

async function partHeaders(reader: MultipartReader) {
  const header = await collectBlob(reader.until(encoder.encode("\r\n\r\n")), 8192, invalidForm);
  const lines = (await header.text()).split("\r\n");
  const disposition = lines.find((line) => /^content-disposition:\s*form-data;/i.test(line)) ?? "";
  const name = /;\s*name="([^"]+)"/i.exec(disposition)?.[1];
  const filename = /;\s*filename="([^"]*)"/i.exec(disposition)?.[1];
  const type = lines.find((line) => /^content-type:/i.test(line))?.slice(13).trim().toLowerCase();
  return { name, filename, type };
}

export async function uploadMultipartToH3(request: Request, baseUrl: string, cardCode: string) {
  const contentType = request.headers.get("Content-Type") ?? "";
  const boundary = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const token = boundary?.[1] ?? boundary?.[2] ?? "";
  if (!request.body || !/^[0-9A-Za-z'()+_,./:=? -]{1,70}$/.test(token) || token.endsWith(" ")) {
    throw invalidForm();
  }

  const reader = new MultipartReader(readChunks(request.body));
  const marker = encoder.encode("\r\n--" + token);
  const readKind = async () => parseKind((await (await collectBlob(reader.until(marker, true), 16, invalidForm)).text()).trim());
  let declaredKind: H3UploadKind | undefined;
  try {
    const first = "--" + token + "\r\n";
    if (decoder.decode(await reader.take(first.length)) !== first) throw invalidForm();
    let part = await partHeaders(reader);
    if (part.name === "kind" && part.filename === undefined) {
      declaredKind = await readKind();
      if (decoder.decode(await reader.take(2)) !== "\r\n") throw invalidForm();
      part = await partHeaders(reader);
    }
    if (part.name !== "file" || !part.filename) throw invalidForm();

    const kind = declaredKind ?? mediaKind(part.type ?? "", part.filename);
    const finish = async () => {
      let suffix = decoder.decode(await reader.take(2));
      if (!declaredKind) {
        if (suffix !== "\r\n") throw invalidForm();
        const field = await partHeaders(reader);
        if (field.name !== "kind" || field.filename !== undefined || await readKind() !== kind) throw invalidForm();
        suffix = decoder.decode(await reader.take(2));
      }
      if (suffix !== "--") throw invalidForm();
    };
    const limit = H3_UPLOAD_MAX_BYTES[kind];
    const tooLarge = () => new H3ApiError(413, "file_too_large", "文件体积超出限制（最大 " + limit / 1048576 + " MB）");
    const file = reader.until(marker, true);
    if (kind === "image") {
      const blob = await collectBlob(file, limit, tooLarge, part.type);
      await finish();
      return await uploadH3Asset(baseUrl, cardCode, { file: blob, filename: part.filename, kind });
    }

    // H3 accepts a single file part for audio/video. Only send the closing boundary after validation.
    const upstreamBoundary = "rph-h3-" + crypto.randomUUID();
    const filename = part.filename.replace(/["\\\r\n]/g, "_");
    const mime = part.type && /^[\w.+-]+\/[\w.+-]+$/.test(part.type) ? part.type : "application/octet-stream";
    let length = 0;
    async function* encodeFile() {
      yield encoder.encode('--' + upstreamBoundary + '\r\nContent-Disposition: form-data; name="file"; filename="' +
        filename + '"\r\nContent-Type: ' + mime + '\r\n\r\n');
      for await (const chunk of file) {
        length += chunk.length;
        if (length > limit) throw tooLarge();
        yield chunk;
      }
      if (!length) throw new H3ApiError(400, "empty_upload", "上传文件为空");
      await finish();
      yield encoder.encode("\r\n--" + upstreamBoundary + "--\r\n");
    }
    const encoded = encodeFile();
    let inputError: unknown;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await encoded.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (error) {
          inputError = error;
          controller.error(error);
        }
      },
      async cancel() { await encoded.return(undefined); },
    });
    try {
      return await uploadH3Multipart(baseUrl, cardCode, kind, filename, () => length, stream, upstreamBoundary);
    } catch (error) {
      throw inputError ?? error;
    }
  } finally {
    await reader.close();
  }
}
