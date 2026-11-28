export async function* readChunks(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) return;
      yield result.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function collectBlob(
  chunks: AsyncIterable<Uint8Array>,
  limit: number,
  tooLarge: () => Error,
  type?: string,
): Promise<Blob> {
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of chunks) {
    length += chunk.byteLength;
    if (length > limit) throw tooLarge();
    parts.push(chunk);
  }
  return new Blob(parts, { type });
}
