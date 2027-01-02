// Test helpers: HTTP calls against the auth service, Google ID token helper, and MockGoaalServer.
import { createExecutionContext, env, SELF } from 'cloudflare:test';
import worker from '../src/index.ts';
import type { Env } from '../src/types/_interface.ts';
import { sha256, toBase64Url } from '../src/helpers/@crypto.ts';
import { signJwt, verifyJwt, type StoredSigningKey } from '../src/helpers/@jwt.ts';

export const GOOGLE_CLIENT = 'goaal.apps.googleusercontent.com';

export interface CallOptions {
  method?: string;
  token?: string;
  origin?: string;
  ip?: string;
  cookie?: string;
  vars?: Partial<Env>;
}

export async function api(path: string, body?: Record<string, unknown>, options: CallOptions = {}) {
  const headers: Record<string, string> = {
    'cf-connecting-ip': options.ip ?? `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.origin) headers.origin = options.origin;
  if (options.cookie) headers.cookie = options.cookie;

  const init = {
    method: options.method ?? (body !== undefined ? 'POST' : 'GET'),
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  };
  const response = options.vars
    ? await worker.fetch(new Request(`https://auth.test${path}`, init), { ...env as unknown as Env, ...options.vars }, createExecutionContext())
    : await SELF.fetch(`https://auth.test${path}`, init);
  const text = await response.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = text; }
  const cookie = response.headers.getSetCookie()[0] ?? '';
  // What only the browser itself can see of an answer.
  return { status: response.status, headers: response.headers, body: json, cookie, refreshToken: /^__Host-goaal-refresh-ws_[\w-]+=([^;]+);/.exec(cookie)?.[1] ?? '' };
}

export const APP = 'https://app.test';
const sessionIn = (refreshToken: string): string => refreshToken.slice('grt_'.length).split('.')[0]!;
// As whoever has this token would: a browser with its cookie, and the goaal command in the body.
export function withToken(path: string, refreshToken: string) {
  const sessionId = sessionIn(refreshToken);
  return sessionId.startsWith('ws_')
    ? api(path, { sessionId }, { origin: APP, cookie: `other=1; __Host-goaal-refresh-${sessionId}=${refreshToken}` })
    : api(path, { refreshToken });
}
export async function refresh(refreshToken: string) {
  const answer = await withToken('/v1/token/refresh', refreshToken);
  return { ...answer, refreshToken: answer.refreshToken || (answer.body.data?.refreshToken as string) };
}

export interface SentMail { to: string; message: string; link: string; code: string; mode: string }

export function parseMail(to: string, message: string): SentMail {
  const text = atob(/text\/plain[\s\S]*?\r\n\r\n([\s\S]*?)\r\n--/.exec(message)![1]!.replace(/\s/g, ''));
  const link = new URL(/https:\S+/.exec(text)![0]);
  const params = new URLSearchParams(link.hash.replace(/^#/, ''));
  return { to, message, link: link.href, code: params.get('oobCode')!, mode: params.get('mode')! };
}

export async function googleToken(claims: Record<string, unknown>, key: StoredSigningKey, nonce = 'secret'): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const hash = [...new Uint8Array(await sha256(nonce))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return signJwt(
    { iss: 'https://accounts.google.com', aud: GOOGLE_CLIENT, sub: crypto.randomUUID(), email_verified: true, name: 'Gus', nonce: hash, iat: now, exp: now + 3600, ...claims },
    key.privateJwk,
    key.kid,
  );
}

// Stand-in for Google's token endpoint. Each code works once, for the page that asked for it.
const codes = new Map<string, { idToken: string; challenge: string; redirectUri: string }>();
const digest = async (text: string): Promise<string> => toBase64Url(await sha256(text));
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export async function googleAnswers(init?: RequestInit): Promise<Response> {
  const sent = new URLSearchParams(String(init?.body));
  if (sent.get('client_id') !== GOOGLE_CLIENT || sent.get('client_secret') !== 'google-secret') return Response.json({ error: 'invalid_client' }, { status: 401 });
  const found = codes.get(sent.get('code') ?? '');
  codes.delete(sent.get('code') ?? '');
  const isRight = found && sent.get('grant_type') === 'authorization_code' && found.redirectUri === sent.get('redirect_uri') && found.challenge === await digest(sent.get('code_verifier') ?? '');
  return isRight ? Response.json({ id_token: found.idToken, access_token: 'unused' }) : Response.json({ error: 'invalid_grant' }, { status: 400 });
}
export const VERIFIER = 'v'.repeat(64);
export const GOOGLE_PAGE = `${APP}/auth/google`;
export async function googleCode(idToken: string): Promise<string> {
  const code = crypto.randomUUID();
  codes.set(code, { idToken, challenge: await digest(VERIFIER), redirectUri: GOOGLE_PAGE });
  return code;
}
export const googleSignIn = async (idToken: string, nonce?: string) =>
  api('/v1/signin/google', { code: await googleCode(idToken), codeVerifier: VERIFIER, nonce, redirectUri: GOOGLE_PAGE });

// Stand-in for packages/server handling DELETE /api/account with ES256 JWKS verification.
export class MockGoaalServer {
  isDown = false;
  deleted: unknown[] = [];

  async handle(url: URL, init?: RequestInit): Promise<Response> {
    if (this.isDown || init?.method !== 'DELETE' || url.pathname !== '/api/account') return new Response('{}', { status: 503 });
    const token = new Headers(init.headers).get('authorization')!.replace('Bearer ', '');
    const { keys } = (await api('/.well-known/jwks.json')).body;
    this.deleted.push((await verifyJwt(token, keys, { issuer: 'https://auth.test', audience: 'goaal' })).payload.sub);
    return new Response('{}');
  }
}
