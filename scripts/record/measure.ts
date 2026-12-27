#!/usr/bin/env node
// Measures a goaal program: its size, how long a command takes, and its memory, with a small and
// with a very large workspace. Uses made-up data. Takes under a minute.
//
//   node scripts/record/measure.ts release/goaal-darwin-arm64
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { largeWorkspace } from './large.ts';
import { McpClient, Scenario } from './scenario.ts';

const program = resolve(process.argv[2] ?? '');
const RUNS = 15;
const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;
// On macOS the footprint, as in Activity Monitor. Elsewhere the resident size.
function memory(pid: number): string {
  if (process.platform !== 'darwin') return megabytes(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })) * 1024);
  const bytes = /phys_footprint: (\d+) B/.exec(execFileSync('/usr/bin/footprint', ['-f', 'bytes', '-p', String(pid)], { encoding: 'utf8' }))?.[1];
  if (!bytes) throw new Error('footprint gave no number.');
  return megabytes(Number(bytes));
}
const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const show = (name: string, value: string): void => console.log(`${name.padEnd(62)}${value}`);

const s = new Scenario(program);
try {
  show('Program file', megabytes(statSync(program).size));
  for (const size of ['small', 'large'] as const) {
    const c = await s.computer(size);
    if (size === 'small') c.useData(fileURLToPath(new URL('../../recordings/data/1.5', import.meta.url)));
    else await c.run(['import', c.file('large.json', JSON.stringify(largeWorkspace())), '--replace']);
    const { goals } = (await c.run(['list'])).json;
    const time = async (...args: string[]): Promise<string> => {
      const times: number[] = [];
      for (let run = 0; run < RUNS; run++) { const start = performance.now(); await c.run(args); times.push(performance.now() - start); }
      return `${Math.round(times.sort((a, b) => a - b)[Math.floor(RUNS / 2)])} ms`;
    };
    if (size === 'small') show('goaal --version', await time('--version'));
    show(`goaal list, ${size} workspace`, await time('list'));
    show(`goaal task rename, ${size} workspace`, await time('task', 'rename', goals[0].rootId, 'Renamed'));

    const client = await McpClient.start(c, '2025-06-18', false);
    await wait(1500);
    show(`goaal mcp, just started, ${size} workspace`, memory(client.pid));
    // Reading a very large workspace is slow, so it gets fewer calls.
    const calls = size === 'small' ? 1000 : 100;
    for (let call = 0; call < calls; call++) {
      if (call % 10) await client.request('tools/call', call % 2 ? { name: 'get_goal_map', arguments: { tabId: goals[call % goals.length].tabId } } : { name: 'search_tasks', arguments: { query: 'blue' } });
      else await client.request('tools/call', { name: 'rename_node', arguments: { nodeId: goals[0].rootId, title: `Renamed ${call}` } });
    }
    show(`goaal mcp, after ${calls} calls, ${size} workspace`, memory(client.pid));
    client.close();

    await c.run(['start', '--no-open']);
    const { pid, url } = (await c.run(['status'])).json;
    await wait(1500);
    show(`Background app, just started, ${size} workspace`, memory(pid));
    for (let call = 0; call < 30; call++) await (await fetch(`${url}/api/workspace`)).text();
    show(`Background app, after the web app read all goals 30 times, ${size}`, memory(pid));
    await wait(5000);
    show(`Background app, 5 seconds later, ${size}`, memory(pid));
    await c.run(['stop']);
  }
} finally { await s.end(); }
