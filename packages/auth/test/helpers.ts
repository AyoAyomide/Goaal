// Test helpers: HTTP calls against the Worker, an in-memory Firebase Auth Emulator
// (matching Identity Toolkit v1 REST endpoints), and an in-memory OpenID Connect provider
// with Discovery, PKCE S256 verification, and ES256 signed id_tokens.
import { SELF } from 'cloudflare:test';
import { pkceChallenge, randomToken } from '../src/helpers/@crypto.ts';
import { generateSigningKeyPair, signJwt, type StoredSigningKey } from '../src/helpers/@jwt.ts';

export interface CallOptions {
  method?: string;
  token?: string;
  origin?: string;
  ip?: string;
}

export async function api(path: string, body?: Record<string, unknown>, options: CallOptions = {}) {
  const headers: Record<string, string> = {
    'cf-connecting-ip': options.ip ?? `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.origin) headers.origin = options.origin;

  const response = await SELF.fetch(`https://auth.test${path}`, {
    method: options.method ?? (body !== undefined ? 'POST' : 'GET'),
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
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
  idToken: string;
}

export class MockFirebaseEmulator {
  usersByEmail = new Map<string, FakeFirebaseUser>();
  usersByToken = new Map<string, FakeFirebaseUser>();
  oobVerifyCodes = new Map<string, string>(); // oobCode -> email
  oobResetCodes = new Map<string, string>(); // oobCode -> email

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
      const email = `${googleToken.slice('google_'.length)}@gmail.com`;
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
      return this.json(200, { email: user.email, emailVerified: true });
    }

    if (endpoint === 'accounts:resetPassword') {
      const code = String(body.oobCode ?? '');
      const email = this.oobResetCodes.get(code);
      if (!email) return this.error('INVALID_OOB_CODE');
      this.oobResetCodes.delete(code);
      const user = this.usersByEmail.get(email);
      if (!user) return this.error('EMAIL_NOT_FOUND');
      user.password = String(body.newPassword ?? '');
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
          email_verified: true,
          name: pending.name,
          nonce: pending.nonce,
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
