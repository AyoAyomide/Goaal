// Where a request comes from, to limit how much one place can ask.
import type { Context } from 'hono';
import type { AppEnv } from './this-computer.ts';

// One IPv6 connection has all the addresses that begin with the same four groups, so these count as one.
export function networkOf(address: string): string {
  const ipv4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (ipv4 || !address.includes(':')) return ipv4 ?? address;
  const [start, end] = address.toLowerCase().split('::').map(part => part.split(':').filter(Boolean));
  const groups = end ? [...start!, ...Array(Math.max(0, 8 - start!.length - end.length)).fill('0'), ...end] : start!;
  return groups.slice(0, 4).map(group => group.replace(/^0+(?=.)/, '')).join(':');
}

// `header`: where the proxy in front writes the address. Only its last part is from that proxy: a visitor can
// send the others.
export function addressOf(c: Context<AppEnv>, header?: string): string {
  const sent = header && c.req.header(header)?.split(',').at(-1)?.trim();
  return networkOf(sent || c.env?.req?.socket.remoteAddress || 'unknown');
}
