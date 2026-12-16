import { z } from "zod";
import { ConnectorError } from "../errors.js";

export interface CredentialProvider {
  getIdToken(): Promise<string>;
  invalidate?(): void;
}

const hosts = {
  spending: "https://api.useorigin.com/spending-member-bff",
  accountManagement: "https://api.useorigin.com/account-management"
} as const;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ident = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);

// Fixed read-only catalog. Paths and parameter names were taken from the web app's own
// API clients (see docs/research.md). The spending client sends snake_case query keys;
// the account-management client sends camelCase.
const operations = {
  transactions: {
    host: "spending", path: "/transactions", maxBytes: 4_194_304,
    query: z.object({
      start_date: isoDate, end_date: isoDate,
      page: z.number().int().min(1).max(10_000), page_size: z.number().int().min(1).max(100),
      account_ids: z.array(ident).min(1).max(50).optional(),
      detailed_categories: z.array(z.string().min(1).max(128)).min(1).max(50).optional(),
      status: z.enum(["pending", "completed"]).optional(),
      deletion_status: z.literal("only_undeleted").optional(),
      include_recurrence_details: z.boolean().optional(),
      search_by: z.string().min(1).max(100).optional()
    }).strict()
  },
  transactionsToReview: {
    host: "spending", path: "/transactions/to-review", maxBytes: 4_194_304,
    query: z.object({
      start_date: isoDate.optional(), end_date: isoDate.optional(),
      page: z.number().int().min(1).max(10_000), page_size: z.number().int().min(1).max(100)
    }).strict()
  },
  transaction: { host: "spending", path: "/transactions/{transactionId}", maxBytes: 1_048_576, query: z.object({}).strict() },
  rules: { host: "spending", path: "/rules", maxBytes: 4_194_304, query: z.object({}).strict() },
  subcategories: { host: "spending", path: "/subcategories", maxBytes: 1_048_576, query: z.object({}).strict() },
  settings: { host: "spending", path: "/settings", maxBytes: 2_097_152, query: z.object({}).strict() },
  accountsInformation: { host: "spending", path: "/accounts-information", maxBytes: 1_048_576, query: z.object({}).strict() },
  budgetOverview: {
    host: "spending", path: "/v2/budget-expenses-overview", maxBytes: 1_048_576,
    query: z.object({ start_date: isoDate, end_date: isoDate }).strict()
  },
  connections: {
    host: "accountManagement", path: "/members/{memberId}/connections", maxBytes: 8_388_608,
    query: z.object({ includeSoftDeleted: z.boolean().optional() }).strict()
  }
} as const;

export type ReadOperation = keyof typeof operations;

// Write catalog: only used when the server runs with writes explicitly enabled.
// Bodies are snake_cased like the web app's request interceptor does.
const detailedId = z.string().regex(/^[0-9a-f]{24}$/);
const categoryBody = z.object({
  title: z.string().min(1).max(60),
  color_key: z.string().regex(/^[a-z]+(-[a-z]+)?$/),
  icon: z.string().regex(/^[A-Za-z]{2,40}$/),
  primary_category: z.enum(["expense", "income"]),
  category_group_id: detailedId,
  is_archived: z.boolean(),
  type: z.literal("user"),
  original_label: z.null()
}).strict();
const writeOperations = {
  updateTransaction: {
    method: "PATCH", host: "spending", path: "/transactions/{transactionId}",
    body: z.object({
      category: z.object({
        primary: z.enum(["expense", "income", "transfer"]),
        detailed: detailedId,
        subcategory: z.string().min(1).max(100)
      }).strict().optional(),
      review_status: z.enum(["reviewed", "pending"]).optional(),
      notes: z.string().max(1000).optional()
    }).strict().refine((b) => Object.keys(b).length > 0)
  },
  createRule: {
    method: "POST", host: "spending", path: "/rules",
    body: z.object({
      conditions: z.array(z.object({
        field: z.enum(["vendor", "description", "accountId", "transactionType"]),
        operator: z.enum(["equal", "contains"]),
        value: z.string().min(1).max(300)
      }).strict()).min(1).max(5),
      operations: z.array(z.object({
        type: z.literal("replace"),
        field: z.enum(["/category/current/id", "/reviewStatus", "/vendor"]),
        value: z.string().min(1).max(200)
      }).strict()).min(1).max(5),
      splits: z.array(z.never()).max(0),
      ignored_transactions: z.array(z.never()).max(0)
    }).strict()
  },
  deleteRule: { method: "DELETE", host: "spending", path: "/rules/{ruleId}", body: z.undefined() },
  // Custom categories, as the web app's category dialog sends them (POST creates, PATCH edits/archives).
  createCategory: { method: "POST", host: "spending", path: "/detailed-category", body: categoryBody },
  updateCategory: { method: "PATCH", host: "spending", path: "/detailed-category/{categoryId}", body: categoryBody }
} as const;
export type WriteOperation = keyof typeof writeOperations;
export interface ReadResult { status: number; body: unknown }

