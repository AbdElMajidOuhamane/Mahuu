# Configuration

This guide covers Fairyfly runtime resolution, configuration files, provider presets, environment variables, project instructions, and custom skills.

## Prerequisites

Mahuu requires the [Fairyfly (`ff`)](https://github.com/AbdElMajidOuhamane/ff) JavaScript runtime installed globally and available on your `PATH`:

```sh
ff --version
```

By default, `./mahuu` passes `--allow-read --allow-write --allow-net --allow-env --allow-run --max-heap=256MB` to `ff`. Set `MAHUU_FF_FLAGS` to override these flags:

```sh
MAHUU_FF_FLAGS="--allow-read --allow-write --allow-net --allow-env --allow-run --max-heap=512MB" ./mahuu
```

## Configuration Precedence

Mahuu loads settings from lowest to highest priority:

1. Built-in defaults (`DEFAULT_CONFIG` in `src/config.js`)
2. User config file: `~/.mahuu/config.json`
3. Project config file: `./.mahuu.json` (in the current working directory)
4. Environment variables (`MAHUU_*` and provider API key env vars)
5. CLI flags (`--provider`, `--model`, `--base-url`, `--api-key`, `--context-budget`, `--verify`, `--think`, `--no-repomap`, `--tool-format`, etc.)

You can persist your active settings at any time from the REPL with `/save` (writes `~/.mahuu/config.json`) or `/save project` (writes `./.mahuu.json`).

### Example `.mahuu.json`

```json
{
  "provider": "ollama",
  "model": "qwen3.5:4b",
  "baseUrl": "http://127.0.0.1:11434/v1",
  "protocol": "openai",
  "contextBudget": 12000,
  "maxOutputTokens": 4096,
  "temperature": 0.2,
  "think": false,
  "verifyCmd": "./test/run.sh"
}
```

## Built-in Provider Presets

| Provider | Default Base URL | Protocol | Default Model | API Key Env Var |
|---|---|---|---|---|
| `ollama` (default) | `http://127.0.0.1:11434/v1` | `openai` | `qwen3.5:4b` | — (local) |
| `llamacpp` | `http://127.0.0.1:8080/v1` | `openai` | `local-model` | — (local) |
| `lmstudio` | `http://127.0.0.1:1234/v1` | `openai` | `local-model` | — (local) |
| `openai` | `https://api.openai.com/v1` | `openai` | `gpt-4o-mini` | `OPENAI_API_KEY` |
| `anthropic` | `https://api.anthropic.com/v1` | `anthropic` | `claude-sonnet-4-20250514` | `ANTHROPIC_API_KEY` |
| `openrouter` | `https://openrouter.ai/api/v1` | `openai` | `qwen/qwen-2.5-coder-32b-instruct` | `OPENROUTER_API_KEY` |
| `groq` | `https://api.groq.com/openai/v1` | `openai` | `llama-3.3-70b-versatile` | `GROQ_API_KEY` |

## Environment Variables

| Variable | Description |
|---|---|
| `MAHUU_FF_FLAGS` | Override the default Fairyfly runtime flags passed by `./mahuu` |
| `MAHUU_PROVIDER` | Active provider preset (`ollama`, `llamacpp`, `lmstudio`, `openai`, `anthropic`, `openrouter`, `groq`) |
| `MAHUU_MODEL` | Override model ID |
| `MAHUU_BASE_URL` | Override OpenAI/Anthropic base URL |
| `MAHUU_API_KEY` | Explicit API key (takes precedence over provider-specific key env vars) |
| `MAHUU_CONTEXT_BUDGET` | Context token budget (positive integer; default `12000`) |
| `MAHUU_SEARXNG_URL` | SearXNG instance URL for `web_search` and `/web` |
| `TAVILY_API_KEY` | Tavily API key for `web_search` and `/web` |
| `BRAVE_API_KEY` | Brave Search API key for `web_search` and `/web` |
| `OPENAI_API_KEY` | OpenAI API key (also used as fallback when no provider key is set) |
| `ANTHROPIC_API_KEY` | Anthropic API key |
| `OPENROUTER_API_KEY` | OpenRouter API key |
| `GROQ_API_KEY` | Groq API key |

## Project Instructions

At startup, Mahuu checks the workspace for project instructions in the following order and injects the first non-empty file (up to 4,096 characters) into the system prompt:

1. `./AGENTS.md`
2. `./MAHUU.md`
3. `./.mahuu/AGENTS.md`

## Custom Skills

Mahuu discovers Markdown skill files from:

1. `./.mahuu/skills/*.md` (project-local, takes precedence on name collisions)
2. `~/.mahuu/skills/*.md` (user-global)

Each skill file can include optional YAML frontmatter for `name` and `description`:

```markdown
---
name: release-checklist
description: Steps to verify and tag a release
---

1. Run `./test/run.sh`
2. Check git status and diff
```

Discovered skills are listed in the system prompt so the agent can read them with `read()` when relevant.
