import type { Computer, Json, Scenario } from '../scenario.ts';
import { ODD } from './goals.ts';

const CONTEXT = { projectRoot: '/work/app', branch: 'dev', baseCommit: 'abc123', workingTreeSummary: 'Clean', relatedFiles: [{ path: 'a.ts', description: 'The start' }] };
const checks = [{ name: 'Tests pass', command: 'npm test', result: 'passed', evidence: '40 passed' }];

async function goalWithTasks(c: Computer, titles: string[]): Promise<{ goal: Json; tasks: Json[] }> {
  const goal = await c.tool('create_goal', { title: 'Build the app' });
  const tasks = [];
  for (const title of titles) tasks.push((await c.tool('add_task', { tabId: goal.tabId, title })).added);
  return { goal, tasks };
}
const END_CLAIMS = "UPDATE claims SET expires_at = '2020-01-01T00:02:00.000Z', heartbeat_at = '2020-01-01T00:00:00.000Z'";

// The work tools of the MCP server.
export async function workTools(s: Scenario): Promise<void> {
  const c = await s.computer('Ada');
  const { goal, tasks: [login, logo, words] } = await goalWithTasks(c, ['Add login', 'Draw a logo', 'Write the words']);
  await c.tool('get_task_work', { taskId: login.id });
  const max = await c.tool('claim_task', { taskId: login.id, providerHandle: 'claude', agentName: 'max', skills: ['code', 'unity'] });
  const mine = (work: Json, taskId = login.id) => ({ taskId, agentId: work.agentId, claimId: work.claim.id });
  await c.tool('claim_task', { taskId: login.id, providerHandle: 'codex', agentName: 'neon' });
  await c.tool('claim_task', { taskId: login.id, providerHandle: 'claude', agentName: 'max', agentId: max.agentId });
  await c.tool('claim_task', { taskId: logo.id, providerHandle: 'Bad Handle', agentName: 'max' });
  await c.tool('renew_claim', mine(max));
  await c.tool('renew_claim', { ...mine(max), claimId: 'lease_wrong' });
  await c.tool('save_progress', { ...mine(max), summary: 'The form works', nextStep: 'Check the password', completedSteps: ['Form'], decisions: ['No email login'], checks, artifacts: [{ path: 'login.ts', description: ODD }],
    pendingOperations: [{ id: 'deploy-1', action: 'Deploy', state: 'planned', evidence: null }], context: CONTEXT });
  await c.tool('save_progress', { ...mine(max), summary: 'No next step' });
  await c.tool('get_task_work', { taskId: login.id });
  await c.tool('hand_off_task', { ...mine(max), summary: 'Half done', nextStep: 'Look at the colours', needs: ['vision'], nextAgent: '@neon' });
  await c.tool('claim_task', { taskId: login.id, providerHandle: 'codex', agentName: 'neon', skills: ['code'] });
  const neon = await c.tool('claim_task', { taskId: login.id, providerHandle: 'codex', agentName: 'neon', skills: ['vision'] });
  await c.tool('hand_off_task', { ...mine(neon), summary: 'Stuck', nextStep: 'Get the key', status: 'blocked', blockers: ['No API key'] });
  await c.tool('claim_task', { taskId: login.id, providerHandle: 'claude', agentName: 'max', skills: ['vision'], agentId: max.agentId });
  await c.tool('set_work_status', { taskId: login.id, status: 'ready', reason: 'Here is the key' });
  await c.tool('set_work_status', { taskId: login.id, status: 'paused', reason: 'Not today' });
  await c.tool('claim_task', { taskId: login.id, providerHandle: 'claude', agentName: 'max', skills: ['vision'], agentId: max.agentId });
  await c.tool('set_work_status', { taskId: login.id, status: 'ready', reason: 'Go on', userId: 'sam' });

  s.note('An agent went away, so its claim ended');
  await c.tool('claim_task', { taskId: logo.id, providerHandle: 'claude', agentName: 'max', agentId: max.agentId });
  const old = await c.tool('claim_task', { taskId: words.id, providerHandle: 'claude', agentName: 'leo' });
  c.sql(END_CLAIMS);
  await c.tool('get_task_work', { taskId: words.id });
  await c.tool('save_progress', { ...mine(old, words.id), summary: 'Late', nextStep: 'Too late' });
  await c.tool('claim_task', { taskId: words.id, providerHandle: 'claude', agentName: 'ada' });

  s.note('Finishing, with rules and with the review step');
  await c.tool('add_rules', { tabId: goal.tabId, rules: ['Run the tests'], by: 'person:user' });
  const { rules: [rule] } = await c.tool('add_rules', { nodeId: login.id, rules: ['No new packages'], by: 'person:user' });
  const again = await c.tool('claim_task', { taskId: login.id, providerHandle: 'claude', agentName: 'max', skills: ['vision'], agentId: max.agentId });
  await c.tool('toggle_task', { nodeId: login.id, completed: true, by: 'agent:claude:max' });
  await c.tool('finish_task', { ...mine(again), summary: 'A deploy is still planned' });
  await c.tool('save_progress', { ...mine(again), summary: 'Deployed', nextStep: 'Finish', pendingOperations: [{ id: 'deploy-1', action: 'Deploy', state: 'confirmed', evidence: 'It is live' }] });
  await c.tool('finish_task', { ...mine(again), summary: 'Login works' });
  const goalRule = (await c.tool('get_goal_map', { tabId: goal.tabId })).tree.rules[0];
  const answers = [{ ruleId: goalRule.ruleId, followed: true, note: '40 passed' }, { ruleId: rule.id, followed: false, note: 'Needed one' }];
  await c.tool('finish_task', { ...mine(again), summary: 'Login works', rules: answers });
  await c.tool('finish_task', { ...mine(again), summary: 'Login works', rules: answers, brokenRulesAccepted: true, checks });
  await c.tool('finish_task', { ...mine(again), summary: 'Twice' });
  await c.tool('get_task_work', { taskId: login.id });
  await c.tool('set_review_step', { tabId: goal.tabId, on: true });
  const draw = await c.tool('claim_task', { taskId: logo.id, providerHandle: 'claude', agentName: 'max', agentId: max.agentId });
  await c.tool('finish_task', { ...mine(draw, logo.id), summary: 'Drew it', rules: [answers[0]] });
  await c.tool('get_task_work', { taskId: logo.id });
  await c.tool('set_task_state', { nodeId: logo.id, state: 'open', reason: 'Make it blue' });
  await c.tool('get_task_work', { taskId: logo.id });
  await c.tool('set_work_status', { taskId: words.id, status: 'cancelled', reason: 'No words' });
  await c.tool('set_work_status', { taskId: words.id, status: 'done', reason: 'Not a status' });
  await c.tool('get_task_work', { taskId: 'gl_zzz9' });
  await c.tool('get_goal_map', { tabId: goal.tabId });
  c.saveData();
}

