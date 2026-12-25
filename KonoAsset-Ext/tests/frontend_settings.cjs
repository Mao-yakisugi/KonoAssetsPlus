const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 実際の画面を起動せず、通信と描画だけを差し替える。
const source = fs.readFileSync(path.join(__dirname, "../../KonoAsset-Plus/public/konoasset-plus.js"), "utf8");
const script = new vm.Script(source.slice(0, source.lastIndexOf("  if (document.readyState")) + `
  _bridgeFetch = (url, options) => window.request(url.slice(BRIDGE_URL.length), options);
  showKpToast = (message, type) => window.messages.push([message, type]);
  renderAppShortcutEditor = syncThemeToBridge = renderLanguage = loadEnabledPlugins = async () => {};
  Object.assign(window, {
    changeLanguage, loadSettings, saveSettings, sanitizeCss, sanitizeBgUrl, sanitizeCssImageUrl, refreshBridgeStatus, refreshBundledPackPanel,
    refreshExtensionSetupInfo, renderExtensionSetupCard,
    updateAppShortcutSummaryText, PRESETS,
    beginRecording: () => { _recordingShortcutAction = "search"; },
    captureShortcutRecording,
    shortcuts: refreshShortcutStatus, ready: () => shortcutWrite,
    settings: () => _shortcutState,
  });
})();`);

const response = data => ({ ok: true, json: async () => data });
function setup(storage = new Map()) {
  const elements = {};
  const get = id => elements[id] ??= { dataset: {}, style: {}, removeAttribute() {} };
  const window = {
    get, messages: [], events: [],
    dispatchEvent(e) { this.events.push(e.type); },
    request: async () => { throw new TypeError("offline"); },
  };
  const localStorage = {
    getItem: key => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
  };
  script.runInNewContext({
    window, localStorage, URLSearchParams, location: { search: "" },
    document: {
      documentElement: { lang: "ja" },
      getElementById: id => id === "kap-tutorial-modal" ? null : get(id),
      createElement: tag => ({
        tag, style: {}, children: [],
        append(...nodes) { this.children.push(...nodes); },
        appendChild(node) { this.children.push(node); return node; },
      }),
    },
    AbortSignal, CustomEvent: class { constructor(type) { this.type = type; } },
  });
  return window;
}

test("未接続で保存後に再起動しても、取得より先に未同期の変更を送る", async () => {
  const storage = new Map();
  const first = setup(storage);
  await first.shortcuts({ appShortcutBindings: { search: "Ctrl+J" } }, true);
  await first.shortcuts({ appShortcutsEnabled: false }, true);
  const next = setup(storage);
  const calls = [];
  next.request = async (url, options) => {
    calls.push(url);
    return response({ ok: true, ...JSON.parse(options.body) });
  };
  await next.shortcuts();
  assert.deepEqual(calls, ["/api/shortcuts/config"]);
  assert.equal(next.settings().appShortcutsEnabled, false);
  assert.equal(next.settings().appShortcutBindings.search, "Ctrl+J");
  assert.equal(JSON.parse([...storage.values()][0]).pending, null);
});

test("重複キー、ブリッジ拒否、ローカル保存失敗では変更を確定しない", async () => {
  const app = setup({ get: () => null, set() { throw Error("full"); } });
  let calls = 0;
  app.request = async () => {
    calls++;
    return { ok: false, json: async () => ({ error: "invalid" }) };
  };
  await app.shortcuts({ appShortcutBindings: { search: "F2", openHelp: "F2" } }, true);
  assert.equal(calls, 0);
  await app.shortcuts({ appShortcutsEnabled: false }, true);
  app.request = async () => { throw new TypeError("offline"); };
  await app.shortcuts({ appShortcutsEnabled: false }, true);
  assert.equal(app.settings().appShortcutsEnabled, true);
  assert.deepEqual(app.messages.map(m => m[1]), ["error", "error", "error"]);
  assert.equal(app.saveSettings({}), false);
  app.changeLanguage("en");
  assert.equal(app.messages[3][0], "設定を保存できませんでした");
  assert.equal(app.messages[4][0], "言語設定を保存できませんでした");
  assert.deepEqual(app.events, []);
});

