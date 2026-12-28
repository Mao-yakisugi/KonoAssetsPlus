function splitCsv(val) {
  return val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatAssetType(assetType) {
  const map = {
    Avatar: "dash.type.avatar",
    AvatarWearable: "dash.type.wearable",
    WorldObject: "dash.type.world",
    OtherAsset: "dash.type.other",
  };
  const fallback = {
    Avatar: "アバター",
    AvatarWearable: "衣装・小物",
    WorldObject: "ワールド",
    OtherAsset: "その他",
  };
  const key = map[assetType];
  if (!key) return String(assetType || "");
  const translated = _t(key);
  return translated && translated !== key ? translated : fallback[assetType];
}

const ALLOWED_ASSET_TYPES = new Set(["Avatar", "AvatarWearable", "WorldObject", "OtherAsset"]);

function safeAssetTypeClass(assetType) {
  return ALLOWED_ASSET_TYPES.has(assetType) ? assetType : "OtherAsset";
}

function domEl(tag, opts = {}, ...children) {
  const el = document.createElement(tag);
  if (opts.className) el.className = opts.className;
  if (opts.id) el.id = opts.id;
  if (opts.text !== undefined) el.textContent = String(opts.text);
  if (opts.type) el.type = opts.type;
  if (opts.value !== undefined) el.value = String(opts.value);
  if (opts.checked !== undefined) el.checked = Boolean(opts.checked);
  if (opts.colSpan !== undefined) el.colSpan = opts.colSpan;
  if (opts.href) el.href = opts.href;
  if (opts.target) el.target = opts.target;
  if (opts.rel) el.rel = opts.rel;
  if (opts.style) el.style.cssText = opts.style;
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    }
  }
  if (opts.dataset) {
    for (const [k, v] of Object.entries(opts.dataset)) {
      if (v !== undefined && v !== null) el.dataset[k] = String(v);
    }
  }
  for (const ch of children) {
    if (ch === null || ch === undefined || ch === false) continue;
    el.appendChild(typeof ch === "string" ? document.createTextNode(ch) : ch);
  }
  return el;
}

function createBadge(text, variant = "", style = "") {
  return domEl("span", { className: variant ? `badge ${variant}` : "badge", text, style });
}

