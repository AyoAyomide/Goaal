// Shapes of Goaal's data, shared by the web app, the local server, the MCP server and
// the CLI. Type-only: nothing here exists at runtime.

export type AttachmentKind = 'image' | 'markdown' | 'script' | 'video' | 'audio' | 'pdf' | 'file';
export type AttachmentEncoding = 'utf8' | 'base64';

export interface AttachmentFormat {
  kind: AttachmentKind;
  mime: string;
  language: string | null;
  encoding: AttachmentEncoding;
}

// A file on a task. Small text files (up to 256 KB) carry `content` inline; binary files and larger
// text files carry `sha256` instead and are stored apart: see models/workspace-files.ts.
export interface Attachment extends AttachmentFormat {
  id: string;
  name: string;
  content?: string;
  sha256?: string;
  size: number;
  createdAt: string;
  addedBy?: string;
}

// Someone who worked on a task. `id` is the person or agent, so a merge finds the same one.
export interface TaskWorker {
  id: string;
  firstAt: string;
  lastAt: string;
  // When they finished it. Gone while they work on it again.
  doneAt?: string;
}

// Something agents must follow; see task-rules.ts.
export interface TaskRule {
  id: string;
  text: string;
  // Who added it, as task-people.ts writes it. person:user is the user of this computer.
  by: string;
  // Kept on this computer only. The text that the user here agreed to.
  agreed?: string;
  // The same for the people of a workspace, by their ID: only in the database, see models/person-view.ts.
  agreedBy?: Record<string, string>;
  // Kept on this computer only. It says it is from here, but came from a file or another member.
  unconfirmed?: boolean;
}

// What an agent said about a rule when it finished: its proof, or why it did not follow it.
export interface RuleAnswer {
  ruleId: string;
  text: string;
  followed: boolean;
  note: string;
}

// Marks a playbook copy attached to a task as a child subtree.
export interface PlaybookCopy {
  // The library playbook tabId it was copied from.
  sourceId: string;
  // Deterministic content fingerprint of the playbook when copied or last updated.
  version: string;
}

// One goal or task. The goal is the root of its tab's tree.
export interface GoalNode {
  id: string;
  title: string;
  completed?: boolean;
  // true: it was done before it got its first subtask, so its own work counts as one finished part.
  // false: it was open when a done task moved under it, so it is open again without that task. See task-state.ts.
  ownWorkDone?: boolean;
  collapsed?: boolean;
  children?: GoalNode[];
  notes?: string;
  deadline?: string | null;
  attachments?: Attachment[];
  // Who should do it, and who did; see task-people.ts for how a person or agent is written.
  assignee?: string;
  workers?: TaskWorker[];
  // Also count for everything under it.
  rules?: TaskRule[];
  // Set on a goal root: this goal is a reusable playbook in the library, hidden from goal tabs and lists.
  playbook?: boolean;
  // Set on a marked child subtree of a task: a fixed copy of an attached playbook.
  playbookCopy?: PlaybookCopy;
  // Set on a step inside an attached playbook copy: source step node ID in the library playbook.
  playbookStep?: string;
  // Used only while the goal's review step is on; see task-state.ts.
  review?: 'waiting' | 'sent-back';
  // Set on a goal root: finished tasks can wait in Review for the user's approval.
  reviewStep?: boolean;
  // The ID people and agents use, such as gl_kfm40. Worked out from the two below; see short-ids.ts.
  shortId?: string;
  // Goal root only: its letters.
  code?: string;
  // Goal root only: the highest task number given out, so that a deleted task's is not used again.
  lastNumber?: number;
  // Every other task: its number in the goal.
  number?: number;
  // IDs it had before. They still find it.
  formerIds?: { id: string }[];
  // Written by Goaal 1.4.0 only.
  localId?: string;
  // Set on a goal root once shared, even if the owner later stops sharing.
  sharedIds?: boolean;
}

export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

// See folders.ts.
export interface Folder {
  id: string;
  name: string;
}

export interface Tab {
  id: string;
  tree: GoalNode;
  folderId?: string;
  viewport?: Viewport;
}

export interface Workspace {
  tabs: Tab[];
  folders?: Folder[];
  activeTabId?: string;
}

export interface GoalVersion {
  id: string;
  title: string;
  savedAt: string;
  tasks: number;
}

export interface GoalPreview {
  version: string;
  revision: number;
  tree: GoalNode;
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
  // How many posts answer this one, also those that were not sent.
  replies?: number;
  // Set when another member of a shared goal wrote it.
  member?: ChatMember;
  // For your own messages: the ID that the page gave it, so that it knows that the message arrived.
  sentAs?: string;
}

// A member of a shared goal, by the name they chose. Null: they set none.
export interface ChatMember {
  id: string;
  name: string | null;
  kind?: 'person' | 'agent';
  providerHandle?: string;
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
  // Shared goals: who started the chat, whether agents here wait for the user's OK, and whether
  // older messages were too big to send.
  startedBy?: ChatMember;
  needsUserOk?: boolean;
  trimmed?: boolean;
  // The task is gone; its chat is kept.
  taskDeleted?: boolean;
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

// An AI agent that used these goals, as GET /api/seen-agents returns it. `connected`: with a key, or on this computer.
export interface SeenAgent {
  provider: string;
  name: string;
  group: 'chat' | 'code' | 'bots';
  connected: boolean;
}

// The work on one task, as GET /api/work returns it. `active`: its agent still renews its claim.
export interface TaskWorkState {
  taskId: string;
  status: ChatHistoryThread['status'];
  agent: string | null;
  active: boolean;
  // Set once it is finished: how its agent answered the rules.
  rules?: RuleAnswer[];
}

// The chats of one goal, newest first. `revision` changes whenever any of them does.
export interface ChatHistory {
  revision: number;
  threads: ChatHistoryThread[];
  // The newest messages, for the list. The others are an open thread, chat requests, and posts that
  // these ones answer.
  // Older servers send every message, and none of these.
  found?: string[];
  // There are older messages.
  more?: boolean;
  onCall?: ChatOnCall[];
  // After this, an agent on call that says nothing turns stale, or its time ends.
  lookAgainMs?: number | null;
  // People can write here, and how many characters at most. Older servers do not send it.
  maxMessageLength?: number;
}
