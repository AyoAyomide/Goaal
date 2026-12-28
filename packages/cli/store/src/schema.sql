
  CREATE TABLE workspace (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL,
    order_changed INTEGER NOT NULL,
    files_moved INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  INSERT INTO workspace (id, revision, order_changed) VALUES (1, 0, 0);

  CREATE TABLE goals (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    changed INTEGER NOT NULL,
    created INTEGER NOT NULL,
    saved_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE deleted_goals (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE tasks (
    goal_id TEXT NOT NULL REFERENCES goals (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    parent_id TEXT,
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    completed INTEGER,
    collapsed INTEGER,
    notes TEXT,
    deadline TEXT,
    assignee TEXT,
    review TEXT,
    short_id TEXT,
    code TEXT,
    number INTEGER,
    workers TEXT,
    fields TEXT NOT NULL,
    extra TEXT,
    PRIMARY KEY (goal_id, id),
    FOREIGN KEY (goal_id, parent_id) REFERENCES tasks (goal_id, id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT;
  CREATE INDEX tasks_parent ON tasks (goal_id, parent_id, position);
  CREATE INDEX tasks_short_id ON tasks (short_id) WHERE short_id IS NOT NULL;
  CREATE INDEX tasks_assignee ON tasks (assignee) WHERE assignee IS NOT NULL;

  CREATE TABLE attachments (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    sha256 TEXT,
    content TEXT,
    details TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id, position),
    FOREIGN KEY (goal_id, task_id) REFERENCES tasks (goal_id, id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX attachments_sha256 ON attachments (sha256) WHERE sha256 IS NOT NULL;

  CREATE TABLE work (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    status_at TEXT,
    request TEXT NOT NULL,
    context TEXT NOT NULL,
    checkpoint TEXT NOT NULL,
    agents TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id)
  ) STRICT;
  CREATE INDEX work_task ON work (task_id);

  CREATE TABLE claims (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id),
    FOREIGN KEY (goal_id, task_id) REFERENCES work (goal_id, task_id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE messages (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    author_kind TEXT NOT NULL,
    author_id TEXT NOT NULL,
    type TEXT NOT NULL,
    created_at TEXT NOT NULL,
    reply_to TEXT,
    body TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id, sequence),
    UNIQUE (goal_id, id),
    UNIQUE (goal_id, task_id, author_kind, author_id, request_id)
  ) STRICT;
  CREATE INDEX messages_reply ON messages (goal_id, reply_to) WHERE reply_to IS NOT NULL;

  CREATE TABLE goal_chats (
    goal_id TEXT PRIMARY KEY,
    saves INTEGER NOT NULL,
    work_changes INTEGER NOT NULL,
    message_changes INTEGER NOT NULL,
    team TEXT,
    shared TEXT
  ) STRICT;

  CREATE TABLE versions (
    number INTEGER PRIMARY KEY,
    goal_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    saved_at TEXT NOT NULL,
    tasks INTEGER NOT NULL,
    images TEXT NOT NULL,
    goal BLOB NOT NULL,
    UNIQUE (goal_id, id)
  ) STRICT;
