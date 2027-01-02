// Tests of chats and work. tests/source/one-server.test.ts runs them.
import assert from 'node:assert/strict';
import type { NewPerson, Person } from './goal-suite.ts';

const max = { providerHandle: 'claude', agentName: 'max' };
const zoe = { providerHandle: 'codex', agentName: 'zoe' };
const DONE = 'It works';

// A goal with one task. With `id`, the same IDs each time.
async function withTask(person: Person, id = 'a') {
  const { revision, workspace } = (await person.api('GET', 'workspace')).body;
  const tabs = [...workspace?.tabs ?? [], { id: `tab_${id}`, tree: { id: `node_${id}`, title: `Goal ${id}`, children: [{ id: `node_${id}1`, title: `Task ${id}` }] } }];
  assert.equal((await person.api('PUT', 'workspace', { revision, workspace: { tabs } })).status, 200);
  return { goalId: `tab_${id}`, taskId: `node_${id}1` };
}
const startChat = (person: Person, taskId: string, more: object = {}) => person.tool('goaal_chat_create_thread', { taskId, userId: 'sam', request: 'Please do this.', acceptanceCriteria: [DONE], ...more });
const post = (person: Person, taskId: string, agentId: string, clientRequestId: string, body: string, more: object = {}) =>
  person.tool('goaal_chat_append_message', { taskId, authorKind: 'agent', authorId: agentId, clientRequestId, body, ...more });
const thread = (person: Person, taskId: string, more: object = {}) => person.tool('goaal_chat_get_thread', { taskId, limit: 100, ...more });
const history = async (person: Person, query: string) => (await person.api('GET', `chats?${query}`)).body;
const work = async (person: Person, goalId: string) => (await person.api('GET', `work?goalId=${goalId}`)).body.work;
// Makes a claim run out now.
async function expire(person: Person, claimId: string): Promise<void> {
  const [row] = await person.sql(`SELECT expires_at FROM claims WHERE id = '${claimId}'`);
  const [from, to] = typeof row.expires_at === 'number' ? [1, 2] : ["'2020-01-01T00:00:00.000Z'", "'2020-01-01T00:02:00.000Z'"];
  await person.sql(`UPDATE claims SET heartbeat_at = ${from}, expires_at = ${to} WHERE id = '${claimId}'`);
}

