import { FC, useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AssetBox,
  ShareBoxResult,
  useAssetBoxStore,
} from '@/stores/AssetBoxStore'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { usePlusI18n } from '@/lib/plus-i18n'
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Share2,
  ShieldAlert,
  X,
} from 'lucide-react'
import { getCleanBoxLabelIcon } from './boxIcons'

type BoxShareModalProps = {
  portalRoot: HTMLElement | null
  box: AssetBox
  onClose: () => void
}

export const BoxShareModal: FC<BoxShareModalProps> = ({
  portalRoot,
  box,
  onClose,
}) => {
  const { pt } = usePlusI18n()
  const shareBox = useAssetBoxStore((s) => s.shareBox)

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

  const loadSharePreview = useCallback(
    async (includeMemo: boolean, allowR18: boolean) => {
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
    },
    [box.id, pt, shareBox],
  )

  useEffect(() => {
    void loadSharePreview(false, false)
  }, [loadSharePreview])

  if (!portalRoot) return null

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
    if (!shareResult) return
    const blob = new Blob([shareResult.shareJson], {
      type: 'application/json;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const safeName = box.name.replace(/[\\/:*?"<>|]+/g, '_')
    a.href = url
    a.download = `${safeName}.konoasset-box.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const activeDiscordMessage = shareResult
    ? (shareCompactMode
        ? shareResult.compactDiscordMessage
        : shareResult.discordMessage) || ''
    : ''
  const activeMsgLen = shareResult
    ? (shareCompactMode
        ? shareResult.compactMessageLength
        : shareResult.messageLength) ?? activeDiscordMessage.length
    : 0
  const activeDiscordFits = shareResult
    ? (shareCompactMode
        ? shareResult.compactDiscordFits
        : shareResult.discordFits) ?? activeMsgLen <= 2000
    : true
  const discordLimit = shareResult?.discordLimit ?? 2000

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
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
                    getCleanBoxLabelIcon(box.icon)
                      ? `${getCleanBoxLabelIcon(box.icon)} `
                      : ''
                  }${box.name}`,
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
            onClick={onClose}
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
                void loadSharePreview(next, shareAllowR18)
              }}
            />
            <span>{pt('box.shareIncludeMemo')}</span>
          </label>
          {(box.isR18Default ||
            box.aiHidden ||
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
                  void loadSharePreview(shareIncludeMemo, next)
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

        {shareResult && (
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
                  {copiedMode === 'text' ? pt('box.copied') : pt('box.copyText')}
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
        )}
      </div>
    </div>,
    portalRoot,
  )
}
