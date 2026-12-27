import { FC, useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { commands, type LocalBridgeStatus } from '@/lib/bindings'
import {
  DEFAULT_PORT,
  getKnownPort,
  getVerifiedBridgeOrigin,
  probeBridgeStatus,
  syncBridgeGlobals,
} from '@/lib/plus-bridge'
import { usePlusI18n } from '@/lib/plus-i18n'
import { isExtDisabled, useAssetBoxStore } from '@/stores/AssetBoxStore'
import { openVerifiedBridge } from './fetchBridgeCommand'
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
} from 'lucide-react'

const POLL_INTERVAL_MS = 10_000

export const StatusBarBridgeControl: FC = () => {
  const { pt } = usePlusI18n()
  const loadBoxes = useAssetBoxStore((s) => s.loadBoxes)

  const [status, setStatus] = useState<LocalBridgeStatus>({
    running: false,
    exeFound: true,
    port: getKnownPort(),
    binaryPath: null,
    error: null,
  })
  const [starting, setStarting] = useState<boolean>(false)
  const [webCode, setWebCode] = useState('')
  useEffect(() => {
    if (!webCode) return
    const timer = window.setTimeout(() => setWebCode(''), 30_000)
    return () => window.clearTimeout(timer)
  }, [webCode])
  const [checking, setChecking] = useState<boolean>(false)

  const checkStatus = useCallback(async () => {
    setChecking(true)
    try {
      const next = await probeBridgeStatus()
      setStatus(next)
      if (next.running && !useAssetBoxStore.getState().available) {
        void loadBoxes()
      }
      return next
    } finally {
      setChecking(false)
    }
  }, [loadBoxes])

  useEffect(() => {
    if (typeof window === 'undefined' || isExtDisabled()) return
    const onUrlChanged = () => void checkStatus()
    window.addEventListener('kap:bridge-url-changed', onUrlChanged)
    return () => {
      window.removeEventListener('kap:bridge-url-changed', onUrlChanged)
    }
  }, [checkStatus])

  useEffect(() => {
    if (isExtDisabled()) return
    void checkStatus()
    const timer = window.setInterval(() => {
      void checkStatus()
    }, POLL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [checkStatus])

  if (isExtDisabled()) return null

  const port = status.port || DEFAULT_PORT

  const handleStart = async () => {
    if (starting) return
    setStarting(true)
    try {
      const next = await commands.startLocalBridge()
      syncBridgeGlobals(next.port, Boolean(next.running))
      setStatus(next)
      if (next.running) {
        await loadBoxes()
      }
    } catch {
      const next = await checkStatus()
      if (!next.running) {
        setStatus((prev) => ({
          ...prev,
          error: prev.error || pt('bridge.startFailed'),
        }))
      }
    } finally {
      setStarting(false)
    }
  }

  const handleOpenWeb = async () => {
    const next = await checkStatus()
    setWebCode('')
    const origin = getVerifiedBridgeOrigin()
    if (!next.running || origin !== `http://127.0.0.1:${next.port}`) {
      setStatus({
        ...next,
        running: false,
        error: next.error || pt('bridge.stoppedTitle'),
      })
      return
    }
    // 30秒使い切りの交換コードを先に取得し、自動ログイン（ハッシュは即消去＆Cookie化）で開く。
    let issuedCode: string | null = null
    try {
      const result = await commands.authorizeBridgeIframe(crypto.randomUUID())
      if (origin !== getVerifiedBridgeOrigin()) return
      if (
        result.status === 'ok' &&
        result.data &&
        /^[a-f0-9]{64}$/.test(result.data)
      ) {
        issuedCode = result.data
      } else {
        setWebCode('error')
      }
    } catch {
      setWebCode('error')
    }
    openVerifiedBridge(next, origin, issuedCode)
  }

  if (status.running) {
    return (
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-kap-bridge-control="1"
            data-bridge-running="1"
            title={pt('bridge.runningTitle', { port })}
            className="h-10 px-3 gap-1.5 text-xs font-medium shrink-0 text-foreground"
          >
            <span
              className="size-2 rounded-full bg-emerald-500 shrink-0"
              aria-hidden="true"
            />
            <span>{pt('bridge.running')}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-64 p-3 space-y-2">
          <div className="text-xs text-muted-foreground break-all">
            {pt('bridge.endpoint', { port })}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 w-full justify-start gap-2 text-xs"
            onClick={handleOpenWeb}
          >
            <ExternalLink className="size-3.5 shrink-0" />
            <span>{pt('bridge.openWeb')}</span>
          </Button>
          {webCode && (
            <div role="status" className="text-xs break-all">
              {webCode === 'error' ? (
                pt('bridge.codeError')
              ) : (
                <>
                  {pt('bridge.webCode')}
                  <code className="block select-all">{webCode}</code>
                </>
              )}
            </div>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 w-full justify-start gap-2 text-xs"
            disabled={checking}
            onClick={() => void checkStatus()}
          >
            <RefreshCw
              className={`size-3.5 shrink-0 ${checking ? 'animate-spin' : ''}`}
            />
            <span>{pt('bridge.recheck')}</span>
          </Button>
        </PopoverContent>
      </Popover>
    )
  }

  if (!status.exeFound) {
    return (
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-kap-bridge-control="1"
            data-bridge-running="0"
            title={pt('bridge.missingExeHelp')}
            className="h-10 px-3 gap-1.5 text-xs font-medium shrink-0 border-amber-500/50 text-amber-700 dark:text-amber-300"
          >
            <AlertCircle className="size-3.5 shrink-0" />
            <span>{pt('bridge.missingExe')}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72 p-3 space-y-2">
          <div className="text-xs font-semibold text-amber-700 dark:text-amber-300">
            {pt('bridge.missingExe')}
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            {pt('bridge.missingExeHelp')}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 w-full justify-start gap-2 text-xs"
            disabled={checking}
            onClick={() => void checkStatus()}
          >
            <RefreshCw
              className={`size-3.5 shrink-0 ${checking ? 'animate-spin' : ''}`}
            />
            <span>{pt('bridge.recheck')}</span>
          </Button>
        </PopoverContent>
      </Popover>
    )
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={starting}
      onClick={() => void handleStart()}
      data-kap-bridge-control="1"
      data-bridge-running="0"
      title={status.error || pt('bridge.stoppedTitle')}
      className="h-10 px-3 gap-1.5 text-xs font-medium shrink-0 border-amber-500/50 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10"
    >
      {starting ? (
        <Loader2 className="size-3.5 animate-spin shrink-0" />
      ) : (
        <Play className="size-3 shrink-0 fill-current" />
      )}
      <span>{starting ? pt('bridge.starting') : pt('bridge.stopped')}</span>
    </Button>
  )
}
