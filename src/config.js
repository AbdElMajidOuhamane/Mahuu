export const VERSION = "0.1.0";

export const PROVIDERS = {
  ollama: {
    baseUrl: "http://127.0.0.1:11434/v1",
    protocol: "openai",
    defaultModel: "qwen3.5:4b",
    local: true,
  },
  llamacpp: {
    baseUrl: "http://127.0.0.1:8080/v1",
    protocol: "openai",
    defaultModel: "local-model",
    local: true,
  },
  lmstudio: {
    baseUrl: "http://127.0.0.1:1234/v1",
    protocol: "openai",
    defaultModel: "local-model",
    local: true,
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    protocol: "openai",
    apiKeyEnv: "OPENAI_API_KEY",
    defaultModel: "gpt-4o-mini",
    local: false,
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com/v1",
    protocol: "anthropic",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    defaultModel: "claude-sonnet-4-20250514",
    local: false,
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    protocol: "openai",
    apiKeyEnv: "OPENROUTER_API_KEY",
    defaultModel: "qwen/qwen-2.5-coder-32b-instruct",
    local: false,
  },
  groq: {
    baseUrl: "https://api.groq.com/openai/v1",
    protocol: "openai",
    apiKeyEnv: "GROQ_API_KEY",
    defaultModel: "llama-3.3-70b-versatile",
    local: false,
  },
};

export const DEFAULT_CONFIG = {
  provider: "ollama",
  model: "qwen3.5:4b",
  baseUrl: "http://127.0.0.1:11434/v1",
  protocol: "openai",
  apiKey: "",
  contextBudget: 12000,
  maxOutputTokens: 4096,
  temperature: 0.2,
  maxTurns: 25,
  maxVerifyRetries: 3,
  toolFormat: "auto", // "native" | "xml" | "auto"
  think: false,
  repomap: true,
  repomapBudget: 1500,
  verifyCmd: "",
  searxngUrl: "",
  tavilyApiKey: "",
  braveApiKey: "",
};

