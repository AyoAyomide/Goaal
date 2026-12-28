#!/usr/bin/env node
import { Command } from 'commander';
import { readFile } from 'node:fs/promises';
import { createWorkspaceRepository } from '../../server/src/models/workspace-repository.ts';
import { personLabel } from '../../server/src/shared/task-people.ts';
import { RULE_USER } from '../../server/src/shared/task-rules.ts';
import { callGoalTool } from '../../server/src/tools/goal-tools.ts';
import { createChatRepository } from '../../server/src/models/chat-repository.ts';
import { callGoalToolWithChats } from '../../server/src/tools/chat-tools.ts';
import { startPreview, stopPreview, previewStatus, openPreview, parsePort } from '../../server/src/local/preview.ts';
import { listenEvents } from '../../server/src/local/listen-events.ts';
import { registerChatCommands } from './chat-commands.ts';
import { registerWorkCommands } from './work-commands.ts';
import { registerAttachmentCommands } from './attachment-commands.ts';
import { registerShareCommands } from './share-commands.ts';
import { registerInstallCommands } from './install-commands.ts';
import { registerHelp, unknownCommand } from './help.ts';
import { VERSION } from '../../server/src/local/version.ts';
import { isShortId, movedIdNotes } from '../../server/src/shared/short-ids.ts';
import { createPairing } from '../../server/src/local/pairing.ts';
import { createSettings } from '../../server/src/local/settings.ts';
import type { GoalSummary } from '../../server/src/tools/goal-tools.ts';
import { markMemberId, wholeNumber, userFile } from './parse.ts';
import { print, printJson, write } from './print.ts';

interface GlobalOptions { dataDir?: string; port?: number; open: boolean }
interface LaunchOptions { port?: number; open?: boolean; hosted?: boolean; local?: boolean }
interface TabOption { tab?: string }
interface CompletionOptions { done?: boolean; undone?: boolean }

const program = new Command()
  .name('goaal')
  .description('Plan your goals as a map of small steps. Run goaal on its own to open the app.')
  .version(VERSION)
  .configureOutput({ writeOut: write })
  .option('--data-dir <directory>', 'Use another workspace folder (or set GOAAL_DATA_DIR)')
  .option('--port <number>', 'Web preview port (default: GOAAL_APP_PORT or 4317)', parsePort)
  .option('--no-open', 'Start the web preview without opening a browser');

async function launch(options: LaunchOptions) {
  if (options.hosted && options.local) throw new Error('Use either --hosted or --local.');
  const directory = program.opts<GlobalOptions>().dataDir;
  const state = await startPreview({ directory, port: options.port });
  print(`Goaal ${state.alreadyRunning ? 'is already running' : 'is running in the background'} at ${state.url}`);
  if (state.updated) print('An older Goaal was still running. This version replaced it.');
  print('Use goaal status to check it, or goaal stop to shut it down.');
  if (options.open === false) return;
  const settings = await createSettings(createWorkspaceRepository(directory).directory).read();
  const hosted = options.hosted || (!options.local && settings.open === 'hosted');
  // The hosted site gets a one-time pairing code in the #fragment, which browsers never send to it.
  const url = hosted ? await pairingLink(directory, state.url, settings.hostedUrl) : state.url;
  try { await openPreview(url); }
  catch { console.error(`Could not open a browser. Open ${hosted ? settings.hostedUrl : state.url} yourself.`); }
}

async function pairingLink(directory: string | undefined, localUrl: string, hostedUrl: string): Promise<string> {
  const { code } = await createPairing(createWorkspaceRepository(directory).directory).createCode();
  return `${hostedUrl}#pair=${code}&port=${new URL(localUrl).port}`;
}

const launchOptions = (command: Command) => command
  .option('--hosted', 'Open the hosted web app (it uses the goals on this computer)')
  .option('--local', 'Open this computer\u2019s copy of the web app');
