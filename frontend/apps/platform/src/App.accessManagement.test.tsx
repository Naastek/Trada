// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { createPassAuthFixture } from './App.testFixture'
import { getAccountRow, openPermissionManagement, render } from './App.testHelpers'

const { mockFetchForAdmin, jsonResponse, operatorAccount, adminListAccount, disabledAccount } = createPassAuthFixture()

function statefulGrantFetch() {
  const fetchMock = mockFetchForAdmin()
  const original = fetchMock.getMockImplementation()!
  let folioEnabled = false
  fetchMock.mockImplementation(async (input, init) => {
    const path = String(input)
    if (path === '/api/passauth/accounts' && (init?.method ?? 'GET') === 'GET') {
      return jsonResponse({ accounts: [
        { ...operatorAccount, grants: [...operatorAccount.grants.filter((grant) => grant.moduleKey !== 'folio'), { accountId: operatorAccount.id, moduleKey: 'folio', enabled: folioEnabled }] },
        disabledAccount,
        adminListAccount,
      ] })
    }
    if (path.endsWith('/auth-user-operator/module-grants/folio') && init?.method === 'PUT') {
      folioEnabled = JSON.parse(String(init.body)).enabled
      return jsonResponse({ grant: { accountId: operatorAccount.id, moduleKey: 'folio', enabled: folioEnabled } })
    }
    return original(input, init)
  })
  return fetchMock
}

