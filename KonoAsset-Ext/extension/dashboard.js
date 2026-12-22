const API_BASE = location.protocol === "http:" ? location.origin : "http://127.0.0.1:18321";
const ALLOWED_MESSAGE_ORIGINS = new Set([
  API_BASE,
  "http://localhost:18321",
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
  "http://localhost:1420",
  "https://localhost:1420",
  location.origin,
]);

let _apiToken = null;
async function getApiToken() {
  if (location.protocol === "chrome-extension:" && globalThis.chrome?.storage?.local) {
    const {api_token} = await chrome.storage.local.get({api_token:""});
    return api_token.trim();
  }
  if (_apiToken !== null) return _apiToken;
  const meta = document.querySelector('meta[name="kap-api-token"]');
  _apiToken = meta ? meta.getAttribute("content") || "" : "";
  return _apiToken;
}

function isAllowedMessageOrigin(origin) {
  if (!origin || origin === "null") return false;
  return ALLOWED_MESSAGE_ORIGINS.has(origin) || origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://");
}

function applyDashboardTheme(themeName) {
  if (!themeName) return;
  document.documentElement.dataset.theme = themeName;
}

// URLパラメータ(?theme=...)やKonoAsset+Plus親ウィンドウからのpostMessageで即座にテーマ同期
const _initThemeParam = new URLSearchParams(location.search).get("theme");
if (_initThemeParam) applyDashboardTheme(_initThemeParam);

const _i18n = window.KapI18n;
let appOrigin = null;
const _t = (k, v) => (_i18n ? _i18n.t(k, v) : k);

window.addEventListener("message", (ev) => {
  if (!isAllowedMessageOrigin(ev.origin)) return;
  if (ev?.data?.type === "konoasset-plus-theme" && ev.data.theme) {
    applyDashboardTheme(ev.data.theme);
  } else if (ev?.data?.type === "konoassets-plus-accent" && ev.data.accent) {
    applyDashboardAccent(ev.data.accent);
  } else if (ev?.data?.type === "konoassets-plus-lang" && ev.data.lang && _i18n) {
    if (ev.source === window.parent) appOrigin = ev.origin;
    _i18n.setLang(ev.data.lang).then((norm) => {
      const sel = document.getElementById("dash-lang-select");
      if (sel) sel.value = norm;
      if (typeof chrome !== "undefined" && chrome?.storage?.local) {
        chrome.storage.local.set({ ui_lang: norm });
      }
    });
  } else if (ev?.data?.type === "kap-tutorial-navigate") {
    if (ev.data.tab && TAB_TO_GROUP[ev.data.tab]) {
      switchTab(ev.data.tab);
    } else if (ev.data.group && GROUP_DEFAULT_TAB[ev.data.group]) {
      switchGroup(ev.data.group);
    }
    if (ev.data.highlight) {
      const target = document.querySelector(String(ev.data.highlight));
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.style.outline = "2px solid var(--accent)";
        target.style.outlineOffset = "4px";
        setTimeout(() => {
          target.style.outline = "";
          target.style.outlineOffset = "";
        }, 2400);
      }
    }
  }
});

let allAssetsCache = [];
let unityProjectsCache = [];

const TAB_TO_GROUP = {
  organize: "assets",
  autocat: "assets",
  booth: "import",
  downloads: "import",
  outfits: "outfit_unity",
  unity: "outfit_unity",
  insights: "maintenance",
  watcher: "maintenance",
  backups: "maintenance",
  settings: "settings",
};
const GROUP_DEFAULT_TAB = {
  assets: "organize",
  import: "booth",
  outfit_unity: "outfits",
  maintenance: "insights",
  settings: "settings",
};
let activeGroup = "assets";
let activeTab = "organize";

function showToast(message, type = "info", durationMs = 4200) {
  const container = document.getElementById("kap-toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  const msg = document.createElement("span");
  msg.textContent = String(message ?? "");
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", _t("dash.toast.close"));
  const remove = () => {
    el.classList.add("fade-out");
    setTimeout(() => el.remove(), 260);
  };
  closeBtn.addEventListener("click", remove);
  el.append(msg, closeBtn);
  container.appendChild(el);
  if (durationMs > 0) {
    setTimeout(remove, durationMs);
  }
}

function updateGroupSubtabs(groupName) {
  activeGroup = groupName;
  document.querySelectorAll(".group-tab").forEach((g) => {
    g.classList.toggle("active", g.dataset.group === groupName);
  });
  let visibleCount = 0;
  document.querySelectorAll(".tab").forEach((b) => {
    const match = b.dataset.group === groupName;
    b.classList.toggle("group-hidden", !match);
    if (match) visibleCount += 1;
  });
  const subBar = document.getElementById("subtabs-bar");
  if (subBar) {
    subBar.classList.toggle("hidden", visibleCount <= 1);
  }
}

function switchTab(tabName) {
  const groupName = TAB_TO_GROUP[tabName] || "assets";
  activeTab = tabName;
  updateGroupSubtabs(groupName);
  document.querySelectorAll(".tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabName);
  });
  document.querySelectorAll("section.panel").forEach((p) => {
    p.classList.toggle("hidden", p.id !== `tab-${tabName}`);
  });
}

function switchGroup(groupName) {
  const targetTab = GROUP_DEFAULT_TAB[groupName] || "organize";
  switchTab(targetTab);
}

let displayedLibraryId = null;
let libraryChanged = false;

function invalidateLibrary(key = "dash.library.changed") {
  if (libraryChanged) return;
  libraryChanged = true;
  outfitSelectedAssetIds.clear();
  document.querySelectorAll("input:checked").forEach(el => { el.checked = false; });
  document.querySelectorAll("select").forEach(el => { el.selectedIndex = -1; });
  const dialog = document.createElement("dialog");
  const message = document.createElement("p");
  message.textContent = _t(key);
  const reload = document.createElement("button");
  reload.textContent = _t("dash.library.reload");
  reload.onclick = () => location.reload();
  dialog.append(message, reload);
  dialog.oncancel = event => event.preventDefault();
  document.body.append(dialog);
  dialog.showModal();
}

async function api(path, options = {}) {
  if (libraryChanged || (options.method === "POST" && !displayedLibraryId)) {
    throw new Error(_t("dash.library.changed"));
  }
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  const token = await getApiToken();
  if (token) headers["X-KonoAsset-Token"] = token;
  if (displayedLibraryId) headers["X-KonoAsset-Library-Id"] = displayedLibraryId;
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (data.code === "target_mismatch" || (path === "/api/config" && data.libraryManaged && data.targetMatch === false)) {
    invalidateLibrary("dash.library.mismatch");
    throw new Error(_t("dash.library.mismatch"));
  }
  if (data.code === "library_changed" || (data.libraryId && displayedLibraryId && data.libraryId !== displayedLibraryId)) {
    invalidateLibrary();
    throw new Error(_t("dash.library.changed"));
  }
  if (libraryChanged) throw new Error(_t("dash.library.changed"));
  if (path === "/api/config" && res.ok && data.libraryId) displayedLibraryId ??= data.libraryId;
  if (!res.ok) {
    const msg = _i18n ? _i18n.formatError(res.status, data.error) : (data.error || `HTTP ${res.status}`);
    throw new Error(msg);
  }
  return data;
}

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

function formatLicenseBadges(lic) {
  if (!lic) return `<span class="muted">${esc(_t("dash.lic.unset"))}</span>`;
  const mapTri = { ok: ["OK", "ok"], ng: ["NG", "danger"], conditional: [_t("dash.lic.cond"), "warn"] };
  const mapCred = {
    required: [_t("dash.lic.creditRequired"), "warn"],
    optional: [_t("dash.lic.creditOptional"), "ok"],
    not_required: [_t("dash.lic.creditNone"), "ok"],
  };
  const badges = [];
  if (mapTri[lic.allow_modify]) {
    const [txt, cls] = mapTri[lic.allow_modify];
    badges.push(`<span class="badge ${cls}">${esc(_t("dash.lic.modify", { val: txt }))}</span>`);
  }
  if (mapTri[lic.allow_redistribute]) {
    const [txt, cls] = mapTri[lic.allow_redistribute];
    badges.push(`<span class="badge ${cls}">${esc(_t("dash.lic.redist", { val: txt }))}</span>`);
  }
  if (mapTri[lic.allow_commercial]) {
    const [txt, cls] = mapTri[lic.allow_commercial];
    badges.push(`<span class="badge ${cls}">${esc(_t("dash.lic.commercial", { val: txt }))}</span>`);
  }
  if (mapCred[lic.require_credit]) {
    const [txt, cls] = mapCred[lic.require_credit];
    badges.push(`<span class="badge ${cls}">${esc(txt)}</span>`);
  }
  const extra = [];
  if (lic.license_url) extra.push(`<a href="${esc(lic.license_url)}" target="_blank">${esc(_t("dash.lic.termsLink"))}</a>`);
  if (lic.notes) extra.push(esc(lic.notes));
  return (badges.join("") || `<span class="muted">${esc(_t("dash.lic.unset"))}</span>`) + (extra.length ? `<div class="muted">${extra.join(" / ")}</div>` : "");
}

// グループタブ・サブタブ切り替え
document.querySelectorAll(".group-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchGroup(btn.dataset.group));
});
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});



let assetsViewMode = "list";
let activeModalAssetId = null;
let activeModalCompatItems = [];

function renderTagBadge(tag) {
  if (tag.startsWith("genre:")) return `<span class="badge pink">${esc(tag)}</span>`;
  if (tag.startsWith("素体:")) return `<span class="badge blue">${esc(tag)}</span>`;
  if (tag.startsWith("元対応:")) return `<span class="badge purple">${esc(tag)}</span>`;
  return `<span class="badge">${esc(tag)}</span>`;
}

function assetMatchesAvatarCompat(asset, avatarAsset) {
  if (!avatarAsset || asset.assetType === "Avatar") return false;
  const avExtra = avatarAsset.extra || {};
  const avName = avatarAsset.description?.name || "";
  const queryTags = (avExtra.avatar_compat_tags && avExtra.avatar_compat_tags.length)
    ? avExtra.avatar_compat_tags
    : (avatarAsset.suggestedCompatTags && avatarAsset.suggestedCompatTags.length)
      ? avatarAsset.suggestedCompatTags
      : [avName];
  const desc = asset.description || {};
  const haystack = [
    ...(asset.supportedAvatars || []),
    ...(desc.tags || []),
    desc.name || "",
  ]
    .join(" ")
    .toLowerCase();
  return queryTags.some((t) => t && haystack.includes(t.toLowerCase()));
}

function updateViewToggleButtons() {
  const btnList = document.getElementById("btn-view-list");
  const btnTile = document.getElementById("btn-view-tile");
  if (btnList) btnList.className = assetsViewMode === "list" ? "" : "secondary";
  if (btnTile) btnTile.className = assetsViewMode === "tile" ? "" : "secondary";
  document.getElementById("assets-list-table")?.classList.toggle("hidden", assetsViewMode !== "list");
  document.getElementById("assets-tile-container")?.classList.toggle("hidden", assetsViewMode !== "tile");
}

function getAssetRecencyMs(asset) {
  const extra = asset?.extra || {};
  const desc = asset?.description || {};
  const candidates = [
    extra.updated_at ? Date.parse(extra.updated_at) : 0,
    extra.purchase_date ? Date.parse(extra.purchase_date) : 0,
    extra.release_date ? Date.parse(extra.release_date) : 0,
    Number(desc.createdAt || 0),
    Number(desc.publishedAt || 0),
  ];
  return candidates.reduce((best, n) => (Number.isFinite(n) && n > best ? n : best), 0);
}

