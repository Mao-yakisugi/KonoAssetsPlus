"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const BUNDLED_DIR = path.resolve(__dirname, "../bundled_plugins");

function makeFakeElement(tag) {
  let _text = "";
  const el = {
    tagName: String(tag).toUpperCase(),
    id: "",
    className: "",
    get textContent() { return _text; },
    set textContent(v) {
      _text = String(v ?? "");
      this.children.length = 0;
    },
    value: "",
    type: "",
    placeholder: "",
    title: "",
    accept: "",
    min: "",
    max: "",
    step: "",
    checked: false,
    disabled: false,
    selected: false,
    readOnly: false,
    dataset: {},
    style: {},
    children: [],
    listeners: {},
    get firstChild() { return this.children[0] || null; },
    append(...nodes) { this.children.push(...nodes); },
    appendChild(node) { this.children.push(node); return node; },
    removeChild(node) {
      const i = this.children.indexOf(node);
      if (i >= 0) this.children.splice(i, 1);
      return node;
    },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    click() { (this.listeners.click || []).forEach((fn) => fn({ preventDefault() {} })); },
  };
  return el;
}

function findById(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children || []) {
    const hit = findById(child, id);
    if (hit) return hit;
  }
  return null;
}

test("All bundled plugins avoid innerHTML/outerHTML/insertAdjacentHTML/fetch and unsafe Object.assign(state, saved)", () => {
  const pack = JSON.parse(fs.readFileSync(path.join(BUNDLED_DIR, "pack.json"), "utf8"));
  const ids = Object.keys(pack.plugins);
  assert.ok(ids.length >= 10, "Expected at least 10 bundled plugins in pack.json");

  for (const id of ids) {
    const code = fs.readFileSync(path.join(BUNDLED_DIR, id, "renderer.js"), "utf8");
    assert.doesNotMatch(code, /\.innerHTML\s*=/, `${id} must not use innerHTML`);
    assert.doesNotMatch(code, /\.outerHTML\s*=/, `${id} must not use outerHTML`);
    assert.doesNotMatch(code, /\.insertAdjacentHTML\s*\(/, `${id} must not use insertAdjacentHTML`);
    assert.doesNotMatch(code, /\bfetch\s*\(/, `${id} must not call fetch() directly`);
    assert.doesNotMatch(code, /Object\.assign\s*\(\s*(?:defaultState\(\)|state)\s*,\s*saved\s*\)/, `${id} must sanitize saved state explicitly`);
  }
});

test("official-theme-pack registers onLangChange once across redraws and cleans up on dispose", async () => {
  const code = fs.readFileSync(path.join(BUNDLED_DIR, "official-theme-pack/renderer.js"), "utf8");
  let langListeners = 0;
  let unsubscribed = 0;
  let disposeCb = null;
  let panel = null;

  const api = {
    id: "official-theme-pack",
    i18n: {
      getLang: () => "ja",
      onLangChange: () => {
        langListeners += 1;
        return () => { unsubscribed += 1; };
      },
    },
    storage: { get: async () => null, set: async () => {} },
    theme: { listMedia: async () => ({}), set: async () => {} },
    toast: () => {},
    dispose: (cb) => { disposeCb = cb; },
    ui: { registerSettingsPanel: (p) => { panel = p; } },
  };

  vm.runInNewContext(code, {
    api,
    document: { createElement: makeFakeElement, createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }) },
    setTimeout,
    clearTimeout,
    Object,
    Array,
    Set,
    Number,
    Math,
    Date,
  });

  assert.ok(panel && typeof panel.render === "function");
  assert.ok(typeof disposeCb === "function", "official-theme-pack must register api.dispose");

  const root = makeFakeElement("div");
  await panel.render(root);
  assert.equal(langListeners, 1, "onLangChange should register exactly once on render");

  // Trigger redraw via reset button and confirm listener count does not grow
  const resetBtn = findById(root, "otp-reset-all");
  assert.ok(resetBtn, "reset button should exist");
  await resetBtn.listeners.click[0]();
  assert.equal(langListeners, 1, "redraw must not leak additional onLangChange listeners");

  disposeCb();
  assert.equal(unsubscribed, 1, "dispose must unsubscribe onLangChange");
});

