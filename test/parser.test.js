import { check, done } from "./lib.mjs";
import { extractThinking, repairJson, parseToolCalls, normalizeToolArgs } from "../src/parser.js";
import { TOOL_DEFINITIONS } from "../src/tools.js";

// 1. Thinking extraction
const t1 = extractThinking("<think>step 1\nstep 2</think>Hello world");
check("extractThinking text", t1.visible === "Hello world");
check("extractThinking thought", t1.thinking.includes("step 1"));

// 2. Broken JSON repair (trailing comma, literal newline, unclosed brace)
const r1 = repairJson('{"path": "a.js", "new_text": "line1\nline2",}');
check("repairJson trailing comma & newline", r1.path === "a.js" && r1.new_text === "line1\nline2");

const r2 = repairJson('```json\n{"name": "read", "arguments": {"path": "x.js"}\n```');
check("repairJson fenced + unclosed brace", r2.name === "read" && r2.arguments.path === "x.js");

const r3 = repairJson("{'path': 'foo.js', 'start_line': 10}");
check("repairJson single quotes", r3.path === "foo.js" && r3.start_line === 10);

// 3. Native OpenAI tool_calls
const p1 = parseToolCalls(
  {
    content: "",
    tool_calls: [
      { id: "c1", function: { name: "read", arguments: '{"file_path": "src/a.js", "start_line": "5"}' } },
    ],
  },
  TOOL_DEFINITIONS
);
check("native tool_calls count", p1.toolCalls.length === 1);
check("native alias + int coercion", p1.toolCalls[0].arguments.path === "src/a.js" && p1.toolCalls[0].arguments.start_line === 5);

// 4. XML <tool_call>
const p2 = parseToolCalls(
  {
    content: '<think>checking</think><tool_call>{"name": "bash", "arguments": {"cmd": "ls -la",}}</tool_call>',
  },
  TOOL_DEFINITIONS
);
check("xml tool_call parsed", p2.toolCalls.length === 1 && p2.toolCalls[0].name === "bash");
check("xml alias cmd->command", p2.toolCalls[0].arguments.command === "ls -la");

// 5. <function=name> XML
const p3 = parseToolCalls(
  {
    content: '<function=grep>{"pattern": "hello", "path": "src"}</function>',
  },
  TOOL_DEFINITIONS
);
check("xml function=name", p3.toolCalls.length === 1 && p3.toolCalls[0].name === "grep" && p3.toolCalls[0].arguments.pattern === "hello");

// 6. Fenced JSON tool call
const p4 = parseToolCalls(
  {
    content: 'Let me check:\n```json\n{"name": "find", "arguments": {"pattern": "*.js"}}\n```',
  },
  TOOL_DEFINITIONS
);
check("fenced json tool call", p4.toolCalls.length === 1 && p4.toolCalls[0].name === "find");

// 7. Malformed <tool_call> reports parseError for self-repair
const p5 = parseToolCalls(
  {
    content: "<tool_call>not valid json at all !!!</tool_call>",
  },
  TOOL_DEFINITIONS
);
check("malformed xml triggers parseErrors", p5.toolCalls.length === 0 && p5.parseErrors.length > 0);

// 8. Direct normalizeToolArgs
const n1 = normalizeToolArgs("edit", { filepath: "a.js", old_str: "x", new_str: "y" }, TOOL_DEFINITIONS);
check("normalizeToolArgs edit aliases", n1.path === "a.js" && n1.old_text === "x" && n1.new_text === "y");

done("parser");
