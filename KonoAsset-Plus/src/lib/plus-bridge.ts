import startPlus from 'virtual:konoasset-plus'
import {
  commands,
  type BridgeExtensionPairingInfo,
  type BridgePortCheckResult,
  type BulkUpdateAssetResult,
  type LocalBridgeStatus,
  type SetBridgePortResult,
  type TraySettings,
  type TraySettingsStatus,
} from './bindings'
import {
  fetchBridgeCommand,
  fetchPluginMedia,
  toBridgeResponse,
} from '@/components/models/status-bar/fetchBridgeCommand'

type PlusBridge = Readonly<{
  getVerifiedOrigin: () => string | null
  getTraySettings: () => Promise<TraySettingsStatus>
  setTraySettings: (settings: TraySettings) => Promise<TraySettingsStatus>
  checkPort: (port: number) => Promise<BridgePortCheckResult>
  setPort: (port: number) => Promise<SetBridgePortResult>
  authorizedFetch: (url: string, init?: RequestInit) => Promise<Response>
  revealMcpToken: (kind: 'read_only' | 'local_full') => Promise<Response>
  triggerMcpKillSwitch: (rotateTokens?: boolean) => Promise<Response>
  authorizeBridgeIframe: (
    iframe?: HTMLIFrameElement | null,
    nonce?: string,
  ) => Promise<string | null>
  setNativePluginPolicy: (allowNativePlugins: boolean) => Promise<Response>
  approvePlugin: (
    pluginId: string,
    expectedHash: string,
    expectedPermissions: string[],
    enable: boolean,
  ) => Promise<Response>
  togglePlugin: (pluginId: string, enabled: boolean) => Promise<Response>
  installPluginPackage: (
    mode: 'zip' | 'files' | 'bundled',
    payload: Record<string, unknown>,
  ) => Promise<Response>
  updateMcpConfig: (patch: Record<string, unknown>) => Promise<Response>
  manageMcpLocalToken: (payload: Record<string, unknown>) => Promise<Response>
  rotateMcpToken: () => Promise<Response>
  setMcpR18Mode: (
    mode: 'off',
    acknowledgedWarning: boolean,
  ) => Promise<Response>
  clearMcpAuditLog: () => Promise<Response>
  importMigrationBundle: (
    bundle: unknown,
    mode: 'merge' | 'replace',
  ) => Promise<Response>
  exportMigrationBundle: (clientPrefs: unknown) => Promise<Response>
  uninstallPlugin: (
    pluginId: string,
    deleteStorage: boolean,
  ) => Promise<Response>
  purgePluginStorage: (pluginId: string) => Promise<Response>
  testMcpRestStatus: () => Promise<Response>
  openPluginsFolder: () => Promise<Response>
  openPluginFolder: (pluginId: string) => Promise<Response>
  openExtensionFolder: () => Promise<Response>
  openExtensionGuide: (lang?: string | null) => Promise<Response>
  openExtensionPairingWindow: () => Promise<Response>
  saveUnityProjects: (payload: Record<string, unknown>) => Promise<Response>
  sendToUnity: (payload: Record<string, unknown>) => Promise<Response>
  sendOutfitToUnity: (
    outfitId: string,
    payload: Record<string, unknown>,
  ) => Promise<Response>
  updateBridgeConfig: (payload: Record<string, unknown>) => Promise<Response>
  revealBridgeApiToken: () => Promise<BridgeExtensionPairingInfo>
  bulkUpdateAssetsConfirmed: (
    payload: Record<string, unknown>,
  ) => Promise<BulkUpdateAssetResult>
}>

export const DEFAULT_PORT = 18321
const RESERVED_TEST_PORT = 18322

let verifiedManagedBridgePort: number | null = null

function isValidManagedPort(port: number): boolean {
  return (
    Number.isInteger(port) &&
    port >= 1024 &&
    port <= 65535 &&
    port !== RESERVED_TEST_PORT
  )
}