const snakeToCamel = (key: string) => key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
/** Mirrors the web app's response interceptor (snake_case -> camelCase keys). */
export function camelize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [snakeToCamel(k), camelize(v)]));
  }
  return value;
}

function buildUrl(host: keyof typeof hosts, template: string, pathParams: Record<string, string>): URL {
  const path = template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = pathParams[name];
    if (!value || !ident.safeParse(value).success) throw new ConnectorError("REQUEST_NOT_ALLOWED");
    return encodeURIComponent(value);
  });
  return new URL(`${hosts[host]}${path}`);
}

export class OriginReadTransport {
  constructor(
    private readonly credentials: CredentialProvider,
    private readonly fetcher: typeof fetch = fetch,
    readonly allowWrites = false
  ) {}

  /** Performs one fixed write operation. Refused unless writes were enabled at startup. No retry on 401 after a body was sent. */
  async write(operation: WriteOperation, pathParams: Record<string, string>, body: unknown): Promise<unknown> {
    if (!this.allowWrites) throw new ConnectorError("WRITES_DISABLED");
    if (!Object.hasOwn(writeOperations, operation)) throw new ConnectorError("REQUEST_NOT_ALLOWED");
    const spec = writeOperations[operation];
    const parsed = spec.body.safeParse(body);
    if (!parsed.success) throw new ConnectorError("REQUEST_NOT_ALLOWED");
    const url = buildUrl(spec.host, spec.path, pathParams);
    const payload = parsed.data === undefined ? undefined : JSON.stringify(parsed.data);
    const result = await this.fetchOnce(url, 2_097_152, spec.method, payload);
    if (result === "unauthorized") {
      // 401/403 means the request was rejected before applying; safe to retry once with a fresh token.
      this.credentials.invalidate?.();
      const retry = await this.fetchOnce(url, 2_097_152, spec.method, payload);
      if (retry === "unauthorized") throw new ConnectorError("REAUTH_REQUIRED");
      return camelize(retry);
    }
    return camelize(result);
  }

  /** Reads one fixed operation. Retries once with a fresh token on 401/403. */
  async read(operation: ReadOperation, query: Record<string, unknown> = {}, pathParams: Record<string, string> = {}): Promise<unknown> {
    if (!Object.hasOwn(operations, operation)) throw new ConnectorError("REQUEST_NOT_ALLOWED");
    const spec = operations[operation];
    const parsed = spec.query.safeParse(query);
    if (!parsed.success) throw new ConnectorError("REQUEST_NOT_ALLOWED");
    const url = buildUrl(spec.host, spec.path, pathParams);
    for (const [key, value] of Object.entries(parsed.data as Record<string, unknown>)) {
      if (value === undefined || value === null) continue;
      for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(item));
    }
    let result = await this.fetchOnce(url, spec.maxBytes);
    if (result === "unauthorized" && this.credentials.invalidate) {
      this.credentials.invalidate();
      result = await this.fetchOnce(url, spec.maxBytes);
    }
    if (result === "unauthorized") throw new ConnectorError("REAUTH_REQUIRED");
    return camelize(result);
  }

  /** Like read(), but reports the HTTP status instead of throwing on non-2xx. For `probe`. */
  async probe(operation: ReadOperation, query: Record<string, unknown> = {}, pathParams: Record<string, string> = {}): Promise<ReadResult> {
    try { return { status: 200, body: await this.read(operation, query, pathParams) }; }
    catch (error) {
      if (error instanceof ConnectorError && error.httpStatus) return { status: error.httpStatus, body: null };
      throw error;
    }
  }

  private async fetchOnce(url: URL, maxBytes: number, method = "GET", body?: string, attempt = 0): Promise<unknown | "unauthorized"> {
    try {
      const token = await this.credentials.getIdToken();
      if (!token || /[\r\n]/.test(token)) throw new ConnectorError("REAUTH_REQUIRED");
      const response = await this.fetcher(url, {
        method, redirect: "error", signal: AbortSignal.timeout(15_000), body: body ?? null,
        headers: { Authorization: token, Accept: "application/json", ...(body && { "Content-Type": "application/json" }) }
      });
      if (response.status === 401 || response.status === 403) { await response.body?.cancel(); return "unauthorized"; }
      if (response.status === 429) {
        await response.body?.cancel();
        // Rejected without being applied, so retrying (writes included) is safe. Honor Retry-After, capped.
        if (attempt < 4) {
          const retryAfter = Number(response.headers.get("retry-after"));
          const waitMs = Math.min(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt, 30_000);
          await new Promise((r) => setTimeout(r, waitMs));
          return this.fetchOnce(url, maxBytes, method, body, attempt + 1);
        }
        throw new ConnectorError("RATE_LIMITED", 429);
      }
      if (!response.ok) { await response.body?.cancel(); throw new ConnectorError("UPSTREAM_ERROR", response.status); }
      const contentType = response.headers.get("content-type")?.split(";")[0]?.trim();
      if (method !== "GET" && (response.status === 204 || !contentType)) { await response.body?.cancel(); return {}; }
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
