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
    changeLanguage, saveSettings, refreshBridgeStatus, refreshBundledPackPanel,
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
