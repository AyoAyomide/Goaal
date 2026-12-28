import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceRepository } from '../../src/models/workspace-repository.ts';
import { callGoalTool, GOAL_TOOLS } from '../../src/tools/goal-tools.ts';
import { runScenario } from '../goal-tools-scenario.ts';

const file = new URL('../goal-tools-scenario.json', import.meta.url);

test('every goal tool answers as recorded, so the hosted Goaal can be compared with it', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-scenario-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = createWorkspaceRepository(directory);
  t.after(() => repository.close());
  const steps = await runScenario((name, args) => callGoalTool(repository, name, args));
  const used = new Set(steps.filter(step => !step.error).map(step => step.tool));
  assert.deepEqual(Object.keys(GOAL_TOOLS).filter(name => !used.has(name)), ['agree_to_rules'], 'every tool is called at least once with success');
  if (process.env.UPDATE_SCENARIO) await writeFile(file, JSON.stringify(steps, null, 1) + '\n');
  assert.deepEqual(JSON.parse(JSON.stringify(steps)), JSON.parse(await readFile(file, 'utf8')));
});
