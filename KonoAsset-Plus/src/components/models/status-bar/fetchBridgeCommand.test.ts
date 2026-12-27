import { beforeEach, expect, it, vi } from 'vitest'
import { commands } from '@/lib/bindings'
import { fetchBridgeCommand, fetchPluginMedia, toBridgeResponse, openVerifiedBridge } from './fetchBridgeCommand'

vi.mock('@/lib/bindings', () => ({
  commands: {
    getMcpStatus: vi.fn(),
    previewMigrationBundle: vi.fn(),
    stopPlugin: vi.fn(),
    localBridgeFetch: vi.fn(),
    readPluginMediaChunk: vi.fn(),
  },
}))

beforeEach(() => vi.clearAllMocks())

it('管理操作には専用コマンドだけを使い、URL とヘッダーを渡さない', () => {
  const bundle = JSON.stringify({ bundle: { version: 1 } })
  fetchBridgeCommand('/api/mcp/status', 'GET', {}, null)
  fetchBridgeCommand('/api/migration/preview', 'POST', {}, bundle)
  fetchBridgeCommand('/api/plugins/demo.test-1/stop', 'POST', {}, '{}')
  expect(commands.getMcpStatus).toHaveBeenCalledWith()
  expect(commands.previewMigrationBundle).toHaveBeenCalledWith(bundle)
  expect(commands.stopPlugin).toHaveBeenCalledWith('demo.test-1')
  expect(commands.localBridgeFetch).not.toHaveBeenCalled()
})

it.each([
  ['GET', '/api/config'],
  ['POST', '/api/mcp/status'],
  ['GET', '/api/migration/preview'],
  ['POST', '/api/plugins/demo/stop?x=1'],
  ['POST', '/api/plugins/demo/extra/stop'],
])('通常要求と専用形式に一致しない要求は Rust の許可表で判定する %s %s', (method, path) => {
  const headers = { accept: 'application/json' }
  fetchBridgeCommand(path, method, headers, null)
  expect(commands.localBridgeFetch).toHaveBeenCalledWith(path, method, headers, null)
  expect(commands.getMcpStatus).not.toHaveBeenCalled()
  expect(commands.previewMigrationBundle).not.toHaveBeenCalled()
  expect(commands.stopPlugin).not.toHaveBeenCalled()
})

it('IPC のバイナリ本文、ヘッダー、空応答、失敗を変換する', async () => {
  const result = toBridgeResponse({
    status: 'ok',
    data: { status: 201, contentType: 'application/octet-stream', bodyBase64: 'AP8=' },
  })
  expect(result.status).toBe(201)
  expect(result.headers.get('content-type')).toBe('application/octet-stream')
  expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([0, 255]))
  expect(toBridgeResponse({
    status: 'ok',
    data: { status: 204, contentType: null, bodyBase64: '' },
  }).body).toBeNull()
  expect(() => toBridgeResponse({ status: 'error', error: 'cancelled' })).toThrow('cancelled')
})

it('稼働中で確認済みの接続先が一致した場合だけブラウザを開く', () => {
  const open = vi.fn()
  vi.stubGlobal('window', { open })
  try {
    const status = { running: true, port: 18321 }
    const origin = 'http://127.0.0.1:18321'
    expect(openVerifiedBridge(status, null)).toBe(false)
    expect(openVerifiedBridge(status, 'http://127.0.0.1:18320')).toBe(false)
    expect(openVerifiedBridge({ ...status, running: false }, origin)).toBe(false)
    expect(open).not.toHaveBeenCalled()
    expect(openVerifiedBridge(status, origin)).toBe(true)
    expect(open).toHaveBeenCalledWith(origin, '_blank', 'noopener,noreferrer')
    const validCode = 'a'.repeat(64)
    expect(openVerifiedBridge(status, origin, validCode)).toBe(true)
    expect(open).toHaveBeenLastCalledWith(`${origin}/#code=${validCode}`, '_blank', 'noopener,noreferrer')
    expect(openVerifiedBridge(status, origin, 'invalid-code')).toBe(true)
    expect(open).toHaveBeenLastCalledWith(origin, '_blank', 'noopener,noreferrer')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('メディアを順次読み込み、途中で更新された場合は結合しない', async () => {
  const read = vi.mocked(commands.readPluginMediaChunk)
  const part = (bodyBase64: string, revision = '1') => ({
    status: 'ok' as const,
    data: { contentType: 'image/png', total: 3, revision, bodyBase64 },
  })
  read.mockResolvedValueOnce(part('AAE=')).mockResolvedValueOnce(part('/w=='))
  const response = await fetchPluginMedia('demo', 'banner')
  expect(response.headers.get('content-type')).toBe('image/png')
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0, 1, 255]))
  expect(read.mock.calls).toEqual([['demo', 'banner', 0], ['demo', 'banner', 2]])
  read.mockResolvedValueOnce(part('AAE=')).mockResolvedValueOnce(part('/w==', '2'))
  await expect((await fetchPluginMedia('demo', 'banner')).blob()).rejects.toThrow('changed')
})
