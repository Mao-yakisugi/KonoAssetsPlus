import { FC, useMemo, useState } from 'react'
import { useAssetBoxStore } from '@/stores/AssetBoxStore'
import { Button } from '@/components/ui/button'
import {
  ExternalLink,
  FolderInput,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { usePlusI18n } from '@/lib/plus-i18n'

const LEGACY_DEFAULT_BOX_ICONS = new Set(['📦', '🔞', '🎁'])

function formatBoxPrefix(icon?: string): string {
  const trimmed = (icon || '').trim()
  if (!trimmed || LEGACY_DEFAULT_BOX_ICONS.has(trimmed)) return ''
  return `${trimmed} `
}

type Props = {
  totalAllCount: number
  visibleAssetIds: string[]
}

export const AssetBoxBar: FC<Props> = ({ visibleAssetIds }) => {
  const { pt } = usePlusI18n()
  const available = useAssetBoxStore((s) => s.available)
  const boxes = useAssetBoxStore((s) => s.boxes)
  const activeBoxId = useAssetBoxStore((s) => s.activeBoxId)
  const selectionMode = useAssetBoxStore((s) => s.selectionMode)
  const selectedAssetIds = useAssetBoxStore((s) => s.selectedAssetIds)
  const boxSortMode = useAssetBoxStore((s) => s.boxSortMode)
  const boxSearchQuery = useAssetBoxStore((s) => s.boxSearchQuery)
  const relatedAnchorAssetId = useAssetBoxStore((s) => s.relatedAnchorAssetId)
  const assetMetaMap = useAssetBoxStore((s) => s.assetMetaMap)
  const sharedBoxItems = useAssetBoxStore((s) => s.sharedBoxItems)

  const toggleSelectionMode = useAssetBoxStore((s) => s.toggleSelectionMode)
  const selectAllVisible = useAssetBoxStore((s) => s.selectAllVisible)
  const clearSelection = useAssetBoxStore((s) => s.clearSelection)
  const addAssetsToBox = useAssetBoxStore((s) => s.addAssetsToBox)
  const moveAssetsToBox = useAssetBoxStore((s) => s.moveAssetsToBox)
  const removeAssetsFromBox = useAssetBoxStore((s) => s.removeAssetsFromBox)
  const clearBoxSearchAndRelated = useAssetBoxStore(
    (s) => s.clearBoxSearchAndRelated,
  )
  const rematchSharedBoxItems = useAssetBoxStore(
    (s) => s.rematchSharedBoxItems,
  )
  const removeSharedBoxItem = useAssetBoxStore((s) => s.removeSharedBoxItem)

  const [targetBoxId, setTargetBoxId] = useState('box-1')
  const [statusMessage, setStatusMessage] = useState('')
  const [showSharedItems, setShowSharedItems] = useState(true)

  const normalBoxes = useMemo(
    () => boxes.filter((b) => !b.isR18Default),
    [boxes],
  )
  const r18Box = useMemo(
    () => boxes.find((b) => b.isR18Default) || null,
    [boxes],
  )

  if (!available || boxes.length === 0) return null

  const activeBox = boxes.find((b) => b.id === activeBoxId) || null
  const activeSharedItems =
    activeBoxId !== 'all' ? sharedBoxItems[activeBoxId] || [] : []
  const hasActiveSearchOrRelated =
    Boolean(boxSearchQuery.trim()) ||
    Boolean(relatedAnchorAssetId) ||
    boxSortMode !== 'default'

  if (
    !selectionMode &&
    !hasActiveSearchOrRelated &&
    activeSharedItems.length === 0 &&
    !statusMessage
  ) {
    return null
  }

  const effectiveTargetBoxId = boxes.some((b) => b.id === targetBoxId)
    ? targetBoxId
    : boxes[0]?.id || 'box-1'

  const flash = (msg: string) => {
    setStatusMessage(msg)
    window.setTimeout(() => {
      setStatusMessage((prev) => (prev === msg ? '' : prev))
    }, 3200)
  }

  const handleBulkAdd = async () => {
    if (!selectedAssetIds.length) return
    const dst = boxes.find((b) => b.id === effectiveTargetBoxId)
    const count = await addAssetsToBox(effectiveTargetBoxId, selectedAssetIds)
    flash(
      pt('auxBar.flashBulkAdd', {
        dst: dst?.name || effectiveTargetBoxId,
        total: selectedAssetIds.length,
        added: count,
      }),
    )
  }

  const handleBulkMove = async () => {
    if (!selectedAssetIds.length) return
    const dst = boxes.find((b) => b.id === effectiveTargetBoxId)
    const moved = await moveAssetsToBox(
      effectiveTargetBoxId,
      selectedAssetIds,
      activeBoxId === 'all' ? '' : activeBoxId,
    )
    flash(
      pt('auxBar.flashBulkMove', {
        dst: dst?.name || effectiveTargetBoxId,
        count: moved,
      }),
    )
  }

  const handleBulkRemove = async () => {
    if (!activeBox || !selectedAssetIds.length) return
    const ok = window.confirm(
      pt('auxBar.confirmBulkRemove', {
        count: selectedAssetIds.length,
        name: activeBox.name,
      }),
    )
    if (!ok) return
    const removed = await removeAssetsFromBox(activeBox.id, selectedAssetIds)
    flash(
      pt('auxBar.flashBulkRemove', {
        name: activeBox.name,
        count: removed,
      }),
    )
  }

  const anchorName = relatedAnchorAssetId
    ? assetMetaMap[relatedAnchorAssetId]?.name || relatedAnchorAssetId
    : ''

  const sortLabel =
    boxSortMode === 'relevance'
      ? pt('sortPopover.relevance')
      : boxSortMode === 'added_desc'
        ? pt('auxBar.sortAddedDesc')
        : boxSortMode === 'added_asc'
          ? pt('sortPopover.addedAsc')
          : ''

  return (
    <div
      className="px-4 pb-2 shrink-0 flex flex-col gap-1.5"
      data-kap-box-aux-bar="true"
    >
      {hasActiveSearchOrRelated && (
        <div
          className="flex flex-wrap items-center gap-2 px-2.5 py-1 rounded-md bg-primary/10 border border-primary/25 text-xs"
          data-kap-active-search-banner="true"
        >
          {sortLabel && (
            <span className="inline-flex items-center gap-1 font-medium text-primary">
              <Sparkles className="size-3.5" />
              <span>{pt('auxBar.sortLabel', { label: sortLabel })}</span>
            </span>
          )}
          {boxSearchQuery.trim() && (
            <span className="inline-flex items-center gap-1 text-foreground">
              <Search className="size-3" />
              <span>{pt('auxBar.searchLabel', { q: boxSearchQuery.trim() })}</span>
            </span>
          )}
          {relatedAnchorAssetId && (
            <span className="inline-flex items-center gap-1 text-foreground">
              <span>{pt('auxBar.anchorLabel', { name: anchorName })}</span>
            </span>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs ml-auto gap-1"
            onClick={clearBoxSearchAndRelated}
            data-kap-clear-box-search-btn="true"
          >
            <X className="size-3" />
            <span>{pt('auxBar.clear')}</span>
          </Button>
        </div>
      )}

      {selectionMode && (
        <div
          className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 rounded-md bg-muted/70 border border-border text-xs"
          data-kap-bulk-toolbar="true"
        >
          <span className="font-semibold">
            {pt('auxBar.selectedCount', { count: selectedAssetIds.length })}
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs"
            onClick={() => selectAllVisible(visibleAssetIds)}
          >
            {pt('auxBar.selectAll')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs"
            onClick={clearSelection}
          >
            {pt('auxBar.clearSelection')}
          </Button>

          <div className="flex items-center gap-1.5 ml-auto flex-wrap">
            <select
              value={effectiveTargetBoxId}
              onChange={(e) => setTargetBoxId(e.target.value)}
              className="h-7 rounded-md border border-border bg-background px-2 text-xs max-w-[190px]"
              aria-label={pt('auxBar.targetBoxAria')}
              data-kap-bulk-target-select="true"
            >
              <optgroup label={pt('auxBar.normalBoxesGroup')}>
                {normalBoxes.map((b) => (
                  <option key={b.id} value={b.id}>
                    {formatBoxPrefix(b.icon)}
                    {b.name}
                    {b.aiHidden ? pt('auxBar.aiHiddenTag') : ''}
                  </option>
                ))}
              </optgroup>
              {r18Box && (
                <optgroup label={pt('auxBar.separateGroup')}>
                  <option value={r18Box.id}>
                    {formatBoxPrefix(r18Box.icon)}
                    {r18Box.name}
                    {pt('auxBar.separateTag')}
                  </option>
                </optgroup>
              )}
            </select>

            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7 px-2.5 text-xs gap-1"
              disabled={selectedAssetIds.length === 0}
              onClick={handleBulkAdd}
              data-kap-bulk-add-btn="true"
            >
              <Plus className="size-3.5" />
              <span>{pt('auxBar.bulkAdd')}</span>
            </Button>

            <Button
              type="button"
              size="sm"
              variant="default"
              className="h-7 px-2.5 text-xs gap-1"
              disabled={selectedAssetIds.length === 0}
              onClick={handleBulkMove}
              data-kap-bulk-move-btn="true"
            >
              <FolderInput className="size-3.5" />
              <span>{pt('auxBar.bulkMove')}</span>
            </Button>

            {activeBox && (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-7 px-2.5 text-xs gap-1"
                disabled={selectedAssetIds.length === 0}
                onClick={handleBulkRemove}
                data-kap-bulk-remove-btn="true"
              >
                <Trash2 className="size-3.5" />
                <span>{pt('auxBar.bulkRemove')}</span>
              </Button>
            )}

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              onClick={() => toggleSelectionMode(false)}
            >
              {pt('auxBar.done')}
            </Button>
          </div>
        </div>
      )}

      {activeSharedItems.length > 0 && (
        <div
          className="rounded-md border border-border bg-card/80 px-3 py-2 text-xs flex flex-col gap-1.5"
          data-kap-shared-unmatched-panel="true"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-semibold">
              {pt('auxBar.sharedUnmatchedTitle', {
                count: activeSharedItems.length,
              })}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="text-[11px] px-2 py-0.5 rounded border border-border bg-background hover:bg-accent cursor-pointer inline-flex items-center gap-1"
                data-kap-shared-rematch-btn="true"
                onClick={async () => {
                  const res = await rematchSharedBoxItems(activeBoxId)
                  flash(
                    res.promotedCount > 0
                      ? pt('auxBar.rematchFound', {
                          promoted: res.promotedCount,
                          remaining: res.remainingCount,
                        })
                      : pt('auxBar.rematchNone'),
                  )
                }}
              >
                <RefreshCw className="size-3" />
                <span>{pt('auxBar.rematchBtn')}</span>
              </button>
              <button
                type="button"
                className="text-[11px] text-primary hover:underline cursor-pointer"
                onClick={() => setShowSharedItems((v) => !v)}
              >
                {showSharedItems ? pt('auxBar.collapse') : pt('auxBar.expand')}
              </button>
            </div>
          </div>
          {showSharedItems && (
            <div className="flex flex-col gap-1 max-h-36 overflow-y-auto">
              {activeSharedItems.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center gap-2 px-2 py-1 rounded bg-muted/50"
                >
                  <span className="font-medium truncate">{item.name}</span>
                  {item.creator && (
                    <span className="text-muted-foreground truncate">
                      / {item.creator}
                    </span>
                  )}
                  <div className="ml-auto flex items-center gap-1.5 shrink-0">
                    {item.boothUrl && (
                      <a
                        href={item.boothUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-primary hover:underline"
                      >
                        <ExternalLink className="size-3" />
                        <span>URL</span>
                      </a>
                    )}
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-destructive cursor-pointer"
                      title={pt('auxBar.removeFromListTitle')}
                      onClick={() =>
                        void removeSharedBoxItem(activeBoxId, item.id)
                      }
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {statusMessage && (
        <div className="text-xs text-primary font-medium px-1">
          {statusMessage}
        </div>
      )}
    </div>
  )
}
