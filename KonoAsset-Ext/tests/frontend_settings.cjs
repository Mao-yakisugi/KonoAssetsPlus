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
    applyMcpStatusToDom, createPluginAPI, changeLanguage, loadSettings, saveSettings, safeJsonParse, sanitizeCss, sanitizeBgUrl, sanitizeCssImageUrl, refreshBridgeStatus, refreshBundledPackPanel,
    refreshExtensionSetupInfo, renderExtensionSetupCard,
    getVerifiedBridgeOrigin, buildVerifiedBridgeUrl, postMessageToBridgeIframe,
    isValidBridgePort, initExtSettingsIo, startBridgePolling,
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
  const get = id => elements[id] ??= { dataset: {}, style: {}, removeAttribute() {}, appendChild() {} };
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
    window, localStorage, URL, URLSearchParams, Uint8Array, ArrayBuffer, btoa, location: { search: "" },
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

test("Plus は無効化・二重起動を防ぎ、内部関数と設定をグローバルに公開しない", () => {
  const bundle = new vm.Script(source);
  for (const [window, search] of [[{ __KAP_NO_EXT__: true }, ""], [{}, "?noext"]]) {
    bundle.runInNewContext({ window, location: { search }, URLSearchParams });
    assert.equal(window.__KONOASSET_PLUS_LOADED__, undefined);
  }
  const window = { __KAP_BRIDGE_PORT__: 23456 };
  let mounts = 0;
  const context = vm.createContext({
    window, location: { search: "" }, URLSearchParams, URL,
    document: {
      documentElement: { lang: "ja" }, readyState: "loading",
      addEventListener(name) { if (name === "DOMContentLoaded") mounts++; },
    },
    localStorage: { getItem: () => null },
  });
  const globals = Object.keys(context);
  bundle.runInContext(context);
  bundle.runInContext(context);
  assert.equal(mounts, 1);
  assert.deepEqual(Object.keys(context), globals);
  assert.deepEqual(Object.getOwnPropertyNames(window).sort(), [
    "__KAP_BRIDGE_PORT__", "__KAP_BRIDGE_URL__", "__KAP_VERIFY_BRIDGE_ORIGIN__",
    "__KAP_BUILD_BRIDGE_URL__", "__KONOASSET_PLUS_LOADED__", "KonoAssetsPluginAPI",
    "setKonoassetsPlusAccent", "openKonoAssetsPlusTutorial",
  ].sort());
  assert.equal(window.__KAP_BRIDGE_URL__, "http://127.0.0.1:23456");
  assert.equal(Object.isFrozen(window.KonoAssetsPluginAPI), true);
});

test("ブリッジのポート範囲とテスト予約を共通の判定で検証する", () => {
  const { isValidBridgePort } = setup();
  for (const p of [1024, 18321, 18323, 65535]) assert.equal(isValidBridgePort(p), true);
  for (const p of [1023, 18322, 65536, 1234.5, "18321", NaN]) assert.equal(isValidBridgePort(p), false);
});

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
  const { startBridgePolling } = setup();
  assert.equal(typeof startBridgePolling, "function");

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
  vm.runInNewContext(`(${startBridgePolling})();`, ctx);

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

