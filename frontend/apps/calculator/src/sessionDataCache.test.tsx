import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { ApiError, calculatorApi } from './api'
import { clearCalculatorSessionCache, writeCachedCalculatorBootstrap } from './sessionDataCache'
import { clearShellSessionSnapshot, writeShellSessionSnapshot } from './shellSessionSnapshot'

function installStorageMock(target: 'localStorage' | 'sessionStorage') {
  const store = new Map<string, string>()
  const mock: Storage = {
    get length() { return store.size },
    clear: vi.fn(() => store.clear()),
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    key: vi.fn((index: number) => Array.from(store.keys())[index] ?? null),
    removeItem: vi.fn((key: string) => { store.delete(key) }),
    setItem: vi.fn((key: string, value: string) => { store.set(key, value) }),
  }
  Object.defineProperty(window, target, { configurable: true, value: mock })
  return mock
}

describe('calculator sessionDataCache', () => {
  beforeEach(() => {
    installStorageMock('localStorage')
    installStorageMock('sessionStorage')
  })

  afterEach(() => {
    cleanup()
    clearCalculatorSessionCache()
    clearShellSessionSnapshot()
    window.sessionStorage.clear()
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it('renders cached records immediately while bootstrap revalidates, and clears on 401', async () => {
    writeShellSessionSnapshot({ authUserId: 'u-1', displayName: '张三', isPlatformAdmin: false })
    writeCachedCalculatorBootstrap({
      actor: { authUserId: 'u-1', displayName: '张三', isPlatformAdmin: false },
      calculations: [
        {
          id: 'calc-1',
          name: '缓存测算',
          version: 1,
          createdAt: '2026-11-27T00:00:00.000Z',
          updatedAt: '2026-11-27T00:00:00.000Z',
          input: {
            currency: 'CNY',
            unit: 'kg',
            quantity: '1',
            purchasePrice: '10',
            purchaseTerms: { prepaymentDays: 0, annualRate: '0' },
            salePrice: '20',
            saleTerms: { days: 0, annualRate: '0' },
            costs: [],
          },
          result: {
            purchaseAmount: '10.00',
            revenueAmount: '20.00',
            purchasePrepaymentFinancingCost: '0.00',
            saleFinancingCost: '0.00',
            additionalCostAmount: '0.00',
            totalCostAmount: '10.00',
            profitPerUnit: '10.00',
            contractProfit: '10.00',
            marginRate: '50.00',
            costBreakdown: [],
          },
        },
      ],
    })

    let rejectBootstrap!: (err: unknown) => void
    vi.spyOn(calculatorApi, 'bootstrap').mockImplementation(
      () => new Promise((_, reject) => { rejectBootstrap = reject }),
    )

    render(<App />)

    expect(screen.getByText('缓存测算')).toBeInTheDocument()
    expect(screen.getByText('张三')).toBeInTheDocument()

    rejectBootstrap(new ApiError('请先登录 PassAuth', 401))
    await waitFor(() => {
      expect(screen.queryByText('缓存测算')).not.toBeInTheDocument()
    })
  })

  it('persists bootstrap ETag in localStorage and reuses cached payload on 304 Not Modified', async () => {
    writeShellSessionSnapshot({ authUserId: 'u-1', displayName: '张三', isPlatformAdmin: false })
    const serverPayload = {
      actor: { authUserId: 'u-1', username: 'zhangsan', displayName: '张三', isPlatformAdmin: false },
      calculations: [],
    }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(serverPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: 'W/"calc-v1"' },
      }))
      .mockResolvedValueOnce(new Response(null, {
        status: 304,
        headers: { ETag: 'W/"calc-v1"' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const first = await calculatorApi.bootstrap()
    expect(first).toEqual(serverPayload)

    const second = await calculatorApi.bootstrap()
    expect(second).toEqual(serverPayload)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const secondHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>
    expect(secondHeaders['If-None-Match']).toBe('W/"calc-v1"')
  })
})
