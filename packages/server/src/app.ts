// The Goaal server. The settings (config.ts) decide who may use it:
//
//   without sign-in   one person, on this computer only   access/this-computer.ts
//   with sign-in      many people, each with their goals   access/signed-in.ts
//
// It runs on Node.js (node/) and on Cloudflare (cloudflare/). Those two only start it and open SQLite.
import { Hono } from 'hono';
import type { Settings } from './config.ts';
import { signedIn } from './access/signed-in.ts';
import type { Users } from './access/signed-in.ts';
import { thisComputer } from './access/this-computer.ts';
import type { AppEnv, Computer } from './access/this-computer.ts';

export interface Parts {
  // The goals of one user, when sign-in is on.
  users?: Users;
  // The goals of this computer, when it is off.
  computer?: Computer;
  // The web app's files.
  webApp?: (request: Request) => Promise<Response>;
}

export function createApp(settings: Settings, { users, computer, webApp }: Parts): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  if (settings.signIn) signedIn(app, settings, settings.signIn, users!);
  else if (computer) thisComputer(app, computer);
  else throw new Error('This server is on the internet, so it needs sign-in. Set GOAAL_AUTH=openid.');
  if (webApp) app.all('*', c => webApp(c.req.raw));
  return app;
}
