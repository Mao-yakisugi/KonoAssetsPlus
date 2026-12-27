require("./ui-bridge.js")(__filename, async ({ chromium, port, connect }) => {
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");

const shotDir = process.env.SHOT_DIR || "";
const sampleFontPath = process.env.SAMPLE_FONT_PATH || path.join(process.env.WINDIR, "Fonts/arial.ttf");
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
];

// Minimal valid 2x2 blue/cyan animated GIF (2 frames)
const TEST_GIF = Buffer.from(
  "4749463839610200020080000038bdf80284c721ff0b4e45545343415045322e300301000000" +
    "21f90404140000002c0000000002000200000202440100" +
    "21f90404140000002c00000000020002000002024c01003b",
  "hex"
);

// Minimal valid MP4 header for video element & upload verification
const TEST_MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]),
  Buffer.from([0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d]),
  Buffer.alloc(64),
]);

async function maybeShot(page, filename) {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: path.join(shotDir, filename) });
}

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kap-theme-e2e-"));
  const gifPath = path.join(tmpDir, "sky_wave.gif");
  const mp4Path = path.join(tmpDir, "ambient_loop.mp4");
  fs.writeFileSync(gifPath, TEST_GIF);
  fs.writeFileSync(mp4Path, TEST_MP4);

  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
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
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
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
        unregisterCallback(id) { callbacks.delete(id); },
        convertFileSrc(filePath) { return filePath; },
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
              return [{ priority: 1, value: "セセノラ対応" }];
            case "get_avatar_wearable_categories":
              return [{ priority: 1, value: "衣装" }];
            case "get_avatar_wearable_supported_avatars":
              return [{ priority: 1, value: "セセノラ" }];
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
      return route.fulfill({ status: 200, contentType, headers, body: fs.readFileSync(filePath) });
    });

    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('text="オリジナル3Dモデル『セセノラ』"', { timeout: 15000 });
    await page.waitForTimeout(400);

    // Open Preferences
    const gearBtn = page.locator("header button, aside button, [data-sidebar] button")
      .filter({ has: page.locator("svg.lucide-settings") }).first();
    if (await gearBtn.count()) await gearBtn.click();
    else await page.locator("button:has(svg)").first().click();

    await page.waitForSelector("#kp-plugins-nav-btn", { timeout: 12000 });

    // Open Custom Theme Studio panel in sidebar
    const themeNavBtn = page.locator('.kp-sidebar-plugin-item[data-plugin-id="official-theme-pack"] .kp-sidebar-plugin-btn');
    await themeNavBtn.waitFor({ state: "visible", timeout: 12000 });
    await themeNavBtn.click();

    const frame = page.frameLocator('iframe[data-plugin-frame-id="official-theme-pack"]');
    await frame.locator("#otp-bg-file").waitFor({ state: "attached", timeout: 12000 });

    // 1. Upload animated GIF background
    await frame.locator("#otp-bg-file").setInputFiles(gifPath);
    await page.waitForSelector('#kap-plugin-bg-layer img[data-kap-bg-media="image"]', { timeout: 10000 });
    const gifInfo = await page.evaluate(() => {
      const img = document.querySelector('#kap-plugin-bg-layer img[data-kap-bg-media="image"]');
      return img ? { complete: img.complete, w: img.naturalWidth, h: img.naturalHeight } : null;
    });
    assert.ok(gifInfo && gifInfo.w > 0, "GIF background must load with naturalWidth > 0: " + JSON.stringify(gifInfo));

    // 2. Apply frosted-glass preset & Lavender accent
    await frame.locator('button:has-text("ラベンダー")').click();
    await frame.locator('button:has-text("ふんわりすりガラス")').click();
    await page.waitForTimeout(300);
    const styleCss1 = await page.locator("#kap-plugin-colors").textContent();
    assert.ok(styleCss1.includes("#7c3aed"), "Lavender accent color applied");
    assert.ok(styleCss1.includes("backdrop-filter: blur(10px)"), "Frosted glass backdrop-filter applied");
    assert.ok(styleCss1.includes("border-radius: 12px"), "Radius 12px applied");

    // 3. Upload real user custom font (.woff2/.ttf)
    await frame.locator("#otp-font-file").setInputFiles(sampleFontPath);
    await page.waitForFunction(() => {
      const css = document.getElementById("kap-plugin-colors")?.textContent || "";
      return css.includes("KapCustomFont_");
    }, { timeout: 12000 });
    const loadedFonts = await page.evaluate(() =>
      Array.from(document.fonts)
        .filter((f) => f.family.startsWith("KapCustomFont_"))
        .map((f) => ({ family: f.family, status: f.status }))
    );
    assert.ok(
      loadedFonts.some((f) => f.status === "loaded"),
      "Custom font must be loaded in document.fonts: " + JSON.stringify(loadedFonts)
    );

    // Screenshot 1: Custom Theme Studio settings panel with GIF + glass + custom font
    await maybeShot(page, "theme_studio_1_panel.png");

    // 4. Upload MP4 video background and verify <video> element created with muted/loop/autoplay
    await frame.locator("#otp-bg-file").setInputFiles(mp4Path);
    await page.waitForSelector('#kap-plugin-bg-layer video[data-kap-bg-media="video"]', { timeout: 10000 });
    const videoInfo = await page.evaluate(() => {
      const v = document.querySelector('#kap-plugin-bg-layer video[data-kap-bg-media="video"]');
      return v ? { muted: v.muted, loop: v.loop, autoplay: v.autoplay, hasSrc: Boolean(v.src) } : null;
    });
    assert.deepEqual(videoInfo, { muted: true, loop: true, autoplay: true, hasSrc: true });

    // 5. Switch back to GIF and verify reload persistence
    await frame.locator("#otp-bg-file").setInputFiles(gifPath);
    await page.waitForSelector('#kap-plugin-bg-layer img[data-kap-bg-media="image"]', { timeout: 10000 });
    await page.waitForTimeout(400);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('#kap-plugin-bg-layer img[data-kap-bg-media="image"]', { timeout: 15000 });
    await page.waitForFunction(() => {
      const css = document.getElementById("kap-plugin-colors")?.textContent || "";
      return css.includes("KapCustomFont_") && css.includes("backdrop-filter: blur(10px)");
    }, { timeout: 15000 });
    await maybeShot(page, "theme_studio_2_top_applied.png");

    // 6. Verify Reset cleans up background layer & custom font
    const gearBtn2 = page.locator("header button, aside button, [data-sidebar] button")
      .filter({ has: page.locator("svg.lucide-settings") }).first();
    if (await gearBtn2.count()) await gearBtn2.click();
    await page.locator('.kp-sidebar-plugin-item[data-plugin-id="official-theme-pack"] .kp-sidebar-plugin-btn').click();
    const frame2 = page.frameLocator('iframe[data-plugin-frame-id="official-theme-pack"]');
    await frame2.locator("#otp-reset-all").click();
    await page.waitForFunction(() => !document.getElementById("kap-plugin-bg-layer"), { timeout: 10000 });

    assert.equal(errors.length, 0, "Page errors: " + errors.join("\n"));
    console.log("THEME_STUDIO_E2E_PASSED");
  } finally {
    await browser.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
