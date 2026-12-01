import { check, done } from "./lib.mjs";
import { decodeHtmlEntities, htmlToReadableText, parseDuckDuckGoHtml, webSearch, webFetch } from "../src/web.js";
import { createToolbox, TOOL_DEFINITIONS } from "../src/tools.js";
import { parseToolCalls } from "../src/parser.js";
import { truncateOutput } from "../src/context.js";

// 1. Entity decoding & HTML -> text
check("decodeHtmlEntities", decodeHtmlEntities("A &amp; B &lt;tag&gt; &#39;hi&#39; &#x21;") === "A & B <tag> 'hi' !");

const sampleHtml = `
<html><head><title>Test</title><style>body{color:red}</style></head>
<body>
  <nav>Menu Item</nav>
  <h1>Hello World</h1>
  <p>First &amp; second paragraph.</p>
  <script>console.log("ignore me")</script>
  <footer>Copyright</footer>
</body></html>`;
const readable = htmlToReadableText(sampleHtml);
check("htmlToReadableText keeps heading & body", readable.includes("Hello World") && readable.includes("First & second paragraph."));
check("htmlToReadableText strips script/style/nav", !readable.includes("ignore me") && !readable.includes("color:red") && !readable.includes("Menu Item"));

// 2. DuckDuckGo HTML parser (including uddg= redirect unwrapping)
const ddgHtml = `
<div class="result">
  <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs&rut=123">Example <b>Docs</b></a>
  <a class="result__snippet">Official documentation for &quot;Example&quot;.</a>
</div>`;
const ddgParsed = parseDuckDuckGoHtml(ddgHtml, 5);
check("parseDuckDuckGoHtml count", ddgParsed.length === 1);
check("parseDuckDuckGoHtml unwrapped url", ddgParsed[0].url === "https://example.com/docs");
check("parseDuckDuckGoHtml title & snippet", ddgParsed[0].title === "Example Docs" && ddgParsed[0].snippet.includes('"Example"'));

// 3. Tool call parser keeps query intact on web_search
const parsedCall = parseToolCalls(
  { content: '<tool_call>{"name": "web_search", "arguments": {"query": "fairyfly zig"}}</tool_call>' },
  TOOL_DEFINITIONS
);
check("parseToolCalls web_search preserves query", parsedCall.toolCalls.length === 1 && parsedCall.toolCalls[0].arguments.query === "fairyfly zig");

// 4. Local HTTP mock server for webSearch (SearXNG) & webFetch
const server = http.serve({ hostname: "127.0.0.1", port: 41925 }, (url) => {
  const u = URL.parse(url, "http://127.0.0.1:41925");
  if (u && u.pathname === "/search") {
    return Response.json({
      results: [
        { title: "Fairyfly Runtime", url: "http://127.0.0.1:41925/page", content: "Fast Zig JS runtime." },
      ],
    });
  }
  if (u && u.pathname === "/page") {
    return new Response("<html><body><h1>Fairyfly</h1><p>Zig + QuickJS.</p></body></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  return new Response("not found", { status: 404 });
});

try {
  const sRes = await webSearch("fairyfly", { config: { searxngUrl: "http://127.0.0.1:41925" } });
  check("webSearch searxng ok", sRes.ok === true && sRes.provider === "searxng" && sRes.results.length === 1);
  check("webSearch formatted output", sRes.output.includes("Fairyfly Runtime") && sRes.output.includes("Fast Zig JS runtime."));

  const fRes = await webFetch("http://127.0.0.1:41925/page", { truncateOutput });
  check("webFetch ok", fRes.ok === true && fRes.status === 200);
  check("webFetch extracted text", fRes.output.includes("Fairyfly") && fRes.output.includes("Zig + QuickJS.") && !fRes.output.includes("<h1>"));

  const toolbox = createToolbox({
    cwd: "/tmp",
    truncateOutput,
    config: { searxngUrl: "http://127.0.0.1:41925" },
  });
  const tSearch = await toolbox.execute("web_search", { query: "zig" });
  check("toolbox web_search ok", tSearch.ok === true && tSearch.output.includes("Fairyfly Runtime"));
  const tFetch = await toolbox.execute("web_fetch", { url: "http://127.0.0.1:41925/page" });
  check("toolbox web_fetch ok", tFetch.ok === true && tFetch.output.includes("Zig + QuickJS."));
} finally {
  await server.close();
}

done("web");
