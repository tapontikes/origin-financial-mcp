import test from 'node:test';
import assert from 'node:assert/strict';
import { OriginReadTransport } from '../dist/origin/transport.js';
import { publicError } from '../dist/errors.js';

const credential = 'synthetic-test-value';
const provider = { getIdToken: async () => credential };

test('only reviewed operations reach the fixed host using GET and raw ID-token authorization', async () => {
  for (const [operation, path] of Object.entries({ transactions: 'transactions', accounts: 'accounts-information', categories: 'subcategories' })) {
    const transport = new OriginReadTransport(provider, async (url, options) => {
      assert.equal(url.href, `https://api.useorigin.com/spending-member-bff/${path}`);
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, credential);
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.body, undefined);
      return Response.json({ synthetic: true });
    });
    assert.deepEqual(await transport.read(operation), { synthetic: true });
  }
});

test('unknown operations, prototype keys and arbitrary parameters fail before credentials or network', async () => {
  let accessed = false;
  const transport = new OriginReadTransport({ getIdToken: async () => { accessed = true; return credential; } }, async () => {
    accessed = true;
    return Response.json({});
  });
  for (const operation of ['delete', '../../payment', 'https://example.invalid', '__proto__', 'constructor']) {
    await assert.rejects(transport.read(operation), { code: 'REQUEST_NOT_ALLOWED' });
  }
  await assert.rejects(transport.read('transactions', { page_size: 100000 }), { code: 'REQUEST_NOT_ALLOWED' });
  assert.equal(accessed, false);
});

test('authentication, rate-limit and server errors never expose upstream response bodies', async () => {
  for (const [status, code] of [[401, 'REAUTH_REQUIRED'], [403, 'REAUTH_REQUIRED'], [429, 'RATE_LIMITED'], [500, 'UPSTREAM_ERROR'], [302, 'UPSTREAM_ERROR']]) {
    const transport = new OriginReadTransport(provider, async () => new Response(credential, { status }));
    try { await transport.read('transactions'); assert.fail('must fail'); }
    catch (error) {
      assert.equal(error.code, code);
      assert.equal(JSON.stringify(publicError(error)).includes(credential), false);
    }
  }
});

test('invalid JSON, HTML login pages, and oversized streamed bodies fail closed', async () => {
  for (const [response, code] of [
    [new Response('not JSON', { headers: { 'content-type': 'application/json' } }), 'INVALID_RESPONSE'],
    [new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }), 'INVALID_RESPONSE'],
    [new Response('x'.repeat(1_048_577), { headers: { 'content-type': 'application/json' } }), 'RESPONSE_TOO_LARGE']
  ]) {
    const transport = new OriginReadTransport(provider, async () => response);
    await assert.rejects(transport.read('transactions'), { code });
  }
});

test('credential and network exception text cannot escape the transport', async () => {
  for (const transport of [
    new OriginReadTransport({ getIdToken: async () => { throw new Error(credential); } }),
    new OriginReadTransport(provider, async () => { throw new Error(credential); })
  ]) {
    await assert.rejects(transport.read('transactions'), (error) => {
      assert.equal(error.code, 'UPSTREAM_ERROR');
      assert.equal(error.message.includes(credential), false);
      return true;
    });
  }
});
