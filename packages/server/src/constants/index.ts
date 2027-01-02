// Fixed values of the /api protocol: the largest body each kind of request may have.
export const MAX_SHARE_BODY = 16 * 1024;
// A chat message. How long it can be is GOAAL_MAX_MESSAGE_LENGTH; in JSON, one character can take six bytes.
export const MAX_POST_BODY = 128 * 1024;

// Bump when the API changes in a way the web app must know about. The web app asks users to
// update goaal when their computer's version is older than it needs.
// 2: share codes ({ action: 'join', code }), member lists and removal in /api/shares.
// 3 (Goaal 1.5): gl_ task IDs. An older Goaal would number every task again when the hosted app saves.
export const API_VERSION = 3;

// Bump when the goaal command needs something new from the server (tools/commands.ts, tools/mcp.ts).
// 2: export_goal.
export const COMMANDS_VERSION = 2;
