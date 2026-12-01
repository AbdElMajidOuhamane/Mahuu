function parseSkillFrontmatter(raw, fallbackName) {
  const m = raw.match(/^---\s*\n([\s\S]*?)\n---/);
  let name = fallbackName;
  let description = "";
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/);
      if (!kv) continue;
      const k = kv[1].trim().toLowerCase();
      const v = kv[2].trim().replace(/^["']|["']$/g, "");
      if (k === "name") name = v;
      if (k === "description") description = v;
    }
  }
  return { name, description };
}

export function loadProjectInstructions(cwd) {
  const candidates = [
    `${cwd}/AGENTS.md`,
    `${cwd}/MAHUU.md`,
    `${cwd}/.mahuu/AGENTS.md`,
  ];
  for (const p of candidates) {
    if (fs.exists(p)) {
      const raw = fs.readFile(p);
      if (typeof raw === "string" && raw.trim()) {
        return raw.slice(0, 4096).trim();
      }
    }
  }
  return "";
}

export function discoverSkills(cwd) {
  const dirs = [`${cwd}/.mahuu/skills`];
  if (process.env.HOME) dirs.push(`${process.env.HOME}/.mahuu/skills`);

  const skills = [];
  const seen = new Set();
  for (const dir of dirs) {
    const entries = fs.readdir(dir);
    if (!entries) continue;
    for (const file of entries.sort()) {
      if (!file.endsWith(".md")) continue;
      const full = `${dir}/${file}`;
      const raw = fs.readFile(full);
      if (typeof raw !== "string") continue;
      const fallbackName = file.replace(/\.md$/, "");
      const meta = parseSkillFrontmatter(raw, fallbackName);
      if (seen.has(meta.name)) continue;
      seen.add(meta.name);
      skills.push({ ...meta, path: full });
    }
  }
  return skills;
}

export const SUBJECT_PROFILES = {
  general: "Work across coding, research, writing, analysis, and planning. Use task() for multi-step work and memory() for durable user facts.",
  coding: "Read before editing; prefer edit() over write(); verify changes with bash() tests/checks.",
  research: "Use web_search() and web_fetch() to gather primary sources, cite URLs, and store key findings with memory() or write() reports.",
  writing: "Draft clear, structured prose in markdown; match the user's tone and save deliverables cleanly with write()/edit().",
  data: "Inspect datasets/scripts with read()/bash(), compute exact numbers, and summarize findings concisely.",
  study: "Explain concepts step by step, quiz or clarify with ask_user(), and track study milestones with task().",
};

export function buildSystemPrompt({
  cwd,
  repoMap = "",
  projectDocs = "",
  skills = [],
  toolDefs = [],
  thinkMode = false,
  mode = "build",
  topic = null,
  memories = [],
  tasks = [],
}) {
  const toolNames = toolDefs.map((t) => t.name).join(", ");
  const subject = topic?.subject || "general";
  const subjectHint = SUBJECT_PROFILES[subject] || SUBJECT_PROFILES.general;

  const sections = [
    `You are Mahuu, a fast, precise cowork & coding agent working in: ${cwd}`,
    `Mode: ${mode.toUpperCase()} | Topic: ${topic?.name || "default"} (${subject}). Available tools: ${toolNames}.`,
    `Focus: ${subjectHint}`,
    `Rules:
1. Always read a file before editing it. Never guess file contents or line numbers.
2. read() returns lines as "LINE:HASH | code" (e.g. "  12:a4 | const x = 1;").
3. Prefer edit() over write() for existing files:
   - Exact mode: edit({ path, old_text, new_text })
   - Line-hash mode: edit({ path, start_line, end_line, start_hash, new_text })
4. Use task() to track multi-step plans and memory() to save important facts/preferences across sessions.
5. Use ask_user({ question, options }) if requirements are genuinely ambiguous.
6. After code edits, verify with bash(). If a tool fails, change approach rather than repeating it.
7. Be concise. Only report paths, symbols, URLs, and outputs you directly observed.`,
  ];

  if (topic?.instructions) {
    sections.push(`Topic instructions: ${topic.instructions}`);
  }

  if (Array.isArray(memories) && memories.length > 0) {
    const memLines = memories
      .slice(0, 10)
      .map((m) => `- ${m.key}: ${m.value}`)
      .join("\n");
    sections.push(`Remembered facts:\n${memLines}`);
  }

  if (Array.isArray(tasks) && tasks.length > 0) {
    const openTasks = tasks.filter((t) => t.status !== "done").slice(0, 10);
    if (openTasks.length > 0) {
      const taskLines = openTasks
        .map((t) => `- #${t.id} [${t.status}] ${t.title}`)
        .join("\n");
      sections.push(`Open tasks:\n${taskLines}`);
    }
  }

  if (mode === "plan") {
    sections.push(
      `PLAN MODE (read-only): Do NOT attempt to edit files or run shell commands. Explore with read/grep/find/web_search, clarify ambiguity with ask_user if needed, and output a clear, step-by-step implementation plan.`
    );
  }

  sections.push(
    `Tool calling: Use native tool calls if available, OR emit:\n<tool_call>{"name": "read", "arguments": {"path": "src/app.js"}}</tool_call>`
  );

  if (thinkMode) {
    sections.push(`Brief reasoning inside <think>...</think> is allowed before tool calls or answers.`);
  }

  if (repoMap) {
    sections.push(`Workspace map:\n${repoMap}`);
  }

  if (projectDocs) {
    sections.push(`Project instructions:\n${projectDocs}`);
  }

  if (skills.length > 0) {
    const list = skills
      .map((s) => `- ${s.name} (${s.path}): ${s.description || "no description"}`)
      .join("\n");
    sections.push(`Skills (use read() to load a skill when relevant):\n${list}`);
  }

  return sections.join("\n\n");
}
