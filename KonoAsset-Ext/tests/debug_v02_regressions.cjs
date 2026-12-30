const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXT_DIR = path.join(__dirname, "..", "extension");

function createFakeElement(id = "", tag = "div", attrs = {}) {
  const classes = new Set((attrs.className || "").split(/\s+/).filter(Boolean));
  const listeners = new Map();
  const children = [];
  const attributes = { ...attrs };
  const dataset = { ...(attrs.dataset || {}) };
  let text = attrs.textContent || "";

  const el = {
    id,
    tagName: tag.toUpperCase(),
    dataset,
    value: attrs.value || "",
    checked: Boolean(attrs.checked),
    indeterminate: false,
    get className() { return Array.from(classes).join(" "); },
    set className(v) {
      classes.clear();
      String(v || "").split(/\s+/).filter(Boolean).forEach((n) => classes.add(n));
    },
    style: {
      setProperty() {},
      getPropertyValue() { return ""; },
      removeProperty() {},
    },
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return Boolean(force);
      },
      contains(name) { return classes.has(name); },
    },
    get textContent() { return text; },
    set textContent(v) { text = String(v ?? ""); },
    get children() { return children; },
    append(...nodes) {
      for (const n of nodes) {
        if (n && n.__isFragment) children.push(...n.children);
        else if (n != null) children.push(n);
      }
    },
    appendChild(node) {
      if (node && node.__isFragment) children.push(...node.children);
      else if (node != null) children.push(node);
      return node;
    },
    prepend(node) { children.unshift(node); },
    replaceChildren(...nodes) {
      children.length = 0;
      for (const n of nodes) {
        if (n && n.__isFragment) children.push(...n.children);
        else if (n != null) children.push(n);
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    click() {
      this.dispatchEvent("click", { target: this, preventDefault() {} });
    },
    getAttribute(name) { return attributes[name] ?? null; },
    setAttribute(name, val) { attributes[name] = String(val); },
    removeAttribute(name) { delete attributes[name]; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (typeof ch !== "object" || !ch) continue;
          if (
            (sel === ".asset-check" && ch.classList?.contains("asset-check")) ||
            (sel === ".asset-check:checked" && ch.classList?.contains("asset-check") && ch.checked) ||
            (sel === "tr.asset-row" && ch.tagName === "TR" && ch.classList?.contains("asset-row")) ||
            (sel === "[data-open-info]" && ch.dataset?.openInfo !== undefined) ||
            (sel === "[data-toggle-tags]" && ch.dataset?.toggleTags !== undefined) ||
            (sel === "[data-send-unity]" && ch.dataset?.sendUnity !== undefined)
          ) {
            out.push(ch);
          }
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    closest() { return null; },
    focus() {},
    remove() {},
    insertAdjacentElement() {},
  };
  return el;
}

test("Bug 01 & 06 & Spec A: dashboard scripts load in HTML order without ReferenceError, buttons work, topbar title tracks i18n, and query syntax filters assets", async () => {
  const html = fs.readFileSync(path.join(EXT_DIR, "dashboard.html"), "utf8");
  const scripts = [...html.matchAll(/<script\s+src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 8, "dashboard.html scripts must be discovered");
  assert.ok(
    scripts.indexOf("dashboard-ui.js") < scripts.indexOf("dashboard.js"),
    "reproduces HTML load order where dashboard-ui.js precedes dashboard.js",
  );

  const byId = new Map();
  const make = (id, tag = "div", attrs = {}) => {
    const el = createFakeElement(id, tag, attrs);
    if (id) byId.set(id, el);
    return el;
  };

  const sidebar = make("app-sidebar", "aside", { className: "open" });
  const backdrop = make("sidebar-backdrop", "div", { className: "open" });
  const bulkDrawer = make("bulk-drawer", "div", { className: "hidden" });
  const btnToggleBulk = make("btn-toggle-bulk", "button");
  const btnQuickImport = make("btn-quick-import", "button");
  const btnCloseBulk = make("btn-close-bulk", "button");
  const topbarTitle = make("topbar-page-title", "h2", { className: "hidden" });
  make("sidebar-asset-filters");
  make("topbar-assets");
  make("dash-lang-select", "select", { value: "ja" });
  make("filter-query", "input");
  make("filter-mode", "select", { value: "all" });
  make("filter-type", "select", { value: "" });
  make("sort-mode", "select", { value: "relevance" });

  const tabBackups = createFakeElement("", "button", {
    className: "tab",
    dataset: { tab: "backups" },
    "data-i18n": "dash.tab.backups",
    textContent: "バックアップ",
  });
  const tabBooth = createFakeElement("", "button", {
    className: "tab",
    dataset: { tab: "booth" },
    "data-i18n": "dash.tab.booth",
    textContent: "BOOTH 取り込み",
  });
  const tabOrganize = createFakeElement("", "button", {
    className: "tab active",
    dataset: { tab: "organize" },
    "data-i18n": "dash.tab.organize",
    textContent: "アセット一覧",
  });
  const tabs = [tabOrganize, tabBooth, tabBackups];
  const panels = [
    make("tab-organize", "section", { className: "panel" }),
    make("tab-booth", "section", { className: "panel hidden" }),
    make("tab-backups", "section", { className: "panel hidden" }),
  ];

  const dicts = {
    ja: JSON.parse(fs.readFileSync(path.join(EXT_DIR, "locales/ja.json"), "utf8")),
    en: JSON.parse(fs.readFileSync(path.join(EXT_DIR, "locales/en.json"), "utf8")),
    ko: JSON.parse(fs.readFileSync(path.join(EXT_DIR, "locales/ko.json"), "utf8")),
  };

  const doc = {
    documentElement: createFakeElement("", "html"),
    body: createFakeElement("", "body"),
    activeElement: null,
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, createFakeElement(id));
      return byId.get(id);
    },
    createElement(tag) { return createFakeElement("", tag); },
    createElementNS(_ns, tag) { return createFakeElement("", tag); },
    createDocumentFragment() {
      const frag = { __isFragment: true, children: [], appendChild(n) { this.children.push(n); return n; } };
      return frag;
    },
    createTextNode(t) { return { textContent: String(t) }; },
    querySelectorAll(sel) {
      if (sel === ".tab") return tabs;
      if (sel === "section.panel") return panels;
      if (sel === "[data-i18n]") return tabs;
      if (sel === ".asset-check" || sel === ".asset-check:checked") {
        return byId.get("assets-tbody")?.querySelectorAll(sel) || [];
      }
      return [];
    },
    querySelector(sel) {
      const m = sel.match(/^\.tab\[data-tab="([^"]+)"\]$/);
      if (m) return tabs.find((b) => b.dataset.tab === m[1]) || null;
      return null;
    },
    addEventListener() {},
  };

  let bulkUpdateRequests = 0;
  const ctx = {
    console,
    URL,
    URLSearchParams,
    Map,
    Set,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: (fn) => fn(),
    MutationObserver: class { observe() {} disconnect() {} },
    navigator: { language: "ja", userAgent: "Chrome" },
    location: { search: "?tab=backups&lang=en", pathname: "/dashboard.html", hash: "", origin: "http://127.0.0.1:18321" },
    history: { replaceState() {} },
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); },
    },
    document: doc,
    fetch: async (url, opts = {}) => {
      const s = String(url);
      const localeMatch = s.match(/locales\/([^/]+)\.json$/);
      if (localeMatch) {
        const d = dicts[localeMatch[1]] || dicts.ja;
        return { ok: true, status: 200, json: async () => d };
      }
      if (s.includes("/api/dashboard-session/status")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, authenticated: true }) };
      }
      if (s.includes("/api/assets/bulk-update")) {
        bulkUpdateRequests += 1;
        return { ok: true, status: 200, json: async () => ({ ok: true, updatedCount: 0, changes: [] }) };
      }
      if (s.includes("/api/assets/search")) {
        const parsedUrl = new URL(s, "http://127.0.0.1:18321");
        const body = opts.body ? JSON.parse(opts.body) : {};
        const qStr = String(parsedUrl.searchParams.get("q") || body.query || "").toLowerCase();
        const items = qStr.includes("file:blue.fbx") ? [{ id: "item-0" }, { id: "item-2" }] : [];
        return { ok: true, status: 200, json: async () => ({ ok: true, count: items.length, items }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, items: [], assets: [], groups: [], counts: {}, ui_lang: "en" }) };
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  // 全スクリプトを dashboard.html の記載順そのままに実行（Bug 01: ReferenceError が出ないこと）
  const vmCtx = vm.createContext(ctx);
  for (const rel of scripts) {
    const code = fs.readFileSync(path.join(EXT_DIR, rel), "utf8");
    vm.runInContext(code, vmCtx, { filename: rel });
  }

  // 非同期初期化（setLang + restoreUrlState）を待機
  await new Promise((r) => setTimeout(r, 60));

  // Bug 01: サイドバー背景クリック・一括編集・取り込みボタンがすべて反応する
  backdrop.click();
  assert.equal(sidebar.classList.contains("open"), false, "backdrop click closes mobile sidebar");
  assert.equal(backdrop.classList.contains("open"), false);

  assert.equal(bulkDrawer.classList.contains("hidden"), true);
  btnToggleBulk.click();
  assert.equal(bulkDrawer.classList.contains("hidden"), false, "bulk drawer opens on toggle click");
  btnCloseBulk.click();
  assert.equal(bulkDrawer.classList.contains("hidden"), true, "bulk drawer closes on close click");

  btnQuickImport.click();
  assert.equal(byId.get("tab-booth").classList.contains("hidden"), false, "quick import switches to booth tab");
  assert.equal(topbarTitle.textContent, dicts.en["dash.tab.booth"]);

  // Bug 06: タブ表示中に言語を韓国語へ切り替えると上部見出しも即時更新される
  vm.runInContext('switchTab("backups", false);', vmCtx);
  assert.equal(topbarTitle.textContent, dicts.en["dash.tab.backups"]);
  await vm.runInContext('window.KapI18n.setLang("ko");', vmCtx);
  assert.equal(topbarTitle.textContent, dicts.ko["dash.tab.backups"], "topbar page title updates on language change");

  // Spec A: ダッシュボード検索欄で tag:/-tag:/cat:/source:/複数語が動作する
  const sampleAssets = [
    {
      id: "1",
      assetType: "AvatarWearable",
      category: "Tops",
      description: { name: "Sky Hoodie", creator: "Alice", tags: ["Casual", "Winter"], boothItemId: 12345 },
      supportedAvatars: ["Shinano"],
      extra: { source: "booth" },
    },
    {
      id: "2",
      assetType: "AvatarWearable",
      category: "Hat",
      description: { name: "Sun Cap", creator: "Bob", tags: ["Summer"], boothItemId: null },
      supportedAvatars: [],
      extra: { source: "local" },
    },
  ];
  const runMatch = (asset, q) => vm.runInContext(
    `matchesOrganizeQuery(${JSON.stringify(asset)}, ${JSON.stringify(q)})`,
    vmCtx,
  );
  assert.equal(runMatch(sampleAssets[0], "Casual"), true);
  assert.equal(runMatch(sampleAssets[0], "tag:Casual"), true);
  assert.equal(runMatch(sampleAssets[0], "tag:Casual Sky"), true);
  assert.equal(runMatch(sampleAssets[0], "Sky -tag:Summer"), true);
  assert.equal(runMatch(sampleAssets[0], "Sky -tag:Winter"), false);
  assert.equal(runMatch(sampleAssets[0], "cat:Tops source:booth"), true);
  assert.equal(runMatch(sampleAssets[1], "tag:Casual"), false);
  assert.equal(runMatch(sampleAssets[1], "source:local hat"), true);

  // Re-audit #3: 画面検索（dashboard.html が読み込む search-query.js + dashboard-organize.js）と API 仕様の完全一致
  assert.ok(
    scripts.indexOf("search-query.js") >= 0 && scripts.indexOf("search-query.js") < scripts.indexOf("dashboard-organize.js"),
    "dashboard.html must load search-query.js before dashboard-organize.js",
  );
  const parityAssets = [
    { id: "blue-sky", assetType: "Avatar", category: "", description: { name: "Blue Sky", creator: "A", tags: ["blue"], boothItemId: 123456 }, supportedAvatars: [], extra: {} },
    { id: "green-cpp", assetType: "Avatar", category: "", description: { name: "Green C++", creator: "B", tags: ["shop:github"] }, supportedAvatars: [], extra: {} },
    { id: "red-boots", assetType: "AvatarWearable", category: "Boots", description: { name: "Red Boots", creator: "C", tags: ["red"] }, supportedAvatars: [], extra: {} },
    { id: "blue-shirt", assetType: "AvatarWearable", category: "Shirt", description: { name: "Blue Shirt", creator: "D", tags: ["blue"] }, supportedAvatars: [], extra: {} },
  ];
  const matchedIds = (q) => parityAssets.filter((a) => runMatch(a, q)).map((a) => a.id);
  assert.deepEqual(matchedIds("type:avatar"), ["blue-sky", "green-cpp"]);
  assert.deepEqual(matchedIds("type:avatar type:avatarwearable"), ["blue-sky", "green-cpp", "red-boots", "blue-shirt"]);
  assert.deepEqual(matchedIds("cat:boots cat:shirt"), ["red-boots", "blue-shirt"]);
  assert.deepEqual(matchedIds("source:github"), ["green-cpp"]);
  assert.deepEqual(matchedIds("source:booth"), ["blue-sky"]);
  assert.deepEqual(matchedIds("tag:blue Sky"), ["blue-sky"]);
  assert.deepEqual(matchedIds("C++"), ["green-cpp"]);
  assert.deepEqual(matchedIds("tag:blue -tag:red"), ["blue-sky", "blue-shirt"]);

  // Re-audit #2: 追加表示・絞り込み・ビュー切替で選択状態と全選択チェック（checked/indeterminate）が同期される
  const manyAssets = Array.from({ length: 100 }, (_, i) => ({
    id: `item-${i}`,
    assetType: "AvatarWearable",
    category: "Tops",
    description: { name: `Item ${String(i).padStart(3, "0")} ${i % 2 === 0 ? "Blue" : "Red"}`, creator: "Creator", tags: [] },
    supportedAvatars: [],
    extra: {},
  }));
  vm.runInContext(
    `allAssetsCache = ${JSON.stringify(manyAssets)}; assetsDisplayLimit = 40; selectedAssetIds.clear(); renderAssetsTable();`,
    vmCtx,
  );
  const checkAll = byId.get("check-all");
  const tbody = byId.get("assets-tbody");
  assert.equal(tbody.querySelectorAll(".asset-check").length, 40);

  // 先頭 40 件を全選択
  checkAll.checked = true;
  checkAll.dispatchEvent("change", { target: checkAll });
  assert.equal(tbody.querySelectorAll(".asset-check:checked").length, 40);
  assert.equal(checkAll.checked, true);
  assert.equal(checkAll.indeterminate, false);
  assert.ok(btnToggleBulk.textContent.includes("(40)"));

  // さらに 20 件表示（計 60 行）→ 選択 40 件が維持され、全選択欄は一部選択（indeterminate）になる
  vm.runInContext("assetsDisplayLimit += 20; renderAssetsTable();", vmCtx);
  assert.equal(tbody.querySelectorAll(".asset-check").length, 60);
  assert.equal(tbody.querySelectorAll(".asset-check:checked").length, 40);
  assert.equal(checkAll.checked, false);
  assert.equal(checkAll.indeterminate, true);
  assert.ok(btnToggleBulk.textContent.includes("(40)"));

  // Blue で検索絞り込み → 元選択のうち Blue に一致する 20 件だけ保持され、表示 40 行に対して indeterminate=true
  byId.get("filter-query").value = "Blue";
  vm.runInContext("assetsDisplayLimit = 40; renderAssetsTable();", vmCtx);
  assert.equal(tbody.querySelectorAll(".asset-check").length, 40);
  assert.equal(tbody.querySelectorAll(".asset-check:checked").length, 20);
  assert.equal(checkAll.checked, false);
  assert.equal(checkAll.indeterminate, true);
  assert.ok(btnToggleBulk.textContent.includes("(20)"));

  // 個別 1 件選択 → タイル表示 → リスト表示へ戻しても選択 1 件が維持される
  byId.get("filter-query").value = "";
  vm.runInContext("selectedAssetIds.clear(); renderAssetsTable();", vmCtx);
  const firstCb = tbody.querySelectorAll(".asset-check")[0];
  firstCb.checked = true;
  firstCb.dispatchEvent("change", { target: firstCb });
  assert.equal(tbody.querySelectorAll(".asset-check:checked").length, 1);
  vm.runInContext('assetsViewMode = "tile"; renderAssetsTable(); assetsViewMode = "list"; renderAssetsTable();', vmCtx);
  assert.equal(tbody.querySelectorAll(".asset-check:checked").length, 1);
  assert.equal(checkAll.checked, false);
  assert.equal(checkAll.indeterminate, true);

  // Re-audit 69445d5 #3: 60 件表示で全選択 -> 並べ替えで 40 件表示に戻った後、全選択解除で表示外 20 件も含めて 0 件になる
  const sixtyAssets = manyAssets.slice(0, 60);
  vm.runInContext(
    `allAssetsCache = ${JSON.stringify(sixtyAssets)}; assetsDisplayLimit = 60; selectedAssetIds.clear(); renderAssetsTable();`,
    vmCtx,
  );
  assert.equal(tbody.querySelectorAll(".asset-check").length, 60);
  checkAll.checked = true;
  checkAll.dispatchEvent("change", { target: checkAll });
  assert.equal(vm.runInContext("selectedAssetIds.size", vmCtx), 60);
  assert.ok(btnToggleBulk.textContent.includes("(60)"));

  // 名前順へ並べ替え（表示上限が 40 件に戻る）
  byId.get("sort-mode").value = "name";
  byId.get("sort-mode").dispatchEvent("change", { target: byId.get("sort-mode") });
  assert.equal(tbody.querySelectorAll(".asset-check").length, 40);
  assert.equal(tbody.querySelectorAll(".asset-check:checked").length, 40);
  assert.equal(checkAll.checked, true);
  assert.ok(btnToggleBulk.textContent.includes("(60)"));

  // 見出しチェックを外すと、表示外の 20 件も含め選択集合が完全に空になりプレビュー要求も送られない
  checkAll.checked = false;
  checkAll.dispatchEvent("change", { target: checkAll });
  assert.equal(vm.runInContext("selectedAssetIds.size", vmCtx), 0, "unchecking check-all must clear off-screen selections too");
  assert.equal(tbody.querySelectorAll(".asset-check:checked").length, 0);
  assert.equal(btnToggleBulk.textContent.includes("("), false, "bulk button count must clear to 0");

  bulkUpdateRequests = 0;
  doc.getElementById("bulk-tags").value = "test";
  doc.getElementById("btn-bulk-dry").click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(bulkUpdateRequests, 0, "dry-run preview must NOT fire when selection was cleared");

  // Re-audit 69445d5 #4 (file: syntax): 存在しない file: で全件一致せず、API 検索結果と同期して絞り込まれる
  byId.get("filter-query").value = "file:no-such-file";
  byId.get("filter-query").dispatchEvent("input", { target: byId.get("filter-query") });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(tbody.querySelectorAll("tr.asset-row").length, 0, "file:no-such-file must match 0 assets");

  byId.get("filter-query").value = "file:blue.fbx";
  byId.get("filter-query").dispatchEvent("input", { target: byId.get("filter-query") });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(tbody.querySelectorAll("tr.asset-row").length, 2, "file:blue.fbx must match API-returned asset IDs");
});

