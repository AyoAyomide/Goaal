// The goals of the one person who uses Goaal without sign-in. They are in the same databases as those of
// people who sign in, and are asked for in the same way: the control database says where they are.
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readSettings } from '../config.ts';
import type { Kept, MessageLimits, Settings } from '../config.ts';
import type { Agents } from '../models/agents.ts';
import type { ChatRepository } from '../models/chat-repository.ts';
import { errorCode, exists, writeAtomic } from '../models/files.ts';
import type { GoalRepository } from '../models/goal-rules.ts';
import { layoutOf, WORKSPACE_FILE } from '../models/old-data/read-old-data.ts';
import type { Place } from '../models/shard.ts';
import { newId } from '../models/sqlite/control-tables.ts';
import type { Identity } from '../models/sqlite/control-tables.ts';
import { loadWorkspace } from '../models/sqlite/load-workspace.ts';
import { attachmentLists, isMissing } from '../models/stored-images.ts';
import { isStoredImage, MAX_GOAL_BYTES } from '../shared/attachments.ts';
import type { Attachment, Tab } from '../shared/types.ts';
import { missingDatabase, openDatabases } from './databases.ts';
import type { OpenDatabases } from './databases.ts';
import { moveOldData } from './move-old-data.ts';
import type { NewHome } from './move-old-data.ts';
import { dataFolder } from './paths.ts';

export const OWNER: Identity = { provider: 'this-computer', subject: 'owner' };
// While older data moves: the workspace that it goes to.
const MOVING_FILE = 'moving.json';

export interface OwnRepository extends GoalRepository { directory: string }
export interface OwnGoals {
  directory: string;
  maxFileBytes: number;
  messages: MessageLimits;
  repository: OwnRepository;
  chats: ChatRepository;
  agents: Agents;
  // Opens the goals now, and moves older data first. Every call below does that too when it is needed, so
  // when this fails, each of them says why, until someone has repaired it.
  open(): Promise<void>;
  // Numbers that rise with every save. Fails while the goals can't be opened.
  changes(): Promise<ReturnType<Place['changes']>>;
  // Opens a socket that tells a page about changes: models/news.ts.
  listen(): Promise<Response>;
  close(): void;
}
export interface OwnGoalsOptions {
  settings?: Settings;
  // What a person should know, such as a goal that is too big.
  say?(message: string): void;
  // Data of an older Goaal is being moved, which can take a while.
  onMove?(): void;
}

// The goals that are shared now.
async function sharedGoals(directory: string): Promise<Set<string>> {
  try {
    const { shares } = JSON.parse(await readFile(join(directory, 'shares.json'), 'utf8')) as { shares?: { tabId: string }[] };
    return new Set((shares ?? []).map(entry => entry.tabId));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return new Set();
    throw error;
  }
}

// What a move of older data needs from the new databases.
function newHome(directory: string, databases: OpenDatabases, kept: Kept, say: (message: string) => void): NewHome {
  const note = join(directory, MOVING_FILE);
  let target = '';
  const readNote = async (): Promise<{ workspaceId: string; shardId: string } | null> => JSON.parse(await readFile(note, 'utf8').catch(error => { if (errorCode(error) === 'ENOENT') return 'null'; throw error; }));
  return {
    isMoved: () => databases.control().find(OWNER).no !== 'new',
    async clear() {
      const moving = await readNote();
      if (!moving) return;
      if (!databases.isKnown(moving.workspaceId)) {
        databases.shard(moving.shardId).dropWorkspace(moving.workspaceId, 0);
        await databases.contents.deleteAll(moving.workspaceId);
      }
      await rm(note, { force: true });
    },
    async begin() {
      const workspaceId = newId('w');
      target = databases.control().shardForNew();
      await writeAtomic(note, JSON.stringify({ workspaceId, shardId: target }));
      return workspaceId;
    },
    contents: databases.contents,
    load(workspaceId, data, files) { loadWorkspace(databases.database(target), workspaceId, data, files, kept); },
    switchTo(workspaceId) { if (!databases.control().add(OWNER, workspaceId, target)) throw new Error('other goals are there already'); },
    startEmpty: () => databases.gateway.find(OWNER),
    restore: tabs => onOwn(databases, async ({ repository }) => {
      await dropMissingImages(repository, tabs, say);
      await repository.update(workspace => { workspace.tabs = structuredClone(tabs); });
    }),
  };
}

// Calls `action` with the goals where they are now.
async function onOwn<T>({ gateway, shard }: OpenDatabases, action: (place: Place) => Promise<T>): Promise<T> {
  const { access, shardId } = await gateway.find(OWNER);
  return shard(shardId).use(access, action);
}

