const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { createRequire } = require("node:module");
const ext = path.resolve(__dirname, "..");
const plusRequire = createRequire(path.join(ext, "../KonoAsset-Plus/package.json"));
const { chromium } = plusRequire("playwright");

// Windows ヘッドレス Edge/Chromium で Crashpad NamedPipe (TransactNamedPipe 0x6D) や
// GPU プロセス起因の異常終了を防ぐための安定化オプション（サンドボックス隔離は一切緩めない）。
const STABLE_BROWSER_ARGS = [
  "--disable-crash-reporter",
  "--disable-breakpad",
  "--disable-background-networking",
  "--disable-gpu",
];

function mergeStableArgs(args = []) {
  const merged = [...STABLE_BROWSER_ARGS];
  for (const arg of args) {
    if (!merged.includes(arg)) merged.push(arg);
  }
  return merged;
}

async function launchBrowser(options = {}) {
  const baseOptions = {
    headless: true,
    ...options,
    args: mergeStableArgs(options.args),
  };
  const candidates = [];
  if (baseOptions.channel) {
    candidates.push(baseOptions);
    candidates.push(baseOptions); // 一時的な Crashpad / IPC 終了時の再試行
    if (baseOptions.channel === "msedge") {
      candidates.push({ ...baseOptions, channel: "chrome" });
    }
    if (fs.existsSync(chromium.executablePath())) {
      const { channel: _ignored, ...bundledOptions } = baseOptions;
      candidates.push(bundledOptions);
    }
  } else {
    candidates.push(baseOptions);
    candidates.push(baseOptions);
  }

  let lastError;
  for (const candidate of candidates) {
    try {
      return await chromium.launch(candidate);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

const safeChromium = Object.assign(Object.create(chromium), {
  launch: launchBrowser,
});


function seed(name, plugin, metadata) {
  const dir = path.join(plugin, "plugins");
  fs.mkdirSync(dir);
  const state = {};
  function sample(id, enabled) {
    fs.cpSync(path.join(ext, "sample_plugins", id), path.join(dir, id), { recursive: true });
    state[id] = { enabled };
  }
  if (["plugin_browser", "verify_preference_ui", "verify_mcp_ui"].includes(name)) {
    sample("hello-plugin", true);
    if (name === "verify_mcp_ui") sample("mcp-hello-native", false);
    else sample("theme-sample", name === "plugin_browser");
  }
  if (name === "verify_preference_ui") {
    for (const id of ["booth-quick-tag", "avatar-memo", "unity-preset-sync", "backup-notifier", "shader-catalog", "texture-inspector"]) {
      const dst = path.join(dir, id);
      fs.mkdirSync(dst);
      fs.writeFileSync(path.join(dst, "manifest.json"), JSON.stringify({
        id, name:id, version:"1.0.0", author:"Demo", description:id,
        injects:{renderer:"renderer.js"}, permissions:["ui:settings", "toast"],
      }));
      fs.writeFileSync(path.join(dst, "renderer.js"),
        '(function(api){api.ui.registerSettingsPanel({id:"panel",title:"Demo",render(el){el.textContent="Demo"}})})');
      state[id] = {enabled:true};
    }
  }
  fs.writeFileSync(path.join(dir, "plugins_state.json"), JSON.stringify(state));
  if (name === "verify_boxes_r18_ui") {
    const records = [
      ["av-e2e-1", "Sesenola Avatar", "StudioTest", ["Avatar"], 11101],
      ["wear-e2e-1", "Sky Hoodie", "ShopA", ["Casual"], 22201],
      ["wear-e2e-2", "Sun Hat", "ShopB", ["Summer"], 33301],
    ].map(([id,name,creator,tags,boothItemId], i) => ({
      id, category:"衣装", supportedAvatars:[], description:{name,creator,tags,boothItemId,memo:"",createdAt:1700000000000+i,dependencies:[]},
    }));
    for (const [file, data] of [["avatars", records.slice(0,1)], ["avatarWearables", records.slice(1)]]) {
      fs.writeFileSync(path.join(metadata, file + ".json"), JSON.stringify({ version: 3, data }));
    }
  }
  if (name === "verify_booth_tag_dict_ui") {
    const records = [
      ["11111111-1111-4111-8111-111111111111", "ゴシックフリルワンピース", "AtelierDemo", ["Manuka対応", "liltoon"], 6123456],
      ["22222222-2222-4222-8222-222222222222", "ツインテールヘアー", "HairLab", ["PB対応", "VRChat"], 6987654],
    ].map(([id,name,creator,tags,boothItemId]) => ({
      id, category:"衣装", supportedAvatars:[], description:{name,creator,tags,boothItemId,memo:"",createdAt:1700000000000,dependencies:[]},
    }));
    fs.writeFileSync(path.join(metadata, "avatarWearables.json"), JSON.stringify({version:3,data:records}));
  }
}

module.exports = (file, run) => test(path.basename(file, ".cjs"), async t => {
  const name = path.basename(file, ".cjs");
  const root = fs.mkdtempSync(path.join(tmpdir(), "kap-release-"));
  const data = path.join(root, "data");
  const plugin = path.join(root, "plugin");
  const local = path.join(root, "local");
  const app = path.join(local, "dev.konoassets.plus.app");
  const config = path.join(plugin, "config.json");
  const token = randomUUID();
  const readToken = randomUUID();
  const boxes = name === "verify_boxes_r18_ui";
  const uuid = randomUUID();
  const metadata = path.join(data, "metadata");
  const pack = JSON.parse(fs.readFileSync(path.join(ext, "bundled_plugins/pack.json"), "utf8"));
  const activeCount = Object.values(pack.plugins).filter(p => !p.retired).length;
  assert.ok(activeCount >= 5);
  for (const dir of [app, plugin, metadata]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(data, ".konoasset-plus.uuid"), uuid);
  fs.writeFileSync(path.join(app, "private-library.txt"), data);
  fs.writeFileSync(path.join(app, "preference.json"), JSON.stringify({ dataDirPath: data }));
  fs.writeFileSync(path.join(app, "library-selection.json"), JSON.stringify({ path: data, shared: false, uuid }));
  fs.writeFileSync(config, JSON.stringify({
    konoasset_data_dir: data, plugin_data_dir: plugin, port: 18321,
    ...(boxes ? { mcp_token: readToken, rest_api_enabled: true } : {}),
    bundled_plugins_initialized: true, bundled_plugins_seeded_ids: Object.keys(pack.plugins),
    watch_dirs: [], unity_projects: [], require_auth_token: true, api_token: token,
  }));
  seed(name, plugin, metadata);
  const bridge = spawn(path.join(ext, "KonoAsset-Bridge.exe"), [
    "--config", config, "--host", "127.0.0.1", "--port", "0", "--no-watch", "--parent-stdin",
  ], {
    windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, LOCALAPPDATA: local, KONOASSET_DATA_DIR: data, KONOASSET_EXT_DATA_DIR: plugin,
      KONOASSET_DISABLE_OS_OPEN: "1", KAP_DEV_SERVER: "0" },
  });
  const exited = once(bridge, "exit");
  t.after(async () => {
    bridge.stdin.end();
    const timeout = setTimeout(() => bridge.kill(), 6000);
    try {
      const [exit] = await exited;
      assert.equal(exit, 0);
    } finally {
      clearTimeout(timeout);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  const [chunk] = await once(bridge.stdout, "data", { signal: AbortSignal.timeout(10000) });
  const origin = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin);
  const headers = { "X-KonoAsset-Token": token, "Content-Type": "application/json" };
  const post = (route, body) => fetch(origin + route, { method: "POST", redirect: "error", headers, body: JSON.stringify(body) });

  const port = new URL(origin).port;
  if (boxes) {
    const { libraryId } = await (await fetch(origin + "/api/boxes", { headers })).json();
    // 無害なテスト用アイテム一件を専用ボックスの非表示・共有拒否の検証に使う。
    const result = await post("/api/boxes/box-10/assets/add", { libraryId, assetIds:["wear-e2e-2"] });
    assert.equal(result.status, 200);
    assert.equal((await post("/api/boxes/box-10/share", { libraryId })).status, 400);
  }
  if (["verify_real_app_ui", "verify_theme_studio_ui"].includes(name)) {
    assert.equal((await post("/api/plugins/bundled/install", name === "verify_theme_studio_ui" ? {pluginIds:["official-theme-pack"],enable:true} : {})).status, 200);
  }
  async function connect(page, offline = () => false) {
    // 一時環境の IPC。トークンをブラウザに渡さず、子フレームからの要求を拒否する。
    await page.exposeBinding("kapTestRequest", async ({frame}, address, method, body, supplied, binary) => {
      assert.equal(frame, page.mainFrame());
      assert.equal(new URL(frame.url()).origin, "http://tauri.localhost");
      const url = new URL(address);
      assert.equal(url.origin, origin);
      const read = /^\/api\/(?:health|config|assets|shortcuts\/status|extension\/setup-info|mcp\/status|mcp\/audit|plugins(?:\/bundled|\/orphaned-storage|\/[a-z0-9_-]+\/(?:files\/[\w./-]+|media(?:\/[\w-]+)?|storage|logs))?)$/;
      const write = /^\/api\/(?:config|assets\/bulk-update|shortcuts\/config|booth\/tags\/fetch|plugins\/(?:bundled\/install|rescan|[a-z0-9_-]+\/(?:storage|media\/[\w-]+(?:\/delete)?|toggle|uninstall|purge-storage)))$/;
      const native = name === "verify_mcp_ui" &&
        ["/api/plugins/native-policy", "/api/plugins/mcp-hello-native/approve"].includes(url.pathname);
      if (boxes && method === "GET" && url.pathname === "/api/v1/status") {
        const res = await fetch(origin + "/api/v1/status", { redirect:"error", headers:{ Authorization:"Bearer " + readToken } });
        const status = await res.json();
        assert.equal(status.allowSensitive, false);
        return {status:res.status, type:"application/json", body:Buffer.from(JSON.stringify(status)).toString("base64")};
      }
      const boxRequest = boxes && (method === "GET" ? url.pathname === "/api/boxes"
        : method === "POST" && /^\/api\/boxes\/(?:create|box-11\/(?:assets\/add|share)|import-share(?:\/preview)?)$/.test(url.pathname));
      assert.ok(boxRequest || (method === "GET" ? read.test(url.pathname)
        : method === "POST" && (write.test(url.pathname) || native || url.pathname === "/api/mcp/config")), url.pathname);
      if (method === "POST" && url.pathname === "/api/config") {
        assert.ok(Object.keys(JSON.parse(body)).every(k => ["ui_lang","ui_lang_auto","ui_theme"].includes(k)));
      }
      if (url.pathname === "/api/mcp/config") {
        assert.deepEqual(JSON.parse(body), { enabled:true });
      }
      if (offline()) throw new Error("offline");
      if (url.pathname === "/api/booth/tags/fetch") {
        const tags = {6123456:["Manuka対応","liltoon","ゴシック衣装","VRChat"],6987654:["PB対応","VRChat","ツインテール"]};
        const items = JSON.parse(body).boothItemIds.map(boothItemId => ({boothItemId,tags:tags[boothItemId]}));
        return {status:200, type:"application/json", body:Buffer.from(JSON.stringify({items,fetchedCount:items.length})).toString("base64")};
      }
      const forwarded = {...headers};
      for (const key of ["X-Filename","Content-Type","X-KonoAsset-Library-Id"]) {
        const value = supplied?.[key] ?? supplied?.[key.toLowerCase()];
        if (value) forwarded[key] = value;
      }
      if (supplied?.Range) {
        assert.equal(method, "GET");
        assert.match(url.pathname, /^\/api\/plugins\/[a-z0-9_-]+\/media\/[a-z0-9_-]+$/);
        assert.match(supplied.Range, /^bytes=\d+-\d+$/);
        forwarded.Range = supplied.Range;
      }
      const res = await fetch(url, { headers:forwarded,method,
        body:binary ? Buffer.from(body,"base64") : body, redirect:"error" });
      return {status:res.status, body:Buffer.from(await res.arrayBuffer()).toString("base64"),
        type:res.headers.get("content-type"), range:res.headers.get("content-range"),
        revision:res.headers.get("x-kap-media-revision")};
    });
    await page.addInitScript(({origin,port,appPage}) => {
      if (window !== top || location.origin !== "http://tauri.localhost") return;
      window.__KAP_BRIDGE_PORT__ = Number(port);
      // アプリ版では実際のコマンド経路を通し、上の送信先・操作制限を共用する。
      window.kapTestBridgeCommand = async (cmd, args) => {
        if (cmd === "get_local_bridge_status") {
          return {running:true, exeFound:true, port:Number(port), binaryPath:null, error:null};
        }
        if (cmd === "read_plugin_media_chunk") {
          const {pluginId, slot, offset} = args;
          const range = "bytes=" + offset + "-" + (offset + 1024 * 1024 - 1);
          const r = await window.kapTestRequest(origin + "/api/plugins/" + pluginId + "/media/" + slot,
            "GET", null, {Range:range}, false);
          if (r.status !== 206 || !r.revision || !r.range?.startsWith("bytes " + offset + "-")) {
            throw new Error("Invalid test media response");
          }
          return {total:Number(r.range.split("/")[1]), revision:r.revision, contentType:r.type, bodyBase64:r.body};
        }
        const request = cmd === "get_mcp_status" ? {path:"/api/mcp/status", method:"GET"} : args;
        const r = await window.kapTestRequest(origin + request.path, request.method, request.body, request.headers, false);
        return {status:r.status, contentType:r.type, bodyBase64:r.body};
      };
      if (appPage) return;
      async function authorizedFetch(url, options = {}) {
        const binary = options.body instanceof Uint8Array;
        let body = options.body;
        if (binary) {
          let bytes = "";
          for (let i=0; i<body.length; i+=8192) bytes += String.fromCharCode(...body.subarray(i,i+8192));
          body = btoa(bytes);
        }
        const r = await window.kapTestRequest(url, options.method || "GET", body, options.headers, binary);
        return new Response(Uint8Array.from(atob(r.body), c => c.charCodeAt(0)),
          {status:r.status,headers:{"Content-Type":r.type}});
      }
      const post = (route,body) => authorizedFetch(origin+route,{method:"POST",body:JSON.stringify(body)});
      window.__KAP_BRIDGE_IPC__ = {
        getVerifiedOrigin:() => origin, authorizedFetch,
        setNativePluginPolicy: allowNativePlugins => post("/api/plugins/native-policy",{allowNativePlugins}),
        approvePlugin: (id,expectedHash,expectedPermissions,enable) => post("/api/plugins/"+id+"/approve",{expectedHash,expectedPermissions,enable}),
        testMcpRestStatus: () => authorizedFetch(origin + "/api/v1/status"),
        updateMcpConfig: patch => post("/api/mcp/config",patch),
        installPluginPackage: (mode,payload) => {
          if (mode !== "bundled") throw new Error("Unexpected install mode");
          return post("/api/plugins/bundled/install",payload);
        },
        togglePlugin: (id,enabled) => post("/api/plugins/"+id+"/toggle",{enabled}),
        uninstallPlugin: (id,deleteStorage) => post("/api/plugins/"+id+"/uninstall",{deleteStorage}),
        purgePluginStorage: id => post("/api/plugins/"+id+"/purge-storage",{}),
      };
    },{origin,port,appPage:["verify_real_app_ui","verify_theme_studio_ui"].includes(name)});
  }
  const prev = process.cwd();
  process.chdir(path.resolve(ext, "../KonoAsset-Plus"));
  async function switchLibrary() {
    const second = path.join(root,"second");
    const marker = randomUUID();
    fs.mkdirSync(path.join(second,"metadata"),{recursive:true});
    fs.writeFileSync(path.join(second,"metadata/avatars.json"),JSON.stringify({version:3,data:[]}));
    fs.writeFileSync(path.join(second, ".konoasset-plus.uuid"),marker);
    fs.writeFileSync(path.join(app, "private-library.txt"), second);
    fs.writeFileSync(path.join(app, "preference.json"),JSON.stringify({dataDirPath:second}));
    fs.writeFileSync(path.join(app, "library-selection.json"),JSON.stringify({path:second,shared:false,uuid:marker}));
    return (await (await fetch(origin+"/api/config",{headers})).json()).libraryId;
  }
  // 単独ページのテストにもアプリと同じ初期化関数を使用する。
  const { plusFactory } = await import("../../KonoAsset-Plus/scripts/bundle-plus.mjs");
  const read = file => file === "public/konoasset-plus.js"
    ? plusFactory() + "(() => window.__KAP_BRIDGE_IPC__);"
    : fs.readFileSync(file, "utf8");
  try { await run({chromium:safeChromium,launchBrowser,port,connect,activeCount,switchLibrary,post,headers,read}); } finally { process.chdir(prev); }
});
