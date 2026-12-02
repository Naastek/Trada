// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAllSwrCaches } from '@trada/ui/sessionDataCache'
import { SoftwareAccessView } from './SoftwareAccessView'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('SoftwareAccessView grant matrix', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    clearAllSwrCaches()
  })

  it('defaults to the all-members x 10-apps matrix, grants immediately, confirms revoke, and drills into a single app tab', async () => {
    const user = userEvent.setup()
    const accounts = [
      {
        id: 'acc-admin',
        username: 'admin',
        displayName: '系统管理员',
        status: 'active',
        isPlatformAdmin: true,
        mustChangePassword: false,
        grants: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'acc-sales',
        username: 'alice',
        displayName: '爱丽丝',
        status: 'active',
        isPlatformAdmin: false,
        mustChangePassword: false,
        roleTemplateId: 'tpl-sales',
        roleTemplateName: '销售专员',
        grants: [{ accountId: 'acc-sales', moduleKey: 'expenses', enabled: true }],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]
    const templates = [
      {
        id: 'tpl-sales',
        name: '销售专员',
        description: '合同和资料只读',
        moduleKeys: ['folio', 'pacta'],
        moduleRoles: {},
        modulePermissions: { folio: ['records.view'], pacta: ['pacta.contracts.read'] },
        assignedAccountCount: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.endsWith('/api/passauth/accounts') && method === 'GET') {
        return jsonResponse({ accounts })
      }
      if (url.endsWith('/api/passauth/role-templates') && method === 'GET') {
        return jsonResponse({ templates })
      }
      if (url.endsWith('/api/passauth/accounts/acc-sales/module-grants/folio') && method === 'PUT') {
        return jsonResponse({
          grant: { accountId: 'acc-sales', moduleKey: 'folio', enabled: true },
          permissionSync: {
            source: 'role_template_permissions',
            roleTemplateName: '销售专员',
            permissionKeys: ['records.view'],
          },
        })
      }
      if (url.endsWith('/api/passauth/accounts/acc-sales/module-grants/expenses') && method === 'PUT') {
        return jsonResponse({
          grant: { accountId: 'acc-sales', moduleKey: 'expenses', enabled: false },
        })
      }
      if (url.includes('/api/passauth/apps/folio/members') && method === 'GET') {
        return jsonResponse({
          moduleKey: 'folio',
          paradigm: 'capability',
          members: [],
        })
      }
      return jsonResponse({ message: `Unexpected request: ${method} ${url}` }, 404)
    })

    const onTabChange = vi.fn()
    render(<SoftwareAccessView onOpenMemberDrawer={vi.fn()} onTabChange={onTabChange} />)

    // Default tab is 授权矩阵
    expect(await screen.findByRole('tab', { name: /授权矩阵/ })).toHaveAttribute('aria-selected', 'true')
    const table = await screen.findByRole('table', { name: '全员软件授权矩阵' })

    // Admin checkbox is checked and disabled
    const adminFolio = within(table).getByRole('checkbox', { name: /系统管理员.*Folio/ })
    expect(adminFolio).toBeChecked()
    expect(adminFolio).toBeDisabled()

    // Grant Folio to Alice directly in matrix
    const aliceFolio = within(table).getByRole('checkbox', { name: '为 爱丽丝 开通 Folio' })
    expect(aliceFolio).not.toBeChecked()
    await user.click(aliceFolio)

    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/passauth/api/passauth/accounts/acc-sales/module-grants/folio',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: true }),
      }),
    )
    expect(await within(table).findByRole('checkbox', { name: '关闭 爱丽丝 的 Folio' })).toBeChecked()

    // Revoke Expenses for Alice -> opens confirmation modal and sends confirmation username
    const aliceExpenses = within(table).getByRole('checkbox', { name: '关闭 爱丽丝 的 Expenses' })
    expect(aliceExpenses).toBeChecked()
    await user.click(aliceExpenses)

    const dialog = await screen.findByRole('dialog', { name: /关闭 Expenses 访问权限/ })
    await user.click(within(dialog).getByRole('button', { name: '确认关闭' }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/passauth/api/passauth/accounts/acc-sales/module-grants/expenses',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: false, confirmation: 'alice' }),
      }),
    )

    // Clicking app header button navigates to single-app tab
    const folioHeaderBtn = within(table).getByRole('button', { name: /Folio.*·/ })
    await user.click(folioHeaderBtn)
    expect(onTabChange).toHaveBeenCalledWith('folio')
    expect(await screen.findByRole('tab', { name: /Folio · 资料/ })).toHaveAttribute('aria-selected', 'true')
  })
})
