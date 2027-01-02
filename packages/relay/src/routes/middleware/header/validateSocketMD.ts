import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { ID, SUBPROTOCOL } from '../../../constants/index.ts';

// The proof, member ID and optional host/member token travel in Sec-WebSocket-Protocol, not the URL, so they stay out
// of request logs: [ "goaal-v1", "goaal-auth.<proof>", "goaal-member.<memberId>", "goaal-host.<token>" | "goaal-member-token.<token>" ].
export default (c: RouteContext) => {
  if (c.request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return Echo.Error(426, 'WebSocket upgrade required');
  const protocols = (c.request.headers.get('sec-websocket-protocol') ?? '').split(',').map(item => item.trim());
  if (!protocols.includes(SUBPROTOCOL) || !ID.test(c.params.shareId)) return Echo.Error(400, 'invalid socket request');
  c.locals.shareId = c.params.shareId;
  c.locals.proof = protocols.find(item => item.startsWith('goaal-auth.'))?.slice('goaal-auth.'.length) ?? '';
  c.locals.memberId = protocols.find(item => item.startsWith('goaal-member.'))?.slice('goaal-member.'.length) ?? '';
  c.locals.hostToken = protocols.find(item => item.startsWith('goaal-host.'))?.slice('goaal-host.'.length) ?? null;
  c.locals.memberToken = protocols.find(item => item.startsWith('goaal-member-token.'))?.slice('goaal-member-token.'.length) ?? null;
};
