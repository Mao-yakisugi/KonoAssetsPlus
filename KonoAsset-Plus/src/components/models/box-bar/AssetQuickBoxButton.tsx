import { FC, useMemo, useState } from 'react'
import { useAssetBoxStore } from '@/stores/AssetBoxStore'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Lock, Package, Plus, Search, ShieldAlert, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { usePlusI18n } from '@/lib/plus-i18n'

const LEGACY_DEFAULT_BOX_ICONS = new Set(['📦', '🔞', '🎁'])

function getCleanBoxLabelIcon(icon?: string): string {
  const trimmed = (icon || '').trim()
  if (!trimmed || LEGACY_DEFAULT_BOX_ICONS.has(trimmed)) return ''
  return trimmed
}

type Props = {
  assetId: string
  assetName?: string
}

export const AssetQuickBoxButton: FC<Props> = ({ assetId, assetName }) => {
  const { pt } = usePlusI18n()
  const available = useAssetBoxStore((s) => s.available)
  const boxes = useAssetBoxStore((s) => s.boxes)
  const assetBoxMap = useAssetBoxStore((s) => s.assetBoxMap)
  const maxNormalBoxes = useAssetBoxStore((s) => s.maxNormalBoxes)
  const normalBoxCount = useAssetBoxStore((s) => s.normalBoxCount)
  const setAssetBoxes = useAssetBoxStore((s) => s.setAssetBoxes)
  const createBox = useAssetBoxStore((s) => s.createBox)

  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [filter, setFilter] = useState('')
  const [quickNewName, setQuickNewName] = useState('')
  const [quickError, setQuickError] = useState('')

  const normalBoxes = useMemo(
    () => (open ? boxes.filter((b) => !b.isR18Default) : []),
    [open, boxes],
  )
  const r18Box = useMemo(
    () => (open ? boxes.find((b) => b.isR18Default) || null : null),
    [open, boxes],
  )
  const filteredNormalBoxes = useMemo(() => {
    if (!open) return normalBoxes
    const q = filter.trim().toLowerCase()
    if (!q) return normalBoxes
    return normalBoxes.filter(
      (b) =>
        b.name.toLowerCase().includes(q) || b.id.toLowerCase().includes(q),
    )
  }, [open, normalBoxes, filter])

  if (!available || boxes.length === 0) return null

  const assigned = assetBoxMap[assetId] || []
  const hasR18 = assigned.some(
    (bid) => boxes.find((b) => b.id === bid)?.aiHidden,
  )

  const toggleBox = async (boxId: string) => {
    setSaving(true)
    try {
      const next = assigned.includes(boxId)
        ? assigned.filter((id) => id !== boxId)
        : [...assigned, boxId]
      await setAssetBoxes(assetId, next)
    } finally {
      setSaving(false)
    }
  }

  const handleQuickCreateAndAssign = async () => {
    setQuickError('')
    setSaving(true)
    try {
      const created = await createBox({
        name:
          quickNewName.trim() ||
          pt('box.defaultNewName', { n: normalBoxCount + 1 }),
      })
      await setAssetBoxes(assetId, [...assigned, created.id])
      setQuickNewName('')
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setFilter('')
          setQuickError('')
        }
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn(
            'h-8 px-2 text-xs gap-1 shrink-0',
            hasR18 &&
              'border-rose-500/50 text-rose-600 dark:text-rose-300 bg-rose-500/5',
          )}
          title={pt('quickBox.triggerTitle')}
          data-kap-quick-box-btn={assetId}
          onClick={(e) => {
            e.stopPropagation()
          }}
        >
          <Package className="size-3.5" />
          {assigned.length > 0 && <span>{assigned.length}</span>}
        </Button>
      </PopoverTrigger>

      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        hideWhenDetached
        className="w-72 max-w-[var(--radix-popover-content-available-width)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto rounded-xl bg-background border border-border p-3.5 shadow-xl flex flex-col gap-2.5 z-50"
        onClick={(e) => e.stopPropagation()}
        data-kap-quick-box-modal="true"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold">
              {pt('quickBox.heading')}
            </div>
            {assetName && (
              <div className="text-xs text-muted-foreground truncate">
                {assetName}
              </div>
            )}
          </div>
          <button
            type="button"
            className="p-1 rounded hover:bg-muted cursor-pointer"
            onClick={() => setOpen(false)}
            aria-label={pt('box.close')}
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="relative">
          <Search className="size-3.5 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={pt('quickBox.searchPlaceholder', {
              count: normalBoxCount,
              max: maxNormalBoxes,
            })}
            className="w-full h-7 pl-7 pr-2 rounded-md border border-border bg-background text-xs"
          />
        </div>

        <div className="flex flex-col gap-1 max-h-56 overflow-y-auto pr-1">
          {filteredNormalBoxes.map((box) => {
            const checked = assigned.includes(box.id)
            return (
              <label
                key={box.id}
                className={cn(
                  'flex items-center gap-2 px-2.5 py-1.5 rounded-md border text-xs cursor-pointer transition-colors',
                  checked
                    ? box.aiHidden
                      ? 'bg-rose-500/15 border-rose-500/45'
                      : 'bg-primary/10 border-primary/45'
                    : 'bg-card border-border hover:bg-accent/50',
                )}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={saving}
                  onChange={() => void toggleBox(box.id)}
                />
                {getCleanBoxLabelIcon(box.icon) ? (
                  <span className="text-xs font-semibold shrink-0">
                    {getCleanBoxLabelIcon(box.icon)}
                  </span>
                ) : (
                  <Package className="size-3.5 text-muted-foreground shrink-0" />
                )}
                <span className="flex-1 truncate font-medium">
                  {box.name}
                </span>
                {box.aiHidden && (
                  <Lock className="size-3 text-rose-500 shrink-0" />
                )}
              </label>
            )
          })}
        </div>

        {r18Box && (
          <div className="pt-2 border-t border-border flex flex-col gap-1">
            <div className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
              {pt('box.r18Separate')}
            </div>
            <label
              className={cn(
                'flex items-center gap-2 px-2.5 py-1.5 rounded-md border text-xs cursor-pointer transition-colors',
                assigned.includes(r18Box.id)
                  ? 'bg-rose-500/20 border-rose-500/60'
                  : 'bg-rose-500/5 border-rose-500/35 hover:bg-rose-500/15',
              )}
            >
              <input
                type="checkbox"
                checked={assigned.includes(r18Box.id)}
                disabled={saving}
                onChange={() => void toggleBox(r18Box.id)}
              />
              {getCleanBoxLabelIcon(r18Box.icon) ? (
                <span className="text-xs font-semibold shrink-0">
                  {getCleanBoxLabelIcon(r18Box.icon)}
                </span>
              ) : (
                <ShieldAlert className="size-3.5 text-rose-500 shrink-0" />
              )}
              <span className="flex-1 truncate font-medium">
                {r18Box.name}
              </span>
              <Lock className="size-3 text-rose-500 shrink-0" />
            </label>
          </div>
        )}

        {normalBoxCount < maxNormalBoxes && (
          <div className="flex items-center gap-1 pt-1 border-t border-border">
            <input
              type="text"
              value={quickNewName}
              onChange={(e) => setQuickNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleQuickCreateAndAssign()
              }}
              placeholder={pt('quickBox.quickCreatePlaceholder')}
              className="flex-1 h-7 rounded-md border border-border bg-background px-2 text-xs"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs gap-1"
              disabled={saving}
              onClick={() => void handleQuickCreateAndAssign()}
            >
              <Plus className="size-3" />
              <span>{pt('box.add')}</span>
            </Button>
          </div>
        )}

        {quickError && (
          <div className="text-[11px] text-destructive">{quickError}</div>
        )}

        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setOpen(false)}
          >
            {pt('box.close')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
