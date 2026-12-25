import { FC, useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  commands,
  type BridgePortCheckResult,
  type LocalBridgeStatus,
  type SetBridgePortResult,
} from '@/lib/bindings'
import { usePlusI18n } from '@/lib/plus-i18n'
import { isExtDisabled, useAssetBoxStore } from '@/stores/AssetBoxStore'
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
} from 'lucide-react'

const DEFAULT_PORT = 18321
const POLL_INTERVAL_MS = 10_000

type KapBridgeWindow = Window & {
  __KAP_BRIDGE_PORT__?: number
  __KAP_BRIDGE_URL__?: string
  __KAP_BRIDGE_IPC__?: Readonly<{
    checkPort: (port: number) => Promise<BridgePortCheckResult>
    setPort: (port: number) => Promise<SetBridgePortResult>
    authorizedFetch: (url: string, init?: RequestInit) => Promise<Response>
    approveLocalFullToken: () => Promise<string | null>
  }>
}

function getKnownPort(): number {
  if (typeof window !== 'undefined') {
    const p = (window as KapBridgeWindow).__KAP_BRIDGE_PORT__
    if (typeof p === 'number' && Number.isInteger(p) && p >= 1024 && p <= 65535) {
      return p
    }
  }
  return DEFAULT_PORT
}

function syncBridgeGlobals(port: number) {
  if (typeof window === 'undefined') return
  const validPort =
    Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_PORT
  const nextUrl = `http://127.0.0.1:${validPort}`
  const win = window as KapBridgeWindow
  const changed =
    win.__KAP_BRIDGE_PORT__ !== validPort || win.__KAP_BRIDGE_URL__ !== nextUrl
  // konoasset-plus.js 側で読み取り専用化されている場合はイベント経由のみで同期する
  try {
    const descPort = Object.getOwnPropertyDescriptor(win, '__KAP_BRIDGE_PORT__')
    if (!descPort || descPort.writable) {
      win.__KAP_BRIDGE_PORT__ = validPort
    }
    const descUrl = Object.getOwnPropertyDescriptor(win, '__KAP_BRIDGE_URL__')
    if (!descUrl || descUrl.writable) {
      win.__KAP_BRIDGE_URL__ = nextUrl
    }
  } catch {
    // non-writable global protected by konoasset-plus.js
  }
  if (changed) {
    window.dispatchEvent(
      new CustomEvent('kap:bridge-url-changed', {
        detail: { port: validPort, url: nextUrl },
      }),
    )
  }
}

async function probeBridgeStatus(): Promise<LocalBridgeStatus> {
  try {
    const st = await commands.getLocalBridgeStatus()
    syncBridgeGlobals(st.port || DEFAULT_PORT)
    return st
  } catch {
    const fallbackPort = getKnownPort()
    try {
      const res = await fetch(`http://127.0.0.1:${fallbackPort}/api/health`, {
        cache: 'no-store',
      })
      return {
        running: res.ok,
        exeFound: true,
        port: fallbackPort,
        binaryPath: null,
        error: null,
      }
    } catch {
      return {
        running: false,
        exeFound: true,
        port: fallbackPort,
        binaryPath: null,
        error: null,
      }
    }
  }
}

