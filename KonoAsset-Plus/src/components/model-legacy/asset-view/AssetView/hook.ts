import { AssetSummary } from '@/lib/bindings'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAssetSummaryViewStore } from '@/stores/AssetSummaryViewStore'
import { useShallow } from 'zustand/react/shallow'
import { useAssetFilterStore } from '@/stores/AssetFilterStore'
import { AssetMetaLite, useAssetBoxStore } from '@/stores/AssetBoxStore'
import { createRelationScorer, sortAssets } from './assetOrder'

type Props = {
  setShowingAssetCount: (count: number) => void
}

type ReturnProps = {
  layoutDivRef: React.RefObject<HTMLDivElement | null>
  sortedAssetSummary: AssetSummary[]
  totalAllCount: number
  displayStyle: 'Grid' | 'List'
  background: 'NoAssets' | 'NoResults'
}

function computeQueryRelevance(
  asset: AssetSummary,
  meta: AssetMetaLite | undefined,
  tokens: string[],
): number {
  if (tokens.length === 0) return 0
  const name = (asset.name || '').toLowerCase()
  const creator = (asset.creator || '').toLowerCase()
  const category = (meta?.category || '').toLowerCase()
  const tags = (meta?.tags || []).map((t) => t.toLowerCase())
  const avatars = (meta?.supportedAvatars || []).map((a) => a.toLowerCase())
  const boothId = String(asset.boothItemId ?? meta?.boothItemId ?? '')

  let total = 0
  for (const tok of tokens) {
    let score = 0
    if (name === tok) score += 120
    else if (name.startsWith(tok)) score += 90
    else if (name.includes(tok)) score += 60

    if (creator === tok) score += 70
    else if (creator.includes(tok)) score += 45

    if (avatars.some((av) => av === tok)) score += 65
    else if (avatars.some((av) => av.includes(tok))) score += 45

    if (tags.some((tg) => tg === tok)) score += 55
    else if (tags.some((tg) => tg.includes(tok))) score += 35

    if (category && category.includes(tok)) score += 25
    if (boothId && boothId === tok) score += 100

    if (score === 0) return 0 // AND semantics for multi-word search
    total += score
  }
  return total
}

