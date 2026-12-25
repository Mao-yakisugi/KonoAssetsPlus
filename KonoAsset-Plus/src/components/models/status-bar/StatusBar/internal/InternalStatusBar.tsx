import { Card } from '@/components/ui/card'
import { FC } from 'react'
import { Button } from '@/components/ui/button'
import { useLocalization } from '@/hooks/use-localization'
import { usePlusI18n } from '@/lib/plus-i18n'
import { ExternalMetadataChanges } from '@/lib/bindings'
import { RefreshCw } from 'lucide-react'
import { StatusBarOptionPopover } from '../../StatusBarOptionPopover'
import { StatusBarBoxPopover } from '@/components/models/box-bar/StatusBarBoxPopover'
import { StatusBarBridgeControl } from '@/components/models/status-bar/StatusBarBridgeControl'
import { cn } from '@/lib/utils'

type Props = {
  totalAssetCount: number
  filterAppliedAssetCount?: number
  clearFilters: () => void
  externalChanges?: ExternalMetadataChanges | null
  isReloading?: boolean
  reloadError?: string | null
  onReload?: () => void
}

export const InternalStatusBar: FC<Props> = ({
  totalAssetCount,
  filterAppliedAssetCount,
  clearFilters,
  externalChanges,
  isReloading = false,
  reloadError,
  onReload,
}) => {
  const { t } = useLocalization()
  const { pt } = usePlusI18n()

  const displayAmount = filterAppliedAssetCount ?? totalAssetCount
  const hasExternalChanges = Boolean(
    externalChanges?.hasChanges && externalChanges.totalChangedCount > 0,
  )
  const externalBadgeText = hasExternalChanges
    ? externalChanges!.addedCount > 0
      ? pt('statusBar.reload.externalAdded', {
          count: externalChanges!.addedCount,
        })
      : pt('statusBar.reload.externalUpdated', {
          count: externalChanges!.totalChangedCount,
        })
    : null
  const reloadTitle = reloadError
    ? `${pt('statusBar.reload.error')}: ${reloadError}`
    : isReloading
      ? pt('statusBar.reload.loading')
      : hasExternalChanges && externalBadgeText
        ? `${externalBadgeText} — ${pt('statusBar.reload.clickToApply')}`
        : pt('statusBar.reload.tooltip')

  return (
    <div className="w-full flex flex-row p-4">
      <div className="w-full shrink min-w-0">
        <Card className="h-10 flex flex-row items-center p-0 gap-0">
          <div className="ml-1 flex items-center shrink-0 min-w-8 lg:min-w-28">
            {onReload && (
              <Button
                type="button"
                data-testid="reload-metadata-button"
                variant={hasExternalChanges ? 'default' : 'ghost'}
                size="sm"
                disabled={isReloading}
                onClick={onReload}
                title={reloadTitle}
                aria-label={reloadTitle}
                className={cn(
                  'h-8 transition-all',
                  hasExternalChanges
                    ? 'px-2.5 gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm ring-2 ring-emerald-500/40'
                    : 'w-8 px-0 text-muted-foreground hover:text-foreground',
                  reloadError &&
                    !hasExternalChanges &&
                    'text-destructive hover:text-destructive',
                )}
              >
                {hasExternalChanges && (
                  <span
                    className="h-2 w-2 rounded-full bg-white animate-pulse shrink-0"
                    aria-hidden="true"
                  />
                )}
                <RefreshCw
                  className={cn(
                    'h-4 w-4 shrink-0',
                    isReloading && 'animate-spin',
                  )}
                />
                {hasExternalChanges && externalBadgeText && (
                  <span className="text-xs font-semibold whitespace-nowrap">
                    {externalBadgeText}
                  </span>
                )}
              </Button>
            )}
          </div>
          <p className="my-auto ml-3 lg:mx-auto text-muted-foreground line-clamp-1">
            <span>
              {t('mainnavbar:total-asset-count:foretext')}
              {totalAssetCount}
              {t('mainnavbar:total-asset-count:posttext')}
            </span>
            <span className="text-card-foreground font-bold px-1 rounded-lg">
              {displayAmount}
              {t('general:count')}
            </span>
            <span>{t('mainnavbar:showing')}</span>
          </p>
          <div className="w-28 ml-auto mr-1 flex justify-end shrink-0">
            <Button
              data-testid="clear-filters"
              className={cn(
                'h-8',
                totalAssetCount === displayAmount && 'hidden',
              )}
              variant="secondary"
              onClick={clearFilters}
            >
              {t('general:clear-filter')}
            </Button>
          </div>
        </Card>
      </div>
      <div className="ml-2 flex items-center gap-1.5 shrink-0">
        <StatusBarBridgeControl />
        <StatusBarBoxPopover />
        <StatusBarOptionPopover />
      </div>
    </div>
  )
}