export const StatusBarBridgeControl: FC = () => {
  const { pt } = usePlusI18n()
  const boxAvailable = useAssetBoxStore((s) => s.available)
  const loadBoxes = useAssetBoxStore((s) => s.loadBoxes)

  const [status, setStatus] = useState<LocalBridgeStatus>({
    running: boxAvailable,
    exeFound: true,
    port: getKnownPort(),
    binaryPath: null,
    error: null,
  })
  const [starting, setStarting] = useState<boolean>(false)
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
    const win = window as KapBridgeWindow
    if (!Object.prototype.hasOwnProperty.call(win, '__KAP_BRIDGE_IPC__')) {
      const validatePortArg = (port: number): number => {
        if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) {
          throw new Error('Invalid bridge port')
        }
        return port
      }
      // SEC-04: 生トークンを window.__KAP_BRIDGE_IPC__ へ露出せず、クロージャ内のみで認証済み fetch を完結させる。
      let cachedTokenPromise: Promise<string> | null = null
      const getBridgeTokenInternal = (forceRefresh = false): Promise<string> => {
        if (forceRefresh) cachedTokenPromise = null
        if (!cachedTokenPromise) {
          cachedTokenPromise = commands
            .getLocalBridgeToken()
            .then((tok) => {
              if (typeof tok === 'string' && tok.length > 0) return tok
              throw new Error('Bridge token unavailable via Tauri IPC')
            })
            .catch((err) => {
              cachedTokenPromise = null
              throw err
            })
        }
        return cachedTokenPromise
      }
      const ipc = Object.freeze({
        checkPort: async (port: number) => {
          const res = await commands.checkLocalBridgePort(validatePortArg(port))
          if (res.status === 'error') throw new Error(res.error)
          return res.data
        },
        setPort: async (port: number) => {
          const res = await commands.setLocalBridgePort(validatePortArg(port))
          if (res.status === 'error') throw new Error(res.error)
          if (res.data.ok) {
            cachedTokenPromise = null
            syncBridgeGlobals(res.data.port)
          }
          return res.data
        },
        authorizedFetch: async (url: string, init: RequestInit = {}): Promise<Response> => {
          let parsed: URL
          try {
            parsed = new URL(url)
          } catch {
            throw new Error('Invalid bridge destination')
          }
          const expectedOrigin = `http://127.0.0.1:${getKnownPort()}`
          if (parsed.origin !== expectedOrigin) {
            throw new Error('Invalid bridge destination')
          }
          const runWithToken = (tok: string) => {
            const headers = new Headers(init.headers)
            headers.set('X-KonoAsset-Token', tok)
            return fetch(parsed.href, {
              ...init,
              headers,
              credentials: 'omit',
              redirect: 'error',
            })
          }
          const currentPromise = getBridgeTokenInternal(false)
          const token = await currentPromise
          const res = await runWithToken(token)
          if (res.status === 401) {
            if (cachedTokenPromise === currentPromise) {
              cachedTokenPromise = null
            }
            const refreshed = await getBridgeTokenInternal(true)
            return runWithToken(refreshed)
          }
          return res
        },
        authorizeBridgeIframe: async (iframe: HTMLIFrameElement | null): Promise<boolean> => {
          if (!iframe || iframe.tagName !== 'IFRAME' || iframe.id !== 'kp-iframe' || !iframe.contentWindow) {
            return false
          }
          const expectedOrigin = `http://127.0.0.1:${getKnownPort()}`
          try {
            if (!iframe.src || new URL(iframe.src).origin !== expectedOrigin) {
              return false
            }
          } catch {
            return false
          }
          const token = await getBridgeTokenInternal(false)
          if (iframe.contentWindow) {
            iframe.contentWindow.postMessage({ type: 'kap-bridge-token', token }, expectedOrigin)
            return true
          }
          return false
        },
        approveLocalFullToken: async () => {
          const res = await commands.approveLocalFullToken()
          if (res.status === 'error') throw new Error(res.error)
          return res.data
        },
      })
      Object.defineProperty(win, '__KAP_BRIDGE_IPC__', {
        value: ipc,
        writable: false,
        configurable: false,
        enumerable: false,
      })
    }
    const onUrlChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ port?: number }>).detail
      if (detail?.port && Number.isInteger(detail.port)) {
        setStatus((prev) =>
          prev.port === detail.port ? prev : { ...prev, port: detail.port! },
        )
      }
      void checkStatus()
    }
    window.addEventListener('kap:bridge-url-changed', onUrlChanged)
    return () => {
      window.removeEventListener('kap:bridge-url-changed', onUrlChanged)
    }
  }, [checkStatus])

  useEffect(() => {
    if (boxAvailable) {
      setStatus((prev) => (prev.running ? prev : { ...prev, running: true }))
    }
  }, [boxAvailable])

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
      syncBridgeGlobals(next.port || DEFAULT_PORT)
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

  const handleOpenWeb = () => {
    window.open(
      `http://127.0.0.1:${port}`,
      '_blank',
      'noopener,noreferrer',
    )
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
      <span>
        {starting ? pt('bridge.starting') : pt('bridge.stopped')}
      </span>
    </Button>
  )
}
