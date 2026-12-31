// How the chat panel shows chat messages as posts: who wrote them (name, handle, avatar), when,
// and how replies hang together. Pure helpers for components/chat/ChatHistory.vue.
//
//   author(message)            -> { name, handle, initials, color, kind } for the post header
//   relativeTime(iso, now)     -> "now", "5m", "3h", "2d", or a short date
//   newestFirst(threads)       -> every message of every chat, newest first, with its chat
//   replyThread(thread, id)    -> that post, then all its replies (and theirs) oldest first
//   replyCounts(thread)        -> message ID -> number of direct replies
//   addMentions(html, names)   -> sanitized HTML with @name text wrapped in mention spans
//   skillsOf(message, thread, onCall) -> the skills the post's agent stated, or []
//   orList(words)              -> "a", "a or b", "a, b or c"
//   onCallDetail(entry, now)   -> "every 15 min, checked 3 min ago", or "stale"
import { nameOfMember } from './app/people-names.ts';
import { parseAgentId, parseMemberAuthor } from '../../server/src/shared/agent-identity.ts';
import { hasFixedName } from '../../server/src/shared/known-agents.ts';
import type { ChatHistoryMessage, ChatMember, ChatHistoryThread, ChatOnCall } from '../../server/src/shared/types.ts';

export interface PostAuthor {
  kind: ChatHistoryMessage['author']['kind'];
  name: string;
  handle: string | null;
  initials: string;
  color: string;
  // For posts from another member of a shared goal: "member", or whose agent it is.
  from: string | null;
}

// White text passes WCAG AA on each of these, in light and dark themes. Emerald 600 is kept for the user.
const AVATAR_COLORS = [
  'bg-rose-600', 'bg-orange-700', 'bg-amber-700', 'bg-emerald-700',
  'bg-teal-700', 'bg-sky-700', 'bg-violet-600', 'bg-fuchsia-700',
] as const;

function hash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 16777619);
  // Mix the high bits down, so the palette index uses all of them.
  value ^= value >>> 15;
  return Math.imul(value, 2246822507) >>> 0;
}

export function avatar(name: string, key: string) {
  const words = name.split(/[\s._-]+/).filter(Boolean);
  const initials = words.slice(0, 2).map(word => [...word][0]).join('').toUpperCase() || '?';
  return { initials, color: AVATAR_COLORS[hash(key) % AVATAR_COLORS.length] };
}

// Someone in the same workspace has the name of now, also on old posts.
export const memberName = (member: ChatMember): string => nameOfMember(member.id) || member.name || `Member ${member.id.slice(0, 8)}`;

export function author({ author: { kind, id: authorId }, member }: ChatHistoryMessage): PostAuthor {
  const theirs = parseMemberAuthor(authorId);
  if (theirs) {
    const name = memberName(member ?? { id: theirs.memberId, name: null });
    if (kind === 'user') return { kind, name, handle: member?.providerHandle ?? null, from: 'member', ...avatar(name, theirs.memberId) };
    return { ...localAuthor(kind, theirs.agentId), from: `from ${name}` };
  }
  return localAuthor(kind, authorId);
}

function localAuthor(kind: PostAuthor['kind'], id: string): PostAuthor {
  const from = null;
  if (kind === 'user') return { kind, name: 'You', handle: null, initials: 'Y', color: 'bg-emerald-600', from };
  if (kind === 'tool') return { kind, name: 'Tool', handle: null, initials: '', color: 'bg-slate-500 dark:bg-slate-600', from };
  // Agents from before names and providers just say Agent.
  const identity = parseAgentId(id);
  const name = identity?.name ?? 'Agent';
  // One agent keeps its color across sessions.
  const key = identity ? `${identity.provider}:${identity.name}` : id;
  return { kind, name, handle: identity?.provider ?? null, from, ...avatar(name, key) };
}

export function relativeTime(iso: string, now: number): string {
  const seconds = Math.max(0, (now - Date.parse(iso)) / 1000);
  // A bad date gives NaN; show "now" rather than "Invalid Date".
  if (!Number.isFinite(seconds) || seconds < 60) return 'now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 7 * 86400) return `${Math.floor(seconds / 86400)}d`;
  const date = new Date(iso);
  return date.toLocaleDateString(undefined, date.getFullYear() === new Date(now).getFullYear()
    ? { month: 'short', day: 'numeric' }
    : { year: 'numeric', month: 'short', day: 'numeric' });
}

