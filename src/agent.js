import { chatCompletion } from "./transport.js";
import {
  estimateMessagesTokens,
  maskOldObservations,
  compactHistory,
  truncateOutput,
} from "./context.js";
import { createToolbox } from "./tools.js";
import { buildSystemPrompt, loadProjectInstructions, discoverSkills } from "./prompt.js";
import { buildRepoMap } from "./repomap.js";

function stableStringify(obj) {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
  if (Array.isArray(obj)) return "[" + obj.map(stableStringify).join(",") + "]";
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",") + "}";
}

function summarizeArgs(name, args) {
  if (!args) return "";
  if (args.path) {
    if (name === "read" && (args.start_line || args.end_line)) {
      return `${args.path}:${args.start_line || 1}-${args.end_line || ""}`;
    }
    return args.path;
  }
  if (args.command) return args.command.slice(0, 60);
  if (args.pattern) return `"${args.pattern}"`;
  if (args.query) return `"${args.query.slice(0, 50)}"`;
  if (args.url) return args.url.slice(0, 60);
  if (args.action && (name === "memory" || name === "task")) {
    return `${args.action}${args.key ? " " + args.key : args.title ? " " + args.title.slice(0, 40) : args.id ? " #" + args.id : ""}`;
  }
  return "";
}

function extractVerifyErrors(output) {
  const lines = String(output || "").split("\n");
  const important = lines.filter((l) =>
    /(error|fail|exception|assert|traceback|syntaxerror|typeerror|referenceerror)/i.test(l)
  );
  if (important.length > 0) {
    return important.slice(0, 30).join("\n");
  }
  return lines.slice(-30).join("\n");
}

export class Agent {
  constructor({ config, store, session, cwd, ui, chatFn = null, askUserFn = null, confirmToolFn = null }) {
    this.config = config;
    this.store = store;
    this.session = session;
    this.cwd = cwd;
    this.ui = ui;
    this.chatFn = chatFn || chatCompletion;
    this.mode = config.mode || "build";
    this.topic = config.topic || "default";
    if (this.store && this.store.ensureTopic) {
      this.store.ensureTopic(this.topic, config.subject || "general");
    }
    this.modifiedFiles = new Set();
    this.verifyCmd = config.verifyCmd || "";
    this.spillDir = `${cwd}/.mahuu/outputs`;

    this.toolbox = createToolbox({
      cwd,
      store,
      sessionId: session.id,
      spillDir: this.spillDir,
      truncateOutput,
      onFileModified: (relPath) => this.modifiedFiles.add(relPath),
      config,
      getMode: () => this.mode,
      getTopic: () => this.topic,
      askUserFn,
      confirmToolFn,
    });

    this.repoMapInfo = config.repomap
      ? buildRepoMap(cwd, { budgetChars: config.repomapBudget || 1500 })
      : { text: "", fileCount: 0, files: [] };
    this.projectDocs = loadProjectInstructions(cwd);
    this.skills = discoverSkills(cwd);
    this.lastUsage = { prompt_tokens: 0, completion_tokens: 0 };
  }

  refreshRepoMap() {
    this.repoMapInfo = buildRepoMap(this.cwd, {
      budgetChars: this.config.repomapBudget || 1500,
    });
    return this.repoMapInfo;
  }

  setMode(mode) {
    const m = String(mode || "build").toLowerCase();
    if (m === "build" || m === "plan" || m === "ask") {
      this.mode = m;
    }
    return this.mode;
  }

  cycleMode() {
    const order = ["build", "plan", "ask"];
    const next = order[(order.indexOf(this.mode) + 1) % order.length];
    this.mode = next;
    return next;
  }

  setTopic(name, subject = null) {
    const clean = String(name || "default").trim() || "default";
    this.topic = clean;
    if (this.store && this.store.ensureTopic) {
      const existing = this.store.getTopic(clean);
      if (!existing) {
        this.store.ensureTopic(clean, subject || "general");
      } else if (subject) {
        this.store.updateTopic(clean, { subject });
      }
    }
    return this.topic;
  }

