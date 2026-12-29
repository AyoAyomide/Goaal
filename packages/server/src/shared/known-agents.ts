// The AI agents that Goaal knows: the fixed name and handle of each, and its group in Members. Shared by the
// server and the web app.
//
//   chat   apps people talk with, such as ChatGPT. They connect from a website.
//   code   coding agents, such as Claude Code. They connect from a program on a computer.
//   bots   always-on agents that work by themselves, such as Dots. Nothing in the connection shows this: a bot
//          comes in through the app it belongs to, and says who it is.
//
// An app chooses the name that it sends, so the name alone proves nothing. A known name counts only when the
// app comes from an address of that agent. Whoever has a key, or the user's own computer, is taken at its word.

import type { AgentIdentity } from './agent-identity.ts';

export type AgentGroup = 'chat' | 'code' | 'bots';
export const AGENT_GROUPS: readonly AgentGroup[] = ['chat', 'code', 'bots'];
export interface GroupedAgent extends AgentIdentity { group: AgentGroup }

// What an app says about itself. `host`: the site that people go back to after they allowed the app, or '' for a
// program on their computer. Null: it uses the key that the user made, or runs on this computer.
export interface AgentClient { name: string; host: string | null }

interface KnownAgent extends GroupedAgent {
  // Its sites, with everything below them.
  sites: string[];
  // It also runs on people's computers.
  local?: true;
  // How it names itself, in lowercase words. More words may follow, as in "Claude Code (goaal)".
  names: string[];
  // Words that others use too, as in "Dot Matrix". They count only as the whole name.
  short?: string[];
  // The handles it had when agents still chose their own.
  before: string[];
  // Bots: the app that they come in through.
  through?: string;
}

// For each site, the first one is meant when the name says nothing.
const KNOWN: KnownAgent[] = [
  { provider: 'chatgpt', name: 'ChatGPT', group: 'chat', sites: ['chatgpt.com'], names: ['chatgpt', 'openai'], short: ['gpt'], before: ['openai'] },
  { provider: 'claude', name: 'Claude', group: 'chat', sites: ['claude.ai', 'claude.com'], names: ['claude', 'anthropic'], before: ['anthropic'] },
  { provider: 'gemini', name: 'Gemini', group: 'chat', sites: ['gemini.google.com', 'vertexaisearch.cloud.google.com'], names: ['gemini'], before: ['google'] },
  { provider: 'grok', name: 'Grok', group: 'chat', sites: ['grok.com', 'x.ai'], names: ['grok'], before: ['xai'] },
  { provider: 'mistral', name: 'Mistral', group: 'chat', sites: ['mistral.ai'], names: ['mistral', 'le chat'], before: [] },
  { provider: 'claude-code', name: 'Claude Code', group: 'code', sites: ['claude.ai', 'claude.com'], local: true, names: ['claude code'], before: ['claude', 'anthropic'] },
  { provider: 'codex', name: 'Codex', group: 'code', sites: ['chatgpt.com'], local: true, names: ['codex', 'openai codex'], before: ['openai'] },
  { provider: 'antigravity', name: 'Antigravity', group: 'code', sites: ['antigravity.google'], local: true, names: ['antigravity', 'google antigravity'], before: ['gemini', 'google'] },
  { provider: 'cursor', name: 'Cursor', group: 'code', sites: ['cursor.com'], local: true, names: ['cursor'], before: [] },
  { provider: 'gemini-cli', name: 'Gemini CLI', group: 'code', sites: ['vertexaisearch.cloud.google.com'], local: true, names: ['gemini cli'], before: ['gemini', 'google'] },
  { provider: 'grok-build', name: 'Grok Build', group: 'code', sites: [], local: true, names: ['grok build'], before: ['grok', 'xai'] },
  { provider: 'dots', name: 'Dots', group: 'bots', sites: ['chatgpt.com'], names: [], short: ['dots', 'dot'], before: ['chatgpt', 'openai'], through: 'chatgpt' },
  { provider: 'duet', name: 'Duet', group: 'bots', sites: ['claude.ai', 'claude.com'], names: ['claude duet'], short: ['duet'], before: ['claude', 'anthropic'], through: 'claude' },
];
const UNKNOWN_PROGRAM: GroupedAgent = { provider: 'local-app', name: 'App on a computer', group: 'code' };

const words = (text: string): string => text.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const isNamed = ({ names, short, provider }: KnownAgent, name: string): boolean => [...names, ...short ?? [], words(provider)].includes(words(name));
const byHandle = (provider: string): KnownAgent | undefined => KNOWN.find(known => known.provider === provider);
const only = ({ provider, name, group }: GroupedAgent): GroupedAgent => ({ provider, name, group });

// The agent whose name `name` is, or begins with. The longest one counts: "Claude Code" is not Claude.
function startsLike(name: string): KnownAgent | undefined {
  const text = `${words(name)} `;
  const found = KNOWN.flatMap(known => known.names.filter(one => text.startsWith(`${one} `)).map(one => ({ known, length: one.length })));
  return found.sort((a, b) => b.length - a.length)[0]?.known ?? KNOWN.find(known => isNamed(known, name));
}

