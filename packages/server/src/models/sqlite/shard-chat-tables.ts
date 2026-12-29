// The chats and work of one workspace in a shard. The rules and the SQL are in chat-tables.ts.
import { createChatTables } from './chat-tables.ts';
import type { ChatTables } from './chat-tables.ts';
import type { SqlDatabase } from './database.ts';
import type { Room } from './size-tables.ts';

// Cloudflare stores at most 2 MB in one row.
const MAX_ROW_BYTES = 1.5 * 1024 * 1024;

// `check` throws when this shard does not hold the workspace, or when it is being moved.
export const createShardChatTables = (database: SqlDatabase, workspaceId: string, check: () => void, room: Room): ChatTables => createChatTables(database, {
  within: { workspace_id: workspaceId },
  goals: 'SELECT id FROM goals WHERE workspace_id = ? AND deleted_at IS NULL',
  toSaved: iso => Date.parse(iso),
  toIso: saved => new Date(saved).toISOString(),
  order: 'messages.created_at',
  maxRowBytes: MAX_ROW_BYTES,
  check,
  room,
});
