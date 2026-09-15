import test from 'node:test';
import assert from 'node:assert/strict';
import { transactionInput, moneySchema } from '../dist/contracts.js';
import { DemoAdapter } from '../dist/adapters/demo.js';

const january = { startDate: '2026-01-01', endDate: '2026-01-31' };

test('rejects impossible dates, reversed ranges, long ranges, unknown keys and unbounded pages', () => {
  for (const input of [
    { ...january, startDate: '2026-02-30' },
    { ...january, startDate: '2026-02-01' },
    { ...january, endDate: '2030-01-01' },
    { ...january, url: 'https://example.invalid' },
    { ...january, pageSize: 101 },
    { ...january, page: 0 }
  ]) assert.equal(transactionInput.safeParse(input).success, false);
  assert.equal(transactionInput.safeParse({ startDate: '2024-02-29', endDate: '2024-03-01' }).success, true);
});

test('preserves integer money beyond Number safe precision', () => {
  const value = { minorUnits: '9007199254740993123', currency: 'USD', fractionDigits: 2 };
  assert.deepEqual(moneySchema.parse(value), value);
  assert.equal(moneySchema.safeParse({ ...value, minorUnits: '1.25' }).success, false);
});

test('paged demo reads contain all matching records once and default to posted', async () => {
  const adapter = new DemoAdapter();
  const seen = [];
  let page = 1;
  do {
    const result = await adapter.listTransactions(transactionInput.parse({ ...january, page, pageSize: 2 }));
    assert.equal(result.meta.source, 'synthetic-demo');
    assert.equal(result.meta.upstreamAsOf, null);
    assert.equal(result.totalRecords, 5);
    assert.ok(result.transactions.every((row) => row.status === 'posted'));
    seen.push(...result.transactions.map((row) => row.id));
    page = result.nextPage;
  } while (page);
  assert.equal(seen.length, 5);
  assert.equal(new Set(seen).size, 5);
});

test('inclusive filters retain only the requested account, category and status', async () => {
  const result = await new DemoAdapter().listTransactions(transactionInput.parse({
    startDate: '2026-01-08', endDate: '2026-01-08', accountId: 'demo-card',
    categoryId: 'demo-dining', status: 'pending'
  }));
  assert.equal(result.transactions.length, 1);
  assert.equal(result.transactions[0].amount.minorUnits, '-750');
  assert.equal(result.nextPage, null);
});

test('budget demo excludes pending purchases and transfers and does not invent missing months', async () => {
  const adapter = new DemoAdapter();
  const result = await adapter.getBudgetSummary({ month: '2026-01' });
  assert.equal(result.categories.reduce((sum, category) => sum + BigInt(category.spent.minorUnits), 0n), 7600n);
  const missing = await adapter.getBudgetSummary({ month: '2026-02' });
  assert.deepEqual(missing.categories, []);
  assert.ok(missing.meta.warnings.some((warning) => warning.includes('No demo budget')));
});