// The chat tools of the MCP server.
export async function chatTools(s: Scenario): Promise<void> {
  const c = await s.computer('Ada');
  const tool = (name: string, args: Record<string, unknown> = {}) => c.tool(`goaal_chat_${name}`, args);
  await tool('get_protocol');
  await tool('list_threads');
  const { goal, tasks: [login, logo, words, other] } = await goalWithTasks(c, ['Add login', 'Draw a logo', 'Write the words', 'Something else']);
  await tool('create_thread', { taskId: login.id, userId: 'sam', request: 'Let people log in', acceptanceCriteria: ['It works'], constraints: ['No email'], context: CONTEXT });
  await tool('create_thread', { taskId: login.id, userId: 'sam', request: 'Twice', acceptanceCriteria: ['Never'] });
  await tool('create_thread', { taskId: logo.id, userId: 'sam', request: ODD, acceptanceCriteria: ['Blue'], needs: ['image'] });
  await tool('create_thread', { taskId: goal.tabId, userId: 'sam', request: 'Talk about the goal', acceptanceCriteria: ['Talked'] });
  await tool('create_thread', { taskId: 'gl_zzz9', userId: 'sam', request: 'Lost', acceptanceCriteria: ['Lost'] });

  s.note('Joining and posting');
  const max = await tool('join', { taskId: login.id, providerHandle: 'claude', agentName: 'max', skills: ['code'] });
  const neon = await tool('join', { taskId: login.id, providerHandle: 'codex', agentName: 'neon', skills: ['image', 'vision'] });
  await tool('join', { taskId: login.id, providerHandle: 'claude', agentName: 'x'.repeat(41) });
  let request = 0;
  const post = (agent: Json, body: string, more = {}) => tool('append_message', { taskId: login.id, authorKind: 'agent', authorId: agent.agentId, clientRequestId: `request-${++request}`, body, ...more });
  const hello = await post(max, `Hello @neon ${ODD}`);
  const question = await post(neon, '@max which colour?', { type: 'question' });
  await post(neon, 'Is this a question?', { type: 'question', replyTo: hello.message?.id });
  await post(max, 'An answer to nothing', { type: 'answer' });
  await post(max, 'Blue', { type: 'answer', replyTo: question.message?.id });
  await post(max, 'Reply to a message that is not there', { replyTo: 'msg_missing' });
  await tool('append_message', { taskId: login.id, authorKind: 'agent', authorId: max.agentId, clientRequestId: 'request-1', body: `Hello @neon ${ODD}` });
  await tool('append_message', { taskId: login.id, authorKind: 'agent', authorId: max.agentId, clientRequestId: 'request-1', body: 'The same ID, another text' });
  await tool('append_message', { taskId: login.id, authorKind: 'agent', authorId: 'claude:stranger:00000000', clientRequestId: 'x', body: 'Never joined' });
  await tool('append_message', { taskId: login.id, authorKind: 'user', authorId: 'sam', clientRequestId: 'u1', body: '@neon and @max: well done' });
  await tool('append_message', { taskId: login.id, authorKind: 'tool', authorId: 'npm', agentId: max.agentId, clientRequestId: 't1', body: '40 passed' });
  for (let index = 0; index < 12; index++) await tool('append_message', { taskId: logo.id, authorKind: 'user', authorId: 'sam', clientRequestId: `many-${index}`, body: `Message number ${index} about blue boxes` });
  await tool('get_thread', { taskId: login.id });
  await tool('get_thread', { taskId: login.id, agentId: neon.agentId, limit: 2 });
  const page = await tool('get_thread', { taskId: logo.id, limit: 5 });
  await tool('get_thread', { taskId: logo.id, limit: 5, beforeMessageId: page.nextBeforeMessageId });
  await tool('get_thread', { taskId: logo.id, limit: 101 });
  await tool('get_thread', { taskId: words.id });
  await tool('search', { query: 'blue boxes', limit: 3 });
  await tool('search', { query: 'BLUE', goalId: goal.tabId });
  await tool('search', { query: '日本語' });
  await tool('search', { query: '%' });
  await tool('search', { query: 'nothing says this' });

  s.note('Owning the work');
  const revision = async (taskId: string) => (await tool('get_thread', { taskId, limit: 1 })).thread.revision;
  await tool('claim_task', { taskId: login.id, expectedRevision: 99, providerHandle: 'claude', agentName: 'max', agentId: max.agentId });
  const claimed = await tool('claim_task', { taskId: login.id, expectedRevision: await revision(login.id), providerHandle: 'claude', agentName: 'max', agentId: max.agentId, skills: ['code'] });
  await tool('claim_task', { taskId: login.id, expectedRevision: await revision(login.id), providerHandle: 'codex', agentName: 'neon', agentId: neon.agentId });
  const owner = async (taskId = login.id, state = claimed) => ({ taskId, expectedRevision: await revision(taskId), agentId: state.agentId, leaseId: state.thread.lease.id });
  await tool('renew_claim', await owner());
  await tool('renew_claim', { ...await owner(), leaseId: 'lease_wrong' });
  const draft = async (more: Json, agentId = max.agentId) => {
    const { updatedAt: _, ...checkpoint } = (await tool('get_thread', { taskId: login.id, agentId })).checkpointDraft;
    return { ...checkpoint, ...more };
  };
  await tool('save_checkpoint', { ...await owner(), checkpoint: await draft({ summary: 'The form works', nextStep: 'Check the password', completedSteps: ['Form'], checks }) });
  await tool('save_checkpoint', { ...await owner(), checkpoint: await draft({ summary: '', nextStep: null }) });
  await tool('release_task', { ...await owner(), checkpoint: await draft({ summary: 'Over to you', nextStep: 'Colours' }), needs: ['vision'], nextAgent: 'neon' });
  await tool('inbox', { agentId: neon.agentId });
  const second = await tool('claim_task', { taskId: login.id, expectedRevision: await revision(login.id), providerHandle: 'codex', agentName: 'neon', agentId: neon.agentId });
  await tool('release_task', { ...await owner(login.id, second), checkpoint: await draft({ summary: 'Stuck', nextStep: 'Get a key', blockers: ['No key'] }, neon.agentId), status: 'blocked' });
  const user = async (taskId = login.id) => ({ taskId, expectedRevision: await revision(taskId), userId: 'sam', reason: 'Because I say so' });
  await tool('resume_task', await user());
  await tool('pause_task', await user());
  await tool('pause_task', await user());
  await tool('list_threads', { status: 'paused' });
  await tool('resume_task', await user());
  const third = await tool('claim_task', { taskId: login.id, expectedRevision: await revision(login.id), providerHandle: 'claude', agentName: 'max', agentId: max.agentId, skills: ['vision'] });
  await tool('complete_task', { ...await owner(login.id, third), checkpoint: await draft({ summary: 'Done', nextStep: 'There is more' }) });
  await tool('complete_task', { ...await owner(login.id, third), checkpoint: await draft({ summary: 'Done', nextStep: null, blockers: [], checks }) });
  await tool('complete_task', { ...await owner(login.id, third), checkpoint: await draft({ summary: 'Done', nextStep: null, blockers: [], checks: [{ ...checks[0], name: 'It works' }] }) });
  await tool('cancel_task', await user());
  await tool('cancel_task', await user(logo.id));

  s.note('On call');
  await tool('set_skills', { agentId: max.agentId, skills: ['code', 'research', 'unity'] });
  await tool('set_skills', { agentId: max.agentId, skills: ['Not A Skill!'] });
  await tool('set_skills', { agentId: 'claude:stranger:00000000', skills: ['code'] });
  await tool('create_thread', { taskId: words.id, userId: 'sam', request: 'Write them', acceptanceCriteria: ['Written'], needs: ['writing'] });
  await tool('create_thread', { taskId: other.id, userId: 'sam', request: 'Code it', acceptanceCriteria: ['Coded'], needs: ['code'] });
  const onCall = await tool('on_call', { action: 'start', goalId: goal.tabId, providerHandle: 'claude', agentName: 'night', skills: ['code'], intervalMinutes: 15, hours: 8, wakeMethod: 'cron every 15 minutes' });
  await tool('on_call', { action: 'start', goalId: goal.tabId, providerHandle: 'claude', agentName: 'night', intervalMinutes: 1 });
  await tool('on_call', { action: 'list', goalId: goal.tabId });
  await tool('inbox', { agentId: onCall.agentId });
  await tool('append_message', { taskId: other.id, authorKind: 'user', authorId: 'sam', clientRequestId: 'wake', body: '@night please start' });
  await tool('on_call', { action: 'check', agentId: onCall.agentId, goalId: goal.tabId });
  await tool('inbox', { agentId: onCall.agentId });
  await tool('on_call', { action: 'leave', agentId: onCall.agentId });
  await tool('on_call', { action: 'check', agentId: onCall.agentId });
  await tool('on_call', { action: 'list' });
  await tool('list_threads');

  s.note('A deleted goal keeps its chats');
  await c.tool('create_goal', { title: 'Another goal' });
  await c.tool('close_goal', { tabId: goal.tabId });
  await tool('list_threads');
  await tool('get_thread', { taskId: login.id, limit: 2 });
  await tool('join', { taskId: login.id, providerHandle: 'claude', agentName: 'late' });
  c.saveData();
}

