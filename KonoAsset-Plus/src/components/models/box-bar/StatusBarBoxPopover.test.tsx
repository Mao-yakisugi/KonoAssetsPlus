import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { StatusBarBoxPopover } from './StatusBarBoxPopover'

const loadBoxesMock = vi.fn(async () => {})
const offlineState = {
  available: false,
  loading: false,
  boxes: [],
  activeBoxId: 'all',
  hideR18InAll: false,
  selectionMode: false,
  maxNormalBoxes: 300,
  normalBoxCount: 0,
  loadBoxes: loadBoxesMock,
  setActiveBoxId: vi.fn(),
  setHideR18InAll: vi.fn(),
  toggleSelectionMode: vi.fn(),
  createBox: vi.fn(),
  updateBox: vi.fn(),
  deleteBox: vi.fn(),
  clearBox: vi.fn(),
  shareBox: vi.fn(),
  previewImportSharedBox: vi.fn(),
  importSharedBox: vi.fn(),
}

vi.mock('@/stores/AssetBoxStore', () => ({
  isExtDisabled: () => false,
  useAssetBoxStore: (select: (s: typeof offlineState) => unknown) =>
    select(offlineState),
}))

it('shows box button and reconnect guidance even when local bridge is offline', () => {
  const view = render(<StatusBarBoxPopover />)
  const trigger = view.getByRole('button', { name: /ボックス/ })
  expect(trigger).toBeTruthy()
  fireEvent.click(trigger)
  expect(view.getByText(/ボックス（未接続）/)).toBeTruthy()
  const reconnectBtn = view.getByRole('button', { name: /再接続/ })
  fireEvent.click(reconnectBtn)
  expect(loadBoxesMock).toHaveBeenCalledTimes(1)
  view.unmount()
})
