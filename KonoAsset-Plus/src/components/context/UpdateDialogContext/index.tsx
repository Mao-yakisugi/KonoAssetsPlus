import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useRef,
} from 'react'
import { UpdateDialog } from '@/components/model-legacy/UpdateDialog'
import { useUpdateDialogContext } from './hook'
import { useLocalization } from '@/hooks/use-localization'
import { Button } from '@/components/ui/button'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { PreferenceContext } from '@/components/context/PreferenceContext'
import {
  commands,
  ManualUpdateCheckResult,
  PlusUpdaterStatus,
  UpdateChannel,
} from '@/lib/bindings'

type PlusUpdaterMode = UpdateChannel | 'Disabled'

type KapUpdaterIpc = Readonly<{
  getStatus: () => Promise<PlusUpdaterStatus>
  setMode: (mode: unknown) => Promise<PlusUpdaterStatus>
  checkNow: () => Promise<ManualUpdateCheckResult>
}>

type KapUpdaterWindow = Window & {
  __KAP_UPDATER_IPC__?: KapUpdaterIpc
}

function isValidUpdaterMode(value: unknown): value is PlusUpdaterMode {
  return value === 'Stable' || value === 'PreRelease' || value === 'Disabled'
}

export type UpdateDialogContextType = {
  checkForUpdate: () => Promise<void>
}

export const UpdateDialogContext = createContext<UpdateDialogContextType>({
  checkForUpdate: async () => {},
})

type Props = {
  children: ReactNode
}

export const UpdateDialogProvider = ({ children }: Props) => {
  const { t } = useLocalization()
  const { preference, setPreference } = useContext(PreferenceContext)
  const {
    updateDialogOpen,
    setUpdateDialogOpen,
    updateDownloadTaskId,
    checkForUpdate,
    showUpdateNotification,
    updateNotificationVisible,
    startUpdateDownloadingAndOpenDialog,
    dismissUpdateNotification,
    isNotificationClosing,
  } = useUpdateDialogContext()

  const preferenceRef = useRef(preference)
  preferenceRef.current = preference
  const setPreferenceRef = useRef(setPreference)
  setPreferenceRef.current = setPreference
  const showUpdateNotificationRef = useRef(showUpdateNotification)
  showUpdateNotificationRef.current = showUpdateNotification

  useEffect(() => {
    if (typeof window === 'undefined') return
    const win = window as KapUpdaterWindow
    if (Object.prototype.hasOwnProperty.call(win, '__KAP_UPDATER_IPC__')) return

    const getStatus = async (): Promise<PlusUpdaterStatus> => {
      const res = await commands.getPlusUpdaterStatus()
      if (res.status === 'error') throw new Error(res.error)
      return res.data
    }

    const api: KapUpdaterIpc = Object.freeze({
      getStatus,
      setMode: async (mode: unknown): Promise<PlusUpdaterStatus> => {
        if (!isValidUpdaterMode(mode)) {
          throw new Error('Invalid update mode')
        }
        const current = preferenceRef.current
        const nextPref =
          mode === 'Disabled'
            ? { ...current, autoUpdate: false }
            : { ...current, autoUpdate: true, updateChannel: mode }
        await setPreferenceRef.current(nextPref, true)
        return await getStatus()
      },
      checkNow: async (): Promise<ManualUpdateCheckResult> => {
        const res = await commands.checkForUpdateManual()
        if (res.status === 'error') throw new Error(res.error)
        if (res.data.status === 'updateAvailable') {
          showUpdateNotificationRef.current()
        }
        return res.data
      },
    })

    Object.defineProperty(win, '__KAP_UPDATER_IPC__', {
      value: api,
      writable: false,
      configurable: false,
      enumerable: false,
    })
  }, [])

  return (
    <UpdateDialogContext.Provider value={{ checkForUpdate }}>
      {children}

      {(updateNotificationVisible || isNotificationClosing) && (
        <div
          className={cn(
            'fixed bottom-4 right-4 z-50 w-96 bg-background rounded-lg p-4',
            'border-2 border-primary ring-2 ring-primary/60',
            'duration-300 ease-out',
            '[view-transition-name:update-notification]',
            isNotificationClosing
              ? 'animate-out slide-out-to-bottom-30 fade-out'
              : 'animate-in slide-in-from-bottom-30 fade-in',
          )}
        >
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0 absolute top-2 right-2"
            onClick={dismissUpdateNotification}
          >
            <X className="h-4 w-4 text-muted-foreground" />
          </Button>

          <div className="flex items-start justify-between mb-3">
            <div>
              <h4 className="font-semibold text-sm">
                {t('top:new-update-toast')}
              </h4>
              <p className="text-sm text-muted-foreground mt-1">
                {t('top:new-update-toast:description')}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={dismissUpdateNotification}
              className="w-full"
            >
              {t('top:new-update-toast:close')}
            </Button>
            <Button
              variant="default"
              size="sm"
              onClick={startUpdateDownloadingAndOpenDialog}
              className="w-full"
            >
              {t('top:new-update-toast:button')}
            </Button>
          </div>
        </div>
      )}

      <UpdateDialog
        dialogOpen={updateDialogOpen}
        setDialogOpen={setUpdateDialogOpen}
        taskId={updateDownloadTaskId}
      />
    </UpdateDialogContext.Provider>
  )
}
