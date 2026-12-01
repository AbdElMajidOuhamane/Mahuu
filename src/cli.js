import { VERSION, PROVIDERS, loadConfig, resolveProviderPreset, fetchAvailableModels, saveConfig } from "./config.js";
import { createUI, createLineReader, clearScreen, outLn, ansi } from "./ui.js";
import { expandFileMentions, resolveCommandAlias, suggestCommand, SLASH_COMMANDS } from "./commands.js";
import {
  initTty,
  restoreTty,
  startInterruptWatcher,
  selectOption,
  readInteractiveLine,
} from "./term.js";
import { createStore } from "./store.js";
import { Agent } from "./agent.js";
import { startServer } from "./server.js";
import { estimateMessagesTokens } from "./context.js";

const FF_VALUE_FLAGS = new Set([
  "--max-heap",
  "--worker-heap",
  "--max-stack",
  "--cpu-budget",
  "--wall-timeout",
  "--max-log-bytes",
  "--env-file",
]);

function isFairyflyFlag(arg) {
  return (
    arg.startsWith("--allow-") ||
    arg.startsWith("--deny-") ||
    arg === "--simple-sandbox" ||
    FF_VALUE_FLAGS.has(arg.split("=")[0])
  );
}

export function parseArgs(argv) {
  const opts = {
    prompt: "",
    continueSession: false,
    resumeId: "",
    servePort: 0,
    json: false,
    help: false,
    version: false,
  };
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (isFairyflyFlag(a)) {
      if (!a.includes("=") && FF_VALUE_FLAGS.has(a) && i + 1 < argv.length) {
        i++;
      }
      continue;
    }

    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "-v" || a === "--version") opts.version = true;
    else if (a === "-c" || a === "--continue") opts.continueSession = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--think") opts.think = true;
    else if (a === "--plan") opts.mode = "plan";
    else if (a === "--mode") opts.mode = argv[++i] || "build";
    else if (a.startsWith("--mode=")) opts.mode = a.slice(7);
    else if (a === "--topic") opts.topic = argv[++i] || "default";
    else if (a.startsWith("--topic=")) opts.topic = a.slice(8);
    else if (a === "--no-repomap") opts.repomap = false;
    else if (a === "-p" || a === "--prompt") opts.prompt = argv[++i] || "";
    else if (a.startsWith("--prompt=")) opts.prompt = a.slice(9);
    else if (a === "--provider") opts.provider = argv[++i] || "";
    else if (a.startsWith("--provider=")) opts.provider = a.slice(11);
    else if (a === "--model" || a === "-m") opts.model = argv[++i] || "";
    else if (a.startsWith("--model=")) opts.model = a.slice(8);
    else if (a === "--base-url") opts.baseUrl = argv[++i] || "";
    else if (a.startsWith("--base-url=")) opts.baseUrl = a.slice(11);
    else if (a === "--api-key") opts.apiKey = argv[++i] || "";
    else if (a.startsWith("--api-key=")) opts.apiKey = a.slice(10);
    else if (a === "--context-budget") opts.contextBudget = Number(argv[++i]);
    else if (a.startsWith("--context-budget=")) opts.contextBudget = Number(a.slice(17));
    else if (a === "--verify") opts.verifyCmd = argv[++i] || "";
    else if (a.startsWith("--verify=")) opts.verifyCmd = a.slice(9);
    else if (a === "--resume") opts.resumeId = argv[++i] || "";
    else if (a.startsWith("--resume=")) opts.resumeId = a.slice(9);
    else if (a === "--serve") opts.servePort = Number(argv[++i]) || 4040;
    else if (a.startsWith("--serve=")) opts.servePort = Number(a.slice(8)) || 4040;
    else if (a === "--tool-format") opts.toolFormat = argv[++i] || "auto";
    else if (a.startsWith("--tool-format=")) opts.toolFormat = a.slice(14);
    else if (!a.startsWith("-")) positional.push(a);
  }

  if (!opts.prompt && positional.length > 0) {
    opts.prompt = positional.join(" ");
  }
  return opts;
}

