// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { PreviewChromeContext } from '../../../../trada/design-system/src/previewContext'
import { App } from './App'
import { safeNextPath } from './routes/loginNextPath'
import { render } from './App.testHelpers'
import { createPassAuthFixture } from './App.testFixture'

const { adminAccount, operatorAccount, jsonResponse, mockedPassAuthApiPath, mockFetchForAdmin } = createPassAuthFixture()

describe('PassAuth UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    const localStorageStore = new Map<string, string>()
    const localStorageMock: Storage = {
      get length() {
        return localStorageStore.size
      },
      clear: vi.fn(() => localStorageStore.clear()),
      getItem: vi.fn((key: string) => localStorageStore.get(key) ?? null),
      key: vi.fn((index: number) => Array.from(localStorageStore.keys())[index] ?? null),
      removeItem: vi.fn((key: string) => {
        localStorageStore.delete(key)
      }),
      setItem: vi.fn((key: string, value: string) => {
        localStorageStore.set(key, value)
      }),
    }
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    })
    window.history.replaceState(null, '', '/')
  })

  it('admin can inspect another account effective access in the drawer audit tab without impersonating it', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /成员目录/i }))
    await screen.findByRole('heading', { name: /成员目录/i })
    await user.click(await screen.findByRole('button', { name: /配置角色与权限.*operator/i }))
    const drawer = await screen.findByRole('dialog')
    await user.click(within(drawer).getByRole('tab', { name: '生效核查' }))

    expect(await within(drawer).findByText('8 款业务软件生效状态核查')).toBeInTheDocument()
    expect(await within(drawer).findByText('Stoka 共享访问开关未打开')).toBeInTheDocument()

    expect(fetchMock).not.toHaveBeenCalledWith('/api/auth/login', expect.anything())
    const mutatingOperatorRequests = fetchMock.mock.calls.filter(([input, init]) => {
      const method = init?.method ?? 'GET'
      return String(input).includes('/api/passauth/accounts/auth-user-operator') && method !== 'GET'
    })
    expect(mutatingOperatorRequests).toHaveLength(0)
  })

  it('keeps login and diagnostics view read-only without mutating requests', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: '登录与诊断' }))
    expect(await screen.findByRole('heading', { name: '登录与诊断' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET')).toHaveLength(0)
  })

  it('normal user sees their own account and platform switch without PassAuth admin controls', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = mockedPassAuthApiPath(input)

      if (url === '/api/auth/me') {
        return jsonResponse({
          account: {
            ...adminAccount,
            id: 'auth-user-normal',
            username: 'normal-user',
            displayName: '普通用户',
            isPlatformAdmin: false,
            grants: [
              { accountId: 'auth-user-normal', moduleKey: 'formdesk', enabled: true },
              { accountId: 'auth-user-normal', moduleKey: 'stoka', enabled: false },
              { accountId: 'auth-user-normal', moduleKey: 'seal', enabled: false },
              { accountId: 'auth-user-normal', moduleKey: 'expenses', enabled: false },
            ],
          },
        })
      }

      if (url === '/api/auth/password') {
        return jsonResponse({ ok: true })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(screen.getAllByText(/normal-user/i).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/普通用户/i).length).toBeGreaterThan(0)
    const appSwitch = screen.getByRole('button', { name: '所有应用' })
    await user.hover(appSwitch)
    const switchMenu = await screen.findByRole('menu', { name: '所有应用' })
    expect(within(switchMenu).getByRole('menuitem', { name: /FormDesk 制单/i })).toHaveAttribute('href', '/trada/formdesk/')
    expect(within(switchMenu).getByRole('menuitem', { name: /Stoka 计划/i })).toHaveAttribute('href', '/trada/stoka/')
    expect(within(switchMenu).getByRole('menuitem', { name: /PassAuth 账号/i })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { name: /修改密码/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /用户与权限/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /权限检查/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /^账号$/i })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())
  })

  it.each([
    ['/trada/formdesk/', 'FormDesk'],
    ['/trada/stoka/', 'Stoka'],
    ['/trada/seal/', 'Seal'],
    ['/trada/expenses/', 'Expenses'],
  ])('forces temporary-password users to change their password before opening %s', async (nextPath) => {
    window.history.replaceState(null, '', `/trada/login?next=${nextPath}`)
    const temporaryAccount = {
      ...adminAccount,
      id: 'auth-user-operator',
      username: 'operator',
      displayName: '运营账号',
      isPlatformAdmin: false,
      mustChangePassword: true,
      grants: [
        { accountId: 'auth-user-operator', moduleKey: 'formdesk', enabled: true },
        { accountId: 'auth-user-operator', moduleKey: 'stoka', enabled: true },
        { accountId: 'auth-user-operator', moduleKey: 'seal', enabled: true },
        { accountId: 'auth-user-operator', moduleKey: 'expenses', enabled: true },
      ],
    }
    let isAuthenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'

      if (url === '/trada/passauth/api/auth/me' && method === 'GET') {
        return jsonResponse({ account: isAuthenticated ? temporaryAccount : null })
      }

      if (url === '/trada/passauth/api/auth/login' && method === 'POST') {
        isAuthenticated = true
        return jsonResponse({ account: temporaryAccount })
      }

      if (url.endsWith('/api/auth/presence/heartbeat') && method === 'POST') {
        return jsonResponse({ onlineCount: 1, users: [{ id: temporaryAccount.id, name: temporaryAccount.displayName }], recentOfflineUsers: [] })
      }

      throw new Error(`Unexpected request: ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'temporary-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    expect(await screen.findByRole('heading', { name: /请先修改临时密码/i })).toBeInTheDocument()
    expect(screen.getByText(/修改完成后将自动进入所选软件/i)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /我的账号/i })).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/passauth/api/auth/presence/heartbeat',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('lands directly on PassAuth after a required password change without forcing a second login and honors trustDevice option', async () => {
    window.history.replaceState(null, '', '/trada/passauth/')
    const temporaryAccount = {
      ...operatorAccount,
      mustChangePassword: true,
    }
    const readyAccount = {
      ...temporaryAccount,
      mustChangePassword: false,
    }
    let passwordBody: Record<string, unknown> | null = null
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: passwordBody ? readyAccount : temporaryAccount })
      }
      if (url === '/trada/passauth/api/auth/password' && init?.method === 'POST') {
        passwordBody = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
        return jsonResponse({ ok: true, account: readyAccount, trusted: true })
      }
      if (url.endsWith('/api/auth/presence/heartbeat')) {
        return jsonResponse({ onlineCount: 1, users: [{ id: temporaryAccount.id, name: temporaryAccount.displayName }], recentOfflineUsers: [] })
      }
      if (url.includes('/theme')) return jsonResponse({ theme: 'turquoise', revision: 1 })
      if (url.includes('/readonly-preview')) return jsonResponse({ context: null, invalid: false })
      return jsonResponse({ ok: true, connected: false, users: [], devices: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /请先修改临时密码/i })).toBeInTheDocument()
    await user.type(screen.getByLabelText('当前密码'), 'temporary-password')
    await user.type(screen.getByLabelText('新密码'), 'NewPassword123')
    await user.click(screen.getByRole('checkbox', { name: /信任此设备/i }))
    await user.click(screen.getByRole('button', { name: '修改密码' }))

    // Directly enters workspace without kicking user back to login form
    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /^登录$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: /软件选择/i })).not.toBeInTheDocument()
    expect(passwordBody).toEqual({
      currentPassword: 'temporary-password',
      newPassword: 'NewPassword123',
      trustDevice: true,
    })
  })

  it('sends online presence heartbeat on /trada/ portal overview page', async () => {
    window.history.replaceState(null, '', '/trada/')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: operatorAccount })
      }
      if (url.endsWith('/api/auth/presence/heartbeat')) {
        return jsonResponse({ onlineCount: 1, users: [{ id: operatorAccount.id, name: operatorAccount.displayName }], recentOfflineUsers: [] })
      }
      if (url.includes('/theme')) return jsonResponse({ theme: 'turquoise', revision: 1 })
      if (url.includes('/readonly-preview')) return jsonResponse({ context: null, invalid: false })
      return jsonResponse({ ok: true, connected: false, users: [], devices: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: '所有应用' })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/passauth/api/auth/presence/heartbeat',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('submits browser-autofilled login fields that did not trigger React change events', async () => {
    window.history.replaceState(null, '', '/trada/login?next=/trada/passauth/')
    let isAuthenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'

      if (url === '/trada/passauth/api/auth/me' && method === 'GET') {
        return jsonResponse({ account: isAuthenticated ? adminAccount : null })
      }

      if (url === '/trada/passauth/api/auth/login' && method === 'POST') {
        isAuthenticated = true
        return jsonResponse({ account: adminAccount })
      }

      if (url.includes('/theme')) return jsonResponse({ theme: 'turquoise', revision: 1 })
      if (url.includes('/readonly-preview')) return jsonResponse({ context: null, invalid: false })
      return jsonResponse({ ok: true, connected: false, users: [], devices: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    const refreshIdentity = vi.fn(async () => {})
    render(<PreviewChromeContext.Provider value={{ action: null, banner: null, refreshIdentity }}><App /></PreviewChromeContext.Provider>)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    const usernameInput = screen.getByLabelText(/^用户名$/i) as HTMLInputElement
    const passwordInput = screen.getByLabelText(/^密码$/i) as HTMLInputElement
    const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

    nativeValueSetter?.call(usernameInput, 'admin')
    nativeValueSetter?.call(passwordInput, 'admin-password')

    const loginButton = screen.getByRole('button', { name: /^登录$/i })
    expect(loginButton).toBeEnabled()
    await user.click(loginButton)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/trada/passauth/')
    expect(refreshIdentity).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/passauth/api/auth/login',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-password' }),
      }),
    )
  })

  it('uses the PassAuth API prefix on public PassAuth routes', async () => {
    window.history.replaceState(null, '', '/trada/passauth/')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: null })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/me', expect.anything())
  })

  it('uses the PassAuth API prefix when the platform app is opened from the root shell', async () => {
    window.history.replaceState(null, '', '/')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: null })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/me', expect.anything())
  })

  it('login next path only allows Trada module destinations', () => {
    expect(safeNextPath('/')).toBeNull()
    expect(safeNextPath('/trada/')).toBe('/trada/')
    expect(safeNextPath('/trada/formdesk/')).toBe('/trada/formdesk/')
    expect(safeNextPath('/trada/stoka/?view=inventory')).toBe('/trada/stoka/?view=inventory')
    expect(safeNextPath('/trada/passauth/')).toBe('/trada/passauth/')
    expect(safeNextPath('https://example.com')).toBeNull()
    expect(safeNextPath('//example.com/path')).toBeNull()
    expect(safeNextPath('/api/auth/logout')).toBeNull()
  })

  it('redirects an existing session on the login route straight to an authorized sub-app', async () => {
    window.history.replaceState(null, '', '/trada/login?next=/trada/stoka/')
    const assignMock = vi.fn()
    const originalLocation = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...originalLocation,
        pathname: '/trada/login',
        search: '?next=/trada/stoka/',
        hash: '',
        href: 'http://localhost:3000/trada/login?next=/trada/stoka/',
        assign: assignMock,
      },
    })
    try {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/trada/passauth/api/auth/me') {
          return jsonResponse({
            account: { ...adminAccount, id: 'auth-user-normal', username: 'normal-user', isPlatformAdmin: false },
          })
        }
        throw new Error(`Unexpected request: ${String(input)}`)
      })
      vi.stubGlobal('fetch', fetchMock)

      render(<App />)

      await waitFor(() => expect(assignMock).toHaveBeenCalledWith('/trada/stoka/'))
      expect(screen.queryByRole('radiogroup', { name: /软件选择/i })).not.toBeInTheDocument()
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
    }
  })

  it('falls back to /trada/ overview for an existing session requesting an unavailable deep link', async () => {
    window.history.replaceState(null, '', `${TRADA_LOGIN_PATH}?next=/trada/richer/?view=contracts`)
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/trada/passauth/api/auth/me') {
        return jsonResponse({
          account: { ...adminAccount, id: 'auth-user-normal', username: 'normal-user', isPlatformAdmin: false },
        })
      }
      if (url.includes('/theme')) return jsonResponse({ theme: 'turquoise', revision: 1 })
      if (url.includes('/readonly-preview')) return jsonResponse({ context: null, invalid: false })
      return jsonResponse({ ok: true, connected: false, users: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^所有应用$/i })).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: /软件选择/i })).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/trada/')
    expect(window.location.search).toBe('')
  })
})