async function runPopupScenario({ statsStatus, configStatus, autoPairReply, secondStatsStatus }) {
  const dicts = {
    ja: JSON.parse(fs.readFileSync(path.join(EXT_DIR, "locales/ja.json"), "utf8")),
    en: JSON.parse(fs.readFileSync(path.join(EXT_DIR, "locales/en.json"), "utf8")),
  };
  const byId = new Map();
  const make = (id, tag = "div", attrs = {}) => {
    const el = createFakeElement(id, tag, attrs);
    if (id) byId.set(id, el);
    return el;
  };
  make("status-card");
  make("msg");
  make("opt-lang", "select", { value: "ja" });
  make("opt-auto-mode", "input");
  make("opt-auto-reg", "input");
  make("opt-capture-unpurchased", "input");
  make("opt-auto-flush", "input");
  make("opt-allow-running", "input");
  make("btn-add-booth-tab", "button", { className: "hidden" });
  make("open-dashboard", "button");
  make("btn-backup", "button");
  make("btn-scan", "button");
  make("kap-dl-mode-toggle", "input");
  make("kap-dl-mode-label", "span");
  make("kap-pair-guide-card", "div", { className: "hidden" });
  make("kap-pair-guide-title", "div");
  make("kap-pair-guide-text", "div");
  make("kap-auto-pair-retry", "button");
  make("kap-ext-id-display", "input");
  make("kap-ext-id-copy", "button");
  make("kap-bridge-token", "input");
  make("kap-bridge-token-save", "button");
  make("kap-bridge-port", "input", { value: "18321" });
  make("kap-bridge-port-save", "button");
  make("kap-bridge-port-reset", "button");

  const doc = {
    documentElement: createFakeElement("", "html"),
    body: createFakeElement("", "body"),
    activeElement: null,
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, createFakeElement(id));
      return byId.get(id);
    },
    createElement(tag) { return createFakeElement("", tag); },
    createElementNS(_ns, tag) { return createFakeElement("", tag); },
    querySelectorAll() { return []; },
    addEventListener() {},
  };

  let autoPairCalls = 0;
  let intervalRegistrations = 0;
  let statsCallCount = 0;

  const storageData = { bridge_port: 18321, api_token: "", ui_lang: "ja" };
  const ctx = {
    console,
    URL,
    URLSearchParams,
    Map,
    Set,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval() {
      intervalRegistrations += 1;
      return intervalRegistrations;
    },
    clearInterval() {},
    navigator: { language: "ja", userAgent: "Chrome" },
    localStorage: {
      getItem() { return null; },
      setItem() {},
    },
    document: doc,
    chrome: {
      runtime: {
        id: "mkbmfgiodgebomknolkageifhimohlak",
        getURL: (p) => p,
        getManifest: () => ({ version: "0.2.0" }),
        sendMessage: async (msg) => {
          if (msg?.type === "SYNC_BRIDGE_PORT") return { port: 18321, switched: false };
          if (msg?.type === "AUTO_PAIR_EXTENSION") {
            autoPairCalls += 1;
            return autoPairReply;
          }
          return null;
        },
      },
      storage: {
        local: {
          get(defaults, cb) {
            const out = typeof defaults === "string"
              ? { [defaults]: storageData[defaults] }
              : { ...defaults, ...storageData };
            if (typeof cb === "function") cb(out);
            return Promise.resolve(out);
          },
          set(obj, cb) {
            Object.assign(storageData, obj);
            if (typeof cb === "function") cb();
            return Promise.resolve();
          },
          remove(_k) { return Promise.resolve(); },
        },
        onChanged: { addListener() {} },
      },
      tabs: { query: async () => [] },
      action: { setBadgeText: async () => {} },
    },
    fetch: async (url) => {
      const s = String(url);
      if (s.includes("locales/")) {
        const d = s.includes("en.json") ? dicts.en : dicts.ja;
        return { ok: true, status: 200, json: async () => d };
      }
      if (s.endsWith("/api/stats")) {
        statsCallCount += 1;
        const st = statsCallCount > 1 && secondStatsStatus !== undefined ? secondStatsStatus : statsStatus;
        return { ok: st >= 200 && st < 300, status: st, json: async () => ({ counts: {} }) };
      }
      if (s.endsWith("/api/config")) {
        const st = statsCallCount > 1 && secondStatsStatus !== undefined ? secondStatsStatus : configStatus;
        return { ok: st >= 200 && st < 300, status: st, json: async () => ({ ui_lang: "ja" }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  const vmCtx = vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(EXT_DIR, "i18n.js"), "utf8"), vmCtx, { filename: "i18n.js" });
  vm.runInContext(fs.readFileSync(path.join(EXT_DIR, "popup.js"), "utf8"), vmCtx, { filename: "popup.js" });

  await new Promise((r) => setTimeout(r, 80));
  const statusTexts = byId.get("status-card").children.map((c) => c.textContent);
  return {
    autoPairCalls,
    intervalRegistrations,
    msgText: byId.get("msg").textContent,
    statusTexts,
    pairGuideHidden: byId.get("kap-pair-guide-card").classList.contains("hidden"),
    dicts,
  };
}

test("Bug 04: auto-pair success followed by failed verification does NOT claim connected and keeps retry guide visible", async () => {
  const res = await runPopupScenario({
    statsStatus: 401,
    configStatus: 401,
    autoPairReply: { ok: true, port: 18321 },
    secondStatsStatus: 401,
  });
  assert.equal(res.autoPairCalls, 1, "auto-pair is requested once");
  assert.notEqual(res.msgText, res.dicts.ja["popup.autoPairSuccess"], "must not display false connected message");
  assert.equal(res.msgText, res.dicts.ja["popup.autoPairVerifyFailed"]);
  assert.equal(res.pairGuideHidden, false, "retry guide remains visible after verification failure");
  assert.equal(res.statusTexts[0], res.dicts.ja["popup.authRequired"]);
});

test("Bug 05: 401 triggers only one auto-pair attempt and 500 triggers zero auto-pair/polling and shows server error", async () => {
  const res401 = await runPopupScenario({
    statsStatus: 401,
    configStatus: 401,
    autoPairReply: { ok: false, reason: "not_listening" },
  });
  assert.equal(res401.autoPairCalls, 1, "401 must not trigger duplicate auto-pair requests");
  assert.equal(res401.pairGuideHidden, false, "401 shows pairing guide");
  assert.equal(res401.intervalRegistrations, 1, "401 registers polling timer once");
  assert.equal(res401.statusTexts[0], res401.dicts.ja["popup.authRequired"]);

  const res500 = await runPopupScenario({
    statsStatus: 500,
    configStatus: 500,
    autoPairReply: { ok: false, reason: "not_listening" },
  });
  assert.equal(res500.autoPairCalls, 0, "500 server error must NOT trigger auto-pair");
  assert.equal(res500.intervalRegistrations, 0, "500 server error must NOT start polling timer");
  assert.equal(res500.pairGuideHidden, true, "500 server error hides pairing guide");
  assert.ok(res500.statusTexts[0].includes("500"), "500 displays server error instead of offline");
  assert.notEqual(res500.statusTexts[0], res500.dicts.ja["popup.disconnected"]);
});

test("Debug #4/#5/#6: dashboard file search handles out-of-order delayed responses, preserves selection while pending, and distinguishes HTTP 500 error with retry", async () => {
  const html = fs.readFileSync(path.join(EXT_DIR, "dashboard.html"), "utf8");
  const scripts = [...html.matchAll(/<script\s+src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  const byId = new Map();
  const make = (id, tag = "div", attrs = {}) => {
    const el = createFakeElement(id, tag, attrs);
    if (id) byId.set(id, el);
    return el;
  };
  make("app-sidebar", "aside");
  make("sidebar-backdrop", "div");
  make("bulk-drawer", "div", { className: "hidden" });
  make("btn-toggle-bulk", "button");
  make("btn-quick-import", "button");
  make("btn-close-bulk", "button");
  make("btn-bulk-dry", "button");
  make("btn-bulk-apply", "button");
  make("btn-lic-apply", "button");
  make("check-all", "input");
  make("topbar-page-title", "h2");
  make("sidebar-asset-filters");
  make("topbar-assets");
  make("dash-lang-select", "select", { value: "ja" });
  const filterQuery = make("filter-query", "input");
  make("filter-mode", "select", { value: "all" });
  make("filter-type", "select", { value: "" });
  make("sort-mode", "select", { value: "relevance" });

  const dicts = {
    ja: JSON.parse(fs.readFileSync(path.join(EXT_DIR, "locales/ja.json"), "utf8")),
  };
  const doc = {
    documentElement: createFakeElement("", "html"),
    body: createFakeElement("", "body"),
    activeElement: null,
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, createFakeElement(id));
      return byId.get(id);
    },
    createElement(tag) { return createFakeElement("", tag); },
    createElementNS(_ns, tag) { return createFakeElement("", tag); },
    createDocumentFragment() {
      return { __isFragment: true, children: [], appendChild(n) { this.children.push(n); return n; } };
    },
    createTextNode(t) { return { textContent: String(t) }; },
    querySelectorAll(sel) {
      if (sel === ".asset-check" || sel === ".asset-check:checked") {
        return byId.get("assets-tbody")?.querySelectorAll(sel) || [];
      }
      return [];
    },
    querySelector() { return null; },
    addEventListener() {},
  };

  const deferredSearches = [];
  let failBlueF = true;
  const ctx = {
    console,
    URL,
    URLSearchParams,
    Map,
    Set,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: (fn) => fn(),
    MutationObserver: class { observe() {} disconnect() {} },
    navigator: { language: "ja", userAgent: "Chrome" },
    location: { search: "", pathname: "/dashboard.html", hash: "", origin: "http://127.0.0.1:18321" },
    history: { replaceState() {} },
    localStorage: { _m: new Map(), getItem(k) { return this._m.get(k) ?? null; }, setItem(k, v) { this._m.set(k, String(v)); }, removeItem(k) { this._m.delete(k); } },
    document: doc,
    fetch: (url) => {
      const s = String(url);
      if (s.includes("locales/")) {
        return Promise.resolve({ ok: true, status: 200, json: async () => dicts.ja });
      }
      if (s.includes("/api/dashboard-session/status")) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, authenticated: true }) });
      }
      if (s.includes("/api/assets/search")) {
        const q = new URL(s, "http://127.0.0.1:18321").searchParams.get("q") || "";
        return new Promise((resolve) => {
          deferredSearches.push({
            q,
            resolve: (status, body) => resolve({ ok: status >= 200 && status < 300, status, json: async () => body }),
          });
        });
      }
      if (s.includes("/api/assets")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              { id: "a-1", assetType: "AvatarWearable", category: "Tops", description: { name: "Blue One", creator: "A", tags: [] }, supportedAvatars: [] },
              { id: "a-2", assetType: "AvatarWearable", category: "Tops", description: { name: "Blue Two", creator: "B", tags: [] }, supportedAvatars: [] },
              { id: "a-3", assetType: "AvatarWearable", category: "Tops", description: { name: "Other", creator: "C", tags: [] }, supportedAvatars: [] },
            ],
          }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, items: [], plugins: [], stats: {} }) });
    },
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const script of scripts) {
    vm.runInContext(fs.readFileSync(path.join(EXT_DIR, script), "utf8"), ctx, { filename: script });
  }
  const flush = () => new Promise((r) => setTimeout(r, 15));
  await new Promise((r) => setTimeout(r, 40));

  // #5: Select matching asset a-1, then type uncached file:.fbx -> selection must survive while pending & bulk buttons disabled
  vm.runInContext('selectedAssetIds.add("a-1"); syncSelectionControls();', ctx);
  filterQuery.value = "file:.fbx";
  filterQuery.dispatchEvent("input");
  await flush();
  assert.equal(vm.runInContext("selectedAssetIds.size", ctx), 1, "selection must be preserved while file search is pending");
  assert.equal(byId.get("btn-bulk-apply").disabled, true, "bulk actions must be disabled while file search is pending");
  assert.equal(byId.get("assets-tbody").children[0].children[0].textContent, dicts.ja["dash.assets.fileSearching"]);
  const reqFbx = deferredSearches.shift();
  assert.equal(reqFbx.q, "file:.fbx");
  reqFbx.resolve(200, { ok: true, items: [{ id: "a-1" }, { id: "a-2" }] });
  await flush();
  assert.equal(vm.runInContext("selectedAssetIds.size", ctx), 1, "matching selected ID remains selected after search resolves");
  assert.equal(byId.get("btn-bulk-apply").disabled, false, "bulk actions re-enable after search resolves");

  // #4: file:blue -> file:bluer -> file:blue while pending; completing both renders 2 rows without extra input
  filterQuery.value = "file:blue";
  filterQuery.dispatchEvent("input");
  filterQuery.value = "file:bluer";
  filterQuery.dispatchEvent("input");
  filterQuery.value = "file:blue";
  filterQuery.dispatchEvent("input");
  await flush();
  assert.equal(deferredSearches.length, 2);
  const [reqBlue, reqBluer] = deferredSearches.splice(0, 2);
  reqBluer.resolve(200, { ok: true, items: [] });
  reqBlue.resolve(200, { ok: true, items: [{ id: "a-1" }, { id: "a-2" }] });
  await flush();
  assert.equal(byId.get("assets-tbody").querySelectorAll("tr.asset-row").length, 2, "returning to pending query renders 2 rows once response arrives");

  // #6: HTTP 500 shows error state with Retry button (not empty message), and retry recovers to 2 rows
  filterQuery.value = "file:blue.f";
  filterQuery.dispatchEvent("input");
  await flush();
  const reqErr = deferredSearches.shift();
  reqErr.resolve(500, { ok: false, error: "Internal Server Error" });
  await flush();
  const tbodyText = JSON.stringify(byId.get("assets-tbody"));
  assert.ok(!tbodyText.includes(dicts.ja["dash.assets.empty"]), "HTTP 500 must NOT show 'no matching assets'");
  assert.ok(tbodyText.includes(dicts.ja["dash.assets.fileSearchError"]), "HTTP 500 must show file search error text");
  assert.equal(byId.get("btn-bulk-apply").disabled, true, "bulk actions stay disabled on search error");

  // Click Retry button -> sends fresh request and resolves with 2 matches
  const findButtons = (node, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (node.tagName === "BUTTON") out.push(node);
    for (const c of node.children || []) findButtons(c, out);
    return out;
  };
  const retryBtn = findButtons(byId.get("assets-tbody")).find((b) => b.textContent === dicts.ja["dash.assets.fileSearchRetry"]);
  assert.ok(retryBtn, "HTTP 500 state must render a Retry button");
  retryBtn.click();
  await flush();
  const reqRetry = deferredSearches.shift();
  assert.equal(reqRetry.q, "file:blue.f");
  reqRetry.resolve(200, { ok: true, items: [{ id: "a-1" }, { id: "a-2" }] });
  await flush();
  assert.equal(byId.get("assets-tbody").querySelectorAll("tr.asset-row").length, 2, "Retry recovers to 2 matching rows");
  assert.equal(failBlueF, true);
});

