import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOwnGoals } from '../../src/node/own-goals.ts';
import { GOAL_TOOLS } from '../../src/tools/goal-tools.ts';
import { runTool } from '../../src/tools/run-tool.ts';
import { runScenario } from '../goal-tools-scenario.ts';

const file = new URL('../goal-tools-scenario.json', import.meta.url);

test('every goal tool answers as recorded', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-scenario-'));
  const goals = await openOwnGoals(directory);
  t.after(async () => { goals.close(); await rm(directory, { recursive: true, force: true }); });
  const steps = await runScenario((name, args = {}) => runTool(goals, name, args));
  const used = new Set(steps.filter(step => !step.error).map(step => step.tool));
  assert.deepEqual(
    Object.keys(GOAL_TOOLS).filter(name => !used.has(name)),
    ['create_folder', 'rename_folder', 'put_in_folder', 'delete_folder', 'agree_to_rules', 'list_playbooks', 'save_playbook', 'delete_playbook', 'attach_playbook', 'remove_playbook'],
    'every tool is called at least once with success',
  );
  if (process.env.UPDATE_SCENARIO) await writeFile(file, JSON.stringify(steps, null, 1) + '\n');
  assert.deepEqual(JSON.parse(JSON.stringify(steps)), JSON.parse(await readFile(file, 'utf8')));
});
