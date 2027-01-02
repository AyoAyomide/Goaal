import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

// Rejects disallowed browser origins and answers CORS preflight requests.
export default (c: RouteContext): Response | void => {
  const origin = c.request.headers.get('origin');
  const { allowedOrigins } = c.locals.config;
  if (origin && !allowedOrigins.includes(origin)) {
    return Echo.Error(403, 'origin not allowed');
  }
  if (c.request.method === 'OPTIONS') {
    const headers = new Headers({
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
    });
    if (origin) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Credentials', 'true');
    }
    return new Response(null, { status: 204, headers });
  }
};
