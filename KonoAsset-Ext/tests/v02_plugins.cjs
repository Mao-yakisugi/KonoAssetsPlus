const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const ROOT = path.resolve(__dirname, "..");
const BUNDLED_DIR = path.join(ROOT, "bundled_plugins");
const ALLOWED_PERMS = new Set(["ui:settings", "toast", "i18n", "storage", "assets:read"]);
const FORBIDDEN_EXT = new Set([".py", ".pyw", ".pyc", ".exe", ".bat", ".cmd", ".ps1", ".vbs", ".sh", ".dll", ".so", ".dylib", ".msi"]);
const V02_PLUGINS = [
  "official-license-credits",
  "official-github-importer",
  "official-site-templates",
  "official-unused-assets",
  "official-update-diff-view",
];

function makeFakeElement(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    className: "",
    textContent: "",
    value: "",
    type: "",
    placeholder: "",
    checked: false,
    readOnly: false,
    style: {},
    children: [],
    listeners: {},
    append(...nodes) { this.children.push(...nodes); },
    appendChild(node) { this.children.push(node); return node; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    click() { (this.listeners.click || []).forEach((fn) => fn()); },
  };
  return el;
}

const pack = JSON.parse(fs.readFileSync(path.join(BUNDLED_DIR, "pack.json"), "utf8"));
assert.match(pack.version, /^\d+\.\d+\.\d+$/);

const sampleAssets = [
  {
    id: "asset-1",
    assetType: "AvatarWearable",
    category: "衣装",
    supportedAvatars: ["Shinano"],
    createdAt: "2024-01-01T00:00:00Z",
    description: {
      name: "Sample Outfit <script>alert(1)</script>",
      creator: "Alice",
      tags: ["衣装", "かわいい"],
      memo: "",
      boothItemId: 123456,
    },
    extra: { booth_shop_url: "https://booth.pm/ja/items/123456" },
    license: { allow_commercial: "ok", allow_modify: "ok", allow_redistribute: "ng", require_credit: "required" },
    meta: { source: "booth", price: 1500, currency: "JPY" },
  },
  {
    id: "asset-2",
    assetType: "AvatarWearable",
    category: "",
    supportedAvatars: [],
    description: { name: "Sample Outfit <script>alert(1)</script>", creator: "Bob", tags: [], memo: "", boothItemId: 123456 },
    meta: null,
  },
];

let passed = 0;

for (const id of V02_PLUGINS) {
  assert.ok(pack.plugins[id], `pack.json missing ${id}`);
  const dir = path.join(BUNDLED_DIR, id);
  const files = fs.readdirSync(dir);
  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    assert.ok(!FORBIDDEN_EXT.has(ext), `Forbidden extension ${f} in ${id}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  assert.equal(manifest.id, id);
  assert.match(manifest.id, /^[a-z0-9][a-z0-9_-]{1,48}$/);
  assert.ok(manifest.name && manifest.version && manifest.injects && manifest.injects.renderer);
  for (const perm of manifest.permissions) {
    assert.ok(ALLOWED_PERMS.has(perm), `Unexpected permission ${perm} in ${id}`);
  }

  const code = fs.readFileSync(path.join(dir, "renderer.js"), "utf8");
  assert.ok(!/\.innerHTML\s*=/.test(code), `innerHTML forbidden in ${id}`);
  assert.ok(!/\bfetch\s*\(/.test(code), `fetch() forbidden in ${id}`);

  // Run inside vm matching KonoAsset-Ext plugin-frame.js API contract
  const store = new Map();
  let lang = "ja";
  let langHandler = null;
  let disposeFn = null;
  let panel = null;
  const toasts = [];
  const api = {
    id,
    version: manifest.version,
    permissions: Object.freeze(manifest.permissions.slice()),
    toast(msg, tone) { toasts.push({ msg, tone }); },
    i18n: {
      getLang() { return lang; },
      onLangChange(cb) { langHandler = cb; return () => { langHandler = null; }; },
    },
    storage: {
      async get(k) { return store.get(k); },
      async set(k, v) {
        if (v === null) store.delete(k);
        else store.set(k, v);
      },
    },
    assets: {
      async list() {
        if (!manifest.permissions.includes("assets:read")) throw new Error("Permission denied");
        return sampleAssets;
      },
    },
    ui: {
      registerSettingsPanel(p) { panel = p; },
    },
    dispose(fn) { disposeFn = fn; },
  };

  vm.runInNewContext(code, {
    api,
    document: { createElement: makeFakeElement },
    URL,
    Blob,
    TextEncoder,
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout,
    Date,
    Math,
    console,
  });

  assert.ok(panel && typeof panel.render === "function", `Panel not registered in ${id}`);
  const rootEl = makeFakeElement("div");

  // Render across all 5 languages
  (async () => {
    await panel.render(rootEl);
    assert.ok(rootEl.children.length > 0, `${id} rendered empty DOM`);
    for (const nextLang of ["en", "ko", "zh-CN", "zh-TW", "ja"]) {
      lang = nextLang;
      if (langHandler) langHandler(nextLang);
    }
    assert.ok(typeof disposeFn === "function", `${id} must register dispose handler`);
    disposeFn();
    assert.equal(langHandler, null, `${id} must unsubscribe onLangChange on dispose`);
  })();
  passed++;
}

setTimeout(() => {
  console.log(`PASS: ${passed}/${V02_PLUGINS.length} official v0.2 plugins verified`);
}, 50);
