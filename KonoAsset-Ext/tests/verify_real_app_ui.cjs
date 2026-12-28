require("./ui-bridge.js")(__filename, async ({ chromium, port, connect }) => {
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const shotDir = process.env.SHOT_DIR || "";
const bridge = "http://127.0.0.1:" + port;
const origin = "http://tauri.localhost";
const plusDir = process.cwd();
const distDir = path.join(plusDir, "dist");
const read = (p) => fs.readFileSync(p, "utf8");
const csp = JSON.parse(read(path.join(plusDir, "src-backend/tauri/tauri.conf.json")))
  .app.security.csp.replaceAll("18321", port);
const jaLocale = JSON.parse(read(path.join(plusDir, "src/locales/ja-JP.json")));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

const SAMPLE_ASSETS = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    assetType: "Avatar",
    name: "オリジナル3Dモデル『セセノラ』",
    creator: "Atelier Sesenola",
    imageFilename: null,
    hasMemo: true,
    dependencies: [],
    boothItemId: 5000001,
    publishedAt: 1730000000000,
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    assetType: "AvatarWearable",
    name: "スカイブルー・サイバーパーカー",
    creator: "SkyWardrobe",
    imageFilename: null,
    hasMemo: false,
    dependencies: [],
    boothItemId: 5000002,
    publishedAt: 1731000000000,
  },
  {
    id: "33333333-3333-4333-8333-333333333333",
    assetType: "AvatarWearable",
    name: "カジュアルニット&プリーツスカート",
    creator: "MintCloset",
    imageFilename: null,
    hasMemo: true,
    dependencies: [],
    boothItemId: 5000003,
    publishedAt: 1732000000000,
  },
  {
    id: "44444444-4444-4444-8444-444444444444",
    assetType: "WorldObject",
    name: "海辺のガラスカフェ・ライティングセット",
    creator: "AzureStudio",
    imageFilename: null,
    hasMemo: false,
    dependencies: [],
    boothItemId: 5000004,
    publishedAt: 1733000000000,
  },
  {
    id: "55555555-5555-4555-8555-555555555555",
    assetType: "OtherAsset",
    name: "lilToon 調整用マテリアルパック v2",
    creator: "ShaderCraft",
    imageFilename: null,
    hasMemo: false,
    dependencies: [],
    boothItemId: 5000005,
    publishedAt: 1734000000000,
  },
  {
    id: "66666666-6666-4666-8666-666666666666",
    assetType: "Avatar",
    name: "オリジナル3Dモデル『シフォン』",
    creator: "PastelWorks",
    imageFilename: null,
    hasMemo: false,
    dependencies: [],
    boothItemId: 5000006,
    publishedAt: 1735000000000,
  },
];

