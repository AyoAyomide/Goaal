import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createChatRepository } from '../../server/src/models/chat-repository.ts';
import { callChatTool } from '../../server/src/tools/chat-tools.ts';
import type { Command } from 'commander';
import { printJson } from './print.ts';
import { answers, withAnswers } from './work-commands.ts';
import type { AnswerOptions } from './work-commands.ts';

interface RevisionOptions { revision: number }
interface OwnerOptions extends RevisionOptions { agent: string; lease: string }

async function jsonFile(file: string): Promise<unknown> {
  if (file !== '-') return JSON.parse(await readFile(file, 'utf8'));
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// A comma-separated list, such as vision,code.
const list = (value: string): string[] => value.split(',').map(item => item.trim()).filter(Boolean);

function count(value: string): number {
  const number = Number(value);
  if (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(number)) throw new Error('Use a positive number.');
  return number;
}

function revision(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Revision must be a nonnegative safe integer.');
  return Number(value);
}

export function registerChatCommands(program: Command) {
  const chat = program.command('chat').description('Messages, task ownership, progress, and agent handoffs');
  const run = async (operation: string, args: Record<string, unknown> = {}) => {
    const result = await callChatTool(createChatRepository(program.opts<{ dataDir?: string }>().dataDir), `goaal_chat_${operation}`, args);
    printJson(result);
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
  chat.command('search <words...>').description('Find messages with all of these words, newest first')
    .option('--goal <id>', 'Search one goal only')
    .option('--limit <number>', 'Most results, 1 to 50 (default 10)', count)
    .action((words: string[], options: { goal?: string; limit?: number }) => run('search', { query: words.join(' '), goalId: options.goal, limit: options.limit }));
  chat.command('show <taskId>').description('Read messages, linked task, and a checkpointDraft to save or hand off')
    .option('--agent <id>', 'Show unanswered questions and mentions for this agent')
    .option('--limit <number>', 'Messages per page, 1 to 100 (default 20)', count)
    .option('--before <id>', 'Read older messages using nextBeforeMessageId')
    .action((taskId: string, options: { agent?: string; limit?: number; before?: string }) => run('get_thread', {
      taskId, agentId: options.agent, limit: options.limit, beforeMessageId: options.before,
    }));
  chat.command('create <taskId>').description('Create a chat for an existing task from a user request')
    .option('--revision <number>', 'Not needed; ignored', revision)
    .requiredOption('--request <text>', 'Authorized user request')
    .requiredOption('--accept <criterion>', 'Acceptance criterion; repeat for more criteria', collect, [])
    .option('--constraint <text>', 'Task constraint; repeat as needed', collect, [])
    .option('--user <id>', 'User requesting the work', 'user')
    .option('--context <file>', 'JSON context: projectRoot, branch, baseCommit, workingTreeSummary, relatedFiles')
    .option('--needs <skills>', 'Skills the task needs, comma-separated, such as vision,code', list)
    .action(async (taskId: string, options: { request: string; accept: string[]; constraint: string[]; user: string; context?: string; needs?: string[] }) => run('create_thread', {
      taskId, userId: options.user, request: options.request, needs: options.needs,
      acceptanceCriteria: options.accept, constraints: options.constraint,
      context: options.context ? await jsonFile(options.context) : undefined,
    }));
  chat.command('join <taskId>').description('Join a chat to post in it without claiming its task; returns your agentId')
    .requiredOption('--provider <handle>', 'AI provider the agent runs on, such as claude')
    .requiredOption('--name <name>', 'Agent name, such as max')
    .option('--skills <skills>', 'Skills you can use in this session, comma-separated, such as code,research', list)
    .action((taskId: string, options: { provider: string; name: string; skills?: string[] }) => run('join', { taskId, providerHandle: options.provider, agentName: options.name, skills: options.skills }));
  chat.command('send <taskId>').description('Post a message as a user, or as an agent that joined or claimed the chat')
    .option('--revision <number>', 'Not needed; ignored', revision)
    .requiredOption('--text <text>', 'Message body')
    .option('--user <id>', 'User author (default: user)')
    .option('--agent <id>', 'Your agent ID from join or start; for a tool message, the agent that ran it')
    .option('--tool <id>', 'Tool author; requires --agent')
    .option('--lease <id>', 'Not needed; ignored')
    .option('--type <type>', 'progress, decision, question, answer, or error', 'progress')
    .option('--reply-to <id>', 'Earlier message ID in this chat, required for agent answers')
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
  withRevision(chat.command('start <taskId>').aliases(['claim', 'resume']).description('Claim ready work or recover an expired claim, returning the last handoff and recent messages'))
    .requiredOption('--provider <handle>', 'AI provider the agent runs on, such as claude')
    .requiredOption('--name <name>', 'Agent name, such as max')
    .option('--agent <id>', 'Your agent ID, if you joined this chat or went on call first')
    .option('--skills <skills>', 'Skills you can use in this session, comma-separated, such as code,vision', list)
    .action((taskId: string, options: RevisionOptions & { provider: string; name: string; agent?: string; skills?: string[] }) => run('claim_task', {
      taskId, expectedRevision: options.revision, providerHandle: options.provider, agentName: options.name, agentId: options.agent, skills: options.skills,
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
    if (command === 'complete') withAnswers(item);
    else item.option('--context <file>', 'Updated project context JSON');
    if (command === 'handoff') {
      item.option('--blocked', 'Wait for a blocker to be resolved before another agent starts')
        .option('--needs <skills>', 'Skills the next step needs, comma-separated, such as vision,code', list)
        .option('--next <name>', 'Agent who should take the next step, such as @max');
    }
    item.action(async (taskId: string, options: OwnerOptions & AnswerOptions & { file: string; context?: string; blocked?: boolean; needs?: string[]; next?: string }) => run(operation, {
      ...ownership(taskId, options), checkpoint: await jsonFile(options.file),
      ...answers(options),
      ...(command === 'handoff' ? { status: options.blocked ? 'blocked' : 'ready', needs: options.needs, nextAgent: options.next } : {}),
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

  chat.command('skills <agentId>').description('Update the skills you listed when you joined, claimed or went on call')
    .requiredOption('--skills <skills>', 'Skills you can use in this session, comma-separated, such as code,vision', list)
    .option('--goal <id>', 'Goal to update; default: every goal that knows you')
    .action((agentId: string, options: { skills: string[]; goal?: string }) => run('set_skills', { agentId, skills: options.skills, goalId: options.goal }));
  chat.command('inbox').description('Cheap check: ready tasks you may claim, posts that mention you, and handoffs to you since your last check')
    .requiredOption('--agent <id>', 'Your agent ID from on-call start, join or start')
    .option('--goal <id>', 'Goal to check; default: every goal you are on call for')
    .action((options: { agent: string; goal?: string }) => run('inbox', { agentId: options.agent, goalId: options.goal }));

  const onCall = chat.command('on-call').description('Pick up work while the user is away: go on call for a goal, check in, leave');
  onCall.command('start').description('Go on call for a goal; returns your agentId')
    .requiredOption('--goal <id>', 'Goal ID, or the short ID of any task in it')
    .requiredOption('--provider <handle>', 'AI provider the agent runs on, such as claude')
    .requiredOption('--name <name>', 'Agent name, such as max')
    .option('--agent <id>', 'Keep the agent ID you got from join or start')
    .option('--skills <skills>', 'Skills you can use in this session, comma-separated, such as code,vision', list)
    .option('--every <minutes>', 'How often you will check, in minutes (5 to 720, default 15)', count)
    .option('--hours <hours>', 'How long to stay on call (up to 24, default 8)', count)
    .option('--wake <text>', 'How you wake up, in your own words, such as "cron every 15 minutes"')
    .option('--task <id>', 'Only for this task: a user pause or cancel of it ends your on-call')
    .action((options: { goal: string; provider: string; name: string; agent?: string; skills?: string[]; every?: number; hours?: number; wake?: string; task?: string }) => run('on_call', {
      action: 'start', goalId: options.goal, providerHandle: options.provider, agentName: options.name, agentId: options.agent,
      skills: options.skills, intervalMinutes: options.every, hours: options.hours, wakeMethod: options.wake, taskId: options.task,
    }));
  onCall.command('check').description('Check in; same as goaal chat inbox')
    .requiredOption('--agent <id>', 'Your agent ID from on-call start')
    .option('--goal <id>', 'Goal to check; default: every goal you are on call for')
    .action((options: { agent: string; goal?: string }) => run('on_call', { action: 'check', agentId: options.agent, goalId: options.goal }));
  onCall.command('leave').description('Stop being on call; then remove your schedule and post a signing off message')
    .requiredOption('--agent <id>', 'Your agent ID from on-call start')
    .option('--goal <id>', 'Goal to leave; default: every goal')
    .action((options: { agent: string; goal?: string }) => run('on_call', { action: 'leave', agentId: options.agent, goalId: options.goal }));
  onCall.command('list').description('See who is on call for a goal')
    .requiredOption('--goal <id>', 'Goal ID, or the short ID of any task in it')
    .action((options: { goal: string }) => run('on_call', { action: 'list', goalId: options.goal }));
}
