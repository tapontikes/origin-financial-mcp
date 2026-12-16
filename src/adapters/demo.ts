import type { FinanceAdapter, TransactionQuery, BudgetQuery } from "../contracts.js";

// Handwritten synthetic examples. These are not captured or anonymized account data.
const usd = (minorUnits: string) => ({ minorUnits, currency: "USD", fractionDigits: 2 });
const categories = [
  { id: "demo-groceries", name: "Groceries" },
  { id: "demo-dining", name: "Dining" },
  { id: "demo-income", name: "Income" }
];
const transactions = [
  { id: "demo-t6", accountId: "demo-card", date: "2026-01-08", description: "Demo cafe", amount: usd("-750"), categoryId: "demo-dining", status: "pending", kind: "expense" },
  { id: "demo-t5", accountId: "demo-cash", date: "2026-01-07", description: "Demo card payment", amount: usd("-10000"), categoryId: null, status: "posted", kind: "transfer" },
  { id: "demo-t4", accountId: "demo-card", date: "2026-01-07", description: "Demo payment received", amount: usd("10000"), categoryId: null, status: "posted", kind: "transfer" },
  { id: "demo-t3", accountId: "demo-card", date: "2026-01-06", description: "Demo restaurant", amount: usd("-2400"), categoryId: "demo-dining", status: "posted", kind: "expense" },
  { id: "demo-t2", accountId: "demo-cash", date: "2026-01-05", description: "Demo market", amount: usd("-5200"), categoryId: "demo-groceries", status: "posted", kind: "expense" },
  { id: "demo-t1", accountId: "demo-cash", date: "2026-01-02", description: "Demo income", amount: usd("200000"), categoryId: "demo-income", status: "posted", kind: "income" }
] as const;

const meta = () => ({
  source: "synthetic-demo" as const,
  fetchedAt: new Date().toISOString(),
  upstreamAsOf: null,
  warnings: ["Synthetic January 2026 examples. This is not your Origin account."]
});

export class DemoAdapter implements FinanceAdapter {
  readonly mode = "demo" as const;
  async listAccounts() {
    return { meta: meta(), accounts: [
      { id: "demo-cash", name: "Demo checking", kind: "cash" as const, balance: usd("284800"), balanceAsOf: "2026-01-08" },
      { id: "demo-card", name: "Demo credit card", kind: "credit" as const, balance: usd("-22400"), balanceAsOf: "2026-01-08" }
    ] };
  }
  async listTransactions(query: TransactionQuery) {
    const matching = transactions.filter((row) =>
      row.date >= query.startDate && row.date <= query.endDate &&
      (!query.accountId || row.accountId === query.accountId) &&
      (!query.categoryId || row.categoryId === query.categoryId) &&
      (query.status === "all" || row.status === query.status)
    );
    const start = (query.page - 1) * query.pageSize;
    return {
      meta: meta(), transactions: structuredClone(matching.slice(start, start + query.pageSize)),
      page: query.page, pageSize: query.pageSize,
      nextPage: start + query.pageSize < matching.length ? query.page + 1 : null,
      totalRecords: matching.length
    };
  }
  async listCategories() { return { meta: meta(), categories: structuredClone(categories) }; }
  async getBudgetSummary(query: BudgetQuery) {
    const month = query.month ?? "2026-01";
    const knownMonth = month === "2026-01";
    const zero = usd("0");
    return {
      meta: { ...meta(), warnings: [...meta().warnings, ...(knownMonth ? [] : ["No demo budget exists for this month."])] },
      month,
      summary: knownMonth ? {
        text: "2026-01: spent $76.00 of a $550.00 monthly budget ($76.00 in budgeted categories, $0.00 elsewhere), $474.00 left. Last month: $0.00.",
        monthlyBudget: usd("55000"), assignedToCategories: usd("55000"), unassigned: zero,
        spentInBudgetedCategories: usd("7600"), spentInUnbudgetedCategories: zero, totalSpent: usd("7600"),
        remaining: usd("47400"), previousMonthTotalSpent: zero, monthlyIncome: zero, plannedSavingsPercent: null
      } : {
        text: `${month}: no demo budget.`, monthlyBudget: zero, assignedToCategories: zero, unassigned: zero,
        spentInBudgetedCategories: zero, spentInUnbudgetedCategories: zero, totalSpent: zero, remaining: zero,
        previousMonthTotalSpent: zero, monthlyIncome: zero, plannedSavingsPercent: null
      },
      categories: knownMonth ? [
        { categoryId: "demo-dining", categoryName: "Dining", groupName: "Food", planned: usd("15000"), spent: usd("2400"),
          remaining: usd("12600"), percentUsed: 16, overBudget: false, previousMonthSpent: zero, text: "Dining: $24.00 of $150.00 (16%), $126.00 left" },
        { categoryId: "demo-groceries", categoryName: "Groceries", groupName: "Food", planned: usd("40000"), spent: usd("5200"),
          remaining: usd("34800"), percentUsed: 13, overBudget: false, previousMonthSpent: zero, text: "Groceries: $52.00 of $400.00 (13%), $348.00 left" }
      ] : [],
      groups: knownMonth ? [{ groupId: "demo-food", groupName: "Food", spent: usd("7600"), previousMonthSpent: zero }] : []
    };
  }
  async getConnectionStatus() {
    return { mode: this.mode, liveReady: false, credentials: "not-required" as const,
      upstreamChecked: false, message: "Synthetic demo only. No Origin connection or credentials are used." };
  }
}
