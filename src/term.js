import { ansi, out, outLn } from "./ui.js";

let savedStty = null;
const decoder = new TextDecoder();
const STTY_CMD = process.platform === "darwin" ? "stty -f /dev/tty" : "stty -F /dev/tty";

export function initTty() {
  if (!process.stdin.isTTY || savedStty !== null) return;
  try {
    const res = child_process.execSync(`${STTY_CMD} -g`);
    if (res.code === 0 && res.stdout) {
      savedStty = res.stdout.trim();
    }
  } catch (_) {}
}

export function restoreTty() {
  if (!process.stdin.isTTY || !savedStty) return;
  try {
    child_process.execSync(`${STTY_CMD} ${savedStty}`);
  } catch (_) {}
}

function setRawBlocking() {
  if (!process.stdin.isTTY) return false;
  initTty();
  try {
    const res = child_process.execSync(`${STTY_CMD} -icanon -echo -isig min 1 time 0`);
    return res.code === 0;
  } catch (_) {
    return false;
  }
}

function setRawNonBlocking() {
  if (!process.stdin.isTTY) return false;
  initTty();
  try {
    const res = child_process.execSync(`${STTY_CMD} -icanon -echo -isig min 0 time 0`);
    return res.code === 0;
  } catch (_) {
    return false;
  }
}

/**
 * Watches for double-Esc (within 800ms) or Ctrl+C while a turn is running.
 */
export function startInterruptWatcher({ onFirstEsc, onInterrupt } = {}) {
  if (!process.stdin.isTTY || !setRawNonBlocking()) {
    return { stop() {}, pause() {}, resume() {} };
  }

  let active = true;
  let paused = false;
  let lastEscMs = 0;
  let interrupted = false;

  let timer = null;
  const clearPoll = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const stop = () => {
    if (!active) return;
    active = false;
    clearPoll();
    restoreTty();
  };

  const tick = () => {
    timer = null;
    if (!active || paused || interrupted) return;
    let chunk;
    try {
      chunk = process.stdin.readSync();
    } catch (_) {
      if (active && !paused && !interrupted) timer = setTimeout(tick, 50);
      return;
    }
    if (chunk && chunk.length > 0) {
      if (chunk.includes(3)) {
        interrupted = true;
        if (onInterrupt) onInterrupt("ctrl_c");
        return;
      }
      if (chunk.length === 1 && chunk[0] === 0x1b) {
        const now = Date.now();
        if (now - lastEscMs <= 800) {
          interrupted = true;
          if (onInterrupt) onInterrupt("esc_x2");
          return;
        }
        lastEscMs = now;
        if (onFirstEsc) onFirstEsc();
      } else {
        lastEscMs = 0;
      }
    }
    if (active && !paused && !interrupted) {
      timer = setTimeout(tick, 50);
    }
  };

  timer = setTimeout(tick, 50);

  return {
    pause() {
      paused = true;
      clearPoll();
      restoreTty();
    },
    resume() {
      if (!active) return;
      lastEscMs = 0;
      if (setRawNonBlocking()) {
        paused = false;
        clearPoll();
        timer = setTimeout(tick, 50);
      }
    },
    stop,
  };
}

/**
 * Interactive choice selector for ask_user / rewind / ASK-mode confirmations.
 */