function printHelp() {
  outLn(`Mahuu v${VERSION} — lightweight AI coding harness on Fairyfly

Usage:
  mahuu [options] [prompt]

Options:
  -p, --prompt <text>       Run a single prompt headlessly and exit
  --provider <name>         Provider: ${Object.keys(PROVIDERS).join(", ")}
  -m, --model <name>        Model ID (e.g. qwen3.5:4b, claude-sonnet-4-20250514)
  --base-url <url>          Override OpenAI/Anthropic base URL
  --api-key <key>           API key (or set OPENAI_API_KEY / ANTHROPIC_API_KEY / etc.)
  --context-budget <tokens> Context token budget (default: 12000)
  --verify <cmd>            Auto-run verification command after edits (e.g. "npm test")
  --tool-format <mode>      Tool mode: auto | native | xml (default: auto)
  --think                   Allow <think> reasoning display
  --no-repomap              Disable workspace repo map injection
  -c, --continue            Resume most recent session in current directory
  --resume <id>             Resume a specific session ID
  --serve <port>            Start local HTTP JSON API server (default port 4040)
  --json                    Emit structured JSON in headless mode
  -h, --help                Show this help
  -v, --version             Show version

Interactive slash commands:
  /help                     Show slash commands
  /models                   List available models from current provider
  /model [provider:]<name>  Switch model, provider, or /models number
  /think                    Toggle <think> reasoning display
  /status                   Show session, tokens, modified files, RSS memory
  /compact                  Compact conversation history
  /clear                    Start a fresh session
  /tree                     Show session conversation tree
  /branch <node_id>         Switch conversation head to an earlier node
  /undo                     Undo last file edit/write snapshot
  /diff                     Show git diff in workspace
  /verify [cmd]             Set or run verification command
  /map                      Print workspace repo map
  /exit                     Exit Mahuu`);
}

async function readAllStdin() {
  const decoder = new TextDecoder();
  let out = "";
  while (true) {
    const chunk = await process.stdin.read();
    if (chunk === null) break;
    out += decoder.decode(chunk);
  }
  return out.trim();
}

let cachedModels = [];
let cachedSessions = [];

