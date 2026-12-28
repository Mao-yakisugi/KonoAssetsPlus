let assetsViewMode = "list";
let assetsDisplayLimit = 40;
let expandedTagAssetIds = new Set();
let selectedAssetIds = new Set();
let activeModalAssetId = null;
let activeModalCompatItems = [];
let fileSearchCache = new Map();
let fileSearchPending = new Set();
let fileSearchErrors = new Map();

function getActiveFileSearchState(rawQuery) {
  const key = String(rawQuery || "").trim().toLowerCase();
  const sq = typeof KapSearchQuery !== "undefined" ? KapSearchQuery : globalThis.KapSearchQuery;
  if (!key || !sq || typeof sq.parseSearchQuery !== "function") {
    return { active: false, key: "", pending: false, error: "" };
  }
  const parsed = sq.parseSearchQuery(key);
  if (!parsed.fileQuery) {
    return { active: false, key: "", pending: false, error: "" };
  }
  if (fileSearchCache.has(key)) {
    return { active: true, key, pending: false, error: "" };
  }
  if (fileSearchErrors.has(key)) {
    return { active: true, key, pending: false, error: fileSearchErrors.get(key) || "Search failed" };
  }
  return { active: true, key, pending: true, error: "" };
}

function isCurrentFileSearchBlocked() {
  const q = document.getElementById("filter-query")?.value.trim().toLowerCase() || "";
  const st = getActiveFileSearchState(q);
  return st.active && (st.pending || Boolean(st.error));
}

function syncSelectionControls(blocked = isCurrentFileSearchBlocked()) {
  const checks = Array.from(document.querySelectorAll(".asset-check"));
  let checkedVisible = 0;
  for (const cb of checks) {
    const isSelected = selectedAssetIds.has(cb.value);
    cb.checked = isSelected;
    if (isSelected) checkedVisible += 1;
  }
  const checkAll = document.getElementById("check-all");
  if (checkAll) {
    checkAll.disabled = Boolean(blocked);
    if (!checks.length) {
      checkAll.checked = false;
      checkAll.indeterminate = selectedAssetIds.size > 0;
    } else if (checkedVisible === 0) {
      checkAll.checked = false;
      checkAll.indeterminate = selectedAssetIds.size > 0;
    } else if (checkedVisible === checks.length) {
      checkAll.checked = true;
      checkAll.indeterminate = false;
    } else {
      checkAll.checked = false;
      checkAll.indeterminate = true;
    }
  }
  for (const btnId of ["btn-bulk-dry", "btn-bulk-apply", "btn-lic-apply", "btn-toggle-bulk"]) {
    const btn = document.getElementById(btnId);
    if (btn) btn.disabled = Boolean(blocked);
  }
  updateBulkToggleLabel();
}

function createTagBadgeElement(tag) {
  if (tag.startsWith("genre:")) return createBadge(tag, "pink");
  if (tag.startsWith("素体:")) return createBadge(tag, "blue");
  if (tag.startsWith("元対応:")) return createBadge(tag, "purple");
  return domEl("span", { className: "tag-chip", text: tag });
}

function orderTagsForPreview(tags) {
  const primary = [];
  const internal = [];
  for (const tag of tags || []) {
    if (tag.startsWith("genre:") || tag.startsWith("元対応:") || tag.startsWith("素体:") || tag.startsWith("lic:")) {
      internal.push(tag);
    } else {
      primary.push(tag);
    }
  }
  return [...primary, ...internal];
}

function createCompactTagsElement(assetId, tags) {
  const ordered = orderTagsForPreview(tags);
  if (!ordered.length) return null;
  const isExpanded = expandedTagAssetIds.has(assetId);
  const limit = 4;
  const shown = isExpanded ? ordered : ordered.slice(0, limit);
  const remaining = ordered.length - shown.length;
  const moreLabel = _t("dash.tags.more", { count: remaining });
  const lessLabel = _t("dash.tags.less");
  const row = domEl("div", { className: "tag-row" }, ...shown.map(createTagBadgeElement));
  if (ordered.length > limit) {
    row.appendChild(
      domEl("button", {
        type: "button",
        className: "tag-more-btn",
        dataset: { toggleTags: assetId },
        text: isExpanded
          ? (lessLabel !== "dash.tags.less" ? lessLabel : "閉じる")
          : (moreLabel !== "dash.tags.more" ? moreLabel : `もっと見る (+${remaining})`),
      })
    );
  }
  return row;
}

