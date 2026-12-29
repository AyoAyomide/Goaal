import type { RouteContext } from '../types/_interface.ts';

// Caller address used only as a rate-limit key; never stored or logged.
export const addressOf = (c: RouteContext): string =>
  c.request.headers.get('cf-connecting-ip') ?? 'unknown';
