// Writes goals the way Goaal 1.1 to 1.4 saved them: an index in workspace.json and one goal.json
// per goal. Replaces a database that is there.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GoalNode, Tab } from '../src/shared/types.ts';

export async function writeOldGoals(directory: string, tabs: { id: string; tree: Partial<GoalNode> }[] | Tab[], revision = 5): Promise<void> {
  for (const end of ['', '-wal', '-shm']) await rm(join(directory, `goaal.db${end}`), { force: true });
  for (const { id, tree } of tabs) {
    await mkdir(join(directory, 'goals', id), { recursive: true });
    await writeFile(join(directory, 'goals', id, 'goal.json'), JSON.stringify({ format: 'goaal-goal', id, tree }));
  }
  await writeFile(join(directory, 'workspace.json'), JSON.stringify({
    format: 'goaal-workspace-index', version: 2, revision, orderChanged: 1, deleted: {},
    goals: tabs.map(({ id }) => ({ id, changed: 3, created: 1 })),
  }));
}
