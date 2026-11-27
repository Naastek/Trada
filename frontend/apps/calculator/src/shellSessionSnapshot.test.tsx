import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import App from './App'
import { calculatorApi, ApiError } from './api'
import { clearShellSessionSnapshot, readShellSessionSnapshot, writeShellSessionSnapshot } from './shellSessionSnapshot'

function installLocalStorageMock() {
  const store = new Map<string, string>()
  const mock: Storage = {
    get length() { return store.size },
    clear: vi.fn(() => store.clear()),
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    key: vi.fn((index: number) => Array.from(store.keys())[index] ?? null),
    removeItem: vi.fn((key: string) => { store.delete(key) }),
    setItem: vi.fn((key: string, value: string) => { store.set(key, value) }),
  }
  Object.defineProperty(window, 'localStorage', { configurable: true, value: mock })
  return mock
}

describe('shellSessionSnapshot', () => {
  beforeEach(() => {
    installLocalStorageMock()
    window.history.replaceState(null, '', '/trada/calculator/')
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  it('reads and writes a valid snapshot and invalidates on revocation or TTL', () => {
    writeShellSessionSnapshot({ authUserId: 'u-1', displayName: '张三', isPlatformAdmin: true })
    expect(readShellSessionSnapshot()).toMatchObject({
      authUserId: 'u-1',
      displayName: '张三',
      isPlatformAdmin: true,
    })

    window.localStorage.setItem(SESSION_REVOKED_STORAGE_KEY, `${Date.now() + 1000}:nonce`)
    expect(readShellSessionSnapshot()).toBeNull()

    window.localStorage.removeItem(SESSION_REVOKED_STORAGE_KEY)
    writeShellSessionSnapshot({ authUserId: 'u-1', displayName: '张三', isPlatformAdmin: false })
    clearShellSessionSnapshot()
    expect(readShellSessionSnapshot()).toBeNull()
  })

  it('ignores snapshot when disabled (e.g. readonlyPreview / permissionDebug)', () => {
    writeShellSessionSnapshot({ authUserId: 'u-1', displayName: '张三', isPlatformAdmin: true })
    expect(readShellSessionSnapshot(true)).toBeNull()
  })

  it('renders AppShell immediately from snapshot while bootstrap is pending, then intercepts on 401', async () => {
    writeShellSessionSnapshot({ authUserId: 'u-1', displayName: '张三', isPlatformAdmin: true })

    let rejectBootstrap!: (err: unknown) => void
    vi.spyOn(calculatorApi, 'bootstrap').mockImplementation(
      () => new Promise((_, reject) => { rejectBootstrap = reject }),
    )

    render(<App />)

    expect(screen.getByText('张三')).toBeInTheDocument()
    expect(screen.getByText('系统管理员')).toBeInTheDocument()
    expect(screen.getByText('正在加载 Calculator…')).toBeInTheDocument()

    rejectBootstrap(new ApiError('请先登录 PassAuth', 401))
    await waitFor(() => {
      expect(screen.queryByText('张三')).not.toBeInTheDocument()
    })
    expect(readShellSessionSnapshot()).toBeNull()
  })
})