// A backup has only the names of its images. One that is gone must not stop the rest.
async function dropMissingImages({ attachments }: GoalRepository, tabs: Tab[], say: (message: string) => void): Promise<void> {
  const isThere = (file: Attachment): Promise<boolean> => !isStoredImage(file) ? Promise.resolve(true)
    : attachments.read(file.sha256).then(() => true, error => { if (isMissing(error)) return false; throw error; });
  for (const node of attachmentLists(...tabs.map(tab => tab.tree))) {
    const there = await Promise.all(node.attachments.map(isThere));
    for (const [index, file] of node.attachments.entries()) if (!there[index]) say(`The image "${file.name}" of the task "${node.title.slice(0, 80)}" is not stored anymore, so it was left out.`);
    node.attachments = node.attachments.filter((_file, index) => there[index]);
  }
}

export function createOwnGoals(folder?: string, { settings = readSettings({}), say = console.error, onMove }: OwnGoalsOptions = {}): OwnGoals {
  const directory = dataFolder(folder);
  let databases: OpenDatabases | undefined;
  let closed = false;

  // Someone can copy a backup over workspace.json while Goaal runs.
  const signature = async (): Promise<string> => {
    const info = await stat(join(directory, WORKSPACE_FILE), { bigint: true }).catch(error => { if (errorCode(error) === 'ENOENT') return null; throw error; });
    return info ? `${info.ino}:${info.size}:${info.mtimeNs}` : '';
  };
  let seen: string | undefined;
  // The one that was tried last, also when that failed.
  let tried: string | undefined;
  let opening: Promise<void> | undefined;
  async function prepare(): Promise<void> {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    tried = await signature();
    if (!databases) {
      // First, so that a folder that this Goaal can't use stays as it is.
      if (await layoutOf(directory) === 'moved' && !await exists(join(directory, 'control.db'))) throw missingDatabase(join(directory, 'control.db'));
      if (closed) throw new Error('Goaal is stopping.');
      databases = openDatabases(directory, settings);
      databases.tidyDaily();
    }
    await moveOldData(directory, newHome(directory, databases, settings.kept, say), { say, onStart: onMove, maxGoalBytes: MAX_GOAL_BYTES });
    tried = seen = await signature();
  }
  async function open(): Promise<void> {
    if (databases && await signature() === seen) return;
    await (opening ??= prepare().finally(() => { opening = undefined; }));
  }

  // The same methods, each on the goals where they are now.
  const forward = <T extends object, Name extends keyof T>(from: (place: Place) => T, ...names: Name[]): Pick<T, Name> => Object.fromEntries(names.map(name => [name, async (...args: unknown[]) => {
    await open();
    return onOwn(databases!, place => (from(place)[name] as (...args: unknown[]) => Promise<unknown>)(...args));
  }])) as Pick<T, Name>;
  const repository: OwnRepository = {
    directory,
    ...forward((place): GoalRepository => place.repository, 'read', 'readSince', 'update', 'compareAndSwap', 'goalHistory', 'restoreGoal'),
    attachments: forward(place => place.repository.attachments, 'save', 'read', 'inline', 'inlineWorkspace'),
  };
  return {
    directory, maxFileBytes: settings.maxFileBytes, messages: settings.messages, repository, open,
    agents: forward((place): Agents => place.agents, 'note', 'list'),
    close() {
      closed = true;
      databases?.close();
    },
    chats: {
      workspace: repository, now: Date.now, directory,
      // `sharedIds` stays set after sharing ends, and so do the tasks of others. Unreadable sharing
      // settings count as shared.
      mayHoldOthersTasks: async goal => goal.tree?.sharedIds === true || await sharedGoals(directory).then(goals => goals.has(goal.id), () => true),
      ...forward((place): ChatRepository => place.chats, 'readGoal', 'readGoalTeam', 'readGoalShared', 'readPage', 'readSaves', 'goalIds', 'readAll', 'find', 'readThread', 'search', 'change'),
    },
    async changes() {
      // Asked all the time, so what failed is not tried again here.
      if (await signature() !== tried) await open();
      if (!databases || seen === undefined) throw new Error('The goals are not open.');
      return onOwn(databases, async place => place.changes());
    },
    async listen() {
      await open();
      return databases!.gateway.listen(OWNER);
    },
  };
}

export async function openOwnGoals(folder?: string, options?: OwnGoalsOptions): Promise<OwnGoals> {
  const goals = createOwnGoals(folder, options);
  try { await goals.open(); }
  catch (error) { goals.close(); throw error; }
  return goals;
}
