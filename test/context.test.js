import { check, done } from "./lib.mjs";
import {
  estimateTokens,
  truncateOutput,
  maskOldObservations,
  compactHistory,
} from "../src/context.js";

const tmpDir = `/tmp/mahuu_ctx_test_${Date.now()}`;
fs.mkdir(tmpDir, true);

// 1. Token estimation
check("estimateTokens non-zero", estimateTokens("hello world") >= 2);

// 2. Truncation + spill file
const manyLines = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n");
const trunc = truncateOutput(manyLines, {
  maxLines: 20,
  maxChars: 5000,
  spillDir: tmpDir,
  label: "test",
});
check("truncateOutput preserves head", trunc.includes("line 1"));
check("truncateOutput preserves tail", trunc.includes("line 200"));
check("truncateOutput mentions spill file", trunc.includes("full output saved to"));

// 3. Observation masking
const msgs = [
  { role: "user", content: "fix bug" },
  { role: "tool", name: "read", content: "line1\nline2\nline3\nline4" },
  { role: "tool", name: "grep", content: "match1\nmatch2" },
  { role: "tool", name: "read", content: "recent1" },
  { role: "tool", name: "edit", content: "recent2" },
];
const masked = maskOldObservations(msgs, { keepRecentToolTurns: 2 });
check("old tool masked", masked[1].content.startsWith("[earlier read output masked"));
check("recent tool kept", masked[3].content === "recent1");

// 4. Deterministic compaction
const longHistory = [
  { role: "user", content: "implement feature X" },
  { role: "assistant", content: "checking files", tool_calls: [{ function: { name: "read", arguments: '{"path":"a.js"}' } }] },
  { role: "tool", name: "read", content: "code..." },
  { role: "assistant", content: "editing a.js", tool_calls: [{ function: { name: "edit", arguments: '{"path":"a.js"}' } }] },
  { role: "tool", name: "edit", content: "diff..." },
  { role: "assistant", content: "running tests" },
  { role: "user", content: "looks good, now check b.js" },
];
const compacted = await compactHistory(longHistory, { keepTail: 2 });
check("compacted shorter", compacted.length < longHistory.length);
check("compacted keeps first user", compacted[0].content === "implement feature X");
check("compacted has working memory", compacted[1].content.includes("Working Memory"));

fs.rm(tmpDir, true);
done("context");