function getAssetCompletenessScore(asset) {
  const desc = asset?.description || {};
  const extra = asset?.extra || {};
  let score = 0;
  if (asset?.category) score += 20;
  if ((desc.tags || []).length) score += 15 + Math.min(desc.tags.length, 5) * 2;
  if ((asset?.supportedAvatars || []).length) score += 15;
  if (desc.imageFilename) score += 10;
  if (asset?.license) score += 10;
  if (extra.booth_shop_url || desc.boothItemId) score += 5;
  return score;
}

// 関連順スコア（純粋関数）
function computeAssetRelevanceScore(asset, query, refAsset) {
  const desc = asset?.description || {};
  const extra = asset?.extra || {};
  const q = String(query || "").trim().toLowerCase();
  let score = 0;

  // 1) 検索キーワードによるスコアリング
  if (q) {
    const name = String(desc.name || "").toLowerCase();
    const tags = (desc.tags || []).map((t) => String(t).toLowerCase());
    const cat = String(asset?.category || "").toLowerCase();
    const creator = String(desc.creator || "").toLowerCase();
    const avatars = (asset?.supportedAvatars || []).map((a) => String(a).toLowerCase());
    const memoUrl = `${desc.memo || ""} ${extra.booth_shop_url || ""} ${desc.boothItemId || ""}`.toLowerCase();

    if (name === q) score += 120;
    else if (name.startsWith(q)) score += 100;
    else if (name.includes(q)) score += 70;
    if (tags.some((t) => t === q || t.includes(q))) score += 50;
    if (cat.includes(q)) score += 35;
    if (creator.includes(q)) score += 25;
    if (avatars.some((a) => a.includes(q))) score += 20;
    if (memoUrl.includes(q)) score += 10;
  }

  // 2) 基準アバター / アセットによるスコアリング
  if (refAsset) {
    const refExtra = refAsset.extra || {};
    const refDesc = refAsset.description || {};
    const refTags = new Set((refDesc.tags || []).map((t) => String(t).toLowerCase()));
    const refBodyTags = new Set(
      (refDesc.tags || [])
        .filter((t) => String(t).startsWith("素体:"))
        .map((t) => String(t).toLowerCase())
    );
    const assetTags = (desc.tags || []).map((t) => String(t).toLowerCase());
    const refName = String(refDesc.name || "").toLowerCase();

    if (asset.id === refAsset.id) {
      score += 200;
    } else if (refAsset.assetType === "Avatar" && assetMatchesAvatarCompat(asset, refAsset)) {
      score += extra.manual_fit ? 60 : 110;
    } else if (refName && (asset.supportedAvatars || []).some((a) => String(a).toLowerCase().includes(refName))) {
      score += 100;
    }
    if (refBodyTags.size && assetTags.some((t) => refBodyTags.has(t))) {
      score += 45;
    } else if (refExtra.avatar_compat_tags?.length) {
      const refCompatLow = refExtra.avatar_compat_tags.map((t) => String(t).toLowerCase());
      const avHay = `${(asset.supportedAvatars || []).join(" ")} ${assetTags.join(" ")}`.toLowerCase();
      if (refCompatLow.some((t) => t && avHay.includes(t))) score += 45;
    }
    if (refAsset.category && asset.category && refAsset.category === asset.category) {
      score += 25;
    }
    const overlapCount = assetTags.filter((t) => refTags.has(t)).length;
    score += overlapCount * 8;
    if (refDesc.creator && desc.creator && refDesc.creator === desc.creator) {
      score += 12;
    }
  }

  // 3) 検索語も基準も未指定時は情報充実度をベースにする
  if (!q && !refAsset) {
    score += getAssetCompletenessScore(asset);
  }
  return score;
}

function sortAssetsForDisplay(assets, sortMode, query, refAsset) {
  const decorated = assets.map((asset) => ({
    asset,
    score: sortMode === "relevance" ? computeAssetRelevanceScore(asset, query, refAsset) : 0,
    recency: getAssetRecencyMs(asset),
    name: String(asset?.description?.name || ""),
  }));
  decorated.sort((a, b) => {
    if (sortMode === "relevance" && b.score !== a.score) return b.score - a.score;
    if (sortMode === "name") return a.name.localeCompare(b.name);
    if (b.recency !== a.recency) return b.recency - a.recency;
    return a.name.localeCompare(b.name);
  });
  return decorated.map((d) => d.asset);
}