function formatCompactAvatarsText(avatars) {
  const list = avatars || [];
  if (!list.length) return "";
  if (list.length <= 3) return _t("dash.assets.compat", { list: list.join(", ") });
  const head = list.slice(0, 3).join(", ");
  const rest = list.length - 3;
  const more = _t("dash.assets.compatMore", { list: head, rest });
  return more !== "dash.assets.compatMore" ? more : `対応: ${head} 他${rest}体`;
}

function updateViewToggleButtons() {
  const btnList = document.getElementById("btn-view-list");
  const btnTile = document.getElementById("btn-view-tile");
  if (btnList) btnList.classList.toggle("seg-active", assetsViewMode === "list");
  if (btnTile) btnTile.classList.toggle("seg-active", assetsViewMode === "tile");
  document.getElementById("assets-list-table")?.classList.toggle("hidden", assetsViewMode !== "list");
  document.getElementById("assets-tile-container")?.classList.toggle("hidden", assetsViewMode !== "tile");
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

function requestFileSearch(rawQuery, force = false) {
  const key = String(rawQuery || "").trim().toLowerCase();
  if (!key) return;
  if (!force && (fileSearchCache.has(key) || fileSearchPending.has(key) || fileSearchErrors.has(key))) return;
  if (force && fileSearchPending.has(key)) return;
  if (typeof api !== "function") return;
  if (force) {
    fileSearchCache.delete(key);
    fileSearchErrors.delete(key);
  }
  fileSearchPending.add(key);
  api(`/api/assets/search?q=${encodeURIComponent(rawQuery)}`)
    .then((res) => {
      if (!res || !Array.isArray(res.items)) {
        throw new Error("Invalid search response");
      }
      fileSearchCache.set(key, new Set(res.items.map((item) => item && item.id).filter(Boolean)));
      fileSearchErrors.delete(key);
      fileSearchPending.delete(key);
      const currentQ = document.getElementById("filter-query")?.value.trim().toLowerCase() || "";
      if (currentQ === key) {
        renderAssetsTable();
      }
    })
    .catch((err) => {
      fileSearchPending.delete(key);
      fileSearchErrors.set(key, String(err?.message || "Search failed"));
      const currentQ = document.getElementById("filter-query")?.value.trim().toLowerCase() || "";
      if (currentQ === key) {
        renderAssetsTable();
      }
    });
}

function matchesOrganizeQuery(asset, rawQuery) {
  const sq = typeof KapSearchQuery !== "undefined" ? KapSearchQuery : globalThis.KapSearchQuery;
  if (sq && typeof sq.parseSearchQuery === "function" && typeof sq.matchesAssetQuery === "function") {
    const parsed = sq.parseSearchQuery(rawQuery);
    if (parsed.fileQuery) {
      const key = String(rawQuery || "").trim().toLowerCase();
      const matchedIds = fileSearchCache.get(key) || null;
      return sq.matchesAssetQuery(asset, parsed, {
        enforceFileQuery: true,
        fileMatchedIds: matchedIds,
      });
    }
    return sq.matchesAssetQuery(asset, parsed);
  }
  const tokens = String(rawQuery || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const desc = asset.description || {};
  const hay = [desc.name, desc.creator, asset.category, ...(desc.tags || []), ...(asset.supportedAvatars || [])]
    .join(" ")
    .toLowerCase();
  return tokens.every((tok) => hay.includes(tok));
}

function renderAssetsTable() {
  const tbody = document.getElementById("assets-tbody");
  const tileContainer = document.getElementById("assets-tile-container");
  const mode = document.getElementById("filter-mode").value;
  const typeFilter = document.getElementById("filter-type").value;
  const compatAvatarId = document.getElementById("filter-avatar-compat")?.value || "";
  const includeManualFit = document.getElementById("filter-include-manual-fit")?.checked ?? true;
  const q = document.getElementById("filter-query").value.trim().toLowerCase();
  const fileState = getActiveFileSearchState(q);
  if (fileState.active && fileState.pending) {
    requestFileSearch(q);
  }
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
  const sortRefBlock = document.getElementById("sort-ref-block");
  if (sortRefBlock) {
    sortRefBlock.classList.toggle("hidden", sortMode !== "relevance");
  }

  updateViewToggleButtons();

  const loadMoreWrap = document.getElementById("assets-load-more-wrap");
  if (fileState.active && (fileState.pending || fileState.error)) {
    // ファイル検索の応答待ち・エラー中は既存選択を保持し、確定まで一括操作を無効化する
    if (loadMoreWrap) loadMoreWrap.classList.add("hidden");
    if (fileState.pending) {
      const rawSearching = _t("dash.assets.fileSearching");
      const searchingText = rawSearching !== "dash.assets.fileSearching" ? rawSearching : "ファイル検索中...";
      tbody.replaceChildren(createEmptyRow(6, searchingText));
      if (tileContainer) tileContainer.replaceChildren(domEl("div", { className: "muted", text: searchingText }));
    } else {
      const rawErr = _t("dash.assets.fileSearchError");
      const errText = rawErr !== "dash.assets.fileSearchError" ? rawErr : "ファイル検索の取得に失敗しました";
      const rawRetry = _t("dash.assets.fileSearchRetry");
      const retryText = rawRetry !== "dash.assets.fileSearchRetry" ? rawRetry : "再試行";
      const buildRetryBox = () => {
        const btn = domEl("button", { type: "button", className: "btn-secondary", text: retryText });
        btn.style.marginLeft = "10px";
        btn.addEventListener("click", () => {
          requestFileSearch(q, true);
          renderAssetsTable();
        });
        return domEl("div", { className: "muted", role: "alert" }, domEl("span", { text: errText }), btn);
      };
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 6;
      td.style.textAlign = "center";
      td.appendChild(buildRetryBox());
      tr.appendChild(td);
      tbody.replaceChildren(tr);
      if (tileContainer) tileContainer.replaceChildren(buildRetryBox());
    }
    syncSelectionControls(true);
    return;
  }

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
      if (!isDirectCompat && !(includeManualFit && isManualFit)) return false;
    }

    if (q && !matchesOrganizeQuery(a, q)) {
      return false;
    }
    return true;
  });

  const filtered = sortAssetsForDisplay(filteredUnsorted, sortMode, q, refAsset);

  // 現在の絞り込み結果に含まれない選択 ID は誤編集防止のため除外し、表示と対象を一致させる
  const filteredIdSet = new Set(filtered.map((a) => a.id));
  for (const id of Array.from(selectedAssetIds)) {
    if (!filteredIdSet.has(id)) selectedAssetIds.delete(id);
  }

  if (!filtered.length) {
    const emptyText = _t("dash.assets.empty");
    tbody.replaceChildren(createEmptyRow(6, emptyText));
    if (tileContainer) tileContainer.replaceChildren(domEl("div", { className: "muted", text: emptyText }));
    if (loadMoreWrap) loadMoreWrap.classList.add("hidden");
    syncSelectionControls(false);
    return;
  }

  const visible = filtered.slice(0, assetsDisplayLimit);

  // リスト表示（案A：左サイドバー型・サムネイル＋折りたたみタグ＋クリーン操作列）
  const listFrag = document.createDocumentFragment();
  for (const a of visible) {
    const desc = a.description || {};
    const extra = a.extra || {};
    const shopUrl = safeHttpUrl(extra.booth_shop_url) || (desc.boothItemId ? safeHttpUrl(`https://booth.pm/ja/items/${desc.boothItemId}`) : "");
    const boothLink = shopUrl
      ? domEl(
          "div",
          { className: "booth-link-row" },
          domEl("span", { className: "booth-icon-dot", text: "B" }),
          domEl("a", { href: shopUrl, target: "_blank", rel: "noopener noreferrer", text: shopUrl.replace(/^https?:\/\//, "") })
        )
      : null;
    const mfBadge = extra.manual_fit ? createBadge(_t("dash.assets.manualFit"), "purple", "margin-top:4px;") : null;
    const catNode = a.category
      ? domEl("strong", { style: "font-size:13px;color:var(--heading);", text: a.category })
      : domEl("span", { className: "muted", text: _t("dash.assets.catUnset") });
    const tagsNode = createCompactTagsElement(a.id, desc.tags || []);
    const avText = formatCompactAvatarsText(a.supportedAvatars || []);
    const avNode = avText ? domEl("div", { className: "muted", style: "margin-top:5px;", text: avText }) : null;
    const checkInput = domEl("input", { type: "checkbox", className: "asset-check", value: a.id });
    checkInput.checked = selectedAssetIds.has(a.id);
    const tr = domEl(
      "tr",
      { className: "asset-row", dataset: { rowId: a.id } },
      domEl("td", {}, checkInput),
      domEl(
        "td",
        {},
        domEl("div", { className: "type-label", text: formatAssetType(a.assetType) }),
        createThumbBoxElement(a, "", a.id),
        mfBadge
      ),
      domEl(
        "td",
        {},
        domEl("span", { className: "asset-title-link", dataset: { openInfo: a.id }, text: desc.name || _t("dash.assets.untitled") }),
        desc.creator ? domEl("div", { className: "muted", style: "margin-top:2px;", text: desc.creator }) : null,
        boothLink
      ),
      domEl("td", {}, domEl("div", {}, catNode), tagsNode, avNode),
      domEl("td", {}, createLicenseBadgesFragment(a.license)),
      domEl(
        "td",
        {},
        domEl(
          "div",
          { className: "row-actions" },
          domEl("button", { type: "button", className: "secondary", dataset: { sendUnity: a.id }, text: _t("dash.assets.sendUnityBtn") }),
          domEl("button", { type: "button", className: "icon-chevron", dataset: { openInfo: a.id }, attrs: { "aria-label": _t("dash.assets.infoBtn") }, text: "›" })
        )
      )
    );
    listFrag.appendChild(tr);
  }
  tbody.replaceChildren(listFrag);

  // タイル表示（本家 KonoAsset+Plus カードグリッド踏襲）
  if (tileContainer) {
    const tileFrag = document.createDocumentFragment();
    for (const a of visible) {
      const desc = a.description || {};
      const extra = a.extra || {};
      const pillRow = domEl(
        "div",
        {},
        domEl("span", { className: `type-pill type-${safeAssetTypeClass(a.assetType)}`, text: formatAssetType(a.assetType) }),
        extra.manual_fit ? " " : null,
        extra.manual_fit ? createBadge(_t("dash.assets.manualFit"), "purple") : null
      );
      tileFrag.appendChild(
        domEl(
          "div",
          { className: "tile-card", dataset: { openInfo: a.id } },
          createThumbBoxElement(a, "tile-thumb"),
          domEl(
            "div",
            { className: "tile-body" },
            pillRow,
            domEl("div", { className: "tile-name", text: desc.name || _t("dash.assets.untitled") }),
            domEl("div", { className: "muted", text: desc.creator || "" }),
            domEl("div", { className: "muted", text: a.category || _t("dash.assets.unclassified") })
          )
        )
      );
    }
    tileContainer.replaceChildren(tileFrag);
  }

  observeThumbnails(assetsViewMode === "list" ? tbody : tileContainer);

  if (loadMoreWrap) {
    const remaining = filtered.length - visible.length;
    if (remaining > 0) {
      const step = Math.min(20, remaining);
      const moreBtnLabel = _t("dash.assets.loadMore", { count: step });
      const allBtnLabel = _t("dash.assets.loadAll", { count: remaining });
      const moreBtn = domEl("button", {
        type: "button",
        className: "secondary",
        id: "btn-assets-load-more",
        text: moreBtnLabel !== "dash.assets.loadMore" ? moreBtnLabel : `さらに${step}件を表示`,
      });
      moreBtn.addEventListener("click", () => {
        assetsDisplayLimit += 20;
        renderAssetsTable();
      });
      const nodes = [moreBtn];
      if (remaining > step) {
        const allBtn = domEl("button", {
          type: "button",
          className: "ghost",
          id: "btn-assets-load-all",
          text: allBtnLabel !== "dash.assets.loadAll" ? allBtnLabel : `すべて表示 (残り${remaining}件)`,
        });
        allBtn.addEventListener("click", () => {
          assetsDisplayLimit = filtered.length;
          renderAssetsTable();
        });
        nodes.push(allBtn);
      }
      loadMoreWrap.replaceChildren(...nodes);
      loadMoreWrap.classList.remove("hidden");
    } else {
      loadMoreWrap.classList.add("hidden");
      loadMoreWrap.replaceChildren();
    }
  }

  document.querySelectorAll("[data-open-info]").forEach((el) => {
    el.addEventListener("click", () => openAssetInfoModal(el.dataset.openInfo));
  });

  tbody.querySelectorAll("[data-toggle-tags]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.toggleTags;
      if (expandedTagAssetIds.has(id)) expandedTagAssetIds.delete(id);
      else expandedTagAssetIds.add(id);
      renderAssetsTable();
    });
  });

  tbody.querySelectorAll("tr.asset-row").forEach((tr) => {
    tr.addEventListener("click", (e) => {
      if (e.target.closest("button, a, input, label, select, [data-toggle-tags], [data-send-unity], [data-open-info]")) return;
      const id = tr.dataset.rowId;
      if (id) openAssetInfoModal(id);
    });
  });

  tbody.querySelectorAll(".asset-check").forEach((cb) => {
    cb.addEventListener("change", () => {
      if (cb.checked) selectedAssetIds.add(cb.value);
      else selectedAssetIds.delete(cb.value);
      syncSelectionControls();
    });
  });

  tbody.querySelectorAll("[data-send-unity]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const sel = document.getElementById("unity-asset-select");
      sel.value = btn.dataset.sendUnity;
      switchTab("unity");
      await loadUnityAssetFiles(btn.dataset.sendUnity);
    });
  });
  syncSelectionControls();
}