program.action(() => program.args.length ? unknownCommand(program) : launch(program.opts<GlobalOptions>()));
launchOptions(program.command('start').alias('preview').description('Start the background app and open the web app (goaal config set open hosted|local picks which)')
  .option('--port <number>', 'Web preview port', parsePort)
  .option('--no-open', 'Do not open a browser'))
  .action((options: { port?: number; open: boolean; hosted?: boolean; local?: boolean }) => launch({ ...options, port: options.port ?? program.opts<GlobalOptions>().port, open: options.open && program.opts<GlobalOptions>().open }));

program.command('pair').description('Pair a browser with this computer\u2019s Goaal so the hosted web app can use your goals')
  .option('--open', 'Open the hosted web app with the code filled in')
  .action(async (options: { open?: boolean }) => {
    const directory = program.opts<GlobalOptions>().dataDir;
    const state = await startPreview({ directory, port: program.opts<GlobalOptions>().port });
    const settings = await createSettings(createWorkspaceRepository(directory).directory).read();
    const link = await pairingLink(directory, state.url, settings.hostedUrl);
    const code = /#pair=([^&]+)/.exec(link)![1];
    print(`Pairing code: ${code} (works once, for 10 minutes)`);
    print(`Or open: ${link}`);
    if (options.open) await openPreview(link).catch(() => console.error('Could not open a browser.'));
  });
program.command('unpair').description('Unpair every browser; the hosted web app must pair again')
  .action(async () => {
    const count = await createPairing(createWorkspaceRepository(program.opts<GlobalOptions>().dataDir).directory).revokeAll();
    print(`Unpaired ${count} browser${count === 1 ? '' : 's'}.`);
  });

const config = program.command('config').description('Show or change settings: open (hosted or local), hosted-url, name');
const settingsStore = () => createSettings(createWorkspaceRepository(program.opts<GlobalOptions>().dataDir).directory);
const SETTING_KEYS: Record<string, 'open' | 'hostedUrl' | 'name'> = { open: 'open', 'hosted-url': 'hostedUrl', name: 'name' };
config.command('get [key]').description('Show one setting, or all of them').action(async (key?: string) => {
  const settings = await settingsStore().read();
  if (!key) { printJson(settings); return; }
  if (!SETTING_KEYS[key]) throw new Error(`Unknown setting ${key}. Use: ${Object.keys(SETTING_KEYS).join(', ')}`);
  print(settings[SETTING_KEYS[key]] ?? '');
});
config.command('set <key> <value>').description('Change a setting, such as: open local, or name "Sam"').action(async (key: string, value: string) => {
  if (!SETTING_KEYS[key]) throw new Error(`Unknown setting ${key}. Use: ${Object.keys(SETTING_KEYS).join(', ')}`);
  printJson(await settingsStore().write({ [SETTING_KEYS[key]]: value }));
});
program.command('status').description('Show whether the background app is running')
  .action(async () => printJson(await previewStatus({ directory: program.opts<GlobalOptions>().dataDir })));
program.command('stop').description('Stop the background app without deleting goals')
  .action(async () => printJson(await stopPreview({ directory: program.opts<GlobalOptions>().dataDir })));
program.command('mcp').description('Run the MCP server over stdio (for Claude, Cursor, Codex, and other MCP clients)')
  .action(async () => {
    // stdout belongs to the MCP protocol from here on, so print nothing else.
    if (program.opts<GlobalOptions>().dataDir) process.env.GOAAL_DATA_DIR = program.opts<GlobalOptions>().dataDir;
    await import('./mcp.ts');
  });
program.command('events').description('Listen for JSON file writes; print one JSON event per line')
  .option('--once', 'Exit after the first file-change tick')
  .action((options: { once?: boolean }) => listenEvents({ directory: program.opts<GlobalOptions>().dataDir, once: options.once }));

// An ID from an old note or message can have changed. Say so on stderr, so that stdout stays JSON.
program.hook('preAction', async (_, command) => {
  const ids = [...command.args, ...Object.values(command.opts())].filter(isShortId);
  if (!ids.length) return;
  const { workspace } = await createWorkspaceRepository(program.opts<GlobalOptions>().dataDir).read().catch(() => ({ workspace: null }));
  if (workspace) for (const note of movedIdNotes(workspace, ids)) console.error(note);
});

