#!/usr/bin/env node
// Smoke test for a built `goaal` binary: version, background app + web UI, CLI, MCP, stop.
// Uses a throwaway data and cache folder, so it never touches a real workspace.
//
//   node scripts/smoke-binary.ts release/goaal-darwin-arm64 [port]
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const binary = resolve(process.argv[2] || '');
const port = Number(process.argv[3] || 4399);
const home = mkdtempSync(join(tmpdir(), 'goaal-smoke-'));
const dataDir = join(home, 'data');
// The binary should not need Node, so do not hand it one on PATH.
const env = { ...process.env, GOAAL_CACHE_DIR: join(home, 'cache'), PATH: process.platform === 'win32' ? process.env.SystemRoot + '\\System32' : '/usr/bin:/bin' };
const goaal = (...args: string[]): string => execFileSync(binary, ['--data-dir', dataDir, ...args], { env, encoding: 'utf8', timeout: 60000 });
const check = (ok: boolean, message: string): void => { if (!ok) throw new Error(message); console.log(`ok - ${message}`); };

interface McpRequest { id?: number; method: string; params?: unknown }
interface McpReply { id?: number; result: { serverInfo: { name: string }; content: { text: string }[]; isError?: boolean } }

function mcp(requests: McpRequest[]): Promise<Map<number, McpReply>> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(binary, ['--data-dir', dataDir, 'mcp'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    const replies = new Map<number, McpReply>();
    let buffer = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('MCP did not answer within 30 seconds.')); }, 30000);
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let line;
      while ((line = buffer.indexOf('\n')) >= 0) {
        const message = JSON.parse(buffer.slice(0, line)) as McpReply;
        buffer = buffer.slice(line + 1);
        if (message.id !== undefined) replies.set(message.id, message);
        if (requests.every(request => request.id === undefined || replies.has(request.id))) {
          clearTimeout(timer);
          child.stdin.end();
          child.kill();
          resolvePromise(replies);
        }
      }
    });
    for (const request of requests) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...request }) + '\n');
  });
}

try {
  check(/^\d+\.\d+\.\d+/.test(goaal('--version').trim()), 'prints its version');
  check(goaal('start', '--port', String(port), '--no-open').includes(`127.0.0.1:${port}`), 'starts the background app');
  check(JSON.parse(goaal('status')).running === true, 'status reports running');
  const page = await fetch(`http://127.0.0.1:${port}/`);
  check(page.ok && (await page.text()).includes('<div id="app"'), 'serves the web app');
  check((await fetch(`http://127.0.0.1:${port}/sw.js`)).ok, 'serves the service worker');
  goaal('goal', 'create', 'Smoke test goal');
  check(goaal('list').includes('Smoke test goal'), 'CLI creates and lists goals');
  const replies = await mcp([
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/call', params: { name: 'list_goals', arguments: {} } },
    { id: 3, method: 'tools/call', params: { name: 'goaal_chat_get_protocol', arguments: {} } },
  ]);
  check(replies.get(1)!.result.serverInfo.name === 'goaal', 'MCP initializes');
  check(replies.get(2)!.result.content[0].text.includes('Smoke test goal'), 'MCP lists goals');
  check(!replies.get(3)!.result.isError, 'MCP reads the embedded chat protocol');
  check(JSON.parse(goaal('stop')).running === false, 'stops the background app');
  console.log('Smoke test passed.');
} catch (error) {
  try { goaal('stop'); } catch { /* already stopped or never started */ }
  console.error(`not ok - ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
