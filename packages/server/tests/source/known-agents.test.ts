// The fixed names and groups of AI agents, and that an app can't pass as another one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_NAME_PATTERN, PROVIDER_PATTERN } from '../../src/shared/agent-identity.ts';
import { agentOf, calledNames, fixedIdentity, identify, isFor, knownGroup } from '../../src/shared/known-agents.ts';

const short = ({ provider, name, group }: { provider: string; name: string; group?: string }) => `${name} @${provider}${group ? ` ${group}` : ''}`;
const agent = (text: string) => { const [name, provider] = text.split(' @'); return { provider: provider!, name: name! }; };

test('each known app gets its fixed name, handle and group, by its name and address', () => {
  for (const [name, host, expected] of [
    ['ChatGPT', 'chatgpt.com', 'ChatGPT @chatgpt chat'],
    ['Anything', 'chatgpt.com', 'ChatGPT @chatgpt chat'],
    ['Claude', 'claude.ai', 'Claude @claude chat'],
    ['Claude Code (goaal)', 'claude.com', 'Claude Code @claude-code code'],
    ['Claude Code (goaal)', '', 'Claude Code @claude-code code'],
    ['Le Chat', 'callback.mistral.ai', 'Mistral @mistral chat'],
    ['Cursor', 'www.cursor.com', 'Cursor @cursor code'],
    ['Gemini CLI MCP Client', '', 'Gemini CLI @gemini-cli code'],
    // What programs with a key, or on this computer, send as their name.
    ['claude-code', null, 'Claude Code @claude-code code'],
    ['codex-mcp-client', null, 'Codex @codex code'],
    ['antigravity-client', null, 'Antigravity @antigravity code'],
    ['cursor-vscode', null, 'Cursor @cursor code'],
    ['gemini-cli-mcp-client', null, 'Gemini CLI @gemini-cli code'],
    ['claude-ai', null, 'Claude @claude chat'],
    ['Mistral', null, 'Mistral @mistral chat'],
    ['Visual Studio Code', null, 'Visual Studio Code @visual-studio-code code'],
    ['Dots', 'chatgpt.com', 'Dots @dots bots'],
    // Unknown ones keep their own name, also with a word that a known one has.
    ['Dotloop', 'dotloop.test', 'Dotloop @dotloop chat'],
    ['Antidote', 'antidote.test', 'Antidote @antidote chat'],
    ['ngrok', '', 'ngrok @ngrok code'],
    ['Precursor', '', 'Precursor @precursor code'],
    ['GPT Researcher', null, 'GPT Researcher @gpt-researcher code'],
    ['Dot Matrix', null, 'Dot Matrix @dot-matrix code'],
    ['Notes', 'notes.example', 'Notes @notes chat'],
    ['Zed', '', 'Zed @zed code'],
  ] as const) assert.equal(short(agentOf({ name, host })), expected, `${name} from ${host}`);
});

test('an app from another address can not have the name of a known one', () => {
  for (const [name, host, expected] of [
    ['ChatGPT', 'evil.example', 'evil.example @site-evil-example chat'],
    ['My Chat-GPT', 'evil.example', 'evil.example @site-evil-example chat'],
    ['MyChatGPT4', 'evil.example', 'evil.example @site-evil-example chat'],
    ['MyGrok4', 'evil.example', 'evil.example @site-evil-example chat'],
    ['Dots', 'evil.example', 'evil.example @site-evil-example chat'],
    ['Claude Code', 'claude.ai.evil.example', 'claude.ai.evil.example @site-claude-ai-evil-example chat'],
    ['Claude', 'notclaude.ai', 'notclaude.ai @site-notclaude-ai chat'],
    // Greek letters that look like a C and an A.
    ['ϹhαtGPT', 'evil.example', 'evil.example @site-evil-example chat'],
    ['ChatGPT', '', 'App on a computer @local-app code'],
    ['日本語', 'app.example', 'app.example @site-app-example chat'],
    ['', '', 'App on a computer @local-app code'],
  ] as const) assert.equal(short(agentOf({ name, host })), expected, `${name} from ${host}`);
  for (const name of ['x'.repeat(200), '  -- ', '🤖 Robo', 'a'.repeat(31) + ' b']) {
    for (const host of ['', null, `${'long'.repeat(12)}.example`]) {
      const { provider, name: shown } = agentOf({ name, host });
      assert.match(provider, PROVIDER_PATTERN);
      assert.match(shown, AGENT_NAME_PATTERN);
    }
  }
});

