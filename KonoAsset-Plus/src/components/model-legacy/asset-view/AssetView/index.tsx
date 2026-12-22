import { FC, useMemo } from 'react'
import { useAssetView } from './hook'
import { AssetViewBackground } from '../AssetViewBackground'
import { AssetGridView } from '../AssetGridView'
import { AssetListView } from '../AssetListView'
import { MemoDialog } from '@/components/models/memo-dialog/MemoDialog'
import { DependencyDialog } from '@/components/models/dependency-dialog/DependencyDialog'
import { UnitypackageSelectDialog } from '@/components/models/unitypackage-select-dialog/UnitypackageSelectDialog'
import { AssetBoxBar } from '@/components/models/box-bar/AssetBoxBar'

type Props = {
  openAddAssetDialog: () => void
  openEditAssetDialog: (assetId: string) => void
  setShowingAssetCount: (count: number) => void
}

export const AssetView: FC<Props> = ({
  openAddAssetDialog,
  openEditAssetDialog,
  setShowingAssetCount,
}) => {
  const {
    layoutDivRef,
    sortedAssetSummary,
    totalAllCount,
    displayStyle,
    background,
  } = useAssetView({
    setShowingAssetCount,
  })

  const visibleAssetIds = useMemo(
    () => sortedAssetSummary.map((a) => a.id),
    [sortedAssetSummary],
  )

  return (
    <div className="h-[calc(100vh-72px)] flex flex-col">
      <AssetBoxBar
        totalAllCount={totalAllCount}
        visibleAssetIds={visibleAssetIds}
      />
      {sortedAssetSummary.length === 0 && (
        <AssetViewBackground
          type={background}
          openDialog={openAddAssetDialog}
        />
      )}
      <div className="flex-1 min-h-0" ref={layoutDivRef}>
        {displayStyle === 'Grid' && (
          <AssetGridView
            layoutDivRef={layoutDivRef}
            sortedAssetSummary={sortedAssetSummary}
            openEditAssetDialog={openEditAssetDialog}
          />
        )}
        {displayStyle === 'List' && (
          <AssetListView
            sortedAssetSummary={sortedAssetSummary}
            openEditAssetDialog={openEditAssetDialog}
          />
        )}
      </div>

      <MemoDialog />
      <UnitypackageSelectDialog />
      <DependencyDialog />
    </div>
  )
}
