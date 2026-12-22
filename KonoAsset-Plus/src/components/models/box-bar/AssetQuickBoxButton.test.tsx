import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AssetQuickBoxButton } from './AssetQuickBoxButton'

const readFlag = vi.fn(() => false)
const state = {
  available: true,
  boxes: Array.from({ length: 300 }, (_, i) => ({
    id: String(i),
    name: `Box ${i}`,
    get isR18Default() {
      return readFlag()
    },
  })),
  assetBoxMap: { asset: ['1'] },
  normalBoxCount: 300,
  maxNormalBoxes: 300,
}

vi.mock('@/stores/AssetBoxStore', () => ({
  useAssetBoxStore: (select: (s: typeof state) => unknown) => select(state),
}))

it('skips list scans while closed and keeps box search available on open', () => {
  const view = render(<AssetQuickBoxButton assetId="asset" />)
  const button = view.getByRole('button')
  expect(button.textContent).toBe('1')
  expect(readFlag).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(view.getByText('Box 299')).toBeTruthy()
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'box 299' } })
  expect(view.queryByText('Box 1')).toBeNull()
  expect(view.getByText('Box 299')).toBeTruthy()
  view.unmount()
})
