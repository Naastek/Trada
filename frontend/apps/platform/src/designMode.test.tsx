// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MODULE_KEYS } from '@trada/shared/moduleAccess'
import { TRADA_ACCOUNT_CENTER_PATH } from '@trada/shared/runtimeTopology'

import { App } from './App'
import { createPlatformDesignModeFetch, isPlatformDesignModeEnabled, setupPlatformDesignMode } from './designMode'

describe('Platform Design Mode', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it('only enables fixtures for development design mode', () => {
    expect(isPlatformDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'true' })).toBe(true)
    expect(isPlatformDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'false' })).toBe(false)
    expect(isPlatformDesignModeEnabled({ DEV: false, VITE_DESIGN_MODE: 'true' })).toBe(false)
  })

  it('does not install fixtures outside development design mode', () => {
    const productionFetch = vi.fn()

    vi.stubGlobal('fetch', productionFetch)
    setupPlatformDesignMode({ DEV: false, VITE_DESIGN_MODE: 'true' })

    expect(globalThis.fetch).toBe(productionFetch)
  })

  it('keeps design-mode administrator grants and access statuses equal to manifest module keys', async () => {
    const designFetch = createPlatformDesignModeFetch()
    const accountResponse = await designFetch('/api/auth/me')
    const accountPayload = await accountResponse.json() as {
      account: { grants: Array<{ moduleKey: string }> }
    }
    expect(accountPayload.account.grants.map((grant) => grant.moduleKey)).toEqual(MODULE_KEYS)

    const statusResponse = await designFetch(
      '/api/passauth/accounts/DESIGN-PASSAUTH-ADMIN/module-access-status',
    )
    const statusPayload = await statusResponse.json() as Record<string, unknown>
    expect(Object.keys(statusPayload)).toEqual(MODULE_KEYS)
  })

  it('renders account overview and account management without backend services', async () => {
    vi.stubGlobal('fetch', createPlatformDesignModeFetch())
    window.history.replaceState(null, '', TRADA_ACCOUNT_CENTER_PATH)

    render(<App />)

    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(screen.getByLabelText('FormDesk 已开通')).toBeInTheDocument()
    expect(screen.getByLabelText('Stoka 已开通')).toBeInTheDocument()
    expect(screen.getByLabelText('Seal 已开通')).toBeInTheDocument()
    expect(screen.getByLabelText('Expenses 已开通')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '管理所有账号' }))

    expect(await screen.findByRole('heading', { name: '用户与权限' })).toBeInTheDocument()
    expect((await screen.findAllByText('运营设计账号')).length).toBeGreaterThan(0)
    expect(screen.getByRole('columnheader', { name: '操作' })).toBeInTheDocument()
    await userEvent.click(within(screen.getByRole('row', { name: /设计模式计划员/ })).getByRole('button', { name: /配置角色与权限/ }))
    const detail = await screen.findByRole('dialog', { name: /设计模式计划员/ })
    await userEvent.click(within(detail).getByRole('tab', { name: 'App 开通' }))
    expect(within(detail).getByRole('checkbox', { name: 'Expenses' })).not.toBeChecked()
  })

  it('returns the Expenses grant when the design-mode App switch is saved', async () => {
    const designFetch = createPlatformDesignModeFetch()
    const response = await designFetch(
      '/api/passauth/accounts/DESIGN-PASSAUTH-PLANNER/module-grants/expenses',
      { method: 'PUT', body: JSON.stringify({ enabled: true }) },
    )

    expect(await response.json()).toEqual({
      grant: {
        accountId: 'DESIGN-PASSAUTH-PLANNER',
        moduleKey: 'expenses',
        enabled: true,
        roleLabel: 'Expenses 用户',
      },
    })
  })

  it('returns submitted account identity and unique row keys for design-mode account creation', async () => {
    const designFetch = createPlatformDesignModeFetch()
    const firstResponse = await designFetch('/api/passauth/accounts', {
      method: 'POST',
      body: JSON.stringify({
        username: 'design.created.one',
        displayName: '创建账号一',
        accountType: 'standard',
      }),
    })
    const secondResponse = await designFetch('/api/passauth/accounts', {
      method: 'POST',
      body: JSON.stringify({
        username: 'design.created.two',
        displayName: '创建账号二',
        accountType: 'platform_admin',
      }),
    })
    const first = await firstResponse.json()
    const second = await secondResponse.json()

    expect(first).toMatchObject({
      account: {
        username: 'design.created.one',
        displayName: '创建账号一',
        isPlatformAdmin: false,
        mustChangePassword: true,
      },
      credential: {
        username: 'design.created.one',
        password: 'design-mode-created-password',
      },
    })
    expect(second).toMatchObject({
      account: {
        username: 'design.created.two',
        displayName: '创建账号二',
        isPlatformAdmin: true,
        mustChangePassword: true,
      },
    })
    expect(first.account.id).not.toBe(second.account.id)
  })

  it('keeps planner Expenses entry status aligned with its disabled grant', async () => {
    const response = await createPlatformDesignModeFetch()(
      '/api/passauth/accounts/DESIGN-PASSAUTH-PLANNER/module-access-status',
    )

    expect((await response.json()).expenses).toEqual({
      moduleKey: 'expenses',
      grantEnabled: false,
      profileLinked: true,
      localStatus: 'active',
      canOpen: false,
      blockingReason: 'Expenses 共享访问开关未打开',
    })
  })

  it('updates only a revoked grant display remark and supports an isolated readback', async () => {
    const designFetch = createPlatformDesignModeFetch()
    const path = '/api/passauth/accounts/DESIGN-PASSAUTH-PLANNER/module-grants/expenses/role-label'

    const response = await designFetch(path, {
      method: 'PUT',
      body: JSON.stringify({ roleLabel: '待开通报销权限' }),
    })
    expect(await response.json()).toEqual({
      grant: {
        accountId: 'DESIGN-PASSAUTH-PLANNER',
        moduleKey: 'expenses',
        enabled: false,
        roleLabel: '待开通报销权限',
      },
    })

    const readback = await designFetch(path)
    expect(await readback.json()).toEqual({
      grant: {
        accountId: 'DESIGN-PASSAUTH-PLANNER',
        moduleKey: 'expenses',
        enabled: false,
        roleLabel: '待开通报销权限',
      },
    })
    const status = await designFetch('/api/passauth/accounts/DESIGN-PASSAUTH-PLANNER/module-access-status')
    expect((await status.json()).expenses).toMatchObject({ grantEnabled: false, canOpen: false })

    const invalid = await designFetch(path, {
      method: 'PUT',
      body: JSON.stringify({ roleLabel: '不应保存', enabled: true }),
    })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toEqual({ message: '模块角色显示备注请求只能包含 roleLabel' })
  })

  it('returns account-specific business role snapshots and a Seal status response', async () => {
    const designFetch = createPlatformDesignModeFetch()
    const accountPath = '/api/passauth/accounts/DESIGN-PASSAUTH-PLANNER'
    const permissionsResponse = await designFetch(`${accountPath}/business-permissions`)
    const permissions = await permissionsResponse.json()

    expect(permissions.formdesk.data.profile).toMatchObject({ authUserId: 'DESIGN-PASSAUTH-PLANNER', role: 'user' })
    expect(permissions.stoka.data.profile).toMatchObject({ authUserId: 'DESIGN-PASSAUTH-PLANNER', role: 'planner' })
    expect(permissions.seal.data.profile).toMatchObject({ authUserId: 'DESIGN-PASSAUTH-PLANNER', role: 'operator', status: 'active' })
    expect(permissions.richer.data.profile).toMatchObject({ authUserId: 'DESIGN-PASSAUTH-PLANNER', role: 'sales' })

    const sealStatus = await designFetch(`${accountPath}/business-permissions/seal/status`, {
      method: 'PUT',
      body: JSON.stringify({ status: 'inactive', confirmation: 'design.planner' }),
    })
    expect(await sealStatus.json()).toEqual({
      profile: expect.objectContaining({ authUserId: 'DESIGN-PASSAUTH-PLANNER', role: 'operator', status: 'inactive' }),
    })

    const accessStatus = await designFetch(`${accountPath}/module-access-status`)
    expect((await accessStatus.json()).seal).toEqual({
      moduleKey: 'seal',
      grantEnabled: false,
      profileLinked: true,
      localStatus: 'inactive',
      canOpen: false,
      blockingReason: 'Seal 共享访问开关未打开',
    })
  })

  it('keeps mutable fixture state isolated between factory instances', async () => {
    const firstFixture = createPlatformDesignModeFetch()
    await firstFixture('/api/passauth/accounts/DESIGN-PASSAUTH-PLANNER/business-permissions/seal/status', {
      method: 'PUT',
      body: JSON.stringify({ status: 'inactive', confirmation: 'design.planner' }),
    })

    const secondFixture = createPlatformDesignModeFetch()
    const response = await secondFixture('/api/passauth/accounts/DESIGN-PASSAUTH-PLANNER/business-permissions/seal/status')
    expect((await response.json()).profile).toMatchObject({ status: 'active' })
  })
})
