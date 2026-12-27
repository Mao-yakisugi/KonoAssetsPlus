import { FC, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAssetBoxStore } from '@/stores/AssetBoxStore'
import { Button } from '@/components/ui/button'
import { usePlusI18n } from '@/lib/plus-i18n'
import { Lock, X } from 'lucide-react'

type BoxCreateModalProps = {
  portalRoot: HTMLElement | null
  normalBoxCount: number
  maxNormalBoxes: number
  onClose: () => void
  onCreated: (boxName: string) => void
}

export const BoxCreateModal: FC<BoxCreateModalProps> = ({
  portalRoot,
  normalBoxCount,
  maxNormalBoxes,
  onClose,
  onCreated,
}) => {
  const { pt } = usePlusI18n()
  const createBox = useAssetBoxStore((s) => s.createBox)
  const setActiveBoxId = useAssetBoxStore((s) => s.setActiveBoxId)

  const [newBoxName, setNewBoxName] = useState(() =>
    pt('box.defaultNewName', { n: normalBoxCount + 1 }),
  )
  const [newBoxIcon, setNewBoxIcon] = useState('')
  const [newBoxAiHidden, setNewBoxAiHidden] = useState(false)
  const [createError, setCreateError] = useState('')

  if (!portalRoot) return null

  const handleCreateBox = async () => {
    setCreateError('')
    try {
      const created = await createBox({
        name: newBoxName.trim(),
        icon: newBoxIcon.trim(),
        aiHidden: newBoxAiHidden,
      })
      setActiveBoxId(created.id)
      onClose()
      onCreated(created.name)
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err))
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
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
            onClick={onClose}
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
          <Button type="button" size="sm" variant="outline" onClick={onClose}>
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
  )
}
