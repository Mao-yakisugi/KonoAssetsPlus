import { UpdateChannel } from '@/lib/bindings'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select'
import { FC } from 'react'
import { useLocalization } from '@/hooks/use-localization'
import { usePlusI18n } from '@/lib/plus-i18n'

type UiUpdateChannel = UpdateChannel | 'Disabled'

type Props = {
  updateChannel: UpdateChannel
  setUpdateChannel: (channel: UpdateChannel) => void
  autoUpdate?: boolean
  onAutoUpdateChange?: (autoUpdate: boolean, channel?: UpdateChannel) => void
}

export const UpdateChannelSelector: FC<Props> = ({
  updateChannel,
  setUpdateChannel,
  autoUpdate = true,
  onAutoUpdateChange,
}) => {
  const { t } = useLocalization()
  const { pt } = usePlusI18n()

  const selectedValue: UiUpdateChannel = autoUpdate ? updateChannel : 'Disabled'

  const handleValueChange = (value: string) => {
    if (value === 'Disabled') {
      onAutoUpdateChange?.(false)
      return
    }
    const nextChannel = value as UpdateChannel
    if (onAutoUpdateChange) {
      onAutoUpdateChange(true, nextChannel)
    } else {
      setUpdateChannel(nextChannel)
    }
  }

  return (
    <div className="flex flex-row items-center">
      <div className="space-y-2 mr-2">
        <Label className="text-xl">
          {t('preference:settings:update-channel')}
        </Label>
        <p className="text-muted-foreground text-sm">
          {t('preference:settings:update-channel:explanation-text-1')}
          <br />
          {t('preference:settings:update-channel:explanation-text-2')}
        </p>
        {!autoUpdate && (
          <p className="text-xs text-muted-foreground">
            {pt('settings.updateChannel.disabledDesc')}
          </p>
        )}
      </div>
      <Select value={selectedValue} onValueChange={handleValueChange}>
        <SelectTrigger className="ml-auto w-[220px]">
          <SelectValue placeholder={t('general:select:placeholder')} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="Stable">
            <span className="break-all">
              {t('preference:settings:update-channel:stable')}
            </span>
          </SelectItem>
          <SelectItem value="PreRelease">
            <span className="break-all">
              {t('preference:settings:update-channel:pre-release')}
            </span>
          </SelectItem>
          <SelectItem value="Disabled">
            <span className="break-all">
              {pt('settings.updateChannel.disabled')}
            </span>
          </SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}
