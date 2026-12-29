// Runs any of Goaal's tools by name: for agents (mcp.ts) and for the goaal command (commands.ts).
import type { ChatRepository } from '../models/chat-repository.ts';
import { isShortId, movedIdNotes } from '../shared/short-ids.ts';
import { ATTACHMENT_TOOLS, callAttachmentTool } from './attachment-tools.ts';
import type { AttachmentToolOptions, FileRepository } from './attachment-tools.ts';
import { callChatTool, callGoalToolWithChats, CHAT_TOOLS } from './chat-tools.ts';
import { GOAL_TOOLS } from './goal-tools.ts';
import { callWorkTool, isWorkToolName, WORK_TOOLS } from './work-tools.ts';

export const TOOLS = { ...GOAL_TOOLS, ...WORK_TOOLS, ...CHAT_TOOLS, ...ATTACHMENT_TOOLS };
export interface ToolEnv extends AttachmentToolOptions { repository: FileRepository; chats: ChatRepository }

export async function runTool(env: ToolEnv, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { repository, chats, maxFileBytes, createUpload, fileFetch } = env;
  if (isWorkToolName(name)) return callWorkTool(chats, name, args);
  if (Object.hasOwn(CHAT_TOOLS, name)) return callChatTool(chats, name, args);
  if (Object.hasOwn(ATTACHMENT_TOOLS, name)) return callAttachmentTool(repository, name, args, { maxFileBytes, createUpload, fileFetch });
  return await callGoalToolWithChats(chats, name, args) as Record<string, unknown>;
}

// Says so when an ID from an old note or message has changed. Ask before the call: it may delete the task.
export async function movedNotes({ repository }: ToolEnv, values: unknown[]): Promise<string[]> {
  const ids = values.filter(isShortId);
  return ids.length ? movedIdNotes((await repository.read()).workspace ?? { tabs: [] }, ids) : [];
}
