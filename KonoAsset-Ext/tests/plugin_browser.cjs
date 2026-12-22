// Run with the temporary bridge from browser_review.py.
const { chromium } = require("playwright");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const port = process.env.REVIEW_PORT;
const bridge = "http://127.0.0.1:" + port;
const origin = "http://tauri.localhost";
const read = path => fs.readFileSync(path, "utf8");
const csp = JSON.parse(read("src-backend/tauri/tauri.conf.json")).app.security.csp.replaceAll("18321", port);

(async () => {
  const browser = await chromium.launch({channel:"msedge",headless:true});
  try {
    const page = await browser.newPage();
    await page.context().grantPermissions(["local-network-access"], {origin});
    page.setDefaultTimeout(9500);
    page.on("pageerror", e => console.error(e.message));
    page.on("console", m => { if (m.type()==="error" && !m.text().includes("404")) console.error(m.text()); });
    let offline = false;
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin === bridge) return offline ? route.abort() : route.continue();
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/") return route.fulfill({
        headers:{"Content-Security-Policy":csp}, contentType:"text/html",
        body:'<meta charset="utf-8"><div id="root"><button data-preference-tab="logs">Logs</button></div><script src="/plus-plugins.js"></script><script src="/konoasset-plus.js"></script>'
      });
      if (["/plus-plugins.js","/konoasset-plus.js"].includes(url.pathname))
        return route.fulfill({contentType:"text/javascript", body:read("public"+url.pathname).replaceAll("18321",port)});
      return route.fulfill({status:404,body:""});
    });
    await page.addInitScript(() => window === top && localStorage.setItem("konoassets_plus_settings_v1",JSON.stringify({uiLang:"ja",onboardingDone:true})));
    await page.goto(origin + "/?noext");
    assert.equal(await page.locator("#kp-settings-nav-btn").count(),0);
    await page.goto(origin);
    await page.waitForFunction(() => window.KonoAssetsPluginAPI?.getLoadedPlugins().length === 2);
    const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--kap-plugin-accent").trim());
    assert.equal(await accent(), "#047857");
    const plugins = page.frames().filter(f=>f.url().endsWith("/plugin-frame"));
    assert.equal(plugins.length, 2);
    for (const frame of plugins) {
      assert.equal(await frame.evaluate(() => self.origin), "null");
    }
    const themeFrame = await page.locator('iframe[title*="Theme Sample"]').elementHandle();
    const isolated = await themeFrame.contentFrame();
    for (const values of [{"--unknown":"#abcdef"}, {"--kap-plugin-accent":"url(invalid)"}]) {
      assert(await isolated.evaluate(async values => {
        try { await window.api.theme.set(values); return false; } catch { return true; }
      }, values));
    }
    const color = () => page.locator("#kp-theme-save").evaluate(el=>getComputedStyle(el).backgroundColor);
    assert.equal(await color(), "rgb(4, 120, 87)");
    await page.locator("#kp-plugins-nav-btn").evaluate(el => el.click());

    await page.locator("#kp-plugins-list input[type=checkbox]").nth(1).waitFor({state:"attached"});
    const themeIndex = await page.evaluate(() => [...document.querySelector("#kp-plugins-list").children].findIndex(el=>el.textContent.includes("Theme Sample")));
    assert(themeIndex >= 0);
    await page.locator("#kp-plugins-list input[type=checkbox]").nth(themeIndex).evaluate(el=>el.click());
    await page.waitForFunction(() => !window.KonoAssetsPluginAPI.getLoadedPlugins().includes("theme-sample"));
    assert.equal(await accent(),"");
    assert.notEqual(await color(), "rgb(4, 120, 87)");
    const hello = page.frameLocator('iframe[title*="Hello"]');
    await hello.locator(".kap-hello-plugin-input").waitFor({state:"attached"});
    offline = true;
    await page.waitForFunction(() => document.querySelector("#kp-environment").textContent.includes("OFFLINE"));
    await page.locator("#kp-settings-nav-btn").evaluate(el=>el.click());
    assert(await page.locator("#kp-ui-lang").isVisible());
    offline = false;
    await page.waitForFunction(() => !document.querySelector("#kp-environment").textContent.includes("OFFLINE"));
    await page.waitForFunction(() => window.KonoAssetsPluginAPI.getLoadedPlugins().includes("hello-plugin"));
    const dashboard = await browser.newPage();
    dashboard.setDefaultTimeout(8000);
    const loaded = dashboard.waitForResponse(r => r.url().endsWith("/api/backups"));
    await dashboard.goto(bridge + "/dashboard.html");
    const initial = await (await loaded).json();
    await dashboard.waitForLoadState("networkidle");
    const headers = {"X-KonoAsset-Token": await dashboard.locator('meta[name="kap-api-token"]').getAttribute("content")};
    const change = await dashboard.request.post(bridge + "/api/config", {
      headers, data: {konoasset_data_dir: process.env.REVIEW_TARGET}
    });
    assert(change.ok());
    const current = (await change.json()).libraryId;
    assert.notEqual(current, initial.libraryId);
    for (let i=0; i<12; i++) {
      const result = await dashboard.request.post(bridge+"/api/backups",{headers,data:{libraryId:current}});
      assert(result.ok());
    }
    await dashboard.evaluate(() => { outfitSelectedAssetIds.add("stale"); });
    let requests = 0;
    dashboard.on("request",r=>{if (r.url().endsWith("/api/backups/prune")) requests++;});
    dashboard.once("dialog", d=>d.accept());
    const conflict = dashboard.waitForResponse(r=>r.url().endsWith("/api/backups/prune"));
    await dashboard.locator("#kap-prune-backups-btn").evaluate(el=>el.click());
    assert.equal((await conflict).status(),409);
    await dashboard.locator("dialog[open]").waitFor();
    assert.equal(await dashboard.evaluate(()=>outfitSelectedAssetIds.size),0);
    const list = await dashboard.request.get(bridge+"/api/backups",{headers});
    assert.equal((await list.json()).items.length,12);
    assert.equal(requests,1);
    console.log("OK dashboard stale selection, no replay, 12 backups");
    console.log("OK noext, sandbox, hello settings, theme allowlist, disable, offline, reconnect");
  } finally { await browser.close(); }
})().catch(e=>{console.error(e.message);process.exitCode=1;});
