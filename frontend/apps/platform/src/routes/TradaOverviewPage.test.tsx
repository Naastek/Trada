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
    vi.unstubAllGlobals()
    resetTradaAppAssetPrefetchForTest()
    document.head.querySelectorAll('link[data-trada-app-prefetch]').forEach((node) => node.remove())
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
    const formdeskLink = within(launcher).getByRole('link', { name: /FormDesk\s*制单/i })
    expect(formdeskLink).toHaveAttribute('href', '/trada/formdesk/')
    expect(formdeskLink).toHaveClass('trada-specular-card')
    expect(within(launcher).getByText('管理会计 · 未开通')).toBeInTheDocument()

    // Default view renders the clean cross-app WorkflowCanvas (not an embedded sandbox).
    expect(screen.queryByTestId('trade-lineage-sandbox')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '资料建档与合同录入' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('region', { name: '资料建档与合同录入 跨软件流程' })).toBeInTheDocument()

    // Switch to another workflow chain and verify URL sync.
    await user.click(screen.getByRole('tab', { name: '发运费用与利润核销' }))
    expect(window.location.pathname).toBe('/trada/')
    expect(window.location.search).not.toContain('view=overview')
    expect(window.location.search).toContain('flow=ship-profit-settle')
    expect(document.title).toBe('Trada｜所有应用')
    expect(screen.getByRole('region', { name: '发运费用与利润核销 跨软件流程' })).toBeInTheDocument()

    // Enter fullscreen 业财规则沙盘 from clean overview button, switch topic with pushState, and return cleanly.
    await user.click(screen.getByRole('button', { name: '业财规则沙盘' }))
    expect(window.location.search).toContain('mode=sandbox')
    expect(await screen.findByRole('button', { name: '返回所有应用' })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: '② 履约与签收' }))
    expect(window.location.search).toContain('topic=2')
    await user.click(screen.getByRole('button', { name: '返回所有应用' }))
    expect(await screen.findByRole('heading', { name: '所有应用' })).toBeInTheDocument()
    expect(screen.queryByTestId('trade-lineage-sandbox')).not.toBeInTheDocument()

    // Navigate to account center and verify title & browser back history.
    await user.click(screen.getByRole('button', { name: '账号' }))
    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/trada/passauth/')
    expect(window.location.search).toContain('view=account')
    expect(window.location.search).not.toContain('flow=')
    expect(document.title).toBe('PassAuth｜账号')

    // Browser back returns to /trada/ overview with Trada title.
    window.history.back()
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByRole('heading', { name: '所有应用' })).toBeInTheDocument()
    expect(document.title).toBe('Trada｜所有应用')
  })

  it('canonicalizes legacy /trada/passauth/?view=overview&flow=plan-order-seal to /trada/?flow=plan-order-seal', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=overview&flow=plan-order-seal')
    mockFetchForAdmin()

    render(<App />)

    expect(await screen.findByRole('region', { name: '计划测算与订单制单盖章 跨软件流程' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '计划测算与订单制单盖章' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.pathname).toBe('/trada/')
    expect(window.location.search).toBe('?flow=plan-order-seal')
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
        selectedFlow="master-contract"
        onLogout={() => {}}
        onOpenAccountCenter={() => {}}
        onSelectFlow={() => {}}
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

    // Repeated focus/pointerdown on formdesk only fetched its HTML once.
    expect(fetchedUrls.filter((u) => u.includes('/trada/formdesk/'))).toHaveLength(1)
    // Unauthorized richer must never be prefetched.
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