export interface Post { message: ChatHistoryMessage; thread: ChatHistoryThread; order: number }

export function newestFirst(threads: ChatHistoryThread[]): Post[] {
  return threads
    .flatMap(thread => thread.messages.map((message, order) => ({ message, thread, order })))
    .sort((a, b) => Date.parse(b.message.createdAt) - Date.parse(a.message.createdAt) || b.order - a.order);
}

export interface ThreadPost { message: ChatHistoryMessage; reply: boolean }

// A post on top, then every reply under it (and replies to those) in time order. Replies sit one
// level in, however deep they go; "Replying to" names the parent.
export function replyThread(thread: ChatHistoryThread, postId: string): ThreadPost[] {
  const root = thread.messages.find(message => message.id === postId);
  if (!root) return [];
  const children = new Map<string, ChatHistoryMessage[]>();
  for (const message of thread.messages) {
    if (message.replyTo && message.replyTo !== message.id) {
      children.set(message.replyTo, [...children.get(message.replyTo) ?? [], message]);
    }
  }
  const result: ThreadPost[] = [{ message: root, reply: false }];
  // The server never makes a loop; this guards against one anyway.
  const seen = new Set([root.id]);
  const visit = (message: ChatHistoryMessage): void => {
    for (const child of children.get(message.id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      result.push({ message: child, reply: true });
      visit(child);
    }
  };
  visit(root);
  return result;
}

export function replyCounts(thread: ChatHistoryThread): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { replyTo } of thread.messages) if (replyTo) counts.set(replyTo, (counts.get(replyTo) ?? 0) + 1);
  return counts;
}

// The agent names in a chat, for mentions.
export function agentNames(thread: ChatHistoryThread): string[] {
  // Only part of a long chat is loaded, but everyone in it is known.
  // Claude Code is @claude-code too.
  const names = new Set((thread.agents ?? []).flatMap(agent => hasFixedName(agent) ? [agent.name, agent.provider] : [agent.name]));
  for (const message of thread.messages) {
    const { kind, name } = author(message);
    if (kind === 'agent' && name !== 'Agent') names.add(name);
  }
  return [...names];
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Wraps "@name" in a mention span. Works on text nodes of already sanitized HTML, so no text ever
// becomes markup. Code and links are left alone.
export function addMentions(html: string, names: string[]): string {
  if (!names.length || !html.includes('@')) return html;
  const pattern = new RegExp(`(^|[^\\w@])@(${[...names].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})(?![\\w-])`, 'gi');
  const template = document.createElement('template');
  template.innerHTML = html;
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest('code, pre, a')) nodes.push(node as Text);
  }
  for (const node of nodes) {
    const text = node.data;
    pattern.lastIndex = 0;
    if (!pattern.test(text)) continue;
    pattern.lastIndex = 0;
    const parts = document.createDocumentFragment();
    let last = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const start = match.index + match[1].length;
      parts.append(text.slice(last, start));
      const mention = document.createElement('span');
      mention.className = 'chat-mention';
      mention.textContent = text.slice(start, match.index + match[0].length);
      parts.append(mention);
      last = match.index + match[0].length;
    }
    parts.append(text.slice(last));
    node.replaceWith(parts);
  }
  return template.innerHTML;
}

// Profiles come with each chat; an agent that only went on call is found there instead.
export function skillsOf(message: ChatHistoryMessage, thread: ChatHistoryThread, onCall: ChatOnCall[] = []): string[] {
  if (message.author.kind !== 'agent') return [];
  const id = message.author.id;
  const profile = (thread.agents ?? []).find(agent => agent.id === id) ?? onCall.find(entry => entry.agentId === id);
  return Array.isArray(profile?.skills) ? profile.skills : [];
}

export function orList(words: string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;
}

function minutes(count: number): string {
  if (count < 60 || count % 60) return `${count} min`;
  const hours = count / 60;
  return hours === 1 ? 'hour' : `${hours} hours`;
}

// "just now", "3 min ago", "2 h ago", "3 days ago".
export function ago(iso: string, now: number): string {
  const seconds = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  const days = Math.floor(seconds / 86400);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

export function onCallDetail(entry: ChatOnCall, now: number): string {
  if (entry.stale) return 'stale';
  const every = entry.intervalMinutes > 0 ? `every ${minutes(entry.intervalMinutes)}` : null;
  const checked = entry.lastCheckAt ? `checked ${ago(entry.lastCheckAt, now)}` : 'not checked yet';
  return every ? `${every}, ${checked}` : checked;
}
