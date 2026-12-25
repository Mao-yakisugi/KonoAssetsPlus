import { afterEach, expect, it, vi } from 'vitest'
import { selectAssetIdSet, useAssetBoxStore } from './index'

const state = useAssetBoxStore.getState

afterEach(() => {
  vi.unstubAllGlobals()
  useAssetBoxStore.setState(useAssetBoxStore.getInitialState(), true)
})

it('複数の表示要求はまとめ、更新前の遅い応答で上書きしない', async () => {
  vi.stubGlobal('__KAP_BRIDGE_TOKEN__', 'test')
  let finish!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    finish = resolve
  })
  const fetchMock = vi
    .fn()
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json({ boxes: [{ id: 'new' }] }))
  vi.stubGlobal('fetch', fetchMock)
  const first = state().loadBoxes()
  expect(state().loadBoxes()).toBe(first)
  await state().loadBoxes(true)
  finish(Response.json({ boxes: [{ id: 'stale' }] }))
  await first
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(state().boxes[0].id).toBe('new')
  expect(state().loading).toBe(false)
})

it('セッション拒否後は古いトークンを再利用せず IPC から再取得する', async () => {
  vi.stubGlobal('__KAP_BRIDGE_TOKEN__', 'old')
  const { commands } = await import('@/lib/bindings')
  const tokenSpy = vi
    .spyOn(commands, 'getLocalBridgeToken')
    .mockResolvedValue('new')
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ boxes: [] }))
  vi.stubGlobal('fetch', fetchMock)
  await state().loadBoxes()
  expect(state().available).toBe(false)
  await state().loadBoxes()
  expect(tokenSpy).toHaveBeenCalledTimes(1)
  expect(
    fetchMock.mock.calls.some(([url]) => String(url).includes('/api/session')),
  ).toBe(false)
  expect(fetchMock.mock.calls[1][1].headers['X-KonoAsset-Token']).toBe('new')
  expect(state().available).toBe(true)
  tokenSpy.mockRestore()
})

it('表示中のライブラリを送信し、切替後に選択を持ち越さない', async () => {
  vi.stubGlobal('__KAP_BRIDGE_TOKEN__', 'test')
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ libraryId: 'A', boxes: [] }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ libraryId: 'B', boxes: [] }))
  vi.stubGlobal('fetch', fetchMock)
  await state().loadBoxes()
  state().toggleSelectAsset('old')
  await state().updateBox('box-1', { name: 'test' })
  expect(fetchMock.mock.calls[1][1].headers['X-KonoAsset-Library-Id']).toBe('A')
  expect(state().libraryId).toBe('B')
  expect(state().selectedAssetIds).toEqual([])
})

it('大量選択では同じ索引を再利用し、選択変更時だけ更新する', () => {
  const ids = Array.from({ length: 10000 }, (_, i) => String(i))
  state().selectAllVisible(ids)
  const selected = selectAssetIdSet(state())
  expect(selected.size).toBe(ids.length)
  state().setBoxSearchQuery('test')
  expect(selectAssetIdSet(state())).toBe(selected)
  state().toggleSelectAsset('9999')
  expect(selectAssetIdSet(state()).has('9999')).toBe(false)
  state().clearSelection()
  expect(selectAssetIdSet(state()).size).toBe(0)
})

it('トークンローテーション後の 401 応答時にキャッシュを破棄して最新トークンで1回だけリトライし成功する', async () => {
  vi.stubGlobal('__KAP_BRIDGE_TOKEN__', 'stale-token')
  const { commands } = await import('@/lib/bindings')
  const tokenSpy = vi
    .spyOn(commands, 'getLocalBridgeToken')
    .mockResolvedValue('rotated-token')
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ error: 'unauthorized' }, { status: 401 }),
    )
    .mockResolvedValueOnce(Response.json({ libraryId: 'L1', boxes: [{ id: 'b1' }] }))
  vi.stubGlobal('fetch', fetchMock)

  await state().loadBoxes()

  expect(tokenSpy).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(fetchMock.mock.calls[0][1].headers['X-KonoAsset-Token']).toBe(
    'stale-token',
  )
  expect(fetchMock.mock.calls[1][1].headers['X-KonoAsset-Token']).toBe(
    'rotated-token',
  )
  expect(
    (window as Window & { __KAP_BRIDGE_TOKEN__?: string })
      .__KAP_BRIDGE_TOKEN__,
  ).toBeUndefined()
  expect(state().available).toBe(true)
  expect(state().boxes[0].id).toBe('b1')
  tokenSpy.mockRestore()
})

it('401 が連続した場合は1回だけリトライして終了し無限ループしない', async () => {
  vi.stubGlobal('__KAP_BRIDGE_TOKEN__', 'stale-1')
  const { commands } = await import('@/lib/bindings')
  const tokenSpy = vi
    .spyOn(commands, 'getLocalBridgeToken')
    .mockResolvedValue('stale-2')
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      Response.json({ error: 'unauthorized' }, { status: 401 }),
    )
  vi.stubGlobal('fetch', fetchMock)

  await state().loadBoxes()

  expect(tokenSpy).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(state().available).toBe(false)
  tokenSpy.mockRestore()
})
