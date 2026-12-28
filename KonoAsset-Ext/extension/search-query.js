(function (root) {
  function parseSearchQuery(raw) {
    const out = {
      textTokens: [],
      tagsAll: [],
      tagsAny: [],
      tagsExclude: [],
      categories: [],
      assetTypes: [],
      fileQuery: "",
      source: "",
    };
    const tokens = String(raw || "").trim().split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const lower = tok.toLowerCase();
      if (lower.startsWith("-tag:")) {
        const v = lower.slice(5);
        if (v) out.tagsExclude.push(v);
      } else if (lower.startsWith("tag:")) {
        const v = lower.slice(4);
        if (v) out.tagsAll.push(v);
      } else if (lower.startsWith("cat:")) {
        const v = lower.slice(4);
        if (v) out.categories.push(v);
      } else if (lower.startsWith("file:")) {
        const v = lower.slice(5);
        if (v) out.fileQuery = v;
      } else if (lower.startsWith("source:")) {
        const v = lower.slice(7);
        if (v) out.source = v;
      } else if (lower.startsWith("type:")) {
        const v = lower.slice(5);
        if (v) out.assetTypes.push(v);
      } else {
        out.textTokens.push(lower);
      }
    }
    return out;
  }

  function matchesAssetQuery(asset, parsed, options) {
    const d = (asset && asset.description) || {};
    const extra = (asset && asset.extra) || {};
    const name = String(d.name || (asset && asset.name) || "").toLowerCase();
    const creator = String(d.creator || (asset && asset.creator) || "").toLowerCase();
    const cat = String((asset && asset.category) || "").toLowerCase();
    const type = String((asset && asset.assetType) || "").toLowerCase();
    const tags = Array.isArray(d.tags) ? d.tags.map((x) => String(x).toLowerCase()) : [];
    const avatars = Array.isArray(asset && asset.supportedAvatars)
      ? asset.supportedAvatars.map((x) => String(x).toLowerCase())
      : [];

    if (parsed.assetTypes.length && !parsed.assetTypes.includes(type)) return false;
    if (parsed.categories.length && !parsed.categories.some((c) => cat.includes(c))) return false;
    if (parsed.tagsAll.length && !parsed.tagsAll.every((req) => tags.some((t) => t === req || t.includes(req)))) return false;
    if (parsed.tagsExclude.length && parsed.tagsExclude.some((ex) => tags.some((t) => t === ex || t.includes(ex)))) return false;
    if (parsed.source) {
      const metaSrc = String((asset && asset.meta && asset.meta.source) || "").toLowerCase();
      const extraSrc = String(extra.source || "").toLowerCase();
      const hasBoothId =
        (typeof d.boothItemId === "number" && d.boothItemId > 0) ||
        (typeof d.boothItemId === "string" && d.boothItemId.trim() !== "");
      const inferredBooth = parsed.source === "booth" && hasBoothId;
      if (
        metaSrc !== parsed.source &&
        extraSrc !== parsed.source &&
        !tags.includes("shop:" + parsed.source) &&
        !inferredBooth
      ) {
        return false;
      }
    }
    for (let i = 0; i < parsed.textTokens.length; i++) {
      const tok = parsed.textTokens[i];
      if (
        !name.includes(tok) &&
        !creator.includes(tok) &&
        !cat.includes(tok) &&
        !tags.some((t) => t.includes(tok)) &&
        !avatars.some((a) => a.includes(tok))
      ) {
        return false;
      }
    }
    if (parsed.fileQuery && options && options.enforceFileQuery) {
      const ids = options.fileMatchedIds;
      if (!(ids instanceof Set) || !ids.has(asset && asset.id)) {
        return false;
      }
    }
    return true;
  }

  const exported = { parseSearchQuery, matchesAssetQuery };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (root) root.KapSearchQuery = exported;
})(typeof window !== "undefined" ? window : globalThis);
