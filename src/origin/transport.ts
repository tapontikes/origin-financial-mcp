import { z } from "zod";
import { ConnectorError } from "../errors.js";

/** Internal transport seam only. The MCP server does not instantiate this class. */
export interface CredentialProvider {
  getIdToken(): Promise<string>;
}

// Only paths and query mappings observed in public app code are represented here.
// Pagination and account/category parameters remain unmapped. See docs/research.md.
const operations = {
  transactions: { path: "/transactions", query: z.object({}).strict() },
  accounts: { path: "/accounts-information", query: z.object({}).strict() },
  categories: { path: "/subcategories", query: z.object({}).strict() }
} as const;
export type ReadOperation = keyof typeof operations;
const base = "https://api.useorigin.com/spending-member-bff";
const maxBytes = 1_048_576;

export class OriginReadTransport {
  constructor(
    private readonly credentials: CredentialProvider,
    private readonly fetcher: typeof fetch = fetch
  ) {}

  async read(operation: ReadOperation, query: Record<string, unknown> = {}): Promise<unknown> {
    // Runtime guard also protects callers from untyped JS and prototype keys.
    if (!Object.hasOwn(operations, operation)) throw new ConnectorError("REQUEST_NOT_ALLOWED");
    const spec = operations[operation];
    if (!spec.query.safeParse(query).success) throw new ConnectorError("REQUEST_NOT_ALLOWED");
    const url = new URL(`${base}${spec.path}`);
    try {
      const token = await this.credentials.getIdToken();
      if (!token || /[\r\n]/.test(token)) throw new ConnectorError("REAUTH_REQUIRED");
      const response = await this.fetcher(url, {
        method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { Authorization: token, Accept: "application/json" }
      });
      if (response.status === 401 || response.status === 403) throw new ConnectorError("REAUTH_REQUIRED");
      if (response.status === 429) throw new ConnectorError("RATE_LIMITED");
      if (!response.ok) throw new ConnectorError("UPSTREAM_ERROR");
      const contentType = response.headers.get("content-type")?.split(";")[0]?.trim();
      if (contentType !== "application/json") throw new ConnectorError("INVALID_RESPONSE");
      const reader = response.body?.getReader();
      if (!reader) throw new ConnectorError("INVALID_RESPONSE");
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > maxBytes) throw new ConnectorError("RESPONSE_TOO_LARGE");
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
      catch { throw new ConnectorError("INVALID_RESPONSE"); }
    } catch (error) {
      if (error instanceof ConnectorError) throw error;
      throw new ConnectorError("UPSTREAM_ERROR");
    }
  }
}
