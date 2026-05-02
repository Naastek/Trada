// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from './App'
import { safeNextPath } from './routes/loginNextPath'

const adminAccount = {
  id: 'auth-user-admin',
  username: 'admin',
  status: 'active',
  isPlatformAdmin: true,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  grants: [
    { accountId: 'auth-user-admin', moduleKey: 'formdesk', enabled: true },
    { accountId: 'auth-user-admin', moduleKey: 'stoka', enabled: true },
  ],
}

const adminListAccount = {
  ...adminAccount,
  grants: [
    { accountId: 'auth-user-admin', moduleKey: 'formdesk', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'stoka', enabled: false },
  ],
}

const operatorAccount = {
  id: 'auth-user-operator',
  username: 'operator',
  status: 'active',
  isPlatformAdmin: false,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  grants: [
    { accountId: 'auth-user-operator', moduleKey: 'formdesk', enabled: true },
    { accountId: 'auth-user-operator', moduleKey: 'stoka', enabled: false },
  ],
}

const disabledAccount = {
  id: 'auth-user-disabled',
  username: 'disabled-user',
  status: 'disabled',
  isPlatformAdmin: false,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  grants: [
    { accountId: 'auth-user-disabled', moduleKey: 'formdesk', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'stoka', enabled: true },
  ],
}

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json' },
  })
}

