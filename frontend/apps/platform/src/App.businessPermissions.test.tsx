// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MODULE_KEYS } from '@trada/shared/moduleAccess'
import { App } from './App'
import { selectChoice } from './testChoice'
import { render, openPermissionManagement, openAccountDetail, rolePicker, selectedRadio } from './App.testHelpers'
import { createPassAuthFixture } from './App.testFixture'

const { adminAccount, adminListAccount, operatorAccount, jsonResponse, mockedPassAuthApiPath, mockFetchForAdmin: baseMockFetchForAdmin } = createPassAuthFixture()

function mockFetchForAdmin() {
  const fetchMock = baseMockFetchForAdmin()
  const baseImplementation = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (input, init) => {
    if (String(input) === '/api/passauth/accounts' && (init?.method ?? 'GET') === 'GET') {
      const response = await baseImplementation(input, init)
      const body = await response.json()
      body.accounts = body.accounts.map((account: typeof operatorAccount) => account.id === operatorAccount.id
        ? { ...account, grants: account.grants.map((grant) => ['formdesk', 'stoka', 'seal', 'richer'].includes(grant.moduleKey) ? { ...grant, enabled: true } : grant) }
        : account)
      return jsonResponse(body)
    }
    return baseImplementation(input, init)
  })
  return fetchMock
}

