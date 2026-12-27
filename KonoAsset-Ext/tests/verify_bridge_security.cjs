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

// 同梱版を一時ライブラリで起動する。実際のユーザー設定や固定ポートは使用しない。
test("配布用ブリッジで認証、フォルダー取り込み、サムネイルを検証する", async (t) => {
  const root = fs.mkdtempSync(path.join(tmpdir(), "kap-release-"));
  const data = path.join(root, "data");
  const plugin = path.join(root, "plugin");
  const local = path.join(root, "local");
  const app = path.join(local, "dev.konoassets.plus.app");
  const config = path.join(plugin, "config.json");
  const token = randomUUID();
  const uuid = randomUUID();
  const images = path.join(data, "images");
  const metadata = path.join(data, "metadata");
  const ids = [randomUUID(), randomUUID()];
  for (const dir of [app, plugin, images, metadata]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(data, ".konoasset-plus.uuid"), uuid);
  fs.writeFileSync(path.join(app, "private-library.txt"), data);
  fs.writeFileSync(path.join(app, "preference.json"), JSON.stringify({ dataDirPath: data }));
  fs.writeFileSync(path.join(app, "library-selection.json"), JSON.stringify({ path: data, shared: false, uuid }));
  fs.writeFileSync(config, JSON.stringify({
    konoasset_data_dir: data, plugin_data_dir: plugin, port: 18321,
    watch_dirs: [], unity_projects: [], require_auth_token: false, api_token: token,
  }));
  fs.writeFileSync(path.join(metadata, "avatars.json"), JSON.stringify({
    version: 3, data: ids.map((id, i) => ({
      id, description: { name: "Avatar", creator: "Creator", dependencies: [], tags: [],
        createdAt: 123, memo: "", imageFilename: i + ".png" },
    })),
  }));
  fs.writeFileSync(path.join(images, "0.png"), Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  fs.writeFileSync(path.join(images, "1.png"), "<html>invalid image</html>");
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
  const post = (route, body) => fetch(origin + route, { method: "POST", headers, body: JSON.stringify(body) });
  await t.test("配布版では設定で認証を無効にしても読み取りにトークンが必要", async () => {
    assert.equal((await fetch(origin + "/api/assets")).status, 401);
    assert.equal((await fetch(origin + "/api/assets", { headers })).status, 200);
  });
  await t.test("プラグインのメディアを JSON で送信し、名前とバイト列を保持する", async () => {
    const manifest = { id: "media-fixture", name: "Media fixture", version: "1", permissions: ["theme"] };
    const dir = path.join(plugin, "plugins", manifest.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
    const scripts = ["theme.js", "api.js"].map(name =>
      fs.readFileSync(path.join(ext, "../KonoAsset-Plus/plus/plugins", name), "utf8"));
    const url = origin + "/api/plugins/media-fixture/media/banner";
    const api = require("node:vm").runInNewContext(scripts.join("\n") + "\ncreatePluginAPI(manifest)", {
      window: {}, manifest, Uint8Array, ArrayBuffer, btoa, BRIDGE_URL: origin,
      _bridgeFetch: async (target, options) => {
        assert.equal(target, url);
        assert.equal(options.headers["Content-Type"], "application/json");
        assert.equal(typeof options.body, "string");
        return fetch(target, { method: options.method, headers, body: options.body });
      },
    });
    const toggle = "/api/plugins/media-fixture/toggle";
    const listed = await (await fetch(origin + "/api/plugins", { headers })).json();
    const { contentHash } = listed.plugins.find(p => p.id === manifest.id);
    const expected = { enabled: true, expectedRuntime: "sandbox", expectedHash: contentHash };
    assert.equal((await post(toggle, { ...expected, expectedRuntime: "native" })).status, 409);
    // 一覧取得後に実行方式が変わった場合、起動も設定更新も行わない。
    const changed = { ...manifest, runtime: "native", permissions: ["backend:process"],
      backend: { runner: "python", entry: "fixture.py", transport: "none" } };
    fs.writeFileSync(path.join(dir, "fixture.py"), "# inactive test fixture");
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(changed));
    assert.equal((await post(toggle, { enabled: true, expectedRuntime: "sandbox" })).status, 409);
    fs.unlinkSync(path.join(dir, "fixture.py"));
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
    assert.equal((await post(toggle, expected)).status, 200);
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ ...manifest, version: "2" }));
    assert.equal((await post(toggle, { ...expected, enabled: false })).status, 409);
    const png = fs.readFileSync(path.join(images, "0.png"));
    const item = await api.theme.uploadMedia("banner", "日本語の背景.png", png);
    assert.equal(item.filename, "日本語の背景.png");
    assert.equal(item.size, png.length);
    const saved = await fetch(url, { headers });
    assert.equal(saved.status, 200);
    assert.deepEqual(Buffer.from(await saved.arrayBuffer()), png);
    // 従来の 16 MiB 境界を超えた位置も、実際の配布バイナリから 1 MiB 単位で取り出す。
    const chunk = 1024 * 1024;
    const large = Buffer.concat([png, Buffer.alloc(16 * chunk, 0x35)]);
    await api.theme.uploadMedia("banner", "large.png", large);
    let revision;
    for (let start = 0; start < large.length; start += chunk) {
      const end = Math.min(start + chunk, large.length);
      const part = await fetch(url, { headers: { ...headers, Range: "bytes=" + start + "-" + (start + chunk - 1) } });
      assert.equal(part.status, 206);
      assert.equal(part.headers.get("content-range"), "bytes " + start + "-" + (end - 1) + "/" + large.length);
      revision ??= part.headers.get("x-kap-media-revision");
      assert.ok(revision);
      assert.equal(part.headers.get("x-kap-media-revision"), revision);
      assert.ok(Buffer.from(await part.arrayBuffer()).equals(large.subarray(start, end)));
    }
  });
  await t.test("通常環境でフォルダー指定を拒否する", async () => {
    const response = await post("/api/plugins/install/folder", { folderPath: data });
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /test environment/);
  });
  await t.test("画像のみを安全なヘッダーで配信する", async () => {
    const read = (id) => fetch(origin + "/api/assets/" + id + "/thumbnail", { headers });
    const ok = await read(ids[0]);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
    assert.equal(ok.headers.get("content-security-policy"), "sandbox");
    assert.equal(ok.headers.get("content-type"), "image/png");
    assert.equal((await read(ids[1])).status, 415);
  });
  await t.test("ハッシュ走査と並行する読み取り、容量分析、プレビューを確認する", async (t) => {
    const get = async (route) => {
      const response = await fetch(origin + route, { headers });
      assert.equal(response.status, 200, route);
      return response.json();
    };
    const { libraryId } = await get("/api/config");
    const dir = path.join(data, "data", ids[0]);
    fs.mkdirSync(dir, { recursive: true });
    const bytes = Buffer.alloc(256 * 1024, 65);
    const count = 128;
    for (let i = 0; i < count; i++) fs.writeFileSync(path.join(dir, i + ".txt"), bytes);
    let done = false;
    const scan = post("/api/hashes/scan", { libraryId }).finally(() => { done = true; });
    let reads = 0;
    for (let i = 0; i < 12 && !done; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.deepEqual((await get("/api/licenses")).items, {});
      if (!done) reads++;
    }
    const result = await scan;
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { indexedFiles: count, skippedFiles: 0, uniqueHashes: 1 });
    // ロック解放は Rust 側で同期的に検証する。実行速度に依存する件数は記録にとどめる。
    t.diagnostic(`走査の応答より先に完了した読み取りは ${reads} 件`);
    const usage = await get("/api/storage/analyze?topN=1");
    assert.equal(usage.totalBytes, bytes.length * count);
    assert.equal(usage.duplicateSavingsBytes, bytes.length * (count - 1));
    assert.equal(usage.topAssets.length, 1);
    await get("/api/assets/health-check");
    const preview = await post("/api/assets/preview-archive", { libraryId, path: dir });
    assert.equal(preview.status, 200);
    assert.equal((await preview.json()).ok, true);
  });
  await t.test("ダッシュボード交換コードの単発消費、スコープ分離、plugin-frame CSP を HTTP で検証する", async () => {
    // 1. 不正な交換コードは 401 で拒否される
    const denied = await fetch(origin + "/api/dashboard-session/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "a".repeat(64) }),
    });
    assert.equal(denied.status, 401);

    // 2. マスター認証で発行した交換コードは 1 回だけ dashboard スコープのセッションへ交換できる
    const issued = await post("/api/dashboard-session/issue", {});
    assert.equal(issued.status, 200);
    const { code } = await issued.json();
    assert.ok(typeof code === "string" && code.length >= 32);

    const exchange = await fetch(origin + "/api/dashboard-session/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    assert.equal(exchange.status, 200);
    const session = await exchange.json();
    assert.equal(session.scope, "dashboard");
    assert.ok(typeof session.sessionToken === "string" && session.sessionToken.startsWith("kap_dash_"));

    // 3. 同一コードの再利用は 401 で拒否される（リプレイ防止）
    const replay = await fetch(origin + "/api/dashboard-session/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    assert.equal(replay.status, 401);

    // 4. dashboard スコープのトークンは通常設定読み取りのみ許可され、Admin API は 403 で遮断される
    const sessionHeaders = { "X-KonoAsset-Token": session.sessionToken };
    assert.equal((await fetch(origin + "/api/config", { headers: sessionHeaders })).status, 200);
    assert.equal((await fetch(origin + "/api/mcp/status", { headers: sessionHeaders })).status, 403);

    // 5. /plugin-frame は frame-ancestors 'self' と sandbox allow-scripts の CSP を付与する
    const frameResponse = await fetch(origin + "/plugin-frame");
    assert.equal(frameResponse.status, 200);
    const csp = frameResponse.headers.get("content-security-policy");
    assert.match(csp, /frame-ancestors 'self'/);
    assert.match(csp, /sandbox allow-scripts/);
  });
  await t.test("Edge でダッシュボードの交換コードを一度だけ使用できる", async (browserTest) => {
    let browser;
    try {
      browser = await chromium.launch({ channel: "msedge", headless: true });
    } catch (err) {
      if (process.env.CI) throw err;
      browserTest.skip(`Headless Edge unavailable in this environment: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
      return;
    }
    const issued = await post("/api/dashboard-session/issue", {});
    assert.equal(issued.status, 200);
    const { code } = await issued.json();
    try {
      const page = await browser.newPage();
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname !== "/test-parent") return route.continue();
        return route.fulfill({ contentType: "text/html", body:
          '<script>window.addEventListener("message", e => {' +
          'if(e.origin === location.origin && e.source === frames[0] && e.data.type === "kap-bridge-ready")' +
          'window.readyNonce=e.data.nonce})</script><iframe src="/dashboard.html"></iframe>' });
      });
      await page.goto(origin + "/test-parent");
      await page.waitForFunction(() => !!window.readyNonce);
      const frame = page.frames().find(f => f.url() === origin + "/dashboard.html");
      assert.ok(frame);
      await browserTest.test("言語通知や不一致の nonce では送信先を確定しない", async () => {
        await page.evaluate((code) => new Promise(resolve => {
          const child = frames[0];
          child.addEventListener("message", function received(e) {
            if (e.data.type !== "kap-bridge-code") return;
            child.removeEventListener("message", received);
            resolve();
          });
          child.postMessage({type:"konoassets-plus-lang", lang:"ja"}, location.origin);
          child.postMessage({type:"kap-bridge-code", nonce:"wrong", code}, location.origin);
        }), code);
        assert.equal(await frame.evaluate(() => appOrigin), null);
        assert.equal(await frame.evaluate(() => invokeParentUnityAction("send_asset", {})), null);
      });
      const [exchange] = await Promise.all([
        page.waitForResponse(origin + "/api/dashboard-session/exchange", { timeout: 10000 }),
        page.evaluate(code => frames[0].postMessage(
          {type:"kap-bridge-code", nonce:window.readyNonce, code}, location.origin
        ), code),
      ]);
      await frame.waitForFunction(() => appOrigin === location.origin && !_authHandshakeNonce);
      assert.equal(exchange.status(), 200);
      const session = await exchange.json();
      assert.equal(session.scope, "dashboard");
      assert.ok(session.sessionToken);
      const sessionHeaders = { "X-KonoAsset-Token": session.sessionToken };
      assert.equal((await fetch(origin + "/api/config", { headers: sessionHeaders })).status, 200);
      assert.equal((await fetch(origin + "/api/mcp/status", { headers: sessionHeaders })).status, 403);
      assert.equal((await post("/api/dashboard-session/exchange", { code })).status, 401);
      await browserTest.test("単独表示は交換済みセッションだけを受け付ける", async () => {
        const standalone = await browser.newPage();
        try {
          await standalone.goto(origin + "/dashboard.html");
          const gate = standalone.locator("#kap-token-gate");
          const input = gate.locator("input");
          await input.fill("a".repeat(64));
          const [denied] = await Promise.all([
            standalone.waitForResponse(origin + "/api/dashboard-session/exchange"),
            gate.locator("button").click(),
          ]);
          assert.equal(denied.status(), 401);
          assert.equal(await input.inputValue(), "");
          assert.equal(await standalone.evaluate(() => _apiToken), "");
          const issued = await post("/api/dashboard-session/issue", {});
          await input.fill((await issued.json()).code);
          await gate.locator("button").click();
          await gate.waitFor({state:"detached"});
          assert.equal(await standalone.evaluate(() => _apiToken.startsWith("kap_dash_") && appOrigin === null), true);
        } finally {
          await standalone.close();
        }
      });
      await browserTest.test("同一配信元のサンドボックスでトークンを照合できる", async () => {
        const frameResponse = await fetch(origin + "/plugin-frame");
        assert.equal(frameResponse.status, 200);
        const csp = frameResponse.headers.get("content-security-policy");
        assert.match(csp, /frame-ancestors 'self'/);
        assert.match(csp, /sandbox allow-scripts/);
        const token = randomUUID();
        const messages = await page.evaluate((token) => new Promise((resolve, reject) => {
          const frame = document.createElement("iframe");
          frame.sandbox = "allow-scripts";
          frame.src = `/plugin-frame#${encodeURIComponent(token)}&${encodeURIComponent(location.origin)}`;
          const timer = setTimeout(() => reject(new Error("Plugin frame timeout")), 5000);
          const received = [];
          const onHello = (event) => {
            if (event.source !== frame.contentWindow || event.data?.type !== "kap-plugin-frame-hello") return;
            if (event.data.handshakeToken !== token || !event.ports?.[0]) return;
            window.removeEventListener("message", onHello);
            const port = event.ports[0];
            port.onmessage = ({ data }) => {
              received.push(data);
              if (data?.op === "ready") {
                clearTimeout(timer);
                port.close();
                frame.remove();
                resolve(received);
              }
            };
            port.postMessage({ id: "test", permissions: [], renderer: "" });
          };
          window.addEventListener("message", onHello);
          document.body.append(frame);
        }), token);
        assert.deepEqual(messages, [
          { op: "handshake_ok", handshakeToken: token },
          { op: "ready", handshakeToken: token },
        ]);
      });
      await browserTest.test("許可されていない親ページの埋め込みを CSP で拒否する", async () => {
        // 応答のモックでは Edge のローカルネットワーク検査が先に働くため、別ポートで配信する。
        const parent = require("node:http").createServer((_, res) => {
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end('<iframe src="' + origin + '/plugin-frame"></iframe>');
        });
        parent.listen(0, "127.0.0.1");
        await once(parent, "listening");
        try {
          const otherPage = await browser.newPage();
          const cdp = await otherPage.context().newCDPSession(otherPage);
          await Promise.all([cdp.send("Audits.enable"), cdp.send("Network.enable")]);
          const violations = [];
          const failures = [];
          cdp.on("Audits.issueAdded", ({ issue }) => {
            const detail = issue.details.contentSecurityPolicyIssueDetails;
            if (detail) violations.push(detail.violatedDirective);
          });
          cdp.on("Network.loadingFailed", event => failures.push(event.blockedReason || event.errorText));
          await otherPage.goto("http://127.0.0.1:" + parent.address().port + "/");
          assert.ok(violations.some(rule => rule.startsWith("frame-ancestors")) || failures.includes("csp"),
            JSON.stringify({ violations, failures }));
          assert.ok(otherPage.frames().every(frame => frame.url() !== origin + "/plugin-frame"));
          await otherPage.close();
        } finally {
          parent.close();
        }
      });
    } finally {
      await browser.close();
    }
  });
});
