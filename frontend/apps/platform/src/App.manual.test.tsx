// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { render } from './App.testHelpers'
import { createPassAuthFixture } from './App.testFixture'

const { mockFetchForAdmin, operatorAccount, jsonResponse } = createPassAuthFixture()

function mockFetchForStandardUser() {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/auth/me')) {
      return jsonResponse({ account: operatorAccount })
    }
    if (url.includes('/api/auth/preferences/theme')) {
      return jsonResponse({ theme: 'turquoise', revision: 0 })
    }
    if (url.includes('/api/auth/devices')) {
      return jsonResponse({ devices: [] })
    }
    if (url.includes('/api/feishu/personal')) {
      return jsonResponse({ bound: false })
    }
    return jsonResponse({})
  }))
}

describe('PassAuth 操作指南与双态权限', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.localStorage?.clear?.()
    window.history.replaceState(null, '', '/trada/passauth/')
  })

  afterEach(() => {
    window.localStorage?.clear?.()
    vi.restoreAllMocks()
  })

  it('allows standard non-admin users to open /trada/passauth/?view=manual with readonly admin nodes', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/trada/passauth/?view=manual&manualTab=flow')
    mockFetchForStandardUser()

    render(<App />)

    const nav = await screen.findByRole('navigation', { name: 'PassAuth 导航' })
    const navButtons = within(nav).getAllByRole('button')
    const manualNavBtn = navButtons.at(-1)!
    expect(manualNavBtn).toHaveAccessibleName('操作指南')
    expect(manualNavBtn).toHaveClass('nav-item--active')
    expect(manualNavBtn.closest('.sidebar-nav-group')).toBeNull()

    // Non-admin user stays on manual view (never kicked back to account)
    await waitFor(() => {
      expect(document.querySelector('[data-manual-layout="focus-accordion"]')).toBeInTheDocument()
    })
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(window.location.search).toBe('?view=manual&manualTab=flow')

    // Stage 01 (个人自助轨): personal track nodes are interactive, 3 keys render cleanly without leaking admin directory anatomy
    expect(document.querySelector('[data-flow-node-id="personal-account"]')).toHaveAttribute('data-flow-node-kind', 'interactive')
    expect(document.querySelector('[data-flow-node-id="personal-feishu"]')).toHaveAttribute('data-flow-node-kind', 'interactive')
    expect(screen.getByText('全站三把权限钥匙生效机制')).toBeInTheDocument()
    expect(document.querySelector('[data-anatomy-preset]')).toBeNull()

    // Admin governance stage 02 (建号与开闸 / 成员目录) owns the table-drawer anatomy; stages 02..05 are readonly for standard users
    await user.click(document.querySelector('[data-manual-stage="1"] .trada-manual-rail') as HTMLElement)
    expect(document.querySelector('[data-anatomy-preset="table-drawer"]')).toBeInTheDocument()
    expect(document.querySelector('[data-flow-node-id="admin-members"]')).toHaveAttribute('data-flow-node-kind', 'readonly')
    await user.click(document.querySelector('[data-manual-stage="2"] .trada-manual-rail') as HTMLElement)
    expect(document.querySelector('[data-flow-node-id="admin-roles"]')).toHaveAttribute('data-flow-node-kind', 'readonly')
    await user.click(document.querySelector('[data-manual-stage="3"] .trada-manual-rail') as HTMLElement)
    expect(document.querySelector('[data-flow-node-id="admin-org"]')).toHaveAttribute('data-flow-node-kind', 'readonly')
    await user.click(document.querySelector('[data-manual-stage="4"] .trada-manual-rail') as HTMLElement)
    expect(document.querySelector('[data-flow-node-id="admin-audit"]')).toHaveAttribute('data-flow-node-kind', 'readonly')
    expect(document.querySelector('[data-flow-node-id="admin-feishu"]')).toHaveAttribute('data-flow-node-kind', 'readonly')

    // Switch back to Stage 01 and click personal-account interactive node -> navigates to account & strips manualTab
    await user.click(document.querySelector('[data-manual-stage="0"] .trada-manual-rail') as HTMLElement)
    const accountNode = document.querySelector<HTMLButtonElement>('[data-flow-node-id="personal-account"]')!
    await user.click(accountNode)

    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toBe('?view=account'))
  })

  it('enables interactive admin governance nodes for platform admins and navigates to members', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/trada/passauth/?view=manual')
    mockFetchForAdmin()

    render(<App />)

    await waitFor(() => {
      expect(document.querySelector('[data-manual-layout="focus-accordion"]')).toBeInTheDocument()
    })
    expect(screen.getByText('账号安全、飞书边界与只读模拟红线')).toBeInTheDocument()
    expect(screen.queryByText(/Calculator/i)).not.toBeInTheDocument()

    await user.click(document.querySelector('[data-manual-stage="2"] .trada-manual-rail') as HTMLElement)
    expect(document.querySelector('[data-flow-node-id="admin-roles"]')).toHaveAttribute('data-flow-node-kind', 'interactive')
    await user.click(document.querySelector('[data-manual-stage="3"] .trada-manual-rail') as HTMLElement)
    expect(document.querySelector('[data-flow-node-id="admin-org"]')).toHaveAttribute('data-flow-node-kind', 'interactive')
    await user.click(document.querySelector('[data-manual-stage="4"] .trada-manual-rail') as HTMLElement)
    expect(document.querySelector('[data-flow-node-id="admin-audit"]')).toHaveAttribute('data-flow-node-kind', 'interactive')
    expect(document.querySelector('[data-flow-node-id="admin-feishu"]')).toHaveAttribute('data-flow-node-kind', 'interactive')

    await user.click(document.querySelector('[data-manual-stage="1"] .trada-manual-rail') as HTMLElement)
    const membersNode = document.querySelector<HTMLButtonElement>('[data-flow-node-id="admin-members"]')!
    expect(membersNode).toHaveAttribute('data-flow-node-kind', 'interactive')
    await user.click(membersNode)

    expect(await screen.findByRole('table', { name: /^成员目录$/i })).toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toBe('?view=users'))
  })

  it('keeps /trada/ overview portal and /trada/?view=workflow untouched by PassAuth manual nav', async () => {
    window.history.replaceState(null, '', '/trada/')
    mockFetchForStandardUser()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /所有应用/i })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'PassAuth 导航' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '核心流程' })).not.toBeInTheDocument()
  })
})