async function maybeShot(page, filename) {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: path.join(shotDir, filename) });
}

  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 780 } });
    await connect(page);
    await page.context().grantPermissions(["local-network-access"], { origin });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(String(e));
      console.error("[pageerror]", String(e));
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") console.error("[console.error]", msg.text());
    });

    await page.addInitScript(({ locale, assets }) => {
      if (window !== top) return;
      localStorage.setItem(
        "konoassets_plus_settings_v1",
        JSON.stringify({ onboardingDone: true, themeEnabled: true, preset: "default", uiLang: "ja" })
      );
      localStorage.setItem(
        "konoasset_plus_settings_v1",
        JSON.stringify({ onboardingDone: true, themeEnabled: true, preset: "default", uiLang: "ja" })
      );

      let nextCb = 1;
      const callbacks = new Map();
      const prefs = {
        dataDirPath: "D:\\KonoAssetData",
        theme: "light",
        language: "ja-JP",
        deleteOnImport: false,
        zipExtraction: true,
        useUnitypackageSelectedOpen: false,
        useTrashBin: true,
        updateChannel: "Stable",
      };
      const appState = {
        sort: { sortBy: "CreatedAt", reversed: true },
        displayStyle: "GridMedium",
      };

      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener() {},
      };
      window.__TAURI_INTERNALS__ = {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { label: "main", windowLabel: "main" },
        },
        transformCallback(fn, once) {
          const id = nextCb++;
          callbacks.set(id, { fn, once });
          return id;
        },
        unregisterCallback(id) {
          callbacks.delete(id);
        },
        convertFileSrc(filePath) {
          return filePath;
        },
        async invoke(cmd, args) {
          switch (cmd) {
            case "get_local_bridge_status":
            case "get_mcp_status":
            case "local_bridge_fetch":
            case "read_plugin_media_chunk":
              return window.kapTestBridgeCommand(cmd, args);
            case "check_external_metadata_changes": return {hasChanges:false};
            case "plugin:event|listen":
            case "plugin:event|unlisten":
            case "plugin:event|emit":
            case "plugin:window|set_title":
            case "plugin:log|log":
              return 1;
            case "plugin:app|version":
              return "1.2.7-rc.1";
            case "get_load_status":
              return { success: true, preferenceLoaded: true, message: null };
            case "get_logs":
              return [];
            case "require_initial_setup":
              return false;
            case "get_preferences":
              return prefs;
            case "set_preferences":
              if (args && args.newPreference) Object.assign(prefs, args.newPreference);
              return null;
            case "get_app_state":
              return appState;
            case "save_app_state":
              return null;
            case "get_current_language_data":
              return { language: "ja-JP", data: locale };
            case "get_sorted_asset_summaries":
              return assets;
            case "get_filtered_asset_ids":
              return assets.map((a) => a.id);
            case "get_creator_names":
              return assets.map((a, i) => ({ priority: i, value: a.creator }));
            case "get_all_asset_tags":
              return [
                { priority: 1, value: "セセノラ対応" },
                { priority: 2, value: "パーカー" },
                { priority: 3, value: "lilToon" },
              ];
            case "get_avatar_wearable_categories":
              return [
                { priority: 1, value: "衣装" },
                { priority: 2, value: "ヘア" },
              ];
            case "get_avatar_wearable_supported_avatars":
              return [
                { priority: 1, value: "セセノラ" },
                { priority: 2, value: "シフォン" },
              ];
            case "get_world_object_categories":
            case "get_other_asset_categories":
              return [{ priority: 1, value: "その他" }];
            case "check_for_update":
              return false;
            case "get_changelog":
              return [];
            case "request_startup_deep_link_execution":
              return null;
            case "get_registration_statistics":
              return [];
            case "get_volume_statistics_cache":
              return null;
            default:
              return null;
          }
        },
      };
    }, { locale: jaLocale, assets: SAMPLE_ASSETS });

    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === bridge) return route.continue();
      if (url.origin !== origin) return route.abort();

      let relPath = url.pathname === "/" ? "/index.html" : url.pathname;
      let filePath = path.join(distDir, relPath.replace(/^\/+/, ""));
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, "index.html");
        relPath = "/index.html";
      }
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME[ext] || "application/octet-stream";

      const headers = relPath === "/index.html" ? { "Content-Security-Policy": csp } : {};
      return route.fulfill({
        status: 200,
        contentType,
        headers,
        body: fs.readFileSync(filePath),
      });
    });

    // 1. Real Top Page (SkyBlue default theme + real KonoAsset React UI)
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('text="オリジナル3Dモデル『セセノラ』"', { timeout: 15000 });
    await page.waitForTimeout(500);
    await maybeShot(page, "konoasset_real_1_top.png");

    // 2. Navigate to real Preference page via real gear button
    const gearBtn = page.locator("header button, aside button, [data-sidebar] button").filter({ has: page.locator("svg.lucide-settings") }).first();
    if (await gearBtn.count()) {
      await gearBtn.click();
    } else {
      await page.locator('button:has(svg)').first().click();
    }
    await page.waitForSelector("#kp-plugins-nav-btn", { timeout: 12000 });
    await page.waitForTimeout(300);

    // Confirm real sidebar items (一般設定 / データの移行 / 統計 / ログの確認) exist!
    await page.locator('button:has-text("一般設定")').waitFor({ state: "visible", timeout: 10000 });
    await page.locator('button:has-text("データの移行")').waitFor({ state: "visible", timeout: 10000 });
    await page.locator('button:has-text("ログの確認")').waitFor({ state: "visible", timeout: 10000 });

    assert.equal(await page.evaluate(() => "__KAP_BRIDGE_IPC__" in window), false);
    await page.getByRole("button", { name: "このアプリについて", exact: true }).click();
    const plusRepo = "https://github.com/Mao-yakisugi/KonoAssetsPlus";
    const plusIssues = "https://github.com/Mao-yakisugi/KonoAssetsPlus/issues";
    await page.locator('a[href="' + plusRepo + '"][target="_blank"]').waitFor({ state: "visible" });
    await page.locator('a[href="' + plusIssues + '"][target="_blank"]').waitFor({ state: "visible" });
    const links = await page.evaluate(() =>
      Array.from(document.links, (a) => ({ href: a.href, title: a.title || "" })),
    );
    const hrefs = links.map((item) => item.href);
    assert.ok(hrefs.includes(plusRepo));
    assert.ok(hrefs.includes(plusIssues));
    assert.ok(hrefs.includes("https://github.com/siloneco/KonoAsset"));
    assert.ok(hrefs.includes("https://github.com/siloneco/KonoAsset/blob/develop/CHANGELOG.md"));
    const upstreamDiscord = links.find((item) => item.href === "https://go.konoasset.dev/discord");
    assert.ok(upstreamDiscord, "Upstream Discord credit link should be present");
    assert.match(upstreamDiscord.title, /Not for KonoAsset\+Plus support/i);

    // 3. Open Plugins view (clean 12:26 layout with list first, collapsible sections closed at bottom)
    await page.click("#kp-plugins-nav-btn");
    await page.waitForSelector("#kp-plugins-list .kp-card", { timeout: 10000 });
    await page.waitForTimeout(350);

    const bundledOpen = await page.locator("#kp-bundled-pack-section").evaluate((el) => el.open);
    const mcpOpen = await page.locator("#kp-mcp-advanced-section").evaluate((el) => el.open);
    assert.equal(bundledOpen, false, "Bundled pack section must be collapsed by default");
    assert.equal(mcpOpen, false, "MCP/native section must be collapsed by default");
    await maybeShot(page, "konoasset_real_2_plugins_clean.png");

    // 4. Scroll down & expand MCP/Native section to confirm MCP default OFF and ready
    const mcpSummary = page.locator("#kp-mcp-advanced-section > summary");
    await mcpSummary.scrollIntoViewIfNeeded();
    await mcpSummary.click();
    await page.waitForSelector("#kp-mcp-card", { state: "visible" });
    await page.locator("#kp-mcp-card").scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    const mcpChecked = await page.locator("#kp-mcp-enabled").isChecked();
    assert.equal(mcpChecked, false, "MCP must be OFF by default");
    await maybeShot(page, "konoasset_real_3_plugins_mcp_open.png");

    // 5. Open Extension settings view to confirm real sidebar + settings layout
    await page.click("#kp-settings-nav-btn");
    await page.waitForSelector("#kp-pane-settings", { state: "visible" });
    await page.waitForTimeout(300);
    await maybeShot(page, "konoasset_real_4_settings_ext.png");

    assert.equal(errors.length, 0, "Page errors: " + errors.join("\n"));
    console.log("REAL_APP_UI_VERIFICATION_PASSED");
  } finally {
    await browser.close();
  }
});
