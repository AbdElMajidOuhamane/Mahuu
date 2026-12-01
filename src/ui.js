const HAS_COLOR =
  typeof process !== "undefined" &&
  process.stdout &&
  process.stdout.isTTY === true &&
  !process.env.NO_COLOR;

const IS_TTY =
  typeof process !== "undefined" &&
  process.stdout &&
  process.stdout.isTTY === true;

const CLEAR_LINE = "\r\x1b[2K";

function wrap(code, s) {
  if (!HAS_COLOR) return String(s);
  return `\x1b[${code}m${s}\x1b[0m`;
}

export const ansi = {
  bold: (s) => wrap("1", s),
  dim: (s) => wrap("2", s),
  italic: (s) => wrap("3", s),
  red: (s) => wrap("31", s),
  green: (s) => wrap("32", s),
  yellow: (s) => wrap("33", s),
  blue: (s) => wrap("34", s),
  magenta: (s) => wrap("35", s),
  cyan: (s) => wrap("36", s),
  white: (s) => wrap("37", s),
  gray: (s) => wrap("90", s),
  bgDim: (s) => wrap("48;5;236", s),
};

export function out(text) {
  process.stdout.write(String(text));
}

export function outLn(text = "") {
  process.stdout.write(String(text) + "\n");
}

export function clearScreen() {
  if (IS_TTY) {
    out("\x1b[2J\x1b[H");
  }
}

function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;]*m/g, "");
}

function shortenHome(p) {
  const home = typeof process !== "undefined" && process.env ? process.env.HOME || "" : "";
  if (home && p.startsWith(home)) {
    return "~" + p.slice(home.length);
  }
  return p;
}

export function modeBadge(mode = "build") {
  const m = String(mode || "build").toLowerCase();
  if (m === "plan") return ansi.bold(ansi.cyan("PLAN"));
  if (m === "ask") return ansi.bold(ansi.yellow("ASK"));
  return ansi.bold(ansi.green("BUILD"));
}

export function contextBar(usedTokens, budgetTokens, width = 10) {
  const budget = Math.max(1, budgetTokens || 12000);
  const ratio = Math.min(1, Math.max(0, (usedTokens || 0) / budget));
  const filled = Math.round(ratio * width);
  const empty = Math.max(0, width - filled);
  const pct = Math.round(ratio * 100);
  const bar = "█".repeat(filled) + "░".repeat(empty);
  const colorFn = ratio > 0.8 ? ansi.red : ratio > 0.6 ? ansi.yellow : ansi.green;
  return colorFn(`[${bar}] ${pct}%`);
}

export function renderDiff(diffText) {
  if (!diffText) return "";
  const lines = String(diffText).split("\n");
  return lines
    .map((line) => {
      const pad = "    ";
      if (line.startsWith("+++") || line.startsWith("---")) return pad + ansi.bold(line);
      if (line.startsWith("@@")) return pad + ansi.cyan(line);
      if (line.startsWith("+")) return pad + ansi.green(line);
      if (line.startsWith("-")) return pad + ansi.red(line);
      return pad + ansi.dim(line);
    })
    .join("\n");
}

export class Spinner {
  constructor({ enabled = true } = {}) {
    this.enabled = enabled && IS_TTY;
    this.frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    this.timer = null;
    this.frameIdx = 0;
    this.startMs = 0;
    this.label = "";
  }

  start(label = "working...") {
    this.stop();
    if (!this.enabled) return;
    this.running = true;
    this.label = label;
    this.startMs = performance.now();
    this.frameIdx = 0;
    this._render();
    const tick = () => {
      this.timer = null;
      if (!this.running) return;
      this.frameIdx = (this.frameIdx + 1) % this.frames.length;
      this._render();
      if (this.running) {
        this.timer = setTimeout(tick, 80);
      }
    };
    this.timer = setTimeout(tick, 80);
  }

  _render() {
    if (!this.enabled) return;
    const f = this.frames[this.frameIdx];
    const sec = ((performance.now() - this.startMs) / 1000).toFixed(1);
    out(`${CLEAR_LINE}${ansi.cyan(f)} ${ansi.dim(this.label)} ${ansi.gray(sec + "s")}`);
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.enabled) {
      out(CLEAR_LINE);
    }
  }
}

