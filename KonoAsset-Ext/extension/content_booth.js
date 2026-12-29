(() => {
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

  async function getConfig() {
    let cfg = null;
    try {
      const res = await bridgeFetch("/api/config");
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

    const license = extractLicenseFromPage(description, descEl);

    const payload = {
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
    if (license) payload.license = license;
    return payload;
  }

  function trimTrailingUrlPunct(url) {
    return String(url || "")
      .trim()
      .replace(/[)）\]］}｝>＞.,。、！!？?;；:：'"」』】〉》]+$/g, "");
  }

  function normalizeForLicenseMatch(raw) {
    return String(raw || "")
      .replace(/\u3000/g, " ")
      .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/（/g, "(")
      .replace(/）/g, ")")
      .replace(/：/g, ":");
  }

  function maskModifyFalsePositives(text) {
    return text
      .replace(
        /改変(?:後|済|済み|データ|版|した(?:もの|データ|ファイル|アセット|モデル)?|して|時)?(?:データ|版|ファイル|アセット|モデル)?(?:の|を)?(?:再配布|二次配布|再頒布)/gi,
        "[MASK_MOD_REDIST]"
      )
      .replace(/(?:再配布|二次配布|再頒布).{0,4}改変/gi, "[MASK_MOD_REDIST]")
      .replace(
        /(?:redistribution\s+of\s+modified|redistributing\s+modified|re-?distribute\s+modified)/gi,
        "[MASK_MOD_REDIST]"
      )
      .replace(
        /(?:R-?18|成人向け|センシティブ|NSFW)(?:向け|用)?(?:の)?(?:改変|modification|modify).{0,6}(?:禁止|NG|不可|お断り|prohibited|not\s+allowed)/gi,
        "[MASK_MOD_R18]"
      );
  }

  function extractLicenseFromPage(description, descEl) {
    const norm = normalizeForLicenseMatch(description);
    const lic = {
      allow_modify: "unknown",
      allow_redistribute: "unknown",
      allow_commercial: "unknown",
      require_credit: "unknown",
      license_url: "",
      notes: "",
    };

    // 1. ライセンス / 利用規約 URL の検出（VN3 優先・末尾句読点除去）
    const linkCandidates = [];
    const scope = descEl && descEl.tagName !== "META" ? descEl : document.querySelector("main") || document.body;
    if (scope) {
      scope.querySelectorAll("a[href]").forEach((a) => {
        const href = trimTrailingUrlPunct(a.href || "");
        if (!/^https?:\/\//i.test(href)) return;
        const label = (a.textContent || "").trim();
        linkCandidates.push({ href, label });
      });
    }
    const rawUrls = norm.match(/https?:\/\/[^\s<>"')）\]］}｝>＞。、，,]+/g) || [];
    rawUrls.forEach((href) => {
      const cleaned = trimTrailingUrlPunct(href);
      if (cleaned) linkCandidates.push({ href: cleaned, label: "" });
    });

    const vn3Link = linkCandidates.find(
      (c) => /vn3\.org|uvn3/i.test(c.href) || /\bVN3\b/i.test(c.label)
    );
    const termsLink =
      vn3Link ||
      linkCandidates.find(
        (c) =>
          /license|terms|kiyaku|tos|rule|agreement/i.test(c.href) ||
          /利用規約|ライセンス|規約|VN3|license|terms/i.test(c.label)
      );
    if (termsLink) {
      lic.license_url = termsLink.href.slice(0, 500);
    }

    // 2. 改変 (allow_modify) — 「改変後の再配布禁止」「R-18改変禁止」の誤爆をマスクして判定
    const mText = maskModifyFalsePositives(norm);
    if (/改変.{0,6}(?:条件付|条件|要相談|相談|要連絡|一部可|一部|応相談|制限)|一部改変|modification.{0,12}(?:conditional|ask|contact)/i.test(mText)) {
      lic.allow_modify = "conditional";
    } else if (/通常改変.{0,4}(?:OK|可|可能|許可|自由)/i.test(mText)) {
      lic.allow_modify = "ok";
    } else if (/(?:改変.{0,4}(?:禁止|NG|不可|お断り)|no\s+modif|modifications?\s+(?:not\s+allowed|prohibited|forbidden)|do\s+not\s+modify)/i.test(mText)) {
      lic.allow_modify = "ng";
    } else if (/(?:改変.{0,4}(?:OK|可|可能|自由|歓迎|許可)|modifications?\s*(?:ok|allowed|permitted)|modifiable)/i.test(mText)) {
      lic.allow_modify = "ok";
    }

    // 3. 再配布 (allow_redistribute)
    if (/(?:再配布|二次配布|再頒布).{0,6}(?:条件付|条件|要相談|相談|要連絡|応相談|一部|限定|許可を得)|redistribution.{0,12}(?:conditional|ask|contact)/i.test(norm)) {
      lic.allow_redistribute = "conditional";
    } else if (/(?:再配布|二次配布|再頒布|無断転載).{0,6}(?:禁止|NG|不可|お断り)|no\s+redistribut|redistribution\s+(?:not\s+allowed|prohibited|forbidden)|do\s+not\s+redistribute/i.test(norm)) {
      lic.allow_redistribute = "ng";
    } else if (/(?:再配布|二次配布|再頒布).{0,4}(?:OK|可|可能|自由|許可)|redistribution\s*(?:ok|allowed|permitted)/i.test(norm)) {
      lic.allow_redistribute = "ok";
    }

    // 4. 商用利用 (allow_commercial) — 「商用利用不可（個人配信はOK）」等を conditional 優先判定
    if (
      /商用(?:利用)?.{0,10}(?:不可|禁止|NG).{0,6}(?:\(|,|、|但し|ただし|※).{0,24}(?:個人|VTuber|配信|収益化|動画).{0,12}(?:OK|可|可能|許可)/i.test(norm) ||
      /商用(?:利用)?[はの]?(?:条件付|条件|要相談|相談|要連絡|応相談|個人.{0,4}可|一部)|個人(?:利用|の?収益化|VTuber)?.{0,8}(?:のみ|限定).{0,6}(?:OK|可|可能)|commercial.{0,12}(?:conditional|ask|contact|personal\s+streaming\s+ok)/i.test(norm)
    ) {
      lic.allow_commercial = "conditional";
    } else if (/(?:商用(?:利用)?.{0,4}(?:禁止|NG|不可|お断り)|非商用|non-?commercial|no\s+commercial|commercial\s+use\s+(?:not\s+allowed|prohibited|forbidden))/i.test(norm)) {
      lic.allow_commercial = "ng";
    } else if (/(?:商用(?:利用)?.{0,4}(?:OK|可|可能|自由|許可)|commercial(?:\s+use)?\s*(?:ok|allowed|permitted))/i.test(norm)) {
      lic.allow_commercial = "ok";
    }

    // 5. クレジット表記 (require_credit)
    if (/(?:クレジット(?:表記)?(?:は|も)?.{0,4}(?:不要|なし|無し|いりません)|no\s+credit|credit\s+(?:is\s+)?not\s+required)/i.test(norm)) {
      lic.require_credit = "not_required";
    } else if (/(?:クレジット(?:表記)?(?:は|も)?.{0,4}(?:任意|お好みで)|credit\s*(?:is\s+)?optional)/i.test(norm)) {
      lic.require_credit = "optional";
    } else if (/(?:クレジット(?:表記)?(?:は|も)?.{0,4}(?:必須|必要|明記|お願い)|credit\s*(?:is\s+)?required|must\s+credit|attribution\s+required)/i.test(norm)) {
      lic.require_credit = "required";
    }

    const isVn3 = Boolean(vn3Link) || /\bVN3\b|VN3ライセンス/i.test(norm);
    const hasSignal =
      lic.license_url !== "" ||
      lic.allow_modify !== "unknown" ||
      lic.allow_redistribute !== "unknown" ||
      lic.allow_commercial !== "unknown" ||
      lic.require_credit !== "unknown" ||
      isVn3;

    if (!hasSignal) return null;
    lic.notes = isVn3 ? "VN3ライセンス (BOOTH自動取得)" : "BOOTH自動取得";
    return lic;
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
      const res = await bridgeFetch("/api/booth/auto-capture", {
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

  function normalizeThumbnailUrl(raw) {
    if (!raw || typeof raw !== "string") return "";
    let url = raw.trim();
    if (!url) return "";
    if (url.startsWith("//")) url = `https:${url}`;
    if (!url.startsWith("https://")) return "";
    return url;
  }

  function extractUrlFromStyle(styleText) {
    if (!styleText) return "";
    const m = styleText.match(/background-image\s*:\s*url\(\s*(['"]?)(.*?)\1\s*\)/i);
    return m ? normalizeThumbnailUrl(m[2]) : "";
  }

  function extractFirstSrcsetUrl(srcset) {
    if (!srcset || typeof srcset !== "string") return "";
    const first = srcset.split(",")[0]?.trim().split(/\s+/)[0] || "";
    return normalizeThumbnailUrl(first);
  }

  function isLowResBoothThumbnailUrl(url) {
    if (!url || typeof url !== "string") return false;
    const m = url.match(/\/c\/(\d+)x(\d+)(?:_[a-z0-9]+)?\//i);
    if (!m) return false;
    const w = Number(m[1]);
    const h = Number(m[2]);
    return Number.isFinite(w) && Number.isFinite(h) && Math.max(w, h) < 200;
  }

  function scoreThumbnailCandidate(url, el, allowLowRes = false) {
    if (!url) return -1;
    if (!allowLowRes && isLowResBoothThumbnailUrl(url)) return -1;
    let score = 0;
    if (url.includes("booth.pximg.net")) score += 10;
    else if (url.includes("booth.pm")) score += 4;
    const cls = `${el?.className || ""} ${url}`.toLowerCase();
    if (/(avatar|shop[_-]?icon|user[_-]?icon|circle)/.test(cls)) score -= 20;
    if (isLowResBoothThumbnailUrl(url)) score -= 6;
    else if (/\/c\/\d+x\d+\//.test(url)) score += 2;
    return score;
  }

  function extractCardThumbnailUrl(card, options = {}) {
    if (!card) return "";
    const allowLowRes = Boolean(options.allowLowRes);
    const scoreForItem = (url, el) => {
      const imageId = url.match(THUMB_ITEM_ID_RE)?.[1];
      if (options.itemId && imageId && Number(imageId) !== options.itemId) return -1;
      return scoreThumbnailCandidate(url, el, allowLowRes);
    };
    let bestUrl = "";
    let bestScore = -1;

    for (const img of Array.from(card.querySelectorAll("img"))) {
      const rawCandidates = [
        img.getAttribute("data-original"),
        img.getAttribute("data-src"),
        img.getAttribute("data-lazy-src"),
        img.getAttribute("src"),
        extractFirstSrcsetUrl(img.getAttribute("data-srcset")),
        extractFirstSrcsetUrl(img.getAttribute("srcset")),
      ];
      for (const raw of rawCandidates) {
        const url = normalizeThumbnailUrl(raw);
        if (!url) continue;
        const score = scoreForItem(url, img);
        if (score > bestScore) {
          bestScore = score;
          bestUrl = url;
        }
      }
    }
    if (bestUrl && bestScore >= 0) return bestUrl;

    for (const node of [card, ...card.querySelectorAll('[style*="background-image"]')]) {
      const url = extractUrlFromStyle(node.getAttribute?.("style") || "");
      if (!url) continue;
      const score = scoreForItem(url, node);
      if (score > bestScore) {
        bestScore = score;
        bestUrl = url;
      }
    }
    return bestScore >= 0 ? bestUrl : "";
  }

  // --- 2. ライブラリ / 購入履歴ページのスキャンパネル ---
  const ORDER_URL_RE = /\/orders\/(\d{4,16})(?:[/?#]|$)/;
  const THUMB_ITEM_ID_RE = /\/i\/(\d{4,12})\//;
  const ORDER_CANCELLED_RE =
    /キャンセル|返金済|返金完了|支払い待ち|支払待ち|未払い|決済待ち|\b(?:cancelled|canceled|refunded|awaiting payment|unpaid|not (?:yet )?paid|payment pending)\b/i;
  const ORDER_COMPLETED_RE =
    /支払済|支払い済|支払完了|支払い完了|発送済|発送完了|取引完了|入金済|入金完了|購入完了|受け取り完了|受取完了|(?<!\bnot\s+(?:yet\s+)?)\b(?:payment complete|paid|shipped|delivered|completed)\b/i;
  const PRICE_ONLY_RE =
    /^(?:[¥￥$€£]\s*\d[\d,]*(?:\s*(?:円|JPY|USD))?|\d[\d,]*\s*(?:円|JPY|USD))$/i;
  const UI_NOISE_TEXT_RE =
    /^(?:無料|free|ダウンロード|download|ポストする|post|ツイート|tweet|シェア|share|詳細を見る|詳細|注文詳細|領収書|購入済み|purchased|ギフト|gift|ショップを見る|ショップへ|メッセージ|お問い合わせ|boost|ブースト|スキ!?|スキ済み)$/i;
  const ORDER_META_LINE_RE =
    /^(?:注文日時|注文番号|お支払い|支払方法|合計|小計|送料|order\s*date|order\s*#?|payment|total)\s*[:：]?/i;
  const EXCLUDED_ANCESTOR_SEL =
    'nav, header, aside, footer, .recommendations, .related-items, [class*="recommend"]';
  const CARD_ANCESTOR_SEL =
    "li, article, tr, .order, .order-item, .library-item, .gift, .sheet";
  const ORDER_CACHE_KEY = "booth_order_items_cache_v2";
  const ORDER_CACHE_MAX_ENTRIES = 500;
  const ORDER_FETCH_DELAY_MS = 250;
  const MAX_ORDERS_PER_SCAN = 40;

  function getNodeText(el) {
    if (!el) return "";
    // DOMParser の文書はレイアウトがなく、隣り合う要素が "PaidOrder" のようにつながる。
    const doc = el.ownerDocument;
    if (doc && !doc.defaultView && doc.createTreeWalker) {
      const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const parts = [];
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.parentElement?.closest("script, style, template")) parts.push(node.data);
      }
      return parts.join("\n");
    }
    return String(el.innerText || el.textContent || "");
  }

  function isInvalidTitleText(raw) {
    const text = String(raw || "").replace(/\s+/g, " ").trim();
    if (text.length < 2) return true;
    if (PRICE_ONLY_RE.test(text)) return true;
    if (UI_NOISE_TEXT_RE.test(text)) return true;
    if (ORDER_COMPLETED_RE.test(text) && text.length <= 24) return true;
    if (ORDER_CANCELLED_RE.test(text) && text.length <= 24) return true;
    if (ORDER_META_LINE_RE.test(text)) return true;
    if (/^\d{4}\/\d{2}\/\d{2}/.test(text)) return true;
    if (text.includes("ダウンロード") && text.length <= 24) return true;
    return false;
  }

  function extractShopCreatorFromCard(card, origin = location.origin) {
    if (!card || typeof card.querySelectorAll !== "function") return "";
    for (const a of Array.from(card.querySelectorAll("a[href]"))) {
      const rawHref = a.getAttribute?.("href") || a.href || "";
      if (!rawHref) continue;
      let parsed;
      try {
        parsed = new URL(rawHref, origin);
      } catch {
        continue;
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      const host = parsed.hostname.toLowerCase();
      if (
        !host.endsWith(".booth.pm") ||
        host === "accounts.booth.pm" ||
        host === "manage.booth.pm" ||
        host === "booth.pm"
      ) {
        continue;
      }
      if (
        parsed.pathname.includes("/items/") ||
        parsed.pathname.includes("/orders/") ||
        parsed.pathname.includes("/downloadables/")
      ) {
        continue;
      }
      const label = getNodeText(a).replace(/\s+/g, " ").trim();
      if (!label || UI_NOISE_TEXT_RE.test(label) || PRICE_ONLY_RE.test(label)) continue;
      return label.slice(0, 120);
    }
    return "";
  }

  function isOrderDetailPath(pathname) {
    return ORDER_URL_RE.test(String(pathname || ""));
  }

  function isOrdersListPath(pathname) {
    const p = String(pathname || "");
    return p.includes("/orders") && !isOrderDetailPath(p);
  }

  function parseBoothLink(anchor, origin) {
    try {
      const url = new URL(anchor.getAttribute?.("href") || anchor.href, origin);
      if (url.protocol !== "https:" || !/(^|\.)booth\.pm$/i.test(url.hostname)) return null;
      return url;
    } catch {
      return null;
    }
  }

  function parseOrderLink(anchor, origin) {
    const url = parseBoothLink(anchor, origin);
    if (url?.origin !== origin) return null;
    const orderId = url.pathname.match(ORDER_URL_RE)?.[1];
    return orderId ? { orderId, orderUrl: url.origin + url.pathname } : null;
  }

  function orderStatus(node) {
    const text = getNodeText(node).replace(/\s+/g, " ");
    if (ORDER_CANCELLED_RE.test(text)) return "excluded";
    if (node?.querySelector?.('a[href*="/downloadables/"]') || ORDER_COMPLETED_RE.test(text)) {
      return "completed";
    }
    return "unknown";
  }

  function detailStatus(root) {
    return orderStatus(root.querySelector?.("main") || root.body || root);
  }

  function countDistinctOrderLinks(container, origin) {
    if (!container || typeof container.querySelectorAll !== "function") return 0;
    const ids = new Set();
    for (const a of Array.from(container.querySelectorAll('a[href*="/orders/"]'))) {
      const link = parseOrderLink(a, origin);
      if (link) ids.add(link.orderId);
      if (ids.size > 1) return ids.size;
    }
    return ids.size;
  }

  function resolveSingleOrderCard(anchor, origin) {
    if (!anchor) return null;
    const closestCard = anchor.closest?.(CARD_ANCESTOR_SEL);
    if (closestCard && countDistinctOrderLinks(closestCard, origin) <= 1) {
      return closestCard;
    }
    if (anchor.parentElement && countDistinctOrderLinks(anchor.parentElement, origin) <= 1) {
      return anchor.parentElement;
    }
    return anchor;
  }

  function extractFallbackTitleFromCard(card) {
    if (!card) return "";
    const headings = Array.from(
      card.querySelectorAll?.(
        'h2, h3, .item-name, [class*="item-name"], [class*="caption1"], [class*="title"]'
      ) || []
    );
    for (const heading of headings) {
      const headingText = getNodeText(heading).replace(/\s+/g, " ").trim();
      if (!isInvalidTitleText(headingText)) {
        return headingText.slice(0, 200);
      }
    }
    const lines = getNodeText(card)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => !isInvalidTitleText(s));
    return (lines[0] || "").slice(0, 200);
  }

  function extractItemsFromRoot(root, options = {}) {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    const pathname = String(options.pathname ?? location.pathname ?? "");
    const origin = String(options.origin ?? location.origin ?? "https://accounts.booth.pm");
    const allowFallbackScope = options.allowFallbackScope !== false;
    const isOrdersPage = pathname.includes("/orders");
    const isDetailPage = isOrderDetailPath(pathname);

    let links = Array.from(
      root.querySelectorAll(
        'main a[href*="/items/"], .library a[href*="/items/"], .orders a[href*="/items/"]'
      )
    );
    if (!links.length && allowFallbackScope) {
      links = Array.from(root.querySelectorAll('a[href*="/items/"]'));
    }

    const pageStatus = isDetailPage
      ? options.pageStatus ?? detailStatus(root)
      : "unknown";
    if (pageStatus === "excluded") return [];

    const map = new Map();
    const anchorTitleIds = new Set();
    links.forEach((a) => {
      if (options.excludedCards?.some((card) => card.contains(a))) return;
      const url = parseBoothLink(a, origin);
      const m = url?.pathname.match(ITEM_URL_RE);
      if (!m) return;
      const bid = Number(m[1]);

      if (a.closest?.(EXCLUDED_ANCESTOR_SEL)) return;
      const card = a.closest?.(CARD_ANCESTOR_SEL) || a.parentElement;
      if (!card) return;
      const status = orderStatus(card);
      if (status === "excluded") return;
      if (isOrdersPage && status !== "completed" && pageStatus !== "completed") return;

      const rawTitle = (a.textContent || "").replace(/\s+/g, " ").trim();
      const hasValidAnchorTitle = !isInvalidTitleText(rawTitle);
      const title = hasValidAnchorTitle
        ? rawTitle.slice(0, 200)
        : extractFallbackTitleFromCard(card);

      const creator = extractShopCreatorFromCard(card, origin);
      const thumbnailUrl = extractCardThumbnailUrl(card, { itemId: bid });
      const normalizedUrl = url.hostname !== "accounts.booth.pm"
        ? url.origin + url.pathname
        : `https://booth.pm/ja/items/${bid}`;

      const prev = map.get(bid);
      if (prev) {
        if (hasValidAnchorTitle && (!anchorTitleIds.has(bid) || !prev.title)) {
          prev.title = title;
          anchorTitleIds.add(bid);
        } else if (!prev.title && title) {
          prev.title = title;
        }
        if (!prev.creator && creator) prev.creator = creator;
        if (!prev.thumbnailUrl && thumbnailUrl) prev.thumbnailUrl = thumbnailUrl;
        if (!prev.url && normalizedUrl) prev.url = normalizedUrl;
        return;
      }

      if (hasValidAnchorTitle) anchorTitleIds.add(bid);
      map.set(bid, {
        boothItemId: bid,
        url: normalizedUrl,
        title,
        creator,
        purchased: true,
        source: options.source || "library_scan",
        thumbnailUrl,
        tags: [],
      });
    });
    return Array.from(map.values());
  }

  function scanLibraryOrOrdersPage(root = document, pathname = location.pathname, excludedOrders) {
    // 詳細で除外した注文は、一覧に併記されている商品リンクからも取り込まない。
    const excludedCards = [];
    if (excludedOrders?.size) {
      for (const anchor of root.querySelectorAll('a[href*="/orders/"]')) {
        const link = parseOrderLink(anchor, location.origin);
        if (link && excludedOrders.has(link.orderId)) {
          excludedCards.push(resolveSingleOrderCard(anchor, location.origin));
        }
      }
    }
    return extractItemsFromRoot(root, {
      pathname,
      excludedCards,
      allowFallbackScope: true,
      source: "library_scan",
    });
  }

  function scanOrderSummaryCards(root = document, origin = location.origin) {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    const seen = new Set();
    const cards = [];
    const links = Array.from(root.querySelectorAll('a[href*="/orders/"]'));
    for (const a of links) {
      if (cards.length >= MAX_ORDERS_PER_SCAN) break;
      if (a.closest?.(EXCLUDED_ANCESTOR_SEL)) continue;
      const link = parseOrderLink(a, origin);
      if (!link || seen.has(link.orderId)) continue;
      const { orderId, orderUrl } = link;

      const card = resolveSingleOrderCard(a, origin);
      if (orderStatus(card) !== "completed") continue;

      seen.add(orderId);
      const rawThumbnailUrl = extractCardThumbnailUrl(card, { allowLowRes: true });
      const thumbnailUrl = isLowResBoothThumbnailUrl(rawThumbnailUrl) ? "" : rawThumbnailUrl;
      const thumbMatch = rawThumbnailUrl.match(THUMB_ITEM_ID_RE);
      const fallbackItemId = thumbMatch ? Number(thumbMatch[1]) : null;
      const fallbackTitle = extractFallbackTitleFromCard(card);
      cards.push({
        orderId,
        orderUrl,
        thumbnailUrl,
        fallbackItemId,
        fallbackTitle,
      });
    }
    return cards;
  }

  async function loadOrderCache() {
    if (typeof chrome === "undefined" || !chrome?.storage?.local?.get) return {};
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get({ [ORDER_CACHE_KEY]: {} }, (st) => {
          const raw = st?.[ORDER_CACHE_KEY];
          resolve(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {});
        });
      } catch {
        resolve({});
      }
    });
  }

  async function saveOrderCache(cache) {
    if (typeof chrome === "undefined" || !chrome?.storage?.local?.set) return;
    const entries = Object.entries(cache || {});
    if (entries.length > ORDER_CACHE_MAX_ENTRIES) {
      entries.sort((a, b) => Number(b[1]?.cachedAt || 0) - Number(a[1]?.cachedAt || 0));
      entries.length = ORDER_CACHE_MAX_ENTRIES;
    }
    const trimmed = Object.fromEntries(entries);
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set({ [ORDER_CACHE_KEY]: trimmed }, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function mergeItemsById(lists) {
    const map = new Map();
    for (const list of lists) {
      for (const item of list || []) {
        const bid = Number(item?.boothItemId);
        if (!Number.isFinite(bid) || bid <= 0) continue;
        const prev = map.get(bid);
        if (!prev) {
          map.set(bid, { ...item, boothItemId: bid });
        } else {
          map.set(bid, {
            ...prev,
            url: prev.url || item.url,
            title: prev.title || item.title,
            creator: prev.creator || item.creator,
            thumbnailUrl: prev.thumbnailUrl || item.thumbnailUrl,
            purchased: Boolean(prev.purchased || item.purchased),
          });
        }
      }
    }
    return Array.from(map.values());
  }

  async function resolveOrderCards(orderCards, options = {}) {
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const delayMs = options.delayMs ?? ORDER_FETCH_DELAY_MS;
    const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
    const parseHtml =
      options.parseHtml ||
      ((html) => new DOMParser().parseFromString(html, "text/html"));
    const cache = options.cache || (await loadOrderCache());
    let cacheDirty = false;
    let fetchedCount = 0;
    const resolvedLists = [];

    for (let i = 0; i < orderCards.length; i += 1) {
      const card = orderCards[i];
      const cached = cache[card.orderId];
      // 商品ごとの画像・URLを検証していなかった旧データは、次の表示時に取得し直す。
      if (cached?.verifiedItems && Array.isArray(cached.items) && cached.items.length > 0) {
        resolvedLists.push(cached.items);
        if (onProgress) onProgress(i + 1, orderCards.length);
        continue;
      }

      if (fetchedCount > 0 && delayMs > 0) {
        await sleep(delayMs);
      }
      fetchedCount += 1;

      let extracted = [];
      let pageStatus = "unknown";
      try {
        const res = await fetchImpl(card.orderUrl, { credentials: "same-origin" });
        if (res && res.ok) {
          const html = await res.text();
          const doc = parseHtml(html);
          pageStatus = detailStatus(doc);
          extracted = extractItemsFromRoot(doc, {
            pageStatus,
            pathname: `/orders/${card.orderId}`,
            allowFallbackScope: true,
            source: "orders_scan",
          });
          if (extracted.length > 0 && card.thumbnailUrl) {
            extracted = extracted.map((it) =>
              !it.thumbnailUrl && it.boothItemId === card.fallbackItemId
                ? { ...it, thumbnailUrl: card.thumbnailUrl }
                : it
            );
          }
        }
      } catch {
        // 通信失敗時はサムネ由来のフォールバックへ進む
      }

      if (pageStatus === "excluded") {
        options.onExcluded?.(card.orderId);
      } else if (extracted.length > 0) {
        cache[card.orderId] = { items: extracted, cachedAt: Date.now(), verifiedItems: true };
        cacheDirty = true;
        resolvedLists.push(extracted);
      } else if (card.fallbackItemId) {
        resolvedLists.push([
          {
            boothItemId: card.fallbackItemId,
            url: `https://booth.pm/ja/items/${card.fallbackItemId}`,
            title: card.fallbackTitle || "",
            creator: "",
            purchased: true,
            source: "orders_scan",
            thumbnailUrl: card.thumbnailUrl || "",
            tags: [],
          },
        ]);
      }

      if (onProgress) onProgress(i + 1, orderCards.length);
    }

    if (cacheDirty && !options.cache) {
      await saveOrderCache(cache);
    }
    return mergeItemsById(resolvedLists);
  }

  function mountLibraryPanel(cfg) {
    const autoSentIds = new Set();
    let currentItems = [];
    let scanInFlight = false;
    let sending = false;
    let rescanQueued = false;
    let lastSignature = "";
    let dismissedForHref = "";
    let panel = null;

    function clearPanel() {
      panel?.remove();
      panel = null;
      currentItems = [];
      lastSignature = "";
    }

    function ensurePanel() {
      if (panel?.isConnected && panel.dataset.href === location.href) return panel;
      const existing = document.getElementById("konoasset-ext-lib-panel");
      if (existing) existing.remove();

      const isGiftPage = location.pathname.includes("/gifts");
      const pal = getPalette(activeTheme);

      panel = document.createElement("div");
      panel.id = "konoasset-ext-lib-panel";
      panel.dataset.href = location.href;
      panel.style.cssText = `
        position: fixed; right: 16px; bottom: 16px; z-index: 999999;
        background: ${pal.bg}; color: ${pal.text}; padding: 12px 14px;
        border-radius: 12px; font-family: system-ui, sans-serif; font-size: 12px;
        border: 1px solid ${pal.border}; box-shadow: ${pal.shadow};
        width: 325px;
      `;
      const addPanelNode = (parent, tag, id, styles) => {
        const node = document.createElement(tag);
        if (id) node.id = id;
        if (styles) node.style.cssText = styles;
        parent.appendChild(node);
        return node;
      };
      const headerRow = addPanelNode(
        panel,
        "div",
        "",
        "font-weight:700;margin-bottom:6px;display:flex;justify-content:space-between;align-items:center;"
      );
      addPanelNode(headerRow, "span", "ka-lib-title", "");
      addPanelNode(
        headerRow,
        "button",
        "ka-close",
        `background:none;border:none;color:${pal.muted};cursor:pointer;font-size:14px;`
      ).textContent = "×";
      addPanelNode(panel, "div", "ka-lib-desc", `color:${pal.muted};margin-bottom:8px;`);
      const actionsRow = addPanelNode(panel, "div", "", "display:flex;gap:6px;flex-wrap:wrap;");
      addPanelNode(
        actionsRow,
        "button",
        "ka-send-list",
        `flex:1;padding:7px 8px;border:none;border-radius:6px;background:${pal.accent};color:#fff;font-weight:600;cursor:pointer;`
      );
      addPanelNode(
        actionsRow,
        "button",
        "ka-send-reg",
        `flex:1;padding:7px 8px;border:none;border-radius:6px;background:${pal.primary};color:#fff;font-weight:600;cursor:pointer;`
      );
      addPanelNode(panel, "div", "ka-panel-msg", `margin-top:6px;color:${pal.muted};`);
      const kindLabel = isGiftPage ? t("content.booth.kindGifts") : t("content.booth.kindPurchased");
      panel.querySelector("#ka-lib-title").textContent = t("content.booth.libTitle", { kind: kindLabel });
      panel.querySelector("#ka-send-list").textContent = t("content.booth.sendList");
      panel.querySelector("#ka-send-reg").textContent = t("content.booth.sendReg");
      document.body.appendChild(panel);

      panel.querySelector("#ka-close").addEventListener("click", () => {
        dismissedForHref = location.href;
        clearPanel();
      });
      panel.querySelector("#ka-send-list").addEventListener("click", () => sendCurrent(false));
      panel.querySelector("#ka-send-reg").addEventListener("click", () => sendCurrent(true));
      return panel;
    }

    function setPanelBusy(busy) {
      if (!panel) return;
      const sendListBtn = panel.querySelector("#ka-send-list");
      const sendRegBtn = panel.querySelector("#ka-send-reg");
      if (sendListBtn) sendListBtn.disabled = busy;
      if (sendRegBtn) sendRegBtn.disabled = busy;
    }

    function sendCurrent(autoRegister) {
      if (sending || scanInFlight) return;
      // 絞り込み直後の再スキャン待ちでも前の一覧を送信しない。
      if (readScan().signature !== lastSignature) return runScan();
      return sendBatch(autoRegister, currentItems);
    }

    async function sendBatch(autoRegister, itemsToSend) {
      if (sending || !itemsToSend.length || !panel) return;
      sending = true;
      setPanelBusy(true);
      const msg = panel.querySelector("#ka-panel-msg");
      msg.textContent = t("content.booth.sending");
      try {
        const res = await bridgeFetch("/api/booth/auto-capture", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: itemsToSend,
            autoRegisterPurchased: autoRegister,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(
            i18n ? i18n.formatError(res.status, data.error) : data.error || `HTTP ${res.status}`
          );
        }
        itemsToSend.forEach((it) => autoSentIds.add(Number(it.boothItemId)));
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
      } finally {
        sending = false;
        setPanelBusy(false);
        flushRescan();
      }
    }

    function readScan() {
      const directItems = scanLibraryOrOrdersPage();
      const orderCards = isOrdersListPath(location.pathname) ? scanOrderSummaryCards() : [];
      const signature = JSON.stringify([location.href, directItems, orderCards]);
      return { directItems, orderCards, signature };
    }

    function flushRescan() {
      if (rescanQueued && !scanInFlight && !sending) {
        rescanQueued = false;
        setTimeout(runScan, 100);
      }
    }

    async function runScan() {
      if (dismissedForHref === location.href) {
        clearPanel();
        return;
      }
      if (scanInFlight || sending) {
        rescanQueued = true;
        return;
      }

      const { directItems, orderCards, signature } = readScan();
      if (!directItems.length && !orderCards.length) {
        clearPanel();
        return;
      }
      if (signature === lastSignature && panel?.isConnected) return;

      scanInFlight = true;
      try {
        const p = ensurePanel();
        p.querySelector("#ka-panel-msg").textContent = "";
        let resolvedOrderItems = [];
        const excludedOrders = new Set();
        if (orderCards.length > 0) {
          setPanelBusy(true);
          p.querySelector("#ka-lib-desc").textContent = t("content.booth.scanningOrders", {
            done: 0,
            total: orderCards.length,
          });
          resolvedOrderItems = await resolveOrderCards(orderCards, {
            onExcluded: (orderId) => excludedOrders.add(orderId),
            onProgress: (done, total) => {
              if (!panel) return;
              panel.querySelector("#ka-lib-desc").textContent = t("content.booth.scanningOrders", {
                done,
                total,
              });
            },
          });
          if (panel !== p || !p.isConnected || signature !== readScan().signature) {
            clearPanel();
            rescanQueued = true;
            return;
          }
        }

        lastSignature = signature;
        const eligibleItems = excludedOrders.size && directItems.length
          ? scanLibraryOrOrdersPage(document, location.pathname, excludedOrders)
          : directItems;
        currentItems = mergeItemsById([eligibleItems, resolvedOrderItems]);
        if (!panel) return;
        setPanelBusy(!currentItems.length);

        if (!currentItems.length) {
          panel.querySelector("#ka-lib-desc").textContent = t("content.booth.scanEmpty");
          return;
        }

        panel.querySelector("#ka-lib-desc").textContent = t("content.booth.detected", {
          count: currentItems.length,
        });

        // 自動モードONならページ表示時・検索/フィルタ切替時に未送信の購入済み商品を自動同期
        if (cfg && cfg.booth_auto_mode) {
          const unsent = currentItems.filter((it) => !autoSentIds.has(Number(it.boothItemId)));
          if (unsent.length > 0) {
            await sendBatch(Boolean(cfg.booth_auto_register_purchased), unsent);
          } else if (!panel.querySelector("#ka-panel-msg").textContent) {
            panel.querySelector("#ka-panel-msg").textContent = t("content.booth.noNewItems", {
              count: currentItems.length,
            });
          }
        }
      } finally {
        scanInFlight = false;
        flushRescan();
      }
    }

    runScan();

    // SPA の非同期描画・検索・絞り込み・ページ切替に追従して再スキャン
    let debounceTimer = null;
    const scheduleRescan = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        runScan();
      }, 600);
    };
    if (typeof MutationObserver !== "undefined" && document.body) {
      const observer = new MutationObserver((mutations) => {
        const relevant = mutations.some((m) => {
          const target = m.target;
          if (target?.id === "konoasset-ext-lib-panel") return false;
          if (target?.closest?.("#konoasset-ext-lib-panel")) return false;
          return true;
        });
        if (relevant) scheduleRescan();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener("popstate", scheduleRescan);
  }

  async function init() {
    const cfg = await getConfig();
    if (location.hostname === "accounts.booth.pm") {
      mountLibraryPanel(cfg);
    } else if (ITEM_URL_RE.test(location.pathname)) {
      await handleItemPage(cfg);
    }
  }

  if (typeof globalThis !== "undefined" && globalThis.__KAP_CONTENT_BOOTH_TEST__) {
    globalThis.__KAP_CONTENT_BOOTH_EXPORTS__ = {
      extractItemsFromRoot,
      scanLibraryOrOrdersPage,
      scanOrderSummaryCards,
      resolveOrderCards,
      mergeItemsById,
      extractFallbackTitleFromCard,
      extractShopCreatorFromCard,
      extractCardThumbnailUrl,
      isInvalidTitleText,
      isLowResBoothThumbnailUrl,
      isOrderDetailPath,
      isOrdersListPath,
      ORDER_CACHE_KEY,
      ORDER_CANCELLED_RE,
      ORDER_COMPLETED_RE,
    };
    return;
  }

  init();
})();