export const useAssetView = ({ setShowingAssetCount }: Props): ReturnProps => {
  const layoutDivRef = useRef<HTMLDivElement | null>(null)

  const {
    sortedAssetSummaries,
    reverseOrder,
    displayStyle,
    refreshAssetSummaries,
  } = useAssetSummaryViewStore(
    useShallow((state) => {
      return {
        sortedAssetSummaries: state.sortedAssetSummaries,
        reverseOrder: state.reverseOrder,
        displayStyle: state.displayStyle,
        refreshAssetSummaries: state.refreshAssetSummaries,
      }
    }),
  )

  const {
    available: boxAvailable,
    activeBoxId,
    assetBoxMap,
    boxAssetAddedMap,
    assetMetaMap,
    sensitiveAssetIds,
    hideR18InAll,
    boxSortMode,
    boxSearchQuery,
    relatedAnchorAssetId,
    loadBoxes,
  } = useAssetBoxStore(
    useShallow((s) => ({
      available: s.available,
      activeBoxId: s.activeBoxId,
      assetBoxMap: s.assetBoxMap,
      boxAssetAddedMap: s.boxAssetAddedMap,
      assetMetaMap: s.assetMetaMap,
      sensitiveAssetIds: s.sensitiveAssetIds,
      hideR18InAll: s.hideR18InAll,
      boxSortMode: s.boxSortMode,
      boxSearchQuery: s.boxSearchQuery,
      relatedAnchorAssetId: s.relatedAnchorAssetId,
      loadBoxes: s.loadBoxes,
    })),
  )

  useEffect(() => {
    refreshAssetSummaries()
    void loadBoxes()
    let reconnecting = false
    const onBridgeOffline = () => {
      reconnecting = true
    }
    const onBridgeOnline = () => {
      if (reconnecting || !useAssetBoxStore.getState().available) {
        void loadBoxes(reconnecting)
      }
      reconnecting = false
    }
    const onTargetChanged = () => {
      void loadBoxes(true)
    }
    window.addEventListener('kap:bridge-online', onBridgeOnline)
    window.addEventListener('kap:bridge-offline', onBridgeOffline)
    window.addEventListener('kap:bridge-target-changed', onTargetChanged)
    return () => {
      window.removeEventListener('kap:bridge-online', onBridgeOnline)
      window.removeEventListener('kap:bridge-offline', onBridgeOffline)
      window.removeEventListener('kap:bridge-target-changed', onTargetChanged)
    }
  }, [refreshAssetSummaries, loadBoxes])

  const filteredIds = useAssetFilterStore((state) => state.filteredIds)

  const baseFilteredSortedAssetSummaries = useMemo(() => {
    if (filteredIds === null) {
      return reverseOrder
        ? [...sortedAssetSummaries].reverse()
        : sortedAssetSummaries
    }

    const filteredIdSet = new Set(filteredIds)
    const filterApplied = sortedAssetSummaries.filter((asset) =>
      filteredIdSet.has(asset.id),
    )

    return reverseOrder ? filterApplied.reverse() : filterApplied
  }, [filteredIds, reverseOrder, sortedAssetSummaries])

  const filterAppliedSortedAssetSummaries = useMemo(() => {
    let list = baseFilteredSortedAssetSummaries

    // 1. ボックス別フィルタ（すべて / 通常ボックス / R-18別枠）
    if (boxAvailable) {
      if (activeBoxId && activeBoxId !== 'all') {
        list = list.filter((asset) => {
          const boxes = assetBoxMap[asset.id] || []
          return boxes.includes(activeBoxId)
        })
      } else if (hideR18InAll && sensitiveAssetIds.length > 0) {
        const hiddenSet = new Set(sensitiveAssetIds)
        list = list.filter((asset) => !hiddenSet.has(asset.id))
      }
    }

    // 2. 全ボックス共通：関連検索キーワード & 基準アセット関連絞り込み
    const tokens = boxSearchQuery
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
    const anchorSummary = relatedAnchorAssetId
      ? sortedAssetSummaries.find((a) => a.id === relatedAnchorAssetId)
      : undefined
    const anchorMeta = relatedAnchorAssetId
      ? assetMetaMap[relatedAnchorAssetId]
      : undefined

    const relationScore = anchorSummary
      ? createRelationScorer(anchorSummary, anchorMeta)
      : undefined
    const scoreMap =
      boxSortMode === 'relevance' && (tokens.length || relationScore)
        ? new Map<string, number>()
        : undefined

    if (tokens.length > 0 || relationScore) {
      const matched: AssetSummary[] = []
      for (const asset of list) {
        const meta = assetMetaMap[asset.id]
        let score = 0
        if (tokens.length > 0) {
          const qScore = computeQueryRelevance(asset, meta, tokens)
          if (qScore <= 0) continue
          score += qScore
        }
        if (relationScore) {
          const rScore = relationScore(asset, meta)
          if (rScore <= 0) continue
          score += rScore
        }
        scoreMap?.set(asset.id, score)
        matched.push(asset)
      }
      list = matched
    }

    // 3. 全ボックス共通：関連順 / 追加順（新しい順） / 古い順
    if (boxSortMode === 'default') {
      return list
    }

    const activeAddedMap =
      activeBoxId && activeBoxId !== 'all'
        ? boxAssetAddedMap[activeBoxId] || {}
        : {}

    return sortAssets(list, boxSortMode, activeAddedMap, assetMetaMap, scoreMap)
  }, [
    boxAvailable,
    activeBoxId,
    assetBoxMap,
    boxAssetAddedMap,
    assetMetaMap,
    hideR18InAll,
    sensitiveAssetIds,
    boxSortMode,
    boxSearchQuery,
    relatedAnchorAssetId,
    sortedAssetSummaries,
    baseFilteredSortedAssetSummaries,
  ])

  const [prevShowingAssetCount, setPrevShowingAssetCount] = useState(-1)
  if (prevShowingAssetCount !== filterAppliedSortedAssetSummaries.length) {
    setShowingAssetCount(filterAppliedSortedAssetSummaries.length)
    setPrevShowingAssetCount(filterAppliedSortedAssetSummaries.length)
  }

  return {
    layoutDivRef,
    sortedAssetSummary: filterAppliedSortedAssetSummaries,
    totalAllCount: baseFilteredSortedAssetSummaries.length,
    displayStyle: displayStyle === 'List' ? 'List' : 'Grid',
    background: sortedAssetSummaries.length === 0 ? 'NoAssets' : 'NoResults',
  }
}
