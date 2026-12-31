// The /v2 protocol:
//
//   GET  status                 { status: "ok", sockets: true }
//   GET  s/:shareId             a plain page for people who open an old share link
//   POST share/create           { shareId, memberId, payload, verifier } -> { shareId, hostToken, version }
//   POST share/read             { shareId, memberId, knownVersion, name?, follow? } -> { version, payload | null, follows }
//                                 name: the member's encrypted display name ({ iv, data });
//                                 missing keeps the stored one, null removes it
//                                 follow: a code of the Goaal server (SERVER or SERVER_URL), which gets it back when
//                                 others change the share. Say it again within LOOKING_MINUTES; null ends it.
//                                 follows: whether this relay will do so
//   POST share/update           { shareId, memberId, baseVersion, payload } -> { version } (409: someone saved first)
//   POST share/members  (host)  { shareId } -> { joined, online, list: [{ memberId, joinedAt, online, name? }] }
//   POST share/remove   (host)  { shareId, memberId } -> { removed }
//   POST share/stop     (host)  { shareId } -> { stopped }
//   POST share/leave            { shareId, memberId } -> { left }
//   GET  share/socket/:shareId  WebSocket, server to client only:
//                                 { type: "version", version }      someone saved; read it over HTTP
//                                 { type: "members", joined, online }
//                                 { type: "ended", reason }         removed | stopped | left | replaced, then close
//                               The client may send "ping"; the room answers "pong".
//
// Every share call except create needs the room proof in `Authorization: Goaal <proof>`
// (for the socket: the Sec-WebSocket-Protocol entry `goaal-auth.<proof>`). Host calls
// also need `x-host-token`.
export const ROUTE_PREFIX = '/v2';

export const routePath = {
  status: '/status',
  shareLink: '/s/:shareId',
  shareCreate: '/share/create',
  shareRead: '/share/read',
  shareUpdate: '/share/update',
  shareMembers: '/share/members',
  shareRemove: '/share/remove',
  shareStop: '/share/stop',
  shareLeave: '/share/leave',
  shareSocket: '/share/socket/:shareId',
};
