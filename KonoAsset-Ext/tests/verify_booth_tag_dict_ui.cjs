const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const port = process.env.REVIEW_PORT;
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
                <button data-preference-tab="logs" class="inline-flex items-center justify-center gap-2 text-sm font-medium h-9 px-4 py-2 w-full rounded-full bg-secondary text-secondary-foreground shadow-xs"><span>ログ</span></button>
              </div>
            </div>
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

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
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
    await page.waitForSelector("#kp-plugins-nav-btn", { timeout: 10000 });

    // 1. Open Plugins view and install official-booth-tag-dictionary via bundled pack
    await page.click("#kp-plugins-nav-btn");
    await page.waitForSelector("#kp-bundled-pack-section", { state: "visible" });
    await page.click("#kp-bundled-pack-section > summary");
    await page.waitForSelector("#kp-bundled-pack-card", { state: "visible" });
    await page.click("#kp-bundled-install-all");
    await page.waitForFunction(
      () => (document.getElementById("kp-bundled-pack-count")?.textContent || "").includes("5 / 5"),
      { timeout: 10000 }
    );

    // Open BOOTHタグ連動辞書 plugin panel from sidebar
    const sidebarBtn = page.locator('.kp-sidebar-plugin-item[data-plugin-id="official-booth-tag-dictionary"]');
    await sidebarBtn.waitFor({ state: "visible", timeout: 10000 });
    await sidebarBtn.click();

    const frame = page.frameLocator('iframe[data-plugin-frame-id="official-booth-tag-dictionary"]');
    await frame.locator("#btd-load-presets").waitFor({ state: "visible", timeout: 10000 });

    // 2. Load VRChat presets + add custom Manuka alias & autoTag rule
    await frame.locator("#btd-load-presets").click();
    await frame.locator("#btd-dict-list .btd-item").first().waitFor({ state: "visible", timeout: 5000 });

    await frame.locator("#btd-input-tag").fill("マヌカ");
    await frame.locator("#btd-input-cat").selectOption("アバター");
    await frame.locator("#btd-input-aliases").fill("Manuka対応, マヌカ対応");
    await frame.locator("#btd-input-autotags").fill("対応衣装");
    await frame.locator("#btd-input-note").fill("マヌカ用衣装・改変メモ（PB揺れ設定に注意）");
    await frame.locator("#btd-save-entry").click();
    await page.waitForTimeout(300);

    const dictText = await frame.locator("#btd-dict-list").textContent();
    assert.ok(dictText.includes("マヌカ"), "Manuka entry should appear in dictionary");
    assert.ok(dictText.includes("一致アセット 1件"), "Should match Gothic Dress asset via alias");
    await maybeShot(page, "01_booth_tag_dict_entries.png");

    // 3. Switch to BOOTH sync tab -> fetch BOOTH tags -> import missing BOOTH tags into asset
    await frame.locator('[data-btd-tab="booth"]').click();
    await frame.locator("#btd-fetch-booth-tags").waitFor({ state: "visible" });
    await frame.locator("#btd-fetch-booth-tags").click();

    const syncBtn = frame.locator('[data-sync-booth-asset="11111111-1111-4111-8111-111111111111"]');
    await syncBtn.waitFor({ state: "visible", timeout: 8000 });
    await maybeShot(page, "02_booth_tag_fetch_diff.png");

    await syncBtn.click();
    await page.waitForTimeout(400);

    // 4. Switch to Rule Apply tab -> Dry-Run preview -> Apply
    await frame.locator('[data-btd-tab="apply"]').click();
    await frame.locator("#btd-preview-rules").waitFor({ state: "visible" });
    await frame.locator("#btd-preview-rules").click();

    await frame.locator("#btd-preview-result").waitFor({ state: "visible", timeout: 8000 });
    const prevText = await frame.locator("#btd-preview-result").textContent();
    assert.ok(prevText.includes("+ マヌカ"), "Preview should add canonical マヌカ");
    assert.ok(prevText.includes("+ 対応衣装"), "Preview should add autoTag 対応衣装");
    assert.ok(prevText.includes("- Manuka対応"), "Preview should replace alias Manuka対応");
    assert.ok(prevText.includes("+ lilToon"), "Preview should normalize liltoon -> lilToon");
    assert.ok(prevText.includes("- liltoon"), "Preview should remove lowercase liltoon");
    assert.ok(prevText.includes("+ PhysBone"), "Preview should normalize PB対応 -> PhysBone");
    await maybeShot(page, "03_booth_tag_rule_preview.png");

    // Apply previewed rules and wait until preview panel clears after completion
    await frame.locator("#btd-apply-rules").click();
    await frame.locator("#btd-preview-result").waitFor({ state: "detached", timeout: 10000 });

    // Verify actual persisted tags via bridge API
    const updatedAssets = await page.evaluate(async (bridgeUrl) => {
      const s = await fetch(`${bridgeUrl}/api/session`);
      const { token } = await s.json();
      const r = await fetch(`${bridgeUrl}/api/assets`, { headers: { "X-KonoAsset-Token": token } });
      const data = await r.json();
      return data.items;
    }, bridge);

    const gothic = updatedAssets.find((a) => a.id === "11111111-1111-4111-8111-111111111111");
    const hair = updatedAssets.find((a) => a.id === "22222222-2222-4222-8222-222222222222");
    assert.ok(gothic.description.tags.includes("マヌカ"), "Gothic asset should have マヌカ");
    assert.ok(gothic.description.tags.includes("対応衣装"), "Gothic asset should have autoTag 対応衣装");
    assert.ok(gothic.description.tags.includes("ゴシック衣装"), "Gothic asset should have imported BOOTH tag ゴシック衣装");
    assert.ok(gothic.description.tags.includes("lilToon"), "Gothic asset should have normalized lilToon");
    assert.ok(!gothic.description.tags.includes("Manuka対応"), "Alias Manuka対応 should be replaced");
    assert.ok(!gothic.description.tags.includes("liltoon"), "Lowercase liltoon should be replaced");
    assert.ok(hair.description.tags.includes("PhysBone"), "Hair asset should have normalized PhysBone");
    assert.ok(!hair.description.tags.includes("PB対応"), "Alias PB対応 should be replaced");

    assert.equal(consoleErrors.length, 0, "Unexpected page errors: " + consoleErrors.join("; "));
    console.log("E2E_BOOTH_TAG_DICTIONARY_PASS");
  } finally {
    await browser.close();
  }
})();
