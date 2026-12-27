import { afterEach, expect, it, vi } from 'vitest'
import { commands } from '@/lib/bindings'
import { selectAssetIdSet, useAssetBoxStore } from './index'

type FetchIpcResult = Awaited<ReturnType<typeof commands.localBridgeFetch>>

const state = useAssetBoxStore.getState

function encodeUtf8Base64(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  let bin = ''
  for (const b of bytes) {
    bin += String.fromCharCode(b)
  }
  return btoa(bin)
}

function okJson(payload: unknown, status = 200): FetchIpcResult {
  return {
    status: 'ok',
    data: {
      status,
      contentType: 'application/json',
      bodyBase64: encodeUtf8Base64(payload),
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAssetBoxStore.setState(useAssetBoxStore.getInitialState(), true)
})

it('複数の表示要求はまとめ、更新前の遅い応答で上書きしない', async () => {
  let finish!: (response: FetchIpcResult) => void
  const pending = new Promise<FetchIpcResult>((resolve) => {
    finish = resolve
  })
  const ipcSpy = vi
    .spyOn(commands, 'localBridgeFetch')
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(okJson({ boxes: [{ id: 'new' }] }))

  const first = state().loadBoxes()
  expect(state().loadBoxes()).toBe(first)
  await state().loadBoxes(true)
  finish(okJson({ boxes: [{ id: 'stale' }] }))
  await first
  expect(ipcSpy).toHaveBeenCalledTimes(2)
  expect(state().boxes[0].id).toBe('new')
  expect(state().loading).toBe(false)
})

it('認証失敗応答 (403/401) 時は平文トークン取得や /api/session へフォールバックせず失敗扱いになる', async () => {
  const ipcSpy = vi
    .spyOn(commands, 'localBridgeFetch')
    .mockResolvedValueOnce(okJson({ error: 'forbidden' }, 403))
    .mockResolvedValueOnce(okJson({ boxes: [] }, 200))

  await state().loadBoxes()
  expect(state().available).toBe(false)
  await state().loadBoxes()
  expect(ipcSpy).toHaveBeenCalledTimes(2)
  expect(
    ipcSpy.mock.calls.some(([path]) => String(path).includes('/api/session')),
  ).toBe(false)
  expect(state().available).toBe(true)
})

it('表示中のライブラリを送信し、切替後に選択を持ち越さない', async () => {
  const ipcSpy = vi
    .spyOn(commands, 'localBridgeFetch')
    .mockResolvedValueOnce(okJson({ libraryId: 'A', boxes: [] }))
    .mockResolvedValueOnce(okJson({ ok: true }))
    .mockResolvedValueOnce(okJson({ libraryId: 'B', boxes: [] }))

  await state().loadBoxes()
  state().toggleSelectAsset('old')
  await state().updateBox('box-1', { name: 'test' })
  expect(ipcSpy.mock.calls[1][2]?.['X-KonoAsset-Library-Id']).toBe('A')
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

it('requiresR18Confirm を含むエラー応答をそのまま呼び出し元へ伝播する', async () => {
  vi.spyOn(commands, 'localBridgeFetch').mockResolvedValueOnce(
    okJson({ error: 'R18 confirmation required', requiresR18Confirm: true }, 409),
  )

  await expect(
    state().createBox({ name: 'adult' }),
  ).rejects.toMatchObject({
    message: 'R18 confirmation required',
    requiresR18Confirm: true,
  })
})
