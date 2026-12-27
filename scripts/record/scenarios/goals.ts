import { join } from 'node:path';
import type { Scenario } from '../scenario.ts';

export const ODD = '  Pack — “boxes” & <b>tape</b> 🏠👩‍👩‍👧 \u202Eright to left\u202C é e\u0301 日本語 \\ "quoted" \u0000end';
export const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Every goal tool of the MCP server.
export async function goalTools(s: Scenario): Promise<void> {
  const c = await s.computer('Ada');
  s.note('Nothing saved yet');
  await c.tool('list_goals');
  await c.tool('get_goal_map');
  await c.tool('search_tasks', { query: 'anything' });
  await c.tool('export_workspace');
  await c.tool('add_task', { title: 'No goal to put it in' });

  s.note('Goals');
  const home = await c.tool('create_goal', { title: 'Move to a new home' });
  await c.tool('list_goals');
  for (const template of ['webapp', 'skill', 'fitness']) await c.tool('create_goal', { title: `From ${template}`, template });
  const strict = await c.tool('create_goal', { title: 'With rules', deadline: '2027-03-01T17:00:00+02:00', rules: ['Don’t push to main', '  Ask   first  ', 'don’t PUSH to main'], by: 'agent:claude:max' });
  await c.tool('create_goal', {});
  await c.tool('rename_goal', { title: ODD });
  await c.tool('rename_goal', { tabId: home.tabId, title: 'Move to a new home in May' });
  await c.tool('get_goal_map');
  await c.tool('get_goal_map', { tabId: strict.tabId });
  await c.tool('set_deadline', { tabId: home.tabId, deadline: '2027-05-01T09:00:00Z' });
  await c.tool('set_deadline', { tabId: home.tabId, deadline: null });
  await c.tool('set_deadline', { tabId: home.tabId, deadline: 'next week' });
  await c.tool('set_deadline', { tabId: home.tabId, deadline: '2027-05-01' });

  s.note('Tasks');
  const place = (await c.tool('add_task', { tabId: home.tabId, title: 'Find a place', notes: '- [x] List areas\n- [ ] Visit two\n\nCall **Kim**.' })).added;
  const call = (await c.tool('add_task', { parentId: place.shortId ?? place.id, title: 'Call three agents', completed: true, assignee: 'person:Sam' })).added;
  const pack = (await c.tool('add_task', { tabId: home.tabId, title: ODD, notes: ODD, assignee: 'agent:claude:max', rules: ['Use small boxes'], by: 'agent:claude:max' })).added;
  await c.tool('add_task', { tabId: home.tabId, title: '' });
  await c.tool('add_task', { tabId: home.tabId, title: 'x'.repeat(10_001) });
  await c.tool('add_task', { tabId: home.tabId, parentId: 'gl_nothere', title: 'Lost' });
  await c.tool('add_task', { tabId: home.tabId, title: 'Bad person', assignee: 'robot' });
  await c.tool('add_task', { tabId: home.tabId, title: 'Unknown field', colour: 'red' });
  await c.tool('get_goal_map', { tabId: home.tabId });
  await c.tool('get_goal_map', { tabId: call.id });
  await c.tool('rename_node', { nodeId: call.id, title: 'Call four agents' });
  await c.tool('rename_node', { nodeId: 'node_missing', title: 'Lost' });
  await c.tool('assign_task', { nodeId: call.id, assignee: 'agent:codex:Neon 2' });
  await c.tool('assign_task', { nodeId: call.id, assignee: null });
  await c.tool('assign_task', { nodeId: call.id, assignee: 'nobody' });
  await c.tool('set_collapsed', { nodeId: place.id });
  await c.tool('set_collapsed', { nodeId: place.id, collapsed: true });
  await c.tool('set_collapsed', { nodeId: 'gl_zzz9' });

  s.note('Notes');
  await c.tool('check_note', { nodeId: place.id, item: 2 });
  await c.tool('check_note', { nodeId: place.id, item: 1, done: false });
  await c.tool('check_note', { nodeId: place.id, item: 9 });
  await c.tool('add_note', { nodeId: place.id, text: 'Sign the lease', checkbox: true });
  await c.tool('add_note', { nodeId: place.id, text: 'Keys by *noon*' });
  await c.tool('add_note', { nodeId: place.id, text: '' });
  await c.tool('set_notes', { nodeId: call.id, notes: 'Line one\r\nLine two\n\n```sh\n- [ ] not a checkbox\n```\n* [X] a checkbox' });
  await c.tool('set_notes', { nodeId: call.id, notes: '' });
  await c.tool('set_notes', { nodeId: call.id, notes: 'x'.repeat(20_001) });

  s.note('Rules');
  await c.tool('add_rules', { tabId: home.tabId, rules: ['Says who?'] });
  const rules = (await c.tool('add_rules', { tabId: home.tabId, rules: ['Stay under 1000', 'Ask before you sign'], by: 'person:user' })).rules;
  await c.tool('add_rules', { nodeId: pack.id, rules: ['Label every box'], by: 'agent:claude:max' });
  await c.tool('add_rules', { nodeId: pack.id, rules: ['x'.repeat(501)], by: 'person:user' });
  await c.tool('add_rules', { nodeId: pack.id, rules: ['Sent by a stranger'], by: 'member/ben/agent:claude:max' });
  await c.tool('change_rule', { nodeId: home.rootId, ruleId: rules[0].id, text: 'Stay under 1200', by: 'person:user' });
  await c.tool('change_rule', { nodeId: home.rootId, ruleId: rules[1].id, text: null });
  await c.tool('change_rule', { nodeId: home.rootId, ruleId: 'rule_missing', text: 'Lost', by: 'person:user' });
  await c.tool('agree_to_rules', { nodeId: home.rootId, ruleIds: [rules[0].id] });
  await c.tool('agree_to_rules', { nodeId: home.rootId, ruleIds: ['rule_missing'] });

  s.note('Finishing and Review');
  await c.tool('toggle_task', { nodeId: call.id });
  await c.tool('toggle_task', { nodeId: call.id, completed: true, by: 'person:Sam' });
  await c.tool('toggle_task', { nodeId: pack.id, completed: true, by: 'agent:claude:max' });
  await c.tool('toggle_task', { nodeId: 'gl_zzz9' });
  await c.tool('set_task_state', { nodeId: place.id, state: 'review' });
  await c.tool('set_review_step', { tabId: home.tabId, on: true });
  await c.tool('set_task_state', { nodeId: place.id, state: 'review', by: 'person:Sam' });
  await c.tool('get_goal_map', { tabId: home.tabId });
  await c.tool('set_task_state', { nodeId: place.id, state: 'open', reason: 'Visit one more' });
  await c.tool('set_task_state', { nodeId: place.id, state: 'complete' });
  await c.tool('set_task_state', { nodeId: place.id, state: 'complete', by: 'person:Sam' });
  await c.tool('set_task_state', { nodeId: place.id, state: 'done' });
  await c.tool('set_review_step', { tabId: home.tabId, on: false });
  await c.tool('set_review_step', { tabId: 'tab_missing', on: true });

  s.note('Search');
  for (const args of [
    { query: 'agents' }, { query: 'CALL four' }, { query: '日本語' }, { query: 'e\u0301' }, { query: '@max' }, { query: 'is:complete' }, { query: 'is:open milestone' }, { query: call.shortId }, { query: 'gl_' },
    { assignee: 'agent:claude:max' }, { state: 'complete', limit: 2 }, { query: 'no such words' }, {}, { query: 'x', limit: 0 },
  ]) await c.tool('search_tasks', args);

  s.note('Deleting');
  await c.tool('delete_node', { nodeId: call.id });
  await c.tool('delete_node', { nodeId: call.id });
  await c.tool('delete_node', { nodeId: home.rootId });
  const exported = await c.tool('export_workspace');
  await c.tool('close_goal', { tabId: strict.tabId });
  await c.tool('close_goal', { tabId: strict.tabId });

  s.note('Backups');
  await c.tool('import_workspace', { data: exported });
  await c.tool('import_workspace', { data: { version: 1, workspace: { tabs: [{ id: 'tab_in', tree: { id: 'node_in', title: 'Brought in', children: [{ id: 'node_a', title: 'Has an unknown field', madeUp: { b: 1, a: [null, 2.5] } }], rules: [{ id: 'rule_x', text: 'From a file', by: 'person:user' }] } }] } }, mode: 'replace' });
  await c.tool('get_goal_map');
  await c.tool('import_workspace', { data: { hello: 'there' } });
  await c.tool('import_workspace', { data: { version: 1, workspace: { tabs: [] } }, mode: 'replace' });
  await c.tool('close_goal', { tabId: 'tab_in' });
  await c.tool('list_goals');

  s.note('What every tool says when it gets nothing, and an ID that is not there');
  const client = await c.mcp();
  const listed = await client.request('tools/list');
  s.add({ do: 'mcp', on: c.name, method: 'tools/list', names: listed.result.tools.map((tool: { name: string }) => tool.name), answer: null });
  for (const tool of listed.result.tools) s.add({ do: 'mcp tool', tool });
  for (const tool of listed.result.tools) {
    const required: string[] = tool.inputSchema.required ?? [];
    if (required.length) await c.tool(tool.name, {});
    else await c.tool(tool.name, { nonsense: true });
  }
  for (const [method, params] of [['tools/call', { name: 'no_such_tool', arguments: {} }], ['resources/list', {}], ['prompts/list', {}], ['ping', {}], ['no/such/method', {}], ['tools/call', {}]] as const) {
    const { result, error } = await client.request(method, params);
    s.add({ do: 'mcp', on: c.name, method, params, answer: result ?? { error } });
  }
  c.saveData();
}

