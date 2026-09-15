#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DemoAdapter } from "./adapters/demo.js";
import { OriginAdapter } from "./adapters/origin.js";
import { createServer } from "./server.js";

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--help") {
  process.stdout.write("Usage: origin-readonly-mcp [--demo | --live]\nDefault: live scaffold (no network access). Demo uses synthetic January 2026 data.\n");
} else if (args.length > 1 || (args[0] && !["--demo", "--live"].includes(args[0]))) {
  process.stderr.write("Invalid arguments. Use --help.\n");
  process.exitCode = 2;
} else {
  const mode = args[0]?.slice(2) ?? process.env.ORIGIN_MCP_MODE ?? "live";
  if (mode !== "demo" && mode !== "live") {
    process.stderr.write("ORIGIN_MCP_MODE must be demo or live.\n");
    process.exitCode = 2;
  } else {
    const server = createServer(mode === "demo" ? new DemoAdapter() : new OriginAdapter());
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
}
