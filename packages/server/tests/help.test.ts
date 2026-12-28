import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goaal as computer } from './program.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

test('goaal help explains every command, and mistakes point to it', async t => {
  const one = computer(t, { name: 'help', env: { GOAAL_APP_PORT: '1' } });
  // An unusable port, so a command that wrongly starts the app fails instead. The folder is not there yet.
  const directory = join(one.home, 'new');
  const goaal = async (...args: string[]) => {
    const { code, out: stdout, err: stderr } = await one.run(['--data-dir', directory, ...args]);
    return { code, stdout, stderr };
  };

  const help = await goaal('help');
  assert.equal(help.code, 0);
  for (const heading of ['Open Goaal:', 'Goals and tasks:', 'AI assistants:', 'Advanced:', 'Examples:']) assert.ok(help.stdout.includes(`\n${heading}\n`), heading);
  assert.ok(!help.stdout.includes('\nCommands:\n'), 'every command belongs to a group');
  assert.equal((await goaal('--help')).stdout, help.stdout);

  // Each way of asking for a command's help gives the same page.
  const page = await goaal('help', 'task', 'add');
  assert.match(page.stdout, /^Usage: goaal task add /);
  assert.equal((await goaal('task', 'help', 'add')).stdout, page.stdout);
  assert.equal((await goaal('task', 'add', '--help')).stdout, page.stdout);
  const group = await goaal('task');
  assert.deepEqual([group.code, group.stdout], [0, (await goaal('help', 'task')).stdout]);

  for (const name of ['attachment', 'deadline']) assert.ok((await goaal('help', name)).stdout.includes('\nExamples:\n'), `goaal help ${name} has examples`);

  // Every listed command says what it does.
  const names = (text: string) => [...text.matchAll(/^ {2}([a-z]+)(?:\|[a-z]+)*(?: .*)?$/gm)].map(match => match[1]).filter(name => name !== 'goaal');
  for (const name of new Set(names(help.stdout))) {
    const { code, stdout } = await goaal('help', name);
    assert.equal(code, 0, name);
    const commands = /\nCommands:\n([\s\S]*?)(?:\n\n|$)/.exec(stdout)?.[1] ?? '';
    for (const line of commands.split('\n').filter(line => /^ {2}\S/.test(line))) assert.match(line, /^ {2}\S.*? {2,}\S/, `goaal ${name}: no description in "${line}"`);
  }

  for (const [args, message] of [
    [['strat'], /unknown command 'strat'\n\(Did you mean start\?\)\nRun goaal --help/],
    [['help', 'strat'], /Did you mean start/],
    [['task', 'ad'], /Did you mean add\?\)\nRun goaal task --help/],
    [['goal', 'create'], /missing required argument 'title'\nRun goaal goal create --help/],
    // Extra words never run a command.
    [['start', 'help'], /too many arguments[^\n]*\nRun goaal start --help/],
    [['uninstall', 'help'], /too many arguments[^\n]*\nRun goaal uninstall --help/],
  ] as const) {
    const { code, stderr } = await goaal(...args);
    assert.equal(code, 1, args.join(' '));
    assert.match(stderr, message);
  }
  assert.ok(!existsSync(directory), 'asking for help changes nothing');
});
