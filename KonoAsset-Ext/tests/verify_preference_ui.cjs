require("./ui-bridge.js")(__filename, async ({ chromium, port, connect }) => {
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

const LUCIDE = {
  chevronLeft: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
  home: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  settings: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
  importIcon: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m8 11 4 4 4-4"/><path d="M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4"/></svg>',
  barChart: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" x2="12" y1="20" y2="10"/><line x1="18" x2="18" y1="20" y2="4"/><line x1="6" x2="6" y1="20" y2="16"/></svg>',
  logs: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 12h8"/><path d="M13 18h8"/><path d="M13 6h8"/><path d="M3 12h1"/><path d="M3 18h1"/><path d="M3 6h1"/><path d="M8 12h1"/><path d="M8 18h1"/><path d="M8 6h1"/></svg>',
  info: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
};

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
            <button type="button" class="inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium h-9 px-4 py-2 w-full rounded-full hover:bg-accent hover:text-accent-foreground">
              ${LUCIDE.chevronLeft}${LUCIDE.home}<span>トップに戻る</span>
            </button>
          </div>
          <div data-sidebar="content" class="flex min-h-0 flex-1 flex-col gap-2 overflow-auto">
            <div data-sidebar="group" class="relative flex w-full min-w-0 flex-col p-2">
              <div data-sidebar="group-content" class="w-full text-sm p-2">
                <button data-preference-tab="settings" class="inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium h-9 px-4 py-2 w-full rounded-full bg-primary text-primary-foreground shadow-xs">${LUCIDE.settings}<span>設定</span></button>
              </div>
              <div data-sidebar="group-content" class="w-full text-sm p-2">
                <button data-preference-tab="adapter" class="inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium h-9 px-4 py-2 w-full rounded-full bg-secondary text-secondary-foreground shadow-xs">${LUCIDE.importIcon}<span>インポート / エクスポート</span></button>
              </div>
              <div data-sidebar="group-content" class="w-full text-sm p-2">
                <button data-preference-tab="statistics" class="inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium h-9 px-4 py-2 w-full rounded-full bg-secondary text-secondary-foreground shadow-xs">${LUCIDE.barChart}<span>統計</span></button>
              </div>
              <div data-sidebar="group-content" class="w-full text-sm p-2">
                <button data-preference-tab="logs" class="inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium h-9 px-4 py-2 w-full rounded-full bg-secondary text-secondary-foreground shadow-xs">${LUCIDE.logs}<span>ログ</span></button>
              </div>
            </div>
          </div>
          <div data-sidebar="footer" class="flex flex-col gap-2 p-2">
            <div class="p-2">
              <button data-preference-tab="about" class="inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium h-9 px-4 py-2 w-full rounded-full bg-secondary text-secondary-foreground shadow-xs">${LUCIDE.info}<span>このアプリについて</span></button>
            </div>
            <div class="flex justify-center text-sm text-muted-foreground select-none">
              KonoAsset+Plus v0.1.0-beta.1
            </div>
          </div>
        </div>
        <div class="w-full h-screen px-12 py-8 bg-background text-foreground" id="native-right-pane">
          <div class="space-y-8">
            <div class="flex flex-row items-center">
              <div class="space-y-2">
                <label class="text-xl font-medium">テーマ</label>
                <p class="text-muted-foreground text-sm">アプリのカラーテーマを選択します</p>
              </div>
            </div>
          </div>
        </div>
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
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    await connect(page);
    await page.context().grantPermissions(["local-network-access"], { origin });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === bridge) return route.continue();
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/") {
        return route.fulfill({
          headers: { "Content-Security-Policy": csp },
          contentType: "text/html",
          body: PREF_HTML,
        });
      }
      if (url.pathname === "/app.css") {
        return route.fulfill({ contentType: "text/css", body: appCss });
      }
      if (["/plus-plugins.js", "/konoasset-plus.js"].includes(url.pathname)) {
        return route.fulfill({
          contentType: "text/javascript",
          body: read("public" + url.pathname).replaceAll("18321", port),
        });
      }
      return route.fulfill({ status: 404, body: "" });
    });

    await page.addInitScript(() => {
      if (window === top) {
        localStorage.setItem(
          "konoassets_plus_settings_v1",
          JSON.stringify({ uiLang: "ja", onboardingDone: true })
        );
      }
    });

    await page.goto(origin);
    await page.waitForFunction(() => document.querySelectorAll(".kp-sidebar-plugin-item").length === 7);

    const isSkyBlue = (rgb) => {
      const m = rgb.match(/\d+/g);
      if (!m || m.length < 3) return false;
      const [r, g, b] = m.map(Number);
      return r < 45 && g > 140 && b > 210;
    };

    // 初期状態で Plus デフォルトの水色テーマ（Sky Blue）が適用されていることを確認
    const primaryBg = await page.evaluate(() => {
      const btn = document.querySelector('[data-preference-tab="settings"]');
      return getComputedStyle(btn).backgroundColor;
    });
    assert(isSkyBlue(primaryBg), `Default Plus theme must be sky blue, got ${primaryBg}`);

    // 1. 拡張機能タブ（右側ペイン統合・Plus 水色テーマ）
    await page.locator("#kp-settings-nav-btn").click();
    await page.waitForSelector("#kp-extensions-modal.open.kp-embedded");
    const extBox = await page.locator("#kp-extensions-modal").boundingBox();
    const sideBox = await page.locator('[data-sidebar="sidebar"]').boundingBox();
    assert(Math.abs(extBox.x - sideBox.width) <= 2, `Expected embedded left=${sideBox.width}, got ${extBox.x}`);
    assert.equal(await page.locator("#kp-close").isVisible(), false, "Close button should be hidden in embedded mode");
    await page.waitForTimeout(300);
    await maybeShot(page, "konoasset_ui_1_extensions.png");

    // テーマ・カスタムCSSタブを開き、本家ピンクへ切り替え＆戻せることを確認
    await page.locator('.kp-tab-btn[data-kptab="theme"]').click();
    await page.waitForSelector("#kp-pane-theme", { state: "visible" });
    await page.waitForTimeout(200);
    await maybeShot(page, "konoasset_ui_theme_settings.png");

    await page.locator("#kp-preset").selectOption("original_pink");
    await page.waitForTimeout(150);
    const pinkBg = await page.evaluate(() => {
      const btn = document.getElementById("kp-settings-nav-btn");
      return getComputedStyle(btn).backgroundColor;
    });
    assert(!isSkyBlue(pinkBg), `Switching preset to original_pink must restore rose pink, got ${pinkBg}`);

    // 水色標準へ戻す
    await page.locator("#kp-preset").selectOption("default");
    await page.waitForTimeout(150);
    const restoredSkyBg = await page.evaluate(() => {
      const btn = document.getElementById("kp-settings-nav-btn");
      return getComputedStyle(btn).backgroundColor;
    });
    assert(isSkyBlue(restoredSkyBg), `Switching preset back to default must restore sky blue, got ${restoredSkyBg}`);
    await page.locator('.kp-tab-btn[data-kptab="settings"]').click();

    // 2. プラグイン管理タブ（右側ペイン統合・本家ライト）
    await page.locator("#kp-plugins-nav-btn").click();
    await page.waitForSelector("#kp-plugins-modal.open.kp-embedded");
    await page.locator("#kp-plugins-list .kp-switch").first().waitFor({ state: "visible" });
    await page.waitForTimeout(250);
    await maybeShot(page, "konoasset_ui_2_plugins_list.png");

    // 3. 左サイドバーから「Hello Plugin」の個別項目を開く（右側ペイン内にiframe埋め込み）
    const helloSidebarItem = page.locator('.kp-sidebar-plugin-item[data-plugin-id="hello-plugin"]');
    await helloSidebarItem.locator(".kp-sidebar-plugin-btn").click();
    await page.waitForSelector("#kp-plugin-detail-modal.open.kp-embedded");
    const helloFrame = page.locator('iframe[data-plugin-frame-id="hello-plugin"]');
    assert.equal(await helloFrame.isVisible(), true, "Hello plugin iframe must be visible inline");
    assert.equal(await page.locator("dialog[open]").count(), 0, "No popup dialog should open");
    await page.waitForTimeout(250);
    await maybeShot(page, "konoasset_ui_3_plugin_detail.png");

    // 4. スクロール＆並び替え検証＋本家ダークモード確認
    const scrollInfo = await page.evaluate(() => {
      const list = document.getElementById("kp-sidebar-plugins-list");
      const footer = document.querySelector('[data-sidebar="footer"]');
      return {
        scrollHeight: list.scrollHeight,
        clientHeight: list.clientHeight,
        footerBottom: footer.getBoundingClientRect().bottom,
        viewportHeight: window.innerHeight,
      };
    });
    assert(scrollInfo.scrollHeight > scrollInfo.clientHeight, `Expected vertical scroll, got ${JSON.stringify(scrollInfo)}`);
    assert(scrollInfo.footerBottom <= scrollInfo.viewportHeight + 2, `Footer overflowed viewport: ${JSON.stringify(scrollInfo)}`);

    // 並び替え（2番目を1番目へ↑移動）して保存・リロード維持を確認
    const initialIds = await page.locator(".kp-sidebar-plugin-item").evaluateAll((els) => els.map((e) => e.dataset.pluginId));
    const secondId = initialIds[1];
    await page.locator(".kp-sidebar-plugin-item").nth(1).hover();
    await page.locator(".kp-sidebar-plugin-item").nth(1).locator(".kp-move-btn").nth(0).click();
    const afterIds = await page.locator(".kp-sidebar-plugin-item").evaluateAll((els) => els.map((e) => e.dataset.pluginId));
    assert.equal(afterIds[0], secondId, "Moved plugin should now be first");

    // 本家ダークモードへ切り替えてスクロール＆個別画面の見た目を確認
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      const list = document.getElementById("kp-sidebar-plugins-list");
      list.scrollTop = list.scrollHeight;
    });
    const lastItem = page.locator(".kp-sidebar-plugin-item").last();
    await lastItem.hover();
    await lastItem.locator(".kp-sidebar-plugin-btn").click();
    await page.waitForTimeout(250);
    await maybeShot(page, "konoasset_ui_4_sidebar_scroll_reorder.png");

    // リロード後も並び順が維持されていることを確認
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll(".kp-sidebar-plugin-item").length === 7);
    const reloadedIds = await page.locator(".kp-sidebar-plugin-item").evaluateAll((els) => els.map((e) => e.dataset.pluginId));
    assert.equal(reloadedIds[0], secondId, "Saved plugin order should persist across reload");

    // 本家タブ（「設定」）クリックで右側ペインが本家へ戻ることを確認
    await page.locator("#kp-settings-nav-btn").click();
    await page.waitForSelector("#kp-extensions-modal.open.kp-embedded");
    await page.locator('[data-preference-tab="settings"]').click();
    await page.waitForFunction(() => !document.getElementById("kp-extensions-modal").classList.contains("open"));
    assert.equal(await page.evaluate(() => document.body.classList.contains("kp-plus-tab-active")), false);

    assert.equal(errors.length, 0, "Page errors: " + errors.join("; "));
    console.log("ALL_UI_ASSERTIONS_PASSED", JSON.stringify(scrollInfo));
  } finally {
    await browser.close();
  }
});
