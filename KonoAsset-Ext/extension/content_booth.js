(() => {
  const API_BASE = "http://127.0.0.1:18321";
  const ITEM_URL_RE = /\/items\/(\d{4,12})(?:[/?#]|$)/;
  const i18n = window.KapI18n;
  const t = (k, v) => (i18n ? i18n.t(k, v) : k);

  const THEME_PALETTES = {
    light: { bg: "#ffffff", text: "#18181b", muted: "#71717a", border: "#e4e4e7", btnSec: "#f4f4f5", btnSecText: "#18181b", primary: "#e11d48", accent: "#2563eb", shadow: "0 8px 24px rgba(0,0,0,0.14)" },
    dark: { bg: "#14161a", text: "#eef1f6", muted: "#94a3b8", border: "#334155", btnSec: "#334155", btnSecText: "#ffffff", primary: "#ec4899", accent: "#3b82f6", shadow: "0 8px 24px rgba(0,0,0,0.45)" },
    discord: { bg: "#2b2d31", text: "#f2f3f5", muted: "#b5bac1", border: "#3f4147", btnSec: "#404249", btnSecText: "#f2f3f5", primary: "#5865f2", accent: "#4752c4", shadow: "0 8px 24px rgba(0,0,0,0.45)" },
    amoled: { bg: "#0d1117", text: "#e6edf3", muted: "#8b949e", border: "#21262d", btnSec: "#1c2430", btnSecText: "#e6edf3", primary: "#06b6d4", accent: "#0284c7", shadow: "0 8px 24px rgba(0,0,0,0.6)" },
    sakura_dark: { bg: "#241b26", text: "#fdf2f8", muted: "#c9a7ba", border: "#46304c", btnSec: "#3d2a42", btnSecText: "#fdf2f8", primary: "#f472b6", accent: "#ec4899", shadow: "0 8px 24px rgba(0,0,0,0.45)" },
    sakura_light: { bg: "#fff7fb", text: "#3b1d2e", muted: "#9d5c79", border: "#f5d0e6", btnSec: "#fce7f3", btnSecText: "#831843", primary: "#ec4899", accent: "#db2777", shadow: "0 8px 24px rgba(236,72,153,0.18)" },
    cyber: { bg: "#121a30", text: "#e2e8f0", muted: "#94a3b8", border: "rgba(168,85,247,0.4)", btnSec: "#1e2946", btnSecText: "#e2e8f0", primary: "#a855f7", accent: "#7c3aed", shadow: "0 8px 24px rgba(0,0,0,0.5)" },
  };
  let activeTheme = "light";

  function getPalette(themeName) {
    return THEME_PALETTES[themeName] || THEME_PALETTES.light;
  }

  function showToast(text, tone = "info") {
    const existing = document.getElementById("konoasset-ext-toast");
    if (existing) existing.remove();
    const el = document.createElement("div");
    el.id = "konoasset-ext-toast";
    const pal = getPalette(activeTheme);
    const bg = tone === "ok" ? (activeTheme.includes("light") ? "#ecfdf5" : "#065f46")
      : tone === "warn" ? (activeTheme.includes("light") ? "#fffbeb" : "#92400e")
      : pal.bg;
    const color = activeTheme.includes("light")
      ? (tone === "ok" ? "#065f46" : tone === "warn" ? "#92400e" : pal.text)
      : "#f8fafc";
    const border = tone === "ok" ? "#10b981" : tone === "warn" ? "#f59e0b" : pal.border;
    el.style.cssText = `
      position: fixed; right: 16px; bottom: 16px; z-index: 999999;
      background: ${bg}; color: ${color}; padding: 10px 14px;
      border-radius: 10px; font-size: 12px; font-family: system-ui, sans-serif;
      box-shadow: ${pal.shadow}; border: 1px solid ${border};
      max-width: 340px; line-height: 1.4;
    `;
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 4500);
  }

  let displayedLibraryId;
  async function bridgeFetch(url, options = {}) {
    const reply = await chrome.runtime.sendMessage({type: "kap-request", path: new URL(url).pathname, body: options.body, libraryId: displayedLibraryId});
    if (!reply?.status) throw new Error("Bridge unavailable");
    return new Response(reply.text, {status: reply.status});
  }

  async function getConfig() {
    let cfg = null;
    try {
      const res = await bridgeFetch(`${API_BASE}/api/config`);
      if (res.ok) {
        cfg = await res.json();
        displayedLibraryId ??= cfg.libraryId;
        activeTheme = cfg.ui_theme || "light";
      }
    } catch {}
    if (i18n) {
      let lang = cfg?.ui_lang || "";
      if (!lang && typeof chrome !== "undefined" && chrome?.storage?.local) {
        lang = await new Promise((resolve) => {
          chrome.storage.local.get({ ui_lang: "" }, (st) => resolve(st.ui_lang || ""));
        });
      }
      await i18n.setLang(lang || navigator.language || "ja");
    }
    return cfg;
  }

  // --- 価格文字列を Option A 標準の静的 JSON meta へ変換 ---
  function buildItemMeta(source, rawPrice) {
    const text = String(rawPrice || "").trim();
    let price = null;
    let currency = null;
    if (text) {
      const upper = text.toUpperCase();
      if (text.includes("¥") || text.includes("￥") || text.includes("円") || upper.includes("JPY")) currency = "JPY";
      else if (text.includes("$") || upper.includes("USD")) currency = "USD";
      else if (text.includes("€") || upper.includes("EUR")) currency = "EUR";
      else if (text.includes("£") || upper.includes("GBP")) currency = "GBP";
      else if (text.includes("₩") || upper.includes("KRW")) currency = "KRW";
      if (/(無料|free)/i.test(text)) {
        price = 0;
        if (!currency) currency = "JPY";
      } else {
        const numMatch = text.match(/(\d[\d,]*(?:\.\d+)?)/);
        if (numMatch) {
          const parsed = Number(numMatch[1].replace(/,/g, ""));
          if (Number.isFinite(parsed) && parsed >= 0) {
            price = parsed;
          }
        }
      }
    }
    return {
      source,
      price,
      currency,
      capturedAt: new Date().toISOString(),
    };
  }

  // --- 1. BOOTH 商品ページでの自動判定・キャプチャ ---
  function extractItemPageData() {
    const m = location.pathname.match(ITEM_URL_RE);
    if (!m) return null;
    const boothItemId = Number(m[1]);

    const titleEl =
      document.querySelector("h2.font-bold") ||
      document.querySelector("h1") ||
      document.querySelector('meta[property="og:title"]');
    const title = (
      titleEl?.tagName === "META" ? titleEl.getAttribute("content") : titleEl?.textContent
    )?.trim() || document.title.replace(/\s*-\s*BOOTH.*$/, "").trim();

    const shopEl =
      document.querySelector('a[href*=".booth.pm"] span') ||
      document.querySelector(".shop-name") ||
      document.querySelector('[data-product-brand]');
    const creator = shopEl?.textContent?.trim() || "";

    const priceEl = document.querySelector(".variation-price, .price, [class*='price']");
    const price = priceEl?.textContent?.trim().slice(0, 30) || "";

    const thumbEl = document.querySelector('meta[property="og:image"]');
    const thumbnailUrl = thumbEl?.getAttribute("content") || "";

    const descEl =
      document.querySelector(".js-item-description") ||
      document.querySelector('[class*="description"] p') ||
      document.querySelector('meta[property="og:description"]');
    const description = (
      descEl?.tagName === "META" ? descEl.getAttribute("content") : descEl?.textContent
    )?.trim().slice(0, 1500) || "";

    const tags = Array.from(document.querySelectorAll('a[href*="/items?tags"], .tag-label, a[href*="/search/"]'))
      .map((a) => a.textContent.trim().replace(/^#/, ""))
      .filter((t) => t && t.length <= 40)
      .slice(0, 20);

    const product = document.querySelector(".item-purchase, .item-variations, main");
    const purchased = Boolean(product && (
      product.querySelector('a[href*="/downloadables/"], .downloaded-badge') ||
      /この商品は購入済みです|購入済みのバリエーション/.test(product.innerText || "")
    ));

    const isAdult = Boolean(
      document.querySelector(".adult-badge, .r18-badge, [class*='adult'], [data-adult='true']") ||
      tags.some((tg) => /^(r-?18g?|18禁|nsfw|成人向け)$/i.test(tg)) ||
      /\bR-?18G?\b|18禁|成人向け/i.test(title)
    );

    return {
      boothItemId,
      url: location.href.split("?")[0],
      title,
      creator,
      price,
      thumbnailUrl,
      description,
      tags,
      purchased,
      isAdult,
      source: "auto_page",
      meta: buildItemMeta("booth", price),
    };
  }

  async function handleItemPage(cfg) {
    if (!cfg || !cfg.booth_auto_mode) return;
    const item = extractItemPageData();
    if (!item) return;

    // 閲覧しただけの未購入ページは既定で送信・トースト表示ともにスキップ
    if (!item.purchased && cfg.booth_capture_unpurchased !== true) {
      return;
    }

    try {
      const res = await bridgeFetch(`${API_BASE}/api/booth/auto-capture`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [item] }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (item.purchased) {
        if (data.autoRegistered && data.autoRegistered.registeredCount > 0) {
          const cat = data.autoRegistered.added?.[0]?.category || "-";
          showToast(t("content.booth.autoRegistered", { category: cat }), "ok");
        } else if (data.deferredBecauseRunning) {
          showToast(t("content.booth.deferredRunning"), "warn");
        } else {
          showToast(t("content.booth.addedPurchased"), "ok");
        }
      } else {
        showToast(t("content.booth.addedWishlist"), "info");
      }
    } catch {
      // ローカルブリッジ未起動時は静かにスキップ
    }
  }

  // --- 2. ライブラリ / 購入履歴ページのスキャンパネル ---
  function scanLibraryOrOrdersPage() {
    const map = new Map();
    const links = document.querySelectorAll('main a[href*="/items/"], .library a[href*="/items/"], .orders a[href*="/items/"]');
    links.forEach((a) => {
      const href = a.href || "";
      const m = href.match(ITEM_URL_RE);
      if (!m) return;
      const bid = Number(m[1]);
      if (map.has(bid)) return;

      if (a.closest("nav, aside, footer, .recommendations, .related-items")) return;
      const card = a.closest("li, article, tr, .order, .library-item, .gift") || a.parentElement;
      if (!card || /キャンセル|返金済み|支払い待ち|cancelled|refunded|awaiting payment/i.test(card.innerText)) return;
      if (location.pathname.includes("/orders") && !card.querySelector('a[href*="/downloadables/"]') &&
          !/支払済|発送済|取引完了|入金済|payment complete|shipped/i.test(card.innerText)) return;
      const rawTitle = a.textContent.trim();
      const title =
        rawTitle && rawTitle.length >= 2 && !rawTitle.includes("ダウンロード")
          ? rawTitle
          : card?.querySelector("h2, h3, .font-bold, .item-name")?.textContent?.trim() || "";

      const shopLink = card?.querySelector('a[href*=".booth.pm"]:not([href*="/items/"])');
      const creator = shopLink?.textContent?.trim() || "";
      const img = card?.querySelector("img");
      const thumbnailUrl = img?.src || "";

      map.set(bid, {
        boothItemId: bid,
        url: href.split("?")[0],
        title,
        creator,
        purchased: true,
        source: "library_scan",
        thumbnailUrl,
        tags: [],
      });
    });
    return Array.from(map.values());
  }

  function mountLibraryPanel(cfg) {
    const items = scanLibraryOrOrdersPage();
    if (!items.length) return;

    const isGiftPage = location.pathname.includes("/gifts");
    const pal = getPalette(activeTheme);

    const panel = document.createElement("div");
    panel.id = "konoasset-ext-lib-panel";
    panel.style.cssText = `
      position: fixed; right: 16px; bottom: 16px; z-index: 999999;
      background: ${pal.bg}; color: ${pal.text}; padding: 12px 14px;
      border-radius: 12px; font-family: system-ui, sans-serif; font-size: 12px;
      border: 1px solid ${pal.border}; box-shadow: ${pal.shadow};
      width: 325px;
    `;
    panel.innerHTML = `
      <div style="font-weight:700;margin-bottom:6px;display:flex;justify-content:space-between;align-items:center;">
        <span id="ka-lib-title"></span>
        <button id="ka-close" style="background:none;border:none;color:${pal.muted};cursor:pointer;font-size:14px;">×</button>
      </div>
      <div id="ka-lib-desc" style="color:${pal.muted};margin-bottom:8px;"></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button id="ka-send-list" style="flex:1;padding:7px 8px;border:none;border-radius:6px;background:${pal.accent};color:#fff;font-weight:600;cursor:pointer;"></button>
        <button id="ka-send-reg" style="flex:1;padding:7px 8px;border:none;border-radius:6px;background:${pal.primary};color:#fff;font-weight:600;cursor:pointer;"></button>
      </div>
      <div id="ka-panel-msg" style="margin-top:6px;color:${pal.muted};"></div>
    `;
    const kindLabel = isGiftPage ? t("content.booth.kindGifts") : t("content.booth.kindPurchased");
    panel.querySelector("#ka-lib-title").textContent = t("content.booth.libTitle", { kind: kindLabel });
    panel.querySelector("#ka-lib-desc").textContent = t("content.booth.detected", { count: items.length });
    panel.querySelector("#ka-send-list").textContent = t("content.booth.sendList");
    panel.querySelector("#ka-send-reg").textContent = t("content.booth.sendReg");
    document.body.appendChild(panel);

    panel.querySelector("#ka-close").addEventListener("click", () => panel.remove());

    async function sendBatch(autoRegister) {
      const msg = panel.querySelector("#ka-panel-msg");
      msg.textContent = t("content.booth.sending");
      try {
        const res = await bridgeFetch(`${API_BASE}/api/booth/auto-capture`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items,
            autoRegisterPurchased: autoRegister,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(i18n ? i18n.formatError(res.status, data.error) : (data.error || `HTTP ${res.status}`));
        if (autoRegister && data.autoRegistered) {
          msg.textContent = t("content.booth.regDone", {
            added: data.autoRegistered.registeredCount,
            skipped: data.autoRegistered.skippedExistingCount,
          });
        } else if (data.deferredBecauseRunning) {
          msg.textContent = t("content.booth.deferredBatch", { count: data.capturedCount });
        } else {
          msg.textContent = t("content.booth.listAdded", { count: data.capturedCount });
        }
      } catch (e) {
        msg.textContent = t("err.generic", { error: e.message });
      }
    }

    panel.querySelector("#ka-send-list").addEventListener("click", () => sendBatch(false));
    panel.querySelector("#ka-send-reg").addEventListener("click", () => sendBatch(true));

    // 自動モードONならページ表示時に購入済みリストへ自動同期
    if (cfg && cfg.booth_auto_mode) {
      sendBatch(Boolean(cfg.booth_auto_register_purchased));
    }
  }

  async function init() {
    const cfg = await getConfig();
    if (location.hostname === "accounts.booth.pm") {
      mountLibraryPanel(cfg);
    } else if (ITEM_URL_RE.test(location.pathname)) {
      await handleItemPage(cfg);
    }
  }

  init();
})();
