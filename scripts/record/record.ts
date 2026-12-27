#!/usr/bin/env node
// Records how a goaal program answers: every MCP tool, every command and every address of the
// local API, on made-up data. The recordings are what the Rust version is compared with.
//
//   node scripts/record/record.ts <program>            save the answers in recordings/
//   node scripts/record/record.ts <program> --check    compare with what is saved
//   ... --only chats,share    some scenarios    ... --full    do not shorten long answers
//
// <program> is a built goaal binary, or packages/cli/bin/goaal.ts for the source.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Scenario } from './scenario.ts';
import type { Step } from './scenario.ts';
import { checkCoverage } from './coverage.ts';
import { SCENARIOS } from './scenarios/index.ts';
import { asRecorded, isIntended, versionOf } from './intended.ts';

export const RECORDINGS = fileURLToPath(new URL('../../recordings', import.meta.url));
const { values, positionals } = parseArgs({ allowPositionals: true, options: { check: { type: 'boolean' }, full: { type: 'boolean' }, only: { type: 'string' } } });
if (!positionals[0]) throw new Error('Pass the goaal program to record, such as release/goaal-darwin-arm64.');
const program = resolve(positionals[0]);
const names = values.only?.split(',') ?? Object.keys(SCENARIOS);
const recorded = new Map<string, Step[]>();
const failed: string[] = [];

async function record(name: string): Promise<void> {
  if (!SCENARIOS[name]) throw new Error(`Unknown scenario ${name}. Use: ${Object.keys(SCENARIOS).join(', ')}`);
  const scenario = new Scenario(program);
  try {
    await SCENARIOS[name](scenario);
    recorded.set(name, scenario.steps(values.full));
  } catch (error) {
    failed.push(name);
    console.error(`not ok - ${name}: ${(error as Error).stack}\nThe last answers:\n${scenario.steps().slice(-2).map(step => JSON.stringify(step).slice(0, 900)).join('\n')}`);
  } finally { await scenario.end(); }
}

const version = versionOf(program);
const queue = [...names];
await Promise.all(Array.from({ length: Math.max(1, Math.floor(availableParallelism() / 2)) }, async () => {
  for (let name; (name = queue.shift());) await record(name);
}));

const file = (name: string): string => join(RECORDINGS, `${name}.json`);
const text = (steps: Step[]): string => `[\n${steps.map(step => JSON.stringify(step, null, 1)).join(',\n')}\n]\n`;
for (const [name, steps] of recorded) {
  if (!values.check) {
    mkdirSync(RECORDINGS, { recursive: true });
    writeFileSync(file(name), text(steps));
    console.log(`saved ${name}: ${steps.length} steps`);
    continue;
  }
  const saved = JSON.parse(readFileSync(file(name), 'utf8')) as Step[];
  const differ = Array.from({ length: Math.max(saved.length, steps.length) }, (_, index) => index)
    .filter(index => JSON.stringify(saved[index]) !== asRecorded(JSON.stringify(steps[index]), version));
  const at = differ.filter(index => !isIntended(name, index + 1, JSON.stringify(steps[index])));
  if (!at.length) { console.log(`ok - ${name}: ${steps.length} steps${differ.length ? `, ${differ.length} with an intended difference` : ''}`); continue; }
  failed.push(name);
  const answers = join(tmpdir(), `goaal-${name}.json`);
  writeFileSync(answers, text(steps));
  console.error(`not ok - ${name}: ${at.length} of ${saved.length} steps differ. The first is step ${at[0] + 1}. Compare: diff ${file(name)} ${answers}`);
}
if (!values.only && !failed.length) checkCoverage(recorded);
if (failed.length) process.exitCode = 1;