// Every command for goals, tasks and backups.
export async function goalCommands(s: Scenario): Promise<void> {
  const c = await s.computer('Ada');
  await c.cli('list');
  await c.cli('tree');
  await c.cli('export');
  const home = await c.cli('goal', 'create', 'Move to a new home');
  await c.cli('goal', 'create', 'With everything', '--template', 'skill', '--deadline', '2027-03-01T17:00:00Z', '--rule', 'Ask first', '--rule', 'No surprises', '--by', 'agent:claude:max');
  await c.cli('goal', 'create', 'Bad template', '--template', 'nope');
  await c.cli('goal', 'create');
  await c.cli('list');
  await c.cli('tree');
  await c.cli('goal', 'rename', ODD.replace('\u0000', ''), '--tab', home.tabId);
  await c.cli('goal', 'rename', 'Move to a new home', '--tab', home.rootId);
  const add = async (...args: string[]) => (await c.cli('task', 'add', ...args))?.added;
  const place = await add('Find a place', '--tab', home.tabId, '--notes', 'Near work\n- [ ] Visit two\n- [x] List areas', '--person', 'Sam');
  const call = await add('Call three agents', '--parent', place.id, '--agent', 'claude:max', '--rule', 'Be polite', '--by', 'person:Sam');
  const boxes = await add('Buy boxes', '--parent', home.rootId, '--done');
  await add('Two people', '--tab', home.tabId, '--agent', 'claude:max', '--person', 'Sam');
  await add('Nowhere', '--parent', 'gl_zzz9');
  await c.cli('task', 'assign', call.id, '--person', 'Kim');
  await c.cli('task', 'assign', call.id, '--clear');
  await c.cli('task', 'assign', call.id);
  await c.cli('task', 'rename', call.id, 'Call four agents');
  await c.cli('task', 'collapse', place.id);
  await c.cli('tree', home.tabId);
  await c.cli('task', 'collapse', place.id, '--expand');
  await c.cli('task', 'note', 'add', call.id, 'Bring ID', '--check');
  await c.cli('task', 'note', 'add', call.id, 'Bring money', '--check', '--done');
  await c.cli('task', 'note', 'check', call.id, '1');
  await c.cli('task', 'note', 'check', call.id, '1', '--undone');
  await c.cli('task', 'note', 'check', call.id, 'one');
  await c.cliWith({ stdin: '# From stdin\n\nké ✓\n' }, 'task', 'note', 'set', boxes.id, '-');
  await c.cli('task', 'note', 'set', boxes.id, '');
  const { rules } = await c.cli('task', 'rule', 'add', call.id, 'Be quick', 'Be kind');
  await c.cli('task', 'rule', 'change', call.id, rules.at(-1).id, 'Be very kind');
  await c.cli('task', 'rule', 'agree', call.id, rules.at(-1).id);
  await c.cli('tree', home.tabId);
  await c.cli('task', 'rule', 'remove', call.id, rules.at(-1).id);
  await c.cli('task', 'rule', 'remove', call.id, rules.at(-1).id);
  await c.cli('task', 'toggle', boxes.id);
  await c.cli('task', 'toggle', boxes.id, '--done', '--person', 'Sam');
  await c.cli('task', 'toggle', boxes.id, '--done', '--undone');
  await c.cli('goal', 'review', home.tabId, '--on');
  await c.cli('goal', 'review', home.tabId);
  await c.cli('task', 'review', boxes.id);
  await c.cli('task', 'review', place.id, '--person', 'Sam');
  await c.cli('task', 'review', place.id, '--back', '--reason', 'Visit one more');
  await c.cli('task', 'review', place.id, '--reason', 'No --back');
  await c.cli('goal', 'review', home.tabId, '--off');
  await c.cli('deadline', 'set', '2027-05-01T09:00:00+01:00', '--tab', home.tabId);
  await c.cli('deadline', 'set', 'soon', '--tab', home.tabId);
  await c.cli('deadline', 'clear', '--tab', home.tabId);
  await c.cli('search', 'agents');
  await c.cli('search', '--person', 'Sam');
  await c.cli('search', 'is:complete', '--limit', '1');
  await c.cli('search', '--state', 'open', '--limit', '0');
  await c.cli('search');
  await c.cli('tree', home.tabId);
  await c.cli('task', 'delete', boxes.id);
  await c.cli('task', 'delete', boxes.id);
  await c.cli('task', 'delete', home.rootId);
  const backup = c.file('backup.json', (await c.cliWith({}, 'export')).out);
  await c.cli('import', backup);
  await c.cli('import', backup, '--replace');
  await c.cli('import', join(c.home, 'missing.json'));
  await c.cli('import', c.home);
  await c.cli('import', c.file('broken.json', '{"version":'));
  await c.cli('import', c.file('other.json', '{"name":"not goaal"}'));
  await c.cli('list');
  const { goals } = await c.cli('list');
  await c.cli('goal', 'close', goals[0].tabId);
  await c.cli('goal', 'close', goals[1].tabId);
  await c.cli('goal', 'close', 'tab_missing');
  // The data folder can be named in the command too.
  await c.cli('--data-dir', join(c.home, 'other data'), 'goal', 'create', 'Somewhere else');
  await c.cli('--data-dir', join(c.home, 'other data'), 'list');
  c.saveData();
}
