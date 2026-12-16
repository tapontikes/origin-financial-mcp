import { z } from "zod";

const id = z.string().min(1).max(128);
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Use a valid calendar date in YYYY-MM-DD format.");

export const moneySchema = z.object({
  minorUnits: z.string().regex(/^-?(0|[1-9]\d*)$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  fractionDigits: z.number().int().min(0).max(4),
  text: z.string().max(40).optional()      // readable form, e.g. "-$45.12"
}).strict();

export const accountSchema = z.object({
  id,
  name: z.string().max(200),
  kind: z.enum(["cash", "credit", "investment", "loan", "other"]),
  balance: moneySchema,
  balanceAsOf: dateSchema.nullable()
}).strict();

export const transactionSchema = z.object({
  id,
  accountId: id,
  date: dateSchema,
  description: z.string().max(300),
  amount: moneySchema,
  categoryId: id.nullable(),
  status: z.enum(["posted", "pending"]),
  kind: z.enum(["income", "expense", "transfer", "unknown"]),
  // Live-only detail. Optional so the synthetic demo stays minimal.
  merchant: z.string().max(300).nullable().optional(),
  originalDescription: z.string().max(500).nullable().optional(),
  categoryName: z.string().max(100).nullable().optional(),
  accountName: z.string().max(200).nullable().optional(),
  reviewStatus: z.enum(["pending", "reviewed", "skipped"]).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  isRecurring: z.boolean().optional(),
  isSubscription: z.boolean().optional(),
  isEdited: z.boolean().optional()
}).strict();

export const categorySchema = z.object({ id, name: z.string().max(100) }).strict();
export const emptyInput = z.object({}).strict();
export const transactionInput = z.object({
  startDate: dateSchema,
  endDate: dateSchema,
  accountId: id.optional(),
  categoryId: id.optional(),
  search: z.string().min(1).max(100).optional().describe("Live only: text search over merchant/description."),
  status: z.enum(["posted", "pending", "all"]).default("posted"),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(50)
}).strict().refine((value) => value.endDate >= value.startDate, {
  message: "endDate must be on or after startDate.", path: ["endDate"]
}).refine((value) => Date.parse(value.endDate) - Date.parse(value.startDate) <= 366 * 86_400_000, {
  message: "Request at most 367 inclusive calendar days.", path: ["endDate"]
});

export const budgetInput = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional()
    .describe("YYYY-MM. Defaults to the current month.")
}).strict();

export const metaSchema = z.object({
  source: z.enum(["synthetic-demo", "origin"]),
  fetchedAt: z.iso.datetime(),
  upstreamAsOf: z.iso.datetime().nullable(),
  warnings: z.array(z.string())
}).strict();

export const accountsOutput = z.object({ meta: metaSchema, accounts: z.array(accountSchema) }).strict();
export const categoriesOutput = z.object({ meta: metaSchema, categories: z.array(categorySchema) }).strict();
export const transactionsOutput = z.object({
  meta: metaSchema,
  transactions: z.array(transactionSchema),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  nextPage: z.number().int().positive().nullable(),
  totalRecords: z.number().int().nonnegative().nullable()
}).strict();
// Budget amounts: spent is positive for money out (a negative spent = refunds exceeded spending).
export const budgetOutput = z.object({
  meta: metaSchema,
  month: z.string(),
  summary: z.object({
    text: z.string(),                       // one readable line for the whole month
    monthlyBudget: moneySchema,             // the overall monthly spending budget
    assignedToCategories: moneySchema,      // sum of the category budgets
    unassigned: moneySchema,                // monthlyBudget - assignedToCategories
    spentInBudgetedCategories: moneySchema,
    spentInUnbudgetedCategories: moneySchema,
    totalSpent: moneySchema,
    remaining: moneySchema,                 // monthlyBudget - totalSpent
    previousMonthTotalSpent: moneySchema,
    monthlyIncome: moneySchema,
    plannedSavingsPercent: z.number().nullable()   // (income - monthlyBudget) / income, as Origin computes it
  }).strict(),
  categories: z.array(z.object({
    categoryId: id,
    categoryName: z.string(),
    groupName: z.string().nullable(),
    planned: moneySchema,
    spent: moneySchema,
    remaining: moneySchema,
    percentUsed: z.number().nullable(),
    overBudget: z.boolean(),
    previousMonthSpent: moneySchema,
    text: z.string()                        // e.g. "Groceries: $412.50 of $600.00 (69%), $187.50 left"
  }).strict()),
  groups: z.array(z.object({
    groupId: id,
    groupName: z.string(),
    spent: moneySchema,
    previousMonthSpent: moneySchema
  }).strict())
}).strict();
export const statusOutput = z.object({
  mode: z.enum(["demo", "live"]),
  liveReady: z.boolean(),
  credentials: z.enum(["not-required", "not-configured", "configured", "invalid"]),
  upstreamChecked: z.boolean(),
  message: z.string(),
  signedInAt: z.string().nullable().optional(),         // when the stored session was created by `login`, if known
  lastSuccessfulRefreshAt: z.string().nullable().optional()
}).strict();

