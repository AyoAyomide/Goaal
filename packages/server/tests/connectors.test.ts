// The folders in packages/connector have no code, so nothing else notices when they no longer fit the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_PATHS } from '../src/access/apps.ts';
import { TOOLS } from '../src/tools/run-tool.ts';

const read = (path: string): string => readFileSync(new URL(`../../connector/${path}`, import.meta.url), 'utf8');

test('the connectors of all apps have the same skill, version and address, and name tools that exist', () => {
  const files = { chatgpt: ['plugin.json', 'mcp.json'], claude: ['.claude-plugin/plugin.json', '.mcp.json'], gemini: ['gemini-extension.json', 'gemini-extension.json'], grok: ['plugin.json', 'mcp.json'] };
  const skill = read('claude/skills/goaal/SKILL.md');
  const { version, description } = JSON.parse(read('claude/.claude-plugin/plugin.json'));
  for (const [app, [manifest, servers]] of Object.entries(files)) {
    assert.equal(read(`${app}/skills/goaal/SKILL.md`), skill, app);
    assert.partialDeepStrictEqual(JSON.parse(read(`${app}/${manifest}`)), { name: 'goaal', version, description }, app);
    const { url, httpUrl } = JSON.parse(read(`${app}/${servers}`)).mcpServers.goaal;
    assert.equal(url ?? httpUrl, 'https://mcp.goaal.app/mcp', app);
  }
  const named = [...skill.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(([, name]) => name!);
  assert.ok(named.length > 5);
  assert.deepEqual(named.filter(name => !(name in TOOLS)), []);

  const { auth } = JSON.parse(read('chatgpt/mcp.json')).mcpServers.goaal.extensions['com.openai'];
  for (const address of [auth.authorizationUrl, auth.tokenUrl, auth.registrationUrl]) assert.ok(APP_PATHS.includes(new URL(address).pathname), address);
  // OpenAI refuses longer ones.
  const { displayName, shortDescription, defaultPrompt } = JSON.parse(read('chatgpt/plugin.json')).extensions['com.openai'].interface;
  assert.ok(displayName.length <= 30 && shortDescription.length <= 30 && defaultPrompt.every((prompt: string) => prompt.length <= 128));
});