test("official-booth-tag-dictionary sanitizes poisoned boothCache and renders tabs safely", async () => {
  const code = fs.readFileSync(path.join(BUNDLED_DIR, "official-booth-tag-dictionary/renderer.js"), "utf8");
  let panel = null;
  const store = new Map([
    [
      "booth_tag_cache_v1",
      JSON.parse('{"123456":{"title":"Dress","tags":["ゴシック衣装"]},"__proto__":{"polluted":true},"bad_key":{"title":"x"}}'),
    ],
  ]);

  const api = {
    id: "official-booth-tag-dictionary",
    toast: () => {},
    storage: {
      get: async (k) => store.get(k),
      set: async (k, v) => store.set(k, v),
    },
    assets: {
      list: async () => [
        { id: "a1", description: { name: "Dress", tags: ["liltoon", "PB対応"], boothItemId: 123456 } },
      ],
      fetchBoothTags: async () => ({ items: [], fetchedCount: 0, errorCount: 0 }),
      bulkUpdate: async () => ({ updatedCount: 1, changes: [] }),
    },
    ui: { registerSettingsPanel: (p) => { panel = p; } },
  };

  vm.runInNewContext(code, {
    api,
    document: { createElement: makeFakeElement, createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }) },
    Object,
    Array,
    Set,
    Map,
    Number,
    Math,
    Date,
  });

  const root = makeFakeElement("div");
  await panel.render(root);
  assert.equal(({}).polluted, undefined, "Object.prototype must not be polluted");

  const presetBtn = findById(root, "btd-load-presets");
  assert.ok(presetBtn, "preset button must render");
  await presetBtn.listeners.click[0]();
  const savedEntries = store.get("booth_tag_dict_v1");
  assert.ok(Array.isArray(savedEntries) && savedEntries.length >= 6, "VRChat presets should be saved");
});

test("official-github-importer ignores __proto__, constructor, prototype, and unknown keys in saved state", async () => {
  const code = fs.readFileSync(path.join(BUNDLED_DIR, "official-github-importer/renderer.js"), "utf8");
  let panel = null;
  const poisoned = JSON.parse(
    '{"name":"MyTool","url":"https://github.com/org/repo","__proto__":{"pollutedGhi":true},"constructor":{"prototype":{"pollutedGhi2":true}},"unknownKey":"drop-me","releaseAssets":[{"name":"tool.unitypackage","size":123,"downloadUrl":"javascript:alert(1)"}]}'
  );

  const api = {
    id: "official-github-importer",
    i18n: { getLang: () => "ja", onLangChange: () => () => {} },
    toast: () => {},
    dispose: () => {},
    storage: { get: async () => poisoned, set: async () => {} },
    ui: { registerSettingsPanel: (p) => { panel = p; } },
  };

  vm.runInNewContext(code, {
    api,
    document: { createElement: makeFakeElement, createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }) },
    URL,
    Blob,
    TextEncoder,
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout,
    Object,
    Array,
    Set,
    Number,
    Math,
    Date,
  });

  const root = makeFakeElement("div");
  await panel.render(root);
  assert.equal(({}).pollutedGhi, undefined, "Object.prototype must not be polluted");
  assert.equal(({}).pollutedGhi2, undefined, "Object.prototype must not be polluted via constructor");
});

function findAll(node, pred, out = []) {
  if (!node || typeof node !== "object") return out;
  if (pred(node)) out.push(node);
  for (const ch of node.children || []) findAll(ch, pred, out);
  return out;
}

