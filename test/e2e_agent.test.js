import { check, done } from "./lib.mjs";
import { createStore } from "../src/store.js";
import { createUI } from "../src/ui.js";
import { Agent } from "../src/agent.js";

const tmpDir = `/tmp/mahuu_e2e_test_${Date.now()}`;
fs.mkdir(tmpDir, true);
fs.writeFile(`${tmpDir}/calc.js`, "export function add(a, b) {\n  return a - b;\n}\n");

let callCount = 0;

function sseResponse(chunks) {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

// Local mock OpenAI SSE server on 127.0.0.1:41923
const server = http.serve({ hostname: "127.0.0.1", port: 41923 }, (url, method, body) => {
  callCount++;
  const req = JSON.parse(body || "{}");

  // Turn 1: Emit XML tool_call with broken JSON (trailing comma) to read calc.js
  if (callCount === 1) {
    return sseResponse([
      {
        choices: [
          {
            delta: {
              content: '<think>need to inspect calc.js</think><tool_call>{"name": "read", "arguments": {"file_path": "calc.js",}}</tool_call>',
            },
            finish_reason: "stop",
          },
        ],
      },
    ]);
  }

  // Turn 2: Edit calc.js with a deliberate bug (a * b) to trigger verify failure
  if (callCount === 2) {
    return sseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "tc_edit_1",
                  function: {
                    name: "edit",
                    arguments: JSON.stringify({
                      path: "calc.js",
                      old_text: "return a - b;",
                      new_text: "return a * b;",
                    }),
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      },
    ]);
  }

  // Turn 3: Model thinks it is done -> verify command will fail!
  if (callCount === 3) {
    return sseResponse([
      {
        choices: [{ delta: { content: "Updated calc.js." }, finish_reason: "stop" }],
      },
    ]);
  }

  // Turn 4: Verify failed and fed error back -> model fixes to a + b
  if (callCount === 4) {
    const lastMsg = req.messages[req.messages.length - 1]?.content || "";
    check("verify failure fed back to model", lastMsg.includes("Verification failed"));
    return sseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "tc_edit_2",
                  function: {
                    name: "edit",
                    arguments: JSON.stringify({
                      path: "calc.js",
                      old_text: "return a * b;",
                      new_text: "return a + b;",
                    }),
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      },
    ]);
  }

  // Turn 5: Final answer -> verify command passes!
  return sseResponse([
    {
      choices: [{ delta: { content: "Fixed add(a, b) and verified." }, finish_reason: "stop" }],
    },
  ]);
});

const store = createStore(`${tmpDir}/.mahuu/mahuu.db`);
const session = store.createSession({ cwd: tmpDir, provider: "ollama", model: "mock-7b" });
const ui = createUI({ quiet: true });

const ffBin = process.argv[0];
const ffVerifyCmd = `${ffBin} -e 'import("./calc.js").then(m => { if (m.add(2,3) !== 5) { console.error("Expected 5"); process.exit(1); } })'`;

try {
  const agent = new Agent({
    config: {
      provider: "ollama",
      model: "mock-7b",
      baseUrl: "http://127.0.0.1:41923/v1",
      protocol: "openai",
      contextBudget: 8000,
      maxOutputTokens: 512,
      temperature: 0.1,
      maxTurns: 10,
      maxVerifyRetries: 2,
      toolFormat: "auto",
      repomap: true,
      verifyCmd: ffVerifyCmd,
    },
    store,
    session,
    cwd: tmpDir,
    ui,
  });

  const result = await agent.runTurn("Fix add(a, b) in calc.js so add(2, 3) === 5");

  check("e2e completed", result.response.includes("Fixed add(a, b)"));
  check("e2e ran 5 model turns", callCount === 5);
  check("e2e calc.js fixed on disk", fs.readFile(`${tmpDir}/calc.js`).includes("return a + b;"));
  check("e2e modifiedFiles tracked", result.modifiedFiles.includes("calc.js"));
} catch (err) {
  check("no uncaught error: " + String(err), false);
} finally {
  await server.close();
  store.close();
  fs.rm(tmpDir, true);
}

done("e2e_agent");
