// Answers a browser with its tokens: the refresh token goes in a cookie, and never in the answer itself.
import type { ServiceConfigShape } from '../../constants/config.ts';
import { refreshCookie } from '../../helpers/@cookies.ts';
import Echo from '../../helpers/@response.ts';
import type { TokenBundle } from '../../models/account/authStore.ts';
import type { StoreResult } from '../../types/_interface.ts';

export default function browserTokens(config: ServiceConfigShape, { status, data, errors }: StoreResult<TokenBundle>): Response {
  if (!data) return Echo.Error(status, errors);
  const { refreshToken, ...shown } = data;
  const response = Echo.Passed(shown);
  response.headers.append('Set-Cookie', refreshCookie(config, data.sessionId, refreshToken));
  return response;
}
