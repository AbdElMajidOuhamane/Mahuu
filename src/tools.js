import { walkWorkspace } from "./repomap.js";
import { webSearch, webFetch } from "./web.js";

/**
 * Deterministic 2-hex-char line hash (FNV-1a 8-bit) for hashline anchoring.
 */
export function lineHash(line) {
  const trimmed = String(line ?? "").trim();
  let h = 0x81;
  for (let i = 0; i < trimmed.length; i++) {
    h ^= trimmed.charCodeAt(i);
    h = (h * 0x01000193) & 0xff;
  }
  return h.toString(16).padStart(2, "0");
}

function normalizeRelPath(cwd, target) {
  const raw = String(target || ".");
  const full = raw.startsWith("/") ? raw : `${cwd}/${raw}`;
  const parts = [];
  for (const seg of full.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  const absPath = "/" + parts.join("/");
  const cwdPrefix = cwd.endsWith("/") ? cwd : cwd + "/";
  const relPath = absPath === cwd ? "." : absPath.startsWith(cwdPrefix) ? absPath.slice(cwdPrefix.length) : absPath;
  return { absPath, relPath };
}

function parentDir(path) {
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return "/";
  return path.slice(0, idx);
}

/**
 * Generates a compact unified diff with up to 3 lines of context.
 */
export function generateUnifiedDiff(oldText, newText, filePath = "file") {
  const a = String(oldText ?? "").split("\n");
  const b = String(newText ?? "").split("\n");

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aChanged = a.slice(prefix, a.length - suffix);
  const bChanged = b.slice(prefix, b.length - suffix);
  if (aChanged.length === 0 && bChanged.length === 0) return "";

  const ctxStart = Math.max(0, prefix - 3);
  const ctxEndA = Math.min(a.length, a.length - suffix + 3);
  const ctxEndB = Math.min(b.length, b.length - suffix + 3);

  const out = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${ctxStart + 1},${ctxEndA - ctxStart} +${ctxStart + 1},${ctxEndB - ctxStart} @@`,
  ];

  for (let i = ctxStart; i < prefix; i++) out.push(` ${a[i]}`);
  for (const line of aChanged) out.push(`-${line}`);
  for (const line of bChanged) out.push(`+${line}`);
  for (let i = a.length - suffix; i < ctxEndA; i++) out.push(` ${a[i]}`);

  return out.join("\n");
}

function formatWithHashlines(lines, startLine1) {
  const width = String(startLine1 + lines.length - 1).length;
  return lines
    .map((line, i) => {
      const num = String(startLine1 + i).padStart(width, " ");
      return `${num}:${lineHash(line)} | ${line}`;
    })
    .join("\n");
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(glob) {
  const escaped = escapeRegExp(glob).replace(/\\\*/g, ".*").replace(/\\\?/g, ".");
  return new RegExp(`^${escaped}$`);
}

export const TOOL_DEFINITIONS = [
  {
    name: "read",
    description: "Read file lines with line:hash prefixes. Default max 200 lines.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace" },
        start_line: { type: "integer", description: "1-based start line (default 1)" },
        end_line: { type: "integer", description: "1-based end line (inclusive)" },
      },
      required: ["path"],
    },
  },
  {
    name: "edit",
    description:
      "Edit a file by exact old_text->new_text OR by line range (start_line, end_line, start_hash, new_text).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to edit" },
        old_text: { type: "string", description: "Exact existing text to replace" },
        new_text: { type: "string", description: "Replacement text" },
        start_line: { type: "integer", description: "1-based start line for range edit" },
        end_line: { type: "integer", description: "1-based end line (inclusive) for range edit" },
        start_hash: { type: "string", description: "2-char hash of start_line from read()" },
      },
      required: ["path", "new_text"],
    },
  },
  {
    name: "write",
    description: "Create or overwrite a file with full content.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to write" },
        content: { type: "string", description: "Full file content" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "bash",
    description: "Run a shell command in workspace and return stdout/stderr/exit code.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to execute" },
        timeout_ms: { type: "integer", description: "Timeout in ms (default 30000)" },
      },
      required: ["command"],
    },
  },
  {
    name: "grep",
    description: "Search file contents for a regex or substring pattern.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Search pattern (regex or text)" },
        path: { type: "string", description: "Optional file or subdir (default .)" },
        glob: { type: "string", description: "Optional filename glob, e.g. *.js" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "find",
    description: "List workspace files matching an optional substring/glob.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Optional filename filter" },
        path: { type: "string", description: "Optional subdir (default .)" },
      },
      required: [],
    },
  },
  {
    name: "web_search",
    description: "Search the web and return top titles, URLs, and snippets.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        max_results: { type: "integer", description: "Max results (default 5)" },
      },
      required: ["query"],
    },
  },
  {
    name: "web_fetch",
    description: "Fetch a webpage or URL and extract readable text.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "http:// or https:// URL" },
        max_chars: { type: "integer", description: "Max characters (default 6000)" },
      },
      required: ["url"],
    },
  },
  {
    name: "ask_user",
    description: "Ask the user a clarifying question with optional multiple-choice options.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "Clear, concise question for the user" },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of short choices",
        },
      },
      required: ["question"],
    },
  },
  {
    name: "memory",
    description: "Save, search, list, or delete persistent cross-session facts/preferences.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", description: "save | search | list | delete" },
        key: { type: "string", description: "Short fact key (for save/delete)" },
        value: { type: "string", description: "Fact value (for save)" },
        query: { type: "string", description: "Search query (for search)" },
        tags: { type: "string", description: "Optional comma-separated tags" },
        scope: { type: "string", description: "topic (default) or global" },
      },
      required: ["action"],
    },
  },
  {
    name: "task",
    description: "Track multi-step tasks for the active topic (add, update, list, delete).",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", description: "add | update | list | delete" },
        id: { type: "integer", description: "Task ID (for update/delete)" },
        title: { type: "string", description: "Task title (for add/update)" },
        status: { type: "string", description: "todo | doing | done | blocked" },
        priority: { type: "string", description: "low | normal | high" },
        notes: { type: "string", description: "Optional notes" },
      },
      required: ["action"],
    },
  },
];

export const READ_ONLY_TOOLS = new Set([
  "read",
  "grep",
  "find",
  "web_search",
  "web_fetch",
  "ask_user",
  "memory",
  "task",
]);
export const MUTATING_TOOLS = new Set(["edit", "write", "bash"]);

export function createToolbox({
  cwd,
  store,
  sessionId,
  spillDir,
  truncateOutput,
  onFileModified,
  config = {},
  getMode = null,
  getTopic = null,
  askUserFn = null,
  confirmToolFn = null,
}) {
  const decoder = new TextDecoder();

  async function runRead(args) {
    const { absPath, relPath } = normalizeRelPath(cwd, args.path);
    if (!fs.exists(absPath)) {
      return { ok: false, output: `File not found: ${relPath}` };
    }
    const raw = fs.readFile(absPath);
    if (typeof raw !== "string") {
      return { ok: false, output: `Cannot read file (may be a directory or binary): ${relPath}` };
    }
    const allLines = raw.split("\n");
    const total = allLines.length;
    const start = Math.max(1, Number(args.start_line) || 1);
    const defaultEnd = Math.min(total, start + 199);
    const end = Math.min(total, Math.max(start, Number(args.end_line) || defaultEnd));
    const slice = allLines.slice(start - 1, end);
    let out = formatWithHashlines(slice, start);
    if (end < total) {
      out += `\n[lines ${start}-${end} of ${total}; call read with start_line=${end + 1} for more]`;
    }
    return { ok: true, output: out, summary: `${relPath} (${start}-${end}/${total})` };
  }

  async function runWrite(args) {
    const { absPath, relPath } = normalizeRelPath(cwd, args.path);
    const content = String(args.content ?? "");
    const existed = fs.exists(absPath);
    const prevContent = existed ? fs.readFile(absPath) ?? "" : null;

    if (store && sessionId) {
      store.saveSnapshot(sessionId, { path: absPath, existed, prevContent });
    }
    fs.mkdir(parentDir(absPath), true);
    fs.writeFile(absPath, content);
    if (onFileModified) onFileModified(relPath);

    const lines = content.split("\n").length;
    const diff = existed ? generateUnifiedDiff(prevContent, content, relPath) : "";
    return {
      ok: true,
      output: `Wrote ${relPath} (${lines} lines, ${content.length} bytes)`,
      summary: `wrote ${relPath} (${lines}L)`,
      diff,
    };
  }

  async function runEdit(args) {
    const { absPath, relPath } = normalizeRelPath(cwd, args.path);
    if (!fs.exists(absPath)) {
      return { ok: false, output: `File not found: ${relPath}` };
    }
    const original = fs.readFile(absPath);
    if (typeof original !== "string") {
      return { ok: false, output: `Cannot read file: ${relPath}` };
    }

    const newText = String(args.new_text ?? "");
    let updated = null;
    let tier = "";

    // Tier 1: Exact old_text match
    if (typeof args.old_text === "string" && args.old_text.length > 0) {
      const oldText = args.old_text;
      const idx = original.indexOf(oldText);
      if (idx !== -1) {
        const secondIdx = original.indexOf(oldText, idx + oldText.length);
        if (secondIdx !== -1) {
          // Find line numbers of occurrences
          const lineNums = [];
          let pos = 0;
          while ((pos = original.indexOf(oldText, pos)) !== -1) {
            lineNums.push(original.slice(0, pos).split("\n").length);
            pos += oldText.length;
          }
          return {
            ok: false,
            output: `old_text matched ${lineNums.length} times in ${relPath} (lines ${lineNums.join(", ")}). Provide more surrounding context or use start_line/end_line.`,
          };
        }
        updated = original.slice(0, idx) + newText + original.slice(idx + oldText.length);
        tier = "exact";
      }
    }

    // Tier 2: Line-range edit with optional start_hash verification
    if (updated === null && args.start_line !== undefined) {
      const lines = original.split("\n");
      const start = Number(args.start_line);
      const end = args.end_line !== undefined ? Number(args.end_line) : start;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > lines.length) {
        return {
          ok: false,
          output: `Invalid line range ${args.start_line}..${args.end_line} for ${relPath} (${lines.length} lines).`,
        };
      }
      if (args.start_hash) {
        const actualHash = lineHash(lines[start - 1]);
        if (actualHash !== String(args.start_hash).toLowerCase()) {
          const ctxStart = Math.max(1, start - 2);
          const ctxEnd = Math.min(lines.length, end + 2);
          const preview = formatWithHashlines(lines.slice(ctxStart - 1, ctxEnd), ctxStart);
          return {
            ok: false,
            output: `Hash mismatch at line ${start} (expected ${args.start_hash}, got ${actualHash}). Fresh lines:\n${preview}`,
          };
        }
      }
      const replacementLines = newText === "" ? [] : newText.split("\n");
      const nextLines = [...lines.slice(0, start - 1), ...replacementLines, ...lines.slice(end)];
      updated = nextLines.join("\n");
      tier = "line-hash";
    }

    // Tier 3: Whitespace-normalized fuzzy line match for old_text
    if (updated === null && typeof args.old_text === "string" && args.old_text.length > 0) {
      const origLines = original.split("\n");
      const needleLines = args.old_text.split("\n").map((l) => l.trim());
      while (needleLines.length > 0 && needleLines[needleLines.length - 1] === "") needleLines.pop();
      if (needleLines.length > 0) {
        const matches = [];
        for (let i = 0; i <= origLines.length - needleLines.length; i++) {
          let ok = true;
          for (let j = 0; j < needleLines.length; j++) {
            if (origLines[i + j].trim() !== needleLines[j]) {
              ok = false;
              break;
            }
          }
          if (ok) matches.push(i);
        }
        if (matches.length === 1) {
          const startIdx = matches[0];
          const replacementLines = newText === "" ? [] : newText.split("\n");
          const nextLines = [
            ...origLines.slice(0, startIdx),
            ...replacementLines,
            ...origLines.slice(startIdx + needleLines.length),
          ];
          updated = nextLines.join("\n");
          tier = "fuzzy-ws";
        }
      }
    }

    if (updated === null) {
      return {
        ok: false,
        output: `Edit failed: old_text not found in ${relPath}. Call read("${relPath}") to inspect exact lines and hashes.`,
      };
    }

    if (store && sessionId) {
      store.saveSnapshot(sessionId, { path: absPath, existed: true, prevContent: original });
    }
    fs.writeFile(absPath, updated);
    if (onFileModified) onFileModified(relPath);

    const diff = generateUnifiedDiff(original, updated, relPath);
    return {
      ok: true,
      output: diff || `Edited ${relPath} (${tier})`,
      summary: `edited ${relPath} (${tier})`,
      diff,
    };
  }

  async function runBash(args, signal = null) {
    const command = String(args.command || "").trim();
    if (!command) return { ok: false, output: "Missing command" };
    if (signal?.aborted) return { ok: false, output: "Command aborted" };
    const timeoutMs = Math.min(120000, Math.max(1000, Number(args.timeout_ms) || 30000));

    const child = child_process.spawn("/bin/sh", ["-c", command], {
      cwd,
      maxBuffer: 1024 * 1024,
    });

    let timedOut = false;
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      try {
        child.kill("SIGKILL");
      } catch (_) {}
    };
    if (signal) signal.addEventListener("abort", onAbort);

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch (_) {}
    }, timeoutMs);

    const res = await child.wait();
    clearTimeout(timer);
    if (signal) {
      try {
        signal.removeEventListener("abort", onAbort);
      } catch (_) {}
    }

    const stdout = child.stdout ? decoder.decode(child.stdout) : "";
    const stderr = child.stderr ? decoder.decode(child.stderr) : "";
    let combined = "";
    if (stdout) combined += stdout;
    if (stderr) combined += (combined ? "\n" : "") + stderr;
    if (aborted) combined += `\n[aborted by user]`;
    else if (timedOut) combined += `\n[timed out after ${timeoutMs}ms]`;
    if (child.truncated) combined += `\n[output truncated by child_process maxBuffer]`;

    const exitCode = res.code ?? (res.signal ? 128 : 1);
    const header = `exit ${exitCode}`;
    const body = combined.trim() || "(no output)";
    const formatted = truncateOutput
      ? truncateOutput(`${header}\n${body}`, { maxLines: 120, maxChars: 6000, spillDir, label: "bash" })
      : `${header}\n${body}`;

    return {
      ok: exitCode === 0 && !timedOut && !aborted,
      code: exitCode,
      output: formatted,
      summary: `${command.slice(0, 50)} -> exit ${exitCode}`,
    };
  }

  async function runGrep(args) {
    const pattern = String(args.pattern || "");
    if (!pattern) return { ok: false, output: "Missing pattern" };
    const { absPath, relPath } = normalizeRelPath(cwd, args.path || ".");
    const globRe = args.glob ? globToRegex(args.glob) : null;

    let re;
    try {
      re = new RegExp(pattern, "i");
    } catch (_) {
      re = new RegExp(escapeRegExp(pattern), "i");
    }

    const targets = fs.readdir(absPath) !== undefined
      ? walkWorkspace(absPath, { maxFiles: 300 }).map((f) => ({
          abs: `${absPath}/${f}`,
          rel: relPath === "." ? f : `${relPath}/${f}`,
        }))
      : fs.exists(absPath)
      ? [{ abs: absPath, rel: relPath }]
      : [];

    const hits = [];
    for (const t of targets) {
      if (hits.length >= 60) break;
      const baseName = t.rel.slice(t.rel.lastIndexOf("/") + 1);
      if (globRe && !globRe.test(baseName)) continue;
      const content = fs.readFile(t.abs);
      if (typeof content !== "string" || content.length > 512 * 1024) continue;
      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          hits.push(`${t.rel}:${i + 1}:${lineHash(lines[i])} | ${lines[i].slice(0, 180)}`);
          if (hits.length >= 60) break;
        }
      }
    }

    if (hits.length === 0) {
      return { ok: true, output: `No matches for "${pattern}"`, summary: "0 matches" };
    }
    const suffix = hits.length >= 60 ? "\n[capped at 60 matches; narrow path or pattern]" : "";
    return {
      ok: true,
      output: hits.join("\n") + suffix,
      summary: `${hits.length} matches`,
    };
  }

  async function runFind(args) {
    const { absPath, relPath } = normalizeRelPath(cwd, args.path || ".");
    if (fs.readdir(absPath) === undefined) {
      return { ok: false, output: `Directory not found: ${relPath}` };
    }
    const files = walkWorkspace(absPath, { maxFiles: 300 }).map((f) =>
      relPath === "." ? f : `${relPath}/${f}`
    );
    const pat = args.pattern ? String(args.pattern) : "";
    const filtered = pat
      ? files.filter((f) => {
          if (pat.includes("*") || pat.includes("?")) {
            const base = f.slice(f.lastIndexOf("/") + 1);
            return globToRegex(pat).test(base) || globToRegex(pat).test(f);
          }
          return f.toLowerCase().includes(pat.toLowerCase());
        })
      : files;

    const capped = filtered.slice(0, 100);
    let out = capped.join("\n") || "(no matching files)";
    if (filtered.length > 100) {
      out += `\n[showing 100 of ${filtered.length} files]`;
    }
    return { ok: true, output: out, summary: `${capped.length} files` };
  }

  async function runWebSearch(args) {
    return webSearch(args.query, { maxResults: args.max_results, config });
  }

  async function runWebFetch(args) {
    return webFetch(args.url, { maxChars: args.max_chars, spillDir, truncateOutput });
  }

  async function runAskUser(args) {
    const question = String(args.question || "").trim();
    if (!question) return { ok: false, output: "Missing question" };
    const options = Array.isArray(args.options) ? args.options.map(String) : [];
    if (!askUserFn) {
      return {
        ok: true,
        output: "Non-interactive mode: proceed with your best default assumption.",
        summary: "auto-default",
      };
    }
    const answer = await askUserFn({ question, options });
    if (answer === null || answer === undefined) {
      return { ok: true, output: "User cancelled question; proceed carefully or ask again.", summary: "cancelled" };
    }
    return { ok: true, output: `User answered: ${answer}`, summary: String(answer).slice(0, 40) };
  }

  async function runMemory(args) {
    if (!store) return { ok: false, output: "Memory store unavailable." };
    const action = String(args.action || "list").toLowerCase();
    const activeTopic = getTopic ? getTopic() : "default";
    const targetTopic = args.scope === "global" ? "global" : activeTopic;

    if (action === "save") {
      if (!args.key || args.value === undefined) {
        return { ok: false, output: "memory save requires 'key' and 'value'." };
      }
      const row = store.saveMemory({
        topic: targetTopic,
        key: args.key,
        value: args.value,
        tags: args.tags || "",
      });
      return { ok: true, output: `Saved memory [${row.topic}] ${row.key} = ${row.value}`, summary: `saved ${row.key}` };
    }
    if (action === "search") {
      const rows = store.searchMemories(args.query || "", { topic: activeTopic });
      if (rows.length === 0) return { ok: true, output: "No matching memories.", summary: "0 matches" };
      return {
        ok: true,
        output: rows.map((r) => `#${r.id} [${r.topic}] ${r.key} = ${r.value}`).join("\n"),
        summary: `${rows.length} memories`,
      };
    }
    if (action === "delete") {
      const deleted = store.deleteMemory(args.key || args.id, activeTopic);
      return { ok: true, output: `Deleted ${deleted} memory entry.`, summary: `deleted ${deleted}` };
    }
    const rows = store.listMemories({ topic: activeTopic, limit: 20 });
    if (rows.length === 0) return { ok: true, output: "No memories stored yet.", summary: "0 memories" };
    return {
      ok: true,
      output: rows.map((r) => `#${r.id} [${r.topic}] ${r.key} = ${r.value}`).join("\n"),
      summary: `${rows.length} memories`,
    };
  }

  async function runTask(args) {
    if (!store) return { ok: false, output: "Task store unavailable." };
    const action = String(args.action || "list").toLowerCase();
    const activeTopic = getTopic ? getTopic() : "default";

    if (action === "add") {
      if (!args.title) return { ok: false, output: "task add requires 'title'." };
      const t = store.addTask({
        topic: activeTopic,
        title: args.title,
        priority: args.priority || "normal",
        notes: args.notes || "",
      });
      return { ok: true, output: `Added task #${t.id} [${t.status}] ${t.title}`, summary: `#${t.id} added` };
    }
    if (action === "update") {
      if (!args.id) return { ok: false, output: "task update requires 'id'." };
      const t = store.updateTask(args.id, {
        status: args.status,
        title: args.title,
        priority: args.priority,
        notes: args.notes,
      });
      if (!t) return { ok: false, output: `Task #${args.id} not found.` };
      return { ok: true, output: `Updated task #${t.id} [${t.status}] ${t.title}`, summary: `#${t.id} -> ${t.status}` };
    }
    if (action === "delete") {
      if (!args.id) return { ok: false, output: "task delete requires 'id'." };
      const count = store.deleteTask(args.id);
      return { ok: true, output: `Deleted ${count} task.`, summary: `deleted #${args.id}` };
    }
    const rows = store.listTasks({ topic: activeTopic, status: args.status || null });
    if (rows.length === 0) return { ok: true, output: `No tasks in topic "${activeTopic}".`, summary: "0 tasks" };
    return {
      ok: true,
      output: rows.map((t) => `#${t.id} [${t.status}] (${t.priority}) ${t.title}`).join("\n"),
      summary: `${rows.length} tasks`,
    };
  }

  const handlers = {
    read: runRead,
    edit: runEdit,
    write: runWrite,
    bash: runBash,
    grep: runGrep,
    find: runFind,
    web_search: runWebSearch,
    web_fetch: runWebFetch,
    ask_user: runAskUser,
    memory: runMemory,
    task: runTask,
  };

  return {
    definitions: TOOL_DEFINITIONS,
    getDefinitions(mode = "build") {
      if (mode === "plan") {
        return TOOL_DEFINITIONS.filter((t) => READ_ONLY_TOOLS.has(t.name));
      }
      return TOOL_DEFINITIONS;
    },
    async execute(name, args, { signal = null } = {}) {
      const fn = handlers[name];
      if (!fn) {
        return { ok: false, output: `Unknown tool: ${name}` };
      }
      const currentMode = getMode ? getMode() : "build";
      if (currentMode === "plan" && MUTATING_TOOLS.has(name)) {
        return {
          ok: false,
          output: `Blocked in PLAN mode (read-only). Present your plan and let the user switch to BUILD mode (Shift+Tab or /build).`,
          summary: "blocked in plan mode",
        };
      }
      if (currentMode === "ask" && MUTATING_TOOLS.has(name) && confirmToolFn) {
        const allowed = await confirmToolFn(name, args || {});
        if (!allowed) {
          return {
            ok: false,
            output: `Tool call ${name} was rejected by the user.`,
            summary: "rejected by user",
          };
        }
      }
      try {
        return await fn(args || {}, signal);
      } catch (err) {
        return { ok: false, output: `Tool ${name} error: ${err?.message || String(err)}` };
      }
    },
  };
}
