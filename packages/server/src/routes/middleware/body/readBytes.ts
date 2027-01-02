// Reads a body, and stops as soon as it is larger than allowed: then the answer is null.
export default async function readBytes(source: Pick<Request, 'body'>, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = source.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