function mockFetchForAdmin() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    const method = init?.method ?? 'GET'

    if (url === '/api/auth/me') {
      return jsonResponse({ account: adminAccount })
    }

    if (url === '/api/passauth/accounts' && method === 'GET') {
      return jsonResponse({ accounts: [operatorAccount, disabledAccount, adminListAccount] })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-grants/stoka' && method === 'PUT') {
      return jsonResponse({
        grant: { accountId: 'auth-user-operator', moduleKey: 'stoka', enabled: true },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-grants/formdesk' && method === 'PUT') {
      return jsonResponse({
        grant: { accountId: 'auth-user-operator', moduleKey: 'formdesk', enabled: false },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/password-reset' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    if (url === '/api/auth/password' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    if (url === '/api/auth/logout' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/status' && method === 'PATCH') {
      return jsonResponse({
        account: { ...operatorAccount, status: 'disabled' },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          profile: {
            authUserId: 'auth-user-operator',
            id: 'fd-operator',
            username: 'operator',
            customerIds: ['customer-a'],
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          customers: [
            { id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' },
            { id: 'customer-b', name: 'Customer B', shortName: 'B', status: 'active' },
          ],
        },
        stoka: {
          profile: {
            authUserId: 'auth-user-operator',
            id: 'sk-operator',
            username: 'operator',
            displayName: 'Operator',
            role: 'planner',
            status: 'active',
            modulePermissions: { mode: 'role-only', role: 'planner' },
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/customer-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'fd-operator',
          username: 'operator',
          customerIds: body.customerIds,
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/role' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'sk-operator',
          username: 'operator',
          displayName: 'Operator',
          role: body.role,
          status: body.status ?? 'active',
          modulePermissions: { mode: 'role-only', role: body.role },
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
      })
    }

    throw new Error(`Unexpected request: ${method} ${url}`)
  })

  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function openPermissionManagement(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: /我的账号/i })
  await user.click(screen.getByRole('button', { name: /权限管理/i }))
  await screen.findByRole('heading', { name: /权限管理/i })
}

function getAccountRow(username: string) {
  return within(screen.getByRole('table', { name: /共享账号/i })).getByRole('row', {
    name: new RegExp(username, 'i'),
  })
}

async function openAccountDetail(user: ReturnType<typeof userEvent.setup>, username: string) {
  await user.click(getAccountRow(username))
  return screen.findByRole('dialog', { name: new RegExp(`共享账号设置.*${username}`, 'i') })
}

describe('PassAuth UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it('platform admin lands on their own account before opening permission management', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(screen.queryByText(/当前登录：admin/i)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /FormDesk 制单/i })).toHaveAttribute('href', '/formdesk/')
    expect(screen.getByRole('link', { name: /Stoka 计划/i })).toHaveAttribute('href', '/stoka/')
    expect(screen.getByRole('link', { name: /PassAuth 账号/i })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: /权限管理/i })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /共享账号/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /切换平台/i })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())

    await user.click(screen.getByRole('button', { name: /权限管理/i }))

    expect(await screen.findByRole('heading', { name: /权限管理/i })).toBeInTheDocument()
    const table = screen.getByRole('table', { name: /共享账号/i })
    expect(table).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '账号类型' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '平台管理员' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('button', { name: /查看/i })).not.toBeInTheDocument()

    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows[0]).toHaveTextContent('admin')
    expect(rows[0]).toHaveTextContent('平台管理员')
    expect(rows.slice(1).every((row) => row.textContent?.includes('普通账号'))).toBe(true)

    const operatorRow = getAccountRow('operator')
    const disabledRow = getAccountRow('disabled-user')

    expect(within(operatorRow).getByText('✓')).toBeInTheDocument()
    expect(within(operatorRow).getByLabelText('未开通')).toBeInTheDocument()
    expect(within(disabledRow).getByText('✓')).toBeInTheDocument()
    expect(within(disabledRow).getByLabelText('未开通')).toBeInTheDocument()
    expect(within(table).queryByText(/已开通|未开通/)).not.toBeInTheDocument()

    await user.click(operatorRow)
    expect(await screen.findByRole('dialog', { name: /共享账号设置.*operator/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /我的账号/i }))
    expect(screen.getByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /共享账号/i })).not.toBeInTheDocument()
  })

  it('normal user sees their own account and platform switch without PassAuth admin controls', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/auth/me') {
        return jsonResponse({
          account: {
            ...adminAccount,
            id: 'auth-user-normal',
            username: 'normal-user',
            isPlatformAdmin: false,
            grants: [
              { accountId: 'auth-user-normal', moduleKey: 'formdesk', enabled: true },
              { accountId: 'auth-user-normal', moduleKey: 'stoka', enabled: false },
            ],
          },
        })
      }

      if (String(input) === '/api/auth/password') {
        return jsonResponse({ ok: true })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(screen.getAllByText(/normal-user/i).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/普通用户/i).length).toBeGreaterThan(0)
    expect(screen.getByRole('link', { name: /FormDesk 制单/i })).toHaveAttribute('href', '/formdesk/')
    expect(screen.getByRole('link', { name: /Stoka 计划/i })).toHaveAttribute('href', '/stoka/')
    expect(screen.getByRole('link', { name: /PassAuth 账号/i })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { name: /修改密码/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /权限管理/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /共享账号/i })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())
  })

  it('uses the PassAuth API prefix on public PassAuth routes', async () => {
    window.history.replaceState(null, '', '/passauth/')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/passauth/api/auth/me') {
        return jsonResponse({ account: null })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /PassAuth 登录/i })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/passauth/api/auth/me', expect.anything())
  })

  it('login next path only allows Trada module destinations', () => {
    expect(safeNextPath('/')).toBe('/')
    expect(safeNextPath('/formdesk/')).toBe('/formdesk/')
    expect(safeNextPath('/stoka/?view=inventory')).toBe('/stoka/?view=inventory')
    expect(safeNextPath('/passauth/')).toBe('/passauth/')
    expect(safeNextPath('https://example.com')).toBeNull()
    expect(safeNextPath('//example.com/path')).toBeNull()
    expect(safeNextPath('/api/auth/logout')).toBeNull()
  })

  it('existing authenticated sessions follow the login next target', async () => {
    window.history.replaceState(null, '', '/login?next=/stoka/')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/passauth/api/auth/me') {
        return jsonResponse({
          account: { ...adminAccount, id: 'auth-user-normal', username: 'normal-user', isPlatformAdmin: false },
        })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /正在打开 stoka/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /打开 stoka/i })).toHaveAttribute('href', '/stoka/')
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())
    expect(fetchMock).toHaveBeenCalledWith('/passauth/api/auth/me', expect.anything())
  })

  it('existing authenticated sessions can return to the Trada root launcher', async () => {
    window.history.replaceState(null, '', '/login?next=/')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/passauth/api/auth/me') {
        return jsonResponse({
          account: { ...adminAccount, id: 'auth-user-normal', username: 'normal-user', isPlatformAdmin: false },
        })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /正在打开 Trada/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /打开 Trada/i })).toHaveAttribute('href', '/')
  })

  it('admin can enable module access', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.click(within(dialog).getByRole('switch', { name: /stoka 模块访问/i }))

    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/stoka',
      expect.anything(),
    )

    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/stoka',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: true }),
      }),
    )
    expect(await screen.findByText(/共享设置已保存/i)).toBeInTheDocument()
  })

  it('module access revocation requires exact username confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.click(within(dialog).getByRole('switch', { name: /formdesk 模块访问/i }))

    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/formdesk',
      expect.anything(),
    )
    expect(within(dialog).getByRole('button', { name: /^确认保存$/i })).toBeDisabled()

    await user.type(within(dialog).getByLabelText(/输入 operator 确认共享设置变更/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/formdesk',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: false, confirmation: 'operator' }),
      }),
    )
    expect(await screen.findByText(/共享设置已保存/i)).toBeInTheDocument()
  })

  it('prompts before switching accounts with unsaved shared changes', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.click(within(dialog).getByRole('switch', { name: /stoka 模块访问/i }))
    await user.click(getAccountRow('disabled-user'))

    expect(confirmSpy).toHaveBeenCalledWith(expect.stringMatching(/是否保存/))
    expect(screen.getByRole('dialog', { name: /共享账号设置.*operator/i })).toBeInTheDocument()
  })

  it('prompts before switching accounts with unsaved business permission changes', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')

    await screen.findByRole('heading', { name: /FormDesk 客户权限/i })
    await user.click(within(dialog).getByRole('checkbox', { name: /Customer B/i }))
    await user.click(getAccountRow('disabled-user'))

    expect(confirmSpy).toHaveBeenCalledWith(expect.stringMatching(/是否保存/))
    expect(screen.getByRole('dialog', { name: /共享账号设置.*operator/i })).toBeInTheDocument()
  })

  it('admin can disable accounts from PassAuth after username confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: /共享账号状态/i }), 'disabled')
    await user.type(within(dialog).getByLabelText(/输入 operator 确认共享设置变更/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/status',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'disabled', confirmation: 'operator' }),
      }),
    )
    expect(await screen.findByText(/共享设置已保存/i)).toBeInTheDocument()
  })

  it('password reset requires confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.click(within(dialog).getByRole('button', { name: /重置密码/i }))
    await user.type(within(dialog).getByLabelText(/临时密码/i), 'new-password')

    expect(within(dialog).getByRole('button', { name: /确认重置/i })).toBeDisabled()
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/password-reset',
      expect.anything(),
    )

    await user.type(within(dialog).getByLabelText(/^输入 operator 确认$/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /确认重置/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/password-reset',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ newPassword: 'new-password', confirmation: 'operator' }),
      }),
    )
  })

  it('users can change their own password in PassAuth', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    await user.type(screen.getByLabelText(/当前密码/i), 'old-password')
    await user.type(screen.getByLabelText(/^新密码$/i), 'new-password')
    await user.click(screen.getByRole('button', { name: /修改密码/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/password',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ currentPassword: 'old-password', newPassword: 'new-password' }),
      }),
    )
    expect(await screen.findByRole('heading', { name: /PassAuth 登录/i })).toBeInTheDocument()
  })

  it('sidebar logout exits PassAuth back to login', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    await user.click(screen.getByRole('button', { name: /退出登录/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({
        method: 'POST',
      }),
    )
    expect(await screen.findByRole('heading', { name: /PassAuth 登录/i })).toBeInTheDocument()
  })

  it('admin can manage FormDesk customer permissions and Stoka role from PassAuth', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    await openAccountDetail(user, 'operator')

    expect(await screen.findByRole('heading', { name: /FormDesk 客户权限/i })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Customer A/i })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Customer B/i })).not.toBeChecked()
    const stokaRoleSelect = screen.getByRole('combobox', { name: /^Stoka 角色$/i })
    expect(stokaRoleSelect).toHaveValue('planner')

    await user.click(screen.getByRole('checkbox', { name: /Customer B/i }))
    await user.type(screen.getByLabelText(/输入 operator 确认 FormDesk 客户权限变更/i), 'operator')
    await user.click(screen.getByRole('button', { name: /确认保存 FormDesk 客户权限/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/customer-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ customerIds: ['customer-a', 'customer-b'], confirmation: 'operator' }),
      }),
    )

    await user.selectOptions(stokaRoleSelect, 'dashboard_viewer')
    await user.type(screen.getByLabelText(/输入 operator 确认 Stoka 角色变更/i), 'operator')
    await user.click(screen.getByRole('button', { name: /确认保存 Stoka 角色/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/role',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ role: 'dashboard_viewer', status: 'active', confirmation: 'operator' }),
      }),
    )
  })

  it('self-admin destructive controls are not offered in the UI', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    await openAccountDetail(user, 'admin')

    expect(screen.getByText(/当前登录管理员不能在这里修改自己的账号状态/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /重置密码/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /停用账号/i })).not.toBeInTheDocument()
  })

  it('PassAuth business permission UI does not expose FormDesk profile fields or raw Stoka permission JSON', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    await openAccountDetail(user, 'operator')
    await screen.findByRole('heading', { name: /FormDesk 客户权限/i })

    expect(screen.queryByLabelText(/phone/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/signature/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/raw permissions/i)).not.toBeInTheDocument()
  })
})
