# Tools & Modes

## Agent Modes

Mahuu supports three execution modes, switchable via `--mode <mode>`, `--plan`, `/plan`, `/build`, `/ask`, or `Shift+Tab`:

| Mode | Mutating Tools (`edit`, `write`, `bash`) | Use Case |
|---|---|---|
| `build` (default) | Allowed automatically | Implementing changes, running tests, normal coding/cowork tasks |
| `plan` | Blocked (filtered out of tool definitions) | Safe exploration, architecture review, and planning |
| `ask` | Prompts user for confirmation before each call | Supervised edits and shell commands |

## Built-in Tools

Mahuu exposes 11 tools to the model (`TOOL_DEFINITIONS` in `src/tools.js`):

| Tool | Category | Description |
|---|---|---|
| `read` | Read-only | Read file lines with `LINE:HASH \| code` prefixes (default max 200 lines per call) |
| `edit` | Mutating | Edit a file using exact `old_text`→`new_text`, line-range + `start_hash`, or whitespace-normalized fuzzy match |
| `write` | Mutating | Create or overwrite a file (automatically snapshots existing file for `/undo`) |
| `bash` | Mutating | Execute a shell command in the workspace |
| `grep` | Read-only | Search file contents across the workspace |
| `find` | Read-only | Find files matching a glob pattern |
| `web_search` | Read-only | Search the web (supports SearXNG, Tavily, Brave, and DuckDuckGo fallback) |
| `web_fetch` | Read-only | Fetch an HTTP/HTTPS URL and extract readable text |
| `ask_user` | Read-only | Ask the user a clarifying question with optional choices |
| `memory` | Read-only | Store, list, or delete persistent key-value memories across sessions |
| `task` | Read-only | Manage the task checklist for the active topic (`add`, `update`, `list`, `delete`) |

### Hashline `read` and 3-Tier `edit`

Every line returned by `read` is prefixed with its 1-based line number and a deterministic 2-hex-char FNV-1a hash:

```text
12:a4 | export function add(a, b) {
13:0f |   return a + b;
14:9c | }
```

When modifying an existing file, `edit` supports three strategies:
1. **Exact match**: `edit({ path, old_text, new_text })`
2. **Line-range + hash verification**: `edit({ path, start_line, end_line, start_hash, new_text })` — verifies `start_hash` still matches the file before applying.
3. **Whitespace-normalized fuzzy match**: falls back to normalized line matching when indentation differs slightly.

Before `edit` or `write` modifies a file, the previous contents are saved to SQLite so `/undo` can restore them.

### Web Search Providers

`web_search` (and `/web`) automatically selects the first configured backend:

1. **SearXNG** if `MAHUU_SEARXNG_URL` is set
2. **Tavily** if `TAVILY_API_KEY` is set
3. **Brave Search** if `BRAVE_API_KEY` is set
4. **DuckDuckGo HTML** as zero-config fallback

## Cowork Workflows

### Topics & Subject Profiles

Work is organized under **topics** (default: `default`), each tagged with one of six subject profiles that tailor the system prompt:

- `general` — Coding, research, writing, analysis, and planning
- `coding` — Read-before-edit, prefer `edit()`, verify with `bash()`
- `research` — Gather primary sources with `web_search()` / `web_fetch()`, cite URLs, store findings
- `writing` — Draft structured markdown prose matching user tone
- `data` — Inspect datasets/scripts, compute exact numbers, summarize concisely
- `study` — Step-by-step explanations, clarifying quizzes via `ask_user()`, milestone tracking

Switch or create topics with `/topic <name> [subject]` or `--topic <name>`.

### Persistent Memory & Tasks

- **Memories**: Saved per topic or globally in SQLite via `memory()` or `/remember <k> = <v>`, `/memory`, `/forget <id|key>`. Relevant memories are injected into the system prompt.
- **Tasks**: Tracked per topic via `task()` or `/tasks`, `/task add|done|doing|rm`.
- **Scheduled Prompts**: Use `/schedule <spec> <prompt>` (e.g. `@every 5m` or a cron expression) to run recurring turns via Fairyfly's `ff.cron`.
