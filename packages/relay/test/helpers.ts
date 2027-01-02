import { SELF } from 'cloudflare:test';

const b64 = (bytes: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));

export const randomId = (bytes = 18): string => b64(crypto.getRandomValues(new Uint8Array(bytes)));
export const randomIp = (): string => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`;

// The same derivation as Goaal (packages/server/src/models/share-crypto.ts deriveRoomAuth).
export async function roomProof(key: string, shareId: string): Promise<string> {
  const material = await crypto.subtle.importKey('raw', unb64(key), 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(shareId), info: new TextEncoder().encode('goaal-room-auth-v1') }, material, 256);
  return b64(bits);
}
export const verifierOf = async (proof: string): Promise<string> => b64(await crypto.subtle.digest('SHA-256', unb64(proof)));

export const payload = (text = 'secret'): { iv: string; data: string } => ({ iv: randomId(12), data: b64(new TextEncoder().encode(text)) });

export interface Reply { status: number; body: { code: number; success: boolean; data: Record<string, any> } }

export async function call(
  action: string,
  body: unknown,
  { proof, hostToken, memberToken, ip }: { proof?: string | null; hostToken?: string; memberToken?: string; ip?: string } = {},
): Promise<Reply> {
  const response = await SELF.fetch(`https://relay.test/v2/share/${action}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'cf-connecting-ip': ip ?? randomIp(),
      ...(proof ? { Authorization: `Goaal ${proof}` } : {}),
      ...(hostToken ? { 'x-host-token': hostToken } : {}),
      ...(memberToken ? { 'x-member-token': memberToken } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

// A share created by a host, plus what members need to use it.
export async function newShare() {
  const shareId = randomId(24);
  const key = randomId(32);
  const proof = await roomProof(key, shareId);
  const hostId = randomId();
  const created = await call('create', { shareId, memberId: hostId, payload: payload('v1'), verifier: await verifierOf(proof) });
  if (created.status !== 200) throw new Error(`create failed: ${JSON.stringify(created.body)}`);
  return { shareId, key, proof, hostId, hostToken: created.body.data.hostToken as string };
}

export interface Socket { ws: WebSocket; messages: any[]; closed: Promise<{ code: number; reason: string }>; next(type: string): Promise<any> }

export async function connect(
  shareId: string,
  proof: string,
  memberId: string,
  { hostToken, memberToken }: { hostToken?: string; memberToken?: string } = {},
): Promise<{ status: number; socket?: Socket }> {
  const protocols = ['goaal-v1', `goaal-auth.${proof}`, `goaal-member.${memberId}`];
  if (hostToken) protocols.push(`goaal-host.${hostToken}`);
  if (memberToken) protocols.push(`goaal-member-token.${memberToken}`);
  const response = await SELF.fetch(`https://relay.test/v2/share/socket/${shareId}`, {
    headers: { Upgrade: 'websocket', 'cf-connecting-ip': randomIp(), 'Sec-WebSocket-Protocol': protocols.join(', ') },
  });
  if (!response.webSocket) return { status: response.status };
  const ws = response.webSocket;
  ws.accept();
  const messages: any[] = [];
  const waiters: Array<{ type: string; resolve(value: any): void }> = [];
  ws.addEventListener('message', event => {
    if (event.data === 'pong') return;
    const message = JSON.parse(String(event.data));
    messages.push(message);
    for (const waiter of waiters.filter(item => item.type === message.type)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); }
  });
  const closed = new Promise<{ code: number; reason: string }>(resolve => ws.addEventListener('close', event => resolve({ code: event.code, reason: event.reason })));
  return {
    status: response.status,
    socket: { ws, messages, closed, next: type => new Promise(resolve => waiters.push({ type, resolve })) },
  };
}

export const settle = (ms = 50): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
