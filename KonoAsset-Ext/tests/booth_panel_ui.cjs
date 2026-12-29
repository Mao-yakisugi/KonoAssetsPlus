const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRequire } = require("node:module");
const plusRequire = createRequire(path.resolve(__dirname, "../../KonoAsset-Plus/package.json"));
const { chromium } = plusRequire("playwright");

let browser;
before(async () => {
  browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
});
after(async () => browser?.close());

const item = '<article><a href="https://shop.booth.pm/items/123456">衣装</a></article>';

async function mount(t, pathname, html, auto = false) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  // 一覧、注文詳細、ブリッジをすべてテスト内で用意する。
  await page.route("**/*", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8", body: "<main>" + html + "</main>",
  }));
  await page.goto("https://accounts.booth.pm" + pathname);
  await page.evaluate(({ auto, item }) => {
    window.batches = [];
    window.chrome.runtime = {
      async sendMessage({ path, body }) {
        if (path === "/api/config") {
          return { status: 200, text: JSON.stringify({ libraryId: "test", booth_auto_mode: auto }) };
        }
        window.batches.push(JSON.parse(body).items.map((i) => i.boothItemId));
        await new Promise((resolve) => { window.finishSend = resolve; });
        return { status: 200, text: '{"capturedCount":1}' };
      },
    };
    window.fetch = () => new Promise((resolve) => {
      window.finishOrder = (status = "発送完了") =>
        resolve(new Response("<main><div>" + status + "</div><p>Order</p>" + item + "</main>"));
    });
  }, { auto, item });
  await page.addScriptTag({ path: path.resolve(__dirname, "../extension/content_booth.js") });
  await page.waitForSelector("#ka-send-list");
  return page;
}

test("処理中に一覧追加・登録を続けて押しても一度だけ送信する", async (t) => {
  const page = await mount(t, "/library", item);
  await page.evaluate(() => {
    document.querySelector("#ka-send-list").click();
    document.querySelector("#ka-send-reg").click();
  });
  assert.deepEqual(await page.evaluate(() => window.batches), [[123456]]);
  await page.evaluate(() => window.finishSend());
  await page.waitForSelector("#ka-send-list:enabled");
});

test("一覧を空にした後は前の商品の送信を防ぎ、再表示後は新しい対象だけを送る", async (t) => {
  const page = await mount(t, "/library", item);
  await page.evaluate(() => document.querySelector("main").replaceChildren());
  await page.waitForSelector("#ka-send-list:enabled", { state: "detached" });
  await page.locator("main").evaluate((main, html) => { main.innerHTML = html; }, item.replace("123456", "789012"));
  await page.click("#ka-send-list");
  assert.deepEqual(await page.evaluate(() => window.batches), [[789012]]);
});

test("注文取得中に表示対象が変わったら古い注文を自動送信しない", async (t) => {
  const page = await mount(t, "/orders", '<a class="sheet" href="/orders/555555">発送完了</a>', true);
  await page.waitForFunction(() => !!window.finishOrder);
  await page.evaluate((html) => {
    history.pushState({}, "", "/library");
    document.querySelector("main").innerHTML = html;
    window.finishOrder();
  }, item.replace("123456", "789012"));
  await page.waitForFunction(() => window.batches.length > 0);
  assert.deepEqual(await page.evaluate(() => window.batches), [[789012]]);
});

test("英語の注文詳細を読み、支払済みの商品のみ自動送信する", async (t) => {
  const page = await mount(t, "/orders", '<a class="sheet" href="/orders/555555">Paid</a>', true);
  await page.waitForFunction(() => !!window.finishOrder);
  await page.evaluate(() => window.finishOrder("Paid"));
  await page.waitForFunction(() => document.querySelector("#ka-lib-desc").textContent !== "content.booth.scanningOrders");
  assert.deepEqual(await page.evaluate(() => window.batches), [[123456]]);
});

test("一覧に商品直リンクがあっても注文詳細で返金済みなら送信しない", async (t) => {
  const page = await mount(t, "/orders",
    '<article><a href="/orders/555555">発送完了</a><a href="https://shop.booth.pm/items/123456">衣装</a></article>',
    true);
  await page.waitForFunction(() => !!window.finishOrder);
  await page.evaluate(() => window.finishOrder("返金済"));
  await page.waitForFunction(() => document.querySelector("#ka-lib-desc").textContent !== "content.booth.scanningOrders");
  assert.deepEqual(await page.evaluate(() => window.batches), []);
  assert.equal(await page.isDisabled("#ka-send-list"), true);
});
