# CLI & Commands

## Usage

```sh
mahuu [options] [prompt]
```

Passing a positional prompt (or `-p <text>`) runs a single headless turn and exits. Piping input via `stdin` also runs headlessly when no interactive TTY prompt is started.

## CLI Options

| Flag | Description |
|---|---|
| `-p, --prompt <text>` | Run a single prompt headlessly and exit |
| `--provider <name>` | Provider: `ollama`, `llamacpp`, `lmstudio`, `openai`, `anthropic`, `openrouter`, `groq` |
| `-m, --model <name>` | Model ID (e.g. `qwen3.5:4b`, `claude-sonnet-4-20250514`) |
| `--base-url <url>` | Override OpenAI/Anthropic base URL |
| `--api-key <key>` | API key (or set `MAHUU_API_KEY` / provider env var) |
| `--mode <mode>` | Initial agent mode: `build` (default), `plan`, or `ask` |
| `--plan` | Shortcut for `--mode plan` (read-only mode) |
| `--topic <name>` | Initial cowork topic (default: `default`) |
| `--context-budget <tokens>` | Context token budget (default: `12000`) |
| `--verify <cmd>` | Auto-run verification command after edits (e.g. `"./test/run.sh"`) |
| `--tool-format <mode>` | Tool calling mode: `auto` (default), `native`, or `xml` |
| `--think` | Allow `<think>` reasoning display |
| `--no-repomap` | Disable workspace repo map injection |
| `-c, --continue` | Resume most recent session in current directory |
| `--resume <id>` | Resume a specific session ID |
| `--serve <port>` | Start local HTTP JSON API server (default port `4040`) |
| `--json` | Emit structured JSON in headless mode |
| `-h, --help` | Show CLI help |
| `-v, --version` | Show version |

## Interactive REPL UX

### Keybindings

| Key | Action |
|---|---|
| `Shift+Tab` | Cycle agent mode (`build` → `plan` → `ask`) |
| `Esc×2` | Interrupt active generation, or open interactive rewind menu on an empty line |
| `Tab` | Auto-complete slash commands |
| `↑` / `↓` | Navigate input history |

### Prompt Shortcuts

- **`@path/to/file`** or **`@path/to/file:start-end`**: Expands the file (or line range) into a hashline-annotated `<file>` block attached to your prompt.
- **`!<cmd>`**: Executes a shell command directly in the workspace without calling the LLM.
- **`!!<cmd>`**: Executes a shell command and attaches its output to the next LLM turn.
- **`\` at end of line** or **`"""`**: Enter multi-line prompt mode.

## Slash Commands

### Models & Config

| Command | Aliases | Description |
|---|---|---|
| `/plan`, `/build`, `/ask` | `/mode <name>` | Switch agent mode |
| `/models` | `/ms` | List models from the active provider |
| `/model <num\|name>` | `/m` | Switch model, `provider:model`, or `/models` index |
| `/think` | `/t` | Toggle `<think>` reasoning display |
| `/budget <tokens>` | — | Set context token budget live |
| `/save [project]` | — | Save config to `~/.mahuu/config.json` or `./.mahuu.json` |

### Sessions & History

| Command | Aliases | Description |
|---|---|---|
| `/status` | `/s` | Show session ID, token usage, modified files, and RSS memory |
| `/sessions` | — | List recent sessions |
| `/resume <num\|id>` | — | Switch to a saved session |
| `/retry` | — | Re-run the last user prompt |
| `/rewind` | — | Interactive rewind menu (or `Esc×2` on empty line) |
| `/compact` | — | Summarize older conversation history |
| `/tree` | — | Show session conversation node tree |
| `/branch <node_id>` | — | Switch conversation head to an earlier node |
| `/clear` | — | Start a fresh session |

### Files, Shell & UI

| Command | Aliases | Description |
|---|---|---|
| `/read <path> [start] [end]` | — | View file with `LINE:HASH` prefixes |
| `/files` | — | List files edited in this session |
| `/undo` | `/u` | Restore last file edit/write snapshot |
| `/diff` | — | Run `git diff` in workspace |
| `/verify [cmd]` | — | Set or run verification command |
| `/map` | — | Print workspace repo map |
| `/web <query>` | `/w`, `/search` | Search the web (SearXNG / Tavily / Brave / DuckDuckGo) |
| `/fetch <url>` | — | Fetch a webpage and extract readable text |
| `/clear-screen` | `/cls` | Clear terminal and redraw banner |
| `/help` | `/h`, `/?` | Show slash command help table |
| `/exit` | `/q`, `/quit` | Exit Mahuu |

### Cowork: Topics, Memory, Tasks & Schedule

| Command | Aliases | Description |
|---|---|---|
| `/topics` | — | List all tracked topics/projects |
| `/topic <name> [subject]` | — | Switch or create a topic (`general`, `coding`, `research`, `writing`, `data`, `study`) |
| `/memory` | `/mem` | Show memories for active topic + global |
| `/remember <k> = <v>` | — | Save a persistent memory fact |
| `/forget <id\|key>` | — | Delete a memory entry |
| `/tasks` | `/td` | Show task checklist for active topic |
| `/task add\|done\|doing\|rm` | — | Manage tasks directly |
| `/schedule <spec> <prompt>` | — | Schedule a recurring prompt via `ff.cron` |
