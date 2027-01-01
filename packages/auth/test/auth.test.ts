import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyJwt } from '../src/helpers/@jwt.ts';
import { clearOidcCaches } from '../src/models/providers/oidc.ts';
import { api, confirmEmail, MockFirebaseEmulator, MockGoaalServer, MockOidcProvider, newPerson } from './helpers.ts';

let firebase: MockFirebaseEmulator;
let oidc: MockOidcProvider;
let server: MockGoaalServer;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  firebase = new MockFirebaseEmulator();
  oidc = new MockOidcProvider();
  server = new MockGoaalServer();
  clearOidcCaches();

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    if (url.hostname === '127.0.0.1' && url.port === '9099') {
      return firebase.handle(url, init);
    }
    if (url.hostname === 'oidc.test') {
      return oidc.handle(url, init);
    }
    if (url.hostname === 'server.test') return server.handle(url, init);
    return originalFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('status and JWKS', () => {
  it('reports configured provider and serves valid ES256 JWKS at root and /v1/jwks', async () => {
    const status = await api('/v1/status');
    expect(status.status).toBe(200);
    expect(status.body.data).toMatchObject({
      status: 'ok',
      provider: 'firebase',
      issuer: 'https://auth.test',
      audience: 'goaal',
      providers: { firebase: true, oidc: true },
    });

    const wellKnown = await api('/.well-known/jwks.json');
    expect(wellKnown.status).toBe(200);
    expect(wellKnown.body.keys).toHaveLength(1);
    expect(wellKnown.body.keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' });

    const v1Jwks = await api('/v1/jwks');
    expect(v1Jwks.status).toBe(200);
    expect(v1Jwks.body.keys[0].kid).toBe(wellKnown.body.keys[0].kid);
  });
});

describe('Firebase Auth flows', () => {
  it('supports email/password sign-up, confirm email, sign-in, and password reset', async () => {
    // Signing up signs nobody in, and does not say if the address has an account.
    const signUp = await api('/v1/signup', { email: 'alice@example.com', password: 'Password123!', displayName: 'Alice' });
    expect(signUp.status).toBe(200);
    expect(signUp.body.data).toEqual({ checkEmail: true });

    // The email is not confirmed yet.
    expect((await api('/v1/signin', { email: 'alice@example.com', password: 'Password123!' })).status).toBe(403);
    const confirmed = await confirmEmail(firebase, 'alice@example.com');
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data).toEqual({ confirmed: true, email: 'alice@example.com' });

    const signIn = await api('/v1/signin', { email: 'alice@example.com', password: 'Password123!' });
    expect(signIn.status).toBe(200);
    const { accessToken, refreshToken, user, firebaseIdToken } = signIn.body.data;
    expect(user.id).toMatch(/^usr_/);
    expect(user).toMatchObject({ email: 'alice@example.com', emailVerified: true, displayName: 'Alice' });
    expect(user.providers).toHaveLength(1);
    expect(user.providers[0].providerKey).toBe('firebase');

    // Verify Goaal's ES256 token against the published JWKS (same check packages/server does).
    const jwks = (await api('/.well-known/jwks.json')).body.keys;
    const verified = await verifyJwt(accessToken, jwks, { issuer: 'https://auth.test', audience: 'goaal' });
    expect(verified.payload.sub).toBe(user.id);

    // Wrong password -> 401.
    const bad = await api('/v1/signin', { email: 'alice@example.com', password: 'WrongPassword!' });
    expect(bad.status).toBe(401);

    // Password reset flow.
    const resetSend = await api('/v1/password/reset/send', { email: 'alice@example.com' });
    expect(resetSend.status).toBe(200);
    const resetCode = [...firebase.oobResetCodes.keys()][0]!;
    const resetConfirm = await api('/v1/password/reset/confirm', { oobCode: resetCode, newPassword: 'NewPassword456!' });
    expect(resetConfirm.status).toBe(200);

    expect((await api('/v1/signin', { email: 'alice@example.com', password: 'Password123!' })).status).toBe(401);
    const afterReset = await api('/v1/signin', { email: 'alice@example.com', password: 'NewPassword456!' });
    expect(afterReset.status).toBe(200);
    expect(afterReset.body.data.user.id).toBe(user.id);

    // The reset ended the sessions from before it.
    expect((await api('/v1/token/refresh', { refreshToken })).status).toBe(401);
    expect((await api('/v1/me', undefined, { token: accessToken })).status).toBe(401);

    // Token refresh rotates the refresh token.
    const refreshed = await api('/v1/token/refresh', { refreshToken: afterReset.body.data.refreshToken });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.user.id).toBe(user.id);
    expect(refreshed.body.data.refreshToken).not.toBe(afterReset.body.data.refreshToken);

    // Revoking the new refresh token ends the session.
    expect((await api('/v1/token/revoke', { refreshToken: refreshed.body.data.refreshToken })).status).toBe(200);
    expect((await api('/v1/token/refresh', { refreshToken: refreshed.body.data.refreshToken })).status).toBe(401);
    expect(firebaseIdToken).toBeTruthy();
  });

  it('supports Google sign-in via Firebase', async () => {
    const google = await api('/v1/signin/google', { idToken: 'google_sam' });
    expect(google.status).toBe(200);
    expect(google.body.data.user.id).toMatch(/^usr_/);
    expect(google.body.data.user.email).toBe('sam@gmail.com');
    expect(google.body.data.user.emailVerified).toBe(true);

    // Signing in again with Google returns the same Goaal user ID.
    const again = await api('/v1/signin/google', { idToken: 'google_sam' });
    expect(again.status).toBe(200);
    expect(again.body.data.user.id).toBe(google.body.data.user.id);
  });
});