export async function selectOption({ title, options = [], allowCustom = true } = {}) {
  if (!process.stdin.isTTY) return null;

  const items = [...options];
  if (allowCustom) items.push("Other (type custom answer)");
  if (items.length === 0) return null;

  let cursor = 0;

  const renderMenu = (firstRender = false) => {
    if (!firstRender) {
      // Move cursor up to redraw options
      out(`\x1b[${items.length + 1}A`);
    }
    outLn(`\r\x1b[2K${ansi.bold(ansi.cyan("? "))}${ansi.bold(title)}`);
    for (let i = 0; i < items.length; i++) {
      const prefix = i === cursor ? ansi.cyan("  ▸ ") : "    ";
      const num = ansi.dim(`${i + 1}. `);
      const label = i === cursor ? ansi.bold(items[i]) : ansi.dim(items[i]);
      outLn(`\r\x1b[2K${prefix}${num}${label}`);
    }
  };

  setRawBlocking();
  let chosenIndex = -1;
  try {
    renderMenu(true);
    while (true) {
      const chunk = process.stdin.readSync();
      if (!chunk || chunk.length === 0) break;
      const s = decoder.decode(chunk);

      if (s === "\r" || s === "\n") {
        chosenIndex = cursor;
        break;
      }
      if (chunk.length === 1 && (chunk[0] === 0x1b || chunk[0] === 3)) {
        chosenIndex = -1;
        break;
      }
      if (s === "\x1b[A" || s === "k") {
        cursor = (cursor - 1 + items.length) % items.length;
        renderMenu(false);
        continue;
      }
      if (s === "\x1b[B" || s === "j") {
        cursor = (cursor + 1) % items.length;
        renderMenu(false);
        continue;
      }
      if (/^[1-9]$/.test(s)) {
        const idx = Number(s) - 1;
        if (idx < items.length) {
          chosenIndex = idx;
          break;
        }
      }
    }
  } finally {
    restoreTty();
  }

  if (chosenIndex === -1) {
    outLn(ansi.dim("  (cancelled)"));
    return null;
  }

  const picked = items[chosenIndex];
  if (allowCustom && chosenIndex === items.length - 1) {
    out(ansi.cyan("  ✎ Answer: "));
    const chunk = process.stdin.readSync();
    if (!chunk) return null;
    return decoder.decode(chunk).replace(/[\r\n]+$/, "").trim() || null;
  }

  outLn(ansi.dim(`  ✓ Selected: ${picked}`));
  return picked;
}

/**
 * Interactive raw-key line editor with:
 * - Left/Right/Home/End/Backspace/Delete/Ctrl+U/Ctrl+K
 * - Up/Down command history
 * - Tab slash-command autocomplete
 * - Shift+Tab mode cycling (\x1b[Z)
 * - Double-Esc on empty line -> { type: "rewind" }
 */
