// Workspaces, the people in them, and moving goals between them. What each person may do is checked in models/gateway.ts and
// models/sqlite/people-tables.ts, and not here.
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { Settings } from '../config.ts';
import RefusedError from '../errors/refusedError.ts';
import Echo from '../helpers/@response.ts';
import type { Gateway } from '../models/gateway.ts';
import type { People } from '../models/sqlite/people-tables.ts';
import { ROUTE_PREFIX } from '../routes/path.ts';
import readBytes from '../routes/middleware/body/readBytes.ts';
import type { AppEnv } from './this-computer.ts';

export type WorkspaceUsers = Pick<Gateway, 'workspaces' | 'makeWorkspace' | 'renameWorkspace' | 'deleteWorkspace' | 'people' | 'setPerson' | 'removePerson'
  | 'invite' | 'endInvite' | 'lookAtInvite' | 'acceptInvite' | 'moveGoals' | 'connections' | 'setConnection'>;

// Which of someone's workspaces a request is about, by its ID. Without it: their drafts.
export const WORKSPACE_HEADER = 'Goaal-Workspace';

const LIST = `${ROUTE_PREFIX}/workspaces`;
const ONE = `${LIST}/:id`;
const [PEOPLE, PERSON, INVITES, INVITE] = [`${ONE}/people`, `${ONE}/people/:person`, `${ONE}/invites`, `${ONE}/invites/:invite`];
const [CONNECTIONS, CONNECTION] = [`${ONE}/connections`, `${ONE}/connections/:connection`];
const [LOOK, ACCEPT, MOVE] = [`${ROUTE_PREFIX}/invites/look`, `${ROUTE_PREFIX}/invites/accept`, `${ROUTE_PREFIX}/goals/move`];
export const WORKSPACE_PATHS = [LIST, ONE, PEOPLE, PERSON, INVITES, INVITE, CONNECTIONS, CONNECTION, LOOK, ACCEPT, MOVE];

const MAX_BODY = 256 * 1024;

async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  const bytes = await readBytes(request, MAX_BODY);
  if (!bytes) throw new RefusedError(413, 'The request is too large.');
  try { return Object(JSON.parse(new TextDecoder().decode(bytes))); } catch { throw new RefusedError(400, 'Send JSON.'); }
}

const param = (c: Context<AppEnv>, name: string): string => c.req.param(name) ?? '';

export function workspaceRoutes(app: Hono<AppEnv>, { maxWorkspaces }: Pick<Settings, 'maxWorkspaces'>, users: WorkspaceUsers, signedInMD: MiddlewareHandler<AppEnv>): void {
  const isoTime = (time: number): string => new Date(time).toISOString();
  const peopleView = ({ me, people, invites }: People) => ({
    me,
    people: people.map(person => ({ ...person, joinedAt: isoTime(person.joinedAt) })),
    invites: invites.map(invite => ({ ...invite, createdAt: isoTime(invite.createdAt), expiresAt: isoTime(invite.expiresAt) })),
  });
  for (const path of WORKSPACE_PATHS) app.use(path, signedInMD);

  app.get(LIST, async c => Echo.Passed({ workspaces: await users.workspaces(c.get('who')!), max: maxWorkspaces }));
  app.post(LIST, async c => Echo.Passed({ workspace: await users.makeWorkspace(c.get('who')!, (await bodyOf(c.req.raw)).name) }));
  app.put(ONE, async c => Echo.Passed({ workspace: await users.renameWorkspace(c.get('who')!, param(c, 'id'), (await bodyOf(c.req.raw)).name) }));
  app.delete(ONE, async c => {
    await users.deleteWorkspace(c.get('who')!, param(c, 'id'), (await bodyOf(c.req.raw)).name);
    return Echo.Passed({ deleted: true });
  });

  app.get(PEOPLE, async c => Echo.Passed(peopleView(await users.people(c.get('who')!, param(c, 'id')))));
  app.put(PERSON, async c => Echo.Passed(peopleView(await users.setPerson(c.get('who')!, param(c, 'id'), param(c, 'person'), await bodyOf(c.req.raw)))));
  app.delete(PERSON, async c => {
    await users.removePerson(c.get('who')!, param(c, 'id'), param(c, 'person'));
    return Echo.Passed({ removed: true });
  });
  app.post(INVITES, async c => {
    const { id, code, expiresAt } = await users.invite(c.get('who')!, param(c, 'id'), await bodyOf(c.req.raw));
    return Echo.Passed({ id, code, expiresAt: isoTime(expiresAt) });
  });
  app.delete(INVITE, async c => {
    await users.endInvite(c.get('who')!, param(c, 'id'), param(c, 'invite'));
    return Echo.Passed({ removed: true });
  });
  // What the person's own computers, apps and agents may do there. Those that are not in the list may do what the person may.
  app.get(CONNECTIONS, async c => Echo.Passed({ connections: await users.connections(c.get('who')!, param(c, 'id')) }));
  app.put(CONNECTION, async c => Echo.Passed({ connections: await users.setConnection(c.get('who')!, param(c, 'id'), param(c, 'connection'), await bodyOf(c.req.raw)) }));
  app.post(LOOK, async c => {
    const { expiresAt, ...invite } = await users.lookAtInvite(c.get('who')!, (await bodyOf(c.req.raw)).code);
    return Echo.Passed({ ...invite, expiresAt: isoTime(expiresAt) });
  });
  app.post(ACCEPT, async c => {
    const { code, name } = await bodyOf(c.req.raw);
    return Echo.Passed({ workspace: await users.acceptInvite(c.get('who')!, code, name) });
  });

  app.post(MOVE, async c => Echo.Passed({ moved: await users.moveGoals(c.get('who')!, await bodyOf(c.req.raw)) }));
}
