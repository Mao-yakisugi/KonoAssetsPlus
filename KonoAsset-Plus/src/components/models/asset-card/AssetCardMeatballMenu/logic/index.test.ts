import { describe, expect, it, vi } from 'vitest'
import { openBoothUrl } from '.'
import { commands } from '@/lib/bindings'

vi.mock('@/lib/bindings', () => {
  return {
    commands: {
      openBoothUrl: vi.fn(),
      requestAssetDeletion: vi.fn(),
    },
  }
})

describe('AssetCardMeatballMenu logic: openBoothUrl', () => {
  it('calls commands.openBoothUrl and returns null on success', async () => {
    vi.mocked(commands.openBoothUrl).mockResolvedValueOnce({
      status: 'ok',
      data: null,
    })

    const err = await openBoothUrl(6833178)

    expect(commands.openBoothUrl).toHaveBeenCalledWith(6833178)
    expect(err).toBeNull()
  })

  it('returns error message when commands.openBoothUrl fails', async () => {
    vi.mocked(commands.openBoothUrl).mockResolvedValueOnce({
      status: 'error',
      error: 'Invalid BOOTH item ID',
    })

    const err = await openBoothUrl(0)

    expect(commands.openBoothUrl).toHaveBeenCalledWith(0)
    expect(err).toBe('Invalid BOOTH item ID')
  })

  it('Tauri との通信例外も画面に表示できるエラーとして返す', async () => {
    vi.mocked(commands.openBoothUrl).mockRejectedValueOnce(new Error('offline'))
    await expect(openBoothUrl(6833178)).resolves.toBe('offline')
  })
})
