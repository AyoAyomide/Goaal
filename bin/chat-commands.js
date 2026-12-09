import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createChatRepository } from '../server/chat-repository.js';
import { callChatTool } from '../server/chat-tools.js';

async function jsonFile(file) {
  if (file !== '-') return JSON.parse(await readFile(file, 'utf8'));
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function revision(value) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Revision must be a nonnegative safe integer.');
  return Number(value);
}

export function registerChatCommands(program) {
  const chat = program.command('chat').description('Messages, task ownership, progress, and agent handoffs');
  chat.action(() => chat.outputHelp());
  const run = async (operation, args = {}) => {
    const result = await callChatTool(createChatRepository(program.opts().dataDir), `goaal_chat_${operation}`, args);
    console.log(JSON.stringify(result, null, 2));
  };
  const withRevision = command => command.requiredOption('--revision <number>', 'Latest chat database revision from list/show', revision);
  const withOwner = command => withRevision(command)
    .requiredOption('--agent <id>', 'Unique agent session ID')
    .requiredOption('--lease <id>', 'Current lease ID from start/resume');
  const ownership = (taskId, options) => ({ taskId, expectedRevision: options.revision, agentId: options.agent, leaseId: options.lease });
  const collect = (value, previous) => [...previous, value];

  chat.command('protocol').description('Read the agent instructions and API guide as JSON').action(() => run('get_protocol'));
  chat.command('list').description('List task chats and the current database revision')
    .option('--status <status>', 'Filter by task chat status').action(options => run('list_threads', { status: options.status }));
  chat.command('show <taskId>').description('Read messages, linked task, and a checkpointDraft to save or hand off')
    .action(taskId => run('get_thread', { taskId }));
  withRevision(chat.command('create <taskId>').description('Create a chat for an existing task from a user request'))
    .requiredOption('--request <text>', 'Authorized user request')
    .requiredOption('--accept <criterion>', 'Acceptance criterion; repeat for more criteria', collect, [])
    .option('--constraint <text>', 'Task constraint; repeat as needed', collect, [])
    .option('--user <id>', 'User requesting the work', 'user')
    .option('--context <file>', 'JSON context: projectRoot, branch, baseCommit, workingTreeSummary, relatedFiles')
    .action(async (taskId, options) => run('create_thread', {
      taskId, expectedRevision: options.revision, userId: options.user, request: options.request,
      acceptanceCriteria: options.accept, constraints: options.constraint,
      context: options.context ? await jsonFile(options.context) : undefined,
    }));
  withRevision(chat.command('send <taskId>').description('Append a user message or an owned agent/tool message'))
    .requiredOption('--text <text>', 'Message body')
    .option('--user <id>', 'User author (default: user)')
    .option('--agent <id>', 'Agent author, or owning agent for a tool message')
    .option('--tool <id>', 'Tool author; requires --agent and --lease')
    .option('--lease <id>', 'Required for agent/tool messages')
    .option('--type <type>', 'progress, decision, question, answer, or error', 'progress')
    .option('--reply-to <id>', 'Earlier message ID in this chat')
    .option('--request-id <id>', 'Reuse this ID only when retrying an identical message')
    .action((taskId, options) => {
      if (options.user && (options.agent || options.tool)) throw new Error('Choose a user author or an agent/tool author.');
      if (options.tool && !options.agent) throw new Error('Tool messages require an owning --agent.');
      return run('append_message', {
        taskId, expectedRevision: options.revision, authorKind: options.tool ? 'tool' : options.agent ? 'agent' : 'user',
        authorId: options.tool || options.agent || options.user || 'user', agentId: options.agent, leaseId: options.lease,
        clientRequestId: options.requestId || randomUUID(), body: options.text, type: options.type, replyTo: options.replyTo || null,
      });
    });
  withRevision(chat.command('start <taskId>').aliases(['claim', 'resume']).description('Claim ready work or recover an expired claim, returning the last handoff and all messages'))
    .requiredOption('--agent <id>', 'Unique agent session ID')
    .action((taskId, options) => run('claim_task', { taskId, expectedRevision: options.revision, agentId: options.agent }));
  withOwner(chat.command('renew <taskId>').description('Renew ownership for 120 seconds; call about every 30 seconds'))
    .action((taskId, options) => run('renew_claim', ownership(taskId, options)));

  for (const [command, operation, description] of [
    ['checkpoint', 'save_checkpoint', 'Save progress and a next step while keeping ownership'],
    ['handoff', 'release_task', 'Save a handoff and release the task for another agent'],
    ['complete', 'complete_task', 'Finish the chat with verified acceptance evidence'],
  ]) {
    const item = withOwner(chat.command(`${command} <taskId>`).description(description))
      .requiredOption('--file <path>', 'Checkpoint JSON, or - for stdin; edit checkpointDraft from show/start');
    if (command !== 'complete') item.option('--context <file>', 'Updated project context JSON');
    if (command === 'handoff') item.option('--blocked', 'Wait for a blocker to be resolved before another agent starts');
    item.action(async (taskId, options) => run(operation, {
      ...ownership(taskId, options), checkpoint: await jsonFile(options.file),
      ...(command === 'handoff' ? { status: options.blocked ? 'blocked' : 'ready' } : {}),
      ...(options.context ? { context: await jsonFile(options.context) } : {}),
    }));
  }
  for (const [command, operation] of [['pause', 'pause_task'], ['unpause', 'resume_task'], ['cancel', 'cancel_task']]) {
    const item = withRevision(chat.command(`${command} <taskId>`).description(`${command === 'unpause' ? 'Unpause or unblock' : command} a task on the user's instruction`))
      .requiredOption('--reason <text>', 'User reason for this state change')
      .option('--user <id>', 'User requesting this action', 'user');
    if (command === 'unpause') item.alias('unblock');
    item.action((taskId, options) => run(operation, { taskId, expectedRevision: options.revision, userId: options.user, reason: options.reason }));
  }
}