export const chatTests: Record<string, (newPerson: NewPerson) => Promise<void>> = {

  async 'an agent does a task from start to finish in its chat, and the user sends it back'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    await sam.tool('set_review_step', { tabId: goalId, on: true });
    let state = await startChat(sam, taskId, { needs: ['code'], context: { projectRoot: '/work', branch: 'main', baseCommit: null, workingTreeSummary: null, relatedFiles: [] } });
    await assert.rejects(startChat(sam, taskId), /already has a chat/);
    await assert.rejects(sam.tool('goaal_chat_claim_task', { taskId, expectedRevision: state.revision, ...max }), /needs skills/);
    await assert.rejects(sam.tool('goaal_chat_claim_task', { taskId, expectedRevision: 99, ...max, skills: ['code'] }), /revision conflict/);
    state = await sam.tool('goaal_chat_claim_task', { taskId, expectedRevision: state.revision, ...max, skills: ['code'] });
    const claim = { taskId, agentId: state.agentId, leaseId: state.thread.lease.id };
    const checkpoint = { ...state.checkpointDraft, summary: 'All done', nextStep: null, checks: [{ name: DONE, command: null, result: 'passed', evidence: 'Saw it' }] };
    delete checkpoint.updatedAt;
    state = await sam.tool('goaal_chat_save_checkpoint', { ...claim, expectedRevision: state.revision, checkpoint: { ...checkpoint, nextStep: 'Check it' } });
    state = await sam.tool('goaal_chat_renew_claim', { ...claim, expectedRevision: state.revision });
    checkpoint.throughMessageId = state.latestMessageId;
    state = await sam.tool('goaal_chat_complete_task', { ...claim, expectedRevision: state.revision, checkpoint });
    assert.deepEqual([state.taskState, state.thread.status], ['review', 'done']);

    assert.deepEqual((await sam.api('POST', 'chats', { goalId, sendBack: taskId })).body, { reopened: true });
    assert.deepEqual((await sam.api('POST', 'chats', { goalId, sendBack: taskId })).body, { reopened: false });
    assert.equal((await thread(sam, taskId)).thread.status, 'ready');
    assert.equal((await sam.tool('goaal_chat_list_threads', { status: 'ready' })).threads[0].messageCount, 5);
    state = await thread(sam, taskId);
    state = await sam.tool('goaal_chat_pause_task', { taskId, expectedRevision: state.revision, userId: 'sam', reason: 'Wait' });
    state = await sam.tool('goaal_chat_resume_task', { taskId, expectedRevision: state.revision, userId: 'sam', reason: 'Go on' });
    state = await sam.tool('goaal_chat_cancel_task', { taskId, expectedRevision: state.revision, userId: 'sam', reason: 'No' });
    assert.equal(state.thread.status, 'cancelled');
    assert.equal((await sam.tool('goaal_chat_get_protocol')).name, 'Goaal agent chat protocol');
  },

  async 'only one of many agents gets a task that they claim at once'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    const claims = await Promise.allSettled(Array.from({ length: 10 }, (_, index) => sam.tool('claim_task', { taskId, providerHandle: 'claude', agentName: `agent${index}` })));
    assert.equal(claims.filter(claim => claim.status === 'fulfilled').length, 1);
    for (const claim of claims) if (claim.status === 'rejected') assert.match(claim.reason.message, /cannot be claimed/);
    assert.equal((await work(sam, goalId)).length, 1);
  },

  async 'another agent takes over a claim that ran out'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    const first = await sam.tool('claim_task', { taskId, ...max });
    await expire(sam, first.claim.id);
    assert.deepEqual(await work(sam, goalId), [{ taskId, status: 'in_progress', agent: 'max', active: false }]);
    const second = await sam.tool('claim_task', { taskId, ...zoe });
    assert.notEqual(second.claim.id, first.claim.id);
    await assert.rejects(sam.tool('save_progress', { taskId, agentId: first.agentId, claimId: first.claim.id, summary: 'Late', nextStep: 'More' }), /claim ended/);
    assert.equal((await sam.tool('get_task_work', { taskId })).workingNow, 'zoe');
  },

  async 'task mutations refresh active claims, and an agent finishes cleanly after expiry or without IDs'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    const claimed = await sam.tool('claim_task', { taskId, ...max });
    await expire(sam, claimed.claim.id);
    assert.equal((await work(sam, goalId))[0].active, false);
    // Piggyback renewal on an existing task mutation revives the claim with zero extra renew_claim calls.
    await sam.tool('set_notes', { nodeId: taskId, notes: '- [ ] Step 1' });
    assert.equal((await work(sam, goalId))[0].active, true);
    await sam.tool('check_note', { nodeId: taskId, item: 1, done: true });
    // Even after idle expiry (when nobody else took the task), the same agent can finish without repeating IDs.
    await expire(sam, claimed.claim.id);
    const saved = await sam.tool('save_progress', { taskId, summary: 'Halfway', nextStep: 'Wrap up' });
    assert.equal(saved.workingNow, 'max');
    const finished = await sam.tool('finish_task', { taskId, summary: 'Done' });
    assert.equal(finished.task.state, 'complete');

    // Finishing an unclaimed task directly still works and enforces open subtasks/rules.
    const { added: second } = await sam.tool('add_task', { tabId: goalId, title: 'Direct finish' });
    await sam.tool('add_rules', { nodeId: second.id, rules: ['Run tests'], by: 'person:user' });
    await assert.rejects(sam.tool('finish_task', { taskId: second.id, summary: 'Tried without rules' }), /rule/i);
    const direct = await sam.tool('finish_task', {
      taskId: second.id, summary: 'Verified',
      rules: [{ ruleId: (await sam.tool('get_task_work', { taskId: second.id })).rules[0].ruleId, followed: true, note: 'Tests passed' }],
    });
    assert.equal(direct.task.state, 'complete');
  },

  async 'an agent on call finds its work, its mentions and nothing twice'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    await startChat(sam, taskId);
    const { agentId } = await sam.tool('goaal_chat_on_call', { action: 'start', goalId, ...max, skills: ['code', 'unity'], hours: 1 });
    const writer = (await sam.tool('goaal_chat_join', { taskId, ...zoe })).agentId;
    await post(sam, taskId, writer, 'r1', 'Can @max look?', { type: 'question' });
    const found = await sam.tool('goaal_chat_inbox', { agentId });
    assert.deepEqual([found.readyTasks.length, found.mentions.length, found.mentions[0].from], [1, 1, writer]);
    assert.match((await sam.tool('goaal_chat_inbox', { agentId, goalId })).note, /too soon/);
    await sam.tool('goaal_chat_set_skills', { agentId, skills: ['writing'] });
    const { onCall } = await sam.tool('goaal_chat_on_call', { action: 'list', goalId });
    assert.deepEqual(onCall.map((entry: { name: string; skills: string[] }) => [entry.name, entry.skills]), [['max', ['writing']]]);
    assert.equal((await history(sam, `goalId=${goalId}`)).onCall.length, 1);
    assert.deepEqual((await sam.tool('goaal_chat_on_call', { action: 'leave', agentId })).left, [goalId]);
  },

  async 'on-call inbox reports recentlyCompleted tasks finished by other agents'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    const { added: second } = await sam.tool('add_task', { tabId: goalId, title: 'Upstream work' });
    const { agentId: watcher } = await sam.tool('goaal_chat_on_call', { action: 'start', goalId, ...max, skills: ['code'], hours: 1 });
    // Another agent finishes the upstream task; the watching agent sees it in recentlyCompleted.
    await sam.tool('claim_task', { taskId: second.id, ...zoe });
    await sam.tool('finish_task', { taskId: second.id, summary: 'Done upstream' });
    const found = await sam.tool('goaal_chat_inbox', { agentId: watcher, goalId });
    assert.equal(found.recentlyCompleted.length, 1);
    assert.deepEqual([found.recentlyCompleted[0].taskId, found.recentlyCompleted[0].state, found.recentlyCompleted[0].by], [second.id, 'complete', 'zoe (codex)']);
    // Tasks finished by the watching agent itself are not echoed back to it.
    await sam.tool('claim_task', { taskId, ...max });
    await sam.tool('finish_task', { taskId, summary: 'Done by max' });
    const next = await sam.tool('goaal_chat_inbox', { agentId: watcher, goalId });
    assert.equal((next.recentlyCompleted ?? []).some((item: { taskId: string }) => item.taskId === taskId), false);
  },

  async 'a person writes to the whole goal and under a post, and each message is saved once'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    const write = (id: string, body: unknown, more: object = {}) => sam.api('POST', 'chats', { goalId, post: { id, body, ...more } });
    assert.equal((await history(sam, `goalId=${goalId}`)).maxMessageLength, 10_000);

    // The first message starts the chat of the goal. The page sends it again when the answer got lost.
    const [first, again] = await Promise.all([write('m1', ' Hello **all** '), write('m1', 'Hello **all**')]);
    assert.deepEqual([first.status, again.body], [200, first.body]);
    await write('m2', 'Second');
    const { threads: [talk, ...rest] } = await history(sam, `goalId=${goalId}`);
    assert.deepEqual([rest.length, talk.taskId, talk.title], [0, 'node_a', 'Goal a']);
    assert.deepEqual(talk.messages.map((one: any) => [one.body, one.author, one.replyTo]), [['Hello **all**', { kind: 'user', id: 'user' }, null], ['Second', { kind: 'user', id: 'user' }, null]]);
    assert.equal((await write('m1', 'Other words')).status, 409);

    // A comment stays in the chat of its post, also in the chat of one task.
    const started = await startChat(sam, taskId);
    const { body: { messageId } } = await write('m3', 'I will help', { replyTo: started.thread.request.messageId });
    assert.partialDeepStrictEqual((await thread(sam, taskId)).thread.messages.at(-1), { id: messageId, type: 'answer', body: 'I will help' });
    assert.deepEqual([(await write('m4', 'Hi', { replyTo: 'msg_gone' })).status, (await write('m5', '  ')).status, (await write('m6', 7)).status, (await write('../m', 'Hi')).status], [404, 400, 400, 400]);
    assert.equal((await sam.api('POST', 'chats', { goalId: 'tab_gone', post: { id: 'm7', body: 'Hi' } })).status, 404);

    // Too long, and too many.
    assert.equal((await write('long', 'é'.repeat(10_000))).status, 200);
    assert.deepEqual([(await write('longer', 'x'.repeat(10_001))).status, (await write('longest', 'x'.repeat(200_000))).status], [413, 413]);
    const many = [];
    for (let index = 0; index < 28; index++) many.push((await write(`n${index}`, `Number ${index}`)).status);
    assert.deepEqual([many.filter(status => status === 200).length, many.at(-1)], [26, 429]);
    assert.equal((await write('m2', 'Second')).status, 200, 'what is saved already is not one more');
  },

  async 'talk in the chat of a goal is not work, until the user asks for it'(newPerson) {
    const sam = await newPerson();
    const { goalId } = await withTask(sam);
    await sam.api('POST', 'chats', { goalId, post: { id: 'm1', body: 'Good morning' } });
    assert.deepEqual(await work(sam, goalId), []);
    assert.equal((await sam.tool('get_task_work', { taskId: 'node_a' })).status, 'not_started');
    assert.deepEqual((await sam.tool('goaal_chat_list_threads', { status: 'ready' })).threads, []);
    assert.equal((await sam.tool('goaal_chat_list_threads')).threads[0].onlyTalk, true);
    const { agentId } = await sam.tool('goaal_chat_on_call', { action: 'start', goalId, ...max, hours: 1 });
    assert.equal((await sam.tool('goaal_chat_inbox', { agentId })).nothingNew, true);
    const { revision, claimable } = await thread(sam, 'node_a');
    assert.equal(claimable, false);
    await assert.rejects(sam.tool('goaal_chat_claim_task', { taskId: 'node_a', expectedRevision: revision, ...max }), /only talk/);
    const claimed = await sam.tool('claim_task', { taskId: 'node_a', ...max });
    assert.equal(claimed.chat.latest[0].preview, 'Good morning');
    assert.deepEqual((await work(sam, goalId)).map((one: any) => one.status), ['in_progress']);
    await sam.tool('hand_off_task', { taskId: 'node_a', agentId: claimed.agentId, claimId: claimed.claim.id, summary: 'Half', nextStep: 'The rest' });
    assert.equal((await sam.tool('goaal_chat_list_threads', { status: 'ready' })).threads.length, 1);
    // A message to work that began without a chat does not change that work.
    const other = await withTask(sam, 'b');
    const began = await sam.tool('claim_task', { taskId: 'node_b', ...max });
    assert.equal((await sam.api('POST', 'chats', { goalId: other.goalId, post: { id: 'm2', body: 'How is it going?' } })).status, 200);
    assert.ok((await sam.tool('renew_claim', { taskId: 'node_b', agentId: began.agentId, claimId: began.claim.id })).claim.expiresAt);
  },

  async 'an agent finds what its user wrote to it, and answers in the same thread'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    await startChat(sam, taskId);
    const { agentId } = await sam.tool('goaal_chat_on_call', { action: 'start', goalId, ...max, hours: 1 });
    const joined = (await sam.tool('goaal_chat_join', { taskId, ...max })).agentId;
    const { message } = await post(sam, taskId, joined, 'r1', 'Blue or green?');
    const write = (id: string, body: string, replyTo: string | null = null) => sam.api('POST', 'chats', { goalId, post: { id, body, replyTo } });
    const { body: { messageId: comment } } = await write('m1', 'Green, please', message.id);
    const { body: { messageId: named } } = await write('m2', 'Hi @max');
    await write('m3', 'Nothing for an agent');
    const { mentions, note } = await sam.tool('goaal_chat_inbox', { agentId });
    assert.deepEqual(mentions.map((one: any) => [one.messageId, one.taskId, one.writer, one.underYourPost]).sort(), [[comment, taskId, 'your user', true], [named, 'node_a', 'your user', undefined]].sort());
    assert.match(note, /replyTo/);
    assert.deepEqual((await thread(sam, taskId, { agentId: joined })).pendingReplies, [{ id: comment, type: 'answer', mentioned: false, underYourPost: true }]);
    await post(sam, taskId, joined, 'r2', 'Green it is', { type: 'answer', replyTo: comment });
    assert.equal((await thread(sam, taskId, { agentId: joined })).pendingReplyCount, 0);
  },
};