describe('Generic OpenID Connect & provider migration without losing goals', () => {
  it('signs in with any OIDC provider using discovery, PKCE and JWKS verification', async () => {
    const vars = { AUTH_PROVIDER: 'oidc' };
    const start = await api('/v1/oidc/start', {});
    expect(start.status).toBe(200);
    expect(start.body.data.authorizeUrl).toContain('https://oidc.test/authorize');
    expect(start.body.data.authorizeUrl).toContain('code_challenge_method=S256');

    const { code, state } = oidc.authorize(start.body.data.authorizeUrl, {
      subject: 'oidc-sub-42',
      email: 'ben@company.test',
      name: 'Ben',
    });

    const { browserSecret } = start.body.data;
    const callback = await api('/v1/oidc/callback', { code, state, browserSecret }, { vars });
    expect(callback.status).toBe(200);
    const { accessToken, user } = callback.body.data;
    expect(user.id).toMatch(/^usr_/);
    expect(user.email).toBe('ben@company.test');
    expect(user.providers[0].providerKey).toBe('oidc:https://oidc.test');

    // Replaying the same state is refused.
    const replay = await api('/v1/oidc/callback', { code, state, browserSecret }, { vars });
    expect(replay.status).toBe(400);

    // Access token works on /v1/me.
    const me = await api('/v1/me', undefined, { token: accessToken });
    expect(me.status).toBe(200);
    expect(me.body.data.user.id).toBe(user.id);

    // Disallowed redirectUri is rejected.
    const badRedirect = await api('/v1/oidc/start', { redirectUri: 'https://evil.example/cb' });
    expect(badRedirect.status).toBe(400);
  });

  it('links a second OpenID service to an existing Firebase user and keeps the same Goaal user ID', async () => {
    // 1. User starts with Firebase.
    const { accessToken, user } = await newPerson(firebase, 'carol@example.com', 'Password123!');
    const goaalUserId = user.id;

    // 2. User links a second OpenID service.
    const linkStart = await api('/v1/account/link', { provider: 'oidc' }, { token: accessToken });
    expect(linkStart.status).toBe(200);
    const { code, state } = oidc.authorize(linkStart.body.data.authorizeUrl, {
      subject: 'oidc-carol-99',
      email: 'carol@work.test',
    });
    const linked = await api('/v1/oidc/callback', { code, state, browserSecret: linkStart.body.data.browserSecret }, { token: accessToken });
    expect(linked.status).toBe(200);
    expect(linked.body.data.user.id).toBe(goaalUserId);
    expect(linked.body.data.user.providers.map((p: any) => p.providerKey)).toEqual([
      'firebase',
      'oidc:https://oidc.test',
    ]);

    // 3. Signing in fresh with the new OpenID service resolves to the EXACT same Goaal user ID.
    const oidcStart = await api('/v1/oidc/start', {});
    const oidcAuth = oidc.authorize(oidcStart.body.data.authorizeUrl, {
      subject: 'oidc-carol-99',
      email: 'carol@work.test',
    });
    const oidcSignIn = await api('/v1/oidc/callback', { ...oidcAuth, browserSecret: oidcStart.body.data.browserSecret });
    expect(oidcSignIn.status).toBe(200);
    expect(oidcSignIn.body.data.user.id).toBe(goaalUserId);

    // 4. User can unlink Firebase now that OIDC is linked, but cannot unlink their last provider.
    const unlinked = await api('/v1/account/unlink', { providerKey: 'firebase' }, { token: oidcSignIn.body.data.accessToken });
    expect(unlinked.status).toBe(200);
    expect(unlinked.body.data.user.providers).toHaveLength(1);

    const lastUnlink = await api('/v1/account/unlink', { providerKey: 'oidc:https://oidc.test' }, { token: oidcSignIn.body.data.accessToken });
    expect(lastUnlink.status).toBe(400);
  });
});

