import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const mockGetLoadStatus = vi.fn()
const mockRequireInitialSetup = vi.fn()

vi.mock('@/lib/bindings', () => ({
  commands: {
    getLoadStatus: () => mockGetLoadStatus(),
    requireInitialSetup: () => mockRequireInitialSetup(),
  },
}))

vi.mock('@/pages/Top', () => ({
  TopPage: () => <div data-testid="top-page" />,
}))
vi.mock('@/pages/LoadError', () => ({
  LoadErrorPage: () => <div data-testid="load-error-page" />,
}))
vi.mock('./tabs/AppearanceTab', () => ({
  AppearanceTab: () => <div data-testid="appearance-tab" />,
}))
vi.mock('./tabs/DataPathSelectTab', () => ({
  DataPathSelectPath: () => <div data-testid="path-tab" />,
}))
vi.mock('./tabs/OtherPreferenceTab', () => ({
  OtherPreferenceTab: () => <div data-testid="details-tab" />,
}))

import { AnimatedSetupPage } from './index'
import { Route as IndexRoute } from '@/routes/index'
import { Route as SetupRoute } from '@/routes/setup'

describe('AnimatedSetupPage branding & startup load-status guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders KonoAsset followed by +Plus with fade-in animation after KonoAsset', () => {
    render(<AnimatedSetupPage />)

    const baseTitle = screen.getByText('KonoAsset')
    const plusTitle = screen.getByText('+Plus')

    expect(baseTitle.style.animation).toContain('slide-in-right')
    expect(baseTitle.style.animation).toContain('0.6s')
    expect(plusTitle.style.animation).toContain('fade-in-plus')
    expect(plusTitle.style.animation).toContain('1.3s')
  })

  it('does not redirect to /setup when startup load failed (prevents unmanaged prefStore error)', async () => {
    mockGetLoadStatus.mockResolvedValue({
      success: false,
      preferenceLoaded: false,
      message: '共有先の metadata が見つかりません',
    })
    mockRequireInitialSetup.mockResolvedValue({ status: 'ok', data: true })

    const loader = IndexRoute.options.loader as () => Promise<unknown>
    const result = await loader()

    expect(mockGetLoadStatus).toHaveBeenCalledTimes(1)
    expect(mockRequireInitialSetup).not.toHaveBeenCalled()
    expect(result).toEqual({
      success: false,
      preferenceLoaded: false,
      message: '共有先の metadata が見つかりません',
    })
  })

  it('redirects to /setup only when startup succeeded and initial setup is required', async () => {
    mockGetLoadStatus.mockResolvedValue({
      success: true,
      preferenceLoaded: true,
      message: null,
    })
    mockRequireInitialSetup.mockResolvedValue({ status: 'ok', data: true })

    const loader = IndexRoute.options.loader as () => Promise<unknown>
    await expect(loader()).rejects.toMatchObject({
      options: { to: '/setup' },
    })
    expect(mockGetLoadStatus).toHaveBeenCalledTimes(1)
    expect(mockRequireInitialSetup).toHaveBeenCalledTimes(1)
  })

  it('redirects /setup back to / when startup load failed', async () => {
    mockGetLoadStatus.mockResolvedValue({
      success: false,
      preferenceLoaded: false,
      message: 'failed',
    })

    const loader = SetupRoute.options.loader as () => Promise<unknown>
    await expect(loader()).rejects.toMatchObject({
      options: { to: '/' },
    })
  })
})
