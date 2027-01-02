// Hears from the server when something changed, over one socket for this tab (server/src/models/news.ts). A message only
// has numbers. Whoever shows a part compares its number, and asks for the part when it is another one.
//
//   news.open               the socket is open, so nobody has to ask on a timer
//   newsOf.goals() ...      the number of a part now; undefined before the first message
//   onNews(handler)         after each message, when the socket opens or closes, and when the page is shown again
//   untilNews(isNew, ms)    waits until a part is new. Without a socket: `ms`. `isNew` hears whether `ms` has passed, for
//                           what must not be tried again at once
//   startNews()             opens the socket, and keeps it open while someone can see the page. After the first answer of
//                           the server; calling it again does nothing
//
// Without a socket everything works as before, only slower: an older server, sockets that are turned off, or a network
// that blocks them.
import { reactive } from 'vue';
import { newsSocket } from './local-api.ts';

interface NewsState { goals: number; chats: Record<string, number>; sharing: string }
interface Hello extends NewsState { pingSeconds: number; checkSeconds: number; hiddenSeconds: number }

const PONG_WAIT_MS = 10_000;
const FIRST_RETRY_MS = 1000;
const LONGEST_RETRY_MS = 5 * 60_000;
// A socket that was open this long worked. The next retry is soon again.
const WORKED_MS = 10_000;

// `heardAt`: when the server last said how things are. It then asks the relay for shared goals too.
// `checkMs`: how often it does, also when nothing changes.
export const news = reactive({ open: false, heardAt: 0, checkMs: 5 * 60_000 });
let state: NewsState | undefined;
export const newsOf = {
  goals: (): number | undefined => state?.goals,
  chats: (goalId: string): number | undefined => state && (state.chats[goalId] ?? 0),
  sharing: (): string | undefined => state?.sharing,
};

const handlers = new Set<() => void>();
export function onNews(handler: () => void): () => void {
  handlers.add(handler);
  return () => { handlers.delete(handler); };
}
const tellAll = (): void => { for (const handler of [...handlers]) handler(); };

// `wake`, when given, gets a function that ends the wait now.
export function untilNews(isNew: (waited: boolean) => boolean, ms: number, wake?: (end: () => void) => void): Promise<void> {
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout>;
    const end = (): void => { clearTimeout(timer); stop(); resolve(); };
    const stop = onNews(() => { if (news.open && isNew(false)) end(); });
    // With a socket this only looks again whether it is still open.
    const look = (): void => { if (news.open && !isNew(true)) timer = setTimeout(look, ms); else end(); };
    timer = setTimeout(look, ms);
    wake?.(end);
    if (news.open && isNew(false)) end();
  });
}

let socket: WebSocket | undefined;
// Counts the tries, so that one that had to wait for its sign-in knows that it is the newest.
let tries = 0;
let trying = false;
let times: Pick<Hello, 'pingSeconds' | 'checkSeconds' | 'hiddenSeconds'> | undefined;
let failures = 0;
let openedAt = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
let pong: ReturnType<typeof setTimeout> | undefined;
let hiding: ReturnType<typeof setTimeout> | undefined;
let beats: ReturnType<typeof setInterval>[] = [];

// Forgets the socket at once: closing one whose connection is gone can take minutes.
function drop(): void {
  tries++;
  trying = false;
  clearTimeout(pong);
  for (const beat of beats) clearInterval(beat);
  beats = [];
  const old = socket;
  socket = undefined;
  old?.close();
  if (!news.open) return;
  news.open = false;
  tellAll();
}

function lost(): void {
  if (openedAt && Date.now() - openedAt > WORKED_MS) failures = 0;
  openedAt = 0;
  drop();
  clearTimeout(retry);
  if (document.hidden) return;
  // At different moments, so that not every page comes back at once after a restart of the server.
  retry = setTimeout(() => void connect(), Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** failures++) * (0.5 + Math.random() / 2));
}

function ask(word: 'ping' | 'look'): void {
  if (socket?.readyState !== WebSocket.OPEN) return;
  socket.send(word);
  clearTimeout(pong);
  pong = setTimeout(lost, PONG_WAIT_MS);
}

async function connect(): Promise<void> {
  clearTimeout(retry);
  if (socket || trying) return;
  trying = true;
  const mine = ++tries;
  // Null too when the sign-in service can't be reached.
  const opening = await newsSocket().catch(() => null);
  if (mine !== tries) { opening?.close(); return; }
  trying = false;
  if (!opening) { lost(); return; }
  socket = opening;
  opening.addEventListener('message', event => {
    if (socket !== opening) return;
    clearTimeout(pong);
    if (event.data === 'pong') return;
    news.heardAt = Date.now();
    const message = JSON.parse(String(event.data)) as { type: string } & Hello;
    if (message.type === 'ended') { lost(); return; }
    state = { goals: message.goals, chats: message.chats, sharing: message.sharing };
    if (message.type === 'hello') {
      times = message;
      news.checkMs = message.checkSeconds * 1000;
      openedAt = Date.now();
      news.open = true;
      beats = [setInterval(ask, message.pingSeconds * 1000, 'ping'), setInterval(ask, message.checkSeconds * 1000, 'look')];
    }
    tellAll();
  });
  // An error is always followed by this.
  opening.addEventListener('close', () => { if (socket === opening) lost(); });
}

let started = false;
export function startNews(): void {
  if (started) return;
  started = true;
  if (!document.hidden) void connect();
  addEventListener('online', () => { if (!document.hidden) void connect(); });
  document.addEventListener('visibilitychange', () => {
    clearTimeout(hiding);
    if (!document.hidden) {
      // The computer may have slept: then the socket only looks open.
      if (news.open) { ask('ping'); tellAll(); }
      else { failures = 0; void connect(); }
    } else hiding = setTimeout(() => { clearTimeout(retry); openedAt = 0; drop(); }, (times?.hiddenSeconds ?? 0) * 1000);
  });
}
