import { Badge } from '@/components/ui/badge'
import { AssetType } from '@/lib/bindings'
import { useLocalization } from '@/hooks/use-localization'
import { cn } from '@/lib/utils'
import { FC } from 'react'

type Props = {
  className?: string
  type: AssetType
  onClick?: () => void
}

type BadgeConfig = {
  variant: 'avatar' | 'avatarWearable' | 'worldObject' | 'otherAsset'
  localizationKey: string
}

const assetTypeBadgeMapping: Record<AssetType, BadgeConfig> = {
  Avatar: {
    variant: 'avatar',
    localizationKey: 'general:typeavatar',
  },
  AvatarWearable: {
    variant: 'avatarWearable',
    localizationKey: 'general:typeavatarwearable',
  },
  WorldObject: {
    variant: 'worldObject',
    localizationKey: 'general:typeworldobject',
  },
  OtherAsset: {
    variant: 'otherAsset',
    localizationKey: 'general:typeotherasset',
  },
}

const generateClassName = (className?: string, onClick?: () => void) => {
  return cn(
    'inline-flex items-center w-fit max-w-full min-w-0 select-none shrink',
    onClick && 'cursor-pointer hover:opacity-85 transition-opacity',
    className,
  )
}

export const AssetCardTypeBadge: FC<Props> = ({ className, type, onClick }) => {
  const { t } = useLocalization()

  const config = assetTypeBadgeMapping[type] || {
    variant: 'outline',
    localizationKey: 'Unknown',
  }

  const label =
    config.localizationKey === 'Unknown'
      ? config.localizationKey
      : t(config.localizationKey)

  return (
    <Badge
      variant={config.variant}
      title={label}
      className={generateClassName(className, onClick)}
      onClick={
        onClick
          ? (e) => {
              e.stopPropagation()
              onClick()
            }
          : undefined
      }
    >
      <span className="block truncate">{label}</span>
    </Badge>
  )
}
