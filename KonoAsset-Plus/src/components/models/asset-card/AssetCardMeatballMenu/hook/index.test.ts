import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { commands } from '@/lib/bindings'
import { useAssetCardMeatballMenu } from '.'

vi.mock('@/lib/bindings', () => ({
  commands: {
    getBoothUrl: vi.fn().mockResolvedValue({ status: 'ok', data: 'url' }),
    openBoothUrl: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
  },
}))
vi.mock('@/hooks/use-localization', () => ({ useLocalization: () => ({}) }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({}) }))
vi.mock('@/stores/AssetSummaryViewStore', () => ({
  useAssetSummaryViewStore: vi.fn(),
}))
vi.mock('@/stores/dialogs/DataManagementDialogStore', () => ({
  useDataManagementDialogStore: () => ({}),
}))
vi.mock('@/components/context/PreferenceContext', async () => {
  const { createContext } = await import('react')
  return { PreferenceContext: createContext({ preference: {} }) }
})

describe('アセットカードの BOOTH 操作', () => {
  it('表示時には通信せず、操作時に現在の商品だけを開く', async () => {
    const { result, rerender } = renderHook(
      (boothItemID: number) =>
        useAssetCardMeatballMenu({ id: 'a', boothItemID }),
      { initialProps: 111111 },
    )
    rerender(222222)
    expect(commands.getBoothUrl).not.toHaveBeenCalled()
    expect(commands.openBoothUrl).not.toHaveBeenCalled()
    await result.current.openBoothPage?.()
    expect(commands.openBoothUrl).toHaveBeenCalledExactlyOnceWith(222222)
  })

  it.each([undefined, 0, -1, 1.5, NaN])(
    '商品番号 %s では開けない',
    (boothItemID) => {
      const { result } = renderHook(() =>
        useAssetCardMeatballMenu({ id: 'a', boothItemID }),
      )
      expect(result.current.openBoothPage).toBeUndefined()
    },
  )
})
