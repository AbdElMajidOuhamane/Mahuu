import { VERSION } from "./config.js";
import { Agent } from "./agent.js";
import { createUI, outLn } from "./ui.js";

export function startServer({ port = 4040, config, store, cwd }) {
  const quietUi = createUI({ quiet: true });

  const server = http.serve({ hostname: "127.0.0.1", port }, async (url, method, body) => {
    const parsedUrl = URL.parse(url, "http://127.0.0.1");
    const pathname = parsedUrl ? parsedUrl.pathname : url;
    const upperMethod = String(method || "GET").toUpperCase();

    if (pathname === "/health" && upperMethod === "GET") {
      return Response.json({ ok: true, version: VERSION, model: config.model, provider: config.provider });
    }

    if (pathname === "/v1/sessions" && upperMethod === "GET") {
      return Response.json({ sessions: store.listSessions(25) });
    }

    if (pathname === "/v1/run" && upperMethod === "POST") {
      let data;
      try {
        data = JSON.parse(body || "{}");
      } catch (_) {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 });
      }
      if (!data.prompt || typeof data.prompt !== "string") {
        return Response.json({ error: "Missing 'prompt' string" }, { status: 400 });
      }

      let session = data.sessionId ? store.getSession(data.sessionId) : null;
      if (!session) {
        session = store.createSession({
          cwd,
          provider: config.provider,
          model: config.model,
          title: data.prompt.slice(0, 60),
        });
      }

      const runCfg = data.verify ? { ...config, verifyCmd: data.verify } : config;
      const agent = new Agent({ config: runCfg, store, session, cwd, ui: quietUi });
      try {
        const result = await agent.runTurn(data.prompt);
        return Response.json(result);
      } catch (err) {
        return Response.json({ error: err?.message || String(err) }, { status: 500 });
      }
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  });

  outLn(`Mahuu server listening on http://127.0.0.1:${server.port}`);
  return server;
}
