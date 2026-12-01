export function decodeHtmlEntities(str) {
  if (!str) return "";
  return String(str)
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    });
}

export function htmlToReadableText(html) {
  if (!html) return "";
  let text = String(html);

  // Drop non-content blocks
  text = text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|nav|footer)[^>]*>[\s\S]*?<\/\1>/gi, " ");

  // Preserve block structure as newlines
  text = text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(?:p|div|section|article|header|main|h[1-6]|li|tr|blockquote|pre)[^>]*>/gi, "\n");

  // Strip remaining HTML tags
  text = text.replace(/<[^>]+>/g, " ");
  text = decodeHtmlEntities(text);

  // Collapse spaces on each line and collapse >2 consecutive blank lines
  const lines = text
    .split("\n")
    .map((l) => l.replace(/[ \t\r]+/g, " ").trim());

  const out = [];
  let blankRun = 0;
  for (const line of lines) {
    if (!line) {
      blankRun++;
      if (blankRun <= 1) out.push("");
    } else {
      blankRun = 0;
      out.push(line);
    }
  }
  return out.join("\n").trim();
}

function unwrapDuckDuckGoUrl(href) {
  const clean = decodeHtmlEntities(href || "").trim();
  if (!clean) return "";
  const full = clean.startsWith("//") ? `https:${clean}` : clean;
  const u = URL.parse(full, "https://html.duckduckgo.com");
  if (u && u.searchParams) {
    const uddg = u.searchParams.get("uddg");
    if (uddg) {
      try {
        return decodeURIComponent(uddg);
      } catch (_) {
        return uddg;
      }
    }
  }
  return full;
}

export function parseDuckDuckGoHtml(html, maxResults = 5) {
  const results = [];
  const src = String(html || "");
  const linkRe = /<a[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<(?:a|div|span)[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/gi;

  const links = [];
  let m;
  while ((m = linkRe.exec(src)) !== null) {
    links.push({
      index: m.index,
      url: unwrapDuckDuckGoUrl(m[1]),
      title: decodeHtmlEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(),
    });
  }

  const snippets = [];
  while ((m = snippetRe.exec(src)) !== null) {
    snippets.push({
      index: m.index,
      text: decodeHtmlEntities(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(),
    });
  }

  for (let i = 0; i < links.length && results.length < maxResults; i++) {
    const l = links[i];
    if (!l.url || l.url.includes("duckduckgo.com/y.js")) continue;
    const nextIdx = i + 1 < links.length ? links[i + 1].index : Infinity;
    const snip = snippets.find((s) => s.index > l.index && s.index < nextIdx);
    results.push({
      title: l.title || l.url,
      url: l.url,
      snippet: snip ? snip.text : "",
    });
  }
  return results;
}

function formatSearchResults(query, provider, results) {
  if (!results || results.length === 0) {
    return `No results found for "${query}" (${provider}).`;
  }
  return results
    .map((r, i) => {
      const snip = r.snippet ? `\n   ${r.snippet}` : "";
      return `${i + 1}. ${r.title}\n   ${r.url}${snip}`;
    })
    .join("\n\n");
}

async function searchSearxng(query, maxResults, searxngUrl) {
  const base = String(searxngUrl).replace(/\/+$/, "");
  const url = `${base}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}`);
  const data = await res.json();
  return (data.results || []).slice(0, maxResults).map((r) => ({
    title: r.title || r.url,
    url: r.url,
    snippet: r.content || r.snippet || "",
  }));
}

async function searchTavily(query, maxResults, apiKey) {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ api_key: apiKey, query, max_results: maxResults }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
  const data = await res.json();
  return (data.results || []).slice(0, maxResults).map((r) => ({
    title: r.title || r.url,
    url: r.url,
    snippet: r.content || "",
  }));
}

async function searchBrave(query, maxResults, apiKey) {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
  const res = await fetch(url, {
    headers: { accept: "application/json", "x-subscription-token": apiKey },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Brave HTTP ${res.status}`);
  const data = await res.json();
  return (data.web?.results || []).slice(0, maxResults).map((r) => ({
    title: r.title || r.url,
    url: r.url,
    snippet: r.description || "",
  }));
}

async function searchDuckDuckGo(query, maxResults) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: {
      "user-agent": "Mozilla/5.0 (compatible; mahuu/0.1)",
      accept: "text/html",
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const html = await res.text();
  return parseDuckDuckGoHtml(html, maxResults);
}

export async function webSearch(query, { maxResults = 5, config = {} } = {}) {
  const q = String(query || "").trim();
  if (!q) return { ok: false, provider: "none", results: [], output: "Missing search query." };
  const limit = Math.min(10, Math.max(1, Number(maxResults) || 5));

  const attempts = [];
  if (config.searxngUrl) {
    attempts.push({ name: "searxng", fn: () => searchSearxng(q, limit, config.searxngUrl) });
  }
  if (config.tavilyApiKey) {
    attempts.push({ name: "tavily", fn: () => searchTavily(q, limit, config.tavilyApiKey) });
  }
  if (config.braveApiKey) {
    attempts.push({ name: "brave", fn: () => searchBrave(q, limit, config.braveApiKey) });
  }
  attempts.push({ name: "duckduckgo", fn: () => searchDuckDuckGo(q, limit) });

  let lastErr = null;
  for (const provider of attempts) {
    try {
      const results = await provider.fn();
      return {
        ok: true,
        provider: provider.name,
        results,
        output: formatSearchResults(q, provider.name, results),
        summary: `${results.length} results (${provider.name})`,
      };
    } catch (err) {
      lastErr = err;
    }
  }

  return {
    ok: false,
    provider: "none",
    results: [],
    output: `Web search failed: ${lastErr?.message || String(lastErr)}`,
    summary: "search failed",
  };
}

export async function webFetch(
  urlStr,
  { maxChars = 6000, spillDir = null, truncateOutput = null } = {}
) {
  const target = String(urlStr || "").trim();
  const parsed = URL.parse(target);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return { ok: false, status: 0, url: target, output: `Invalid URL (must be http/https): ${target}` };
  }

  try {
    const res = await fetch(target, {
      headers: {
        "user-agent": "mahuu/0.1 (+https://github.com/AbdElMajidOuhamane/ff)",
        accept: "text/html,application/json,text/plain,*/*",
      },
      signal: AbortSignal.timeout(15000),
    });

    const ct = (res.headers?.get?.("content-type") || "").toLowerCase();
    const raw = await res.text();
    const bodyText = ct.includes("text/html") || /^\s*<!doctype\s+html/i.test(raw)
      ? htmlToReadableText(raw)
      : raw.trim();

    const limit = Math.min(20000, Math.max(500, Number(maxChars) || 6000));
    const formatted = truncateOutput
      ? truncateOutput(bodyText, { maxLines: 140, maxChars: limit, spillDir, label: "web" })
      : bodyText.length > limit
      ? bodyText.slice(0, limit) + `\n[... truncated ${bodyText.length - limit} chars ...]`
      : bodyText;

    return {
      ok: res.ok,
      status: res.status,
      url: res.url || target,
      output: `HTTP ${res.status} (${res.url || target})\n\n${formatted || "(empty body)"}`,
      summary: `${res.status} ${parsed.hostname}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      url: target,
      output: `web_fetch failed: ${err?.message || String(err)}`,
      summary: "fetch failed",
    };
  }
}
