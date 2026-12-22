import { FC, useCallback } from 'react'
import { useAssetSummaryViewStore } from '@/stores/AssetSummaryViewStore'
import { useAssetFilterStore } from '@/stores/AssetFilterStore'
import { useAssetBoxStore } from '@/stores/AssetBoxStore'
import { InternalStatusBar } from './internal'

type Props = {
  filterAppliedAssetCount?: number
}

export const StatusBar: FC<Props> = ({ filterAppliedAssetCount }) => {
  const clearFilters = useAssetFilterStore((state) => state.clearFilters)
  const clearBoxSearchAndRelated = useAssetBoxStore(
    (s) => s.clearBoxSearchAndRelated,
  )
  const sortedAssetSummaries = useAssetSummaryViewStore(
    (state) => state.sortedAssetSummaries,
  )

  const handleClearAll = useCallback(() => {
    clearFilters()
    clearBoxSearchAndRelated()
  }, [clearFilters, clearBoxSearchAndRelated])

  return (
    <InternalStatusBar
      totalAssetCount={sortedAssetSummaries.length}
      filterAppliedAssetCount={filterAppliedAssetCount}
      clearFilters={handleClearAll}
    />
  )
}
