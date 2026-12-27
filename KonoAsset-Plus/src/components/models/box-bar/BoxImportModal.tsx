import { FC, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AssetBox,
  ImportSharedBoxPreview,
  useAssetBoxStore,
} from '@/stores/AssetBoxStore'
import { Button } from '@/components/ui/button'
import { usePlusI18n } from '@/lib/plus-i18n'
import { Upload, X } from 'lucide-react'
import { getCleanBoxLabelIcon } from './boxIcons'

type BoxImportModalProps = {
  portalRoot: HTMLElement | null
  boxes: AssetBox[]
  normalBoxes: AssetBox[]
  onClose: () => void
  onImported: (flashMessage: string) => void
}

export const BoxImportModal: FC<BoxImportModalProps> = ({
  portalRoot,
  boxes,
  normalBoxes,
  onClose,
  onImported,
}) => {
  const { pt } = usePlusI18n()
  const previewImportSharedBox = useAssetBoxStore(
    (s) => s.previewImportSharedBox,
  )
  const importSharedBox = useAssetBoxStore((s) => s.importSharedBox)

  const [importJsonText, setImportJsonText] = useState('')
  const [importBoxName, setImportBoxName] = useState('')
  const [importTargetMode, setImportTargetMode] = useState<'new' | 'merge'>(
    'new',
  )
  const [importTargetBoxId, setImportTargetBoxId] = useState(
    () => normalBoxes[0]?.id || boxes[0]?.id || '',
  )
  const [importPreview, setImportPreview] =
    useState<ImportSharedBoxPreview | null>(null)
  const [importPreviewLoading, setImportPreviewLoading] = useState(false)
  const [importError, setImportError] = useState('')
  const [importSummary, setImportSummary] = useState('')

  if (!portalRoot) return null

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
      onClose()
      onImported(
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

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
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
            onClick={onClose}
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
                  {b.name} (
                  {pt('box.importCountSuffix', { count: b.assetCount })})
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
          <Button type="button" size="sm" variant="outline" onClick={onClose}>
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
  )
}
