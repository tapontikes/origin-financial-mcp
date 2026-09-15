import { z } from "zod";

const id = z.string().min(1).max(128);
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Use a valid calendar date in YYYY-MM-DD format.");

export const moneySchema = z.object({
  minorUnits: z.string().regex(/^-?(0|[1-9]\d*)$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  fractionDigits: z.number().int().min(0).max(4)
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
  kind: z.enum(["income", "expense", "transfer", "unknown"])
}).strict();

export const categorySchema = z.object({ id, name: z.string().max(100) }).strict();
export const emptyInput = z.object({}).strict();
export const transactionInput = z.object({
  startDate: dateSchema,
  endDate: dateSchema,
  accountId: id.optional(),
  categoryId: id.optional(),
  status: z.enum(["posted", "pending", "all"]).default("posted"),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(50)
}).strict().refine((value) => value.endDate >= value.startDate, {
  message: "endDate must be on or after startDate.", path: ["endDate"]
}).refine((value) => Date.parse(value.endDate) - Date.parse(value.startDate) <= 366 * 86_400_000, {
  message: "Request at most 367 inclusive calendar days.", path: ["endDate"]
});

export const budgetInput = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)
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
export const budgetOutput = z.object({
  meta: metaSchema,
  month: z.string(),
  categories: z.array(z.object({
    categoryId: id,
    planned: moneySchema,
    spent: moneySchema
  }).strict())
}).strict();
export const statusOutput = z.object({
  mode: z.enum(["demo", "live"]),
  liveReady: z.boolean(),
  credentials: z.enum(["not-required", "not-configured"]),
  upstreamChecked: z.boolean(),
  message: z.string()
}).strict();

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
}
