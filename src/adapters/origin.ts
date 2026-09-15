import type { FinanceAdapter, AccountsResult, TransactionsResult, CategoriesResult, BudgetResult } from "../contracts.js";
import { ConnectorError } from "../errors.js";

/** Integration seam. Do not infer upstream response fields from demo fixtures. */
export class OriginAdapter implements FinanceAdapter {
  readonly mode = "live" as const;
  async listAccounts(): Promise<AccountsResult> { throw new ConnectorError("LIVE_NOT_READY"); }
  async listTransactions(): Promise<TransactionsResult> { throw new ConnectorError("LIVE_NOT_READY"); }
  async listCategories(): Promise<CategoriesResult> { throw new ConnectorError("LIVE_NOT_READY"); }
  async getBudgetSummary(): Promise<BudgetResult> { throw new ConnectorError("LIVE_NOT_READY"); }
  async getConnectionStatus() {
    return { mode: this.mode, liveReady: false, credentials: "not-configured" as const,
      upstreamChecked: false, message: "Live adapter is not implemented. No session or upstream connectivity has been tested." };
  }
}