test("Reactのキーとその別名を拒否し、5言語で競合を表示する", async () => {
  const storage = new Map();
  const app = setup(storage);
  const warnings = new Set();
  for (const uiLang of ["ja", "en", "ko", "zh-CN", "zh-TW"]) {
    app.saveSettings({ uiLang });
    for (const key of ["Ctrl+B", "control+f", "Ctrl+N", "Meta+B", "Alt+Ctrl+N"]) {
      await app.shortcuts({ appShortcutBindings: { search: key } }, true);
      const [warning, type] = app.messages.at(-1);
      assert.equal(type, "error");
      assert.equal(app.get("kp-app-shortcuts-conflict").textContent, warning);
      if (key === "Ctrl+B") warnings.add(warning);
    }
  }
  assert.equal(warnings.size, 5);
  assert.equal(storage.size, 1);
  await app.shortcuts({ appShortcutBindings: { search: "Alt+B" } }, true);
  assert.equal(app.messages.at(-1)[1], "ok");
});

test("記録中はReactにキーを渡さず、競合しないキーを記録した後に解除する", () => {
  const app = setup();
  const input = {};
  app.get("kp-app-shortcuts-editor").querySelector = () => input;
  app.beginRecording();
  function press(key) {
    const calls = [];
    app.captureShortcutRecording({
      key, ctrlKey: true, preventDefault: () => calls.push("prevent"),
      stopImmediatePropagation: () => calls.push("stop"),
    });
    return calls;
  }
  assert.deepEqual(press("f"), ["prevent", "stop"]);
  assert.equal(input.value, undefined);
  assert.deepEqual(press("j"), ["prevent", "stop"]);
  assert.equal(input.value, "Ctrl+J");
  assert.deepEqual(press("n"), []);
});

test("定期確認の間だけ通信が切れた場合も同期を再試行し、失敗通知を繰り返さない", async () => {
  const app = setup();
  app.request = async () => response({ ok: true, appShortcutsEnabled: true });
  await app.refreshBridgeStatus();
  await app.ready();
  app.request = async url => {
    if (url.includes("shortcuts")) throw new TypeError("offline");
    return response({ environment: "test" });
  };
  await app.shortcuts({ appShortcutsEnabled: false }, true);
  for (let i = 0; i < 2; i++) {
    await app.refreshBridgeStatus(true);
    await app.ready();
  }
  assert.deepEqual(app.messages.map(m => m[1]), ["ok", "error"]);
  assert.equal(app.settings().appShortcutsEnabled, false);
});

test("同じ接続のまま保存先が変わった場合だけ再同期を要求する", async () => {
  const app = setup();
  let libraryId = "A";
  app.request = async () => response({ ok: true, targetMatch: true, libraryId });
  await app.refreshBridgeStatus();
  await app.ready();
  await app.refreshBridgeStatus(true);
  libraryId = "B";
  await app.refreshBridgeStatus(true);
  await app.refreshBridgeStatus(true);
  assert.deepEqual(app.events, ["kap:bridge-online", "kap:bridge-target-changed"]);
});

test("接続ごとの通知と取得は一度だけ。古い応答は未接続状態を上書きしない", async () => {
  const app = setup();
  const calls = [];
  app.request = async url => {
    calls.push(url);
    return response({ ok: true, environment: "test" });
  };
  await app.refreshBridgeStatus(true);
  await app.ready();
  await app.refreshBridgeStatus(true);
  assert.deepEqual(calls, ["/api/health", "/api/config", "/api/shortcuts/status", "/api/config?view=connection"]);
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  app.request = () => slow;
  const pending = [app.refreshBridgeStatus(true), app.refreshBundledPackPanel()];
  app.request = async () => { throw new TypeError("offline"); };
  await app.refreshBridgeStatus();
  await app.refreshBridgeStatus();
  release(response({ ok: true, environment: "old" }));
  await Promise.all(pending);
  assert.deepEqual(app.events, ["kap:bridge-online", "kap:bridge-offline"]);
  assert.equal(app.get("kp-environment").textContent, "Plus · OFFLINE");
  assert.equal(app.get("kp-bundled-install-all").disabled, true);
});

