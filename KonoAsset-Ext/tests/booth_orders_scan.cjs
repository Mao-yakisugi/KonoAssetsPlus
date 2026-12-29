const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXT_DIR = path.join(__dirname, "..", "extension");

function makeNode(tag, attrs = {}, children = []) {
  const node = {
    tagName: tag.toUpperCase(),
    id: attrs.id || "",
    className: attrs.className || "",
    href: attrs.href || "",
    src: attrs.src || "",
    _attrs: { ...attrs },
    _children: [],
    parentElement: null,
    get textContent() {
      if (typeof attrs.text === "string" && this._children.length === 0) return attrs.text;
      const parts = [];
      if (typeof attrs.text === "string") parts.push(attrs.text);
      for (const c of this._children) parts.push(c.textContent);
      return parts.join("\n");
    },
    get innerText() {
      return this.textContent;
    },
    getAttribute(name) {
      return name in this._attrs ? String(this._attrs[name]) : null;
    },
    matches(selector) {
      return selector.split(",").some((part) => matchesSimpleSelector(this, part.trim()));
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const c of n._children) {
          if (matchesSelectorChain(c, selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
  };
  for (const child of children) {
    child.parentElement = node;
    node._children.push(child);
  }
  return node;
}

function matchesSimpleSelector(el, sel) {
  if (!el || !sel) return false;
  if (sel.includes(":not(")) {
    const idx = sel.indexOf(":not(");
    const base = sel.slice(0, idx);
    const inner = sel.slice(idx + 5, -1);
    return matchesSimpleSelector(el, base) && !matchesSimpleSelector(el, inner);
  }
  const attrMatches = [];
  const stripped = sel.replace(/\[([^\]=]+)\*="([^"]+)"\]/g, (_, name, val) => {
    attrMatches.push({ name, val });
    return "";
  });
  for (const { name, val } of attrMatches) {
    const actual = name === "class" ? el.className : (el.getAttribute(name) || el[name] || "");
    if (!String(actual).includes(val)) return false;
  }
  if (!stripped) return true;
  const tokens = stripped.match(/(?:^[a-z0-9]+|\.[a-z0-9_-]+|#[a-z0-9_-]+)/gi) || [];
  for (const tk of tokens) {
    if (tk.startsWith(".")) {
      const cls = (el.className || "").split(/\s+/);
      if (!cls.includes(tk.slice(1))) return false;
    } else if (tk.startsWith("#")) {
      if (el.id !== tk.slice(1)) return false;
    } else {
      if (el.tagName !== tk.toUpperCase()) return false;
    }
  }
  return tokens.length > 0 || attrMatches.length > 0;
}

function matchesSelectorChain(el, selector) {
  return selector.split(",").some((part) => {
    const segments = part.trim().split(/\s+/);
    if (!matchesSimpleSelector(el, segments[segments.length - 1])) return false;
    if (segments.length === 1) return true;
    let cur = el.parentElement;
    for (let i = segments.length - 2; i >= 0; i -= 1) {
      while (cur && !matchesSimpleSelector(cur, segments[i])) {
        cur = cur.parentElement;
      }
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  });
}

function loadContentBoothExports(locationOverrides = {}) {
  const code = fs.readFileSync(path.join(EXT_DIR, "content_booth.js"), "utf8");
  const storageData = {};
  const sandbox = {
    console,
    URL,
    setTimeout,
    clearTimeout,
    location: {
      origin: "https://accounts.booth.pm",
      hostname: "accounts.booth.pm",
      pathname: "/orders",
      href: "https://accounts.booth.pm/orders",
      ...locationOverrides,
    },
    document: makeNode("document"),
    chrome: {
      storage: {
        local: {
          get(defaults, cb) {
            const res = {};
            for (const [k, v] of Object.entries(defaults || {})) {
              res[k] = k in storageData ? storageData[k] : v;
            }
            cb(res);
          },
          set(items, cb) {
            Object.assign(storageData, items);
            if (cb) cb();
          },
        },
      },
      runtime: { sendMessage: async () => ({ status: 200, text: "{}" }) },
    },
    __KAP_CONTENT_BOOTH_TEST__: true,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: "content_booth.js" });
  return { exports: sandbox.__KAP_CONTENT_BOOTH_EXPORTS__, storageData };
}

test("注文履歴一覧(/orders)の『発送完了』カードを検出し、キャンセル・支払い待ち・外部リンクを除外する", () => {
  const { exports } = loadContentBoothExports({ pathname: "/orders" });

  // コンテナに複数注文（発送完了＋キャンセル＋支払い待ち）が同居する実画面構成
  const doc = makeNode("div", {}, [
    makeNode("nav", {}, [
      makeNode("a", { href: "/orders/9990001", text: "発送完了 ナビ誤検出" }),
    ]),
    makeNode("div", { className: "orders-list" }, [
      makeNode("a", { href: "/orders/100001", className: "sheet" }, [
        makeNode("img", { src: "https://booth.pximg.net/c/128x128/base/i/6123456/thumb.jpg" }),
        makeNode("span", { text: "発送完了" }),
        makeNode("div", { className: "u-tpg-caption1", text: "Fin Ears [ ルルネ+]" }),
        makeNode("div", { text: "注文日時: 2026/12/25 03:14:14" }),
      ]),
      makeNode("a", { href: "/orders/100002", className: "sheet" }, [
        makeNode("img", { src: "https://booth.pximg.net/c/128x128/base/i/6123457/thumb.jpg" }),
        makeNode("span", { text: "キャンセル" }),
        makeNode("div", { className: "u-tpg-caption1", text: "Cancelled Item" }),
      ]),
      makeNode("a", { href: "/orders/100003", className: "sheet" }, [
        makeNode("img", { src: "https://booth.pximg.net/c/128x128/base/i/6123458/thumb.jpg" }),
        makeNode("span", { text: "支払い待ち" }),
        makeNode("div", { className: "u-tpg-caption1", text: "Unpaid Item" }),
      ]),
      makeNode("a", { href: "https://evil.example.com/orders/100004", className: "sheet" }, [
        makeNode("span", { text: "発送完了" }),
      ]),
      makeNode("div", { className: "order-row" }, [
        makeNode("a", { href: "/orders/100005" }, [
          makeNode("img", { src: "https://booth.pximg.net/c/128x128/base/i/6123459/thumb.jpg" }),
          makeNode("span", { text: "発送完了" }),
          makeNode("div", { className: "u-tpg-caption1", text: "MarineTails" }),
        ]),
      ]),
    ]),
  ]);

  const cards = exports.scanOrderSummaryCards(doc, "https://accounts.booth.pm");
  assert.equal(cards.length, 2);
  assert.equal(cards[0].orderId, "100001");
  assert.equal(cards[0].orderUrl, "https://accounts.booth.pm/orders/100001");
  assert.equal(cards[0].fallbackItemId, 6123456);
  assert.equal(cards[0].fallbackTitle, "Fin Ears [ ルルネ+]");
  assert.equal(cards[0].thumbnailUrl, "");
  assert.equal(cards[1].orderId, "100005");
  assert.equal(cards[1].fallbackItemId, 6123459);
});

test("resolveOrderCards が注文詳細のまとめ買い複数商品を抽出し、キャッシュにより再取得を防止する", async () => {
  const { exports } = loadContentBoothExports({ pathname: "/orders" });

  // 画像リンク(テキスト空) + タイトルリンクの2つの<a>が並ぶBOOTH典型構造 + 2商品まとめ買い
  const detailDocs = {
    "https://accounts.booth.pm/orders/200001": makeNode("div", {}, [
      makeNode("div", { className: "order-header", text: "ステータス: 発送完了" }),
      makeNode("div", { className: "sheet" }, [
        makeNode("a", { href: "https://shopA.booth.pm/items/7000001" }, [
          makeNode("img", { src: "https://booth.pximg.net/c/128x128/base/i/7000001/a.jpg" }),
        ]),
        makeNode("a", { href: "https://shopA.booth.pm/items/7000001", text: "Fin Ears [ ルルネ+]" }),
        makeNode("a", { href: "https://shopA.booth.pm/", text: "Shop A" }),
        makeNode("a", { href: "/downloadables/11111", text: "ダウンロード" }),
      ]),
      makeNode("div", { className: "sheet" }, [
        makeNode("a", { href: "https://shopB.booth.pm/items/7000002", text: "Clamel Maid Outfit" }),
        makeNode("a", { href: "https://shopB.booth.pm/", text: "Shop B" }),
      ]),
    ]),
  };

  let fetchCount = 0;
  const fetchImpl = async (url) => {
    fetchCount += 1;
    return {
      ok: Boolean(detailDocs[url]),
      text: async () => url,
    };
  };
  const parseHtml = (urlKey) => detailDocs[urlKey];

  const orderCards = [
    {
      orderId: "200001",
      orderUrl: "https://accounts.booth.pm/orders/200001",
      thumbnailUrl: "https://booth.pximg.net/base/i/7000001/fallback.jpg",
      fallbackItemId: 7000001,
      fallbackTitle: "Fin Ears [ ルルネ+]",
    },
  ];

  const progress = [];
  const items1 = await exports.resolveOrderCards(orderCards, {
    fetchImpl,
    parseHtml,
    delayMs: 0,
    onProgress: (d, t) => progress.push(`${d}/${t}`),
  });
  assert.equal(fetchCount, 1);
  assert.deepEqual(progress, ["1/1"]);
  assert.equal(items1.length, 2);
  assert.equal(items1[0].boothItemId, 7000001);
  assert.equal(items1[0].title, "Fin Ears [ ルルネ+]");
  assert.equal(items1[0].creator, "Shop A");
  assert.equal(items1[0].purchased, true);
  assert.equal(items1[1].boothItemId, 7000002);
  assert.equal(items1[1].title, "Clamel Maid Outfit");
  assert.equal(items1[1].creator, "Shop B");
  assert.equal(items1[0].thumbnailUrl, orderCards[0].thumbnailUrl);
  assert.equal(items1[1].thumbnailUrl, "");

  // 2回目はキャッシュから即解決され、再fetch 0回
  const items2 = await exports.resolveOrderCards(orderCards, {
    fetchImpl,
    parseHtml,
    delayMs: 0,
  });
  assert.equal(fetchCount, 1);
  assert.equal(items2.length, 2);
  assert.equal(items2[1].thumbnailUrl, "");
});

test("古いキャッシュを再取得し、同じ枠の画像を商品番号で選ぶ", async () => {
  const { exports } = loadContentBoothExports();
  const cache = { "200003": { cachedAt: 1, items: [{ boothItemId: 999999 }] } };
  const ids = [7000001, 7000002];
  const images = ids.map((id) => "https://booth.pximg.net/base/i/" + id + "/original.jpg");
  const detail = makeNode("article", { text: "発送完了" }, ids.map((id, i) =>
    makeNode("a", { href: "https://booth.pm/ja/items/" + id, text: "商品 " + i }, [
      makeNode("img", { src: images[i] }),
    ])
  ));
  const items = await exports.resolveOrderCards([
    { orderId: "200003", orderUrl: "https://accounts.booth.pm/orders/200003" },
  ], {
    cache,
    fetchImpl: async () => ({ ok: true, text: async () => "" }),
    parseHtml: () => detail,
  });
  assert.deepEqual(Array.from(items, (it) => it.boothItemId), ids);
  assert.deepEqual(Array.from(items, (it) => it.thumbnailUrl), images);
  assert.deepEqual(Array.from(cache["200003"].items, (it) => it.thumbnailUrl), images);
});

test("注文詳細でキャンセル・未払いが判明したら一覧画像から購入済みに戻さない", async () => {
  const { exports } = loadContentBoothExports();
  const card = {
    orderId: "200002",
    orderUrl: "https://accounts.booth.pm/orders/200002",
    fallbackItemId: 7000001,
  };
  for (const status of ["キャンセル", "返金済", "支払い待ち", "Unpaid", "Not paid"]) {
    const cache = {};
    const items = await exports.resolveOrderCards([card], {
      cache,
      fetchImpl: async () => ({ ok: true, text: async () => status }),
      parseHtml: (text) => makeNode("main", { text }, [
        makeNode("a", { href: "https://booth.pm/ja/items/7000001", text: "商品名" }),
      ]),
    });
    assert.equal(items.length, 0, status);
    assert.deepEqual(cache, {});
  }
});

test("英語の未払い・未発送・未完了を完了扱いせず、支払済みなら未発送でも対象にする", () => {
  const { exports } = loadContentBoothExports();
  const doc = makeNode("main", {}, [
    "Unpaid", "Not paid", "Unshipped", "Not completed", "Paid / Unshipped", "Completed",
  ].map((text, i) => makeNode("a", { className: "sheet", href: "/orders/" + (300001 + i), text })));
  assert.deepEqual(Array.from(exports.scanOrderSummaryCards(doc), (c) => c.orderId), ["300005", "300006"]);
});

test("商品や注文へのリンクを含むだけの共有・案内URLは取り込まない", () => {
  const { exports } = loadContentBoothExports();
  const doc = makeNode("main", { text: "発送完了" }, [
    makeNode("a", { href: "/help?back=/orders/999999", className: "sheet", text: "発送完了" }),
    makeNode("a", { href: "https://example.com/share?url=https://booth.pm/items/123456", text: "共有" }),
    makeNode("a", { href: "https://other.example/items/567890", text: "関連商品" }),
    makeNode("a", { href: "/ja/items/765432?ref=test", text: "購入商品" }),
  ]);
  assert.equal(exports.scanOrderSummaryCards(doc).length, 0);
  const items = exports.scanLibraryOrOrdersPage(doc, "/orders/111111");
  assert.deepEqual(Array.from(items, (it) => it.boothItemId), [765432]);
  assert.equal(items[0].url, "https://booth.pm/ja/items/765432");
});

test("resolveOrderCards は詳細フェッチ失敗時もサムネイルURL由来IDでフォールバック救済する", async () => {
  const { exports } = loadContentBoothExports({ pathname: "/orders" });
  const items = await exports.resolveOrderCards(
    [
      {
        orderId: "300001",
        orderUrl: "https://accounts.booth.pm/orders/300001",
        thumbnailUrl: "https://booth.pximg.net/c/128x128/base/i/8881234/sample.png",
        fallbackItemId: 8881234,
        fallbackTitle: "MarineTails",
      },
    ],
    {
      fetchImpl: async () => {
        throw new Error("network error");
      },
      delayMs: 0,
    }
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].boothItemId, 8881234);
  assert.equal(items[0].title, "MarineTails");
  assert.equal(items[0].purchased, true);
  assert.equal(items[0].url, "https://booth.pm/ja/items/8881234");
});

test("注文詳細ページ(/orders/123)直接訪問で『発送完了』ヘッダーを認識し、キャンセル注文は除外する", () => {
  const { exports } = loadContentBoothExports({ pathname: "/orders/555555" });

  const completedDoc = makeNode("div", {}, [
    makeNode("div", { className: "header", text: "発送完了" }),
    makeNode("div", { className: "sheet" }, [
      makeNode("a", { href: "https://creator.booth.pm/items/9001234", text: "Test Avatar Item" }),
    ]),
  ]);
  const completedItems = exports.scanLibraryOrOrdersPage(completedDoc, "/orders/555555");
  assert.equal(completedItems.length, 1);
  assert.equal(completedItems[0].boothItemId, 9001234);

  const cancelledDoc = makeNode("div", {}, [
    makeNode("div", { className: "header", text: "キャンセル" }),
    makeNode("div", { className: "sheet" }, [
      makeNode("a", { href: "https://creator.booth.pm/items/9001235", text: "Cancelled Item" }),
    ]),
  ]);
  const cancelledItems = exports.scanLibraryOrOrdersPage(cancelledDoc, "/orders/555556");
  assert.equal(cancelledItems.length, 0);
});

test("注文詳細ページの価格(.font-bold)・X共有リンク(ポストする)・72x72極小サムネを除外し、正しい商品名とショップ名を抽出する", () => {
  const { exports } = loadContentBoothExports({ pathname: "/orders/777777" });

  assert.equal(exports.ORDER_CACHE_KEY, "booth_order_items_cache_v2");
  assert.equal(exports.isInvalidTitleText("¥ 3,000"), true);
  assert.equal(exports.isInvalidTitleText("￥ 700"), true);
  assert.equal(exports.isInvalidTitleText("ポストする"), true);
  assert.equal(exports.isInvalidTitleText("Fin Ears [ ルルネ+]"), false);
  assert.equal(
    exports.isLowResBoothThumbnailUrl("https://booth.pximg.net/c/72x72_a2/base/i/6833178/thumb.jpg"),
    true
  );
  assert.equal(
    exports.isLowResBoothThumbnailUrl("https://booth.pximg.net/base/i/6833178/original.jpg"),
    false
  );

  // 実機の注文詳細画面と同じ構造: 画像リンク(空テキスト)が先、価格が .font-bold、X共有リンクに booth.pm が含まれテキストが「ポストする」
  const realOrderDoc = makeNode("div", {}, [
    makeNode("div", { className: "header", text: "発送完了" }),
    makeNode("div", { className: "sheet" }, [
      makeNode("a", { href: "https://realshop.booth.pm/items/6833178" }, [
        makeNode("img", { src: "https://booth.pximg.net/c/72x72/base/i/6833178/small.jpg" }),
      ]),
      makeNode("div", { className: "font-bold", text: "¥ 500" }),
      makeNode("a", {
        href: "https://twitter.com/intent/tweet?text=bought&url=https%3A%2F%2Frealshop.booth.pm%2Fitems%2F6833178",
        text: "ポストする",
      }),
      makeNode("a", { href: "https://realshop.booth.pm/items/6833178", text: "サメ耳アクセサリー" }),
      makeNode("a", { href: "https://realshop.booth.pm/", text: "RealShop公式" }),
      makeNode("a", { href: "/downloadables/99999", text: "ダウンロード" }),
    ]),
    // タイトルリンクが空テキストのみの場合も価格(.font-bold)は拾わない
    makeNode("div", { className: "sheet" }, [
      makeNode("a", { href: "https://onlyprice.booth.pm/items/6833179" }, [
        makeNode("img", { src: "https://booth.pximg.net/c/72x72/base/i/6833179/small.jpg" }),
      ]),
      makeNode("div", { className: "font-bold", text: "￥ 3,000" }),
      makeNode("a", {
        href: "https://x.com/intent/post?url=https://onlyprice.booth.pm/",
        text: "ポストする",
      }),
    ]),
  ]);

  const items = exports.extractItemsFromRoot(realOrderDoc, {
    pathname: "/orders/777777",
    source: "orders_scan",
  });
  assert.equal(items.length, 2);
  assert.equal(items[0].boothItemId, 6833178);
  assert.equal(items[0].title, "サメ耳アクセサリー");
  assert.equal(items[0].creator, "RealShop公式");
  assert.equal(items[0].thumbnailUrl, "");

  assert.equal(items[1].boothItemId, 6833179);
  assert.equal(items[1].title, "");
  assert.equal(items[1].creator, "");
  assert.equal(items[1].thumbnailUrl, "");
});
