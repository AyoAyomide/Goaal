#!/usr/bin/env node
// Writes crates/cli/src/commands.json from the TypeScript commands: names, arguments, options and help.
// The Rust program reads its command line and prints its help with it.
// Also writes made-up command lines with commander's answers to crates/generated/, for the tests.
//
//   node scripts/build-commands.ts [--check]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import type { Argument, Option } from 'commander';

type Json = Record<string, any>;
const FILE = fileURLToPath(new URL('../crates/cli/src/commands.json', import.meta.url));
const GENERATED = fileURLToPath(new URL('../crates/generated/', import.meta.url));

// goaal.ts reads its command line as soon as it loads. Catch the commands just before that.
let program!: Command;
const parse = Command.prototype.parseAsync;
Command.prototype.parseAsync = function (this: Command) { program = this; return Promise.resolve(this); };
await import('../packages/cli/bin/goaal.ts');
Command.prototype.parseAsync = parse;

// How the Rust program reads a value. It must know each function that a command uses.
function reader(read: unknown): string | undefined {
  if (read === undefined) return undefined;
  const { name } = read as { name: string };
  if (['parsePort', 'count', 'revision', 'list', 'collect', 'unmarkMemberId'].includes(name)) return { parsePort: 'port', unmarkMemberId: 'member' }[name] ?? name;
  if (/=> Number\(value\)/.test(String(read))) return 'number';
  throw new Error(`The Rust program does not know how to read a value with: ${String(read)}`);
}
function option(item: Option): Json {
  if (item.optional || item.variadic || item.argChoices || item.envVar || item.presetArg !== undefined || item.hidden) throw new Error(`The Rust program does not know this kind of option: ${item.flags}`);
  return {
    name: item.attributeName(), flags: item.flags, short: item.short, long: item.long, description: item.description,
    ...(item.required ? { value: true } : {}), ...(item.negate ? { negate: true } : {}), ...(item.mandatory ? { mandatory: true } : {}),
    default: item.defaultValue, read: reader(item.parseArg),
  };
}
const argument = (item: Argument): Json => ({ name: item.name(), required: item.required, ...(item.variadic ? { variadic: true } : {}), read: reader(item.parseArg) });
function describe(command: Command): Json {
  const inner = command as unknown as { _hidden: boolean; _allowExcessArguments: boolean; _aliases: string[] };
  let after = '';
  {
    // Examples, and the last line of `goaal help`, are added as text after the help.
    const whole: string[] = [];
    command.configureOutput({ writeOut: text => { whole.push(text); }, getOutHelpWidth: () => 80 });
    command.outputHelp();
    after = whole.slice(1).join('');
  }
  return {
    name: command.name(), ...(inner._aliases.length ? { aliases: inner._aliases } : {}), description: command.description(), summary: command.summary() || undefined,
    group: command.helpGroup() || undefined, ...(inner._hidden ? { hidden: true } : {}), ...(inner._allowExcessArguments && command.parent ? { group_of_commands: true } : {}),
    usage: command.usage(), after: after || undefined,
    arguments: command.registeredArguments.length ? command.registeredArguments.map(argument) : undefined,
    options: command.options.length ? command.options.map(option) : undefined,
    commands: command.commands.length ? command.commands.map(describe) : undefined,
  };
}
const text = `${JSON.stringify(describe(program), null, 2)}\n`;
if (process.argv.includes('--check')) {
  if (readFileSync(FILE, 'utf8') !== text) { console.error('crates/cli/src/commands.json is old. Run: npm run build:commands'); process.exit(1); }
} else writeFileSync(FILE, text);

