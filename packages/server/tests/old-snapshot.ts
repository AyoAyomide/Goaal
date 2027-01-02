// What Goaal answers about everything it has saved: goals, files, history, chats and work.
import assert from 'node:assert/strict';
import type { Goaal } from './program.ts';
import { parseTaskLinks } from '../src/shared/task-links.ts';
import type { GoalNode } from '../src/shared/types.ts';

export async function snapshotOf(one: Goaal) {
  const { tool, api } = one;
  const { revision, workspace } = await one.saved();
  const history: Record<string, unknown> = {};
  for (const { id } of workspace.tabs) {
    const { versions } = (await api<{ versions: { id: string }[] }>('GET', `goal-history?goalId=${id}`)).body;
    history[id] = await Promise.all(versions.map(async version => ({ ...version, ...(await api('GET', `goal-history?goalId=${id}&version=${version.id}`)).body })));
  }
  const { threads } = await tool<{ threads: { taskId: string; goalId: string }[] }>('goaal_chat_list_threads');
  const chats = await Promise.all(threads.map(async ({ taskId }) => tool('goaal_chat_get_thread', { taskId, limit: 100 })));
  const work: unknown[] = [];
  const visit = async (node: GoalNode, above: string[] = []): Promise<void> => {
    // Goaal 2.0 did not give these yet, so they are checked against the saved task.
    const { notes, deadline, path, subtasks, linkedTasks, files, rules, rulesToAgree, ...rest } = await tool('get_task_work', { taskId: node.id });
    assert.equal(notes, node.notes ?? '');
    assert.equal(deadline, node.deadline ?? undefined);
    assert.deepEqual(subtasks.map((task: any) => task.title), (node.children ?? []).filter(child => !child.playbookCopy).map(child => child.title));
    assert.deepEqual(files?.map((file: any) => file.attachmentId) ?? [], (node.attachments ?? []).map((file: any) => file.id));
    assert.deepEqual(path.map((step: any) => step.title), above);
    assert.equal(linkedTasks?.length ?? 0, parseTaskLinks(node.notes).length);
    const withoutId = (list?: any[]) => list?.map(({ fromId, ...rule }) => { assert.equal(Boolean(fromId), Boolean(rule.from)); return rule; });
    work.push({ ...rest, ...(rules ? { rules: withoutId(rules) } : {}), ...(rulesToAgree ? { rulesToAgree: withoutId(rulesToAgree) } : {}) });
    for (const child of node.children ?? []) await visit(child, [...above, node.title]);
  };
  for (const { tree } of workspace.tabs) await visit(tree);
  const onCall = await Promise.all(workspace.tabs.map(({ id }) => tool('goaal_chat_on_call', { action: 'list', goalId: id }).catch((error: Error) => error.message)));
  return { revision, workspace, exported: (await one.read()).workspace, history, threads, chats, work, onCall };
}
