// Goaal's own access tokens, for whoever has no sign-in. Only the hash is ever stored: someone who reads the
// control database can't use it. The token is random and long, so a plain hash is enough.
import { createHash, randomBytes } from 'node:crypto';

const PREFIX = 'goaal_';

export const newAccessToken = (): string => PREFIX + randomBytes(32).toString('base64url');
export const isAccessToken = (token: string): boolean => token.startsWith(PREFIX);
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
