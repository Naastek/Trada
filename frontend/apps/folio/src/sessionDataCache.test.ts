// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as browserTransport from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import { requestConditionalJson } from '../../../integrations/folioCatalog/conditionalFetch'
import { clearAllSwrCaches, createSessionSwrCache } from '../../../integrations/folioCatalog/sessionDataCache'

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

function setShellSession(authUserId: string, savedAt = Date.now()) {
  window.localStorage.setItem(
    SHELL_SESSION_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      authUserId,
      displayName: `User ${authUserId}`,
      isPlatformAdmin: false,
      savedAt,
    }),
  )
}

describe('sessionDataCache', () => {
  beforeEach(() => {
    if (!window.localStorage) {
      Object.defineProperty(window, 'localStorage', { value: createMemoryStorage(), configurable: true })
    }
    if (!window.sessionStorage) {
      Object.defineProperty(window, 'sessionStorage', { value: createMemoryStorage(), configurable: true })
    }
    window.localStorage.clear()
    window.sessionStorage.clear()
    clearAllSwrCaches()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearAllSwrCaches()
  })

  it('isolates cached entries strictly by authUserId', () => {
    const cache = createSessionSwrCache<{ value: string }>({ key: 'test.isolation.v1' })
    setShellSession('user-a')
    cache.write({ value: 'secret-a' }, 'user-a')

    expect(cache.read('user-a')).toEqual({ value: 'secret-a' })
    expect(cache.read('user-b')).toBeNull()

    setShellSession('user-b')
    expect(cache.read()).toBeNull()

    setShellSession('user-a')
    expect(cache.read()).toEqual({ value: 'secret-a' })
  })

  it('invalidates cached entries when trada:session-revoked-at is newer than savedAt', () => {
    const cache = createSessionSwrCache<{ value: string }>({ key: 'test.revoked.v1' })
    const now = Date.now()
    setShellSession('user-a', now - 5_000)
    cache.write({ value: 'before-revoke' }, 'user-a')
    expect(cache.read('user-a')).toEqual({ value: 'before-revoke' })

    window.localStorage.setItem(SESSION_REVOKED_STORAGE_KEY, `${now + 10_000}:logout`)
    expect(cache.read('user-a')).toBeNull()
  })

  it('skips reading/writing and clears memory when read-only preview is active', () => {
    const cache = createSessionSwrCache<{ value: string }>({ key: 'test.preview.v1' })
    setShellSession('user-a')
    cache.write({ value: 'live-data' }, 'user-a')
    expect(cache.read('user-a')).toEqual({ value: 'live-data' })

    vi.spyOn(browserTransport, 'isReadOnlyPreviewActive').mockReturnValue(true)
    expect(cache.read('user-a')).toBeNull()
    cache.write({ value: 'should-not-write' }, 'user-a')

    vi.spyOn(browserTransport, 'isReadOnlyPreviewActive').mockReturnValue(false)
    expect(cache.read('user-a')).toBeNull()
  })

  it('gracefully degrades to memory-only when sessionStorage throws QuotaExceededError', () => {
    const cache = createSessionSwrCache<{ value: string }>({ key: 'test.quota.v1' })
    setShellSession('user-a')

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })

    expect(() => cache.write({ value: 'mem-only' }, 'user-a')).not.toThrow()
    expect(cache.read('user-a')).toEqual({ value: 'mem-only' })
  })

  it('persists entries in localStorage across tab restarts (sessionStorage cleared) with ETag metadata', () => {
    const cache1 = createSessionSwrCache<{ value: string }>({ key: 'test.persist.v2' })
    setShellSession('user-a')
    cache1.write({ value: 'persisted-a' }, 'user-a', 'W/"etag-1"')

    // Simulate closing and reopening the tab: sessionStorage is wiped, new cache instance has empty memory.
    window.sessionStorage.clear()
    const cache2 = createSessionSwrCache<{ value: string }>({ key: 'test.persist.v2' })
    expect(cache2.readWithMeta('user-a')).toMatchObject({
      data: { value: 'persisted-a' },
      etag: 'W/"etag-1"',
      authUserId: 'user-a',
    })
  })

  it('sends If-None-Match on conditional GET, reuses cached payload on 304, updates on 200, and bypasses in readonlyPreview', async () => {
    const cache = createSessionSwrCache<{ version: number; items: string[] }>({ key: 'test.cond.v2' })
    setShellSession('user-a')

    const seenHeaders: Array<string | null> = []
    let call = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        call += 1
        const headers = new Headers(init?.headers)
        seenHeaders.push(headers.get('If-None-Match'))
        if (call === 1) {
          return new Response(JSON.stringify({ version: 1, items: ['alpha'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', ETag: 'W/"v1"' },
          })
        }
        if (call === 2) {
          return new Response(null, { status: 304, headers: { ETag: 'W/"v1"' } })
        }
        if (call === 3) {
          return new Response(JSON.stringify({ version: 2, items: ['alpha', 'beta'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', ETag: 'W/"v2"' },
          })
        }
        return new Response(JSON.stringify({ version: 3, items: ['preview'] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: 'W/"v3"' },
        })
      }),
    )

    const r1 = await requestConditionalJson({ url: '/api/items', cache, authUserId: 'user-a' })
    expect(r1).toEqual({ version: 1, items: ['alpha'] })
    expect(seenHeaders[0]).toBeNull()
    expect(cache.readEtag('user-a')).toBe('W/"v1"')

    const r2 = await requestConditionalJson({ url: '/api/items', cache, authUserId: 'user-a' })
    expect(r2).toEqual({ version: 1, items: ['alpha'] })
    expect(seenHeaders[1]).toBe('W/"v1"')

    const r3 = await requestConditionalJson({ url: '/api/items', cache, authUserId: 'user-a' })
    expect(r3).toEqual({ version: 2, items: ['alpha', 'beta'] })
    expect(seenHeaders[2]).toBe('W/"v1"')
    expect(cache.readEtag('user-a')).toBe('W/"v2"')

    // Read-only preview must not send If-None-Match or write to cache
    vi.spyOn(browserTransport, 'isReadOnlyPreviewActive').mockReturnValue(true)
    const r4 = await requestConditionalJson({ url: '/api/items', cache, authUserId: 'user-a' })
    expect(r4).toEqual({ version: 3, items: ['preview'] })
    expect(seenHeaders[3]).toBeNull()
    vi.spyOn(browserTransport, 'isReadOnlyPreviewActive').mockReturnValue(false)
    expect(cache.read('user-a')).toBeNull()
  })

  it('clears caches on 401/403 from conditional GET', async () => {
    const cache = createSessionSwrCache<{ value: string }>({ key: 'test.cond.auth.v2' })
    setShellSession('user-a')
    cache.write({ value: 'cached' }, 'user-a', 'W/"v1"')

    const onSessionExpired = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ message: '未登录' }), { status: 401 })),
    )

    await expect(
      requestConditionalJson({ url: '/api/items', cache, authUserId: 'user-a', onSessionExpired }),
    ).rejects.toThrow('未登录')
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
    expect(cache.read('user-a')).toBeNull()
  })
})
