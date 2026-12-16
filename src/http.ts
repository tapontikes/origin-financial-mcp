import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { FinanceAdapter } from "./contracts.js";
import { createServer } from "./server.js";

/**
 * Streamable HTTP mode, meant to sit behind an MCP hub (one fixed caller), not to face the internet.
 * Every request must carry `Authorization: Bearer <ORIGIN_MCP_HTTP_TOKEN>`. Stateless: each POST gets
 * a fresh MCP server over the one shared adapter (so the Origin sign-in and caches are shared).
 */
export interface HttpOptions { host: string; port: number; token: string; path?: string; health?: () => unknown }

const MAX_BODY = 1024 * 1024;
const digest = (s: string) => createHash("sha256").update(s).digest();

export function serveHttp(adapter: FinanceAdapter, opts: HttpOptions) {
  if (opts.token.length < 32) throw new Error("ORIGIN_MCP_HTTP_TOKEN must be at least 32 characters.");
  const want = digest(`Bearer ${opts.token}`);
  const path = opts.path ?? "/mcp";

  const deny = (res: ServerResponse, status: number, msg: string) => {
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: msg }));
  };

  const readBody = (req: IncomingMessage) => new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(new Error("bad json")); }
    });
    req.on("error", reject);
  });

  const http = createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/healthz" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, ...(opts.health ? { origin: opts.health() } : {}) }));
      return;
    }
    if (url.pathname !== path) return deny(res, 404, "not found");
    if (!timingSafeEqual(digest(req.headers.authorization ?? ""), want)) return deny(res, 401, "unauthorized");
    if (req.method !== "POST") return deny(res, 405, "stateless server: POST only");

    let body: unknown;
    try { body = await readBody(req); } catch (e) { return deny(res, 400, (e as Error).message); }

    const server = createServer(adapter);
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true })   // no sessionIdGenerator = stateless;
    res.on("close", () => { void transport.close(); void server.close(); });
    try {
      await server.connect(transport as Transport);   // SDK typing vs exactOptionalPropertyTypes
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) deny(res, 500, "internal error");
    }
  });
  http.requestTimeout = 120_000;
  http.listen(opts.port, opts.host, () => {
    process.stderr.write(`Origin MCP listening on http://${opts.host}:${opts.port}${path}\n`);
  });
  return http;
}