// ---- Spending breakdown (live only) ----
export const spendingInput = z.object({
  startDate: dateSchema,
  endDate: dateSchema,
  groupBy: z.enum(["category", "merchant", "group", "account"]).default("category"),
  kind: z.enum(["expense", "income"]).default("expense").describe("expense = money out by expense category (refunds net out); income = money in by income category. Transfers are never counted."),
  includePending: z.boolean().default(true),
  compareToPrevious: z.boolean().default(true).describe("Also total the same-length period just before startDate."),
  limit: z.number().int().min(1).max(200).default(30)
}).strict().refine((v) => v.endDate >= v.startDate, { message: "endDate must be on or after startDate.", path: ["endDate"] })
  .refine((v) => Date.parse(v.endDate) - Date.parse(v.startDate) <= 366 * 86_400_000, { message: "Request at most 367 inclusive calendar days.", path: ["endDate"] });
export const spendingOutput = z.object({
  meta: metaSchema,
  period: z.object({ startDate: dateSchema, endDate: dateSchema }).strict(),
  previousPeriod: z.object({ startDate: dateSchema, endDate: dateSchema }).strict().nullable(),
  groupBy: z.string(),
  kind: z.string(),
  text: z.string(),
  total: moneySchema,
  previousTotal: moneySchema.nullable(),
  transactionCount: z.number().int(),
  rows: z.array(z.object({
    key: z.string().nullable(),            // category / group / account id; null for uncategorized; merchant rows use the name
    name: z.string(),
    amount: moneySchema,                    // positive = money out for expense, money in for income
    count: z.number().int(),
    sharePercent: z.number().nullable(),
    previousAmount: moneySchema.nullable(),
    changePercent: z.number().nullable(),
    text: z.string()
  }).strict()),
  otherRows: z.number().int()               // rows beyond `limit`, folded out
}).strict();

// ---- Retroactive recategorization (writes) ----
export const recategorizeMatchingInput = z.object({
  matchField: z.enum(["vendor", "description"]).describe("vendor = merchant name; description = the bank's original text. Same meaning as in create_category_rule."),
  operator: z.enum(["equal", "contains"]).describe("Case-insensitive."),
  value: z.string().min(2).max(300),
  categoryId: id.describe("Category to set, from list_categories."),
  startDate: dateSchema.optional().describe("Default: 365 days before endDate."),
  endDate: dateSchema.optional().describe("Default: today."),
  accountId: id.optional(),
  onlyFromCategoryId: id.optional().describe("Only change transactions currently in this category."),
  includeManuallyEdited: z.boolean().default(false).describe("Also change transactions someone already edited by hand."),
  includeTransfers: z.boolean().default(false).describe("Also change transactions currently categorized as transfers (skipped by default so moving money between accounts never turns into income or spending)."),
  markReviewed: z.boolean().default(true),
  apply: z.boolean().default(false).describe("false (default) = preview only. true = make the changes (journaled; revert with revert_changes)."),
  note: z.string().max(200).optional()
}).strict();
export const recategorizeMatchingOutput = z.object({
  meta: metaSchema,
  applied: z.boolean(),
  batchId: z.string().nullable(),
  text: z.string(),
  matched: z.number().int(),
  toChange: z.number().int(),
  alreadyInCategory: z.number().int(),
  skippedManuallyEdited: z.number().int(),
  skippedTransfers: z.number().int(),
  changed: z.number().int(),
  failed: z.number().int(),
  transactions: z.array(z.object({
    transactionId: id,
    date: dateSchema,
    description: z.string().max(300),
    merchant: z.string().max(300).nullable(),
    amount: moneySchema,
    fromCategory: z.string().max(100).nullable(),
    outcome: z.enum(["will_change", "changed", "failed", "already_in_category", "skipped_manually_edited", "skipped_transfer"]),
    error: z.string().nullable()
  }).strict())
}).strict();

