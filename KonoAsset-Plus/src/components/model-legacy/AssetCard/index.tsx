import { useLocalization } from '@/hooks/use-localization'
import { Card, CardContent, CardTitle } from '@/components/ui/card'
import { RefObject, useCallback } from 'react'
import { AssetSummary } from '@/lib/bindings'
import { AssetCardOpenButton } from '@/components/model-legacy/action-buttons/AssetCardOpenButton'
import { Button } from '@/components/ui/button'
import { NotebookText, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAssetSummaryViewStore } from '@/stores/AssetSummaryViewStore'
import { useAssetFilterStore } from '@/stores/AssetFilterStore'
import { AssetCardTypeBadge } from '@/components/models/asset-card/AssetCardTypeBadge'
import { useMemoDialogStore } from '@/stores/dialogs/MemoDialogStore'
import { AssetCardMeatballMenu } from '@/components/models/asset-card/AssetCardMeatballMenu'
import { SquareImage } from '@/components/models/square-image/SquareImage'
import { AssetQuickBoxButton } from '@/components/models/box-bar/AssetQuickBoxButton'
import { selectAssetIdSet, useAssetBoxStore } from '@/stores/AssetBoxStore'
import { usePlusI18n } from '@/lib/plus-i18n'

type Props = {
  asset: AssetSummary
  ref?: RefObject<HTMLDivElement | null>
  openEditAssetDialog: (assetId: string) => void
}

export const AssetCard = ({ asset, ref, openEditAssetDialog }: Props) => {
  const { t } = useLocalization()
  const { pt } = usePlusI18n()
  const updateFilter = useAssetFilterStore((state) => state.updateFilter)
  const displayStyle = useAssetSummaryViewStore((state) => state.displayStyle)
  const selectionMode = useAssetBoxStore((s) => s.selectionMode)
  const selected = useAssetBoxStore((s) => selectAssetIdSet(s).has(asset.id))
  const toggleSelectAsset = useAssetBoxStore((s) => s.toggleSelectAsset)
  const relatedAnchorAssetId = useAssetBoxStore((s) => s.relatedAnchorAssetId)
  const setRelatedAnchorAssetId = useAssetBoxStore(
    (s) => s.setRelatedAnchorAssetId,
  )
  const isRelatedAnchor = relatedAnchorAssetId === asset.id

  const openMemoDialog = useMemoDialogStore((state) => state.open)

  const onShopNameClicked = useCallback(() => {
    updateFilter({
      text: {
        mode: 'advanced',
        advancedCreatorQuery: asset.creator,
      },
    })
  }, [updateFilter, asset.creator])

  return (
    <Card
      className={cn(
        'w-full bg-card m-1 py-0 relative',
        selectionMode && 'cursor-pointer',
        selectionMode && selected && 'ring-2 ring-primary',
      )}
      ref={ref}
      data-asset-id={asset.id}
      onClick={() => {
        if (selectionMode) toggleSelectAsset(asset.id)
      }}
    >
      {selectionMode && (
        <label
          className="absolute top-2.5 left-2.5 z-10 inline-flex items-center justify-center size-6 rounded-md bg-background/90 border border-border shadow-xs cursor-pointer"
          onClick={(e) => e.stopPropagation()}
        >
          <input
            type="checkbox"
            checked={selected}
            onChange={() => toggleSelectAsset(asset.id)}
            aria-label={pt('card.selectAria', { name: asset.name })}
            className="size-4 accent-primary cursor-pointer"
            data-kap-select-asset={asset.id}
          />
        </label>
      )}
      <CardContent className="size-full p-4 flex flex-col">
        <div className="size-full shrink mb-2">
          <SquareImage
            assetType={asset.assetType}
            filename={asset.imageFilename ?? undefined}
          />
          <div className="mt-2 w-full min-w-0 flex flex-col gap-1.5">
            <div className="flex items-center gap-1 min-h-8 shrink-0">
              <Button
                type="button"
                variant={isRelatedAnchor ? 'default' : 'outline'}
                size="sm"
                className="size-8 p-0 shrink-0"
                title={pt('card.relatedBtnTitle')}
                data-kap-related-btn={asset.id}
                onClick={(e) => {
                  e.stopPropagation()
                  setRelatedAnchorAssetId(isRelatedAnchor ? null : asset.id)
                }}
              >
                <Sparkles className="size-3.5" />
              </Button>
              <AssetQuickBoxButton assetId={asset.id} assetName={asset.name} />
              {asset.hasMemo && (
                <Button
                  aria-label={t('general:memo')}
                  variant="outline"
                  className="size-8 shrink-0"
                  onClick={() => openMemoDialog(asset.id)}
                >
                  <NotebookText />
                </Button>
              )}
            </div>
            <div className="flex items-center w-full min-w-0 min-h-[22px]">
              <AssetCardTypeBadge
                type={asset.assetType}
                className="w-fit max-w-full"
                onClick={() => updateFilter({ assetType: asset.assetType })}
              />
            </div>
          </div>
          <CardTitle
            className={cn(
              'text-lg mt-2 wrap-break-word whitespace-pre-wrap line-clamp-2',
              displayStyle === 'GridSmall' && 'text-base',
            )}
          >
            {asset.name}
          </CardTitle>
          <p
            className="text-sm font-normal select-text cursor-pointer text-muted-foreground truncate"
            onClick={onShopNameClicked}
          >
            {asset.creator}
          </p>
        </div>
        <div className="flex flex-row w-full mt-2 space-x-2 shrink-0">
          <AssetCardOpenButton
            id={asset.id}
            hasDependencies={asset.dependencies.length > 0}
            displayOpenButtonText={displayStyle !== 'GridSmall'}
          />
          <AssetCardMeatballMenu
            id={asset.id}
            boothItemID={asset.boothItemId ?? undefined}
            openEditAssetDialog={() => {
              openEditAssetDialog(asset.id)
            }}
          />
        </div>
      </CardContent>
    </Card>
  )
}
