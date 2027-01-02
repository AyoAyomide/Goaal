// Lets apps such as ChatGPT and Claude ask someone for access to their goals: OAuth, as MCP describes it.
//
//   1. The app asks /mcp, gets a 401, and finds the addresses below in the .well-known files.
//   2. It says its name at /oauth/register, and sends the person to /oauth/authorize.
//   3. That leads to the website, where the person allows it (StartPage.vue). The page asks POST /api/apps for a code,
//      and brings it back to the app.
//   4. The app gets its access at /oauth/token, and renews it there.
//
// Only with GOAAL_MCP_URL. What an app may do, and until when: models/sqlite/app-tables.ts.
import { createHash } from 'node:crypto';
import type { Hono, MiddlewareHandler } from 'hono';
import type { Settings } from '../config.ts';
import RefusedError from '../errors/refusedError.ts';
import { hashToken } from '../helpers/@accessToken.ts';
import Echo from '../helpers/@response.ts';
import type { AppAccess, Gateway } from '../models/gateway.ts';
import { MCP_PATH, ROUTE_PREFIX } from '../routes/path.ts';
import readBytes from '../routes/middleware/body/readBytes.ts';
import { WORKSPACE_HEADER } from './workspaces.ts';
import { AppRequestError, clientIdOf, isForServer, readAppRequest, readClient, returnAddress } from '../shared/app-request.ts';
import type { AppRequest } from '../shared/app-request.ts';
import type { AppEnv } from './this-computer.ts';

export type AppUsers = Pick<Gateway, 'apps' | 'allowApp' | 'endApps' | 'connectApp' | 'renewApp'>;

const MAX_BODY = 32 * 1024;
const [RESOURCE_PATH, SERVER_PATH] = ['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server'];
const [REGISTER_PATH, AUTHORIZE_PATH, TOKEN_PATH] = ['/oauth/register', '/oauth/authorize', '/oauth/token'];
export const APPS_PATH = `${ROUTE_PREFIX}/apps`;
// The ones that an app asks itself.
export const APP_PATHS = [RESOURCE_PATH, RESOURCE_PATH + MCP_PATH, SERVER_PATH, REGISTER_PATH, AUTHORIZE_PATH, TOKEN_PATH];

// What an app may do. There is only one choice, so whatever an app asks for, it gets this. Apps such
// as ChatGPT expect a server to name it.
const SCOPE = 'goals';

// The address of MCP, which people give to their app.
export const mcpAddress = ({ mcpUrl }: Pick<Settings, 'mcpUrl'>): string | null => mcpUrl ? mcpUrl + MCP_PATH : null;
// Sent with a 401, so that an app knows where to ask for access.
export const askForAccess = (mcpUrl: string): string => `Bearer resource_metadata="${mcpUrl}${RESOURCE_PATH}${MCP_PATH}", scope="${SCOPE}"`;

// Only the app that asked can use the code: it must know the secret behind `challenge`.
const bindingOf = (clientId: string, redirect: string, challenge: string): string => JSON.stringify([clientId, redirect, challenge]);
const wrong = (error: string, description: string): Response => Echo.Json(400, { error, error_description: description });

async function readText(request: Request): Promise<string> {
  const bytes = await readBytes(request, MAX_BODY);
  if (!bytes) throw new RefusedError(413, 'The request is too large.');
  return new TextDecoder().decode(bytes);
}
function parse(text: string): Record<string, unknown> {
  try { return Object(JSON.parse(text)); } catch { return {}; }
}

