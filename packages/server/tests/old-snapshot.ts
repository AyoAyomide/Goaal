// What Goaal answers about everything it has saved: goals, files, history, chats and work.
import type { Goaal } from './program.ts';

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
  const visit = async (node: { id: string; children?: any[] }): Promise<void> => {
    work.push(await tool('get_task_work', { taskId: node.id }));
    for (const child of node.children ?? []) await visit(child);
  };
  for (const { tree } of workspace.tabs) await visit(tree);
  const onCall = await Promise.all(workspace.tabs.map(({ id }) => tool('goaal_chat_on_call', { action: 'list', goalId: id }).catch((error: Error) => error.message)));
  return { revision, workspace, exported: (await one.read()).workspace, history, threads, chats, work, onCall };
}
