const ARG_ALIASES = {
  file_path: "path",
  filepath: "path",
  file: "path",
  filename: "path",
  dir: "path",
  directory: "path",
  cmd: "command",
  shell: "command",
  old_str: "old_text",
  old_string: "old_text",
  search: "old_text",
  new_str: "new_text",
  new_string: "new_text",
  replace: "new_text",
  query: "pattern",
  regex: "pattern",
  data: "content",
  text: "content",
  line_start: "start_line",
  from_line: "start_line",
  line_end: "end_line",
  to_line: "end_line",
};

/**
 * Extracts <think>...</think> and <thought>...</thought> blocks from text.
 */
export function extractThinking(text) {
  if (!text) return { thinking: "", visible: "" };
  const thoughts = [];
  let visible = String(text).replace(
    /<(?:think|thought)>([\s\S]*?)<\/(?:think|thought)>/gi,
    (_, inner) => {
      if (inner && inner.trim()) thoughts.push(inner.trim());
      return "";
    }
  );
  // Handle unclosed <think> at end of truncated output
  visible = visible.replace(/<(?:think|thought)>([\s\S]*)$/i, (_, inner) => {
    if (inner && inner.trim()) thoughts.push(inner.trim());
    return "";
  });
  return {
    thinking: thoughts.join("\n\n"),
    visible: visible.trim(),
  };
}

/**
 * Escapes raw control characters (\n, \r, \t) inside JSON double-quoted strings,
 * strips // comments outside strings, and removes trailing commas.
 */
function sanitizeJsonPass(input) {
  let out = "";
  let inStr = false;
  let escaped = false;
  const len = input.length;

  for (let i = 0; i < len; i++) {
    const ch = input[i];
    if (inStr) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inStr = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') {
        out += ch;
        inStr = true;
      } else if (ch === "/" && i + 1 < len && input[i + 1] === "/") {
        while (i < len && input[i] !== "\n") i++;
        if (i < len) out += "\n";
      } else {
        out += ch;
      }
    }
  }

  // Close unclosed string if truncated
  if (inStr) out += '"';

  // Remove trailing commas before } or ]
  out = out.replace(/,\s*([}\]])/g, "$1");

  // Balance unclosed braces/brackets
  const stack = [];
  inStr = false;
  escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === "{") stack.push("}");
      else if (ch === "[") stack.push("]");
      else if ((ch === "}" || ch === "]") && stack.length > 0) {
        stack.pop();
      }
    }
  }
  while (stack.length > 0) {
    out += stack.pop();
  }
  return out;
}

/**
 * Deterministic JSON repair for small-model outputs.
 * Returns parsed value or throws SyntaxError if irreparable.
 */