// Whether a name is only that of an app or a model, such as "Claude Opus 5" or "GPT-5", so no person gave it. "claude-1"
// can be a name that someone chose, to tell two of them apart.
const MODEL_WORDS = new Set(['opus', 'sonnet', 'haiku', 'fable', 'pro', 'flash', 'ultra', 'mini', 'nano', 'lite', 'fast', 'thinking', 'preview', 'large', 'medium', 'small', 'codex', 'ai']);
function isAppName(name: string): boolean {
  if (KNOWN.some(known => isNamed(known, name))) return true;
  const text = words(name);
  return ['gpt', ...KNOWN.flatMap(({ names }) => names)].some(app => {
    if (!text.startsWith(`${app} `)) return false;
    const rest = text.slice(app.length + 1).split(' ');
    return rest.every(word => MODEL_WORDS.has(word) || /^v?\d+[a-z]?$/.test(word)) && (app === 'gpt' || rest.some(word => MODEL_WORDS.has(word)));
  });
}

// Whether a name could make someone think of a known agent, such as "My Chat-GPT". Brands count inside a word too. Other
// names, such as Cursor and Grok, are also part of honest ones: Precursor, ngrok.
const BRANDS = ['chatgpt', 'openai', 'claude', 'anthropic', 'gemini', 'mistral', 'codex', 'antigravity'];
function soundsKnown(name: string): boolean {
  if (KNOWN.some(known => isNamed(known, name))) return true;
  // MyGrok4 is "my grok 4".
  const parts = words(name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2')).split(' ');
  if (BRANDS.some(brand => parts.join('').includes(brand))) return true;
  return KNOWN.some(({ names }) => names.some(one => ` ${parts.join(' ')} `.includes(` ${one} `)));
}
// Letters of another alphabet can look like Latin ones, and Goaal can't show them in a name.
const hasOtherLetters = (name: string): boolean => /[^\P{L}a-zA-Z]/u.test(name.normalize('NFKD'));
const isReserved = (provider: string): boolean => KNOWN.some(known => known.provider === provider || known.before.includes(provider));

// As agent names and handles are written: see agent-identity.ts.
const toName = (text: string): string => text.replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').replace(/^[^A-Za-z0-9]+/, '').slice(0, 40).trim();
const toHandle = (text: string): string => words(text).replaceAll(' ', '-').slice(0, 32).replace(/-$/, '');

// Who an app is, by the name and the address that it connected with.
export function agentOf({ name, host }: AgentClient): GroupedAgent {
  const known = startsLike(name);
  if (host) {
    const here = KNOWN.filter(({ sites }) => sites.some(site => host === site || host.endsWith(`.${site}`)));
    if (here.length) return only(known && here.includes(known) ? known : here[0]!);
  } else if (known && (host === null || known.local)) return only(known);
  // Not one of those, so it can't have a name that looks like it either.
  const isSafe = (text: string): boolean => host === null || !(soundsKnown(text) || hasOtherLetters(text));
  const [ownName, handle] = [toName(name), toHandle(name)];
  if (ownName && handle && isSafe(name) && !isReserved(handle)) return { provider: handle, name: ownName, group: host ? 'chat' : 'code' };
  return host ? { provider: `site-${toHandle(host)}`.slice(0, 32).replace(/-$/, ''), name: toName(host), group: 'chat' } : { ...UNKNOWN_PROGRAM };
}

// The known agent that someone means with a handle and a name. "antigravity @gemini" is Antigravity.
function known({ provider, name }: AgentIdentity): KnownAgent | undefined {
  return KNOWN.find(one => (one.provider === provider || one.before.includes(provider)) && isNamed(one, name)) ?? byHandle(provider);
}

// The same agent with its fixed name and handle, also when it was saved with one from before. A name that a person
// gave it stays: "max @claude" is still max.
export function fixedIdentity<T extends AgentIdentity>(agent: T): T {
  const found = known(agent);
  return found && isNamed(found, agent.name) ? { ...agent, provider: found.provider, name: found.name } : agent;
}

// The group that an agent is in, as far as its handle and name tell.
export const knownGroup = (agent: AgentIdentity): AgentGroup | undefined =>
  (known(agent) ?? KNOWN.find(({ before }) => before.includes(agent.provider)))?.group;

// `gemini mcp list` only looks whether Goaal answers, and other tests use this name too. That is no agent.
export const isOnlyACheck = (client: string): boolean => words(client) === 'mcp test client';

// Whether Goaal knows the app itself, and not only its name.
export const isKnownApp = ({ provider }: AgentIdentity): boolean => byHandle(provider) !== undefined;

// Whether this agent only has the fixed name of its app.
export const hasFixedName = ({ provider, name }: AgentIdentity): boolean => byHandle(provider)?.name === name;

// An always-on agent with only the name of its app is "Claude Code bot", so that the app itself stays in its own group.
const BOT = ' bot';
const asBotOf = (name: string): string => name.slice(0, 40 - BOT.length).trim() + BOT;
// The app that an agent has no other name than, also as its bot.
function onlyApp({ provider, name }: AgentIdentity): KnownAgent | undefined {
  const app = byHandle(provider);
  return app && [app.name, asBotOf(app.name)].includes(name) ? app : undefined;
}

// Who an agent is that says `said`, over a connection that is `connected`. The connection decides, so an app can't
// pass as another one. Without one, as for the goaal command or an editor that Goaal does not know, the agent is taken
// at its word.
export function identify(said: AgentIdentity & { bot?: boolean }, connected?: GroupedAgent): GroupedAgent {
  const { provider, name, bot } = said;
  if (!connected) {
    const agent = fixedIdentity({ provider, name });
    const group = knownGroup(agent) ?? 'code';
    return bot && group !== 'bots' ? { ...agent, name: hasFixedName(agent) ? asBotOf(agent.name) : agent.name, group: 'bots' } : { ...agent, group };
  }
  const throughIt = KNOWN.find(one => one.through === connected.provider && (one.provider === provider || isNamed(one, name)));
  if (throughIt) return { provider: throughIt.provider, name: isAppName(name) ? throughIt.name : name, group: 'bots' };
  // An app that Goaal does not know can't have a name that looks like a known one, nor a handle of its choice.
  const isKnown = isKnownApp(connected);
  const isOwn = !isAppName(name) && words(name) !== words(provider) && (isKnown || !soundsKnown(name));
  const ownHandle = bot && isKnown && !isReserved(provider) && !soundsKnown(provider);
  if (ownHandle) return { provider, name: soundsKnown(name) && !isOwn ? asBotOf(connected.name) : name, group: 'bots' };
  const shown = isOwn ? name : connected.name;
  const becomesBot = bot && connected.group !== 'bots';
  return { provider: connected.provider, name: becomesBot && shown === connected.name ? asBotOf(shown) : shown, group: becomesBot ? 'bots' : connected.group };
}

// Whether a handle is the connected agent's own: the one it has now, one from before, or that of a bot which comes in
// through it.
export const isOwnHandle = (provider: string, connected: GroupedAgent): boolean =>
  provider === connected.provider || Boolean(byHandle(connected.provider)?.before.includes(provider))
    || KNOWN.some(one => one.through === connected.provider && one.provider === provider);

// Whether an agent over this connection can have an agent ID with this handle. A bot of a known app can have any handle
// that no known agent has.
export const mayHaveHandle = (provider: string, connected: GroupedAgent): boolean =>
  isOwnHandle(provider, connected) || (isKnownApp(connected) && !isReserved(provider));

// Whether a task for `assignee` is for `agent`. Handles were different before, and nothing shows how old a task or an
// agent ID is. So max @claude and max @claude-code can take each other's tasks, and Claude Code can take those for Claude
// @claude. Claude can't take those for Claude Code: only an older ID has its name in other letters, as in claude @claude.
export function isFor(assignee: AgentIdentity, agent: AgentIdentity): boolean {
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const matches = (one: AgentIdentity): boolean => one.provider === agent.provider && same(one.name, agent.name);
  if (matches(assignee) || matches(fixedIdentity(assignee))) return true;
  const [app, assignedApp] = [byHandle(agent.provider), byHandle(assignee.provider)];
  // The bot of an app can take what is for the app.
  if (app && app === assignedApp && hasFixedName(assignee) && onlyApp(agent)) return true;
  const isOnlyNamed = (one: AgentIdentity): boolean => { const old = byHandle(one.provider); return Boolean(old && isNamed(old, one.name)); };
  if (app?.before.includes(assignee.provider)) {
    if (same(assignee.name, agent.name)) return true;
    return Boolean(onlyApp(agent)) && isOnlyNamed(assignee) && (app.group === 'code' || !hasFixedName(assignee));
  }
  if (!assignedApp?.before.includes(agent.provider) || assignedApp.through) return false;
  return same(assignee.name, agent.name) || (hasFixedName(assignee) && !hasFixedName(agent) && isOnlyNamed(agent));
}

// The names that reach an agent, in lowercase, as in "@max". An agent with only the name of its app hears its handle too.
// It also hears the handles from before, unless one of the `others` is called that: Claude Code was "claude" once.
export function calledNames(agent: AgentIdentity, others: AgentIdentity[] = []): string[] {
  const own = (one: AgentIdentity): string[] => [one.name, ...(onlyApp(one) ? [one.provider] : [])].map(name => name.toLowerCase());
  const app = onlyApp(agent);
  if (!app || app.through) return own(agent);
  // Its own older sessions do not count as others.
  const taken = new Set(others.filter(other => hasFixedName(other) || !isFor(other, agent)).flatMap(own));
  return [...new Set([...own(agent), ...app.before.filter(name => !taken.has(name))])];
}
