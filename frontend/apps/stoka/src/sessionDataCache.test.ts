// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import type { User } from './types'
import { emptyData } from './types'
import { useAppData } from './hooks/useAppData'
import {
  clearStokaSessionCache,
  readCachedStokaAppData,
  readCachedStokaUser,
  writeCachedStokaAppData,
  writeCachedStokaUser,
} from './sessionDataCache'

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

function rowsResponse(rows: unknown[] = []) {
  return new Response(JSON.stringify({ rows }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('stoka sessionDataCache and progressive loading', () => {
  let localStorageMock: Storage

  beforeEach(() => {
    localStorageMock = installStorageMock('localStorage')
    installStorageMock('sessionStorage')
  })

  afterEach(() => {
    clearStokaSessionCache()
    window.localStorage.clear()
    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/trada/stoka/')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('isolates cached AppData by user account and invalidates on revocation or debug mode', () => {
    const userA: User = { id: 'u-a', authUserId: 'auth-a', username: 'a', displayName: 'A', role: 'admin' }
    const userB: User = { id: 'u-b', authUserId: 'auth-b', username: 'b', displayName: 'B', role: 'admin' }

    const dataA = { ...emptyData, products: [{ id: 'p-a', code: 'PA', name: 'Product A' }] } as unknown as typeof emptyData
    writeCachedStokaUser(userA)
    writeCachedStokaAppData(userA, dataA)

    expect(readCachedStokaUser('auth-a')?.id).toBe('u-a')
    expect(readCachedStokaUser('auth-b')).toBeNull()
    expect(readCachedStokaAppData(userA)?.products).toHaveLength(1)
    expect(readCachedStokaAppData(userB)).toBeNull()

    window.localStorage.setItem(SESSION_REVOKED_STORAGE_KEY, `${Date.now() + 1000}:revoked`)
    expect(readCachedStokaAppData(userA)).toBeNull()
    expect(readCachedStokaUser('auth-a')).toBeNull()

    window.localStorage.removeItem(SESSION_REVOKED_STORAGE_KEY)
    writeCachedStokaAppData(userA, dataA)
    window.history.replaceState(null, '', '/trada/stoka/?passauthDebug=1')
    expect(readCachedStokaAppData(userA)).toBeNull()
  })

  it('degrades gracefully to in-memory cache when localStorage throws QuotaExceededError', () => {
    const user: User = { id: 'u-q', authUserId: 'auth-q', username: 'q', displayName: 'Q', role: 'admin' }
    const spy = vi.spyOn(localStorageMock, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })

    const data = { ...emptyData, warehouses: [{ id: 'w-1', code: 'W1', name: 'Main' }] } as unknown as typeof emptyData
    writeCachedStokaAppData(user, data)

    expect(spy).toHaveBeenCalled()
    expect(readCachedStokaAppData(user)?.warehouses).toHaveLength(1)
  })

  it('unblocks loading as soon as activeView primary endpoints resolve while secondary endpoints finish in background', async () => {
    const user: User = { id: 'admin', authUserId: 'auth-admin', username: 'admin', displayName: '管理员', role: 'admin' }
    let releaseInventory!: (res: Response) => void

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/inventories')) {
        return new Promise<Response>((resolve) => {
          releaseInventory = resolve
        })
      }
      if (url.endsWith('/products')) {
        return rowsResponse([{ id: 'p-1', code: 'P1', name: 'Prod 1' }])
      }
      return rowsResponse([])
    })
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(() => useAppData({ user, ready: true, activeView: 'products' }))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.data.products).toHaveLength(1)
    expect(result.current.data.inventories).toEqual([])

    releaseInventory(rowsResponse([{ id: 'inv-1' }]))
    await waitFor(() => expect(result.current.data.inventories).toHaveLength(1))
  })

  it('sends If-None-Match for rows() and reuses localStorage cache on 304 Not Modified', async () => {
    const user: User = { id: 'u-etag', authUserId: 'auth-etag', username: 'etag', displayName: 'ETag', role: 'admin' }
    writeCachedStokaUser(user)
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ rows: [{ id: 'w-1', code: 'W1', name: 'Main' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: 'W/"wh-v1"' },
      }))
      .mockResolvedValueOnce(new Response(null, {
        status: 304,
        headers: { ETag: 'W/"wh-v1"' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const { rows } = await import('./api/client')
    const first = await rows<{ id: string; code: string; name: string }>('/api/warehouses')
    expect(first).toEqual([{ id: 'w-1', code: 'W1', name: 'Main' }])

    const second = await rows<{ id: string; code: string; name: string }>('/api/warehouses')
    expect(second).toEqual([{ id: 'w-1', code: 'W1', name: 'Main' }])
    const secondHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>
    expect(secondHeaders['If-None-Match']).toBe('W/"wh-v1"')
  })
})
