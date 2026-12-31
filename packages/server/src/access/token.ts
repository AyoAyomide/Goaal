// The one place that decides who a request is from. It always comes from here, never from
// the request itself. It works with any sign-in service that signs its tokens with a public key.
// A token of Goaal itself is only read here: the control database says if it works, and whose it is.
import { createLocalJWKSet, createRemoteJWKSet, decodeJwt, errors, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import RefusedError from '../errors/refusedError.ts';
import type { SignIn } from '../config.ts';
import { hashToken, isAccessToken } from '../helpers/@accessToken.ts';
import type { Who } from '../models/sqlite/control-tables.ts';

// Kept between requests, so that the keys are not loaded for each one.
let keys: { from: string; get: JWTVerifyGetKey } | undefined;

function keysOf({ keys: own, keysUrl }: SignIn): JWTVerifyGetKey {
  const from = own ?? keysUrl!;
  if (keys?.from !== from) keys = { from, get: own ? createLocalJWKSet(JSON.parse(own)) : createRemoteJWKSet(new URL(from)) };
  return keys.get;
}

// The keys could not be loaded, which says nothing about the token.
const isOutage = (error: unknown): boolean =>
  !(error instanceof errors.JOSEError) || ['ERR_JOSE_GENERIC', 'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID'].includes(error.code);

// A browser can't send that header with a socket. The token must not be in the address either, which servers log. So it is
// in the list of protocols: [ "goaal-v1", "goaal-auth.<token>" ].
const SOCKET_TOKEN = 'goaal-auth.';
const tokenOf = ({ headers }: Request, isSocket: boolean): string | undefined => isSocket
  ? headers.get('sec-websocket-protocol')?.split(',').map(item => item.trim()).find(item => item.startsWith(SOCKET_TOKEN))?.slice(SOCKET_TOKEN.length)
  : /^Bearer (\S+)$/i.exec(headers.get('authorization') ?? '')?.[1];

// When a sign-in that identityOf() accepted ends. Goaal's own tokens have no time in them.
export function endOf(request: Request, isSocket: boolean): number | undefined {
  const token = tokenOf(request, isSocket);
  return token && !isAccessToken(token) ? decodeJwt(token).exp! * 1000 : undefined;
}

export async function identityOf(request: Request, signIn: SignIn, isSocket = false): Promise<Who> {
  const { issuer, audience } = signIn;
  const token = tokenOf(request, isSocket);
  if (!token) throw new RefusedError(401, 'Sign in first.');
  if (isAccessToken(token)) return { tokenHash: hashToken(token) };
  let subject: string | undefined;
  try {
    const { payload } = await jwtVerify(token, keysOf(signIn), { issuer, audience, algorithms: ['RS256', 'ES256'], requiredClaims: ['sub', 'exp', 'iat'], clockTolerance: 5 });
    subject = payload.sub;
  } catch (error) {
    if (!isOutage(error)) throw new RefusedError(401, 'Your sign-in has ended. Sign in again.');
    console.error('Could not check a sign-in:', (error as Error).name);
    throw new RefusedError(503, 'Could not check your sign-in. Try again soon.');
  }
  if (!subject || subject.length > 128) throw new RefusedError(401, 'Your sign-in has ended. Sign in again.');
  return { provider: issuer, subject };
}
