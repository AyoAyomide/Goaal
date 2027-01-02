// What the goaal command (packages/cli) asks the server to do: any tool that agents have, and what only people do, such
// as sharing and settings. On a computer, node/preview-worker.ts checks who asks. Online, access/signed-in.ts does.
import type { Workspace } from '../shared/types.ts';
import { attachmentFormat, DEFAULT_MAX_FILE_BYTES, formatBytes } from '../shared/attachments.ts';
import { memberProfile } from '../shared/member-profile.ts';
import { resolveTabId } from '../shared/short-ids.ts';
import { personLabel } from '../shared/task-people.ts';
import type { Shares } from '../models/shares.ts';
import RefusedError from '../errors/refusedError.ts';
import { ownerOnly } from './rights.ts';
import { movedNotes, runTool } from './run-tool.ts';
import type { ToolEnv } from './run-tool.ts';
import readBytes from '../routes/middleware/body/readBytes.ts';
import type { Settings, SettingsStore } from '../node/settings.ts';

// An import holds a whole backup, with its images.
const MAX_CALL_BYTES = 256 * 1024 * 1024;

// Goals online have no settings of their own.
export interface CommandEnv extends ToolEnv { shares: Shares; settings?: SettingsStore }
type Input = Record<string, unknown>;
type Command = (env: CommandEnv, input: Input) => unknown;
const text = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined;

// A goal can be named by its ID or the short ID of any task in it. With one goal, it is optional.
async function goalId({ repository }: CommandEnv, value: unknown): Promise<string> {
  const workspace: Workspace = (await repository.read()).workspace ?? { tabs: [] };
  const name = text(value);
  if (!name) {
    if (workspace.tabs.length === 1) return workspace.tabs[0]!.id;
    if (!workspace.tabs.length) throw new Error('No goals yet. Create one first: goaal goal create "My goal"');
    throw new Error('Several goals exist. Pass the goal ID (from goaal list).');
  }
  const id = resolveTabId(workspace, name);
  if (!workspace.tabs.some(tab => tab.id === id)) throw new Error(`Goal not found: ${name}`);
  return id;
}

function settingsOf({ settings }: CommandEnv): SettingsStore {
  if (!settings) throw new Error('goaal config is only for Goaal on this computer. For your name in a shared goal, use: goaal share profile <goal> --name "Sam"');
  return settings;
}

const COMMANDS: Record<string, Command> = {
  // How a file must be sent. Refuses it before the command reads it.
  attachment_format(env, { name, size }) {
    const { encoding } = attachmentFormat(name);
    const maxBytes = env.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    if (Number(size) > maxBytes) throw new Error(`File is too large (${formatBytes(maxBytes)} maximum).`);
    return { encoding };
  },
  person_labels: (_env, { people }) => (people as string[]).map(personLabel),
  settings_read: env => settingsOf(env).read(),
  settings_write: (env, { change }) => settingsOf(env).write(change as Partial<Settings>),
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

// Those that show nothing of the goals, so that everyone in a workspace may use them.
const FOR_ALL = ['attachment_format', 'person_labels'];

// A request is {name, input, ids}. The answer is {result} or {error, code?}, and notes: IDs that have changed.
export async function answerCommand(env: CommandEnv, request: Request, maxBytes = MAX_CALL_BYTES): Promise<{ result?: unknown; error?: string; code?: string; notes: string[] }> {
  const notes: string[] = [];
  try {
    const bytes = await readBytes(request, maxBytes);
    if (!bytes) throw new Error(maxBytes < MAX_CALL_BYTES ? `This is larger than ${maxBytes / 1024 / 1024} MB, the most that this server takes.` : 'This is too large to send to Goaal.');
    const { name, input = {}, ids = [] } = JSON.parse(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)) as { name: string; input?: Input; ids?: unknown[] };
    const isCommand = Object.hasOwn(COMMANDS, name);
    if (isCommand && !FOR_ALL.includes(name) && env.rights && !env.rights.owner) throw ownerOnly('share goals by code', env.rights);
    notes.push(...await movedNotes(env, ids));
    return { result: isCommand ? await COMMANDS[name]!(env, input) : await runTool({ ...env, isCommand: true }, name, input), notes };
  } catch (error) { return { error: error instanceof Error ? error.message : String(error), ...(error instanceof RefusedError && error.code ? { code: error.code } : {}), notes }; }
}