describe('PassAuth access management', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it('keeps the account list compact and opens three URL-backed detail sections', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)

    const table = screen.getByRole('table', { name: '账号' })
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      '显示名', '用户名', '状态', '账号类型', '更新时间', '操作',
    ])
    expect(within(getAccountRow('operator')).queryByRole('checkbox')).not.toBeInTheDocument()

    await user.click(within(getAccountRow('operator')).getByRole('button', { name: /配置角色与权限/ }))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/ })
    expect(window.location.search).toContain('account=auth-user-operator')
    expect(window.location.search).toContain('section=profile')
    for (const label of ['基本信息', 'App 开通', '业务权限']) {
      expect(within(dialog).getByRole('tab', { name: label })).toBeInTheDocument()
    }
    await user.click(within(dialog).getByRole('tab', { name: 'App 开通' }))
    expect(window.location.search).toContain('section=modules')
    expect(within(dialog).getByRole('checkbox', { name: 'Folio' })).not.toBeChecked()
  })

  it('saves Folio access only after an explicit step and verifies the persisted grant', async () => {
    const fetchMock = statefulGrantFetch()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(within(getAccountRow('operator')).getByRole('button', { name: /配置角色与权限/ }))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/ })
    await user.click(within(dialog).getByRole('tab', { name: 'App 开通' }))
    await user.click(within(dialog).getByRole('checkbox', { name: 'Folio' }))
    expect(fetchMock.mock.calls.filter(([input, init]) => String(input).includes('/module-grants/folio') && init?.method === 'PUT')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: '保存开通' }))
    await waitFor(() => expect(within(dialog).getByText('开通状态已保存并核对')).toBeInTheDocument())
    expect(fetchMock).toHaveBeenCalledWith('/api/passauth/accounts/auth-user-operator/module-grants/folio', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ enabled: true }),
    }))
    expect(within(dialog).getByRole('checkbox', { name: 'Folio' })).toBeChecked()
    await user.click(within(dialog).getByRole('tab', { name: '业务权限' }))
    expect(within(dialog).getByRole('region', { name: 'Folio 模块' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('radiogroup', { name: /Folio 角色/ })).not.toBeInTheDocument()
  })

  it('navigates App permissions beside the selected grant and preserves drafts between Apps', async () => {
    const fetchMock = statefulGrantFetch()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(within(getAccountRow('operator')).getByRole('button', { name: /配置角色与权限/ }))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/ })
    await user.click(within(dialog).getByRole('tab', { name: '业务权限' }))
    const nav = within(dialog).getByRole('navigation', { name: 'App 权限导航' })
    await user.click(within(nav).getByRole('button', { name: /Folio/ }))
    expect(window.location.search).toContain('permissionApp=folio')
    expect(within(dialog).getByRole('region', { name: 'Folio 模块' })).toBeVisible()
    expect(within(dialog).queryByRole('region', { name: 'Stoka 模块' })).not.toBeInTheDocument()
    const permission = await within(dialog).findByRole('checkbox', { name: '查看资料' })
    expect(permission).toBeChecked()
    expect(permission).toBeDisabled()
    expect(within(within(dialog).getByRole('region', { name: 'Folio 模块' })).getByText('当前账号不可使用此 App；已保存的功能设置会保留。')).toBeVisible()
    await user.click(within(dialog).getByRole('checkbox', { name: 'Folio' }))
    await user.click(within(nav).getByRole('button', { name: /Label/ }))
    await user.click(within(nav).getByRole('button', { name: /Folio/ }))
    expect(within(dialog).getByRole('checkbox', { name: 'Folio' })).toBeChecked()
    expect(fetchMock.mock.calls.filter(([input, init]) => String(input).includes('/module-grants/folio') && init?.method === 'PUT')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: '保存开通' }))
    await waitFor(() => expect(within(nav).getByRole('button', { name: /Folio.*已开通/ })).toBeInTheDocument())
  })

  it('blocks business edits while a grant save is pending', async () => {
    const fetchMock = statefulGrantFetch()
    const original = fetchMock.getMockImplementation()!
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/module-grants/folio') && init?.method === 'PUT') await pending
      return original(input, init)
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(within(getAccountRow('operator')).getByRole('button', { name: /配置角色与权限/ }))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/ })
    await user.click(within(dialog).getByRole('tab', { name: '业务权限' }))
    const nav = within(dialog).getByRole('navigation', { name: 'App 权限导航' })
    await user.click(within(nav).getByRole('button', { name: /Folio/ }))
    await user.click(within(dialog).getByRole('checkbox', { name: 'Folio' }))
    await user.click(within(dialog).getByRole('button', { name: '保存开通' }))
    await user.click(within(nav).getByRole('button', { name: /FormDesk/ }))
    expect(within(dialog).getByRole('checkbox', { name: /Customer B/ })).toBeDisabled()
    release()
    await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: /Customer B/ })).not.toBeDisabled())
  })

  it('restores the selected App from the account URL', async () => {
    mockFetchForAdmin()
    window.history.replaceState(null, '', '/?view=permissions&account=auth-user-operator&section=business&permissionApp=folio')
    render(<App />)
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/ })
    expect(within(dialog).getByRole('button', { name: /Folio.*未开通/ })).toHaveAttribute('aria-pressed', 'true')
    expect(within(dialog).getByRole('checkbox', { name: 'Folio' })).toBeVisible()
  })

  it('keeps a dirty section and URL when navigation is canceled', async () => {
    statefulGrantFetch()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(within(getAccountRow('operator')).getByRole('button', { name: /配置角色与权限/ }))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/ })
    await user.click(within(dialog).getByRole('tab', { name: 'App 开通' }))
    await user.click(within(dialog).getByRole('checkbox', { name: 'Folio' }))
    await user.click(within(dialog).getByRole('tab', { name: '业务权限' }))
    const guard = await screen.findByRole('dialog', { name: '保存修改后继续？' })
    await user.click(within(guard).getByRole('button', { name: '取消' }))
    expect(window.location.search).toContain('section=modules')
    expect(within(dialog).getByRole('checkbox', { name: 'Folio' })).toBeChecked()
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)
  })

  it('blocks shared save before writing a dirty business role for an App staged for revocation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(within(getAccountRow('operator')).getByRole('button', { name: /配置角色与权限/ }))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/ })
    await user.click(within(dialog).getByRole('tab', { name: '业务权限' }))
    await within(dialog).findByRole('heading', { name: 'FormDesk 客户权限' })
    await user.click(within(dialog).getByRole('checkbox', { name: /Customer B/ }))
    const formDeskGrant = within(dialog).getByRole('checkbox', { name: 'FormDesk', hidden: true })
    fireEvent.click(formDeskGrant)
    expect(formDeskGrant).not.toBeChecked()
    expect(formDeskGrant.closest('.account-access-row')).toHaveTextContent('待保存')
    expect(within(dialog).getByRole('region', { name: 'FormDesk 模块' })).toHaveTextContent('待保存')
    expect(within(dialog).getByRole('button', { name: '确认保存' })).toBeEnabled()
    await user.click(within(dialog).getByRole('button', { name: '确认保存' }))
    expect(await screen.findByText(/待收回的 App 有未保存业务权限/)).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes('/business-permissions/formdesk/') && init?.method === 'PUT')).toBe(false)
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes('/module-grants/formdesk') && init?.method === 'PUT')).toBe(false)
  })

  it('preserves browser back and forward entries while guarding an unsaved App draft', async () => {
    statefulGrantFetch()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(within(getAccountRow('operator')).getByRole('button', { name: /配置角色与权限/ }))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/ })
    await user.click(within(dialog).getByRole('tab', { name: 'App 开通' }))
    expect(window.location.search).toContain('section=modules')
    await user.click(within(dialog).getByRole('checkbox', { name: 'Folio' }))

    window.history.back()
    let guard = await screen.findByRole('dialog', { name: '保存修改后继续？' })
    await waitFor(() => expect(window.location.search).toContain('section=modules'))
    await user.click(within(guard).getByRole('button', { name: '取消' }))
    expect(within(dialog).getByRole('checkbox', { name: 'Folio' })).toBeChecked()

    window.history.back()
    guard = await screen.findByRole('dialog', { name: '保存修改后继续？' })
    await user.click(within(guard).getByRole('button', { name: '保存并继续' }))
    await waitFor(() => expect(window.location.search).toContain('section=profile'))
    window.history.forward()
    await waitFor(() => expect(window.location.search).toContain('section=modules'))
    expect(within(dialog).getByRole('tab', { name: 'App 开通', selected: true })).toBeInTheDocument()
  })

  it('restores the account view when a multi-entry history jump is canceled', async () => {
    statefulGrantFetch()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(within(getAccountRow('operator')).getByRole('button', { name: /配置角色与权限/ }))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/ })
    await user.click(within(dialog).getByRole('tab', { name: 'App 开通' }))
    await user.click(within(dialog).getByRole('checkbox', { name: 'Folio' }))
    expect(window.location.search).toContain('section=modules')

    window.history.go(-3)
    const guard = await screen.findByRole('dialog', { name: '保存修改后继续？' })
    await waitFor(() => expect(window.location.search).toContain('section=modules'))
    await user.click(within(guard).getByRole('button', { name: '取消' }))
    expect(within(dialog).getByRole('checkbox', { name: 'Folio' })).toBeChecked()
    expect(window.location.search).toContain('view=permissions')
  })
})
