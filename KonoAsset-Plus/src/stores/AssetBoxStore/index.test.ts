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

it('セッション拒否後は古いトークンを再利用しない', async () => {
  vi.stubGlobal('__KAP_BRIDGE_TOKEN__', 'old')
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ token: 'new' }))
    .mockResolvedValueOnce(Response.json({ boxes: [] }))
  vi.stubGlobal('fetch', fetchMock)
  await state().loadBoxes()
  expect(state().available).toBe(false)
  await state().loadBoxes()
  expect(fetchMock.mock.calls[1][0]).toMatch(/\/api\/session$/)
  expect(fetchMock.mock.calls[2][1].headers['X-KonoAsset-Token']).toBe('new')
  expect(state().available).toBe(true)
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
