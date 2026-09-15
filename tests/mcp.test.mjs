import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../dist/server.js';
import { DemoAdapter } from '../dist/adapters/demo.js';

async function stdioClient(t, args) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../dist/cli.js', import.meta.url)), ...args],
    stderr: 'pipe'
  });
  const client = new Client({ name: 'synthetic-test-client', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(transport);
  return client;
}

test('real stdio process initializes, exposes exactly five read tools and serves their schemas', async (t) => {
  const client = await stdioClient(t, ['--demo']);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'get_budget_summary', 'get_connection_status', 'list_accounts', 'list_categories', 'list_transactions'
  ]);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.ok(tool.outputSchema);
    const args = tool.name === 'list_transactions' ? { startDate: '2026-01-01', endDate: '2026-01-31' }
      : tool.name === 'get_budget_summary' ? { month: '2026-01' } : {};
    const result = await client.callTool({ name: tool.name, arguments: args });
    assert.notEqual(result.isError, true);
    if (tool.name !== 'get_connection_status') assert.equal(result.structuredContent.meta.source, 'synthetic-demo');
    else assert.equal(result.structuredContent.upstreamChecked, false);
  }
  const invalid = await client.callTool({ name: 'list_transactions', arguments: { startDate: '2026-02-30', endDate: '2026-03-01' } });
  assert.equal(invalid.isError, true);
});

test('default process does not silently use demo data or claim a live connection', async (t) => {
  const client = await stdioClient(t, []);
  const status = await client.callTool({ name: 'get_connection_status', arguments: {} });
  assert.equal(status.structuredContent.mode, 'live');
  assert.equal(status.structuredContent.liveReady, false);
  assert.equal(status.structuredContent.upstreamChecked, false);
  const result = await client.callTool({ name: 'list_accounts', arguments: {} });
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).code, 'LIVE_NOT_READY');
  assert.equal(result.structuredContent, undefined);
});

test('unexpected upstream fields and exception messages never appear in MCP output', async (t) => {
  const secret = 'synthetic-sensitive-marker';
  const adapter = new DemoAdapter();
  const normal = await adapter.listAccounts();
  adapter.listAccounts = async () => ({ ...normal, sessionToken: secret });
  adapter.listCategories = async () => { throw new Error(secret); };
  const server = createServer(adapter);
  const client = new Client({ name: 'privacy-test', version: '1.0.0' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  for (const name of ['list_accounts', 'list_categories']) {
    const result = await client.callTool({ name, arguments: {} });
    assert.equal(result.isError, true);
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.equal(JSON.parse(result.content[0].text).code, 'INTERNAL_ERROR');
  }
});
