// Serves the files of the built web app (dist/).
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

// Other sites must not frame the app (clickjacking) or have files sniffed as another type.
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  // Only the app's own files may run; workspace text can never become script.
  'Content-Security-Policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:", "font-src 'self'", "connect-src 'self'", "worker-src 'self'",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
};

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

export function createWebApp(distDirectory: string): (request: Request) => Promise<Response> {
  const root = normalize(distDirectory.endsWith(sep) ? distDirectory : distDirectory + sep);
  const text = (status: number, message: string): Response => new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

  async function file(path: string): Promise<Response> {
    const body = await readFile(path);
    // The service worker and page must revalidate so app updates are found; hashed assets can cache.
    const cache = path.slice(root.length).startsWith(`assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
    return new Response(new Uint8Array(body), {
      headers: { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream', 'Cache-Control': cache, ...SECURITY_HEADERS },
    });
  }

  // The web app. Hono drops the body of an answer to HEAD.
  async function webApp(request: Request): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    let pathname: string;
    try { pathname = decodeURIComponent(new URL(request.url).pathname); }
    catch { return new Response(null, { status: 400 }); }
    const path = normalize(join(root, pathname));
    if (!path.startsWith(root)) return new Response(null, { status: 404 });
    try {
      if ((await stat(path)).isFile()) return await file(path);
    } catch { /* fall through to the app shell */ }
    // Unknown routes without a file extension get the app shell, like `vite preview`.
    if (extname(pathname)) return new Response(null, { status: 404 });
    try { return await file(join(root, 'index.html')); }
    catch { return text(503, 'Goaal app is not built. Run `npm run build` in the Goaal folder.'); }
  }

  return webApp;
}
