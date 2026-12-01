const DEFAULT_IGNORES = new Set([
  ".git",
  "node_modules",
  ".mahuu",
  "zig-out",
  ".zig-cache",
  "dist",
  "build",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".next",
  "coverage",
  "vendor",
  "zig-pkg",
]);

function loadGitignoreNames(cwd) {
  const ignored = new Set(DEFAULT_IGNORES);
  const giPath = `${cwd}/.gitignore`;
  const raw = fs.exists(giPath) ? fs.readFile(giPath) : undefined;
  if (typeof raw !== "string") return ignored;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) continue;
    const clean = trimmed.replace(/^\/+/, "").replace(/\/+$/, "");
    if (clean && !clean.includes("*") && !clean.includes("/")) {
      ignored.add(clean);
    }
  }
  return ignored;
}

function isDirectory(path) {
  return fs.readdir(path) !== undefined;
}

export function extractSymbols(filePath, content) {
  const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  const symbols = [];
  const seen = new Set();

  const add = (sym) => {
    const clean = sym.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    symbols.push(clean);
  };

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length && symbols.length < 18; i++) {
    const line = lines[i];
    if (ext === ".js" || ext === ".mjs" || ext === ".ts" || ext === ".tsx" || ext === ".jsx") {
      let m = line.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/);
      if (m) { add(`fn ${m[1]}`); continue; }
      m = line.match(/^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/);
      if (m) { add(`class ${m[1]}`); continue; }
      m = line.match(/^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/);
      if (m) { add(m[1]); continue; }
    } else if (ext === ".py") {
      let m = line.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)/);
      if (m) { add(`def ${m[1]}`); continue; }
      m = line.match(/^class\s+([A-Za-z_]\w*)/);
      if (m) { add(`class ${m[1]}`); continue; }
    } else if (ext === ".zig") {
      let m = line.match(/^\s*(?:pub\s+)?fn\s+([A-Za-z_]\w*)/);
      if (m) { add(`fn ${m[1]}`); continue; }
      m = line.match(/^\s*(?:pub\s+)?const\s+([A-Za-z_]\w*)\s*=\s*(?:struct|enum|union)/);
      if (m) { add(`type ${m[1]}`); continue; }
    } else if (ext === ".go") {
      let m = line.match(/^func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)/);
      if (m) { add(`func ${m[1]}`); continue; }
      m = line.match(/^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/);
      if (m) { add(`type ${m[1]}`); continue; }
    } else if (ext === ".rs") {
      let m = line.match(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/);
      if (m) { add(`fn ${m[1]}`); continue; }
      m = line.match(/^\s*(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/);
      if (m) { add(`type ${m[1]}`); continue; }
    }
  }
  return symbols;
}

export function walkWorkspace(cwd, { maxFiles = 250, ignores = null } = {}) {
  const ignoreSet = ignores || loadGitignoreNames(cwd);
  const files = [];
  const queue = [""];

  while (queue.length > 0 && files.length < maxFiles) {
    const relDir = queue.shift();
    const fullDir = relDir ? `${cwd}/${relDir}` : cwd;
    const entries = fs.readdir(fullDir);
    if (!entries) continue;
    entries.sort();

    for (const name of entries) {
      if (files.length >= maxFiles) break;
      if (ignoreSet.has(name)) continue;
      if (name.startsWith(".") && name !== ".mahuu.json") continue;
      const rel = relDir ? `${relDir}/${name}` : name;
      const full = `${cwd}/${rel}`;
      if (isDirectory(full)) {
        queue.push(rel);
      } else {
        files.push(rel);
      }
    }
  }
  return files;
}

export function buildRepoMap(cwd, { budgetChars = 1500, maxFiles = 200 } = {}) {
  const files = walkWorkspace(cwd, { maxFiles });
  const lines = [];
  let used = 0;

  for (const rel of files) {
    const full = `${cwd}/${rel}`;
    let entry = rel;
    const raw = fs.readFile(full);
    if (typeof raw === "string" && raw.length <= 65536) {
      const syms = extractSymbols(rel, raw);
      if (syms.length > 0) {
        entry += ` — ${syms.slice(0, 10).join(", ")}`;
      }
    }
    if (used + entry.length + 1 > budgetChars) {
      lines.push(`... (${files.length - lines.length} more files; use find/grep)`);
      break;
    }
    lines.push(entry);
    used += entry.length + 1;
  }

  return {
    text: lines.join("\n"),
    fileCount: files.length,
    files,
  };
}
