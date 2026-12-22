import { FC } from 'react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  ArrowDownAz,
  ChevronDown,
  Minus,
  Proportions,
  Search,
  Sparkles,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { StatusBarOptionLayoutSection } from '../../StatusBarOptionLayoutSection'
import { StatusBarOptionSortSection } from '../../StatusBarOptionSortSection'
import { useAssetBoxStore } from '@/stores/AssetBoxStore'
import { useAssetSummaryViewStore } from '@/stores/AssetSummaryViewStore'
import { cn } from '@/lib/utils'
import { usePlusI18n } from '@/lib/plus-i18n'

type Props = {
  displayLayoutValue: string
  sortValue: string
  setSort: (value: string) => void
  setDisplayLayout: (value: string) => void
}

export const InternalStatusBarOptionPopover: FC<Props> = ({
  displayLayoutValue,
  sortValue,
  setSort,
  setDisplayLayout,
}) => {
  const { pt } = usePlusI18n()
  const boxAvailable = useAssetBoxStore((s) => s.available)
  const boxSortMode = useAssetBoxStore((s) => s.boxSortMode)
  const boxSearchQuery = useAssetBoxStore((s) => s.boxSearchQuery)
  const relatedAnchorAssetId = useAssetBoxStore((s) => s.relatedAnchorAssetId)
  const setBoxSortMode = useAssetBoxStore((s) => s.setBoxSortMode)
  const setBoxSearchQuery = useAssetBoxStore((s) => s.setBoxSearchQuery)
  const setRelatedAnchorAssetId = useAssetBoxStore(
    (s) => s.setRelatedAnchorAssetId,
  )
  const clearBoxSearchAndRelated = useAssetBoxStore(
    (s) => s.clearBoxSearchAndRelated,
  )
  const sortedAssetSummaries = useAssetSummaryViewStore(
    (s) => s.sortedAssetSummaries,
  )

  const hasCustomFilter =
    Boolean(boxSearchQuery.trim()) ||
    Boolean(relatedAnchorAssetId) ||
    boxSortMode !== 'default'

  const handleSortWithReset = (val: string) => {
    setBoxSortMode('default')
    setSort(val)
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className={cn(
            'h-10 flex flex-row text-muted-foreground',
            hasCustomFilter && 'border-primary/60 text-foreground',
          )}
          data-testid="status-bar-option-popover-trigger"
        >
          <div className="flex flex-row items-center">
            <Proportions className="size-6" />
            <Minus className="rotate-90 size-6" />
            <ArrowDownAz className="size-6" />
          </div>
          <ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-fit mr-2 p-2.5 flex flex-col gap-2.5 bg-popover shadow-md"
        data-kap-sort-related-popover="true"
      >
        <div
          className="flex flex-col gap-2 pb-2 border-b border-border"
          data-kap-box-search-section="true"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold flex items-center gap-1.5">
              <Sparkles className="size-3.5 text-primary" />
              <span>{pt('sortPopover.heading')}</span>
            </span>
            {hasCustomFilter && (
              <button
                type="button"
                onClick={clearBoxSearchAndRelated}
                className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5 cursor-pointer"
                data-kap-popover-clear-search="true"
              >
                <X className="size-3" />
                <span>{pt('sortPopover.reset')}</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1">
            <Button
              type="button"
              size="sm"
              variant={boxSortMode === 'relevance' ? 'default' : 'outline'}
              className="h-7 px-2 text-xs"
              onClick={() => setBoxSortMode('relevance')}
              data-kap-sort-relevance="true"
            >
              {pt('sortPopover.relevance')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={boxSortMode === 'added_desc' ? 'default' : 'outline'}
              className="h-7 px-2 text-xs"
              onClick={() => {
                setBoxSortMode('added_desc')
                setSort('CreatedAtDesc')
              }}
              data-kap-sort-added-desc="true"
            >
              {pt('sortPopover.addedDesc')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={boxSortMode === 'added_asc' ? 'default' : 'outline'}
              className="h-7 px-2 text-xs"
              onClick={() => {
                setBoxSortMode('added_asc')
                setSort('CreatedAtAsc')
              }}
              data-kap-sort-added-asc="true"
            >
              {pt('sortPopover.addedAsc')}
            </Button>
          </div>

          <div className="relative">
            <Search className="size-3.5 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={boxSearchQuery}
              onChange={(e) => {
                const v = e.target.value
                setBoxSearchQuery(v)
                if (v.trim() && boxSortMode === 'default') {
                  setBoxSortMode('relevance')
                }
              }}
              placeholder={pt('sortPopover.searchPlaceholder')}
              className="w-full h-7 pl-7 pr-6 rounded-md border border-border bg-background text-xs"
              data-kap-box-search-input="true"
            />
            {boxSearchQuery && (
              <button
                type="button"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                onClick={() => setBoxSearchQuery('')}
              >
                <X className="size-3" />
              </button>
            )}
          </div>

          {boxAvailable && sortedAssetSummaries.length > 0 && (
            <div className="flex items-center gap-1.5">
              <select
                value={relatedAnchorAssetId || ''}
                onChange={(e) =>
                  setRelatedAnchorAssetId(e.target.value || null)
                }
                aria-label={pt('sortPopover.relatedAria')}
                className="flex-1 h-7 rounded-md border border-border bg-background px-2 text-xs max-w-[300px]"
                data-kap-related-anchor-select="true"
              >
                <option value="">{pt('sortPopover.relatedPlaceholder')}</option>
                {sortedAssetSummaries.slice(0, 300).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}（{a.creator}）
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="flex flex-row">
          <StatusBarOptionLayoutSection
            value={displayLayoutValue}
            setValue={setDisplayLayout}
          />
          <Separator orientation="vertical" className="h-52 mx-2 my-auto" />
          <StatusBarOptionSortSection
            value={boxSortMode === 'default' ? sortValue : ''}
            setValue={handleSortWithReset}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}
