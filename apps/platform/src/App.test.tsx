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

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /trada apps/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /open formdesk/i })).toHaveAttribute('href', '/formdesk/')
    expect(screen.getByRole('link', { name: /open stoka/i })).toHaveAttribute('href', '/stoka/')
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

  it('PassAuth UI only offers shared account and module access controls', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await user.click(await screen.findByRole('button', { name: /open operator/i }))

    expect(screen.queryByLabelText(/FormDesk customer IDs/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/^Stoka role$/i)).not.toBeInTheDocument()
    expect(screen.getByText(/Module grants are stored in PassAuth; business permissions remain in each app/i)).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/module-permissions'), expect.anything())
  })
})