describe('CLI browser sign-in and revocable grants', () => {
  it('completes browser approval, issues dedicated CLI access, and revokes it cleanly', async () => {
    const { accessToken: webToken, user } = await newPerson(firebase, 'dev@example.com', 'Password123!');
    const userId = user.id;

    // CLI starts a login session.
    const started = await api('/v1/cli/start', { label: 'MacBook Pro' });
    expect(started.status).toBe(200);
    const { sessionId, userCode, pollSecret, authorizeUrl } = started.body.data;
    expect(authorizeUrl).toContain(encodeURIComponent(userCode));

    // Poll before approval -> pending. Wrong secret -> 403.
    expect((await api('/v1/cli/poll', { sessionId, pollSecret })).body.data.status).toBe('pending');
    expect((await api('/v1/cli/poll', { sessionId, pollSecret: 'wrong' })).status).toBe(403);

    // Browser approves the CLI code.
    const approved = await api('/v1/cli/approve', { userCode }, { token: webToken });
    expect(approved.status).toBe(200);

    // CLI polls and receives its own access & refresh tokens + grantId.
    const polled = await api('/v1/cli/poll', { sessionId, pollSecret });
    expect(polled.status).toBe(200);
    expect(polled.body.data.status).toBe('approved');
    const { grantId, accessToken: cliToken, refreshToken: cliRefresh } = polled.body.data;
    expect(grantId).toMatch(/^cli_/);
    expect(polled.body.data.user.id).toBe(userId);

    // The answer can get lost, so asking again gives the same access, and not a second one.
    const again = await api('/v1/cli/poll', { sessionId, pollSecret });
    expect(again.body.data).toMatchObject({ grantId, refreshToken: cliRefresh });

    // CLI token works and lists under /v1/cli/grants.
    expect((await api('/v1/me', undefined, { token: cliToken })).status).toBe(200);
    const grants = await api('/v1/cli/grants', undefined, { token: webToken });
    expect(grants.status).toBe(200);
    expect(grants.body.data.grants).toHaveLength(1);
    expect(grants.body.data.grants[0]).toMatchObject({ id: grantId, label: 'MacBook Pro' });

    // User revokes the CLI grant -> CLI access & refresh tokens immediately stop working.
    const revoked = await api(`/v1/cli/grants/${grantId}`, undefined, { method: 'DELETE', token: webToken });
    expect(revoked.status).toBe(200);
    expect((await api('/v1/me', undefined, { token: cliToken })).status).toBe(401);
    expect((await api('/v1/token/refresh', { refreshToken: cliRefresh })).status).toBe(401);
    expect((await api('/v1/cli/poll', { sessionId, pollSecret })).status).toBe(404);
    expect((await api('/v1/cli/grants', undefined, { token: webToken })).body.data.grants).toHaveLength(0);
  });

  it('knows a computer again when it connects once more under the same name', async () => {
    const { accessToken: webToken } = await newPerson(firebase, 'again@example.com', 'Password123!');
    const claimsOf = (token: string) => JSON.parse(atob(token.split('.')[1]!.replaceAll('-', '+').replaceAll('_', '/')));
    const connect = async (label: string) => {
      const { sessionId, userCode, pollSecret } = (await api('/v1/cli/start', { label })).body.data;
      expect((await api('/v1/cli/approve', { userCode }, { token: webToken })).status).toBe(200);
      const { data } = (await api('/v1/cli/poll', { sessionId, pollSecret })).body;
      const { accessToken } = (await api('/v1/token/refresh', { refreshToken: data.refreshToken })).body.data;
      expect(claimsOf(accessToken)).toMatchObject({ sid: data.grantId, device: claimsOf(data.accessToken).device });
      return claimsOf(accessToken) as { sid: string; device: string };
    };
    const first = await connect('MacBook Pro');
    expect((await api(`/v1/cli/grants/${first.sid}`, undefined, { method: 'DELETE', token: webToken })).status).toBe(200);
    const [second, other] = [await connect('MacBook Pro'), await connect('Desk')];
    // A name that only looks the same is the same.
    for (const name of ['MacBook\u200b Pro', 'MacBook\u00a0Pro', 'Mac\u00adBook\u034f Pro\ufe0f', '\u3164MacBook Pro\u2800', 'ＭacBook Pro']) {
      const { sid, device } = await connect(name);
      expect(device, JSON.stringify(name)).toBe(first.device);
      await api(`/v1/cli/grants/${sid}`, undefined, { method: 'DELETE', token: webToken });
    }
    expect(second.sid).not.toBe(first.sid);
    expect(second.device).toBe(first.device);
    expect(other.device).not.toBe(first.device);
    const { grants } = (await api('/v1/cli/grants', undefined, { token: webToken })).body.data;
    expect(Object.fromEntries(grants.map(({ id, device }: { id: string; device: string }) => [id, device]))).toEqual({ [second.sid]: second.device, [other.sid]: other.device });
    // A browser is no computer with a command.
    expect(claimsOf(webToken).device).toBeUndefined();
  });
});