function formatInlineMarkdown(line) {
  if (!HAS_COLOR) return line;
  return line
    .replace(/`([^`]+)`/g, (_, code) => ansi.cyan(code))
    .replace(/\*\*([^*]+)\*\*/g, (_, b) => ansi.bold(b));
}

/**
 * Streams model tokens to stdout, stopping any active spinner on the first token,
 * dimming <think>...</think> blocks with a gutter, and tracking token rate.
 */
export class StreamPrinter {
  constructor({ showThinking = true, enabled = true, spinner = null } = {}) {
    this.showThinking = showThinking;
    this.enabled = enabled;
    this.spinner = spinner;
    this.inThink = false;
    this.buf = "";
    this.lineBuf = "";
    this.printedAny = false;
    this.thinkStarted = false;
    this.tokenChars = 0;
    this.startMs = 0;
  }

  push(chunk) {
    if (!chunk) return;
    if (!this.startMs) this.startMs = performance.now();
    this.tokenChars += chunk.length;
    if (this.spinner) {
      this.spinner.stop();
      this.spinner = null;
    }
    if (!this.enabled) return;
    this.buf += chunk;
    this._drain(false);
  }

  stats() {
    const elapsedMs = this.startMs ? Math.max(1, performance.now() - this.startMs) : 0;
    const approxTokens = Math.ceil(this.tokenChars / 3.8);
    return { elapsedMs, approxTokens };
  }

  flush() {
    if (this.spinner) {
      this.spinner.stop();
      this.spinner = null;
    }
    if (!this.enabled) return;
    this._drain(true);
    if (this.lineBuf.length > 0) {
      this._writeFormattedLine(this.lineBuf, this.inThink, false);
      this.lineBuf = "";
    }
    if (this.printedAny) {
      outLn("");
    }
    this.buf = "";
    this.inThink = false;
    this.printedAny = false;
    this.thinkStarted = false;
  }

  _writeFormattedLine(line, thinking, addNewline) {
    if (thinking && !this.showThinking) return;
    this.printedAny = true;
    const suffix = addNewline ? "\n" : "";
    if (thinking) {
      out(ansi.dim(ansi.italic(`  │ ${line}${suffix}`)));
    } else {
      out(formatInlineMarkdown(line) + suffix);
    }
  }

  _emit(text, thinking) {
    if (!text) return;
    if (thinking && !this.showThinking) return;
    this.lineBuf += text;
    let nl;
    while ((nl = this.lineBuf.indexOf("\n")) !== -1) {
      const line = this.lineBuf.slice(0, nl);
      this.lineBuf = this.lineBuf.slice(nl + 1);
      this._writeFormattedLine(line, thinking, true);
    }
  }

  _drain(force) {
    while (this.buf.length > 0) {
      if (!this.inThink) {
        const idx = this.buf.indexOf("<think>");
        if (idx !== -1) {
          this._emit(this.buf.slice(0, idx), false);
          if (this.lineBuf.length > 0) {
            this._writeFormattedLine(this.lineBuf, false, true);
            this.lineBuf = "";
          }
          this.buf = this.buf.slice(idx + 7);
          this.inThink = true;
          if (this.showThinking && !this.thinkStarted) {
            this.thinkStarted = true;
            this.printedAny = true;
            outLn(ansi.dim("  ┌─ think"));
          }
          continue;
        }
        if (!force && this.buf.length < 7) break;
        const safeLen = force ? this.buf.length : Math.max(0, this.buf.length - 6);
        if (safeLen === 0) break;
        this._emit(this.buf.slice(0, safeLen), false);
        this.buf = this.buf.slice(safeLen);
      } else {
        const idx = this.buf.indexOf("</think>");
        if (idx !== -1) {
          this._emit(this.buf.slice(0, idx), true);
          if (this.lineBuf.length > 0) {
            this._writeFormattedLine(this.lineBuf, true, true);
            this.lineBuf = "";
          }
          this.buf = this.buf.slice(idx + 8);
          this.inThink = false;
          if (this.showThinking) {
            outLn(ansi.dim("  └─"));
          }
          continue;
        }
        if (!force && this.buf.length < 8) break;
        const safeLen = force ? this.buf.length : Math.max(0, this.buf.length - 7);
        if (safeLen === 0) break;
        this._emit(this.buf.slice(0, safeLen), true);
        this.buf = this.buf.slice(safeLen);
      }
    }
  }
}

export function createUI({ json = false, quiet = false, showThinking = true } = {}) {
  const spinner = new Spinner({ enabled: !json && !quiet });

  const ui = {
    json,
    quiet,
    showThinking,
    startSpinner(label) {
      spinner.start(label);
    },
    stopSpinner() {
      spinner.stop();
    },
    banner(info) {
      if (json || quiet) return;
      const thinkBadge = info.think ? ansi.green("think:on") : ansi.dim("think:off");
      const line1 =
        `${ansi.bold(ansi.cyan("Mahuu"))} ${ansi.dim("v" + info.version)}  ` +
        `${modeBadge(info.mode || "build")}  ` +
        `${ansi.bold(info.model)} ${ansi.dim("(" + info.provider + ")")}  ${thinkBadge}`;
      const line2 = ansi.dim(
        `dir ${shortenHome(info.cwd)} · session ${info.sessionId.slice(0, 8)} · ` +
          `${info.contextBudget} tok` +
          (info.repoFiles ? ` · ${info.repoFiles} files mapped` : "")
      );
      const line3 = ansi.dim("keys: Shift+Tab mode · Esc×2 interrupt/rewind · Tab complete · ↑↓ history");

      const innerW = Math.min(
        78,
        Math.max(stripAnsi(line1).length, stripAnsi(line2).length, stripAnsi(line3).length) + 2
      );
      const border = "─".repeat(innerW);
      outLn(ansi.dim(`╭${border}╮`));
      outLn(`  ${line1}`);
      outLn(`  ${line2}`);
      outLn(`  ${line3}`);
      outLn(ansi.dim(`╰${border}╯\n`));
    },
    prompt({ mode = "build", topic = "default", model, ctxUsed = 0, ctxBudget = 12000 }) {
      const pct = Math.min(100, Math.round((ctxUsed / Math.max(1, ctxBudget)) * 100));
      const pctBadge = pct > 80 ? ansi.red(`${pct}%`) : pct > 60 ? ansi.yellow(`${pct}%`) : ansi.dim(`${pct}%`);
      const topicPart = topic && topic !== "default" ? `${ansi.magenta(topic)} ${ansi.dim("·")} ` : "";
      return `${ansi.dim("[")}${modeBadge(mode)} ${ansi.dim("·")} ${topicPart}${ansi.cyan(model)} ${ansi.dim("·")} ${pctBadge}${ansi.dim("]")} ${ansi.bold(ansi.cyan("›"))} `;
    },
    info(msg) {
      if (json || quiet) return;
      spinner.stop();
      outLn(ansi.cyan("• ") + ansi.dim(msg));
    },
    warn(msg) {
      if (json) return;
      spinner.stop();
      outLn(ansi.yellow("⚠ " + msg));
    },
    error(msg) {
      if (json) return;
      spinner.stop();
      outLn(ansi.red("✖ " + msg));
    },
    toolStart(name, summary) {
      if (json || quiet) return;
      spinner.stop();
      outLn(ansi.magenta(`  ┌─ ${name}`) + (summary ? ansi.dim(` ${summary}`) : ""));
    },
    toolResult(name, ok, summary, diff, elapsedMs = null) {
      if (json || quiet) return;
      spinner.stop();
      const badge = ok ? ansi.green("✓") : ansi.red("✗");
      const timeStr = elapsedMs !== null ? ansi.gray(` (${Math.round(elapsedMs)}ms)`) : "";
      outLn(ansi.magenta("  └─ ") + `${badge} ${ansi.dim(summary || name)}${timeStr}`);
      if (diff) {
        outLn(renderDiff(diff));
      }
    },
    turnFooter({ elapsedMs, approxTokens, ctxUsed, ctxBudget, modifiedCount }) {
      if (json || quiet) return;
      const sec = (elapsedMs / 1000).toFixed(1);
      const rate = elapsedMs > 50 ? Math.round((approxTokens * 1000) / elapsedMs) : 0;
      const parts = [
        `${sec}s`,
        approxTokens > 0 ? `~${approxTokens} tok${rate ? ` (${rate} tok/s)` : ""}` : null,
        contextBar(ctxUsed, ctxBudget),
        modifiedCount > 0 ? `${modifiedCount} file${modifiedCount === 1 ? "" : "s"} edited` : null,
      ].filter(Boolean);
      outLn(ansi.dim(`  ─ ${parts.join(" · ")}`));
    },
    modelsList(models, activeModel) {
      if (json) {
        outLn(JSON.stringify(models, null, 2));
        return;
      }
      if (!models || models.length === 0) {
        outLn(ansi.yellow("No models returned by endpoint. Check if the server is running."));
        return;
      }
      outLn(ansi.bold("Available models:"));
      models.forEach((m, idx) => {
        const num = ansi.dim(String(idx + 1).padStart(2, " ") + ".");
        const isActive = m.name === activeModel;
        const name = isActive ? ansi.green(ansi.bold(m.name)) : m.name;
        const size = m.sizeBytes
          ? ansi.dim(` (${(m.sizeBytes / (1024 * 1024 * 1024)).toFixed(1)} GB)`)
          : "";
        const badge = isActive ? ansi.green(" [active]") : "";
        outLn(`  ${num} ${name}${size}${badge}`);
      });
      outLn(ansi.dim("Tip: /model <number|name> to switch"));
    },
    sessionsList(sessions, activeSessionId) {
      if (json) {
        outLn(JSON.stringify(sessions, null, 2));
        return;
      }
      if (!sessions || sessions.length === 0) {
        outLn(ansi.yellow("No saved sessions found."));
        return;
      }
      outLn(ansi.bold("Recent sessions:"));
      sessions.forEach((s, idx) => {
        const num = ansi.dim(String(idx + 1).padStart(2, " ") + ".");
        const shortId = ansi.cyan(s.id.slice(0, 8));
        const isActive = s.id === activeSessionId;
        const badge = isActive ? ansi.green(" [active]") : "";
        const title = s.title ? ansi.dim(` — ${s.title.replace(/\s+/g, " ").slice(0, 48)}`) : "";
        outLn(`  ${num} ${shortId} ${ansi.bold(s.model)}${badge}${title}`);
      });
      outLn(ansi.dim("Tip: /resume <number|id> to switch session"));
    },
    topicsList(topics, activeTopic) {
      if (json) {
        outLn(JSON.stringify(topics, null, 2));
        return;
      }
      if (!topics || topics.length === 0) {
        outLn(ansi.yellow("No topics yet."));
        return;
      }
      outLn(ansi.bold("Topics:"));
      for (const t of topics) {
        const active = t.name === activeTopic ? ansi.green(" [active]") : "";
        outLn(`  ${ansi.cyan(t.name)} ${ansi.dim("(" + t.subject + ")")}${active}`);
      }
      outLn(ansi.dim("Tip: /topic <name> [general|coding|research|writing|data|study]"));
    },
    memoriesList(memories, activeTopic) {
      if (json) {
        outLn(JSON.stringify(memories, null, 2));
        return;
      }
      if (!memories || memories.length === 0) {
        outLn(ansi.yellow(`No memories for "${activeTopic}". Use /remember <key> = <value>`));
        return;
      }
      outLn(ansi.bold(`Memories (${activeTopic} + global):`));
      for (const m of memories) {
        outLn(`  ${ansi.dim("#" + m.id)} ${ansi.cyan("[" + m.topic + "]")} ${ansi.bold(m.key)} = ${m.value}`);
      }
    },
    tasksList(tasks, activeTopic) {
      if (json) {
        outLn(JSON.stringify(tasks, null, 2));
        return;
      }
      if (!tasks || tasks.length === 0) {
        outLn(ansi.yellow(`No tasks in "${activeTopic}". Use /task add <title>`));
        return;
      }
      outLn(ansi.bold(`Tasks (${activeTopic}):`));
      for (const t of tasks) {
        const icon =
          t.status === "done"
            ? ansi.green("✓")
            : t.status === "doing"
            ? ansi.cyan("◐")
            : t.status === "blocked"
            ? ansi.red("✖")
            : ansi.dim("○");
        const title = t.status === "done" ? ansi.dim(t.title) : t.title;
        outLn(`  ${icon} ${ansi.dim("#" + t.id)} ${title} ${ansi.dim("[" + t.status + "]")}`);
      }
    },
    helpTable() {
      const section = (title, rows) => {
        outLn(ansi.bold(ansi.cyan(title)));
        for (const [cmd, desc] of rows) {
          outLn(`  ${ansi.bold(cmd.padEnd(26, " "))} ${ansi.dim(desc)}`);
        }
      };
      section("Models & Config", [
        ["/plan, /build, /ask", "Switch agent mode (or press Shift+Tab)"],
        ["/models (/ms)", "List models from active provider"],
        ["/model (/m) <num|name>", "Switch model, provider:model, or /models index"],
        ["/think (/t)", "Toggle <think> reasoning display"],
        ["/budget <tokens>", "Set context token budget live"],
        ["/save [project]", "Save config to ~/.mahuu/config.json or .mahuu.json"],
      ]);
      outLn("");
      section("Sessions & History", [
        ["/status (/s)", "Show session, token usage, modified files, RSS"],
        ["/sessions", "List recent sessions"],
        ["/resume <num|id>", "Switch to a saved session"],
        ["/retry", "Re-run the last user prompt"],
        ["/rewind", "Interactive rewind menu (or Esc×2 on empty line)"],
        ["/compact", "Summarize older history"],
        ["/tree", "Show conversation node tree"],
        ["/branch <node_id>", "Branch/rewind head to <node_id>"],
        ["/clear", "Start a new session"],
      ]);
      outLn("");
      section("Files, Shell & UI", [
        ["/read <path> [s] [e]", "View file with line:hash prefixes"],
        ["/files", "List files edited in this session"],
        ["/undo (/u)", "Restore last file edit/write snapshot"],
        ["/diff", "Run git diff in workspace"],
        ["/verify [cmd]", "Set or run verification command"],
        ["/map", "Print workspace repo map"],
        ["/web (/w) <query>", "Search the web (DuckDuckGo / SearXNG / Tavily / Brave)"],
        ["/fetch <url>", "Fetch a webpage and extract readable text"],
        ["/clear-screen (/cls)", "Clear terminal and redraw banner"],
        ["/help (/h), /exit (/q)", "Show help or quit"],
      ]);
      outLn("");
      section("Cowork: Topics, Memory & Tasks", [
        ["/topics", "List all tracked topics/projects"],
        ["/topic <name> [subject]", "Switch/create topic (general|coding|research|writing|data|study)"],
        ["/memory (/mem)", "Show memories for active topic + global"],
        ["/remember <k> = <v>", "Save a persistent memory fact"],
        ["/forget <id|key>", "Delete a memory entry"],
        ["/tasks (/td)", "Show task checklist for active topic"],
        ["/task add|done|doing|rm", "Manage tasks directly"],
        ["/schedule <spec> <prompt>", "Schedule recurring prompt via ff.cron"],
      ]);
      outLn("");
      section("Prompt Shortcuts", [
        ["@path/to/file[:s-e]", "Attach file (or line range) directly into prompt"],
        ["!<cmd>", "Run shell command directly (no LLM call)"],
        ["!!<cmd>", "Run shell command and attach output for next turn"],
        ["\\ at EOL or \"\"\"", "Enter multi-line prompt"],
      ]);
    },
    createPrinter() {
      return new StreamPrinter({
        showThinking: ui.showThinking,
        enabled: !json && !quiet,
        spinner,
      });
    },
  };

  return ui;
}

/**
 * Buffered async line reader over Fairyfly's process.stdin.read() (64 KiB chunks).
 */
export function createLineReader() {
  const decoder = new TextDecoder();
  let buffer = "";
  let eof = false;

  return {
    async readLine(promptStr = "") {
      if (promptStr) out(promptStr);
      while (true) {
        const nl = buffer.indexOf("\n");
        if (nl !== -1) {
          const line = buffer.slice(0, nl).replace(/\r$/, "");
          buffer = buffer.slice(nl + 1);
          return line;
        }
        if (eof) {
          if (buffer.length > 0) {
            const rest = buffer;
            buffer = "";
            return rest.replace(/\r$/, "");
          }
          return null;
        }
        const chunk = process.stdin.isTTY
          ? process.stdin.readSync()
          : await process.stdin.read();
        if (chunk === null) {
          eof = true;
          continue;
        }
        buffer += decoder.decode(chunk);
      }
    },
  };
}
