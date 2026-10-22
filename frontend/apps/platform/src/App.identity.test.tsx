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

  it('admin can inspect another account permission debug view without impersonating it', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /权限调试/i }))

    expect(await screen.findByRole('heading', { name: /权限调试/i })).toBeInTheDocument()
    const debugBoundaryHelp = '仅为当前管理员生成临时调试入口；实际界面由目标账号在 FormDesk、Stoka 或 Seal 的本地权限决定，不会把业务权限写入 PassAuth。'
    expect(screen.queryByText(debugBoundaryHelp)).not.toBeInTheDocument()
    expect(screen.getByText('不修改模块权限；进入应用后，实际操作按目标账号权限校验。')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '调试边界说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent(debugBoundaryHelp)
    expect(screen.getByLabelText('选择调试账号')).toHaveValue('auth-user-operator')
    expect(await screen.findByText(/正在查看：运营账号（operator）/i)).toBeInTheDocument()
    expect(screen.getByText('Stoka 共享访问开关未打开')).toBeInTheDocument()
    expect(screen.getByText('Customer A')).toBeInTheDocument()
    expect(screen.queryByText('Customer B')).not.toBeInTheDocument()
    expect(screen.getByText('当前角色', { selector: 'dt' }).nextElementSibling).toHaveTextContent('计划员')
    expect(screen.getByText('需求、分配、缺口处理')).toBeInTheDocument()
    expect(screen.getAllByText('读写').length).toBeGreaterThan(0)
    expect(screen.getByRole('checkbox', { name: /塔斯汀/i })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /正新/i })).not.toBeChecked()
    expect(screen.getByRole('region', { name: /FormDesk 有效页面权限/i })).toHaveTextContent('导出单据命中')
    expect(screen.getByRole('region', { name: /FormDesk 有效页面权限/i })).toHaveTextContent('资料设置未命中')
    expect(screen.getByRole('region', { name: /Stoka 有效页面权限/i })).toHaveTextContent('库存编辑命中')
    expect(screen.getByRole('region', { name: /Stoka 有效页面权限/i })).toHaveTextContent('系统设置未命中')
    expect(screen.getByRole('region', { name: /Seal 有效页面权限/i })).toHaveTextContent('归档用印命中')
    expect(screen.getByRole('region', { name: /Seal 有效页面权限/i })).toHaveTextContent('印章维护未命中')

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-access-status',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    expect(fetchMock).not.toHaveBeenCalledWith('/api/auth/login', expect.anything())
    const mutatingOperatorRequests = fetchMock.mock.calls.filter(([input, init]) => {
      const method = init?.method ?? 'GET'
      return String(input).includes('/api/passauth/accounts/auth-user-operator') && method !== 'GET'
    })
    expect(mutatingOperatorRequests).toHaveLength(0)
  })

  it('admin can launch an enabled module from permission debug while blocked modules stay disabled', async () => {
    const fetchMock = mockFetchForAdmin()
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const user = userEvent.setup()

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    await user.click(screen.getByRole('button', { name: /权限调试/i }))
    await screen.findByText(/正在查看：运营账号（operator）/i)

    const openFormDesk = screen.getByRole('button', { name: /以 运营账号 身份打开 FormDesk/i })
    expect(openFormDesk).toBeEnabled()
    expect(screen.getByRole('button', { name: /以 运营账号 身份打开 Stoka/i })).toBeDisabled()

    await user.click(openFormDesk)

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/permission-debug/formdesk',
      expect.objectContaining({
        credentials: 'same-origin',
        method: 'POST',
      }),
    )
    expect(openSpy).toHaveBeenCalledWith('/trada/formdesk/?passauthDebug=operator', '_self', 'noopener')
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
    const appSwitch = screen.getByRole('button', { name: '切换软件' })
    await user.click(appSwitch)
    const switchMenu = await screen.findByRole('menu', { name: '切换软件' })
    expect(within(switchMenu).getByRole('menuitem', { name: /FormDesk 制单/i })).toHaveAttribute('href', '/trada/formdesk/')
    expect(within(switchMenu).getByRole('menuitem', { name: /Stoka 计划/i })).toHaveAttribute('href', '/trada/stoka/')
    expect(within(switchMenu).getByRole('menuitem', { name: /PassAuth 账号/i })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { name: /修改密码/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /用户与权限/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /权限调试/i })).not.toBeInTheDocument()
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
    expect(screen.getByText(/修改完成并重新登录后，将继续打开所选软件/i)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /我的账号/i })).not.toBeInTheDocument()
  })

  it('returns to the software picker after a required password change and re-login', async () => {
    window.history.replaceState(null, '', '/trada/passauth/')
    const temporaryAccount = {
      ...operatorAccount,
      mustChangePassword: true,
    }
    const readyAccount = {
      ...temporaryAccount,
      mustChangePassword: false,
    }
    let passwordChanged = false
    let authenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: authenticated ? readyAccount : passwordChanged ? readyAccount : temporaryAccount })
      }
      if (url === '/trada/passauth/api/auth/password' && init?.method === 'POST') {
        passwordChanged = true
        return jsonResponse({ ok: true })
      }
      if (url === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: readyAccount })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /请先修改临时密码/i })).toBeInTheDocument()
    await user.type(screen.getByLabelText('当前密码'), 'temporary-password')
    await user.type(screen.getByLabelText('新密码'), 'NewPassword123')
    await user.click(screen.getByRole('button', { name: '修改密码' }))

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'NewPassword123')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    expect(await screen.findByRole('radiogroup', { name: /软件选择/i })).toBeInTheDocument()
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

      throw new Error(`Unexpected request: ${method} ${url}`)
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

    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(within(destinationGroup).getByRole('radio', { name: /PassAuth.*账号/i })).toBeChecked()
    await user.click(screen.getByRole('button', { name: /打开软件/i }))

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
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

  it('restores the software picker for an existing session on the login route', async () => {
    window.history.replaceState(null, '', '/trada/login?next=/trada/stoka/')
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

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/me', expect.anything()))
    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(within(destinationGroup).getByRole('radio', { name: /Stoka.*计划/i })).toBeChecked()
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())
  })

  it('does not auto-open an unavailable requested deep link for an existing session', async () => {
    window.history.replaceState(null, '', `${TRADA_LOGIN_PATH}?next=/trada/richer/?view=contracts`)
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

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/me', expect.anything()))
    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(within(destinationGroup).getByRole('radio', { name: /FormDesk.*制单/i })).toBeChecked()
    expect(within(destinationGroup).getByRole('radio', { name: /Richer.*未开通/i })).toBeDisabled()
  })
})
