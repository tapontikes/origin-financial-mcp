import { z } from "zod";
import type {
  FinanceAdapter, AccountsResult, TransactionsResult, CategoriesResult, BudgetResult,
  ConnectionStatus, TransactionQuery, BudgetQuery, ReviewQuery, MerchantHistoryQuery,
  UpdateTransactionsInput, CreateRuleInput, spendingInput, recategorizeMatchingInput, createCategoryInput
} from "../contracts.js";
import { ConnectorError } from "../errors.js";
import { CognitoCredentialProvider } from "../origin/cognito.js";
import { OriginReadTransport } from "../origin/transport.js";
import { Journal, newBatchId, type CategorySpec, type JournalEntry, type RuleSpec, type TxSnapshot } from "../origin/journal.js";

// ---------------------------------------------------------------------------
// Upstream shapes (after snake->camel conversion). Derived from the zod schemas the
// web app itself uses to parse these responses. Only fields we project are declared;
// everything else is ignored, never forwarded.
// ---------------------------------------------------------------------------
const num = z.number().finite();
const upstreamTransaction = z.looseObject({
  id: z.string(),
  amount: num,
  type: z.enum(["withdrawal", "deposit"]),
  date: z.string(),
  title: z.string().nullish(),
  description: z.string().nullish(),
  status: z.string().nullable(),
  accountId: z.string(),
  deletedBy: z.string().nullish(),
  vendor: z.string().nullish(),
  notes: z.string().nullish(),
  reviewStatus: z.string().nullish(),
  isRecurring: z.boolean().nullish(),
  isSubscription: z.boolean().nullish(),
  isEdited: z.boolean().nullish(),
  category: z.looseObject({ detailed: z.string().nullish(), primary: z.string().nullish(), subcategory: z.string().nullish() }).nullish()
});
type UpstreamTransaction = z.infer<typeof upstreamTransaction>;
const upstreamTransactionPage = z.looseObject({
  currentPage: z.number().int(), pageSize: z.number().int(),
  totalPages: z.number().int(), totalRecords: z.number().int(),
  data: z.array(upstreamTransaction)
});
const upstreamAccount = z.looseObject({
  id: z.string(),
  name: z.string().nullish(),
  displayName: z.string().nullish(),
  alias: z.string().nullish(),
  type: z.string().nullish(),
  group: z.string().nullish(),
  category: z.string().nullish(),
  balance: num.nullish(),
  balanceUpdatedAt: z.string().nullish(),
  currencyCode: z.string().nullish(),
  deletedAt: z.string().nullish()
});
const upstreamConnection = z.looseObject({
  institution: z.looseObject({ name: z.string().nullish() }).nullish(),
  accounts: z.array(upstreamAccount).default([])
});
const upstreamConnections = z.union([
  z.array(upstreamConnection),
  z.looseObject({ connections: z.array(upstreamConnection) }).transform((v) => v.connections)
]);
// GET /settings: `<primary>Categories` maps keyed by detailed-category id (the ids used by
// transactions and budgets). /subcategories returns names, not ids, so it is not used for this.
const upstreamCategoryDetail = z.looseObject({
  id: z.string(), label: z.string(), primaryCategory: z.string().nullish(), isArchived: z.boolean().nullish()
});
const upstreamSettings = z.looseObject({
  expenseCategories: z.record(z.string(), upstreamCategoryDetail).nullish(),
  incomeCategories: z.record(z.string(), upstreamCategoryDetail).nullish(),
  transferCategories: z.record(z.string(), upstreamCategoryDetail).nullish(),
  expenseCategoryGroups: z.array(z.looseObject({ id: z.string(), title: z.string(), categoryIds: z.array(z.string()).default([]) })).nullish(),
  incomeCategoryGroups: z.array(z.looseObject({ id: z.string(), title: z.string(), categoryIds: z.array(z.string()).default([]) })).nullish()
});
const upstreamRules = z.array(z.looseObject({
  id: z.string(),
  conditions: z.array(z.looseObject({ field: z.string(), operator: z.string().nullish(), value: z.unknown() })).default([]),
  operations: z.array(z.looseObject({ field: z.string(), value: z.unknown() })).default([]),
  resultSummary: z.string().nullish(),
  conditionsSummary: z.string().nullish(),
  matchCount: z.number().int().nullish()
}));
// /v2/budget-expenses-overview. Spending amounts are negative for money out. Checked against live data:
// totalBudget = sum of category budgets; unsetBudget = monthlyBudget - totalBudget;
// savingsPercentage = 100 * (monthlyIncome - monthlyBudget) / monthlyIncome;
// groups' spending = budgeted categories' spending + unsetBudgetExpenses.
const comparison = z.looseObject({ currentMonthAmount: num, previousMonthAmount: num.nullish() });
const upstreamBudget = z.looseObject({
  categoriesBreakdown: z.array(z.looseObject({
    detailedCategory: z.string(),
    budget: num.nullable(),
    comparison
  })),
  groupsBreakdown: z.array(z.looseObject({ categoryGroupId: z.string(), comparison })).default([]),
  unsetBudgetExpenses: comparison.nullish(),
  totalBudget: num.nullish(),
  monthlyBudget: num.nullish(),
  unsetBudget: num.nullish(),
  monthlyIncome: num.nullish(),
  savingsPercentage: num.nullish()
});

function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ConnectorError("INVALID_RESPONSE");
  return result.data;
}

// ---------------------------------------------------------------------------
// Mapping helpers
// ---------------------------------------------------------------------------
/** Origin sends decimal major units (dollars) as JSON numbers. */
/** Signed dollars to the money shape (keeps the sign of `major`). */
function signedMoney(major: number) {
  const minor = Math.round(major * 100);
  if (!Number.isSafeInteger(minor)) throw new ConnectorError("INVALID_RESPONSE");
  return { minorUnits: String(minor === 0 ? 0 : minor), currency: "USD", fractionDigits: 2, text: usdText(minor / 100) };
}
const moneyText = (minor: number, code: string) => code === "USD" ? usdText(minor / 100)
  : `${minor < 0 ? "-" : ""}${code} ${(Math.abs(minor) / 100).toFixed(2)}`;
