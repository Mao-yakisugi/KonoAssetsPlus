import { create } from 'zustand'
import { commands } from '@/lib/bindings'

export type AssetBox = {
  id: string
  name: string
  icon: string
  sortOrder: number
  aiHidden: boolean
  isR18Default: boolean
  assetCount: number
  sharedItemCount?: number
  updatedAt: string
}

export type SharedBoxItem = {
  id: number
  boxId: string
  name: string
  creator: string
  assetType: string
  category: string
  boothItemId: number | null
  boothUrl: string
  tags: string[]
  supportedAvatars: string[]
  memo: string
  addedAt: string
}

export type AssetMetaLite = {
  name: string
  creator: string
  assetType: string
  category: string
  tags: string[]
  supportedAvatars: string[]
  dependencies: string[]
  boothItemId: number | null
  boothUrl: string
  createdAt: number
  publishedAt: number | null
}

export type BoxSortMode = 'default' | 'relevance' | 'added_desc' | 'added_asc'

export type ShareBoxResult = {
  ok: boolean
  payload: Record<string, unknown>
  shareJson: string
  shareText: string
  shareCode?: string
  discordMessage?: string
  codeLength?: number
  messageLength?: number
  discordFits?: boolean
  discordLimit?: number
  compactShareCode?: string
  compactDiscordMessage?: string
  compactCodeLength?: number
  compactMessageLength?: number
  compactDiscordFits?: boolean
  recommendedShareMode?: 'code' | 'compact_code' | 'file'
  itemCount: number
  excludedSensitiveCount: number
}

export type ImportSharedBoxResult = {
  ok: boolean
  sourceKind?: 'code' | 'json' | 'text'
  mergedIntoExisting?: boolean
  box: AssetBox
  matchedCount: number
  unmatchedCount: number
  unmatchedItems: SharedBoxItem[]
}

export type ImportSharedBoxPreview = {
  ok: boolean
  sourceKind: 'code' | 'json' | 'text'
  suggestedName: string
  suggestedIcon: string
  totalCount: number
  matchedCount: number
  unmatchedCount: number
  matchedItems: Array<{
    assetId: string
    name: string
    creator: string
    boothItemId: number | null
  }>
  unmatchedItems: Array<{
    name: string
    creator: string
    boothItemId: number | null
    boothUrl: string
  }>
}

type BoxSnapshotResponse = {
  libraryId?: string
  boxes: AssetBox[]
  assetBoxMap: Record<string, string[]>
  boxAssetAddedMap?: Record<string, Record<string, string>>
  sharedBoxItems?: Record<string, SharedBoxItem[]>
  sensitiveAssetIds: string[]
  aiHiddenBoxIds: string[]
  maxNormalBoxes?: number
  normalBoxCount?: number
  r18BoxId?: string
  assetMetaMap?: Record<string, AssetMetaLite>
}


export const isExtDisabled = (): boolean => {
  if (typeof window === 'undefined') return true
  if ((window as unknown as { __KAP_NO_EXT__?: boolean }).__KAP_NO_EXT__) {
    return true
  }
  return new URLSearchParams(window.location.search).has('noext')
}

let snapshotRequest: Promise<void> | null = null

function normalizeHeaders(input?: HeadersInit): Record<string, string> {
  if (!input) return {}
  if (input instanceof Headers) {
    const out: Record<string, string> = {}
    input.forEach((value, key) => {
      out[key] = value
    })
    return out
  }
  if (Array.isArray(input)) {
    const out: Record<string, string> = {}
    for (const [key, value] of input) {
      out[key] = value
    }
    return out
  }
  return { ...input }
}

function decodeUtf8Base64(b64: string): string {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i)
  }
  return new TextDecoder('utf-8').decode(bytes)
}