// ---- Categorization tools (live only) ----
const optionalRange = {
  startDate: dateSchema.optional(),
  endDate: dateSchema.optional()
};
export const reviewInput = z.object({
  ...optionalRange,
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(50)
}).strict();
export const merchantHistoryInput = z.object({
  startDate: dateSchema,
  endDate: dateSchema,
  minCount: z.number().int().min(1).max(1000).default(1),
  includeTransfers: z.boolean().default(false),
  limit: z.number().int().min(1).max(500).default(200)
}).strict().refine((v) => v.endDate >= v.startDate, { message: "endDate must be on or after startDate.", path: ["endDate"] })
  .refine((v) => Date.parse(v.endDate) - Date.parse(v.startDate) <= 366 * 86_400_000, { message: "Request at most 367 inclusive calendar days.", path: ["endDate"] });

export const reviewOutput = z.object({
  meta: metaSchema,
  transactions: z.array(transactionSchema),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  nextPage: z.number().int().positive().nullable(),
  totalRecords: z.number().int().nonnegative().nullable()
}).strict();
export const merchantHistoryOutput = z.object({
  meta: metaSchema,
  transactionsScanned: z.number().int().nonnegative(),
  merchants: z.array(z.object({
    merchant: z.string().max(300),
    matchField: z.enum(["vendor", "description"]),
    count: z.number().int(),
    total: moneySchema,
    lastDate: dateSchema,
    pendingReview: z.number().int(),
    categories: z.array(z.object({ categoryId: id.nullable(), categoryName: z.string().max(100).nullable(), count: z.number().int() }).strict()),
    sampleDescriptions: z.array(z.string().max(300)).max(3)
  }).strict())
}).strict();
export const rulesOutput = z.object({
  meta: metaSchema,
  rules: z.array(z.object({
    id,
    conditions: z.array(z.object({ field: z.string(), operator: z.string(), value: z.string().max(300) }).strict()),
    actions: z.array(z.object({ field: z.string(), value: z.string().max(300), valueName: z.string().max(100).nullable() }).strict()),
    summary: z.string().max(500).nullable(),
    matchCount: z.number().int().nullable()
  }).strict())
}).strict();

export const updateTransactionsInput = z.object({
  updates: z.array(z.object({
    transactionId: id,
    categoryId: id.optional().describe("New category id from list_categories."),
    subcategory: z.string().min(1).max(100).optional().describe("Subcategory to set with categoryId (e.g. to restore previousSubcategory). Omitted clears it."),
    markReviewed: z.boolean().optional().describe("true marks reviewed; false puts it back in the review queue."),
    notes: z.string().max(1000).optional()
  }).strict()).min(1).max(100),
  note: z.string().max(200).optional().describe("Short label saved in the local change journal, e.g. 'groceries merchants batch 1'."),
}).strict();
export const updateTransactionsOutput = z.object({
  meta: metaSchema,
  batchId: z.string(),
  results: z.array(z.object({
    transactionId: id,
    ok: z.boolean(),
    error: z.string().nullable(),
    previousCategoryId: id.nullable(),
    previousSubcategory: z.string().max(100).nullable(),
    previousReviewStatus: z.string().max(20).nullable(),
    newCategoryId: id.nullable(),
    newReviewStatus: z.string().max(20).nullable()
  }).strict())
}).strict();
export const createRuleInput = z.object({
  matchField: z.enum(["vendor", "description"]).describe("vendor = merchant name; description = bank text."),
  operator: z.enum(["equal", "contains"]),
  value: z.string().min(2).max(300),
  accountId: id.optional().describe("Only apply to this account."),
  categoryId: id,
  markReviewed: z.boolean().default(true),
  renameMerchant: z.string().min(1).max(200).optional(),
  note: z.string().max(200).optional().describe("Short label saved in the local change journal, e.g. 'groceries merchants batch 1'."),
}).strict();
export const createRuleOutput = z.object({
  meta: metaSchema,
  batchId: z.string(),
  ruleId: id.nullable(),
  matchCount: z.number().int().nullable(),
  summary: z.string().max(500).nullable()
}).strict();

export const deleteRuleInput = z.object({ ruleId: id,
  note: z.string().max(200).optional().describe("Short label saved in the local change journal, e.g. 'groceries merchants batch 1'."),
}).strict();
export const deleteRuleOutput = z.object({ meta: metaSchema, batchId: z.string(), deleted: z.boolean() }).strict();

