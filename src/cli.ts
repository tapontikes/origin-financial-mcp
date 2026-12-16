#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createInterface } from "node:readline/promises";
import { DemoAdapter } from "./adapters/demo.js";
import { OriginAdapter } from "./adapters/origin.js";
import { createServer } from "./server.js";
import { ConnectorError } from "./errors.js";
import { COGNITO_CLIENT_ID, CognitoCredentialProvider } from "./origin/cognito.js";
import { OriginReadTransport } from "./origin/transport.js";
import { deleteSession, loadSession, saveSession, sessionPath, type Session } from "./origin/session.js";
import { runProbe } from "./probe.js";
import { serveHttp } from "./http.js";

const browserSnippet = `(()=>{const p='CognitoIdentityServiceProvider.${COGNITO_CLIENT_ID}.';const c=Object.fromEntries(document.cookie.split('; ').map(s=>{const i=s.indexOf('=');return[decodeURIComponent(s.slice(0,i)),decodeURIComponent(s.slice(i+1))]}));const g=k=>c[k]??localStorage.getItem(k);const u=g(p+'LastAuthUser');const r=u&&g(p+u+'.refreshToken');if(!r)return'Not found: make sure you are signed in at app.useorigin.com';copy(JSON.stringify({refreshToken:r,username:u,deviceKey:g(p+u+'.deviceKey')||null}));return'Copied Origin session to clipboard'})()`;

const usage = `Usage:
  origin-readonly-mcp [--demo | --live] [--allow-writes]
                                              Run the MCP server on stdio (default: live, read-only).
                                              --allow-writes adds tools that recategorize transactions
                                              and create rules (or set ORIGIN_MCP_ALLOW_WRITES=1).
  origin-readonly-mcp login [--member-id ID]  Store your Origin session locally
  origin-readonly-mcp logout                  Delete the stored session
  origin-readonly-mcp probe                   Check each live endpoint; prints shapes, never values
  origin-readonly-mcp serve [--allow-writes]  Streamable HTTP instead of stdio, for an MCP hub. Needs
                                              ORIGIN_MCP_HTTP_TOKEN (32+ chars, sent as a Bearer token);
                                              ORIGIN_MCP_HTTP_HOST (default 127.0.0.1), ORIGIN_MCP_HTTP_PORT (8080)

Session file: ${sessionPath()}
`;

async function login(args: string[]) {
  const memberIdIndex = args.indexOf("--member-id");
  const memberId = memberIdIndex >= 0 ? args[memberIdIndex + 1] ?? null : null;
  process.stderr.write(`
1. Sign in at https://app.useorigin.com in your browser.
2. Open DevTools (F12) -> Console, paste this, press Enter:

${browserSnippet}

3. Paste the copied text here and press Enter. (Input is not echoed to any log.)
`);
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
  const line = (await rl.question("> ")).trim();
  rl.close();
  let parsed: { refreshToken?: unknown; username?: unknown; deviceKey?: unknown };
  try { parsed = line.startsWith("{") ? JSON.parse(line) : { refreshToken: line }; }
  catch { throw new Error("Could not parse the pasted text."); }
  if (typeof parsed.refreshToken !== "string" || parsed.refreshToken.length < 20) throw new Error("No refresh token found in the pasted text.");
  const existing = await loadSession();
  const session: Session = {
    version: 1,
    refreshToken: parsed.refreshToken,
    username: typeof parsed.username === "string" ? parsed.username : null,
    deviceKey: typeof parsed.deviceKey === "string" ? parsed.deviceKey : null,
    memberId: memberId ?? existing?.memberId ?? null,
    signedInAt: new Date().toISOString()
  };
  await saveSession(session);
  const provider = new CognitoCredentialProvider();
  try { await provider.getIdToken(); }
  catch (error) {
    await deleteSession();
    const code = error instanceof ConnectorError ? error.code : "INTERNAL_ERROR";
    throw new Error(`Origin's sign-in service rejected that session (${code}). Nothing was saved.`);
  }
  const adapter = new OriginAdapter(provider);
  try {
    await adapter.resolveMemberId();
    process.stderr.write(`Signed in. Session saved to ${sessionPath()}\n`);
  } catch {
    process.stderr.write(`Signed in, but the member id could not be discovered. Accounts will fail until you run:
  node dist/cli.js login --member-id <id>
(Find it in DevTools -> Network: the request to account-management/members/<id>/connections.)\n`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  if (command === "--help" || command === "help") { process.stdout.write(usage); return; }
  if (command === "login") return login(args.slice(1));
  if (command === "logout") { await deleteSession(); process.stderr.write("Session deleted.\n"); return; }
  if (command === "probe") return runProbe(new OriginAdapter());
  const allowWrites = args.includes("--allow-writes") || process.env.ORIGIN_MCP_ALLOW_WRITES === "1";
  if (command === "serve") {
    const token = process.env.ORIGIN_MCP_HTTP_TOKEN ?? "";
    const credentials = new CognitoCredentialProvider();
    const adapter = new OriginAdapter(credentials, new OriginReadTransport(credentials, fetch, allowWrites));
    // Check the Origin sign-in now and every 6 hours, so an expired session shows up in the logs and /healthz
    // before someone asks for data. A re-login only has to replace session.json; no restart is needed.
    let health: { signedIn: boolean; checkedAt: string | null; signedInAt: string | null; message: string } =
      { signedIn: false, checkedAt: null, signedInAt: null, message: "not checked yet" };
    const check = async () => {
      const s = await adapter.getConnectionStatus();
      const was = health.signedIn;
      health = { signedIn: s.liveReady, checkedAt: new Date().toISOString(), signedInAt: s.signedInAt ?? null, message: s.message };
      if (!s.liveReady || !was) process.stderr.write(`[${health.checkedAt}] Origin sign-in ${s.liveReady ? "OK" : "FAILED"}: ${s.message}\n`);
      if (!s.liveReady) credentials.reloadSession();
    };
    void check();
    setInterval(() => void check(), 6 * 3600_000).unref();
    const http = serveHttp(adapter, {
      host: process.env.ORIGIN_MCP_HTTP_HOST ?? "127.0.0.1",
      port: Number(process.env.ORIGIN_MCP_HTTP_PORT ?? 8080),
      token, health: () => health
    });
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => http.close(() => process.exit(0)));
    return;
  }
  const modeArgs = args.filter((a) => a !== "--allow-writes");
  if (modeArgs.length > 1 || (modeArgs[0] && !["--demo", "--live"].includes(modeArgs[0]))) {
    process.stderr.write("Invalid arguments. Use --help.\n");
    process.exitCode = 2;
    return;
  }
  const mode = modeArgs[0]?.slice(2) ?? process.env.ORIGIN_MCP_MODE ?? "live";
  if (mode !== "demo" && mode !== "live") {
    process.stderr.write("ORIGIN_MCP_MODE must be demo or live.\n");
    process.exitCode = 2;
    return;
  }
  if (allowWrites && mode === "demo") process.stderr.write("--allow-writes has no effect in demo mode.\n");
  const credentials = new CognitoCredentialProvider();
  const server = createServer(mode === "demo" ? new DemoAdapter()
    : new OriginAdapter(credentials, new OriginReadTransport(credentials, fetch, allowWrites)));
  try {
    await server.connect(new StdioServerTransport());
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => { void server.close().finally(() => process.exit(0)); });
    }
  } catch {
    process.stderr.write("MCP startup failed.\n");
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Failed."}\n`);
  process.exitCode = 1;
});