test("Auth regression: popup.js omits cookies on all bridge/pairing requests and POST 401 reverts toggle & opens auth guide", async () => {
  const dicts = {
    ja: JSON.parse(fs.readFileSync(path.join(EXT_DIR, "locales/ja.json"), "utf8")),
    en: JSON.parse(fs.readFileSync(path.join(EXT_DIR, "locales/en.json"), "utf8")),
  };
  const byId = new Map();
  const make = (id, tag = "div", attrs = {}) => {
    const el = createFakeElement(id, tag, attrs);
    if (id) byId.set(id, el);
    return el;
  };
  make("status-card");
  make("msg");
  const optLang = make("opt-lang", "select", { value: "ja" });
  const optAutoMode = make("opt-auto-mode", "input");
  make("opt-auto-reg", "input");
  make("opt-capture-unpurchased", "input");
  make("opt-auto-flush", "input");
  make("opt-allow-running", "input");
  make("btn-add-booth-tab", "button", { className: "hidden" });
  make("open-dashboard", "button");
  make("btn-backup", "button");
  make("btn-scan", "button");
  make("kap-dl-mode-toggle", "input");
  make("kap-dl-mode-label", "span");
  const guideCard = make("kap-pair-guide-card", "div", { className: "hidden" });
  make("kap-pair-guide-title", "div");
  make("kap-pair-guide-text", "div");
  make("kap-auto-pair-retry", "button");
  make("kap-ext-id-display", "input");
  make("kap-ext-id-copy", "button");
  make("kap-bridge-token", "input");
  make("kap-bridge-token-save", "button");
  make("kap-bridge-port", "input", { value: "18321" });
  make("kap-bridge-port-save", "button");
  make("kap-bridge-port-reset", "button");

  const doc = {
    documentElement: createFakeElement("", "html"),
    body: createFakeElement("", "body"),
    activeElement: null,
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, createFakeElement(id));
      return byId.get(id);
    },
    createElement(tag) { return createFakeElement("", tag); },
    createElementNS(_ns, tag) { return createFakeElement("", tag); },
    querySelectorAll() { return []; },
    addEventListener() {},
  };

  let authInvalidated = false;
  const bridgeFetchLog = [];
  const storageData = { bridge_port: 18321, api_token: "", ui_lang: "ja" };

  const ctx = {
    console,
    URL,
    URLSearchParams,
    Map,
    Set,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    navigator: { language: "ja", userAgent: "Edg/130" },
    localStorage: { getItem() { return null; }, setItem() {} },
    document: doc,
    chrome: {
      runtime: {
        id: "mkbmfgiodgebomknolkageifhimohlak",
        getURL: (p) => p,
        getManifest: () => ({ version: "0.2.0" }),
        // AUTO_PAIR_EXTENSION を null 返しにして popup.js 直接フォールバック経路も検証する
        sendMessage: async (msg) => {
          if (msg?.type === "SYNC_BRIDGE_PORT") return { port: 18321, switched: false };
          return null;
        },
      },
      storage: {
        local: {
          get(defaults, cb) {
            const out = typeof defaults === "string"
              ? { [defaults]: storageData[defaults] }
              : { ...defaults, ...storageData };
            if (typeof cb === "function") cb(out);
            return Promise.resolve(out);
          },
          set(obj, cb) {
            Object.assign(storageData, obj);
            if (typeof cb === "function") cb();
            return Promise.resolve();
          },
          remove() { return Promise.resolve(); },
        },
        onChanged: { addListener() {} },
      },
      tabs: { query: async () => [] },
      action: { setBadgeText: async () => {} },
    },
    fetch: async (url, opts = {}) => {
      const s = String(url);
      if (s.includes("locales/")) {
        const d = s.includes("en.json") ? dicts.en : dicts.ja;
        return { ok: true, status: 200, json: async () => d };
      }
      bridgeFetchLog.push({ url: s, method: opts.method || "GET", credentials: opts.credentials });
      if (s.endsWith("/api/extension/pairing/claim")) {
        return { ok: false, status: 403, json: async () => ({ ok: false }) };
      }
      if (s.endsWith("/api/stats")) {
        const st = authInvalidated ? 401 : 200;
        return { ok: st === 200, status: st, json: async () => ({ counts: {}, konoassetRunning: false }) };
      }
      if (s.endsWith("/api/config")) {
        if ((opts.method || "GET") === "POST") {
          authInvalidated = true;
          return { ok: false, status: 401, json: async () => ({ error: "Unauthorized" }) };
        }
        const st = authInvalidated ? 401 : 200;
        return {
          ok: st === 200,
          status: st,
          json: async () => ({
            ui_lang: "ja",
            booth_auto_mode: true,
            booth_auto_register_purchased: true,
            booth_capture_unpurchased: false,
            auto_flush_on_exit: true,
            allow_write_while_running: false,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  const vmCtx = vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(EXT_DIR, "i18n.js"), "utf8"), vmCtx, { filename: "i18n.js" });
  vm.runInContext(fs.readFileSync(path.join(EXT_DIR, "popup.js"), "utf8"), vmCtx, { filename: "popup.js" });

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(optAutoMode.checked, true, "initial toggle reflects config");
  assert.equal(guideCard.classList.contains("hidden"), true, "auth guide hidden while connected");

  // トグル切替が 401 になった場合：トグルが元に戻り、refreshHealth() 経由で認証案内が表示される
  optAutoMode.checked = false;
  optAutoMode.dispatchEvent("change", { target: optAutoMode });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(optAutoMode.checked, true, "POST 401 must revert toggle state");
  assert.equal(guideCard.classList.contains("hidden"), false, "POST 401 must trigger refreshHealth and show auth guide");

  // 言語切替の POST 401 でも credentials: "omit" が使われ、認証案内が維持される
  optLang.value = "en";
  optLang.dispatchEvent("change", { target: optLang });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(guideCard.classList.contains("hidden"), false);

  assert.ok(bridgeFetchLog.length >= 5, "recorded multiple bridge & pairing requests");
  assert.ok(
    bridgeFetchLog.some((r) => r.url.endsWith("/api/extension/pairing/claim")),
    "popup direct pairing claim path was exercised",
  );
  for (const rec of bridgeFetchLog) {
    assert.equal(rec.credentials, "omit", `fetch(${rec.method} ${rec.url}) must set credentials: "omit"`);
  }
});

test("Auth regression: background.js fetchBridgeWithResync and performAutoPairExtension always set credentials: 'omit'", async () => {
  const fetchCalls = [];
  const messageListeners = [];
  const storageData = { bridge_port: 18321, api_token: "" };

  const ctx = {
    console,
    URL,
    Promise,
    Date,
    Map,
    Set,
    setTimeout,
    clearTimeout,
    navigator: { userAgent: "Edg/130" },
    importScripts() {},
    KapPortSync: {
      DEFAULT_PORT: 18321,
      getStoredPort: async () => 18321,
      resolveBridgePort: async () => ({ port: 18321, healthy: true, switched: false, source: "stored" }),
      ensureAuthenticatedPort: async () => true,
      clearAuthenticatedPorts() {},
    },
    chrome: {
      runtime: {
        id: "mkbmfgiodgebomknolkageifhimohlak",
        getURL: (p) => `chrome-extension://mkbmfgiodgebomknolkageifhimohlak/${p}`,
        getManifest: () => ({ version: "0.2.0" }),
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        onMessage: { addListener(fn) { messageListeners.push(fn); } },
      },
      storage: {
        local: {
          get: async (defaults) => ({ ...defaults, ...storageData }),
          set: async (obj) => { Object.assign(storageData, obj); },
        },
        session: {
          get: async () => ({}),
          set: async () => {},
          remove: async () => {},
        },
        onChanged: { addListener() {} },
      },
      downloads: {
        onCreated: { addListener() {} },
        onChanged: { addListener() {} },
        search: (_q, cb) => cb([]),
      },
      action: { setBadgeText: async () => {} },
    },
    fetch: async (url, opts = {}) => {
      const s = String(url);
      fetchCalls.push({ url: s, method: opts.method || "GET", credentials: opts.credentials });
      if (s.endsWith("/api/extension/pairing/claim")) {
        return { ok: false, status: 403, json: async () => ({ ok: false }), text: async () => '{"ok":false}' };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{"ok":true}' };
    },
  };
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf8"), vm.createContext(ctx), {
    filename: "background.js",
  });

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(messageListeners.length, 1);

  const sender = {
    id: "mkbmfgiodgebomknolkageifhimohlak",
    url: "chrome-extension://mkbmfgiodgebomknolkageifhimohlak/popup.html",
    frameId: 0,
  };
  const sendMsg = (msg) =>
    new Promise((resolve) => {
      messageListeners[0](msg, sender, resolve);
    });

  const cfgRes = await sendMsg({ type: "kap-request", path: "/api/config" });
  assert.equal(cfgRes.status, 200);
  const capRes = await sendMsg({
    type: "kap-request",
    path: "/api/booth/auto-capture",
    body: JSON.stringify({ items: [] }),
  });
  assert.equal(capRes.status, 200);
  const pairRes = await sendMsg({ type: "AUTO_PAIR_EXTENSION" });
  assert.equal(pairRes.ok, false);

  assert.ok(fetchCalls.some((c) => c.url.endsWith("/api/config")), "called /api/config");
  assert.ok(fetchCalls.some((c) => c.url.endsWith("/api/booth/auto-capture")), "called /api/booth/auto-capture");
  assert.ok(fetchCalls.some((c) => c.url.endsWith("/api/extension/pairing/claim")), "called /api/extension/pairing/claim");
  for (const rec of fetchCalls) {
    assert.equal(rec.credentials, "omit", `background fetch(${rec.method} ${rec.url}) must set credentials: "omit"`);
  }
});

test("Popup regression: opt-allow-running is enabled like other switches and saves allow_write_while_running", async () => {
  const html = fs.readFileSync(path.join(EXT_DIR, "popup.html"), "utf8");
  const inputTag = html.match(/<input[^>]*id="opt-allow-running"[^>]*>/);
  assert.ok(inputTag, "opt-allow-running input must exist in popup.html");
  assert.equal(/\bdisabled\b/i.test(inputTag[0]), false, "opt-allow-running must not be disabled");

  const postedConfigs = [];
  const elems = new Map();
  const make = (id, tag = "div") => {
    const listeners = {};
    const el = {
      id,
      tagName: tag.toUpperCase(),
      value: "",
      checked: false,
      disabled: false,
      textContent: "",
      dataset: {},
      className: "",
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        toggle(c, f) { if (f === undefined ? !this._set.has(c) : f) this._set.add(c); else this._set.delete(c); },
        contains(c) { return this._set.has(c); },
      },
      append() {},
      replaceChildren() {},
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      dispatchEvent(type, ev = {}) { for (const fn of listeners[type] || []) fn(ev); },
    };
    elems.set(id, el);
    return el;
  };
  for (const id of [
    "status-card", "kap-pair-guide-card", "kap-pair-guide-title", "kap-pair-guide-text",
    "kap-auto-pair-retry", "msg", "opt-lang", "opt-auto-mode", "opt-auto-reg",
    "opt-capture-unpurchased", "opt-auto-flush", "opt-allow-running",
    "btn-add-booth-tab", "open-dashboard", "btn-backup", "btn-scan", "btn-backfill-thumbnails",
    "kap-dl-mode-toggle", "kap-dl-mode-label", "kap-ext-id-display", "kap-ext-id-copy",
    "kap-bridge-token", "kap-bridge-token-save", "kap-bridge-port", "kap-bridge-port-save",
    "kap-bridge-port-reset",
  ]) {
    make(id, id.startsWith("opt-") || id.startsWith("kap-") ? "input" : "div");
  }

  const ctx = {
    console, URL, Promise, Date, Map, Set, setTimeout, clearTimeout, setInterval, clearInterval,
    navigator: { language: "ja", userAgent: "Chrome/130" },
    localStorage: { getItem: () => "", setItem() {} },
    document: {
      documentElement: { lang: "ja", dataset: {} },
      body: { prepend() {} },
      activeElement: null,
      getElementById: (id) => elems.get(id) || null,
      querySelectorAll: () => [],
      createElement: () => make("dyn"),
    },
    chrome: {
      runtime: {
        id: "mkbmfgiodgebomknolkageifhimohlak",
        getManifest: () => ({ version: "0.2.0" }),
        sendMessage: async () => ({ ok: true, port: 18321, switched: false }),
      },
      storage: {
        local: {
          get(defaults, cb) {
            const out = { ...defaults, bridge_port: 18321, api_token: "test-token", ui_lang: "ja" };
            if (typeof cb === "function") cb(out);
            return Promise.resolve(out);
          },
          set(_obj, cb) { if (typeof cb === "function") cb(); return Promise.resolve(); },
          remove(_k, cb) { if (typeof cb === "function") cb(); return Promise.resolve(); },
        },
        onChanged: { addListener() {} },
      },
      tabs: { query: async () => [] },
    },
    KapPortSync: {
      ensureAuthenticatedPort: async () => true,
      resolveBridgePort: async () => ({ port: 18321, healthy: true }),
      clearAuthenticatedPorts() {},
    },
    fetch: async (url, opts = {}) => {
      const s = String(url);
      if (s.endsWith("/api/stats")) {
        return { ok: true, status: 200, json: async () => ({ counts: {}, konoassetRunning: true }) };
      }
      if (s.endsWith("/api/config")) {
        if ((opts.method || "GET") === "POST") {
          postedConfigs.push(JSON.parse(opts.body));
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ui_lang: "ja",
            booth_auto_mode: true,
            booth_auto_register_purchased: true,
            booth_capture_unpurchased: false,
            auto_flush_on_exit: true,
            allow_write_while_running: false,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  const vmCtx = vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(EXT_DIR, "i18n.js"), "utf8"), vmCtx, { filename: "i18n.js" });
  vm.runInContext(fs.readFileSync(path.join(EXT_DIR, "popup.js"), "utf8"), vmCtx, { filename: "popup.js" });

  await new Promise((r) => setTimeout(r, 80));
  const optAllow = elems.get("opt-allow-running");
  assert.equal(optAllow.checked, false, "initial allow_write_while_running reflects config");

  optAllow.checked = true;
  optAllow.dispatchEvent("change", { target: optAllow });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(postedConfigs.length, 1, "toggling opt-allow-running posts to /api/config");
  assert.equal(postedConfigs[0].allow_write_while_running, true, "POST body includes allow_write_while_running: true");
});
