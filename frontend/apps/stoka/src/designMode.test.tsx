import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { createStokaDesignModeFetch, isStokaDesignModeEnabled, setupStokaDesignMode } from './designMode'

async function findLazyPageHeading(name: string) {
  return screen.findByRole('heading', { name }, { timeout: 5000 })
}

describe('Stoka Design Mode', () => {
  beforeEach(() => {
    const localStorageData = new Map<string, string>()
    const localStorageMock = {
      getItem: vi.fn((key: string) => localStorageData.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        localStorageData.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        localStorageData.delete(key)
      }),
      clear: vi.fn(() => {
        localStorageData.clear()
      }),
    }

    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.localStorage.clear()
    window.history.replaceState(null, '', '/trada/stoka/')
  })

  it('only enables fixtures for development design mode', () => {
    expect(isStokaDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'true' })).toBe(true)
    expect(isStokaDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'false' })).toBe(false)
    expect(isStokaDesignModeEnabled({ DEV: false, VITE_DESIGN_MODE: 'true' })).toBe(false)
  })

  it('does not install fixtures outside development design mode', () => {
    const productionFetch = vi.fn()

    vi.stubGlobal('fetch', productionFetch)
    setupStokaDesignMode({ DEV: false, VITE_DESIGN_MODE: 'true' })

    expect(globalThis.fetch).toBe(productionFetch)
  })

  it('renders supply overview, full matrix, and shipment pages without backend services', async () => {
    vi.stubGlobal('fetch', createStokaDesignModeFetch())
    window.history.replaceState(null, '', '/trada/stoka/')
    window.localStorage.setItem('stoka:active-view:DESIGN-STOKA-USER', 'coverage_board')

    render(<App />)

    expect(await findLazyPageHeading('供货总览')).toBeInTheDocument()
    expect((await screen.findAllByText(/黄油鸡排客户/)).length).toBeGreaterThan(0)

    await userEvent.click(screen.getByRole('button', { name: '全盘透视' }))
    expect(await findLazyPageHeading('全盘透视')).toBeInTheDocument()
    expect((await screen.findAllByText(/上海港一仓/)).length).toBeGreaterThan(0)

    await userEvent.click(screen.getByRole('button', { name: '船期安排' }))
    expect(await findLazyPageHeading('船期安排')).toBeInTheDocument()
    expect(await screen.findByText('DESIGN-SHIP-001')).toBeInTheDocument()
  })
})
