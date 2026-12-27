import { FC, useState } from 'react'
import { createPortal } from 'react-dom'
import { AssetBox, useAssetBoxStore } from '@/stores/AssetBoxStore'
import { Button } from '@/components/ui/button'
import { usePlusI18n } from '@/lib/plus-i18n'
import { Lock, ShieldAlert, X } from 'lucide-react'
import { getCleanBoxLabelIcon } from './boxIcons'

type BoxEditModalProps = {
  portalRoot: HTMLElement | null
  box: AssetBox
  onClose: () => void
  onSaved: (name: string) => void
}

export const BoxEditModal: FC<BoxEditModalProps> = ({
  portalRoot,
  box,
  onClose,
  onSaved,
}) => {
  const { pt } = usePlusI18n()
  const updateBox = useAssetBoxStore((s) => s.updateBox)

  const [editName, setEditName] = useState(box.name)
  const [editIcon, setEditIcon] = useState(() => getCleanBoxLabelIcon(box.icon))
  const [editAiHidden, setEditAiHidden] = useState(Boolean(box.aiHidden))

  if (!portalRoot) return null

  const saveEditModal = async () => {
    const trimmed = editName.trim()
    if (!trimmed) return
    await updateBox(box.id, {
      name: trimmed,
      icon: editIcon.trim(),
      aiHidden: box.isR18Default ? true : editAiHidden,
    })
    onSaved(trimmed)
    onClose()
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-xl bg-background border border-border p-4 shadow-xl flex flex-col gap-3"
        onClick={(e) => e.stopPropagation()}
        data-kap-box-edit-modal="true"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">{pt('box.editModalTitle')}</h3>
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

        {!box.isR18Default ? (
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
          <Button type="button" size="sm" variant="outline" onClick={onClose}>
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
  )
}
