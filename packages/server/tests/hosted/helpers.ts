import { SELF, env } from 'cloudflare:test';
import { importJWK, SignJWT } from 'jose';
import type { GoalNode, Workspace } from '../../src/shared/types.ts';

export const randomUser = (): string => `user_${crypto.randomUUID()}`;

export interface TokenOptions { issuer?: string; audience?: string; expires?: number; key?: string }
export async function tokenFor(user: string, { issuer = env.AUTH_ISSUER!, audience = env.AUTH_AUDIENCE!, expires = 3600, key = env.TEST_PRIVATE_KEY }: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: 'test' }).setSubject(user).setIssuer(issuer).setAudience(audience)
    .setIssuedAt(now - 60).setExpirationTime(now + expires).sign(await importJWK(JSON.parse(key), 'ES256'));
}

export interface Answer { status: number; body: any; headers: Headers }
export async function call(token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const response = await SELF.fetch(`https://core.test/api/${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
}

// One signed-in user with a browser and an agent.
export async function person(user = randomUser()) {
  const token = await tokenFor(user);
  return {
    user, token,
    api: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => call(token, method, path, body, headers),
    save: (revision: number, workspace: Workspace, changes?: unknown) => call(token, 'PUT', 'workspace', { revision, workspace, changes }),
    read: async (): Promise<{ revision: number; workspace: Workspace }> => (await call(token, 'GET', 'workspace')).body,
    tool: async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
      const { result, error } = await env.USERS.get(env.USERS.idFromName(`user:${user}`)).callTool(name, args);
      if (error !== undefined) throw new Error(error);
      return JSON.parse(result!);
    },
  };
}

export const goal = (id: string, title = id, children: GoalNode[] = []) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children } });