const fromMinor = (minor: number) => ({ minorUnits: String(minor === 0 ? 0 : minor), currency: "USD", fractionDigits: 2, text: moneyText(minor, "USD") });
const pct = (part: number, whole: number) => whole ? Math.round((part / whole) * 1000) / 10 : null;
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);
/** The period just before [start, end]: whole calendar months if the range is whole months, else the same number of days. */
function previousPeriod(start: string, end: string) {
  const isLastDay = (d: string) => addDays(d, 1).endsWith("-01");
  if (start.endsWith("-01") && isLastDay(end)) {
    const [sy, sm] = start.split("-").map(Number) as [number, number];
    const [ey, em] = end.split("-").map(Number) as [number, number];
    const months = (ey - sy) * 12 + (em - sm) + 1;
    const first = new Date(Date.UTC(sy, sm - 1 - months, 1)).toISOString().slice(0, 10);
    return { startDate: first, endDate: addDays(start, -1) };
  }
  if (start.endsWith("-01") && start.slice(0, 7) === end.slice(0, 7)) {
    // month to date: the same days of the previous month (clamped to its length)
    const [y, m] = start.split("-").map(Number) as [number, number];
    const prevFirst = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
    const prevLast = addDays(start, -1);
    const sameDay = `${prevFirst.slice(0, 8)}${end.slice(8)}`;
    return { startDate: prevFirst, endDate: sameDay > prevLast ? prevLast : sameDay };
  }
  const days = Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1;
  return { startDate: addDays(start, -days), endDate: addDays(start, -1) };
}
const usdText = (major: number) => `${major < 0 ? "-" : ""}$${Math.abs(major).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const round2 = (n: number) => Math.round(n * 100) / 100;
const currentMonth = () => new Date().toISOString().slice(0, 7);

function money(major: number, sign: 1 | -1, currency = "USD") {
  const minor = Math.round(Math.abs(major) * 100);
  if (!Number.isSafeInteger(minor)) throw new ConnectorError("INVALID_RESPONSE");
  const signed = minor === 0 ? 0 : sign * minor;
  const code = /^[A-Z]{3}$/.test(currency) ? currency : "USD";
  return { minorUnits: String(signed), currency: code, fractionDigits: 2, text: moneyText(signed, code) };
}
const dateOnly = (value: string | null | undefined) => {
  const d = value?.slice(0, 10);
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
};
const clip = (value: string, max: number) => value.length > max ? value.slice(0, max - 1) + "…" : value;

type Kind = "cash" | "credit" | "investment" | "loan" | "other";
function accountKind(a: z.infer<typeof upstreamAccount>): Kind {
  const text = `${a.type ?? ""} ${a.group ?? ""}`.toLowerCase();
  if (/credit/.test(text)) return "credit";
  if (/loan|mortgage|debt|heloc/.test(text)) return "loan";
  if (/check|saving|cash|bank|money ?market|deposit/.test(text)) return "cash";
  if (/invest|brokerage|ira|401|403|retire|crypto|pension|hsa|stock|annuit/.test(text)) return "investment";
  if (a.category === "liability") return "loan";
  return "other";
}

const monthRange = (month: string) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start_date: `${month}-01`, end_date: `${month}-${String(last).padStart(2, "0")}` };
};

const EMPTY_SUBCATEGORY = "__empty__"; // the web app's sentinel for "no subcategory"
const str = (v: unknown) => clip(typeof v === "string" ? v : JSON.stringify(v) ?? "", 300);
const cacheMs = 5 * 60_000;
interface CategoryInfo { name: string; primary: "expense" | "income" | "transfer"; archived: boolean }

/** Group key for "same merchant": vendor if Origin resolved one, else the bank text minus digits/noise. */
function merchantKey(t: UpstreamTransaction): { key: string; field: "vendor" | "description"; display: string } {
  if (t.vendor?.trim()) return { key: "v:" + t.vendor.trim().toLowerCase(), field: "vendor", display: t.vendor.trim() };
  const text = (t.description || t.title || "").trim();
  const normalized = text.toLowerCase().replace(/[#*]?\d[\d\-/.:#*x]*/g, " ").replace(/\s+/g, " ").trim();
  return { key: "d:" + normalized, field: "description", display: clip(normalized || text, 300) };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i] as T); }
  }));
  return out;
}

const meta = (warnings: string[] = []) => ({
  source: "origin" as const, fetchedAt: new Date().toISOString(), upstreamAsOf: null, warnings
});

const categoryBody = (c: CategorySpec, archived: boolean) => ({
  title: c.title, color_key: c.colorKey, icon: c.icon, primary_category: c.primaryCategory,
  category_group_id: c.categoryGroupId, is_archived: archived, type: "user" as const, original_label: null
});

// ---------------------------------------------------------------------------
export class OriginAdapter implements FinanceAdapter {
  readonly mode = "live" as const;
  private memberId: string | null = null;
  private categoryCache: { at: number; map: Map<string, CategoryInfo>; groups: Map<string, { name: string; categoryIds: string[] }> } | null = null;
  private accountNameCache: { at: number; map: Map<string, string> } | null = null;

  constructor(
    readonly credentials = new CognitoCredentialProvider(),
    readonly transport = new OriginReadTransport(credentials),
    readonly journal = new Journal()
  ) {}

  get writesEnabled() { return this.transport.allowWrites; }

  private async categories(force = false): Promise<Map<string, CategoryInfo>> {
    if (!force && this.categoryCache && Date.now() - this.categoryCache.at < cacheMs) return this.categoryCache.map;
    const raw = parse(upstreamSettings, await this.transport.read("settings"));
    const map = new Map<string, CategoryInfo>();
    for (const [primary, group] of [["expense", raw.expenseCategories], ["income", raw.incomeCategories], ["transfer", raw.transferCategories]] as const) {
      for (const c of Object.values(group ?? {})) map.set(c.id, { name: clip(c.label, 100), primary, archived: !!c.isArchived });
    }
    if (!map.size) throw new ConnectorError("INVALID_RESPONSE");
    const groups = new Map((raw.expenseCategoryGroups ?? []).map((g) => [g.id, { name: clip(g.title, 100), categoryIds: g.categoryIds }]));
    this.categoryCache = { at: Date.now(), map, groups };
    return map;
  }

  /** A category by id. A miss re-reads Origin first, so categories created in the app work right away. */
  private async category(id: string): Promise<CategoryInfo | undefined> {
    return (await this.categories()).get(id) ?? (await this.categories(true)).get(id);
  }

  private async categoryGroups() {
    await this.categories();
    return this.categoryCache?.groups ?? new Map<string, { name: string; categoryIds: string[] }>();
  }

  private async accountNames(): Promise<Map<string, string>> {
    if (this.accountNameCache && Date.now() - this.accountNameCache.at < cacheMs) return this.accountNameCache.map;
    const map = new Map<string, string>();
    try { for (const a of (await this.listAccounts()).accounts) map.set(a.id, a.name); }
    catch { /* names are a convenience; transactions still work without them */ }
    this.accountNameCache = { at: Date.now(), map };
    return map;
  }

  private async mapper() {
    const [cats, accounts] = await Promise.all([this.categories(), this.accountNames()]);
    return (t: UpstreamTransaction): TransactionsResult["transactions"][number] | null => {
      const status = t.status === "completed" ? "posted" as const : t.status === "pending" ? "pending" as const : null;
      if (!status || t.deletedBy) return null;
      const date = dateOnly(t.date);
      if (!date) throw new ConnectorError("INVALID_RESPONSE");
      const primary = t.category?.primary;
      const categoryId = t.category?.detailed || null;
      const review = t.reviewStatus === "pending" || t.reviewStatus === "reviewed" || t.reviewStatus === "skipped" ? t.reviewStatus : null;
      return {
        id: t.id, accountId: t.accountId, date,
        description: clip(t.title || t.description || "", 300),
        amount: money(t.amount, t.type === "withdrawal" ? -1 : 1),
        categoryId, status,
        kind: primary === "expense" || primary === "income" || primary === "transfer" ? primary : "unknown" as const,
        merchant: t.vendor ? clip(t.vendor, 300) : null,
        originalDescription: t.description ? clip(t.description, 500) : null,
        categoryName: categoryId ? cats.get(categoryId)?.name ?? null : null,
        accountName: accounts.get(t.accountId) ?? null,
        reviewStatus: review,
        notes: t.notes ? clip(t.notes, 2000) : null,
        isRecurring: !!t.isRecurring, isSubscription: !!t.isSubscription, isEdited: !!t.isEdited
      };
    };
  }

  /** Member id for account-management routes: saved value, else discovered from token claims. */
  async resolveMemberId(): Promise<string> {
    if (this.memberId) return this.memberId;
    const session = await this.credentials.getSession();
    if (session.memberId) return (this.memberId = session.memberId);
    const claims = await this.credentials.getClaims();
    const candidates = ["custom:member_id", "custom:memberId", "member_id", "memberId", "sub", "cognito:username"]
      .map((k) => claims[k]).filter((v): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v));
    for (const candidate of [...new Set(candidates)]) {
      const probe = await this.transport.probe("connections", {}, { memberId: candidate });
      if (probe.status === 200) {
        await this.credentials.rememberMemberId(candidate);
        return (this.memberId = candidate);
      }
    }
    throw new ConnectorError("MEMBER_ID_UNKNOWN");
  }

  async listAccounts(): Promise<AccountsResult> {
    const memberId = await this.resolveMemberId();
    const connections = parse(upstreamConnections, await this.transport.read("connections", {}, { memberId }));
    const warnings: string[] = [];
    const accounts = [];
    for (const connection of connections) {
      for (const a of connection.accounts) {
        if (a.deletedAt) continue;
        if (a.balance == null) { warnings.push("An account without a reported balance was omitted."); continue; }
        const name = a.displayName || a.alias || a.name || "Account";
        accounts.push({
          id: a.id,
          name: clip(connection.institution?.name ? `${name} (${connection.institution.name})` : name, 200),
          kind: accountKind(a),
          balance: money(a.balance, a.category === "liability" ? -1 : 1, a.currencyCode ?? "USD"),
          balanceAsOf: dateOnly(a.balanceUpdatedAt)
        });
      }
    }
    return { meta: meta([...new Set(warnings)]), accounts };
  }

  async listTransactions(query: TransactionQuery): Promise<TransactionsResult> {
    const raw = await this.transport.read("transactions", {
      start_date: query.startDate, end_date: query.endDate,
      page: query.page, page_size: query.pageSize,
      ...(query.accountId && { account_ids: [query.accountId] }),
      ...(query.categoryId && { detailed_categories: [query.categoryId] }),
      ...(query.search && { search_by: query.search }),
      ...(query.status !== "all" && { status: query.status === "posted" ? "completed" : "pending" }),
      deletion_status: "only_undeleted",
      include_recurrence_details: false
    });
    const page = parse(upstreamTransactionPage, raw);
    const map = await this.mapper();
    let dropped = 0;
    const transactions: TransactionsResult["transactions"] = [];
    for (const t of page.data) {
      const mapped = map(t);
      if (!mapped || (query.status !== "all" && mapped.status !== query.status)) { dropped++; continue; }
      transactions.push(mapped);
    }
    const warnings = dropped ? [`${dropped} canceled, failed, or deleted record(s) on this page were omitted.`] : [];
    return {
      meta: meta(warnings), transactions,
      page: query.page, pageSize: query.pageSize,
      nextPage: page.currentPage < page.totalPages ? query.page + 1 : null,
      totalRecords: page.totalRecords
    };
  }

  async listTransactionsToReview(query: ReviewQuery) {
    const raw = parse(upstreamTransactionPage, await this.transport.read("transactionsToReview", {
      ...(query.startDate && { start_date: query.startDate }), ...(query.endDate && { end_date: query.endDate }),
      page: query.page, page_size: query.pageSize
    }));
    const map = await this.mapper();
    const transactions = raw.data.map(map).filter((t) => t !== null);
    return {
      meta: meta(), transactions, page: query.page, pageSize: query.pageSize,
      nextPage: raw.currentPage < raw.totalPages ? query.page + 1 : null,
      totalRecords: raw.totalRecords
    };
  }

  async getMerchantHistory(query: MerchantHistoryQuery) {
    const cats = await this.categories();
    const maxPages = 60;
    const groups = new Map<string, {
      merchant: string; matchField: "vendor" | "description"; count: number; totalMinor: number; lastDate: string;
      pendingReview: number; categories: Map<string, number>; samples: Set<string>;
    }>();
    let scanned = 0, page = 1, totalPages = 1;
    do {
      const raw = parse(upstreamTransactionPage, await this.transport.read("transactions", {
        start_date: query.startDate, end_date: query.endDate, page, page_size: 100, deletion_status: "only_undeleted", include_recurrence_details: false
      }));
      totalPages = raw.totalPages;
      for (const t of raw.data) {
        if (t.deletedBy || (t.status !== "completed" && t.status !== "pending")) continue;
        if (!query.includeTransfers && t.category?.primary === "transfer") continue;
        scanned++;
        const k = merchantKey(t);
        const date = dateOnly(t.date) ?? "1970-01-01";
        const g = groups.get(k.key) ?? { merchant: k.display, matchField: k.field, count: 0, totalMinor: 0, lastDate: date, pendingReview: 0, categories: new Map(), samples: new Set() };
        g.count++;
        g.totalMinor += Number(money(t.amount, t.type === "withdrawal" ? -1 : 1).minorUnits);
        if (date > g.lastDate) g.lastDate = date;
        if (t.reviewStatus === "pending") g.pendingReview++;
        const cat = t.category?.detailed ?? "";
        g.categories.set(cat, (g.categories.get(cat) ?? 0) + 1);
        if (g.samples.size < 3 && t.description) g.samples.add(clip(t.description, 300));
        groups.set(k.key, g);
      }
      page++;
    } while (page <= totalPages && page <= maxPages);
    const warnings = totalPages > maxPages ? [`Only the newest ${maxPages * 100} transactions were scanned. Narrow the date range for full coverage.`] : [];
    const merchants = [...groups.values()]
      .filter((g) => g.count >= query.minCount)
      .sort((a, b) => b.count - a.count)
      .slice(0, query.limit)
      .map((g) => ({
        merchant: g.merchant, matchField: g.matchField, count: g.count,
        total: fromMinor(g.totalMinor),
        lastDate: g.lastDate, pendingReview: g.pendingReview,
        categories: [...g.categories].sort((a, b) => b[1] - a[1]).map(([id, count]) => ({
          categoryId: id || null, categoryName: id ? cats.get(id)?.name ?? null : null, count
        })),
        sampleDescriptions: [...g.samples]
      }));
    return { meta: meta(warnings), transactionsScanned: scanned, merchants };
  }

  async listRules() {
    const [raw, cats] = await Promise.all([this.transport.read("rules").then((v) => parse(upstreamRules, v)), this.categories()]);
    return {
      meta: meta(),
      rules: raw.map((r) => ({
        id: r.id,
        conditions: r.conditions.map((c) => ({ field: clip(c.field, 50), operator: clip(c.operator ?? "", 50), value: str(c.value) })),
        actions: r.operations.map((o) => ({
          field: clip(o.field, 50), value: str(o.value),
          valueName: o.field === "/category/current/id" && typeof o.value === "string" ? cats.get(o.value)?.name ?? null : null
        })),
        summary: r.conditionsSummary || r.resultSummary ? clip(`${r.conditionsSummary ?? ""} -> ${r.resultSummary ?? ""}`, 500) : null,
        matchCount: r.matchCount ?? null
      }))
    };
  }

  // ---- Writes. Every change is journaled locally before and after it is sent. ----
  private snapshot(t: UpstreamTransaction): TxSnapshot {
    return {
      categoryId: t.category?.detailed ?? null,
      subcategory: t.category?.subcategory ? clip(t.category.subcategory, 100) : null,
      reviewStatus: t.reviewStatus ?? null
    };
  }

  async updateTransactions(input: UpdateTransactionsInput, ctx: { batchId?: string; revertOf?: string } = {}) {
    const cats = await this.categories();
    const batchId = ctx.batchId ?? newBatchId();
    const note = input.note ?? null;
    const results = await mapLimit(input.updates.map((u, i) => [u, i] as const), 4, async ([u, seq]) => {
      const base = {
        transactionId: u.transactionId, previousCategoryId: null as string | null, previousSubcategory: null as string | null,
        previousReviewStatus: null as string | null, newCategoryId: null as string | null, newReviewStatus: null as string | null
      };
      let journaled: Omit<Extract<JournalEntry, { kind: "transaction" }>, "state" | "at" | "after" | "error"> | null = null;
      try {
        const body: Record<string, unknown> = {};
        if (u.categoryId) {
          const cat = cats.get(u.categoryId) ?? await this.category(u.categoryId);
          if (!cat || cat.archived) throw new ConnectorError("UNKNOWN_CATEGORY");
          body.category = { primary: cat.primary, detailed: u.categoryId, subcategory: u.subcategory ?? EMPTY_SUBCATEGORY };
        }
        if (u.markReviewed !== undefined) body.review_status = u.markReviewed ? "reviewed" : "pending";
        if (u.notes !== undefined) body.notes = u.notes;
        if (!Object.keys(body).length) throw new ConnectorError("REQUEST_NOT_ALLOWED");
        const beforeRaw = parse(upstreamTransaction, await this.transport.read("transaction", {}, { transactionId: u.transactionId }));
        const before = this.snapshot(beforeRaw);
        base.previousCategoryId = before.categoryId;
        base.previousSubcategory = before.subcategory;
        base.previousReviewStatus = before.reviewStatus;
        journaled = {
          v: 1, batchId, seq, note, revertOf: ctx.revertOf ?? null, kind: "transaction", transactionId: u.transactionId,
          label: clip(beforeRaw.vendor || beforeRaw.title || beforeRaw.description || "", 120) || null, before, request: body
        };
        await this.journal.append({ ...journaled, at: new Date().toISOString(), state: "pending", after: null });
        const afterRaw = parse(upstreamTransaction, await this.transport.write("updateTransaction", { transactionId: u.transactionId }, body));
        const after = this.snapshot(afterRaw);
        base.newCategoryId = after.categoryId;
        base.newReviewStatus = after.reviewStatus;
        let error: string | null = null;
        if (u.categoryId && after.categoryId !== u.categoryId) error = "Origin accepted the request but the category did not change.";
        else if (body.review_status && after.reviewStatus !== body.review_status) error = "Origin accepted the request but the review status did not change.";
        await this.journal.append({ ...journaled, at: new Date().toISOString(), state: error ? "failed" : "applied", after, error });
        return { ...base, ok: !error, error };
      } catch (error) {
        const code = error instanceof ConnectorError ? error.code : "INTERNAL_ERROR";
        if (journaled) await this.journal.append({ ...journaled, at: new Date().toISOString(), state: "failed", after: null, error: code }).catch(() => undefined);
        return { ...base, ok: false, error: code };
      }
    });
    const failed = results.filter((r) => !r.ok).length;
    return { meta: meta(failed ? [`${failed} update(s) failed. See each result's error.`] : []), batchId, results };
  }

  async createRule(input: CreateRuleInput, ctx: { batchId?: string; revertOf?: string } = {}) {
    const cat = await this.category(input.categoryId);
    if (!cat || cat.archived) throw new ConnectorError("UNKNOWN_CATEGORY");
    const conditions: RuleSpec["conditions"] = [{ field: input.matchField, operator: input.operator, value: input.value }];
    if (input.accountId) conditions.push({ field: "accountId", operator: "equal", value: input.accountId });
    const operations: RuleSpec["operations"] = [{ type: "replace", field: "/category/current/id", value: input.categoryId }];
    if (input.markReviewed) operations.push({ type: "replace", field: "/reviewStatus", value: "reviewed" });
    if (input.renameMerchant) operations.push({ type: "replace", field: "/vendor", value: input.renameMerchant });
    const r = await this.postRule({ conditions, operations }, { batchId: ctx.batchId ?? newBatchId(), note: input.note ?? null, revertOf: ctx.revertOf ?? null });
    return {
      meta: meta(["Rules apply to new transactions; existing matches are not changed (verified). Use update_transactions for history."]),
      batchId: r.batchId, ruleId: r.ruleId, matchCount: r.matchCount, summary: r.summary
    };
  }

  private async postRule(rule: RuleSpec, j: { batchId: string; note: string | null; revertOf: string | null }) {
    const entry = { v: 1 as const, batchId: j.batchId, seq: 0, note: j.note, revertOf: j.revertOf, kind: "create_rule" as const, rule };
    await this.journal.append({ ...entry, at: new Date().toISOString(), state: "pending", ruleId: null });
    try {
      const created = await this.transport.write("createRule", {}, { ...rule, splits: [], ignored_transactions: [] });
      const r = z.looseObject({ id: z.string().nullish(), matchCount: z.number().int().nullish(), conditionsSummary: z.string().nullish(), resultSummary: z.string().nullish() }).safeParse(created);
      const ruleId = r.success ? r.data.id ?? null : null;
      await this.journal.append({ ...entry, at: new Date().toISOString(), state: "applied", ruleId });
      return {
        batchId: j.batchId, ruleId,
        matchCount: r.success ? r.data.matchCount ?? null : null,
        summary: r.success && (r.data.conditionsSummary || r.data.resultSummary) ? clip(`${r.data.conditionsSummary ?? ""} -> ${r.data.resultSummary ?? ""}`, 500) : null
      };
    } catch (error) {
      await this.journal.append({ ...entry, at: new Date().toISOString(), state: "failed", ruleId: null, error: error instanceof ConnectorError ? error.code : "INTERNAL_ERROR" }).catch(() => undefined);
      throw error;
    }
  }

  async deleteRule(input: { ruleId: string; note?: string | undefined }, ctx: { batchId?: string; revertOf?: string } = {}) {
    const existing = parse(upstreamRules, await this.transport.read("rules")).find((r) => r.id === input.ruleId);
    if (!existing) throw new ConnectorError("REQUEST_NOT_ALLOWED");
    const rule: RuleSpec = {
      conditions: existing.conditions.map((c) => ({ field: c.field, operator: c.operator ?? "equal", value: typeof c.value === "string" ? c.value : JSON.stringify(c.value) })),
      operations: existing.operations.map((o) => ({ type: "replace", field: o.field, value: typeof o.value === "string" ? o.value : JSON.stringify(o.value) }))
    };
    const batchId = ctx.batchId ?? newBatchId();
    const entry = { v: 1 as const, batchId, seq: 0, note: input.note ?? null, revertOf: ctx.revertOf ?? null, kind: "delete_rule" as const, ruleId: input.ruleId, rule };
    await this.journal.append({ ...entry, at: new Date().toISOString(), state: "pending" });
    try { await this.transport.write("deleteRule", { ruleId: input.ruleId }, undefined); }
    catch (error) {
      await this.journal.append({ ...entry, at: new Date().toISOString(), state: "failed", error: error instanceof ConnectorError ? error.code : "INTERNAL_ERROR" });
      throw error;
    }
    const still = parse(upstreamRules, await this.transport.read("rules")).some((r) => r.id === input.ruleId);
    await this.journal.append({ ...entry, at: new Date().toISOString(), state: still ? "failed" : "applied", ...(still && { error: "Rule still listed after delete." }) });
    return { meta: meta(still ? ["Origin still lists this rule."] : ["Deleting a rule does not undo changes it already made to transactions."]), batchId, deleted: !still };
  }

  async listChangeHistory(input: { batchId?: string | undefined; limit: number }) {
    const batches = await this.journal.changes();
    const revertedBy = new Map<string, string>();
    for (const [id, list] of batches) { const of = list[0]?.revertOf; if (of) revertedBy.set(of, id); }
    const summaries = [...batches].map(([id, list]) => ({
      batchId: id,
      at: list[0]?.at ?? "",
      note: list[0]?.note ?? null,
      kind: [...new Set(list.map((e) => e.kind))].join(","),
      revertOf: list[0]?.revertOf ?? null,
      revertedBy: revertedBy.get(id) ?? null,
      applied: list.filter((e) => e.state === "applied").length,
      failed: list.filter((e) => e.state === "failed").length,
      interrupted: list.filter((e) => e.state === "pending").length
    })).sort((a, b) => b.at.localeCompare(a.at));
    const detail = input.batchId ? (batches.get(input.batchId) ?? []).map((e) => ({
      kind: e.kind, state: e.state, error: e.error ?? null,
      target: e.kind === "transaction" ? e.transactionId : e.kind === "create_category" ? e.categoryId : e.ruleId,
      label: e.kind === "transaction" ? e.label : e.kind === "create_category" ? clip(`category "${e.category.title}" (${e.category.primaryCategory})`, 300)
        : clip(e.rule ? e.rule.conditions.map((c) => `${c.field} ${c.operator} ${c.value}`).join(" & ") : "", 300) || null,
      before: e.kind === "transaction" ? e.before : null,
      after: e.kind === "transaction" ? e.after : null
    })) : null;
    if (input.batchId && !batches.has(input.batchId)) throw new ConnectorError("REQUEST_NOT_ALLOWED");
    return { meta: meta(), journalFile: this.journal.path, batches: summaries.slice(0, input.limit), entries: detail };
  }

  async revertChanges(input: { batchId: string; force: boolean }) {
    const list = (await this.journal.changes()).get(input.batchId);
    if (!list) throw new ConnectorError("REQUEST_NOT_ALLOWED");
    const revertId = newBatchId();
    const results: { kind: string; target: string; outcome: "reverted" | "skipped" | "failed"; reason: string | null }[] = [];
    const updates: UpdateTransactionsInput["updates"] = [];
    for (const e of [...list].reverse()) {
      if (e.kind === "transaction") {
        if (!e.before) { results.push({ kind: e.kind, target: e.transactionId, outcome: "skipped", reason: "No prior state recorded." }); continue; }
        const now = this.snapshot(parse(upstreamTransaction, await this.transport.read("transaction", {}, { transactionId: e.transactionId })));
        const same = (a: TxSnapshot | null, b: TxSnapshot | null) => !!a && !!b && a.categoryId === b.categoryId && a.subcategory === b.subcategory && a.reviewStatus === b.reviewStatus;
        if (same(now, e.before)) { results.push({ kind: e.kind, target: e.transactionId, outcome: "skipped", reason: "Already in its original state." }); continue; }
        const changedSince = e.state === "applied" ? !same(now, e.after)
          : !((e.request as { category?: { detailed?: string } }).category?.detailed === now.categoryId || (e.request as { review_status?: string }).review_status === now.reviewStatus);
        if (changedSince && !input.force) { results.push({ kind: e.kind, target: e.transactionId, outcome: "skipped", reason: "Changed since this batch (use force to override)." }); continue; }
        if (!e.before.categoryId) { results.push({ kind: e.kind, target: e.transactionId, outcome: "skipped", reason: "Originally uncategorized; cannot clear a category." }); continue; }
        updates.push({
          transactionId: e.transactionId, categoryId: e.before.categoryId,
          ...(e.before.subcategory && { subcategory: e.before.subcategory }),
          ...((e.before.reviewStatus === "reviewed" || e.before.reviewStatus === "pending") && { markReviewed: e.before.reviewStatus === "reviewed" })
        });
      } else if (e.kind === "create_category") {
        if (e.state !== "applied" || !e.categoryId) { results.push({ kind: e.kind, target: e.categoryId ?? "-", outcome: "skipped", reason: "Category was never created." }); continue; }
        try {
          await this.transport.write("updateCategory", { categoryId: e.categoryId }, categoryBody(e.category, true));
          this.categoryCache = null;
          results.push({ kind: e.kind, target: e.categoryId, outcome: "reverted", reason: "Category archived (Origin keeps archived categories; transactions in it keep it)." });
        } catch (error) { results.push({ kind: e.kind, target: e.categoryId, outcome: "failed", reason: error instanceof ConnectorError ? error.code : "INTERNAL_ERROR" }); }
      } else if (e.kind === "create_rule") {
        if (!e.ruleId) { results.push({ kind: e.kind, target: "-", outcome: "skipped", reason: "Rule was never created." }); continue; }
        try { await this.deleteRule({ ruleId: e.ruleId }, { batchId: revertId, revertOf: input.batchId }); results.push({ kind: e.kind, target: e.ruleId, outcome: "reverted", reason: "Rule deleted." }); }
        catch (error) { results.push({ kind: e.kind, target: e.ruleId, outcome: "failed", reason: error instanceof ConnectorError ? error.code : "INTERNAL_ERROR" }); }
      } else {
        if (e.state !== "applied" || !e.rule) { results.push({ kind: e.kind, target: e.ruleId, outcome: "skipped", reason: "Rule was not deleted." }); continue; }
        try { const r = await this.postRule(e.rule, { batchId: revertId, note: null, revertOf: input.batchId }); results.push({ kind: e.kind, target: r.ruleId ?? "-", outcome: "reverted", reason: "Rule recreated with a new id." }); }
        catch (error) { results.push({ kind: e.kind, target: e.ruleId, outcome: "failed", reason: error instanceof ConnectorError ? error.code : "INTERNAL_ERROR" }); }
      }
    }
    for (let i = 0; i < updates.length; i += 100) {
      const r = await this.updateTransactions({ updates: updates.slice(i, i + 100), note: `revert of ${input.batchId}` }, { batchId: revertId, revertOf: input.batchId });
      for (const x of r.results) results.push({ kind: "transaction", target: x.transactionId, outcome: x.ok ? "reverted" : "failed", reason: x.error });
    }
    return { meta: meta(), revertBatchId: revertId, results };
  }

  async listCategories(): Promise<CategoriesResult> {
    const raw = parse(upstreamSettings, await this.transport.read("settings"));
    this.categoryCache = null;      // what the caller sees now is what the write tools check next
    const seen = new Map<string, string>();
    for (const group of [raw.expenseCategories, raw.incomeCategories, raw.transferCategories]) {
      for (const c of Object.values(group ?? {})) {
        if (c.isArchived || seen.has(c.id)) continue;
        const prefix = c.primaryCategory && c.primaryCategory !== "expense" ? `${c.primaryCategory}: ` : "";
        seen.set(c.id, clip(prefix + c.label, 100));
      }
    }
    if (!seen.size) throw new ConnectorError("INVALID_RESPONSE");
    return { meta: meta(), categories: [...seen].map(([id, name]) => ({ id: clip(id, 128), name })) };
  }

  async getBudgetSummary(query: BudgetQuery): Promise<BudgetResult> {
    const month = query.month ?? currentMonth();
    const [raw, cats, groups] = await Promise.all([
      this.transport.read("budgetOverview", monthRange(month)).then((r) => parse(upstreamBudget, r)),
      this.categories(), this.categoryGroups()
    ]);
    const groupOf = new Map<string, string>();
    for (const g of groups.values()) for (const id of g.categoryIds) groupOf.set(id, g.name);
    const out = (v: number | null | undefined) => round2(-(v ?? 0));          // upstream: money out is negative

    const categories = raw.categoriesBreakdown
      .filter((c) => c.budget !== null)
      .map((c) => {
        const planned = round2(c.budget as number), spent = out(c.comparison.currentMonthAmount);
        const remaining = round2(planned - spent);
        const percentUsed = planned > 0 ? Math.round((spent / planned) * 1000) / 10 : null;
        const name = cats.get(c.detailedCategory)?.name ?? "Unknown category";
        return {
          categoryId: clip(c.detailedCategory, 128), categoryName: name, groupName: groupOf.get(c.detailedCategory) ?? null,
          planned: signedMoney(planned), spent: signedMoney(spent), remaining: signedMoney(remaining),
          percentUsed, overBudget: spent > planned, previousMonthSpent: signedMoney(out(c.comparison.previousMonthAmount)),
          text: `${name}: ${usdText(spent)} of ${usdText(planned)}${percentUsed === null ? "" : ` (${percentUsed}%)`}, ` +
            (remaining >= 0 ? `${usdText(remaining)} left` : `${usdText(-remaining)} over`),
          _sort: percentUsed ?? -1
        };
      })
      .sort((a, b) => b._sort - a._sort)
      .map(({ _sort, ...c }) => c);

    const budgetedSpent = round2(raw.categoriesBreakdown.filter((c) => c.budget !== null).reduce((n, c) => n + out(c.comparison.currentMonthAmount), 0));
    const unbudgetedSpent = out(raw.unsetBudgetExpenses?.currentMonthAmount);
    const totalSpent = round2(budgetedSpent + unbudgetedSpent);
    const prevTotal = round2(raw.groupsBreakdown.reduce((n, g) => n + out(g.comparison.previousMonthAmount), 0));
    const monthlyBudget = round2(raw.monthlyBudget ?? 0), assigned = round2(raw.totalBudget ?? 0);
    const remaining = round2(monthlyBudget - totalSpent);
    const income = round2(raw.monthlyIncome ?? 0);
    const unknown = categories.filter((c) => c.categoryName === "Unknown category").length;
    return {
      meta: meta([
        ...(categories.length ? [] : ["No category budgets are set for this month."]),
        ...(unknown ? [`${unknown} budgeted categor${unknown === 1 ? "y has" : "ies have"} no name in Origin's settings.`] : []),
        ...(month === currentMonth() ? ["The month is still in progress: spending so far."] : [])
      ]),
      month,
      summary: {
        text: `${month}: spent ${usdText(totalSpent)} of a ${usdText(monthlyBudget)} monthly budget ` +
          `(${usdText(budgetedSpent)} in budgeted categories, ${usdText(unbudgetedSpent)} elsewhere), ` +
          (remaining >= 0 ? `${usdText(remaining)} left` : `${usdText(-remaining)} over`) +
          `. Last month: ${usdText(prevTotal)}.`,
        monthlyBudget: signedMoney(monthlyBudget), assignedToCategories: signedMoney(assigned),
        unassigned: signedMoney(round2(raw.unsetBudget ?? monthlyBudget - assigned)),
        spentInBudgetedCategories: signedMoney(budgetedSpent), spentInUnbudgetedCategories: signedMoney(unbudgetedSpent),
        totalSpent: signedMoney(totalSpent), remaining: signedMoney(remaining),
        previousMonthTotalSpent: signedMoney(prevTotal), monthlyIncome: signedMoney(income),
        plannedSavingsPercent: raw.savingsPercentage == null ? null : Math.round(raw.savingsPercentage * 10) / 10
      },
      categories,
      groups: raw.groupsBreakdown.map((g) => ({
        groupId: clip(g.categoryGroupId, 128), groupName: groups.get(g.categoryGroupId)?.name ?? "Other",
        spent: signedMoney(out(g.comparison.currentMonthAmount)), previousMonthSpent: signedMoney(out(g.comparison.previousMonthAmount))
      })).sort((a, b) => Number(b.spent.minorUnits) - Number(a.spent.minorUnits))
    };
  }

  /** Visit every live (not deleted, not canceled) transaction in a date range, newest first. */
  private async scan(startDate: string, endDate: string, visit: (t: UpstreamTransaction) => void, maxPages = 60) {
    let page = 1, totalPages = 1, scanned = 0;
    do {
      const raw = parse(upstreamTransactionPage, await this.transport.read("transactions", {
        start_date: startDate, end_date: endDate, page, page_size: 100, deletion_status: "only_undeleted", include_recurrence_details: false
      }));
      totalPages = raw.totalPages;
      for (const t of raw.data) {
        if (t.deletedBy || (t.status !== "completed" && t.status !== "pending")) continue;
        scanned++;
        visit(t);
      }
      page++;
    } while (page <= totalPages && page <= maxPages);
    return { scanned, truncated: totalPages > maxPages };
  }

  async getSpendingBreakdown(input: z.infer<typeof spendingInput>) {
    const [cats, groups, accounts] = await Promise.all([this.categories(), this.categoryGroups(), this.accountNames()]);
    const groupOf = new Map<string, { id: string; name: string }>();
    for (const [gid, g] of groups) for (const cid of g.categoryIds) groupOf.set(cid, { id: gid, name: g.name });

    // value in cents: positive = money out (expense) or money in (income); null = not counted
    const valueOf = (t: UpstreamTransaction): number | null => {
      if (t.status === "pending" && !input.includePending) return null;
      const primary = t.category?.primary ?? null;
      if (primary === "transfer") return null;
      const signed = Number(money(t.amount, t.type === "withdrawal" ? -1 : 1).minorUnits);
      if (input.kind === "expense") return primary === "expense" || (primary === null && t.type === "withdrawal") ? -signed : null;
      return primary === "income" ? signed : null;
    };
    const keyOf = (t: UpstreamTransaction): { key: string | null; name: string } => {
      const cid = t.category?.detailed || null;
      switch (input.groupBy) {
        case "category": return { key: cid, name: cid ? cats.get(cid)?.name ?? "Unknown category" : "Uncategorized" };
        case "group": { const g = cid ? groupOf.get(cid) : undefined; return g ? { key: g.id, name: g.name } : { key: null, name: cid ? "Ungrouped" : "Uncategorized" }; }
        case "account": return { key: t.accountId, name: accounts.get(t.accountId) ?? "Unknown account" };
        case "merchant": { const m = merchantKey(t); return { key: m.display, name: m.display }; }
      }
    };
    const tally = async (start: string, end: string) => {
      const rows = new Map<string, { key: string | null; name: string; cents: number; count: number }>();
      let total = 0, count = 0;
      const r = await this.scan(start, end, (t) => {
        const v = valueOf(t);
        if (v === null) return;
        const k = keyOf(t);
        const id = (k.key ?? "") + "\u0000" + k.name;
        const row = rows.get(id) ?? { key: k.key, name: k.name, cents: 0, count: 0 };
        row.cents += v; row.count++; rows.set(id, row);
        total += v; count++;
      });
      return { rows, total, count, truncated: r.truncated };
    };

    const prev = input.compareToPrevious ? previousPeriod(input.startDate, input.endDate) : null;
    const [cur, before] = await Promise.all([tally(input.startDate, input.endDate), prev ? tally(prev.startDate, prev.endDate) : Promise.resolve(null)]);
    const prevByName = new Map([...(before?.rows.values() ?? [])].map((r) => [(r.key ?? "") + "\u0000" + r.name, r.cents]));
    const verb = input.kind === "expense" ? "spent" : "received";

    const all = [...cur.rows.entries()].sort((a, b) => b[1].cents - a[1].cents);
    const rows = all.slice(0, input.limit).map(([id, r]) => {
      const p = before ? prevByName.get(id) ?? 0 : null;
      const change = p === null || p === 0 ? null : Math.round(((r.cents - p) / Math.abs(p)) * 1000) / 10;
      const share = pct(r.cents, cur.total);
      return {
        key: r.key, name: clip(r.name, 300), amount: fromMinor(r.cents), count: r.count, sharePercent: share,
        previousAmount: p === null ? null : fromMinor(p), changePercent: change,
        text: `${r.name}: ${moneyText(r.cents, "USD")}` + (share === null ? "" : ` (${share}%)`) + `, ${r.count} transaction(s)` +
          (p === null ? "" : p === 0 ? ", none in the previous period" : `, ${change! >= 0 ? "+" : ""}${change}% vs previous (${moneyText(p, "USD")})`)
      };
    });
    const totalChange = before && before.total ? Math.round(((cur.total - before.total) / Math.abs(before.total)) * 1000) / 10 : null;
    const warnings = [
      ...(cur.truncated || before?.truncated ? ["Only the newest 6,000 transactions of a period were counted. Narrow the date range."] : []),
      ...(input.endDate >= today() ? ["The period includes today or later: totals are so far."] : [])
    ];
    return {
      meta: meta(warnings),
      period: { startDate: input.startDate, endDate: input.endDate }, previousPeriod: prev,
      groupBy: input.groupBy, kind: input.kind,
      text: `${input.startDate} to ${input.endDate}: ${verb} ${moneyText(cur.total, "USD")} in ${cur.count} transaction(s)` +
        (before ? ` (previous period ${moneyText(before.total, "USD")}${totalChange === null ? "" : `, ${totalChange >= 0 ? "+" : ""}${totalChange}%`})` : "") +
        (rows.length ? `. Largest: ${rows.slice(0, 3).map((r) => `${r.name} ${r.amount.text}`).join(", ")}.` : "."),
      total: fromMinor(cur.total), previousTotal: before ? fromMinor(before.total) : null,
      transactionCount: cur.count, rows, otherRows: Math.max(0, all.length - rows.length)
    };
  }

  async recategorizeMatching(input: z.infer<typeof recategorizeMatchingInput>) {
    const target = await this.category(input.categoryId);
    const cats = await this.categories();
    if (!target || target.archived) throw new ConnectorError("UNKNOWN_CATEGORY");
    const endDate = input.endDate ?? today();
    const startDate = input.startDate ?? addDays(endDate, -365);
    const needle = input.value.trim().toLowerCase();
    const matches = (t: UpstreamTransaction) => {
      const hay = ((input.matchField === "vendor" ? t.vendor : t.description) ?? "").trim().toLowerCase();
      return input.operator === "equal" ? hay === needle : hay.includes(needle);
    };
    type Row = { t: UpstreamTransaction; outcome: "will_change" | "already_in_category" | "skipped_manually_edited" | "skipped_transfer"; reviewOnly: boolean };
    const found: Row[] = [];
    const r = await this.scan(startDate, endDate, (t) => {
      if (input.accountId && t.accountId !== input.accountId) return;
      if (!matches(t)) return;
      const current = t.category?.detailed ?? null;
      if (input.onlyFromCategoryId && current !== input.onlyFromCategoryId) return;
      if (current === input.categoryId) {
        const needsReview = input.markReviewed && t.reviewStatus === "pending";
        found.push({ t, outcome: needsReview ? "will_change" : "already_in_category", reviewOnly: needsReview });
      } else if (t.category?.primary === "transfer" && target.primary !== "transfer" && !input.includeTransfers) {
        found.push({ t, outcome: "skipped_transfer", reviewOnly: false });
      } else if (t.isEdited && !input.includeManuallyEdited) found.push({ t, outcome: "skipped_manually_edited", reviewOnly: false });
      else found.push({ t, outcome: "will_change", reviewOnly: false });
    }, 40);
    const MAX = 500;
    const todo = found.filter((f) => f.outcome === "will_change");
    const warnings = [
      ...(r.truncated ? ["Only the newest 4,000 transactions in the range were checked. Narrow the dates for full coverage."] : []),
      ...(todo.length > MAX ? [`${todo.length} transactions match; only the newest ${MAX} are handled per call. Run it again for the rest.`] : [])
    ];
    const handled = todo.slice(0, MAX);
    const outcome = new Map<string, { outcome: "changed" | "failed"; error: string | null }>();
    let batchId: string | null = null;
    if (input.apply && handled.length) {
      batchId = newBatchId();
      for (let i = 0; i < handled.length; i += 100) {
        const res = await this.updateTransactions({
          updates: handled.slice(i, i + 100).map((f) => f.reviewOnly
            ? { transactionId: f.t.id, markReviewed: true }
            : { transactionId: f.t.id, categoryId: input.categoryId, ...(input.markReviewed && { markReviewed: true }) }),
          note: input.note ?? `recategorize ${input.matchField} ${input.operator} "${clip(input.value, 60)}" -> ${target.name}`
        }, { batchId });
        for (const x of res.results) outcome.set(x.transactionId, { outcome: x.ok ? "changed" : "failed", error: x.error });
      }
    }
    const changed = [...outcome.values()].filter((o) => o.outcome === "changed").length;
    const failed = [...outcome.values()].filter((o) => o.outcome === "failed").length;
    const already = found.filter((f) => f.outcome === "already_in_category").length;
    const skipped = found.filter((f) => f.outcome === "skipped_manually_edited").length;
    const transfers = found.filter((f) => f.outcome === "skipped_transfer").length;
    const transferNote = transfers ? ` ${transfers} transfer(s) were left alone (includeTransfers to change them).` : "";
    const show = [...(input.apply ? handled : todo), ...found.filter((f) => f.outcome !== "will_change")].slice(0, 100);
    const describe = `${input.matchField} ${input.operator} "${input.value}" from ${startDate} to ${endDate}`;
    return {
      meta: meta([...warnings, ...(show.length < found.length ? [`Listing ${show.length} of ${found.length} matches.`] : [])]),
      applied: input.apply, batchId,
      text: input.apply
        ? `Changed ${changed} transaction(s) to ${target.name}${failed ? `, ${failed} failed` : ""} (${describe}). ${already} were already there, ${skipped} hand-edited ones were skipped.${transferNote}` +
          (batchId ? ` Undo with revert_changes batchId ${batchId}.` : "")
        : `Preview: ${todo.length} transaction(s) would change to ${target.name} (${describe}). ${already} are already there, ${skipped} hand-edited ones would be skipped.${transferNote} Nothing was changed; call again with apply: true.`,
      matched: found.length, toChange: todo.length, alreadyInCategory: already, skippedManuallyEdited: skipped, skippedTransfers: transfers, changed, failed,
      transactions: show.map((f) => {
        const o = outcome.get(f.t.id);
        const cid = f.t.category?.detailed ?? null;
        return {
          transactionId: f.t.id, date: dateOnly(f.t.date) ?? "1970-01-01",
          description: clip(f.t.title || f.t.description || "", 300), merchant: f.t.vendor ? clip(f.t.vendor, 300) : null,
          amount: money(f.t.amount, f.t.type === "withdrawal" ? -1 : 1),
          fromCategory: cid ? cats.get(cid)?.name ?? null : null,
          outcome: o ? o.outcome : f.outcome, error: o?.error ?? null
        };
      })
    };
  }

  async createCategory(input: z.infer<typeof createCategoryInput>) {
    const raw = parse(upstreamSettings, await this.transport.read("settings"));
    const name = input.name.trim().replace(/\s+/g, " ");
    const groups = (input.kind === "income" ? raw.incomeCategoryGroups : raw.expenseCategoryGroups) ?? [];
    const existing = Object.values((input.kind === "income" ? raw.incomeCategories : raw.expenseCategories) ?? {})
      .find((c) => !c.isArchived && c.label.trim().toLowerCase() === name.toLowerCase());
    const groupNameOf = (id: string) => groups.find((g) => g.categoryIds.includes(id))?.title ?? null;
    if (existing) {
      this.categoryCache = null;
      return { meta: meta(), batchId: null, created: false, categoryId: existing.id, name: existing.label, kind: input.kind,
        groupName: groupNameOf(existing.id), text: `"${existing.label}" already exists (${input.kind}); use categoryId ${existing.id}. Nothing was created.` };
    }
    const group = input.groupName ? groups.find((g) => g.title.trim().toLowerCase() === input.groupName!.trim().toLowerCase()) : groups[0];
    if (!group) throw new ConnectorError(input.groupName ? "UNKNOWN_GROUP" : "INVALID_RESPONSE");
    const spec: CategorySpec = { title: name, colorKey: input.colorKey ?? "indigo", icon: input.icon ?? "TagSimple", primaryCategory: input.kind, categoryGroupId: group.id };
    const batchId = newBatchId();
    const entry = { v: 1 as const, batchId, seq: 0, note: input.note ?? null, revertOf: null, kind: "create_category" as const, category: spec };
    await this.journal.append({ ...entry, at: new Date().toISOString(), state: "pending", categoryId: null });
    let created: { id: string };
    try {
      created = parse(z.looseObject({ id: z.string().regex(/^[0-9a-f]{24}$/) }), await this.transport.write("createCategory", {}, categoryBody(spec, false)));
    } catch (error) {
      await this.journal.append({ ...entry, at: new Date().toISOString(), state: "failed", categoryId: null, error: error instanceof ConnectorError ? error.code : "INTERNAL_ERROR" }).catch(() => undefined);
      throw error;
    }
    await this.journal.append({ ...entry, at: new Date().toISOString(), state: "applied", categoryId: created.id });
    this.categoryCache = null;
    const usable = await this.category(created.id);
    return {
      meta: meta(usable ? [] : ["Created, but Origin's category list does not show it yet; try again in a moment."]),
      batchId, created: true, categoryId: created.id, name, kind: input.kind, groupName: group.title,
      text: `Created ${input.kind} category "${name}" in group ${group.title} (id ${created.id}). It can be used right away; undo with revert_changes batchId ${batchId} (archives it).`
    };
  }

  async getConnectionStatus(): Promise<ConnectionStatus> {
    try {
      await this.credentials.getIdToken();
      const session = await this.credentials.getSession();
      const days = session.signedInAt ? Math.floor((Date.now() - Date.parse(session.signedInAt)) / 86_400_000) : null;
      return { mode: this.mode, liveReady: true, credentials: "configured", upstreamChecked: true,
        message: "Signed in: the stored Origin session produced a valid ID token." +
          (days === null ? "" : ` The session was created ${days} day(s) ago.`),
        signedInAt: session.signedInAt ?? null, lastSuccessfulRefreshAt: this.credentials.lastRefreshOkAt };
    } catch (error) {
      const code = error instanceof ConnectorError ? error.code : "INTERNAL_ERROR";
      return { mode: this.mode, liveReady: false,
        credentials: code === "NOT_SIGNED_IN" ? "not-configured" : "invalid",
        upstreamChecked: code !== "NOT_SIGNED_IN",
        message: code === "NOT_SIGNED_IN"
          ? "No local session. Run `node dist/cli.js login` in a terminal."
          : code === "REAUTH_REQUIRED" ? "Stored session was rejected. Run `node dist/cli.js login` again."
          : "Could not reach Origin's sign-in service." };
    }
  }
}
