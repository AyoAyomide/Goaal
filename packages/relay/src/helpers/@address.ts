// The caller's address, used only as a rate-limit key. It is never stored or logged.
export const addressOf = (request: Request): string => request.headers.get('cf-connecting-ip') ?? 'unknown';