const run = async (name: string, args: Record<string, unknown> = {}) => {
  const result = await callGoalToolWithChats(createChatRepository(program.opts<GlobalOptions>().dataDir), name, args);
  printJson(result);
};
const withTab = (command: Command) => command.option('--tab <id>', 'Goal ID from list, or any task ID in it (gl_kfm12)');
const collect = (value: string, previous: string[] = []) => [...previous, value];
const completion = (options: CompletionOptions) => {
  if (options.done && options.undone) throw new Error('Use either --done or --undone.');
  return options.done ? true : options.undone ? false : undefined;
};

interface PersonOptions { agent?: string; person?: string }
// Also takes the full text that get_goal_map shows, such as member/<id>/agent:claude:max.
const withKind = (kind: string, value: string) => /^(member\/|agent:|person:)/.test(value) ? value : `${kind}:${value}`;
const personOption = ({ agent, person }: PersonOptions): string | undefined => {
  if (agent !== undefined && person !== undefined) throw new Error('Use either --agent or --person.');
  return agent !== undefined ? withKind('agent', agent) : person !== undefined ? withKind('person', person) : undefined;
};

program.command('list').description('List saved goals and their IDs').action(() => run('list_goals'));
withTab(program.command('tree [tabId]').description('Print a goal’s task tree'))
  .action(async (tabId: string | undefined, options: TabOption) => {
    const { tree } = await callGoalTool(createWorkspaceRepository(program.opts<GlobalOptions>().dataDir), 'get_goal_map', { tabId: tabId || options.tab });
    // Text from a shared goal must not send control codes to the terminal.
    const plain = (text: string) => text.replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');
    function printTask(node: GoalSummary, indent = '') {
      print(`${indent}${{ open: '[ ]', review: '[r]', complete: '[x]' }[node.state]} ${plain(node.title)} (${node.progress}%) [${node.shortId}]${node.assignee ? ` → ${plain(personLabel(node.assignee))}` : ''}`);
      for (const item of node.rules ?? []) print(`${indent}    Rule: ${plain(item.text)} [${item.ruleId}]${item.needsAgreement ? ' (not agreed yet)' : ''}`);
      for (const line of node.notes?.split('\n') ?? []) print(line.trim() ? `${indent}    ${plain(line)}` : '');
      node.children.forEach(child => printTask(child, `${indent}  `));
    }
    printTask(tree);
  });
program.command('search [words...]').description('Find tasks in every goal by words in their title or notes, by ID (gl_kfm12), by assignee (@max), or by state (is:review)')
  .option('--agent <provider:name>', 'Only tasks assigned to this AI agent, such as claude:max').option('--person <name>', 'Only tasks assigned to this person')
  .option('--state <state>', 'Only tasks that are open, review or complete')
  .option('--limit <number>', 'Show at most this many results (default 50)')
  .action((words: string[], options: PersonOptions & { state?: string; limit?: string }) => {
    const assignee = personOption(options);
    if (!words.length && !assignee && !options.state) throw new Error("missing required argument 'words'. Or pass --agent, --person or --state.");
    return run('search_tasks', { query: words.join(' ') || undefined, assignee, state: options.state, ...(options.limit ? { limit: wholeNumber(options.limit, 1, 200, '--limit must be a whole number from 1 to 200.') } : {}) });
  });

const goal = program.command('goal').description('Create, rename, or close goals, and turn on their review step');
goal.command('create <title>').description('Start a goal, empty or from a template').option('--template <name>', 'blank, webapp, skill, or fitness', 'blank')
  .option('--deadline <iso>', 'Deadline with timezone')
  .option('--rule <text>', 'A rule agents must follow on every task; repeat for more', collect).option('--by <person>', 'Who adds the rules, such as agent:claude:max', RULE_USER)
  .action((title: string, options: { template: string; deadline?: string; rule?: string[]; by: string }) => run('create_goal', { title, template: options.template, deadline: options.deadline, ...(options.rule ? { rules: options.rule, by: options.by } : {}) }));