describe('PassAuth UI', () => {
  afterEach(cleanup)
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

  it('discards only the selected App business draft', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await openAccountDetail(user, 'operator', 'business')
    const nav = screen.getByRole('navigation', { name: 'App 权限导航' })
    await user.click(within(nav).getByRole('button', { name: /FormDesk/ }))
    await user.click(await screen.findByRole('checkbox', { name: /Customer B/i }))
    await user.click(within(nav).getByRole('button', { name: /Stoka/ }))
    await user.click(within(rolePicker(document.body, 'Stoka')).getByRole('radio', { name: /总览看板/ }))
    await user.click(screen.getByRole('button', { name: '放弃业务权限修改' }))
    expect(selectedRadio(rolePicker(document.body, 'Stoka'), '计划员')).toBeInTheDocument()
    await user.click(within(nav).getByRole('button', { name: /Folio/ }))
    expect(screen.queryByRole('button', { name: '放弃业务权限修改' })).not.toBeInTheDocument()
    await user.click(within(nav).getByRole('button', { name: /FormDesk/ }))
    expect(screen.getByRole('checkbox', { name: /Customer B/i })).toBeChecked()
    expect(screen.getByRole('button', { name: '放弃业务权限修改' })).toBeInTheDocument()
  })

  it('blocks stale edits after returning to an App whose refresh fails, then restores its draft', async () => {
    const fetchMock = mockFetchForAdmin()
    const original = fetchMock.getMockImplementation()!
    let fail = false
    fetchMock.mockImplementation(async (input, init) => {
      if (fail && String(input).includes('/auth-user-operator/business-permissions')) throw new TypeError('Failed to fetch')
      return original(input, init)
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await openAccountDetail(user, 'operator', 'business')
    const nav = screen.getByRole('navigation', { name: 'App 权限导航' })
    await user.click(within(nav).getByRole('button', { name: /FormDesk/ }))
    await user.click(await screen.findByRole('checkbox', { name: /Customer B/i }))
    await user.click(within(nav).getByRole('button', { name: /Folio/ }))
    fail = true
    await user.click(within(nav).getByRole('button', { name: /FormDesk/ }))
    await screen.findAllByText('业务权限暂不可用')
    const checkbox = screen.getByRole('checkbox', { name: /Customer B/i })
    expect(checkbox).toBeChecked()
    expect(checkbox).toBeDisabled()
    expect(screen.getByRole('button', { name: '保存 FormDesk' })).toBeDisabled()
    fail = false
    await user.click(within(nav).getByRole('button', { name: /Folio/ }))
    await user.click(within(nav).getByRole('button', { name: /FormDesk/ }))
    await waitFor(() => expect(checkbox).toBeEnabled())
    expect(checkbox).toBeChecked()
  })

  it('shows permission loading failures in the selected App view', async () => {
    const fetchMock = mockFetchForAdmin()
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/auth-user-operator/business-permissions')) throw new TypeError('Failed to fetch')
      return original(input, init)
    })
    window.history.replaceState(null, '', '/?view=permissions&account=auth-user-operator&section=business&permissionApp=formdesk')
    render(<App />)
    const errors = await screen.findAllByText('业务权限暂不可用')
    expect(errors.find(element => element.closest('.business-permission-section') && !element.closest('[hidden]'))).toBeVisible()
  })

  it('admin can manage FormDesk customer permissions and Stoka role from PassAuth', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    await openAccountDetail(user, 'operator', 'business')

    expect(await screen.findByRole('heading', { name: /FormDesk 客户权限/i })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Customer A/i })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Customer B/i })).not.toBeChecked()
    expect(selectedRadio(rolePicker(document.body, 'Stoka'), '计划员')).toHaveAttribute('data-radio-value', 'planner')
    expect(screen.getByRole('heading', { name: /角色权限明细/i })).toBeInTheDocument()
    expect(screen.getByText('需求、分配、缺口处理')).toBeInTheDocument()
    expect(screen.getAllByText('读写').length).toBeGreaterThan(0)

    await user.click(screen.getByRole('checkbox', { name: /Customer B/i }))
    await user.type(screen.getByLabelText(/输入 operator 确认 FormDesk/i), 'operator')
    await user.click(screen.getByRole('button', { name: /保存 FormDesk/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/customer-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ customerIds: ['customer-a', 'customer-b'], confirmation: 'operator' }),
      }),
    )

    await user.click(within(rolePicker(document.body, 'Stoka')).getByRole('radio', { name: /总览看板/ }))
    await user.click(screen.getByRole('checkbox', { name: /默认管理客户：正新/i }))
    expect(selectedRadio(rolePicker(document.body, 'Stoka'), '总览看板')).toHaveAttribute('data-radio-value', 'dashboard_viewer')
    expect(screen.getByText('总览、缺口、预警')).toBeInTheDocument()
    expect(screen.getAllByText('只读').length).toBeGreaterThan(0)
    await user.type(screen.getByLabelText(/输入 operator 确认 Stoka/i), 'operator')
    await user.click(screen.getByRole('button', { name: /保存 Stoka/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/role',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ role: 'dashboard_viewer', status: 'active', confirmation: 'operator' }),
      }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/default-managed-customers',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ customerIds: ['CUST-001', 'CUST-002'], confirmation: 'operator' }),
      }),
    )
  })

  it('recomputes effective permissions from the newly selected Stoka role before saving overrides', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const stokaModule = within(businessRegion).getByRole('region', { name: /^Stoka 模块$/i })
    const inventoryWrite = within(stokaModule).getByRole('checkbox', { name: /Stoka 权限：库存编辑/i })

    await user.click(within(rolePicker(stokaModule, 'Stoka')).getByRole('radio', { name: /销售助理/ }))
    expect(inventoryWrite).toBeChecked()

    await user.click(inventoryWrite)
    expect(inventoryWrite).not.toBeChecked()

    await user.type(within(stokaModule).getByLabelText(/输入 operator 确认 Stoka/i), 'operator')
    await user.click(within(stokaModule).getByRole('button', { name: /保存 Stoka/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/role',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ role: 'sales_assistant', status: 'active', confirmation: 'operator' }),
      }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/page-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          allowKeys: [],
          denyKeys: ['settings.manage', 'inventory.write'],
          confirmation: 'operator',
        }),
      }),
    )
  })

  it('supports keyboard role selection and announces the one-role-per-App rule', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const stokaModule = within(businessRegion).getByRole('region', { name: /^Stoka 模块$/i })
    const roleGroup = rolePicker(stokaModule, 'Stoka')
    const stokaRolePicker = rolePicker(stokaModule, 'Stoka')

    expect(roleGroup).toHaveAccessibleDescription('每个 App 只能选择一个角色；勾选新角色会替换当前角色。')
    expect(selectedRadio(stokaRolePicker, '计划员')).toHaveAttribute('data-radio-value', 'planner')

    within(stokaRolePicker).getByRole('radio', { name: /^计划员/ }).focus()
    await user.keyboard('{ArrowDown}')

    expect(selectedRadio(stokaRolePicker, '销售助理')).toHaveAttribute('data-radio-value', 'sales_assistant')
  })

  it('renders per-app role, customer scope, and grouped page permission editors in the account drawer', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const formDeskModule = within(businessRegion).getByRole('region', { name: /^FormDesk 模块$/i })
    const stokaModule = within(businessRegion).getByRole('region', { name: /^Stoka 模块$/i })
    const sealModule = within(businessRegion).getByRole('region', { name: /^Seal 模块$/i })

    expect(selectedRadio(rolePicker(formDeskModule, 'FormDesk'), '普通用户')).toHaveAttribute('data-radio-value', 'user')
    expect(within(formDeskModule).getByRole('group', { name: /单据 页面权限/i })).toHaveTextContent('角色默认')
    expect(within(formDeskModule).getByText(/当前勾选权限：查看单据、导出单据/i)).toBeInTheDocument()
    expect(within(formDeskModule).getByRole('checkbox', { name: /FormDesk 权限：导出单据/i })).toBeChecked()
    expect(within(formDeskModule).getByRole('checkbox', { name: /FormDesk 权限：资料设置/i })).not.toBeChecked()

    expect(within(stokaModule).getByRole('group', { name: /Stoka 客户范围/i })).toBeInTheDocument()
    expect(within(stokaModule).getByRole('checkbox', { name: /客户范围：塔斯汀/i })).toBeChecked()
    expect(within(stokaModule).getByRole('checkbox', { name: /客户范围：正新/i })).not.toBeChecked()
    expect(within(stokaModule).getByRole('checkbox', { name: /默认管理客户：塔斯汀/i })).toBeChecked()
    expect(within(stokaModule).getByRole('group', { name: /库存 页面权限/i })).toHaveTextContent('库存编辑')
    expect(within(stokaModule).getByText(/当前勾选权限：库存查看、库存编辑/i)).toBeInTheDocument()
    const protectedBackupPermission = within(stokaModule).getByRole('checkbox', { name: /Stoka 权限：备份恢复/i })
    expect(protectedBackupPermission).toBeDisabled()
    expect(protectedBackupPermission).toHaveAccessibleDescription('仅随角色控制')
    expect(within(stokaModule).getByText('仅随角色控制')).toBeInTheDocument()
    expect(within(dialog).getByText('当前已保存角色：计划员')).toBeInTheDocument()

    expect(selectedRadio(rolePicker(sealModule, 'Seal'), '用印员')).toHaveAttribute('data-radio-value', 'operator')
    expect(within(sealModule).getByRole('group', { name: /用印 页面权限/i })).toHaveTextContent('归档用印')
    expect(within(sealModule).getByText(/当前勾选权限：查看用印、归档用印/i)).toBeInTheDocument()
  })

  it('edits page permission overrides as allow/deny changes and refreshes the module after saving', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const formDeskModule = within(businessRegion).getByRole('region', { name: /^FormDesk 模块$/i })

    await user.click(within(formDeskModule).getByRole('checkbox', { name: /FormDesk 权限：资料设置/i }))

    expect(within(formDeskModule).getByRole('checkbox', { name: /FormDesk 权限：资料设置/i })).toBeChecked()
    expect(within(formDeskModule).getByText(/当前勾选权限：查看单据、导出单据、资料设置/i)).toBeInTheDocument()

    await user.type(within(formDeskModule).getByLabelText(/输入 operator 确认 FormDesk/i), 'operator')
    await user.click(within(formDeskModule).getByRole('button', { name: /保存 FormDesk/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/page-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          allowKeys: ['documents.export', 'settings.manage'],
          denyKeys: [],
          confirmation: 'operator',
        }),
      }),
    )
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input) === '/api/passauth/accounts/auth-user-operator/business-permissions')
        .length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('shows real module save errors without claiming success', async () => {
    const fetchMock = mockFetchForAdmin()
    const defaultImplementation = fetchMock.getMockImplementation()
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (
        input === '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/page-permissions' &&
        method === 'PUT'
      ) {
        return jsonResponse({ message: 'FormDesk override proxy failed' }, { status: 502 })
      }

      return defaultImplementation!(input, init)
    })
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const formDeskModule = within(businessRegion).getByRole('region', { name: /^FormDesk 模块$/i })

    await user.click(within(formDeskModule).getByRole('checkbox', { name: /FormDesk 权限：资料设置/i }))
    await user.type(within(formDeskModule).getByLabelText(/输入 operator 确认 FormDesk/i), 'operator')
    await user.click(within(formDeskModule).getByRole('button', { name: /保存 FormDesk/i }))

    expect(await within(formDeskModule).findByText('FormDesk 权限更新失败')).toBeInTheDocument()
    expect(within(formDeskModule).queryByText('FormDesk 权限已保存')).not.toBeInTheDocument()
  })

  it('locks platform-admin business permissions even when a module response omits its lock', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'admin', 'business')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })

    const formDeskModule = within(businessRegion).getByRole('region', { name: /^FormDesk 模块$/i })
    const stokaModule = within(businessRegion).getByRole('region', { name: /^Stoka 模块$/i })
    const sealModule = within(businessRegion).getByRole('region', { name: /^Seal 模块$/i })
    const richerModule = within(businessRegion).getByRole('region', { name: /^Richer 模块$/i })

    for (const module of [formDeskModule, stokaModule, sealModule, richerModule]) {
      expect(within(module).getByText('模块返回锁定权限，不可修改')).toBeInTheDocument()
      for (const role of within(module).getAllByRole('radio')) expect(role).toBeDisabled()
      for (const permission of within(module).getAllByRole('checkbox')) expect(permission).toBeDisabled()
    }
    expect(selectedRadio(rolePicker(formDeskModule, 'FormDesk'), '管理员')).toHaveAttribute('data-radio-value', 'admin')
    expect(selectedRadio(rolePicker(stokaModule, 'Stoka'), '管理员')).toHaveAttribute('data-radio-value', 'admin')
    expect(selectedRadio(rolePicker(sealModule, 'Seal'), '管理员')).toHaveAttribute('data-radio-value', 'admin')
    expect(within(formDeskModule).getByRole('button', { name: /保存 FormDesk/i })).toBeDisabled()
    expect(within(stokaModule).getByRole('button', { name: /保存 Stoka/i })).toBeDisabled()
    expect(within(sealModule).getByRole('button', { name: /保存 Seal/i })).toBeDisabled()
  })

  it('preserves drafts in other apps when saving one app and stops save-all on its first failure', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let rejectFormDesk = false
    fetchMock.mockImplementation(async (input, init) => {
      if (rejectFormDesk && String(input).endsWith('/formdesk/page-permissions') && init?.method === 'PUT') {
        return jsonResponse({ message: 'FormDesk 保存失败' }, { status: 503 })
      }
      return baseImplementation(input, init)
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const business = await within(dialog).findByRole('region', { name: /^业务权限$/ })
    const formdesk = within(business).getByRole('region', { name: 'FormDesk 模块' })
    const stoka = within(business).getByRole('region', { name: 'Stoka 模块' })
    const richer = within(business).getByRole('region', { name: 'Richer 模块' })

    await user.click(within(rolePicker(richer, 'Richer')).getByRole('radio', { name: /财务/ }))
    await user.click(within(rolePicker(stoka, 'Stoka')).getByRole('radio', { name: /销售助理/ }))
    await user.type(within(stoka).getByLabelText(/输入 operator 确认 Stoka/), 'operator')
    await user.click(within(formdesk).getByRole('checkbox', { name: /FormDesk 权限：资料设置/ }))
    await user.type(within(formdesk).getByLabelText(/输入 operator 确认 FormDesk/), 'operator')
    await user.click(within(formdesk).getByRole('button', { name: '保存 FormDesk' }))
    expect(await within(formdesk).findByText('FormDesk 权限已保存')).toBeInTheDocument()
    expect(selectedRadio(rolePicker(richer, 'Richer'), '财务')).toHaveAttribute('data-radio-value', 'finance')
    expect(selectedRadio(rolePicker(stoka, 'Stoka'), '销售助理')).toHaveAttribute('data-radio-value', 'sales_assistant')
    expect(within(stoka).getByLabelText(/输入 operator 确认 Stoka/)).toHaveValue('operator')

    rejectFormDesk = true
    await user.click(within(formdesk).getByRole('checkbox', { name: /FormDesk 权限：资料设置/ }))
    await user.type(within(formdesk).getByLabelText(/输入 operator 确认 FormDesk/), 'operator')
    await user.click(within(dialog).getByRole('button', { name: '确认保存' }))
    expect(await within(formdesk).findByText('FormDesk 保存失败')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith('/stoka/role') && init?.method === 'PUT')).toBe(false)
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith('/richer/role') && init?.method === 'PUT')).toBe(false)
    expect(selectedRadio(rolePicker(richer, 'Richer'), '财务')).toHaveAttribute('data-radio-value', 'finance')
  })

  it('edits and reads back Seal local status without changing the app grant or discarding another app draft', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let sealStatus = 'active'
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/business-permissions/seal/status') && init?.method === 'PUT') {
        sealStatus = JSON.parse(String(init.body)).status
        return jsonResponse({ ok: true })
      }
      const response = await baseImplementation(input, init)
      if (url === '/api/passauth/accounts/auth-user-operator/business-permissions') {
        const body = await response.json()
        body.seal.data.profile.status = sealStatus
        return jsonResponse(body)
      }
      if (url === '/api/passauth/accounts/auth-user-operator/module-access-status') {
        const body = await response.json()
        body.seal.localStatus = sealStatus
        body.seal.canOpen = sealStatus === 'active'
        body.seal.blockingReason = sealStatus === 'inactive' ? 'Seal 本地账号已停用' : null
        return jsonResponse(body)
      }
      return response
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const business = await within(dialog).findByRole('region', { name: /^业务权限$/ })
    const seal = within(business).getByRole('region', { name: 'Seal 模块' })
    const richer = within(business).getByRole('region', { name: 'Richer 模块' })
    await user.click(within(rolePicker(richer, 'Richer')).getByRole('radio', { name: /财务/ }))
    selectChoice(within(seal).getByLabelText('Seal 本地状态'), 'inactive')
    await user.type(within(seal).getByLabelText(/输入 operator 确认 Seal/), 'operator')
    await user.click(within(seal).getByRole('button', { name: '保存 Seal' }))
    expect(await within(seal).findByText('Seal 权限已保存')).toBeInTheDocument()
    expect(within(seal).getByText('Seal 本地账号已停用')).toBeInTheDocument()
    expect(selectedRadio(rolePicker(richer, 'Richer'), '财务')).toHaveAttribute('data-radio-value', 'finance')
    expect(fetchMock).toHaveBeenCalledWith('/api/passauth/accounts/auth-user-operator/business-permissions/seal/status', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ status: 'inactive', confirmation: 'operator' }),
    }))
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes('/module-grants/') && init?.method === 'PUT')).toBe(false)

    selectChoice(within(seal).getByLabelText('Seal 本地状态'), 'active')
    await user.type(within(seal).getByLabelText(/输入 operator 确认 Seal/), 'operator')
    await user.click(within(seal).getByRole('button', { name: '保存 Seal' }))
    await waitFor(() => expect(within(seal).queryByText('Seal 本地账号已停用')).not.toBeInTheDocument())
  })

  it('shows authoritative roles separately from display notes and keeps unsupported notes read-only', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: '编辑显示备注' }))
    const dialog = await screen.findByRole('dialog', { name: '批量编辑显示备注' })
    const note = within(dialog).getByLabelText('operator 的 FormDesk 显示备注')
    expect(note).toHaveValue('制单员')
    await waitFor(() => expect(note.closest('label')).toHaveTextContent('实际角色：普通用户'))
    expect(within(dialog).getByLabelText('operator 的 Richer 显示备注')).toBeDisabled()
    expect(within(dialog).getByLabelText('operator 的 Expenses 显示备注')).toBeDisabled()
    expect(within(dialog).getByLabelText('operator 的 Calculator 显示备注')).toBeDisabled()
    expect(within(dialog).getByLabelText('operator 的 Richer 显示备注').closest('label')).toHaveTextContent('实际角色：业务员')
    expect(within(dialog).getByLabelText('operator 的 Seal 显示备注').closest('label')).toHaveTextContent('实际角色：用印员')
  })

  it('preserves the saved baseline and draft when a write succeeds but module readback fails', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let written = false
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/formdesk/page-permissions') && init?.method === 'PUT') written = true
      const response = await baseImplementation(input, init)
      if (written && url === '/api/passauth/accounts/auth-user-operator/business-permissions') {
        const body = await response.json()
        body.formdesk = { ok: false, error: { status: 503, message: 'readback unavailable', category: 'connection' } }
        return jsonResponse(body)
      }
      return response
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const business = await within(dialog).findByRole('region', { name: /^业务权限$/ })
    const formdesk = within(business).getByRole('region', { name: 'FormDesk 模块' })
    const setting = within(formdesk).getByRole('checkbox', { name: /FormDesk 权限：资料设置/ })
    await user.click(setting)
    await user.type(within(formdesk).getByLabelText(/输入 operator 确认 FormDesk/), 'operator')
    await user.click(within(formdesk).getByRole('button', { name: '保存 FormDesk' }))
    expect(await within(formdesk).findByText(/暂时无法核对该 App 的实际权限/)).toBeInTheDocument()
    expect(setting).toBeChecked()
    expect(setting).toBeDisabled()
    expect(within(formdesk).getByText('待保存')).toBeInTheDocument()
    expect(within(formdesk).queryByText('FormDesk 权限已保存')).not.toBeInTheDocument()
    expect(within(formdesk).getByRole('button', { name: '保存 FormDesk' })).toBeDisabled()
    expect(within(formdesk).getByRole('button', { name: '重新读取实际权限' })).toBeEnabled()
  })

  it('blocks a second business write after an unknown committed result until explicit readback', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let writes = 0
    let readsAfterWrite = 0
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/formdesk/customer-permissions') && init?.method === 'PUT') {
        writes += 1
        return jsonResponse({ message: '远端同步待核对', committed: true, retryable: false }, { status: 503 })
      }
      if (writes > 0 && url.endsWith('/business-permissions') && !init?.method) readsAfterWrite += 1
      return baseImplementation(input, init)
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const formdesk = within(dialog).getByRole('region', { name: 'FormDesk 模块' })
    await user.click(within(formdesk).getByRole('checkbox', { name: /Customer B/ }))
    await user.type(within(formdesk).getByLabelText(/输入 operator 确认 FormDesk/), 'operator')
    await user.click(within(formdesk).getByRole('button', { name: '保存 FormDesk' }))
    expect((await within(formdesk).findAllByText(/账号操作已提交/)).length).toBeGreaterThan(0)
    expect(writes).toBe(1)
    expect(readsAfterWrite).toBe(0)
    expect(within(formdesk).getByRole('button', { name: '保存 FormDesk' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: '确认保存' })).toBeEnabled()
    await user.click(within(dialog).getByRole('button', { name: '确认保存' }))
    expect(writes).toBe(1)
    await user.click(within(formdesk).getByRole('button', { name: '重新读取实际权限' }))
    await waitFor(() => expect(readsAfterWrite).toBeGreaterThan(0))
    expect(await within(formdesk).findByText('已重新读取该 App 的实际权限')).toBeInTheDocument()
    expect(within(formdesk).getByRole('button', { name: '保存 FormDesk' })).toBeEnabled()
  })

  it('rejects an older role snapshot after the display-note dialog loads newer roles', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let reads = 0
    let releaseOld!: (response: Response) => void
    let oldResponse!: Response
    const oldRequest = new Promise<Response>((resolve) => { releaseOld = resolve })
    fetchMock.mockImplementation(async (input, init) => {
      const response = await baseImplementation(input, init)
      if (String(input) === '/api/passauth/accounts/auth-user-operator/business-permissions') {
        reads += 1
        if (reads <= 4) {
          if (reads === 4) { oldResponse = response; return oldRequest }
          return response
        }
        const body = await response.json()
        body.richer.data.pagePermissions = { ...body.richer.data.pagePermissions, role: 'finance', roleLabel: '财务' }
        return jsonResponse(body)
      }
      return response
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: '编辑显示备注' }))
    let dialog = await screen.findByRole('dialog', { name: '批量编辑显示备注' })
    await waitFor(() => expect(reads).toBe(4))
    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    await user.click(screen.getByRole('button', { name: '编辑显示备注' }))
    dialog = await screen.findByRole('dialog', { name: '批量编辑显示备注' })
    const noteCell = within(dialog).getByLabelText('operator 的 Richer 显示备注').closest('label')
    await waitFor(() => expect(noteCell).toHaveTextContent('实际角色：财务'))
    await act(async () => { releaseOld(oldResponse); await oldRequest })
    expect(noteCell).toHaveTextContent('实际角色：财务')
  })

  it('restores a role default only as a draft and keeps per-user overrides until saved', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const business = await within(dialog).findByRole('region', { name: /^业务权限$/ })
    const formdesk = within(business).getByRole('region', { name: 'FormDesk 模块' })
    const exportPermission = within(formdesk).getByRole('checkbox', { name: /FormDesk 权限：导出单据/ })
    expect(exportPermission).toBeChecked()
    await user.click(within(formdesk).getByRole('button', { name: '恢复角色默认' }))
    expect(exportPermission).not.toBeChecked()
    expect(within(formdesk).getByText('待保存')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
    await user.type(within(formdesk).getByLabelText(/输入 operator 确认 FormDesk/), 'operator')
    await user.click(within(formdesk).getByRole('button', { name: '保存 FormDesk' }))
    expect(fetchMock).toHaveBeenCalledWith('/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/page-permissions', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ allowKeys: [], denyKeys: [], confirmation: 'operator' }),
    }))
  })

  it('restores the selected account from the URL and clears it on close without losing other URL state', async () => {
    window.history.replaceState({}, '', '/?view=permissions&account=auth-user-operator&keep=1#profile')
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    const dialog = await screen.findByRole('dialog', { name: /运营账号/ })
    expect(await within(dialog).findByRole('tab', { name: '基本信息', selected: true })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('tab', { name: '业务权限' }))
    expect(new URL(window.location.href).searchParams.get('section')).toBe('business')
    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    const url = new URL(window.location.href)
    expect(url.searchParams.has('account')).toBe(false)
    expect(url.searchParams.has('section')).toBe(false)
    expect(url.searchParams.get('view')).toBe('permissions')
    expect(url.searchParams.get('keep')).toBe('1')
    expect(url.hash).toBe('#profile')
  })

  it('keeps the account deep link when the account list is temporarily unavailable', async () => {
    window.history.replaceState({}, '', '/?view=permissions&account=auth-user-operator&keep=1#profile')
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => String(input) === '/api/passauth/accounts'
      ? jsonResponse({ message: '账号列表暂时不可用' }, { status: 503 })
      : baseImplementation(input, init))
    render(<App />)
    expect(await screen.findByText('账号列表暂时不可用')).toBeInTheDocument()
    expect(new URL(window.location.href).searchParams.get('account')).toBe('auth-user-operator')
    expect(new URL(window.location.href).searchParams.get('keep')).toBe('1')
    expect(window.location.hash).toBe('#profile')
  })

  it('keeps Richer role-fixed data and governance limits separate from editable permissions', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const business = await within(dialog).findByRole('region', { name: /^业务权限$/ })
    const richer = within(business).getByRole('region', { name: 'Richer 模块' })
    const limits = within(richer).getByRole('region', { name: '管理会计角色固定能力' })
    expect(limits).toHaveTextContent('仅本人负责的业务')
    expect(limits).toHaveTextContent('不可分配')
    await user.click(within(rolePicker(richer, 'Richer')).getByRole('radio', { name: /财务/ }))
    expect(limits).toHaveTextContent('全局业务')
    expect(limits).toHaveTextContent('仅管理员可管理')
    expect(limits).not.toHaveTextContent('不可分配')
    await user.click(within(richer).getByRole('checkbox', { name: /Richer 权限：合同/ }))
    expect(limits).toHaveTextContent('全局业务')
    expect(limits).toHaveTextContent('仅管理员可管理')
  })

  it('organizes account business permissions as a summary followed by all profile-backed modules', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const summaryRegion = within(businessRegion).getByRole('region', { name: /权限总览/i })
    const formDeskModule = within(businessRegion).getByRole('region', { name: /^FormDesk 模块$/i })
    const stokaModule = within(businessRegion).getByRole('region', { name: /^Stoka 模块$/i })
    const sealModule = within(businessRegion).getByRole('region', { name: /^Seal 模块$/i })
    const richerModule = within(businessRegion).getByRole('region', { name: /^Richer 模块$/i })
    const expensesModule = within(businessRegion).getByRole('region', { name: /^Expenses 模块$/i })
    const calculatorModule = within(businessRegion).getByRole('region', { name: /^Calculator 模块$/i })
    const folioModule = within(businessRegion).getByRole('region', { name: /^Folio 模块$/i })
    const butterCheckModule = within(businessRegion).getByRole('region', { name: /^Buttercheck 模块$/i })
    const labelModule = within(businessRegion).getByRole('region', { name: /^Label 模块$/i })

    expect(summaryRegion).toHaveTextContent(`可进入模块2/${MODULE_KEYS.length}`)
    expect(summaryRegion).toHaveTextContent('FormDesk 客户1/2')
    expect(summaryRegion).toHaveTextContent('Stoka计划员（启用）')
    expect(summaryRegion).toHaveTextContent('Seal用印员（启用）')
    expect(summaryRegion).toHaveTextContent('Richer业务员（启用）')
    expect(summaryRegion.compareDocumentPosition(formDeskModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(formDeskModule.compareDocumentPosition(stokaModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(stokaModule.compareDocumentPosition(sealModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(sealModule.compareDocumentPosition(richerModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(richerModule.compareDocumentPosition(expensesModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(expensesModule.compareDocumentPosition(calculatorModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(calculatorModule.compareDocumentPosition(folioModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(folioModule.compareDocumentPosition(butterCheckModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(butterCheckModule.compareDocumentPosition(labelModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(formDeskModule).getByRole('heading', { name: /^FormDesk 客户权限$/i })).toBeInTheDocument()
    expect(within(stokaModule).getByRole('heading', { name: /^Stoka 角色权限$/i })).toBeInTheDocument()
    expect(within(sealModule).getByRole('heading', { name: /^Seal 角色与页面权限$/i })).toBeInTheDocument()
    expect(within(richerModule).getByRole('heading', { name: /^Richer 角色与业务权限$/i })).toBeInTheDocument()
    expect(within(expensesModule).getByText(/普通用户（由 PassAuth 派生）/i)).toBeInTheDocument()
    expect(within(calculatorModule).getByText(/普通用户（由 PassAuth 派生）/i)).toBeInTheDocument()
    expect(within(folioModule).getByText(/普通用户（由 PassAuth 派生）/i)).toBeInTheDocument()
    expect(within(butterCheckModule).getByText(/普通用户（由 PassAuth 派生）/i)).toBeInTheDocument()
    expect(within(labelModule).getByText(/普通用户（由 PassAuth 派生）/i)).toBeInTheDocument()
    expect(folioModule).toHaveTextContent('Folio 共享访问开关未打开')
    expect(summaryRegion).toHaveTextContent('共享资料；新增、编辑资料及联系人按功能权限控制')
    expect(butterCheckModule).toHaveTextContent('为了黄油！ 共享访问开关未打开')
    expect(await within(labelModule).findByRole('checkbox', { name: '查看资料' })).toBeDisabled()
  })

  it('saves Richer user function overrides through the account center', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const richerModule = within(businessRegion).getByRole('region', { name: /^Richer 模块$/i })

    expect(within(richerModule).getByRole('region', { name: /^Richer 页面\/功能权限$/i })).toBeInTheDocument()
    await user.click(within(richerModule).getByRole('checkbox', { name: /Richer 权限：往来单位：新增单一角色单位/i }))
    await user.type(within(richerModule).getByLabelText(/输入 operator 确认管理会计/i), 'operator')
    await user.click(within(richerModule).getByRole('button', { name: /^保存管理会计$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/richer/page-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          allowKeys: [],
          denyKeys: ['master_data.parties.create'],
          confirmation: 'operator',
        }),
      }),
    )
    expect(await within(richerModule).findByText('管理会计权限已保存')).toBeInTheDocument()
  })

  it('keeps account business permission drawer copy and save controls compact', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator', 'business')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const saveRows = businessRegion.querySelectorAll('.permission-save-row')

    expect(saveRows).toHaveLength(9)
    expect(within(businessRegion).getByRole('button', { name: /^保存 FormDesk$/i })).toBeInTheDocument()
    expect(within(businessRegion).getByRole('button', { name: /^保存 Stoka$/i })).toBeInTheDocument()
    expect(within(businessRegion).getByRole('button', { name: /^保存 Seal$/i })).toBeInTheDocument()
    expect(within(businessRegion).getByRole('button', { name: /^保存管理会计$/i })).toBeInTheDocument()
    expect(screen.queryByText(/先看共享入口和模块资料状态/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/共享开关、模块资料和本地状态同时满足/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/输入 operator 确认 Stoka 权限变更/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /确认保存 Stoka 权限/i })).not.toBeInTheDocument()
  })

  it('shows module entry blockers separately from module business permission editors', async () => {
    const blockedAccount = {
      ...operatorAccount,
      id: 'auth-user-blocked',
      username: 'blocked-user',
      displayName: '受阻账号',
      grants: [
        { accountId: 'auth-user-blocked', moduleKey: 'formdesk', enabled: true },
        { accountId: 'auth-user-blocked', moduleKey: 'stoka', enabled: true },
        { accountId: 'auth-user-blocked', moduleKey: 'seal', enabled: true },
        { accountId: 'auth-user-blocked', moduleKey: 'expenses', enabled: true },
      ],
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = mockedPassAuthApiPath(input)

      if (url === '/api/auth/me') {
        return jsonResponse({ account: adminAccount })
      }

      if (url === '/api/passauth/accounts') {
        return jsonResponse({ accounts: [blockedAccount, adminListAccount] })
      }

      if (url === '/api/passauth/accounts/auth-user-blocked/module-access-status') {
        return jsonResponse({
          formdesk: {
            moduleKey: 'formdesk',
            grantEnabled: true,
            profileLinked: false,
            localStatus: null,
            canOpen: false,
            blockingReason: 'FormDesk 模块资料未初始化',
          },
          stoka: {
            moduleKey: 'stoka',
            grantEnabled: true,
            profileLinked: true,
            localStatus: 'inactive',
            canOpen: false,
            blockingReason: 'Stoka 本地状态停用，模块仍不可进入',
          },
          seal: {
            moduleKey: 'seal',
            grantEnabled: true,
            profileLinked: true,
            localStatus: 'active',
            canOpen: true,
            blockingReason: null,
          },
          expenses: {
            moduleKey: 'expenses',
            grantEnabled: true,
            profileLinked: true,
            localStatus: 'active',
            canOpen: true,
            blockingReason: null,
          },
        })
      }

      if (url === '/api/passauth/accounts/auth-user-blocked/business-permissions') {
        return jsonResponse({
          formdesk: {
            ok: true,
            data: {
              profile: null,
              customers: [],
            },
          },
          stoka: {
            ok: true,
            data: {
              rolePermissions: [],
              customers: [],
              profile: {
                authUserId: 'auth-user-blocked',
                id: 'sk-blocked',
                username: 'blocked-user',
                displayName: 'Blocked User',
                role: 'planner',
                status: 'inactive',
                modulePermissions: {
                  mode: 'role-only',
                  role: 'planner',
                  permissions: [],
                },
                updatedAt: '2026-05-01T00:00:00.000Z',
              },
            },
          },
          seal: {
            ok: true,
            data: {
              profile: {
                authUserId: 'auth-user-blocked',
                username: 'blocked-user',
                displayName: '受阻账号',
                status: 'active',
                createdAt: '2026-05-01T00:00:00.000Z',
                updatedAt: '2026-05-01T00:00:00.000Z',
              },
              note: 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。',
            },
          },
        })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'blocked-user', 'business')
    const entryStatus = await within(dialog).findByRole('region', { name: /模块可进入状态/i })

    expect(within(entryStatus).getByText('FormDesk')).toBeInTheDocument()
    expect(within(entryStatus).getByText('Stoka')).toBeInTheDocument()
    expect(within(entryStatus).getAllByText('不可进入')).toHaveLength(2)
    expect(within(entryStatus).getByText('FormDesk 模块资料未初始化')).toBeInTheDocument()
    expect(
      within(entryStatus).getByText('PassAuth 会自动初始化模块资料；如果持续出现，请检查模块内部管理连接'),
    ).toBeInTheDocument()
    expect(within(entryStatus).getByText('Stoka 本地状态停用，模块仍不可进入')).toBeInTheDocument()
  })
})
