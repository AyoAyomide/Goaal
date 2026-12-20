import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createChatRepository } from '../server/chat-repository.ts';
import { callChatTool } from '../server/chat-tools.ts';
import type { Command } from 'commander';

interface RevisionOptions { revision: number }
interface OwnerOptions extends RevisionOptions { agent: string; lease: string }

async function jsonFile(file: string): Promise<unknown> {
  if (file !== '-') return JSON.parse(await readFile(file, 'utf8'));
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function revision(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Revision must be a nonnegative safe integer.');
  return Number(value);
}

export function registerChatCommands(program: Command) {
  const chat = program.command('chat').description('Messages, task ownership, progress, and agent handoffs');
  const run = async (operation: string, args: Record<string, unknown> = {}) => {
    const result = await callChatTool(createChatRepository(program.opts<{ dataDir?: string }>().dataDir), `goaal_chat_${operation}`, args);
    console.log(JSON.stringify(result, null, 2));
  };
  const withRevision = (command: Command) => command.requiredOption('--revision <number>', 'Latest revision of this chat from list/show/start', revision);
  const withOwner = (command: Command) => withRevision(command)
    .requiredOption('--agent <id>', 'Your agent ID from start/resume')
    .requiredOption('--lease <id>', 'Current lease ID from start/resume');
  const ownership = (taskId: string, options: OwnerOptions) => ({ taskId, expectedRevision: options.revision, agentId: options.agent, leaseId: options.lease });
  const collect = (value: string, previous: string[]) => [...previous, value];

  chat.command('protocol').description('Read the agent instructions and API guide as JSON').action(() => run('get_protocol'));
  chat.command('list').description('List task chats, each with its revision, status and owner')
    .option('--status <status>', 'Filter by task chat status').action((options: { status?: string }) => run('list_threads', { status: options.status }));
  chat.command('show <taskId>').description('Read messages, linked task, and a checkpointDraft to save or hand off')
    .action((taskId: string) => run('get_thread', { taskId }));
  chat.command('create <taskId>').description('Create a chat for an existing task from a user request')
    .option('--revision <number>', 'Not needed; ignored', revision)
    .requiredOption('--request <text>', 'Authorized user request')
    .requiredOption('--accept <criterion>', 'Acceptance criterion; repeat for more criteria', collect, [])
    .option('--constraint <text>', 'Task constraint; repeat as needed', collect, [])
    .option('--user <id>', 'User requesting the work', 'user')
    .option('--context <file>', 'JSON context: projectRoot, branch, baseCommit, workingTreeSummary, relatedFiles')
    .action(async (taskId: string, options: { request: string; accept: string[]; constraint: string[]; user: string; context?: string }) => run('create_thread', {
      taskId, userId: options.user, request: options.request,
      acceptanceCriteria: options.accept, constraints: options.constraint,
      context: options.context ? await jsonFile(options.context) : undefined,
    }));
  chat.command('join <taskId>').description('Join a chat to post in it without claiming its task; returns your agentId')
    .requiredOption('--provider <handle>', 'AI provider the agent runs on, such as claude')
    .requiredOption('--name <name>', 'Agent name, such as max')
    .action((taskId: string, options: { provider: string; name: string }) => run('join', { taskId, providerHandle: options.provider, agentName: options.name }));
  chat.command('send <taskId>').description('Post a message as a user, or as an agent that joined or claimed the chat')
    .option('--revision <number>', 'Not needed; ignored', revision)
    .requiredOption('--text <text>', 'Message body')
    .option('--user <id>', 'User author (default: user)')
    .option('--agent <id>', 'Your agent ID from join or start; for a tool message, the agent that ran it')
    .option('--tool <id>', 'Tool author; requires --agent')
    .option('--lease <id>', 'Not needed; ignored')
    .option('--type <type>', 'progress, decision, question, answer, or error', 'progress')
    .option('--reply-to <id>', 'Earlier message ID in this chat')
    .option('--request-id <id>', 'Reuse this ID only when retrying an identical message')
    .action((taskId: string, options: { text: string; user?: string; agent?: string; tool?: string; lease?: string; type: string; replyTo?: string; requestId?: string }) => {
      if (options.user && (options.agent || options.tool)) throw new Error('Choose a user author or an agent/tool author.');
      if (options.tool && !options.agent) throw new Error('Tool messages require --agent.');
      return run('append_message', {
        taskId, authorKind: options.tool ? 'tool' : options.agent ? 'agent' : 'user',
        authorId: options.tool || options.agent || options.user || 'user', agentId: options.agent,
        clientRequestId: options.requestId || randomUUID(), body: options.text, type: options.type, replyTo: options.replyTo || null,
      });
    });
  withRevision(chat.command('start <taskId>').aliases(['claim', 'resume']).description('Claim ready work or recover an expired claim, returning the last handoff and all messages'))
    .requiredOption('--provider <handle>', 'AI provider the agent runs on, such as claude')
    .requiredOption('--name <name>', 'Agent name, such as max')
    .option('--agent <id>', 'Your agent ID, if you joined this chat first')
    .action((taskId: string, options: RevisionOptions & { provider: string; name: string; agent?: string }) => run('claim_task', {
      taskId, expectedRevision: options.revision, providerHandle: options.provider, agentName: options.name, agentId: options.agent,
    }));
  withOwner(chat.command('renew <taskId>').description('Renew ownership for 120 seconds; call about every 30 seconds'))
    .action((taskId: string, options: OwnerOptions) => run('renew_claim', ownership(taskId, options)));

  for (const [command, operation, description] of [
    ['checkpoint', 'save_checkpoint', 'Save progress and a next step while keeping ownership'],
    ['handoff', 'release_task', 'Save a handoff and release the task for another agent'],
    ['complete', 'complete_task', 'Finish the chat with verified acceptance evidence'],
  ]) {
    const item = withOwner(chat.command(`${command} <taskId>`).description(description))
      .requiredOption('--file <path>', 'Checkpoint JSON, or - for stdin; edit checkpointDraft from show/start');
    if (command !== 'complete') item.option('--context <file>', 'Updated project context JSON');
    if (command === 'handoff') item.option('--blocked', 'Wait for a blocker to be resolved before another agent starts');
    item.action(async (taskId: string, options: OwnerOptions & { file: string; context?: string; blocked?: boolean }) => run(operation, {
      ...ownership(taskId, options), checkpoint: await jsonFile(options.file),
      ...(command === 'handoff' ? { status: options.blocked ? 'blocked' : 'ready' } : {}),
      ...(options.context ? { context: await jsonFile(options.context) } : {}),
    }));
  }
  for (const [command, operation] of [['pause', 'pause_task'], ['unpause', 'resume_task'], ['cancel', 'cancel_task']]) {
    const item = withRevision(chat.command(`${command} <taskId>`).description(`${command === 'unpause' ? 'Unpause or unblock' : command === 'pause' ? 'Pause' : 'Cancel'} a task on the user's instruction`))
      .requiredOption('--reason <text>', 'User reason for this state change')
      .option('--user <id>', 'User requesting this action', 'user');
    if (command === 'unpause') item.alias('unblock');
    item.action((taskId: string, options: RevisionOptions & { reason: string; user: string }) => run(operation, { taskId, expectedRevision: options.revision, userId: options.user, reason: options.reason }));
  }
}