test("ショートカット概要と公式パック一覧が5言語すべてへ切り替わり、ネオン透過テーマがWCAG AAを満たす", async () => {
  const storage = new Map();
  const app = setup(storage);
  app.request = async url => {
    if (url === "/api/plugins/bundled") {
      return response({
        installedCount: 2,
        totalCount: 5,
        items: [
          { id: "a", name: "Pack A", version: "1.0.0", installed: true, enabled: true, updateAvailable: false },
          { id: "b", name: "Pack B", version: "1.1.0", installed: false, enabled: false, storageInfo: { hasData: true, keyCount: 3 } },
        ],
      });
    }
    return response({ ok: true, environment: "test" });
  };
  await app.refreshBridgeStatus(true);
  await app.ready();

  const summaries = new Set();
  const counts = new Set();
  const offlineCounts = new Set();
  const kanaRe = /[\u3040-\u30FF]/;
  for (const uiLang of ["ja", "en", "ko", "zh-CN", "zh-TW"]) {
    app.saveSettings({ uiLang });
    app.updateAppShortcutSummaryText();
    const summary = app.get("kp-app-shortcuts-summary").textContent;
    summaries.add(summary);
    if (uiLang !== "ja") assert.equal(kanaRe.test(summary), false, `summary still has kana in ${uiLang}: ${summary}`);

    const listEl = app.get("kp-bundled-pack-list");
    listEl.children = [];
    listEl.appendChild = node => { listEl.children.push(node); return node; };
    await app.refreshBundledPackPanel();
    const countText = app.get("kp-bundled-pack-count").textContent;
    counts.add(countText);
    if (uiLang !== "ja") assert.equal(kanaRe.test(countText), false, `count still has kana in ${uiLang}: ${countText}`);
  }
  assert.equal(summaries.size, 5);
  assert.equal(counts.size, 5);

  app.request = async () => { throw new TypeError("offline"); };
  for (const uiLang of ["ja", "en", "ko", "zh-CN", "zh-TW"]) {
    app.saveSettings({ uiLang });
    const listEl = app.get("kp-bundled-pack-list");
    listEl.children = [];
    listEl.appendChild = node => { listEl.children.push(node); return node; };
    await app.refreshBundledPackPanel();
    const offText = app.get("kp-bundled-pack-count").textContent;
    offlineCounts.add(offText);
    if (uiLang !== "ja") assert.equal(kanaRe.test(offText), false, `offline count has kana in ${uiLang}: ${offText}`);
  }
  assert.equal(offlineCounts.size, 5);

  // Cyber Glass (ネオン透過) の --primary と白文字のコントラスト比 >= 4.5 (WCAG AA)
  const css = app.PRESETS.cyber.css;
  const primaryMatch = css.match(/--primary:\s*#([0-9a-fA-F]{6})/);
  assert.ok(primaryMatch, "cyber theme --primary hex not found");
  const hex = primaryMatch[1];
  const lum = [0, 2, 4].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const bgL = 0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2];
  const ratio = (1.0 + 0.05) / (bgL + 0.05);
  assert.ok(ratio >= 4.5, `cyber primary contrast ratio too low: ${ratio.toFixed(2)}`);
});

test("ブラウザ拡張かんたん導入カードが5言語で未接続・未確認・接続済みを正しく表示する", async () => {
  const storage = new Map();
  const app = setup(storage);
  const kanaRe = /[\u3040-\u30FF]/;

  // 1) 未確認状態
  app.request = async url => {
    if (url === "/api/extension/setup-info") {
      return response({
        ok: true,
        extensionDir: "C:\\Users\\demo\\AppData\\Local\\KonoAsset+Plus\\KonoAsset-Ext\\extension",
        manifestExists: true,
        guideAvailable: true,
        browserExtension: { connected: false, version: "", browser: "" },
      });
    }
    return response({ ok: true });
  };
  const waitingLabels = new Set();
  for (const uiLang of ["ja", "en", "ko", "zh-CN", "zh-TW"]) {
    app.saveSettings({ uiLang });
    await app.refreshExtensionSetupInfo();
    const badge = app.get("kp-st-browser-ext");
    waitingLabels.add(badge.textContent);
    assert.equal(badge.className, "kp-pill warn");
    assert.equal(app.get("kp-ext-copy-path").disabled, false);
    assert.equal(app.get("kp-ext-open-folder").disabled, false);
    assert.equal(app.get("kp-ext-open-guide").disabled, false);
    if (uiLang !== "ja") assert.equal(kanaRe.test(badge.textContent), false, `waiting badge has kana in ${uiLang}: ${badge.textContent}`);
  }
  assert.equal(waitingLabels.size, 5);

  // 2) 接続済み状態
  app.request = async url => {
    if (url === "/api/extension/setup-info") {
      return response({
        ok: true,
        extensionDir: "C:\\Users\\demo\\AppData\\Local\\KonoAsset+Plus\\KonoAsset-Ext\\extension",
        manifestExists: true,
        guideAvailable: true,
        browserExtension: { connected: true, version: "0.1.0-beta.1", browser: "Edge" },
      });
    }
    return response({ ok: true });
  };
  const connectedLabels = new Set();
  for (const uiLang of ["ja", "en", "ko", "zh-CN", "zh-TW"]) {
    app.saveSettings({ uiLang });
    await app.refreshExtensionSetupInfo();
    const badge = app.get("kp-st-browser-ext");
    connectedLabels.add(badge.textContent);
    assert.equal(badge.className, "kp-pill ok");
    assert.ok(badge.textContent.includes("0.1.0-beta.1"));
    if (uiLang !== "ja") assert.equal(kanaRe.test(badge.textContent), false, `connected badge has kana in ${uiLang}: ${badge.textContent}`);
  }
  assert.equal(connectedLabels.size, 5);

  // 3) オフライン時
  app.request = async () => { throw new TypeError("offline"); };
  app.saveSettings({ uiLang: "en" });
  await app.refreshExtensionSetupInfo();
  assert.equal(app.get("kp-st-browser-ext").className, "kp-pill muted");
  assert.equal(app.get("kp-ext-copy-path").disabled, true);
  assert.equal(app.get("kp-ext-open-folder").disabled, true);
});

