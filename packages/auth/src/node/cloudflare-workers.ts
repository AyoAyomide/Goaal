// Takes the place of `cloudflare:workers` in the program for Node.js: see scripts/build.mjs.
import type { Storage } from './storage.ts';

export class DurableObject<E> {
  constructor(protected readonly ctx: { storage: Storage }, protected readonly env: E) {}
}
