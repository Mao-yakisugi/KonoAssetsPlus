/**
 * VTYLE Shop (https://shop.vtyle.com/products/*) 用コンテンツスクリプト
 * 多言語対応・XSS安全な textContent 代入
 */
(() => {
  const i18n = window.KapI18n;
  const t = (k, v) => (i18n ? i18n.t(k, v) : k);

  let displayedLibraryId;
  async function ensureLibraryId() {
    if (displayedLibraryId) return;
    try {
      const reply = await chrome.runtime.sendMessage({ type: "kap-request", path: "/api/config" });
      if (reply?.status && reply.status >= 200 && reply.status < 300) {
        const cfg = JSON.parse(reply.text || "{}");
        if (cfg.libraryId) displayedLibraryId = cfg.libraryId;
      }
    } catch {}
  }
  async function bridgeFetch(path, options = {}) {
    if (options.body && !displayedLibraryId) {
      await ensureLibraryId();
    }
    const reply = await chrome.runtime.sendMessage({type: "kap-request", path, body: options.body, libraryId: displayedLibraryId});
    if (!reply?.status) throw new Error("Bridge unavailable");
    return new Response(reply.text, {status: reply.status});
  }

  async function initLang() {
    if (!i18n) return;
    let lang = "";
    try {
      const res = await bridgeFetch("/api/config");
      if (res.ok) {
        const cfg = await res.json();
        displayedLibraryId ??= cfg.libraryId;
        lang = cfg.ui_lang || "";
      }
    } catch {}
    if (!lang && typeof chrome !== "undefined" && chrome?.storage?.local) {
      lang = await new Promise((resolve) => {
        chrome.storage.local.get({ ui_lang: "" }, (st) => resolve(st.ui_lang || ""));
      });
    }
    await i18n.setLang(lang || navigator.language || "ja");
  }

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

  function extractVtyleProduct() {
    const m = location.pathname.match(/\/products\/([A-Za-z0-9_-]+)/);
    if (!m) return null;
    const productId = m[1];
    const url = `https://shop.vtyle.com/products/${productId}`;
    const ogTitle = document.querySelector('meta[property="og:title"]')?.content || "";
    const h1 = document.querySelector("h1")?.textContent?.trim() || "";
    const title = (h1 || ogTitle || document.title || `VTYLE ${productId}`)
      .replace(/\s*[-|]\s*VTYLE\s*Shop.*$/i, "")
      .trim();
    const creator =
      document.querySelector('a[href*="/shops/"], a[href*="/creators/"]')?.textContent?.trim() ||
      "VTYLE Shop";
    const description =
      document.querySelector('meta[property="og:description"]')?.content || "";
    const priceEl = document.querySelector('.price, [data-price], [itemprop="price"]');
    const price = (priceEl?.getAttribute?.("content") || priceEl?.textContent || "").trim().slice(0, 30);
    return { productId, url, title, creator, description, price, meta: buildItemMeta("vtyle", price) };
  }

  async function mountVtylePanel() {
    if (document.getElementById("ka-vtyle-panel")) return;
    const item = extractVtyleProduct();
    if (!item) return;
    await initLang();

    const panel = document.createElement("div");
    panel.id = "ka-vtyle-panel";
    panel.style.cssText =
      "position:fixed;right:18px;bottom:18px;z-index:2147483647;background:#111827;color:#f8fafc;" +
      "border:1px solid #38bdf8;border-radius:12px;padding:12px 14px;font:600 12px/1.45 system-ui,sans-serif;" +
      "box-shadow:0 10px 28px rgba(0,0,0,.45);max-width:300px;";
    const addPanelNode = (parent, tag, id, styles) => {
      const node = document.createElement(tag);
      if (id) node.id = id;
      if (styles) node.style.cssText = styles;
      parent.appendChild(node);
      return node;
    };
    const headerRow = addPanelNode(panel, "div", "", "display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;");
    addPanelNode(headerRow, "span", "ka-vtyle-header", "color:#38bdf8;");
    addPanelNode(headerRow, "button", "ka-vtyle-close", "background:none;border:none;color:#94a3b8;cursor:pointer;").textContent = "×";
    addPanelNode(panel, "div", "ka-vtyle-title", "font-weight:500;margin-bottom:8px;color:#e2e8f0;word-break:break-word;");
    addPanelNode(panel, "button", "ka-vtyle-reg", "width:100%;padding:6px 10px;border:none;border-radius:6px;background:#0284c7;color:#fff;font-weight:700;cursor:pointer;");
    addPanelNode(panel, "div", "ka-vtyle-msg", "margin-top:6px;font-weight:400;color:#94a3b8;font-size:11px;");
    panel.querySelector("#ka-vtyle-header").textContent = t("content.vtyle.title");
    panel.querySelector("#ka-vtyle-title").textContent = item.title;
    panel.querySelector("#ka-vtyle-reg").textContent = t("content.vtyle.regBtn");
    document.body.appendChild(panel);

    document.getElementById("ka-vtyle-close")?.addEventListener("click", () => panel.remove());
    document.getElementById("ka-vtyle-reg")?.addEventListener("click", async () => {
      const msg = document.getElementById("ka-vtyle-msg");
      msg.textContent = t("content.vtyle.registering");
      try {
        const current = extractVtyleProduct() || item;
        const res = await bridgeFetch("/api/vtyle/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: [current], assetType: "AvatarWearable" }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(i18n ? i18n.formatError(res.status, data.error) : (data.error || `HTTP ${res.status}`));
        if (data.registeredCount > 0) {
          msg.style.color = "#34d399";
          msg.textContent = t("content.vtyle.regDone", { category: data.added?.[0]?.category || "-" });
        } else {
          msg.style.color = "#fbbf24";
          msg.textContent = t("content.vtyle.already");
        }
      } catch (e) {
        msg.style.color = "#f87171";
        msg.textContent = t("err.generic", { error: e.message });
      }
    });
  }

  let lastHref = "";
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      document.getElementById("ka-vtyle-panel")?.remove();
      if (/\/products\/[A-Za-z0-9_-]+/.test(location.pathname)) {
        setTimeout(mountVtylePanel, 600);
      }
    }
  }, 800);
})();
