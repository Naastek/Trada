// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as browserTransport from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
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
})
