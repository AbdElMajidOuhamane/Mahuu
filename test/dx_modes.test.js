import { check, done } from "./lib.mjs";
import { createStore } from "../src/store.js";
import { createUI } from "../src/ui.js";
import { createToolbox } from "../src/tools.js";
import { Agent } from "../src/agent.js";
import { buildSystemPrompt } from "../src/prompt.js";
import { truncateOutput } from "../src/context.js";

const tmpDir = `/tmp/mahuu_dx_modes_${Date.now()}`;
fs.mkdir(tmpDir, true);
fs.writeFile(`${tmpDir}/a.js`, "const x = 1;\n");

// 1. PLAN mode blocks mutating tools and filters definitions
let currentMode = "plan";
const planBox = createToolbox({
  cwd: tmpDir,
  truncateOutput,
  getMode: () => currentMode,
});

const planToolNames = planBox.getDefinitions("plan").map((t) => t.name);
check("plan mode excludes write/edit/bash", !planToolNames.includes("write") && !planToolNames.includes("edit") && !planToolNames.includes("bash"));
check("plan mode keeps read/ask_user", planToolNames.includes("read") && planToolNames.includes("ask_user"));

const blockedWrite = await planBox.execute("write", { path: "b.js", content: "hi" });
check("plan mode blocks write", blockedWrite.ok === false && blockedWrite.output.includes("PLAN mode"));

const allowedRead = await planBox.execute("read", { path: "a.js" });
check("plan mode allows read", allowedRead.ok === true && allowedRead.output.includes("const x = 1;"));

// 2. ASK mode calls confirmToolFn and respects reject vs allow
currentMode = "ask";
let confirmCalls = 0;
let allowNext = false;
const askBox = createToolbox({
  cwd: tmpDir,
  truncateOutput,
  getMode: () => currentMode,
  confirmToolFn: async () => {
    confirmCalls++;
    return allowNext;
  },
  askUserFn: async ({ question, options }) => `picked:${options[0]} for ${question}`,
});

const rejectedWrite = await askBox.execute("write", { path: "b.js", content: "hi" });
check("ask mode rejects when denied", rejectedWrite.ok === false && confirmCalls === 1 && !fs.exists(`${tmpDir}/b.js`));

allowNext = true;
const approvedWrite = await askBox.execute("write", { path: "b.js", content: "hi" });
check("ask mode executes when approved", approvedWrite.ok === true && confirmCalls === 2 && fs.exists(`${tmpDir}/b.js`));

// 3. ask_user tool invokes askUserFn and has non-interactive fallback
const askRes = await askBox.execute("ask_user", { question: "Framework?", options: ["React", "Vue"] });
check("ask_user returns user answer", askRes.ok === true && askRes.output.includes("picked:React"));

const headlessAsk = await planBox.execute("ask_user", { question: "Framework?" });
check("ask_user non-interactive fallback", headlessAsk.ok === true && headlessAsk.output.includes("Non-interactive"));

// 4. Agent.cycleMode & buildSystemPrompt(mode="plan")
const store = createStore(":memory:");
const session = store.createSession({ cwd: tmpDir, provider: "ollama", model: "mock" });
const agent = new Agent({
  config: { provider: "ollama", model: "mock", baseUrl: "http://127.0.0.1:11434/v1", repomap: false },
  store,
  session,
  cwd: tmpDir,
  ui: createUI({ quiet: true }),
});
check("initial mode is build", agent.mode === "build");
check("cycle 1 -> plan", agent.cycleMode() === "plan");
check("cycle 2 -> ask", agent.cycleMode() === "ask");
check("cycle 3 -> build", agent.cycleMode() === "build");

const planPrompt = buildSystemPrompt({ cwd: tmpDir, toolDefs: planBox.getDefinitions("plan"), mode: "plan" });
check("plan prompt mentions PLAN MODE", planPrompt.includes("PLAN MODE"));

store.close();
fs.rm(tmpDir, true);
done("dx_modes");
