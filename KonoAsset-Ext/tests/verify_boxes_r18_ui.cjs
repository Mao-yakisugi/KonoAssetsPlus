const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const port = process.env.REVIEW_PORT;
const bridge = "http://127.0.0.1:" + port;
const origin = "http://tauri.localhost";
const shotDir = process.env.SHOT_DIR || "";
const read = (p) => fs.readFileSync(p, "utf8");
const csp = JSON.parse(read("src-backend/tauri/tauri.conf.json")).app.security.csp.replaceAll("18321", port);

async function saveShot(page, name) {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: path.join(shotDir, name), fullPage: false });
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    // ------------------------------------------------------------------
    // Part 1: Settings UI (MCP + REST API v1 + R-18 2-stage modal + Local Token)
    // ------------------------------------------------------------------
    const prefCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await prefCtx.grantPermissions(["local-network-access"], { origin });
    const prefPage = await prefCtx.newPage();
    prefPage.on("dialog", (d) => d.accept());
    const cssFile = fs.readdirSync("dist/assets").find((f) => f.endsWith(".css"));
    const appCss = cssFile ? read(path.join("dist/assets", cssFile)) : "";

    await prefPage.route(`${origin}/**`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/app.css") {
        return route.fulfill({ status: 200, contentType: "text/css", body: appCss });
      }
      if (url.pathname === "/konoasset-plus.js") {
        const js = read("public/konoasset-plus.js").replaceAll("http://127.0.0.1:18321", bridge);
        return route.fulfill({ status: 200, contentType: "application/javascript", body: js });
      }
      return route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        headers: { "Content-Security-Policy": csp },
        body: `<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body>
          <div id="root"><div class="h-screen w-screen flex flex-row">
            <div data-sidebar="sidebar" class="w-64 border-r-2">
              <div data-sidebar="content">
                <div data-sidebar="group"><div data-sidebar="group-content"><button data-preference-tab="logs">ログ</button></div></div>
              </div>
            </div>
            <main class="flex-1"><div class="p-6"></div></main>
          </div></div>
          <script src="/konoasset-plus.js"></script>
        </body></html>`,
      });
    });

    await prefPage.addInitScript(() => {
      if (window === top) {
        localStorage.setItem(
          "konoassets_plus_settings_v1",
          JSON.stringify({ uiLang: "ja", onboardingDone: true })
        );
      }
    });

    await prefPage.goto(`${origin}/preference`, { waitUntil: "domcontentloaded" });
    await prefPage.waitForSelector("#kp-plugins-nav-btn", { timeout: 10000 });
    await prefPage.click("#kp-plugins-nav-btn");
    await prefPage.waitForSelector("#kp-mcp-enabled:not([disabled])", { state: "attached", timeout: 10000 });

    await prefPage.locator("#kp-mcp-advanced-section > summary").click();
    await prefPage.waitForSelector("#kp-mcp-card", { state: "visible", timeout: 5000 });

    await prefPage.locator("#kp-mcp-enabled").evaluate((el) => el.click());
    await prefPage.waitForSelector("#kp-mcp-details", { state: "visible", timeout: 5000 });
    const restText = await prefPage.textContent("#kp-mcp-rest-base");
    assert.ok(restText.includes("/api/v1"), `Expected REST API base, got: ${restText}`);
    const r18Init = await prefPage.textContent("#kp-mcp-r18-badge");
    assert.ok(r18Init.includes("遮断中"), `Expected R-18 blocked badge, got: ${r18Init}`);

    await prefPage.locator("#kp-mcp-r18-toggle").evaluate((el) => el.click());
    await prefPage.waitForSelector("#kp-mcp-r18-modal", { timeout: 5000 });
    await prefPage.click("#kp-r18-confirm");
    await prefPage.waitForFunction(
      () => (document.getElementById("kp-mcp-r18-badge")?.textContent || "").includes("今回だけ許可"),
      null,
      { timeout: 5000 }
    );

    await prefPage.locator("#kp-mcp-enabled").evaluate((el) => el.click());
    await prefPage.waitForFunction(
      () => !document.getElementById("kp-mcp-enabled")?.checked && !document.getElementById("kp-mcp-enabled")?.disabled,
      null,
      { timeout: 5000 }
    );
    await prefPage.locator("#kp-mcp-enabled").evaluate((el) => el.click());
    await prefPage.waitForFunction(
      () => document.getElementById("kp-mcp-enabled")?.checked && !document.getElementById("kp-mcp-enabled")?.disabled && (document.getElementById("kp-mcp-r18-badge")?.textContent || "").includes("遮断中"),
      null,
      { timeout: 5000 }
    );

    await prefPage.locator("#kp-mcp-r18-toggle").evaluate((el) => el.click());
    await prefPage.waitForSelector("#kp-r18-persist-check", { timeout: 5000 });
    await prefPage.check("#kp-r18-persist-check");
    await prefPage.click("#kp-r18-confirm");
    await prefPage.waitForFunction(
      () => (document.getElementById("kp-mcp-r18-badge")?.textContent || "").includes("永続許可"),
      null,
      { timeout: 5000 }
    );

    await prefPage.locator("#kp-mcp-local-token-toggle").evaluate((el) => el.click());
    await prefPage.waitForFunction(
      () => document.getElementById("kp-mcp-local-token-box")?.style.display === "flex",
      null,
      { timeout: 5000 }
    );

    // REST API live connectivity test + audit log + OpenAPI & Kill-switch controls present
    assert.ok(await prefPage.locator("#kp-rest-api-enabled").isChecked(), "Expected REST API enabled with MCP");
    await prefPage.click("#kp-mcp-test-api");
    await prefPage.waitForFunction(
      () => (document.getElementById("kp-mcp-test-result")?.textContent || "").includes("接続OK"),
      null,
      { timeout: 5000 }
    );
    await prefPage.waitForFunction(
      () => (document.getElementById("kp-mcp-audit-list")?.textContent || "").includes("/api/v1/status"),
      null,
      { timeout: 5000 }
    );
    assert.equal(await prefPage.locator("#kp-mcp-copy-openapi").count(), 1);
    assert.equal(await prefPage.locator("#kp-mcp-copy-ai-prompt").count(), 1);
    assert.equal(await prefPage.locator("#kp-mcp-kill-switch").count(), 1);
    assert.equal(await prefPage.locator("#kp-migration-export-btn").count(), 1);
    await prefCtx.close();

    // ------------------------------------------------------------------
    // Part 2: Top Page Right-Corner Box Popover (max 300 + R-18 separate),
    //         Sort/Related Search (all boxes), and Share/Import
    // ------------------------------------------------------------------
    const topCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await topCtx.grantPermissions(["local-network-access"], { origin });
    const topPage = await topCtx.newPage();
    topPage.on("dialog", (d) => d.accept());

    const mockAssets = [
      {
        id: "av-e2e-1",
        assetType: "Avatar",
        name: "Sesenola Avatar",
        creator: "StudioTest",
        imageFilename: null,
        hasMemo: false,
        boothItemId: 11101,
        dependencies: [],
        publishedAt: null,
      },
      {
        id: "wear-e2e-1",
        assetType: "AvatarWearable",
        name: "Sky Hoodie",
        creator: "ShopA",
        imageFilename: null,
        hasMemo: false,
        boothItemId: 22201,
        dependencies: [],
        publishedAt: null,
      },
      {
        id: "wear-e2e-r18",
        assetType: "AvatarWearable",
        name: "Secret Adult Set",
        creator: "ShopAdult",
        imageFilename: null,
        hasMemo: false,
        boothItemId: 33301,
        dependencies: [],
        publishedAt: null,
      },
    ];

    await topPage.addInitScript(({ bridgeUrl, assets }) => {
      window.__KAP_BRIDGE_URL__ = bridgeUrl;
      localStorage.setItem(
        "konoassets_plus_settings_v1",
        JSON.stringify({ uiLang: "ja", onboardingDone: true })
      );
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: () => 1,
        convertFileSrc: (p) => p,
        invoke: async (cmd) => {
          if (cmd === "require_initial_setup") return false;
          if (cmd === "get_load_status") return { success: true, message: null, preferenceLoaded: true };
          if (cmd === "get_sorted_asset_summaries") return assets;
          if (cmd === "get_filtered_asset_ids") return assets.map((a) => a.id);
          if (cmd === "get_app_state") return { sort: { sortBy: "CreatedAt", reversed: false }, displayStyle: "Grid" };
          if (cmd === "get_current_language_data") return { language: "ja-JP", data: {} };
          if (cmd === "get_preferences") {
            return {
              dataDirPath: "D:/mock",
              theme: "light",
              language: "ja-JP",
              deleteOnImport: false,
              useUnitypackageSelectedOpen: false,
              zipExtraction: false,
              resetSelectionOnFilterChange: false,
              updateChannel: "Stable",
            };
          }
          if (cmd === "check_for_update" || cmd === "do_not_notify_update") return false;
          if (cmd.startsWith("get_all_") || cmd.endsWith("_categories") || cmd === "get_creator_names") return [];
          if (cmd.startsWith("plugin:event|")) return 1;
          return null;
        },
      };
    }, { bridgeUrl: bridge, assets: mockAssets });
    topPage.on("pageerror", (e) => console.error("[topPage pageerror]", e.message));

    const distDir = path.resolve("dist");
    await topPage.route(`${origin}/**`, (route) => {
      const url = new URL(route.request().url());
      let rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
      let filePath = path.join(distDir, rel);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, "index.html");
      }
      const ext = path.extname(filePath);
      const mime =
        ext === ".html" ? "text/html; charset=utf-8"
        : ext === ".js" ? "application/javascript; charset=utf-8"
        : ext === ".css" ? "text/css; charset=utf-8"
        : ext === ".json" ? "application/json; charset=utf-8"
        : ext === ".png" ? "image/png"
        : "application/octet-stream";
      let body = fs.readFileSync(filePath);
      if (rel === "konoasset-plus.js") {
        body = Buffer.from(body.toString("utf8").replaceAll("http://127.0.0.1:18321", bridge), "utf8");
      }
      return route.fulfill({ status: 200, contentType: mime, body });
    });

    await topPage.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
    await topPage.waitForSelector('[data-kap-box-popover-trigger="true"]', { timeout: 15000 });
    await topPage.waitForSelector('[data-asset-id="wear-e2e-1"]', { timeout: 10000 });

    // 1) Clean original UI layout: NO horizontal bar rendered in normal mode
    assert.equal(await topPage.locator('[data-kap-box-aux-bar="true"]').count(), 0);
    assert.equal(await topPage.locator("[data-asset-id]").count(), 3);
    await saveShot(topPage, "konoasset_boxes_v2_1_top.png");

    // 2) Open right-corner Box Popover -> verify 9/300 quota + R-18 separate section
    await topPage.click('[data-kap-box-popover-trigger="true"]');
    await topPage.waitForSelector('[data-kap-box-popover="true"]', { timeout: 5000 });
    const quotaText = await topPage.textContent('[data-kap-box-quota="true"]');
    assert.ok(quotaText.includes("9/300"), `Expected 9/300 quota, got: ${quotaText}`);
    await topPage.waitForSelector('[data-kap-r18-separate-section="true"]', { timeout: 5000 });
    await saveShot(topPage, "konoasset_boxes_v2_2_box_popover.png");

    // Hide R-18 in All view
    await topPage.click('[data-kap-hide-r18-toggle="true"]');
    await topPage.waitForFunction(() => document.querySelectorAll("[data-asset-id]").length === 2, null, { timeout: 5000 });
    await topPage.click('[data-kap-hide-r18-toggle="true"]');
    await topPage.waitForFunction(() => document.querySelectorAll("[data-asset-id]").length === 3, null, { timeout: 5000 });

    // Create a new dynamic box ("夏コーデ") -> quota becomes 10/300
    await topPage.click('[data-kap-create-box-btn="true"]');
    await topPage.waitForSelector('[data-kap-box-create-modal="true"]', { timeout: 5000 });
    await topPage.fill('[data-kap-create-box-name-input="true"]', "夏コーデ");
    await topPage.click('[data-kap-create-box-submit="true"]');
    await topPage.waitForFunction(
      () => (document.querySelector('[data-kap-box-popover-trigger="true"]')?.textContent || "").includes("夏コーデ"),
      null,
      { timeout: 5000 }
    );

    // Switch back to All and assign multiple assets (av-e2e-1 & wear-e2e-1) to the new box
    await topPage.click('[data-kap-box-popover-trigger="true"]');
    await topPage.waitForSelector('[data-kap-box-popover="true"]', { timeout: 5000 });
    const quotaAfter = await topPage.textContent('[data-kap-box-quota="true"]');
    assert.ok(quotaAfter.includes("10/300"), `Expected 10/300 quota, got: ${quotaAfter}`);
    await topPage.click('[data-box-tab="all"]');
    await topPage.waitForFunction(() => document.querySelectorAll("[data-asset-id]").length === 3, null, { timeout: 5000 });

    // Bulk add av-e2e-1 + wear-e2e-1 into 夏コーデ (box-11)
    await topPage.click('[data-kap-box-popover-trigger="true"]');
    await topPage.click('[data-kap-selection-mode-btn="true"]');
    await topPage.waitForSelector('[data-kap-bulk-toolbar="true"]', { timeout: 5000 });
    await topPage.click('[data-kap-select-asset="av-e2e-1"]');
    await topPage.click('[data-kap-select-asset="wear-e2e-1"]');
    await topPage.selectOption('[data-kap-bulk-target-select="true"]', "box-11");
    await topPage.click('[data-kap-bulk-add-btn="true"]');
    await topPage.click('[data-kap-bulk-toolbar="true"] button:has-text("終了")');

    // Switch to 夏コーデ (box-11) -> 2 assets inside
    await topPage.click('[data-kap-box-popover-trigger="true"]');
    await topPage.click('[data-box-tab="box-11"]');
    await topPage.waitForFunction(() => document.querySelectorAll("[data-asset-id]").length === 2, null, { timeout: 5000 });
    await topPage.waitForSelector('[data-kap-box-popover="true"]', { state: "detached", timeout: 5000 });

    // 3) Right-corner Sort / Related Search Popover inside box-11
    await topPage.click('[data-testid="status-bar-option-popover-trigger"]');
    await topPage.waitForSelector('[data-kap-sort-related-popover="true"]', { timeout: 5000 });
    await topPage.waitForTimeout(250);
    await saveShot(topPage, "konoasset_boxes_v2_3_sort_related.png");

    // Sort: Added Desc (wear-e2e-1 newer createdAt) vs Added Asc (av-e2e-1 older createdAt)
    await topPage.click('[data-kap-sort-added-desc="true"]');
    await topPage.waitForFunction(
      () => (document.querySelector('[data-kap-active-search-banner="true"]')?.textContent || "").includes("追加順"),
      null,
      { timeout: 5000 }
    );
    await topPage.click('[data-kap-sort-added-asc="true"]');
    await topPage.waitForFunction(
      () => (document.querySelector('[data-kap-active-search-banner="true"]')?.textContent || "").includes("古い順"),
      null,
      { timeout: 5000 }
    );

    // Related keyword search inside box-11 ("Casual" tag -> matches wear-e2e-1 only)
    await topPage.fill('[data-kap-box-search-input="true"]', "Casual");
    await topPage.waitForFunction(() => document.querySelectorAll("[data-asset-id]").length === 1, null, { timeout: 5000 });
    assert.equal(await topPage.locator('[data-asset-id="wear-e2e-1"]').count(), 1);

    // Clear search -> both 2 assets return
    await topPage.click('[data-kap-popover-clear-search="true"]');
    await topPage.waitForFunction(() => document.querySelectorAll("[data-asset-id]").length === 2, null, { timeout: 5000 });
    await topPage.keyboard.press("Escape");

    // 4) Box Share modal -> shows URL & metadata (NO asset binary/files)
    await topPage.click('[data-kap-box-popover-trigger="true"]');
    await topPage.waitForSelector('[data-kap-share-active-box-btn="true"]', { timeout: 5000 });
    await topPage.click('[data-kap-share-active-box-btn="true"]');
    await topPage.waitForSelector('[data-kap-share-text-preview="true"]', { timeout: 5000 });
    await topPage.waitForSelector('[data-kap-box-popover="true"]', { state: "detached", timeout: 5000 });
    const sharePreview = await topPage.inputValue('[data-kap-share-text-preview="true"]');
    assert.ok(sharePreview.includes("https://booth.pm/ja/items/11101"), `Expected BOOTH URL in share text: ${sharePreview}`);
    assert.ok(sharePreview.includes("https://booth.pm/ja/items/22201"), `Expected BOOTH URL in share text: ${sharePreview}`);
    assert.ok(sharePreview.includes("アセット本体データなし"), `Expected no-asset-files notice: ${sharePreview}`);
    await topPage.waitForTimeout(250);
    await saveShot(topPage, "konoasset_boxes_v2_4_share_modal.png");
    await topPage.locator('[data-kap-box-share-modal="true"] button').first().click();

    // 5) Import shared box with 1 owned + 1 unowned item -> shows unowned URL list panel
    await topPage.click('[data-kap-box-popover-trigger="true"]');
    await topPage.click('[data-kap-import-box-btn="true"]');
    await topPage.waitForSelector('[data-kap-box-import-modal="true"]', { timeout: 5000 });
    const sampleImport = JSON.stringify({
      format: "konoasset-plus-box-share-v1",
      version: 1,
      includesAssetFiles: false,
      box: { name: "共有もらった箱", icon: "🎁" },
      items: [
        { name: "Sky Hoodie", creator: "ShopA", boothItemId: 22201, boothUrl: "https://booth.pm/ja/items/22201" },
        { name: "Unowned Wings", creator: "WingShop", boothItemId: 99999, boothUrl: "https://booth.pm/ja/items/99999" },
      ],
    });
    await topPage.fill('[data-kap-import-json-input="true"]', sampleImport);
    await topPage.click('[data-kap-import-preview-btn="true"]');
    await topPage.waitForSelector('[data-kap-import-preview-box="true"]', { timeout: 5000 });
    const prevTxt = await topPage.textContent('[data-kap-import-preview-box="true"]');
    assert.ok(prevTxt.includes("所持自動紐付け: 1件"), `Expected matched preview, got: ${prevTxt}`);
    assert.ok(prevTxt.includes("未所持URL保存: 1件"), `Expected unmatched preview, got: ${prevTxt}`);
    await topPage.click('[data-kap-import-box-submit="true"]');
    await topPage.waitForSelector('[data-kap-shared-unmatched-panel="true"]', { timeout: 5000 });
    assert.equal(await topPage.locator('[data-asset-id="wear-e2e-1"]').count(), 1);
    assert.equal(await topPage.locator('[data-kap-shared-rematch-btn="true"]').count(), 1);
    const unmatchedText = await topPage.textContent('[data-kap-shared-unmatched-panel="true"]');
    assert.ok(unmatchedText.includes("Unowned Wings"), `Expected unmatched item, got: ${unmatchedText}`);

    // 6) R-18 separate box check
    await topPage.click('[data-kap-box-popover-trigger="true"]');
    await topPage.click('[data-box-tab="box-10"]');
    await topPage.waitForSelector('[data-asset-id="wear-e2e-r18"]', { timeout: 5000 });

    await topCtx.close();
    console.log("ALL_BOXES_V2_UI_AND_SHARE_ASSERTIONS_PASSED");
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
