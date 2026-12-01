// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { render, openPermissionManagement, openAccountDetail } from './App.testHelpers'
import { createPassAuthFixture } from './App.testFixture'

const { mockFetchForAdmin, jsonResponse } = createPassAuthFixture()

describe('PassAuth Business Permissions, Roles, Software Access & Org Views', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it('saves FormDesk granular permission toggle inside drawer without exposing software role selectors', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)
    await openPermissionManagement(user)
    const drawer = await openAccountDetail(user, 'operator', 'business')

    await user.click(within(drawer).getByRole('button', { name: /展开 FormDesk 详细权限/i }))
    await within(drawer).findByText(/授权客户范围/i)

    expect(within(drawer).queryByText('软件角色')).not.toBeInTheDocument()
    const settingsCheckbox = within(drawer).getByRole('checkbox', { name: '资料设置' })
    await user.click(settingsCheckbox)

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/permissions/formdesk',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ permissionKeys: ['documents.read', 'documents.export', 'settings.manage'] }),
      }),
    )
  })

  it('renders the 10-app single-row tab rail in Software Access and loads Pacta members', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()
    const baseImpl = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.startsWith('/api/passauth/apps/')) {
        const moduleKey = url.split('/')[4]
        return jsonResponse({
          moduleKey,
          paradigm: ['formdesk', 'stoka', 'seal', 'richer', 'pacta'].includes(moduleKey) ? 'role_scope' : 'capability',
          members: [
            {
              account: {
                id: 'auth-user-operator',
                username: 'operator',
                displayName: '运营账号',
                status: 'active',
                isPlatformAdmin: false,
                mustChangePassword: false,
                isOnline: true,
                feishuBound: true,
                roleTemplateName: '履约制单专员',
                lastActiveAt: '2026-11-27T14:20:00.000Z',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-11-27T14:20:00.000Z',
              },
              grant: { accountId: 'auth-user-operator', moduleKey, enabled: true },
              businessPermission:
                moduleKey === 'pacta'
                  ? {
                      ok: true,
                      data: {
                        profile: { authUserId: 'auth-user-operator', username: 'operator', displayName: '运营账号', role: 'dispatcher', customerGroupIds: ['cg-1'], updatedAt: '2026-11-27' },
                        effectiveRole: 'dispatcher',
                        customerGroups: [{ id: 'cg-1', code: 'HLL', name: '好利来集团' }],
                        customerScope: { customerGroupIds: ['cg-1'], locked: false },
                      },
                    }
                  : { ok: true, data: { profile: null, customers: [] } },
            },
          ],
          customerGroups: moduleKey === 'pacta' ? [{ id: 'cg-1', code: 'HLL', name: '好利来集团' }] : undefined,
        })
      }
      return baseImpl(input, init)
    })

    render(<App />)
    await screen.findByRole('heading', { name: /我的账号/i })
    await user.click(screen.getByRole('button', { name: /软件授权/i }))

    const tablist = await screen.findByRole('tablist', { name: '选择软件授权视图' })
    expect(within(tablist).getAllByRole('tab')).toHaveLength(11)
    expect(within(tablist).getByRole('tab', { name: /授权矩阵/ })).toHaveAttribute('aria-selected', 'true')

    await user.click(within(tablist).getByRole('tab', { name: /Pacta/ }))
    expect(await screen.findByText('好利来集团')).toBeInTheDocument()
  })

  it('navigates between Role Templates matrix, Org Reporting canvas, and Login & Diagnostics', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()
    const baseImpl = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/passauth/role-templates') {
        return jsonResponse({
          templates: [
            {
              id: 'tpl-1',
              name: '履约制单专员',
              description: '合同履约与制单',
              moduleKeys: ['formdesk', 'pacta', 'folio'],
              moduleRoles: { formdesk: 'user', pacta: 'dispatcher' },
              assignedAccountCount: 1,
              createdAt: '2026-11-27T00:00:00.000Z',
              updatedAt: '2026-11-27T00:00:00.000Z',
            },
          ],
        })
      }
      if (url === '/api/passauth/org-tree') {
        return jsonResponse({ accounts: [], templates: [] })
      }
      return baseImpl(input, init)
    })

    render(<App />)
    await screen.findByRole('heading', { name: /我的账号/i })

    await user.click(screen.getByRole('button', { name: /人员角色/i }))
    expect(await screen.findByRole('table', { name: '人员角色权限矩阵' })).toBeInTheDocument()
    expect(screen.getByText('履约制单专员')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /新建人员角色/i }))
    const roleDialog = await screen.findByRole('dialog', { name: '新建人员角色' })
    expect(within(roleDialog).queryByText(/默认角色/)).not.toBeInTheDocument()
    await user.click(within(roleDialog).getByRole('checkbox', { name: /Pacta/i }))
    expect(await within(roleDialog).findByRole('checkbox', { name: '指派业务负责人' })).toBeInTheDocument()
    await user.click(within(roleDialog).getByRole('button', { name: '取消' }))

    await user.click(screen.getByRole('button', { name: /组织汇报/i }))
    expect(await screen.findByText('汇报关系画板')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /登录与诊断/i }))
    expect(await screen.findByRole('table', { name: '登录流水' })).toBeInTheDocument()
  })
})