const snapshotSchema = z.object({ categoryId: z.string().nullable(), subcategory: z.string().nullable(), reviewStatus: z.string().nullable() }).strict();
export const changeHistoryInput = z.object({
  batchId: z.string().max(64).optional().describe("Show every change in this batch."),
  limit: z.number().int().min(1).max(500).default(20)
}).strict();
export const changeHistoryOutput = z.object({
  meta: metaSchema,
  journalFile: z.string(),
  batches: z.array(z.object({
    batchId: z.string(), at: z.string(), note: z.string().nullable(), kind: z.string(),
    revertOf: z.string().nullable(), revertedBy: z.string().nullable(),
    applied: z.number().int(), failed: z.number().int(), interrupted: z.number().int()
  }).strict()),
  entries: z.array(z.object({
    kind: z.string(), state: z.string(), error: z.string().nullable(), target: z.string().nullable(),
    label: z.string().nullable(), before: snapshotSchema.nullable(), after: snapshotSchema.nullable()
  }).strict()).nullable()
}).strict();
export const revertInput = z.object({
  batchId: z.string().max(64),
  force: z.boolean().default(false).describe("Also revert transactions that were changed again after this batch.")
}).strict();
export const revertOutput = z.object({
  meta: metaSchema,
  revertBatchId: z.string(),
  results: z.array(z.object({ kind: z.string(), target: z.string(), outcome: z.enum(["reverted", "skipped", "failed"]), reason: z.string().nullable() }).strict())
}).strict();

export const createCategoryInput = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(["expense", "income"]).default("expense"),
  groupName: z.string().max(100).optional().describe("Category group to put it in, by name (see get_budget_summary groups). Default: the first group of that kind."),
  icon: z.string().regex(/^[A-Za-z]{2,40}$/).optional().describe("Phosphor icon name as Origin uses, e.g. Fish, House, ForkKnife, Plant. Default TagSimple."),
  colorKey: z.string().regex(/^[a-z]+(-[a-z]+)?$/).optional().describe("Origin color key, e.g. cyan, lime, rust, indigo, pink, orange-light. Default indigo."),
  note: z.string().max(200).optional()
}).strict();
export const createCategoryOutput = z.object({
  meta: metaSchema,
  batchId: z.string().nullable(),
  created: z.boolean(),
  categoryId: id,
  name: z.string(),
  kind: z.enum(["expense", "income"]),
  groupName: z.string().nullable(),
  text: z.string()
}).strict();

export type ReviewQuery = z.infer<typeof reviewInput>;
export type MerchantHistoryQuery = z.infer<typeof merchantHistoryInput>;
export type UpdateTransactionsInput = z.infer<typeof updateTransactionsInput>;
export type CreateRuleInput = z.infer<typeof createRuleInput>;

export type TransactionQuery = z.infer<typeof transactionInput>;
export type BudgetQuery = z.infer<typeof budgetInput>;
export type AccountsResult = z.infer<typeof accountsOutput>;
export type CategoriesResult = z.infer<typeof categoriesOutput>;
export type TransactionsResult = z.infer<typeof transactionsOutput>;
export type BudgetResult = z.infer<typeof budgetOutput>;
export type ConnectionStatus = z.infer<typeof statusOutput>;

export interface FinanceAdapter {
  readonly mode: "demo" | "live";
  listAccounts(): Promise<AccountsResult>;
  listTransactions(query: TransactionQuery): Promise<TransactionsResult>;
  listCategories(): Promise<CategoriesResult>;
  getBudgetSummary(query: BudgetQuery): Promise<BudgetResult>;
  getConnectionStatus(): Promise<ConnectionStatus>;
  // Live-only capabilities. The server registers these tools only when present.
  listTransactionsToReview?(query: ReviewQuery): Promise<z.infer<typeof reviewOutput>>;
  getMerchantHistory?(query: MerchantHistoryQuery): Promise<z.infer<typeof merchantHistoryOutput>>;
  listRules?(): Promise<z.infer<typeof rulesOutput>>;
  readonly writesEnabled?: boolean;
  updateTransactions?(input: UpdateTransactionsInput): Promise<z.infer<typeof updateTransactionsOutput>>;
  createRule?(input: CreateRuleInput): Promise<z.infer<typeof createRuleOutput>>;
  deleteRule?(input: z.infer<typeof deleteRuleInput>): Promise<z.infer<typeof deleteRuleOutput>>;
  listChangeHistory?(input: z.infer<typeof changeHistoryInput>): Promise<z.infer<typeof changeHistoryOutput>>;
  revertChanges?(input: z.infer<typeof revertInput>): Promise<z.infer<typeof revertOutput>>;
  getSpendingBreakdown?(input: z.infer<typeof spendingInput>): Promise<z.infer<typeof spendingOutput>>;
  recategorizeMatching?(input: z.infer<typeof recategorizeMatchingInput>): Promise<z.infer<typeof recategorizeMatchingOutput>>;
  createCategory?(input: z.infer<typeof createCategoryInput>): Promise<z.infer<typeof createCategoryOutput>>;
}
