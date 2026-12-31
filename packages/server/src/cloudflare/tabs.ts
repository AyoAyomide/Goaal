// The sockets of open pages on Cloudflare. They stay open while the shard sleeps (the Hibernation API), so a tab where
// nothing happens costs nothing.
import Echo from '../helpers/@response.ts';
import { NEWS_PROTOCOL } from '../models/news.ts';
import type { Tab, TabInfo, Tabs } from '../models/news.ts';

export const tabOf = (socket: WebSocket): Tab => ({
  get info() { return socket.deserializeAttachment() as TabInfo; },
  save: info => socket.serializeAttachment(info),
  send(text) { try { socket.send(text); } catch { /* It is closing. */ } },
  close(code, reason) { try { socket.close(code, reason); } catch { /* It is closed. */ } },
});

export function createTabs(ctx: DurableObjectState): Tabs {
  ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  return {
    of: workspaceId => ctx.getWebSockets(workspaceId).filter(socket => socket.readyState === WebSocket.READY_STATE_OPEN).map(tabOf),
    accept(info, hello, opened) {
      const [client, socket] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
      try { ctx.acceptWebSocket(socket, [info.workspaceId]); }
      catch { return Echo.Error(503, 'Too many open tabs.'); }
      const tab = tabOf(socket);
      tab.save(info);
      tab.send(hello);
      opened();
      return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': NEWS_PROTOCOL } });
    },
  };
}
