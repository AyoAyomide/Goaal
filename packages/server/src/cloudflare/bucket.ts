// The contents of files in Cloudflare R2. See models/workspace-files.ts.
import type { FileContents } from '../models/workspace-files.ts';

export const createBucket = (bucket: R2Bucket): FileContents => ({
  put: async (key, bytes) => { await bucket.put(key, bytes); },
  async get(key) {
    const file = await bucket.get(key);
    return file && new Uint8Array(await file.arrayBuffer());
  },
  async head(key) {
    const file = await bucket.get(key, { range: { offset: 0, length: 64 } });
    if (!file) return null;
    return { size: file.size, prefix: new Uint8Array(await file.arrayBuffer()) };
  },
  delete: key => bucket.delete(key),
  async deleteAll(workspaceId) {
    // R2 lists, and deletes, at most 1000 at a time.
    for (;;) {
      const { objects } = await bucket.list({ prefix: `${workspaceId}/` });
      if (!objects.length) return;
      await bucket.delete(objects.map(file => file.key));
    }
  },
  // An answer from a Durable Object can be 32 MB, and images grow by a third as text.
  maxExportBytes: 16 * 1024 * 1024,
});
