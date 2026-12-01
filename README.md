<div align="center">

<img src="docs/assets/mahuu.png" alt="Mahuu mascot" width="220" />

# Mahuu

**A lightweight, zero-dependency AI cowork & coding agent harness running on the [Fairyfly (`ff`)](https://github.com/AbdElMajidOuhamane/ff) JavaScript runtime.**

Designed so small local models (3B–14B via Ollama, llama.cpp, LM Studio) perform reliably alongside frontier cloud models (OpenAI, Anthropic, OpenRouter, Groq).

[Quick Start](#quick-start) · [Configuration](docs/configuration.md) · [CLI & Commands](docs/cli-and-commands.md) · [Tools & Modes](docs/tools-and-modes.md) · [Architecture](docs/architecture.md) · [HTTP API](docs/http-api.md)

</div>

---

## Highlights

- **Tiny footprint**: Pure ESM JavaScript on Fairyfly (`~5 MB` RSS base) with zero npm dependencies.
- **Local-first & cloud-ready**: Ships with presets for `ollama`, `llamacpp`, `lmstudio`, `openai`, `anthropic`, `openrouter`, and `groq`.
- **Hybrid streaming transport**: Live SSE token streaming over `tcp.connect()` for local HTTP endpoints (`127.0.0.1` / `localhost`), and retry-backed `fetch()` for HTTPS cloud APIs.
- **Resilient 5-stage tool parser & JSON repairer**: Handles native `tool_calls`, Anthropic `tool_use`, `<tool_call>` / `<function=...>` / `<invoke>` XML tags, fenced JSON, and bare JSON — with deterministic repair and automatic self-repair retries.
- **Hashline `read` + 3-tier `edit`**: Every `read()` line is tagged with `LINE:HASH | code`. `edit()` supports exact match, line-range + hash verification, and whitespace-normalized fuzzy match.
- **Context hygiene for small models**: Automatic workspace repo map, head+tail output truncation with spill files (`.mahuu/outputs`), observation masking of older tool outputs, and structured history compaction.
- **Agent modes**: Switch between `build` (full access), `plan` (read-only), and `ask` (confirm before mutating tools) via `--mode`, `/plan` / `/build` / `/ask`, or `Shift+Tab`.
- **Cowork workflows**: Organize work by topics & subject profiles (`general`, `coding`, `research`, `writing`, `data`, `study`), persist memories, manage task checklists, search/fetch the web, and schedule recurring prompts with `ff.cron`.
- **Safety & session trees**: Doom-loop detection, `--verify <cmd>` auto-verify-and-fix loop, and SQLite session persistence (`.mahuu/mahuu.db`) with `/tree`, `/branch`, `/rewind`, and `/undo` file snapshots.
- **Local HTTP JSON API**: Serve sessions and one-shot/multi-turn runs over HTTP with `--serve`.

## Quick Start

### Prerequisites

1. **Fairyfly (`ff`) runtime** — installed globally on `PATH`.
2. **A model provider** — e.g., [Ollama](https://ollama.com/) running locally (defaults to `qwen3.5:4b` at `http://127.0.0.1:11434/v1`) or an API key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`).

### Examples

```sh
# Start interactive REPL with local Ollama (default: qwen3.5:4b)
./mahuu

# One-shot headless mode with auto-verification
./mahuu -p "fix the failing test" --verify "./test/run.sh"

# Start in read-only plan mode
./mahuu --plan

# Switch provider and model
./mahuu --provider llamacpp --model qwen2.5-coder-7b-instruct
./mahuu --provider anthropic --model claude-sonnet-4-20250514

# Start local HTTP JSON API server on port 4040
./mahuu --serve 4040
```

## Interactive Shortcuts

| Shortcut / Syntax | Action |
|---|---|
| `Shift+Tab` | Cycle agent mode (`build` → `plan` → `ask`) |
| `Esc×2` | Interrupt active generation or open rewind menu on empty line |
| `Tab` | Auto-complete slash commands |
| `↑` / `↓` | Navigate input history |
| `@path/to/file[:s-e]` | Attach a file (or line range) into the prompt |
| `!<cmd>` | Run a shell command directly (no LLM call) |
| `!!<cmd>` | Run a shell command and attach output for the next turn |
| `\` at EOL or `"""` | Enter multi-line prompt |

## Documentation

| Guide | Covers |
|---|---|
| [Configuration](docs/configuration.md) | Prerequisites, config precedence, providers, env vars, `MAHUU.md`, and skills |
| [CLI & Commands](docs/cli-and-commands.md) | CLI flags, interactive keybindings, prompt shortcuts, and all slash commands |
| [Tools & Modes](docs/tools-and-modes.md) | `build` / `plan` / `ask` modes, all 11 built-in tools, and cowork workflows |
| [Architecture](docs/architecture.md) | `src/` module map, agent turn flow, transport, parser, context hygiene, and SQLite store |
| [HTTP API](docs/http-api.md) | `--serve` endpoints (`GET /health`, `GET /v1/sessions`, `POST /v1/run`) |

## Running Tests

```sh
./test/run.sh
```

## License

MIT — see [LICENSE](LICENSE).
