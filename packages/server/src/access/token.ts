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

// Namespace CLI device/sid connection IDs so they can never collide with `agents` or `app_*`.
export const CLI_CONNECTION = 'cli_';
const tokenOf = (request: Request): string | undefined => /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];

// A browser can't send that header with a socket. So a page asks for a ticket that works once, and sends it in the list of
// protocols: [ "goaal-v1", "goaal-ticket.<ticket>" ]. Never the sign-in itself, which a log of that header would keep.
const SOCKET_TICKET = 'goaal-ticket.';
export const ticketOf = ({ headers }: Request): string | undefined =>
  headers.get('sec-websocket-protocol')?.split(',').map(item => item.trim()).find(item => item.startsWith(SOCKET_TICKET))?.slice(SOCKET_TICKET.length);

// When a sign-in that identityOf() accepted ends. Goaal's own tokens have no time in them.
export function endOf(request: Request): number | undefined {
  const token = tokenOf(request);
  return token && !isAccessToken(token) ? decodeJwt(token).exp! * 1000 : undefined;
}

export async function identityOf(request: Request, signIn: SignIn): Promise<Who> {
  const { issuer, audience, name } = signIn;
  const token = tokenOf(request);
  if (!token) throw new RefusedError(401, 'Sign in first.');
  if (isAccessToken(token)) return { tokenHash: hashToken(token) };
  let subject: string | undefined;
  let isCommand = false;
  let computer: string | undefined;
  try {
    const { payload } = await jwtVerify(token, keysOf(signIn), { issuer, audience, algorithms: ['RS256', 'ES256'], requiredClaims: ['sub', 'exp', 'iat'], clockTolerance: 5 });
    subject = payload.sub;
    // packages/auth says so in the tokens that it gives to the goaal command.
    isCommand = payload.kind === 'cli';
    // And which computer it is on: what the person sees in their list, and can give less access. `device` stays the same
    // when the computer connects again, and `sid` does not. An older sign-in service has only that one.
    const device = payload.device ?? payload.sid;
    if (isCommand && typeof device === 'string' && device.length > 0 && device.length <= 124) computer = CLI_CONNECTION + device;
  } catch (error) {
    if (!isOutage(error)) throw new RefusedError(401, 'Your sign-in has ended. Sign in again.');
    console.error('Could not check a sign-in:', (error as Error).name);
    throw new RefusedError(503, 'Could not check your sign-in. Try again soon.');
  }
  if (!subject || subject.length > 128) throw new RefusedError(401, 'Your sign-in has ended. Sign in again.');
  return { provider: name, subject, ...(isCommand ? { isCommand } : {}), ...(computer === undefined ? {} : { computer }) };
}
