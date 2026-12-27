import { commands } from '@/lib/bindings'

// 既存の authorizedFetch の呼び出し形式を維持する。管理操作の送信先は Rust 側で固定する。
export function fetchBridgeCommand(
  path: string,
  method: string,
  headers: Record<string, string>,
  body: string | null,
) {
  if (method === 'GET' && path === '/api/mcp/status') {
    return commands.getMcpStatus()
  }
  if (method === 'POST') {
    if (path === '/api/migration/preview') {
      return commands.previewMigrationBundle(body ?? '')
    }
    const stop = /^\/api\/plugins\/([A-Za-z0-9_.-]+)\/stop$/.exec(path)
    if (stop) return commands.stopPlugin(stop[1])
  }
  return commands.localBridgeFetch(path, method, headers, body)
}

export function toBridgeResponse(res: Awaited<ReturnType<typeof fetchBridgeCommand>>): Response {
  if (res.status === 'error') throw new Error(res.error)
  const { status, contentType, bodyBase64 } = res.data
  const headers = new Headers()
  if (contentType) headers.set('content-type', contentType)
  const binary = atob(bodyBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new Response(bytes.length ? bytes : null, { status, headers })
}

export function openVerifiedBridge(
  status: { running: boolean; port: number },
  origin: string | null,
): boolean {
  if (!status.running || origin !== 'http://127.0.0.1:' + status.port) return false
  window.open(origin, '_blank', 'noopener,noreferrer')
  return true
}
