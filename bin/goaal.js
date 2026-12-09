#!/usr/bin/env node
import { Command } from 'commander';
import { readFile } from 'node:fs/promises';
import { createWorkspaceRepository } from '../server/workspace-repository.js';
import { callGoalTool } from '../server/goal-tools.js';
import { startPreview, stopPreview, previewStatus, openPreview, parsePort } from '../server/preview.js';
import { listenEvents } from '../server/listen-events.js';
import { registerChatCommands } from './chat-commands.js';
import { registerAttachmentCommands } from './attachment-commands.js';

const program = new Command()
  .name('goaal')
  .description('Goaal — goals and tasks in your terminal, with a background web preview. Run goaal to open the app.')
  .version('1.0.0')
  .option('--data-dir <directory>', 'Use another workspace folder (or set GOAAL_DATA_DIR)')
  .option('--port <number>', 'Web preview port (default: GOAAL_APP_PORT or 4173)', parsePort)
  .option('--no-open', 'Start the web preview without opening a browser');

async function launch(options) {
  const state = await startPreview({ directory: program.opts().dataDir, port: options.port });
  console.log(`Goaal ${state.alreadyRunning ? 'is already running' : 'is running in the background'} at ${state.url}`);
  console.log('Use goaal status to check it, or goaal stop to shut it down.');
  if (options.open !== false) {
    try { await openPreview(state.url); }
    catch { console.error(`Could not open a browser. Open ${state.url} yourself.`); }
  }
}

program.action(() => launch(program.opts()));
program.command('start').alias('preview').description('Start the background app and open its web preview')
  .option('--port <number>', 'Web preview port', parsePort)
  .option('--no-open', 'Do not open a browser')
  .action(options => launch({ port: options.port ?? program.opts().port, open: options.open && program.opts().open }));
program.command('status').description('Show whether the background app is running')
  .action(async () => console.log(JSON.stringify(await previewStatus({ directory: program.opts().dataDir }), null, 2)));
program.command('stop').description('Stop the background app without deleting goals')
  .action(async () => console.log(JSON.stringify(await stopPreview({ directory: program.opts().dataDir }), null, 2)));
program.command('events').description('Listen for JSON file writes; print one JSON event per line')
  .option('--once', 'Exit after the first file-change tick')
  .action(options => listenEvents({ directory: program.opts().dataDir, once: options.once }));

const run = async (name, args = {}) => {
  const result = await callGoalTool(createWorkspaceRepository(program.opts().dataDir), name, args);
  console.log(JSON.stringify(result, null, 2));
};
const withTab = command => command.option('--tab <id>', 'Goal ID from list, or any task ID in it (id_12)');
const completion = options => {
  if (options.done && options.undone) throw new Error('Use either --done or --undone.');
  return options.done ? true : options.undone ? false : undefined;
};

program.command('list').description('List saved goals and their IDs').action(() => run('list_goals'));
withTab(program.command('tree [tabId]').description('Print a goal’s task tree'))
  .action(async (tabId, options) => {
    const { tree } = await callGoalTool(createWorkspaceRepository(program.opts().dataDir), 'get_goal_map', { tabId: tabId || options.tab });
    function print(node, indent = '') {
      console.log(`${indent}${node.progress === 100 ? '[x]' : '[ ]'} ${node.title} (${node.progress}%) [${node.shortId}]`);
      for (const item of node.items || []) {
        console.log(`${indent}    ${item.item}. ${item.type === 'check' ? (item.done ? '☑' : '☐') : '•'} ${item.text}`);
      }
      node.children.forEach(child => print(child, `${indent}  `));
    }
    print(tree);
  });

const goal = program.command('goal').description('Create, rename, or close goals');
goal.command('create <title>').option('--template <name>', 'blank, webapp, skill, or fitness', 'blank')
  .option('--deadline <iso>', 'Deadline with timezone')
  .action((title, options) => run('create_goal', { title, template: options.template, deadline: options.deadline }));
withTab(goal.command('rename <title>')).action((title, options) => run('rename_goal', { title, tabId: options.tab }));
goal.command('close <tabId>').description('Delete a goal and all its tasks').action(tabId => run('close_goal', { tabId }));

const task = program.command('task').description('Manage tasks and milestones');
withTab(task.command('add <title>')).option('--parent <id>', 'Parent task ID, such as id_12').option('--done', 'Create as completed')
  .option('--notes <text>', 'Notes: one item per line, "- text" or "- [ ] text"')
  .action((title, options) => run('add_task', { title, tabId: options.tab, parentId: options.parent, completed: Boolean(options.done), notes: options.notes }));
withTab(task.command('rename <nodeId> <title>'))
  .action((nodeId, title, options) => run('rename_node', { nodeId, title, tabId: options.tab }));
withTab(task.command('toggle <nodeId>')).option('--done', 'Mark complete').option('--undone', 'Mark incomplete')
  .action((nodeId, options) => run('toggle_task', { nodeId, tabId: options.tab, completed: completion(options) }));
withTab(task.command('collapse <nodeId>')).option('--expand', 'Expand instead')
  .action((nodeId, options) => run('set_collapsed', { nodeId, tabId: options.tab, collapsed: !options.expand }));
const note = task.command('note').description('Edit a task’s bullet sentences and checkboxes (ticked boxes count toward progress)');
withTab(note.command('add <nodeId> <text>')).option('--check', 'Add a checkbox instead of a bullet').option('--done', 'Add the checkbox already ticked')
  .action((nodeId, text, options) => run('add_note', { nodeId, text, checkbox: Boolean(options.check), done: Boolean(options.done), tabId: options.tab }));
withTab(note.command('check <nodeId> <item>')).description('Tick or untick checkbox number <item> (1 = first)')
  .option('--done', 'Tick it').option('--undone', 'Untick it')
  .action((nodeId, item, options) => run('check_note', { nodeId, item: Number(item), done: completion(options), tabId: options.tab }));
withTab(note.command('set <nodeId> <notes>')).description('Replace all notes; use "-" to read them from stdin, "" to clear')
  .action(async (nodeId, value, options) => {
    let notes = value;
    if (value === '-') {
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      notes = Buffer.concat(chunks).toString('utf8');
    }
    await run('set_notes', { nodeId, notes, tabId: options.tab });
  });
withTab(task.command('delete <nodeId>')).description('Delete a task and all descendants')
  .action((nodeId, options) => run('delete_node', { nodeId, tabId: options.tab }));

const deadline = program.command('deadline').description('Set or clear a goal deadline');
withTab(deadline.command('set <iso>')).action((value, options) => run('set_deadline', { deadline: value, tabId: options.tab }));
withTab(deadline.command('clear')).action(options => run('set_deadline', { deadline: null, tabId: options.tab }));
program.command('export').description('Print an importable workspace JSON backup').action(() => run('export_workspace'));
program.command('import <file>').description('Append goals from a JSON backup').option('--replace', 'Replace all existing goals')
  .action(async (file, options) => run('import_workspace', {
    data: JSON.parse(await readFile(file, 'utf8')), mode: options.replace ? 'replace' : 'append_tab',
  }));

registerChatCommands(program);
registerAttachmentCommands(program);

try { await program.parseAsync(); }
catch (error) {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
}
