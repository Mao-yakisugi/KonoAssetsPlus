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

const HTTP_SCHEME = 'http';
const EXT_SCHEME = 'chrome-extension';
const healthUrl = (port) => `${HTTP_SCHEME}://127.0.0.1:${port}/api/health`;
const extFileUrl = (name) => `${EXT_SCHEME}://test-ext/${name}`;

function loadPortSyncWithChrome({ fetchImpl, storedPort = 18321, filePort = null }) {
  let currentStored = storedPort;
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
    chrome: {
      storage: {
        local: {
          get: async () => ({ bridge_port: currentStored }),
          set: async (obj) => {
            if (obj && typeof obj.bridge_port === 'number') {
              currentStored = obj.bridge_port;
            }
          },
        },
      },
      runtime: {
        getURL: (name) => extFileUrl(name),
      },
    },
  };
  ctx.self = ctx.globalThis;
  ctx.fetch = async (url, opts) => {
    if (url === extFileUrl('bridge_port.json')) {
      if (filePort === null) return { ok: false };
      return { ok: true, json: async () => ({ port: filePort }) };
    }
    return fetchImpl(url, opts);
  };
  vm.runInNewContext(source, ctx);
  return {
    sync: ctx.globalThis.KapPortSync,
    getStored: () => currentStored,
  };
}

test('F-06: auto resolveBridgePort checks only storedPort and bridge_port.json without fallback port scan', async () => {
  const probedUrls = [];
  const { sync } = loadPortSyncWithChrome({
    storedPort: 18321,
    filePort: 18325,
    fetchImpl: async (url) => {
      probedUrls.push(url);
      // 18323 is healthy, but auto-sync must NOT scan fallback ports
      if (url.includes(':18323/')) {
        return {
          ok: true,
          json: async () => ({ ok: true, service: 'konoasset-bridge' }),
        };
      }
      return { ok: false };
    },
  });

  const res = await sync.resolveBridgePort();
  assert.deepEqual({ ...res }, { port: 18321, healthy: false, switched: false, source: 'none' });
  assert.deepEqual(probedUrls, [healthUrl(18321), healthUrl(18325)]);
});

test('F-06: auto resolveBridgePort switches to healthy bridge_port.json port', async () => {
  const probedUrls = [];
  const { sync, getStored } = loadPortSyncWithChrome({
    storedPort: 18321,
    filePort: 18325,
    fetchImpl: async (url) => {
      probedUrls.push(url);
      if (url.includes(':18325/')) {
        return {
          ok: true,
          json: async () => ({ ok: true, service: 'konoasset-bridge' }),
        };
      }
      return { ok: false };
    },
  });

  const res = await sync.resolveBridgePort({ force: false });
  assert.deepEqual({ ...res }, { port: 18325, healthy: true, switched: true, source: 'file' });
  assert.equal(getStored(), 18325);
  assert.deepEqual(probedUrls, [healthUrl(18321), healthUrl(18325)]);
});

test('F-06: explicit resolveBridgePort({ force: true }) probes fallback range 18320-18332', async () => {
  const probedUrls = [];
  const { sync, getStored } = loadPortSyncWithChrome({
    storedPort: 18321,
    filePort: null,
    fetchImpl: async (url) => {
      probedUrls.push(url);
      if (url.includes(':18323/')) {
        return {
          ok: true,
          json: async () => ({ ok: true, service: 'konoasset-bridge' }),
        };
      }
      return { ok: false };
    },
  });

  const res = await sync.resolveBridgePort({ force: true });
  assert.deepEqual({ ...res }, { port: 18323, healthy: true, switched: true, source: 'probe' });
  assert.equal(getStored(), 18323);
  assert.equal(probedUrls.some((u) => u.includes(':18323/')), true);
});

test('F-03: 強制ポート探索を拡張の popup と dashboard に限定する', async () => {
  const root = 'chrome-extension://test-id/';
  const popup = root + 'popup.html';
  const dashboard = root + 'dashboard.html';
  const external = 'https://example.invalid/';
  let listener;
  const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), {
    importScripts() {},
    chrome: {
      runtime: {
        id: 'test-id', getURL: path => root + path,
        onMessage: { addListener(fn) { listener = fn; } },
      },
      storage: { local: { get: async () => { throw new Error('offline'); } } },
    },
    KapPortSync: {
      async resolveBridgePort({ force }) { calls.push(force); return { force }; },
    },
  });
  const send = (sender, force, reply) =>
    listener({ type: 'SYNC_BRIDGE_PORT', force }, { id: 'test-id', ...sender }, reply);
  for (const sender of [
    {}, { url: external, tab: { url: external } }, { url: popup, tab: { url: external } },
    { url: popup, frameId: 1 }, { url: root + 'other.html' }, { url: popup + '.fake' },
    { url: popup, id: 'other' }, { url: 'chrome-extension://other/popup.html' },
  ]) {
    assert.equal(send(sender, true, assert.fail), undefined);
  }
  assert.equal(send({ url: external }, 'true', assert.fail), undefined);
  assert.deepEqual(calls, []);
  for (const [sender, force] of [
    [{ url: external, tab: { url: external } }, false],
    [{ url: popup }, true],
    [{ url: dashboard, frameId: 0, tab: { url: dashboard } }, true],
  ]) {
    const result = await new Promise(resolve => assert.equal(send(sender, force, resolve), true));
    assert.equal(result.force, force);
  }
  assert.deepEqual(calls, [false, true, true]);
});
