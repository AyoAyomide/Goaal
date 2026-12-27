import type { Command } from 'commander';
import { unmarkMemberId } from './parse.ts';
import { printJson } from './print.ts';
import { createWorkspaceRepository } from '../../core/src/models/workspace-repository.ts';
import { createShares } from '../../core/src/local/share-sync.ts';
import { startPreview } from '../../core/src/local/preview.ts';
import { startRelay } from '../../core/src/local/relay.ts';
import { memberProfile } from '../../core/src/shared/member-profile.ts';
import { resolveTabId } from '../../core/src/shared/short-ids.ts';

export function registerShareCommands(program: Command) {
  const globalOptions = () => program.opts<{ dataDir?: string; port?: number }>();
  const repository = () => createWorkspaceRepository(globalOptions().dataDir);
  const shares = () => createShares(repository());

  // A goal can be named by its tab ID or any task's short ID; with one goal, it is optional.
  async function goal(value: string | undefined): Promise<string> {
    const { workspace } = await repository().read();
    const tabs = workspace?.tabs || [];
    if (!value) {
      if (tabs.length === 1) return tabs[0].id;
      throw new Error('Several goals exist. Pass the goal ID (from goaal list).');
    }
    const id = resolveTabId(workspace ?? { tabs }, value);
    if (!tabs.some(tab => tab.id === id)) throw new Error(`Goal not found: ${value}`);
    return id;
  }

  // Shared goals sync in the background app, so keep it running.
  async function keepSyncing() {
    try { await startPreview({ directory: globalOptions().dataDir }); }
    catch (error) { console.error(`Shared, but the background app could not start (${(error as Error).message}). Run goaal to keep it in sync.`); }
  }

  const share = program.command('share').description('Share a goal with people on other computers, and see who is working on it');
  share.command('create [goalId]').description('Share a goal and print its private share code')
    .option('--relay <url>', 'Relay address for this share (default: goaal share relay, or GOAAL_RELAY_URL); remembered for next time')
    .option('--no-chats', 'Keep the task chats of this goal on this computer')
    .action(async (goalId: string | undefined, options: { relay?: string; chats: boolean }) => {
      const result = await shares().share(await goal(goalId), options.relay, { chats: options.chats });
      await keepSyncing();
      printJson({ ...result, note: 'Send the code only to people you trust: anyone with it can read and edit this goal. They join with: goaal share join <code>' });
    });
  type ProfileOptions = { name?: string; provider?: string };
  const profile = ({ name, provider }: ProfileOptions) => memberProfile({
    name, kind: provider === undefined ? 'person' : 'agent', providerHandle: provider,
  });
  share.command('join <code>').description('Join a goal with a share code or an old share link')
    .option('--name <name>', 'Display name for this goal')
    .option('--provider <handle>', 'Join as an AI agent, for example --name Max --provider codex')
    .action(async (code: string, options: ProfileOptions) => {
      const result = await shares().join(code, options.name === undefined && options.provider === undefined ? undefined : profile(options));
      await keepSyncing();
      printJson(result);
    });
  share.command('profile [goalId]').description('Update your profile on a goal you joined')
    .requiredOption('--name <name>', 'Display name for this goal')
    .option('--provider <handle>', 'AI provider handle, for example codex. Omit for a person.')
    .action(async (goalId: string | undefined, options: ProfileOptions) => {
      printJson(await shares().updateProfile(await goal(goalId), profile(options)));
    });
  share.command('chats <state> [goalId]').description('Turn chat sharing on or off for a goal you shared. on: sends its task chats, with past messages, to everyone who joined. off: new messages stay here; members keep copies they have')
    .action(async (state: string, goalId: string | undefined) => {
      if (state !== 'on' && state !== 'off') throw new Error('Use on or off, for example: goaal share chats off gl_kfm');
      printJson(await shares().setChats(await goal(goalId), state === 'on'));
    });
  share.command('relay [url]').description('Show or set the relay new shares use (existing shares keep theirs)')
    .option('--reset', 'Go back to the default relay')
    .action(async (url: string | undefined, options: { reset?: boolean }) => {
      if (url || options.reset) return printJson(await shares().setRelay(options.reset ? '' : url));
      const { relay } = await shares().status();
      printJson({ relay });
    });
  share.command('status').description('List shared goals and, for goals you shared, how many people joined and are online')
    .action(async () => printJson(await shares().status()));
  share.command('sync').description('Sync shared goals now (the background app also syncs every few seconds)')
    .action(async () => printJson(await shares().sync()));
  share.command('members [goalId]').description('List the people who joined a goal you shared, with their names (when they set one) and member IDs')
    .action(async (goalId: string | undefined) => printJson(await shares().members(await goal(goalId))));
  share.command('remove').argument('<memberId>', '', unmarkMemberId).argument('[goalId]').description('Remove one person from a goal you shared (they keep their copy; to shut them out for good, stop and share again)')
    .action(async (memberId: string, goalId: string | undefined) => printJson(await shares().remove(await goal(goalId), memberId)));
  share.command('stop [goalId]').description('Stop sharing a goal you shared; everyone keeps their own copy')
    .action(async (goalId: string | undefined) => printJson(await shares().stop(await goal(goalId))));
  share.command('leave [goalId]').description('Stop syncing a goal someone shared with you; your copy is kept')
    .action(async (goalId: string | undefined) => printJson(await shares().leave(await goal(goalId))));

  program.command('relay').description('Run a share relay that stores encrypted shared goals (put it behind HTTPS to use it across the internet)')
    .option('--port <number>', 'Port (default 8787)', (value: string) => Number(value))
    .option('--host <address>', 'Address to listen on (use 0.0.0.0 to accept other computers)', '127.0.0.1')
    .option('--relay-dir <directory>', 'Folder for the relay\'s encrypted data', 'goaal-relay-data')
    .action(async (options: { port?: number; host: string; relayDir: string }) => {
      // `--port` is also a top-level option, so it may be parsed there.
      const port = options.port ?? globalOptions().port ?? 8787;
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Port must be a number from 0 to 65535.');
      await startRelay({ port, host: options.host, directory: options.relayDir });
      console.error(`Goaal relay listening on http://${options.host}:${port} (data in ${options.relayDir}). Press Ctrl+C to stop.`);
    });
}
