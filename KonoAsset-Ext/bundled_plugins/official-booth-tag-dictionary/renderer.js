(function (api) {
  if (!api || !api.id) return;

  const DICT_KEY = "booth_tag_dict_v1";
  const CACHE_KEY = "booth_tag_cache_v1";
  const MAX_CACHE_ITEMS = 60;

  const CATEGORIES = [
    "アバター",
    "衣装",
    "髪型",
    "シェーダー",
    "ギミック",
    "規約・権利",
    "その他",
  ];

  const VRCHAT_PRESETS = [
    {
      tag: "lilToon",
      category: "シェーダー",
      aliases: ["liltoon", "リルゥーン", "lilToon対応"],
      autoTags: [],
      note: "VRChat標準クラスの軽量・多機能シェーダー。改変時はバージョン統一推奨。",
    },
    {
      tag: "Modular Avatar",
      category: "ギミック",
      aliases: ["MA対応", "ModularAvatar", "モジュラーアバター"],
      autoTags: [],
      note: "非破壊で衣装・ギミックをアバターへ着せ替え・統合できるツール対応。",
    },
    {
      tag: "PhysBone",
      category: "ギミック",
      aliases: ["PB", "PB対応", "PhysBones", "フィズボーン"],
      autoTags: [],
      note: "揺れものコンポーネント。パフォーマンスランク確認時はTransform数に注意。",
    },
    {
      tag: "Quest対応",
      category: "その他",
      aliases: ["Android対応", "Quest互換", "Quest単体対応"],
      autoTags: [],
      note: "Standalone（Quest/Android）環境向けの軽量・シェーダー対応済み。",
    },
    {
      tag: "3D衣装",
      category: "衣装",
      aliases: ["対応衣装", "アバター衣装", "VRChat衣装"],
      autoTags: [],
      note: "アバター着せ替え用の衣装アセット。",
    },
    {
      tag: "改変用",
      category: "その他",
      aliases: ["アバター改変", "改変素材"],
      autoTags: [],
      note: "色変えテクスチャやパーツ差し替えなどの改変向け素材。",
    },
  ];

  // --- Pure data helpers ---

  function splitCsv(text) {
    const out = [];
    const seen = new Set();
    for (const part of String(text || "").split(/[,、\n]/)) {
      const s = part.trim();
      if (s && !seen.has(s.toLowerCase())) {
        seen.add(s.toLowerCase());
        out.push(s);
      }
    }
    return out;
  }

  function norm(s) {
    return String(s || "").trim().toLowerCase();
  }

  function getAssetName(a) {
    return String((a && a.description && a.description.name) || a.name || a.id || "(無題)");
  }

  function getAssetTags(a) {
    const tags = a && a.description && Array.isArray(a.description.tags) ? a.description.tags : [];
    return tags.map((t) => String(t || "").trim()).filter(Boolean);
  }

  function getBoothItemId(a) {
    const raw = a && a.description ? a.description.boothItemId : null;
    const n = Number(raw);
    if (Number.isInteger(n) && n > 0) return n;
    const shopUrl = String((a && a.extra && a.extra.booth_shop_url) || "");
    const m = shopUrl.match(/booth\.pm\/(?:[a-z]{2}\/)?items\/(\d{4,12})/i);
    return m ? Number(m[1]) : null;
  }

  function sanitizeEntries(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const tag = String(item.tag || "").trim();
      if (!tag) continue;
      const category = CATEGORIES.includes(item.category) ? item.category : "その他";
      const aliases = Array.isArray(item.aliases)
        ? item.aliases.map((x) => String(x || "").trim()).filter((x) => x && x !== tag)
        : splitCsv(item.aliases).filter((x) => x !== tag);
      const autoTags = Array.isArray(item.autoTags)
        ? item.autoTags.map((x) => String(x || "").trim()).filter((x) => x && norm(x) !== norm(tag))
        : splitCsv(item.autoTags).filter((x) => norm(x) !== norm(tag));
      out.push({
        id: String(item.id || `btd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
        tag,
        category,
        aliases,
        autoTags,
        note: String(item.note || "").trim(),
        updatedAt: String(item.updatedAt || ""),
      });
    }
    return out;
  }

  function sanitizeBoothCache(raw) {
    const out = Object.create(null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const key of Object.keys(raw)) {
      if (!/^\d{1,12}$/.test(key)) continue;
      const item = raw[key];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      out[key] = {
        title: typeof item.title === "string" ? item.title : "",
        creator: typeof item.creator === "string" ? item.creator : "",
        tags: Array.isArray(item.tags) ? item.tags.map((t) => String(t || "").trim()).filter(Boolean) : [],
        shopItemUrl: typeof item.shopItemUrl === "string" ? item.shopItemUrl : "",
        fetchedAt: typeof item.fetchedAt === "string" ? item.fetchedAt : "",
      };
    }
    return out;
  }

  function computeTagRulePlan(assets, entries, replaceAliases) {
    const plan = [];
    for (const asset of assets) {
      const currentTags = getAssetTags(asset);
      if (!currentTags.length) continue;
      const currentExact = new Set(currentTags);
      const currentByNorm = new Map();
      for (const t of currentTags) {
        const k = norm(t);
        if (!currentByNorm.has(k)) currentByNorm.set(k, []);
        currentByNorm.get(k).push(t);
      }

      const addSet = new Map();
      const removeSet = new Map();
      const reasons = [];

      for (const entry of entries) {
        const canonical = entry.tag;
        const canonicalLow = norm(canonical);
        let matched = currentExact.has(canonical);
        const hitAliases = [];

        // 大文字小文字のみ異なるケース（例: liltoon -> lilToon）
        for (const orig of currentByNorm.get(canonicalLow) || []) {
          if (orig !== canonical) {
            matched = true;
            hitAliases.push(orig);
          }
        }

        // 登録された別名（表記ゆれ）
        for (const alias of entry.aliases || []) {
          for (const orig of currentByNorm.get(norm(alias)) || []) {
            if (orig !== canonical && !hitAliases.includes(orig)) {
              matched = true;
              hitAliases.push(orig);
            }
          }
        }

        if (hitAliases.length > 0) {
          if (!currentExact.has(canonical)) addSet.set(canonical, canonical);
          if (replaceAliases) {
            for (const orig of hitAliases) {
              if (orig !== canonical) removeSet.set(orig, orig);
            }
          }
          reasons.push(`${hitAliases.join("/")} → ${canonical}`);
        }

        if (matched && Array.isArray(entry.autoTags) && entry.autoTags.length > 0) {
          for (const extra of entry.autoTags) {
            if (!currentByNorm.has(norm(extra)) && !addSet.has(extra)) {
              addSet.set(extra, extra);
              reasons.push(`${canonical} → +${extra}`);
            }
          }
        }
      }

      const addTags = Array.from(addSet.values());
      const removeTags = Array.from(removeSet.values());
      if (addTags.length > 0 || removeTags.length > 0) {
        plan.push({ assetId: asset.id, assetName: getAssetName(asset), addTags, removeTags, reasons });
      }
    }
    return plan;
  }

  function buildTagStats(assets) {
    const counts = new Map();
    for (const a of assets) {
      for (const t of getAssetTags(a)) {
        const k = norm(t);
        const prev = counts.get(k);
        if (prev) prev.count += 1;
        else counts.set(k, { tag: t, count: 1 });
      }
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  function buildKnownTagSet(entries) {
    const known = new Set();
    for (const e of entries) {
      known.add(norm(e.tag));
      for (const al of e.aliases || []) known.add(norm(al));
    }
    return known;
  }

  function matchingAssetsForEntry(assets, entry) {
    const keys = new Set([norm(entry.tag), ...(entry.aliases || []).map(norm)]);
    return assets.filter((a) => getAssetTags(a).some((t) => keys.has(norm(t))));
  }

  // --- Lightweight DOM helpers (no innerHTML sinks) ---

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, val] of Object.entries(props)) {
        if (val === undefined || val === null) continue;
        if (key === "className") node.className = val;
        else if (key === "text") node.textContent = val;
        else if (key === "dataset") {
          for (const [dk, dv] of Object.entries(val)) node.dataset[dk] = dv;
        } else if (key === "style") {
          for (const [sk, sv] of Object.entries(val)) node.style[sk] = sv;
        } else if (key.startsWith("on") && typeof val === "function") {
          node.addEventListener(key.slice(2).toLowerCase(), val);
        } else {
          node[key] = val;
        }
      }
    }
    for (const child of children) {
      if (child === undefined || child === null || child === false) continue;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return node;
  }

  function clearEl(node) {
    if (typeof node.replaceChildren === "function") node.replaceChildren();
    else while (node.firstChild) node.removeChild(node.firstChild);
  }

  function btn(text, className, onClick, extra) {
    return el("button", { type: "button", className, text, onClick, ...(extra || {}) });
  }

  function makeTagChip(label, isNew, isKnown, registerTag, ctx) {
    const chip = el("span", { className: "btd-tag-chip" + (isNew ? " new-tag" : "") }, label);
    if (!isKnown) {
      chip.appendChild(
        btn("＋辞書", "btd-chip-act", () => ctx.jumpToRegisterTag(registerTag), { title: "このタグを辞書へ登録" })
      );
    }
    return chip;
  }

  function makeField(labelText, control) {
    return el("div", { className: "btd-field" }, el("label", { className: "btd-label", text: labelText }), control);
  }

  function makeCategorySelect(selectedValue, includeAllOption, id) {
    const select = el("select", { className: "btd-select", id });
    if (includeAllOption) {
      select.appendChild(el("option", { value: "", text: "すべての分類" }));
    }
    for (const c of CATEGORIES) {
      select.appendChild(el("option", { value: c, text: c, selected: selectedValue === c }));
    }
    return select;
  }

  // --- Tab & section renderers ---

  function renderStats(statsEl, ctx) {
    const allTags = buildTagStats(ctx.assets);
    const known = buildKnownTagSet(ctx.entries);
    const unregistered = allTags.filter((x) => !known.has(norm(x.tag))).length;
    const boothLinked = ctx.assets.filter((a) => getBoothItemId(a) !== null).length;

    clearEl(statsEl);
    const items = [
      ["辞書登録タグ", String(ctx.entries.length)],
      ["ライブラリ総タグ", String(allTags.length)],
      ["未辞書タグ", String(unregistered)],
      ["BOOTH連携アセット", String(boothLinked)],
    ];
    for (const [label, num] of items) {
      statsEl.appendChild(
        el("div", { className: "btd-stat" },
          el("div", { className: "btd-stat-num", text: num }),
          el("div", { className: "btd-stat-lbl", text: label })
        )
      );
    }
  }

  function renderTabs(tabsEl, ctx) {
    clearEl(tabsEl);
    const defs = [
      ["dict", "タグ辞書"],
      ["booth", "BOOTHタグ連動"],
      ["apply", "ルール一括反映"],
    ];
    for (const [id, label] of defs) {
      tabsEl.appendChild(
        btn(label, "btd-tab" + (ctx.activeTab === id ? " active" : ""), () => {
          ctx.activeTab = id;
          ctx.renderAll();
        }, { dataset: { btdTab: id } })
      );
    }
    tabsEl.appendChild(
      btn("↻ ライブラリ再読込", "btd-btn sm", async () => {
        await ctx.reloadAssets();
        ctx.renderAll();
        api.toast("ライブラリ最新状態を読み込みました", "ok");
      }, { style: { marginLeft: "auto" } })
    );
  }

  function buildJsonToolBox(ctx) {
    const jArea = el("textarea", {
      className: "btd-textarea",
      style: { minHeight: "110px", fontFamily: "monospace" },
      value: JSON.stringify(ctx.entries, null, 2),
    });
    const importBtn = btn("JSONからマージ取込", "btd-btn primary sm", async () => {
      try {
        const incoming = sanitizeEntries(JSON.parse(jArea.value));
        if (!incoming.length) {
          api.toast("取り込み可能な辞書エントリがありません", "warn");
          return;
        }
        const byNorm = new Map(ctx.entries.map((e, i) => [norm(e.tag), i]));
        for (const inc of incoming) {
          const idx = byNorm.get(norm(inc.tag));
          if (idx !== undefined) ctx.entries[idx] = { ...ctx.entries[idx], ...inc, id: ctx.entries[idx].id };
          else { byNorm.set(norm(inc.tag), ctx.entries.length); ctx.entries.push(inc); }
        }
        await ctx.saveEntries();
        api.toast(`${incoming.length} 件の辞書エントリを反映しました`, "ok");
        ctx.renderAll();
      } catch (err) {
        api.toast(`JSONの解析に失敗しました: ${err}`, "error");
      }
    });
    return el("div", { className: "btd-item" },
      el("div", { className: "btd-muted", text: "現在の辞書をJSONでバックアップ・復元（マージ）できます。" }),
      jArea,
      el("div", { className: "btd-row" }, importBtn)
    );
  }

  function buildDictFormCard(ctx, editingEntry) {
    const presetBtn = btn("＋ VRChat定番プリセット追加", "btd-btn sm", async () => {
      const existing = new Set(ctx.entries.map((e) => norm(e.tag)));
      let added = 0;
      const now = new Date().toLocaleString();
      for (const p of VRCHAT_PRESETS) {
        if (existing.has(norm(p.tag))) continue;
        ctx.entries.push({
          id: `btd_preset_${Date.now()}_${added}`,
          tag: p.tag, category: p.category,
          aliases: [...p.aliases], autoTags: [...p.autoTags],
          note: p.note, updatedAt: now,
        });
        existing.add(norm(p.tag));
        added += 1;
      }
      if (added > 0) {
        await ctx.saveEntries();
        api.toast(`定番タグ辞書を ${added} 件追加しました`, "ok");
        ctx.renderAll();
      } else {
        api.toast("定番プリセットはすべて登録済みです", "info");
      }
    }, { id: "btd-load-presets" });

    const jsonToggleBtn = btn(ctx.showJsonTool ? "JSON入出力を閉じる" : "JSON入出力", "btd-btn sm", () => {
      ctx.showJsonTool = !ctx.showJsonTool;
      ctx.renderAll();
    });

    const initialTag = editingEntry ? editingEntry.tag : ctx.prefillTagValue;
    ctx.prefillTagValue = "";

    const tagInput = el("input", {
      className: "btd-input",
      id: "btd-input-tag",
      placeholder: "例: マヌカ / lilToon / 3D衣装",
      value: initialTag,
    });
    const catSel = makeCategorySelect(editingEntry ? editingEntry.category : "その他", false, "btd-input-cat");
    const aliasInput = el("input", {
      className: "btd-input",
      id: "btd-input-aliases",
      placeholder: "例: Manuka対応, マヌカ対応, Manuka",
      value: editingEntry ? (editingEntry.aliases || []).join(", ") : "",
    });
    const autoInput = el("input", {
      className: "btd-input",
      id: "btd-input-autotags",
      placeholder: "例: 対応衣装, 改変候補",
      value: editingEntry ? (editingEntry.autoTags || []).join(", ") : "",
    });
    const noteInput = el("textarea", {
      className: "btd-textarea",
      id: "btd-input-note",
      placeholder: "例: 素体互換やシェーダー数値、利用規約上の注意点など",
      value: editingEntry ? editingEntry.note : "",
    });

    const saveBtn = el("button", {
      type: "button",
      className: "btd-btn primary",
      id: "btd-save-entry",
      text: editingEntry ? "辞書を更新" : "辞書に保存",
      onClick: async () => {
        const tag = tagInput.value.trim();
        if (!tag) {
          api.toast("正規タグ名を入力してください", "warn");
          return;
        }
        const record = {
          id: editingEntry ? editingEntry.id : `btd_${Date.now()}`,
          tag,
          category: catSel.value || "その他",
          aliases: splitCsv(aliasInput.value).filter((x) => x !== tag),
          autoTags: splitCsv(autoInput.value).filter((x) => norm(x) !== norm(tag)),
          note: noteInput.value.trim(),
          updatedAt: new Date().toLocaleString(),
        };
        const sameIdx = ctx.entries.findIndex((e) =>
          editingEntry ? e.id === editingEntry.id : norm(e.tag) === norm(tag)
        );
        if (sameIdx >= 0) ctx.entries[sameIdx] = { ...ctx.entries[sameIdx], ...record };
        else ctx.entries.unshift(record);
        ctx.editingId = null;
        await ctx.saveEntries();
        api.toast(`辞書「${tag}」を保存しました`, "ok");
        ctx.renderAll();
      },
    });

    const actRow = el("div", { className: "btd-row" }, saveBtn);
    if (editingEntry) {
      actRow.appendChild(btn("編集キャンセル", "btd-btn", () => { ctx.editingId = null; ctx.renderAll(); }));
    }

    return el("div", { className: "btd-card" },
      el("div", { className: "btd-between" },
        el("strong", { text: editingEntry ? `辞書エントリを編集: ${editingEntry.tag}` : "BOOTHタグ辞書エントリの登録" }),
        el("div", { className: "btd-row" }, presetBtn, jsonToggleBtn)
      ),
      el("div", { className: "btd-grid-2" },
        makeField("正規タグ名（統一先の名前）*", tagInput),
        makeField("分類", catSel)
      ),
      el("div", { className: "btd-grid-2" },
        makeField("BOOTH別名・表記ゆれ（カンマ区切り）", aliasInput),
        makeField("連動して自動追加するタグ（任意・カンマ区切り）", autoInput)
      ),
      makeField("意味・改変メモ・注意事項", noteInput),
      actRow,
      ctx.showJsonTool ? buildJsonToolBox(ctx) : null
    );
  }

  function buildDictEntryCard(ctx, item) {
    const matched = matchingAssetsForEntry(ctx.assets, item);
    const card = el("div", { className: "btd-item" },
      el("div", { className: "btd-between" },
        el("div", { className: "btd-row" },
          el("strong", { text: item.tag }),
          el("span", { className: "btd-badge", text: item.category }),
          el("span", { className: "btd-badge accent", text: `一致アセット ${matched.length}件` })
        ),
        el("div", { className: "btd-row" },
          btn("編集", "btd-btn sm", () => { ctx.editingId = item.id; ctx.renderAll(); }),
          btn("削除", "btd-btn sm", async () => {
            ctx.entries = ctx.entries.filter((x) => x.id !== item.id);
            if (ctx.editingId === item.id) ctx.editingId = null;
            await ctx.saveEntries();
            api.toast(`辞書「${item.tag}」を削除しました`, "info");
            ctx.renderAll();
          })
        )
      )
    );

    if ((item.aliases || []).length > 0 || (item.autoTags || []).length > 0) {
      const chipRow = el("div", { className: "btd-chip-row" });
      for (const al of item.aliases || []) {
        chipRow.appendChild(el("span", { className: "btd-badge warn", text: `別名: ${al}` }));
      }
      for (const at of item.autoTags || []) {
        chipRow.appendChild(el("span", { className: "btd-badge add", text: `連動付与: +${at}` }));
      }
      card.appendChild(chipRow);
    }

    if (item.note) {
      card.appendChild(el("div", { style: { whiteSpace: "pre-wrap", fontSize: "13px" }, text: item.note }));
    }

    if (matched.length > 0) {
      const names = matched.slice(0, 4).map(getAssetName).join(" / ");
      const suffix = matched.length > 4 ? ` 他${matched.length - 4}件` : "";
      card.appendChild(el("div", { className: "btd-muted", text: `該当アセット: ${names}${suffix}` }));
    }
    return card;
  }

  function renderDictTab(bodyEl, ctx) {
    const editingEntry = ctx.editingId ? ctx.entries.find((e) => e.id === ctx.editingId) || null : null;
    bodyEl.appendChild(buildDictFormCard(ctx, editingEntry));

    const qInput = el("input", { className: "btd-input", placeholder: "タグ名・別名・メモで辞書を検索..." });
    const catFilter = makeCategorySelect("", true);
    const listEl = el("div", { className: "btd-wrap", id: "btd-dict-list" });
    bodyEl.append(el("div", { className: "btd-grid-2" }, qInput, catFilter), listEl);

    function drawDictList() {
      const q = norm(qInput.value);
      const cf = catFilter.value;
      clearEl(listEl);
      const filtered = ctx.entries.filter((e) => {
        if (cf && e.category !== cf) return false;
        if (!q) return true;
        return (
          norm(e.tag).includes(q) ||
          norm(e.note).includes(q) ||
          (e.aliases || []).some((a) => norm(a).includes(q)) ||
          (e.autoTags || []).some((a) => norm(a).includes(q))
        );
      });
      if (!filtered.length) {
        listEl.appendChild(
          el("div", {
            className: "btd-muted",
            text: ctx.entries.length
              ? "条件に一致する辞書エントリがありません。"
              : "まだ辞書エントリがありません。上のフォームまたは「VRChat定番プリセット追加」から登録できます。",
          })
        );
        return;
      }
      for (const item of filtered) listEl.appendChild(buildDictEntryCard(ctx, item));
    }

    qInput.addEventListener("input", drawDictList);
    catFilter.addEventListener("change", drawDictList);
    drawDictList();
  }

  function buildBoothAssetRow(ctx, known, asset, boothItemId) {
    const cached = ctx.boothCache[String(boothItemId)] || null;
    const currentSet = new Set(getAssetTags(asset).map(norm));

    const cb = el("input", {
      type: "checkbox",
      checked: ctx.selectedBoothIds.has(boothItemId),
      onChange: () => {
        if (cb.checked) ctx.selectedBoothIds.add(boothItemId);
        else ctx.selectedBoothIds.delete(boothItemId);
      },
    });
    const top = el("div", { className: "btd-between" },
      el("label", { className: "btd-check-row" }, cb, el("strong", { text: `${getAssetName(asset)} (#${boothItemId})` }))
    );

    if (cached) {
      const missingOnAsset = (cached.tags || []).filter((t) => !currentSet.has(norm(t)));
      if (missingOnAsset.length > 0) {
        const syncAssetBtn = el("button", {
          type: "button",
          className: "btd-btn primary sm",
          dataset: { syncBoothAsset: asset.id },
          text: `未登録BOOTHタグ ${missingOnAsset.length}件を取り込む`,
          onClick: async () => {
            syncAssetBtn.disabled = true;
            try {
              await api.assets.bulkUpdate({
                assetIds: [asset.id],
                addTags: missingOnAsset,
                dryRun: false,
                allowIfRunning: ctx.allowIfRunning,
              });
              await ctx.reloadAssets();
              api.toast(`「${getAssetName(asset)}」へ ${missingOnAsset.length} 件のBOOTHタグを追加しました`, "ok");
              ctx.renderAll();
            } catch (err) {
              api.toast(`タグ取り込み失敗: ${err}`, "error");
              syncAssetBtn.disabled = false;
            }
          },
        });
        top.appendChild(syncAssetBtn);
      } else {
        top.appendChild(el("span", { className: "btd-badge add", text: "同期済み" }));
      }
    }

    const rowCard = el("div", { className: "btd-item" }, top);
    if (cached) {
      const chipRow = el("div", { className: "btd-chip-row" });
      for (const t of cached.tags || []) {
        const isNew = !currentSet.has(norm(t));
        chipRow.appendChild(makeTagChip(isNew ? `NEW ${t}` : t, isNew, known.has(norm(t)), t, ctx));
      }
      rowCard.append(chipRow, el("div", { className: "btd-muted", text: `取得日時: ${cached.fetchedAt || "-"}` }));
    } else {
      rowCard.appendChild(
        el("div", { className: "btd-muted", text: "未取得（上の「選択したBOOTHタグを取得」で最新タグを取得できます）" })
      );
    }
    return rowCard;
  }

  function renderBoothTab(bodyEl, ctx) {
    const boothAssets = ctx.assets
      .map((a) => ({ asset: a, boothItemId: getBoothItemId(a) }))
      .filter((x) => x.boothItemId !== null);

    const selTopBtn = el("button", {
      type: "button",
      className: "btd-btn sm",
      text: "先頭20件を選択",
      disabled: boothAssets.length === 0,
      onClick: () => {
        ctx.selectedBoothIds = new Set(boothAssets.slice(0, 20).map((x) => x.boothItemId));
        ctx.renderAll();
      },
    });

    const fetchBtn = el("button", {
      type: "button",
      className: "btd-btn primary sm",
      id: "btd-fetch-booth-tags",
      text: "選択したBOOTHタグを取得",
      disabled: boothAssets.length === 0,
      onClick: async () => {
        const ids = Array.from(ctx.selectedBoothIds);
        const targetIds = ids.length ? ids.slice(0, 20) : boothAssets.slice(0, 20).map((x) => x.boothItemId);
        if (!targetIds.length) {
          api.toast("BOOTH ID を持つアセットがありません", "warn");
          return;
        }
        fetchBtn.disabled = true;
        fetchBtn.textContent = "BOOTHから取得中...";
        try {
          const CHUNK_SIZE = 5;
          let fetchedTotal = 0;
          let errorTotal = 0;
          const now = new Date().toLocaleString();
          for (let offset = 0; offset < targetIds.length; offset += CHUNK_SIZE) {
            const chunk = targetIds.slice(offset, offset + CHUNK_SIZE);
            fetchBtn.textContent = `BOOTHから取得中... (${Math.min(offset + chunk.length, targetIds.length)}/${targetIds.length})`;
            const res = await api.assets.fetchBoothTags(chunk);
            for (const item of res.items || []) {
              ctx.boothCache[String(item.boothItemId)] = {
                title: item.title || "",
                creator: item.creator || "",
                tags: Array.isArray(item.tags) ? item.tags : [],
                shopItemUrl: item.shopItemUrl || "",
                fetchedAt: now,
              };
            }
            fetchedTotal += Number(res.fetchedCount || 0);
            errorTotal += Number(res.errorCount || 0);
          }
          await ctx.saveBoothCache();
          const errMsg = errorTotal ? `（失敗 ${errorTotal} 件）` : "";
          api.toast(`BOOTHタグを ${fetchedTotal} 件取得しました${errMsg}`, "ok");
          ctx.renderAll();
        } catch (err) {
          api.toast(`BOOTHタグ取得に失敗: ${err}`, "error");
          ctx.renderAll();
        }
      },
    });

    const allowBox = el("input", {
      type: "checkbox",
      checked: ctx.allowIfRunning,
      onChange: () => { ctx.allowIfRunning = allowBox.checked; },
    });

    const known = buildKnownTagSet(ctx.entries);
    const syncCard = el("div", { className: "btd-card" },
      el("div", { className: "btd-between" },
        el("strong", { text: "BOOTH商品ページから最新タグを取得・連動" }),
        el("div", { className: "btd-row" }, selTopBtn, fetchBtn)
      ),
      el("label", { className: "btd-check-row" }, allowBox, "KonoAsset起動中でもタグ取り込みを許可する")
    );

    if (!boothAssets.length) {
      syncCard.appendChild(
        el("div", {
          className: "btd-muted",
          text: "BOOTH商品IDが紐づいたアセットがまだありません。BOOTH URL付きアセットを登録するとここから最新タグを取得できます。",
        })
      );
    } else {
      const listWrap = el("div", { className: "btd-scroll" });
      for (const { asset, boothItemId } of boothAssets) {
        listWrap.appendChild(buildBoothAssetRow(ctx, known, asset, boothItemId));
      }
      syncCard.appendChild(listWrap);
    }
    bodyEl.appendChild(syncCard);

    // Library tags overview
    const allTags = buildTagStats(ctx.assets);
    const libCard = el("div", { className: "btd-card" },
      el("strong", { text: "ライブラリ内タグ一覧（辞書未登録タグをワンクリック登録）" })
    );
    if (!allTags.length) {
      libCard.appendChild(el("div", { className: "btd-muted", text: "ライブラリにタグ付きアセットがありません。" }));
    } else {
      const chipRow = el("div", { className: "btd-chip-row" });
      for (const item of allTags.slice(0, 120)) {
        const isKnown = known.has(norm(item.tag));
        chipRow.appendChild(makeTagChip(`${item.tag} (${item.count})`, !isKnown, isKnown, item.tag, ctx));
      }
      libCard.appendChild(chipRow);
    }
    bodyEl.appendChild(libCard);
  }

  function buildPreviewResultCard(preview) {
    const prevCard = el("div", { className: "btd-card", id: "btd-preview-result" },
      el("strong", {
        text: preview.length
          ? `変更プレビュー（対象 ${preview.length} 件）`
          : "変更対象のアセットはありません（すでに統一済みです）。",
      })
    );
    for (const step of preview) {
      const chips = el("div", { className: "btd-chip-row" });
      for (const t of step.addTags) chips.appendChild(el("span", { className: "btd-badge add", text: `+ ${t}` }));
      for (const t of step.removeTags) chips.appendChild(el("span", { className: "btd-badge remove", text: `- ${t}` }));
      prevCard.appendChild(
        el("div", { className: "btd-item" },
          el("strong", { text: step.assetName }),
          chips,
          el("div", { className: "btd-muted", text: `適用ルール: ${step.reasons.join(" / ")}` })
        )
      );
    }
    return prevCard;
  }

  function renderApplyTab(bodyEl, ctx) {
    const cb1 = el("input", {
      type: "checkbox",
      checked: ctx.replaceAliases,
      onChange: () => {
        ctx.replaceAliases = cb1.checked;
        ctx.latestPreview = null;
        ctx.renderAll();
      },
    });
    const cb2 = el("input", {
      type: "checkbox",
      checked: ctx.allowIfRunning,
      onChange: () => { ctx.allowIfRunning = cb2.checked; },
    });

    const previewBtn = el("button", {
      type: "button",
      className: "btd-btn primary",
      id: "btd-preview-rules",
      text: "プレビュー（Dry-Run）を作成",
      onClick: async () => {
        await ctx.reloadAssets();
        const plan = computeTagRulePlan(ctx.assets, ctx.entries, ctx.replaceAliases);
        if (!plan.length) {
          ctx.latestPreview = [];
          api.toast("辞書ルールに該当する変更はありませんでした", "info");
          ctx.renderAll();
          return;
        }
        previewBtn.disabled = true;
        previewBtn.textContent = "プレビュー検証中...";
        try {
          const verified = [];
          for (const step of plan) {
            const dryRes = await api.assets.bulkUpdate({
              assetIds: [step.assetId],
              addTags: step.addTags,
              removeTags: step.removeTags,
              dryRun: true,
              allowIfRunning: ctx.allowIfRunning,
            });
            if ((dryRes.updatedCount || 0) > 0) {
              verified.push({ ...step, dryRunChanges: dryRes.changes || [] });
            }
          }
          ctx.latestPreview = verified;
          api.toast(`${verified.length} 件のアセットで変更プレビューを作成しました`, "ok");
          ctx.renderAll();
        } catch (err) {
          api.toast(`プレビュー検証に失敗: ${err}`, "error");
          ctx.renderAll();
        }
      },
    });

    const applyBtn = el("button", {
      type: "button",
      className: "btd-btn primary",
      id: "btd-apply-rules",
      text: "プレビュー内容を反映する",
      disabled: !Array.isArray(ctx.latestPreview) || ctx.latestPreview.length === 0,
      onClick: async () => {
        if (!Array.isArray(ctx.latestPreview) || !ctx.latestPreview.length) return;
        applyBtn.disabled = true;
        applyBtn.textContent = "反映中...";
        let updatedTotal = 0;
        try {
          // 同一の追加/削除タグセットを持つアセットをまとめてバッチ更新する
          const groups = new Map();
          for (const step of ctx.latestPreview) {
            const addTags = Array.isArray(step.addTags) ? step.addTags : [];
            const removeTags = Array.isArray(step.removeTags) ? step.removeTags : [];
            const key = JSON.stringify([addTags, removeTags]);
            if (!groups.has(key)) {
              groups.set(key, { assetIds: [], addTags, removeTags });
            }
            groups.get(key).assetIds.push(step.assetId);
          }
          for (const group of groups.values()) {
            const res = await api.assets.bulkUpdate({
              assetIds: group.assetIds,
              addTags: group.addTags,
              removeTags: group.removeTags,
              dryRun: false,
              allowIfRunning: ctx.allowIfRunning,
            });
            updatedTotal += Number(res.updatedCount || 0);
          }
          ctx.latestPreview = null;
          await ctx.reloadAssets();
          api.toast(`${updatedTotal} 件のアセットへ辞書ルールを反映しました`, "ok");
          ctx.renderAll();
        } catch (err) {
          api.toast(`一括反映に失敗: ${err}`, "error");
          ctx.renderAll();
        }
      },
    });

    bodyEl.appendChild(
      el("div", { className: "btd-card" },
        el("strong", { text: "辞書ルールでアセットのタグを一括正規化・連動付与" }),
        el("div", {
          className: "btd-muted",
          text: "辞書に登録した「BOOTH別名・表記ゆれ → 正規タグ名」および「連動自動追加タグ」を全アセットへ適用します。必ずプレビュー（Dry-Run）で差分を確認してから反映されます。",
        }),
        el("label", { className: "btd-check-row" }, cb1, "表記ゆれ別名を正規タグへ置換する（OFFにすると旧タグを残したまま正規タグを追加）"),
        el("label", { className: "btd-check-row" }, cb2, "KonoAsset起動中でも書き込みを許可する（allowIfRunning）"),
        el("div", { className: "btd-row" }, previewBtn, applyBtn)
      )
    );

    if (Array.isArray(ctx.latestPreview)) {
      bodyEl.appendChild(buildPreviewResultCard(ctx.latestPreview));
    }
  }

  // --- Panel entry ---

  api.ui.registerSettingsPanel({
    id: "booth-tag-dictionary-panel",
    title: "BOOTHタグ連動辞書",
    async render(container) {
      const statsEl = el("div", { className: "btd-stats" });
      const tabsEl = el("div", { className: "btd-tabs" });
      const bodyEl = el("div", { className: "btd-wrap" });

      const ctx = {
        entries: sanitizeEntries(await api.storage.get(DICT_KEY)),
        boothCache: sanitizeBoothCache(await api.storage.get(CACHE_KEY)),
        assets: [],
        activeTab: "dict",
        editingId: null,
        selectedBoothIds: new Set(),
        latestPreview: null,
        replaceAliases: true,
        allowIfRunning: true,
        showJsonTool: false,
        prefillTagValue: "",

        async reloadAssets() {
          try {
            this.assets = (await api.assets.list()) || [];
          } catch (err) {
            this.assets = [];
            api.toast(`アセット一覧の読み込みに失敗: ${err}`, "error");
          }
        },
        async saveEntries() {
          await api.storage.set(DICT_KEY, this.entries);
        },
        async saveBoothCache() {
          const keys = Object.keys(this.boothCache);
          if (keys.length > MAX_CACHE_ITEMS) {
            keys
              .sort((a, b) => String(this.boothCache[a]?.fetchedAt || "").localeCompare(String(this.boothCache[b]?.fetchedAt || "")))
              .slice(0, keys.length - MAX_CACHE_ITEMS)
              .forEach((k) => delete this.boothCache[k]);
          }
          await api.storage.set(CACHE_KEY, this.boothCache);
        },
        jumpToRegisterTag(tagName) {
          this.prefillTagValue = String(tagName || "").trim();
          this.editingId = null;
          this.activeTab = "dict";
          this.renderAll();
        },
        renderAll() {
          renderStats(statsEl, this);
          renderTabs(tabsEl, this);
          clearEl(bodyEl);
          if (this.activeTab === "dict") renderDictTab(bodyEl, this);
          else if (this.activeTab === "booth") renderBoothTab(bodyEl, this);
          else renderApplyTab(bodyEl, this);
        },
      };

      clearEl(container);
      container.appendChild(el("div", { className: "btd-wrap" }, statsEl, tabsEl, bodyEl));
      await ctx.reloadAssets();
      ctx.renderAll();
    },
  });
})(api);
