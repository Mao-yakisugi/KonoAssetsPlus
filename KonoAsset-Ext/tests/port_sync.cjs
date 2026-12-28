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

test('F-01: verifyBridgePort と background.js は api_token 設定時に HMAC チャレンジ認証を通過しない偽サーバーへトークンを送出しない', async () => {
  const { webcrypto } = require('node:crypto');
  const crypto = require('node:crypto');
  const apiToken = 'secret-bridge-token-xyz';
  const expectedProof = (token, nonce, port) =>
    crypto
      .createHmac('sha256', token)
      .update(`konoasset-bridge-health-v1:${nonce}:${port}`)
      .digest('hex');

  function makeSync(fetchImpl, { storedPort = 18321, storedToken = apiToken } = {}) {
    let currentPort = storedPort;
    const ctx = {
      globalThis: {},
      fetch: fetchImpl,
      AbortController,
      setTimeout,
      clearTimeout,
      Number,
      Boolean,
      Set,
      Map,
      Date,
      Array,
      Uint8Array,
      TextEncoder,
      Promise,
      Error,
      URL,
      encodeURIComponent,
      crypto: webcrypto,
      chrome: {
        storage: {
          local: {
            get: async (defaults) => ({
              ...defaults,
              bridge_port: currentPort,
              api_token: storedToken,
            }),
            set: async (obj) => {
              if (obj && typeof obj.bridge_port === 'number') currentPort = obj.bridge_port;
            },
          },
        },
        runtime: { getURL: (name) => `chrome-extension://test-ext/${name}` },
      },
    };
    ctx.self = ctx.globalThis;
    vm.runInNewContext(source, ctx);
    return ctx.globalThis.KapPortSync;
  }

  // 1) challengeProof を返さない／偽造するサーバーは拒否
  for (const spoof of [
    () => ({ ok: true, service: 'konoasset-bridge', version: '0.1.0' }),
    () => ({ ok: true, service: 'konoasset-bridge', challengeProof: '0'.repeat(64) }),
    // 別ポート (18325) 用の proof を 18321 にリレーしても拒否
    (nonce) => ({
      ok: true,
      service: 'konoasset-bridge',
      challengeProof: expectedProof(apiToken, nonce, 18325),
    }),
    // 別トークン用の proof も拒否
    (nonce) => ({
      ok: true,
      service: 'konoasset-bridge',
      challengeProof: expectedProof('wrong-token', nonce, 18321),
    }),
  ]) {
    const sync = makeSync(async (url) => {
      const parsed = new URL(url);
      const nonce = parsed.searchParams.get('challenge');
      assert.ok(nonce && nonce.length === 32, 'challenge nonce must be sent');
      return { ok: true, json: async () => spoof(nonce) };
    });
    assert.equal(await sync.verifyBridgePort(18321, 500), false);
  }

  // 2) 正しい HMAC proof を返す正規ブリッジのみ許可
  const validSync = makeSync(async (url) => {
    const parsed = new URL(url);
    const nonce = parsed.searchParams.get('challenge');
    return {
      ok: true,
      json: async () => ({
        ok: true,
        service: 'konoasset-bridge',
        challengeProof: expectedProof(apiToken, nonce, Number(parsed.port)),
      }),
    };
  });
  assert.equal(await validSync.verifyBridgePort(18321, 500), true);

  // 3) background.js は偽サーバーに対して X-KonoAsset-Token を一切送信しない
  const sentHeaders = [];
  let listener;
  const fakeSync = makeSync(async (url) => {
    if (url.startsWith('chrome-extension://')) return { ok: false };
    return { ok: true, json: async () => ({ ok: true, service: 'konoasset-bridge' }) };
  });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), {
    importScripts() {},
    URL,
    Date,
    Response,
    fetch: async (url, opts = {}) => {
      sentHeaders.push({ url, headers: opts.headers || {} });
      return { ok: true, status: 200, text: async () => '{}', json: async () => ({ ok: true }) };
    },
    chrome: {
      runtime: {
        id: 'test-id',
        getURL: (p) => 'chrome-extension://test-id/' + p,
        onMessage: { addListener(fn) { listener = fn; } },
      },
      storage: {
        local: {
          get: async (defaults) => ({ ...defaults, api_token: apiToken, bridge_port: 18321 }),
        },
        onChanged: { addListener() {} },
      },
    },
    KapPortSync: fakeSync,
  });
  const reply = await new Promise((resolve) =>
    listener({ type: 'kap-request', path: '/api/config' }, { id: 'test-id' }, resolve),
  );
  assert.equal(reply.status, 0);
  const leaked = sentHeaders.filter(
    (req) => req.headers && Object.keys(req.headers).some((k) => k.toLowerCase() === 'x-konoasset-token'),
  );
  assert.deepEqual(leaked, [], '偽サーバーへ X-KonoAsset-Token が送出されてはいけません');
});

