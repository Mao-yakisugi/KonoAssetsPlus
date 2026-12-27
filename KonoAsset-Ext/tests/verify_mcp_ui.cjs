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
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await connect(page);
    await page.context().grantPermissions(["local-network-access"], { origin });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", async (dlg) => {
      await dlg.accept();
    });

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
    await page.waitForSelector("#kp-plugins-nav-btn");
    await page.locator("#kp-plugins-nav-btn").click();
    await page.waitForSelector("#kp-plugins-modal.open.kp-embedded");
    await page.waitForSelector("#kp-mcp-enabled:not([disabled])", { state: "attached" });
    await page.waitForSelector("#kp-plugins-list .kp-card");

    // Expand MCP & native collapsible section (closed by default to keep plugin list clean)
    await page.locator("#kp-mcp-advanced-section > summary").click();
    await page.waitForSelector("#kp-mcp-card", { state: "visible" });

    // 1. MCP サーバーハブを ON
    await page.locator("#kp-mcp-enabled").evaluate((el) => el.click());
    await page.waitForSelector("#kp-mcp-details", { state: "visible" });
    await page.waitForTimeout(250);

    // 2. ネイティブプラグイン実行許可マスタースイッチを ON（確認ダイアログ承認）
    await page.locator("#kp-native-policy-toggle").evaluate((el) => el.click());
    await page.waitForFunction(() => {
      const b = document.getElementById("kp-native-policy-badge");
      return b && b.textContent.includes("ON");
    });
    await page.waitForTimeout(300);

    await maybeShot(page, "konoasset_mcp_1_plugins_hub.png");

    // 3. mcp-hello-native のトグルをクリックして 2 段階許可モーダルを表示
    const nativeCard = page.locator("#kp-plugins-list .kp-card", { hasText: "MCP Hello" });
    await nativeCard.scrollIntoViewIfNeeded();
    await nativeCard.locator(".kp-switch input").evaluate((el) => el.click());
    await page.waitForSelector("#kp-native-approve-dialog");
    await page.waitForTimeout(200);

    const approveBtn = page.locator("#kp-native-approve-dialog button.kp-btn.primary");
    assert.equal(await approveBtn.isDisabled(), true, "Approve button must start disabled");
    await maybeShot(page, "konoasset_mcp_2_approval_modal.png");

    // 4. 2 つのチェックボックスをオンにして許可 → 起動＆MCP ツール統合を検証
    const cbs = page.locator('#kp-native-approve-dialog input[type="checkbox"]');
    assert.equal(await cbs.count(), 2, "Must render 2 confirmation checkboxes");
    await cbs.nth(0).check();
    assert.equal(await approveBtn.isDisabled(), true, "Still disabled with 1 checkbox");
    await cbs.nth(1).check();
    assert.equal(await approveBtn.isDisabled(), false, "Enabled after 2 checkboxes");
    await approveBtn.click();

    await page.waitForSelector("#kp-native-approve-dialog", { state: "detached" });
    await page.waitForFunction(() => {
      const text = document.getElementById("kp-plugins-list")?.textContent || "";
      return text.includes("Native 稼働中");
    }, { timeout: 10000 });
    await page.waitForFunction(() => {
      const text = document.getElementById("kp-mcp-tools-list")?.textContent || "";
      return text.includes("plugin.mcp-hello-native.");
    }, { timeout: 10000 });
    await page.waitForTimeout(350);

    await page.evaluate(() => {
      const body = document.querySelector("#kp-plugins-modal .kp-body");
      if (body) body.scrollTop = 0;
    });
    await page.waitForTimeout(150);
    await maybeShot(page, "konoasset_mcp_3_native_running.png");

    // 5. ダークモードでプロセスログモーダルを確認
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.waitForTimeout(150);
    await nativeCard.locator("button", { hasText: "ログ" }).click();
    await page.waitForSelector("#kp-plugin-logs-dialog");
    await page.waitForTimeout(300);
    await maybeShot(page, "konoasset_mcp_4_logs_dark.png");

    assert.equal(errors.length, 0, "Page errors: " + errors.join("; "));
    console.log("ALL_MCP_UI_ASSERTIONS_PASSED");
  } finally {
    await browser.close();
  }
});
