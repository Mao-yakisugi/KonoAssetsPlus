  let _pendingMigrationBundle = null;
  let _pendingMigrationPreview = null;
  function renderMigrationPreview(lang = getActiveUiLang()) {
    const txt = document.getElementById("kp-migration-preview-text");
    if (!txt || !_pendingMigrationPreview) return;
    const d = _pendingMigrationPreview;
    const c = d.counts || {};
    const fmtCount = (n) => extensionText("migrationPreviewCount", lang, { count: n || 0 });
    const appendLabeledCount = (parent, labelKey, count, suffix = "") => {
      parent.append(document.createTextNode(`${extensionText(labelKey, lang)}: `));
      const b = document.createElement("b");
      b.textContent = fmtCount(count);
      parent.append(b);
      if (suffix) parent.append(document.createTextNode(suffix));
    };
    txt.textContent = "";
    const title = document.createElement("strong");
    title.textContent = extensionText("migrationPreviewTitle", lang);
    txt.append(
      title,
      document.createTextNode(` (${extensionText("migrationPreviewExportedAt", lang)}: ${String(d.exportedAt || "").slice(0, 19)})`),
      document.createElement("br")
    );
    appendLabeledCount(txt, "migrationPreviewBoxes", c.boxes, " / ");
    appendLabeledCount(
      txt,
      "migrationPreviewMatched",
      c.assetBoxLinksMatched,
      ` (${extensionText("migrationPreviewUnmatched", lang)}: ${fmtCount(c.assetBoxLinksUnmatched)}) / `
    );
    appendLabeledCount(txt, "migrationPreviewShared", c.sharedBoxItems, " / ");
    appendLabeledCount(txt, "migrationPreviewOutfits", c.outfits, " / ");
    appendLabeledCount(txt, "migrationPreviewPlugins", c.plugins);
    if (d.securityNoteCode || d.securityNote) {
      const noteMap = {
        ja: "認証トークン・MCP/API有効化状態・ネイティブプラグイン許可は安全のため自動復元されません。",
        en: "Auth tokens, MCP/API enabled states, and native plugin permissions are not auto-restored for security.",
        ko: "인증 토큰, MCP/API 활성화 상태 및 네이티브 플러그인 허용 설정은 보안을 위해 자동 복원되지 않습니다.",
        "zh-CN": "出于安全考虑，认证令牌、MCP/API 启用状态及原生插件权限不会自动恢复。",
        "zh-TW": "基於安全考量，驗證權杖、MCP/API 啟用狀態及原生外掛權限不會自動還原。",
      };
      const noteText = d.securityNoteCode === "migration_security_note_excluded"
        ? (noteMap[lang] || noteMap.en)
        : d.securityNote;
      txt.append(document.createElement("br"));
      const note = document.createElement("span");
      note.style.opacity = "0.8";
      note.textContent = `※ ${noteText}`;
      txt.append(note);
    }
  }

  function bindMigration() {
    // お引っ越し丸ごとバックアップ（設定・ボックス・コーデ・プラグイン設定）
    document.getElementById("kp-migration-export-btn")?.addEventListener("click", async () => {
      try {
        const cprefs = loadSettings();
        const res = await requireBridgeIpc("exportMigrationBundle").exportMigrationBundle(cprefs);
        const d = await res.json();
        if (!res.ok || !d.ok || !d.bundle) throw new Error(d.error || `HTTP ${res.status}`);
        const blob = new Blob([JSON.stringify(d.bundle, null, 2)], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        const stamp = new Date().toISOString().slice(0, 10);
        a.href = url;
        a.download = `KonoAssetPlus_migration_${stamp}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        const c = d.preview?.counts || {};
        showKpToast(`丸ごとバックアップを書き出しました（ボックス:${c.boxes || 0} / コーデ:${c.outfits || 0} / プラグイン:${c.plugins || 0}）`, "ok");
      } catch (err) {
        showKpToast(String(err), "error");
      }
    });
    document.getElementById("kp-migration-file-input")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = safeJsonParse(text);
        const res = await _bridgeFetch(`${BRIDGE_URL}/api/migration/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ bundle: parsed }),
        });
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        _pendingMigrationBundle = parsed;
        _pendingMigrationPreview = d;
        const box = document.getElementById("kp-migration-preview-box");
        renderMigrationPreview();
        if (box) box.style.display = "flex";
      } catch (err) {
        _pendingMigrationBundle = null;
        _pendingMigrationPreview = null;
        showKpToast(`バックアップ読込エラー: ${String(err)}`, "error");
      }
    });
    document.getElementById("kp-migration-cancel-btn")?.addEventListener("click", () => {
      _pendingMigrationBundle = null;
      _pendingMigrationPreview = null;
      const box = document.getElementById("kp-migration-preview-box");
      if (box) box.style.display = "none";
    });
    async function runMigrationImport(mode) {
      if (!_pendingMigrationBundle) return;
      if (
        mode === "replace" &&
        !confirm("上書き復元を実行しますか？\n現在のボックス・コーデ・プラグインKV設定がバックアップ内容で置き換わります（実行前に自動で安全バックアップを作成します）。")
      ) {
        return;
      }
      try {
        const res = await requireBridgeIpc("importMigrationBundle").importMigrationBundle(_pendingMigrationBundle, mode);
        const d = await res.json();
        if (!res.ok || !d.ok) throw new Error(d.error || `HTTP ${res.status}`);
        if (d.clientPrefs && typeof d.clientPrefs === "object" && Object.keys(d.clientPrefs).length > 0) {
          const mergedPrefs = { ...loadSettings(), ...d.clientPrefs };
          if (saveSettings(mergedPrefs)) applyTheme(mergedPrefs);
        }
        _pendingMigrationBundle = null;
        _pendingMigrationPreview = null;
        const box = document.getElementById("kp-migration-preview-box");
        if (box) box.style.display = "none";
        const r = d.restored || {};
        showKpToast(
          `復元完了（${mode === "merge" ? "マージ" : "上書き"}）: ボックス${r.boxes || 0}件 / 紐付け${r.assetBoxLinks || 0}件 / コーデ${r.outfits || 0}件`,
          "ok"
        );
        await refreshBridgeStatus();
      } catch (err) {
        showKpToast(`復元エラー: ${String(err)}`, "error");
      }
    }
    document.getElementById("kp-migration-import-merge-btn")?.addEventListener("click", () => runMigrationImport("merge"));
    document.getElementById("kp-migration-import-replace-btn")?.addEventListener("click", () => runMigrationImport("replace"));
  }
