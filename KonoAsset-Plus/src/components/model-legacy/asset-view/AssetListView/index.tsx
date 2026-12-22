import { AssetSummary } from '@/lib/bindings'
import { SlimAssetDetail } from '../../SlimAssetDetail'
import { AssetCardOpenButton } from '../../action-buttons/AssetCardOpenButton'
import { Button } from '@/components/ui/button'
import { NotebookText } from 'lucide-react'
import { RowVirtualScroll } from '@/components/ui/virtual-scroll'
import { useMemoDialogStore } from '@/stores/dialogs/MemoDialogStore'
import { AssetCardMeatballMenu } from '@/components/models/asset-card/AssetCardMeatballMenu'
import { AssetQuickBoxButton } from '@/components/models/box-bar/AssetQuickBoxButton'
import { selectAssetIdSet, useAssetBoxStore } from '@/stores/AssetBoxStore'
import { usePlusI18n } from '@/lib/plus-i18n'

type Props = {
  sortedAssetSummary: AssetSummary[]
  openEditAssetDialog: (assetId: string) => void
}

export const AssetListView = ({
  sortedAssetSummary,
  openEditAssetDialog,
}: Props) => {
  const { pt } = usePlusI18n()
  const openMemoDialog = useMemoDialogStore((state) => state.open)
  const selectionMode = useAssetBoxStore((s) => s.selectionMode)
  const selectedAssetIds = useAssetBoxStore(selectAssetIdSet)
  const toggleSelectAsset = useAssetBoxStore((s) => s.toggleSelectAsset)

  const renderAssetItem = (asset: AssetSummary) => (
    <SlimAssetDetail key={asset.id} asset={asset}>
      <div className="flex flex-row items-center gap-2">
        {selectionMode && (
          <input
            type="checkbox"
            checked={selectedAssetIds.has(asset.id)}
            onChange={() => toggleSelectAsset(asset.id)}
            aria-label={pt('card.selectAria', { name: asset.name })}
            className="size-4 accent-primary cursor-pointer"
            data-kap-select-asset={asset.id}
          />
        )}
        <AssetQuickBoxButton assetId={asset.id} assetName={asset.name} />
        {asset.hasMemo && (
          <Button
            variant="outline"
            className="h-8 w-8"
            onClick={() => openMemoDialog(asset.id)}
          >
            <NotebookText />
          </Button>
        )}
        <AssetCardOpenButton
          id={asset.id}
          displayOpenButtonText
          hasDependencies={asset.dependencies.length > 0}
        />
        <AssetCardMeatballMenu
          id={asset.id}
          boothItemID={asset.boothItemId ?? undefined}
          openEditAssetDialog={() => openEditAssetDialog(asset.id)}
        />
      </div>
    </SlimAssetDetail>
  )

  return (
    <div className="h-full">
      <RowVirtualScroll
        items={sortedAssetSummary}
        renderItem={renderAssetItem}
        estimateSize={74}
        overscan={10}
        className="h-full"
        innerDivClassName="pb-24"
      />
    </div>
  )
}
