import type { RouteContext } from '../types/_interface.ts';

// Someone with IPv6 has a whole /64 network, so its first four groups count as one address.
function networkOf(address: string): string {
  const clean = address.trim()
    .replace(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/, '$1')
    .replace(/^\[([^\]]+)\]:\d+$/, '$1');
  if (!clean.includes(':')) return clean;
  const [head = '', tail] = clean.split('::');
  const groups = head.split(':').filter(Boolean);
  const rest = tail?.split(':').filter(Boolean) ?? [];
  if (tail !== undefined) groups.push(...Array<string>(Math.max(0, 8 - groups.length - rest.length)).fill('0'), ...rest);
  return `${groups.slice(0, 4).map(group => group.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

// Caller address used only as a rate-limit key; never stored or logged.
export const addressOf = (c: RouteContext): string =>
  networkOf(c.request.headers.get('cf-connecting-ip') ?? 'unknown');

// Roughly where a request comes from, such as "Berlin, DE", as Cloudflare says. For the person who approves a command.
export function placeOf(c: RouteContext): string | undefined {
  const { city, country } = (c.request.cf ?? {}) as { city?: unknown; country?: unknown };
  return [city, country].filter((part): part is string => typeof part === 'string' && part !== '').join(', ').slice(0, 80) || undefined;
}