export function repairJson(raw) {
  if (typeof raw !== "string") return raw;
  let s = raw.trim().replace(/^\uFEFF/, "");

  // Strip surrounding markdown code fences if present
  const fenceMatch = s.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```\s*$/);
  if (fenceMatch) s = fenceMatch[1].trim();

  try {
    return JSON.parse(s);
  } catch (_) {}

  const pass1 = sanitizeJsonPass(s);
  try {
    return JSON.parse(pass1);
  } catch (_) {}

  // Single-quote fallback for keys and simple values
  const singleQuoted = pass1
    .replace(/([{,]\s*)'([^'\\]+)'\s*:/g, '$1"$2":')
    .replace(/:\s*'([^'\\]*)'/g, ':"$1"');
  return JSON.parse(sanitizeJsonPass(singleQuoted));
}

function tryRepairJson(raw) {
  try {
    return { ok: true, value: repairJson(raw) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function findToolDef(name, toolDefs) {
  if (!Array.isArray(toolDefs)) return null;
  return toolDefs.find((t) => t.name === name) || null;
}

export function normalizeToolArgs(name, rawArgs, toolDefs = []) {
  const argsObj =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? { ...rawArgs }
      : {};

  const def = findToolDef(name, toolDefs);
  const props = def?.parameters?.properties || {};

  // Remap aliases only when target key isn't already set
  for (const [k, v] of Object.entries(argsObj)) {
    const canonical = ARG_ALIASES[k];
    if (canonical && !(canonical in argsObj) && (canonical in props || !def)) {
      argsObj[canonical] = v;
      delete argsObj[k];
    }
  }

  // Coerce stringified primitives per schema
  for (const [key, schema] of Object.entries(props)) {
    if (!(key in argsObj)) continue;
    const val = argsObj[key];
    if ((schema.type === "integer" || schema.type === "number") && typeof val === "string") {
      const n = Number(val.trim());
      if (Number.isFinite(n)) argsObj[key] = schema.type === "integer" ? Math.trunc(n) : n;
    } else if (schema.type === "boolean" && typeof val === "string") {
      const low = val.trim().toLowerCase();
      if (low === "true") argsObj[key] = true;
      else if (low === "false") argsObj[key] = false;
    }
  }

  return argsObj;
}

function makeCall(id, name, args, source, toolDefs) {
  return {
    id: id || `call_${crypto.randomUUID().slice(0, 8)}`,
    name: String(name).trim(),
    arguments: normalizeToolArgs(name, args, toolDefs),
    source,
  };
}

function extractCallObject(obj, knownNames, source, toolDefs) {
  if (!obj || typeof obj !== "object") return null;
  const name = obj.name || obj.tool || obj.function;
  if (typeof name !== "string" || !name.trim()) return null;
  if (knownNames.size > 0 && !knownNames.has(name.trim())) return null;
  let args = obj.arguments ?? obj.args ?? obj.input ?? obj.parameters ?? {};
  if (typeof args === "string") {
    const parsed = tryRepairJson(args);
    if (!parsed.ok) return { error: `Invalid JSON arguments for ${name}: ${parsed.error}` };
    args = parsed.value;
  }
  return { call: makeCall(obj.id, name.trim(), args, source, toolDefs) };
}

/**
 * Extracts balanced JSON object substrings starting at '{' from text.
 */
function findBalancedJsonObjects(text) {
  const results = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === "{") {
      let depth = 0;
      let inStr = false;
      let esc = false;
      let j = i;
      for (; j < text.length; j++) {
        const ch = text[j];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === "\\") esc = true;
          else if (ch === '"') inStr = false;
        } else {
          if (ch === '"') inStr = true;
          else if (ch === "{") depth++;
          else if (ch === "}") {
            depth--;
            if (depth === 0) {
              results.push({ start: i, end: j + 1, raw: text.slice(i, j + 1) });
              i = j;
              break;
            }
          }
        }
      }
      if (depth > 0) {
        results.push({ start: i, end: text.length, raw: text.slice(i) });
        break;
      }
    }
    i++;
  }
  return results;
}

/**
 * 5-stage resilient tool-call parser supporting OpenAI native tool_calls,
 * Anthropic tool_use blocks, XML tags (<tool_call>, <function=...>, <invoke>),
 * fenced JSON blocks, and bare JSON tool objects.
 */
export function parseToolCalls(message, toolDefs = []) {
  const knownNames = new Set((toolDefs || []).map((t) => t.name));
  const toolCalls = [];
  const parseErrors = [];

  // Stage 1: Native tool calls (OpenAI or Anthropic)
  if (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0) {
    for (const tc of message.tool_calls) {
      const fnName = tc.function?.name || tc.name;
      const rawArgs = tc.function?.arguments ?? tc.arguments ?? {};
      if (!fnName) continue;
      if (typeof rawArgs === "string") {
        const parsed = tryRepairJson(rawArgs);
        if (parsed.ok) {
          toolCalls.push(makeCall(tc.id, fnName, parsed.value, "native", toolDefs));
        } else {
          parseErrors.push(`Malformed arguments for ${fnName}: ${parsed.error}`);
        }
      } else {
        toolCalls.push(makeCall(tc.id, fnName, rawArgs, "native", toolDefs));
      }
    }
    if (toolCalls.length > 0 || parseErrors.length > 0) {
      const { visible } = extractThinking(message.content || "");
      return { toolCalls, text: visible, parseErrors };
    }
  }

  let text = String(message?.content || "");
  const { visible } = extractThinking(text);
  text = visible;

  // Stage 2a: <tool_call>...</tool_call>
  text = text.replace(/<tool_call>([\s\S]*?)<\/tool_call>/gi, (full, inner) => {
    const parsed = tryRepairJson(inner);
    if (!parsed.ok) {
      parseErrors.push(`Invalid JSON inside <tool_call>: ${parsed.error}`);
      return full;
    }
    const items = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
    let matched = false;
    for (const item of items) {
      const res = extractCallObject(item, knownNames, "xml", toolDefs);
      if (res?.call) {
        toolCalls.push(res.call);
        matched = true;
      } else if (res?.error) {
        parseErrors.push(res.error);
      }
    }
    return matched ? "" : full;
  });

  // Stage 2b: <function=name>{...}</function>
  text = text.replace(/<function=([a-zA-Z0-9_-]+)>([\s\S]*?)<\/function>/gi, (full, name, inner) => {
    const parsed = tryRepairJson(inner.trim() || "{}");
    if (!parsed.ok) {
      parseErrors.push(`Invalid JSON inside <function=${name}>: ${parsed.error}`);
      return full;
    }
    toolCalls.push(makeCall(null, name, parsed.value, "xml-fn", toolDefs));
    return "";
  });

  // Stage 2c: <invoke name="..."><parameter name="...">val</parameter></invoke>
  text = text.replace(/<invoke\s+name=["']([^"']+)["']>([\s\S]*?)<\/invoke>/gi, (full, name, inner) => {
    const args = {};
    let hasParam = false;
    inner.replace(/<parameter\s+name=["']([^"']+)["']>([\s\S]*?)<\/parameter>/gi, (_, pName, pVal) => {
      hasParam = true;
      const trimmed = pVal.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        const p = tryRepairJson(trimmed);
        args[pName] = p.ok ? p.value : pVal;
      } else {
        args[pName] = trimmed;
      }
      return "";
    });
    if (!hasParam && inner.trim()) {
      const parsed = tryRepairJson(inner.trim());
      if (parsed.ok && typeof parsed.value === "object") {
        Object.assign(args, parsed.value);
      }
    }
    toolCalls.push(makeCall(null, name, args, "xml-invoke", toolDefs));
    return "";
  });

  if (toolCalls.length > 0) {
    return { toolCalls, text: text.trim(), parseErrors };
  }

  // Stage 3: Fenced code blocks ```json or ```tool_call
  text = text.replace(/```(?:json|tool_call|tool)?\s*\n([\s\S]*?)```/gi, (full, inner) => {
    const parsed = tryRepairJson(inner);
    if (!parsed.ok) return full;
    const items = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
    let matched = false;
    for (const item of items) {
      const res = extractCallObject(item, knownNames, "fenced", toolDefs);
      if (res?.call) {
        toolCalls.push(res.call);
        matched = true;
      }
    }
    return matched ? "" : full;
  });

  if (toolCalls.length > 0) {
    return { toolCalls, text: text.trim(), parseErrors };
  }

  // Stage 4: Bare JSON objects in text
  const candidates = findBalancedJsonObjects(text);
  const rangesToStrip = [];
  for (const cand of candidates) {
    const parsed = tryRepairJson(cand.raw);
    if (!parsed.ok) {
      if (/"name"\s*:\s*"/.test(cand.raw)) {
        parseErrors.push(`Malformed JSON tool call: ${parsed.error}`);
      }
      continue;
    }
    const res = extractCallObject(parsed.value, knownNames, "bare-json", toolDefs);
    if (res?.call) {
      toolCalls.push(res.call);
      rangesToStrip.push([cand.start, cand.end]);
    } else if (res?.error) {
      parseErrors.push(res.error);
    }
  }

  if (rangesToStrip.length > 0) {
    let cleaned = "";
    let cursor = 0;
    for (const [s, e] of rangesToStrip) {
      cleaned += text.slice(cursor, s);
      cursor = e;
    }
    cleaned += text.slice(cursor);
    text = cleaned;
  }

  // Stage 5: Detect unclosed <tool_call> tag
  if (toolCalls.length === 0 && /<tool_call>/i.test(text) && parseErrors.length === 0) {
    const idx = text.search(/<tool_call>/i);
    const tail = text.slice(idx + 11).trim();
    const parsed = tryRepairJson(tail);
    if (parsed.ok) {
      const res = extractCallObject(parsed.value, knownNames, "xml-unclosed", toolDefs);
      if (res?.call) {
        toolCalls.push(res.call);
        text = text.slice(0, idx);
      } else {
        parseErrors.push("Unclosed <tool_call> tag with unrecognized tool payload.");
      }
    } else {
      parseErrors.push(`Unclosed <tool_call> tag: ${parsed.error}`);
    }
  }

  return { toolCalls, text: text.trim(), parseErrors };
}