test('F-06: ensureAuthenticatedPort と background.js は空トークン時でも service="konoasset-bridge" でない偽サーバーを拒否する', async () => {
  const unrelatedSync = loadPortSync(async () => ({
    ok: true,
    json: async () => ({ ok: true, service: 'unrelated-local-app' }),
  }));
  assert.equal(await unrelatedSync.ensureAuthenticatedPort(18321, '', 500), false);

  let healthCalls = 0;
  const legitimateSync = loadPortSync(async () => {
    healthCalls += 1;
    return {
      ok: true,
      json: async () => ({ ok: true, service: 'konoasset-bridge' }),
    };
  });
  assert.equal(await legitimateSync.ensureAuthenticatedPort(18321, '', 500), true);
  // キャッシュ有効期間中は再プローブを省略する
  assert.equal(await legitimateSync.ensureAuthenticatedPort(18321, '', 500), true);
  assert.equal(healthCalls, 1);

  // background.js はトークン未設定時でも偽サーバーへ /api/config 等を送出しない
  const sentUrls = [];
  let listener;
  const { sync: fakeSync } = loadPortSyncWithChrome({
    storedPort: 18321,
    filePort: null,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ ok: true, service: 'other-service' }),
    }),
  });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), {
    importScripts() {},
    URL,
    Date,
    Response,
    fetch: async (url) => {
      sentUrls.push(url);
      return { ok: true, status: 200, text: async () => '{}', json: async () => ({ ok: true }) };
    },
    chrome: {
      runtime: {
        id: 'test-id',
        getURL: (p) => 'chrome-extension://test-id/' + p,
        onMessage: { addListener(fn) { listener = fn; } },
      },
      storage: {
        local: {
          get: async (defaults) => ({ ...defaults, api_token: '', bridge_port: 18321 }),
        },
        onChanged: { addListener() {} },
      },
    },
    KapPortSync: fakeSync,
  });
  const reply = await new Promise((resolve) =>
    listener({ type: 'kap-request', path: '/api/config' }, { id: 'test-id' }, resolve),
  );
  assert.equal(reply.status, 0);
  assert.deepEqual(sentUrls, [], '偽サーバーへ API リクエストを送出してはいけません');
});

