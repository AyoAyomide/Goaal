// The chat and work tests for every way to run the server: see goal-suite.ts.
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
  async 'an agent does a task from start to finish without a chat'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    assert.equal((await sam.tool('get_task_work', { taskId })).status, 'not_started');
    const { agentId, claim: { id: claimId } } = await sam.tool('claim_task', { taskId, ...max });
    const claim = { taskId, agentId, claimId };
    assert.deepEqual(await work(sam, goalId), [{ taskId, status: 'in_progress', agent: 'max', active: true }]);
    await assert.rejects(sam.tool('claim_task', { taskId, ...zoe }), /cannot be claimed/);
    assert.equal((await sam.tool('renew_claim', claim)).claim.id, claimId);
    await sam.tool('save_progress', { ...claim, summary: 'Half', nextStep: 'The rest', decisions: ['Blue'], context: { branch: 'main' } });
    await sam.tool('hand_off_task', { ...claim, summary: 'Over to you', nextStep: 'The rest', nextAgent: 'zoe' });
    const next = await sam.tool('claim_task', { taskId, ...zoe });
    assert.deepEqual([next.progress.summary, next.progress.decisions], ['Over to you', ['Blue']]);
    const finished = await sam.tool('finish_task', { taskId, agentId: next.agentId, claimId: next.claim.id, summary: 'Done' });
    assert.equal(finished.task.state, 'complete');
    assert.deepEqual(await work(sam, goalId), []);
    assert.equal((await sam.api('GET', 'workspace')).body.workspace.tabs[0].tree.children[0].completed, true);
  },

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

  async 'loses, repeats and mixes up nothing when many agents post at once'(newPerson) {
    const sam = await newPerson();
    const { taskId } = await withTask(sam);
    const other = await withTask(sam, 'b');
    for (const id of [taskId, other.taskId]) await startChat(sam, id);
    const agents = await Promise.all([taskId, other.taskId].flatMap(id => [max, zoe].map(async who => ({ id, agentId: (await sam.tool('goaal_chat_join', { taskId: id, ...who })).agentId }))));
    // Every post is sent twice, as an agent does that got no answer.
    await Promise.all(agents.flatMap(({ id, agentId }) => Array.from({ length: 10 }, (_, index) => [1, 2].map(() => post(sam, id, agentId, `r${index}`, `${agentId} ${index}`))).flat()));
    for (const id of [taskId, other.taskId]) {
      const { messages } = (await thread(sam, id)).thread;
      const expected = agents.filter(agent => agent.id === id).flatMap(({ agentId }) => Array.from({ length: 10 }, (_, index) => `${agentId} ${index}`));
      assert.deepEqual(messages.slice(1).map((message: { body: string }) => message.body).sort(), expected.sort());
      assert.deepEqual(messages.map((message: { sequence: number }) => message.sequence), messages.map((_: unknown, index: number) => index + 1));
    }
    const { agentId } = agents[0]!;
    assert.equal((await post(sam, taskId, agentId, 'r0', `${agentId} 0`)).replayed, true);
    await assert.rejects(post(sam, taskId, agentId, 'r0', 'Something else'), /already used with different/);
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

  async 'finds messages with every word, also long, short and odd ones'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    const other = await withTask(sam, 'b');
    for (const id of [taskId, other.taskId]) await startChat(sam, id);
    const long = 'word'.repeat(40);
    const { agentId } = await sam.tool('goaal_chat_join', { taskId, ...max });
    for (const [index, body] of [`Uses ${long} here`, '100% of a_b \\ "it\'s"', 'Größe 👍 日本語', `${'x '.repeat(500)}NEEDLE`].entries()) await post(sam, taskId, agentId, `r${index}`, body);
    const find = async (query: string, more: object = {}) => (await sam.tool('goaal_chat_search', { query, ...more })).messages;
    for (const query of [long, `here ${long} USES`, '100%', 'a_b', '\\', '"it\'s"', '日本語 👍', 'Größe', 'needle']) assert.equal((await find(query)).length, 1, query);
    for (const query of ['1_0%', '%%', 'a%b', `${long}s`, 'needle here']) assert.equal((await find(query)).length, 0, query);
    assert.equal((await find('one two three four five six seven eight nine ten eleven')).length, 0);
    assert.ok((await find('needle'))[0].body.length < 500);
    assert.deepEqual((await find('please')).map((message: { taskId: string }) => message.taskId).sort(), [taskId, other.taskId]);
    assert.equal((await find('please', { goalId })).length, 1);
    assert.equal((await history(sam, `goalId=${goalId}&search=${encodeURIComponent(long)}`)).found.length, 1);
  },

  async 'gives the history of a goal in pages, with a post and its replies'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    assert.deepEqual((await history(sam, `goalId=${goalId}`)).threads, []);
    await startChat(sam, taskId, { context: { projectRoot: '/secret/folder', branch: null, baseCommit: null, workingTreeSummary: null, relatedFiles: [] } });
    const { agentId } = await sam.tool('goaal_chat_join', { taskId, ...max });
    const first = (await post(sam, taskId, agentId, 'first', 'First')).message.id;
    await post(sam, taskId, agentId, 'reply', 'Reply', { type: 'answer', replyTo: first });
    for (let index = 0; index < 5; index++) await post(sam, taskId, agentId, `r${index}`, `Post ${index}`);
    const bodies = (answer: { threads: { messages: { body: string }[] }[] }) => answer.threads[0]!.messages.map(message => message.body);

    const all = await history(sam, `goalId=${goalId}`);
    assert.deepEqual(bodies(all), ['Please do this.', 'First', 'Reply', ...Array.from({ length: 5 }, (_, index) => `Post ${index}`)]);
    assert.equal(all.threads[0].messages[1].replies, 1);
    const page = await history(sam, `goalId=${goalId}&limit=2`);
    assert.deepEqual([bodies(page), page.found.length, page.more, page.revision], [['Please do this.', 'Post 3', 'Post 4'], 2, true, all.revision]);
    assert.deepEqual(bodies(await history(sam, `goalId=${goalId}&limit=1&post=${first}`)), ['Please do this.', 'First', 'Reply', 'Post 4']);
    assert.deepEqual(bodies(await history(sam, `goalId=${goalId}&search=reply`)), ['Please do this.', 'First', 'Reply']);
    for (const secret of ['/secret/folder', 'dataDirectory', '"lease"']) assert.ok(!JSON.stringify(all).includes(secret), secret);

    const newest = await thread(sam, taskId, { limit: 2, agentId });
    assert.deepEqual((await thread(sam, taskId, { limit: 2, beforeMessageId: newest.nextBeforeMessageId })).thread.messages.map((message: { body: string }) => message.body), ['Post 1', 'Post 2']);
    assert.equal((await sam.api('GET', 'chats')).status, 400);
    assert.equal((await sam.api('GET', `chats?goalId=${goalId}&limit=0`)).status, 400);
    assert.equal((await sam.api('PUT', 'chats', {})).status, 405);
    assert.equal((await sam.api('POST', 'work', {})).status, 405);
    assert.equal((await sam.api('POST', 'chats', { goalId, sendBack: taskId })).status, 409);
  },

  async 'a deleted goal keeps its chats, and gets them back when it returns'(newPerson) {
    const sam = await newPerson();
    const { goalId, taskId } = await withTask(sam);
    await withTask(sam, 'b');
    const { thread: { id: chatId } } = await startChat(sam, taskId);
    const { agentId } = await sam.tool('goaal_chat_join', { taskId, ...max });
    await post(sam, taskId, agentId, 'r1', 'Remember this');
    const { body: { workspace } } = await sam.api('GET', 'workspace');
    await sam.tool('close_goal', { tabId: goalId });
    assert.deepEqual((await sam.tool('goaal_chat_list_threads')).threads.map((item: { deleted: boolean }) => item.deleted), [true]);
    assert.deepEqual((await sam.tool('goaal_chat_search', { query: 'remember' })).messages, []);
    assert.equal((await thread(sam, chatId)).thread.messages.length, 2);
    await assert.rejects(post(sam, chatId, agentId, 'r2', 'Too late'), /goal was deleted/);
    await assert.rejects(sam.tool('claim_task', { taskId, ...max }), /not found/i);
    const { revision } = (await sam.api('GET', 'workspace')).body;
    assert.equal((await sam.api('PUT', 'workspace', { revision, workspace })).status, 200);
    await post(sam, taskId, agentId, 'r2', 'Back again');
    assert.deepEqual((await thread(sam, taskId)).thread.messages.map((message: { body: string }) => message.body), ['Please do this.', 'Remember this', 'Back again']);
  },

  async 'keeps odd text in posts, and asks before an agent starts a task that may be from someone else'(newPerson) {
    const sam = await newPerson();
    const { revision } = (await sam.api('GET', 'workspace')).body;
    await sam.api('PUT', 'workspace', { revision, workspace: { tabs: [{ id: 'tab_a', tree: { id: 'node_a', title: 'Shared before', sharedIds: true, children: [{ id: 'node_a1', title: 'Zoë 👍\0 \ud83d' }] } }] } });
    const taskId = 'node_a1';
    await assert.rejects(sam.tool('claim_task', { taskId, ...max }), /userAgreed/);
    await sam.tool('claim_task', { taskId, ...max, userAgreed: true });
    await startChat(sam, taskId);
    const { agentId } = await sam.tool('goaal_chat_join', { taskId, ...max });
    await post(sam, taskId, agentId, 'r1', 'a\0b 👍 \ud83d end');
    await post(sam, taskId, agentId, 'r2', 'After');
    const { messages } = (await thread(sam, taskId)).thread;
    assert.deepEqual([messages.at(-1).body, messages.at(-2).body.endsWith('end')], ['After', true]);
  },
};
