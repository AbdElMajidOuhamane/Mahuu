export function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(String(text).length / 3.8);
}

export function estimateMessagesTokens(messages) {
  let total = 0;
  for (const m of messages) {
    total += 6 + estimateTokens(m.content || "");
    if (m.tool_calls) {
      total += estimateTokens(JSON.stringify(m.tool_calls));
    }
  }
  return total;
}

/**
 * Head (60%) + tail (40%) truncation with optional spill file for full output.
 */
export function truncateOutput(
  text,
  { maxLines = 120, maxChars = 6000, spillDir = null, label = "out" } = {}
) {
  const str = String(text ?? "");
  const lines = str.split("\n");
  if (lines.length <= maxLines && str.length <= maxChars) {
    return str;
  }

  let spillNote = "";
  if (spillDir) {
    try {
      fs.mkdir(spillDir, true);
      const id = crypto.randomUUID().slice(0, 8);
      const filePath = `${spillDir}/${label}_${id}.txt`;
      // Respect Fairyfly 10 MiB writeFile limit
      const toWrite = str.length > 9 * 1024 * 1024 ? str.slice(0, 9 * 1024 * 1024) : str;
      fs.writeFile(filePath, toWrite);
      spillNote = `; full output saved to ${filePath}`;
    } catch (_) {}
  }

  if (lines.length > maxLines) {
    const headCount = Math.floor(maxLines * 0.6);
    const tailCount = maxLines - headCount;
    const omitted = lines.length - headCount - tailCount;
    const head = lines.slice(0, headCount).join("\n");
    const tail = lines.slice(lines.length - tailCount).join("\n");
    const joined = `${head}\n\n[... truncated ${omitted} lines${spillNote} ...]\n\n${tail}`;
    if (joined.length <= maxChars) return joined;
    const halfHead = Math.floor(maxChars * 0.6);
    const halfTail = maxChars - halfHead;
    return (
      joined.slice(0, halfHead) +
      `\n[... truncated${spillNote} ...]\n` +
      joined.slice(joined.length - halfTail)
    );
  }

  const headChars = Math.floor(maxChars * 0.6);
  const tailChars = maxChars - headChars;
  const omittedChars = str.length - headChars - tailChars;
  return (
    str.slice(0, headChars) +
    `\n\n[... truncated ${omittedChars} chars${spillNote} ...]\n\n` +
    str.slice(str.length - tailChars)
  );
}

/**
 * Replaces older tool outputs beyond the most recent `keepRecentToolTurns`
 * with compact 1-line summaries so small models stay focused.
 */
export function maskOldObservations(messages, { keepRecentToolTurns = 4 } = {}) {
  const toolIndices = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === "tool") toolIndices.push(i);
  }
  if (toolIndices.length <= keepRecentToolTurns) {
    return messages.map((m) => ({ ...m }));
  }

  const cutoff = new Set(toolIndices.slice(0, toolIndices.length - keepRecentToolTurns));
  return messages.map((m, idx) => {
    if (!cutoff.has(idx)) return { ...m };
    const raw = String(m.content || "");
    const firstLine = raw.split("\n")[0].slice(0, 100);
    const lineCount = raw.split("\n").length;
    const name = m.name || "tool";
    return {
      ...m,
      content: `[earlier ${name} output masked (${lineCount} lines): ${firstLine}]`,
    };
  });
}

function deterministicSummary(middleMessages) {
  const files = new Set();
  const commands = [];
  const findings = [];

  for (const m of middleMessages) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        const fn = tc.function?.name || tc.name;
        let args = {};
        try {
          args =
            typeof tc.function?.arguments === "string"
              ? JSON.parse(tc.function.arguments)
              : tc.function?.arguments || {};
        } catch (_) {}
        if (args.path) files.add(args.path);
        if (fn === "bash" && args.command) commands.push(args.command.slice(0, 60));
      }
    } else if (m.role === "assistant" && m.content) {
      findings.push(m.content.split("\n")[0].slice(0, 120));
    }
  }

  const parts = ["[Working Memory — Compacted History]"];
  if (files.size > 0) parts.push(`Files touched/read: ${[...files].slice(0, 15).join(", ")}`);
  if (commands.length > 0) parts.push(`Commands run: ${commands.slice(-5).join("; ")}`);
  if (findings.length > 0) parts.push(`Recent notes: ${findings.slice(-4).join(" | ")}`);
  return parts.join("\n");
}

/**
 * Compacts conversation history into a Working Memory summary + recent tail.
 */
export async function compactHistory(messages, { llmSummarize = null, keepTail = 4 } = {}) {
  if (!Array.isArray(messages) || messages.length <= keepTail + 1) {
    return messages;
  }

  const firstUserIdx = messages.findIndex((m) => m.role === "user");
  const head = firstUserIdx >= 0 ? [messages[firstUserIdx]] : [];
  const tailStart = Math.max(firstUserIdx + 1, messages.length - keepTail);
  const middle = messages.slice(firstUserIdx + 1, tailStart);
  const tail = messages.slice(tailStart);

  if (middle.length === 0) return messages;

  let summaryText = "";
  if (llmSummarize) {
    try {
      summaryText = await llmSummarize(middle);
    } catch (_) {
      summaryText = "";
    }
  }
  if (!summaryText) {
    summaryText = deterministicSummary(middle);
  }

  return [
    ...head,
    { role: "assistant", content: summaryText },
    ...tail,
  ];
}
