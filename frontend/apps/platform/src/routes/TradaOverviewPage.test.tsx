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

  it('renders standalone overview page for regular users without PassAuth admin sidebar and supports drilling into flow/tree diagrams', async () => {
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

    expect(await screen.findByRole('heading', { name: '应用入口' })).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: 'PassAuth 侧边栏' })).not.toBeInTheDocument()

    const launcher = screen.getByRole('region', { name: '快捷进入应用' })
    expect(within(launcher).getByRole('link', { name: /制单\s*FormDesk/i })).toHaveAttribute('href', '/trada/formdesk/')
    expect(within(launcher).getByText('Richer · 未开通')).toBeInTheDocument()

    await user.click(within(launcher).getByRole('button', { name: '查看 制单 图解' }))
    expect(window.location.search).toContain('view=overview')
    expect(window.location.search).toContain('app=formdesk')
    expect(screen.getByRole('list', { name: '制单 流程图' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '打开应用' })).toHaveAttribute('href', '/trada/formdesk/')

    await user.click(screen.getByRole('tab', { name: '资料中心' }))
    expect(window.location.search).toContain('app=folio')
    expect(screen.getByLabelText('资料中心 树状图')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '账号中心' }))
    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(window.location.search).toContain('view=account')
    expect(window.location.search).not.toContain('app=')
  })

  it('restores the selected app diagram when reloading ?view=overview&app=richer', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=overview&app=richer')
    mockFetchForAdmin()

    render(<App />)

    expect(await screen.findByRole('list', { name: '管理会计 流程图' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '管理会计' })).toHaveAttribute('aria-selected', 'true')
  })
})