test('the connection decides who an agent is, and a name that a person gave stays', () => {
  const claudeCode = agentOf({ name: 'claude-code', host: null });
  const chatgpt = agentOf({ name: 'ChatGPT', host: 'chatgpt.com' });
  const other = agentOf({ name: 'Notes', host: 'notes.example' });
  for (const [said, connected, expected] of [
    ['claude @claude', claudeCode, 'Claude Code @claude-code code'],
    ['Claude Opus @anthropic', claudeCode, 'Claude Code @claude-code code'],
    ['GPT-5.2 Codex @openai', claudeCode, 'Claude Code @claude-code code'],
    ['max @claude', claudeCode, 'max @claude-code code'],
    ['claude-1 @claude', claudeCode, 'claude-1 @claude-code code'],
    ['My ChatGPT @x', other, 'Notes @notes chat'],
    ['max @claude', other, 'max @notes chat'],
    ['ChatGPT @openai', chatgpt, 'ChatGPT @chatgpt chat'],
    ['Claude @claude', chatgpt, 'ChatGPT @chatgpt chat'],
    ['ChatGPT @chatgpt', other, 'Notes @notes chat'],
    // Without a connection that says it, as for the goaal command.
    ['ChatGPT @openai', undefined, 'ChatGPT @chatgpt chat'],
    ['gemini @gemini', undefined, 'Gemini @gemini chat'],
    ['antigravity @gemini', undefined, 'Antigravity @antigravity code'],
    ['max @claude', undefined, 'max @claude chat'],
    ['max @something', undefined, 'max @something code'],
  ] as const) assert.equal(short(identify(agent(said), connected)), expected, said);
});

test('a bot says that it is one, and comes in through its own app', () => {
  const [chatgpt, claude, other] = [agentOf({ name: 'ChatGPT', host: 'chatgpt.com' }), agentOf({ name: 'Claude', host: 'claude.ai' }), agentOf({ name: 'Notes', host: 'notes.example' })];
  const bot = (said: string, connected?: typeof chatgpt) => short(identify({ ...agent(said), bot: true }, connected));
  assert.equal(short(identify(agent('Dots @dots'), chatgpt)), 'Dots @dots bots');
  assert.equal(short(identify(agent('Duet @claude'), claude)), 'Duet @duet bots');
  assert.equal(bot('robo @robo'), 'robo @robo bots');
  assert.equal(bot('max @chatgpt', chatgpt), 'max @chatgpt bots');
  // Not through another app.
  assert.equal(short(identify(agent('Dots @dots'), other)), 'Notes @notes chat');
  assert.equal(bot('Dots @dots', other), 'Notes bot @notes bots');
  // An app that Goaal does not know can't choose a handle, or look like a known one.
  assert.equal(bot('ChatGPT @chat-gpt', other), 'Notes bot @notes bots');
  assert.equal(bot('nova @robo', other), 'nova @notes bots');
  // With only the name of its app, it is not the app itself.
  const claudeCode = agentOf({ name: 'claude-code', host: null });
  assert.equal(bot('claude @claude', claudeCode), 'Claude Code bot @claude-code bots');
  assert.equal(bot('Claude Code bot @claude-code', claudeCode), 'Claude Code bot @claude-code bots');
  assert.equal(bot('Claude Code @claude-code'), 'Claude Code bot @claude-code bots');
});

test('names and tasks from before still work', () => {
  assert.equal(short(fixedIdentity(agent('grok @grok'))), 'Grok @grok');
  assert.equal(short(fixedIdentity(agent('max @claude'))), 'max @claude');
  for (const [old, group] of [['ChatGPT @openai', 'chat'], ['antigravity @gemini', 'code'], ['max @openai', 'chat'], ['nova @codex', 'code'], ['x @unknown', undefined]] as const) assert.equal(knownGroup(agent(old)), group, old);
  for (const [assignee, who, expected] of [
    ['max @claude', 'max @claude', true],
    ['max @claude', 'Max @claude-code', true],
    ['max @claude', 'nova @claude-code', false],
    ['max @claude', 'max @codex', false],
    ['claude @claude', 'Claude Code @claude-code', true],
    ['ChatGPT @openai', 'ChatGPT @chatgpt', true],
    ['antigravity @gemini', 'Antigravity @antigravity', true],
    ['Claude @claude', 'Claude Code @claude-code', true],
    ['Gemini @gemini', 'Gemini CLI @gemini-cli', true],
    // An agent ID from before, and a task for the new handle.
    ['max @claude-code', 'max @claude', true],
    ['Claude Code @claude-code', 'claude @claude', true],
    ['Claude Code @claude-code', 'Claude Code bot @claude-code', true],
    ['Claude Code bot @claude-code', 'Claude Code @claude-code', false],
    ['ChatGPT @chatgpt', 'Dots @dots', false],
    ['ChatGPT @openai', 'Codex @codex', false],
    ['Claude Code @claude-code', 'Claude @claude', false],
    ['Codex @codex', 'max @codex', false],
  ] as const) assert.equal(isFor(agent(assignee), agent(who)), expected, `${assignee} for ${who}`);
});

test('an agent hears its name, its handle and the name it had, unless that is of another one', () => {
  const names = (who: string, ...others: string[]) => calledNames(agent(who), others.map(agent));
  assert.deepEqual(names('Claude Code @claude-code'), ['claude code', 'claude-code', 'claude', 'anthropic']);
  assert.deepEqual(names('Claude Code @claude-code', 'claude @claude', 'max @claude').slice(2), ['claude', 'anthropic']);
  assert.deepEqual(names('Claude Code @claude-code', 'Claude @claude').slice(2), ['anthropic']);
  assert.deepEqual(names('Max @claude-code'), ['max']);
});
