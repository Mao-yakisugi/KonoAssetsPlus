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
  const bytes = decodeBridgeBody(bodyBase64)
  return new Response(bytes.length ? bytes : null, { status, headers })
}

export function openVerifiedBridge(
  status: { running: boolean; port: number },
  origin: string | null,
  exchangeCode?: string | null,
): boolean {
  if (!status.running || origin !== 'http://127.0.0.1:' + status.port) return false
  const validCode =
    typeof exchangeCode === 'string' && /^[a-f0-9]{64}$/.test(exchangeCode)
      ? exchangeCode
      : null
  const targetUrl = validCode ? `${origin}/#code=${validCode}` : origin
  window.open(targetUrl, '_blank', 'noopener,noreferrer')
  return true
}

function decodeBridgeBody(bodyBase64: string) {
  const binary = atob(bodyBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

// 最初の範囲でサイズ・種類・更新時刻を固定して、読み手の要求に合わせて次の範囲を取得する。
export async function fetchPluginMedia(pluginId: string, slot: string): Promise<Response> {
  const read = async (offset: number) => {
    const result = await commands.readPluginMediaChunk(pluginId, slot, offset)
    if (result.status === 'error') throw new Error(result.error)
    return result.data
  }
  const first = await read(0)
  const { total, revision, contentType } = first
  let offset = 0
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const part = offset === 0 ? first : await read(offset)
      if (part.total !== total || part.revision !== revision || part.contentType !== contentType) {
        throw new Error('Plugin media changed during transfer')
      }
      const bytes = decodeBridgeBody(part.bodyBase64)
      if (!bytes.length || offset + bytes.length > total) throw new Error('Invalid media chunk')
      offset += bytes.length
      controller.enqueue(bytes)
      if (offset === total) controller.close()
    },
  })
  return new Response(stream, { headers: { 'content-type': contentType, 'content-length': String(total) } })
}