  getSystemPrompt() {
    const topicObj = this.store?.getTopic ? this.store.getTopic(this.topic) : { name: this.topic, subject: "general" };
    const memories = this.store?.listMemories ? this.store.listMemories({ topic: this.topic, limit: 10 }) : [];
    const tasks = this.store?.listTasks ? this.store.listTasks({ topic: this.topic }) : [];

    return buildSystemPrompt({
      cwd: this.cwd,
      repoMap: this.repoMapInfo.text,
      projectDocs: this.projectDocs,
      skills: this.skills,
      toolDefs: this.toolbox.getDefinitions(this.mode),
      thinkMode: this.config.think,
      mode: this.mode,
      topic: topicObj,
      memories,
      tasks,
    });
  }

  async _prepareMessages(extraTransient = []) {
    const history = this.store.getPathToHead(this.session.id);
    const sys = { role: "system", content: this.getSystemPrompt() };
    let masked = maskOldObservations(history, { keepRecentToolTurns: 4 });
    let combined = [sys, ...masked, ...extraTransient];

    const budget = this.config.contextBudget || 12000;
    if (estimateMessagesTokens(combined) > Math.floor(budget * 0.78)) {
      masked = await compactHistory(masked, { keepTail: 4 });
      combined = [sys, ...masked, ...extraTransient];
    }
    return combined;
  }

  async compactNow() {
    const history = this.store.getPathToHead(this.session.id);
    if (history.length <= 4) return { before: history.length, after: history.length };
    const compacted = await compactHistory(history, {
      keepTail: 4,
      llmSummarize: async (middle) => {
        const res = await this.chatFn({
          config: { ...this.config, toolFormat: "xml", maxOutputTokens: 512 },
          messages: [
            {
              role: "system",
              content:
                "Summarize the work so far in 6 bullet points: Goal, Files Modified, Key Findings, Errors Seen, Current State.",
            },
            { role: "user", content: JSON.stringify(middle).slice(0, 6000) },
          ],
          tools: [],
        });
        return res.content;
      },
    });
    return { before: history.length, after: compacted.length, compacted };
  }

