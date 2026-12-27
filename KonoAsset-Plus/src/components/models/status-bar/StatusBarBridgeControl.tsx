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
import { fetchBridgeCommand, fetchPluginMedia, toBridgeResponse, openVerifiedBridge } from './fetchBridgeCommand'
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
} from 'lucide-react'

const DEFAULT_PORT = 18321
const RESERVED_TEST_PORT = 18322
const POLL_INTERVAL_MS = 10_000

let verifiedManagedBridgePort: number | null = null

function isValidManagedPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== RESERVED_TEST_PORT
}

function getVerifiedBridgeOrigin(): string | null {
  return verifiedManagedBridgePort !== null ? `http://127.0.0.1:${verifiedManagedBridgePort}` : null
}

type KapBridgeWindow = Window & {
  __KAP_BRIDGE_PORT__?: number
  __KAP_BRIDGE_URL__?: string
  __KAP_BRIDGE_IPC__?: Readonly<{
    getVerifiedOrigin: () => string | null
    checkPort: (port: number) => Promise<BridgePortCheckResult>
    setPort: (port: number) => Promise<SetBridgePortResult>
    authorizedFetch: (url: string, init?: RequestInit) => Promise<Response>
    revealMcpToken: (kind: 'read_only' | 'local_full') => Promise<Response>
    triggerMcpKillSwitch: (rotateTokens?: boolean) => Promise<Response>
    authorizeBridgeIframe: (iframe?: HTMLIFrameElement | null, nonce?: string) => Promise<string | null>
    setNativePluginPolicy: (allowNativePlugins: boolean) => Promise<Response>
    approvePlugin: (pluginId: string, expectedHash: string, expectedPermissions: string[], enable: boolean) => Promise<Response>
    togglePlugin: (pluginId: string, enabled: boolean) => Promise<Response>
    installPluginPackage: (mode: 'zip' | 'files' | 'bundled', payload: Record<string, unknown>) => Promise<Response>
    updateMcpConfig: (patch: Record<string, unknown>) => Promise<Response>
    manageMcpLocalToken: (payload: Record<string, unknown>) => Promise<Response>
    rotateMcpToken: () => Promise<Response>
    setMcpR18Mode: (mode: 'off', acknowledgedWarning: boolean) => Promise<Response>
    clearMcpAuditLog: () => Promise<Response>
    importMigrationBundle: (bundle: unknown, mode: 'merge' | 'replace') => Promise<Response>
    exportMigrationBundle: (clientPrefs: unknown) => Promise<Response>
    uninstallPlugin: (pluginId: string, deleteStorage: boolean) => Promise<Response>
    purgePluginStorage: (pluginId: string) => Promise<Response>
    testMcpRestStatus: () => Promise<Response>
    openPluginsFolder: () => Promise<Response>
    openPluginFolder: (pluginId: string) => Promise<Response>
    openExtensionFolder: () => Promise<Response>
    openExtensionGuide: (lang?: string | null) => Promise<Response>
    saveUnityProjects: (payload: Record<string, unknown>) => Promise<Response>
    sendToUnity: (payload: Record<string, unknown>) => Promise<Response>
    sendOutfitToUnity: (outfitId: string, payload: Record<string, unknown>) => Promise<Response>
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

function syncBridgeGlobals(port: number, verified: boolean) {
  if (typeof window === 'undefined') return
  const previousVerifiedPort = verifiedManagedBridgePort
  const validPort = isValidManagedPort(port) ? port : DEFAULT_PORT
  verifiedManagedBridgePort = verified && isValidManagedPort(port) ? port : null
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
  if (changed || previousVerifiedPort !== verifiedManagedBridgePort) {
    window.dispatchEvent(
      new CustomEvent('kap:bridge-url-changed', {
        detail: { port: validPort, url: nextUrl, verified: verifiedManagedBridgePort !== null },
      }),
    )
  }
}

async function probeBridgeStatus(): Promise<LocalBridgeStatus> {
  try {
    const st = await commands.getLocalBridgeStatus()
    syncBridgeGlobals(st.port, Boolean(st.running))
    return st
  } catch {
    verifiedManagedBridgePort = null
    const fallbackPort = getKnownPort()
    return {
      running: false,
      exeFound: true,
      port: fallbackPort,
      binaryPath: null,
      error: null,
    }
  }
}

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
      const normalizeBridgePath = (url: string): string => {
        if (url.startsWith('/')) return url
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
        return `${parsed.pathname}${parsed.search}`
      }
      const ipc = Object.freeze({
        getVerifiedOrigin: () => getVerifiedBridgeOrigin(),
        checkPort: async (port: number) => {
          const res = await commands.checkLocalBridgePort(validatePortArg(port))
          if (res.status === 'error') throw new Error(res.error)
          return res.data
        },
        setPort: async (port: number) => {
          const res = await commands.setLocalBridgePort(validatePortArg(port))
          if (res.status === 'error') throw new Error(res.error)
          verifiedManagedBridgePort = null
          await checkStatus()
          return res.data
        },
        authorizedFetch: async (url: string, init: RequestInit = {}): Promise<Response> => {
          const path = normalizeBridgePath(url)
          const method = (init.method ?? 'GET').toUpperCase()
          if (method === 'GET' && init.body == null) {
            const media = /^\/api\/plugins\/([a-z0-9_-]+)\/media\/([a-z0-9_-]+)$/.exec(path)
            if (media) return fetchPluginMedia(media[1], media[2])
          }
          const headersObj: Record<string, string> = {}
          if (init.headers) {
            new Headers(init.headers).forEach((value, key) => {
              headersObj[key] = value
            })
          }
          const body =
            typeof init.body === 'string'
              ? init.body
              : init.body == null
                ? null
                : String(init.body)
          const res = await fetchBridgeCommand(path, method, headersObj, body)
          return toBridgeResponse(res)
        },
        revealMcpToken: async (kind: 'read_only' | 'local_full'): Promise<Response> => {
          const res = await commands.revealMcpToken(kind)
          return toBridgeResponse(res)
        },
        triggerMcpKillSwitch: async (rotateTokens = true): Promise<Response> => {
          const res = await commands.triggerMcpKillSwitch(rotateTokens)
          return toBridgeResponse(res)
        },
        authorizeBridgeIframe: async (iframe?: HTMLIFrameElement | null, nonce?: string): Promise<string | null> => {
          if (!iframe || iframe.tagName !== 'IFRAME' || iframe.id !== 'kp-iframe' || !iframe.contentWindow) {
            return null
          }
          const verifiedOrigin = getVerifiedBridgeOrigin()
          if (!verifiedOrigin || !iframe.src) {
            return null
          }
          try {
            if (new URL(iframe.src).origin !== verifiedOrigin) {
              return null
            }
          } catch {
            return null
          }
          if (typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
            return null
          }
          const res = await commands.authorizeBridgeIframe(nonce)
          if (res.status === 'error') throw new Error(res.error)
          return res.data
        },
        setNativePluginPolicy: async (allowNativePlugins: boolean): Promise<Response> => {
          const res = await commands.setNativePluginPolicy(Boolean(allowNativePlugins))
          return toBridgeResponse(res)
        },
        approvePlugin: async (
          pluginId: string,
          expectedHash: string,
          expectedPermissions: string[],
          enable: boolean,
        ): Promise<Response> => {
          const res = await commands.approvePlugin(pluginId, expectedHash, expectedPermissions, Boolean(enable))
          return toBridgeResponse(res)
        },
        togglePlugin: async (pluginId: string, enabled: boolean): Promise<Response> => {
          const res = await commands.togglePlugin(pluginId, Boolean(enabled))
          return toBridgeResponse(res)
        },
        installPluginPackage: async (
          mode: 'zip' | 'files' | 'bundled',
          payload: Record<string, unknown>,
        ): Promise<Response> => {
          const res = await commands.installPluginPackage(mode, JSON.stringify(payload))
          return toBridgeResponse(res)
        },
        updateMcpConfig: async (patch: Record<string, unknown>): Promise<Response> => {
          const res = await commands.updateMcpConfig(JSON.stringify(patch))
          return toBridgeResponse(res)
        },
        manageMcpLocalToken: async (payload: Record<string, unknown>): Promise<Response> => {
          const res = await commands.manageMcpLocalToken(JSON.stringify(payload))
          return toBridgeResponse(res)
        },
        rotateMcpToken: async (): Promise<Response> => {
          const res = await commands.rotateMcpToken()
          return toBridgeResponse(res)
        },
        setMcpR18Mode: async (
          mode: 'off',
          acknowledgedWarning: boolean,
        ): Promise<Response> => {
          const res = await commands.setMcpR18Mode(mode, Boolean(acknowledgedWarning))
          return toBridgeResponse(res)
        },
        clearMcpAuditLog: async (): Promise<Response> => {
          const res = await commands.clearMcpAuditLog()
          return toBridgeResponse(res)
        },
        importMigrationBundle: async (
          bundle: unknown,
          mode: 'merge' | 'replace',
        ): Promise<Response> => {
          const res = await commands.importMigrationBundle(JSON.stringify(bundle), mode)
          return toBridgeResponse(res)
        },
        exportMigrationBundle: async (clientPrefs: unknown): Promise<Response> => {
          const res = await commands.exportMigrationBundle(JSON.stringify(clientPrefs ?? {}))
          return toBridgeResponse(res)
        },
        uninstallPlugin: async (pluginId: string, deleteStorage: boolean): Promise<Response> => {
          const res = await commands.uninstallPlugin(pluginId, Boolean(deleteStorage))
          return toBridgeResponse(res)
        },
        purgePluginStorage: async (pluginId: string): Promise<Response> => {
          const res = await commands.purgePluginStorage(pluginId)
          return toBridgeResponse(res)
        },
        testMcpRestStatus: async (): Promise<Response> => {
          const res = await commands.testMcpRestStatus()
          return toBridgeResponse(res)
        },
        openPluginsFolder: async (): Promise<Response> => {
          const res = await commands.openPluginsFolder()
          return toBridgeResponse(res)
        },
        openPluginFolder: async (pluginId: string): Promise<Response> => {
          const res = await commands.openPluginFolder(pluginId)
          return toBridgeResponse(res)
        },
        openExtensionFolder: async (): Promise<Response> => {
          const res = await commands.openExtensionFolder()
          return toBridgeResponse(res)
        },
        openExtensionGuide: async (lang?: string | null): Promise<Response> => {
          const res = await commands.openExtensionGuide(lang ?? null)
          return toBridgeResponse(res)
        },
        saveUnityProjects: async (payload: Record<string, unknown>): Promise<Response> => {
          const res = await commands.saveUnityProjects(JSON.stringify(payload ?? {}))
          return toBridgeResponse(res)
        },
        sendToUnity: async (payload: Record<string, unknown>): Promise<Response> => {
          const res = await commands.sendToUnity(JSON.stringify(payload ?? {}))
          return toBridgeResponse(res)
        },
        sendOutfitToUnity: async (outfitId: string, payload: Record<string, unknown>): Promise<Response> => {
          const res = await commands.sendOutfitToUnity(outfitId, JSON.stringify(payload ?? {}))
          return toBridgeResponse(res)
        },
      })
      Object.defineProperty(win, '__KAP_BRIDGE_IPC__', {
        value: ipc,
        writable: false,
        configurable: false,
        enumerable: false,
      })
    }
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
    if (!openVerifiedBridge(next, getVerifiedBridgeOrigin())) {
      setStatus({ ...next, running: false, error: next.error || pt('bridge.stoppedTitle') })
    }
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
