// Stops when a tool, a command or an API address has no recording, so a new one is not forgotten.
import type { Json, Step } from './scenario.ts';

const ROUTES = ['GET /api/info', 'GET /api/settings', 'PUT /api/settings', 'GET /api/workspace', 'PUT /api/workspace', 'GET /api/goal-history', 'GET /api/chats', 'POST /api/chats', 'GET /api/work',
  'POST /api/attachments', 'GET /api/attachments/', 'HEAD /api/attachments/', 'GET /api/shares', 'POST /api/shares', 'GET /api/events', 'POST /api/pair', 'OPTIONS /api/', 'GET /'];
export const SHARE_ACTIONS = ['create', 'chats', 'join', 'profile', 'stop', 'leave', 'members', 'remove', 'dismiss'];
// These have no answer to compare: they run until they are stopped. Other steps use them.
const RUNS_ON = ['mcp', 'relay'];

export function checkCoverage(recorded: Map<string, Step[]>): void {
  const steps = [...recorded.values()].flat();
  const missing: string[] = [];
  const need = (what: string, found: Step[]): void => { if (!found.length) missing.push(what); };

  const tools = steps.find(step => step.do === 'mcp' && step.method === 'tools/list')?.names as string[];
  for (const name of tools) {
    const calls = steps.filter(step => step.do === 'tool' && step.name === name);
    need(`${name} with an answer`, calls.filter(step => !step.answer.isError && !step.answer.error));
    need(`${name} with an error`, calls.filter(step => step.answer.isError || step.answer.error));
  }
  const commands = steps.filter(step => step.do === 'help' && !step.hasCommands).map(step => step.command as string);
  for (const command of commands) {
    const words = command.split(' ');
    const calls = steps.filter(step => step.do === 'command' && words.every((word, index) => step.args.filter((arg: string) => arg !== '--no-open')[index] === word));
    if (!RUNS_ON.includes(command)) need(`goaal ${command} that works`, calls.filter(step => step.exit === 0 && !step.args.includes('--help')));
  }
  for (const route of ROUTES) {
    const [method, path] = route.split(' ');
    need(route, steps.filter(step => step.do === 'http' && step.method === method && (path.endsWith('/') && path !== '/' ? step.path.startsWith(path) : step.path.split('?')[0] === path)));
  }
  for (const action of SHARE_ACTIONS) need(`share action ${action}`, steps.filter(step => step.do === 'http' && step.path === '/api/shares' && (step.body as Json)?.action === action && step.status === 200));
  if (missing.length) throw new Error(`Not recorded:\n  ${missing.join('\n  ')}`);
  console.log(`Recorded ${tools.length} tools, ${commands.length} commands and ${ROUTES.length} API addresses in ${steps.length} steps.`);
}
