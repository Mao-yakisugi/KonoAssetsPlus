/* KonoAsset-Ext i18n helper (zero-dependency, MV3 CSP compliant) */
(() => {
  if (window.KapI18n) return;

  const SUPPORTED_LANGS = ["ja", "en", "ko", "zh-CN", "zh-TW"];
  const FALLBACK_LANG = "ja";
  const cache = new Map();
  const listeners = new Set();
  let currentLang = FALLBACK_LANG;
  let requestId = 0;
  let applied = false;

  function normalizeLang(lang) {
    const raw = String(lang || "").trim();
    if (!raw) return FALLBACK_LANG;
    const low = raw.toLowerCase().replace(/_/g, "-");
    if (low === "ja" || low.startsWith("ja-")) return "ja";
    if (low === "en" || low.startsWith("en-")) return "en";
    if (low === "ko" || low.startsWith("ko-")) return "ko";
    if (
      low === "zh-tw" ||
      low === "zh-hk" ||
      low === "zh-mo" ||
      low.startsWith("zh-hant")
    ) {
      return "zh-TW";
    }
    if (low === "zh" || low === "zh-cn" || low === "zh-sg" || low.startsWith("zh-hans")) {
      return "zh-CN";
    }
    return FALLBACK_LANG;
  }

  function resolveLocaleUrl(lang) {
    const file = `locales/${lang}.json`;
    if (typeof chrome !== "undefined" && chrome?.runtime?.getURL) {
      return chrome.runtime.getURL(file);
    }
    return `/${file}`;
  }

  async function loadLocale(lang) {
    const norm = normalizeLang(lang);
    if (cache.has(norm)) return cache.get(norm);
    try {
      const res = await fetch(resolveLocaleUrl(norm));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const dict = await res.json();
      if (!dict || typeof dict !== "object" || !Object.keys(dict).length) throw new Error("Invalid locale");
      cache.set(norm, dict);
      return dict;
    } catch {
      if (norm !== FALLBACK_LANG) {
        return loadLocale(FALLBACK_LANG);
      }
      return {};
    }
  }

  function t(key, vars) {
    const dict = cache.get(currentLang) || {};
    const fb = cache.get(FALLBACK_LANG) || {};
    let str = dict[key];
    if (str === undefined) str = fb[key];
    if (str === undefined) str = key;
    if (vars && typeof vars === "object") {
      str = String(str).replace(/\{(\w+)\}/g, (_, name) =>
        vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : `{${name}}`
      );
    }
    return str;
  }

  function applyI18n(root = document) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (key) el.textContent = t(key);
    });
    root.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const key = el.getAttribute("data-i18n-placeholder");
      if (key) el.setAttribute("placeholder", t(key));
    });
    root.querySelectorAll("[data-i18n-title]").forEach((el) => {
      const key = el.getAttribute("data-i18n-title");
      if (key) el.setAttribute("title", t(key));
    });
    root.querySelectorAll("[data-i18n-aria-label]").forEach((el) => {
      const key = el.getAttribute("data-i18n-aria-label");
      if (key) el.setAttribute("aria-label", t(key));
    });
  }

  async function setLang(lang) {
    const id = ++requestId;
    const requested = normalizeLang(lang);
    if (applied && currentLang === requested) return currentLang;
    await Promise.all([...new Set([FALLBACK_LANG, requested])].map(loadLocale));
    if (id !== requestId) return currentLang;
    const norm = cache.has(requested) ? requested : FALLBACK_LANG;
    if (!cache.has(norm) || (applied && currentLang === norm)) return currentLang;
    applied = true;
    currentLang = norm;
    document.documentElement.lang = norm;
    applyI18n(document);
    listeners.forEach((cb) => {
      try {
        cb(norm);
      } catch {}
    });
    return norm;
  }

  function formatError(status, fallbackMsg) {
    if (status === 403) return t("err.403");
    if (status === 409) return t("err.409");
    if (status === 413) return t("err.413");
    return t("err.generic", { error: fallbackMsg || `HTTP ${status}` });
  }

  window.KapI18n = {
    SUPPORTED_LANGS,
    FALLBACK_LANG,
    normalizeLang,
    loadLocale,
    t,
    applyI18n,
    setLang,
    getLang: () => currentLang,
    onChange: (cb) => {
      if (typeof cb === "function") listeners.add(cb);
      return () => listeners.delete(cb);
    },
    formatError,
  };
})();