  async runTurn(userMessage, { signal } = {}) {
    const turnStartMs = performance.now();
    this.store.appendNode(this.session.id, {
      role: "user",
      content: userMessage,
    });

    const recentCallHashes = [];
    const transient = [];
    let repairAttempts = 0;
    let verifyAttempts = 0;
    let finalResponse = "";
    let totalApproxTokens = 0;
    const toolLog = [];

    const maxTurns = this.config.maxTurns || 25;
    for (let turn = 0; turn < maxTurns; turn++) {
      if (signal?.aborted) break;
      const messages = await this._prepareMessages(transient);
      this.ui.startSpinner(turn === 0 ? "thinking..." : "continuing...");
      const printer = this.ui.createPrinter();

      const activeTools = this.toolbox.getDefinitions(this.mode);
      let res;
      try {
        res = await this.chatFn({
          config: this.config,
          messages,
          tools: activeTools,
          onToken: (tok) => printer.push(tok),
          signal,
        });
      } finally {
        this.ui.stopSpinner();
        printer.flush();
      }
      totalApproxTokens += printer.stats().approxTokens;

      if (res.usage) {
        this.lastUsage = res.usage;
      }

      // Case A: Malformed tool call -> self-repair retry
      if (res.toolCalls.length === 0 && res.parseErrors && res.parseErrors.length > 0) {
        if (repairAttempts < 2) {
          repairAttempts++;
          this.ui.warn(`Tool call parse error, requesting repair (${repairAttempts}/2)`);
          transient.push({ role: "assistant", content: res.content || "(malformed tool call)" });
          transient.push({
            role: "user",
            content: `Your tool call could not be parsed: ${res.parseErrors.join("; ")}. Retry with valid JSON inside <tool_call>{"name": "...", "arguments": {...}}</tool_call>.`,
          });
          continue;
        }
      }
      repairAttempts = 0;

      // Case B: Model finished (no tool calls)
      if (res.toolCalls.length === 0) {
        if (
          this.mode !== "plan" &&
          this.verifyCmd &&
          this.modifiedFiles.size > 0 &&
          verifyAttempts < (this.config.maxVerifyRetries ?? 3)
        ) {
          verifyAttempts++;
          this.ui.toolStart("verify", this.verifyCmd);
          this.ui.startSpinner(`running ${this.verifyCmd}...`);
          const vStart = performance.now();
          const vRes = await this.toolbox.execute("bash", { command: this.verifyCmd }, { signal });
          const vElapsed = performance.now() - vStart;
          this.ui.stopSpinner();
          this.ui.toolResult("verify", vRes.ok, vRes.summary, null, vElapsed);
          if (!vRes.ok) {
            const focused = extractVerifyErrors(vRes.output);
            transient.push({ role: "assistant", content: res.content || "" });
            transient.push({
              role: "user",
              content: `Verification failed (${this.verifyCmd}):\n${focused}\nFix the issue and re-verify.`,
            });
            continue;
          }
        }

        this.store.appendNode(this.session.id, {
          role: "assistant",
          content: res.content || "",
        });
        finalResponse = res.content || "";
        break;
      }

      // Persist assistant tool-call message
      transient.length = 0;
      const oaiToolCalls = res.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: {
          name: tc.name,
          arguments: JSON.stringify(tc.arguments),
        },
      }));

      this.store.appendNode(this.session.id, {
        role: "assistant",
        content: res.content || "",
        tool_calls: oaiToolCalls,
      });

      // Execute each tool call with doom-loop guard
      for (const tc of res.toolCalls) {
        if (signal?.aborted) break;
        const callSig = `${tc.name}:${stableStringify(tc.arguments)}`;
        const isRepeat = recentCallHashes.slice(-4).includes(callSig);
        recentCallHashes.push(callSig);

        this.ui.toolStart(tc.name, summarizeArgs(tc.name, tc.arguments));
        const tStart = performance.now();
        if (tc.name === "bash" || tc.name === "web_search" || tc.name === "web_fetch") {
          this.ui.startSpinner(`${tc.name} ${summarizeArgs(tc.name, tc.arguments)}...`);
        }

        let result;
        if (isRepeat) {
          result = {
            ok: false,
            output: `Loop detected: you already called ${tc.name} with identical arguments recently. Inspect the previous result and try a different approach or edit.`,
            summary: "loop prevented",
          };
        } else {
          result = await this.toolbox.execute(tc.name, tc.arguments, { signal });
        }

        const tElapsed = performance.now() - tStart;
        this.ui.stopSpinner();
        this.ui.toolResult(tc.name, result.ok, result.summary || (result.ok ? "ok" : "error"), result.diff, tElapsed);
        toolLog.push({ name: tc.name, args: tc.arguments, ok: result.ok });

        this.store.appendNode(this.session.id, {
          role: "tool",
          tool_call_id: tc.id,
          tool_name: tc.name,
          content: result.output,
        });
      }
    }

    if (!signal?.aborted) {
      const ctxUsed = estimateMessagesTokens([
        { role: "system", content: this.getSystemPrompt() },
        ...this.store.getPathToHead(this.session.id),
      ]);
      this.ui.turnFooter({
        elapsedMs: performance.now() - turnStartMs,
        approxTokens: totalApproxTokens || this.lastUsage?.completion_tokens || 0,
        ctxUsed,
        ctxBudget: this.config.contextBudget || 12000,
        modifiedCount: this.modifiedFiles.size,
      });
    }

    return {
      response: finalResponse,
      sessionId: this.session.id,
      modifiedFiles: [...this.modifiedFiles],
      toolCalls: toolLog,
      usage: this.lastUsage,
    };
  }
}
