import '@testing-library/jest-dom/vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { createPassAuthFixture } from '../App.testFixture'
import { render } from '../App.testHelpers'

const { adminAccount, mockFetchForAdmin } = createPassAuthFixture()

describe('TradaOverviewPage integration in PassAuth', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/trada/passauth/?view=overview')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders standalone 所有应用 page with clean app cards and cross-app business flowcharts without redundant controls', async () => {
    const normalAccount = {
      ...adminAccount,
      id: 'user-normal',
      username: 'normal-user',
      displayName: '普通成员',
      isPlatformAdmin: false,
      grants: [
        { accountId: 'user-normal', moduleKey: 'formdesk', enabled: true },
        { accountId: 'user-normal', moduleKey: 'folio', enabled: true },
      ],
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/auth/me') || url.endsWith('/auth/me')) {
        return new Response(JSON.stringify({ account: normalAccount, trusted: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('/theme')) {
        return new Response(JSON.stringify({ theme: 'turquoise', revision: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('/readonly-preview')) {
        return new Response(JSON.stringify({ context: null, invalid: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ ok: true, connected: false, users: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }))
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: '所有应用' })).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: 'PassAuth 侧边栏' })).not.toBeInTheDocument()

    // Ensure zero redundant/jargon elements exist on the page.
    for (const forbidden of ['流程图', '树状图', '返回全景', '打开应用', '数据边界', '上游依赖', '下游协作']) {
      expect(screen.queryByText(forbidden)).not.toBeInTheDocument()
    }

    const launcher = screen.getByRole('region', { name: '所有应用入口' })
    expect(within(launcher).getByRole('link', { name: /制单\s*FormDesk/i })).toHaveAttribute('href', '/trada/formdesk/')
    expect(within(launcher).getByText('Richer · 未开通')).toBeInTheDocument()

    // Default workflow chain is displayed.
    expect(screen.getByRole('tab', { name: '资料建档与合同录入' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('region', { name: '资料建档与合同录入 跨软件流程' })).toBeInTheDocument()

    // Switch to another workflow chain.
    await user.click(screen.getByRole('tab', { name: '发运费用与利润核销' }))
    expect(window.location.search).toContain('view=overview')
    expect(window.location.search).toContain('flow=ship-profit-settle')
    expect(screen.getByRole('region', { name: '发运费用与利润核销 跨软件流程' })).toBeInTheDocument()

    // Navigate to account center.
    await user.click(screen.getByRole('button', { name: '账号中心' }))
    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(window.location.search).toContain('view=account')
    expect(window.location.search).not.toContain('flow=')
  })

  it('restores the selected workflow chain when reloading ?view=overview&flow=plan-order-seal', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=overview&flow=plan-order-seal')
    mockFetchForAdmin()

    render(<App />)

    expect(await screen.findByRole('region', { name: '计划测算与订单制单盖章 跨软件流程' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '计划测算与订单制单盖章' })).toHaveAttribute('aria-selected', 'true')
  })
})
