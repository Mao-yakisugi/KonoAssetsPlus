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

test("official plugins #2/#3/#7/#8/#9/#10 regressions: storage failure protection, malformed history, diff target consistency, site template auto-update, 1000 ignore limit, pipe tag diff", async () => {
  // #2: 4 official plugins must NOT overwrite existing storage when api.storage.get throws
  async function runPluginVm(relPath, api) {
    const code = fs.readFileSync(path.join(BUNDLED_DIR, relPath), "utf8");
    let panel = null;
    const wrappedApi = {
      ...api,
      i18n: { getLang: () => "ja", onLangChange: () => () => {} },
      dispose: () => {},
      ui: {
        ...(api.ui || {}),
        registerSettingsPanel: (p) => { panel = p; },
      },
    };
    vm.runInNewContext(code, {
      api: wrappedApi,
      document: { createElement: makeFakeElement, createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }) },
      URL,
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
    return root;
  }

  // #2-A & #9: official-unused-assets
  {
    let failGet = true;
    let stored = { ignored: ["a-1", "a-2"], staleDays: 90 };
    let setCalls = 0;
    const toasts = [];
    const root = await runPluginVm("official-unused-assets/renderer.js", {
      id: "official-unused-assets",
      toast: (msg, tone) => toasts.push({ msg, tone }),
      storage: {
        get: async () => {
          if (failGet) throw new Error("storage down");
          return JSON.parse(JSON.stringify(stored));
        },
        set: async (_k, v) => {
          setCalls += 1;
          stored = JSON.parse(JSON.stringify(v));
        },
      },
      assets: {
        list: async () => [
          { id: "a-1", description: { name: "One", tags: [] } },
          { id: "a-3", description: { name: "Three", tags: [] } },
        ],
      },
    });
    const daysInput = findAll(root, (n) => n.tagName === "INPUT" && n.type === "number")[0];
    assert.equal(daysInput.disabled, true, "days input must be disabled when storage.get fails");
    daysInput.value = "30";
    await daysInput.listeners.change[0]();
    assert.equal(setCalls, 0, "unused-assets must NOT write when storage.get failed");
    assert.deepEqual(stored, { ignored: ["a-1", "a-2"], staleDays: 90 });

    // Retry reload recovers settings and allows saving while preserving existing ignores
    failGet = false;
    const retryBtn = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "再読み込み")[0];
    assert.ok(retryBtn, "unused-assets must show reload button on storage error");
    await retryBtn.listeners.click[0]();
    const daysAfter = findAll(root, (n) => n.tagName === "INPUT" && n.type === "number")[0];
    assert.equal(daysAfter.disabled, false);
    assert.equal(daysAfter.value, "90");
    daysAfter.value = "30";
    await daysAfter.listeners.change[0]();
    assert.equal(setCalls, 1);
    assert.deepEqual(stored, { ignored: ["a-1", "a-2"], staleDays: 30 });
  }

  // #9: 1,001st ignored asset must be blocked with notification and keep item visible
  {
    const initialIgnored = Array.from({ length: 1000 }, (_, i) => `old-${i}`);
    let stored = { ignored: initialIgnored.slice(), staleDays: 180 };
    let setCalls = 0;
    const toasts = [];
    const root = await runPluginVm("official-unused-assets/renderer.js", {
      id: "official-unused-assets",
      toast: (msg, tone) => toasts.push({ msg, tone }),
      storage: {
        get: async () => JSON.parse(JSON.stringify(stored)),
        set: async (_k, v) => {
          setCalls += 1;
          stored = JSON.parse(JSON.stringify(v));
        },
      },
      assets: {
        list: async () => [{ id: "extra-1001", description: { name: "Extra Asset", tags: [] } }],
      },
    });
    const ignBtn = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "整理済み(除外)")[0];
    assert.ok(ignBtn);
    await ignBtn.listeners.click[0]();
    assert.equal(setCalls, 0, "1,001st ignore must not write truncated list");
    assert.ok(toasts.some((t) => t.tone === "error"), "1,001st ignore must show error toast");
    assert.equal(
      findAll(root, (n) => n.className === "oua-item").length,
      1,
      "1,001st candidate must remain visible in UI when rejected",
    );
  }

  // #2-B & #8: official-site-templates
  {
    let failGet = true;
    let stored = [{ id: "existing", label: "existing", hosts: ["existing.example"], currency: "JPY", category: "衣装" }];
    let setCalls = 0;
    const toasts = [];
    const root = await runPluginVm("official-site-templates/renderer.js", {
      id: "official-site-templates",
      toast: (msg, tone) => toasts.push({ msg, tone }),
      storage: {
        get: async () => {
          if (failGet) throw new Error("storage down");
          return JSON.parse(JSON.stringify(stored));
        },
        set: async (_k, v) => {
          setCalls += 1;
          stored = JSON.parse(JSON.stringify(v));
        },
      },
    });
    const addBtn = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "テンプレート追加")[0];
    assert.equal(addBtn.disabled, true, "add template must be disabled when storage.get fails");
    await addBtn.listeners.click[0]();
    assert.equal(setCalls, 0, "site-templates must NOT overwrite existing custom templates on load failure");
    assert.equal(stored.length, 1);

    // Retry reload recovers existing template and appends new one without losing old
    failGet = false;
    const retryBtn = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "再読み込み")[0];
    await retryBtn.listeners.click[0]();
    const inputs = findAll(root, (n) => n.tagName === "INPUT");
    const idIn = inputs[inputs.length - 2];
    const hostIn = inputs[inputs.length - 1];
    idIn.value = "newshop";
    hostIn.value = "newshop.example";
    const addBtn2 = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "テンプレート追加")[0];
    await addBtn2.listeners.click[0]();
    assert.equal(setCalls, 1);
    assert.equal(stored.length, 2, "existing custom template must be preserved after reload + add");

    // #8: auto-detect updates currency & category across fantia.jp -> sketchfab.com -> itch.io when untouched
    const detectAndRead = (url) => {
      const urlIn = findAll(root, (n) => n.tagName === "INPUT")[0];
      urlIn.value = url;
      urlIn.listeners.input[0]();
      const bDetect = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "自動判別")[0];
      bDetect.listeners.click[0]();
      const outArea = findAll(root, (n) => n.tagName === "TEXTAREA")[0];
      return JSON.parse(outArea.value);
    };
    const p1 = detectAndRead("https://fantia.jp/products/123");
    assert.equal(p1.meta.currency, "JPY");
    assert.equal(p1.category, "衣装");
    const p2 = detectAndRead("https://sketchfab.com/3d-models/test");
    assert.equal(p2.meta.currency, "USD");
    assert.equal(p2.category, "ワールド");
    const p3 = detectAndRead("https://creator.itch.io/tool");
    assert.equal(p3.meta.currency, "USD");
    assert.equal(p3.category, "ツール");

    // Manual edit on currency must be preserved on next auto-detect
    const allInputs = findAll(root, (n) => n.tagName === "INPUT");
    const currencyIn = allInputs[4];
    currencyIn.value = "EUR";
    currencyIn.listeners.input[0]();
    const p4 = detectAndRead("https://fantia.jp/products/456");
    assert.equal(p4.meta.currency, "EUR", "manually edited currency must not be overwritten");
    assert.equal(p4.category, "衣装", "untouched category still updates");
  }

  // #2-C: official-github-importer
  {
    let failGet = true;
    let stored = { name: "SavedDraft", creator: "owner", version: "v1.0", license: "MIT", assetType: "OtherAsset", tags: "shop:github", url: "", rawJson: "", releaseAssets: [] };
    let setCalls = 0;
    const root = await runPluginVm("official-github-importer/renderer.js", {
      id: "official-github-importer",
      toast: () => {},
      storage: {
        get: async () => {
          if (failGet) throw new Error("storage down");
          return JSON.parse(JSON.stringify(stored));
        },
        set: async (_k, v) => {
          setCalls += 1;
          stored = JSON.parse(JSON.stringify(v));
        },
      },
    });
    const bSave = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "下書き保存")[0];
    assert.equal(bSave.disabled, true);
    await bSave.listeners.click[0]();
    assert.equal(setCalls, 0, "github-importer must NOT overwrite draft on load failure");
    assert.equal(stored.name, "SavedDraft");

    failGet = false;
    const retryBtn = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "再読み込み")[0];
    await retryBtn.listeners.click[0]();
    const bSave2 = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "下書き保存")[0];
    assert.equal(bSave2.disabled, false);
    await bSave2.listeners.click[0]();
    assert.equal(setCalls, 1);
    assert.equal(stored.name, "SavedDraft");
  }

  // #2-D: official-license-credits
  {
    let failGet = true;
    let stored = { format: "csv", header: "CustomHeader", footer: "CustomFooter" };
    let setCalls = 0;
    const root = await runPluginVm("official-license-credits/renderer.js", {
      id: "official-license-credits",
      toast: () => {},
      storage: {
        get: async () => {
          if (failGet) throw new Error("storage down");
          return JSON.parse(JSON.stringify(stored));
        },
        set: async (_k, v) => {
          setCalls += 1;
          stored = JSON.parse(JSON.stringify(v));
        },
      },
      assets: { list: async () => [] },
    });
    const bSave = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "設定保存")[0];
    assert.equal(bSave.disabled, true);
    await bSave.listeners.click[0]();
    assert.equal(setCalls, 0, "license-credits must NOT overwrite prefs on load failure");
    assert.equal(stored.format, "csv");

    failGet = false;
    const retryBtn = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "再読み込み")[0];
    await retryBtn.listeners.click[0]();
    const bSave2 = findAll(root, (n) => n.tagName === "BUTTON" && n.textContent === "設定保存")[0];
    assert.equal(bSave2.disabled, false);
    await bSave2.listeners.click[0]();
    assert.equal(setCalls, 1);
    assert.equal(stored.format, "csv");
    assert.equal(stored.header, "CustomHeader");
  }

  // #3, #7, #10: official-update-diff-view
  {
    // #3-A: malformed generation ({at, items: null}) blocks save/compare without dropping it
    let setCalls = 0;
    const badGen = [
      { at: "2026-12-01T00:00:00.000Z", items: [{ id: "1", name: "A", cat: "", tags: [], avatars: [], ver: "" }] },
      { at: "2026-11-01", items: null },
    ];
    const rootBadGen = await runPluginVm("official-update-diff-view/renderer.js", {
      id: "official-update-diff-view",
      toast: () => {},
      storage: {
        get: async () => JSON.parse(JSON.stringify(badGen)),
        set: async () => { setCalls += 1; },
      },
      assets: { list: async () => [{ id: "1", description: { name: "A", tags: [] }, supportedAvatars: [] }] },
    });
    const bSaveBad = findAll(rootBadGen, (n) => n.tagName === "BUTTON" && n.textContent === "現在をスナップショット保存")[0];
    const bCmpBad = findAll(rootBadGen, (n) => n.tagName === "BUTTON" && n.textContent === "差分比較")[0];
    assert.equal(bSaveBad.disabled, true);
    assert.equal(bCmpBad.disabled, true);
    await bSaveBad.listeners.click[0]();
    assert.equal(setCalls, 0, "malformed generation must not be silently dropped on save");

    // #3-B: item missing tags/avatars must not throw TypeError on compare; blocks safely
    const badItem = [
      { at: "2026-12-01T00:00:00.000Z", items: [{ id: "1", name: "A", cat: "", ver: "" }] },
    ];
    const rootBadItem = await runPluginVm("official-update-diff-view/renderer.js", {
      id: "official-update-diff-view",
      toast: () => {},
      storage: {
        get: async () => JSON.parse(JSON.stringify(badItem)),
        set: async () => { setCalls += 1; },
      },
      assets: { list: async () => [{ id: "1", description: { name: "A", tags: ["x"] }, supportedAvatars: [] }] },
    });
    assert.equal(
      findAll(rootBadItem, (n) => n.tagName === "BUTTON" && n.textContent === "差分比較")[0].disabled,
      true,
      "missing tags/avatars in snapshot item must block compare instead of throwing",
    );

    // #7 & #10: diff consistency across snapshot save + selector change, and pipe-containing tag diff
    let snaps = [
      {
        at: "2026-12-01T00:00:00.000Z",
        items: [{ id: "1", name: "Old", cat: "", tags: ["a|b"], avatars: [], ver: "" }],
      },
    ];
    let copiedText = "";
    const rootGood = await runPluginVm("official-update-diff-view/renderer.js", {
      id: "official-update-diff-view",
      toast: () => {},
      ui: { copyText: async (txt) => { copiedText = txt; } },
      storage: {
        get: async () => JSON.parse(JSON.stringify(snaps)),
        set: async (_k, v) => { snaps = JSON.parse(JSON.stringify(v)); },
      },
      assets: {
        list: async () => [{ id: "1", description: { name: "New", tags: ["a", "b"] }, supportedAvatars: [] }],
      },
    });
    const bCmp1 = findAll(rootGood, (n) => n.tagName === "BUTTON" && n.textContent === "差分比較")[0];
    await bCmp1.listeners.click[0]();
    const modRows1 = findAll(rootGood, (n) => typeof n.className === "string" && n.className.includes("oud-mod"));
    assert.equal(modRows1.length, 1);
    assert.ok(modRows1[0].textContent.includes("Old -> New"));
    assert.ok(modRows1[0].textContent.includes("tags"), "pipe-containing tag ['a|b'] -> ['a','b'] must be detected");

    // Save snapshot -> stale diff must be invalidated & copy disabled until re-compared
    const bSaveGood = findAll(rootGood, (n) => n.tagName === "BUTTON" && n.textContent === "現在をスナップショット保存")[0];
    await bSaveGood.listeners.click[0]();
    const bCopyAfterSave = findAll(rootGood, (n) => n.tagName === "BUTTON" && n.textContent === "差分Markdownコピー")[0];
    assert.equal(bCopyAfterSave.disabled, true, "copy must be disabled after snapshot save until re-compared");
    assert.equal(
      findAll(rootGood, (n) => typeof n.className === "string" && n.className.includes("oud-mod")).length,
      0,
      "stale Old->New row must not remain after snapshot save",
    );

    // Switch old selector to the newly saved snapshot and compare -> 0 changes
    const oldSel = findAll(rootGood, (n) => n.tagName === "SELECT")[0];
    oldSel.value = oldSel.children[0].value;
    oldSel.listeners.change[0]();
    const bCmp2 = findAll(rootGood, (n) => n.tagName === "BUTTON" && n.textContent === "差分比較")[0];
    await bCmp2.listeners.click[0]();
    const bCopyFinal = findAll(rootGood, (n) => n.tagName === "BUTTON" && n.textContent === "差分Markdownコピー")[0];
    assert.equal(bCopyFinal.disabled, false);
    await bCopyFinal.listeners.click[0]();
    assert.ok(copiedText.includes("## 変更 (0)"), "copied markdown must match 0 changes for newly saved snapshot");
  }
});
