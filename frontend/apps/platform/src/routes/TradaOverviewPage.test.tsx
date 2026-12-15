import '@testing-library/jest-dom/vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { createPassAuthFixture } from '../App.testFixture'
import { render } from '../App.testHelpers'
import {
  TradaOverviewPage,
  extractAppEntryAssetHints,
  prefetchTradaAppAssets,
  resetTradaAppAssetPrefetchForTest,
} from './TradaOverviewPage'

const { adminAccount, mockFetchForAdmin } = createPassAuthFixture()

describe('TradaOverviewPage integration in PassAuth', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/trada/')
    resetTradaAppAssetPrefetchForTest()
    document.head.querySelectorAll('link[data-trada-app-prefetch]').forEach((node) => node.remove())
  })

  afterEach(() => {
    window.localStorage?.clear?.()
    vi.unstubAllGlobals()
    resetTradaAppAssetPrefetchForTest()
    document.head.querySelectorAll('link[data-trada-app-prefetch]').forEach((node) => node.remove())
  })

  it('renders clean app launcher with Flow card in 基础服务 and opens AppShell-wrapped Flow page', async () => {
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

    // Old bottom WorkflowCanvas and legacy copy must be gone
    expect(screen.queryByText('跨软件业务流程')).not.toBeInTheDocument()
    expect(screen.queryByText('业财规则沙盘')).not.toBeInTheDocument()
    expect(screen.queryByText('工作流与数据流')).not.toBeInTheDocument()
    expect(screen.queryByText('全景与协作')).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '资料建档与合同录入' })).not.toBeInTheDocument()

    const launcher = screen.getByRole('region', { name: '所有应用入口' })
    const formdeskLink = within(launcher).getByRole('link', { name: /FormDesk\s*制单/i })
    expect(formdeskLink).toHaveAttribute('href', '/trada/formdesk/')
    expect(formdeskLink).toHaveClass('trada-specular-card')
    expect(within(launcher).getByText('管理会计 · 未开通')).toBeInTheDocument()

    // Flow card sits inside 基础服务 with identical Flow / 工作流 styling and is visible to all users
    const foundationSection = within(launcher).getByRole('region', { name: '基础服务' })
    const workflowCard = within(foundationSection).getByRole('link', { name: /Flow\s*工作流/i })
    expect(workflowCard).toHaveAttribute('href', '/trada/?view=workflow')

    // Clicking card opens Flow page with family AppShell brand & active switcher entry, then returns cleanly
    await user.click(workflowCard)
    expect(window.location.pathname).toBe('/trada/')
    expect(window.location.search).toBe('?view=workflow')
    expect(await screen.findByTestId('workflow-dataflow-page')).toBeInTheDocument()
    expect(document.title).toBe('Flow｜工作流')

    const flowSidebar = screen.getByRole('complementary', { name: 'Flow 侧边栏' })
    expect(within(flowSidebar).getByText('Flow')).toBeInTheDocument()
    // Sidebar renders 2 groups (全景总览 + 专项工作流) with 6 workflows
    const flowNav = within(flowSidebar).getByRole('navigation', { name: 'Flow 导航' })
    expect(within(flowNav).getByRole('region', { name: '全景总览' })).toBeInTheDocument()
    expect(within(flowNav).getByRole('region', { name: '专项工作流' })).toBeInTheDocument()
    expect(within(flowNav).getByRole('button', { name: '全局业务总流程' })).toHaveAttribute('aria-current', 'page')
    expect(within(flowNav).getByRole('button', { name: '库存计划与补采测算' })).toBeInTheDocument()
    expect(within(flowNav).getByRole('button', { name: '签约归组与配货拆单' })).toBeInTheDocument()
    expect(within(flowNav).getByRole('button', { name: '排车发运、签收与货损' })).toBeInTheDocument()
    expect(within(flowNav).getByRole('button', { name: '运杂费登记与跨单分摊' })).toBeInTheDocument()
    expect(within(flowNav).getByRole('button', { name: '交票核销、锁单与毛利' })).toBeInTheDocument()

    // First load opens directly in stage 01 accordion focus (unfolding G2 primary & G1 support in trackRow order), and switching to cost_alloc immediately focuses stage 01 (E1)
    await waitFor(() => {
      const stage1Inspectors = screen.getAllByTestId('workflow-node-inspector')
      expect(stage1Inspectors.map((el) => el.dataset.nodeId)).toEqual(['G2', 'G1'])
      expect(stage1Inspectors[0]).toHaveAttribute('data-primary-focus', 'true')
    })
    await user.click(document.querySelector<HTMLElement>('[data-node-id="G7"]')!)
    await waitFor(() => {
      const g7 = document.querySelector<HTMLElement>('[data-testid="workflow-node-inspector"][data-node-id="G7"]')
      expect(g7).toBeInTheDocument()
      expect(g7).toHaveAttribute('data-primary-focus', 'true')
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(within(flowNav).getByRole('button', { name: '运杂费登记与跨单分摊' }))
    expect(window.location.search).toBe('?view=workflow&flow=cost_alloc')
    expect(await screen.findByRole('heading', { name: '运杂费登记与跨单分摊' })).toBeInTheDocument()
    await waitFor(() => {
      const e1 = document.querySelector<HTMLElement>('[data-testid="workflow-node-inspector"][data-node-id="E1"]')
      expect(e1).toBeInTheDocument()
      expect(e1).toHaveAttribute('data-primary-focus', 'true')
    })

    await user.click(within(flowSidebar).getByRole('button', { name: '所有应用' }))
    const switchMenu = await screen.findByRole('menu', { name: '所有应用' })
    const overviewMenuItem = within(switchMenu).getByRole('menuitem', { name: '应用选择' })
    const flowMenuItem = within(switchMenu).getByRole('menuitem', { name: 'Flow 工作流' })
    expect(overviewMenuItem).not.toHaveAttribute('aria-current')
    expect(flowMenuItem).toHaveAttribute('aria-current', 'page')
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: '返回所有应用' }))
    expect(await screen.findByRole('heading', { name: '所有应用' })).toBeInTheDocument()
    expect(window.location.search).toBe('')
    expect(document.title).toBe('Trada｜所有应用')

    // Navigate to account center and verify browser back returns to /trada/
    await user.click(screen.getByRole('button', { name: '账号' }))
    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/trada/passauth/')
    expect(window.location.search).toContain('view=account')
    expect(document.title).toBe('PassAuth｜账号')

    window.history.back()
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByRole('heading', { name: '所有应用' })).toBeInTheDocument()
    expect(document.title).toBe('Trada｜所有应用')
  })

  it('smoothly opens Flow for legacy ?mode=sandbox&topic=3 and preserves ?view=workflow&flow=<id> on direct load', async () => {
    window.history.replaceState(null, '', '/trada/?mode=sandbox&topic=3')
    mockFetchForAdmin()

    const { unmount } = render(<App />)

    expect(await screen.findByTestId('workflow-dataflow-page')).toBeInTheDocument()
    await waitFor(() => {
      const g7Inspector = document.querySelector<HTMLElement>('[data-testid="workflow-node-inspector"][data-node-id="G7"]')
      expect(g7Inspector).toBeInTheDocument()
      expect(g7Inspector).toHaveAttribute('data-primary-focus', 'true')
      expect(g7Inspector).toHaveAccessibleName('业务费用登记 原位展开面板')
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/trada/')
    expect(window.location.search).toBe('?view=workflow&node=G7')
    expect(document.title).toBe('Flow｜工作流')
    unmount()

    // Direct entry with ?view=workflow&flow=cost_alloc&node=E2 must NOT strip flow param
    window.history.replaceState(null, '', '/trada/?view=workflow&flow=cost_alloc&node=E2')
    mockFetchForAdmin()
    render(<App />)
    expect(await screen.findByRole('heading', { name: '运杂费登记与跨单分摊' })).toBeInTheDocument()
    await waitFor(() => {
      const e2Inspector = document.querySelector<HTMLElement>('[data-testid="workflow-node-inspector"][data-node-id="E2"]')
      expect(e2Inspector).toBeInTheDocument()
      expect(e2Inspector).toHaveAttribute('data-primary-focus', 'true')
      expect(e2Inspector).toHaveAccessibleName('业务费用登记 原位展开面板')
    })
    expect(window.location.search).toBe('?view=workflow&flow=cost_alloc&node=E2')
  })

  it('extracts only same-origin /trada/<app>/assets/ scripts and stylesheets and prefetches authorized apps on hover/focus with deduplication', async () => {
    const hints = extractAppEntryAssetHints(
      `<!doctype html><html><head>
        <script type="module" crossorigin src="/trada/richer/assets/index-AAA11111.js"></script>
        <link rel="modulepreload" crossorigin href="/trada/richer/assets/vendor-BBB22222.js" />
        <link rel="stylesheet" crossorigin href="/trada/richer/assets/index-CCC33333.css" />
        <script type="module" src="https://evil.example/trada/richer/assets/bad.js"></script>
        <link rel="stylesheet" href="/trada/other/assets/wrong.css" />
      </head></html>`,
      new URL('https://trada.example/trada/richer/'),
    )
    expect(hints).toEqual([
      { href: 'https://trada.example/trada/richer/assets/index-AAA11111.js', as: 'script', crossOrigin: true },
      { href: 'https://trada.example/trada/richer/assets/vendor-BBB22222.js', as: 'script', crossOrigin: true },
      { href: 'https://trada.example/trada/richer/assets/index-CCC33333.css', as: 'style', crossOrigin: true },
    ])

    const fetchedUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      fetchedUrls.push(url)
      if (url.includes('/trada/formdesk/')) {
        return new Response(
          `<!doctype html><html><head>
            <script type="module" crossorigin src="/trada/formdesk/assets/index-DDD44444.js"></script>
            <link rel="stylesheet" crossorigin href="/trada/formdesk/assets/index-EEE55555.css" />
          </head></html>`,
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
        )
      }
      if (url.includes('/trada/folio/')) {
        return new Response(
          `<!doctype html><html><head>
            <script type="module" crossorigin src="/trada/folio/assets/index-FFF66666.js"></script>
          </head></html>`,
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
        )
      }
      return new Response('', { status: 404 })
    }))

    const limitedAccount = {
      ...adminAccount,
      id: 'user-limited',
      username: 'limited-user',
      displayName: '受限成员',
      status: 'active' as const,
      mustChangePassword: false,
      isPlatformAdmin: false,
      grants: [
        { accountId: 'user-limited', moduleKey: 'formdesk' as const, enabled: true },
        { accountId: 'user-limited', moduleKey: 'folio' as const, enabled: true },
      ],
    }

    render(
      <TradaOverviewPage
        account={limitedAccount}
        loggingOut={false}
        onLogout={() => {}}
        onOpenAccountCenter={() => {}}
      />,
    )

    const formdeskCard = screen.getByRole('link', { name: /FormDesk\s*制单/i })
    fireEvent.focus(formdeskCard)
    fireEvent.pointerDown(formdeskCard)

    await waitFor(() => {
      const links = [...document.head.querySelectorAll('link[rel="prefetch"]')].map((el) => ({
        href: new URL(el.getAttribute('href') ?? '', window.location.origin).pathname,
        as: el.getAttribute('as'),
      }))
      expect(links).toContainEqual({ href: '/trada/formdesk/assets/index-DDD44444.js', as: 'script' })
      expect(links).toContainEqual({ href: '/trada/formdesk/assets/index-EEE55555.css', as: 'style' })
    })

    expect(fetchedUrls.filter((u) => u.includes('/trada/formdesk/'))).toHaveLength(1)
    expect(fetchedUrls.some((u) => u.includes('/trada/richer/'))).toBe(false)
  })

  it('skips asset prefetching on saveData or 2g connections', () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const originalConnection = (navigator as Navigator & { connection?: unknown }).connection
    Object.defineProperty(navigator, 'connection', {
      value: { saveData: false, effectiveType: '2g' },
      configurable: true,
    })
    try {
      prefetchTradaAppAssets('/trada/richer/')
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(navigator, 'connection', {
        value: originalConnection,
        configurable: true,
      })
    }
  })
})
