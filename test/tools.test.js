import { check, done } from "./lib.mjs";
import { createStore } from "../src/store.js";
import { createToolbox, lineHash } from "../src/tools.js";
import { truncateOutput } from "../src/context.js";

const tmpDir = `/tmp/mahuu_tools_test_${Date.now()}`;
fs.mkdir(tmpDir, true);

const store = createStore(":memory:");
const session = store.createSession({ cwd: tmpDir, provider: "ollama", model: "test" });
const modified = [];
const toolbox = createToolbox({
  cwd: tmpDir,
  store,
  sessionId: session.id,
  spillDir: `${tmpDir}/.mahuu/outputs`,
  truncateOutput,
  onFileModified: (p) => modified.push(p),
});

// 1. write
const wRes = await toolbox.execute("write", {
  path: "app.js",
  content: "const a = 1;\nconst b = 2;\nconst c = 3;\n",
});
check("write ok", wRes.ok === true);
check("modified callback", modified.includes("app.js"));

// 2. read with hashlines
const rRes = await toolbox.execute("read", { path: "app.js" });
check("read ok", rRes.ok === true);
const expectedHash2 = lineHash("const b = 2;");
check("read includes hashline", rRes.output.includes(`2:${expectedHash2} | const b = 2;`));

// 3. edit Tier 1 (exact)
const e1 = await toolbox.execute("edit", {
  path: "app.js",
  old_text: "const b = 2;",
  new_text: "const b = 20;",
});
check("edit exact ok", e1.ok === true && e1.diff.includes("+const b = 20;"));

// 4. edit Tier 2 (line-hash mismatch rejected)
const eBadHash = await toolbox.execute("edit", {
  path: "app.js",
  start_line: 2,
  end_line: 2,
  start_hash: "zz",
  new_text: "const b = 99;",
});
check("edit rejects bad hash", eBadHash.ok === false && eBadHash.output.includes("Hash mismatch"));

// 5. edit Tier 2 (valid line-hash)
const hashB20 = lineHash("const b = 20;");
const e2 = await toolbox.execute("edit", {
  path: "app.js",
  start_line: 2,
  end_line: 2,
  start_hash: hashB20,
  new_text: "const b = 200;",
});
check("edit line-hash ok", e2.ok === true && fs.readFile(`${tmpDir}/app.js`).includes("const b = 200;"));

// 6. edit Tier 3 (whitespace-normalized fuzzy)
fs.writeFile(`${tmpDir}/indented.js`, "function hi() {\n    return 1;\n}\n");
const e3 = await toolbox.execute("edit", {
  path: "indented.js",
  old_text: "function hi() {\nreturn 1;\n}",
  new_text: "function hi() {\n  return 2;\n}",
});
check("edit fuzzy whitespace ok", e3.ok === true && fs.readFile(`${tmpDir}/indented.js`).includes("return 2;"));

// 7. undo snapshot
const undo1 = store.popLastSnapshot(session.id);
check("undo restored indented.js", undo1 && fs.readFile(`${tmpDir}/indented.js`).includes("return 1;"));

// 8. grep & find
const gRes = await toolbox.execute("grep", { pattern: "200" });
check("grep finds edited line", gRes.ok === true && gRes.output.includes("app.js:2:"));

const fRes = await toolbox.execute("find", { pattern: "*.js" });
check("find lists js files", fRes.ok === true && fRes.output.includes("app.js"));

// 9. bash
const bRes = await toolbox.execute("bash", { command: "echo hello-mahuu" });
check("bash runs command", bRes.ok === true && bRes.output.includes("hello-mahuu"));

store.close();
fs.rm(tmpDir, true);
done("tools");
