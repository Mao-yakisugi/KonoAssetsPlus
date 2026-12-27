  const EXTENSION_LANGS = Object.freeze(["ja", "en", "ko", "zh-CN", "zh-TW"]);
  function normalizeLang(raw) {
    const low = String(raw || "").trim().toLowerCase().replace(/_/g, "-");
    if (low === "ja" || low.startsWith("ja-")) return "ja";
    if (low === "en" || low.startsWith("en-")) return "en";
    if (low === "ko" || low.startsWith("ko-")) return "ko";
    if (low === "zh-tw" || low === "zh-hk" || low === "zh-mo" || low.startsWith("zh-hant")) return "zh-TW";
    if (low === "zh" || low === "zh-cn" || low === "zh-sg" || low.startsWith("zh-hans")) return "zh-CN";
    return "ja";
  }

  let appLanguage = document.documentElement.lang || navigator.language || "ja";
  function resolveUiLang(s) {
    const pref = (s && s.uiLang) || "auto";
    if (pref !== "auto") return normalizeLang(pref);
    return normalizeLang(appLanguage);
  }