test('Auto-pair recovery: stale api_token on upgrade still resolves port (ignoreStoredToken) and re-pairs via background.js', async () => {
  const { webcrypto } = require('node:crypto');
  const crypto = require('node:crypto');
  const officialId = 'mkbmfgiodgebomknolkageifhimohlak';
  const oldToken = 'stale-token-from-previous-install';
  const newToken = 'fresh-token-from-upgraded-bridge';
  let currentToken = oldToken;
  let currentPort = 18321;
  let pairingOpen = true;
  const proofFor = (token, nonce, port) =>
    crypto
      .createHmac('sha256', token)
      .update(`konoasset-bridge-health-v1:${nonce}:${port}`)
      .digest('hex');

  const fetchImpl = async (url, opts = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/api/health') {
      const challenge = parsed.searchParams.get('challenge');
      const body = { ok: true, service: 'konoasset-bridge', version: '0.2.0' };
      if (challenge) body.challengeProof = proofFor(newToken, challenge, Number(parsed.port));
      return { ok: true, status: 200, json: async () => body };
    }
    if (parsed.pathname === '/api/extension/pairing/claim') {
      if (!pairingOpen) return { ok: false, status: 403, json: async () => ({ error: 'closed' }) };
      pairingOpen = false;
      return { ok: true, status: 200, json: async () => ({ ok: true, apiToken: newToken, port: 18321 }) };
    }
    if (parsed.pathname === '/api/extension/ping') {
      const tok = opts.headers?.['X-KonoAsset-Token'] || '';
      if (tok !== newToken) return { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const portSyncCtx = {
    globalThis: {},
    fetch: fetchImpl,
    crypto: webcrypto,
    TextEncoder,
    AbortController,
    setTimeout,
    clearTimeout,
    Number,
    Boolean,
    Set,
    Map,
    Date,
    Promise,
    Error,
    chrome: {
      storage: {
        local: {
          get: async (defaults) => ({ ...defaults, api_token: currentToken, bridge_port: currentPort }),
          set: async (obj) => {
            if (obj.bridge_port) currentPort = obj.bridge_port;
            if (typeof obj.api_token === 'string') currentToken = obj.api_token;
          },
        },
      },
      runtime: { getURL: (name) => `chrome-extension://${officialId}/${name}` },
    },
  };
  portSyncCtx.self = portSyncCtx.globalThis;
  vm.runInNewContext(source, portSyncCtx);
  const sync = portSyncCtx.globalThis.KapPortSync;

  // 古いトークンが残っていると通常の resolveBridgePort は HMAC 不一致で healthy: false を返す（F-01維持）
  const strictRes = await sync.resolveBridgePort({ force: false });
  assert.equal(strictRes.healthy, false);

  // ignoreStoredToken: true なら正規 konoasset-bridge ポートを正しく検出できる
  const pairRes = await sync.resolveBridgePort({ force: false, ignoreStoredToken: true });
  assert.equal(pairRes.healthy, true);
  assert.equal(pairRes.port, 18321);

  // background.js 経由の AUTO_PAIR_EXTENSION が新トークンを自動取得して上書き保存する
  let listener;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), {
    importScripts() {},
    URL,
    Date,
    Response,
    fetch: fetchImpl,
    chrome: {
      runtime: {
        id: officialId,
        getManifest: () => ({ version: '0.2.0' }),
        getURL: (p) => `chrome-extension://${officialId}/${p}`,
        onMessage: { addListener(fn) { listener = fn; } },
      },
      storage: {
        local: {
          get: async (defaults) => ({ ...defaults, api_token: currentToken, bridge_port: currentPort }),
          set: async (obj) => {
            if (typeof obj.api_token === 'string') currentToken = obj.api_token;
          },
        },
        onChanged: { addListener() {} },
      },
    },
    KapPortSync: sync,
  });

  // 起動時の pingBridgePresence が旧トークンで失敗→自動ペアリングで新トークン取得まで完了していること
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(currentToken, newToken);

  // 既に窓口が閉じた状態で再度 AUTO_PAIR_EXTENSION を呼ぶと not_listening を返す
  const second = await new Promise((resolve) =>
    listener(
      { type: 'AUTO_PAIR_EXTENSION' },
      { id: officialId, url: `chrome-extension://${officialId}/popup.html` },
      resolve,
    ),
  );
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'not_listening');
});

test('Auto-pair legacy ID detection: background.js reports legacy_id without calling bridge', async () => {
  const legacyId = 'nbdjfbohneeedjechkejjjhajjjkejlp';
  let listener;
  let fetchCalled = false;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), {
    importScripts() {},
    URL,
    Date,
    fetch: async () => {
      fetchCalled = true;
      throw new Error('should not fetch');
    },
    chrome: {
      runtime: {
        id: legacyId,
        getURL: (p) => `chrome-extension://${legacyId}/${p}`,
        onMessage: { addListener(fn) { listener = fn; } },
      },
      storage: {
        local: { get: async (d) => ({ ...d, api_token: '', bridge_port: 18321 }) },
        onChanged: { addListener() {} },
      },
    },
    KapPortSync: {
      DEFAULT_PORT: 18321,
      getStoredPort: async () => 18321,
      resolveBridgePort: async () => ({ port: 18321, healthy: false, switched: false, source: 'none' }),
      ensureAuthenticatedPort: async () => false,
    },
  });

  const res = await new Promise((resolve) =>
    listener(
      { type: 'AUTO_PAIR_EXTENSION' },
      { id: legacyId, url: `chrome-extension://${legacyId}/popup.html` },
      resolve,
    ),
  );
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'legacy_id');
  assert.equal(res.extId, legacyId);
  assert.equal(fetchCalled, false);
});