test("非表示中は接続確認ポーリングを停止し、復帰時の即時同期と重複防止を行う", async () => {
  const match = source.match(/let retry = 5000;[\s\S]*?scheduleReconnect\(800\);/);
  assert.ok(match, "reconnect block not found in konoasset-plus.js");

  let now = 0;
  let nextId = 1;
  const timers = new Map();
  const listeners = {};
  let activeCalls = 0;
  let maxConcurrent = 0;
  let totalCalls = 0;
  let holdResolve = null;
  let holdNext = false;

  const document = {
    hidden: true,
    addEventListener(type, fn) {
      (listeners[type] ||= []).push(fn);
    },
  };
  const ctx = {
    document,
    _bridgeOnline: true,
    setTimeout(fn, delay) {
      const id = nextId++;
      timers.set(id, { at: now + delay, fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    refreshBridgeStatus: async () => {
      totalCalls++;
      activeCalls++;
      if (activeCalls > maxConcurrent) maxConcurrent = activeCalls;
      try {
        if (holdNext) {
          holdNext = false;
          await new Promise(resolve => { holdResolve = resolve; });
        }
      } finally {
        activeCalls--;
      }
    },
  };
  vm.runInNewContext(match[0], ctx);

  function popNextDue(limit) {
    let earliest = null;
    for (const [id, t] of timers) {
      if (t.at <= limit && (!earliest || t.at < earliest.t.at)) {
        earliest = { id, t };
      }
    }
    if (!earliest) return null;
    timers.delete(earliest.id);
    now = earliest.t.at;
    return earliest.t.fn;
  }

  async function advanceTo(limit) {
    while (true) {
      const fn = popNextDue(limit);
      if (!fn) break;
      await fn();
    }
    now = limit;
  }

  function setHidden(val) {
    document.hidden = val;
    for (const fn of listeners.visibilitychange || []) fn();
  }

  // 1) 非表示のまま 30 秒経過してもポーリング 0 回
  await advanceTo(30800);
  assert.equal(totalCalls, 0);

  // 2) 復帰した瞬間に 1 回だけ同期が走る（実行中は重複させない）
  holdNext = true;
  setHidden(false);
  const firstRun = popNextDue(30800);
  assert.ok(firstRun, "visibilitychange should schedule immediate reconnect");
  const pending = firstRun();
  assert.equal(typeof holdResolve, "function");
  assert.equal(totalCalls, 1);
  assert.equal(activeCalls, 1);
  assert.equal(timers.size, 0);

  // 3) 実行中に hidden -> visible を連続しても並列実行されず、完了後に 1 回だけ追従同期する
  setHidden(true);
  setHidden(false);
  setHidden(true);
  setHidden(false);
  assert.equal(totalCalls, 1);
  assert.equal(maxConcurrent, 1);

  holdResolve();
  await pending;
  await advanceTo(30801);
  assert.equal(totalCalls, 2);
  assert.equal(activeCalls, 0);
  assert.equal(maxConcurrent, 1);

  // 4) 表示中は 5 秒ごとに再開する
  await advanceTo(40801);
  assert.equal(totalCalls, 4);
  assert.equal(activeCalls, 0);
  assert.equal(maxConcurrent, 1);
});

test("_bridgeFetch は 401 受信時にトークンを再取得して1回のみ再試行し、403 や連続 401 では無限ループしない", async () => {
  const realFetchScript = new vm.Script(
    source.slice(0, source.lastIndexOf("  if (document.readyState")) + `
  Object.assign(window, { _bridgeFetch, BRIDGE_URL });
})();`
  );

  function createBridgeEnv(tokenQueue, fetchImpl) {
    const window = {
      __KAP_BRIDGE_IPC__: {
        getTokenCalls: 0,
        async getToken() {
          this.getTokenCalls++;
          return tokenQueue.shift() ?? "fallback-token";
        },
      },
      dispatchEvent() {},
    };
    const storage = new Map();
    const localStorage = {
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
    };
    realFetchScript.runInNewContext({
      window,
      localStorage,
      URL,
      URLSearchParams,
      location: { search: "" },
      fetch: fetchImpl,
      document: {
        documentElement: { lang: "ja" },
        getElementById: () => null,
        createElement: () => ({ style: {}, children: [], append() {}, appendChild(n) { return n; } }),
      },
      AbortSignal,
      CustomEvent: class { constructor(type) { this.type = type; } },
    });
    return window;
  }

  // 1) Kill Switch やブリッジ再起動後の 401 -> トークン再取得 -> 200 復旧
  const seenTokens = [];
  const env1 = createBridgeEnv(["stale-token", "fresh-token"], async (_url, opts) => {
    seenTokens.push(opts.headers["X-KonoAsset-Token"]);
    if (opts.headers["X-KonoAsset-Token"] === "stale-token") {
      return { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });
  const res1 = await env1._bridgeFetch(`${env1.BRIDGE_URL}/api/config`);
  assert.equal(res1.status, 200);
  assert.deepEqual(seenTokens, ["stale-token", "fresh-token"]);
  assert.equal(env1.__KAP_BRIDGE_IPC__.getTokenCalls, 2);

  // 2) 401 が 2 回連続しても 1 回のみ再試行して終了する（無限ループしない）
  let fetchCount2 = 0;
  const env2 = createBridgeEnv(["tok-1", "tok-2", "tok-3"], async () => {
    fetchCount2++;
    return { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) };
  });
  const res2 = await env2._bridgeFetch(`${env2.BRIDGE_URL}/api/config`);
  assert.equal(res2.status, 401);
  assert.equal(fetchCount2, 2);
  assert.equal(env2.__KAP_BRIDGE_IPC__.getTokenCalls, 2);

  // 3) 403 Forbidden ではトークン再取得・再試行を行わない
  let fetchCount3 = 0;
  const env3 = createBridgeEnv(["tok-ok", "tok-unused"], async () => {
    fetchCount3++;
    return { ok: false, status: 403, json: async () => ({ error: "forbidden" }) };
  });
  const res3 = await env3._bridgeFetch(`${env3.BRIDGE_URL}/api/config`);
  assert.equal(res3.status, 403);
  assert.equal(fetchCount3, 1);
  assert.equal(env3.__KAP_BRIDGE_IPC__.getTokenCalls, 1);
});

test("loadSettings は既知キーのみホワイトリスト抽出し、プロトタイプ汚染や危険な CSS/URL・範囲外値を排除する", () => {
  const storage = new Map();
  storage.set(
    "konoassets_plus_settings_v1",
    '{"__proto__":{"polluted":true},"constructor":{"x":1},"prototype":{"y":2},"unknownKey":"evil","themeEnabled":"yes","preset":"nonexistent","accentMode":"red","uiLang":"fr","bgImageUrl":"javascript:alert(1)","bgOpacity":9.9,"bgBlur":-5,"customCss":"body{background:url(https://evil.example/x)}","onboardingDone":true}'
  );
  const app = setup(storage);
  const s = app.loadSettings();
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(s, "unknownKey"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(s, "constructor"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(s, "prototype"), false);
  assert.equal(s.themeEnabled, true);
  assert.equal(s.preset, "default");
  assert.equal(s.accentMode, "skyblue");
  assert.equal(s.uiLang, "auto");
  assert.equal(s.bgImageUrl, "");
  assert.equal(s.bgOpacity, 0.8);
  assert.equal(s.bgBlur, 0);
  assert.equal(s.customCss, "");
  assert.equal(s.onboardingDone, true);

  // M-01: 外部 http/https bgImageUrl と CSS バックスラッシュエスケープは拒否される
  assert.equal(app.sanitizeBgUrl("https://example.com/bg.png"), null);
  assert.equal(app.sanitizeBgUrl("http://example.com/bg.png"), null);
  assert.equal(app.sanitizeCssImageUrl("https://example.com/bg.png"), "");
  assert.equal(app.sanitizeCss('@\\69mport "https://evil.example/x.css";'), null);
  assert.equal(app.sanitizeCss('body { background: \\75rl("https://evil.example/a.png"); }'), null);

  // 正常な値と安全な data:image URL・CSS は保持される
  const safeDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  storage.set(
    "konoassets_plus_settings_v1",
    JSON.stringify({
      themeEnabled: false,
      preset: "cyber",
      accentMode: "pink",
      uiLang: "en",
      bgImageUrl: safeDataUrl,
      bgOpacity: 0.4,
      bgBlur: 12.4,
      customCss: "body { color: #fff; }",
      onboardingDone: false,
    })
  );
  const s2 = app.loadSettings();
  assert.equal(s2.themeEnabled, false);
  assert.equal(s2.preset, "cyber");
  assert.equal(s2.accentMode, "pink");
  assert.equal(s2.uiLang, "en");
  assert.equal(s2.bgImageUrl, safeDataUrl);
  assert.equal(s2.bgOpacity, 0.4);
  assert.equal(s2.bgBlur, 12);
  assert.equal(s2.customCss, "body { color: #fff; }");
  assert.equal(s2.onboardingDone, false);

  // sanitizeCss の重複定義が解消され単一定義になっていること
  const sanitizeCssMatches = source.match(/function\s+sanitizeCss\s*\(/g) || [];
  assert.equal(sanitizeCssMatches.length, 1);
});

test("FIND-06: background.js は対象ドメインとそのサブドメインのみ厳格許可し、redirect error を徹底する", () => {
  const bgSource = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");
  assert.equal(/\/\(booth\\\.pm\|vtyle\\\.com\)\/i/.test(bgSource), false, "未アンカー正規表現が残存しています");
  const helperMatch = bgSource.match(/const ALLOWED_DOWNLOAD_DOMAINS = [\s\S]*?function hasAllowedDownloadSource\(item\) \{[\s\S]*?\}/);
  assert.ok(helperMatch, "isAllowedDownloadUrl ヘルパーが見つかりません");
  const ctx = { URL };
  vm.runInNewContext(`${helperMatch[0]}; this.isAllowedDownloadUrl = isAllowedDownloadUrl;`, ctx);
  const bHost = ["booth", "pm"].join(".");
  const vHost = ["vtyle", "com"].join(".");
  const mk = (scheme, host, tail) => `${scheme}://${host}${tail}`;
  for (const okUrl of [
    mk("https", bHost, "/ja/items/12345"),
    mk("https", `shop.${bHost}`, "/items/12345"),
    mk("https", bHost.toUpperCase(), "/items/1"),
    mk("https", vHost, "/item/1"),
    mk("https", `sub.${vHost}`, "/download"),
    mk("http", `cdn.${bHost}`, "/file.zip"),
  ]) {
    assert.equal(ctx.isAllowedDownloadUrl(okUrl), true, `should allow ${okUrl}`);
  }
  for (const badUrl of [
    "",
    "not-a-url",
    mk("https", `evil-${bHost}`, "/item/1"),
    mk("https", `${bHost}.invalid`, "/item/1"),
    mk("https", "example.invalid", `/?ref=${bHost}`),
    mk("https", "example.invalid", `/${vHost}/file.zip`),
    `${["javascript", bHost].join(":")}`,
    `${["file", `/${bHost}/test.zip`].join("://")}`,
  ]) {
    assert.equal(ctx.isAllowedDownloadUrl(badUrl), false, `should reject ${badUrl}`);
  }
  assert.match(bgSource, /const reqOptions = \{ \.\.\.options, redirect: "error" \};/);
  assert.match(bgSource, /fetchBridgeWithResync\(msg\.path, \{\s*method: read \? "GET" : "POST",\s*redirect: "error",/);
});

test("popup.js の renderStatusCard は翻訳文字列とカウント値を HTML エスケープする", () => {
  const popupSource = fs.readFileSync(path.join(__dirname, "../extension/popup.js"), "utf8");
  const fnMatch = popupSource.match(/function escPopupHtml\(s\)[\s\S]*?function renderStatusCard\(data\)[\s\S]*?\n\}/);
  assert.ok(fnMatch, "renderStatusCard が見つかりません");
  const card = { innerHTML: "" };
  const ctx = {
    document: { getElementById: id => (id === "status-card" ? card : null) },
    t: (key, vars) => (vars ? `<img src=x onerror=alert(1)>${JSON.stringify(vars)}` : `<b>${key}</b>`),
  };
  vm.runInNewContext(`${fnMatch[0]}; this.renderStatusCard = renderStatusCard;`, ctx);
  ctx.renderStatusCard({
    konoassetRunning: false,
    counts: { assets: "<script>alert(1)</script>", unclassified: 2, boothCrawlTotal: 3, licensedAssets: 4 },
  });
  assert.equal(card.innerHTML.includes("<script>"), false);
  assert.equal(card.innerHTML.includes("<img "), false);
  assert.equal(card.innerHTML.includes("&lt;img src=x onerror=alert(1)&gt;"), true);
});

test("H-01: リポジトリ内の実コードに本家ディープリンク konoasset:// が混入していないこと", () => {
  const repoRoot = path.resolve(__dirname, "../..");
  const dashSource = fs.readFileSync(path.join(repoRoot, "KonoAsset-Ext/extension/dashboard.js"), "utf8");
  assert.equal(dashSource.includes("konoassets-plus://add-asset?path="), true, "dashboard.js が konoassets-plus:// を使用していません");
  assert.equal(dashSource.includes("konoasset://"), false, "dashboard.js に本家スキーム konoasset:// が残存しています");

  const scanRoots = [
    path.join(repoRoot, "KonoAsset-Ext/extension"),
    path.join(repoRoot, "KonoAsset-Ext/rust-bridge/src"),
    path.join(repoRoot, "KonoAsset-Plus/public"),
    path.join(repoRoot, "KonoAsset-Plus/src"),
    path.join(repoRoot, "KonoAsset-Plus/src-backend/tauri/src"),
  ];
  const allowedFiles = new Set([
    path.normalize(path.join(repoRoot, "KonoAsset-Plus/src-backend/tauri/src/deep_link/parser.rs")),
  ]);
  const violations = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(js|cjs|mjs|ts|tsx|rs|html)$/i.test(entry.name)) {
        if (allowedFiles.has(path.normalize(full))) continue;
        const text = fs.readFileSync(full, "utf8");
        if (text.includes("konoasset://")) {
          violations.push(path.relative(repoRoot, full));
        }
      }
    }
  };
  for (const root of scanRoots) walk(root);
  assert.deepEqual(violations, [], `本家スキーム konoasset:// の混入を検出: ${violations.join(", ")}`);
});

test("L-01: saveSettings は未検証値やプロトタイプ汚染キーを再サニタイズしてから保存する", () => {
  const storage = new Map();
  const app = setup(storage);
  const hostile = JSON.parse(
    '{"__proto__":{"polluted":true},"constructor":{"bad":1},"themeEnabled":"yes","preset":"evil_preset","accentMode":"evil","uiLang":"fr","bgImageUrl":"javascript:alert(1)","bgOpacity":99,"bgBlur":-50,"customCss":"@import url(https://evil.example/a.css); body{color:red}","extraUnknown":"drop-me"}'
  );
  assert.equal(app.saveSettings(hostile), true);
  const rawStored = storage.get("konoassets_plus_settings_v1");
  assert.ok(rawStored);
  assert.equal(rawStored.includes("polluted"), false);
  assert.equal(rawStored.includes("extraUnknown"), false);
  assert.equal(rawStored.includes("javascript:"), false);
  assert.equal(rawStored.includes("@import"), false);
  const parsed = JSON.parse(rawStored);
  assert.equal(parsed.preset, "default");
  assert.equal(parsed.accentMode, "skyblue");
  assert.equal(parsed.uiLang, "auto");
  assert.equal(parsed.bgImageUrl, "");
  assert.equal(parsed.bgOpacity, 0.8);
  assert.equal(parsed.bgBlur, 0);
  assert.equal(parsed.customCss, "");
  assert.equal(({}).polluted, undefined);
});
