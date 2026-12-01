import { parseToolCalls } from "./parser.js";

const TCP_CHUNK_SIZE = 16000; // Fairyfly tcp.write cap is 16384 bytes

function concatBytes(a, b) {
  if (!a || a.length === 0) return b;
  if (!b || b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function indexOfSubarray(haystack, needle, fromIndex = 0) {
  outer: for (let i = fromIndex; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function isIpv4Literal(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

/**
 * Returns { ip, port, pathPrefix } if URL is plain HTTP targeting localhost or an IP literal,
 * so we can stream live SSE tokens over Fairyfly's tcp.connect().
 */
export function getLocalTcpTarget(urlStr) {
  const u = URL.parse(urlStr);
  if (!u || u.protocol !== "http:") return null;
  let host = (u.hostname || "").toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  let ip = null;
  if (host === "localhost") ip = "127.0.0.1";
  else if (isIpv4Literal(host) || host === "::1") ip = host;
  if (!ip) return null;

  const port = u.port ? Number(u.port) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const basePath = (u.pathname || "").replace(/\/+$/, "");
  return { ip, port, hostHeader: u.host, basePath };
}

function toOpenAITools(toolDefs) {
  if (!Array.isArray(toolDefs) || toolDefs.length === 0) return undefined;
  return toolDefs.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

function toAnthropicTools(toolDefs) {
  if (!Array.isArray(toolDefs) || toolDefs.length === 0) return undefined;
  return toolDefs.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}

function buildOpenAIBody(config, messages, tools, stream) {
  const body = {
    model: config.model,
    messages: messages.map((m) => {
      const msg = { role: m.role, content: m.content ?? "" };
      if (m.tool_calls) msg.tool_calls = m.tool_calls;
      if (m.tool_call_id) msg.tool_call_id = m.tool_call_id;
      if (m.name && m.role === "tool") msg.name = m.name;
      return msg;
    }),
    temperature: config.temperature ?? 0.2,
    max_tokens: config.maxOutputTokens ?? 2048,
    stream: Boolean(stream),
  };
  if (stream) {
    body.stream_options = { include_usage: true };
  }
  const oaiTools = toOpenAITools(tools);
  if (oaiTools && config.toolFormat !== "xml") {
    body.tools = oaiTools;
    body.tool_choice = "auto";
  }
  return body;
}

function buildAnthropicPayload(config, messages, tools) {
  let system = "";
  const conv = [];
  for (const m of messages) {
    if (m.role === "system") {
      system += (system ? "\n\n" : "") + (m.content || "");
    } else if (m.role === "assistant") {
      const blocks = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          let input = {};
          try {
            input =
              typeof tc.function?.arguments === "string"
                ? JSON.parse(tc.function.arguments || "{}")
                : tc.function?.arguments || {};
          } catch (_) {}
          blocks.push({
            type: "tool_use",
            id: tc.id,
            name: tc.function?.name || tc.name,
            input,
          });
        }
      }
      conv.push({ role: "assistant", content: blocks.length ? blocks : "" });
    } else if (m.role === "tool") {
      const block = {
        type: "tool_result",
        tool_use_id: m.tool_call_id,
        content: String(m.content || ""),
      };
      const prev = conv[conv.length - 1];
      if (prev && prev.role === "user" && Array.isArray(prev.content)) {
        prev.content.push(block);
      } else {
        conv.push({ role: "user", content: [block] });
      }
    } else {
      conv.push({ role: "user", content: String(m.content || "") });
    }
  }

  const body = {
    model: config.model,
    max_tokens: config.maxOutputTokens ?? 2048,
    temperature: config.temperature ?? 0.2,
    messages: conv,
  };
  if (system) body.system = system;
  const antTools = toAnthropicTools(tools);
  if (antTools && config.toolFormat !== "xml") body.tools = antTools;
  return body;
}

function parseHttpHeaders(headerText) {
  const lines = headerText.split(/\r?\n/);
  const statusLine = lines[0] || "";
  const statusMatch = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/);
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  const headers = {};
  for (let i = 1; i < lines.length; i++) {
    const colon = lines[i].indexOf(":");
    if (colon === -1) continue;
    const k = lines[i].slice(0, colon).trim().toLowerCase();
    const v = lines[i].slice(colon + 1).trim();
    headers[k] = headers[k] ? `${headers[k]}, ${v}` : v;
  }
  return { status, headers };
}

/**
 * Incremental HTTP/1.1 chunked transfer-encoding decoder.
 */
class ChunkedDecoder {
  constructor() {
    this.buf = new Uint8Array(0);
    this.done = false;
    this.decoder = new TextDecoder();
    this.crlf = new Uint8Array([13, 10]);
  }

  push(bytes) {
    if (this.done || !bytes || bytes.length === 0) return new Uint8Array(0);
    this.buf = concatBytes(this.buf, bytes);
    let out = new Uint8Array(0);

    while (this.buf.length > 0 && !this.done) {
      const lineEnd = indexOfSubarray(this.buf, this.crlf);
      if (lineEnd === -1) break;
      const sizeLine = this.decoder.decode(this.buf.slice(0, lineEnd)).split(";")[0].trim();
      const chunkSize = parseInt(sizeLine, 16);
      if (!Number.isFinite(chunkSize) || chunkSize < 0) {
        this.done = true;
        break;
      }
      if (chunkSize === 0) {
        this.done = true;
        this.buf = new Uint8Array(0);
        break;
      }
      const totalNeeded = lineEnd + 2 + chunkSize + 2;
      if (this.buf.length < totalNeeded) break;
      const chunkData = this.buf.slice(lineEnd + 2, lineEnd + 2 + chunkSize);
      out = concatBytes(out, chunkData);
      this.buf = this.buf.slice(totalNeeded);
    }
    return out;
  }
}

/**
 * Streams OpenAI-compatible SSE over Fairyfly tcp.connect().
 */
async function streamOpenAITcp({ target, config, messages, tools, onToken, signal }) {
  const endpointPath = `${target.basePath}/chat/completions`;
  const payload = JSON.stringify(buildOpenAIBody(config, messages, tools, true));
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const bodyBytes = encoder.encode(payload);

  const headerLines = [
    `POST ${endpointPath} HTTP/1.1`,
    `Host: ${target.hostHeader}`,
    `Content-Type: application/json`,
    `Accept: text/event-stream`,
    `Content-Length: ${bodyBytes.length}`,
    `Connection: close`,
  ];
  if (config.apiKey) {
    headerLines.push(`Authorization: Bearer ${config.apiKey}`);
  }
  const reqHead = encoder.encode(headerLines.join("\r\n") + "\r\n\r\n");
  const fullReq = concatBytes(reqHead, bodyBytes);

  let keepAlive = null;
  const armKeepAlive = () => {
    keepAlive = setTimeout(armKeepAlive, 60000);
  };
  armKeepAlive();
  const clearKeepAlive = () => {
    if (keepAlive) {
      clearTimeout(keepAlive);
      keepAlive = null;
    }
  };
  let sock = null;
  let aborted = false;
  let rejectAbort = null;
  const abortPromise = signal
    ? new Promise((_, reject) => {
        rejectAbort = reject;
      })
    : null;
  if (abortPromise) abortPromise.catch(() => {});

  const onAbort = () => {
    aborted = true;
    try {
      if (sock) sock.close();
    } catch (_) {}
    if (rejectAbort) {
      rejectAbort(signal?.reason || new Error("Aborted"));
      rejectAbort = null;
    }
  };
  if (signal) {
    if (signal.aborted) {
      clearKeepAlive();
      onAbort();
      throw signal.reason || new Error("Aborted");
    }
    signal.addEventListener("abort", onAbort);
  }

  const raceAbort = (p) => {
    if (!abortPromise) return p;
    p.catch(() => {});
    return Promise.race([p, abortPromise]);
  };

  try {
    sock = await raceAbort(tcp.connect(target.ip, target.port));
    // Write in <= 16000-byte slices (Fairyfly tcp.write cap is 16384 bytes)
    for (let offset = 0; offset < fullReq.length; offset += TCP_CHUNK_SIZE) {
      if (aborted || signal?.aborted) throw signal?.reason || new Error("Aborted");
      const end = Math.min(offset + TCP_CHUNK_SIZE, fullReq.length);
      await raceAbort(sock.write(fullReq.slice(offset, end)));
    }

    const headerSep = new Uint8Array([13, 10, 13, 10]);
    let rawBuf = new Uint8Array(0);
    let parsedHeaders = null;
    let isChunked = false;
    let isSSE = false;
    let sseDone = false;
    let contentLength = null;
    let receivedBodyBytes = 0;
    const chunkedDecoder = new ChunkedDecoder();
    let sseByteBuf = new Uint8Array(0);
    let plainBodyBytes = new Uint8Array(0);

    let content = "";
    let thinking = "";
    let inThinkStream = false;
    let finishReason = null;
    let usage = null;
    const toolCallAcc = new Map(); // index -> { id, name, arguments }

    const processSseLine = (line) => {
      const trimmed = line.replace(/\r$/, "").trim();
      if (!trimmed || trimmed.startsWith(":")) return;
      if (!trimmed.startsWith("data:")) return;
      const dataStr = trimmed.slice(5).trim();
      if (dataStr === "[DONE]") {
        sseDone = true;
        return;
      }

      let chunk;
      try {
        chunk = JSON.parse(dataStr);
      } catch (_) {
        return;
      }
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = choice.finish_reason;

      const delta = choice.delta || {};
      if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
        if (!inThinkStream) {
          inThinkStream = true;
          if (onToken) onToken("<think>");
        }
        thinking += delta.reasoning_content;
        if (onToken) onToken(delta.reasoning_content);
      }
      if (typeof delta.content === "string" && delta.content) {
        if (inThinkStream) {
          inThinkStream = false;
          if (onToken) onToken("</think>");
        }
        content += delta.content;
        if (onToken) onToken(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          if (!toolCallAcc.has(idx)) {
            toolCallAcc.set(idx, { id: tc.id || "", name: "", arguments: "" });
          }
          const entry = toolCallAcc.get(idx);
          if (tc.id) entry.id = tc.id;
          if (tc.function?.name) entry.name += tc.function.name;
          if (tc.function?.arguments) entry.arguments += tc.function.arguments;
        }
      }
    };

    const feedBodyBytes = (bytes) => {
      if (!bytes || bytes.length === 0) return;
      receivedBodyBytes += bytes.length;
      if (!isSSE) {
        plainBodyBytes = concatBytes(plainBodyBytes, bytes);
        return;
      }
      sseByteBuf = concatBytes(sseByteBuf, bytes);
      let start = 0;
      for (let i = 0; i < sseByteBuf.length; i++) {
        if (sseByteBuf[i] === 10) {
          // '\n' is ASCII 0x0A, never appears inside multi-byte UTF-8
          const line = decoder.decode(sseByteBuf.slice(start, i));
          processSseLine(line);
          start = i + 1;
        }
      }
      if (start > 0) {
        sseByteBuf = sseByteBuf.slice(start);
      }
    };

    const isBodyComplete = () =>
      (isSSE && sseDone) ||
      (isChunked && chunkedDecoder.done) ||
      (!isChunked && contentLength !== null && receivedBodyBytes >= contentLength);

    while (true) {
      if (aborted || signal?.aborted) throw signal?.reason || new Error("Aborted");
      let chunk;
      try {
        chunk = await raceAbort(sock.read());
      } catch (e) {
        if (!aborted && String(e).includes("EOF")) break;
        throw e;
      }
      if (chunk === null) break;

      if (!parsedHeaders) {
        rawBuf = concatBytes(rawBuf, chunk);
        const sepIdx = indexOfSubarray(rawBuf, headerSep);
        if (sepIdx !== -1) {
          const headText = decoder.decode(rawBuf.slice(0, sepIdx));
          parsedHeaders = parseHttpHeaders(headText);
          const te = (parsedHeaders.headers["transfer-encoding"] || "").toLowerCase();
          const ct = (parsedHeaders.headers["content-type"] || "").toLowerCase();
          const clRaw = parsedHeaders.headers["content-length"];
          if (clRaw !== undefined) {
            const clNum = Number(clRaw);
            if (Number.isFinite(clNum) && clNum >= 0) contentLength = clNum;
          }
          isChunked = te.includes("chunked");
          isSSE = parsedHeaders.status >= 200 && parsedHeaders.status < 300 && ct.includes("text/event-stream");
          const remainder = rawBuf.slice(sepIdx + 4);
          rawBuf = new Uint8Array(0);
          if (remainder.length > 0) {
            feedBodyBytes(isChunked ? chunkedDecoder.push(remainder) : remainder);
          }
          if (isBodyComplete()) break;
        }
      } else {
        feedBodyBytes(isChunked ? chunkedDecoder.push(chunk) : chunk);
        if (isBodyComplete()) break;
      }
    }

    if (inThinkStream) {
      inThinkStream = false;
      if (onToken) onToken("</think>");
    }

    if (!parsedHeaders) {
      throw new Error("Empty or invalid HTTP response from local server");
    }

    if (isSSE && sseByteBuf.length > 0) {
      processSseLine(decoder.decode(sseByteBuf));
    }

    if (parsedHeaders.status < 200 || parsedHeaders.status >= 300) {
      const errText = decoder.decode(plainBodyBytes);
      throw new Error(`HTTP ${parsedHeaders.status}: ${errText.slice(0, 400)}`);
    }

    if (!isSSE) {
      const jsonText = decoder.decode(plainBodyBytes);
      const data = JSON.parse(jsonText);
      const msg = data.choices?.[0]?.message || {};
      const parsed = parseToolCalls(msg, tools);
      if (parsed.text && onToken) onToken(parsed.text);
      return {
        content: parsed.text,
        thinking: msg.reasoning_content || "",
        toolCalls: parsed.toolCalls,
        parseErrors: parsed.parseErrors,
        usage: data.usage || null,
        finishReason: data.choices?.[0]?.finish_reason || "stop",
      };
    }

    const nativeToolCalls = [];
    for (const [, tc] of [...toolCallAcc.entries()].sort((a, b) => a[0] - b[0])) {
      nativeToolCalls.push({
        id: tc.id || `call_${crypto.randomUUID().slice(0, 8)}`,
        type: "function",
        function: { name: tc.name, arguments: tc.arguments },
      });
    }

    const parsed = parseToolCalls(
      { content, tool_calls: nativeToolCalls.length ? nativeToolCalls : undefined },
      tools
    );

    return {
      content: parsed.text,
      thinking,
      toolCalls: parsed.toolCalls,
      parseErrors: parsed.parseErrors,
      usage,
      finishReason: finishReason || "stop",
    };
  } catch (err) {
    if (aborted) throw signal?.reason || new Error("Aborted");
    throw err;
  } finally {
    if (signal) {
      try {
        signal.removeEventListener("abort", onAbort);
      } catch (_) {}
    }
    try {
      if (sock) sock.close();
    } catch (_) {}
    if (aborted) {
      await new Promise((r) => setTimeout(r, 30));
    }
    clearKeepAlive();
  }
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Remote/HTTPS completion using Fairyfly's fetch() with retry on 429/5xx.
 */
async function callHttpFetch({ config, messages, tools, onToken, signal }) {
  const isAnthropic = config.protocol === "anthropic";
  const url = isAnthropic
    ? `${config.baseUrl}/messages`
    : `${config.baseUrl}/chat/completions`;

  const headers = { "content-type": "application/json" };
  if (isAnthropic) {
    if (config.apiKey) headers["x-api-key"] = config.apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (config.apiKey) {
    headers["authorization"] = `Bearer ${config.apiKey}`;
  }

  const bodyObj = isAnthropic
    ? buildAnthropicPayload(config, messages, tools)
    : buildOpenAIBody(config, messages, tools, false);
  const bodyStr = JSON.stringify(bodyObj);

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: bodyStr,
        signal,
      });
      const rawText = await res.text();
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}: ${rawText.slice(0, 300)}`);
        if (attempt < 2) {
          await sleepMs(400 * (attempt + 1));
          continue;
        }
        throw lastErr;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 400)}`);
      }

      const data = JSON.parse(rawText);
      if (isAnthropic) {
        let textContent = "";
        let thinking = "";
        const nativeCalls = [];
        for (const block of data.content || []) {
          if (block.type === "thinking" && block.thinking) {
            thinking += block.thinking;
          } else if (block.type === "text" && block.text) {
            textContent += block.text;
          } else if (block.type === "tool_use") {
            nativeCalls.push({
              id: block.id,
              function: { name: block.name, arguments: block.input || {} },
            });
          }
        }
        const parsed = parseToolCalls(
          { content: textContent, tool_calls: nativeCalls.length ? nativeCalls : undefined },
          tools
        );
        if (parsed.text && onToken) onToken(parsed.text);
        return {
          content: parsed.text,
          thinking,
          toolCalls: parsed.toolCalls,
          parseErrors: parsed.parseErrors,
          usage: data.usage
            ? {
                prompt_tokens: data.usage.input_tokens || 0,
                completion_tokens: data.usage.output_tokens || 0,
              }
            : null,
          finishReason: data.stop_reason || "stop",
        };
      }

      const msg = data.choices?.[0]?.message || {};
      const parsed = parseToolCalls(msg, tools);
      if (parsed.text && onToken) onToken(parsed.text);
      return {
        content: parsed.text,
        thinking: msg.reasoning_content || "",
        toolCalls: parsed.toolCalls,
        parseErrors: parsed.parseErrors,
        usage: data.usage || null,
        finishReason: data.choices?.[0]?.finish_reason || "stop",
      };
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err;
      if (attempt < 2 && String(err).includes("Network error")) {
        await sleepMs(400 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error("Request failed");
}

export async function chatCompletion({ config, messages, tools, onToken, signal }) {
  const localTarget = config.protocol !== "anthropic" ? getLocalTcpTarget(config.baseUrl) : null;
  if (localTarget) {
    return streamOpenAITcp({ target: localTarget, config, messages, tools, onToken, signal });
  }
  return callHttpFetch({ config, messages, tools, onToken, signal });
}