export async function readInteractiveLine({
  getPrompt,
  history = [],
  completions = [],
  onShiftTab = null,
} = {}) {
  if (!process.stdin.isTTY) {
    // Fallback for non-TTY
    out(getPrompt());
    const chunk = process.stdin.readSync();
    if (!chunk) return null;
    return decoder.decode(chunk).replace(/\r?\n$/, "");
  }

  let line = "";
  let cursor = 0;
  let histIdx = history.length;
  let savedDraft = "";
  let lastEscMs = 0;

  const redraw = () => {
    const promptStr = getPrompt();
    const tailMove = line.length - cursor;
    out(`\r\x1b[2K${promptStr}${line}`);
    if (tailMove > 0) {
      out(`\x1b[${tailMove}D`);
    }
  };

  setRawBlocking();
  try {
    redraw();
    while (true) {
      const chunk = process.stdin.readSync();
      if (!chunk || chunk.length === 0) return null;

      // Single-byte control keys
      if (chunk.length === 1) {
        const b = chunk[0];
        if (b === 0x0d || b === 0x0a) {
          out("\n");
          return line;
        }
        if (b === 0x04 && line.length === 0) {
          // Ctrl+D on empty line -> EOF
          out("\n");
          return null;
        }
        if (b === 0x03) {
          // Ctrl+C
          if (line.length > 0) {
            line = "";
            cursor = 0;
            redraw();
          } else {
            out("\n");
            return { type: "ctrl_c" };
          }
          continue;
        }
        if (b === 0x1b) {
          // Raw Esc
          const now = Date.now();
          if (line.length === 0 && now - lastEscMs <= 800) {
            out("\n");
            return { type: "rewind" };
          }
          lastEscMs = now;
          if (line.length > 0) {
            line = "";
            cursor = 0;
            redraw();
          }
          continue;
        }
        if (b === 0x7f || b === 0x08) {
          // Backspace
          if (cursor > 0) {
            line = line.slice(0, cursor - 1) + line.slice(cursor);
            cursor--;
            redraw();
          }
          continue;
        }
        if (b === 0x01) {
          // Ctrl+A (Home)
          cursor = 0;
          redraw();
          continue;
        }
        if (b === 0x05) {
          // Ctrl+E (End)
          cursor = line.length;
          redraw();
          continue;
        }
        if (b === 0x15) {
          // Ctrl+U (clear line)
          line = "";
          cursor = 0;
          redraw();
          continue;
        }
        if (b === 0x0b) {
          // Ctrl+K (kill to end)
          line = line.slice(0, cursor);
          redraw();
          continue;
        }
        if (b === 0x09) {
          // Tab autocomplete for /commands
          if (line.startsWith("/") && !line.includes(" ")) {
            const matches = completions.filter((c) => c.startsWith(line.toLowerCase()));
            if (matches.length === 1) {
              line = matches[0] + " ";
              cursor = line.length;
              redraw();
            } else if (matches.length > 1) {
              outLn("");
              outLn(ansi.dim("  " + matches.join("  ")));
              redraw();
            }
          }
          continue;
        }
      }

      const str = decoder.decode(chunk);

      // Escape sequences
      if (str === "\x1b[Z") {
        // Shift+Tab -> cycle mode
        if (onShiftTab) onShiftTab();
        redraw();
        continue;
      }
      if (str === "\x1b[A") {
        // Up arrow -> older history
        if (history.length > 0 && histIdx > 0) {
          if (histIdx === history.length) savedDraft = line;
          histIdx--;
          line = history[histIdx];
          cursor = line.length;
          redraw();
        }
        continue;
      }
      if (str === "\x1b[B") {
        // Down arrow -> newer history
        if (histIdx < history.length) {
          histIdx++;
          line = histIdx === history.length ? savedDraft : history[histIdx];
          cursor = line.length;
          redraw();
        }
        continue;
      }
      if (str === "\x1b[D") {
        if (cursor > 0) {
          cursor--;
          redraw();
        }
        continue;
      }
      if (str === "\x1b[C") {
        if (cursor < line.length) {
          cursor++;
          redraw();
        }
        continue;
      }
      if (str === "\x1b[H" || str === "\x1b[1~") {
        cursor = 0;
        redraw();
        continue;
      }
      if (str === "\x1b[F" || str === "\x1b[4~") {
        cursor = line.length;
        redraw();
        continue;
      }
      if (str === "\x1b[3~") {
        if (cursor < line.length) {
          line = line.slice(0, cursor) + line.slice(cursor + 1);
          redraw();
        }
        continue;
      }
      if (str.startsWith("\x1b")) {
        // Ignore unknown escape sequences
        continue;
      }

      // Printable text (handles multi-char paste and buffered keystrokes)
      const tabIdx = str.indexOf("\t");
      const crIdx = str.indexOf("\r");
      const lfIdx = str.indexOf("\n");
      const eolIdx = crIdx >= 0 && lfIdx >= 0 ? Math.min(crIdx, lfIdx) : Math.max(crIdx, lfIdx);

      if (tabIdx !== -1 && (eolIdx === -1 || tabIdx < eolIdx)) {
        const beforeTab = str.slice(0, tabIdx).replace(/[\x00-\x1f\x7f]/g, "");
        const candidate = line.slice(0, cursor) + beforeTab + line.slice(cursor);
        if (candidate.startsWith("/") && !candidate.includes(" ")) {
          line = candidate;
          cursor = line.length;
          const matches = completions.filter((c) => c.startsWith(line.toLowerCase()));
          if (matches.length === 1) {
            line = matches[0] + " ";
            cursor = line.length;
          }
          redraw();
          if (eolIdx !== -1) {
            out("\n");
            return line;
          }
          continue;
        }
      }

      const printable = str.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
      if (printable.includes("\n") || str.includes("\r")) {
        const clean = printable.replace(/\r/g, "");
        const nl = clean.indexOf("\n");
        const before = nl >= 0 ? clean.slice(0, nl) : clean;
        line = line.slice(0, cursor) + before + line.slice(cursor);
        out(`\r\x1b[2K${getPrompt()}${line}\n`);
        return line;
      }
      if (printable.length > 0) {
        line = line.slice(0, cursor) + printable + line.slice(cursor);
        cursor += printable.length;
        redraw();
      }
    }
  } finally {
    restoreTty();
  }
}