async function handleSlashCommand(line, { agent, store, config, ui, cwd }) {
  const parts = line.trim().split(/\s+/);
  const rawCmd = parts[0].toLowerCase();
  const cmd = resolveCommandAlias(rawCmd);
  const rest = line.trim().slice(parts[0].length).trim();

  if (cmd === "/exit") {
    return "exit";
  }

  if (cmd === "/plan" || cmd === "/build" || cmd === "/ask") {
    const m = agent.setMode(cmd.slice(1));
    ui.info(`Mode: ${m.toUpperCase()}`);
    return "handled";
  }

  if (cmd === "/mode") {
    if (!rest) {
      ui.info(`Current mode: ${agent.mode.toUpperCase()} (use /plan, /build, /ask, or Shift+Tab)`);
    } else {
      const m = agent.setMode(rest);
      ui.info(`Mode: ${m.toUpperCase()}`);
    }
    return "handled";
  }

  if (cmd === "/rewind") {
    return { type: "rewind" };
  }

  if (cmd === "/topics") {
    ui.topicsList(store.listTopics(), agent.topic);
    return "handled";
  }

  if (cmd === "/topic") {
    if (!rest) {
      const t = store.getTopic(agent.topic);
      ui.info(`Active topic: ${agent.topic} (${t?.subject || "general"})`);
      return "handled";
    }
    const [tName, tSubject] = rest.split(/\s+/);
    agent.setTopic(tName, tSubject || null);
    const t = store.getTopic(agent.topic);
    ui.info(`Topic: ${agent.topic} (${t?.subject || "general"})`);
    return "handled";
  }

  if (cmd === "/memory") {
    ui.memoriesList(store.listMemories({ topic: agent.topic, limit: 25 }), agent.topic);
    return "handled";
  }

  if (cmd === "/remember") {
    if (!rest) {
      ui.warn("Usage: /remember <key> = <value>  (or /remember <fact>)");
      return "handled";
    }
    const eqIdx = rest.indexOf("=");
    let key, value;
    if (eqIdx !== -1) {
      key = rest.slice(0, eqIdx).trim();
      value = rest.slice(eqIdx + 1).trim();
    } else {
      key = `note_${Date.now().toString(36).slice(-4)}`;
      value = rest.trim();
    }
    const row = store.saveMemory({ topic: agent.topic, key, value });
    ui.info(`Remembered [${row.topic}] ${row.key} = ${row.value}`);
    return "handled";
  }

  if (cmd === "/forget") {
    if (!rest) {
      ui.warn("Usage: /forget <id|key>");
      return "handled";
    }
    const n = store.deleteMemory(rest, agent.topic);
    ui.info(`Deleted ${n} memory entry.`);
    return "handled";
  }

  if (cmd === "/tasks") {
    ui.tasksList(store.listTasks({ topic: agent.topic }), agent.topic);
    return "handled";
  }

  if (cmd === "/task") {
    const [sub, ...argParts] = rest.split(/\s+/);
    const arg = argParts.join(" ").trim();
    if (sub === "add" && arg) {
      const t = store.addTask({ topic: agent.topic, title: arg });
      ui.info(`Added task #${t.id}: ${t.title}`);
    } else if ((sub === "done" || sub === "doing" || sub === "blocked" || sub === "todo") && /^\d+$/.test(arg)) {
      const t = store.updateTask(Number(arg), { status: sub });
      ui.info(t ? `Task #${t.id} -> ${t.status}` : `Task #${arg} not found`);
    } else if ((sub === "rm" || sub === "delete") && /^\d+$/.test(arg)) {
      const n = store.deleteTask(Number(arg));
      ui.info(`Deleted ${n} task.`);
    } else {
      ui.warn("Usage: /task add <title> | /task done <id> | /task doing <id> | /task rm <id>");
    }
    return "handled";
  }

  if (cmd === "/schedule") {
    const m = rest.match(/^(\S+)\s+([\s\S]+)$/);
    if (!m) {
      ui.warn("Usage: /schedule <@every 5m|cron> <prompt>");
      return "handled";
    }
    const [, spec, jobPrompt] = m;
    const jobName = `mahuu_${Date.now().toString(36)}`;
    try {
      ff.cron(jobName, spec, async () => {
        ui.info(`[cron:${jobName}] running scheduled task...`);
        await agent.runTurn(jobPrompt);
      });
      ui.info(`Scheduled "${jobPrompt.slice(0, 40)}" (${spec})`);
    } catch (err) {
      ui.error(`Schedule failed: ${err?.message || String(err)}`);
    }
    return "handled";
  }

  if (cmd === "/help") {
    ui.helpTable();
    return "handled";
  }

  if (cmd === "/clear-screen") {
    clearScreen();
    ui.banner({
      version: VERSION,
      model: config.model,
      provider: config.provider,
      think: config.think,
      cwd,
      sessionId: agent.session.id,
      contextBudget: config.contextBudget,
      repoFiles: agent.repoMapInfo.fileCount,
    });
    return "handled";
  }

  if (cmd === "/models") {
    ui.startSpinner("fetching models...");
    cachedModels = await fetchAvailableModels(config);
    ui.stopSpinner();
    ui.modelsList(cachedModels, config.model);
    return "handled";
  }

  if (cmd === "/think") {
    config.think = !config.think;
    ui.showThinking = config.think;
    ui.info(`Thinking display: ${config.think ? "on" : "off"}`);
    return "handled";
  }

  if (cmd === "/budget") {
    const n = Number(rest);
    if (!Number.isFinite(n) || n < 1000) {
      ui.warn(`Usage: /budget <tokens> (min 1000). Current: ${config.contextBudget}`);
      return "handled";
    }
    config.contextBudget = Math.floor(n);
    ui.info(`Context budget set to ${config.contextBudget} tokens`);
    return "handled";
  }

  if (cmd === "/save") {
    const scope = rest.toLowerCase() === "project" ? "project" : "global";
    const path = saveConfig(config, scope, cwd);
    ui.info(`Saved config to ${path}`);
    return "handled";
  }

  if (cmd === "/sessions") {
    cachedSessions = store.listSessions(15);
    ui.sessionsList(cachedSessions, agent.session.id);
    return "handled";
  }

  if (cmd === "/resume") {
    if (!rest) {
      ui.warn("Usage: /resume <number|session_id>");
      return "handled";
    }
    let target = null;
    if (/^\d+$/.test(rest)) {
      if (cachedSessions.length === 0) cachedSessions = store.listSessions(15);
      const idx = Number(rest) - 1;
      if (idx >= 0 && idx < cachedSessions.length) target = cachedSessions[idx];
    } else {
      target = store.getSession(rest);
      if (!target) {
        const list = store.listSessions(50);
        target = list.find((s) => s.id.startsWith(rest)) || null;
      }
    }
    if (!target) {
      ui.error(`Session not found: ${rest}`);
      return "handled";
    }
    agent.session = target;
    ui.info(`Resumed session ${target.id.slice(0, 8)} (${target.model})`);
    return "new_session";
  }

  if (cmd === "/read") {
    if (!rest) {
      ui.warn("Usage: /read <path> [start_line] [end_line]");
      return "handled";
    }
    const [filePath, sLine, eLine] = rest.split(/\s+/);
    const res = await agent.toolbox.execute("read", {
      path: filePath,
      start_line: sLine ? Number(sLine) : undefined,
      end_line: eLine ? Number(eLine) : undefined,
    });
    outLn(res.output);
    return "handled";
  }

  if (cmd === "/files") {
    const snaps = store.listSnapshots(agent.session.id);
    const modified = [...agent.modifiedFiles];
    outLn(`Modified this session (${modified.length}): ${modified.length ? modified.join(", ") : "(none)"}`);
    outLn(`Saved undo snapshots: ${snaps.length}`);
    return "handled";
  }

  if (cmd === "/retry") {
    const nodes = store.getTree(agent.session.id);
    const lastUser = [...nodes].reverse().find((n) => n.role === "user");
    if (!lastUser) {
      ui.warn("No previous user prompt to retry.");
      return "handled";
    }
    const fullNode = store.getNode(lastUser.id);
    if (fullNode && fullNode.parent_id) {
      store.branchTo(agent.session.id, fullNode.parent_id);
    } else {
      store.db.exec("UPDATE sessions SET head_node_id = NULL WHERE id = ?", [agent.session.id]);
    }
    ui.info("Retrying last prompt...");
    return { type: "retry", prompt: fullNode ? fullNode.content : "" };
  }

  if (cmd === "/model") {
    if (!rest) {
      outLn(`Current: ${config.provider}:${config.model} (${config.baseUrl})`);
      return "handled";
    }
    if (/^\d+$/.test(rest) && cachedModels.length > 0) {
      const idx = Number(rest) - 1;
      if (idx >= 0 && idx < cachedModels.length) {
        config.model = cachedModels[idx].name;
        store.updateSessionMeta(agent.session.id, { provider: config.provider, model: config.model });
        ui.info(`Switched to ${config.provider}:${config.model}`);
        return "handled";
      }
    }
    if (rest.includes(":") && PROVIDERS[rest.split(":")[0].toLowerCase()]) {
      const [prov, ...modelParts] = rest.split(":");
      const preset = resolveProviderPreset(prov, config);
      config.provider = preset.provider;
      config.baseUrl = preset.baseUrl;
      config.protocol = preset.protocol;
      config.model = modelParts.join(":") || preset.model;
    } else {
      config.model = rest;
    }
    store.updateSessionMeta(agent.session.id, { provider: config.provider, model: config.model });
    ui.info(`Switched to ${config.provider}:${config.model}`);
    return "handled";
  }

  if (cmd === "/status") {
    const msgs = store.getPathToHead(agent.session.id);
    const estTok = estimateMessagesTokens(msgs);
    const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
    outLn(
      [
        `session : ${agent.session.id}`,
        `model   : ${config.provider}:${config.model}`,
        `messages: ${msgs.length} (~${estTok} / ${config.contextBudget} tokens)`,
        `modified: ${agent.modifiedFiles.size ? [...agent.modifiedFiles].join(", ") : "(none)"}`,
        `verify  : ${agent.verifyCmd || "(none)"}`,
        `rss     : ${rssMb} MB`,
      ].join("\n")
    );
    return "handled";
  }

  if (cmd === "/tree") {
    const nodes = store.getTree(agent.session.id);
    const s = store.getSession(agent.session.id);
    for (const n of nodes) {
      const mark = n.id === s.head_node_id ? ansi.green("●") : ansi.dim("○");
      const preview = (n.preview || "").replace(/\s+/g, " ");
      outLn(`${mark} ${ansi.cyan(n.id)} [${n.role}${n.tool_name ? ":" + n.tool_name : ""}] ${ansi.dim(preview)}`);
    }
    return "handled";
  }

  if (cmd === "/branch") {
    if (!rest) {
      ui.warn("Usage: /branch <node_id>");
      return "handled";
    }
    const node = store.branchTo(agent.session.id, rest);
    if (!node) ui.error(`Node not found: ${rest}`);
    else ui.info(`Branched head to ${node.id} (${node.role})`);
    return "handled";
  }

  if (cmd === "/undo") {
    const res = store.popLastSnapshot(agent.session.id);
    if (!res) ui.warn("No snapshots to undo.");
    else ui.info(`${res.restored ? "Restored" : "Removed"} ${res.path}`);
    return "handled";
  }

  if (cmd === "/diff") {
    const res = await agent.toolbox.execute("bash", { command: "git diff" });
    outLn(res.output);
    return "handled";
  }

  if (cmd === "/verify") {
    if (rest) {
      agent.verifyCmd = rest;
      ui.info(`Verify command set to: ${rest}`);
    } else if (!agent.verifyCmd) {
      ui.warn("No verify command set. Usage: /verify <cmd>");
      return "handled";
    }
    const res = await agent.toolbox.execute("bash", { command: agent.verifyCmd });
    outLn(res.output);
    return "handled";
  }

  if (cmd === "/map") {
    const map = agent.refreshRepoMap();
    outLn(map.text || "(empty workspace)");
    return "handled";
  }

  if (cmd === "/web") {
    if (!rest) {
      ui.warn("Usage: /web <query>");
      return "handled";
    }
    ui.startSpinner(`searching "${rest.slice(0, 40)}"...`);
    const res = await agent.toolbox.execute("web_search", { query: rest });
    ui.stopSpinner();
    outLn(res.output);
    return "handled";
  }

  if (cmd === "/fetch") {
    if (!rest) {
      ui.warn("Usage: /fetch <url>");
      return "handled";
    }
    ui.startSpinner(`fetching ${rest.slice(0, 50)}...`);
    const res = await agent.toolbox.execute("web_fetch", { url: rest });
    ui.stopSpinner();
    outLn(res.output);
    return "handled";
  }

  if (cmd === "/compact") {
    const res = await agent.compactNow();
    ui.info(`Compacted working view: ${res.before} -> ${res.after} messages`);
    return "handled";
  }

  if (cmd === "/clear") {
    const next = store.createSession({
      cwd,
      provider: config.provider,
      model: config.model,
    });
    agent.session = next;
    agent.toolbox = agent.toolbox; // rebind via new Agent
    ui.info(`Started new session ${next.id.slice(0, 8)}`);
    return "new_session";
  }

  const suggestion = suggestCommand(rawCmd);
  ui.warn(`Unknown command: ${rawCmd}.${suggestion ? ` Did you mean ${suggestion}?` : ""} Try /help`);
  return "handled";
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.version) {
    outLn(`Mahuu ${VERSION}`);
    process.exit(0);
  }
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const cwd = process.cwd();
  const config = loadConfig(opts, cwd);
  const store = createStore(`${cwd}/.mahuu/mahuu.db`);

  let session = null;
  if (opts.resumeId) {
    session = store.getSession(opts.resumeId);
    if (!session) {
      outLn(`Session not found: ${opts.resumeId}`);
      store.close();
      process.exit(1);
    }
  } else if (opts.continueSession) {
    session = store.getLatestSession(cwd);
  }
  if (!session) {
    session = store.createSession({
      cwd,
      provider: config.provider,
      model: config.model,
    });
  }

  const ui = createUI({
    json: opts.json,
    showThinking: config.think,
  });

  if (opts.servePort > 0) {
    const server = startServer({ port: opts.servePort, config, store, cwd });
    process.once("SIGINT", async () => {
      await server.close();
      store.close();
      process.exit(0);
    });
    return;
  }

  let agent = new Agent({ config, store, session, cwd, ui });

  // Headless one-shot mode (-p or piped stdin)
  let headlessPrompt = opts.prompt;
  if (!headlessPrompt && !process.stdin.isTTY) {
    headlessPrompt = await readAllStdin();
    if (!headlessPrompt) {
      outLn('No input on stdin. Run in a terminal for interactive mode, or pass -p "<prompt>".');
      store.close();
      process.exit(0);
    }
  }

  if (headlessPrompt) {
    try {
      const result = await agent.runTurn(headlessPrompt);
      if (opts.json) {
        outLn(JSON.stringify(result, null, 2));
      }
      store.close();
      process.exit(0);
    } catch (err) {
      if (opts.json) {
        outLn(JSON.stringify({ error: err?.message || String(err) }));
      } else {
        ui.error(err?.message || String(err));
      }
      store.close();
      process.exit(1);
    }
  }

  // Interactive REPL
  initTty();
  let activeAbort = null;
  let activeWatcher = null;

  const interactiveAskUser = async ({ question, options }) => {
    ui.stopSpinner();
    if (activeWatcher) activeWatcher.pause();
    try {
      return await selectOption({
        title: question,
        options: options && options.length > 0 ? options : ["Yes", "No"],
        allowCustom: true,
      });
    } finally {
      if (activeWatcher) activeWatcher.resume();
    }
  };

  const interactiveConfirmTool = async (name, args) => {
    ui.stopSpinner();
    if (activeWatcher) activeWatcher.pause();
    try {
      const preview = args.path || args.command || "";
      const choice = await selectOption({
        title: `Allow ${name}${preview ? ` (${String(preview).slice(0, 50)})` : ""}?`,
        options: ["Allow once", "Allow all (switch to BUILD)", "Reject"],
        allowCustom: false,
      });
      if (choice === "Allow all (switch to BUILD)") {
        agent.setMode("build");
        ui.info("Switched to BUILD mode.");
        return true;
      }
      return choice === "Allow once";
    } finally {
      if (activeWatcher) activeWatcher.resume();
    }
  };

  agent = new Agent({
    config,
    store,
    session,
    cwd,
    ui,
    askUserFn: interactiveAskUser,
    confirmToolFn: interactiveConfirmTool,
  });
  if (opts.mode) agent.setMode(opts.mode);
  if (opts.topic) agent.setTopic(opts.topic);

  ui.banner({
    version: VERSION,
    mode: agent.mode,
    model: config.model,
    provider: config.provider,
    think: config.think,
    cwd,
    sessionId: session.id,
    contextBudget: config.contextBudget,
    repoFiles: agent.repoMapInfo.fileCount,
  });

  process.on("SIGINT", () => {
    if (activeAbort && !activeAbort.signal.aborted) {
      activeAbort.abort(new Error("Interrupted"));
      ui.stopSpinner();
      process.stdout.write("\r\x1b[2K");
      ui.warn("Interrupted.");
    } else {
      outLn("");
      ui.info("Type /exit or press Ctrl+D to quit.");
    }
  });

  process.on("SIGTERM", () => {
    restoreTty();
    store.close();
    process.exit(0);
  });

  const fallbackReader = createLineReader();
  const cmdHistory = [];

  async function runRewindMenu() {
    const tree = store.getTree(agent.session.id);
    const userNodes = tree.filter((n) => n.role === "user").slice(-5).reverse();
    const snaps = store.listSnapshots(agent.session.id);
    const options = [];
    const actions = [];

    if (snaps.length > 0) {
      options.push(`Undo last file edit (${snaps[0].path})`);
      actions.push({ type: "undo" });
    }
    for (const u of userNodes) {
      const label = (u.preview || "").replace(/\s+/g, " ").slice(0, 48);
      options.push(`Rewind before: "${label}"`);
      actions.push({ type: "branch", nodeId: u.id });
    }
    if (options.length === 0) {
      ui.info("Nothing to rewind yet.");
      return;
    }

    const picked = await selectOption({
      title: "Rewind / Undo (Esc to cancel)",
      options,
      allowCustom: false,
    });
    if (!picked) return;
    const idx = options.indexOf(picked);
    const act = actions[idx];
    if (!act) return;
    if (act.type === "undo") {
      const res = store.popLastSnapshot(agent.session.id);
      if (res) ui.info(`${res.restored ? "Restored" : "Removed"} ${res.path}`);
    } else if (act.type === "branch") {
      const full = store.getNode(act.nodeId);
      if (full && full.parent_id) {
        store.branchTo(agent.session.id, full.parent_id);
      } else {
        store.db.exec("UPDATE sessions SET head_node_id = NULL WHERE id = ?", [agent.session.id]);
      }
      ui.info("Rewound conversation to before that prompt.");
    }
  }

  async function readUserInput(getPromptFn) {
    let first;
    if (process.stdin.isTTY) {
      first = await readInteractiveLine({
        getPrompt: getPromptFn,
        history: cmdHistory,
        completions: SLASH_COMMANDS,
        onShiftTab: () => agent.cycleMode(),
      });
    } else {
      first = await fallbackReader.readLine(getPromptFn());
    }

    if (first === null) return null;
    if (typeof first === "object") return first;

    if (first.trim() === '"""') {
      const lines = [];
      while (true) {
        const next = await fallbackReader.readLine(ansi.dim("  … "));
        if (next === null || next.trim() === '"""') break;
        lines.push(next);
      }
      return lines.join("\n");
    }
    while (first.endsWith("\\")) {
      const next = await fallbackReader.readLine(ansi.dim("  … "));
      if (next === null) break;
      first = first.slice(0, -1) + "\n" + next;
    }
    return first;
  }

  async function executePrompt(rawPrompt) {
    const { prompt, attached } = expandFileMentions(rawPrompt, cwd);
    if (attached.length > 0) {
      ui.info(`Attached: ${attached.join(", ")}`);
    }
    activeAbort = new AbortController();
    let escHintShown = false;
    activeWatcher = startInterruptWatcher({
      onFirstEsc: () => {
        if (!escHintShown) {
          escHintShown = true;
          ui.stopSpinner();
          process.stdout.write("\r\x1b[2K" + ansi.dim("• press Esc again to interrupt...") + "\n");
        }
      },
      onInterrupt: (reason) => {
        if (activeAbort && !activeAbort.signal.aborted) {
          activeAbort.abort(new Error(reason === "esc_x2" ? "Interrupted (Esc×2)" : "Interrupted"));
          ui.stopSpinner();
          process.stdout.write("\r\x1b[2K");
          ui.warn(reason === "esc_x2" ? "Interrupted (Esc×2)." : "Interrupted.");
        }
      },
    });
    try {
      await agent.runTurn(prompt, { signal: activeAbort.signal });
      if (agent.mode === "plan") {
        ui.info("Plan complete — press Shift+Tab or type /build to switch to BUILD mode.");
      }
      outLn("");
    } catch (err) {
      ui.stopSpinner();
      if (!activeAbort.signal.aborted) {
        const msg = err?.message || String(err);
        ui.error(msg);
        if (msg.includes("connect failed") || msg.includes("Network error")) {
          ui.info(`Tip: Is ${config.provider} running at ${config.baseUrl}? (e.g. ollama serve)`);
        }
      }
    } finally {
      if (activeWatcher) {
        activeWatcher.stop();
        activeWatcher = null;
      }
      activeAbort = null;
    }
  }

  try {
    while (true) {
      const getPromptFn = () => {
        const ctxUsed = estimateMessagesTokens(store.getPathToHead(agent.session.id));
        return ui.prompt({
          mode: agent.mode,
          topic: agent.topic,
          model: config.model,
          ctxUsed,
          ctxBudget: config.contextBudget,
        });
      };

      const line = await readUserInput(getPromptFn);
      if (line === null) break;
      if (typeof line === "object") {
        if (line.type === "rewind") {
          await runRewindMenu();
        } else if (line.type === "ctrl_c") {
          ui.info("Type /exit or press Ctrl+D to quit.");
        }
        continue;
      }

      const trimmed = line.trim();
      if (!trimmed) continue;
      if (cmdHistory[cmdHistory.length - 1] !== trimmed) {
        cmdHistory.push(trimmed);
        if (cmdHistory.length > 100) cmdHistory.shift();
      }

      if (trimmed.startsWith("!")) {
        const attach = trimmed.startsWith("!!");
        const shCmd = trimmed.slice(attach ? 2 : 1).trim();
        if (!shCmd) continue;
        ui.startSpinner(`running ${shCmd.slice(0, 40)}...`);
        const res = await agent.toolbox.execute("bash", { command: shCmd });
        ui.stopSpinner();
        outLn(res.output);
        if (attach) {
          store.appendNode(agent.session.id, {
            role: "user",
            content: `[Shell output of \`${shCmd}\`]\n${res.output}`,
          });
          ui.info("Attached shell output to session context.");
        }
        continue;
      }

      if (trimmed.startsWith("/")) {
        const action = await handleSlashCommand(trimmed, { agent, store, config, ui, cwd });
        if (action === "exit") break;
        if (action === "new_session") {
          const prevMode = agent.mode;
          agent = new Agent({
            config,
            store,
            session: agent.session,
            cwd,
            ui,
            askUserFn: interactiveAskUser,
            confirmToolFn: interactiveConfirmTool,
          });
          agent.setMode(prevMode);
        } else if (action && typeof action === "object" && action.type === "retry") {
          await executePrompt(action.prompt);
        } else if (action && typeof action === "object" && action.type === "rewind") {
          await runRewindMenu();
        }
        continue;
      }

      await executePrompt(trimmed);
    }
  } finally {
    restoreTty();
    store.close();
  }
  process.exit(0);
}

main();
