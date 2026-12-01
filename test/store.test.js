import { check, done } from "./lib.mjs";
import { createStore } from "../src/store.js";

const store = createStore(":memory:");
const s = store.createSession({ cwd: "/tmp/proj", provider: "ollama", model: "qwen3.5:4b" });
check("session created", Boolean(s && s.id));

const n1 = store.appendNode(s.id, { role: "user", content: "step 1" });
const n2 = store.appendNode(s.id, { role: "assistant", content: "ans 1" });
const n3 = store.appendNode(s.id, { role: "user", content: "step 2a" });
check("path has 3 nodes", store.getPathToHead(s.id).length === 3);

// Branch back to n2 and create alternate branch n4
store.branchTo(s.id, n2.id);
const n4 = store.appendNode(s.id, { role: "user", content: "step 2b" });
const pathAfterBranch = store.getPathToHead(s.id);
check("branch path length 3", pathAfterBranch.length === 3);
check("branch head is n4", pathAfterBranch[2].content === "step 2b");
check("tree has all 4 nodes", store.getTree(s.id).length === 4);

store.close();
done("store");
