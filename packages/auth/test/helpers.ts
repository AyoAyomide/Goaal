// Test helpers: HTTP calls against the Worker, an in-memory Firebase Auth Emulator
// (matching Identity Toolkit v1 REST endpoints), and an in-memory OpenID Connect provider
// with Discovery, PKCE S256 verification, and ES256 signed id_tokens.
import { createExecutionContext, env, SELF } from 'cloudflare:test';
import worker from '../src/index.ts';
import type { Env } from '../src/types/_interface.ts';
import { pkceChallenge, randomToken } from '../src/helpers/@crypto.ts';
import { generateSigningKeyPair, signJwt, verifyJwt, type StoredSigningKey } from '../src/helpers/@jwt.ts';

export interface CallOptions {
  method?: string;
  token?: string;
  origin?: string;
  ip?: string;
  // Other settings than in vitest.config.ts, for the Worker only.
  vars?: Partial<Env>;
}

export async function api(path: string, body?: Record<string, unknown>, options: CallOptions = {}) {
  const headers: Record<string, string> = {
    'cf-connecting-ip': options.ip ?? `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.origin) headers.origin = options.origin;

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
  return { status: response.status, headers: response.headers, body: json };
}

// --- In-memory Firebase Auth Emulator (Identity Toolkit v1 REST protocol) ---

interface FakeFirebaseUser {
  localId: string;
  email: string;
  password: string;
  displayName?: string;
  emailVerified: boolean;
  passwordUpdatedAt?: number;
  idToken: string;
}

export class MockFirebaseEmulator {
  usersByEmail = new Map<string, FakeFirebaseUser>();
  usersByToken = new Map<string, FakeFirebaseUser>();
  oobVerifyCodes = new Map<string, string>(); // oobCode -> email
  oobResetCodes = new Map<string, string>(); // oobCode -> email
  // Set by a test: the answer of an endpoint, in place of the real one.
  answers = new Map<string, unknown>();
  // Set by a test: does what is asked of this endpoint, but its answer gets lost. Once.
  losesAnswerOf?: string;

  private json(status: number, data: unknown): Response {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  private error(code: string): Response {
    return this.json(400, { error: { code: 400, message: code } });
  }

  async handle(url: URL, init?: RequestInit): Promise<Response> {
    const endpoint = url.pathname.split('/').pop() ?? '';
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, any> : {};

    if (this.losesAnswerOf === endpoint) {
      this.losesAnswerOf = undefined;
      await this.handle(url, init);
      throw new Error('connection lost');
    }
    if (this.answers.has(endpoint)) return this.json(200, this.answers.get(endpoint));

    if (endpoint === 'accounts:signUp') {
      const email = String(body.email ?? '').toLowerCase();
      if (this.usersByEmail.has(email)) return this.error('EMAIL_EXISTS');
      const user: FakeFirebaseUser = {
        localId: `fb_${randomToken(8)}`,
        email,
        password: String(body.password ?? ''),
        displayName: body.displayName,
        emailVerified: false,
        idToken: `fb_tok_${randomToken(16)}`,
      };
      this.usersByEmail.set(email, user);
      this.usersByToken.set(user.idToken, user);
      return this.json(200, {
        localId: user.localId,
        email: user.email,
        idToken: user.idToken,
        displayName: user.displayName,
      });
    }

    if (endpoint === 'accounts:signInWithPassword') {
      const email = String(body.email ?? '').toLowerCase();
      const user = this.usersByEmail.get(email);
      if (!user || user.password !== String(body.password ?? '')) {
        return this.error('INVALID_LOGIN_CREDENTIALS');
      }
      return this.json(200, {
        localId: user.localId,
        email: user.email,
        displayName: user.displayName,
        idToken: user.idToken,
      });
    }

    if (endpoint === 'accounts:signInWithIdp') {
      const params = new URLSearchParams(String(body.postBody ?? ''));
      const googleToken = params.get('id_token') ?? '';
      if (!googleToken.startsWith('google_')) return this.error('INVALID_ID_TOKEN');
      const email = `${googleToken.slice('google_'.length).split('.')[0]}@gmail.com`;
      let user = this.usersByEmail.get(email);
      if (!user) {
        user = {
          localId: `fb_g_${randomToken(8)}`,
          email,
          password: '',
          displayName: 'Google User',
          emailVerified: true,
          idToken: `fb_tok_${randomToken(16)}`,
        };
        this.usersByEmail.set(email, user);
        this.usersByToken.set(user.idToken, user);
      }
      return this.json(200, {
        localId: user.localId,
        email: user.email,
        emailVerified: true,
        displayName: user.displayName,
        idToken: user.idToken,
      });
    }

    if (endpoint === 'accounts:lookup') {
      const user = this.usersByToken.get(String(body.idToken ?? ''));
      if (!user) return this.error('INVALID_ID_TOKEN');
      return this.json(200, {
        users: [{
          localId: user.localId,
          email: user.email,
          emailVerified: user.emailVerified,
          passwordUpdatedAt: user.passwordUpdatedAt,
          displayName: user.displayName,
        }],
      });
    }

    if (endpoint === 'accounts:sendOobCode') {
      if (body.requestType === 'VERIFY_EMAIL') {
        const user = this.usersByToken.get(String(body.idToken ?? ''));
        if (!user) return this.error('INVALID_ID_TOKEN');
        const code = `verify_${randomToken(8)}`;
        this.oobVerifyCodes.set(code, user.email);
        return this.json(200, { email: user.email, oobCode: code });
      }
      if (body.requestType === 'PASSWORD_RESET') {
        const email = String(body.email ?? '').toLowerCase();
        const user = this.usersByEmail.get(email);
        if (!user) return this.error('EMAIL_NOT_FOUND');
        const code = `reset_${randomToken(8)}`;
        this.oobResetCodes.set(code, user.email);
        return this.json(200, { email: user.email, oobCode: code });
      }
    }

    if (endpoint === 'accounts:update') {
      const code = String(body.oobCode ?? '');
      const email = this.oobVerifyCodes.get(code);
      if (!email) return this.error('INVALID_OOB_CODE');
      this.oobVerifyCodes.delete(code);
      const user = this.usersByEmail.get(email);
      if (!user) return this.error('EMAIL_NOT_FOUND');
      user.emailVerified = true;
      return this.json(200, { localId: user.localId, email: user.email, emailVerified: true });
    }

    if (endpoint === 'accounts:resetPassword') {
      const code = String(body.oobCode ?? '');
      const email = this.oobResetCodes.get(code);
      if (!email) return this.error('INVALID_OOB_CODE');
      this.oobResetCodes.delete(code);
      const user = this.usersByEmail.get(email);
      if (!user) return this.error('EMAIL_NOT_FOUND');
      user.password = String(body.newPassword ?? '');
      // Only the owner of the address gets the code. Firebase counts that as confirmed too.
      user.emailVerified = true;
      user.passwordUpdatedAt = Date.now();
      return this.json(200, { email: user.email });
    }

    if (endpoint === 'accounts:delete') {
      const user = this.usersByToken.get(String(body.idToken ?? ''));
      if (!user) return this.error('INVALID_ID_TOKEN');
      this.usersByToken.delete(user.idToken);
      this.usersByEmail.delete(user.email);
      return this.json(200, {});
    }

    return this.json(404, { error: { code: 404, message: 'UNKNOWN_ENDPOINT' } });
  }
}

// Someone opens the link in the email that Firebase sent to confirm the address.
export function confirmEmail(firebase: MockFirebaseEmulator, email: string) {
  return api('/v1/email/verify/confirm', { oobCode: [...firebase.oobVerifyCodes].find(([, address]) => address === email)![0] });
}

// Signs up, confirms the email and signs in: what someone new has to do.
export async function newPerson(firebase: MockFirebaseEmulator, email: string, password: string, more: Record<string, unknown> = {}) {
  await api('/v1/signup', { email, password, ...more });
  await confirmEmail(firebase, email.trim());
  const { status, body } = await api('/v1/signin', { email, password });
  if (status !== 200) throw new Error(`could not sign in: ${status} ${body.data.errors}`);
  return body.data;
}

// --- In-memory OpenID Connect Provider (Discovery + PKCE S256 + JWKS + signed id_token) ---

interface PendingOidcCode {
  subject: string;
  email: string;
  name: string;
  nonce: string;
  codeChallenge: string;
  clientId: string;
  redirectUri: string;
}

export class MockOidcProvider {
  readonly issuer = 'https://oidc.test';
  private keyPair?: StoredSigningKey;
  private codes = new Map<string, PendingOidcCode>();
  // How it lets an app prove who it is, if it says so.
  methods?: string[];
  // When the next person last showed who they are, in seconds. Null: it does not say. Without it: just now.
  authTime?: number | null;
  // What it says about the email of the next person.
  emailVerified: unknown = true;

  private async keys(): Promise<StoredSigningKey> {
    if (!this.keyPair) this.keyPair = await generateSigningKeyPair();
    return this.keyPair;
  }

  // Simulates the user approving sign-in at authorization_endpoint and receiving a code.
  authorize(authorizeUrl: string, user: { subject: string; email: string; name?: string }): { code: string; state: string } {
    const url = new URL(authorizeUrl);
    const code = `oidc_code_${randomToken(12)}`;
    this.codes.set(code, {
      subject: user.subject,
      email: user.email,
      name: user.name ?? 'OIDC User',
      nonce: url.searchParams.get('nonce') ?? '',
      codeChallenge: url.searchParams.get('code_challenge') ?? '',
      clientId: url.searchParams.get('client_id') ?? '',
      redirectUri: url.searchParams.get('redirect_uri') ?? '',
    });
    return { code, state: url.searchParams.get('state') ?? '' };
  }

  async handle(url: URL, init?: RequestInit): Promise<Response> {
    if (url.pathname === '/.well-known/openid-configuration') {
      return new Response(JSON.stringify({
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        jwks_uri: `${this.issuer}/jwks`,
        token_endpoint_auth_methods_supported: this.methods,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (url.pathname === '/jwks') {
      const k = await this.keys();
      return new Response(JSON.stringify({ keys: [k.publicJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === '/token') {
      const form = new URLSearchParams(String(init?.body ?? ''));
      const header = new Headers(init?.headers).get('authorization');
      const isPost = this.methods?.includes('client_secret_post') ?? false;
      const proof = isPost ? `${form.get('client_id')}:${form.get('client_secret')}` : atob(header?.replace('Basic ', '') ?? '');
      if (proof !== 'goaal-client:goaal-secret' || (isPost ? header : form.get('client_secret'))) {
        return new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 });
      }
      const code = form.get('code') ?? '';
      const verifier = form.get('code_verifier') ?? '';
      const pending = this.codes.get(code);
      if (!pending) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      }
      this.codes.delete(code);

      const expectedChallenge = await pkceChallenge(verifier);
      if (expectedChallenge !== pending.codeChallenge) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      }

      const k = await this.keys();
      const now = Math.floor(Date.now() / 1000);
      const idToken = await signJwt(
        {
          iss: this.issuer,
          aud: pending.clientId,
          sub: pending.subject,
          email: pending.email,
          email_verified: this.emailVerified,
          name: pending.name,
          nonce: pending.nonce,
          ...(this.authTime === null ? {} : { auth_time: this.authTime ?? now }),
          iat: now,
          exp: now + 300,
        },
        k.privateJwk,
        k.kid,
      );

      return new Response(JSON.stringify({
        access_token: `oidc_at_${randomToken(8)}`,
        id_token: idToken,
        token_type: 'Bearer',
        expires_in: 300,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    return new Response('not found', { status: 404 });
  }
}

// The Goaal server (packages/server), which deletes the goals of whoever the token is from.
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
