import { FC, useMemo, useState } from 'react'
import {
  useAssetBoxStore,
  AssetBox,
  isExtDisabled,
} from '@/stores/AssetBoxStore'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { usePlusI18n } from '@/lib/plus-i18n'
import {
  Check,
  CheckSquare,
  ChevronDown,
  Eye,
  EyeOff,
  Lock,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { BoxIconGlyph } from './boxIcons'
import { BoxCreateModal } from './BoxCreateModal'
import { BoxEditModal } from './BoxEditModal'
import { BoxShareModal } from './BoxShareModal'
import { BoxImportModal } from './BoxImportModal'

export const StatusBarBoxPopover: FC = () => {
  const { pt } = usePlusI18n()
  const available = useAssetBoxStore((s) => s.available)
  const loading = useAssetBoxStore((s) => s.loading)
  const boxes = useAssetBoxStore((s) => s.boxes)
  const activeBoxId = useAssetBoxStore((s) => s.activeBoxId)
  const hideR18InAll = useAssetBoxStore((s) => s.hideR18InAll)
  const selectionMode = useAssetBoxStore((s) => s.selectionMode)
  const maxNormalBoxes = useAssetBoxStore((s) => s.maxNormalBoxes)
  const normalBoxCount = useAssetBoxStore((s) => s.normalBoxCount)

  const loadBoxes = useAssetBoxStore((s) => s.loadBoxes)
  const setActiveBoxId = useAssetBoxStore((s) => s.setActiveBoxId)
  const setHideR18InAll = useAssetBoxStore((s) => s.setHideR18InAll)
  const toggleSelectionMode = useAssetBoxStore((s) => s.toggleSelectionMode)
  const deleteBox = useAssetBoxStore((s) => s.deleteBox)
  const clearBox = useAssetBoxStore((s) => s.clearBox)

  const [popoverOpen, setPopoverOpen] = useState(false)
  const [boxFilter, setBoxFilter] = useState('')
  const [statusMessage, setStatusMessage] = useState('')

  const [createOpen, setCreateOpen] = useState(false)
  const [editingBox, setEditingBox] = useState<AssetBox | null>(null)
  const [shareTarget, setShareTarget] = useState<AssetBox | null>(null)
  const [importOpen, setImportOpen] = useState(false)

  const normalBoxes = useMemo(
    () => boxes.filter((b) => !b.isR18Default),
    [boxes],
  )
  const r18Box = useMemo(
    () => boxes.find((b) => b.isR18Default) || null,
    [boxes],
  )
  const filteredNormalBoxes = useMemo(() => {
    const q = boxFilter.trim().toLowerCase()
    if (!q) return normalBoxes
    return normalBoxes.filter(
      (b) =>
        b.name.toLowerCase().includes(q) || b.id.toLowerCase().includes(q),
    )
  }, [normalBoxes, boxFilter])

  if (isExtDisabled()) return null

  const isOffline = !available || boxes.length === 0
  const activeBox = isOffline
    ? null
    : boxes.find((b) => b.id === activeBoxId) || null

  const flash = (msg: string) => {
    setStatusMessage(msg)
    window.setTimeout(() => {
      setStatusMessage((prev) => (prev === msg ? '' : prev))
    }, 3200)
  }

  const openCreateModal = () => {
    setPopoverOpen(false)
    setCreateOpen(true)
  }

  const openEditModal = (box: AssetBox) => {
    setPopoverOpen(false)
    setEditingBox(box)
  }

  const openShareModal = (box: AssetBox) => {
    setPopoverOpen(false)
    setShareTarget(box)
  }

  const openImportModal = () => {
    setPopoverOpen(false)
    setImportOpen(true)
  }

  const handleClearBox = async (box: AssetBox) => {
    const ok = window.confirm(
      pt('box.confirmClear', { name: box.name, count: box.assetCount }),
    )
    if (!ok) return
    const removed = await clearBox(box.id)
    flash(pt('box.flashCleared', { name: box.name, count: removed }))
  }

  const handleDeleteBox = async (box: AssetBox) => {
    if (box.isR18Default) return
    const ok = window.confirm(pt('box.confirmDelete', { name: box.name }))
    if (!ok) return
    await deleteBox(box.id)
    flash(pt('box.flashDeleted', { name: box.name }))
  }

  const portalRoot = typeof document !== 'undefined' ? document.body : null

  return (
    <>
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className={cn(
              'h-10 px-2.5 flex flex-row items-center gap-1.5 text-muted-foreground max-w-[190px]',
              activeBox &&
                !activeBox.isR18Default &&
                'text-foreground border-primary/50',
              activeBox?.isR18Default &&
                'border-rose-500/60 text-rose-600 dark:text-rose-300 bg-rose-500/10',
            )}
            data-kap-box-popover-trigger="true"
            title={pt('box.triggerTitle')}
          >
            {isOffline ? (
              <>
                <Package className="size-4 shrink-0 opacity-75" />
                <span className="text-xs font-medium">{pt('box.label')}</span>
              </>
            ) : activeBox ? (
              <>
                <BoxIconGlyph
                  icon={activeBox.icon}
                  isR18={activeBox.isR18Default}
                  className="size-3.5 shrink-0"
                />
                <span className="truncate text-xs font-medium max-w-[100px]">
                  {activeBox.name}
                </span>
                <span className="text-[11px] opacity-75">
                  ({activeBox.assetCount})
                </span>
              </>
            ) : (
              <>
                <Package className="size-4 shrink-0" />
                <span className="text-xs font-medium">{pt('box.label')}</span>
              </>
            )}
            <ChevronDown className="size-4 shrink-0 opacity-70" />
          </Button>
        </PopoverTrigger>

        <PopoverContent
          align="end"
          collisionPadding={12}
          hideWhenDetached
          className="w-80 max-w-[var(--radix-popover-content-available-width)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto p-2.5 flex flex-col gap-2 bg-popover shadow-md"
          data-kap-box-popover="true"
        >
          {isOffline ? (
            <div
              className="flex flex-col gap-2.5 p-1"
              data-kap-box-offline-panel="true"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold flex items-center gap-1.5">
                  <Package className="size-3.5 text-muted-foreground" />
                  <span>{pt('box.offlineTitle')}</span>
                </div>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-medium">
                  OFFLINE
                </span>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {pt('box.offlineDesc')}
              </p>
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="default"
                  className="h-7 px-2.5 text-xs gap-1.5"
                  disabled={loading}
                  onClick={() => void loadBoxes()}
                  data-kap-box-reconnect-btn="true"
                >
                  <RefreshCw
                    className={cn('size-3.5', loading && 'animate-spin')}
                  />
                  <span>
                    {loading ? pt('box.reconnecting') : pt('box.reconnect')}
                  </span>
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-1.5">
                <div className="text-xs font-semibold flex items-center gap-1.5">
                  <Package className="size-3.5 text-primary" />
                  <span>{pt('box.label')}</span>
                  <span
                    className="text-[11px] font-normal text-muted-foreground"
                    data-kap-box-quota="true"
                  >
                    ({normalBoxCount}/{maxNormalBoxes})
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-[11px] gap-1"
                    onClick={openImportModal}
                    data-kap-import-box-btn="true"
                    title={pt('box.importTitle')}
                  >
                    <Upload className="size-3" />
                    <span>{pt('box.import')}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    className="h-6 px-2 text-[11px] gap-1"
                    onClick={openCreateModal}
                    disabled={normalBoxCount >= maxNormalBoxes}
                    data-kap-create-box-btn="true"
                    title={pt('box.addTitle')}
                  >
                    <Plus className="size-3" />
                    <span>{pt('box.add')}</span>
                  </Button>
                </div>
              </div>

              <div className="relative">
                <Search className="size-3.5 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={boxFilter}
                  onChange={(e) => setBoxFilter(e.target.value)}
                  placeholder={pt('box.filterPlaceholder')}
                  className="w-full h-7 pl-7 pr-6 rounded-md border border-border bg-background text-xs"
                  data-kap-box-list-filter="true"
                />
                {boxFilter && (
                  <button
                    type="button"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    onClick={() => setBoxFilter('')}
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-box-tab="all"
                  onClick={() => {
                    setActiveBoxId('all')
                    setPopoverOpen(false)
                  }}
                  className={cn(
                    'flex-1 flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors cursor-pointer',
                    activeBoxId === 'all'
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-card hover:bg-accent border-border',
                  )}
                >
                  <span>{pt('box.all')}</span>
                  {activeBoxId === 'all' && <Check className="size-3.5" />}
                </button>
                <Button
                  type="button"
                  size="sm"
                  variant={hideR18InAll ? 'secondary' : 'outline'}
                  className="h-8 px-2 text-[11px] gap-1 shrink-0"
                  onClick={() => setHideR18InAll(!hideR18InAll)}
                  title={pt('box.hideR18Title')}
                  data-kap-hide-r18-toggle="true"
                >
                  {hideR18InAll ? (
                    <>
                      <EyeOff className="size-3.5" />
                      <span>{pt('box.r18Hidden')}</span>
                    </>
                  ) : (
                    <>
                      <Eye className="size-3.5" />
                      <span>{pt('box.r18Shown')}</span>
                    </>
                  )}
                </Button>
              </div>

              <div
                className="flex flex-col gap-1 max-h-56 overflow-y-auto pr-0.5"
                data-kap-normal-boxes-list="true"
              >
                {filteredNormalBoxes.map((box) => {
                  const isActive = activeBoxId === box.id
                  return (
                    <div
                      key={box.id}
                      className={cn(
                        'flex items-center gap-1 rounded-md border px-1.5 py-1 transition-colors',
                        isActive
                          ? 'bg-primary/10 border-primary/50'
                          : 'bg-card/60 border-border/70 hover:bg-accent/50',
                      )}
                    >
                      <button
                        type="button"
                        data-box-tab={box.id}
                        onClick={() => {
                          setActiveBoxId(box.id)
                          setPopoverOpen(false)
                        }}
                        className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-xs cursor-pointer"
                      >
                        <BoxIconGlyph
                          icon={box.icon}
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                        <span className="truncate font-medium">{box.name}</span>
                        {box.aiHidden && (
                          <Lock className="size-3 text-muted-foreground shrink-0" />
                        )}
                        <span className="ml-auto text-[11px] text-muted-foreground shrink-0">
                          ({box.assetCount}
                          {box.sharedItemCount
                            ? `+${box.sharedItemCount}`
                            : ''}
                          )
                        </span>
                      </button>
                      <button
                        type="button"
                        className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                        title={pt('box.shareTitle')}
                        data-kap-share-box-btn={box.id}
                        onClick={() => openShareModal(box)}
                      >
                        <Share2 className="size-3" />
                      </button>
                      <button
                        type="button"
                        className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
                        title={pt('box.editItemTitle')}
                        data-kap-edit-box-item={box.id}
                        onClick={() => openEditModal(box)}
                      >
                        <Pencil className="size-3" />
                      </button>
                    </div>
                  )
                })}
                {filteredNormalBoxes.length === 0 && (
                  <div className="text-[11px] text-muted-foreground text-center py-3">
                    {pt('box.noNormalBoxes')}
                  </div>
                )}
              </div>

              {r18Box && (
                <div
                  className="pt-2 border-t border-border flex flex-col gap-1"
                  data-kap-r18-separate-section="true"
                >
                  <div className="flex items-center justify-between text-[11px] text-rose-600 dark:text-rose-400 font-semibold px-0.5">
                    <span className="flex items-center gap-1">
                      <Lock className="size-3" />
                      <span>{pt('box.r18Separate')}</span>
                    </span>
                  </div>
                  <div
                    className={cn(
                      'flex items-center gap-1 rounded-md border px-1.5 py-1.5 transition-colors',
                      activeBoxId === r18Box.id
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/35 hover:bg-rose-500/20',
                    )}
                  >
                    <button
                      type="button"
                      data-box-tab={r18Box.id}
                      onClick={() => {
                        setActiveBoxId(r18Box.id)
                        setPopoverOpen(false)
                      }}
                      className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-xs font-medium cursor-pointer"
                    >
                      <BoxIconGlyph
                        icon={r18Box.icon}
                        isR18
                        className="size-3.5 shrink-0"
                      />
                      <span className="truncate">{r18Box.name}</span>
                      <span className="ml-auto text-[11px] opacity-85 shrink-0">
                        ({r18Box.assetCount})
                      </span>
                    </button>
                    <button
                      type="button"
                      className="p-1 rounded hover:bg-black/10 cursor-pointer"
                      title={pt('box.r18ShareTitle')}
                      data-kap-share-box-btn={r18Box.id}
                      onClick={() => openShareModal(r18Box)}
                    >
                      <Share2 className="size-3" />
                    </button>
                    <button
                      type="button"
                      className="p-1 rounded hover:bg-black/10 cursor-pointer"
                      title={pt('box.renameTitle')}
                      data-kap-edit-box-item={r18Box.id}
                      onClick={() => openEditModal(r18Box)}
                    >
                      <Pencil className="size-3" />
                    </button>
                  </div>
                </div>
              )}

              <div className="pt-2 border-t border-border flex flex-wrap items-center gap-1">
                {activeBox && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-7 px-2 text-[11px] gap-1"
                      onClick={() => openShareModal(activeBox)}
                      data-kap-share-active-box-btn="true"
                    >
                      <Share2 className="size-3" />
                      <span>{pt('box.shareAction')}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px] gap-1"
                      onClick={() => openEditModal(activeBox)}
                      data-kap-edit-box-btn="true"
                    >
                      <Pencil className="size-3" />
                      <span>{pt('box.editAction')}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px] gap-1"
                      disabled={activeBox.assetCount === 0}
                      onClick={() => void handleClearBox(activeBox)}
                      data-kap-clear-box-btn="true"
                    >
                      <span>{pt('box.clearAction')}</span>
                    </Button>
                    {!activeBox.isR18Default && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-[11px] gap-1 text-destructive hover:text-destructive"
                        onClick={() => void handleDeleteBox(activeBox)}
                        data-kap-delete-box-btn="true"
                      >
                        <Trash2 className="size-3" />
                        <span>{pt('box.deleteAction')}</span>
                      </Button>
                    )}
                  </>
                )}

                <Button
                  type="button"
                  size="sm"
                  variant={selectionMode ? 'default' : 'outline'}
                  className="h-7 px-2 text-[11px] gap-1 ml-auto"
                  onClick={() => {
                    toggleSelectionMode()
                    setPopoverOpen(false)
                  }}
                  data-kap-selection-mode-btn="true"
                >
                  <CheckSquare className="size-3" />
                  <span>
                    {selectionMode ? pt('box.bulkExit') : pt('box.bulkStart')}
                  </span>
                </Button>
              </div>

              {statusMessage && (
                <div className="text-[11px] text-primary font-medium px-0.5">
                  {statusMessage}
                </div>
              )}
            </>
          )}
        </PopoverContent>
      </Popover>

      {createOpen && (
        <BoxCreateModal
          portalRoot={portalRoot}
          normalBoxCount={normalBoxCount}
          maxNormalBoxes={maxNormalBoxes}
          onClose={() => setCreateOpen(false)}
          onCreated={(name) => flash(pt('box.flashAdded', { name }))}
        />
      )}

      {editingBox && (
        <BoxEditModal
          key={editingBox.id}
          portalRoot={portalRoot}
          box={editingBox}
          onClose={() => setEditingBox(null)}
          onSaved={(name) => flash(pt('box.flashSaved', { name }))}
        />
      )}

      {shareTarget && (
        <BoxShareModal
          key={shareTarget.id}
          portalRoot={portalRoot}
          box={shareTarget}
          onClose={() => setShareTarget(null)}
        />
      )}

      {importOpen && (
        <BoxImportModal
          portalRoot={portalRoot}
          boxes={boxes}
          normalBoxes={normalBoxes}
          onClose={() => setImportOpen(false)}
          onImported={flash}
        />
      )}
    </>
  )
}
