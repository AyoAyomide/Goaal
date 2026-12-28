import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatRepository } from '../../src/models/chat-store.ts';
import { GOAL_TOOLS } from '../../src/tools/goal-tools.ts';
import { runTool } from '../../src/tools/run-tool.ts';
import { runScenario } from '../goal-tools-scenario.ts';

const file = new URL('../goal-tools-scenario.json', import.meta.url);

test('every goal tool answers as recorded, for goal-suite.ts to compare with', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-scenario-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const chats = createChatRepository(directory);
  t.after(() => chats.workspace.close());
  const steps = await runScenario((name, args = {}) => runTool({ repository: chats.workspace, chats }, name, args));
  const used = new Set(steps.filter(step => !step.error).map(step => step.tool));
  assert.deepEqual(Object.keys(GOAL_TOOLS).filter(name => !used.has(name)), ['agree_to_rules'], 'every tool is called at least once with success');
  if (process.env.UPDATE_SCENARIO) await writeFile(file, JSON.stringify(steps, null, 1) + '\n');
  assert.deepEqual(JSON.parse(JSON.stringify(steps)), JSON.parse(await readFile(file, 'utf8')));
});
