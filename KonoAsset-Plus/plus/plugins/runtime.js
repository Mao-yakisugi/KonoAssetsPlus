  const PLUGIN_ORDER_KEY = "konoassets_plus_plugin_order_v1";

  function loadPluginOrder() {
    try {
      const raw = safeJsonParse(localStorage.getItem(PLUGIN_ORDER_KEY) || "[]");
      return Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  function savePluginOrder(order) {
    try {
      localStorage.setItem(PLUGIN_ORDER_KEY, JSON.stringify(order));
    } catch {
      // Ignore storage quota errors
    }
  }

  function sortPluginsByOrder(plugins) {
    const order = loadPluginOrder();
    const rank = new Map(order.map((id, i) => [id, i]));
    return plugins
      .map((p, idx) => ({ p, idx, r: rank.has(p.id) ? rank.get(p.id) : Number.MAX_SAFE_INTEGER }))
      .sort((a, b) => (a.r !== b.r ? a.r - b.r : a.idx - b.idx))
      .map((x) => x.p);
  }

  function reorderEnabledPlugin(sourceId, targetId, position = "before") {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const activeIds = sortPluginsByOrder(
      _latestPlugins.filter((p) => p.enabled && !p.error)
    ).map((p) => p.id);
    const fromIdx = activeIds.indexOf(sourceId);
    const toIdx = activeIds.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    activeIds.splice(fromIdx, 1);
    let insertIdx = activeIds.indexOf(targetId);
    if (position === "after") insertIdx += 1;
    activeIds.splice(insertIdx, 0, sourceId);
    const prevOrder = loadPluginOrder();
    const rest = prevOrder.filter((id) => !activeIds.includes(id));
    savePluginOrder([...activeIds, ...rest]);
    renderSidebarPluginItems();
  }

  function moveEnabledPluginByDelta(pluginId, delta) {
    const activeIds = sortPluginsByOrder(
      _latestPlugins.filter((p) => p.enabled && !p.error)
    ).map((p) => p.id);
    const idx = activeIds.indexOf(pluginId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= activeIds.length) return;
    [activeIds[idx], activeIds[nextIdx]] = [activeIds[nextIdx], activeIds[idx]];
    const prevOrder = loadPluginOrder();
    const rest = prevOrder.filter((id) => !activeIds.includes(id));
    savePluginOrder([...activeIds, ...rest]);
    renderSidebarPluginItems();
  }

  const frames = new Map();
  function unloadPlugin(pluginId) {
    frames.get(pluginId)?.dispose();
    frames.delete(pluginId);
    if (themeLayers.delete(pluginId)) renderPluginTheme();
    document.querySelectorAll(`[data-kap-plugin="${CSS.escape(pluginId)}"]`).forEach((el) => el.remove());
    _pluginSettingsPanels.delete(pluginId);
    _loadedPluginIds.delete(pluginId);
  }

  async function mountSinglePlugin(p) {
    const pid = p.id;
    unloadPlugin(pid);
    _pluginRuntimeErrors.delete(pid);
    let frame;
    try {
      const readAsset = async name => {
        if (!name) return "";
        const encoded = String(name)
          .split("/")
          .map(seg => encodeURIComponent(seg))
          .join("/");
        const res = await _bridgeFetch(`${BRIDGE_URL}/api/plugins/${encodeURIComponent(pid)}/files/${encoded}`);
        if (!res.ok) throw new Error(String(res.status));
        return res.text();
      };
      frame = window.kapPluginFrame(
        p,
        createPluginAPI(p),
        BRIDGE_URL,
        getActiveUiLang,
        open => {
          _pluginSettingsPanels.set(pid, [open]);
          if (_activePlusView?.type === "plugin" && _activePlusView.pluginId === pid) {
            renderPluginDetailContent(pid);
          }
        },
        pluginFramesLayer || undefined
      );
      frames.set(pid, frame);
      const [renderer, css] = await Promise.all([readAsset(p.injects?.renderer), readAsset(p.injects?.css)]);
      if (frames.get(pid) !== frame) return;
      await frame.start(renderer, css);
      if (frames.get(pid) !== frame) return;
      _loadedPluginIds.add(pid);
    } catch (err) {
      if (frames.get(pid) !== frame) return;
      unloadPlugin(pid);
      _pluginRuntimeErrors.set(pid, err instanceof Error ? err.message : String(err));
      console.error(`[KAP Plugin] Failed to load "${pid}":`, err);
    }
  }

  let _pluginsLoadPromise = null;
  async function loadEnabledPlugins() {
    if (_pluginsLoadPromise) return _pluginsLoadPromise;
    const epoch = bridgeEpoch;
    _pluginsLoadPromise = (async () => {
      const res = await _bridgeFetch(`${BRIDGE_URL}/api/plugins`);
      if (!res.ok) throw new Error(String(res.status));
      const { plugins } = await res.json();
      if (epoch !== bridgeEpoch || !_bridgeOnline) return;
      const list = Array.isArray(plugins) ? plugins : [];
      _latestPlugins = list;
      for (const p of list) {
        if (p.enabled && !p.error && !frames.has(p.id)) await mountSinglePlugin(p);
      }
      renderSidebarPluginItems();
      if (_activePlusView?.type === "plugin") {
        renderPluginDetailContent(_activePlusView.pluginId);
      }
    })();
    try {
      return await _pluginsLoadPromise;
    } finally {
      if (epoch === bridgeEpoch) _pluginsLoadPromise = null;
    }
  }
