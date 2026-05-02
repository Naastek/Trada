// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { render, screen } from '@testing-library/react'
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

describe('PassAuth UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it('platform admin sees account list', async () => {
    mockFetchForAdmin()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /passauth accounts/i })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: /shared accounts/i })).toBeInTheDocument()
    expect(
      await screen.findByRole('row', { name: /operator active formdesk enabled stoka disabled/i }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('row', { name: /disabled-user disabled formdesk disabled stoka enabled/i }),
    ).toBeInTheDocument()
  })

  it('normal user sees module launcher without PassAuth admin controls', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/auth/me') {
        return jsonResponse({
          account: { ...adminAccount, id: 'auth-user-normal', username: 'normal-user', isPlatformAdmin: false },
        })
      }

      if (String(input) === '/api/auth/password') {
        return jsonResponse({ ok: true })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /trada apps/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /open formdesk/i })).toHaveAttribute('href', '/formdesk/')
    expect(screen.getByRole('link', { name: /open stoka/i })).toHaveAttribute('href', '/stoka/')
    expect(screen.getByRole('heading', { name: /change password/i })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /shared accounts/i })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())
  })

  it('login next path only allows Trada module destinations', () => {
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
      if (String(input) === '/api/auth/me') {
        return jsonResponse({
          account: { ...adminAccount, id: 'auth-user-normal', username: 'normal-user', isPlatformAdmin: false },
        })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /opening stoka/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /open stoka/i })).toHaveAttribute('href', '/stoka/')
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())
  })

  it('admin can enable module access', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open operator/i }))
    await user.click(screen.getByRole('switch', { name: /stoka module access/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/stoka',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: true }),
      }),
    )
    expect(await screen.findByText(/Stoka access synced: enabled/i)).toBeInTheDocument()
  })

  it('module access revocation requires exact username confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open operator/i }))
    await user.click(screen.getByRole('switch', { name: /formdesk module access/i }))

    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/formdesk',
      expect.anything(),
    )
    expect(screen.getByRole('button', { name: /confirm revoke formdesk access/i })).toBeDisabled()

    await user.type(screen.getByLabelText(/type operator to revoke formdesk access/i), 'operator')
    await user.click(screen.getByRole('button', { name: /confirm revoke formdesk access/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/formdesk',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: false, confirmation: 'operator' }),
      }),
    )
    expect(await screen.findByText(/FormDesk access synced: disabled/i)).toBeInTheDocument()
  })

  it('admin can disable accounts from PassAuth after username confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open operator/i }))
    await user.type(screen.getByLabelText(/confirm status change by typing operator/i), 'operator')
    await user.click(screen.getByRole('button', { name: /disable account/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/status',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'disabled', confirmation: 'operator' }),
      }),
    )
    expect(await screen.findByText(/Account disabled/i)).toBeInTheDocument()
  })

  it('password reset requires confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open operator/i }))
    await user.click(screen.getByRole('button', { name: /reset password/i }))
    await user.type(screen.getByLabelText(/temporary password/i), 'new-password')

    expect(screen.getByRole('button', { name: /confirm reset/i })).toBeDisabled()
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/password-reset',
      expect.anything(),
    )

    await user.type(screen.getByLabelText(/type operator to confirm/i), 'operator')
    await user.click(screen.getByRole('button', { name: /confirm reset/i }))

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

    await screen.findByRole('heading', { name: /passauth accounts/i })
    await user.type(screen.getByLabelText(/current password/i), 'old-password')
    await user.type(screen.getByLabelText(/^new password$/i), 'new-password')
    await user.click(screen.getByRole('button', { name: /change password/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/password',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ currentPassword: 'old-password', newPassword: 'new-password' }),
      }),
    )
    expect(await screen.findByText(/Password changed/i)).toBeInTheDocument()
  })

  it('admin can manage FormDesk customer permissions and Stoka role from PassAuth', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open operator/i }))

    expect(await screen.findByRole('heading', { name: /FormDesk customer access/i })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Customer A/i })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Customer B/i })).not.toBeChecked()
    const stokaRoleSelect = screen.getByRole('combobox', { name: /^Stoka role$/i })
    expect(stokaRoleSelect).toHaveValue('planner')

    await user.click(screen.getByRole('checkbox', { name: /Customer B/i }))
    await user.type(screen.getByLabelText(/confirm FormDesk customer changes by typing operator/i), 'operator')
    await user.click(screen.getByRole('button', { name: /save formdesk customer access/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/customer-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ customerIds: ['customer-a', 'customer-b'], confirmation: 'operator' }),
      }),
    )

    await user.selectOptions(stokaRoleSelect, 'dashboard_viewer')
    await user.type(screen.getByLabelText(/confirm Stoka role changes by typing operator/i), 'operator')
    await user.click(screen.getByRole('button', { name: /save Stoka role/i }))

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

    await user.click(await screen.findByRole('button', { name: /open admin/i }))

    expect(screen.getByText(/Current admin self-management is restricted/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /reset password/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /disable account/i })).not.toBeInTheDocument()
  })

  it('PassAuth business permission UI does not expose FormDesk profile fields or raw Stoka permission JSON', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open operator/i }))
    await screen.findByRole('heading', { name: /FormDesk customer access/i })

    expect(screen.queryByLabelText(/phone/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/signature/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/raw permissions/i)).not.toBeInTheDocument()
  })
})