withTab(goal.command('rename <title>').description('Rename a goal')).action((title: string, options: TabOption) => run('rename_goal', { title, tabId: options.tab }));
goal.command('review <tabId>').description('Turn the review step on or off: finished work then waits for your OK').option('--on', 'Turn it on').option('--off', 'Turn it off')
  .action((tabId: string, options: { on?: boolean; off?: boolean }) => {
    if (Boolean(options.on) === Boolean(options.off)) throw new Error('Use either --on or --off.');
    return run('set_review_step', { tabId, on: Boolean(options.on) });
  });
goal.command('close <tabId>').description('Delete a goal and all its tasks').action((tabId: string) => run('close_goal', { tabId }));

const task = program.command('task').description('Manage tasks and milestones');
withTab(task.command('add <title>').description('Add a task to a goal, or under another task')).option('--parent <id>', 'Parent task ID, such as gl_kfm12').option('--done', 'Create as completed')
  .option('--notes <text>', 'Notes in plain text or Markdown, with "- [ ] step" for checkboxes')
  .option('--agent <provider:name>', 'Assign it to an AI agent, such as claude:max').option('--person <name>', 'Assign it to a person')
  .option('--rule <text>', 'A rule agents must follow on it; repeat for more', collect).option('--by <person>', 'Who adds the rules, such as agent:claude:max', RULE_USER)
  .action((title: string, options: TabOption & PersonOptions & { parent?: string; done?: boolean; notes?: string; rule?: string[]; by: string }) => run('add_task', { title, tabId: options.tab, parentId: options.parent, completed: Boolean(options.done), notes: options.notes, assignee: personOption(options), ...(options.rule ? { rules: options.rule, by: options.by } : {}) }));
withTab(task.command('assign <nodeId>').description('Say who should do a task: a person, an AI agent, or nobody'))
  .option('--agent <provider:name>', 'An AI agent, such as claude:max').option('--person <name>', 'A person').option('--clear', 'Nobody')
  .action((nodeId: string, options: TabOption & PersonOptions & { clear?: boolean }) => {
    const assignee = personOption(options);
    if (Boolean(options.clear) === (assignee !== undefined)) throw new Error('Use one of --agent, --person or --clear.');
    return run('assign_task', { nodeId, tabId: options.tab, assignee: assignee ?? null });
  });
withTab(task.command('rename <nodeId> <title>').description('Rename a task'))
  .action((nodeId: string, title: string, options: TabOption) => run('rename_node', { nodeId, title, tabId: options.tab }));
withTab(task.command('toggle <nodeId>').description('Mark a task complete or incomplete')).option('--done', 'Mark complete').option('--undone', 'Mark incomplete')
  .option('--agent <provider:name>', 'The AI agent that finished it, such as claude:max').option('--person <name>', 'The person who finished it')
  .action((nodeId: string, options: TabOption & CompletionOptions & PersonOptions) => run('toggle_task', { nodeId, tabId: options.tab, completed: completion(options), by: personOption(options) }));
withTab(task.command('review <nodeId>').description('Move a finished task to Review, in a goal with the review step on')).option('--back', 'Send it back to Open instead')
  .option('--reason <text>', 'With --back: what should change; posted in the task’s chat')
  .option('--agent <provider:name>', 'The AI agent that did it, such as claude:max').option('--person <name>', 'The person who did it')
  .action((nodeId: string, options: TabOption & PersonOptions & { back?: boolean; reason?: string }) => {
    if (options.reason !== undefined && !options.back) throw new Error('Use --reason together with --back.');
    return run('set_task_state', { nodeId, tabId: options.tab, state: options.back ? 'open' : 'review', by: personOption(options), reason: options.reason });
  });
withTab(task.command('collapse <nodeId>').description('Hide or show the tasks under a task on the map')).option('--expand', 'Expand instead')
  .action((nodeId: string, options: TabOption & { expand?: boolean }) => run('set_collapsed', { nodeId, tabId: options.tab, collapsed: !options.expand }));
