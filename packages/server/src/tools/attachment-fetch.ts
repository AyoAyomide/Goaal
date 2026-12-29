// Downloads files from trusted app-provided URLs (such as ChatGPT's openai/fileParams) with strict SSRF protection.
import { formatBytes } from '../shared/attachments.ts';

const ALLOWED_EXACT_HOSTS = new Set([
  'files.oaiusercontent.com',
  'files.openai.com',
  'cdn.openai.com',
  'chatgpt.com',
]);
const ALLOWED_HOST_SUFFIXES = ['.oaiusercontent.com', '.chatgpt.com'];
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 30_000;

export interface FileFetchOptions {
  fetch?: typeof globalThis.fetch;
  allowedHosts?: Set<string>;
}

function isIpLiteral(hostname: string): boolean {
  if (hostname.startsWith('[') && hostname.endsWith(']')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true;
  if (hostname.includes(':')) return true;
  return false;
}

function isAllowedHost(hostname: string, extraHosts?: Set<string>): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host || isIpLiteral(host)) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (extraHosts?.has(host)) return true;
  if (ALLOWED_EXACT_HOSTS.has(host)) return true;
  return ALLOWED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix) && host.length > suffix.length);
}

export function validateFileDownloadUrl(raw: string, extraHosts?: Set<string>): URL {
  let url: URL;
  try { url = new URL(raw); }
  catch { throw new Error('Invalid file download URL.'); }
  if (url.protocol !== 'https:') throw new Error('File download URL must use https://.');
  if (url.username || url.password) throw new Error('File download URL must not contain credentials.');
  if (url.port && url.port !== '443') throw new Error('File download URL must use the default HTTPS port.');
  if (!isAllowedHost(url.hostname, extraHosts)) {
    throw new Error('This file link is not from an allowed file host.');
  }
  return url;
}

export async function fetchAllowedFile(rawUrl: string, maxFileBytes: number, options: FileFetchOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  const doFetch = options.fetch ?? globalThis.fetch;
  let current = validateFileDownloadUrl(rawUrl, options.allowedHosts);
  let response: Response | undefined;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    response = await doFetch(current.toString(), { redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('File download redirect had no destination.');
      if (hop === MAX_REDIRECTS) throw new Error('Too many redirects while downloading file.');
      current = validateFileDownloadUrl(new URL(location, current).toString(), options.allowedHosts);
      continue;
    }
    break;
  }
  if (!response || !response.ok) throw new Error(`Could not download file (${response?.status ?? 'no response'}).`);
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxFileBytes) {
    throw new Error(`File is too large (${formatBytes(maxFileBytes)} maximum).`);
  }
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.length > maxFileBytes) throw new Error(`File is too large (${formatBytes(maxFileBytes)} maximum).`);
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxFileBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`File is too large (${formatBytes(maxFileBytes)} maximum).`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