// The commands for agents: goaal task start and goaal chat.
export async function workCommands(s: Scenario): Promise<void> {
  const c = await s.computer('Ada');
  const goal = await c.cli('goal', 'create', 'Build the app');
  const task = async (title: string) => (await c.cli('task', 'add', title, '--tab', goal.tabId)).added.id as string;
  const [login, logo, words] = [await task('Add login'), await task('Draw a logo'), await task('Write the words')];
  s.note('goaal task');
  await c.cli('task', 'work', login);
  const max = await c.cli('task', 'start', login, '--provider', 'claude', '--name', 'max', '--skills', 'code, vision');
  await c.cli('task', 'start', login, '--provider', 'codex', '--name', 'neon');
  await c.cli('task', 'start', login);
  const own = (work: Json) => ['--agent', work.agentId as string, '--claim', work.claim.id as string];
  await c.cli('task', 'renew', login, ...own(max));
  await c.cli('task', 'progress', login, ...own(max), '--summary', 'The form works', '--next', 'Password', '--done', 'Form', '--done', 'Button', '--check', 'Tests pass=npm test: 40 passed',
    '--file', c.file('more.json', JSON.stringify({ decisions: ['No email'], context: CONTEXT })));
  await c.cli('task', 'progress', login, ...own(max), '--summary', 'Bad check', '--next', 'x', '--check', 'no evidence');
  await c.cli('task', 'handoff', login, ...own(max), '--summary', 'Stuck', '--next', 'Key', '--blocked', 'No key', '--needs', 'code', '--to', '@neon');
  await c.cli('task', 'resume', login, '--reason', 'Here is the key');
  await c.cli('task', 'pause', login, '--reason', 'Not today');
  await c.cli('task', 'pause', login);
  await c.cli('task', 'resume', login, '--reason', 'Go', '--user', 'sam');
  const { rules: [rule] } = await c.cli('task', 'rule', 'add', login, 'No new packages');
  const neon = await c.cli('task', 'start', login, '--provider', 'codex', '--name', 'neon', '--skills', 'code');
  await c.cli('task', 'finish', login, ...own(neon), '--summary', 'Works');
  await c.cli('task', 'finish', login, ...own(neon), '--summary', 'Works', '--followed', 'no text');
  await c.cli('task', 'finish', login, ...own(neon), '--summary', 'Works', '--broken', `${rule.id}=Needed one`, '--broken-accepted');
  await c.cli('task', 'cancel', words, '--reason', 'No words');
  await c.cli('task', 'work', login);

  s.note('goaal chat');
  await c.cli('chat', 'protocol');
  await c.cli('chat', 'create', logo, '--request', 'Draw it', '--accept', 'Blue', '--accept', 'Round', '--constraint', 'No text', '--context', c.file('context.json', JSON.stringify(CONTEXT)), '--needs', 'image');
  await c.cli('chat', 'create', logo, '--request', 'No criteria');
  await c.cli('chat', 'list');
  await c.cli('chat', 'list', '--status', 'nope');
  const ada = await c.cli('chat', 'join', logo, '--provider', 'claude', '--name', 'ada', '--skills', 'image');
  const sent = await c.cli('chat', 'send', logo, '--agent', ada.agentId, '--text', 'Which blue?', '--type', 'question', '--request-id', 'one');
  await c.cli('chat', 'send', logo, '--text', 'Light blue', '--reply-to', sent.message.id);
  await c.cli('chat', 'send', logo, '--text', 'x', '--user', 'sam', '--agent', ada.agentId);
  await c.cli('chat', 'send', logo, '--text', 'saved logo.png', '--tool', 'pen', '--agent', ada.agentId);
  await c.cli('chat', 'send', logo, '--text', 'x', '--tool', 'pen');
  await c.cli('chat', 'show', logo, '--agent', ada.agentId);
  const page = await c.cli('chat', 'show', logo, '--limit', '2');
  await c.cli('chat', 'show', logo, '--limit', '2', '--before', page.nextBeforeMessageId);
  await c.cli('chat', 'search', 'light', 'blue', '--goal', goal.tabId, '--limit', '5');
  await c.cli('chat', 'search', 'blue', '--limit', 'many');
  const revision = async () => String((await c.quiet('chat', 'show', logo, '--limit', '1')).json.thread.revision);
  const started = await c.cli('chat', 'start', logo, '--revision', await revision(), '--provider', 'claude', '--name', 'ada', '--agent', ada.agentId);
  await c.cli('chat', 'claim', logo, '--revision', 'x', '--provider', 'claude', '--name', 'ada');
  const owner = async (work: Json) => ['--revision', await revision(), '--agent', work.agentId as string, '--lease', work.thread.lease.id as string];
  await c.cli('chat', 'renew', logo, ...await owner(started));
  const draft = async (more: Json) => JSON.stringify({ ...(await c.quiet('chat', 'show', logo, '--agent', ada.agentId)).json.checkpointDraft, ...more });
  await c.cli('chat', 'checkpoint', logo, ...await owner(started), '--file', c.file('checkpoint.json', await draft({ summary: 'A circle', nextStep: 'Colour' })));
  await c.cliWith({ stdin: await draft({ summary: 'Coloured', nextStep: 'Look at it' }) }, 'chat', 'handoff', logo, ...await owner(started), '--file', '-', '--needs', 'image', '--next', '@ada');
  await c.cli('chat', 'pause', logo, '--revision', await revision(), '--reason', 'Wait');
  await c.cli('chat', 'unpause', logo, '--revision', await revision(), '--reason', 'Go');
  const again = await c.cli('chat', 'resume', logo, '--revision', await revision(), '--provider', 'claude', '--name', 'ada', '--agent', ada.agentId);
  await c.cli('chat', 'complete', logo, ...await owner(again), '--file', c.file('done.json', await draft({ summary: 'Done', nextStep: null, checks: ['Blue', 'Round'].map(name => ({ ...checks[0], name })) })));
  await c.cli('chat', 'create', words, '--request', 'Write', '--accept', 'Written');
  await c.cli('chat', 'cancel', words, '--revision', '99', '--reason', 'Wrong revision');
  await c.cli('chat', 'show', words);
  await c.cli('chat', 'skills', ada.agentId, '--skills', 'image,writing');
  const night = await c.cli('chat', 'on-call', 'start', '--goal', goal.tabId, '--provider', 'claude', '--name', 'night', '--skills', 'code', '--every', '30', '--hours', '2', '--wake', 'cron');
  await c.cli('chat', 'on-call', 'list', '--goal', goal.tabId);
  await c.cli('chat', 'on-call', 'check', '--agent', night.agentId);
  await c.cli('chat', 'inbox', '--agent', night.agentId);
  await c.cli('chat', 'on-call', 'leave', '--agent', night.agentId);
  const cancel = await task('Cancel me');
  await c.cli('chat', 'create', cancel, '--request', 'x', '--accept', 'x');
  await c.cli('chat', 'cancel', cancel, '--revision', String((await c.quiet('chat', 'show', cancel)).json.thread.revision), '--reason', 'Stop');
  c.saveData();
}
