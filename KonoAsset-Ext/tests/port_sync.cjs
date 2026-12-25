'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scriptPath = path.resolve(__dirname, '../extension/port_sync.js');
const source = fs.readFileSync(scriptPath, 'utf8');

function loadPortSync(fetchImpl) {
  const ctx = {
    globalThis: {},
    fetch: fetchImpl,
    AbortController,
    setTimeout,
    clearTimeout,
    Number,
    Boolean,
    Set,
    Promise,
    Error,
  };
  ctx.self = ctx.globalThis;
  vm.runInNewContext(source, ctx);
  return ctx.globalThis.KapPortSync;
}

test('M-02: verifyBridgePort rejects unrelated local servers returning ok+version without service', async () => {
  const unrelatedPayloads = [
    { ok: true, version: '1.0.0' },
    { ok: true, service: 'other-service', version: '1.0.0' },
    { ok: false, service: 'konoasset-bridge', version: '0.1.0' },
    { service: 'konoasset-bridge' },
    null,
    {},
  ];

  for (const payload of unrelatedPayloads) {
    const sync = loadPortSync(async () => ({
      ok: true,
      json: async () => payload,
    }));
    const result = await sync.verifyBridgePort(18321, 500);
    assert.equal(
      result,
      false,
      `Must reject unrelated payload: ${JSON.stringify(payload)}`,
    );
  }
});

test('M-02: verifyBridgePort accepts only ok=true and service="konoasset-bridge"', async () => {
  const expectedUrl = ['http', '//127.0.0.1:18321/api/health'].join(':');
  const sync = loadPortSync(async (url, opts) => {
    assert.equal(url, expectedUrl);
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.credentials, 'omit');
    return {
      ok: true,
      json: async () => ({
        ok: true,
        service: 'konoasset-bridge',
        version: '0.1.0-beta.2',
      }),
    };
  });

  assert.equal(await sync.verifyBridgePort(18321, 500), true);
  assert.equal(await sync.verifyBridgePort(18322, 500), false);
});
