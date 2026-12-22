import { FC, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  useAssetBoxStore,
  AssetBox,
  ImportSharedBoxPreview,
  ShareBoxResult,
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
  AlertTriangle,
  Check,
  CheckSquare,
  ChevronDown,
  Copy,
  Download,
  Eye,
  EyeOff,
  Lock,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react'

const LEGACY_DEFAULT_BOX_ICONS = new Set(['📦', '🔞', '🎁'])

function getCleanBoxLabelIcon(icon?: string): string {
  const trimmed = (icon || '').trim()
  if (!trimmed || LEGACY_DEFAULT_BOX_ICONS.has(trimmed)) return ''
  return trimmed
}

const BoxIconGlyph: FC<{ icon?: string; isR18?: boolean; className?: string }> = ({
  icon,
  isR18,
  className = 'size-3.5 shrink-0',
}) => {
  const text = getCleanBoxLabelIcon(icon)
  if (text) {
    return <span className="text-xs leading-none font-semibold shrink-0">{text}</span>
  }
  return isR18 ? (
    <ShieldAlert className={className} />
  ) : (
    <Package className={className} />
  )
}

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
  const createBox = useAssetBoxStore((s) => s.createBox)
  const updateBox = useAssetBoxStore((s) => s.updateBox)
  const deleteBox = useAssetBoxStore((s) => s.deleteBox)
  const clearBox = useAssetBoxStore((s) => s.clearBox)
  const shareBox = useAssetBoxStore((s) => s.shareBox)
  const previewImportSharedBox = useAssetBoxStore(
    (s) => s.previewImportSharedBox,
  )
  const importSharedBox = useAssetBoxStore((s) => s.importSharedBox)

  const [popoverOpen, setPopoverOpen] = useState(false)
  const [boxFilter, setBoxFilter] = useState('')
  const [statusMessage, setStatusMessage] = useState('')

  const [createOpen, setCreateOpen] = useState(false)
  const [newBoxName, setNewBoxName] = useState('')
  const [newBoxIcon, setNewBoxIcon] = useState('')
  const [newBoxAiHidden, setNewBoxAiHidden] = useState(false)
  const [createError, setCreateError] = useState('')

  const [editingBox, setEditingBox] = useState<AssetBox | null>(null)
  const [editName, setEditName] = useState('')
  const [editIcon, setEditIcon] = useState('')
  const [editAiHidden, setEditAiHidden] = useState(false)

  const [shareTarget, setShareTarget] = useState<AssetBox | null>(null)
  const [shareIncludeMemo, setShareIncludeMemo] = useState(false)
  const [shareAllowR18, setShareAllowR18] = useState(false)
  const [shareCompactMode, setShareCompactMode] = useState(false)
  const [shareResult, setShareResult] = useState<ShareBoxResult | null>(null)
  const [shareLoading, setShareLoading] = useState(false)
  const [shareError, setShareError] = useState('')
  const [shareNeedsR18Confirm, setShareNeedsR18Confirm] = useState(false)
  const [copiedMode, setCopiedMode] = useState<
    'discord' | 'code' | 'text' | 'json' | null
  >(null)

  const [importOpen, setImportOpen] = useState(false)
  const [importJsonText, setImportJsonText] = useState('')
  const [importBoxName, setImportBoxName] = useState('')
  const [importTargetMode, setImportTargetMode] = useState<'new' | 'merge'>('new')
  const [importTargetBoxId, setImportTargetBoxId] = useState('')
  const [importPreview, setImportPreview] = useState<ImportSharedBoxPreview | null>(null)
  const [importPreviewLoading, setImportPreviewLoading] = useState(false)
  const [importError, setImportError] = useState('')
  const [importSummary, setImportSummary] = useState('')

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
  const activeBox = isOffline ? null : boxes.find((b) => b.id === activeBoxId) || null

  const flash = (msg: string) => {
    setStatusMessage(msg)
    window.setTimeout(() => {
      setStatusMessage((prev) => (prev === msg ? '' : prev))
    }, 3200)
  }

  const openCreateModal = () => {
    setPopoverOpen(false)
    setCreateError('')
    setNewBoxName(pt('box.defaultNewName', { n: normalBoxCount + 1 }))
    setNewBoxIcon('')
    setNewBoxAiHidden(false)
    setCreateOpen(true)
  }

  const handleCreateBox = async () => {
    setCreateError('')
    try {
      const created = await createBox({
        name: newBoxName.trim(),
        icon: newBoxIcon.trim(),
        aiHidden: newBoxAiHidden,
      })
      setActiveBoxId(created.id)
      setCreateOpen(false)
      flash(pt('box.flashAdded', { name: created.name }))
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err))
    }
  }

  const openEditModal = (box: AssetBox) => {
    setPopoverOpen(false)
    setEditingBox(box)
    setEditName(box.name)
    setEditIcon(getCleanBoxLabelIcon(box.icon))
    setEditAiHidden(Boolean(box.aiHidden))
  }

  const saveEditModal = async () => {
    if (!editingBox) return
    const trimmed = editName.trim()
    if (!trimmed) return
    await updateBox(editingBox.id, {
      name: trimmed,
      icon: editIcon.trim(),
      aiHidden: editingBox.isR18Default ? true : editAiHidden,
    })
    flash(pt('box.flashSaved', { name: trimmed }))
    setEditingBox(null)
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

  const loadSharePreview = async (
    box: AssetBox,
    includeMemo: boolean,
    allowR18: boolean,
  ) => {
    setShareLoading(true)
    setShareError('')
    setShareNeedsR18Confirm(false)
    try {
      const res = await shareBox(box.id, { includeMemo, allowR18 })
      setShareResult(res)
      if (res.recommendedShareMode === 'compact_code') {
        setShareCompactMode(true)
      }
    } catch (err) {
      const e = err as Error & { requiresR18Confirm?: boolean }
      setShareResult(null)
      if (e.requiresR18Confirm) {
        setShareNeedsR18Confirm(true)
      }
      setShareError(e.message || pt('box.shareGenFailed'))
    } finally {
      setShareLoading(false)
    }
  }

  const openShareModal = (box: AssetBox) => {
    setPopoverOpen(false)
    setShareTarget(box)
    setShareIncludeMemo(false)
    setShareAllowR18(false)
    setShareCompactMode(false)
    setShareResult(null)
    setShareError('')
    setShareNeedsR18Confirm(false)
    setCopiedMode(null)
    void loadSharePreview(box, false, false)
  }

  const copyShare = async (mode: 'discord' | 'code' | 'text' | 'json') => {
    if (!shareResult) return
    const content =
      mode === 'discord'
        ? (shareCompactMode
            ? shareResult.compactDiscordMessage
            : shareResult.discordMessage) || shareResult.shareText
        : mode === 'code'
          ? (shareCompactMode
              ? shareResult.compactShareCode
              : shareResult.shareCode) || shareResult.shareText
          : mode === 'text'
            ? shareResult.shareText
            : shareResult.shareJson
    try {
      await navigator.clipboard.writeText(content)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = content
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    }
    setCopiedMode(mode)
    window.setTimeout(() => setCopiedMode(null), 2200)
  }

  const downloadShareJson = () => {
    if (!shareResult || !shareTarget) return
    const blob = new Blob([shareResult.shareJson], {
      type: 'application/json;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const safeName = shareTarget.name.replace(/[\\/:*?"<>|]+/g, '_')
    a.href = url
    a.download = `${safeName}.konoasset-box.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const openImportModal = () => {
    setPopoverOpen(false)
    setImportJsonText('')
    setImportBoxName('')
    setImportTargetMode('new')
    setImportTargetBoxId(normalBoxes[0]?.id || boxes[0]?.id || '')
    setImportPreview(null)
    setImportPreviewLoading(false)
    setImportError('')
    setImportSummary('')
    setImportOpen(true)
  }

  const runImportPreview = async (rawText: string) => {
    const trimmed = rawText.trim()
    if (!trimmed) {
      setImportPreview(null)
      setImportError(pt('box.importErrEmpty'))
      return
    }
    setImportPreviewLoading(true)
    setImportError('')
    try {
      const prev = await previewImportSharedBox({ shareJson: trimmed })
      setImportPreview(prev)
      if (!importBoxName.trim() && prev.suggestedName) {
        setImportBoxName(prev.suggestedName)
      }
    } catch (err) {
      setImportPreview(null)
      setImportError(err instanceof Error ? err.message : String(err))
    } finally {
      setImportPreviewLoading(false)
    }
  }

  const handleImportFile = (file: File | null) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const text = String(reader.result || '')
      setImportJsonText(text)
      void runImportPreview(text)
    }
    reader.readAsText(file, 'utf-8')
  }

  const handlePasteImportClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (!text.trim()) {
        setImportError(pt('box.importErrClipboardEmpty'))
        return
      }
      setImportJsonText(text)
      await runImportPreview(text)
    } catch {
      setImportError(pt('box.importErrClipboardRead'))
    }
  }

  const handleImportSubmit = async () => {
    setImportError('')
    setImportSummary('')
    if (!importJsonText.trim()) {
      setImportError(pt('box.importErrEmpty'))
      return
    }
    if (importTargetMode === 'merge' && !importTargetBoxId) {
      setImportError(pt('box.importErrNeedTarget'))
      return
    }
    try {
      const res = await importSharedBox({
        shareJson: importJsonText.trim(),
        name:
          importTargetMode === 'new'
            ? importBoxName.trim() || undefined
            : undefined,
        targetBoxId:
          importTargetMode === 'merge' ? importTargetBoxId : undefined,
      })
      setImportSummary(
        pt(
          res.mergedIntoExisting
            ? 'box.importSummaryMerged'
            : 'box.importSummaryCreated',
          {
            name: res.box.name,
            matched: res.matchedCount,
            unmatched: res.unmatchedCount,
          },
        ),
      )
      setImportOpen(false)
      flash(
        pt('box.importFlash', {
          name: res.box.name,
          matched: res.matchedCount,
          unmatched: res.unmatchedCount,
        }),
      )
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err))
    }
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
              activeBox && !activeBox.isR18Default && 'text-foreground border-primary/50',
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
                  <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
                  <span>{loading ? pt('box.reconnecting') : pt('box.reconnect')}</span>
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
                        <BoxIconGlyph icon={box.icon} className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate font-medium">{box.name}</span>
                        {box.aiHidden && (
                          <Lock className="size-3 text-muted-foreground shrink-0" />
                        )}
                        <span className="ml-auto text-[11px] text-muted-foreground shrink-0">
                          ({box.assetCount}
                          {box.sharedItemCount ? `+${box.sharedItemCount}` : ''})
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
                      <BoxIconGlyph icon={r18Box.icon} isR18 className="size-3.5 shrink-0" />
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
                  <span>{selectionMode ? pt('box.bulkExit') : pt('box.bulkStart')}</span>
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

      {createOpen &&
        portalRoot &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => setCreateOpen(false)}
          >
            <div
              className="w-full max-w-sm rounded-xl bg-background border border-border p-4 shadow-xl flex flex-col gap-3"
              onClick={(e) => e.stopPropagation()}
              data-kap-box-create-modal="true"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  {pt('box.createModalTitle', {
                    count: normalBoxCount,
                    max: maxNormalBoxes,
                  })}
                </h3>
                <button
                  type="button"
                  className="p-1 rounded hover:bg-muted cursor-pointer"
                  onClick={() => setCreateOpen(false)}
                >
                  <X className="size-4" />
                </button>
              </div>

              <div className="flex gap-2">
                <div className="w-16">
                  <label className="text-xs text-muted-foreground block mb-1">
                    {pt('box.shortLabel')}
                  </label>
                  <input
                    type="text"
                    value={newBoxIcon}
                    maxLength={6}
                    placeholder={pt('box.optional')}
                    onChange={(e) => setNewBoxIcon(e.target.value)}
                    className="w-full h-8 rounded-md border border-border bg-background px-2 text-center text-xs"
                  />
                </div>
                <div className="flex-1">
                  <label className="text-xs text-muted-foreground block mb-1">
                    {pt('box.nameLabel')}
                  </label>
                  <input
                    type="text"
                    value={newBoxName}
                    maxLength={40}
                    onChange={(e) => setNewBoxName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleCreateBox()
                    }}
                    className="w-full h-8 rounded-md border border-border bg-background px-2.5 text-sm"
                    data-kap-create-box-name-input="true"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2 text-xs bg-muted/50 p-2.5 rounded-lg border border-border cursor-pointer">
                <input
                  type="checkbox"
                  checked={newBoxAiHidden}
                  onChange={(e) => setNewBoxAiHidden(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-semibold flex items-center gap-1">
                    <Lock className="size-3 shrink-0" />
                    <span>{pt('box.aiHiddenTitle')}</span>
                  </span>
                  <span className="text-muted-foreground">
                    {pt('box.aiHiddenDesc')}
                  </span>
                </span>
              </label>

              {createError && (
                <div className="text-xs text-destructive">{createError}</div>
              )}

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setCreateOpen(false)}
                >
                  {pt('box.cancel')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleCreateBox()}
                  data-kap-create-box-submit="true"
                >
                  {pt('box.create')}
                </Button>
              </div>
            </div>
          </div>,
          portalRoot,
        )}

      {editingBox &&
        portalRoot &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => setEditingBox(null)}
          >
            <div
              className="w-full max-w-sm rounded-xl bg-background border border-border p-4 shadow-xl flex flex-col gap-3"
              onClick={(e) => e.stopPropagation()}
              data-kap-box-edit-modal="true"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  {pt('box.editModalTitle')}
                </h3>
                <button
                  type="button"
                  className="p-1 rounded hover:bg-muted cursor-pointer"
                  onClick={() => setEditingBox(null)}
                >
                  <X className="size-4" />
                </button>
              </div>

              <div className="flex gap-2">
                <div className="w-16">
                  <label className="text-xs text-muted-foreground block mb-1">
                    {pt('box.shortLabel')}
                  </label>
                  <input
                    type="text"
                    value={editIcon}
                    maxLength={6}
                    placeholder={pt('box.optional')}
                    onChange={(e) => setEditIcon(e.target.value)}
                    className="w-full h-8 rounded-md border border-border bg-background px-2 text-center text-xs"
                  />
                </div>
                <div className="flex-1">
                  <label className="text-xs text-muted-foreground block mb-1">
                    {pt('box.nameLabel')}
                  </label>
                  <input
                    type="text"
                    value={editName}
                    maxLength={40}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveEditModal()
                    }}
                    className="w-full h-8 rounded-md border border-border bg-background px-2.5 text-sm"
                    data-kap-box-name-input="true"
                  />
                </div>
              </div>

              {!editingBox.isR18Default ? (
                <label className="flex items-start gap-2 text-xs bg-muted/50 p-2.5 rounded-lg border border-border cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editAiHidden}
                    onChange={(e) => setEditAiHidden(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="font-semibold flex items-center gap-1">
                      <Lock className="size-3 shrink-0" />
                      <span>{pt('box.aiHiddenSensitiveTitle')}</span>
                    </span>
                    <span className="text-muted-foreground">
                      {pt('box.aiHiddenSensitiveDesc')}
                    </span>
                  </span>
                </label>
              ) : (
                <div className="text-xs bg-rose-500/10 border border-rose-500/35 text-rose-700 dark:text-rose-300 p-2.5 rounded-lg flex items-center gap-1.5">
                  <ShieldAlert className="size-3.5 shrink-0" />
                  <span>{pt('box.r18ProtectedNote')}</span>
                </div>
              )}

              <div className="flex justify-end gap-2 mt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setEditingBox(null)}
                >
                  {pt('box.cancel')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void saveEditModal()}
                  data-kap-box-save-btn="true"
                >
                  {pt('box.save')}
                </Button>
              </div>
            </div>
          </div>,
          portalRoot,
        )}

      {shareTarget &&
        portalRoot &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => setShareTarget(null)}
          >
            <div
              className="w-full max-w-lg rounded-xl bg-background border border-border p-4 shadow-xl flex flex-col gap-3 max-h-[85vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
              data-kap-box-share-modal="true"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold flex items-center gap-1.5">
                    <Share2 className="size-4 text-primary" />
                    <span>
                      {pt('box.shareModalTitle', {
                        name: `${
                          getCleanBoxLabelIcon(shareTarget.icon)
                            ? `${getCleanBoxLabelIcon(shareTarget.icon)} `
                            : ''
                        }${shareTarget.name}`,
                      })}
                    </span>
                  </h3>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    {pt('box.shareModalDesc')}
                  </p>
                </div>
                <button
                  type="button"
                  className="p-1 rounded hover:bg-muted cursor-pointer"
                  onClick={() => setShareTarget(null)}
                >
                  <X className="size-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs bg-muted/50 p-2.5 rounded-lg border border-border">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={shareIncludeMemo}
                    onChange={(e) => {
                      const next = e.target.checked
                      setShareIncludeMemo(next)
                      void loadSharePreview(shareTarget, next, shareAllowR18)
                    }}
                  />
                  <span>{pt('box.shareIncludeMemo')}</span>
                </label>
                {(shareTarget.isR18Default ||
                  shareTarget.aiHidden ||
                  shareNeedsR18Confirm ||
                  (shareResult?.excludedSensitiveCount ?? 0) > 0) && (
                  <label className="flex items-center gap-1.5 cursor-pointer text-rose-600 dark:text-rose-400 font-medium">
                    <input
                      type="checkbox"
                      checked={shareAllowR18}
                      data-kap-share-allow-r18="true"
                      onChange={(e) => {
                        const next = e.target.checked
                        setShareAllowR18(next)
                        void loadSharePreview(shareTarget, shareIncludeMemo, next)
                      }}
                    />
                    <span className="inline-flex items-center gap-1">
                      <ShieldAlert className="size-3.5 shrink-0" />
                      <span>{pt('box.shareAllowR18')}</span>
                    </span>
                  </label>
                )}
              </div>

              {shareLoading && (
                <div className="text-xs text-muted-foreground py-4 text-center">
                  {pt('box.shareGenerating')}
                </div>
              )}

              {shareError && (
                <div className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/35 rounded-md p-2.5">
                  {shareError}
                </div>
              )}

              {shareResult &&
                (() => {
                  const activeDiscordMessage =
                    (shareCompactMode
                      ? shareResult.compactDiscordMessage
                      : shareResult.discordMessage) || ''
                  const activeMsgLen =
                    (shareCompactMode
                      ? shareResult.compactMessageLength
                      : shareResult.messageLength) ?? activeDiscordMessage.length
                  const activeDiscordFits =
                    (shareCompactMode
                      ? shareResult.compactDiscordFits
                      : shareResult.discordFits) ?? activeMsgLen <= 2000
                  const discordLimit = shareResult.discordLimit ?? 2000
                  return (
                    <>
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium">
                          {pt('box.shareTargetCount', {
                            count: shareResult.itemCount,
                          })}
                        </span>
                        {shareResult.excludedSensitiveCount > 0 && (
                          <span className="text-amber-600 dark:text-amber-400">
                            {pt('box.shareExcludedR18', {
                              count: shareResult.excludedSensitiveCount,
                            })}
                          </span>
                        )}
                      </div>

                      {activeDiscordMessage && (
                        <div
                          className="rounded-lg border border-primary/30 bg-primary/5 p-2.5 flex flex-col gap-2"
                          data-kap-share-code-section="true"
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-foreground">
                              {pt('box.shareCodeTitle')}
                            </span>
                            <div className="inline-flex rounded-md border border-border overflow-hidden text-[11px]">
                              <button
                                type="button"
                                onClick={() => setShareCompactMode(false)}
                                data-kap-share-mode-standard="true"
                                className={cn(
                                  'px-2 py-0.5 cursor-pointer transition-colors',
                                  !shareCompactMode
                                    ? 'bg-primary text-primary-foreground font-medium'
                                    : 'bg-background hover:bg-muted text-muted-foreground',
                                )}
                              >
                                {pt('box.shareModeStandard')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setShareCompactMode(true)}
                                data-kap-share-mode-compact="true"
                                className={cn(
                                  'px-2 py-0.5 cursor-pointer transition-colors',
                                  shareCompactMode
                                    ? 'bg-primary text-primary-foreground font-medium'
                                    : 'bg-background hover:bg-muted text-muted-foreground',
                                )}
                              >
                                {pt('box.shareModeCompact')}
                              </button>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[11px] flex-wrap">
                            <span
                              className={cn(
                                'font-medium',
                                activeDiscordFits
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-600 dark:text-amber-400',
                              )}
                              data-kap-share-discord-fit="true"
                            >
                              {activeDiscordFits ? (
                                <span className="inline-flex items-center gap-1">
                                  <Check className="size-3 shrink-0" />
                                  <span>
                                    {pt('box.shareDiscordFits', {
                                      len: activeMsgLen,
                                      limit: discordLimit,
                                    })}
                                  </span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1">
                                  <AlertTriangle className="size-3 shrink-0" />
                                  <span>
                                    {pt('box.shareDiscordOverflow', {
                                      len: activeMsgLen,
                                      limit: discordLimit,
                                    })}
                                  </span>
                                </span>
                              )}
                            </span>
                            <span className="text-muted-foreground">
                              {pt('box.sharePasteHint')}
                            </span>
                          </div>

                          <textarea
                            readOnly
                            value={activeDiscordMessage}
                            rows={3}
                            className="w-full rounded-md border border-border bg-background p-2 text-[11px] font-mono break-all"
                            data-kap-share-code-preview="true"
                          />

                          <div className="flex flex-wrap items-center gap-1.5 justify-end">
                            <Button
                              type="button"
                              size="sm"
                              variant="default"
                              className="gap-1.5 text-xs"
                              onClick={() => void copyShare('discord')}
                              data-kap-share-copy-discord-btn="true"
                            >
                              {copiedMode === 'discord' ? (
                                <Check className="size-3.5" />
                              ) : (
                                <Copy className="size-3.5" />
                              )}
                              <span>
                                {copiedMode === 'discord'
                                  ? pt('box.copiedDiscord')
                                  : pt('box.copyDiscord')}
                              </span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="gap-1.5 text-xs"
                              onClick={() => void copyShare('code')}
                              data-kap-share-copy-code-btn="true"
                            >
                              {copiedMode === 'code' ? (
                                <Check className="size-3.5 text-emerald-500" />
                              ) : (
                                <Copy className="size-3.5" />
                              )}
                              <span>
                                {copiedMode === 'code'
                                  ? pt('box.copiedCode')
                                  : pt('box.copyCode')}
                              </span>
                            </Button>
                          </div>
                        </div>
                      )}

                      <div>
                        <label className="text-[11px] text-muted-foreground block mb-1">
                          {pt('box.shareTextLabel')}
                        </label>
                        <textarea
                          readOnly
                          value={shareResult.shareText}
                          rows={5}
                          className="w-full rounded-md border border-border bg-muted/40 p-2 text-xs font-mono"
                          data-kap-share-text-preview="true"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 justify-end">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="gap-1.5 text-xs"
                          onClick={() => void copyShare('text')}
                          data-kap-share-copy-text-btn="true"
                        >
                          {copiedMode === 'text' ? (
                            <Check className="size-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="size-3.5" />
                          )}
                          <span>
                            {copiedMode === 'text'
                              ? pt('box.copied')
                              : pt('box.copyText')}
                          </span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="gap-1.5 text-xs"
                          onClick={() => void copyShare('json')}
                          data-kap-share-copy-json-btn="true"
                        >
                          {copiedMode === 'json' ? (
                            <Check className="size-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="size-3.5" />
                          )}
                          <span>
                            {copiedMode === 'json'
                              ? pt('box.copiedJson')
                              : pt('box.copyJson')}
                          </span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="gap-1.5 text-xs"
                          onClick={downloadShareJson}
                          data-kap-share-download-btn="true"
                        >
                          <Download className="size-3.5" />
                          <span>{pt('box.downloadJson')}</span>
                        </Button>
                      </div>
                    </>
                  )
                })()}
            </div>
          </div>,
          portalRoot,
        )}

      {importOpen &&
        portalRoot &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => setImportOpen(false)}
          >
            <div
              className="w-full max-w-lg rounded-xl bg-background border border-border p-4 shadow-xl flex flex-col gap-3"
              onClick={(e) => e.stopPropagation()}
              data-kap-box-import-modal="true"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold flex items-center gap-1.5">
                  <Upload className="size-4 text-primary" />
                  <span>{pt('box.importModalTitle')}</span>
                </h3>
                <button
                  type="button"
                  className="p-1 rounded hover:bg-muted cursor-pointer"
                  onClick={() => setImportOpen(false)}
                >
                  <X className="size-4" />
                </button>
              </div>

              <p className="text-xs text-muted-foreground">
                {pt('box.importModalDesc')}
              </p>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="kap-import-target-mode"
                    checked={importTargetMode === 'new'}
                    onChange={() => setImportTargetMode('new')}
                    data-kap-import-mode-new="true"
                  />
                  <span>{pt('box.importModeNew')}</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="kap-import-target-mode"
                    checked={importTargetMode === 'merge'}
                    onChange={() => setImportTargetMode('merge')}
                    data-kap-import-mode-merge="true"
                  />
                  <span>{pt('box.importModeMerge')}</span>
                </label>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {importTargetMode === 'new' ? (
                  <input
                    type="text"
                    value={importBoxName}
                    onChange={(e) => setImportBoxName(e.target.value)}
                    placeholder={pt('box.importNamePlaceholder')}
                    className="flex-1 min-w-[200px] h-8 rounded-md border border-border bg-background px-2.5 text-xs"
                  />
                ) : (
                  <select
                    value={importTargetBoxId}
                    onChange={(e) => setImportTargetBoxId(e.target.value)}
                    className="flex-1 min-w-[200px] h-8 rounded-md border border-border bg-background px-2 text-xs"
                    data-kap-import-target-select="true"
                  >
                    {boxes.map((b) => (
                      <option key={b.id} value={b.id}>
                        {getCleanBoxLabelIcon(b.icon)
                          ? `${getCleanBoxLabelIcon(b.icon)} `
                          : ''}
                        {b.name} ({pt('box.importCountSuffix', { count: b.assetCount })})
                      </option>
                    ))}
                  </select>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 px-2.5 text-xs shrink-0"
                  onClick={() => void handlePasteImportClipboard()}
                  data-kap-import-paste-btn="true"
                >
                  {pt('box.paste')}
                </Button>
                <label className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-border bg-secondary text-xs cursor-pointer hover:bg-secondary/80 shrink-0">
                  <Upload className="size-3.5" />
                  <span>{pt('box.selectFile')}</span>
                  <input
                    type="file"
                    accept=".json,.txt,application/json,text/plain"
                    className="hidden"
                    onChange={(e) => handleImportFile(e.target.files?.[0] || null)}
                  />
                </label>
              </div>

              <textarea
                value={importJsonText}
                onChange={(e) => {
                  setImportJsonText(e.target.value)
                  setImportPreview(null)
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  const f = e.dataTransfer.files?.[0] || null
                  if (f) handleImportFile(f)
                }}
                rows={6}
                placeholder={pt('box.importTextareaPlaceholder')}
                className="w-full rounded-md border border-border bg-background p-2 text-xs font-mono"
                data-kap-import-json-input="true"
              />

              <div className="flex items-center justify-between gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-7 px-2.5 text-xs"
                  disabled={importPreviewLoading || !importJsonText.trim()}
                  onClick={() => void runImportPreview(importJsonText)}
                  data-kap-import-preview-btn="true"
                >
                  {importPreviewLoading
                    ? pt('box.importParsing')
                    : pt('box.importPreviewBtn')}
                </Button>
                {importPreview && (
                  <span className="text-[11px] text-muted-foreground">
                    {pt('box.importDetected', {
                      kind:
                        importPreview.sourceKind === 'code'
                          ? pt('box.importKindCode')
                          : importPreview.sourceKind === 'json'
                            ? pt('box.importKindJson')
                            : pt('box.importKindText'),
                      count: importPreview.totalCount,
                    })}
                  </span>
                )}
              </div>

              {importPreview && (
                <div
                  className="rounded-lg border border-border bg-muted/40 p-2.5 text-xs flex flex-col gap-1.5 max-h-40 overflow-y-auto"
                  data-kap-import-preview-box="true"
                >
                  <div className="font-semibold flex items-center gap-2 flex-wrap">
                    <span>
                      {getCleanBoxLabelIcon(importPreview.suggestedIcon)
                        ? `${getCleanBoxLabelIcon(importPreview.suggestedIcon)} `
                        : ''}
                      {importPreview.suggestedName}
                    </span>
                    <span className="text-emerald-600 dark:text-emerald-400">
                      {pt('box.importMatched', {
                        count: importPreview.matchedCount,
                      })}
                    </span>
                    <span className="text-amber-600 dark:text-amber-400">
                      {pt('box.importUnmatched', {
                        count: importPreview.unmatchedCount,
                      })}
                    </span>
                  </div>
                  {importPreview.matchedItems.slice(0, 6).map((m) => (
                    <div
                      key={m.assetId}
                      className="text-[11px] text-emerald-700 dark:text-emerald-300 truncate"
                    >
                      {pt('box.importBadgeOwned')} {m.name}
                      {m.creator ? ` / ${m.creator}` : ''}
                    </div>
                  ))}
                  {importPreview.unmatchedItems.slice(0, 6).map((u, idx) => (
                    <div
                      key={`${u.name}-${idx}`}
                      className="text-[11px] text-muted-foreground truncate"
                    >
                      + {pt('box.importBadgeUnowned')} {u.name}
                      {u.creator ? ` / ${u.creator}` : ''}
                    </div>
                  ))}
                </div>
              )}

              {importError && (
                <div className="text-xs text-destructive">{importError}</div>
              )}
              {importSummary && (
                <div className="text-xs text-emerald-600">{importSummary}</div>
              )}

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setImportOpen(false)}
                >
                  {pt('box.cancel')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleImportSubmit()}
                  data-kap-import-box-submit="true"
                >
                  {importTargetMode === 'merge'
                    ? pt('box.importSubmitMerge')
                    : pt('box.importSubmitNew')}
                </Button>
              </div>
            </div>
          </div>,
          portalRoot,
        )}
    </>
  )
}
