// What the goaal command (packages/cli) asks this server to do: any tool that agents have, and what
// only people do, such as sharing, settings and pairing. preview-worker.ts checks who asks.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Workspace } from '../shared/types.ts';
import type { Env } from '../types/_interface.ts';
import { attachmentFormat, MAX_IMAGE_BYTES, MAX_TEXT_BYTES } from '../shared/attachments.ts';
import { memberProfile } from '../shared/member-profile.ts';
import { resolveTabId } from '../shared/short-ids.ts';
import { personLabel } from '../shared/task-people.ts';
import { movedNotes, runTool } from '../tools/run-tool.ts';
import readBytes from '../routes/middleware/body/readBytes.ts';
import { createPairing } from './pairing.ts';
import type { Settings } from './settings.ts';

// An import holds a whole backup, with its images.
const MAX_CALL_BYTES = 256 * 1024 * 1024;

type Input = Record<string, unknown>;
type Command = (env: Env, input: Input) => unknown;
const text = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined;

// A goal can be named by its ID or the short ID of any task in it. With one goal, it is optional.
async function goalId({ repository }: Env, value: unknown): Promise<string> {
  const workspace: Workspace = (await repository.read()).workspace ?? { tabs: [] };
  const name = text(value);
  if (!name) {
    if (workspace.tabs.length === 1) return workspace.tabs[0]!.id;
    throw new Error('Several goals exist. Pass the goal ID (from goaal list).');
  }
  const id = resolveTabId(workspace, name);
  if (!workspace.tabs.some(tab => tab.id === id)) throw new Error(`Goal not found: ${name}`);
  return id;
}

const COMMANDS: Record<string, Command> = {
  // How a file must be sent. Refuses it before the command reads it.
  attachment_format(_env, { name, size }) {
    const { kind, encoding } = attachmentFormat(name);
    if (Number(size) > (kind === 'image' ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES)) throw new Error('File is too large. Images: 1 MB; text: 256 KB.');
    return { encoding };
  },
  person_labels: (_env, { people }) => (people as string[]).map(personLabel),
  settings_read: ({ settings }) => settings.read(),
  settings_write: ({ settings }, { change }) => settings.write(change as Partial<Settings>),
  pair: ({ repository }) => createPairing(repository.directory).createCode(),
  unpair: async ({ repository }) => ({ count: await createPairing(repository.directory).revokeAll() }),
  async share_create(env, { goal, relay, chats }) {
    const result = await env.shares.share(await goalId(env, goal), text(relay), { chats: chats !== false });
    return { ...result, note: 'Send the code only to people you trust: anyone with it can read and edit this goal. They join with: goaal share join <code>' };
  },
  share_join: ({ shares }, { code, profile }) => shares.join(text(code) ?? '', profile === undefined ? undefined : memberProfile(profile)),
  share_profile: async (env, { goal, profile }) => env.shares.updateProfile(await goalId(env, goal), memberProfile(profile)),
  share_chats: async (env, { goal, on }) => env.shares.setChats(await goalId(env, goal), on === true),
  async share_relay({ shares }, { relay, reset }) {
    if (reset === true || text(relay)) return shares.setRelay(reset === true ? undefined : text(relay));
    return { relay: (await shares.status()).relay };
  },
  share_status: ({ shares }) => shares.status(),
  share_sync: ({ shares }) => shares.sync(),
  share_members: async (env, { goal }) => env.shares.members(await goalId(env, goal)),
  share_remove: async (env, { goal, member }) => env.shares.remove(await goalId(env, goal), text(member) ?? ''),
  share_stop: async (env, { goal }) => env.shares.stop(await goalId(env, goal)),
  share_leave: async (env, { goal }) => env.shares.leave(await goalId(env, goal)),
};

// What the server logs while it runs a command, such as a damaged file that it left out, is also for the
// person who typed the command. The rest only goes to preview.log.
const said = new AsyncLocalStorage<string[]>();
const log = console.error;
console.error = (...parts: unknown[]) => {
  log(...parts);
  said.getStore()?.push(parts.map(String).join(' '));
};

// POST {name, input, ids}. Answers {result} or {error}, and notes: IDs that have changed, and warnings.
export async function answerCommand(env: Env, request: Request): Promise<Response> {
  const notes: string[] = [];
  return said.run(notes, async () => { try {
    const bytes = await readBytes(request, MAX_CALL_BYTES);
    if (!bytes) throw new Error('This is too large to send to Goaal.');
    const { name, input = {}, ids = [] } = JSON.parse(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)) as { name: string; input?: Input; ids?: unknown[] };
    notes.push(...await movedNotes(env, ids));
    const result = Object.hasOwn(COMMANDS, name) ? await COMMANDS[name]!(env, input) : await runTool(env, name, input);
    return Response.json({ result, notes });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error), notes }); } });
}
