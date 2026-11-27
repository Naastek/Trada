// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import App from './App'
import { clearAllPactaCaches, getContractsCache, pactaBootstrapCache } from './dataCache'
import type { PactaBootstrapResponse, PactaContractSummary } from './types'

const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() { return store.size },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => { store.delete(key) },
    setItem: (key: string, value: string) => { store.set(key, String(value)) },
  }
}

const mockBootstrap: PactaBootstrapResponse = {
  actor: {
    authUserId: 'user-1',
    username: 'pacta-user',
    displayName: '履约测试员',
    isPlatformAdmin: false,
    role: 'admin',
    customerGroupIds: [],
    phone: '13800001111',
  },
  catalog: {
    groups: [],
    entities: [],
    serviceCompanies: [],
    customers: [],
    upstreamCompanies: [],
    products: [],
    locations: [],
    shipFromWarehouses: [],
    receivingWarehouses: [],
  },
  preferences: {
    authUserId: 'user-1',
    username: 'pacta-user',
    displayName: '履约测试员',
    role: 'admin',
    customerGroupIds: [],
    phone: '',
    defaultCustomerGroupId: null,
    customerHeaderDefaults: {},
    favoriteWarehouseIds: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  personalSignatures: [],
  signingPresets: [],
  pendingAttributionCount: 0,
}

const mockContract: PactaContractSummary = {
  contractId: 'c-1',
  code: 'FC-000001',
  title: '正新起酥油年度销售合同',
  originalContractNumber: 'XS-2026-001',
  contractKind: 'sale',
  documentNature: 'formal',
  status: 'active',
  customerGroupId: 'grp-1',
  customerGroupName: '正新集团',
  parentContractId: null,
  effectiveDate: '2026-01-01',
  expiryDate: '2026-12-31',
  ownEntityIds: ['own-1'],
  ownEntityNames: ['恒伟实创'],
  counterpartyEntityIds: ['cust-1'],
  counterpartyEntityNames: ['上海正新食品有限公司'],
  dealId: null,
  dealCode: null,
  dealName: null,
  productProgress: [],
  orders: [],
  summary: {
    totalOrderLines: 0,
    pendingPickupLines: 0,
    pickedUpInTransitLines: 0,
    receivedLines: 0,
  },
}

describe('Pacta SWR cache and concurrent cold-start', () => {
  beforeEach(() => {
    if (!window.localStorage) {
      Object.defineProperty(window, 'localStorage', { value: createMemoryStorage(), configurable: true })
    }
    if (!window.sessionStorage) {
      Object.defineProperty(window, 'sessionStorage', { value: createMemoryStorage(), configurable: true })
    }
    window.localStorage.clear()
    window.sessionStorage.clear()
    clearAllPactaCaches()
    window.history.replaceState(null, '', '/?view=contracts')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearAllPactaCaches()
  })

  it('launches listContracts concurrently with bootstrap on cold start', async () => {
    let resolveBootstrap!: (value: PactaBootstrapResponse) => void
    const bootstrapSpy = vi.spyOn(api, 'bootstrap').mockImplementation(
      () =>
        new Promise<PactaBootstrapResponse>((resolve) => {
          resolveBootstrap = resolve
        }),
    )
    const contractsSpy = vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: [mockContract] })

    render(<App />)

    expect(bootstrapSpy).toHaveBeenCalledTimes(1)
    expect(contractsSpy).toHaveBeenCalledTimes(1)

    resolveBootstrap(mockBootstrap)
    expect(await screen.findByText('XS-2026-001')).toBeInTheDocument()
  })

  it('renders cached bootstrap and contracts at 0ms while refreshing silently in background', async () => {
    window.localStorage.setItem(
      SHELL_SESSION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        authUserId: 'user-1',
        displayName: '履约测试员',
        isPlatformAdmin: false,
        savedAt: Date.now(),
      }),
    )
    pactaBootstrapCache.write(mockBootstrap, 'user-1')
    getContractsCache('all', 'active').write({ contracts: [mockContract] }, 'user-1')

    vi.spyOn(api, 'bootstrap').mockImplementation(() => new Promise(() => {}))
    vi.spyOn(api, 'listContracts').mockImplementation(() => new Promise(() => {}))

    render(<App />)

    expect(screen.queryByText(/正在加载/)).not.toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByText('XS-2026-001')).toBeInTheDocument()
    })
  })

  it('persists ETag and reuses cached contracts on 304 Not Modified without re-downloading payload', async () => {
    window.localStorage.setItem(
      SHELL_SESSION_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        authUserId: 'user-1',
        displayName: '履约测试员',
        isPlatformAdmin: false,
        savedAt: Date.now(),
      }),
    )

    const seenIfNoneMatch: Array<string | null> = []
    let call = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        call += 1
        seenIfNoneMatch.push(new Headers(init?.headers).get('If-None-Match'))
        if (call === 1) {
          return new Response(JSON.stringify({ contracts: [mockContract] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', ETag: 'W/"pacta-c1"' },
          })
        }
        return new Response(null, { status: 304, headers: { ETag: 'W/"pacta-c1"' } })
      }),
    )

    const first = await api.listContracts({ kind: 'all', status: 'active' })
    expect(first.contracts).toHaveLength(1)
    expect(seenIfNoneMatch[0]).toBeNull()

    const second = await api.listContracts({ kind: 'all', status: 'active' })
    expect(second.contracts).toHaveLength(1)
    expect(second.contracts[0]!.originalContractNumber).toBe('XS-2026-001')
    expect(seenIfNoneMatch[1]).toBe('W/"pacta-c1"')
  })
})