function createEmptyRow(colSpan, text) {
  return domEl("tr", {}, domEl("td", { colSpan, className: "muted", text }));
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function createThumbPlaceholderSvg(assetType) {
  const svg = svgEl("svg", {
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  if (assetType === "Avatar") {
    svg.appendChild(svgEl("circle", { cx: "12", cy: "8", r: "4" }));
    svg.appendChild(svgEl("path", { d: "M5 20a7 7 0 0 1 14 0" }));
  } else if (assetType === "AvatarWearable") {
    svg.appendChild(svgEl("path", { d: "M12 5a2 2 0 1 1 2 2c0 1.2-2 1.5-2 3" }));
    svg.appendChild(svgEl("path", { d: "M3 18l9-7 9 7a1 1 0 0 1-.6 1.8H3.6A1 1 0 0 1 3 18z" }));
  } else if (assetType === "WorldObject") {
    svg.appendChild(svgEl("circle", { cx: "12", cy: "12", r: "9" }));
    svg.appendChild(svgEl("path", { d: "M3.6 9h16.8M3.6 15h16.8M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18" }));
  } else {
    svg.appendChild(svgEl("path", { d: "M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" }));
    svg.appendChild(svgEl("polyline", { points: "3.27 6.96 12 12.01 20.73 6.96" }));
    svg.appendChild(svgEl("line", { x1: "12", y1: "22.08", x2: "12", y2: "12" }));
  }
  return svg;
}

async function fetchThumbUrl(assetId) {
  if (libraryChanged || !assetId) return null;
  if (thumbUrlCache.has(assetId)) return thumbUrlCache.get(assetId);
  if (thumbPending.has(assetId)) return thumbPending.get(assetId);
  const promise = (async () => {
    try {
      const headers = {};
      const token = await getApiToken();
      if (token) headers["X-KonoAsset-Token"] = token;
      if (displayedLibraryId) headers["X-KonoAsset-Library-Id"] = displayedLibraryId;
      const base = await ensureDynamicApiBase();
      const res = await fetch(`${base}/api/assets/${encodeURIComponent(assetId)}/thumbnail`, { headers });
      if (!res.ok) {
        thumbUrlCache.set(assetId, null);
        return null;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      thumbUrlCache.set(assetId, url);
      return url;
    } catch {
      thumbUrlCache.set(assetId, null);
      return null;
    } finally {
      thumbPending.delete(assetId);
    }
  })();
  thumbPending.set(assetId, promise);
  return promise;
}

function hydrateThumbElement(el) {
  if (!el || el.dataset.thumbLoaded === "1") return;
  const assetId = el.dataset.thumbId;
  if (!assetId) return;
  el.dataset.thumbLoaded = "1";
  fetchThumbUrl(assetId).then((url) => {
    if (!url || !el.isConnected) return;
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    img.loading = "lazy";
    el.replaceChildren(img);
  });
}

let thumbObserver = null;
function observeThumbnails(root) {
  if (!root) return;
  const nodes = root.querySelectorAll("[data-thumb-id]");
  if (!nodes.length) return;
  if (typeof IntersectionObserver !== "function") {
    nodes.forEach(hydrateThumbElement);
    return;
  }
  if (!thumbObserver) {
    thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          thumbObserver.unobserve(entry.target);
          hydrateThumbElement(entry.target);
        }
      },
      { rootMargin: "220px" }
    );
  }
  nodes.forEach((el) => {
    const cached = thumbUrlCache.get(el.dataset.thumbId);
    if (cached) {
      hydrateThumbElement(el);
    } else if (cached !== null) {
      thumbObserver.observe(el);
    }
  });
}

function createThumbBoxElement(asset, extraClass = "", openInfoId = "") {
  const hasImg = Boolean(asset?.description?.imageFilename);
  const typeCls = `type-${safeAssetTypeClass(asset?.assetType)}`;
  const dataset = {};
  if (hasImg && asset?.id) dataset.thumbId = asset.id;
  if (openInfoId) dataset.openInfo = openInfoId;
  const cls = ["asset-thumb", typeCls, extraClass].filter(Boolean).join(" ");
  return domEl("div", { className: cls, dataset }, createThumbPlaceholderSvg(asset?.assetType));
}

function createLicenseBadgesFragment(lic) {
  const frag = document.createDocumentFragment();
  if (!lic) {
    const label = _t("dash.lic.unsetFull") !== "dash.lic.unsetFull" ? _t("dash.lic.unsetFull") : _t("dash.lic.unset");
    frag.appendChild(createBadge(label, "warn"));
    return frag;
  }
  const mapTri = { ok: ["OK", "ok"], ng: ["NG", "danger"], conditional: [_t("dash.lic.cond"), "warn"] };
  const mapCred = {
    required: [_t("dash.lic.creditRequired"), "warn"],
    optional: [_t("dash.lic.creditOptional"), "ok"],
    not_required: [_t("dash.lic.creditNone"), "ok"],
  };
  const badges = [];
  if (mapTri[lic.allow_modify]) {
    const [txt, cls] = mapTri[lic.allow_modify];
    badges.push(createBadge(_t("dash.lic.modify", { val: txt }), cls));
  }
  if (mapTri[lic.allow_redistribute]) {
    const [txt, cls] = mapTri[lic.allow_redistribute];
    badges.push(createBadge(_t("dash.lic.redist", { val: txt }), cls));
  }
  if (mapTri[lic.allow_commercial]) {
    const [txt, cls] = mapTri[lic.allow_commercial];
    badges.push(createBadge(_t("dash.lic.commercial", { val: txt }), cls));
  }
  if (mapCred[lic.require_credit]) {
    const [txt, cls] = mapCred[lic.require_credit];
    badges.push(createBadge(txt, cls));
  }
  if (!badges.length) {
    frag.appendChild(createBadge(_t("dash.lic.unset"), "warn"));
  } else {
    badges.forEach((b, i) => {
      if (i > 0) frag.appendChild(document.createTextNode(" "));
      frag.appendChild(b);
    });
  }
  const safeLicenseUrl = safeHttpUrl(lic.license_url);
  if (safeLicenseUrl || lic.notes) {
    const extraDiv = domEl("div", { className: "muted", style: "margin-top:3px;white-space:normal;" });
    if (safeLicenseUrl) {
      extraDiv.appendChild(domEl("a", { href: safeLicenseUrl, target: "_blank", rel: "noopener noreferrer", text: _t("dash.lic.termsLink") }));
    }
    if (safeLicenseUrl && lic.notes) extraDiv.appendChild(document.createTextNode(" / "));
    if (lic.notes) extraDiv.appendChild(document.createTextNode(String(lic.notes)));
    frag.appendChild(extraDiv);
  }
  return frag;
}

// グループタブ・サブタブ切り替え
document.querySelectorAll(".group-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchGroup(btn.dataset.group));
});
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});
document.getElementById("btn-mobile-menu")?.addEventListener("click", () => {
  document.getElementById("app-sidebar")?.classList.toggle("open");
  document.getElementById("sidebar-backdrop")?.classList.toggle("open");
});
document.getElementById("sidebar-backdrop")?.addEventListener("click", () => closeMobileSidebar());
document.getElementById("btn-quick-import")?.addEventListener("click", () => switchTab("booth"));
document.getElementById("btn-toggle-bulk")?.addEventListener("click", () => {
  document.getElementById("bulk-drawer")?.classList.toggle("hidden");
});
document.getElementById("btn-close-bulk")?.addEventListener("click", () => {
  document.getElementById("bulk-drawer")?.classList.add("hidden");
});

function updateBulkToggleLabel() {
  const btn = document.getElementById("btn-toggle-bulk");
  if (!btn) return;
  const count =
    typeof selectedAssetIds !== "undefined"
      ? selectedAssetIds.size
      : document.querySelectorAll(".asset-check:checked").length;
  const base = _t("dash.bulk.toggleBtn") !== "dash.bulk.toggleBtn" ? _t("dash.bulk.toggleBtn") : "一括編集";
  btn.textContent = count > 0 ? `${base} (${count})` : base;
}