async function bridgeJson<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const libraryId = useAssetBoxStore.getState().libraryId
  const extraHeaders = normalizeHeaders(options.headers)
  const method = (options.method ?? 'GET').toUpperCase()
  const headers: Record<string, string> = {
    ...(method === 'POST' && libraryId
      ? { 'X-KonoAsset-Library-Id': libraryId }
      : {}),
    ...extraHeaders,
  }
  const body =
    typeof options.body === 'string'
      ? options.body
      : options.body == null
        ? null
        : String(options.body)
  const res = await commands.localBridgeFetch(path, method, headers, body)
  if (res.status === 'error') {
    throw new Error(res.error)
  }
  const text = decodeUtf8Base64(res.data.bodyBase64)
  const data = (text ? JSON.parse(text) : {}) as T & {
    error?: string
    requiresR18Confirm?: boolean
  }
  if (res.data.status < 200 || res.data.status >= 300) {
    const err = new Error(data.error || `HTTP ${res.data.status}`) as Error & {
      requiresR18Confirm?: boolean
    }
    if (data.requiresR18Confirm) {
      err.requiresR18Confirm = true
    }
    throw err
  }
  return data
}

type AssetBoxState = {
  libraryId?: string
  available: boolean
  loading: boolean
  boxes: AssetBox[]
  assetBoxMap: Record<string, string[]>
  boxAssetAddedMap: Record<string, Record<string, string>>
  sharedBoxItems: Record<string, SharedBoxItem[]>
  assetMetaMap: Record<string, AssetMetaLite>
  sensitiveAssetIds: string[]
  aiHiddenBoxIds: string[]
  maxNormalBoxes: number
  normalBoxCount: number
  r18BoxId: string

  activeBoxId: string
  hideR18InAll: boolean
  selectionMode: boolean
  selectedAssetIds: string[]

  // 全ボックス共通の並び替え・関連検索
  boxSortMode: BoxSortMode
  boxSearchQuery: string
  relatedAnchorAssetId: string | null

  loadBoxes: (refresh?: boolean) => Promise<void>
  setActiveBoxId: (boxId: string) => void
  setHideR18InAll: (hide: boolean) => void
  toggleSelectionMode: (force?: boolean) => void
  toggleSelectAsset: (assetId: string) => void
  selectAllVisible: (assetIds: string[]) => void
  clearSelection: () => void

  setBoxSortMode: (mode: BoxSortMode) => void
  setBoxSearchQuery: (query: string) => void
  setRelatedAnchorAssetId: (assetId: string | null) => void
  clearBoxSearchAndRelated: () => void

  createBox: (input: {
    name?: string
    icon?: string
    aiHidden?: boolean
  }) => Promise<AssetBox>
  deleteBox: (boxId: string) => Promise<void>
  updateBox: (
    boxId: string,
    patch: { name?: string; icon?: string; aiHidden?: boolean },
  ) => Promise<void>
  setAssetBoxes: (assetId: string, boxIds: string[]) => Promise<void>
  addAssetsToBox: (boxId: string, assetIds: string[]) => Promise<number>
  removeAssetsFromBox: (boxId: string, assetIds: string[]) => Promise<number>
  moveAssetsToBox: (
    toBoxId: string,
    assetIds: string[],
    fromBoxId?: string,
  ) => Promise<number>
  clearBox: (boxId: string) => Promise<number>

  shareBox: (
    boxId: string,
    opts?: { includeMemo?: boolean; allowR18?: boolean },
  ) => Promise<ShareBoxResult>
  previewImportSharedBox: (input: {
    shareCode?: string
    shareJson?: string
    shareText?: string
    payload?: unknown
  }) => Promise<ImportSharedBoxPreview>
  importSharedBox: (input: {
    shareCode?: string
    shareJson?: string
    shareText?: string
    payload?: unknown
    name?: string
    icon?: string
    targetBoxId?: string
  }) => Promise<ImportSharedBoxResult>
  rematchSharedBoxItems: (
    boxId: string,
  ) => Promise<{ promotedCount: number; remainingCount: number }>
  removeSharedBoxItem: (boxId: string, itemId: number) => Promise<void>
}

// 選択配列が変わるまでカードとリストで同じ索引を使う。
let indexedSelection: string[] | undefined
let selectionIndex = new Set<string>()
export function selectAssetIdSet(state: AssetBoxState): ReadonlySet<string> {
  if (indexedSelection !== state.selectedAssetIds) {
    indexedSelection = state.selectedAssetIds
    selectionIndex = new Set(indexedSelection)
  }
  return selectionIndex
}

