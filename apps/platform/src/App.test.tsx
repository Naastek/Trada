// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from './App'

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

const operatorModuleSummaries = {
  modules: {
    formdesk: {
      available: true,
      profile: {
        authUserId: 'auth-user-operator',
        username: 'operator',
        displayName: '单证操作员',
        phone: '13900000000',
        customerIds: ['customer-a', 'customer-b'],
      },
    },
    stoka: {
      available: true,
      profile: {
        authUserId: 'auth-user-operator',
        username: 'operator',
        displayName: '计划操作员',
        status: 'active',
        role: 'planner',
        modulePermissions: { mode: 'role-only', role: 'planner' },
      },
    },
  },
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

    if (url === '/api/passauth/accounts/auth-user-operator/module-permissions' && method === 'GET') {
      return jsonResponse(operatorModuleSummaries)
    }

    if (url.endsWith('/module-permissions') && method === 'GET') {
      return jsonResponse({
        modules: {
          formdesk: { available: false, status: 503, message: 'FormDesk adapter is not configured' },
          stoka: { available: false, status: 503, message: 'Stoka adapter is not configured' },
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/module-permissions/formdesk/customer-permissions' &&
      method === 'PUT'
    ) {
      return jsonResponse({
        result: {
          available: true,
          profile: {
            ...operatorModuleSummaries.modules.formdesk.profile,
            customerIds: ['customer-c', 'customer-d'],
          },
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-permissions/stoka/role' && method === 'PUT') {
      return jsonResponse({
        result: {
          available: true,
          profile: {
            ...operatorModuleSummaries.modules.stoka.profile,
            role: 'dashboard_viewer',
            modulePermissions: { mode: 'role-only', role: 'dashboard_viewer' },
          },
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/password-reset' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    throw new Error(`Unexpected request: ${method} ${url}`)
  })

  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('PassAuth UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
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

  it('normal user cannot open PassAuth', async () => {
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

    expect(await screen.findByRole('heading', { name: /access denied/i })).toBeInTheDocument()
    expect(screen.getByText(/PassAuth 管理员/)).toBeInTheDocument()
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

  it('self-admin destructive controls are not offered in the UI', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open admin/i }))

    expect(screen.getByText(/Current admin self-management is restricted/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /reset password/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /disable account/i })).not.toBeInTheDocument()
  })

  it('module permission panel shows unavailable states when adapters are not configured', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open admin/i }))

    expect(await screen.findByText(/FormDesk unavailable: FormDesk adapter is not configured/i)).toBeInTheDocument()
    expect(await screen.findByText(/Stoka unavailable: Stoka adapter is not configured/i)).toBeInTheDocument()
  })

  it('module permission panel displays adapter-backed FormDesk and Stoka permission summaries separately', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open operator/i }))

    const formdesk = screen.getByRole('region', { name: /formdesk permission summary/i })
    const stoka = screen.getByRole('region', { name: /stoka permission summary/i })

    expect(await within(formdesk).findByText(/单证操作员/i)).toBeInTheDocument()
    expect(within(formdesk).getByText(/customer-a, customer-b/i)).toBeInTheDocument()
    expect((await within(stoka).findAllByText(/planner/i)).length).toBeGreaterThan(0)
    expect(within(stoka).getByText(/role-only/i)).toBeInTheDocument()
  })

  it('admin can submit module-owned permission updates through adapters', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open operator/i }))
    await screen.findByText(/customer-a, customer-b/i)

    await user.clear(screen.getByLabelText(/FormDesk customer IDs/i))
    await user.type(screen.getByLabelText(/FormDesk customer IDs/i), 'customer-c, customer-d')
    await user.type(screen.getByLabelText(/Confirm FormDesk customer update/i), 'operator')
    await user.click(screen.getByRole('button', { name: /Save FormDesk customers/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-permissions/formdesk/customer-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          customerIds: ['customer-c', 'customer-d'],
          confirmation: 'operator',
        }),
      }),
    )

    await user.selectOptions(screen.getByLabelText(/^Stoka role$/i), 'dashboard_viewer')
    await user.type(screen.getByLabelText(/Confirm Stoka role update/i), 'operator')
    await user.click(screen.getByRole('button', { name: /Save Stoka role/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-permissions/stoka/role',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          role: 'dashboard_viewer',
          displayName: '计划操作员',
          status: 'active',
          confirmation: 'operator',
        }),
      }),
    )
  })
})
