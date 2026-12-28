#!/usr/bin/env node
// Smoke test for a built `goaal` program with the server in this folder: version, web app, CLI, MCP, stop.
// Needs `npm ci` and `npm run build:web` first.
// Uses a throwaway data and cache folder, so it never touches a real workspace.
//
//   node scripts/smoke-binary.ts release/goaal-darwin-arm64 [port]
import { execFile, execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

const binary = resolve(process.argv[2] || '');
const port = Number(process.argv[3] || 4399);
const home = mkdtempSync(join(tmpdir(), 'goaal-smoke-'));
const dataDir = join(home, 'data');
const env = { ...process.env, GOAAL_CACHE_DIR: join(home, 'cache'), HOME: home, USERPROFILE: home,
  GOAAL_SERVER: resolve(import.meta.dirname, '../packages/server/src/local/start.ts'),
  PATH: [dirname(process.execPath), ...(process.platform === 'win32' ? [process.env.SystemRoot + '\\System32'] : ['/usr/bin', '/bin'])].join(delimiter) };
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

// Runs a command whose reader starts late, so that the pipe is full before anyone reads it.
function readLate(...args: string[]): Promise<{ code: number | null; output: Buffer }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(binary, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
    const chunks: Buffer[] = [];
    child.on('error', reject);
    child.on('close', code => resolvePromise({ code, output: Buffer.concat(chunks) }));
    setTimeout(() => child.stdout.on('data', chunk => chunks.push(chunk)), 1500);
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
  check(!replies.get(3)!.result.isError, 'MCP reads the chat protocol');

  // Agents join, post at once, and every post is announced.
  const { goals } = JSON.parse(goaal('list')) as { goals: { tabId: string; rootId: string }[] };
  const { tabId, rootId } = goals[0];
  goaal('chat', 'create', rootId, '--request', 'Say hello', '--accept', 'Said');
  const agents = ['max', 'leo'].map(name => (JSON.parse(goaal('chat', 'join', rootId, '--provider', 'claude', '--name', name)) as { agentId: string }).agentId);
  const events = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: AbortSignal.timeout(20000) });
  await Promise.all(agents.map(agent => promisify(execFile)(binary, ['--data-dir', dataDir, 'chat', 'send', rootId, '--agent', agent, '--text', 'Hello'], { env })));
  const { thread } = JSON.parse(goaal('chat', 'show', rootId)) as { thread: { messages: unknown[] } };
  check(thread.messages.length === 3, 'two agents post to one chat at once');
  check((JSON.parse(goaal('chat', 'search', 'hello')) as { messages: unknown[] }).messages.length === 3, 'searches chats');
  let stream = '';
  for await (const chunk of events.body!.pipeThrough(new TextDecoderStream())) {
    stream += chunk;
    if (/"file":"messages.jsonl","goalId":"[^"]+","change":"(created|updated)"/.test(stream)) break;
  }
  check(stream.includes(tabId), 'announces new chat messages');

  // Data saved by Goaal 1.0 moves into the database.
  const old = join(home, 'old');
  mkdirSync(join(old, 'goals'), { recursive: true });
  writeFileSync(join(old, 'goals', 'tab_old.json'), JSON.stringify({ format: 'goaal-goal', id: 'tab_old', tree: { id: 'node_old', title: 'Goal from 1.0' } }));
  writeFileSync(join(old, 'workspace.json'), JSON.stringify({ format: 'goaal-workspace-index', version: 1, revision: 1, orderChanged: 1, goals: [{ id: 'tab_old', changed: 1, created: 1 }], deleted: {} }));
  check(goaal('--data-dir', old, 'list').includes('Goal from 1.0') && existsSync(join(old, 'goaal.db')), 'moves Goaal 1.0 data');

  // Text that starts with a byte order mark, which Bun's SQLite drops from a text value.
  const marked = join(home, 'marked');
  const inMarked = (...args: string[]): string => goaal('--data-dir', marked, ...args);
  const goalId = (JSON.parse(inMarked('goal', 'create', 'Marked goal')) as { rootId: string }).rootId;
  inMarked('task', 'note', 'set', goalId, '\uFEFFMarked notes');
  const texts = ['\uFEFFhello\n', '\uFEFF\uFEFFtwo é 🎉\n', '\uFEFF', '\uFFFEab\n', 'plain\n'];
  const ids = texts.map((text, index) => {
    const file = join(home, `marked-${index}.md`);
    writeFileSync(file, text);
    return (JSON.parse(inMarked('attachment', 'add', goalId, file)) as { attachment: { id: string } }).attachment.id;
  });
  const isKept = (): boolean => texts.every((text, index) => inMarked('attachment', 'read', goalId, ids[index], '--raw') === text);
  check(isKept(), 'keeps the byte order mark of an attached file');
  const { tree } = (JSON.parse(inMarked('export')) as { workspace: { tabs: { tree: { notes: string } }[] } }).workspace.tabs[0];
  check(tree.notes === '\uFEFFMarked notes', 'keeps the byte order mark of notes');
  // Goaal 1.5.0 saved the text without its first mark, and then refused to open any goal.
  inMarked('stop');
  const database = new DatabaseSync(join(marked, 'goaal.db'), { timeout: 10000 });
  const { changes } = database.prepare('UPDATE attachments SET content = substr(content, 2) WHERE unicode(content) = 65279').run();
  database.close();
  check(changes === 3 && isKept(), 'opens goals that 1.5.0 locked, with the whole text');

  // More than a pipe holds.
  for (let index = 0; index < 8; index++) {
    const file = join(home, `long-${index}.txt`);
    writeFileSync(file, `Line é ${index}\n`.repeat(20000));
    inMarked('attachment', 'add', goalId, file);
  }
  const exported = join(home, 'export.json');
  const target = openSync(exported, 'w');
  execFileSync(binary, ['--data-dir', marked, 'export'], { env, stdio: ['ignore', target, 'inherit'] });
  closeSync(target);
  // The two differ only in the time they were made.
  const withoutTime = (json: Buffer): string => json.toString('utf8').replace(/"exportedAt": "[^"]+"/, '');
  const late = await readLate('--data-dir', marked, 'export');
  check(late.code === 0 && late.output.length > 1_000_000 && withoutTime(late.output) === withoutTime(readFileSync(exported)), 'writes all of a long export to a slow pipe');
  const files = (JSON.parse(inMarked('attachment', 'list', goalId)) as { attachments: { id: string; name: string }[] }).attachments;
  const raw = await readLate('--data-dir', marked, 'attachment', 'read', goalId, files.find(file => file.name === 'long-3.txt')!.id, '--raw');
  check(raw.code === 0 && raw.output.equals(readFileSync(join(home, 'long-3.txt'))), 'writes all of a long file to a slow pipe');
  inMarked('stop');
  goaal('--data-dir', old, 'stop');
  check(JSON.parse(goaal('stop')).running === false, 'stops the background app');
  console.log('Smoke test passed.');
} catch (error) {
  try { goaal('stop'); } catch { /* already stopped or never started */ }
  console.error(`not ok - ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
