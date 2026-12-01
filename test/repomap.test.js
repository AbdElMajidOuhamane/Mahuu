import { check, done } from "./lib.mjs";
import { buildRepoMap } from "../src/repomap.js";

const tmpDir = `/tmp/mahuu_map_test_${Date.now()}`;
fs.mkdir(`${tmpDir}/src`, true);
fs.mkdir(`${tmpDir}/node_modules/pkg`, true);
fs.writeFile(`${tmpDir}/.gitignore`, "ignored.log\n");
fs.writeFile(`${tmpDir}/ignored.log`, "secret");
fs.writeFile(`${tmpDir}/node_modules/pkg/index.js`, "export function nope() {}");
fs.writeFile(`${tmpDir}/src/main.js`, "export function startApp() {}\nexport class Engine {}\n");
fs.writeFile(`${tmpDir}/src/helper.py`, "def compute_score():\n    pass\n");

const map = buildRepoMap(tmpDir, { budgetChars: 1500 });
check("repomap includes src/main.js", map.text.includes("src/main.js"));
check("repomap extracts JS symbols", map.text.includes("fn startApp") && map.text.includes("class Engine"));
check("repomap extracts Python symbols", map.text.includes("def compute_score"));
check("repomap ignores node_modules", !map.text.includes("node_modules"));
check("repomap honors .gitignore", !map.text.includes("ignored.log"));

fs.rm(tmpDir, true);
done("repomap");