export function getVerifiedBridgeOrigin(): string | null {
  return verifiedManagedBridgePort !== null
    ? `http://127.0.0.1:${verifiedManagedBridgePort}`
    : null
}

type KapBridgeWindow = Window & {
  __KAP_BRIDGE_PORT__?: number
  __KAP_BRIDGE_URL__?: string
}

export function getKnownPort(): number {
  if (typeof window !== 'undefined') {
    const p = (window as KapBridgeWindow).__KAP_BRIDGE_PORT__
    if (
      typeof p === 'number' &&
      Number.isInteger(p) &&
      p >= 1024 &&
      p <= 65535
    ) {
      return p
    }
  }
  return DEFAULT_PORT
}

export function syncBridgeGlobals(port: number, verified: boolean) {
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
        detail: {
          port: validPort,
          url: nextUrl,
          verified: verifiedManagedBridgePort !== null,
        },
      }),
    )
  }
}

export async function probeBridgeStatus(): Promise<LocalBridgeStatus> {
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

// 設定画面へ遷移するとステータスバーは破棄される。IPC はアプリ内の Plus UI だけに渡す。
export function startPlusUi() {
  const validatePortArg = (port: number): number => {
    if (
      typeof port !== 'number' ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535
    ) {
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
  const ipc: PlusBridge = Object.freeze({
    getVerifiedOrigin: () => getVerifiedBridgeOrigin(),
    getTraySettings: async () => {
      const res = await commands.getTraySettings()
      if (res.status === 'error') throw new Error(res.error)
      return res.data
    },
    setTraySettings: async (settings: TraySettings) => {
      const res = await commands.setTraySettings({
        minimizeToTray: Boolean(settings?.minimizeToTray),
        startMinimized: Boolean(settings?.startMinimized),
        launchOnWindowsStartup: Boolean(settings?.launchOnWindowsStartup),
      })
      if (res.status === 'error') throw new Error(res.error)
      return res.data
    },
    checkPort: async (port: number) => {
      const res = await commands.checkLocalBridgePort(validatePortArg(port))
      if (res.status === 'error') throw new Error(res.error)
      return res.data
    },
    setPort: async (port: number) => {
      const res = await commands.setLocalBridgePort(validatePortArg(port))
      if (res.status === 'error') throw new Error(res.error)
      verifiedManagedBridgePort = null
      await probeBridgeStatus()
      return res.data
    },
    authorizedFetch: async (
      url: string,
      init: RequestInit = {},
    ): Promise<Response> => {
      const path = normalizeBridgePath(url)
      const method = (init.method ?? 'GET').toUpperCase()
      if (method === 'GET' && init.body == null) {
        const media =
          /^\/api\/plugins\/([a-z0-9_-]+)\/media\/([a-z0-9_-]+)$/.exec(path)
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
    revealMcpToken: async (
      kind: 'read_only' | 'local_full',
    ): Promise<Response> => {
      const res = await commands.revealMcpToken(kind)
      return toBridgeResponse(res)
    },
    triggerMcpKillSwitch: async (rotateTokens = true): Promise<Response> => {
      const res = await commands.triggerMcpKillSwitch(rotateTokens)
      return toBridgeResponse(res)
    },
    authorizeBridgeIframe: async (
      iframe?: HTMLIFrameElement | null,
      nonce?: string,
    ): Promise<string | null> => {
      if (
        !iframe ||
        iframe.tagName !== 'IFRAME' ||
        iframe.id !== 'kp-iframe' ||
        !iframe.contentWindow
      ) {
        return null
      }
      const verifiedOrigin = getVerifiedBridgeOrigin()
      if (!verifiedOrigin || !iframe.src) {
        return null
      }
      try {
        const url = new URL(iframe.src)
        if (
          url.origin !== verifiedOrigin ||
          !['/', '/dashboard.html'].includes(url.pathname)
        ) {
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
    setNativePluginPolicy: async (
      allowNativePlugins: boolean,
    ): Promise<Response> => {
      const res = await commands.setNativePluginPolicy(
        Boolean(allowNativePlugins),
      )
      return toBridgeResponse(res)
    },
    approvePlugin: async (
      pluginId: string,
      expectedHash: string,
      expectedPermissions: string[],
      enable: boolean,
    ): Promise<Response> => {
      const res = await commands.approvePlugin(
        pluginId,
        expectedHash,
        expectedPermissions,
        Boolean(enable),
      )
      return toBridgeResponse(res)
    },
    togglePlugin: async (
      pluginId: string,
      enabled: boolean,
    ): Promise<Response> => {
      const res = await commands.togglePlugin(pluginId, Boolean(enabled))
      return toBridgeResponse(res)
    },
    installPluginPackage: async (
      mode: 'zip' | 'files' | 'bundled',
      payload: Record<string, unknown>,
    ): Promise<Response> => {
      const res = await commands.installPluginPackage(
        mode,
        JSON.stringify(payload),
      )
      return toBridgeResponse(res)
    },
    updateMcpConfig: async (
      patch: Record<string, unknown>,
    ): Promise<Response> => {
      const res = await commands.updateMcpConfig(JSON.stringify(patch))
      return toBridgeResponse(res)
    },
    manageMcpLocalToken: async (
      payload: Record<string, unknown>,
    ): Promise<Response> => {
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
      const res = await commands.setMcpR18Mode(
        mode,
        Boolean(acknowledgedWarning),
      )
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
      const res = await commands.importMigrationBundle(
        JSON.stringify(bundle),
        mode,
      )
      return toBridgeResponse(res)
    },
    exportMigrationBundle: async (clientPrefs: unknown): Promise<Response> => {
      const res = await commands.exportMigrationBundle(
        JSON.stringify(clientPrefs ?? {}),
      )
      return toBridgeResponse(res)
    },
    uninstallPlugin: async (
      pluginId: string,
      deleteStorage: boolean,
    ): Promise<Response> => {
      const res = await commands.uninstallPlugin(
        pluginId,
        Boolean(deleteStorage),
      )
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
    openExtensionPairingWindow: async (): Promise<Response> => {
      const res = await commands.openExtensionPairingWindow()
      return toBridgeResponse(res)
    },
    saveUnityProjects: async (
      payload: Record<string, unknown>,
    ): Promise<Response> => {
      const res = await commands.saveUnityProjects(
        JSON.stringify(payload ?? {}),
      )
      return toBridgeResponse(res)
    },
    sendToUnity: async (
      payload: Record<string, unknown>,
    ): Promise<Response> => {
      const res = await commands.sendToUnity(JSON.stringify(payload ?? {}))
      return toBridgeResponse(res)
    },
    sendOutfitToUnity: async (
      outfitId: string,
      payload: Record<string, unknown>,
    ): Promise<Response> => {
      const res = await commands.sendOutfitToUnity(
        outfitId,
        JSON.stringify(payload ?? {}),
      )
      return toBridgeResponse(res)
    },
    updateBridgeConfig: async (
      payload: Record<string, unknown>,
    ): Promise<Response> => {
      const res = await commands.updateBridgeConfig(
        JSON.stringify(payload ?? {}),
      )
      return toBridgeResponse(res)
    },
    revealBridgeApiToken: async (): Promise<BridgeExtensionPairingInfo> => {
      const res = await commands.revealBridgeApiToken()
      if (res.status === 'error') throw new Error(res.error)
      return res.data
    },
    bulkUpdateAssetsConfirmed: async (
      payload: Record<string, unknown>,
    ): Promise<BulkUpdateAssetResult> => {
      const res = await commands.bulkUpdateAssetsConfirmed(
        JSON.stringify(payload ?? {}),
      )
      if (res.status === 'error') throw new Error(res.error)
      if (!res.data.dryRun && res.data.updatedCount > 0) {
        try {
          window.dispatchEvent(new CustomEvent('kap:assets-updated'))
        } catch {
          // ignore dispatch error in non-browser contexts
        }
      }
      return res.data
    },
  })
  startPlus(() => ipc)
}