test("_bridgeFetch は モジュール内の authorizedFetch へ一本化し、平文トークン取得や不正オリジンを拒否する", async () => {
  const realFetchScript = new vm.Script(
    source.slice(0, source.lastIndexOf("  if (document.readyState")) + `
  Object.assign(window, { _bridgeFetch, BRIDGE_URL });
})(() => ipcObj);`
  );

  function createBridgeEnv(ipcObj) {
    const window = {
      __TAURI_INTERNALS__: {
        invoke() {
          throw new Error("get_local_bridge_token must never be invoked");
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
      ipcObj,
      window,
      localStorage,
      URL,
      URLSearchParams,
      location: { search: "" },
      fetch() {
        throw new Error("direct fetch must not be used");
      },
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

  // 1) モジュール内の authorizedFetch 経由で通信し、直接 fetch や get_local_bridge_token を呼ばない
  const seenCalls = [];
  const env1 = createBridgeEnv({
    async authorizedFetch(url, init) {
      seenCalls.push([url, init]);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  const res1 = await env1._bridgeFetch(`${env1.BRIDGE_URL}/api/config`, { method: "POST", body: "{}" });
  assert.equal(res1.status, 200);
  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0][0], `${env1.BRIDGE_URL}/api/config`);
  assert.equal(seenCalls[0][1].method, "POST");

  // 2) 不正なオリジンへのリクエストは拒否する
  await assert.rejects(
    () => env1._bridgeFetch("http://evil.example/api/config"),
    /Invalid bridge destination/
  );

  // 3) authorizedFetch が無い場合は get_local_bridge_token へフォールバックせず失敗する
  const env2 = createBridgeEnv({});
  await assert.rejects(
    () => env2._bridgeFetch(`${env2.BRIDGE_URL}/api/config`),
    /Bridge IPC unavailable/
  );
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

test("popup.js の renderStatusCard は翻訳文字列をテキストとして扱い、件数を数値化する", () => {
  const popupSource = fs.readFileSync(path.join(__dirname, "../extension/popup.js"), "utf8");
  const card = {
    children: [],
    replaceChildren(...nodes) { this.children = nodes; },
  };
  const makeStubEl = () => ({
    value: "",
    textContent: "",
    style: {},
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener() {},
    setAttribute() {},
    append() {},
    replaceChildren() {},
    prepend() {},
  });
  const createElement = (tag) => {
    assert.ok(["span", "div", "p"].includes(tag));
    return {
      tag,
      className: "",
      textContent: "",
      children: [],
      setAttribute() {},
      append(...nodes) { this.children = nodes; },
    };
  };
  const windowObj = {
    KapI18n: {
      t: (key, vars) => (vars ? `<img src=x onerror=alert(1)>${JSON.stringify(vars)}` : `<b>${key}</b>`),
      setLang: async (lang) => lang,
      applyDom() {},
      onChange() {},
    },
    KapPortSync: {
      resolveBridgePort: async () => ({ port: 18321, switched: false }),
      ensureAuthenticatedPort: async () => true,
      clearAuthenticatedPorts() {},
    },
  };
  const ctx = {
    window: windowObj,
    document: {
      body: makeStubEl(),
      activeElement: null,
      createElement,
      getElementById: (id) => (id === "status-card" ? card : makeStubEl()),
      querySelector: () => makeStubEl(),
      querySelectorAll: () => [],
    },
    chrome: {
      runtime: { id: "test-ext-id", sendMessage: async () => null, getURL: (p) => p },
      storage: { local: { get: (_q, cb) => (cb ? cb({}) : Promise.resolve({})), set: (_v, cb) => (cb ? cb() : Promise.resolve()), remove: async () => {} } },
      tabs: { query: async () => [], create: async () => {} },
      action: { setBadgeText: async () => {} },
    },
    navigator: { language: "ja", clipboard: { writeText: async () => {} } },
    localStorage: { getItem: () => null, setItem() {} },
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    URL,
    AbortController,
    setTimeout: () => 0,
    clearTimeout() {},
    console,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(`${popupSource}\nthis.__renderStatusCard = renderStatusCard;`, ctx);
  assert.equal(typeof ctx.__renderStatusCard, "function", "renderStatusCard が見つかりません");
  ctx.__renderStatusCard({
    konoassetRunning: false,
    counts: { assets: "<script>alert(1)</script>", unclassified: 2, boothCrawlTotal: 3, licensedAssets: 4 },
  });
  assert.equal(card.children.length, 5);
  assert.equal(card.children[2].children[1].textContent, '<img src=x onerror=alert(1)>{"total":0,"unclassified":2}');
  ctx.__renderStatusCard(null);
  assert.equal(card.children[0].textContent, "<b>popup.disconnected</b>");
  ctx.__renderStatusCard(null, { status: "auth_required", httpStatus: 401 });
  assert.equal(card.children[0].textContent, "<b>popup.authRequired</b>");
  ctx.__renderStatusCard(null, { status: "server_error", httpStatus: 500 });
  assert.equal(card.children[0].textContent, '<img src=x onerror=alert(1)>{"status":500}');
});

test("拡張機能の表示には HTML 文字列の挿入を使用しない", () => {
  for (const name of [
    "popup",
    "dashboard-health",
    "dashboard-storage",
    "dashboard-ui",
    "dashboard-organize",
    "dashboard-unity-booth",
    "dashboard-autocat-modal",
    "dashboard-downloads-outfits",
    "content_booth",
    "content_vtyle",
  ]) {
    const text = fs.readFileSync(path.join(__dirname, "../extension", name + ".js"), "utf8");
    assert.doesNotMatch(text, /\b(?:innerHTML|insertAdjacentHTML)\b/, name);
  }
});

test("H-01: リポジトリ内の実コードに本家ディープリンク konoasset:// が混入していないこと", () => {
  const repoRoot = path.resolve(__dirname, "../..");
  const dashSource = [
    "KonoAsset-Ext/extension/dashboard.js",
    "KonoAsset-Ext/extension/dashboard-unity-booth.js",
  ]
    .map((rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8"))
    .join("\n");
  assert.equal(dashSource.includes("konoassets-plus://add-asset?path="), true, "dashboard スクリプトが konoassets-plus:// を使用していません");
  assert.equal(dashSource.includes("konoasset://"), false, "dashboard スクリプトに本家スキーム konoasset:// が残存しています");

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

test("SEC-02 / F-02: authorize_bridge_iframe は window.eval / 平文 api_token / 可変グローバルを使わずワンタイムコード交換を行う", () => {
  // コマンド本体と分割先の全モジュールに禁止処理がないことを確認する。
  const command = path.join(__dirname, "../../KonoAsset-Plus/src-backend/tauri/src/command");
  const modules = fs.readdirSync(path.join(command, "bridge"), { recursive: true })
    .filter(name => name.endsWith(".rs"))
    .map(name => path.join("bridge", name));
  assert.ok(modules.length > 0);
  const bridgeRs = ["bridge.rs", ...modules]
    .map(name => fs.readFileSync(path.join(command, name), "utf8"))
    .join("\n");
  const dashSource = fs.readFileSync(path.join(__dirname, "../extension/dashboard.js"), "utf8");
  const popupSource = fs.readFileSync(path.join(__dirname, "../extension/popup.js"), "utf8");

  // F-02: No window.eval, no mutable __KAP_IFRAME_HANDSHAKE__, no plaintext master token push
  assert.doesNotMatch(bridgeRs, /__KAP_IFRAME_HANDSHAKE__/);
  assert.doesNotMatch(bridgeRs, /window\.eval\(/);
  assert.doesNotMatch(bridgeRs, /kap-bridge-token/);
  assert.match(bridgeRs, /\/api\/dashboard-session\/issue/);
  assert.doesNotMatch(source, /__KAP_IFRAME_HANDSHAKE__/);
  assert.match(source, /type:\s*"kap-bridge-code"/);
  assert.doesNotMatch(dashSource, /kap-bridge-token/);
  assert.match(dashSource, /kap-bridge-code/);
  assert.match(dashSource, /\/api\/dashboard-session\/exchange/);

  // F-04: popup.js must not fall back to localStorage for api_token
  assert.doesNotMatch(popupSource, /localStorage\.getItem\(["']kap_api_token["']\)/);
});

test("F-07: safeJsonParse は __proto__ / constructor / prototype を再帰的に除外しプロトタイプ汚染を防ぐ", () => {
  const app = setup();
  const raw = '{"ok":1,"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}},"nested":{"prototype":{"bad":true},"__proto__":{"bad2":true},"keep":"safe"}}';
  const parsed = app.safeJsonParse(raw);
  assert.equal(parsed.ok, 1);
  assert.equal(parsed.nested.keep, "safe");
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, "__proto__"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, "constructor"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, "prototype"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.nested, "__proto__"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.nested, "prototype"), false);
  const merged = Object.assign({}, parsed, parsed.nested);
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).polluted2, undefined);
  assert.equal(({}).bad, undefined);
  assert.equal(({}).bad2, undefined);
  assert.equal(merged.keep, "safe");
  // Ensure konoasset-plus.js only calls raw JSON.parse inside safeJsonParse
  const rawJsonParseMatches = source.match(/\bJSON\.parse\s*\(/g) || [];
  assert.equal(rawJsonParseMatches.length, 1, "JSON.parse should only appear inside safeJsonParse");
});

test("SEC-04: dashboard.js はテーマホワイトリスト検証と拡張時の動的ポート参照を行う", () => {
  const dashSource = fs.readFileSync(path.join(__dirname, "../extension/dashboard.js"), "utf8");
  const dashHtml = fs.readFileSync(path.join(__dirname, "../extension/dashboard.html"), "utf8");
  assert.match(dashSource, /ALLOWED_DASHBOARD_THEMES\s*=\s*new Set\(/);
  for (const theme of ["light", "dark", "discord", "amoled", "sakura_dark", "sakura_light", "cyber"]) {
    assert.ok(dashSource.includes(`"${theme}"`), `theme ${theme} should be in whitelist`);
  }
  assert.match(dashSource, /KapPortSync/);
  assert.match(dashSource, /getStoredPort/);
  assert.ok(
    dashHtml.indexOf('src="port_sync.js"') !== -1 &&
      dashHtml.indexOf('src="port_sync.js"') < dashHtml.indexOf('src="dashboard.js"'),
    "port_sync.js must be loaded before dashboard.js in dashboard.html"
  );
});

test("SEC-03: dashboard.js はハードコードされた既定ポートオリジン localhost:18321 を許可しない", () => {
  const dashSource = fs.readFileSync(path.join(__dirname, "../extension/dashboard.js"), "utf8");
  const blockMatch = dashSource.match(/const API_BASE = [\s\S]*?const ALLOWED_MESSAGE_ORIGINS = new Set\(\[[\s\S]*?\]\);/);
  assert.ok(blockMatch, "ALLOWED_MESSAGE_ORIGINS 定義が見つかりません");
  assert.equal(blockMatch[0].includes("localhost:18321"), false, "固定ポート localhost:18321 が残存しています");

  const customOrigin = ["http", "://127.0.0.1:19456"].join("");
  const ctx = {
    URL,
    Set,
    location: { protocol: "http:", origin: customOrigin },
  };
  vm.runInNewContext(`${blockMatch[0]}; this.origins = [...ALLOWED_MESSAGE_ORIGINS];`, ctx);
  assert.equal(ctx.origins.includes(customOrigin), true);
  assert.equal(ctx.origins.includes(["http", "://localhost:19456"].join("")), true);
  assert.equal(ctx.origins.includes(["http", "://localhost:18321"].join("")), false);
});

test("F-06: storage は危険キーを拒否し自身のプロパティだけを読む", async () => {
  const app = setup();
  const storage = app.createPluginAPI({ id: "demo", permissions: ["storage"] }).storage;
  const calls = [];
  app.request = async (url, options) => {
    calls.push(options);
    return response({ storage: { saved: false, hasOwnProperty: null } });
  };
  for (const key of ["__proto__", "constructor", "prototype", ["constructor"]]) {
    await assert.rejects(storage.get(key), /Invalid plugin storage key/);
    await assert.rejects(storage.set(key, 1), /Invalid plugin storage key/);
  }
  assert.equal(calls.length, 0);
  assert.equal(await storage.get("toString"), undefined);
  assert.equal(await storage.get("saved"), false);
  await storage.set("saved", true);
  assert.deepEqual(JSON.parse(calls.at(-1).body), { key: "saved", value: true });
});

test("MED-01: plus-plugins.js は ready の双方向 handshakeToken 検証完了まで operations を遮断し、不一致時は即 dispose・reject する", async t => {
  const plusPluginsSource = fs.readFileSync(
    path.join(__dirname, "../../KonoAsset-Plus/public/plus-plugins.js"),
    "utf8"
  );
  assert.equal(
    plusPluginsSource.includes('postMessage(init, "*"'),
    false,
    "F-03: plus-plugins.js must not use wildcard postMessage('*') for sandbox init"
  );
  assert.equal(
    /\.postMessage\([^)]*["']\*["']/.test(plusPluginsSource),
    false,
    "F-03: plus-plugins.js must not contain any wildcard postMessage('*')"
  );
  const loopbackOrigin = ["http", "://127.0.0.1:18321"].join("");

  function createPluginHarness(bridgeUrl = loopbackOrigin, buildUrl) {
    let messageHandler = null;
    let initMessage = null;
    const hostSentToChild = [];
    const dispatchedOps = [];
    let frameRemoved = false;
    let portClosed = false;

    const fakePort = {
      onmessage: null,
      postMessage(msg) {
        if (!initMessage && msg && typeof msg === "object" && "renderer" in msg) {
          initMessage = { data: msg };
        }
        hostSentToChild.push(msg);
      },
      close() { portClosed = true; },
    };

    const frameEl = {
      dataset: {},
      style: {},
      hidden: true,
      setAttribute() {},
      remove() { frameRemoved = true; },
      contentWindow: {},
    };
    const hostContainer = { append() {} };
    const ctxWindow = {
      __KAP_BRIDGE_PORT__: 18321,
      __KAP_BUILD_BRIDGE_URL__: buildUrl,
      location: { origin: "http://tauri.localhost" },
      addEventListener(type, fn) { if (type === "message") messageHandler = fn; },
      removeEventListener(type, fn) { if (type === "message" && messageHandler === fn) messageHandler = null; },
    };
    vm.runInNewContext(plusPluginsSource, {
      window: ctxWindow,
      URL,
      encodeURIComponent,
      crypto: { randomUUID: () => "tok-expected-1234" },
      setTimeout,
      clearTimeout,
      getComputedStyle: () => ({ getPropertyValue: () => "" }),
      document: {
        documentElement: { classList: { contains: () => false } },
        body: { classList: { contains: () => false }, append() {} },
        createElement: () => frameEl,
      },
    });

    const api = {
      theme: {
        set: async (...a) => { dispatchedOps.push(["theme", a]); return "ok"; },
        uploadMedia: async () => "ok",
        listMedia: async () => [],
        deleteMedia: async () => "ok",
      },
      toast: async (...a) => { dispatchedOps.push(["toast", a]); return "toasted"; },
      assets: {
        list: async () => { dispatchedOps.push(["list"]); return []; },
        fetchBoothTags: async () => [],
        bulkUpdate: async () => ({}),
      },
      storage: {
        get: async () => null,
        set: async (...a) => { dispatchedOps.push(["set", a]); return true; },
      },
      i18n: { onLangChange: () => () => {} },
    };
    const plugin = { id: "demo", name: "Demo", version: "1.0.0", permissions: ["toast", "assets:read", "storage"] };
    const handle = ctxWindow.kapPluginFrame(plugin, api, bridgeUrl, () => "ja", () => {}, hostContainer);
    return {
      handle,
      frameEl,
      emitHello(token = "tok-expected-1234", { source = frameEl.contentWindow, origin = "null", ports = [fakePort] } = {}) {
        if (messageHandler) {
          messageHandler({
            source,
            origin,
            data: { type: "kap-plugin-frame-hello", handshakeToken: token },
            ports,
          });
        }
      },
      getPort1: () => fakePort,
      getInitMessage: () => initMessage,
      hostSentToChild,
      dispatchedOps,
      isDisposed: () => portClosed || frameRemoved || hostSentToChild.some(m => m.op === "dispose"),
    };
  }

  await t.test("F-02 / F-03: 送信前に event.source・トークン・フレーム URL とオリジンを検証する", async () => {
    for (const buildUrl of [undefined, () => "https://example.invalid/plugin-frame"]) {
      const h = createPluginHarness(loopbackOrigin, buildUrl);
      const started = h.handle.start("", "");
      if (!buildUrl) h.frameEl.src = loopbackOrigin + "/other";
      // 不正な event.source は無視される
      h.emitHello("tok-expected-1234", { source: {} });
      assert.equal(h.getInitMessage(), null);
      h.emitHello("tok-expected-1234");
      await assert.rejects(started, /Plugin frame URL mismatch/);
      assert.equal(h.getInitMessage(), null);
      assert.equal(h.isDisposed(), true);
    }

    // 1段階目 hello の handshakeToken 不一致でも port を受理せず即 dispose & reject
    const hBadHello = createPluginHarness();
    const pBadHello = hBadHello.handle.start("", "");
    hBadHello.emitHello("tok-wrong-in-hello");
    await assert.rejects(pBadHello, /handshake token mismatch/i);
    assert.equal(hBadHello.getInitMessage(), null);
    assert.equal(hBadHello.isDisposed(), true);
  });

  // 1) 未認証状態での operations 呼び出しは遮断され、トークン不一致の ready は即 dispose & reject される
  const h1 = createPluginHarness();
  const p1 = h1.handle.start("", "");
  assert.equal(h1.frameEl.src.includes("#tok-expected-1234&"), true, "handshakeToken と親オリジンは URL フラグメント経由で渡す必要があります");
  h1.emitHello("tok-expected-1234");
  assert.equal("handshakeToken" in h1.getInitMessage().data, false, "init メッセージに handshakeToken を含めてはいけません");
  await h1.getPort1().onmessage({ data: { op: "toast", args: ["evil"], seq: 1 } });
  assert.equal(h1.dispatchedOps.length, 0, "未認証状態で operations がディスパッチされてはいけません");
  assert.match(h1.hostSentToChild.at(-1).error, /Handshake not verified/);

  await h1.getPort1().onmessage({ data: { op: "ready", handshakeToken: "tok-wrong" } });
  await assert.rejects(() => p1, /handshake token mismatch/i);
  assert.equal(h1.isDisposed(), true, "トークン不一致時は即座に dispose される必要があります");
  await h1.getPort1().onmessage({ data: { op: "toast", args: ["after-reject"], seq: 2 } });
  assert.equal(h1.dispatchedOps.length, 0);

  // 2) 正しい handshakeToken で hello → ready を返した後のみ operations が許可される
  const h2 = createPluginHarness();
  const p2 = h2.handle.start("", "");
  h2.emitHello("tok-expected-1234");
  await h2.getPort1().onmessage({ data: { op: "ready", handshakeToken: "tok-expected-1234" } });
  await p2;
  await h2.getPort1().onmessage({ data: { op: "toast", args: ["hello"], seq: 10 } });
  assert.deepEqual(h2.dispatchedOps, [["toast", ["hello"]]]);
  assert.equal(h2.hostSentToChild.at(-1).value, "toasted");
  h2.handle.dispose();
});

test("MED-02: 127.0.0.1 ポート厳格ガードと CSP connect-src 面縮小が有効であること", () => {
  const app = setup();
  const mkOrigin = (scheme, hostPort) => `${scheme}://${hostPort}`;
  const okOrigin = mkOrigin("http", "127.0.0.1:18321");
  assert.equal(app.getVerifiedBridgeOrigin(), okOrigin);
  assert.equal(app.getVerifiedBridgeOrigin(okOrigin), okOrigin);
  assert.equal(app.buildVerifiedBridgeUrl("/?lang=ja"), `${okOrigin}/?lang=ja`);

  for (const badOrigin of [
    mkOrigin("http", "127.0.0.1:18322"),
    mkOrigin("http", "127.0.0.1:19999"),
    mkOrigin("http", "127.0.0.1:80"),
    mkOrigin("http", "localhost:18321"),
    mkOrigin("https", "127.0.0.1:18321"),
    mkOrigin("http", "untrusted.invalid:18321"),
  ]) {
    assert.throws(() => app.getVerifiedBridgeOrigin(badOrigin), /Invalid bridge origin/);
  }
  for (const badPath of ["//untrusted.invalid/x", `${mkOrigin("http", "untrusted.invalid")}/x`, "/ok\r\nInject: 1"]) {
    assert.throws(() => app.buildVerifiedBridgeUrl(badPath), /Invalid bridge path/);
  }

  const sent = [];
  const goodIframe = { src: `${okOrigin}/?lang=ja`, contentWindow: { postMessage: (m, t) => sent.push([m, t]) } };
  const badIframe = { src: `${mkOrigin("http", "127.0.0.1:19999")}/?lang=ja`, contentWindow: { postMessage: (m, t) => sent.push([m, t]) } };
  assert.equal(app.postMessageToBridgeIframe(goodIframe, { type: "ok" }), true);
  assert.equal(app.postMessageToBridgeIframe(badIframe, { type: "no" }), false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1], okOrigin);

  const tauriConf = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../KonoAsset-Plus/src-backend/tauri/tauri.conf.json"), "utf8")
  );
  const csp = tauriConf.app.security.csp;
  const connectMatch = csp.match(/connect-src\s+([^;]+)/);
  assert.ok(connectMatch, "connect-src directive not found");
  assert.equal(connectMatch[1].includes("127.0.0.1"), false, "connect-src に 127.0.0.1:* が残存しています");

  for (const directive of ["img-src", "media-src", "font-src"]) {
    const match = csp.match(new RegExp(`${directive}\\s+([^;]+)`));
    assert.ok(match, `${directive} directive not found`);
    assert.equal(match[1].includes("127.0.0.1"), false, `${directive} に不要な 127.0.0.1:* が残存しています`);
  }
  const imgSrc = csp.match(/img-src\s+([^;]+)/)[1];
  assert.ok(imgSrc.includes("konoasset-image:") && imgSrc.includes("blob:") && imgSrc.includes("data:"), "img-src の互換スキームが欠落しています");
  const mediaSrc = csp.match(/media-src\s+([^;]+)/)[1];
  assert.ok(mediaSrc.includes("blob:"), "media-src の blob: が欠落しています");

  const vtyleJs = fs.readFileSync(path.join(__dirname, "../extension/content_vtyle.js"), "utf8");
  assert.equal(vtyleJs.includes("18321"), false, "content_vtyle.js に固定ポート 18321 が残存しています");
  assert.equal(vtyleJs.includes("127.0.0.1"), false, "content_vtyle.js に固定ループバック URL が残存しています");
});

function runImportHarness(initialCss, bridgeFetch = async () => ({ ok: false })) {
  const app = setup();
  let download;
  let stored = { themeEnabled: true, preset: "default", accentMode: "skyblue", uiLang: "ja", bgImageUrl: "", bgOpacity: 0.25, bgBlur: 6, customCss: initialCss };
  const els = {};
  const mkEl = (id) => {
    const listeners = {};
    return {
      id, style: {}, checked: false, disabled: false, value: "", textContent: "", files: [],
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      async trigger(type) { for (const fn of listeners[type] || []) await fn(); },
    };
  };
  for (const id of [
    "kp-ext-io-export", "kp-ext-io-import", "kp-ext-io-file", "kp-ext-io-preview",
    "kp-ext-io-preview-head", "kp-ext-io-preview-details",
    "kp-ext-io-row-ui", "kp-ext-io-row-css", "kp-ext-io-row-bridge", "kp-ext-io-row-port",
    "kp-ext-io-chk-ui", "kp-ext-io-chk-css", "kp-ext-io-chk-bridge", "kp-ext-io-chk-port",
    "kp-ext-io-lbl-ui", "kp-ext-io-lbl-css", "kp-ext-io-warn-css", "kp-ext-io-lbl-bridge", "kp-ext-io-lbl-port",
    "kp-ext-io-apply", "kp-ext-io-cancel", "kp-ext-io-status",
  ]) els[id] = mkEl(id);

  const ctx = {
    isValidBridgePort: app.isValidBridgePort,
    PRESETS: app.PRESETS,
    EXTENSION_LANGS: ["ja", "en", "ko", "zh-CN", "zh-TW"],
    APP_SHORTCUT_ACTIONS: [],
    DEFAULT_SETTINGS: { bgOpacity: 0.25, bgBlur: 6 },
    BRIDGE_URL: ["http", "://127.0.0.1:18321"].join(""),
    _shortcutState: { appShortcutsEnabled: true, appShortcutBindings: {} },
    document: { getElementById: (id) => els[id] || null, createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} } },
    window: {},
    URL: { createObjectURL(blob) { download = blob; return "blob:1"; }, revokeObjectURL() {} },
    Blob,
    setTimeout: (fn) => fn(),
    loadSettings: () => ({ ...stored }),
    saveSettings: (next) => { stored = { ...next }; return true; },
    safeJsonParse: app.safeJsonParse,
    sanitizeUiSettings: (m) => ({ ...m, customCss: app.sanitizeCss(m.customCss) ?? "" }),
    sanitizeBgUrl: app.sanitizeBgUrl,
    sanitizeCss: app.sanitizeCss,
    normalizeAppShortcutKey: (v) => v,
    mergeAppShortcutBindings: (v) => v,
    getBridgePort: () => 18321,
    extensionText: (k) => k,
    showKpToast() {},
    syncInputs() {},
    applyTheme() {},
    updateThemeBadge() {},
    applyExtensionLanguage() {},
    publishLanguages() {},
    saveShortcutCfg: async () => {},
    refreshBridgeStatus: async () => {},
    _bridgeFetch: bridgeFetch,
  };
  vm.runInNewContext(`(${app.initExtSettingsIo})(syncInputs, saveShortcutCfg);`, ctx);
  return { els, getStored: () => stored, getDownload: () => download };
}

const bridgeSettingsFixture = require("../../shared/bridge_security/fixtures/user_settings.json");

const excludedBridgeSettings = {
  api_token: "private", plugin_data_dir: "private", watch_dirs: ["private"],
  share_original: true, allow_write_while_running: true,
  unity_hotkey_enabled: true, unity_hotkey: "Alt+U",
  unity_toggle_hotkey_enabled: true, unity_toggle_hotkey: "Alt+U",
};

function userConfigKeys() {
  const rust = fs.readFileSync(path.join(__dirname, "../../shared/bridge_security/config_keys.rs"), "utf8");
  const list = rust.match(/const USER_CONFIG_KEYS:[^=]+=\s*&\[([^\]]+)\]/);
  assert.ok(list, "Rust の USER_CONFIG_KEYS が見つかりません");
  return [...list[1].matchAll(/"([^"]+)"/g)].map(match => match[1]).sort();
}

test("FIND-02: 設定入出力の対象が汎用プロキシの USER_CONFIG_KEYS と一致する", () => {
  const allowed = userConfigKeys();
  const io = fs.readFileSync(path.join(__dirname, "../../KonoAsset-Plus/plus/settings/io.js"), "utf8");
  for (const name of ["BRIDGE_BOOL_KEYS", "BRIDGE_STR_KEYS"]) {
    const list = io.match(new RegExp("const " + name + "\\s*=\\s*\\[([^\\]]+)\\]"));
    assert.ok(list, name);
    for (const [, key] of list[1].matchAll(/"([^"]+)"/g)) {
      assert.ok(allowed.includes(key), key);
    }
  }
  assert.deepEqual(Object.keys(bridgeSettingsFixture).sort(), allowed);
});

async function importSettings(harness, file) {
  const { els } = harness;
  els["kp-ext-io-file"].files = [file];
  await els["kp-ext-io-file"].trigger("change");
  await els["kp-ext-io-apply"].trigger("click");
}

test("FIND-02: 書き出した設定ファイルを読み戻し、全許可項目だけを再送信する", async () => {
  const requests = [];
  const harness = runImportHarness("", async (url, options) => {
    requests.push([url, options]);
    return response({ ...bridgeSettingsFixture, ...excludedBridgeSettings });
  });
  await harness.els["kp-ext-io-export"].trigger("click");
  const file = harness.getDownload();
  const payload = JSON.parse(await file.text());
  assert.deepEqual(payload.bridgeSettings, bridgeSettingsFixture);
  assert.deepEqual(Object.keys(payload.bridgeSettings).sort(), userConfigKeys());
  assert.ok(!JSON.stringify(payload).includes("private"));

  await importSettings(harness, file);
  assert.equal(requests.length, 2);
  assert.equal(requests[0][0], requests[1][0]);
  assert.ok(requests[1][0].endsWith("/api/config"));
  assert.equal(requests[1][1].method, "POST");
  assert.deepEqual(JSON.parse(requests[1][1].body), bridgeSettingsFixture);
});

test("FIND-04: 旧設定の特権項目や不正な型を除き、有効な項目を読み込む", async () => {
  const posts = [];
  const harness = runImportHarness("", async (_, options) => {
    posts.push(JSON.parse(options.body));
    return response({});
  });
  const legacy = bridgeSettings => new Blob([JSON.stringify({
    schema: "konoasset-plus-ext-settings", version: 1, bridgeSettings,
  })]);
  await importSettings(harness, legacy({
    ...excludedBridgeSettings, booth_auto_mode: false, ui_theme: " dark ", ui_lang: "ja",
  }));
  assert.deepEqual(posts, [{ booth_auto_mode: false, ui_theme: "dark", ui_lang: "ja" }]);

  await importSettings(harness, legacy({
    ui_lang_auto: "false", ui_lang: "unknown", watch_extensions: [".zip", 3], max_backups: 201,
    auto_flush_on_exit: true, ui_theme: false,
  }));
  assert.deepEqual(posts[1], { auto_flush_on_exit: true });
  await importSettings(harness, legacy({ ui_lang: "zh_Hant", watch_extensions: [], max_backups: 1 }));
  assert.deepEqual(posts[2], { ui_lang: "zh_Hant", watch_extensions: [], max_backups: 1 });
  await importSettings(harness, legacy({ ...excludedBridgeSettings, max_backups: 1.5 }));
  await importSettings(harness, legacy({ max_backups: 0 }));
  assert.equal(posts.length, 3);
});

test("MED-04: sanitizeCss の新パターン遮断と設定インポート時の customCss オプトイン分離", async () => {
  const app = setup();
  for (const badCss of [
    "body { background-image: image-set('a.png' 1x, 'b.png' 2x); }",
    "body { background-image: IMAGE-SET ( 'a.png' 1x ); }",
    "body { background-image: -webkit-image-set('a.png' 1x); }",
    "@font-face { font-family: evil; src: local('Arial'); }",
    "@FONT-FACE{font-family:x}",
    "@namespace svg 'urn:svg';",
    "body { /* comment */ background: image-set('x.png' 1x); }",
  ]) {
    assert.equal(app.sanitizeCss(badCss), null, `should reject CSS: ${badCss}`);
  }
  assert.equal(app.sanitizeCss("body { color: #222; opacity: 0.95; }"), "body { color: #222; opacity: 0.95; }");

  // 設定インポートのオプトイン挙動を実コードから抽出して検証
  assert.equal(typeof app.initExtSettingsIo, "function");

  const payload = JSON.stringify({
    schema: "konoasset-plus-ext-settings",
    version: 1,
    exportedAt: "2026-01-01T00:00:00Z",
    uiSettings: { preset: "cyber", customCss: "body { color: #0f0; }" },
  });

  // 1) 既定 OFF のまま適用すると preset は反映されるが customCss は上書きされない
  const hOff = runImportHarness("body { color: #111; }");
  hOff.els["kp-ext-io-file"].files = [{ size: payload.length, text: async () => payload }];
  await hOff.els["kp-ext-io-file"].trigger("change");
  assert.equal(hOff.els["kp-ext-io-row-css"].style.display, "flex");
  assert.equal(hOff.els["kp-ext-io-chk-css"].checked, false);
  assert.equal(hOff.els["kp-ext-io-warn-css"].textContent, "extSettingsIoWarnCss");
  await hOff.els["kp-ext-io-apply"].trigger("click");
  assert.equal(hOff.getStored().preset, "cyber");
  assert.equal(hOff.getStored().customCss, "body { color: #111; }");

  // 2) 明示的にチェックした場合のみ customCss が適用される
  const hOn = runImportHarness("body { color: #111; }");
  hOn.els["kp-ext-io-file"].files = [{ size: payload.length, text: async () => payload }];
  await hOn.els["kp-ext-io-file"].trigger("change");
  hOn.els["kp-ext-io-chk-css"].checked = true;
  await hOn.els["kp-ext-io-apply"].trigger("click");
  assert.equal(hOn.getStored().preset, "cyber");
  assert.equal(hOn.getStored().customCss, "body { color: #0f0; }");

  // 3) 危険な CSS は sanitizeCss で拒否され、オプトイン行も表示されない
  const evilPayload = JSON.stringify({
    schema: "konoasset-plus-ext-settings",
    version: 1,
    uiSettings: { preset: "discord", customCss: "@font-face { font-family: x; }" },
  });
  const hEvil = runImportHarness("body { color: #111; }");
  hEvil.els["kp-ext-io-file"].files = [{ size: evilPayload.length, text: async () => evilPayload }];
  await hEvil.els["kp-ext-io-file"].trigger("change");
  assert.equal(hEvil.els["kp-ext-io-row-css"].style.display, "none");
  assert.equal(hEvil.els["kp-ext-io-chk-css"].checked, false);
});

test("F-06: dashboard.js の kap-bridge-ready はワイルドカード * を使わず ALLOWED_MESSAGE_ORIGINS 一致時のみ送信する", () => {
  const src = fs.readFileSync(
    path.join(__dirname, "../extension/dashboard.js"),
    "utf8",
  );
  assert.equal(
    src.includes('postMessage({ type: "kap-bridge-ready", nonce }, "*")'),
    false,
    "dashboard.js must not send kap-bridge-ready with wildcard targetOrigin '*'",
  );
  assert.match(src, /function resolveParentTargetOrigin\s*\(/);
  assert.match(src, /window\.parent\.postMessage\(\{\s*type:\s*"kap-bridge-ready",\s*nonce\s*\},\s*targetOrigin\)/);
});

test("FIND-05: plus-plugins.js は Math.random を廃止し CSPRNG 必須・fail-closed でハンドシェイクトークンを生成する", () => {
  const src = fs.readFileSync(
    path.join(__dirname, "../../KonoAsset-Plus/public/plus-plugins.js"),
    "utf8",
  );
  assert.equal(
    src.includes("Math.random"),
    false,
    "plus-plugins.js must not contain Math.random",
  );
  assert.equal(
    src.includes("Date.now().toString(36)"),
    false,
    "plus-plugins.js must not fall back to Date.now().toString(36)",
  );

  const blockMatch = src.match(
    /let handshakeToken;\s*try\s*\{[\s\S]*?\}\s*catch\s*\(err\)\s*\{[\s\S]*?return;\s*\}/,
  );
  assert.ok(blockMatch, "CSPRNG handshakeToken fail-closed block must exist");

  // 1) randomUUID 不在時は getRandomValues で 32 文字 hex トークンを生成
  const fallbackCtx = {
    Uint8Array,
    Array,
    Error,
    crypto: {
      getRandomValues(arr) {
        for (let i = 0; i < arr.length; i += 1) arr[i] = i;
        return arr;
      },
    },
    timer: 1,
    clearTimeout() {},
    disposeFrame() {},
    rejectOnce() {},
  };
  const fallbackToken = vm.runInNewContext(
    `(() => {\n${blockMatch[0]}\nreturn handshakeToken;\n})()`,
    fallbackCtx,
  );
  assert.match(fallbackToken, /^[0-9a-f]{32}$/);

  // 2) CSPRNG 不在時は timer 解除 + disposeFrame + rejectOnce で fail-closed 中止
  let cleared = false;
  let disposed = false;
  let rejectedErr = null;
  const noCryptoCtx = {
    Uint8Array,
    Array,
    Error,
    crypto: undefined,
    timer: 42,
    clearTimeout(t) {
      if (t === 42) cleared = true;
    },
    disposeFrame() {
      disposed = true;
    },
    rejectOnce(err) {
      rejectedErr = err;
    },
  };
  const noCryptoResult = vm.runInNewContext(
    `(() => {\n${blockMatch[0]}\nreturn "SHOULD_NOT_REACH";\n})()`,
    noCryptoCtx,
  );
  assert.equal(noCryptoResult, undefined);
  assert.equal(cleared, true);
  assert.equal(disposed, true);
  assert.ok(rejectedErr instanceof Error);
});

test("テーマのバイナリとファイル名は IPC が扱える JSON で欠損なく送信する", async () => {
  const app = setup();
  const api = app.createPluginAPI({ id: "demo", permissions: ["theme"] });
  const bytes = Uint8Array.from({ length: 50003 }, (_, i) => i % 256);
  const part = bytes.subarray(2, bytes.length - 1);
  const expected = Buffer.from(part).toString("base64");
  const calls = [];
  app.request = async (url, init) => {
    calls.push(url);
    assert.equal(init.method, "POST");
    assert.equal(init.headers["Content-Type"], "application/json");
    assert.equal(init.headers["X-Filename"], undefined);
    assert.deepEqual(JSON.parse(init.body), { filename: "背景.png", dataBase64: expected });
    return response({ ok: true });
  };
  const fallback = part.slice();
  fallback.toBase64 = undefined;
  for (const data of [part, part.slice().buffer, expected, fallback]) {
    await api.theme.uploadMedia("Banner", "背景.png", data);
  }
  await assert.rejects(api.theme.uploadMedia("banner", "背景.png", new Uint8Array()), /binary data/);
  assert.deepEqual(calls, Array(4).fill("/api/plugins/demo/media/banner"));
});

test("安全モードの表示は固定で、解除操作を提供しない", () => {
  const app = setup();
  app.applyMcpStatusToDom({ enabled: true, mcpR18Mode: "off" });
  const badge = app.get("kp-mcp-r18-badge");
  const hint = app.get("kp-mcp-r18-hint");
  assert.ok(badge.textContent && hint.textContent);
  const safeText = [badge.textContent, hint.textContent];
  app.applyMcpStatusToDom({ enabled: true, mcpR18Mode: "persistent" });
  assert.deepEqual([badge.textContent, hint.textContent], safeText);
  assert.doesNotMatch(source, /kp-mcp-r18-toggle|kp-mcp-r18-modal/);
});