const escaped = (text: string): string => text.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
function wayBack(problem: string, redirect: string, url: string): Response {
  const { protocol, host } = new URL(redirect);
  const place = escaped(host && /^https?:$/.test(protocol) ? host : `${protocol}//${host}`);
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Could not connect the app</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color-scheme:light dark}a{display:inline-block;padding:.5rem 1rem;border:1px solid;border-radius:.5rem;color:inherit;text-decoration:none;overflow-wrap:anywhere}</style>
<h1>Could not connect the app</h1><p>${escaped(problem)}</p><p>Only go back if you came from this site or app:</p><p><a href="${escaped(url)}" rel="noreferrer">Go back to ${place}</a></p></html>`, {
    status: 400,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'", 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' },
  });
}

export function appRoutes(app: Hono<AppEnv>, { allowedOrigins, apps: { accessTime } }: Settings, mcpUrl: string, users: AppUsers, signedInMD: MiddlewareHandler<AppEnv>): void {
  const address = mcpUrl + MCP_PATH;
  const isoTime = (time: number): string => new Date(time).toISOString();

  // `resource` must be what the app was given.
  const resource = (name: string) => () => Echo.Passed({ resource: name, authorization_servers: [mcpUrl], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: 'Goaal' });
  app.get(RESOURCE_PATH + MCP_PATH, resource(address));
  app.get(RESOURCE_PATH, resource(address));
  app.get(SERVER_PATH, () => Echo.Passed({
    issuer: mcpUrl,
    authorization_endpoint: mcpUrl + AUTHORIZE_PATH,
    token_endpoint: mcpUrl + TOKEN_PATH,
    registration_endpoint: mcpUrl + REGISTER_PATH,
    scopes_supported: [SCOPE],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
  }));

  app.post(REGISTER_PATH, async c => {
    const { client_name: name, redirect_uris: redirects } = parse(await readText(c.req.raw));
    const client = readClient({ name, redirects });
    if (!client) return wrong('invalid_redirect_uri', 'redirect_uris must be https:// addresses, or on http://localhost or http://127.0.0.1.');
    return Echo.Json(201, {
      client_id: clientIdOf(client), client_name: client.name, redirect_uris: client.redirects,
      token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: SCOPE,
    });
  });

  app.get(AUTHORIZE_PATH, c => {
    const query = new URL(c.req.url).searchParams;
    try { readAppRequest(query, address); } catch (error) {
      if (!(error instanceof AppRequestError)) throw error;
      if (!error.back) return c.text(error.message, 400);
      // Anyone can make such a link, to any site. So the person sees where it goes before they go there.
      return wayBack(error.message, error.back.redirect, returnAddress(error.back, mcpUrl, { error: error.code, error_description: error.message }));
    }
    // After the #, so that it does not get in the logs of the website.
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    return c.redirect(`${allowedOrigins[0]}/#connect=${query}`);
  });

  app.post(TOKEN_PATH, async c => {
    const sent = new URLSearchParams(await readText(c.req.raw));
    const get = (name: string): string => sent.get(name) ?? '';
    if (!isForServer(sent.get('resource'), address)) return wrong('invalid_target', 'The resource is another server.');
    let access: AppAccess | null;
    if (get('grant_type') === 'authorization_code') {
      const challenge = createHash('sha256').update(get('code_verifier')).digest('base64url');
      access = await users.connectApp(get('code'), bindingOf(get('client_id'), get('redirect_uri'), challenge));
    } else if (get('grant_type') === 'refresh_token') access = await users.renewApp(get('refresh_token'), hashToken(get('client_id')));
    else return wrong('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token.');
    if (!access) return wrong('invalid_grant', 'This access has ended. Connect to Goaal again.');
    return Echo.Passed({ access_token: access.access, token_type: 'Bearer', expires_in: accessTime / 1000, refresh_token: access.renew, scope: SCOPE });
  });

  // For the website, with the person's own access.
  app.get(APPS_PATH, signedInMD, async c => Echo.Passed({ apps: (await users.apps(c.get('who')!)).map(one => ({ ...one, since: isoTime(one.since), usedAt: isoTime(one.usedAt) })) }));
  app.post(APPS_PATH, signedInMD, async c => {
    const { request } = parse(await readText(c.req.raw));
    let asked: AppRequest;
    try { asked = readAppRequest(new URLSearchParams(typeof request === 'string' ? request : ''), address); } catch (error) {
      if (error instanceof AppRequestError) throw new RefusedError(400, error.message);
      throw error;
    }
    const { clientId, name, host, redirect, challenge } = asked;
    const { code } = await users.allowApp(c.get('who')!, { clientHash: hashToken(clientId), name, host }, bindingOf(clientId, redirect, challenge), c.req.header(WORKSPACE_HEADER) || undefined);
    return Echo.Passed({ url: returnAddress(asked, mcpUrl, { code }) });
  });
  app.delete(APPS_PATH, signedInMD, async c => {
    await users.endApps(c.get('who')!);
    return Echo.Passed({ ended: true });
  });
  app.delete(`${APPS_PATH}/:id`, signedInMD, async c => {
    await users.endApps(c.get('who')!, c.req.param('id'));
    return Echo.Passed({ ended: true });
  });
}
