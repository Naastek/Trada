import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { canAccessFormDeskView } from './workspaceModel'
import { type BootstrapPayload } from '../shared/types'
import { selectChoice } from './testChoice'
import { PreviewChromeContext } from '../../../../trada/design-system/src/previewContext'
import { render, createBootstrap, installAppTestMocks, appStyles, appSource, workspaceSources, workspaceSource, documentPreviewSource, sharedShellStyles, sharedComponentStyles, sharedInputStyles, sharedFloatingStyles } from '../tests/fixtures/appTestFixtures'

describe('App', () => {
  let bootstrap: BootstrapPayload

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    bootstrap = createBootstrap()
    installAppTestMocks(bootstrap)
  })

  it('opens personal preferences from sidebar and mobile navigation without duplicate workspace entries', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    const nav = screen.getByRole('navigation', { name: '主导航' })
    await userEvent.click(within(nav).getByRole('button', { name: '个人偏好' }))
    expect(await screen.findByRole('heading', { name: '个人偏好' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '个人偏好' })).toHaveAttribute('aria-current', 'page')
    expect(window.location.hash).toBe('#preferences')
    expect(screen.getByRole('button', { name: '保存我的默认' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '账号' }))
    expect(screen.getAllByRole('button', { name: '个人偏好' })).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const mobile = screen.getByRole('navigation', { name: '手机导航' })
    await userEvent.click(within(mobile).getByRole('button', { name: '个人偏好' }))
    expect(await screen.findByRole('heading', { name: '个人偏好' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
  })

  it('does not duplicate the shared read-only simulation entry in the workspace', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    expect(screen.queryByRole('button', { name: '切换用户视角' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('用户界面预览')).not.toBeInTheDocument()
  })

  it('keeps a single local read-only entry for FormDesk administrators without platform simulation', async () => {
    const base = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith('/api/master-data-preferences/users')
      ? new Response(JSON.stringify({ users: [{ id: 'preview-user', name: '示例用户', username: 'preview-user' }] })) : base(input, init))
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(screen.getAllByRole('menuitem', { name: '只读模拟用户' })).toHaveLength(1)
    await userEvent.click(screen.getByRole('menuitem', { name: '只读模拟用户' }))
    expect(await screen.findByRole('dialog', { name: '只读模拟用户' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('combobox', { name: '预览用户' })).toBeEnabled())
  })

  it('uses only the shared simulation action when it is available', async () => {
    const open = vi.fn()
    render(<PreviewChromeContext.Provider value={{ action: null, banner: null, onOpenPreview: open }}><App /></PreviewChromeContext.Provider>)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(screen.getAllByRole('menuitem', { name: '只读模拟用户' })).toHaveLength(1)
    await userEvent.click(screen.getByRole('menuitem', { name: '只读模拟用户' }))
    expect(open).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog', { name: '只读模拟用户' })).not.toBeInTheDocument()
  })

  it('does not grant local simulation to ordinary users', async () => {
    bootstrap.currentUser.role = 'user'
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(screen.queryByRole('menuitem', { name: '只读模拟用户' })).not.toBeInTheDocument()
  })

  it('opens the module named by the URL hash after bootstrap', async () => {
    window.history.replaceState(null, '', '/#customers')

    render(<App />)

    expect(await screen.findByRole('heading', { name: '往来主体' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '制单台' })).not.toBeInTheDocument()
  })

  it('stores the current module in the URL hash when navigating', async () => {
    render(<App />)

    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '产品' }))

    expect(screen.getByRole('heading', { name: '产品' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#products')
  })

  it.each([
    ['customers', '往来主体', 'customer-fresh', '鲜生活冷链有限公司'],
    ['serviceCompanies', '我方主体', 'service-giverny', '吉维尼（上海）实业发展有限公司'],
    ['upstreamCompanies', '上游主体', 'upstream-xingshuangyao', '星双耀食品供应链有限公司'],
    ['products', '产品', 'product-butter', '维艺起酥油'],
    ['contracts', '合同', 'contract-upstream', 'UP-2026-001'],
    ['warehouses', '仓库', 'warehouse-xuzhou', '徐州'],
  ])('applies %s personal display preferences without deleting records', async (resource, nav, id, label) => {
    const base = vi.mocked(fetch).getMockImplementation()!
    const hiddenKeys = { customers: [], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [], [resource]: [`local:${id}`] }
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith('/api/master-data-preferences')
      ? new Response(JSON.stringify({ hiddenKeys })) : base(input, init))
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: resource === 'upstreamCompanies' ? '往来主体' : nav }))
    if (resource === 'upstreamCompanies') await userEvent.click(screen.getByRole('tab', { name: '上游（供应商）' }))
    await waitFor(() => expect(within(screen.getByRole('table')).queryByText(label, { exact: true })).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('checkbox', { name: '显示全部资料' }))
    expect(within(screen.getByRole('table')).getAllByText(label, { exact: true }).length).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('button', { name: '显示偏好' }))
    expect(within(screen.getByRole('dialog')).getByRole('checkbox', { name: resource === 'products' ? '起酥油（维艺起酥油），16kg/箱' : label })).not.toBeChecked()
  })
  it('persists personal visibility and keeps the currently selected customer in draft choices', async () => {
    const base = vi.mocked(fetch).getMockImplementation()!
    const hiddenKeys = { customers: [] as string[], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [] }
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/master-data-preferences/customers')) {
        const body = JSON.parse(String(init?.body))
        hiddenKeys.customers = body.visible ? [] : [body.key]
        return new Response(JSON.stringify({ hiddenKeys }))
      }
      if (url.endsWith('/api/master-data-preferences')) return new Response(JSON.stringify({ hiddenKeys }))
      return base(input, init)
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await waitFor(() => expect(screen.getByRole('combobox', { name: '客户' })).toBeEnabled())
    selectChoice(screen.getByRole('combobox', { name: '客户' }), 'customer-tastient')
    await userEvent.click(screen.getByRole('button', { name: '往来主体' }))
    await userEvent.click(screen.getByRole('button', { name: '放弃并继续' }))
    await userEvent.click(screen.getByRole('button', { name: '显示偏好' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: '塔斯汀餐饮管理有限公司' }))
    await waitFor(() => expect(hiddenKeys.customers).toEqual(['local:customer-tastient']))
    await userEvent.click(screen.getByRole('button', { name: '完成' }))
    await userEvent.click(screen.getByRole('button', { name: '制单台' }))
    await userEvent.click(screen.getByRole('combobox', { name: '客户' }))
    expect(await screen.findByRole('option', { name: '塔斯汀（塔斯汀餐饮管理有限公司）' })).toBeInTheDocument()
  })

  it('keeps draft-only users focused on a single document toolbar without display preference controls', async () => {
    const base = vi.mocked(fetch).getMockImplementation()!
    const limited = { ...bootstrap, currentUser: { ...bootstrap.currentUser, modulePermissions: {
      mode: 'role-defaults-plus-overrides', role: 'user', locked: false, defaultPermissionKeys: [],
      overrides: { allow: [], deny: [] }, effectivePermissionKeys: ['formdesk.page.draft'],
    } } }
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith('/api/bootstrap')
      ? new Response(JSON.stringify(limited)) : base(input, init))
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    expect(screen.getByRole('button', { name: '往来主体' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '个人偏好' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '显示偏好' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '显示全部资料' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '资料变更通知' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: '制单工具' })).getByRole('button', { name: '制单检查' })).toBeInTheDocument()
  })

  it('ignores stale bridge bootstrap handoff and refetches bootstrap', async () => {
    window.sessionStorage.setItem('formdesk:bridge-bootstrap', JSON.stringify(bootstrap))

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/bootstrap'), expect.anything())
    expect(window.sessionStorage.getItem('formdesk:bridge-bootstrap')).toBeNull()
  })

  it('reuses cached bootstrap when the server reports it unchanged', async () => {
    window.sessionStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({ etag: '"bootstrap-cached"', currentUserId: bootstrap.currentUser.id, payload: bootstrap }),
    )
    vi.mocked(fetch).mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('If-None-Match')).toBe('"bootstrap-cached"')
      return new Response(null, { status: 304, headers: { ETag: '"bootstrap-cached"' } })
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    const bootstrapCalls = vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('/api/bootstrap'))
    expect(bootstrapCalls).toHaveLength(1)
  })

  it('replaces cached bootstrap after the server sends a new payload', async () => {
    const nextBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: { ...bootstrap.currentUser, id: 'user-2', username: 'next-user', name: '新用户' },
      documentDefaults: { operatorName: '新用户', operatorPhone: bootstrap.documentDefaults.operatorPhone },
    }
    window.sessionStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({ etag: '"bootstrap-old"', currentUserId: bootstrap.currentUser.id, payload: bootstrap }),
    )
    vi.mocked(fetch).mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('If-None-Match')).toBe('"bootstrap-old"')
      return new Response(JSON.stringify(nextBootstrap), {
        status: 200,
        headers: { ETag: '"bootstrap-new"' },
      })
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(window.sessionStorage.getItem('formdesk:bootstrap-cache')).toBe(
      JSON.stringify({ etag: '"bootstrap-new"', currentUserId: 'user-2', payload: nextBootstrap }),
    )
  })

  it('labels software switch choices by what each platform does', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const switcher = container.querySelector('.sidebar-app-switch')
    expect(switcher).not.toBeNull()
    const switcherScope = within(switcher as HTMLElement)
    await userEvent.click(switcherScope.getByRole('button', { name: '切换软件' }))
    const menu = screen.getByRole('menu', { name: '切换软件' })
    const menuScope = within(menu)

    expect(menuScope.getByText('FormDesk')).toBeInTheDocument()
    expect(menuScope.getByText('制单')).toBeInTheDocument()
    expect(menuScope.getByText('Stoka')).toBeInTheDocument()
    expect(menuScope.getByText('计划')).toBeInTheDocument()
    expect(menuScope.getByText('PassAuth')).toBeInTheDocument()
    expect(menuScope.getByText('账号')).toBeInTheDocument()
    expect(menuScope.queryByText('当前')).not.toBeInTheDocument()
    expect(menuScope.queryByText('进入')).not.toBeInTheDocument()
    expect(menuScope.queryByText('管理')).not.toBeInTheDocument()
  })

  it('uses theme surface tokens for the desktop software switch menu', async () => {
    expect(sharedShellStyles).toContain('.sidebar-app-switch__menu')
    expect(sharedShellStyles).toContain('background: var(--color-surface);')
    expect(sharedShellStyles).toContain('color: var(--color-text);')
    expect(sharedShellStyles).toContain('border: 1px solid var(--color-border-medium);')
    expect(sharedShellStyles).toContain('background: color-mix(in srgb, var(--color-brand) 12%, var(--color-surface));')
    expect(appStyles).not.toContain('.sidebar-app-switch__menu {')
    expect(appStyles).not.toContain('background: color-mix(in srgb, var(--color-sidebar-bg) 92%, black 8%);')
  })

  it('inherits the shared sidebar active indicator instead of hand-coding one locally', () => {
    expect(sharedShellStyles).toContain('.nav-item--active::before,')
    expect(sharedShellStyles).toContain('background: var(--color-sidebar-active-bar);')
    expect(appStyles).not.toContain('.nav-item--active::before')
  })

  it('uses shared motion for dropdowns and the shared modal shell', () => {
    expect(sharedInputStyles).toContain('.choice-select-popover {')
    expect(sharedFloatingStyles).toContain(".trada-floating-layer[data-state='open'] > .trada-floating-surface")
    expect(sharedFloatingStyles).toContain('animation: trada-floating-enter var(--trada-motion-duration-fast)')
    expect(appStyles).not.toMatch(/\.choice-select-popover\s*\{[^}]*animation:/s)
    expect(appStyles).not.toMatch(/\.choice-select-popover\s*\{[^}]*transform(?:-origin)?:/s)
    expect(sharedComponentStyles).toContain('.modal-backdrop')
    expect(sharedComponentStyles).toContain('.modal-panel')
    expect(sharedComponentStyles).toContain('animation: trada-motion-backdrop-enter var(--trada-motion-duration-panel)')
    expect(sharedComponentStyles).toContain('animation: trada-motion-dialog-enter var(--trada-motion-duration-panel)')
    expect(appStyles).not.toContain('.unrecognized-info-backdrop')
  })

  it('opens Folio for shared master data and keeps the change-notice panel on shared tokens', () => {
    const folioActions = readFileSync(resolve(__dirname, 'components/FolioMasterDataActions.tsx'), 'utf8')
    const folioLink = readFileSync(resolve(__dirname, 'components/FolioSourceLink.tsx'), 'utf8')
    const folioSurface = `${folioActions}\n${folioLink}\n${workspaceSource}`
    expect(folioActions).toContain('folioWorkspaceHref')
    expect(folioActions).not.toContain('createFolioRecord')
    expect(folioActions).not.toContain('<Modal')
    expect(folioSurface).not.toContain('选用 Folio')
    expect(folioSurface).not.toContain('在 Folio 新建')
    expect(folioSurface).not.toContain('制单设置')
    expect(folioSurface).not.toMatch(/\/trada\/richer/)
    expect(folioActions).not.toContain('/sync/run')
    expect(folioLink).toContain('在 Folio 查看共同资料')
    expect(folioLink).toContain("search.set('sourceApp', 'formdesk')")
    expect(folioLink).toContain('<FolioMark')
    expect(appStyles).toContain('.trada-deletion-notice {')
    expect(appStyles).toContain('border-radius: var(--radius)')
    expect(appStyles).toContain('padding: var(--panel-gap)')
    expect(appStyles).toContain('.trada-deletion-notice-popover { display: grid; gap: var(--panel-gap); }')
  })

  it('renders generic FormDesk action controls through shared control components', () => {
    expect(appSource).toMatch(/import\s*\{[^}]*\bButton\b[^}]*\}\s*from\s*['"]@trada\/ui\/controls['"]/)
    expect(appSource).toContain('SessionExpiredDialog')
    const dialogSource = readFileSync(resolve(__dirname, 'components/DocumentPreviewDialog.tsx'), 'utf8')
    expect(documentPreviewSource).toContain("import { IconButton } from '@trada/ui/controls'")
    expect(dialogSource).toContain("import { Button } from '@trada/ui/controls'")
    for (const [fileName, source] of [...workspaceSources,
      ['DocumentPreview.tsx', documentPreviewSource], ['DocumentPreviewDialog.tsx', dialogSource],
    ] as const) {
      expect(source.match(/className=["'`](?:primary|secondary|danger|icon)-button/g), fileName).toBeNull()
    }
  })

  it('uses shared state components for compact FormDesk loading and empty displays', () => {
    for (const component of ['EmptyState', 'ErrorState', 'FullscreenState', 'LoadingState']) {
      expect(workspaceSource).toMatch(new RegExp(`import\\s*\\{[^}]*\\b${component}\\b[^}]*\\}\\s*from\\s*['"]@trada/ui/states['"]`))
    }
    expect(appSource).toContain('<LoadingState message="正在准备制单台。" />')
    expect(workspaceSource).toContain('<EmptyState className="muted signing-empty-state" title={null} message="暂无签章图层。" />')
    expect(workspaceSource).toContain('<EmptyState className="muted account-signature-empty" title={null} message="未配置签名图片。" />')
  })

  it('uses FormDesk effective page permissions for navigation visibility', () => {
    const user: BootstrapPayload['currentUser'] = {
      ...bootstrap.currentUser,
      role: 'admin',
      modulePermissions: {
        mode: 'role-defaults-plus-overrides', role: 'admin', locked: false,
        defaultPermissionKeys: [], overrides: { allow: [], deny: [] },
        effectivePermissionKeys: ['formdesk.page.products'],
      },
    }
    expect(canAccessFormDeskView(user, 'products')).toBe(true)
    expect(canAccessFormDeskView(user, 'draft')).toBe(false)
    expect(canAccessFormDeskView(user, 'settings')).toBe(true)
  })

  it('uses effective FormDesk action permissions instead of role-only write gates', async () => {
    const actionLimitedBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        role: 'admin',
        modulePermissions: {
          mode: 'role-defaults-plus-overrides',
          role: 'admin',
          locked: false,
          defaultPermissionKeys: [],
          overrides: { allow: [], deny: [] },
          effectivePermissionKeys: [
            'formdesk.page.draft',
            'formdesk.page.customers',
            'formdesk.page.products',
            'formdesk.page.signingPresets',
            'formdesk.page.settings',
            'formdesk.masterData.customers.read',
            'formdesk.masterData.products.read',
            'formdesk.signingPresets.read',
            'formdesk.settings.view',
          ],
        },
      },
    }
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(actionLimitedBootstrap), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 404 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    expect(screen.getByRole('heading', { name: '产品' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存资料' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑产品/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /删除产品/ })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '往来主体' }))
    expect(screen.queryByRole('checkbox', { name: '李子钊' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '签章' }))
    expect(screen.getByRole('list', { name: '签章素材列表' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑签章素材/ })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('素材类型')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '设置' }))
    expect(screen.queryByRole('button', { name: '导出合同、业务配置与签章' })).not.toBeInTheDocument()
  })

  it('keeps software switching available from the dedicated mobile header button', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const mobileToggle = screen.getByRole('button', { name: '打开导航菜单' })
    expect(mobileToggle).not.toHaveClass('icon-button--light')
    const switchToggle = screen.getByRole('button', { name: '打开软件切换' })
    await userEvent.click(switchToggle)

    const switcher = screen.getByRole('navigation', { name: '切换软件' })
    expect(within(switcher).getByRole('link', { name: 'FormDesk 制单' })).toHaveAttribute('href', '/trada/formdesk/')
    expect(within(switcher).getByRole('link', { name: 'Stoka 计划' })).toHaveAttribute('href', '/trada/stoka/')
    expect(within(switcher).getByRole('link', { name: 'PassAuth 账号' })).toHaveAttribute('href', '/trada/passauth/')
  })

  it('starts the PassAuth-first logout policy from the real mobile menu and disables it while pending', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    const logoutOrder: string[] = []
    let resolvePassAuthLogout!: (response: Response) => void
    const pendingPassAuthLogout = new Promise<Response>((resolve) => {
      resolvePassAuthLogout = resolve
    })

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('passauth')
        return pendingPassAuthLogout
      }
      if (url === '/trada/formdesk/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('formdesk')
        return new Response(null, { status: 204 })
      }
      return baseImplementation(input, init)
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))

    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' })
    const mobileLogout = within(mobileNavigation).getByRole('button', { name: '退出登录' })
    expect(mobileLogout).toBeEnabled()

    fireEvent.click(mobileLogout)
    await waitFor(() => expect(logoutOrder).toEqual(['passauth']))
    expect(mobileLogout).toBeDisabled()
    fireEvent.click(mobileLogout)
    expect(logoutOrder).toEqual(['passauth'])

    resolvePassAuthLogout(new Response(JSON.stringify({ message: 'PassAuth 暂时不可用' }), { status: 503 }))
    expect(await screen.findByRole('alert')).toHaveTextContent('FormDesk 工作区仍保留')
    expect(logoutOrder).toEqual(['passauth'])
    expect(mobileLogout).toBeEnabled()
  })

  it('shows the session expired dialog with a relogin link when a request returns 401', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.queryByRole('dialog', { name: '登录已过期' })).not.toBeInTheDocument()

    vi.mocked(fetch).mockImplementation(async () => (
      new Response(JSON.stringify({ message: '请先登录' }), { status: 401 })
    ))
    await userEvent.click(screen.getByRole('button', { name: '往来主体' }))

    const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
    expect(within(dialog).getByText('登录已过期')).toBeInTheDocument()
    const reloginLink = within(dialog).getByRole('link', { name: '重新登录' })
    expect(reloginLink).toHaveAttribute('href', '/trada/login?next=/trada/formdesk/')
    expect(reloginLink).toHaveFocus()

    await userEvent.tab()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
  })

  it('locks cached FormDesk pages after 1 hour idle and blocks page actions', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      render(<App />)
      expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
      await act(async () => undefined)

      act(() => {
        vi.advanceTimersByTime(60 * 60 * 1000)
      })

      const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
      expect(dialog).toHaveTextContent('登录已失效，请重新登录后继续使用。')

      const requestCountBeforeClick = vi.mocked(fetch).mock.calls.length
      fireEvent.click(screen.getByRole('button', { name: '往来主体' }))

      expect(screen.getByRole('heading', { name: '制单台' })).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: '往来主体' })).not.toBeInTheDocument()
      expect(vi.mocked(fetch).mock.calls).toHaveLength(requestCountBeforeClick)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the module and PassAuth sessions alive only after user activity', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { unmount } = render(<App />)
      await screen.findByRole('heading', { name: '制单台' })
      await act(async () => undefined)

      const moduleKeepAliveCalls = () =>
        vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/api/me')).length
      const passAuthKeepAliveCalls = () =>
        vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === '/trada/passauth/api/auth/me').length

      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(0)
      expect(passAuthKeepAliveCalls()).toBe(0)

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(1)
      expect(passAuthKeepAliveCalls()).toBe(1)
      expect(fetch).toHaveBeenCalledWith(
        '/trada/passauth/api/auth/me',
        expect.objectContaining({ credentials: 'include' }),
      )

      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(1)
      expect(passAuthKeepAliveCalls()).toBe(1)

      unmount()
      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(1)
      expect(passAuthKeepAliveCalls()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops PassAuth keepalive immediately after logout starts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)

        if (url.endsWith('/api/bootstrap')) {
          return new Response(JSON.stringify(bootstrap), { status: 200 })
        }

        if (url.endsWith('/api/me')) {
          return new Response(JSON.stringify({ currentUser: bootstrap.currentUser }), { status: 200 })
        }

        if (url === '/trada/passauth/api/auth/me') {
          return new Response(JSON.stringify({ account: { username: bootstrap.currentUser.username } }), { status: 200 })
        }

        if (
          (url.endsWith('/api/auth/logout') || url === '/trada/passauth/api/auth/logout') &&
          init?.method === 'POST'
        ) {
          return new Promise<Response>(() => undefined)
        }

        return new Response('{}', { status: 200 })
      })

      render(<App />)
      expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
      await act(async () => undefined)

      const moduleKeepAliveCalls = () =>
        vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/api/me')).length
      const passAuthKeepAliveCalls = () =>
        vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === '/trada/passauth/api/auth/me').length

      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(0)
      expect(passAuthKeepAliveCalls()).toBe(0)

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(1)
      expect(passAuthKeepAliveCalls()).toBe(1)

      fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
      })

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000 + 1)
      })
      expect(moduleKeepAliveCalls()).toBe(1)
      expect(passAuthKeepAliveCalls()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('routes to PassAuth on logout', async () => {
    window.sessionStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({ etag: '"bootstrap-cached"', currentUserId: bootstrap.currentUser.id, payload: bootstrap }),
    )

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '使用 PassAuth 登录' })).toHaveAttribute('href', '/trada/login?next=/trada/formdesk/')
    expect(window.sessionStorage.getItem('formdesk:bootstrap-cache')).toBeNull()
    expect(fetch).toHaveBeenCalledWith(
      '/trada/passauth/api/auth/logout',
      expect.objectContaining({ credentials: 'include', method: 'POST' }),
    )
  })

  it('revokes PassAuth before finishing the FormDesk logout', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    const logoutEvents: string[] = []
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutEvents.push('passauth:start')
        await Promise.resolve()
        logoutEvents.push('passauth:complete')
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }

      if (url === '/trada/formdesk/api/auth/logout' && init?.method === 'POST') {
        logoutEvents.push('formdesk')
        return new Response(null, { status: 204 })
      }

      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(logoutEvents).toEqual(['passauth:start', 'passauth:complete', 'formdesk'])
  })

  it('awaits the shared unsaved-draft confirmation before logout', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('提货仓'), '青岛')
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' })
    expect(window.confirm).not.toHaveBeenCalled()
    expect(
      vi.mocked(fetch).mock.calls.some(([input, init]) => (
        String(input).endsWith('/api/auth/logout') && init?.method === 'POST'
      )),
    ).toBe(false)

    await userEvent.click(within(dialog).getByRole('button', { name: '放弃并继续' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
  })

  it('keeps FormDesk visible when PassAuth logout fails and retries only unfinished phases', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    const logoutRequestOrder: string[] = []
    let formDeskLogoutAttempts = 0
    let passAuthLogoutAttempts = 0
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/trada/formdesk/api/auth/logout' && init?.method === 'POST') {
        formDeskLogoutAttempts += 1
        logoutRequestOrder.push('formdesk')
        return new Response(null, { status: 204 })
      }

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        logoutRequestOrder.push('passauth')
        if (passAuthLogoutAttempts === 1) {
          return new Response(JSON.stringify({ message: 'PassAuth 退出服务暂不可用' }), { status: 503 })
        }
      }

      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('PassAuth 退出失败')
    expect(alert).toHaveTextContent('PassAuth 退出服务暂不可用')
    expect(alert).toHaveTextContent('FormDesk 工作区仍保留')
    expect(screen.getByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(formDeskLogoutAttempts).toBe(0)
    expect(logoutRequestOrder).toEqual(['passauth'])

    await userEvent.click(within(alert).getByRole('button', { name: '重试退出' }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(passAuthLogoutAttempts).toBe(2)
    expect(formDeskLogoutAttempts).toBe(1)
    expect(logoutRequestOrder).toEqual(['passauth', 'passauth', 'formdesk'])
  })

  it('reconfirms unsaved draft changes made after a failed logout attempt', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let passAuthLogoutAttempts = 0
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        if (passAuthLogoutAttempts === 1) {
          return new Response(JSON.stringify({ message: 'PassAuth 退出服务暂不可用' }), { status: 503 })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }

      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    const warehouseInput = screen.getByLabelText('提货仓')
    await userEvent.type(warehouseInput, '青岛')
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
    await userEvent.click(within(
      await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' }),
    ).getByRole('button', { name: '放弃并继续' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('PassAuth 退出失败')
    await userEvent.type(warehouseInput, '港')
    await userEvent.click(within(alert).getByRole('button', { name: '重试退出' }))

    const retryDialog = await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' })
    expect(passAuthLogoutAttempts).toBe(1)
    await userEvent.click(within(retryDialog).getByRole('button', { name: '放弃并继续' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(passAuthLogoutAttempts).toBe(2)
  })

  it('retries only FormDesk logout after PassAuth succeeds and the local phase fails', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    const logoutRequestOrder: string[] = []
    let resolveRetriedFormDeskLogout!: (response: Response) => void
    const pendingRetriedFormDeskLogout = new Promise<Response>((resolve) => {
      resolveRetriedFormDeskLogout = resolve
    })
    let formDeskLogoutAttempts = 0
    let passAuthLogoutAttempts = 0
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/trada/formdesk/api/auth/logout' && init?.method === 'POST') {
        formDeskLogoutAttempts += 1
        logoutRequestOrder.push('formdesk')
        return formDeskLogoutAttempts === 1
          ? new Response(JSON.stringify({ message: 'FormDesk 退出服务暂不可用' }), { status: 503 })
          : pendingRetriedFormDeskLogout
      }

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        logoutRequestOrder.push('passauth')
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }

      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('PassAuth 已退出')
    expect(alert).toHaveTextContent('FormDesk 退出失败')
    expect(alert).toHaveTextContent('FormDesk 会话仍可能有效')
    expect(screen.getByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(formDeskLogoutAttempts).toBe(1)
    expect(passAuthLogoutAttempts).toBe(1)
    expect(logoutRequestOrder).toEqual(['passauth', 'formdesk'])

    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const retryLogout = within(alert).getByRole('button', { name: '重试退出' })
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    const desktopLogout = screen.getByRole('menuitem', { name: '退出登录' })
    const mobileLogout = within(screen.getByRole('navigation', { name: '手机导航' })).getByRole('button', { name: '退出登录' })

    fireEvent.click(retryLogout)
    await waitFor(() => expect(formDeskLogoutAttempts).toBe(2))

    expect(retryLogout).toBeDisabled()
    if (screen.getByRole('button', { name: '用户菜单' }).getAttribute('aria-expanded') === 'false') fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(screen.getByRole('menuitem', { name: '退出登录' })).toBeDisabled()
    expect(mobileLogout).toBeDisabled()
    fireEvent.click(retryLogout)
    fireEvent.click(desktopLogout!)
    fireEvent.click(mobileLogout)
    expect(formDeskLogoutAttempts).toBe(2)
    expect(passAuthLogoutAttempts).toBe(1)

    resolveRetriedFormDeskLogout(new Response(null, { status: 204 }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(formDeskLogoutAttempts).toBe(2)
    expect(passAuthLogoutAttempts).toBe(1)
    expect(logoutRequestOrder).toEqual(['passauth', 'formdesk', 'formdesk'])
  })

  it('blocks desktop and mobile logout re-entry while a logout phase is running', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let resolvePassAuthLogout!: (response: Response) => void
    const pendingPassAuthLogout = new Promise<Response>((resolve) => {
      resolvePassAuthLogout = resolve
    })
    let passAuthLogoutAttempts = 0
    let formDeskLogoutAttempts = 0

    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        return pendingPassAuthLogout
      }

      if (url === '/trada/formdesk/api/auth/logout' && init?.method === 'POST') {
        formDeskLogoutAttempts += 1
        return new Response(null, { status: 204 })
      }

      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))

    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    const desktopLogout = screen.getByRole('menuitem', { name: '退出登录' })
    const mobileLogout = within(screen.getByRole('navigation', { name: '手机导航' })).getByRole('button', { name: '退出登录' })
    expect(desktopLogout).not.toBeNull()

    fireEvent.click(desktopLogout!)
    await waitFor(() => expect(passAuthLogoutAttempts).toBe(1))

    if (screen.getByRole('button', { name: '用户菜单' }).getAttribute('aria-expanded') === 'false') fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(screen.getByRole('menuitem', { name: '退出登录' })).toBeDisabled()
    expect(mobileLogout).toBeDisabled()
    fireEvent.click(desktopLogout!)
    fireEvent.click(mobileLogout)
    expect(passAuthLogoutAttempts).toBe(1)
    expect(formDeskLogoutAttempts).toBe(0)

    resolvePassAuthLogout(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(passAuthLogoutAttempts).toBe(1)
    expect(formDeskLogoutAttempts).toBe(1)
  })

  it('shows a floating PassAuth debug notice and exits back to the default account', async () => {
    const permissionDebugBootstrap = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        id: 'user-operator',
        username: 'operator',
        name: '运营账号',
      },
      permissionDebug: {
        actor: {
          accountId: 'auth-user-admin',
          username: 'admin',
          displayName: '管理员',
        },
        target: {
          accountId: 'auth-user-operator',
          username: 'operator',
          displayName: '运营账号',
        },
        moduleKey: 'formdesk' as const,
        expiresAt: '2026-05-22T08:30:00.000Z',
      },
    } as BootstrapPayload
    let bootstrapRequests = 0
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        bootstrapRequests += 1
        return new Response(JSON.stringify(bootstrapRequests === 1 ? permissionDebugBootstrap : bootstrap), {
          status: 200,
        })
      }

      if (url.endsWith('/api/auth/permission-debug') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)

    expect(await screen.findByText(/正在模拟：运营账号/i)).toBeInTheDocument()
    expect(screen.getByText(/默认账号：管理员/i)).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('提货仓'), '青岛')

    await userEvent.click(screen.getByRole('button', { name: /退出模拟并回到默认账号/i }))

    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' })
    expect(window.confirm).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/permission-debug'),
      expect.objectContaining({ method: 'DELETE' }),
    )

    await userEvent.click(within(dialog).getByRole('button', { name: '放弃并继续' }))

    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/auth/permission-debug'), expect.objectContaining({
      method: 'DELETE',
    }))
    await waitFor(() => expect(screen.queryByText(/正在模拟：运营账号/i)).not.toBeInTheDocument())
    expect((await screen.findAllByText(/陈经理/i)).length).toBeGreaterThan(0)
  })

  it('routes unauthenticated users to PassAuth without local login', async () => {
    const urls: string[] = []
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ message: '请先登录' }), { status: 401 })
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)

    window.sessionStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({ etag: '"bootstrap-cached"', currentUserId: bootstrap.currentUser.id, payload: bootstrap }),
    )

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '使用 PassAuth 登录' })).toHaveAttribute('href', '/trada/login?next=/trada/formdesk/')
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument()
    expect(urls.some((url) => url.endsWith('/api/auth/login'))).toBe(false)
    expect(urls.some((url) => url.endsWith('/trada/stoka/api/auth/login'))).toBe(false)
  })

  it('shows a safe access-denied message instead of redirecting when PassAuth denies FormDesk access', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(JSON.stringify({ message: 'FormDesk module access denied' }), { status: 403 })
    ))

    render(<App />)

    expect(await screen.findByRole('heading', { name: '暂无 FormDesk 访问权限' })).toBeInTheDocument()
    expect(screen.queryByText('FormDesk module access denied')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '使用 PassAuth 登录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument()
  })


})
