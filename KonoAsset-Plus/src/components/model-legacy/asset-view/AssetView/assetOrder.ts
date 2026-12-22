import type { AssetSummary } from '@/lib/bindings'
import type { AssetMetaLite, BoxSortMode } from '@/stores/AssetBoxStore'

export function createRelationScorer(
  anchor: AssetSummary,
  anchorMeta: AssetMetaLite | undefined,
) {
  const anchorDeps = new Set([
    ...(anchor.dependencies || []),
    ...(anchorMeta?.dependencies || []),
  ])
  const anchorNameLower = (anchor.name || '').trim().toLowerCase()
  const anchorAvatars = new Set(
    (anchorMeta?.supportedAvatars || []).map((x) => x.trim().toLowerCase()),
  )
  const anchorCreator = (anchor.creator || '').trim().toLowerCase()
  const anchorTags = new Set(
    (anchorMeta?.tags || []).map((x) => x.trim().toLowerCase()),
  )
  const anchorCat = (anchorMeta?.category || '').trim().toLowerCase()

  return (asset: AssetSummary, meta: AssetMetaLite | undefined) => {
    if (asset.id === anchor.id) return 1000

    let score = 0
    if (
      anchorDeps.has(asset.id) ||
      asset.dependencies?.includes(anchor.id) ||
      meta?.dependencies?.includes(anchor.id)
    ) {
      score += 80
    }

    const assetNameLower = (asset.name || '').trim().toLowerCase()
    const assetAvatars = new Set(
      (meta?.supportedAvatars || []).map((x) => x.trim().toLowerCase()),
    )

    if (anchorNameLower && assetAvatars.has(anchorNameLower)) score += 70
    if (assetNameLower && anchorAvatars.has(assetNameLower)) score += 70
    for (const av of assetAvatars) {
      if (av && anchorAvatars.has(av)) score += 45
    }

    const assetCreator = (asset.creator || '').trim().toLowerCase()
    if (anchorCreator && assetCreator && anchorCreator === assetCreator) {
      score += 30
    }

    for (const tg of meta?.tags || []) {
      const l = tg.trim().toLowerCase()
      if (l && anchorTags.has(l)) score += 20
    }

    const assetCat = (meta?.category || '').trim().toLowerCase()
    if (anchorCat && assetCat && anchorCat === assetCat) {
      score += 10
    }

    return score
  }
}

export function sortAssets(
  list: AssetSummary[],
  mode: BoxSortMode,
  activeAddedMap: Record<string, string>,
  assetMetaMap: Record<string, AssetMetaLite>,
  scores?: ReadonlyMap<string, number>,
) {
  if (mode === 'default' || list.length < 2) return list

  const getAddedTimestamp = (asset: AssetSummary, fallbackIdx: number) => {
    const boxAdded = activeAddedMap[asset.id]
    if (boxAdded) {
      const parsed = Date.parse(boxAdded)
      if (!Number.isNaN(parsed)) return parsed
    }
    const createdAt = assetMetaMap[asset.id]?.createdAt
    if (typeof createdAt === 'number' && createdAt > 0) return createdAt
    return fallbackIdx
  }

  const relevance = mode === 'relevance'
  const indexed = list.map((asset, idx) => {
    const meta = assetMetaMap[asset.id]
    const score = relevance
      ? (scores?.get(asset.id) ??
        (meta?.tags.length || 0) +
          (meta?.supportedAvatars.length || 0) +
          (asset.dependencies?.length || 0))
      : 0
    return { asset, score, added: getAddedTimestamp(asset, idx) }
  })
  const direction = mode === 'added_asc' ? 1 : -1
  indexed.sort((a, b) => b.score - a.score || direction * (a.added - b.added))
  return indexed.map((item) => item.asset)
}
