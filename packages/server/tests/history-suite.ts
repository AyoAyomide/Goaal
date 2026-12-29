// Tests of earlier versions in files. tests/source/one-server.test.ts runs them.
import assert from 'node:assert/strict';
import { goal, guestOf } from './guest-suite.ts';
import type { GuestServer } from './guest-suite.ts';
import { image, imageRecord } from './goal-suite.ts';
import { count, isExact, noise } from './storage-suite.ts';
import type { Guest } from './storage-suite.ts';

export interface HistoryServer extends GuestServer {
  // What the server does by itself, some minutes after a save.
  storeHistory(shardId: string): Promise<void>;
}

const versionsOf = async (guest: Guest): Promise<{ id: string; title: string }[]> => (await guest.api('GET', 'goal-history?goalId=tab_a')).body.versions;
const open = (guest: Guest, id: string) => guest.api('GET', `goal-history?goalId=tab_a&version=${id}`);
const waiting = (server: HistoryServer, guest: Guest) => count(server, guest, 'versions', 'goal IS NOT NULL');
// The files of versions: the server answers with the folder they are in.
const files = async (server: HistoryServer, guest: Guest): Promise<string[]> => (await server.database(guest.shardId, `SELECT file FROM history_files WHERE workspace_id = '${guest.workspaceId}' ORDER BY file`)).map(row => row.file);

export const historyTests: Record<string, (server: HistoryServer) => Promise<void>> = {
  async 'earlier versions go to files, and open and come back from there'(server) {
    const sam = await guestOf(server);
    const { sha256 } = (await sam.api('POST', 'attachments', image())).body;
    await sam.save(0, { id: 'tab_a', tree: { id: 'node_a', title: 'One 👍', notes: noise(5000), attachments: [imageRecord(sha256)], children: [{ id: 'node_x', title: 'Pack' }] } });
    const first = (await sam.api('GET', 'workspace')).body.workspace.tabs[0].tree;
    await sam.save(1, goal('a', 'Two'));
    await sam.save(2, goal('a', 'Three'));
    const [second, original] = await versionsOf(sam) as [{ id: string; title: string }, { id: string; title: string }];
    const before = await Promise.all([second, original].map(async ({ id }) => (await open(sam, id)).body));
    assert.equal(await waiting(server, sam), 2);
    const bytes = await isExact(server, sam);

    await server.storeHistory(sam.shardId);
    assert.equal(await waiting(server, sam), 0);
    assert.ok(await isExact(server, sam) < bytes);
    assert.deepEqual((await versionsOf(sam)).map(version => version.title), ['Two', 'One 👍']);
    assert.deepEqual(await Promise.all([second, original].map(async ({ id }) => (await open(sam, id)).body)), before);
    // Nobody can ask for one as an image.
    for (const file of await files(server, sam)) assert.equal((await sam.api('GET', `attachments/${file}`)).status, 404);

    // From a file, and then from a copy that still waits.
    assert.equal((await sam.api('PUT', 'workspace', { revision: 3, restore: { goalId: 'tab_a', version: original.id } })).status, 200);
    assert.deepEqual((await sam.api('GET', 'workspace')).body.workspace.tabs[0].tree, first);
    assert.equal(await waiting(server, sam), 1);
    const [newest] = await versionsOf(sam) as [{ id: string; title: string }];
    assert.equal(newest.title, 'Three');
    assert.equal((await sam.api('PUT', 'workspace', { revision: 4, restore: { goalId: 'tab_a', version: newest.id } })).status, 200);
    assert.equal((await sam.api('GET', 'workspace')).body.workspace.tabs[0].tree.title, 'Three');
  },
};
