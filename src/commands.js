import { lineHash } from "./tools.js";

export const COMMAND_ALIASES = {
  "/h": "/help",
  "/?": "/help",
  "/m": "/model",
  "/ms": "/models",
  "/s": "/status",
  "/t": "/think",
  "/u": "/undo",
  "/q": "/exit",
  "/quit": "/exit",
  "/cls": "/clear-screen",
  "/w": "/web",
  "/search": "/web",
  "/mem": "/memory",
  "/td": "/tasks",
};

export const SLASH_COMMANDS = [
  "/help",
  "/plan",
  "/build",
  "/ask",
  "/mode",
  "/topics",
  "/topic",
  "/memory",
  "/remember",
  "/forget",
  "/tasks",
  "/task",
  "/schedule",
  "/models",
  "/model",
  "/think",
  "/budget",
  "/save",
  "/status",
  "/sessions",
  "/resume",
  "/retry",
  "/rewind",
  "/compact",
  "/tree",
  "/branch",
  "/clear",
  "/read",
  "/files",
  "/undo",
  "/diff",
  "/verify",
  "/map",
  "/web",
  "/fetch",
  "/clear-screen",
  "/exit",
];

export function resolveCommandAlias(cmd) {
  const low = String(cmd || "").toLowerCase();
  return COMMAND_ALIASES[low] || low;
}

function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

export function suggestCommand(unknownCmd, candidates = SLASH_COMMANDS) {
  const low = String(unknownCmd || "").toLowerCase();
  if (!low.startsWith("/")) return null;
  const prefixHit = candidates.find((c) => c.startsWith(low));
  if (prefixHit) return prefixHit;

  let best = null;
  let bestDist = 3;
  for (const c of candidates) {
    const d = editDistance(low, c);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

/**
 * Expands @path/to/file or @path/to/file:start-end mentions into compact
 * hashline-annotated <file> blocks appended to the prompt.
 */
export function expandFileMentions(input, cwd) {
  const text = String(input || "");
  const re = /(?:^|\s)@([A-Za-z0-9._\-\/]+)(?::(\d+)(?:-(\d+))?)?(?=\s|$|[.,;!?])/g;
  const attached = [];
  const blocks = [];
  const seen = new Set();

  let m;
  while ((m = re.exec(text)) !== null) {
    const relPath = m[1];
    const startLine = m[2] ? Math.max(1, Number(m[2])) : 1;
    const endLine = m[3] ? Math.max(startLine, Number(m[3])) : startLine + 149;
    const key = `${relPath}:${startLine}:${endLine}`;
    if (seen.has(key)) continue;

    const absPath = relPath.startsWith("/") ? relPath : `${cwd}/${relPath}`;
    if (!fs.exists(absPath)) continue;
    const raw = fs.readFile(absPath);
    if (typeof raw !== "string") continue;

    seen.add(key);
    attached.push(relPath);
    const lines = raw.split("\n");
    const clampedEnd = Math.min(lines.length, endLine);
    const slice = lines.slice(startLine - 1, clampedEnd);
    const numbered = slice
      .map((l, idx) => `${startLine + idx}:${lineHash(l)} | ${l}`)
      .join("\n");
    const truncNote =
      clampedEnd < lines.length && !m[3]
        ? `\n[showing lines ${startLine}-${clampedEnd} of ${lines.length}]`
        : "";
    blocks.push(`<file path="${relPath}" lines="${startLine}-${clampedEnd}">\n${numbered}${truncNote}\n</file>`);
  }

  if (blocks.length === 0) {
    return { prompt: text, attached: [] };
  }
  return {
    prompt: `${text}\n\n${blocks.join("\n\n")}`,
    attached,
  };
}
