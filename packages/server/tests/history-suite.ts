// The same tests of earlier versions in files, on Node.js (tests/source/one-server.test.ts) and on Cloudflare's runtime
// (tests/cloudflare/one-server.test.ts).
import assert from 'node:assert/strict';
import { goal, guestOf } from './guest-suite.ts';
import type { GuestServer } from './guest-suite.ts';
import { image, imageRecord } from './goal-suite.ts';
import { count, isExact, withField, noise, revisionOf } from './storage-suite.ts';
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

  async 'the file of a version that is removed goes too, and so do those of a guest who is gone'(server) {
    const sam = await guestOf(server);
    await sam.save(0, goal('a', '0'));
    for (let index = 1; index <= 15; index++) await sam.save(index, goal('a', String(index)));
    await server.storeHistory(sam.shardId);
    const old = await files(server, sam);
    assert.equal(old.length, 15);
    for (let index = 16; index <= 25; index++) await sam.save(index, goal('a', String(index)));
    await server.storeHistory(sam.shardId);
    const now = await files(server, sam);
    assert.deepEqual([now.length, now.filter(file => old.includes(file)).length], [20, 10]);
    for (const { id, title } of await versionsOf(sam)) assert.equal((await open(sam, id)).body.tree.title, title);
    await isExact(server, sam);

    await sam.waitDays(8);
    await server.removeGuests();
    assert.deepEqual([await server.fileNames(sam.workspaceId), await files(server, sam)], [[], []]);
  },

  async 'history has its own limit, and leaves the room for goals alone'(server) {
    const sam = await guestOf(server);
    // About 110 KB for each version: 1.6 MB in all, with 1 MB of history and 0.5 MB in the database.
    for (let index = 0; index <= 15; index++) {
      assert.equal((await sam.save(await revisionOf(sam), withField('a', noise(200_000), String(index)))).status, 200);
      if (index % 2) await server.storeHistory(sam.shardId);
    }
    const versions = await versionsOf(sam);
    assert.deepEqual(versions.map(version => version.title), versions.map((_, index) => String(14 - index)), 'the newest are left');
    const [{ bytes }] = await server.database(sam.shardId, `SELECT sum(size) AS bytes FROM history_files WHERE workspace_id = '${sam.workspaceId}' AND unused_since IS NULL`);
    assert.ok(bytes <= 1024 * 1024 && bytes > 700_000, String(bytes));
    for (const { id, title } of versions) assert.equal((await open(sam, id)).body.tree.title, title);
    // More history than fits in the database, and still room for a goal. Only the new version has no room there, and
    // what is in files does not go for that.
    assert.equal((await sam.save(await revisionOf(sam), withField('a', noise(200_000), '15'), withField('b', noise(250_000)))).status, 200);
    const left = (await versionsOf(sam)).map(version => version.title);
    assert.deepEqual(left, versions.map(version => version.title).slice(0, left.length));
    assert.ok(left.length >= versions.length - 1, String(left.length));
    await isExact(server, sam);
  },
};
