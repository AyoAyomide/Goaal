// Tells open pages that something changed, over one socket per tab. A message never has the text of a goal, only
// numbers that differ after a change. The page then asks for the part that is new, as it does without a socket.
//
//   server -> page  { type: 'hello', pingSeconds, checkSeconds, hiddenSeconds, ...NewsState }   at once
//                   { type: 'news', ...NewsState }                                              after a change
//                   { type: 'ended' }                                                           then it closes
//   page -> server  'ping'   answered with 'pong', without waking a server that sleeps
//                   'look'   answered with news, also when nothing changed
//
// Each message has everything, so a page that missed one, or connects again, only compares. What a tab heard last is
// kept with its socket: on Cloudflare, a shard sleeps while its sockets stay open, and then forgets the rest.
import { createHash } from 'node:crypto';
import type { NewsLimits } from '../config.ts';
import RefusedError from '../errors/refusedError.ts';

export const NEWS_PROTOCOL = 'goaal-v1';
// The closing codes. After each the page connects again, and is refused then if its access ended.
export const CLOSED = { ended: 4001, unexpected: 4002 };

// `goals`: the revision of the goals. `chats`: for each goal with work or chats, how often these were saved.
// `sharing`: another text whenever the shared goals or their members changed.
export interface NewsState { goals: number; chats: Record<string, number>; sharing: string }

// Kept with the socket. `until`: when this access must be checked again. `heard`: a short form of the last state sent.
// `openedAt` and `lookedAt`: when it was last heard from. `guest` and `folders`: the limits for what comes for this page.
export interface TabInfo { workspaceId: string; shardId: string; guest?: true; folders?: true; until: number; openedAt?: number; heard?: string; lookedAt?: number }
export interface Tab {
  info: TabInfo;
  save(info: TabInfo): void;
  send(text: string): void;
  close(code: number, reason: string): void;
}
// The open sockets, as the platform keeps them: cloudflare/tabs.ts and node/tabs.ts.
export interface Tabs {
  of(workspaceId: string): Tab[];
  // Takes the socket that a page asks for. `opened` is called once `hello` was sent.
  accept(info: TabInfo, hello: string, opened: () => void): Response;
}

export interface News {
  listen(info: Pick<TabInfo, 'workspaceId' | 'shardId' | 'guest' | 'folders'>, until: number | undefined, state: NewsState, opened: () => void): Response;
  // Tells the tabs of a workspace what they do not know yet. Changes shortly after each other become one message, and
  // while they keep coming, the messages get rarer.
  changed(workspaceId: string, stateNow: () => NewsState): void;
  // Answers one tab. False: it asked too soon after the last time.
  look(tab: Tab, stateNow: () => NewsState): boolean;
  close(workspaceId: string): void;
}

// The message is there at once, also where closing is slow.
function end(tab: Tab): void {
  tab.send('{"type":"ended"}');
  tab.close(CLOSED.ended, 'connect again');
}
const shortOf = (state: NewsState): string => createHash('sha256').update(JSON.stringify(state)).digest('base64url').slice(0, 22);

export function createNews(tabs: Tabs, limits: NewsLimits): News {
  // Workspaces that just heard something. True: more changed since.
  const waiting = new Map<string, boolean>();
  // A page asks this often if it missed something, also for a while after it was hidden. Longer without a word: its
  // connection is gone, and nobody said so.
  const silence = 2 * limits.check + limits.hidden;

  function tell(tab: Tab, state: NewsState, heard: string): void {
    // Whoever may not look anymore hears nothing more.
    if (tab.info.until <= Date.now()) return end(tab);
    tab.save({ ...tab.info, heard });
    tab.send(JSON.stringify({ type: 'news', ...state }));
  }

  function changed(workspaceId: string, stateNow: () => NewsState, wait = limits.wait): void {
    if (waiting.has(workspaceId)) { waiting.set(workspaceId, true); return; }
    const open = tabs.of(workspaceId);
    if (!open.length) return;
    const state = stateNow();
    const heard = shortOf(state);
    const behind = open.filter(tab => tab.info.heard !== heard);
    // Without news there is no timer, which would keep the shard awake.
    if (!behind.length) return;
    for (const tab of behind) tell(tab, state, heard);
    waiting.set(workspaceId, false);
    setTimeout(() => {
      const more = waiting.get(workspaceId);
      waiting.delete(workspaceId);
      // The workspace may be closed by now.
      if (more) try { changed(workspaceId, stateNow, Math.min(wait * 2, Math.max(limits.wait, limits.longestWait))); } catch { /* Then nobody may hear about it. */ }
    }, wait);
  }

  return {
    listen(info, until, state, opened) {
      const now = Date.now();
      for (const tab of tabs.of(info.workspaceId)) if (now - Math.max(tab.info.openedAt ?? 0, tab.info.lookedAt ?? 0) > silence) end(tab);
      if (tabs.of(info.workspaceId).length >= limits.maxTabs) throw new RefusedError(429, 'Too many open tabs.');
      const { ping, check, hidden } = limits;
      return tabs.accept(
        { ...info, openedAt: now, until: Math.min(until ?? Infinity, now + limits.maxAge), heard: shortOf(state) },
        JSON.stringify({ type: 'hello', pingSeconds: ping / 1000, checkSeconds: check / 1000, hiddenSeconds: hidden / 1000, ...state }), opened,
      );
    },
    changed: (workspaceId, stateNow) => changed(workspaceId, stateNow),
    look(tab, stateNow) {
      const now = Date.now();
      if (now - (tab.info.lookedAt ?? 0) < Math.min(1000, limits.check / 2)) return false;
      tab.save({ ...tab.info, lookedAt: now });
      const state = stateNow();
      tell(tab, state, shortOf(state));
      return true;
    },
    close(workspaceId) { for (const tab of tabs.of(workspaceId)) end(tab); },
  };
}
