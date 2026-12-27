import { FC } from 'react'
import { Package, ShieldAlert } from 'lucide-react'

const LEGACY_DEFAULT_BOX_ICONS = new Set(['📦', '🔞', '🎁'])

export function getCleanBoxLabelIcon(icon?: string): string {
  const trimmed = (icon || '').trim()
  if (!trimmed || LEGACY_DEFAULT_BOX_ICONS.has(trimmed)) return ''
  return trimmed
}

export const BoxIconGlyph: FC<{
  icon?: string
  isR18?: boolean
  className?: string
}> = ({ icon, isR18, className = 'size-3.5 shrink-0' }) => {
  const text = getCleanBoxLabelIcon(icon)
  if (text) {
    return (
      <span className="text-xs leading-none font-semibold shrink-0">
        {text}
      </span>
    )
  }
  return isR18 ? (
    <ShieldAlert className={className} />
  ) : (
    <Package className={className} />
  )
}
