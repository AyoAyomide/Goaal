import { readFile } from 'node:fs/promises';
import { createChatRepository } from '../../server/src/models/chat-repository.ts';
import { callWorkTool } from '../../server/src/tools/work-tools.ts';
import type { WorkToolName } from '../../server/src/tools/work-tools.ts';
import type { Command } from 'commander';
import { printJson } from './print.ts';

interface ClaimOptions { agent: string; claim: string }
export interface AnswerOptions { followed?: string[]; broken?: string[]; brokenAccepted?: boolean }
interface ProgressOptions extends ClaimOptions, AnswerOptions {
  summary: string; next?: string; done: string[]; check: string[]; read?: string; file?: string;
  blocked?: string[]; needs?: string[]; to?: string;
}

const collect = (value: string, previous: string[] = []) => [...previous, value];
const list = (value: string): string[] => value.split(',').map(item => item.trim()).filter(Boolean);

// "Tests pass=npm test: 40 passed": the name of a check, then its evidence.
function passed(value: string) {
  const at = value.indexOf('=');
  if (at < 1 || !value.slice(at + 1).trim()) throw new Error('Write a check as "name=evidence", such as "Tests pass=npm test: 40 passed".');
  return { name: value.slice(0, at).trim(), command: null, result: 'passed', evidence: value.slice(at + 1).trim() };
}

// "rule_1a2b=Pushed to dev only": the rule's ID, then the proof or the reason.
const answer = (followed: boolean) => (value: string) => {
  const at = value.indexOf('=');
  if (at < 1 || !value.slice(at + 1).trim()) throw new Error('Answer a rule as "ruleId=text", such as "rule_1a2b=Pushed to dev only".');
  return { ruleId: value.slice(0, at).trim(), followed, note: value.slice(at + 1).trim() };
};

export const withAnswers = (command: Command) => command
  .option('--followed <ruleId=proof>', 'A rule you followed, with your proof; repeat for each', collect)
  .option('--broken <ruleId=reason>', 'A rule you did not follow, with the reason; repeat for each', collect)
  .option('--broken-accepted', 'Goals without a review step: your user accepted the broken rules');
export const answers = ({ followed, broken, brokenAccepted }: AnswerOptions) => ({
  ...(followed || broken ? { rules: [...(followed ?? []).map(answer(true)), ...(broken ?? []).map(answer(false))] } : {}),
  ...(brokenAccepted ? { brokenRulesAccepted: true } : {}),
});

// The task commands an agent uses while it works: goaal task start, progress, handoff, finish.
export function registerWorkCommands(program: Command, task: Command) {
  const run = async (tool: WorkToolName, args: Record<string, unknown>) => {
    const result = await callWorkTool(createChatRepository(program.opts<{ dataDir?: string }>().dataDir), tool, args);
    printJson(result);
  };
  const withClaim = (command: Command) => command
    .requiredOption('--agent <id>', 'Your agent ID from goaal task start').requiredOption('--claim <id>', 'Your claim ID from goaal task start');
  const owned = (taskId: string, options: ClaimOptions) => ({ taskId, agentId: options.agent, claimId: options.claim });

  task.command('work <taskId>').description('See who works on a task, its last progress and its next step').action((taskId: string) => run('get_task_work', { taskId }));
  task.command('start <taskId>').description('Start or continue a task as an agent, so no other agent works on it; returns your agent and claim IDs')
    .requiredOption('--provider <handle>', 'AI provider the agent runs on, such as claude').requiredOption('--name <name>', 'Agent name, such as max')
    .option('--agent <id>', 'Your agent ID, if you already have one').option('--skills <skills>', 'Skills you can use in this session, comma-separated, such as code,vision', list)
    .option('--user-agreed', 'Shared goals: your own user said yes to this task')
    .action((taskId: string, options: { provider: string; name: string; agent?: string; skills?: string[]; userAgreed?: boolean }) => run('claim_task', {
      taskId, providerHandle: options.provider, agentName: options.name, agentId: options.agent, skills: options.skills, userAgreed: options.userAgreed,
    }));
  withClaim(task.command('renew <taskId>').description('Keep your claim for 120 more seconds; call about every 30 seconds'))
    .action((taskId: string, options: ClaimOptions) => run('renew_claim', owned(taskId, options)));

  for (const [command, tool, description] of [
    ['progress', 'save_progress', 'Save how far a task is and its next step'],
    ['handoff', 'hand_off_task', 'Stop, and let another agent continue the task'],
    ['finish', 'finish_task', 'Finish a task: it moves to Review, or is completed in a goal without a review step'],
  ] as const) {
    const item = withClaim(task.command(`${command} <taskId>`).description(description))
      .requiredOption('--summary <text>', 'What is done so far')
      .option('--done <step>', 'A finished step; repeat for more', collect)
      .option('--check <name=evidence>', 'A check that passed, with its evidence; repeat for more', collect)
      .option('--read <messageId>', 'The last message you have read in the task’s chat')
      .option('--file <path>', 'JSON file with more fields, such as decisions, checks, artifacts or context');
    if (command !== 'finish') item.requiredOption('--next <text>', 'The exact next step');
    if (command === 'finish') {
      withAnswers(item);
    }
    if (command === 'handoff') {
      item.option('--blocked <reason>', 'What must be fixed first; repeat for more', collect)
        .option('--needs <skills>', 'Skills the next step needs, comma-separated', list).option('--to <name>', 'Agent who should continue, such as @max');
    }
    item.action(async (taskId: string, options: ProgressOptions) => run(tool, {
      ...(options.file ? JSON.parse(await readFile(options.file, 'utf8')) as object : {}),
      ...owned(taskId, options), summary: options.summary,
      ...(options.done ? { completedSteps: options.done } : {}), ...(options.check ? { checks: options.check.map(passed) } : {}),
      ...(options.read ? { readMessageId: options.read } : {}), ...(options.next ? { nextStep: options.next } : {}),
      ...(options.blocked ? { status: 'blocked', blockers: options.blocked } : {}), ...(options.needs ? { needs: options.needs } : {}), ...(options.to ? { nextAgent: options.to } : {}),
      ...answers(options),
    }));
  }
  for (const [command, status, description] of [
    ['pause', 'paused', 'Pause work on a task, because the user asked'],
    ['resume', 'ready', 'Unpause, unblock or reopen work on a task, because the user asked'],
    ['cancel', 'cancelled', 'Cancel work on a task, because the user asked'],
  ]) {
    task.command(`${command} <taskId>`).description(description).requiredOption('--reason <text>', 'Why, in the user’s words').option('--user <id>', 'User who asked', 'user')
      .action((taskId: string, options: { reason: string; user: string }) => run('set_work_status', { taskId, status, userId: options.user, reason: options.reason }));
  }
}
