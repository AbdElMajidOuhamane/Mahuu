function dirname(p) {
  const idx = p.lastIndexOf("/");
  if (idx <= 0) return ".";
  return p.slice(0, idx);
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  cwd TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  title TEXT,
  head_node_id TEXT
);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  parent_id TEXT,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_calls_json TEXT,
  tool_call_id TEXT,
  tool_name TEXT,
  tokens_est INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nodes_session ON nodes(session_id, created_at);

CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  turn_id TEXT,
  path TEXT NOT NULL,
  existed INTEGER NOT NULL,
  prev_content TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_snapshots_session ON snapshots(session_id, id);

CREATE TABLE IF NOT EXISTS topics (
  name TEXT PRIMARY KEY,
  subject TEXT NOT NULL DEFAULT 'general',
  instructions TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic TEXT NOT NULL DEFAULT 'global',
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  UNIQUE(topic, key)
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'todo',
  priority TEXT NOT NULL DEFAULT 'normal',
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_topic ON tasks(topic, status, id);
`;

export function createStore(dbPath) {
  if (dbPath !== ":memory:") {
    const dir = dirname(dbPath);
    if (dir && dir !== ".") {
      fs.mkdir(dir, true);
    }
  }

  const db = Database.open(dbPath);
  db.execNoArgs(SCHEMA_SQL);

  return {
    db,

    createSession({ cwd, provider, model, title = "" }) {
      const id = crypto.randomUUID();
      const now = Date.now();
      db.exec(
        "INSERT INTO sessions (id, created_at, updated_at, cwd, provider, model, title, head_node_id) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
        [id, now, now, cwd, provider, model, title]
      );
      return this.getSession(id);
    },

    getSession(id) {
      return db.row("SELECT * FROM sessions WHERE id = ?", [id]);
    },

    getLatestSession(cwd = null) {
      if (cwd) {
        return db.row(
          "SELECT * FROM sessions WHERE cwd = ? ORDER BY updated_at DESC LIMIT 1",
          [cwd]
        );
      }
      return db.row("SELECT * FROM sessions ORDER BY updated_at DESC LIMIT 1");
    },

    listSessions(limit = 20) {
      return db.rows(
        "SELECT * FROM sessions ORDER BY updated_at DESC LIMIT ?",
        [limit]
      );
    },

    updateSessionMeta(sessionId, { model, provider, title }) {
      const s = this.getSession(sessionId);
      if (!s) return;
      db.exec(
        "UPDATE sessions SET provider = ?, model = ?, title = ?, updated_at = ? WHERE id = ?",
        [
          provider ?? s.provider,
          model ?? s.model,
          title ?? s.title,
          Date.now(),
          sessionId,
        ]
      );
    },

    appendNode(sessionId, node) {
      const s = this.getSession(sessionId);
      if (!s) throw new Error(`Session not found: ${sessionId}`);
      const id = node.id || crypto.randomUUID().slice(0, 12);
      const parentId = node.parent_id !== undefined ? node.parent_id : s.head_node_id;
      const now = Date.now();
      const toolCallsJson = node.tool_calls ? JSON.stringify(node.tool_calls) : null;
      const content = String(node.content ?? "");
      const tokensEst = node.tokens_est ?? Math.ceil(content.length / 3.8);

      db.transaction(() => {
        db.exec(
          "INSERT INTO nodes (id, session_id, parent_id, role, content, tool_calls_json, tool_call_id, tool_name, tokens_est, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [
            id,
            sessionId,
            parentId,
            node.role,
            content,
            toolCallsJson,
            node.tool_call_id ?? null,
            node.tool_name ?? null,
            tokensEst,
            now,
          ]
        );
        db.exec(
          "UPDATE sessions SET head_node_id = ?, updated_at = ? WHERE id = ?",
          [id, now, sessionId]
        );
      });

      return this.getNode(id);
    },

    getNode(nodeId) {
      return db.row("SELECT * FROM nodes WHERE id = ?", [nodeId]);
    },

    getPathToHead(sessionId) {
      const s = this.getSession(sessionId);
      if (!s || !s.head_node_id) return [];

      const rows = db.rows("SELECT * FROM nodes WHERE session_id = ?", [sessionId]);
      const byId = new Map();
      for (const r of rows) byId.set(r.id, r);

      const chain = [];
      let cur = byId.get(s.head_node_id);
      const seen = new Set();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        chain.push(this._rowToMessage(cur));
        cur = cur.parent_id ? byId.get(cur.parent_id) : null;
      }
      chain.reverse();
      return chain;
    },

    _rowToMessage(row) {
      const msg = {
        id: row.id,
        role: row.role,
        content: row.content,
        tokens_est: row.tokens_est,
      };
      if (row.tool_calls_json) {
        try {
          msg.tool_calls = JSON.parse(row.tool_calls_json);
        } catch (_) {}
      }
      if (row.tool_call_id) msg.tool_call_id = row.tool_call_id;
      if (row.tool_name) msg.name = row.tool_name;
      return msg;
    },

    branchTo(sessionId, nodeId) {
      const node = db.row(
        "SELECT * FROM nodes WHERE id = ? AND session_id = ?",
        [nodeId, sessionId]
      );
      if (!node) return null;
      db.exec(
        "UPDATE sessions SET head_node_id = ?, updated_at = ? WHERE id = ?",
        [nodeId, Date.now(), sessionId]
      );
      return node;
    },

    getTree(sessionId) {
      return db.rows(
        "SELECT id, parent_id, role, substr(content, 1, 80) AS preview, tool_name, tokens_est, created_at FROM nodes WHERE session_id = ? ORDER BY created_at ASC",
        [sessionId]
      );
    },

    saveSnapshot(sessionId, { turnId = null, path, existed, prevContent = null }) {
      db.exec(
        "INSERT INTO snapshots (session_id, turn_id, path, existed, prev_content, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [sessionId, turnId, path, existed ? 1 : 0, prevContent, Date.now()]
      );
      return db.lastInsertRowId();
    },

    popLastSnapshot(sessionId) {
      const snap = db.row(
        "SELECT * FROM snapshots WHERE session_id = ? ORDER BY id DESC LIMIT 1",
        [sessionId]
      );
      if (!snap) return null;

      if (snap.existed) {
        const dir = dirname(snap.path);
        if (dir && dir !== ".") fs.mkdir(dir, true);
        fs.writeFile(snap.path, snap.prev_content ?? "");
      } else if (fs.exists(snap.path)) {
        fs.rm(snap.path);
      }

      db.exec("DELETE FROM snapshots WHERE id = ?", [snap.id]);
      return { path: snap.path, restored: Boolean(snap.existed) };
    },

    listSnapshots(sessionId) {
      return db.rows(
        "SELECT id, path, existed, created_at FROM snapshots WHERE session_id = ? ORDER BY id DESC LIMIT 30",
        [sessionId]
      );
    },

    // ── Cowork: Topics ──────────────────────────────────────────────────────
    ensureTopic(name = "default", subject = "general", instructions = "") {
      const clean = String(name || "default").trim() || "default";
      const existing = db.row("SELECT * FROM topics WHERE name = ?", [clean]);
      if (existing) return existing;
      const now = Date.now();
      db.exec(
        "INSERT INTO topics (name, subject, instructions, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        [clean, subject || "general", instructions || "", now, now]
      );
      return db.row("SELECT * FROM topics WHERE name = ?", [clean]);
    },

    getTopic(name) {
      return db.row("SELECT * FROM topics WHERE name = ?", [name]);
    },

    listTopics() {
      return db.rows("SELECT * FROM topics ORDER BY updated_at DESC", []);
    },

    updateTopic(name, { subject, instructions } = {}) {
      const t = this.ensureTopic(name);
      db.exec(
        "UPDATE topics SET subject = ?, instructions = ?, updated_at = ? WHERE name = ?",
        [subject ?? t.subject, instructions ?? t.instructions, Date.now(), t.name]
      );
      return this.getTopic(t.name);
    },

    // ── Cowork: Cross-Session Memory ────────────────────────────────────────
    saveMemory({ topic = "default", key, value, tags = "" }) {
      const k = String(key || "").trim();
      const v = String(value ?? "").trim();
      const t = String(topic || "default").trim() || "default";
      if (!k) throw new Error("Memory key is required");
      db.exec(
        `INSERT INTO memories (topic, key, value, tags, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(topic, key) DO UPDATE SET value = excluded.value, tags = excluded.tags, updated_at = excluded.updated_at`,
        [t, k, v, String(tags || ""), Date.now()]
      );
      return db.row("SELECT * FROM memories WHERE topic = ? AND key = ?", [t, k]);
    },

    listMemories({ topic = null, limit = 25 } = {}) {
      if (topic) {
        return db.rows(
          "SELECT * FROM memories WHERE topic = ? OR topic = 'global' ORDER BY updated_at DESC LIMIT ?",
          [topic, limit]
        );
      }
      return db.rows("SELECT * FROM memories ORDER BY updated_at DESC LIMIT ?", [limit]);
    },

    searchMemories(query, { topic = null, limit = 15 } = {}) {
      const like = `%${String(query || "").trim()}%`;
      if (topic) {
        return db.rows(
          `SELECT * FROM memories
           WHERE (topic = ? OR topic = 'global')
             AND (key LIKE ? OR value LIKE ? OR tags LIKE ?)
           ORDER BY updated_at DESC LIMIT ?`,
          [topic, like, like, like, limit]
        );
      }
      return db.rows(
        `SELECT * FROM memories
         WHERE key LIKE ? OR value LIKE ? OR tags LIKE ?
         ORDER BY updated_at DESC LIMIT ?`,
        [like, like, like, limit]
      );
    },

    deleteMemory(idOrKey, topic = null) {
      if (/^\d+$/.test(String(idOrKey))) {
        db.exec("DELETE FROM memories WHERE id = ?", [Number(idOrKey)]);
      } else if (topic) {
        db.exec("DELETE FROM memories WHERE key = ? AND (topic = ? OR topic = 'global')", [
          String(idOrKey),
          topic,
        ]);
      } else {
        db.exec("DELETE FROM memories WHERE key = ?", [String(idOrKey)]);
      }
      return db.changes();
    },

    // ── Cowork: Task Checklist ──────────────────────────────────────────────
    addTask({ topic = "default", title, priority = "normal", notes = "" }) {
      const t = String(title || "").trim();
      if (!t) throw new Error("Task title is required");
      const now = Date.now();
      db.exec(
        "INSERT INTO tasks (topic, title, status, priority, notes, created_at, updated_at) VALUES (?, ?, 'todo', ?, ?, ?, ?)",
        [topic || "default", t, priority || "normal", notes || "", now, now]
      );
      const id = db.lastInsertRowId();
      return db.row("SELECT * FROM tasks WHERE id = ?", [id]);
    },

    updateTask(id, { status, title, priority, notes } = {}) {
      const existing = db.row("SELECT * FROM tasks WHERE id = ?", [Number(id)]);
      if (!existing) return null;
      db.exec(
        "UPDATE tasks SET status = ?, title = ?, priority = ?, notes = ?, updated_at = ? WHERE id = ?",
        [
          status ?? existing.status,
          title ?? existing.title,
          priority ?? existing.priority,
          notes ?? existing.notes,
          Date.now(),
          Number(id),
        ]
      );
      return db.row("SELECT * FROM tasks WHERE id = ?", [Number(id)]);
    },

    listTasks({ topic = "default", status = null } = {}) {
      if (status) {
        return db.rows(
          "SELECT * FROM tasks WHERE topic = ? AND status = ? ORDER BY id ASC",
          [topic || "default", status]
        );
      }
      return db.rows("SELECT * FROM tasks WHERE topic = ? ORDER BY id ASC", [topic || "default"]);
    },

    deleteTask(id) {
      db.exec("DELETE FROM tasks WHERE id = ?", [Number(id)]);
      return db.changes();
    },

    close() {
      try {
        db.close();
      } catch (_) {}
    },
  };
}
