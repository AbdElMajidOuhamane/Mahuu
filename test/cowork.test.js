import { check, done } from "./lib.mjs";
import { createStore } from "../src/store.js";
import { createUI } from "../src/ui.js";
import { createToolbox } from "../src/tools.js";
import { Agent } from "../src/agent.js";
import { truncateOutput } from "../src/context.js";

const tmpDir = `/tmp/mahuu_cowork_${Date.now()}`;
fs.mkdir(tmpDir, true);

const store = createStore(":memory:");

// 1. Topics
const t1 = store.ensureTopic("research", "research", "Cite primary sources");
check("topic created", t1.name === "research" && t1.subject === "research");
store.ensureTopic("writing", "writing");
check("listTopics has 2", store.listTopics().length === 2);

// 2. Cross-session memory (topic + global + upsert + search + delete)
store.saveMemory({ topic: "global", key: "user_name", value: "Majid" });
store.saveMemory({ topic: "research", key: "goal", value: "compare 4B models" });
store.saveMemory({ topic: "research", key: "goal", value: "compare 4B and 7B models" });
store.saveMemory({ topic: "writing", key: "tone", value: "concise" });

const resMems = store.listMemories({ topic: "research" });
check("research memories include research + global", resMems.length === 2);
check("memory upsert updated value", resMems.find((m) => m.key === "goal")?.value === "compare 4B and 7B models");

const searchHits = store.searchMemories("4B", { topic: "research" });
check("searchMemories finds 4B", searchHits.length === 1 && searchHits[0].key === "goal");

// 3. Tasks checklist
const task1 = store.addTask({ topic: "research", title: "Benchmark qwen3.5:4b", priority: "high" });
const task2 = store.addTask({ topic: "research", title: "Write summary" });
check("tasks added", task1.id > 0 && task2.id > task1.id);
store.updateTask(task1.id, { status: "done" });
const openTasks = store.listTasks({ topic: "research", status: "todo" });
check("openTasks excludes done", openTasks.length === 1 && openTasks[0].id === task2.id);

// 4. Toolbox memory & task work even in PLAN mode
const box = createToolbox({
  cwd: tmpDir,
  store,
  truncateOutput,
  getMode: () => "plan",
  getTopic: () => "research",
});
const mTool = await box.execute("memory", { action: "save", key: "winner", value: "qwen3.5:4b" });
check("memory tool works in plan mode", mTool.ok === true && mTool.output.includes("qwen3.5:4b"));
const tTool = await box.execute("task", { action: "add", title: "Share report" });
check("task tool works in plan mode", tTool.ok === true && tTool.output.includes("Share report"));

// 5. Agent.setTopic injects topic, memories & open tasks into system prompt
const session = store.createSession({ cwd: tmpDir, provider: "ollama", model: "qwen3.5:4b" });
const agent = new Agent({
  config: { provider: "ollama", model: "qwen3.5:4b", baseUrl: "http://127.0.0.1:11434/v1", repomap: false },
  store,
  session,
  cwd: tmpDir,
  ui: createUI({ quiet: true }),
});
agent.setTopic("research", "research");
const sysPrompt = agent.getSystemPrompt();
check("prompt includes active topic", sysPrompt.includes("Topic: research (research)"));
check("prompt includes remembered facts", sysPrompt.includes("Remembered facts:") && sysPrompt.includes("winner: qwen3.5:4b"));
check("prompt includes open tasks", sysPrompt.includes("Open tasks:") && sysPrompt.includes("Write summary"));

store.close();
fs.rm(tmpDir, true);
done("cowork");
