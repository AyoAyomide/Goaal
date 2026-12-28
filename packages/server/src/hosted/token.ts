// The one place that decides who a request is from. The user ID always comes from here, never from
// the request itself. It works with any sign-in service that signs its tokens with a public key.
import { createLocalJWKSet, createRemoteJWKSet, errors, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import RefusedError from '../errors/refusedError.ts';
import type { HostedEnv } from './config.ts';

// Kept between requests, so that the keys are not loaded for each one.
let keys: { from: string; get: JWTVerifyGetKey } | undefined;

function keysOf({ AUTH_KEYS, AUTH_KEYS_URL }: HostedEnv): JWTVerifyGetKey {
  const from = AUTH_KEYS || AUTH_KEYS_URL!;
  if (keys?.from !== from) keys = { from, get: AUTH_KEYS ? createLocalJWKSet(JSON.parse(AUTH_KEYS)) : createRemoteJWKSet(new URL(from)) };
  return keys.get;
}

// The keys could not be loaded, which says nothing about the token.
const isOutage = (error: unknown): boolean =>
  !(error instanceof errors.JOSEError) || ['ERR_JOSE_GENERIC', 'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID'].includes(error.code);

export async function userIdOf(request: Request, env: HostedEnv): Promise<string> {
  const { AUTH_ISSUER: issuer, AUTH_AUDIENCE: audience } = env;
  if (!issuer || !audience || !(env.AUTH_KEYS || env.AUTH_KEYS_URL)) {
    console.error('Sign-in is not set up. Set AUTH_ISSUER, AUTH_AUDIENCE, and AUTH_KEYS_URL or AUTH_KEYS.');
    throw new RefusedError(503, 'Sign-in is not set up on this server.');
  }
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) throw new RefusedError(401, 'Sign in first.');
  let subject: string | undefined;
  try {
    const { payload } = await jwtVerify(token, keysOf(env), { issuer, audience, algorithms: ['RS256', 'ES256'], requiredClaims: ['sub', 'exp', 'iat'], clockTolerance: 5 });
    subject = payload.sub;
  } catch (error) {
    if (!isOutage(error)) throw new RefusedError(401, 'Your sign-in has ended. Sign in again.');
    console.error('Could not check a sign-in:', (error as Error).name);
    throw new RefusedError(503, 'Could not check your sign-in. Try again soon.');
  }
  if (!subject || subject.length > 128) throw new RefusedError(401, 'Your sign-in has ended. Sign in again.');
  return subject;
}