const rule = task.command('rule').description('Edit the rules agents must follow on a task or a whole goal (use the goal’s own ID, such as gl_kfm)');
const ruleBy = (command: Command) => withTab(command).option('--by <person>', 'Who adds it, such as agent:claude:max', RULE_USER);
ruleBy(rule.command('add <nodeId> <rules...>').description('Add rules, each in quotes, such as "Don’t push to main"'))
  .action((nodeId: string, rules: string[], options: TabOption & { by: string }) => run('add_rules', { nodeId, rules, by: options.by, tabId: options.tab }));
ruleBy(rule.command('change <nodeId> <ruleId> <text>').description('Change the text of a rule'))
  .action((nodeId: string, ruleId: string, text: string, options: TabOption & { by: string }) => run('change_rule', { nodeId, ruleId, text, by: options.by, tabId: options.tab }));
withTab(rule.command('remove <nodeId> <ruleId>').description('Remove a rule'))
  .action((nodeId: string, ruleId: string, options: TabOption) => run('change_rule', { nodeId, ruleId, text: null, tabId: options.tab }));
withTab(rule.command('agree <nodeId> <ruleIds...>').description('Use rules that came from another member or an imported file'))
  .action((nodeId: string, ruleIds: string[], options: TabOption) => run('agree_to_rules', { nodeId, ruleIds, tabId: options.tab }));
const note = task.command('note').description('Edit a task’s notes: plain text or Markdown (ticked checkboxes count toward progress)');
withTab(note.command('add <nodeId> <text>').description('Add text or a checkbox to a task’s notes')).option('--check', 'Add it as a checkbox').option('--done', 'Add the checkbox already ticked')
  .action((nodeId: string, text: string, options: TabOption & { check?: boolean; done?: boolean }) => run('add_note', { nodeId, text, checkbox: Boolean(options.check), done: Boolean(options.done), tabId: options.tab }));
withTab(note.command('check <nodeId> <item>')).description('Tick or untick checkbox number <item> (1 = first)')
  .option('--done', 'Tick it').option('--undone', 'Untick it')
  .action((nodeId: string, item: string, options: TabOption & CompletionOptions) => run('check_note', { nodeId, item: wholeNumber(item, 1, Number.MAX_SAFE_INTEGER, 'Item must be a checkbox number, 1 or more.'), done: completion(options), tabId: options.tab }));
withTab(note.command('set <nodeId> <notes>')).description('Replace all notes; use "-" to read them from stdin, "" to clear')
  .action(async (nodeId: string, value: string, options: TabOption) => {
    let notes = value;
    if (value === '-') {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      notes = Buffer.concat(chunks).toString('utf8');
    }
    await run('set_notes', { nodeId, notes, tabId: options.tab });
  });
withTab(task.command('delete <nodeId>')).description('Delete a task and all descendants')
  .action((nodeId: string, options: TabOption) => run('delete_node', { nodeId, tabId: options.tab }));

const deadline = program.command('deadline').description('Set or clear a goal deadline');
withTab(deadline.command('set <iso>').description('Set the deadline, such as 2027-03-01T17:00:00Z')).action((value: string, options: TabOption) => run('set_deadline', { deadline: value, tabId: options.tab }));
withTab(deadline.command('clear').description('Remove the deadline')).action((options: TabOption) => run('set_deadline', { deadline: null, tabId: options.tab }));
program.command('export').description('Print an importable workspace JSON backup').action(() => run('export_workspace'));
program.command('import <file>').description('Append goals from a JSON backup or a single goal file').option('--replace', 'Replace all existing goals')
  .action(async (file: string, options: { replace?: boolean }) => {
    await userFile(file);
    const text = await readFile(file, 'utf8');
    let data: unknown;
    try { data = JSON.parse(text); }
    catch { throw new Error(`Could not read ${file}: it is not a Goaal JSON backup.`); }
    await run('import_workspace', { data, mode: options.replace ? 'replace' : 'append_tab' });
  });

registerWorkCommands(program, task);
registerChatCommands(program);
registerAttachmentCommands(program);
registerShareCommands(program);
registerInstallCommands(program);
registerHelp(program);

try { await program.parseAsync(markMemberId(process.argv)); }
catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
