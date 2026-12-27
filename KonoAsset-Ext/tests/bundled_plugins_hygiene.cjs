"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const BUNDLED_DIR = path.resolve(__dirname, "../bundled_plugins");

function makeFakeElement(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    id: "",
    className: "",
    textContent: "",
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
