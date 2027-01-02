// Syncs the shared goals of this computer in the background.
import type { ShareConnection, Shares } from '../models/shares.ts';

const errorMessage = (error: unknown): string => (error as Error).message;

export interface ShareWatcherOptions {
  // How often relays without sockets are polled, and how often local edits are checked.
  pollMs?: number;
  // While a room socket is down, the share is checked over HTTP this often.
  fallbackMs?: number;
  // Reconnects back off from 1 s up to this.
  maxBackoffMs?: number;
  // Keep-alive ping on open sockets.
  pingMs?: number;
  // How long a relay's /v2/status answer is trusted.
  supportCacheMs?: number;
  WebSocket?: typeof globalThis.WebSocket;
  onError?: (message: string) => void;
}

interface Room {
  connection: ShareConnection;
  socket?: WebSocket;
  open: boolean;
  attempts: number;
  retry?: NodeJS.Timeout;
  ping?: NodeJS.Timeout;
  lastCheck: number;
}

// Close codes from the Cloudflare relay. After these the share has ended for this person, so
// sync once (to show why) and do not hurry to reconnect.
const ENDED_CODES = new Set([4003, 4004, 4005]);

// Keeps shared goals in sync while the app runs. Relays that support sockets (the Cloudflare
// relay) get one WebSocket per share: the relay says when someone saves, and only then does
// Goaal read the new version. Local edits are pushed when the goal changes here (call
// localChange(), and a cheap local check runs every pollMs). If a socket is down, Goaal
// reconnects with backoff and checks the share over HTTP once a minute meanwhile. Relays
// without sockets (from before Goaal 2.0) are polled every pollMs, as before.
export function startShareWatcher(shares: Shares, options: ShareWatcherOptions = {}) {
  const {
    pollMs = 3000, fallbackMs = 60_000, maxBackoffMs = 60_000, pingMs = 30_000, supportCacheMs = 10 * 60_000,
    WebSocket: Socket = globalThis.WebSocket, onError = () => {},
  } = options;
  const rooms = new Map<string, Room>();
  const support = new Map<string, { sockets: boolean; at: number }>();
  const pending = { full: new Set<string>(), ifChanged: new Set<string>() };
  let running: Promise<void> | null = null;
  let stopped = false;
  let ticking = false;

  // One sync at a time; requests that arrive meanwhile are merged and run next.
  function request(plan: { full?: Iterable<string>; ifChanged?: Iterable<string> }): Promise<void> {
    for (const id of plan.full ?? []) pending.full.add(id);
    for (const id of plan.ifChanged ?? []) pending.ifChanged.add(id);
    if (!running) running = drain().finally(() => { running = null; });
    return running;
  }

  async function drain(): Promise<void> {
    while (!stopped && (pending.full.size || pending.ifChanged.size)) {
      const full = [...pending.full];
      const ifChanged = [...pending.ifChanged].filter(id => !pending.full.has(id));
      pending.full.clear();
      pending.ifChanged.clear();
      try { await shares.sync({ full, ifChanged }); }
      catch (error) { onError(errorMessage(error)); }
    }
  }

  async function supportsSockets(relay: string): Promise<boolean> {
    if (!Socket) return false;
    const known = support.get(relay);
    if (known && Date.now() - known.at < supportCacheMs) return known.sockets;
    const sockets = await shares.relaySupportsSockets(relay);
    support.set(relay, { sockets, at: Date.now() });
    return sockets;
  }

  function closeRoom(room: Room): void {
    clearTimeout(room.retry);
    clearInterval(room.ping);
    room.open = false;
    try { room.socket?.close(1000, 'done'); } catch { /* Already closed. */ }
    room.socket = undefined;
    rooms.delete(room.connection.shareId);
  }

  function connect(room: Room): void {
    if (stopped || rooms.get(room.connection.shareId) !== room) return;
    const { relay, shareId, memberId, auth, hostToken, memberToken } = room.connection;
    const url = `${relay.replace(/^http/, 'ws')}/v2/share/socket/${shareId}`;
    let socket: WebSocket;
    // The proof and role token go in the protocol header, not the URL, so they stay out of request logs.
    const protocols = [
      'goaal-v1',
      `goaal-auth.${auth}`,
      `goaal-member.${memberId}`,
      ...(hostToken ? [`goaal-host.${hostToken}`] : []),
      ...(memberToken ? [`goaal-member-token.${memberToken}`] : []),
    ];
    try { socket = new Socket(url, protocols); }
    catch (error) { onError(errorMessage(error)); return reconnect(room); }
    room.socket = socket;
    socket.addEventListener('open', () => {
      room.open = true;
      room.attempts = 0;
      room.ping = setInterval(() => { try { socket.send('ping'); } catch { /* Closing. */ } }, pingMs);
      room.ping.unref?.();
      // Catch up on anything saved while this socket was closed.
      void request({ full: [shareId] });
    });
    socket.addEventListener('message', event => {
      if (event.data === 'pong') return;
      let message: { type?: string } = {};
      try { message = JSON.parse(String(event.data)) as { type?: string }; } catch { return; }
      if (message.type === 'version') void request({ full: [shareId] });
      // Removed, stopped or left: one sync shows why and ends the share here.
      if (message.type === 'ended' && (message as { reason?: string }).reason !== 'replaced') void request({ full: [shareId] });
    });
    socket.addEventListener('close', event => {
      if (room.socket !== socket) return;
      room.open = false;
      room.socket = undefined;
      clearInterval(room.ping);
      if (stopped || rooms.get(shareId) !== room) return;
      if (ENDED_CODES.has(event.code)) void request({ full: [shareId] });
      reconnect(room);
    });
    // An error is always followed by close, which reconnects.
    socket.addEventListener('error', () => {});
  }

  // Exponential backoff with jitter: 1 s, 2 s, 4 s … up to maxBackoffMs, each 50–100%.
  function reconnect(room: Room): void {
    const delay = Math.min(maxBackoffMs, 1000 * 2 ** room.attempts) * (0.5 + Math.random() / 2);
    room.attempts++;
    clearTimeout(room.retry);
    room.retry = setTimeout(() => connect(room), delay);
    room.retry.unref?.();
  }

  async function tick(): Promise<void> {
    if (ticking || stopped) return;
    ticking = true;
    try {
      const connections = await shares.connections();
      const ids = new Set(connections.map(item => item.shareId));
      for (const room of [...rooms.values()]) if (!ids.has(room.connection.shareId)) closeRoom(room);
      const full: string[] = [];
      const ifChanged: string[] = [];
      const now = Date.now();
      for (const connection of connections) {
        if (!(await supportsSockets(connection.relay))) { full.push(connection.shareId); continue; }
        let room = rooms.get(connection.shareId);
        if (!room) {
          room = { connection, open: false, attempts: 0, lastCheck: now };
          rooms.set(connection.shareId, room);
          connect(room);
        } else {
          room.connection = connection;
        }
        ifChanged.push(connection.shareId);
        if (!room.open && now - room.lastCheck >= fallbackMs) { room.lastCheck = now; full.push(connection.shareId); }
        if (room.open) room.lastCheck = now;
      }
      if (full.length || ifChanged.length) await request({ full, ifChanged });
    } catch (error) {
      onError(errorMessage(error));
    } finally { ticking = false; }
  }

  const timer = setInterval(() => { void tick(); }, pollMs);
  void tick();

  return {
    // Call when the workspace changed here; pushes shared goals that changed.
    localChange(): Promise<void> {
      return request({ ifChanged: [...rooms.keys()] });
    },
    // Share IDs with an open room socket.
    openSockets(): string[] {
      return [...rooms.values()].filter(room => room.open).map(room => room.connection.shareId);
    },
    tick,
    // Waits for the sync that is running, if any.
    idle(): Promise<void> {
      return running ?? Promise.resolve();
    },
    async stop(): Promise<void> {
      stopped = true;
      clearInterval(timer);
      for (const room of [...rooms.values()]) closeRoom(room);
      await running;
    },
  };
}
