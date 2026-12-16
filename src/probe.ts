import type { OriginAdapter } from "./adapters/origin.js";
import { ConnectorError } from "./errors.js";

// Keys whose values are small enums, not personal data. Their distinct values are shown.
const enumKeys = new Set(["status", "type", "category", "primary", "group", "currencyCode", "balanceStatus", "provider", "connectionSource", "deletedBy"]);

/** Describe a JSON value's structure without printing any personal values. */
function shape(value: unknown, key = "", depth = 0): unknown {
  if (depth > 6) return "…";
  if (Array.isArray(value)) {
    const first = value.find((v) => v !== null && v !== undefined);
    return value.length ? [`${value.length} item(s)`, shape(first, key, depth + 1)] : [];
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v, k, depth + 1)]));
  }
  if (typeof value === "string") {
    if (enumKeys.has(key)) return `string "${value.slice(0, 40)}"`;
    if (/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) return `date "${value.replace(/\d/g, "9")}"`;
    return `string(${value.length})`;
  }
  return value === null ? "null" : typeof value;
}

const enumValues = (rows: Record<string, unknown>[], pick: (r: Record<string, unknown>) => unknown) =>
  [...new Set(rows.map(pick).map(String))].join(", ");

function report(label: string, fn: () => Promise<unknown>) {
  return fn().then(
    (value) => { process.stdout.write(`\n=== ${label}: OK\n${JSON.stringify(value, null, 2)}\n`); return value; },
    (error: unknown) => {
      const detail = error instanceof ConnectorError ? `${error.code}${error.httpStatus ? ` (HTTP ${error.httpStatus})` : ""}` : "INTERNAL_ERROR";
      process.stdout.write(`\n=== ${label}: FAILED ${detail}\n`);
      return null;
    });
}

export async function runProbe(adapter: OriginAdapter) {
  const t = adapter.transport;
  const today = new Date();
  const end = today.toISOString().slice(0, 10);
  const start = new Date(today.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  const month = end.slice(0, 7);

  await report("token claims (names only)", async () => Object.keys(await adapter.credentials.getClaims()).sort());
  const memberId = await report("member id discovery", async () => { await adapter.resolveMemberId(); return "resolved"; });

  // Raw upstream shapes (structure only)
  await report("RAW /transactions shape", async () => shape(await t.read("transactions", { start_date: start, end_date: end, page: 1, page_size: 5 })));
  await report("RAW /subcategories shape", async () => shape(await t.read("subcategories")));
  await report("RAW /v2/budget-expenses-overview shape", async () => shape(await t.read("budgetOverview", { start_date: `${month}-01`, end_date: end })));
  if (memberId) await report("RAW connections shape", async () => shape(await t.read("connections", {}, { memberId: await adapter.resolveMemberId() })));

  // Semantics checks (aggregates only)
  await report("transaction semantics (last 30 days, first 100)", async () => {
    const raw = await t.read("transactions", { start_date: start, end_date: end, page: 1, page_size: 100 }) as { data: Record<string, unknown>[]; totalRecords: number; totalPages: number };
    const rows = raw.data;
    const dates = rows.map((r) => String(r.date).slice(0, 10));
    const sortedDesc = dates.every((d, i) => i === 0 || (dates[i - 1] ?? "") >= d);
    let accountIdsMatch: string = "skipped";
    if (memberId) {
      const accounts = await adapter.listAccounts();
      const ids = new Set(accounts.accounts.map((a) => a.id));
      const txIds = new Set(rows.map((r) => String(r.accountId)));
      accountIdsMatch = `${[...txIds].filter((id) => ids.has(id)).length}/${txIds.size} transaction account ids found in connections`;
    }
    return {
      totalRecords: raw.totalRecords, totalPages: raw.totalPages, rowsOnPage: rows.length,
      newestFirst: sortedDesc,
      outOfRange: dates.filter((d) => d < start || d > end).length,
      statuses: enumValues(rows, (r) => r.status),
      withdrawalSigns: enumValues(rows.filter((r) => r.type === "withdrawal"), (r) => Math.sign(Number(r.amount))),
      depositSigns: enumValues(rows.filter((r) => r.type === "deposit"), (r) => Math.sign(Number(r.amount))),
      amountsHaveCents: rows.some((r) => !Number.isInteger(Number(r.amount))),
      primaryCategories: enumValues(rows, (r) => (r.category as Record<string, unknown> | undefined)?.primary),
      accountIdsMatch
    };
  });
  await report("mapped list_categories (count)", async () => ({ count: (await adapter.listCategories()).categories.length }));
  await report("mapped get_budget_summary (count)", async () => ({ categoriesWithBudget: (await adapter.getBudgetSummary({ month })).categories.length }));
  if (memberId) await report("mapped list_accounts (kinds only)", async () => {
    const r = await adapter.listAccounts();
    return { count: r.accounts.length, kinds: enumValues(r.accounts as unknown as Record<string, unknown>[], (a) => a.kind), warnings: r.meta.warnings };
  });
  process.stdout.write("\nProbe complete. No values, names, or ids were printed.\n");
}