export const useAssetBoxStore = create<AssetBoxState>((set, get) => ({
  available: false,
  loading: false,
  boxes: [],
  assetBoxMap: {},
  boxAssetAddedMap: {},
  sharedBoxItems: {},
  assetMetaMap: {},
  sensitiveAssetIds: [],
  aiHiddenBoxIds: ['box-10'],
  maxNormalBoxes: 300,
  normalBoxCount: 0,
  r18BoxId: 'box-10',

  activeBoxId: 'all',
  hideR18InAll: false,
  selectionMode: false,
  selectedAssetIds: [],

  boxSortMode: 'default',
  boxSearchQuery: '',
  relatedAnchorAssetId: null,

  loadBoxes: (refresh = false) => {
    if (isExtDisabled()) return Promise.resolve()
    if (!refresh && snapshotRequest) return snapshotRequest
    const request: Promise<void> = Promise.resolve().then(loadSnapshot)
    snapshotRequest = request
    return request

    async function loadSnapshot() {
      set({ loading: true })
      try {
        const data = await bridgeJson<BoxSnapshotResponse>('/api/boxes', {
          signal: AbortSignal.timeout(30000),
        })
        if (snapshotRequest !== request) return
        const boxes = Array.isArray(data.boxes) ? data.boxes : []
        const switched = !!get().libraryId && get().libraryId !== data.libraryId
        const activeBoxId = switched ? 'all' : get().activeBoxId
        const activeStillExists =
          activeBoxId === 'all' || boxes.some((b) => b.id === activeBoxId)
        set({
          available: true,
          libraryId: data.libraryId,
          ...(switched ? { selectedAssetIds: [], relatedAnchorAssetId: null } : {}),
          loading: false,
          boxes,
          assetBoxMap: data.assetBoxMap || {},
          boxAssetAddedMap: data.boxAssetAddedMap || {},
          sharedBoxItems: data.sharedBoxItems || {},
          assetMetaMap: data.assetMetaMap || {},
          sensitiveAssetIds: Array.isArray(data.sensitiveAssetIds)
            ? data.sensitiveAssetIds
            : [],
          aiHiddenBoxIds: Array.isArray(data.aiHiddenBoxIds)
            ? data.aiHiddenBoxIds
            : ['box-10'],
          maxNormalBoxes: data.maxNormalBoxes ?? 300,
          normalBoxCount:
            data.normalBoxCount ?? boxes.filter((b) => !b.isR18Default).length,
          r18BoxId: data.r18BoxId || 'box-10',
          activeBoxId: activeStillExists ? activeBoxId : 'all',
        })
      } catch {
        if (snapshotRequest !== request) return
        set({ available: false, loading: false })
      } finally {
        if (snapshotRequest === request) snapshotRequest = null
      }
    }
  },

  setActiveBoxId: (boxId: string) => {
    set({ activeBoxId: boxId, selectedAssetIds: [] })
  },

  setHideR18InAll: (hide: boolean) => {
    set({ hideR18InAll: hide })
  },

  toggleSelectionMode: (force?: boolean) => {
    const next = force !== undefined ? force : !get().selectionMode
    set({ selectionMode: next, selectedAssetIds: [] })
  },

  toggleSelectAsset: (assetId: string) => {
    const prev = get().selectedAssetIds
    if (prev.includes(assetId)) {
      set({ selectedAssetIds: prev.filter((id) => id !== assetId) })
    } else {
      set({ selectedAssetIds: [...prev, assetId] })
    }
  },

  selectAllVisible: (assetIds: string[]) => {
    set({ selectedAssetIds: Array.from(new Set(assetIds)) })
  },

  clearSelection: () => {
    set({ selectedAssetIds: [] })
  },

  setBoxSortMode: (mode: BoxSortMode) => {
    set({ boxSortMode: mode })
  },

  setBoxSearchQuery: (query: string) => {
    set({ boxSearchQuery: query })
  },

  setRelatedAnchorAssetId: (assetId: string | null) => {
    set((prev) => ({
      relatedAnchorAssetId: assetId,
      boxSortMode: assetId ? 'relevance' : prev.boxSortMode,
    }))
  },

  clearBoxSearchAndRelated: () => {
    set({
      boxSearchQuery: '',
      relatedAnchorAssetId: null,
      boxSortMode: 'default',
    })
  },

  createBox: async (input) => {
    const res = await bridgeJson<{ ok: boolean; box: AssetBox }>(
      '/api/boxes/create',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      },
    )
    await get().loadBoxes(true)
    return res.box
  },

  deleteBox: async (boxId) => {
    await bridgeJson(`/api/boxes/${encodeURIComponent(boxId)}/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    if (get().activeBoxId === boxId) {
      set({ activeBoxId: 'all', selectedAssetIds: [] })
    }
    await get().loadBoxes(true)
  },

  updateBox: async (boxId, patch) => {
    await bridgeJson(`/api/boxes/${encodeURIComponent(boxId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    await get().loadBoxes(true)
  },

  setAssetBoxes: async (assetId, boxIds) => {
    await bridgeJson(`/api/assets/${encodeURIComponent(assetId)}/boxes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ boxIds }),
    })
    await get().loadBoxes(true)
  },

  addAssetsToBox: async (boxId, assetIds) => {
    if (!assetIds.length) return 0
    const res = await bridgeJson<{ addedCount: number }>(
      `/api/boxes/${encodeURIComponent(boxId)}/assets/add`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetIds }),
      },
    )
    await get().loadBoxes(true)
    return res.addedCount ?? 0
  },

  removeAssetsFromBox: async (boxId, assetIds) => {
    if (!assetIds.length) return 0
    const res = await bridgeJson<{ removedCount: number }>(
      `/api/boxes/${encodeURIComponent(boxId)}/assets/remove`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetIds }),
      },
    )
    set({ selectedAssetIds: [] })
    await get().loadBoxes(true)
    return res.removedCount ?? 0
  },

  moveAssetsToBox: async (toBoxId, assetIds, fromBoxId = '') => {
    if (!assetIds.length) return 0
    const res = await bridgeJson<{ movedCount: number }>('/api/boxes/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toBoxId, fromBoxId, assetIds }),
    })
    set({ selectedAssetIds: [] })
    await get().loadBoxes(true)
    return res.movedCount ?? 0
  },

  clearBox: async (boxId) => {
    const res = await bridgeJson<{ removedCount: number }>(
      `/api/boxes/${encodeURIComponent(boxId)}/clear`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
    )
    set({ selectedAssetIds: [] })
    await get().loadBoxes(true)
    return res.removedCount ?? 0
  },

  shareBox: async (boxId, opts = {}) => {
    return bridgeJson<ShareBoxResult>(
      `/api/boxes/${encodeURIComponent(boxId)}/share`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          includeMemo: Boolean(opts.includeMemo),
          allowR18: Boolean(opts.allowR18),
        }),
      },
    )
  },

  previewImportSharedBox: async (input) => {
    return bridgeJson<ImportSharedBoxPreview>(
      '/api/boxes/import-share/preview',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      },
    )
  },

  importSharedBox: async (input) => {
    const res = await bridgeJson<ImportSharedBoxResult>(
      '/api/boxes/import-share',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      },
    )
    await get().loadBoxes(true)
    if (res.box?.id) {
      set({ activeBoxId: res.box.id })
    }
    return res
  },

  rematchSharedBoxItems: async (boxId) => {
    const res = await bridgeJson<{
      ok: boolean
      promotedCount: number
      remainingCount: number
    }>(`/api/boxes/${encodeURIComponent(boxId)}/shared-items/rematch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    await get().loadBoxes(true)
    return {
      promotedCount: res.promotedCount ?? 0,
      remainingCount: res.remainingCount ?? 0,
    }
  },

  removeSharedBoxItem: async (boxId, itemId) => {
    await bridgeJson(
      `/api/boxes/${encodeURIComponent(boxId)}/shared-items/${itemId}/delete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
    )
    await get().loadBoxes(true)
  },
}))
