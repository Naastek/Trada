// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { render, screen } from '@testing-library/react'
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

    expect(await screen.findByRole('heading', { name: '权限管理' })).toBeInTheDocument()
    expect((await screen.findAllByText('运营设计账号')).length).toBeGreaterThan(0)
    expect(screen.getByRole('columnheader', { name: 'Expenses' })).toBeInTheDocument()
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
})
