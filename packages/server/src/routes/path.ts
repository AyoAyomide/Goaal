// The API of the web app. On this computer, only its own page may use it:
//
//   GET  info                    { app, version, apiVersion }
//   GET  workspace               ?since -> { revision, workspace }, or what changed after revision `since`:
//                                  { revision, since, order: [goal IDs], changed: [goals] }
//   PUT  workspace               { revision, workspace, changes? } or { revision, restore: { goalId, version } }
//                                  -> the saved workspace (409: someone saved first, with what is saved)
//   GET  goal-history            ?goalId&version? -> the versions of a goal, or one of them
//   GET  chats                   ?goalId&limit&post&search -> the agent chats of a goal: all messages, or
//                                  the newest `limit`, with `post` and its replies, or those with all
//                                  the words of `search`
//   POST chats                   { goalId, post: { id, body, replyTo? } } -> { messageId }: what a person wrote, to the
//                                  whole goal or under a post. The same `id` again is saved once
//                                { goalId, sendBack } -> { reopened }: a task went back from Review
//   GET  work                    ?goalId -> { work, lookAgainMs }: who works on the goal's tasks now
//   GET  seen-agents             { agents }: the AI agents that used these goals, with the group of each
//   POST attachments             image bytes -> { sha256, size }
//   GET  attachments/:sha256     the image
//   GET  shares                  the shared goals
//   POST shares                  { action, ... }: see shareActions in shareRoutes.ts
//   GET  news                    a WebSocket that says when something changed: see models/news.ts
//   POST news/ticket             { ticket }: with sign-in, what a page opens that WebSocket with. It works once
//   POST shares/changed          { goals: [codes], members: [codes] }, from the relay
//
// goaal.app and the server for goals online update at different times. Keep these addresses and answers
// working, and raise API_VERSION (constants/index.ts) when goaal.app must know about a change.
//
// Served by access/this-computer.ts itself: events (a stream). The web app's files come from node/web-app.ts.
export const ROUTE_PREFIX = '/api';
// With sign-in: MCP for AI agents, with the access that a person made for them.
export const MCP_PATH = '/mcp';
// With sign-in: the goaal command, with the same access.
export const CALL_PATH = `${ROUTE_PREFIX}/call`;
// Whether a page asks for a socket.
export const isSocket = (request: Request): boolean => request.headers.get('upgrade')?.toLowerCase() === 'websocket';
export const isForAgents = (path: string): boolean => path === MCP_PATH || path === CALL_PATH;

export const routePath = {
  info: '/info',
  workspace: '/workspace',
  goalHistory: '/goal-history',
  chats: '/chats',
  work: '/work',
  seenAgents: '/seen-agents',
  attachments: '/attachments',
  attachment: '/attachments/:sha256',
  attachmentUpload: '/attachments/upload/:token',
  shares: '/shares',
  news: '/news',
  newsTicket: '/news/ticket',
  sharesChanged: '/shares/changed',
  popularPlaybooks: '/playbooks/popular',
};