function populateAvatarSelects() {
  const avatars = allAssetsCache.filter((a) => a.assetType === "Avatar");
  const compatSel = document.getElementById("filter-avatar-compat");
  if (compatSel) {
    const prevCompat = compatSel.value;
    compatSel.replaceChildren(
      domEl("option", { value: "", text: _t("dash.filter.compatAll") }),
      ...avatars.map((a) => domEl("option", { value: a.id, text: _t("dash.assets.compatPrefix", { name: a.description?.name || a.id }) }))
    );
    const desiredCompat = pendingUrlCompat || prevCompat;
    if (desiredCompat && avatars.some((a) => a.id === desiredCompat)) {
      compatSel.value = desiredCompat;
    }
    pendingUrlCompat = null;
  }
  const sortRefSel = document.getElementById("sort-ref-avatar");
  if (sortRefSel) {
    const prevRef = sortRefSel.value;
    sortRefSel.replaceChildren(
      domEl("option", { value: "", text: _t("dash.sort.refAvatarAll") }),
      ...avatars.map((a) => domEl("option", { value: a.id, text: _t("dash.sort.refAvatarPrefix", { name: a.description?.name || a.id }) }))
    );
    const desiredRef = pendingUrlRef || prevRef;
    if (desiredRef && avatars.some((a) => a.id === desiredRef)) {
      sortRefSel.value = desiredRef;
    }
    pendingUrlRef = null;
  }
}

