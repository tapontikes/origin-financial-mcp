import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { randomBytes } from "node:crypto";
import { sessionPath } from "./session.js";

/**
 * Append-only local log of every change made to Origin. Each change is written as
 * "pending" (with the values before) before the request is sent, then "applied" or
 * "failed". If a session disconnects mid-batch, the log still says what may have changed
 * and how to undo it.
 */
export interface TxSnapshot { categoryId: string | null; subcategory: string | null; reviewStatus: string | null }
export interface RuleSpec { conditions: { field: string; operator: string; value: string }[]; operations: { type: string; field: string; value: string }[] }

export type JournalEntry = {
  v: 1; at: string; batchId: string; seq: number;
  state: "pending" | "applied" | "failed";
  note?: string | null; revertOf?: string | null; error?: string | null;
} & (
  | { kind: "transaction"; transactionId: string; label: string | null; before: TxSnapshot | null; after: TxSnapshot | null; request: Record<string, unknown> }
  | { kind: "create_rule"; ruleId: string | null; rule: RuleSpec }
  | { kind: "delete_rule"; ruleId: string; rule: RuleSpec | null }
  | { kind: "create_category"; categoryId: string | null; category: CategorySpec }
);
export interface CategorySpec { title: string; colorKey: string; icon: string; primaryCategory: "expense" | "income"; categoryGroupId: string }

export function journalPath(): string {
  const override = process.env.ORIGIN_MCP_JOURNAL_FILE;
  if (override) {
    if (!isAbsolute(override)) throw new Error("ORIGIN_MCP_JOURNAL_FILE must be an absolute path.");
    return override;
  }
  return join(dirname(sessionPath()), "changes.jsonl");
}

export const newBatchId = () => `b-${new Date().toISOString().slice(0, 10)}-${randomBytes(4).toString("hex")}`;

export class Journal {
  private ready: Promise<void> | null = null;
  constructor(readonly path = journalPath()) {}

  async append(entry: JournalEntry): Promise<void> {
    this.ready ??= mkdir(dirname(this.path), { recursive: true, mode: 0o700 }).then(() => undefined);
    await this.ready;
    await appendFile(this.path, JSON.stringify(entry) + "\n", { mode: 0o600 });
  }

  async readAll(): Promise<JournalEntry[]> {
    let text: string;
    try { text = await readFile(this.path, "utf8"); } catch { return []; }
    const out: JournalEntry[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try { const e = JSON.parse(line) as JournalEntry; if (e?.v === 1 && e.batchId) out.push(e); } catch { /* skip torn line */ }
    }
    return out;
  }

  /** Latest state per change within each batch, in original order. */
  async changes(): Promise<Map<string, JournalEntry[]>> {
    const latest = new Map<string, JournalEntry>();
    for (const e of await this.readAll()) latest.set(`${e.batchId}#${e.seq}`, e);
    const batches = new Map<string, JournalEntry[]>();
    for (const e of latest.values()) {
      const list = batches.get(e.batchId) ?? [];
      list.push(e);
      batches.set(e.batchId, list);
    }
    for (const list of batches.values()) list.sort((a, b) => a.seq - b.seq);
    return batches;
  }
}
