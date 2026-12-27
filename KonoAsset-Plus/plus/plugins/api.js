  const _pluginLangListeners = new Set();
  const _loadedPluginIds = new Set();
  const _pluginRuntimeErrors = new Map();
  const _pluginSettingsPanels = new Map();

  function _requirePluginPerm(manifest, perm) {
    const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
    if (!perms.includes(perm)) {
      throw new Error(`Plugin "${manifest.id}" lacks required permission: ${perm}`);
    }
  }

  function pluginStorageKey(key) {
    const k = String(key);
    if (k === "__proto__" || k === "constructor" || k === "prototype") {
      throw new Error("Invalid plugin storage key");
    }
    return k;
  }

  // IPC では文字列の JSON に統一する。部分ビューの前後を含めず、3 バイト境界で分割する。
  function arrayBufferToBase64(data) {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    if (!(bytes instanceof Uint8Array)) throw new Error("Media binary data is required");
    if (typeof bytes.toBase64 === "function") return bytes.toBase64();
    const chunks = [];
    const size = 3 * 8192;
    for (let i = 0; i < bytes.length; i += size) {
      chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + size))));
    }
    return chunks.join("");
  }

  function createPluginAPI(manifest) {
    const pid = String(manifest.id || "");
    const perms = Object.freeze(Array.isArray(manifest.permissions) ? [...manifest.permissions] : []);
    return Object.freeze({
      id: pid,
      version: String(manifest.version || "0.0.0"),
      permissions: perms,
      theme: Object.freeze({
        async set(values) {
          _requirePluginPerm(manifest, "theme");
          const safe = _validateThemePayload(pid, values);
          if (Object.keys(safe).length === 0) {
            themeLayers.delete(pid);
          } else {
            themeLayers.set(pid, safe);
          }
          await renderPluginTheme();
        },
        async uploadMedia(slot, filename, data) {
          _requirePluginPerm(manifest, "theme");
          const cleanSlot = String(slot || "").trim().toLowerCase();
          if (!PLUGIN_MEDIA_SLOT_RE.test(cleanSlot)) {
            throw new Error("Invalid media slot name");
          }
          const cleanName = String(filename || "").trim();
          if (!cleanName) throw new Error("Filename is required");
          const dataBase64 = typeof data === "string" ? data : arrayBufferToBase64(data);
          if (!dataBase64) throw new Error("Media binary data is required");
          const body = JSON.stringify({ filename: cleanName, dataBase64 });
          const headers = { "Content-Type": "application/json" };
          const res = await _bridgeFetch(
            `${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/media/${encodeURIComponent(cleanSlot)}`,
            { method: "POST", headers, body }
          );
          const payload = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(payload.error || `Media upload failed (${res.status})`);
          return payload;
        },
        async listMedia() {
          _requirePluginPerm(manifest, "theme");
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/media`);
          const payload = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(payload.error || `Media list failed (${res.status})`);
          return payload.media || {};
        },
        async deleteMedia(slot) {
          _requirePluginPerm(manifest, "theme");
          const cleanSlot = String(slot || "").trim().toLowerCase();
          if (!PLUGIN_MEDIA_SLOT_RE.test(cleanSlot)) {
            throw new Error("Invalid media slot name");
          }
          const res = await _bridgeFetch(
            `${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/media/${encodeURIComponent(cleanSlot)}/delete`,
            { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
          );
          const payload = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(payload.error || `Media delete failed (${res.status})`);
          return payload;
        },
      }),
      toast(message, tone = "info") {
        _requirePluginPerm(manifest, "toast");
        showKpToast(message, tone);
      },
      ui: Object.freeze({
        async copyText(text) {
          _requirePluginPerm(manifest, "ui:settings");
          if (typeof text !== "string") {
            throw new Error("copyText requires a string");
          }
          if (text.length > 1024 * 1024) {
            throw new Error("Text exceeds maximum clipboard size (1 MiB)");
          }
          await navigator.clipboard.writeText(text);
          return true;
        },
        async downloadFile(filename, content) {
          _requirePluginPerm(manifest, "ui:settings");
          if (typeof filename !== "string" || typeof content !== "string") {
            throw new Error("downloadFile requires string filename and content");
          }
          if (content.length > 10 * 1024 * 1024) {
            throw new Error("Download content exceeds maximum size (10 MiB)");
          }
          const leaf = filename.replace(/[\\/]+/g, "_").replace(/[^\w.-]/g, "_").replace(/^\.+/, "");
          const extMatch = /\.(json|csv|md|txt)$/i.exec(leaf);
          if (!leaf || !extMatch) {
            throw new Error("Allowed download extensions are .json, .csv, .md, .txt");
          }
          const ext = extMatch[1].toLowerCase();
          const mime = ext === "json"
            ? "application/json;charset=utf-8"
            : ext === "csv"
            ? "text/csv;charset=utf-8"
            : ext === "md"
            ? "text/markdown;charset=utf-8"
            : "text/plain;charset=utf-8";
          const blob = new Blob([content], { type: mime });
          const url = URL.createObjectURL(blob);
          try {
            const a = document.createElement("a");
            a.href = url;
            a.download = leaf;
            a.style.display = "none";
            document.body.appendChild(a);
            a.click();
            a.remove();
          } finally {
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
          return true;
        },
      }),
      i18n: Object.freeze({
        getLang() {
          _requirePluginPerm(manifest, "i18n");
          return getActiveUiLang();
        },
        onLangChange(cb) {
          _requirePluginPerm(manifest, "i18n");
          if (typeof cb === "function") _pluginLangListeners.add(cb);
          return () => _pluginLangListeners.delete(cb);
        },
      }),
      storage: Object.freeze({
        async get(key) {
          _requirePluginPerm(manifest, "storage");
          const k = pluginStorageKey(key);
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/storage`);
          if (!res.ok) throw new Error(`Storage read failed (${res.status})`);
          const data = await res.json();
          return data.storage && Object.prototype.hasOwnProperty.call(data.storage, k)
            ? data.storage[k] : undefined;
        },
        async set(key, value) {
          _requirePluginPerm(manifest, "storage");
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/storage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ key: pluginStorageKey(key), value }),
          });
          if (!res.ok) throw new Error(`Storage write failed (${res.status})`);
          return res.json();
        },
      }),
      assets: Object.freeze({
        async list() {
          _requirePluginPerm(manifest, "assets:read");
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/assets`);
          if (!res.ok) throw new Error(`Assets read failed (${res.status})`);
          const data = await res.json();
          return Array.isArray(data.items) ? data.items : [];
        },
        async fetchBoothTags(boothItemIds) {
          _requirePluginPerm(manifest, "assets:read");
          const rawList = Array.isArray(boothItemIds) ? boothItemIds : [boothItemIds];
          const cleanIds = [];
          const seen = new Set();
          for (const raw of rawList) {
            const n = Number(raw);
            if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
              seen.add(n);
              cleanIds.push(n);
            }
          }
          if (!cleanIds.length) throw new Error("boothItemIds must contain at least one positive integer");
          if (cleanIds.length > 20) throw new Error("boothItemIds cannot exceed 20 items per request");
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/booth/tags/fetch`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ boothItemIds: cleanIds }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `BOOTH tag fetch failed (${res.status})`);
          return data;
        },
        async bulkUpdate(payload) {
          _requirePluginPerm(manifest, "assets:write");
          if (!payload || typeof payload !== "object") {
            throw new Error("payload must be an object");
          }
          const assetIds = Array.isArray(payload.assetIds)
            ? payload.assetIds.map((x) => String(x || "").trim()).filter(Boolean)
            : [];
          if (!assetIds.length) throw new Error("assetIds must be a non-empty array");
          const cleanBody = {
            assetIds,
            dryRun: Boolean(payload.dryRun),
          };
          if (typeof payload.category === "string" && payload.category.trim()) {
            cleanBody.category = payload.category.trim();
          }
          if (payload.clearCategory === true) {
            cleanBody.clearCategory = true;
          }
          if (Array.isArray(payload.addTags)) {
            cleanBody.addTags = payload.addTags.map((t) => String(t || "").trim()).filter(Boolean);
          }
          if (Array.isArray(payload.removeTags)) {
            cleanBody.removeTags = payload.removeTags.map((t) => String(t || "").trim()).filter(Boolean);
          }
          if (Array.isArray(payload.addSupportedAvatars)) {
            cleanBody.addSupportedAvatars = payload.addSupportedAvatars.map((t) => String(t || "").trim()).filter(Boolean);
          }
          if (Array.isArray(payload.removeSupportedAvatars)) {
            cleanBody.removeSupportedAvatars = payload.removeSupportedAvatars.map((t) => String(t || "").trim()).filter(Boolean);
          }
          // 本体稼働中は専用 Tauri コマンド経由でネイティブ確認＋本体 AssetStorage へ直接アトミック反映する。
          const bridgeIpc = typeof getBridgeIpc === "function" ? getBridgeIpc() : null;
          if (bridgeIpc && typeof bridgeIpc.bulkUpdateAssetsConfirmed === "function") {
            return await bridgeIpc.bulkUpdateAssetsConfirmed(cleanBody);
          }
          const cfgRes = await _bridgeFetch(`${BRIDGE_URL}/api/config`);
          const cfgData = cfgRes.ok ? await cfgRes.json().catch(() => ({})) : {};
          const reqHeaders = { "Content-Type": "application/json" };
          if (cfgData && cfgData.libraryId) {
            reqHeaders["X-KonoAsset-Library-Id"] = String(cfgData.libraryId);
          }
          const res = await _bridgeFetch(`${BRIDGE_URL}/api/assets/bulk-update`, {
            method: "POST",
            headers: reqHeaders,
            body: JSON.stringify({ ...cleanBody, allowIfRunning: false }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const msg = data.error || data.message || `Assets bulk update failed (${res.status})`;
            throw new Error(msg);
          }
          return data;
        },
      }),
    });
  }

  window.KonoAssetsPluginAPI = Object.freeze({
    version: "1.0.0",
    getLoadedPlugins: () => Array.from(_loadedPluginIds),
  });