test("official-update-diff-view protects existing snapshots on storage/assets/save errors", async () => {
  const code = fs.readFileSync(path.join(BUNDLED_DIR, "official-update-diff-view/renderer.js"), "utf8");
  const make60Assets = () =>
    Array.from({ length: 60 }, (_, i) => ({
      id: `a-${i}`,
      category: "Tops",
      description: { name: `Asset ${i}`, tags: ["blue"] },
      supportedAvatars: [],
      meta: { version: "1.0" },
    }));
  const make6Snapshots = () =>
    Array.from({ length: 6 }, (_, g) => ({
      at: `2026-12-2${g}T00:00:00.000Z`,
      items: make60Assets().map((a) => ({
        id: a.id,
        name: a.description.name,
        cat: a.category,
        tags: a.description.tags,
        avatars: [],
        ver: "1.0",
      })),
    }));

  async function mountScenario({ failGet = false, failList = false, failSet = false, emptyList = false } = {}) {
    let savedHistory = make6Snapshots();
    let setCalls = 0;
    let shouldFailGet = failGet;
    let shouldFailList = failList;
    let shouldFailSet = failSet;
    let returnEmptyList = emptyList;
    const toasts = [];
    let panel = null;

    const api = {
      id: "official-update-diff-view",
      i18n: { getLang: () => "ja", onLangChange: () => () => {} },
      toast: (msg, tone) => toasts.push({ msg, tone }),
      dispose: () => {},
      storage: {
        get: async () => {
          if (shouldFailGet) throw new Error("storage get failed");
          return JSON.parse(JSON.stringify(savedHistory));
        },
        set: async (_k, v) => {
          setCalls += 1;
          if (shouldFailSet) throw new Error("storage set failed");
          savedHistory = JSON.parse(JSON.stringify(v));
        },
      },
      assets: {
        list: async () => {
          if (shouldFailList) throw new Error("assets list failed");
          return returnEmptyList ? [] : make60Assets();
        },
      },
      ui: { registerSettingsPanel: (p) => { panel = p; } },
    };

    vm.runInNewContext(code, {
      api,
      document: { createElement: makeFakeElement, createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }) },
      TextEncoder,
      Object,
      Array,
      Set,
      Map,
      Number,
      Math,
      Date,
      JSON,
    });

    const root = makeFakeElement("div");
    await panel.render(root);
    return {
      root,
      toasts,
      getSavedHistory: () => savedHistory,
      getSetCalls: () => setCalls,
      setFlags: (f) => {
        if ("failGet" in f) shouldFailGet = f.failGet;
        if ("failList" in f) shouldFailList = f.failList;
        if ("failSet" in f) shouldFailSet = f.failSet;
        if ("emptyList" in f) returnEmptyList = f.emptyList;
      },
      findButton: (label) => findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === label)[0] || null,
      getDelRows: () => findAll(root, (n) => String(n.className).includes("oud-del")),
      getSelects: () => findAll(root, (n) => n.tagName === "SELECT"),
    };
  }

  // Case 1: 履歴取得失敗 -> 保存は無効化され、強制クリックしても保存要求 0 回・既存 6 世代が完全保持される
  {
    const sc = await mountScenario({ failGet: true });
    const bSave = sc.findButton("現在をスナップショット保存");
    assert.ok(bSave, "save button exists");
    assert.equal(bSave.disabled, true, "save button must be disabled while history load failed");
    await bSave.listeners.click[0]();
    assert.equal(sc.getSetCalls(), 0, "storage.set must NOT be called when history failed to load");
    assert.equal(sc.getSavedHistory().length, 6, "all 6 existing snapshots must remain intact");

    // 再読み込みで復旧すると保存が可能になり、既存 5 世代 + 新 1 世代 = 6 世代になる
    sc.setFlags({ failGet: false });
    const bRetry = sc.findButton("再読み込み");
    assert.ok(bRetry, "reload button must be shown in error banner");
    await bRetry.listeners.click[0]();
    const bSaveAfter = sc.findButton("現在をスナップショット保存");
    assert.equal(bSaveAfter.disabled, false, "save button re-enables after successful reload");
    await bSaveAfter.listeners.click[0]();
    assert.equal(sc.getSetCalls(), 1);
    assert.equal(sc.getSavedHistory().length, 6);
    assert.equal(sc.getSavedHistory()[0].items.length, 60);
  }

  // Case 2: 一覧取得失敗 -> 比較で 60 件削除を出さず、保存も中止（保存要求 0 回・空世代を増やさない）
  {
    const sc = await mountScenario({ failList: true });
    const bCmp = sc.findButton("差分比較");
    await bCmp.listeners.click[0]();
    assert.equal(sc.getDelRows().length, 0, "assets.list failure must NOT show 60 deleted rows");
    assert.ok(sc.toasts.some((t) => t.tone === "error"), "error toast must be shown on assets.list failure");

    const bSave = sc.findButton("現在をスナップショット保存");
    await bSave.listeners.click[0]();
    assert.equal(sc.getSetCalls(), 0, "storage.set must NOT be called when assets.list fails");
    assert.equal(sc.getSavedHistory().length, 6);
    assert.equal(sc.getSavedHistory()[0].items.length, 60);

    // 取得成功で本当に 0 件だった場合のみ 60 件削除の差分が表示される
    sc.setFlags({ failList: false, emptyList: true });
    const bCmpRealEmpty = sc.findButton("差分比較");
    await bCmpRealEmpty.listeners.click[0]();
    assert.equal(sc.getDelRows().length, 60, "genuine empty list should report 60 removed items");
  }

  // Case 3: 保存だけ失敗 -> 未処理例外にならずエラー通知を表示し、画面側履歴も書き換わらない
  {
    const sc = await mountScenario({ failSet: true });
    const beforeTimestamps = sc.getSavedHistory().map((s) => s.at);
    const bSave = sc.findButton("現在をスナップショット保存");
    await bSave.listeners.click[0]();
    assert.equal(sc.getSetCalls(), 1);
    assert.ok(sc.toasts.some((t) => t.tone === "error"), "save failure must notify user with error toast");
    assert.deepEqual(
      sc.getSavedHistory().map((s) => s.at),
      beforeTimestamps,
      "saved history remains unchanged on storage.set failure",
    );
    const oldSelect = sc.getSelects()[0];
    assert.equal(oldSelect.children.length, 6, "UI snapshot list must not mutate when storage.set fails");
    assert.ok(
      oldSelect.children[0].textContent.startsWith("2026-12-20"),
      "UI snapshot head must remain the pre-save snapshot after storage.set failure",
    );
  }
});
