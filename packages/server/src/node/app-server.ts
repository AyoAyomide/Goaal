// Gives the server (app.ts) what it works on, on Node.js: the data folder and the built web app.
// Started by preview-worker.ts.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from '../app.ts';
import type { Users } from '../access/signed-in.ts';
import type { Computer } from '../access/this-computer.ts';
import { DEFAULT_APP_PORT, readSettings } from '../config.ts';
import type { Settings } from '../config.ts';
import { bindings } from '../routes/router.ts';
import createRoutes from '../routes/routes.ts';
import { answerNode, createEnv } from './api.ts';
import type { JsonEvents } from './json-events.ts';
import { createPairing } from './pairing.ts';
import { fromRoot } from './paths.ts';
import { createWebApp } from './web-app.ts';

export const DIST_DIRECTORY = fromRoot('dist');

export type AppHandler = (req: IncomingMessage, res: ServerResponse) => void;

export interface AppHandlerOptions {
  settings?: Settings;
  directory?: string;
  distDirectory?: string;
  port?: number;
  events?: JsonEvents;
  // Needed with sign-in: see databases.ts.
  users?: Users;
}

function computer(directory: string | undefined, port: number, events?: JsonEvents): Computer {
  const env = createEnv(directory);
  const routes = createRoutes();
  return {
    port, events,
    hostedOrigin: () => env.settings.hostedOrigin(),
    pairing: createPairing(env.repository.directory),
    answer: (request, caller) => routes.fetch(request, bindings(env, caller)),
  };
}

export function createAppHandler({ settings = readSettings({}), directory, distDirectory = DIST_DIRECTORY, port = DEFAULT_APP_PORT, events, users }: AppHandlerOptions = {}): AppHandler {
  const app = createApp(settings, { webApp: createWebApp(distDirectory), ...(settings.signIn ? { users } : { computer: computer(directory, port, events) }) });
  return (req, res) => { void answerNode(req, res, request => app.fetch(request, { req, res })); };
}