function readJsonFile(path) {
  try {
    if (!fs.exists(path)) return null;
    const raw = fs.readFile(path);
    if (typeof raw !== "string" || !raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (_) {
    return null;
  }
}

export function resolveProviderPreset(providerName, current = {}) {
  const key = String(providerName || "ollama").toLowerCase();
  const preset = PROVIDERS[key];
  if (!preset) {
    return {
      provider: key,
      baseUrl: current.baseUrl || DEFAULT_CONFIG.baseUrl,
      protocol: current.protocol || "openai",
      model: current.model || DEFAULT_CONFIG.model,
      apiKeyEnv: null,
    };
  }
  return {
    provider: key,
    baseUrl: preset.baseUrl,
    protocol: preset.protocol,
    model: preset.defaultModel,
    apiKeyEnv: preset.apiKeyEnv || null,
  };
}

export function loadConfig(cliOpts = {}, cwd = process.cwd()) {
  const cfg = { ...DEFAULT_CONFIG };

  const home = process.env.HOME || "";
  if (home) {
    const userCfg = readJsonFile(`${home}/.mahuu/config.json`);
    if (userCfg) Object.assign(cfg, userCfg);
  }

  const projCfg = readJsonFile(`${cwd}/.mahuu.json`);
  if (projCfg) Object.assign(cfg, projCfg);

  const envProvider = process.env.MAHUU_PROVIDER;
  const targetProvider = cliOpts.provider || envProvider || cfg.provider;
  if (targetProvider && targetProvider !== cfg.provider) {
    const preset = resolveProviderPreset(targetProvider, cfg);
    cfg.provider = preset.provider;
    cfg.baseUrl = preset.baseUrl;
    cfg.protocol = preset.protocol;
    cfg.model = preset.model;
  } else {
    const preset = PROVIDERS[String(cfg.provider).toLowerCase()];
    if (preset) {
      if (!cfg.baseUrl) cfg.baseUrl = preset.baseUrl;
      if (!cfg.protocol) cfg.protocol = preset.protocol;
    }
  }

  if (process.env.MAHUU_MODEL) cfg.model = process.env.MAHUU_MODEL;
  if (process.env.MAHUU_BASE_URL) cfg.baseUrl = process.env.MAHUU_BASE_URL;
  if (process.env.MAHUU_SEARXNG_URL) cfg.searxngUrl = process.env.MAHUU_SEARXNG_URL;
  if (process.env.TAVILY_API_KEY) cfg.tavilyApiKey = process.env.TAVILY_API_KEY;
  if (process.env.BRAVE_API_KEY) cfg.braveApiKey = process.env.BRAVE_API_KEY;
  if (process.env.MAHUU_CONTEXT_BUDGET) {
    const n = Number(process.env.MAHUU_CONTEXT_BUDGET);
    if (Number.isFinite(n) && n > 0) cfg.contextBudget = Math.floor(n);
  }

  const preset = PROVIDERS[String(cfg.provider).toLowerCase()];
  if (process.env.MAHUU_API_KEY) {
    cfg.apiKey = process.env.MAHUU_API_KEY;
  } else if (preset && preset.apiKeyEnv && process.env[preset.apiKeyEnv]) {
    cfg.apiKey = process.env[preset.apiKeyEnv];
  } else if (!cfg.apiKey) {
    cfg.apiKey =
      process.env.OPENAI_API_KEY ||
      process.env.ANTHROPIC_API_KEY ||
      process.env.OPENROUTER_API_KEY ||
      process.env.GROQ_API_KEY ||
      "";
  }

  if (cliOpts.model) cfg.model = cliOpts.model;
  if (cliOpts.baseUrl) cfg.baseUrl = cliOpts.baseUrl;
  if (cliOpts.apiKey) cfg.apiKey = cliOpts.apiKey;
  if (cliOpts.contextBudget) cfg.contextBudget = cliOpts.contextBudget;
  if (cliOpts.maxTurns) cfg.maxTurns = cliOpts.maxTurns;
  if (cliOpts.temperature !== undefined) cfg.temperature = cliOpts.temperature;
  if (cliOpts.verifyCmd !== undefined) cfg.verifyCmd = cliOpts.verifyCmd;
  if (cliOpts.think !== undefined) cfg.think = cliOpts.think;
  if (cliOpts.repomap !== undefined) cfg.repomap = cliOpts.repomap;
  if (cliOpts.toolFormat) cfg.toolFormat = cliOpts.toolFormat;

  cfg.baseUrl = String(cfg.baseUrl).replace(/\/+$/, "");
  return cfg;
}

/**
 * Discovers available models from Ollama (/api/tags) or OpenAI-compatible (/models).
 */
export async function fetchAvailableModels(config) {
  try {
    const base = String(config.baseUrl || "").replace(/\/+$/, "");
    const u = URL.parse(base);
    const isOllama = config.provider === "ollama" || base.includes(":11434");
    if (isOllama && u) {
      const res = await fetch(`${u.origin}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return [];
      const data = await res.json();
      return (data.models || []).map((m) => ({
        name: m.name || m.model,
        sizeBytes: m.size || null,
      }));
    }

    const headers = {};
    if (config.apiKey) headers["authorization"] = `Bearer ${config.apiKey}`;
    const res = await fetch(`${base}/models`, {
      headers,
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.data || []).map((m) => ({
      name: m.id,
      sizeBytes: null,
    }));
  } catch (_) {
    return [];
  }
}

export function saveConfig(config, scope = "global", cwd = process.cwd()) {
  const home = process.env.HOME || "";
  const targetDir = scope === "project" ? cwd : `${home}/.mahuu`;
  const targetPath = scope === "project" ? `${cwd}/.mahuu.json` : `${home}/.mahuu/config.json`;
  if (!targetDir) throw new Error("Cannot determine config directory");
  fs.mkdir(targetDir, true);
  const payload = {
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
    protocol: config.protocol,
    contextBudget: config.contextBudget,
    maxOutputTokens: config.maxOutputTokens,
    temperature: config.temperature,
    think: Boolean(config.think),
    verifyCmd: config.verifyCmd || "",
  };
  fs.writeFile(targetPath, JSON.stringify(payload, null, 2) + "\n");
  return targetPath;
}
