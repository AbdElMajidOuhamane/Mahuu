import { check, done } from "./lib.mjs";
import { expandFileMentions, resolveCommandAlias, suggestCommand } from "../src/commands.js";
import { saveConfig, DEFAULT_CONFIG } from "../src/config.js";

const tmpDir = `/tmp/mahuu_cli_ux_${Date.now()}`;
fs.mkdir(tmpDir, true);
fs.writeFile(`${tmpDir}/hello.js`, "line1\nline2\nline3\nline4\n");

// 1. expandFileMentions whole file
const m1 = expandFileMentions("explain @hello.js please", tmpDir);
check("attached hello.js", m1.attached.length === 1 && m1.attached[0] === "hello.js");
check("expanded includes hashline", m1.prompt.includes("<file path=\"hello.js\" lines=\"1-5\">") && m1.prompt.includes("2:"));

// 2. expandFileMentions line range
const m2 = expandFileMentions("check @hello.js:2-3", tmpDir);
check("range lines 2-3", m2.prompt.includes("lines=\"2-3\"") && m2.prompt.includes("line2") && !m2.prompt.includes("line4"));

// 3. expandFileMentions missing file ignored
const m3 = expandFileMentions("check @missing.js", tmpDir);
check("missing file ignored", m3.attached.length === 0 && m3.prompt === "check @missing.js");

// 4. resolveCommandAlias
check("alias /h -> /help", resolveCommandAlias("/h") === "/help");
check("alias /ms -> /models", resolveCommandAlias("/ms") === "/models");
check("alias /cls -> /clear-screen", resolveCommandAlias("/cls") === "/clear-screen");
check("alias /q -> /exit", resolveCommandAlias("/q") === "/exit");

// 5. suggestCommand
check("suggest /modls -> /models", suggestCommand("/modls") === "/models");
check("suggest /sess -> /sessions", suggestCommand("/sess") === "/sessions");

// 6. saveConfig project scope
const savedPath = saveConfig({ ...DEFAULT_CONFIG, model: "qwen3.5:4b", think: true }, "project", tmpDir);
check("saveConfig returns .mahuu.json", savedPath === `${tmpDir}/.mahuu.json`);
const parsed = JSON.parse(fs.readFile(savedPath));
check("saveConfig persisted model & think", parsed.model === "qwen3.5:4b" && parsed.think === true);

fs.rm(tmpDir, true);
done("cli_ux");
