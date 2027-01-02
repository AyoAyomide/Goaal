// What an app such as ChatGPT or Claude sends when it asks someone for access to their goals. This is OAuth, as MCP
// describes it. The server checks it, and so does the page where the person decides.
//
// An app first says its name and where people go back to. Anyone may do that, so nothing is stored for it: the ID that
// the app gets holds both. The name proves nothing. The address does, because only that site gets the code.

export interface AppClient { name: string; redirects: string[] }
export interface AppRequest {
  clientId: string;
  name: string;
  redirect: string;
  // The site that people go back to, or '' for an app on their own computer.
  host: string;
  state: string;
  challenge: string;
}

const PREFIX = 'app_';
const MAX_NAME = 60;
const MAX_ADDRESSES = 10;
const MAX_ADDRESS = 500;
const MAX_STATE = 4000;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
// Programs that open from a link of their own. A list, because some links run code, such as javascript:.
const PROGRAMS = new Set(['cursor:', 'vscode:', 'vscode-insiders:', 'windsurf:']);

// The app must hear `code` itself: it is safe to go back to the address, but something else is wrong.
export class AppRequestError extends Error {
  readonly code: string;
  readonly back?: { redirect: string; state: string };

  constructor(code: string, message: string, back?: { redirect: string; state: string }) {
    super(message);
    this.code = code;
    this.back = back;
  }
}

function addressOf(text: unknown): URL | null {
  if (typeof text !== 'string' || text.length > MAX_ADDRESS || /[\s\\#]/.test(text)) return null;
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.username || url.password) return null;
  return url.protocol === 'https:' || PROGRAMS.has(url.protocol) || isLoopback(url) ? url : null;
}
const isLoopback = ({ protocol, hostname }: URL): boolean => protocol === 'http:' && LOOPBACK.has(hostname);

// A program on a computer takes any port that is free.
function isSame(known: string, asked: string): boolean {
  if (known === asked) return true;
  const [one, other] = [addressOf(known), addressOf(asked)];
  if (!one || !other || !isLoopback(one) || !isLoopback(other)) return false;
  one.port = other.port = '';
  return one.href === other.href;
}

const toText = (bytes: Uint8Array): string => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromText = (text: string): Uint8Array => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), character => character.charCodeAt(0));

// What `sent` says about an app, or null when no one could safely go back to it.
export function readClient(sent: { name?: unknown; redirects?: unknown }): AppClient | null {
  const { redirects } = sent;
  if (!Array.isArray(redirects) || !redirects.length || redirects.length > MAX_ADDRESSES || !redirects.every(addressOf)) return null;
  // Without characters that are invisible, or that hide or turn around other text. What an app may do goes with its name, so two
  // names must not look the same.
  const name = typeof sent.name === 'string' ? sent.name.normalize('NFKC').replace(/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu, '').replace(/\s+/g, ' ').trim() : '';
  return { name: [...name].slice(0, MAX_NAME).join('') || 'An app', redirects };
}

export const clientIdOf = ({ name, redirects }: AppClient): string => PREFIX + toText(new TextEncoder().encode(JSON.stringify([name, ...redirects])));

function clientOf(id: string): AppClient | null {
  if (!id.startsWith(PREFIX)) return null;
  try {
    const [name, ...redirects] = JSON.parse(new TextDecoder().decode(fromText(id.slice(PREFIX.length)))) as unknown[];
    return readClient({ name, redirects });
  } catch { return null; }
}

// `query`: what follows the ? when an app sends someone here. `address`: where apps connect to this server.
export function readAppRequest(query: URLSearchParams, address: string): AppRequest {
  const get = (name: string): string => query.get(name) ?? '';
  const [clientId, redirect, state, challenge] = [get('client_id'), get('redirect_uri'), get('state'), get('code_challenge')];
  const client = clientOf(clientId);
  const url = addressOf(redirect);
  if (!client || !url || !client.redirects.some(known => isSame(known, redirect))) {
    throw new AppRequestError('invalid_request', 'This link to connect an app does not work. Start again in the app.');
  }
  if (state.length > MAX_STATE) throw new AppRequestError('invalid_request', 'The state is too long.', { redirect, state: '' });
  const back = { redirect, state };
  if (get('response_type') !== 'code') throw new AppRequestError('unsupported_response_type', 'response_type must be code.', back);
  if (get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(challenge)) throw new AppRequestError('invalid_request', 'Send a code_challenge with the method S256.', back);
  if (!isForServer(query.get('resource'), address)) throw new AppRequestError('invalid_target', 'The resource is another server.', back);
  return { clientId, name: client.name, redirect, host: url.protocol === 'https:' ? url.host : '', state, challenge };
}

// Whether the app wants to use this server with its access. Older apps don't say.
export const isForServer = (resource: string | null, address: string): boolean =>
  !resource || [address, new URL(address).origin].includes(resource.replace(/\/$/, ''));

// Where the person goes next: back to the app, with a code or an error. `issuer` lets the app check who answers.
export function returnAddress({ redirect, state }: Pick<AppRequest, 'redirect' | 'state'>, issuer: string, answer: Record<string, string>): string {
  const url = new URL(redirect);
  for (const [name, value] of Object.entries({ ...answer, ...(state ? { state } : {}), iss: issuer })) url.searchParams.set(name, value);
  return url.href;
}
