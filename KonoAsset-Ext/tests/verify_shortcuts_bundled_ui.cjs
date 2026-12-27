require("./ui-bridge.js")(__filename, async ({ chromium, port, connect, activeCount }) => {
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const shotDir = process.env.SHOT_DIR || "";
const bridge = "http://127.0.0.1:" + port;
const origin = "http://tauri.localhost";
const read = (p) => fs.readFileSync(p, "utf8");
const csp = JSON.parse(read("src-backend/tauri/tauri.conf.json")).app.security.csp.replaceAll("18321", port);
const cssFile = fs.existsSync("dist/assets")
  ? fs.readdirSync("dist/assets").find((f) => f.endsWith(".css"))
  : null;
const appCss = cssFile ? read(path.join("dist/assets", cssFile)) : "";

const PREF_HTML = `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <title>KonoAsset+Plus</title>
  <link rel="stylesheet" href="/app.css" />
</head>
<body>
  <div id="root">
    <div class="h-screen w-screen flex flex-row selection:bg-primary selection:text-primary-foreground">
      <div class="group/sidebar-wrapper flex min-h-svh w-full">
        <div data-sidebar="sidebar" class="flex h-screen w-64 flex-col bg-sidebar text-sidebar-foreground border-r-2 py-4">
          <div data-sidebar="header" class="flex flex-col gap-2 p-2 w-64">
            <button type="button" class="inline-flex items-center justify-center gap-2 text-sm font-medium h-9 px-4 py-2 w-full rounded-full hover:bg-accent">
              <span>トップに戻る</span>
            </button>
          </div>
          <div data-sidebar="content" class="flex min-h-0 flex-1 flex-col gap-2 overflow-auto">
            <div data-sidebar="group" class="relative flex w-full min-w-0 flex-col p-2">
              <div data-sidebar="group-content" class="w-full text-sm p-2">
                <button data-preference-tab="settings" class="inline-flex items-center justify-center gap-2 text-sm font-medium h-9 px-4 py-2 w-full rounded-full bg-primary text-primary-foreground shadow-xs"><span>設定</span></button>
              </div>
              <div data-sidebar="group-content" class="w-full text-sm p-2">
                <button data-preference-tab="statistics" class="inline-flex items-center justify-center gap-2 text-sm font-medium h-9 px-4 py-2 w-full rounded-full bg-secondary text-secondary-foreground shadow-xs"><span>統計</span></button>
              </div>
              <div data-sidebar="group-content" class="w-full text-sm p-2">
                <button data-preference-tab="logs" class="inline-flex items-center justify-center gap-2 text-sm font-medium h-9 px-4 py-2 w-full rounded-full bg-secondary text-secondary-foreground shadow-xs"><span>ログ</span></button>
              </div>
            </div>
          </div>
          <div data-sidebar="footer" class="flex flex-col gap-2 p-2">
            <div class="p-2">
              <button data-preference-tab="about" class="inline-flex items-center justify-center gap-2 text-sm font-medium h-9 px-4 py-2 w-full rounded-full bg-secondary text-secondary-foreground shadow-xs"><span>このアプリについて</span></button>
            </div>
            <div class="flex justify-center text-sm text-muted-foreground select-none">KonoAsset+Plus v0.1.0-beta.1</div>
          </div>
        </div>
        <div class="w-full h-screen px-12 py-8 bg-background text-foreground" id="native-right-pane"></div>
      </div>
    </div>
  </div>
  <script src="/plus-plugins.js"></script>
  <script src="/konoasset-plus.js"></script>
</body>
</html>`;

async function maybeShot(page, filename) {
  if (!shotDir) return;
  await page.screenshot({ path: path.join(shotDir, filename) });
}

  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    await connect(page);
    await page.context().grantPermissions(["local-network-access"], { origin });
    page.setDefaultTimeout(12000);
    const consoleErrors = [];
    page.on("pageerror", (e) => consoleErrors.push(String(e)));

    await page.route(origin + "/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/" || url.pathname === "/preference") {
        await route.fulfill({
          status: 200,
          contentType: "text/html; charset=utf-8",
          headers: { "Content-Security-Policy": csp },
          body: PREF_HTML,
        });
      } else if (url.pathname === "/app.css") {
        await route.fulfill({ status: 200, contentType: "text/css; charset=utf-8", body: appCss });
      } else if (url.pathname === "/konoasset-plus.js") {
        await route.fulfill({
          status: 200,
          contentType: "application/javascript; charset=utf-8",
          body: read("public/konoasset-plus.js").replaceAll("http://127.0.0.1:18321", bridge),
        });
      } else if (url.pathname === "/plus-plugins.js") {
        await route.fulfill({
          status: 200,
          contentType: "application/javascript; charset=utf-8",
          body: read("public/plus-plugins.js"),
        });
      } else {
        await route.fulfill({ status: 404, body: "" });
      }
    });

    await page.addInitScript(() => {
      if (window === top) {
        localStorage.setItem(
          "konoasset_plus_settings_v1",
          JSON.stringify({ onboardingDone: true, themeEnabled: true, preset: "default" })
        );
      }
    });

    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#kp-settings-nav-btn", { timeout: 10000 });

    // 1. Open Plus settings and verify shortcut & Unity 1-key toggle UI
    await page.click("#kp-settings-nav-btn");
    await page.waitForSelector("#kp-unity-hotkey-input", { state: "visible" });
    await page.waitForTimeout(300);
    const initialVal = await page.inputValue("#kp-unity-hotkey-input");
    assert.equal(initialVal, "F9");

    // Scroll to bottom of settings pane to capture shortcut section
    await page.evaluate(() => {
      const pane = document.getElementById("kp-pane-settings");
      if (pane) pane.scrollTop = pane.scrollHeight;
    });
    await page.waitForTimeout(200);
    await maybeShot(page, "01_shortcuts_settings.png");

    // Change hotkey to Alt+Q and apply
    await page.fill("#kp-unity-hotkey-input", "Alt+Q");
    await page.click("#kp-unity-hotkey-apply");
    await page.waitForFunction(
      () => (document.getElementById("kp-st-unity-hotkey")?.textContent || "").includes("Alt+Q"),
      { timeout: 5000 }
    );

    // Open shortcut help modal via button
    await page.click("#kp-open-shortcut-help");
    await page.waitForSelector("#kp-shortcut-help-dialog", { state: "visible" });
    const helpText = await page.textContent("#kp-shortcut-help-dialog");
    assert.ok(helpText.includes("Alt+Q"), "Shortcut help dialog should reflect current Alt+Q hotkey");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#kp-shortcut-help-dialog", { state: "detached" });

    // 2. Open Plugins view via Alt+L shortcut!
    await page.keyboard.press("Alt+l");
    await page.waitForSelector("#kp-bundled-pack-section", { state: "visible", timeout: 5000 });
    await page.click("#kp-bundled-pack-section > summary");
    await page.waitForSelector("#kp-bundled-pack-card", { state: "visible", timeout: 5000 });
    await page.waitForFunction(
      total => document.getElementById("kp-bundled-pack-list")?.children.length === total, activeCount,
      { timeout: 5000 }
    );

    // Install all official bundled plugins via UI button
    await page.click("#kp-bundled-install-all");
    await page.waitForFunction(
      total => (document.getElementById("kp-bundled-pack-count")?.textContent || "").includes(total + " / " + total), activeCount,
      { timeout: 10000 }
    );
    await page.waitForTimeout(300);
    await maybeShot(page, "02_bundled_pack_plugins.png");

    // 3. Seed saved data into official-asset-notes via bridge API, refresh, and test 2-choice uninstall modal
    await page.evaluate(async (bridgeUrl) => {
      const fetch = window.__KAP_BRIDGE_IPC__.authorizedFetch;
      await fetch(`${bridgeUrl}/api/plugins/official-asset-notes/storage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: "entries_v1",
          value: [{ id: "1", title: "lilToon 調整数値", body: "影色 0.35 / PB Radius 0.04" }],
        }),
      });
    }, bridge);

    await page.click("#kp-plugins-rescan");
    await page.waitForTimeout(400);

    // Click uninstall button on official-asset-notes card
    const uninstallBtn = page.locator("#kp-plugins-list .kp-card", { hasText: "アセット辞書・メモ帳" }).getByRole("button", { name: "アンインストール" });
    await uninstallBtn.click();
    await page.waitForSelector("#kp-plugin-uninstall-dialog", { state: "visible" });
    const modalText = await page.textContent("#kp-plugin-uninstall-dialog");
    assert.ok(modalText.includes("保存データあり: 1 項目"), "Modal should show saved storage count");
    await maybeShot(page, "03_uninstall_choice_modal.png");

    // Choose "keep data" (uninstall plugin body only)
    await page.click("#kp-uninstall-keep-data-btn");
    await page.waitForSelector("#kp-plugin-uninstall-dialog", { state: "detached" });

    // Orphaned storage card should appear with official-asset-notes
    await page.waitForSelector("#kp-orphaned-storage-card", { state: "visible", timeout: 5000 });
    const orphanText = await page.textContent("#kp-orphaned-storage-card");
    assert.ok(orphanText.includes("アセット辞書・メモ帳") && orphanText.includes("entries_v1"),
      "Orphaned storage card should show kept data");
    const orphaned = await page.evaluate(async url =>
      (await window.__KAP_BRIDGE_IPC__.authorizedFetch(url)).json(), bridge + "/api/plugins/orphaned-storage");
    assert.ok(orphaned.items.some(item => item.id === "official-asset-notes" && item.keyCount === 1));

    // Scroll to bottom to verify orphaned storage panel cleanly
    await page.evaluate(() => {
      const pane = document.getElementById("kp-pane-plugins");
      if (pane) pane.scrollTop = pane.scrollHeight;
    });
    await page.waitForTimeout(200);
    await maybeShot(page, "04_orphaned_storage_and_reinstall.png");

    // Purge orphaned storage via UI button
    await page.locator("#kp-orphaned-storage-list button", { hasText: "残存データを完全削除" }).click();
    await page.waitForSelector("#kp-orphaned-storage-card", { state: "hidden", timeout: 5000 });

    assert.equal(consoleErrors.length, 0, "Unexpected page errors: " + consoleErrors.join("; "));
    console.log("E2E_SHORTCUTS_UNINSTALL_BUNDLED_PASS");
  } finally {
    await browser.close();
  }
});
