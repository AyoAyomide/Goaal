// Calls to every goal, task and note tool. tests/source/goal-tools-scenario.test.ts compares the answers with
// goal-tools-scenario.json, and records them again with UPDATE_SCENARIO=1.
export type CallTool = (name: string, args?: Record<string, unknown>) => Promise<any>;
export interface Step { tool: string; result?: unknown; error?: string }

// IDs, goal letters and times differ in each run, so each gets a name by when it first appears.
function namer() {
  const names = new Map<string, string>();
  const nameOf = (kind: string) => (text: string): string => {
    if (!names.has(text)) names.set(text, `<${kind} ${[...names.values()].filter(name => name.startsWith(`<${kind} `)).length + 1}>`);
    return names.get(text)!;
  };
  return (text: string): string => text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, nameOf('uuid'))
    .replace(/rule_[0-9a-f]{12}/g, nameOf('rule'))
    .replace(/gl_[a-z]{3}(?=\d|\b)/g, nameOf('goal'))
    .replace(/("code":")[a-z]{3}"/g, '$1<letters>"')
    .replace(/20[2-9]\d-\d\d-\d\dT[\d:.]+Z/g, time => time.startsWith('2030') ? time : '<time>');
}

export async function runScenario(call: CallTool): Promise<Step[]> {
  const steps: Step[] = [];
  const name = namer();
  const step: CallTool = async (tool, args = {}) => {
    try {
      const result = await call(tool, args);
      steps.push({ tool, result: JSON.parse(name(JSON.stringify(result))) });
      return result;
    } catch (error) {
      steps.push({ tool, error: name((error as Error).message) });
      return undefined;
    }
  };

  await step('list_goals');
  await step('add_task', { title: 'Nowhere to go' });
  const trip = await step('create_goal', { title: 'Trip 👍', deadline: '2030-05-01T10:00:00Z', rules: ['Keep it under budget'], by: 'person:Sam' });
  const pack = (await step('add_task', { title: 'Pack', notes: 'Bring it all.\n\n- [ ] Shoes\n- [ ] Hat' })).added;
  const shoes = (await step('add_task', { title: 'Shoes', parentId: pack.shortId, assignee: 'agent:claude:max', rules: ['Black ones'], by: 'person:Sam' })).added;
  await step('add_task', { title: 'Done already', completed: true });
  const home = await step('create_goal', { title: 'Home', template: 'fitness' });
  await step('add_task', { title: 'Which goal?' });
  await step('list_goals');
  await step('get_goal_map', { tabId: trip.tabId });
  await step('search_tasks', { query: 'shoes' });
  await step('search_tasks', { assignee: 'agent:claude:max' });
  await step('search_tasks');
  await step('rename_goal', { tabId: trip.tabId, title: 'Trip to Rome' });
  await step('set_deadline', { tabId: trip.tabId, deadline: null });
  await step('rename_node', { nodeId: pack.id, title: 'Pack the bag' });
  await step('set_notes', { nodeId: pack.id, notes: '- [ ] One\n- [x] Two' });
  await step('add_note', { nodeId: pack.id, text: 'Three', checkbox: true });
  await step('check_note', { nodeId: pack.id, item: 1, done: true });
  await step('check_note', { nodeId: pack.id, item: 9 });
  await step('assign_task', { nodeId: pack.id, assignee: 'person:Zoë' });
  await step('assign_task', { nodeId: pack.id, assignee: null });
  await step('set_collapsed', { nodeId: pack.id, collapsed: true });
  const { rules } = await step('add_rules', { nodeId: pack.id, rules: ['No liquids'], by: 'person:Sam' });
  await step('change_rule', { nodeId: pack.id, ruleId: rules[0].id, text: 'No big bottles', by: 'person:Sam' });
  await step('change_rule', { nodeId: pack.id, ruleId: rules[0].id, text: null });
  await step('agree_to_rules', { nodeId: shoes.id, ruleIds: ['rule_unknown'] });
  await step('toggle_task', { nodeId: shoes.id, completed: true, by: 'agent:claude:max' });
  await step('set_task_state', { nodeId: shoes.id, state: 'review' });
  await step('set_task_state', { nodeId: shoes.id, state: 'review', by: 'person:Sam' });
  await step('set_review_step', { tabId: trip.tabId, on: true });
  await step('set_task_state', { nodeId: shoes.id, state: 'review', by: 'person:Sam' });
  await step('set_task_state', { nodeId: shoes.id, state: 'open' });
  await step('set_task_state', { nodeId: shoes.id, state: 'complete', by: 'person:Sam' });
  await step('toggle_task', { nodeId: shoes.id });
  await step('get_goal_map', { tabId: trip.tabId });
  await step('set_review_step', { tabId: trip.tabId, on: false });
  await step('export_goal');
  await step('import_workspace', { data: await step('export_goal', { tabId: shoes.shortId }) });
  const copy = await step('export_workspace');
  await step('import_workspace', { data: copy.workspace, mode: 'append_tab' });
  await step('import_workspace', { data: { title: 'A bare tree', children: [{ title: 'Child' }] } });
  await step('import_workspace', { data: { nothing: true } });
  await step('move_task', { nodeId: shoes.shortId, parentId: trip.shortId ?? trip.rootId, position: 1 });
  await step('move_task', { nodeId: pack.id, parentId: shoes.id });
  await step('move_task', { nodeId: shoes.id, parentId: pack.id });
  await step('move_task', { nodeId: pack.id, parentId: home.rootId });
  await step('move_task', { nodeId: trip.rootId, parentId: pack.id });
  await step('move_task', { nodeId: pack.id, parentId: trip.rootId });
  await step('get_goal_map', { tabId: trip.tabId });
  await step('move_task', { nodeId: shoes.id, parentId: pack.id });
  await step('delete_node', { nodeId: shoes.id });
  await step('delete_node', { nodeId: trip.rootId });
  await step('add_task', { title: 'After a delete', tabId: trip.tabId });
  await step('get_goal_map', { tabId: 'gl_zzzz' });
  await step('close_goal', { tabId: home.tabId });
  await step('import_workspace', { data: { title: 'Only one' }, mode: 'replace' });
  const [only] = (await step('list_goals')).goals;
  await step('close_goal', { tabId: only.tabId });
  await step('add_task', { title: '' });
  await step('no_such_tool');
  await step('export_workspace');
  const plan = await step('create_goal', { title: 'Plan', tasks: [{ title: 'First', subtasks: [{ title: 'Part' }] }] });
  await step('add_tasks', { tabId: plan.tabId, tasks: [{ title: 'Second', notes: '- [ ] One\n- [ ] Two' }, { title: 'Third' }] });
  await step('toggle_task', { nodeId: plan.addedTasks[0].id, completed: true });
  await step('add_rules', { tabId: plan.tabId, rules: ['Ask first'], by: 'person:Sam' });
  await step('get_goal_map', { tabId: plan.tabId, detail: 'outline' });
  await step('get_goal_map', { tabId: plan.tabId, detail: 'outline', finished: true });
  await step('get_goal_map', { nodeId: plan.addedTasks[0].id });
  await step('get_goal_map', { nodeId: plan.addedTasks[0].id, detail: 'outline' });
  await step('get_goal_map', { nodeId: 'node_gone', detail: 'outline' });
  await step('get_goal_map', { tabId: plan.tabId, detail: 'short' });
  return steps;
}
