// The local API, used by the web app on this computer and by goaal.app once it is paired:
//
//   GET  info                    { app, version, apiVersion, paired }
//   GET  settings                { open, hostedUrl, name? }
//   PUT  settings                { open }
//   GET  workspace               ?since -> { revision, workspace }, or what changed after revision `since`:
//                                  { revision, since, order: [goal IDs], changed: [goals] }
//   PUT  workspace               { revision, workspace, changes? } or { revision, restore: { goalId, version } }
//                                  -> the saved workspace (409: someone saved first, with what is saved)
//   GET  goal-history            ?goalId&version? -> the versions of a goal, or one of them
//   GET  chats                   ?goalId&limit&post&search -> the agent chats of a goal: all messages, or
//                                  the newest `limit`, with `post` and its replies, or those with all
//                                  the words of `search`
//   POST chats                   { goalId, sendBack } -> { reopened }: a task went back from Review
//   GET  work                    ?goalId -> { work }: who works on the goal's tasks now
//   POST attachments             image bytes -> { sha256, size }
//   GET  attachments/:sha256     the image
//   GET  shares                  the shared goals of this computer
//   POST shares                  { action, ... }: see shareActions in routes.ts
//
// Installed copies and goaal.app update at different times. Keep these addresses and answers
// working, and raise API_VERSION (constants/index.ts) when goaal.app must know about a change.
//
// Served by local/app-server.ts itself: events (a stream), pair, and the web app's files.
export const ROUTE_PREFIX = '/api';

export const routePath = {
  info: '/info',
  settings: '/settings',
  workspace: '/workspace',
  goalHistory: '/goal-history',
  chats: '/chats',
  work: '/work',
  attachments: '/attachments',
  attachment: '/attachments/:sha256',
  shares: '/shares',
};
