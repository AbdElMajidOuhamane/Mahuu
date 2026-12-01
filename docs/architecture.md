# Architecture

Mahuu is written in pure ESM JavaScript with zero external npm dependencies, running directly on the **Fairyfly (`ff`)** runtime.

## Module Map (`src/`)

| Module | Responsibility |
|---|---|
| `src/cli.js` | CLI argument parsing, REPL loop, slash command dispatch, headless & server startup |
| `src/agent.js` | Core `Agent` turn loop, tool execution, doom-loop detection, `--verify` retry loop |
| `src/transport.js` | Hybrid LLM transport (`tcp.connect()` SSE for local HTTP, retry-backed `fetch()` for HTTPS) |
| `src/parser.js` | 5-stage tool call parser and deterministic JSON repairer |
| `src/tools.js` | 11 built-in tools, hashline `read`, 3-tier `edit`, mode gating, file snapshots |
| `src/context.js` | Token estimation, head+tail truncation with spill files, observation masking, compaction |
| `src/repomap.js` | Workspace file walker and lightweight symbol extraction for repo maps |
| `src/prompt.js` | System prompt builder, `AGENTS.md`/`MAHUU.md` loader, `.mahuu/skills` discovery |
| `src/store.js` | SQLite persistence (`.mahuu/mahuu.db`) for sessions, node trees, snapshots, topics, memories, tasks |
| `src/config.js` | Provider presets, config file loading/saving, env var resolution, model discovery |
| `src/commands.js` | Slash command registry, aliases, Levenshtein suggestions, `@file` mention expansion |
| `src/ui.js` | ANSI terminal formatting, banner, streaming printer, help tables |
| `src/term.js` | Raw TTY handling, `Shift+Tab` / `Esc×2` / `Tab` / history navigation, interactive menus |
| `src/web.js` | `webSearch` (SearXNG, Tavily, Brave, DuckDuckGo) and `webFetch` HTML-to-text extractor |
| `src/server.js` | Local HTTP JSON API server (`--serve`) via Fairyfly's `http.serve` |

## Agent Turn Flow

```mermaid
flowchart TD
    U["User Prompt / CLI / HTTP"] --> P["Build System Prompt & Context (repomap, memories, tasks, skills)"]
    P --> C["Apply Context Hygiene (mask old outputs, compact if over budget)"]
    C --> T["Hybrid Transport (local tcp.connect SSE or HTTPS fetch)"]
    T --> R["5-Stage Tool Parser & JSON Repair"]
    R -->|"Tool calls found"| M{"Mode Gate (build / plan / ask)"}
    M -->|"Allowed"| X["Execute Tool & Snapshot / Spill Large Output"]
    X --> D{"Doom-loop check & maxTurns"}
    D -->|"Continue"| C
    R -->|"Final text response"| V{"--verify command set & files modified?"}
    V -->|"Yes: run verify"| VP{"Verify passed?"}
    VP -->|"No: feed failure back"| C
    VP -->|"Yes"| S["Persist Node Tree & Output to SQLite (.mahuu/mahuu.db)"]
    V -->|"No"| S
```

## Key Subsystems

### Hybrid Streaming Transport (`src/transport.js`)

- **Local HTTP (`127.0.0.1` / `localhost`)**: Streams SSE chunks directly over `tcp.connect()` for low-latency token display with Ollama, llama.cpp, and LM Studio.
- **HTTPS Cloud APIs**: Uses retry-backed `fetch()` with support for both OpenAI Chat Completions (`openai` protocol) and Anthropic Messages (`anthropic` protocol).

### 5-Stage Tool Parser & JSON Repair (`src/parser.js`)

Small local models often emit malformed or non-native tool calls. The parser handles:
1. Native OpenAI `tool_calls`
2. Anthropic `tool_use` content blocks
3. XML tool tags (`<tool_call>`, `<function=...>`, `<invoke>`)
4. Fenced JSON code blocks
5. Bare JSON objects

A deterministic JSON repair pass fixes trailing commas, unescaped newlines, single quotes, and common argument aliases, and the agent can trigger automatic self-repair retries when parsing still fails.

### Context Hygiene (`src/context.js`)

- **Spill files**: Oversized tool outputs are truncated head+tail and the full output is saved under `.mahuu/outputs/`.
- **Observation masking**: Older tool outputs in the conversation are replaced with compact placeholders to preserve token budget.
- **History compaction**: `/compact` (or automatic budget pressure) summarizes older turns while keeping recent context intact.

### SQLite Session Store (`src/store.js`)

All state is stored locally in `.mahuu/mahuu.db`:
- **Conversation node tree**: Every turn creates a node linked to its parent, enabling `/tree`, `/branch <node_id>`, and `/rewind`.
- **File snapshots**: `edit` and `write` record prior file contents so `/undo` can roll back changes.
- **Cowork state**: Topics, memories, and task checklists persist across sessions.