function renderAssetsTable() {
  const tbody = document.getElementById("assets-tbody");
  const tileContainer = document.getElementById("assets-tile-container");
  const mode = document.getElementById("filter-mode").value;
  const typeFilter = document.getElementById("filter-type").value;
  const compatAvatarId = document.getElementById("filter-avatar-compat")?.value || "";
  const includeManualFit = document.getElementById("filter-include-manual-fit")?.checked ?? true;
  const q = document.getElementById("filter-query").value.trim().toLowerCase();
  const sortMode = document.getElementById("sort-mode")?.value || "relevance";
  const refAvatarId = document.getElementById("sort-ref-avatar")?.value || compatAvatarId;

  const compatAvatar = compatAvatarId
    ? allAssetsCache.find((a) => a.id === compatAvatarId)
    : null;
  const refAsset = refAvatarId
    ? allAssetsCache.find((a) => a.id === refAvatarId)
    : null;

  const hintEl = document.getElementById("sort-relevance-hint");
  if (hintEl) {
    hintEl.classList.toggle("hidden", !(sortMode === "relevance" && !q && !refAsset));
  }

  updateViewToggleButtons();

  const filteredUnsorted = allAssetsCache.filter((a) => {
    const extra = a.extra || {};
    if (mode === "unclassified" && !(a.missingFields && a.missingFields.length)) return false;
    if (mode === "unlicensed" && a.license) return false;
    if (mode === "manual_fit" && !extra.manual_fit) return false;
    if (typeFilter && a.assetType !== typeFilter) return false;

    if (compatAvatar) {
      if (a.id === compatAvatar.id || a.assetType === "Avatar") return false;
      const isDirectCompat = assetMatchesAvatarCompat(a, compatAvatar);
      const isManualFit = Boolean(extra.manual_fit);
      // 明示的な互換性は常に優先。手動フィットトグルOFFなら「手動フィットのみ」を除外
      if (!isDirectCompat && !(includeManualFit && isManualFit)) return false;
    }

    if (q) {
      const desc = a.description || {};
      const hay = [
        desc.name,
        desc.creator,
        a.category,
        ...(desc.tags || []),
        ...(a.supportedAvatars || []),
        extra.booth_shop_url || "",
        extra.release_date || "",
        extra.purchase_date || "",
        desc.boothItemId ? String(desc.boothItemId) : "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const filtered = sortAssetsForDisplay(filteredUnsorted, sortMode, q, refAsset);

  if (!filtered.length) {
    const emptyText = esc(_t("dash.assets.empty"));
    tbody.innerHTML = `<tr><td colspan="6" class="muted">${emptyText}</td></tr>`;
    if (tileContainer) tileContainer.innerHTML = `<div class="muted">${emptyText}</div>`;
    return;
  }

  // リスト表示（横幅の余白を活かしてカテゴリ・タグ・対応アバター・日付・手動フィットを一覧表示）
  tbody.innerHTML = filtered
    .map((a) => {
      const desc = a.description || {};
      const extra = a.extra || {};
      const shopUrl = extra.booth_shop_url || (desc.boothItemId ? `https://booth.pm/ja/items/${desc.boothItemId}` : "");
      const boothLink = shopUrl
        ? `<a href="${esc(shopUrl)}" target="_blank">${esc(shopUrl.replace(/^https?:\/\//, ""))}</a>`
        : "";
      const missingBadges = (a.missingFields || [])
        .map((f) => `<span class="badge warn">${esc(_t("dash.assets.missing", { field: f }))}</span>`)
        .join("");
      const mfBadge = extra.manual_fit ? `<span class="badge purple">${esc(_t("dash.assets.manualFit"))}</span>` : "";
      const dateLines = [
        extra.release_date ? esc(_t("dash.assets.release", { date: extra.release_date })) : null,
        extra.purchase_date ? esc(_t("dash.assets.purchase", { date: extra.purchase_date })) : null,
      ]
        .filter(Boolean)
        .join(" / ");
      const catBadge = a.category
        ? `<span class="badge ok">${esc(a.category)}</span>`
        : `<span class="muted">${esc(_t("dash.assets.catUnset"))}</span>`;
      const tagsHtml = (desc.tags || []).length
        ? `<div style="margin-top:4px;">${desc.tags.map(renderTagBadge).join(" ")}</div>`
        : "";
      const avHtml = (a.supportedAvatars || []).length
        ? `<div class="muted" style="margin-top:4px;">${esc(_t("dash.assets.compat", { list: a.supportedAvatars.join(", ") }))}</div>`
        : "";
      return `
        <tr>
          <td><input type="checkbox" class="asset-check" value="${esc(a.id)}" /></td>
          <td>
            <span class="badge">${esc(a.assetType)}</span> ${mfBadge}
            ${missingBadges ? `<div>${missingBadges}</div>` : ""}
            ${dateLines ? `<div class="muted" style="margin-top:3px;">${dateLines}</div>` : ""}
          </td>
          <td>
            <strong class="clickable-title" data-open-info="${esc(a.id)}">${esc(desc.name || _t("dash.assets.untitled"))}</strong>
            <div class="muted">${esc(desc.creator || "")}</div>
            ${boothLink ? `<div class="muted" style="font-size:11px;word-break:break-all;">${boothLink}</div>` : ""}
          </td>
          <td>
            <div>${catBadge}</div>
            ${tagsHtml}
            ${avHtml}
          </td>
          <td>${formatLicenseBadges(a.license)}</td>
          <td>
            <div style="display:flex;flex-direction:column;gap:4px;">
              <button class="secondary" data-open-info="${esc(a.id)}">${esc(_t("dash.assets.infoBtn"))}</button>
              <button class="secondary" data-send-unity="${esc(a.id)}">${esc(_t("dash.assets.sendUnityBtn"))}</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  // タイル表示（コンパクトカード。クリックで情報カードモーダルを開く）
  if (tileContainer) {
    tileContainer.innerHTML = filtered
      .map((a) => {
        const desc = a.description || {};
        const extra = a.extra || {};
        const mfBadge = extra.manual_fit ? `<span class="badge purple">${esc(_t("dash.assets.manualFit"))}</span>` : "";
        return `
          <div class="tile-card" data-open-info="${esc(a.id)}">
            <div><span class="badge">${esc(a.assetType)}</span> ${mfBadge}</div>
            <strong style="font-size:14px;">${esc(desc.name || _t("dash.assets.untitled"))}</strong>
            <div class="muted">${esc(desc.creator || "")}</div>
            <div>${a.category ? `<span class="badge ok">${esc(a.category)}</span>` : `<span class="muted">${esc(_t("dash.assets.unclassified"))}</span>`}</div>
          </div>
        `;
      })
      .join("");
  }

  document.querySelectorAll("[data-open-info]").forEach((el) => {
    el.addEventListener("click", () => openAssetInfoModal(el.dataset.openInfo));
  });

  tbody.querySelectorAll("[data-send-unity]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const sel = document.getElementById("unity-asset-select");
      sel.value = btn.dataset.sendUnity;
      switchTab("unity");
      await loadUnityAssetFiles(btn.dataset.sendUnity);
    });
  });
}

async function loadAssets() {
  const data = await api("/api/assets");
  allAssetsCache = data.items || [];

  // アバター互換性フィルタ & 関連順基準アバターの選択肢を更新
  const compatSel = document.getElementById("filter-avatar-compat");
  if (compatSel) {
    const prevCompat = compatSel.value;
    const avatars = allAssetsCache.filter((a) => a.assetType === "Avatar");
    compatSel.innerHTML =
      `<option value="">${esc(_t("dash.filter.compatAll"))}</option>` +
      avatars
        .map((a) => `<option value="${esc(a.id)}">${esc(_t("dash.assets.compatPrefix", { name: a.description?.name || a.id }))}</option>`)
        .join("");
    if (prevCompat && avatars.some((a) => a.id === prevCompat)) {
      compatSel.value = prevCompat;
    }
  }
  const sortRefSel = document.getElementById("sort-ref-avatar");
  if (sortRefSel) {
    const prevRef = sortRefSel.value;
    const avatars = allAssetsCache.filter((a) => a.assetType === "Avatar");
    sortRefSel.innerHTML =
      `<option value="">${esc(_t("dash.sort.refAvatarAll"))}</option>` +
      avatars
        .map((a) => `<option value="${esc(a.id)}">${esc(_t("dash.sort.refAvatarPrefix", { name: a.description?.name || a.id }))}</option>`)
        .join("");
    if (prevRef && avatars.some((a) => a.id === prevRef)) {
      sortRefSel.value = prevRef;
    }
  }

  renderAssetsTable();

  const sel = document.getElementById("unity-asset-select");
  const prev = sel.value;
  sel.innerHTML = allAssetsCache
    .map((a) => `<option value="${esc(a.id)}">${esc(a.description?.name || a.id)} (${esc(a.assetType)})</option>`)
    .join("");
  if (prev && allAssetsCache.some((a) => a.id === prev)) {
    sel.value = prev;
  }
  const origSel = document.getElementById("orig-asset-select");
  if (origSel) {
    origSel.innerHTML = sel.innerHTML;
  }
  if (sel.value) {
    await loadUnityAssetFiles(sel.value);
  }
}

// --- Phase 3: Unity プロジェクトへの受け渡し ---

async function loadUnityProjects() {
  const data = await api("/api/unity/projects");
  unityProjectsCache = data.items || [];
  const listEl = document.getElementById("unity-projects-list");
  const sel = document.getElementById("unity-project-select");

  if (!unityProjectsCache.length) {
    listEl.textContent = _t("dash.unity.noProjects");
    sel.innerHTML = `<option value="">${esc(_t("dash.unity.noProjectOpt"))}</option>`;
    return;
  }

  listEl.innerHTML = unityProjectsCache
    .map((p, idx) => {
      const badge = p.isValidUnityProject
        ? `<span class="badge ok">${esc(_t("dash.unity.valid"))}</span>`
        : p.exists
          ? `<span class="badge warn">${esc(_t("dash.unity.folderOnly"))}</span>`
          : `<span class="badge danger">${esc(_t("dash.unity.missing"))}</span>`;
      return `<div style="margin:4px 0;">${badge} <strong>${esc(p.name)}</strong> <span class="muted">${esc(p.path)}</span> <button class="secondary" style="padding:2px 8px;font-size:11px;" data-del-uproj="${idx}">${esc(_t("dash.backup.deleteBtn"))}</button></div>`;
    })
    .join("");

  listEl.querySelectorAll("[data-del-uproj]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.delUproj);
      const next = unityProjectsCache
        .filter((_, i) => i !== idx)
        .map((p) => ({ name: p.name, path: p.path }));
      await api("/api/unity/projects", {
        method: "POST",
        body: JSON.stringify({ projects: next }),
      });
      await loadUnityProjects();
    });
  });

  sel.innerHTML = unityProjectsCache
    .map((p, idx) => `<option value="${idx}">${esc(p.name)} (${esc(p.path)})</option>`)
    .join("");
}

async function loadUnityAssetFiles(assetId) {
  const tbody = document.getElementById("unity-files-tbody");
  const banner = document.getElementById("unity-license-banner");
  if (!assetId) {
    tbody.innerHTML = `<tr><td colspan="3" class="muted">${esc(_t("dash.unity.selectAsset"))}</td></tr>`;
    banner.innerHTML = "";
    return;
  }
  const data = await api(`/api/unity/assets/${encodeURIComponent(assetId)}/files`);
  banner.innerHTML = `<div class="muted">${esc(_t("dash.unity.licenseCheck"))}${formatLicenseBadges(data.license)}</div>`;

  if (!data.files.length) {
    tbody.innerHTML = `<tr><td colspan="3" class="muted">${esc(_t("dash.unity.noFiles"))}</td></tr>`;
    return;
  }

  tbody.innerHTML = data.files
    .map((f) => {
      const tag = f.isUnityPackage ? '<span class="badge ok">.unitypackage</span> ' : "";
      const kb = (f.sizeBytes / 1024).toFixed(1);
      return `
        <tr>
          <td>${tag}<strong>${esc(f.fileName)}</strong><div class="muted">${esc(f.relPath)}</div></td>
          <td class="muted">${kb} KB</td>
          <td>
            <button data-u-copy="${esc(f.relPath)}">${esc(_t("dash.unity.copyBtn"))}</button>
            <button class="secondary" data-u-open="${esc(f.relPath)}">${esc(_t("dash.unity.openBtn"))}</button>
          </td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("[data-u-copy]").forEach((btn) => {
    btn.addEventListener("click", () => sendToUnity(assetId, btn.dataset.uCopy, "copy_to_inbox"));
  });
  tbody.querySelectorAll("[data-u-open]").forEach((btn) => {
    btn.addEventListener("click", () => sendToUnity(assetId, btn.dataset.uOpen, "open_in_unity"));
  });
}

async function sendToUnity(assetId, relPath, mode) {
  const out = document.getElementById("unity-output");
  const projIdx = document.getElementById("unity-project-select").value;
  const proj = unityProjectsCache[Number(projIdx)] || null;
  if (mode === "copy_to_inbox" && !proj) {
    const msg = _t("dash.unity.selectProjectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  out.textContent = _t("dash.unity.sending");
  try {
    const res = await api("/api/unity/send", {
      method: "POST",
      body: JSON.stringify({
        assetId,
        relPath,
        mode,
        projectName: proj ? proj.name : "",
        projectPath: proj ? proj.path : "",
        writeLicenseMemo: document.getElementById("unity-write-memo").checked,
      }),
    });
    const msg = mode === "copy_to_inbox"
      ? _t("dash.unity.copyDone", { path: res.destWindowsPath })
      : _t("dash.unity.openDone", { path: res.launchedWindowsPath });
    out.textContent = msg;
    showToast(msg, "ok");
    await loadUnityHistory();
  } catch (e) {
    const msg = _t("dash.unity.sendError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

async function loadUnityHistory() {
  const tbody = document.getElementById("unity-history-tbody");
  const data = await api("/api/unity/history");
  if (!data.items.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="muted">${esc(_t("dash.unity.noHistory"))}</td></tr>`;
    return;
  }
  tbody.innerHTML = data.items
    .map(
      (h) => `
      <tr>
        <td class="muted">${esc(h.sent_at)}</td>
        <td><strong>${esc(h.asset_name)}</strong></td>
        <td>${esc(h.file_name)}</td>
        <td class="muted"><span class="badge">${esc(h.mode)}</span> ${esc(h.project_name)}</td>
      </tr>
    `
    )
    .join("");
}

async function runBulkUpdate(dryRun) {
  const out = document.getElementById("organize-output");
  const ids = Array.from(document.querySelectorAll(".asset-check:checked")).map((c) => c.value);
  if (!ids.length) {
    const msg = _t("dash.bulk.selectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    const res = await api("/api/assets/bulk-update", {
      method: "POST",
      body: JSON.stringify({
        assetIds: ids,
        category: document.getElementById("bulk-category").value,
        addTags: splitCsv(document.getElementById("bulk-tags").value),
        removeTags: splitCsv(document.getElementById("bulk-remove-tags")?.value || ""),
        addSupportedAvatars: splitCsv(document.getElementById("bulk-avatars").value),
        removeSupportedAvatars: splitCsv(document.getElementById("bulk-remove-avatars")?.value || ""),
        dryRun,
      }),
    });
    if (dryRun) {
      out.innerHTML = `${esc(_t("dash.bulk.dryRunResult", { count: res.updatedCount }))}<pre>${esc(JSON.stringify(res.changes, null, 2))}</pre>`;
    } else {
      const msg = _t("dash.bulk.done", { count: res.updatedCount, backup: res.backup?.id || _t("dash.assets.none") });
      out.textContent = msg;
      showToast(msg, "ok");
      await reloadAll();
    }
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

async function runBulkLicense() {
  const out = document.getElementById("organize-output");
  const ids = Array.from(document.querySelectorAll(".asset-check:checked")).map((c) => c.value);
  if (!ids.length) {
    const msg = _t("dash.lic.selectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    const res = await api("/api/licenses/bulk", {
      method: "POST",
      body: JSON.stringify({
        assetIds: ids,
        license: {
          allow_modify: document.getElementById("lic-modify").value,
          allow_redistribute: document.getElementById("lic-redist").value,
          allow_commercial: document.getElementById("lic-commercial").value,
          require_credit: document.getElementById("lic-credit").value,
          license_url: document.getElementById("lic-url").value,
          notes: document.getElementById("lic-notes").value,
        },
        syncToKonoAssetTags: document.getElementById("lic-sync-tags").checked,
      }),
    });
    const msg = _t("dash.lic.done", { count: res.savedCount, synced: res.syncedTagCount });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
  } catch (e) {
    const msg = _t("dash.lic.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

// BOOTH 巡回リスト
let boothCrawlCache = [];

function renderBoothCrawlTable() {
  const tbody = document.getElementById("booth-tbody");
  const filter = document.getElementById("booth-list-filter")?.value || "all";
  const items = boothCrawlCache.filter((item) => {
    const lt = item.list_type || "wishlist";
    if (filter === "purchased") return lt === "purchased";
    if (filter === "wishlist") return lt !== "purchased";
    return true;
  });

  if (!items.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">${esc(_t("dash.booth.empty"))}</td></tr>`;
    return;
  }
  tbody.innerHTML = items
    .map((item) => {
      const statusClass =
        item.status === "registered" ? "ok" : item.status === "error" ? "danger" : item.status === "fetched" ? "pink" : "warn";
      const listBadge =
        item.list_type === "purchased"
          ? `<span class="badge ok">${esc(_t("dash.booth.purchased"))}</span>`
          : `<span class="badge warn">${esc(_t("dash.booth.wishlist"))}</span>`;
      const dupBadge = item.alreadyInKonoAsset
        ? `<span class="badge ok">${esc(_t("dash.booth.registered"))}</span>`
        : "";
      const errNote = item.error_message ? `<div class="muted" style="color:#fca5a5;">${esc(item.error_message)}</div>` : "";
      return `
        <tr>
          <td><input type="checkbox" class="booth-check" value="${item.booth_item_id}" ${item.alreadyInKonoAsset ? "" : "checked"} /></td>
          <td>${listBadge} <span class="badge ${statusClass}">${esc(item.status)}</span> ${dupBadge}</td>
          <td>
            <strong>${esc(item.title || _t("dash.booth.unfetched", { id: item.booth_item_id }))}</strong>
            <div class="muted">${esc(item.creator || "")} <a href="${esc(item.url)}" target="_blank">#${item.booth_item_id}</a></div>
            ${errNote}
          </td>
          <td class="muted">${esc(item.category_hint || "-")} / ${esc(item.price || "-")}</td>
          <td><button class="secondary" data-del-booth="${item.booth_item_id}">${esc(_t("dash.backup.deleteBtn"))}</button></td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("[data-del-booth]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api(`/api/booth/crawl/${btn.dataset.delBooth}/delete`, { method: "POST", body: "{}" });
      await loadBoothCrawl();
      await loadHealth();
    });
  });
}

async function loadBoothCrawl() {
  const data = await api("/api/booth/crawl");
  boothCrawlCache = data.items || [];
  renderBoothCrawlTable();
}

async function loadQueue() {
  const tbody = document.getElementById("queue-tbody");
  const data = await api("/api/watcher/queue");
  if (!data.items.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="muted">${esc(_t("dash.watcher.empty"))}</td></tr>`;
    return;
  }
  tbody.innerHTML = data.items
    .map((item) => {
      const badgeClass =
        item.status === "duplicate" ? "danger" : item.status === "pending" ? "ok" : "";
      const dupNote = item.duplicate_asset_id
        ? `<div class="muted">${esc(_t("dash.watcher.dupUuid", { id: item.duplicate_asset_id, path: item.duplicate_rel_path }))}</div>`
        : "";
      const deeplink = `konoasset://add-asset?path=${encodeURIComponent(item.file_path)}`;
      return `
        <tr>
          <td><span class="badge ${badgeClass}">${esc(item.status)}</span></td>
          <td><strong>${esc(item.file_name)}</strong><div class="muted">${esc(item.file_path)}</div>${dupNote}</td>
          <td class="muted"><code>${esc(item.sha256.slice(0, 12))}</code></td>
          <td>
            <a href="${deeplink}"><button class="secondary">${esc(_t("dash.watcher.sendBtn"))}</button></a>
            <button class="secondary" data-dismiss="${item.id}">${esc(_t("dash.watcher.dismissBtn"))}</button>
          </td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("[data-dismiss]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api(`/api/watcher/queue/${btn.dataset.dismiss}/status`, {
        method: "POST",
        body: JSON.stringify({ status: "dismissed" }),
      });
      await loadQueue();
      await loadHealth();
    });
  });
}

async function loadBackups() {
  const tbody = document.getElementById("backups-tbody");
  const data = await api("/api/backups");
  if (!data.items.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">${esc(_t("dash.backup.empty"))}</td></tr>`;
    return;
  }
  tbody.innerHTML = data.items
    .map(
      (b) => `
      <tr>
        <td><code>${esc(b.id)}</code></td>
        <td class="muted">${esc(b.createdAt)}</td>
        <td>${esc(b.reason)}</td>
        <td class="muted">${esc((b.files || []).join(", "))}</td>
        <td><button class="danger" data-kap-role="restore-backup" data-restore="${esc(b.id)}">${esc(_t("dash.backup.restore"))}</button>
        <button class="danger" data-mode="full" data-restore="${esc(b.id)}">${esc(_t("dash.backup.full"))}</button></td>
      </tr>
    `
    )
    .join("");

  tbody.querySelectorAll("[data-restore]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.restore;
      const mode = btn.dataset.mode || "partial";
      const expectedRemoved = data.items.find(item => item.id === id)?.removedFiles || [];
      const warning = mode === "full" ? _t("dash.backup.warning", { files: expectedRemoved.join(", ") || "—" }) + "\n" : "";
      if (!confirm(warning + _t("dash.backup.restoreConfirm", { id }))) {
        return;
      }
      const out = document.getElementById("backup-output");
      try {
        const res = await api(`/api/backups/${id}/restore`, { method: "POST", body: JSON.stringify({ mode, expectedRemoved }) });
        const msg = _t("dash.backup.restoreDone", { files: res.restoredFiles.join(", "), safety: res.safetyBackup.id });
        out.textContent = msg;
        showToast(msg, "ok");
        await reloadAll();
      } catch (e) {
        const msg = _t("dash.backup.restoreError", { error: e.message });
        out.textContent = msg;
        showToast(msg, "error");
      }
    });
  });
}

async function loadDashPluginsSummary() {
  const dirEl = document.getElementById("dash-plugins-dir");
  const listEl = document.getElementById("dash-plugins-list");
  if (!dirEl || !listEl) return;
  try {
    const data = await api("/api/plugins");
    dirEl.textContent = data.pluginsDir || "-";
    const items = data.plugins || [];
    if (!items.length) {
      listEl.innerHTML = `<span class="muted">${esc(_t("dash.plugins.empty"))}</span>`;
      return;
    }
    listEl.innerHTML = items
      .map((p) => {
        const badge = p.error
          ? `<span class="badge warn">${esc(_t("dash.plugins.errorBadge"))}</span>`
          : p.enabled
          ? `<span class="badge ok">${esc(_t("dash.plugins.enabledBadge"))}</span>`
          : `<span class="badge">${esc(_t("dash.plugins.disabledBadge"))}</span>`;
        return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border,#e2e8f0);">
          <div><strong>${esc(p.name || p.id)}</strong> <span class="muted">${esc(p.version ? "v" + p.version : "")}</span>${p.error ? `<div class="muted" style="font-size:11px;">${esc(p.error)}</div>` : ""}</div>
          ${badge}
        </div>`;
      })
      .join("");
  } catch {
    dirEl.textContent = "-";
    listEl.innerHTML = `<span class="muted">${esc(_t("dash.plugins.empty"))}</span>`;
  }
}

document.getElementById("btn-dash-plugins-refresh")?.addEventListener("click", loadDashPluginsSummary);

let savedConfig;
async function loadConfig() {
  const cfg = await api("/api/config");
  savedConfig = cfg;
  if (!_initThemeParam) applyDashboardTheme(cfg.ui_theme || "light");
  document.getElementById("cfg-share").checked = cfg.share_original === true;
  document.getElementById("cfg-share").disabled = !!cfg.libraryManaged;
  document.getElementById("cfg-konoasset-dir").readOnly = !!cfg.libraryManaged;
  document.getElementById("cfg-konoasset-dir").value = cfg.konoasset_data_dir || "";
  document.getElementById("cfg-watch-dirs").value = (cfg.watch_dirs || []).join("\n");
  const cfgUnp = document.getElementById("cfg-capture-unpurchased");
  if (cfgUnp) cfgUnp.checked = Boolean(cfg.booth_capture_unpurchased);
  loadDashPluginsSummary();
}

// イベントリスナー
document.getElementById("filter-mode").addEventListener("change", renderAssetsTable);
document.getElementById("filter-type").addEventListener("change", renderAssetsTable);
document.getElementById("filter-query").addEventListener("input", renderAssetsTable);
document.getElementById("sort-mode")?.addEventListener("change", renderAssetsTable);
document.getElementById("sort-ref-avatar")?.addEventListener("change", renderAssetsTable);

document.getElementById("check-all").addEventListener("change", (e) => {
  document.querySelectorAll(".asset-check").forEach((c) => (c.checked = e.target.checked));
});
document.getElementById("btn-bulk-dry").addEventListener("click", () => runBulkUpdate(true));
document.getElementById("btn-bulk-apply").addEventListener("click", () => runBulkUpdate(false));
document.getElementById("btn-lic-apply").addEventListener("click", runBulkLicense);

document.getElementById("btn-lic-preset-vrc").addEventListener("click", () => {
  document.getElementById("lic-modify").value = "ok";
  document.getElementById("lic-redist").value = "ng";
  document.getElementById("lic-commercial").value = "ng";
  document.getElementById("lic-credit").value = "optional";
});
document.getElementById("btn-lic-preset-open").addEventListener("click", () => {
  document.getElementById("lic-modify").value = "ok";
  document.getElementById("lic-redist").value = "ng";
  document.getElementById("lic-commercial").value = "ok";
  document.getElementById("lic-credit").value = "required";
});

document.getElementById("booth-check-all").addEventListener("change", (e) => {
  document.querySelectorAll(".booth-check").forEach((c) => (c.checked = e.target.checked));
});

document.getElementById("btn-booth-add").addEventListener("click", async () => {
  const out = document.getElementById("booth-output");
  const text = document.getElementById("booth-urls-input").value;
  try {
    const res = await api("/api/booth/crawl/add", {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    const msg = _t("dash.booth.added", { count: res.addedCount });
    out.textContent = msg;
    showToast(msg, "ok");
    document.getElementById("booth-urls-input").value = "";
    await loadBoothCrawl();
    await loadHealth();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-booth-fetch").addEventListener("click", async () => {
  const out = document.getElementById("booth-output");
  out.textContent = _t("dash.booth.fetching");
  try {
    const res = await api("/api/booth/crawl/fetch", {
      method: "POST",
      body: JSON.stringify({ delaySec: 0.6 }),
    });
    const msg = _t("dash.booth.fetchDone", { ok: res.fetchedCount, err: res.errorCount });
    out.textContent = msg;
    showToast(msg, res.errorCount ? "warn" : "ok");
    await loadBoothCrawl();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-booth-register").addEventListener("click", async () => {
  const out = document.getElementById("booth-output");
  const ids = Array.from(document.querySelectorAll(".booth-check:checked")).map((c) => Number(c.value));
  if (!ids.length) {
    const msg = _t("dash.booth.selectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    const res = await api("/api/booth/crawl/register", {
      method: "POST",
      body: JSON.stringify({
        boothItemIds: ids,
        assetType: document.getElementById("booth-reg-type").value,
        defaultCategory: document.getElementById("booth-reg-category").value,
        defaultTags: splitCsv(document.getElementById("booth-reg-tags").value),
        skipExisting: true,
      }),
    });
    const msg = _t("dash.booth.regDone", {
      added: res.registeredCount,
      skipped: res.skippedExistingCount,
      backup: res.backup?.id || _t("dash.assets.none"),
    });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
  } catch (e) {
    const msg = _t("dash.booth.regError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-hash-scan").addEventListener("click", async () => {
  const out = document.getElementById("watcher-output");
  out.textContent = _t("dash.watcher.hashing");
  try {
    const res = await api("/api/hashes/scan", { method: "POST", body: "{}" });
    const msg = _t("dash.watcher.hashDone", { files: res.indexedFiles, unique: res.uniqueHashes });
    out.textContent = msg;
    showToast(msg, "ok");
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-watch-scan").addEventListener("click", async () => {
  const out = document.getElementById("watcher-output");
  out.textContent = _t("dash.watcher.scanning");
  try {
    const res = await api("/api/watcher/scan", { method: "POST", body: "{}" });
    const msg = _t("dash.watcher.scanDone", { total: res.scannedFiles, pending: res.pendingCount, dup: res.duplicateCount });
    out.textContent = msg;
    showToast(msg, "ok");
    await loadQueue();
    await loadHealth();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-create-backup").addEventListener("click", async () => {
  const out = document.getElementById("backup-output");
  const reason = document.getElementById("backup-reason").value.trim() || "manual";
  try {
    const res = await api("/api/backups", {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
    const msg = _t("dash.backup.created", { id: res.id });
    out.textContent = msg;
    showToast(msg, "ok");
    await loadBackups();
    await loadHealth();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-save-config").addEventListener("click", async () => {
  const out = document.getElementById("config-output");
  const watchDirs = document
    .getElementById("cfg-watch-dirs")
    .value.split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  await api("/api/config", {
    method: "POST",
    body: JSON.stringify({
      share_original: document.getElementById("cfg-share").checked,
      konoasset_data_dir: document.getElementById("cfg-konoasset-dir").value.trim(),
      watch_dirs: watchDirs,
      booth_capture_unpurchased: Boolean(document.getElementById("cfg-capture-unpurchased")?.checked),
    }),
  }).catch(err => {
    if (savedConfig) {
      document.getElementById("cfg-share").checked = savedConfig.share_original === true;
      document.getElementById("cfg-konoasset-dir").value = savedConfig.konoasset_data_dir;
      document.getElementById("cfg-watch-dirs").value = savedConfig.watch_dirs.join("\n");
      document.getElementById("cfg-capture-unpurchased").checked = !!savedConfig.booth_capture_unpurchased;
    }
    showToast(err.message, "error");
    throw err;
  });
  const msg = _t("dash.config.saved");
  out.textContent = msg;
  showToast(msg, "ok");
  await reloadAll();
});

document.getElementById("btn-unity-add-proj").addEventListener("click", async () => {
  const name = document.getElementById("unity-proj-name").value.trim();
  const path = document.getElementById("unity-proj-path").value.trim();
  if (!path) return;
  const next = unityProjectsCache.map((p) => ({ name: p.name, path: p.path }));
  next.push({ name: name || path.split("/").pop() || "UnityProject", path });
  await api("/api/unity/projects", {
    method: "POST",
    body: JSON.stringify({ projects: next }),
  });
  document.getElementById("unity-proj-name").value = "";
  document.getElementById("unity-proj-path").value = "";
  await loadUnityProjects();
});

document.getElementById("unity-asset-select").addEventListener("change", (e) => {
  loadUnityAssetFiles(e.target.value);
});

// --- カテゴリ自動分別 ---

let autoCatCategories = [];
let autoCatPreviewMap = {};

async function loadAutoCatRules() {
  const data = await api("/api/categorize/rules");
  const rules = data.rules || [];
  autoCatCategories = rules.map((r) => r.category);
  const ta = document.getElementById("autocat-rules-json");
  if (ta) {
    ta.value = JSON.stringify(rules, null, 2);
  }
}

async function loadSharedBodies() {
  const data = await api("/api/shared-bodies");
  const groups = data.groups || [];
  const ta = document.getElementById("shared-bodies-json");
  if (ta) {
    ta.value = JSON.stringify(groups, null, 2);
  }
}

async function runAutoCatPreview() {
  const out = document.getElementById("autocat-output");
  const tbody = document.getElementById("autocat-tbody");
  out.textContent = _t("dash.autocat.running");
  try {
    const onlyUnclassified = document.getElementById("autocat-only-unclassified").checked;
    const res = await api("/api/categorize/preview", {
      method: "POST",
      body: JSON.stringify({ onlyUnclassified }),
    });
    autoCatCategories = res.availableCategories || autoCatCategories;
    autoCatPreviewMap = {};
    const msg = _t("dash.autocat.previewDone", { total: res.totalEvaluated, matched: res.matchedCount });
    out.textContent = msg;
    showToast(msg, "ok");

    if (!res.items.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted">${esc(_t("dash.autocat.empty"))}</td></tr>`;
      return;
    }

    const datalistOpts = autoCatCategories.map((c) => `<option value="${esc(c)}"></option>`).join("");
    tbody.innerHTML =
      `<datalist id="autocat-cat-list">${datalistOpts}</datalist>` +
      res.items
        .map((item) => {
          autoCatPreviewMap[item.assetId] = item;
          const hasChange = item.suggestedCategory && item.suggestedCategory !== item.currentCategory;
          const chainHtml = (item.genreChain || []).length
            ? `<div><strong style="font-size:12px;">${item.genreChain.map((g) => `<span class="badge pink">${esc(g)}</span>`).join(" → ")}</strong></div>`
            : "";
          const avHtml = (item.detectedAvatars || []).length
            ? `<div><span class="muted">${esc(_t("dash.autocat.official"))}</span> ${item.detectedAvatars.map((a) => `<span class="badge ok">${esc(a)}</span>`).join(" ")}</div>`
            : "";
          const sharedHtml = (item.sharedBodyAvatars || []).length
            ? `<div><span class="muted">${esc(_t("dash.autocat.shared", { groups: (item.expandedBodyGroups || []).join(",") }))}</span> ${item.sharedBodyAvatars.map((a) => `<span class="badge" style="color:#60a5fa;">+${esc(a)}</span>`).join(" ")}</div>`
            : "";
          const scopeCls = item.compatibilityScope === "head_only" || item.compatibilityScope === "head_adjust" ? "warn" : "muted";
          const noteHtml = item.compatibilityNote
            ? `<div class="${scopeCls}" style="font-size:11px;margin-top:2px;">${esc(item.compatibilityNote)}</div>`
            : "";
          const reasons = (item.matchedReasons || [])
            .map((r) => `<span class="badge">${esc(r)}</span>`)
            .join(" ");
          return `
            <tr>
              <td><input type="checkbox" class="autocat-check" value="${esc(item.assetId)}" ${hasChange ? "checked" : ""} /></td>
              <td><span class="badge">${esc(item.assetType)}</span></td>
              <td><strong>${esc(item.name || _t("dash.assets.untitled"))}</strong><div class="muted">${esc(item.creator || "")}</div></td>
              <td class="muted">${esc(item.currentCategory || _t("dash.autocat.emptyCat"))}</td>
              <td>
                <input type="text" list="autocat-cat-list" class="autocat-input" data-aid="${esc(item.assetId)}" value="${esc(item.suggestedCategory)}" placeholder="${esc(_t("dash.autocat.inputPh"))}" style="width:170px;" />
              </td>
              <td>${chainHtml}${avHtml}${sharedHtml}${noteHtml}<div>${reasons || `<span class="muted">${esc(_t("dash.autocat.noMatch"))}</span>`}</div></td>
            </tr>
          `;
        })
        .join("");
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

async function applyAutoCat() {
  const out = document.getElementById("autocat-output");
  const applyChain = document.getElementById("autocat-apply-chain").checked;
  const applyAvatars = document.getElementById("autocat-apply-avatars").checked;
  const expandShared = document.getElementById("autocat-expand-shared").checked;
  const assignments = [];
  document.querySelectorAll(".autocat-check:checked").forEach((chk) => {
    const aid = chk.value;
    const input = document.querySelector(`.autocat-input[data-aid="${CSS.escape(aid)}"]`);
    const cat = input ? input.value.trim() : "";
    const meta = autoCatPreviewMap[aid] || {};
    const addTags = applyChain ? (meta.genreChain || []).map((g) => `genre:${g}`) : [];
    if (expandShared && (meta.sharedBodyTags || []).length) {
      meta.sharedBodyTags.forEach((t) => {
        if (!addTags.includes(t)) addTags.push(t);
      });
    }
    const addSupportedAvatars = applyAvatars
      ? expandShared
        ? meta.effectiveAvatars || meta.detectedAvatars || []
        : meta.detectedAvatars || []
      : [];
    if (cat || addTags.length || addSupportedAvatars.length) {
      assignments.push({ assetId: aid, category: cat, addTags, addSupportedAvatars });
    }
  });
  if (!assignments.length) {
    const msg = _t("dash.autocat.nothingToApply");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    const res = await api("/api/categorize/apply", {
      method: "POST",
      body: JSON.stringify({ assignments }),
    });
    const msg = _t("dash.autocat.applied", { count: res.updatedCount, backup: res.backup?.id || _t("dash.assets.none") });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
    await runAutoCatPreview();
  } catch (e) {
    const msg = _t("dash.autocat.applyError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

document.getElementById("booth-list-filter")?.addEventListener("change", renderBoothCrawlTable);

document.getElementById("autocat-check-all").addEventListener("change", (e) => {
  document.querySelectorAll(".autocat-check").forEach((c) => (c.checked = e.target.checked));
});
document.getElementById("btn-autocat-preview").addEventListener("click", runAutoCatPreview);
document.getElementById("btn-autocat-apply").addEventListener("click", applyAutoCat);

document.getElementById("btn-autocat-save-rules").addEventListener("click", async () => {
  const out = document.getElementById("autocat-rules-output");
  try {
    const parsed = JSON.parse(document.getElementById("autocat-rules-json").value);
    await api("/api/categorize/rules", {
      method: "POST",
      body: JSON.stringify({ rules: parsed }),
    });
    const msg = _t("dash.autocat.rulesSaved");
    out.textContent = msg;
    showToast(msg, "ok");
    await loadAutoCatRules();
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-autocat-reset-rules").addEventListener("click", async () => {
  const out = document.getElementById("autocat-rules-output");
  await api("/api/categorize/rules", {
    method: "POST",
    body: JSON.stringify({ reset: true }),
  });
  const msg = _t("dash.autocat.rulesReset");
  out.textContent = msg;
  showToast(msg, "ok");
  await loadAutoCatRules();
});

document.getElementById("btn-shared-bodies-save")?.addEventListener("click", async () => {
  const out = document.getElementById("shared-bodies-output");
  try {
    const parsed = JSON.parse(document.getElementById("shared-bodies-json").value);
    await api("/api/shared-bodies", {
      method: "POST",
      body: JSON.stringify({ groups: parsed }),
    });
    const msg = _t("dash.sharedBodies.saved");
    out.textContent = msg;
    showToast(msg, "ok");
    await loadSharedBodies();
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-shared-bodies-reset")?.addEventListener("click", async () => {
  const out = document.getElementById("shared-bodies-output");
  await api("/api/shared-bodies", {
    method: "POST",
    body: JSON.stringify({ reset: true }),
  });
  const msg = _t("dash.sharedBodies.reset");
  out.textContent = msg;
  showToast(msg, "ok");
  await loadSharedBodies();
});

// --- 情報カードモーダル & アバター互換性検索 ---

function renderModalCompatList() {
  const listEl = document.getElementById("modal-compat-list");
  const q = (document.getElementById("modal-compat-search")?.value || "").trim().toLowerCase();
  const filtered = activeModalCompatItems.filter((entry) => {
    if (!q) return true;
    const a = entry.asset || {};
    const d = a.description || {};
    const hay = [d.name, d.creator, a.category, ...(d.tags || []), ...(entry.matchedBy || [])]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
  if (!filtered.length) {
    listEl.innerHTML = `<div class="muted">${esc(_t("dash.modal.compatEmpty"))}</div>`;
    return;
  }
  listEl.innerHTML = filtered
    .map((entry) => {
      const a = entry.asset;
      const d = a.description || {};
      const matchBadge =
        entry.matchType === "manual_fit_only"
          ? `<span class="badge purple">${esc(_t("dash.assets.manualFit"))}</span>`
          : entry.matchType === "direct_and_manual"
            ? `<span class="badge ok">${esc(_t("dash.modal.matchBoth"))}</span>`
            : `<span class="badge ok">${esc(_t("dash.modal.matchDirect"))}</span>`;
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;background:#0f1217;border:1px solid var(--border);border-radius:6px;">
          <div>
            <strong class="clickable-title" data-jump-info="${esc(a.id)}">${esc(d.name || _t("dash.assets.untitled"))}</strong>
            <span class="badge">${esc(a.category || a.assetType)}</span> ${matchBadge}
            <div class="muted" style="font-size:11px;">${esc(_t("dash.modal.matchedBy", { list: (entry.matchedBy || []).join(", ") }))}</div>
          </div>
          <button class="secondary" style="padding:3px 8px;font-size:11px;" data-jump-info="${esc(a.id)}">${esc(_t("dash.assets.openBtn"))}</button>
        </div>
      `;
    })
    .join("");
  listEl.querySelectorAll("[data-jump-info]").forEach((el) => {
    el.addEventListener("click", () => openAssetInfoModal(el.dataset.jumpInfo));
  });
}

async function loadModalAvatarCompatibility(avatarId) {
  const includeMf = document.getElementById("modal-compat-include-mf")?.checked ?? true;
  const summaryEl = document.getElementById("modal-compat-summary");
  summaryEl.textContent = _t("dash.modal.compatLoading");
  const res = await api(
    `/api/assets/${encodeURIComponent(avatarId)}/compatible?includeManualFit=${includeMf ? "true" : "false"}`
  );
  activeModalCompatItems = res.items || [];
  summaryEl.textContent = _t("dash.modal.compatSummary", {
    tags: (res.queryTags || []).join(", "),
    total: res.totalCount,
    direct: res.directCount,
    mf: res.manualFitOnlyCount,
  });
  renderModalCompatList();
}

async function openAssetInfoModal(assetId) {
  const asset = allAssetsCache.find((a) => a.id === assetId);
  if (!asset) return;
  activeModalAssetId = assetId;
  const desc = asset.description || {};
  const extra = asset.extra || {};

  document.getElementById("modal-badges").innerHTML =
    `<span class="badge">${esc(asset.assetType)}</span>` +
    (extra.manual_fit ? ` <span class="badge purple">${esc(_t("dash.assets.manualFit"))}</span>` : "");
  document.getElementById("modal-title").textContent = desc.name || _t("dash.assets.untitled");
  document.getElementById("modal-creator").textContent = desc.creator || "";

  const tagsHtml = (desc.tags || []).length
    ? desc.tags.map(renderTagBadge).join(" ")
    : `<span class="muted">${esc(_t("dash.modal.noTags"))}</span>`;
  const avHtml = (asset.supportedAvatars || []).length
    ? asset.supportedAvatars.map((av) => `<span class="badge ok">${esc(av)}</span>`).join(" ")
    : `<span class="muted">${esc(_t("dash.lic.unset"))}</span>`;
  document.getElementById("modal-meta-summary").innerHTML = `
    <div><strong>${esc(_t("dash.modal.categoryLabel"))}</strong> ${asset.category ? `<span class="badge ok">${esc(asset.category)}</span>` : `<span class="muted">${esc(_t("dash.lic.unset"))}</span>`}</div>
    <div style="margin-top:4px;"><strong>${esc(_t("dash.modal.tagsLabel"))}</strong> ${tagsHtml}</div>
    <div style="margin-top:4px;"><strong>${esc(_t("dash.modal.avatarsLabel"))}</strong> ${avHtml}</div>
    ${desc.memo ? `<div class="muted" style="margin-top:4px;">${esc(_t("dash.modal.memoLabel", { text: desc.memo }))}</div>` : ""}
  `;
  document.getElementById("modal-license-summary").innerHTML = `<strong>${esc(_t("dash.modal.licenseLabel"))}</strong> ${formatLicenseBadges(asset.license)}`;

  document.getElementById("modal-release-date").value = extra.release_date || "";
  document.getElementById("modal-purchase-date").value = extra.purchase_date || "";
  document.getElementById("modal-shop-url").value = extra.booth_shop_url || "";
  document.getElementById("modal-polygon-count").value = extra.polygon_count || "";
  document.getElementById("modal-material-count").value = extra.material_count || "";
  document.getElementById("modal-spec-notes").value = extra.spec_notes || "";
  document.getElementById("modal-manual-fit").checked = Boolean(extra.manual_fit);
  document.getElementById("modal-save-status").textContent = "";

  const isAvatar = asset.assetType === "Avatar";
  document.getElementById("modal-avatar-compat-editor").classList.toggle("hidden", !isAvatar);
  document.getElementById("modal-avatar-compat-section").classList.toggle("hidden", !isAvatar);
  if (isAvatar) {
    const savedTags = extra.avatar_compat_tags || [];
    document.getElementById("modal-compat-tags").value = savedTags.join(", ");
    document.getElementById("modal-compat-search").value = "";
    await loadModalAvatarCompatibility(assetId);
  }

  document.getElementById("asset-info-modal").classList.remove("hidden");
}

document.getElementById("btn-modal-close")?.addEventListener("click", () => {
  document.getElementById("asset-info-modal").classList.add("hidden");
});
document.getElementById("asset-info-modal")?.addEventListener("click", (e) => {
  if (e.target.id === "asset-info-modal") {
    document.getElementById("asset-info-modal").classList.add("hidden");
  }
});

document.getElementById("btn-modal-copy-url")?.addEventListener("click", async () => {
  const url = document.getElementById("modal-shop-url").value.trim();
  if (!url) return;
  await navigator.clipboard.writeText(url);
  const msg = _t("dash.modal.urlCopied");
  document.getElementById("modal-save-status").textContent = msg;
  showToast(msg, "ok");
});

document.getElementById("btn-modal-copy-md")?.addEventListener("click", async () => {
  const url = document.getElementById("modal-shop-url").value.trim();
  const title = document.getElementById("modal-title").textContent || "BOOTH";
  if (!url) return;
  await navigator.clipboard.writeText(`- [${title}](${url})`);
  const msg = _t("dash.modal.mdCopied");
  document.getElementById("modal-save-status").textContent = msg;
  showToast(msg, "ok");
});

document.getElementById("btn-modal-fill-suggested")?.addEventListener("click", () => {
  const asset = allAssetsCache.find((a) => a.id === activeModalAssetId);
  if (!asset) return;
  document.getElementById("modal-compat-tags").value = (asset.suggestedCompatTags || []).join(", ");
});

document.getElementById("btn-modal-save-extra")?.addEventListener("click", async () => {
  if (!activeModalAssetId) return;
  const statusEl = document.getElementById("modal-save-status");
  try {
    const asset = allAssetsCache.find((a) => a.id === activeModalAssetId);
    const payload = {
      release_date: document.getElementById("modal-release-date").value,
      purchase_date: document.getElementById("modal-purchase-date").value,
      booth_shop_url: document.getElementById("modal-shop-url").value.trim(),
      polygon_count: document.getElementById("modal-polygon-count").value.trim(),
      material_count: document.getElementById("modal-material-count").value.trim(),
      spec_notes: document.getElementById("modal-spec-notes").value.trim(),
      manual_fit: document.getElementById("modal-manual-fit").checked,
    };
    if (asset && asset.assetType === "Avatar") {
      payload.avatar_compat_tags = splitCsv(document.getElementById("modal-compat-tags").value);
    }
    await api(`/api/assets/${encodeURIComponent(activeModalAssetId)}/extra`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const msg = _t("dash.config.saved");
    statusEl.textContent = msg;
    showToast(msg, "ok");
    await loadAssets();
    if (asset && asset.assetType === "Avatar") {
      await loadModalAvatarCompatibility(activeModalAssetId);
    }
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    statusEl.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("modal-compat-include-mf")?.addEventListener("change", () => {
  if (activeModalAssetId) loadModalAvatarCompatibility(activeModalAssetId);
});
document.getElementById("modal-compat-search")?.addEventListener("input", renderModalCompatList);

document.getElementById("filter-avatar-compat")?.addEventListener("change", renderAssetsTable);
document.getElementById("filter-include-manual-fit")?.addEventListener("change", renderAssetsTable);
document.getElementById("btn-view-list")?.addEventListener("click", () => {
  assetsViewMode = "list";
  renderAssetsTable();
});
document.getElementById("btn-view-tile")?.addEventListener("click", () => {
  assetsViewMode = "tile";
  renderAssetsTable();
});

// --- VTYLE Shop 一括登録 & Chrome/Edge DL履歴インポート & オリジナルzip移動 ---

let dlScanItemsCache = [];

document.getElementById("btn-vtyle-register")?.addEventListener("click", async () => {
  const out = document.getElementById("vtyle-output");
  const text = document.getElementById("vtyle-urls-input")?.value || "";
  if (!text.trim()) {
    const msg = _t("dash.vtyle.pasteHint");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  out.textContent = _t("dash.vtyle.fetching");
  try {
    const res = await api("/api/vtyle/register", {
      method: "POST",
      body: JSON.stringify({ text, assetType: "AvatarWearable" }),
    });
    const msg = _t("dash.vtyle.regDone", { added: res.registeredCount, skipped: res.skippedExistingCount });
    out.textContent = msg;
    showToast(msg, "ok");
    document.getElementById("vtyle-urls-input").value = "";
    await reloadAll();
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("dl-check-all")?.addEventListener("change", (e) => {
  document.querySelectorAll(".dl-check").forEach((c) => (c.checked = e.target.checked));
});

document.getElementById("btn-dl-scan")?.addEventListener("click", async () => {
  const out = document.getElementById("dl-output");
  const dbsEl = document.getElementById("dl-dbs-info");
  const tbody = document.getElementById("dl-tbody");
  out.textContent = _t("dash.dl.scanning");
  try {
    const customPath = (document.getElementById("dl-custom-history")?.value || "").trim();
    const onlyKnownShops = document.getElementById("dl-only-shops")?.checked ?? true;
    const res = await api("/api/downloads/scan", {
      method: "POST",
      body: JSON.stringify({
        historyPaths: customPath ? [customPath] : [],
        onlyKnownShops,
        limit: 200,
      }),
    });
    dlScanItemsCache = res.items || [];
    dbsEl.textContent = _t("dash.dl.dbsInfo", { count: (res.scannedDbs || []).length }) + (res.errors?.length ? ` / ${res.errors.join("; ")}` : "");
    const doneMsg = _t("dash.dl.scanDone", { count: res.totalFound });
    out.textContent = doneMsg;
    showToast(doneMsg, "ok");

    if (!dlScanItemsCache.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="muted">${esc(_t("dash.dl.empty"))}</td></tr>`;
      return;
    }

    tbody.innerHTML = dlScanItemsCache
      .map((item, idx) => {
        const shopBadge =
          item.shopType === "booth"
            ? '<span class="badge pink">BOOTH</span>'
            : item.shopType === "vtyle"
              ? '<span class="badge blue">VTYLE</span>'
              : `<span class="badge">${esc(_t("dash.dl.otherShop"))}</span>`;
        const statusBadge = item.alreadyInKonoAsset
          ? `<span class="badge ok">${esc(_t("dash.booth.registered"))}</span>`
          : `<span class="badge warn">${esc(_t("dash.dl.unregistered"))}</span>`;
        const fileBadge = item.fileExists
          ? `<span class="badge ok">${esc(_t("dash.dl.fileExists"))}</span>`
          : `<span class="badge danger">${esc(_t("dash.dl.fileMissing"))}</span>`;
        return `
          <tr>
            <td><input type="checkbox" class="dl-check" value="${idx}" ${!item.alreadyInKonoAsset ? "checked" : ""} /></td>
            <td>${shopBadge} ${statusBadge} ${fileBadge}</td>
            <td>
              <strong>${esc(item.fileName)}</strong>
              <div class="muted">${esc(item.downloadDate || _t("dash.dl.dateUnknown"))}</div>
            </td>
            <td class="muted" style="word-break:break-all;">
              ${item.sourceUrl ? `<a href="${esc(item.sourceUrl)}" target="_blank">${esc(item.sourceUrl)}</a>` : esc(_t("dash.dl.noUrl"))}
            </td>
          </tr>
        `;
      })
      .join("");
  } catch (e) {
    const msg = _t("dash.dl.scanError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-dl-import")?.addEventListener("click", async () => {
  const out = document.getElementById("dl-output");
  const indices = Array.from(document.querySelectorAll(".dl-check:checked")).map((c) => Number(c.value));
  if (!indices.length) {
    const msg = _t("dash.dl.selectFirst");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  const entries = indices.map((i) => dlScanItemsCache[i]).filter(Boolean);
  out.textContent = _t("dash.dl.importing");
  try {
    const res = await api("/api/downloads/import", {
      method: "POST",
      body: JSON.stringify({
        entries,
        assetType: "AvatarWearable",
        archiveOriginal: document.getElementById("dl-archive-zip")?.checked ?? true,
        moveOriginal: document.getElementById("dl-move-zip")?.checked ?? false,
      }),
    });
    const msg = _t("dash.dl.importDone", {
      imported: res.importedCount,
      created: res.createdNewCount,
      archived: res.archivedFilesCount,
    });
    out.textContent = msg;
    showToast(msg, "ok");
    await reloadAll();
  } catch (e) {
    const msg = _t("dash.dl.importError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

document.getElementById("btn-orig-archive")?.addEventListener("click", async () => {
  const out = document.getElementById("orig-output");
  const assetId = document.getElementById("orig-asset-select")?.value;
  const srcPath = (document.getElementById("orig-file-path")?.value || "").trim();
  const move = document.getElementById("orig-move-flag")?.checked ?? false;
  if (!assetId || !srcPath) {
    const msg = _t("dash.orig.needArgs");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  out.textContent = move ? _t("dash.orig.moving") : _t("dash.orig.copying");
  try {
    const res = await api(`/api/assets/${encodeURIComponent(assetId)}/archive-original`, {
      method: "POST",
      body: JSON.stringify({ srcPath, move }),
    });
    const msg = move
      ? _t("dash.orig.doneMove", { path: res.destPath })
      : _t("dash.orig.doneCopy", { path: res.destPath });
    out.textContent = msg;
    showToast(msg, "ok");
    document.getElementById("orig-file-path").value = "";
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

// --- Phase 7: コーデ管理 / アップデートチェッカー / 容量・ポリゴン数 ---

let outfitsCache = [];
let outfitSelectedAssetIds = new Set();

function formatBytesHuman(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function refreshOutfitPickers() {
  const avSel = document.getElementById("outfit-avatar-select");
  if (avSel) {
    const prev = avSel.value;
    const avatars = allAssetsCache.filter((a) => a.assetType === "Avatar");
    avSel.innerHTML =
      `<option value="">${esc(_t("dash.outfits.selectAvatar"))}</option>` +
      avatars.map((a) => `<option value="${esc(a.id)}">${esc(a.description?.name || a.id)}</option>`).join("");
    if (prev) avSel.value = prev;
  }

  const uSel = document.getElementById("outfit-unity-project-select");
  if (uSel) {
    const prevU = uSel.value;
    if (!unityProjectsCache.length) {
      uSel.innerHTML = `<option value="">${esc(_t("dash.outfits.noUnityProj"))}</option>`;
    } else {
      uSel.innerHTML = unityProjectsCache
        .map((p) => `<option value="${esc(p.path)}" data-name="${esc(p.name)}">${esc(p.name || p.path)}</option>`)
        .join("");
      if (prevU) uSel.value = prevU;
    }
  }
  renderOutfitAssetPicker();
}

function renderOutfitAssetPicker() {
  const box = document.getElementById("outfit-asset-picker");
  const countEl = document.getElementById("outfit-selected-count");
  if (!box) return;
  const q = (document.getElementById("outfit-asset-filter")?.value || "").trim().toLowerCase();
  const candidates = allAssetsCache.filter((a) => {
    if (a.assetType === "Avatar") return false;
    if (!q) return true;
    const hay = `${a.description?.name || ""} ${a.category || ""} ${(a.description?.tags || []).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });

  if (countEl) countEl.textContent = _t("dash.outfits.selectedCount", { count: outfitSelectedAssetIds.size });

  if (!candidates.length) {
    box.innerHTML = `<div class="muted">${esc(_t("dash.assets.empty"))}</div>`;
    return;
  }
  box.innerHTML = candidates
    .map((a) => {
      const checked = outfitSelectedAssetIds.has(a.id) ? "checked" : "";
      return `
        <label class="inline" style="cursor:pointer;">
          <input type="checkbox" class="outfit-asset-cb" value="${esc(a.id)}" ${checked} />
          <span>${esc(a.description?.name || a.id)} <span class="muted">(${esc(a.category || a.assetType)})</span></span>
        </label>
      `;
    })
    .join("");

  box.querySelectorAll(".outfit-asset-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      if (cb.checked) outfitSelectedAssetIds.add(cb.value);
      else outfitSelectedAssetIds.delete(cb.value);
      if (countEl) countEl.textContent = _t("dash.outfits.selectedCount", { count: outfitSelectedAssetIds.size });
    });
  });
}

document.getElementById("outfit-asset-filter")?.addEventListener("input", renderOutfitAssetPicker);

function resetOutfitForm() {
  document.getElementById("outfit-edit-id").value = "";
  document.getElementById("outfit-name").value = "";
  document.getElementById("outfit-avatar-select").value = "";
  document.getElementById("outfit-notes").value = "";
  outfitSelectedAssetIds = new Set();
  renderOutfitAssetPicker();
}

document.getElementById("btn-outfit-reset")?.addEventListener("click", resetOutfitForm);

document.getElementById("btn-outfit-save")?.addEventListener("click", async () => {
  const out = document.getElementById("outfit-output");
  const name = (document.getElementById("outfit-name")?.value || "").trim();
  if (!name) {
    const msg = _t("dash.outfits.nameRequired");
    out.textContent = msg;
    showToast(msg, "warn");
    return;
  }
  try {
    await api("/api/outfits", {
      method: "POST",
      body: JSON.stringify({
        id: document.getElementById("outfit-edit-id").value.trim(),
        name,
        avatarId: document.getElementById("outfit-avatar-select").value,
        assetIds: Array.from(outfitSelectedAssetIds),
        notes: document.getElementById("outfit-notes").value.trim(),
      }),
    });
    const msg = _t("dash.outfits.saved", { name });
    out.textContent = msg;
    showToast(msg, "ok");
    resetOutfitForm();
    await loadOutfits();
    await loadHealth();
  } catch (e) {
    const msg = _t("dash.common.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

async function loadOutfits() {
  const tbody = document.getElementById("outfits-tbody");
  if (!tbody) return;
  try {
    const res = await api("/api/outfits");
    outfitsCache = res.items || [];
    if (!outfitsCache.length) {
      tbody.innerHTML = `<tr><td colspan="3" class="muted">${esc(_t("dash.outfits.empty"))}</td></tr>`;
      return;
    }
    const byId = new Map(allAssetsCache.map((a) => [a.id, a]));
    tbody.innerHTML = outfitsCache
      .map((o) => {
        const avName = byId.get(o.avatar_id)?.description?.name || (o.avatar_id ? o.avatar_id : _t("dash.lic.unset"));
        const cnt = (o.asset_ids || []).length;
        return `
          <tr>
            <td>
              <strong>${esc(o.name)}</strong>
              ${o.notes ? `<div class="muted">${esc(o.notes)}</div>` : ""}
            </td>
            <td>
              <span class="badge blue">${esc(_t("dash.outfits.avatarLabel", { name: avName }))}</span>
              <span class="badge ok">${esc(_t("dash.outfits.itemsCount", { count: cnt }))}</span>
            </td>
            <td>
              <div class="controls" style="margin:0;">
                <button class="secondary btn-outfit-credits" data-id="${esc(o.id)}">${esc(_t("dash.outfits.creditsBtn"))}</button>
                <button class="pink btn-outfit-unity" data-id="${esc(o.id)}">${esc(_t("dash.outfits.unityBtn"))}</button>
                <button class="secondary btn-outfit-edit" data-id="${esc(o.id)}">${esc(_t("dash.outfits.editBtn"))}</button>
                <button class="danger btn-outfit-del" data-id="${esc(o.id)}">${esc(_t("dash.backup.deleteBtn"))}</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll(".btn-outfit-credits").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const out = document.getElementById("outfit-output");
        try {
          const c = await api(`/api/outfits/${encodeURIComponent(btn.dataset.id)}/credits`);
          document.getElementById("outfit-credits-box").classList.remove("hidden");
          document.getElementById("outfit-credits-pre").textContent = c.markdown || "";
          document.getElementById("outfit-credits-warnings").innerHTML = (c.warnings || []).length
            ? c.warnings.map((w) => `<span class="badge warn">注意: ${esc(w)}</span>`).join(" ")
            : `<span class="badge ok">${esc(_t("dash.outfits.noLicWarn"))}</span>`;
          const msg = _t("dash.outfits.creditsDone", { name: c.outfitName, count: c.itemCount });
          out.textContent = msg;
          showToast(msg, "ok");
        } catch (e) {
          const msg = _t("err.generic", { error: e.message });
          out.textContent = msg;
          showToast(msg, "error");
        }
      });
    });

    tbody.querySelectorAll(".btn-outfit-unity").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const out = document.getElementById("outfit-output");
        const sel = document.getElementById("outfit-unity-project-select");
        const projPath = sel?.value || "";
        const projName = sel?.selectedOptions?.[0]?.dataset?.name || "";
        if (!projPath) {
          const msg = _t("dash.unity.selectProjectFirst");
          out.textContent = msg;
          showToast(msg, "warn");
          return;
        }
        out.textContent = _t("dash.unity.sending");
        try {
          const r = await api(`/api/outfits/${encodeURIComponent(btn.dataset.id)}/send-unity`, {
            method: "POST",
            body: JSON.stringify({ projectPath: projPath, projectName: projName }),
          });
          const msg = _t("dash.outfits.unityDone", { count: r.copiedFilesCount, dest: r.destWindowsDir || r.destDir });
          out.textContent = msg;
          showToast(msg, "ok");
          await loadUnityHistory();
        } catch (e) {
          const msg = _t("dash.unity.sendError", { error: e.message });
          out.textContent = msg;
          showToast(msg, "error");
        }
      });
    });

    tbody.querySelectorAll(".btn-outfit-edit").forEach((btn) => {
      btn.addEventListener("click", () => {
        const o = outfitsCache.find((x) => x.id === btn.dataset.id);
        if (!o) return;
        document.getElementById("outfit-edit-id").value = o.id;
        document.getElementById("outfit-name").value = o.name || "";
        document.getElementById("outfit-avatar-select").value = o.avatar_id || "";
        document.getElementById("outfit-notes").value = o.notes || "";
        outfitSelectedAssetIds = new Set(o.asset_ids || []);
        renderOutfitAssetPicker();
        document.getElementById("outfit-output").textContent = _t("dash.outfits.editing", { name: o.name });
      });
    });

    tbody.querySelectorAll(".btn-outfit-del").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const o = outfitsCache.find((x) => x.id === btn.dataset.id);
        if (!confirm(_t("dash.outfits.deleteConfirm", { name: o?.name || btn.dataset.id }))) return;
        await api(`/api/outfits/${encodeURIComponent(btn.dataset.id)}/delete`, { method: "POST" });
        await loadOutfits();
        await loadHealth();
      });
    });
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="3" class="muted">${esc(_t("dash.common.loadError", { error: e.message }))}</td></tr>`;
  }
}

document.getElementById("btn-outfit-copy-credits")?.addEventListener("click", async () => {
  const txt = document.getElementById("outfit-credits-pre")?.textContent || "";
  if (!txt) return;
  await navigator.clipboard.writeText(txt);
  const msg = _t("dash.outfits.creditsCopied");
  document.getElementById("outfit-output").textContent = msg;
  showToast(msg, "ok");
});

// --- BOOTH アップデートチェッカー ---

async function loadUpdates() {
  const tbody = document.getElementById("updates-tbody");
  if (!tbody) return;
  try {
    const res = await api("/api/updates");
    const items = res.items || [];
    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="muted">${esc(_t("dash.updates.empty"))}</td></tr>`;
      return;
    }
    tbody.innerHTML = items
      .map((u) => {
        const badge = u.has_update
          ? `<span class="badge danger">${esc(_t("dash.updates.hasUpdate"))}</span>`
          : `<span class="badge ok">${esc(_t("dash.updates.latest"))}</span>`;
        const url = `https://booth.pm/ja/items/${u.booth_item_id}`;
        return `
          <tr>
            <td>${badge}</td>
            <td>
              <strong>${esc(u.asset_name || u.last_title)}</strong>
              <div class="muted"><a href="${esc(url)}" target="_blank">BOOTH #${esc(u.booth_item_id)}</a></div>
            </td>
            <td>
              ${esc(u.update_reason || "")}
              ${u.last_price ? `<div class="muted">${esc(_t("dash.updates.price", { price: u.last_price }))}</div>` : ""}
            </td>
            <td class="muted">${esc((u.last_checked_at || "").slice(0, 19).replace("T", " "))}</td>
            <td>
              ${u.has_update ? `<button class="secondary btn-update-dismiss" data-bid="${esc(u.booth_item_id)}">${esc(_t("dash.updates.dismissBtn"))}</button>` : '<span class="muted">-</span>'}
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll(".btn-update-dismiss").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/updates/${encodeURIComponent(btn.dataset.bid)}/dismiss`, { method: "POST" });
        await loadUpdates();
        await loadHealth();
      });
    });
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">${esc(_t("dash.common.loadError", { error: e.message }))}</td></tr>`;
  }
}

document.getElementById("btn-updates-check")?.addEventListener("click", async () => {
  const out = document.getElementById("updates-output");
  out.textContent = _t("dash.updates.checking");
  try {
    const res = await api("/api/updates/check", { method: "POST", body: JSON.stringify({}) });
    const msg = _t("dash.updates.checkDone", {
      checked: res.checkedCount,
      found: res.updatesFoundCount,
      specs: res.specsExtractedCount,
    }) + (res.errors?.length ? ` / Error: ${res.errors.length}` : "");
    out.textContent = msg;
    showToast(msg, res.errors?.length ? "warn" : "ok");
    await Promise.all([loadUpdates(), loadAssets(), loadStorageAnalysis(), loadHealth()]);
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
});

// --- ストレージ容量の見える化 ＆ ポリゴン数・スペック ---

async function reloadAll() {
  await loadConfig();
  await Promise.all([
    loadHealth(),
    loadAssets(),
    loadAutoCatRules(),
    loadSharedBodies(),
    loadUnityProjects(),
    loadUnityHistory(),
    loadBoothCrawl(),
    loadQueue(),
    loadBackups(),
    loadUpdates(),
    loadStorageAnalysis(),
  ]);
  refreshOutfitPickers();
  await loadOutfits();
}

reloadAll();


/* === KonoAsset+Plus Accent Sync & Backup Manager (MV3 CSP-safe) === */
const _KAP_ACCENT_KEY = "konoassets_plus_accent_theme";

function applyDashboardAccent(mode, buttons = document.querySelectorAll("button")) {
  const effective = mode || localStorage.getItem(_KAP_ACCENT_KEY) || "skyblue";
  if (mode) {
    try {
      localStorage.setItem(_KAP_ACCENT_KEY, mode);
    } catch {}
  }
  let el = document.getElementById("kap-dash-accent-style");
  if (!el) {
    el = document.createElement("style");
    el.id = "kap-dash-accent-style";
    document.head.appendChild(el);
  }
  const css = effective === "pink"
    ? `:root { --accent: #e11d48 !important; --accent-hover: #be123c !important; --primary: #e11d48 !important; }`
    : `:root { --accent: #0ea5e9 !important; --accent-hover: #0284c7 !important; --primary: #0ea5e9 !important; }
       .tab-btn.active, .btn-primary, .btn-accent, .btn-pink, .btn-booth, button.active {
         background: #0ea5e9 !important; border-color: #0ea5e9 !important; color: #fff !important;
       }`;

  if (el.textContent !== css) el.textContent = css;
  buttons.forEach((btn) => {
    if (btn.dataset.kapOrigBg === undefined) {
      const bg = getComputedStyle(btn).backgroundColor;
      const m = bg.match(/\d+/g);
      if (m) {
        const [r, g, b] = m.map(Number);
        if (r > 180 && g < 110 && b > 60) {
          btn.dataset.kapOrigBg = bg;
        }
      }
    }
    if (btn.dataset.kapOrigBg) {
      if (effective === "skyblue") {
        btn.style.setProperty("background", "#0ea5e9", "important");
        btn.style.setProperty("border-color", "#0ea5e9", "important");
        btn.style.setProperty("color", "#ffffff", "important");
      } else {
        btn.style.removeProperty("background");
        btn.style.removeProperty("border-color");
        btn.style.removeProperty("color");
      }
    }
  });
}

function injectKapBackupButtons(buttons) {
  const createBtn = buttons.find(
    (b) => b.id === "btn-create-backup" || b.dataset.kapRole === "create-backup" || b.textContent.trim() === "スナップショット作成"
  );
  if (createBtn && !document.getElementById("kap-prune-backups-btn")) {
    createBtn.dataset.kapRole = "create-backup";
    const pruneBtn = document.createElement("button");
    pruneBtn.id = "kap-prune-backups-btn";
    pruneBtn.setAttribute("data-i18n", "dash.backup.pruneBtn");
    pruneBtn.textContent = _t("dash.backup.pruneBtn");
    pruneBtn.style.cssText =
      "margin-left:8px;padding:6px 12px;border-radius:8px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;font-size:12px;font-weight:600;cursor:pointer;";
    pruneBtn.onclick = async () => {
      if (!confirm(_t("dash.backup.pruneConfirm"))) return;
      try {
        const res = await api("/api/backups/prune", {
          method: "POST",
          body: JSON.stringify({ keep: 10 }),
        });
        if (!res.ok) throw new Error(res.error || "prune failed");
        showToast(_t("dash.backup.pruneDone", { deleted: (res.deleted || []).length, kept: res.kept ?? 0 }), "ok");
        await loadBackups();
        await loadHealth();
      } catch (e) {
        showToast(_t("dash.backup.pruneFailed", { error: e.message }), "error");
      }
    };
    createBtn.insertAdjacentElement("afterend", pruneBtn);
  }

  buttons.forEach((btn) => {
    if (btn.dataset.kapRole !== "restore-backup" && btn.textContent.trim() !== "この時点へ復元") return;
    btn.dataset.kapRole = "restore-backup";
    if (btn.parentElement && btn.parentElement.querySelector(".kap-del-backup-btn")) return;
    const tr = btn.closest("tr");
    const bid = tr && tr.cells && tr.cells[0] ? tr.cells[0].textContent.trim() : "";
    if (!bid) return;
    const delBtn = document.createElement("button");
    delBtn.className = "kap-del-backup-btn";
    delBtn.setAttribute("data-i18n", "dash.backup.deleteBtn");
    delBtn.textContent = _t("dash.backup.deleteBtn");
    delBtn.style.cssText =
      "margin-left:6px;padding:6px 10px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#475569;font-size:12px;cursor:pointer;";
    delBtn.onclick = async () => {
      if (!confirm(_t("dash.backup.deleteConfirm", { id: bid }))) return;
      try {
        const res = await api("/api/backups/delete", {
          method: "POST",
          body: JSON.stringify({ backup_id: bid }),
        });
        if (!res.ok) throw new Error(res.error || "delete failed");
        if (tr) tr.remove();
        showToast(_t("dash.backup.deleteBtn") + ": " + bid, "ok");
        await loadHealth();
      } catch (e) {
        showToast(_t("dash.backup.deleteFailed", { error: e.message }), "error");
      }
    };
    btn.insertAdjacentElement("afterend", delBtn);
  });
}

if (_i18n && typeof _i18n.onChange === "function") {
  _i18n.onChange(() => {
    renderAssetsTable();
    renderBoothCrawlTable();
    refreshOutfitPickers();
    loadHealth();
    loadOutfits();
    loadUpdates();
    loadUnityProjects();
    loadUnityHistory();
    loadQueue();
    loadBackups();
  });
}

(async () => {
  const langSel = document.getElementById("dash-lang-select");
  if (_i18n) {
    let initLang = new URLSearchParams(location.search).get("lang") || "";
    if (!initLang) {
      try {
        const cfg = await api("/api/config");
        if (cfg.ui_lang) initLang = cfg.ui_lang;
      } catch {}
    }
    if (!initLang && typeof chrome !== "undefined" && chrome?.storage?.local) {
      initLang = await new Promise((resolve) => {
        chrome.storage.local.get({ ui_lang: "" }, (st) => resolve(st.ui_lang || ""));
      });
    }
    const norm = await _i18n.setLang(initLang || localStorage.getItem("kap-lang") || navigator.language || "ja");
    localStorage.setItem("kap-lang", norm);
    if (langSel) {
      langSel.value = norm;
      let selection = 0;
      langSel.addEventListener("change", async (e) => {
        const id = ++selection;
        const next = await _i18n.setLang(e.target.value);
        if (id !== selection) return;
        langSel.value = next;
        localStorage.setItem("kap-lang", next);
        if (window.parent !== window && appOrigin) {
          window.parent.postMessage({ type: "kap-dashboard-language", lang: next }, appOrigin);
        }
        if (typeof chrome !== "undefined" && chrome?.storage?.local) {
          chrome.storage.local.set({ ui_lang: next });
        }
        try {
          await api("/api/config", {
            method: "POST",
            body: JSON.stringify({ ui_lang: next }),
          });
        } catch (err) {
          showToast(_t("dash.common.saveError", { error: err.message }), "error");
        }
      });
      if (window.parent === window) {
        window.addEventListener("focus", async () => {
          const before = langSel.value;
          try {
            const { ui_lang } = await api("/api/config");
            if (ui_lang && ui_lang !== before && langSel.value === before) {
              langSel.value = await _i18n.setLang(ui_lang);
            }
          } catch { /* Preserve the current language while offline. */ }
        });
      }
    }
  }
})();

(() => {
  let scheduled = null;
  const pending = new Set();
  const update = (buttons) => {
    applyDashboardAccent(undefined, buttons);
    injectKapBackupButtons(buttons);
  };
  const schedule = (records) => {
    for (const { target, addedNodes } of records) {
      const owner = target.closest?.("button");
      if (owner) pending.add(owner);
      for (const node of addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches("button")) pending.add(node);
        else node.querySelectorAll("button").forEach(btn => pending.add(btn));
      }
    }
    if (scheduled || !pending.size) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      const buttons = Array.from(pending).filter(btn => btn.isConnected);
      pending.clear();
      if (buttons.length) update(buttons);
    }, 220);
  };
  update(Array.from(document.querySelectorAll("button")));
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("storage", event => {
    if (event.key === _KAP_ACCENT_KEY || event.key === null) applyDashboardAccent();
  });
})();

document.getElementById("copy-token").onclick = async () => navigator.clipboard.writeText(await getApiToken());
