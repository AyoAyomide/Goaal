// Shapes of Goaal's data, shared by the web app, the local server, the MCP server and
// the CLI. Type-only: nothing here exists at runtime.

export type AttachmentKind = 'image' | 'markdown' | 'script';
export type AttachmentEncoding = 'utf8' | 'base64';

export interface AttachmentFormat {
  kind: AttachmentKind;
  mime: string;
  language: string | null;
  encoding: AttachmentEncoding;
}

// A file on a task. Text files and images being sent around carry `content`; images
// saved on disk carry `sha256` instead and live in attachments/<sha256>.
export interface Attachment extends AttachmentFormat {
  id: string;
  name: string;
  content?: string;
  sha256?: string;
  size: number;
  createdAt: string;
}

// One goal or task. The goal is the root of its tab's tree.
export interface GoalNode {
  id: string;
  title: string;
  completed?: boolean;
  collapsed?: boolean;
  children?: GoalNode[];
  notes?: string;
  deadline?: string | null;
  attachments?: Attachment[];
  // Short ID such as id_12, unique across the workspace.
  shortId?: string;
}

export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

export interface Tab {
  id: string;
  tree: GoalNode;
  viewport?: Viewport;
}

export interface Workspace {
  tabs: Tab[];
  activeTabId?: string;
}

// One message of a task chat, as GET /api/chats returns it.
export interface ChatHistoryMessage {
  id: string;
  author: { kind: 'user' | 'agent' | 'tool'; id: string };
  type: 'request' | 'progress' | 'decision' | 'question' | 'answer' | 'handoff' | 'completion' | 'error';
  createdAt: string;
  // An earlier message in the same chat that this one answers.
  replyTo: string | null;
  body: string;
}

export interface ChatHistoryThread {
  id: string;
  taskId: string;
  title: string;
  status: 'ready' | 'in_progress' | 'blocked' | 'paused' | 'done' | 'cancelled';
  updatedAt: string;
  messages: ChatHistoryMessage[];
  // Skills the task needs, and those no agent in the chat has yet. Older servers send neither.
  needs?: string[];
  missingSkills?: string[];
  // The agents of this chat, with the skills they stated. Matched to posts by `author.id`.
  agents?: ChatAgentProfile[];
}

export interface ChatAgentProfile {
  id: string;
  provider: string;
  name: string;
  skills: string[];
  tags: string[];
}

// An agent that watches the goal and picks up hand-offs while the user is away.
export interface ChatOnCall {
  agentId: string;
  provider: string;
  name: string;
  skills: string[];
  intervalMinutes: number;
  wakeMethod: string | null;
  startedAt: string;
  lastCheckAt: string | null;
  endsAt: string;
  // True when it missed its checks.
  stale: boolean;
}

// The chats of one goal, newest first. `revision` changes whenever any of them does.
export interface ChatHistory {
  revision: number;
  threads: ChatHistoryThread[];
  // Older servers leave it out.
  onCall?: ChatOnCall[];
}