async function loadAssets() {
  const data = await api("/api/assets");
  allAssetsCache = data.items || [];
  fileSearchCache.clear();
  fileSearchPending.clear();
  fileSearchErrors.clear();

  // アバター互換性フィルタ & 関連順基準アバターの選択肢を更新
  populateAvatarSelects();

  renderAssetsTable();

  const sel = document.getElementById("unity-asset-select");
  const prev = sel.value;
  const buildAssetOptions = () =>
    allAssetsCache.map((a) => domEl("option", { value: a.id, text: `${a.description?.name || a.id} (${formatAssetType(a.assetType)})` }));
  sel.replaceChildren(...buildAssetOptions());
  if (prev && allAssetsCache.some((a) => a.id === prev)) {
    sel.value = prev;
  }
  const origSel = document.getElementById("orig-asset-select");
  if (origSel) {
    origSel.replaceChildren(...buildAssetOptions());
  }
  if (sel.value) {
    await loadUnityAssetFiles(sel.value);
  }
}

async function runBulkUpdate(dryRun) {
  if (isCurrentFileSearchBlocked()) return;
  const out = document.getElementById("organize-output");
  const ids = Array.from(selectedAssetIds);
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
      out.replaceChildren(
        document.createTextNode(_t("dash.bulk.dryRunResult", { count: res.updatedCount })),
        domEl("pre", { text: JSON.stringify(res.changes, null, 2) })
      );
    } else {
      const msg = _t("dash.bulk.done", { count: res.updatedCount, backup: res.backup?.id || _t("dash.assets.none") });
      out.textContent = msg;
      showToast(msg, "ok");
      selectedAssetIds.clear();
      await reloadAll();
    }
  } catch (e) {
    const msg = _t("err.generic", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

async function runBulkLicense() {
  if (isCurrentFileSearchBlocked()) return;
  const out = document.getElementById("organize-output");
  const ids = Array.from(selectedAssetIds);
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
    selectedAssetIds.clear();
    await reloadAll();
  } catch (e) {
    const msg = _t("dash.lic.saveError", { error: e.message });
    out.textContent = msg;
    showToast(msg, "error");
  }
}

// イベントリスナー
function resetFilterRender() {
  assetsDisplayLimit = 40;
  syncUrlState();
  renderAssetsTable();
}
document.getElementById("filter-mode").addEventListener("change", resetFilterRender);
document.getElementById("filter-type").addEventListener("change", (e) => {
  const val = e.target.value;
  document.querySelectorAll('input[name="sidebar-type"]').forEach((r) => {
    r.checked = r.value === val;
  });
  resetFilterRender();
});
document.querySelectorAll('input[name="sidebar-type"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    if (!radio.checked) return;
    const sel = document.getElementById("filter-type");
    if (sel) sel.value = radio.value;
    resetFilterRender();
  });
});
document.getElementById("filter-query").addEventListener("input", () => {
  const nextQ = document.getElementById("filter-query").value.trim().toLowerCase();
  if (nextQ && fileSearchErrors.has(nextQ)) {
    fileSearchErrors.delete(nextQ);
  }
  resetFilterRender();
});
document.getElementById("sort-mode")?.addEventListener("change", resetFilterRender);
document.getElementById("sort-ref-avatar")?.addEventListener("change", resetFilterRender);

document.getElementById("check-all").addEventListener("change", (e) => {
  const checked = e.target.checked;
  if (!checked) {
    // 全選択解除時は表示外の選択も含めて選択集合全体を完全に空にし、意図しない一括変更を防ぐ
    selectedAssetIds.clear();
    document.querySelectorAll(".asset-check").forEach((c) => {
      c.checked = false;
    });
  } else {
    document.querySelectorAll(".asset-check").forEach((c) => {
      c.checked = true;
      selectedAssetIds.add(c.value);
    });
  }
  syncSelectionControls();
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