describe('Account deletion, CORS and privacy-safe logs', () => {
  it('deletes the Goaal account, Firebase account, tokens and grants', async () => {
    const { accessToken, refreshToken, firebaseIdToken, user } = await newPerson(firebase, 'bye@example.com', 'Password123!');

    const deleted = await api('/v1/account', { firebaseIdToken }, { method: 'DELETE', token: accessToken });
    expect(deleted.status).toBe(200);
    expect(deleted.body.data).toEqual({ deleted: true, goalsDeleted: true });
    expect(server.deleted).toEqual([user.id]);

    // Account, access token, refresh token and Firebase user are all gone.
    expect((await api('/v1/me', undefined, { token: accessToken })).status).toBe(401);
    expect((await api('/v1/token/refresh', { refreshToken })).status).toBe(401);
    expect(firebase.usersByEmail.has('bye@example.com')).toBe(false);
  });

  it('enforces allowed origins and keeps tokens and emails out of logs', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const allowed = await api('/v1/status', undefined, { origin: 'https://app.test' });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://app.test');

    const refused = await api('/v1/status', undefined, { origin: 'https://evil.test' });
    expect(refused.status).toBe(403);

    await newPerson(firebase, 'secret-user@example.com', 'Password123!');
    const allLogs = logSpy.mock.calls.map(call => call.join(' ')).join('\n');
    expect(allLogs).not.toContain('secret-user@example.com');
    expect(allLogs).not.toContain('Password123!');
    expect(allLogs).not.toContain('usr_');
  });
});
