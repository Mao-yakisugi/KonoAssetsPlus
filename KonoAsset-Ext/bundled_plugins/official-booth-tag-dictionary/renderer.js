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
    if (m) return Number(m[1]);
    return null;
  }

  function sanitizeEntries(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const tag = String(item.tag || "").trim();
      if (!tag) continue;
      const cat = CATEGORIES.includes(item.category) ? item.category : "その他";
      const aliases = Array.isArray(item.aliases)
        ? item.aliases.map((x) => String(x || "").trim()).filter((x) => x && x !== tag)
        : splitCsv(item.aliases).filter((x) => x !== tag);
      const autoTags = Array.isArray(item.autoTags)
        ? item.autoTags.map((x) => String(x || "").trim()).filter((x) => x && norm(x) !== norm(tag))
        : splitCsv(item.autoTags).filter((x) => norm(x) !== norm(tag));
      out.push({
        id: String(item.id || `btd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
        tag,
        category: cat,
        aliases,
        autoTags,
        note: String(item.note || "").trim(),
        updatedAt: String(item.updatedAt || ""),
      });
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
          const aliasLow = norm(alias);
          for (const orig of currentByNorm.get(aliasLow) || []) {
            if (orig !== canonical && !hitAliases.includes(orig)) {
              matched = true;
              hitAliases.push(orig);
            }
          }
        }

        if (hitAliases.length > 0) {
          if (!currentExact.has(canonical)) {
            addSet.set(canonical, canonical);
          }
          if (replaceAliases) {
            for (const orig of hitAliases) {
              if (orig !== canonical) {
                removeSet.set(orig, orig);
              }
            }
          }
          reasons.push(`${hitAliases.join("/")} → ${canonical}`);
        }

        if (matched && Array.isArray(entry.autoTags) && entry.autoTags.length > 0) {
          for (const extra of entry.autoTags) {
            const extraLow = norm(extra);
            if (!currentByNorm.has(extraLow) && !addSet.has(extra)) {
              addSet.set(extra, extra);
              reasons.push(`${canonical} → +${extra}`);
            }
          }
        }
      }

      const addTags = Array.from(addSet.values());
      const removeTags = Array.from(removeSet.values());
      if (addTags.length > 0 || removeTags.length > 0) {
        plan.push({
          assetId: asset.id,
          assetName: getAssetName(asset),
          addTags,
          removeTags,
          reasons,
        });
      }
    }
    return plan;
  }

  api.ui.registerSettingsPanel({
    id: "booth-tag-dictionary-panel",
    title: "BOOTHタグ連動辞書",
    async render(container) {
      let entries = sanitizeEntries(await api.storage.get(DICT_KEY));
      let boothCache = (await api.storage.get(CACHE_KEY)) || {};
      if (!boothCache || typeof boothCache !== "object" || Array.isArray(boothCache)) {
        boothCache = {};
      }
      let assets = [];
      let activeTab = "dict";
      let editingId = null;
      let selectedBoothIds = new Set();
      let latestPreview = null;
      let replaceAliases = true;
      let allowIfRunning = true;
      let showJsonTool = false;

      async function reloadAssets() {
        try {
          assets = (await api.assets.list()) || [];
        } catch (err) {
          assets = [];
          api.toast(`アセット一覧の読み込みに失敗: ${err}`, "error");
        }
      }

      async function saveEntries() {
        await api.storage.set(DICT_KEY, entries);
      }

      async function saveBoothCache() {
        const keys = Object.keys(boothCache);
        if (keys.length > MAX_CACHE_ITEMS) {
          keys
            .sort((a, b) => String(boothCache[a]?.fetchedAt || "").localeCompare(String(boothCache[b]?.fetchedAt || "")))
            .slice(0, keys.length - MAX_CACHE_ITEMS)
            .forEach((k) => delete boothCache[k]);
        }
        await api.storage.set(CACHE_KEY, boothCache);
      }

      function buildTagStats() {
        const counts = new Map();
        for (const a of assets) {
          for (const t of getAssetTags(a)) {
            const k = norm(t);
            const prev = counts.get(k);
            if (prev) {
              prev.count += 1;
            } else {
              counts.set(k, { tag: t, count: 1 });
            }
          }
        }
        return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
      }

      function buildKnownTagSet() {
        const known = new Set();
        for (const e of entries) {
          known.add(norm(e.tag));
          for (const al of e.aliases || []) known.add(norm(al));
        }
        return known;
      }

      function matchingAssetsForEntry(entry) {
        const keys = new Set([norm(entry.tag), ...(entry.aliases || []).map(norm)]);
        return assets.filter((a) => getAssetTags(a).some((t) => keys.has(norm(t))));
      }

      const root = document.createElement("div");
      root.className = "btd-wrap";

      const statsEl = document.createElement("div");
      statsEl.className = "btd-stats";

      const tabsEl = document.createElement("div");
      tabsEl.className = "btd-tabs";

      const bodyEl = document.createElement("div");
      bodyEl.className = "btd-wrap";

      root.append(statsEl, tabsEl, bodyEl);
      container.innerHTML = "";
      container.appendChild(root);

      let prefillTagValue = "";

      function jumpToRegisterTag(tagName) {
        prefillTagValue = String(tagName || "").trim();
        editingId = null;
        activeTab = "dict";
        renderAll();
      }

      function renderStats() {
        const allTags = buildTagStats();
        const known = buildKnownTagSet();
        const unregistered = allTags.filter((x) => !known.has(norm(x.tag))).length;
        const boothLinked = assets.filter((a) => getBoothItemId(a) !== null).length;

        statsEl.innerHTML = "";
        const items = [
          ["辞書登録タグ", String(entries.length)],
          ["ライブラリ総タグ", String(allTags.length)],
          ["未辞書タグ", String(unregistered)],
          ["BOOTH連携アセット", String(boothLinked)],
        ];
        for (const [label, num] of items) {
          const box = document.createElement("div");
          box.className = "btd-stat";
          const nEl = document.createElement("div");
          nEl.className = "btd-stat-num";
          nEl.textContent = num;
          const lEl = document.createElement("div");
          lEl.className = "btd-stat-lbl";
          lEl.textContent = label;
          box.append(nEl, lEl);
          statsEl.appendChild(box);
        }
      }

      function renderTabs() {
        tabsEl.innerHTML = "";
        const defs = [
          ["dict", "タグ辞書"],
          ["booth", "BOOTHタグ連動"],
          ["apply", "ルール一括反映"],
        ];
        for (const [id, label] of defs) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btd-tab" + (activeTab === id ? " active" : "");
          btn.dataset.btdTab = id;
          btn.textContent = label;
          btn.addEventListener("click", () => {
            activeTab = id;
            renderAll();
          });
          tabsEl.appendChild(btn);
        }
        const refreshBtn = document.createElement("button");
        refreshBtn.type = "button";
        refreshBtn.className = "btd-btn sm";
        refreshBtn.style.marginLeft = "auto";
        refreshBtn.textContent = "↻ ライブラリ再読込";
        refreshBtn.addEventListener("click", async () => {
          await reloadAssets();
          renderAll();
          api.toast("ライブラリ最新状態を読み込みました", "ok");
        });
        tabsEl.appendChild(refreshBtn);
      }

      function renderDictTab() {
        const editingEntry = editingId ? entries.find((e) => e.id === editingId) || null : null;

        // Form card
        const formCard = document.createElement("div");
        formCard.className = "btd-card";

        const formHead = document.createElement("div");
        formHead.className = "btd-between";
        const formTitle = document.createElement("strong");
        formTitle.textContent = editingEntry ? `辞書エントリを編集: ${editingEntry.tag}` : "BOOTHタグ辞書エントリの登録";

        const headBtns = document.createElement("div");
        headBtns.className = "btd-row";
        const presetBtn = document.createElement("button");
        presetBtn.type = "button";
        presetBtn.className = "btd-btn sm";
        presetBtn.id = "btd-load-presets";
        presetBtn.textContent = "＋ VRChat定番プリセット追加";
        presetBtn.addEventListener("click", async () => {
          const existing = new Set(entries.map((e) => norm(e.tag)));
          let added = 0;
          const now = new Date().toLocaleString();
          for (const p of VRCHAT_PRESETS) {
            if (!existing.has(norm(p.tag))) {
              entries.push({
                id: `btd_preset_${Date.now()}_${added}`,
                tag: p.tag,
                category: p.category,
                aliases: [...p.aliases],
                autoTags: [...p.autoTags],
                note: p.note,
                updatedAt: now,
              });
              existing.add(norm(p.tag));
              added += 1;
            }
          }
          if (added > 0) {
            await saveEntries();
            api.toast(`定番タグ辞書を ${added} 件追加しました`, "ok");
            renderAll();
          } else {
            api.toast("定番プリセットはすべて登録済みです", "info");
          }
        });

        const jsonToggleBtn = document.createElement("button");
        jsonToggleBtn.type = "button";
        jsonToggleBtn.className = "btd-btn sm";
        jsonToggleBtn.textContent = showJsonTool ? "JSON入出力を閉じる" : "JSON入出力";
        jsonToggleBtn.addEventListener("click", () => {
          showJsonTool = !showJsonTool;
          renderAll();
        });
        headBtns.append(presetBtn, jsonToggleBtn);
        formHead.append(formTitle, headBtns);
        formCard.appendChild(formHead);

        const row1 = document.createElement("div");
        row1.className = "btd-grid-2";

        const tagField = document.createElement("div");
        tagField.className = "btd-field";
        const tagLbl = document.createElement("label");
        tagLbl.className = "btd-label";
        tagLbl.textContent = "正規タグ名（統一先の名前）*";
        const tagInput = document.createElement("input");
        tagInput.className = "btd-input";
        tagInput.id = "btd-input-tag";
        tagInput.placeholder = "例: マヌカ / lilToon / 3D衣装";
        tagInput.value = editingEntry ? editingEntry.tag : prefillTagValue;
        prefillTagValue = "";
        tagField.append(tagLbl, tagInput);

        const catField = document.createElement("div");
        catField.className = "btd-field";
        const catLbl = document.createElement("label");
        catLbl.className = "btd-label";
        catLbl.textContent = "分類";
        const catSel = document.createElement("select");
        catSel.className = "btd-select";
        catSel.id = "btd-input-cat";
        for (const c of CATEGORIES) {
          const opt = document.createElement("option");
          opt.value = c;
          opt.textContent = c;
          if ((editingEntry ? editingEntry.category : "その他") === c) opt.selected = true;
          catSel.appendChild(opt);
        }
        catField.append(catLbl, catSel);
        row1.append(tagField, catField);
        formCard.appendChild(row1);

        const row2 = document.createElement("div");
        row2.className = "btd-grid-2";

        const aliasField = document.createElement("div");
        aliasField.className = "btd-field";
        const aliasLbl = document.createElement("label");
        aliasLbl.className = "btd-label";
        aliasLbl.textContent = "BOOTH別名・表記ゆれ（カンマ区切り）";
        const aliasInput = document.createElement("input");
        aliasInput.className = "btd-input";
        aliasInput.id = "btd-input-aliases";
        aliasInput.placeholder = "例: Manuka対応, マヌカ対応, Manuka";
        aliasInput.value = editingEntry ? (editingEntry.aliases || []).join(", ") : "";
        aliasField.append(aliasLbl, aliasInput);

        const autoField = document.createElement("div");
        autoField.className = "btd-field";
        const autoLbl = document.createElement("label");
        autoLbl.className = "btd-label";
        autoLbl.textContent = "連動して自動追加するタグ（任意・カンマ区切り）";
        const autoInput = document.createElement("input");
        autoInput.className = "btd-input";
        autoInput.id = "btd-input-autotags";
        autoInput.placeholder = "例: 対応衣装, 改変候補";
        autoInput.value = editingEntry ? (editingEntry.autoTags || []).join(", ") : "";
        autoField.append(autoLbl, autoInput);
        row2.append(aliasField, autoField);
        formCard.appendChild(row2);

        const noteField = document.createElement("div");
        noteField.className = "btd-field";
        const noteLbl = document.createElement("label");
        noteLbl.className = "btd-label";
        noteLbl.textContent = "意味・改変メモ・注意事項";
        const noteInput = document.createElement("textarea");
        noteInput.className = "btd-textarea";
        noteInput.id = "btd-input-note";
        noteInput.placeholder = "例: 素体互換やシェーダー数値、利用規約上の注意点など";
        noteInput.value = editingEntry ? editingEntry.note : "";
        noteField.append(noteLbl, noteInput);
        formCard.appendChild(noteField);

        const actRow = document.createElement("div");
        actRow.className = "btd-row";
        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "btd-btn primary";
        saveBtn.id = "btd-save-entry";
        saveBtn.textContent = editingEntry ? "辞書を更新" : "辞書に保存";
        saveBtn.addEventListener("click", async () => {
          const tag = tagInput.value.trim();
          if (!tag) {
            api.toast("正規タグ名を入力してください", "warn");
            return;
          }
          const aliases = splitCsv(aliasInput.value).filter((x) => x !== tag);
          const autoTags = splitCsv(autoInput.value).filter((x) => norm(x) !== norm(tag));
          const now = new Date().toLocaleString();
          const record = {
            id: editingEntry ? editingEntry.id : `btd_${Date.now()}`,
            tag,
            category: catSel.value || "その他",
            aliases,
            autoTags,
            note: noteInput.value.trim(),
            updatedAt: now,
          };
          const sameIdx = entries.findIndex((e) =>
            editingEntry ? e.id === editingEntry.id : norm(e.tag) === norm(tag)
          );
          if (sameIdx >= 0) {
            entries[sameIdx] = { ...entries[sameIdx], ...record };
          } else {
            entries.unshift(record);
          }
          editingId = null;
          await saveEntries();
          api.toast(`辞書「${tag}」を保存しました`, "ok");
          renderAll();
        });
        actRow.appendChild(saveBtn);

        if (editingEntry) {
          const cancelBtn = document.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.className = "btd-btn";
          cancelBtn.textContent = "編集キャンセル";
          cancelBtn.addEventListener("click", () => {
            editingId = null;
            renderAll();
          });
          actRow.appendChild(cancelBtn);
        }
        formCard.appendChild(actRow);

        if (showJsonTool) {
          const jsonBox = document.createElement("div");
          jsonBox.className = "btd-item";
          const jLabel = document.createElement("div");
          jLabel.className = "btd-muted";
          jLabel.textContent = "現在の辞書をJSONでバックアップ・復元（マージ）できます。";
          const jArea = document.createElement("textarea");
          jArea.className = "btd-textarea";
          jArea.style.minHeight = "110px";
          jArea.style.fontFamily = "monospace";
          jArea.value = JSON.stringify(entries, null, 2);
          const jRow = document.createElement("div");
          jRow.className = "btd-row";
          const importBtn = document.createElement("button");
          importBtn.type = "button";
          importBtn.className = "btd-btn primary sm";
          importBtn.textContent = "JSONからマージ取込";
          importBtn.addEventListener("click", async () => {
            try {
              const parsed = JSON.parse(jArea.value);
              const incoming = sanitizeEntries(parsed);
              if (!incoming.length) {
                api.toast("取り込み可能な辞書エントリがありません", "warn");
                return;
              }
              const byNorm = new Map(entries.map((e, i) => [norm(e.tag), i]));
              for (const inc of incoming) {
                const idx = byNorm.get(norm(inc.tag));
                if (idx !== undefined) {
                  entries[idx] = { ...entries[idx], ...inc, id: entries[idx].id };
                } else {
                  byNorm.set(norm(inc.tag), entries.length);
                  entries.push(inc);
                }
              }
              await saveEntries();
              api.toast(`${incoming.length} 件の辞書エントリを反映しました`, "ok");
              renderAll();
            } catch (err) {
              api.toast(`JSONの解析に失敗しました: ${err}`, "error");
            }
          });
          jRow.appendChild(importBtn);
          jsonBox.append(jLabel, jArea, jRow);
          formCard.appendChild(jsonBox);
        }

        bodyEl.appendChild(formCard);

        // Filter + List
        const filterRow = document.createElement("div");
        filterRow.className = "btd-grid-2";
        const qInput = document.createElement("input");
        qInput.className = "btd-input";
        qInput.placeholder = "タグ名・別名・メモで辞書を検索...";
        const catFilter = document.createElement("select");
        catFilter.className = "btd-select";
        const allOpt = document.createElement("option");
        allOpt.value = "";
        allOpt.textContent = "すべての分類";
        catFilter.appendChild(allOpt);
        for (const c of CATEGORIES) {
          const opt = document.createElement("option");
          opt.value = c;
          opt.textContent = c;
          catFilter.appendChild(opt);
        }
        filterRow.append(qInput, catFilter);
        bodyEl.appendChild(filterRow);

        const listEl = document.createElement("div");
        listEl.className = "btd-wrap";
        listEl.id = "btd-dict-list";
        bodyEl.appendChild(listEl);

        function drawDictList() {
          const q = norm(qInput.value);
          const cf = catFilter.value;
          listEl.innerHTML = "";
          const filtered = entries.filter((e) => {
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
            const empty = document.createElement("div");
            empty.className = "btd-muted";
            empty.textContent = entries.length
              ? "条件に一致する辞書エントリがありません。"
              : "まだ辞書エントリがありません。上のフォームまたは「VRChat定番プリセット追加」から登録できます。";
            listEl.appendChild(empty);
            return;
          }
          for (const item of filtered) {
            const matched = matchingAssetsForEntry(item);
            const card = document.createElement("div");
            card.className = "btd-item";

            const head = document.createElement("div");
            head.className = "btd-between";
            const left = document.createElement("div");
            left.className = "btd-row";
            const titleEl = document.createElement("strong");
            titleEl.textContent = item.tag;
            const catBadge = document.createElement("span");
            catBadge.className = "btd-badge";
            catBadge.textContent = item.category;
            const cntBadge = document.createElement("span");
            cntBadge.className = "btd-badge accent";
            cntBadge.textContent = `一致アセット ${matched.length}件`;
            left.append(titleEl, catBadge, cntBadge);

            const btns = document.createElement("div");
            btns.className = "btd-row";
            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "btd-btn sm";
            editBtn.textContent = "編集";
            editBtn.addEventListener("click", () => {
              editingId = item.id;
              renderAll();
            });
            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "btd-btn sm";
            delBtn.textContent = "削除";
            delBtn.addEventListener("click", async () => {
              entries = entries.filter((x) => x.id !== item.id);
              if (editingId === item.id) editingId = null;
              await saveEntries();
              api.toast(`辞書「${item.tag}」を削除しました`, "info");
              renderAll();
            });
            btns.append(editBtn, delBtn);
            head.append(left, btns);
            card.appendChild(head);

            if ((item.aliases || []).length > 0 || (item.autoTags || []).length > 0) {
              const chipRow = document.createElement("div");
              chipRow.className = "btd-chip-row";
              for (const al of item.aliases || []) {
                const c = document.createElement("span");
                c.className = "btd-badge warn";
                c.textContent = `別名: ${al}`;
                chipRow.appendChild(c);
              }
              for (const at of item.autoTags || []) {
                const c = document.createElement("span");
                c.className = "btd-badge add";
                c.textContent = `連動付与: +${at}`;
                chipRow.appendChild(c);
              }
              card.appendChild(chipRow);
            }

            if (item.note) {
              const noteEl = document.createElement("div");
              noteEl.style.whiteSpace = "pre-wrap";
              noteEl.style.fontSize = "13px";
              noteEl.textContent = item.note;
              card.appendChild(noteEl);
            }

            if (matched.length > 0) {
              const previewEl = document.createElement("div");
              previewEl.className = "btd-muted";
              const names = matched.slice(0, 4).map(getAssetName).join(" / ");
              previewEl.textContent = `該当アセット: ${names}${matched.length > 4 ? ` 他${matched.length - 4}件` : ""}`;
              card.appendChild(previewEl);
            }

            listEl.appendChild(card);
          }
        }

        qInput.addEventListener("input", drawDictList);
        catFilter.addEventListener("change", drawDictList);
        drawDictList();
      }

      function renderBoothTab() {
        const boothAssets = assets
          .map((a) => ({ asset: a, boothItemId: getBoothItemId(a) }))
          .filter((x) => x.boothItemId !== null);

        // Section A: Fetch latest BOOTH tags
        const syncCard = document.createElement("div");
        syncCard.className = "btd-card";

        const sHead = document.createElement("div");
        sHead.className = "btd-between";
        const sTitle = document.createElement("strong");
        sTitle.textContent = "BOOTH商品ページから最新タグを取得・連動";
        const sActions = document.createElement("div");
        sActions.className = "btd-row";

        const selTopBtn = document.createElement("button");
        selTopBtn.type = "button";
        selTopBtn.className = "btd-btn sm";
        selTopBtn.textContent = "先頭20件を選択";
        selTopBtn.disabled = boothAssets.length === 0;
        selTopBtn.addEventListener("click", () => {
          selectedBoothIds = new Set(boothAssets.slice(0, 20).map((x) => x.boothItemId));
          renderAll();
        });

        const fetchBtn = document.createElement("button");
        fetchBtn.type = "button";
        fetchBtn.className = "btd-btn primary sm";
        fetchBtn.id = "btd-fetch-booth-tags";
        fetchBtn.textContent = "選択したBOOTHタグを取得";
        fetchBtn.disabled = boothAssets.length === 0;
        fetchBtn.addEventListener("click", async () => {
          const ids = Array.from(selectedBoothIds);
          const targetIds = ids.length ? ids.slice(0, 20) : boothAssets.slice(0, 20).map((x) => x.boothItemId);
          if (!targetIds.length) {
            api.toast("BOOTH ID を持つアセットがありません", "warn");
            return;
          }
          fetchBtn.disabled = true;
          fetchBtn.textContent = "BOOTHから取得中...";
          try {
            const res = await api.assets.fetchBoothTags(targetIds);
            const now = new Date().toLocaleString();
            for (const item of res.items || []) {
              boothCache[String(item.boothItemId)] = {
                title: item.title || "",
                creator: item.creator || "",
                tags: Array.isArray(item.tags) ? item.tags : [],
                shopItemUrl: item.shopItemUrl || "",
                fetchedAt: now,
              };
            }
            await saveBoothCache();
            const errMsg = res.errorCount ? `（失敗 ${res.errorCount} 件）` : "";
            api.toast(`BOOTHタグを ${res.fetchedCount || 0} 件取得しました${errMsg}`, "ok");
            renderAll();
          } catch (err) {
            api.toast(`BOOTHタグ取得に失敗: ${err}`, "error");
            renderAll();
          }
        });
        sActions.append(selTopBtn, fetchBtn);
        sHead.append(sTitle, sActions);
        syncCard.appendChild(sHead);

        const allowChk = document.createElement("label");
        allowChk.className = "btd-check-row";
        const allowBox = document.createElement("input");
        allowBox.type = "checkbox";
        allowBox.checked = allowIfRunning;
        allowBox.addEventListener("change", () => {
          allowIfRunning = allowBox.checked;
        });
        allowChk.append(allowBox, document.createTextNode("KonoAsset起動中でもタグ取り込みを許可する"));
        syncCard.appendChild(allowChk);

        if (!boothAssets.length) {
          const empty = document.createElement("div");
          empty.className = "btd-muted";
          empty.textContent = "BOOTH商品IDが紐づいたアセットがまだありません。BOOTH URL付きアセットを登録するとここから最新タグを取得できます。";
          syncCard.appendChild(empty);
        } else {
          const known = buildKnownTagSet();
          const listWrap = document.createElement("div");
          listWrap.className = "btd-scroll";
          for (const { asset, boothItemId } of boothAssets) {
            const cached = boothCache[String(boothItemId)] || null;
            const currentTags = getAssetTags(asset);
            const currentSet = new Set(currentTags.map(norm));

            const rowCard = document.createElement("div");
            rowCard.className = "btd-item";

            const top = document.createElement("div");
            top.className = "btd-between";
            const chkLabel = document.createElement("label");
            chkLabel.className = "btd-check-row";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = selectedBoothIds.has(boothItemId);
            cb.addEventListener("change", () => {
              if (cb.checked) selectedBoothIds.add(boothItemId);
              else selectedBoothIds.delete(boothItemId);
            });
            const nameStrong = document.createElement("strong");
            nameStrong.textContent = `${getAssetName(asset)} (#${boothItemId})`;
            chkLabel.append(cb, nameStrong);
            top.appendChild(chkLabel);

            if (cached) {
              const missingOnAsset = (cached.tags || []).filter((t) => !currentSet.has(norm(t)));
              if (missingOnAsset.length > 0) {
                const syncAssetBtn = document.createElement("button");
                syncAssetBtn.type = "button";
                syncAssetBtn.className = "btd-btn primary sm";
                syncAssetBtn.dataset.syncBoothAsset = asset.id;
                syncAssetBtn.textContent = `未登録BOOTHタグ ${missingOnAsset.length}件を取り込む`;
                syncAssetBtn.addEventListener("click", async () => {
                  syncAssetBtn.disabled = true;
                  try {
                    await api.assets.bulkUpdate({
                      assetIds: [asset.id],
                      addTags: missingOnAsset,
                      dryRun: false,
                      allowIfRunning,
                    });
                    await reloadAssets();
                    api.toast(`「${getAssetName(asset)}」へ ${missingOnAsset.length} 件のBOOTHタグを追加しました`, "ok");
                    renderAll();
                  } catch (err) {
                    api.toast(`タグ取り込み失敗: ${err}`, "error");
                    syncAssetBtn.disabled = false;
                  }
                });
                top.appendChild(syncAssetBtn);
              } else {
                const syncedBadge = document.createElement("span");
                syncedBadge.className = "btd-badge add";
                syncedBadge.textContent = "同期済み";
                top.appendChild(syncedBadge);
              }
            }
            rowCard.appendChild(top);

            if (cached) {
              const chipRow = document.createElement("div");
              chipRow.className = "btd-chip-row";
              for (const t of cached.tags || []) {
                const isNew = !currentSet.has(norm(t));
                const chip = document.createElement("span");
                chip.className = "btd-tag-chip" + (isNew ? " new-tag" : "");
                chip.appendChild(document.createTextNode(isNew ? `NEW ${t}` : t));
                if (!known.has(norm(t))) {
                  const addDictBtn = document.createElement("button");
                  addDictBtn.type = "button";
                  addDictBtn.className = "btd-chip-act";
                  addDictBtn.title = "このタグを辞書へ登録";
                  addDictBtn.textContent = "＋辞書";
                  addDictBtn.addEventListener("click", () => jumpToRegisterTag(t));
                  chip.appendChild(addDictBtn);
                }
                chipRow.appendChild(chip);
              }
              rowCard.appendChild(chipRow);
              const meta = document.createElement("div");
              meta.className = "btd-muted";
              meta.textContent = `取得日時: ${cached.fetchedAt || "-"}`;
              rowCard.appendChild(meta);
            } else {
              const hint = document.createElement("div");
              hint.className = "btd-muted";
              hint.textContent = "未取得（上の「選択したBOOTHタグを取得」で最新タグを取得できます）";
              rowCard.appendChild(hint);
            }

            listWrap.appendChild(rowCard);
          }
          syncCard.appendChild(listWrap);
        }
        bodyEl.appendChild(syncCard);

        // Section B: Library tags overview
        const libCard = document.createElement("div");
        libCard.className = "btd-card";
        const libHead = document.createElement("strong");
        libHead.textContent = "ライブラリ内タグ一覧（辞書未登録タグをワンクリック登録）";
        libCard.appendChild(libHead);

        const allTags = buildTagStats();
        const known = buildKnownTagSet();
        if (!allTags.length) {
          const empty = document.createElement("div");
          empty.className = "btd-muted";
          empty.textContent = "ライブラリにタグ付きアセットがありません。";
          libCard.appendChild(empty);
        } else {
          const chipRow = document.createElement("div");
          chipRow.className = "btd-chip-row";
          for (const item of allTags.slice(0, 120)) {
            const isKnown = known.has(norm(item.tag));
            const chip = document.createElement("span");
            chip.className = "btd-tag-chip" + (isKnown ? "" : " new-tag");
            chip.appendChild(document.createTextNode(`${item.tag} (${item.count})`));
            if (!isKnown) {
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = "btd-chip-act";
              btn.textContent = "＋辞書";
              btn.addEventListener("click", () => jumpToRegisterTag(item.tag));
              chip.appendChild(btn);
            }
            chipRow.appendChild(chip);
          }
          libCard.appendChild(chipRow);
        }
        bodyEl.appendChild(libCard);
      }

      function renderApplyTab() {
        const card = document.createElement("div");
        card.className = "btd-card";

        const title = document.createElement("strong");
        title.textContent = "辞書ルールでアセットのタグを一括正規化・連動付与";
        const desc = document.createElement("div");
        desc.className = "btd-muted";
        desc.textContent =
          "辞書に登録した「BOOTH別名・表記ゆれ → 正規タグ名」および「連動自動追加タグ」を全アセットへ適用します。必ずプレビュー（Dry-Run）で差分を確認してから反映されます。";

        const opt1 = document.createElement("label");
        opt1.className = "btd-check-row";
        const cb1 = document.createElement("input");
        cb1.type = "checkbox";
        cb1.checked = replaceAliases;
        cb1.addEventListener("change", () => {
          replaceAliases = cb1.checked;
          latestPreview = null;
          renderAll();
        });
        opt1.append(cb1, document.createTextNode("表記ゆれ別名を正規タグへ置換する（OFFにすると旧タグを残したまま正規タグを追加）"));

        const opt2 = document.createElement("label");
        opt2.className = "btd-check-row";
        const cb2 = document.createElement("input");
        cb2.type = "checkbox";
        cb2.checked = allowIfRunning;
        cb2.addEventListener("change", () => {
          allowIfRunning = cb2.checked;
        });
        opt2.append(cb2, document.createTextNode("KonoAsset起動中でも書き込みを許可する（allowIfRunning）"));

        const btnRow = document.createElement("div");
        btnRow.className = "btd-row";

        const previewBtn = document.createElement("button");
        previewBtn.type = "button";
        previewBtn.className = "btd-btn primary";
        previewBtn.id = "btd-preview-rules";
        previewBtn.textContent = "プレビュー（Dry-Run）を作成";
        previewBtn.addEventListener("click", async () => {
          await reloadAssets();
          const plan = computeTagRulePlan(assets, entries, replaceAliases);
          if (!plan.length) {
            latestPreview = [];
            api.toast("辞書ルールに該当する変更はありませんでした", "info");
            renderAll();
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
                allowIfRunning,
              });
              if ((dryRes.updatedCount || 0) > 0) {
                verified.push({ ...step, dryRunChanges: dryRes.changes || [] });
              }
            }
            latestPreview = verified;
            api.toast(`${verified.length} 件のアセットで変更プレビューを作成しました`, "ok");
            renderAll();
          } catch (err) {
            api.toast(`プレビュー検証に失敗: ${err}`, "error");
            renderAll();
          }
        });

        const applyBtn = document.createElement("button");
        applyBtn.type = "button";
        applyBtn.className = "btd-btn primary";
        applyBtn.id = "btd-apply-rules";
        applyBtn.textContent = "プレビュー内容を反映する";
        applyBtn.disabled = !Array.isArray(latestPreview) || latestPreview.length === 0;
        applyBtn.addEventListener("click", async () => {
          if (!Array.isArray(latestPreview) || !latestPreview.length) return;
          applyBtn.disabled = true;
          applyBtn.textContent = "反映中...";
          let updatedTotal = 0;
          try {
            for (const step of latestPreview) {
              const res = await api.assets.bulkUpdate({
                assetIds: [step.assetId],
                addTags: step.addTags,
                removeTags: step.removeTags,
                dryRun: false,
                allowIfRunning,
              });
              updatedTotal += Number(res.updatedCount || 0);
            }
            latestPreview = null;
            await reloadAssets();
            api.toast(`${updatedTotal} 件のアセットへ辞書ルールを反映しました`, "ok");
            renderAll();
          } catch (err) {
            api.toast(`一括反映に失敗: ${err}`, "error");
            renderAll();
          }
        });

        btnRow.append(previewBtn, applyBtn);
        card.append(title, desc, opt1, opt2, btnRow);
        bodyEl.appendChild(card);

        if (Array.isArray(latestPreview)) {
          const prevCard = document.createElement("div");
          prevCard.className = "btd-card";
          prevCard.id = "btd-preview-result";
          const pHead = document.createElement("strong");
          pHead.textContent = latestPreview.length
            ? `変更プレビュー（対象 ${latestPreview.length} 件）`
            : "変更対象のアセットはありません（すでに統一済みです）。";
          prevCard.appendChild(pHead);

          for (const step of latestPreview) {
            const row = document.createElement("div");
            row.className = "btd-item";
            const nameEl = document.createElement("strong");
            nameEl.textContent = step.assetName;
            const chips = document.createElement("div");
            chips.className = "btd-chip-row";
            for (const t of step.addTags) {
              const b = document.createElement("span");
              b.className = "btd-badge add";
              b.textContent = `+ ${t}`;
              chips.appendChild(b);
            }
            for (const t of step.removeTags) {
              const b = document.createElement("span");
              b.className = "btd-badge remove";
              b.textContent = `- ${t}`;
              chips.appendChild(b);
            }
            const why = document.createElement("div");
            why.className = "btd-muted";
            why.textContent = `適用ルール: ${step.reasons.join(" / ")}`;
            row.append(nameEl, chips, why);
            prevCard.appendChild(row);
          }
          bodyEl.appendChild(prevCard);
        }
      }

      function renderAll() {
        renderStats();
        renderTabs();
        bodyEl.innerHTML = "";
        if (activeTab === "dict") renderDictTab();
        else if (activeTab === "booth") renderBoothTab();
        else renderApplyTab();
      }

      await reloadAssets();
      renderAll();
    },
  });
})(api);