// Replace every action by a note of what it was given.
interface Answer { ran?: string; args?: unknown[]; options?: Json; global?: Json; exit?: number; out: string; error: string }
let answer: Answer = { out: '', error: '' };
const all: Command[] = [];
const path = (command: Command): string => command.parent ? `${path(command.parent)} ${command.name()}`.trim() : '';
(function walk(command: Command): void { all.push(command); command.commands.forEach(walk); })(program);
class Exit extends Error {}
for (const command of all) {
  command.exitOverride(({ exitCode }) => { answer.exit = exitCode; throw new Exit(); });
  command.configureOutput({ writeOut: line => { answer.out += line; }, writeErr: line => { answer.error += line; }, getOutHelpWidth: () => 80, getErrHelpWidth: () => 80 });
  const inner = command as unknown as { _actionHandler: ((args: unknown[]) => unknown) | null; _lifeCycleHooks: Json; processedArgs: unknown[] };
  inner._lifeCycleHooks = {};
  const isGroup = command.commands.length > 0;
  if (isGroup || command.name() === 'help') {
    if (command !== program) continue;
    const before = inner._actionHandler!;
    inner._actionHandler = args => command.args.length ? before(args) : note(command);
  } else inner._actionHandler = () => note(command);
}
function note(command: Command): void {
  const { processedArgs } = command as unknown as { processedArgs: unknown[] };
  Object.assign(answer, { ran: path(command), args: processedArgs, options: command === program ? {} : command.opts(), global: program.opts() });
}
const { markMemberId } = await import('../packages/cli/bin/parse.ts');
async function ask(args: string[]): Promise<Answer> {
  answer = { out: '', error: '' };
  try { await program.parseAsync(markMemberId(['node', 'goaal', ...args])); }
  catch (error) { if (!(error instanceof Exit)) { answer.exit = 1; answer.error += `Error: ${(error as Error).message}\n`; } }
  return answer;
}

let state = 11;
const below = (limit: number): number => { state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 | 0; return ((state ^ (state >>> 12)) >>> 0) % limit; };
const pick = <T>(items: readonly T[]): T => items[below(items.length)];
const VALUES = ['gl_kfm2', 'x', '', '-', '-5', '-1.5e3', '--', '3', '0', '70000', '1.5', 'a, b,,c', 'claude:max', '-x', '--nope', '--titel', '--tab=gl', '--port=5', '-Vabcdefghijklmnopqrstuvw', '-V', '-h', '--help', 'help', '👍', 'off'];
function line(command: Command): string[] {
  const words = path(command).split(' ').filter(Boolean);
  const args = command.registeredArguments.flatMap(item => item.required || below(2) ? Array.from({ length: item.variadic ? 1 + below(3) : 1 }, () => pick(VALUES.slice(0, 13))) : []);
  const options = command.options.filter(item => item.mandatory || below(3) === 0).map(item => [pick([item.long!, item.long!, item.short ?? item.long!]), ...(item.required ? [pick(VALUES.slice(0, 13))] : [])]);
  const global = program.options.filter(item => item.long !== '--version' && below(8) === 0).map(item => [item.long!, ...(item.required ? [pick(['4000', 'dir', 'x'])] : [])]);
  const parts = below(2) ? [...args.map(item => [item]), ...options] : [...options, ...args.map(item => [item])];
  return [...(below(2) ? global.flat() : []), ...words, ...parts.flat(), ...(below(2) ? global.flat() : [])];
}
const lines: string[][] = [[], ['--version'], ['-V'], ['nope'], ['taks'], ['task', 'ad'], ['help', 'task', 'nope'], ['uninstall', 'help'], ['uninstall', 'now'], ['-yh'], ['uninstall', '-yh'], ['uninstall', '-hy']];
for (const command of all) {
  const words = path(command).split(' ').filter(Boolean);
  lines.push(words, [...words, '--help'], [...words, '-h'], ['help', ...words], [...words, 'extra'], [...words, '--unknown']);
  for (const alias of command.aliases()) lines.push([...words.slice(0, -1), alias, 'x']);
  for (let round = 0; round < 25; round++) {
    const made = line(command);
    // A mistake: a word too many, one missing, one changed, or two swapped.
    const at = below(made.length + 1);
    const mistake = below(7);
    if (mistake === 0) made.splice(at, 0, pick(VALUES));
    else if (mistake === 1) made.splice(at, 1);
    else if (mistake === 2 && made[at]) made[at] = made[at].slice(0, -1);
    else if (mistake === 3 && made.length > 1) [made[at % made.length], made[0]] = [made[0], made[at % made.length]];
    lines.push(made);
  }
}
const cases: Json[] = [];
for (const args of lines) cases.push({ line: args, ...await ask(args) });
mkdirSync(GENERATED, { recursive: true });
writeFileSync(`${GENERATED}/command-lines.json`, JSON.stringify(cases));
console.log(`${all.length} commands, ${cases.length} command lines.`);
process.exitCode = 0;
