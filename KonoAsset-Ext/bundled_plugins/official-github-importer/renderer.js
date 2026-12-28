(function (api) {
  if (!api || !api.id) return;

  const STORAGE_KEY = "official_github_importer_drafts_v1";
  const MAX_BYTES = 240 * 1024;
  const LANGS = ["ja", "en", "ko", "zh-CN", "zh-TW"];
  const I18N = {
    ja: {
      title: "GitHub アセット登録アダプタ",
      sub: "GitHub URL や手動貼付 Release JSON をローカル解析し、共通登録 JSON を生成します（外部通信なし）。",
      urlLabel: "GitHub リポジトリ / Release URL",
      parseBtn: "URL解析",
      jsonLabel: "GitHub Release API JSON（任意・手動貼付）",
      parseJsonBtn: "JSON解析",
      nameLabel: "アセット名",
      creatorLabel: "作者 (owner)",
      versionLabel: "バージョン",
      licenseLabel: "ライセンス",
      typeLabel: "種別",
      tagsLabel: "タグ（カンマ区切り）",
      assetsFound: "抽出アセット (.unitypackage / .zip)",
      saveDraft: "下書き保存",
      copyJson: "JSONをコピー",
      dlJson: "JSON保存",
      badUrl: "有効な github.com/owner/repo URL を入力してください",
      parsedUrl: "URL を解析しました",
      parsedJson: "Release JSON を解析しました",
      badJson: "Release JSON の形式が不正です",
      saved: "下書きを保存しました",
      copied: "共通登録 JSON をコピーしました",
      limitErr: "容量上限(256KB)を超えるため保存できません",
      loadErr: "下書きの読み込みに失敗しました。既存の下書きを保護するため保存を停止しています。再読み込みしてください。",
      saveErr: "下書きの保存に失敗しました。",
      retry: "再読み込み",
      dlOk: "JSON をダウンロードしました",
    },
    en: {
      title: "GitHub Asset Adapter",
      sub: "Parse GitHub URLs or pasted Release JSON locally into KonoAsset payloads (no network calls).",
      urlLabel: "GitHub Repo / Release URL",
      parseBtn: "Parse URL",
      jsonLabel: "GitHub Release API JSON (optional)",
      parseJsonBtn: "Parse JSON",
      nameLabel: "Asset Name",
      creatorLabel: "Creator (owner)",
      versionLabel: "Version",
      licenseLabel: "License",
      typeLabel: "Type",
      tagsLabel: "Tags (comma-separated)",
      assetsFound: "Extracted Assets (.unitypackage / .zip)",
      saveDraft: "Save Draft",
      copyJson: "Copy JSON",
      dlJson: "Export JSON",
      badUrl: "Enter a valid github.com/owner/repo URL",
      parsedUrl: "URL parsed",
      parsedJson: "Release JSON parsed",
      badJson: "Invalid Release JSON",
      saved: "Draft saved",
      copied: "Copied payload JSON",
      limitErr: "Cannot save: exceeds 256KB limit",
      loadErr: "Failed to load saved draft. Saving is disabled to protect existing data. Please reload.",
      saveErr: "Failed to save draft.",
      retry: "Reload",
      dlOk: "Exported JSON",
    },
    ko: {
      title: "GitHub 에셋 등록 어댑터",
      sub: "GitHub URL 또는 Release JSON을 로컬에서 분석해 공통 등록 JSON을 생성합니다.",
      urlLabel: "GitHub 저장소 / Release URL",
      parseBtn: "URL 분석",
      jsonLabel: "GitHub Release API JSON(선택)",
      parseJsonBtn: "JSON 분석",
      nameLabel: "에셋 이름",
      creatorLabel: "제작자 (owner)",
      versionLabel: "버전",
      licenseLabel: "라이선스",
      typeLabel: "유형",
      tagsLabel: "태그(쉼표 구분)",
      assetsFound: "추출 에셋 (.unitypackage / .zip)",
      saveDraft: "임시 저장",
      copyJson: "JSON 복사",
      dlJson: "JSON 저장",
      badUrl: "유효한 github.com/owner/repo URL을 입력하세요",
      parsedUrl: "URL을 분석했습니다",
      parsedJson: "Release JSON을 분석했습니다",
      badJson: "Release JSON 형식이 올바르지 않습니다",
      saved: "저장했습니다",
      copied: "JSON을 복사했습니다",
      limitErr: "256KB 한도 초과로 저장할 수 없습니다",
      loadErr: "저장된 초안을 불러오지 못했습니다. 기존 데이터를 보호하기 위해 저장이 중지되었습니다. 다시 불러와 주세요.",
      saveErr: "초안 저장에 실패했습니다.",
      retry: "다시 불러오기",
      dlOk: "JSON을 다운로드했습니다",
    },
    "zh-CN": {
      title: "GitHub 资源注册适配器",
      sub: "本地解析 GitHub URL 或粘贴的 Release JSON，生成通用注册载荷（无外网请求）。",
      urlLabel: "GitHub 仓库 / Release URL",
      parseBtn: "解析 URL",
      jsonLabel: "GitHub Release API JSON（可选）",
      parseJsonBtn: "解析 JSON",
      nameLabel: "资源名称",
      creatorLabel: "作者 (owner)",
      versionLabel: "版本",
      licenseLabel: "许可证",
      typeLabel: "类型",
      tagsLabel: "标签（逗号分隔）",
      assetsFound: "提取的附件 (.unitypackage / .zip)",
      saveDraft: "保存草稿",
      copyJson: "复制 JSON",
      dlJson: "导出 JSON",
      badUrl: "请输入有效的 github.com/owner/repo URL",
      parsedUrl: "已解析 URL",
      parsedJson: "已解析 Release JSON",
      badJson: "Release JSON 格式无效",
      saved: "草稿已保存",
      copied: "已复制 JSON",
      limitErr: "超过 256KB 上限，无法保存",
      loadErr: "加载草稿失败。为保护已有草稿已禁用保存，请重新加载。",
      saveErr: "保存草稿失败。",
      retry: "重新加载",
      dlOk: "已导出 JSON",
    },
    "zh-TW": {
      title: "GitHub 資源註冊介面器",
      sub: "本地解析 GitHub URL 或貼上的 Release JSON，產生通用註冊載荷（無外部連線）。",
      urlLabel: "GitHub 倉庫 / Release URL",
      parseBtn: "解析 URL",
      jsonLabel: "GitHub Release API JSON（選填）",
      parseJsonBtn: "解析 JSON",
      nameLabel: "資源名稱",
      creatorLabel: "作者 (owner)",
      versionLabel: "版本",
      licenseLabel: "授權條款",
      typeLabel: "類型",
      tagsLabel: "標籤（逗號分隔）",
      assetsFound: "擷取的附件 (.unitypackage / .zip)",
      saveDraft: "儲存草稿",
      copyJson: "複製 JSON",
      dlJson: "匯出 JSON",
      badUrl: "請輸入有效的 github.com/owner/repo URL",
      parsedUrl: "已解析 URL",
      parsedJson: "已解析 Release JSON",
      badJson: "Release JSON 格式無效",
      saved: "草稿已儲存",
      copied: "已複製 JSON",
      limitErr: "超過 256KB 上限，無法儲存",
      loadErr: "載入草稿失敗。為保護既有草稿已停用儲存，請重新載入。",
      saveErr: "儲存草稿失敗。",
      retry: "重新載入",
      dlOk: "已匯出 JSON",
    },
  };

  function getLang() {
    const raw = api.i18n && api.i18n.getLang ? api.i18n.getLang() : "ja";
    return LANGS.includes(raw) ? raw : "en";
  }
  function utf8Bytes(s) {
    return typeof TextEncoder !== "undefined" ? new TextEncoder().encode(s).length : unescape(encodeURIComponent(s)).length;
  }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function parseGitHubUrl(raw) {
    try {
      const u = new URL(String(raw || "").trim());
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      if (u.hostname.toLowerCase() !== "github.com" && u.hostname.toLowerCase() !== "www.github.com") return null;
      const parts = u.pathname.split("/").filter(Boolean);
      if (parts.length < 2) return null;
      const owner = parts[0];
      const repo = parts[1].replace(/\.git$/i, "");
      if (!owner || !repo) return null;
      let version = "";
      if (parts[2] === "releases" && parts[3] === "tag" && parts[4]) version = decodeURIComponent(parts[4]);
      const canonical = version
        ? "https://github.com/" + owner + "/" + repo + "/releases/tag/" + encodeURIComponent(version)
        : "https://github.com/" + owner + "/" + repo;
      return { owner, repo, version, canonical };
    } catch {
      return null;
    }
  }
  function safeHttp(raw) {
    try {
      const u = new URL(String(raw || "").trim());
      return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
    } catch {
      return "";
    }
  }

  let unsubLang = null;
  if (api.dispose) {
    api.dispose(() => { if (typeof unsubLang === "function") { unsubLang(); unsubLang = null; } });
  }

  function defaultState() {
    return {
      url: "",
      name: "",
      creator: "",
      version: "",
      license: "",
      assetType: "OtherAsset",
      tags: "shop:github",
      rawJson: "",
      releaseAssets: [],
    };
  }

  function sanitizeSavedState(saved) {
    const out = defaultState();
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return out;
    const has = (k) => Object.prototype.hasOwnProperty.call(saved, k);
    for (const key of ["url", "name", "creator", "version", "license", "assetType", "tags", "rawJson"]) {
      if (has(key) && typeof saved[key] === "string") out[key] = saved[key];
    }
    if (has("releaseAssets") && Array.isArray(saved.releaseAssets)) {
      out.releaseAssets = saved.releaseAssets
        .filter((x) => x && typeof x === "object" && typeof x.name === "string")
        .map((x) => ({
          name: x.name,
          size: typeof x.size === "number" && Number.isFinite(x.size) ? x.size : 0,
          downloadUrl: safeHttp(x.downloadUrl || ""),
        }));
    }
    return out;
  }

  api.ui.registerSettingsPanel({
    id: "github-importer-panel",
    title: I18N[getLang()].title,
    async render(container) {
      let lang = getLang();
      let state = defaultState();
      let draftLoaded = false;
      let draftError = false;
      let busy = false;

      async function loadDraft() {
        try {
          const saved = await api.storage.get(STORAGE_KEY);
          if (saved === undefined || saved === null) {
            state = defaultState();
          } else if (saved && typeof saved === "object" && !Array.isArray(saved)) {
            state = sanitizeSavedState(saved);
          } else {
            throw new Error("Invalid draft format");
          }
          draftLoaded = true;
          draftError = false;
          return true;
        } catch {
          draftLoaded = false;
          draftError = true;
          return false;
        }
      }

      function buildPayload() {
        const tags = Array.from(new Set(
          state.tags.split(",").map((s) => s.trim()).filter(Boolean).concat(["shop:github"])
        ));
        return {
          assetType: state.assetType || "OtherAsset",
          description: {
            name: state.name.trim() || "Untitled GitHub Asset",
            creator: state.creator.trim(),
            boothItemId: null,
            tags,
            memo: [
              state.version ? "version: " + state.version.trim() : "",
              state.license ? "license: " + state.license.trim() : "",
              state.url ? "url: " + state.url.trim() : "",
            ].filter(Boolean).join("\n"),
          },
          url: safeHttp(state.url),
          meta: {
            source: "github",
            price: 0,
            currency: "JPY",
            version: state.version.trim() || null,
            license: state.license.trim() || null,
            releaseAssets: state.releaseAssets.slice(0, 30),
          },
        };
      }

      let outArea = null;
      let listBox = null;
      function refreshOut() {
        if (outArea) outArea.value = JSON.stringify(buildPayload(), null, 2);
        if (listBox) {
          listBox.textContent = "";
          if (!state.releaseAssets.length) return;
          state.releaseAssets.forEach((ra) => {
            const row = el("div", "ogi-row");
            row.append(el("span", "", ra.name), el("span", "", ra.size ? Math.round(ra.size / 1024) + " KB" : ""));
            listBox.appendChild(row);
          });
        }
      }

      function draw() {
        const t = I18N[lang];
        container.textContent = "";
        const wrap = el("div", "ogi-wrap");
        wrap.append(el("h3", "ogi-title", t.title), el("p", "ogi-sub", t.sub));

        if (draftError) {
          const banner = el("div", "ogi-banner ogi-error");
          banner.setAttribute && banner.setAttribute("role", "alert");
          banner.appendChild(el("span", "ogi-banner-text", t.loadErr));
          const bRetry = el("button", "ogi-btn", t.retry);
          bRetry.type = "button";
          bRetry.disabled = busy;
          bRetry.addEventListener("click", async () => {
            if (busy) return;
            busy = true;
            try {
              await loadDraft();
            } finally {
              busy = false;
            }
            draw();
          });
          banner.appendChild(bRetry);
          wrap.appendChild(banner);
        }

        const urlField = el("label", "ogi-field"); urlField.append(el("span", "", t.urlLabel));
        const urlIn = el("input", "ogi-input"); urlIn.value = state.url;
        urlIn.placeholder = "https://github.com/owner/repo/releases/tag/v1.0.0";
        urlIn.addEventListener("input", () => { state.url = urlIn.value; refreshOut(); });
        urlField.appendChild(urlIn);
        wrap.appendChild(urlField);

        const parseRow = el("div", "ogi-actions");
        const bParseUrl = el("button", "ogi-btn primary", t.parseBtn); bParseUrl.type = "button";
        bParseUrl.addEventListener("click", () => {
          const parsed = parseGitHubUrl(urlIn.value);
          if (!parsed) { api.toast(t.badUrl, "warn"); return; }
          state.url = parsed.canonical;
          state.creator = parsed.owner;
          state.name = parsed.repo;
          if (parsed.version) state.version = parsed.version;
          api.toast(t.parsedUrl, "ok");
          draw();
        });
        parseRow.appendChild(bParseUrl);
        wrap.appendChild(parseRow);

        const grid = el("div", "ogi-grid");
        const addField = (label, key) => {
          const f = el("label", "ogi-field"); f.append(el("span", "", label));
          const inp = el("input", "ogi-input"); inp.value = state[key] || "";
          inp.addEventListener("input", () => { state[key] = inp.value; refreshOut(); });
          f.appendChild(inp); grid.appendChild(f);
        };
        addField(t.nameLabel, "name");
        addField(t.creatorLabel, "creator");
        addField(t.versionLabel, "version");
        addField(t.licenseLabel, "license");
        addField(t.tagsLabel, "tags");

        const tpField = el("label", "ogi-field"); tpField.append(el("span", "", t.typeLabel));
        const tpSel = el("select", "ogi-select");
        ["Avatar", "AvatarWearable", "WorldObject", "OtherAsset"].forEach((v) => {
          const o = el("option", "", v); o.value = v; tpSel.appendChild(o);
        });
        tpSel.value = state.assetType;
        tpSel.addEventListener("change", () => { state.assetType = tpSel.value; refreshOut(); });
        tpField.appendChild(tpSel); grid.appendChild(tpField);
        wrap.appendChild(grid);

        const jField = el("label", "ogi-field"); jField.append(el("span", "", t.jsonLabel));
        const jIn = el("textarea", "ogi-textarea"); jIn.value = state.rawJson;
        jIn.addEventListener("input", () => { state.rawJson = jIn.value; });
        jField.appendChild(jIn); wrap.appendChild(jField);

        const bParseJson = el("button", "ogi-btn", t.parseJsonBtn); bParseJson.type = "button";
        bParseJson.addEventListener("click", () => {
          try {
            const obj = JSON.parse(state.rawJson);
            if (!obj || typeof obj !== "object") throw new Error("not object");
            if (typeof obj.tag_name === "string") state.version = obj.tag_name;
            if (typeof obj.name === "string" && obj.name.trim()) state.name = obj.name.trim();
            if (obj.author && typeof obj.author.login === "string") state.creator = obj.author.login;
            if (typeof obj.html_url === "string") {
              const p = parseGitHubUrl(obj.html_url);
              if (p) state.url = p.canonical;
            }
            const rawAssets = Array.isArray(obj.assets) ? obj.assets : [];
            state.releaseAssets = rawAssets
              .filter((x) => x && typeof x.name === "string" && /\.(unitypackage|zip)$/i.test(x.name))
              .map((x) => ({
                name: x.name,
                size: typeof x.size === "number" ? x.size : 0,
                downloadUrl: safeHttp(x.browser_download_url || ""),
              }));
            api.toast(t.parsedJson, "ok");
            draw();
          } catch {
            api.toast(t.badJson, "error");
          }
        });

        const bSave = el("button", "ogi-btn", t.saveDraft); bSave.type = "button";
        bSave.disabled = !draftLoaded || draftError || busy;
        bSave.addEventListener("click", async () => {
          if (!draftLoaded || draftError || busy) { api.toast(t.loadErr, "error"); return; }
          const compact = Object.assign({}, state, { rawJson: "" });
          if (utf8Bytes(JSON.stringify(compact)) > MAX_BYTES) { api.toast(t.limitErr, "error"); return; }
          busy = true;
          try {
            await api.storage.set(STORAGE_KEY, compact);
            api.toast(t.saved, "ok");
          } catch {
            api.toast(t.saveErr, "error");
          } finally {
            busy = false;
          }
        });

        const bCopy = el("button", "ogi-btn primary", t.copyJson); bCopy.type = "button";
        bCopy.addEventListener("click", async () => {
          try {
            if (api.ui?.copyText) await api.ui.copyText(outArea.value);
            else await navigator.clipboard.writeText(outArea.value);
            api.toast(t.copied, "ok");
          } catch { api.toast("Copy failed", "error"); }
        });

        const bDl = el("button", "ogi-btn", t.dlJson); bDl.type = "button";
        bDl.addEventListener("click", async () => {
          try {
            if (api.ui?.downloadFile) {
              await api.ui.downloadFile("github-asset-payload.json", outArea.value);
            } else {
              const blob = new Blob([outArea.value], { type: "application/json;charset=utf-8" });
              const u = URL.createObjectURL(blob);
              const a = document.createElement("a"); a.href = u; a.download = "github-asset-payload.json"; a.click();
              setTimeout(() => URL.revokeObjectURL(u), 1000);
            }
            api.toast(t.dlOk, "ok");
          } catch { api.toast("Download failed", "error"); }
        });

        const actRow = el("div", "ogi-actions");
        actRow.append(bParseJson, bSave, bCopy, bDl);
        wrap.appendChild(actRow);

        wrap.appendChild(el("div", "", t.assetsFound));
        listBox = el("div", "ogi-list");
        wrap.appendChild(listBox);

        outArea = el("textarea", "ogi-textarea");
        outArea.readOnly = true;
        wrap.appendChild(outArea);

        container.appendChild(wrap);
        refreshOut();
      }

      if (typeof unsubLang === "function") unsubLang();
      unsubLang = api.i18n && api.i18n.onLangChange ? api.i18n.onLangChange((next) => {
        lang = LANGS.includes(next) ? next : "en";
        draw();
      }) : null;

      await loadDraft();
      draw();
    },
  });
})(api);
