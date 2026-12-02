import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { canAccessFormDeskView } from './workspaceModel'
import { type BootstrapPayload } from '../shared/types'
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

  it('opens personal preferences and FormDesk settings from sidebar and mobile navigation without duplicate workspace entries', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    const nav = screen.getByRole('navigation', { name: '主导航' })
    await userEvent.click(within(nav).getByRole('button', { name: '偏好设置' }))
    expect(await screen.findByRole('heading', { name: '偏好设置' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '偏好设置' })).toHaveAttribute('aria-current', 'page')
    expect(window.location.hash).toBe('#preferences')
    expect(screen.getByRole('button', { name: '保存我的默认' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '偏好设置' })).toHaveLength(1)
    expect(screen.queryByRole('tab', { name: '客户权限' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '数据导出' })).not.toBeInTheDocument()

    await userEvent.click(within(nav).getByRole('button', { name: 'FormDesk 设置' }))
    expect(await screen.findByRole('heading', { name: 'FormDesk 设置' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: 'FormDesk 设置' })).toHaveAttribute('aria-current', 'page')
    expect(window.location.hash).toBe('#settings')
    expect(screen.getByRole('tab', { name: '客户权限' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '资料可见性' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '产品配置' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '数据导出' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const mobile = screen.getByRole('navigation', { name: '手机导航' })
    await userEvent.click(within(mobile).getByRole('button', { name: '偏好设置' }))
    expect(await screen.findByRole('heading', { name: '偏好设置' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
  })

  it('hides FormDesk settings from ordinary users and keeps personal preferences free of admin controls', async () => {
    bootstrap.currentUser.role = 'user'
    window.history.replaceState(null, '', '/#settings')
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    const nav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(nav).getByRole('button', { name: '偏好设置' })).toBeInTheDocument()
    expect(within(nav).queryByRole('button', { name: 'FormDesk 设置' })).not.toBeInTheDocument()
    expect(window.location.hash).toBe('#draft')

    await userEvent.click(within(nav).getByRole('button', { name: '偏好设置' }))
    expect(await screen.findByRole('heading', { name: '偏好设置' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '默认我方主体与显示' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '常用产品' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '个人签名' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '显示偏好' }))
    expect(await screen.findByRole('dialog', { name: '显示偏好' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '管理用户选择' })).not.toBeInTheDocument()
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
    expect(screen.getByRole('button', { name: '偏好设置' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'FormDesk 设置' })).not.toBeInTheDocument()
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
    window.localStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({ etag: '"bootstrap-cached"', currentUserId: bootstrap.currentUser.id, payload: bootstrap, savedAt: Date.now() }),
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
    window.localStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({ etag: '"bootstrap-old"', currentUserId: bootstrap.currentUser.id, payload: bootstrap, savedAt: Date.now() }),
    )
    vi.mocked(fetch).mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('If-None-Match')).toBe('"bootstrap-old"')
      return new Response(JSON.stringify(nextBootstrap), {
        status: 200,
        headers: { ETag: '"bootstrap-new"' },
      })
    })

    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '制单台' })).toBeInTheDocument()
      const stored = JSON.parse(window.localStorage.getItem('formdesk:bootstrap-cache') ?? 'null') as {
        etag?: string
        currentUserId?: string
        payload?: BootstrapPayload
      } | null
      expect(stored?.etag).toBe('"bootstrap-new"')
      expect(stored?.currentUserId).toBe('user-2')
      expect(stored?.payload).toEqual(nextBootstrap)
    })
  })

  it('keeps cached bootstrap across apps when shell authUserId differs from local FormDesk user id', async () => {
    const crossAppBootstrap: BootstrapPayload = {
      ...bootstrap,
      authUserId: 'passauth-user-99',
      currentUser: { ...bootstrap.currentUser, id: 'local-sqlite-user-1' },
    }
    window.localStorage.setItem(
      'trada.shell.session.v1',
      JSON.stringify({ authUserId: 'passauth-user-99', displayName: '管理员', isPlatformAdmin: true, savedAt: Date.now() }),
    )
    window.localStorage.setItem(
      'formdesk:bootstrap-cache',
      JSON.stringify({
        etag: '"bootstrap-cross-app"',
        currentUserId: 'local-sqlite-user-1',
        authUserId: 'passauth-user-99',
        payload: crossAppBootstrap,
        savedAt: Date.now(),
      }),
    )
    vi.mocked(fetch).mockImplementationOnce(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('If-None-Match')).toBe('"bootstrap-cross-app"')
      return new Response(null, { status: 304, headers: { ETag: '"bootstrap-cross-app"' } })
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(window.localStorage.getItem('formdesk:bootstrap-cache')).not.toBeNull()
  })

  it('labels software switch choices by what each platform does', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const switcher = container.querySelector('.sidebar-app-switch')
    expect(switcher).not.toBeNull()
    const switcherScope = within(switcher as HTMLElement)
    await userEvent.hover(switcherScope.getByRole('button', { name: '所有应用' }))
    const menu = await screen.findByRole('menu', { name: '所有应用' })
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
    expect(sharedInputStyles).toContain('.choice-select-popover > .trada-floating-surface__viewport {')
    expect(sharedFloatingStyles).toContain(".trada-floating-layer[data-state='open'] > .trada-floating-surface")
    expect(sharedFloatingStyles).toContain('animation: trada-floating-enter var(--trada-motion-duration-fast)')
    expect(appStyles).not.toMatch(/\.choice-select-popover\s*\{[^}]*animation:/s)
    expect(appStyles).not.toMatch(/\.choice-select-popover\s*\{[^}]*transform(?:-origin)?:/s)
    expect(sharedComponentStyles).toContain('.modal-backdrop')
    expect(sharedComponentStyles).toContain('.modal-panel')
    expect(sharedComponentStyles).toContain('animation: trada-motion-backdrop-enter var(--trada-motion-duration-panel)')
    const sharedMotionStyles = readFileSync(resolve(__dirname, '../../../../trada/design-system/src/motion.css'), 'utf8')
    expect(sharedMotionStyles).toContain('animation: trada-motion-dialog-enter var(--trada-motion-duration-panel)')
    expect(appStyles).not.toContain('.unrecognized-info-backdrop')
  })

  it('mounts FolioCatalogWorkspace natively for shared master data without legacy bridge actions', () => {
    expect(appSource).toContain('<FolioCatalogWorkspace')
    expect(workspaceSource).not.toContain('选用 Folio')
    expect(workspaceSource).not.toContain('在 Folio 新建')
    expect(workspaceSource).not.toMatch(/\/trada\/richer/)
    expect(appSource).not.toContain('/sync/run')
  })

  it('renders generic FormDesk action controls through shared control components', () => {
    expect(appSource).toMatch(/import\s*\{[^}]*\bButton\b[^}]*\}\s*from\s*['"]@trada\/ui\/controls['"]/)
    expect(appSource).toContain('SessionExpiredDialog')
    const dialogSource = readFileSync(resolve(__dirname, '../../../integrations/logisticsDocumentPreview/DocumentPreviewDialog.tsx'), 'utf8')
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
    expect(workspaceSource).toContain('<EmptyState className="muted signing-empty-state" title={null} message="暂无图层" />')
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

    await userEvent.click(screen.getByRole('button', { name: '印章与签名' }))
    expect(await screen.findByRole('heading', { name: '印章与签名' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑签章素材/ })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('素材类型')).not.toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'FormDesk 设置' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '偏好设置' }))
    expect(screen.queryByRole('tab', { name: '数据导出' })).not.toBeInTheDocument()
  })

  it('keeps software switching available from the dedicated mobile header button', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const mobileToggle = screen.getByRole('button', { name: '打开导航菜单' })
    expect(mobileToggle).not.toHaveClass('icon-button--light')
    const switchToggle = screen.getByRole('button', { name: '打开所有应用' })
    await userEvent.click(switchToggle)

    const switcher = screen.getAllByRole('navigation', { name: '所有应用' }).at(-1)!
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
    await userEvent.click(screen.getByRole('button', { name: 'FormDesk 设置' }))
    expect(await screen.findByRole('tab', { name: '客户权限' })).toBeInTheDocument()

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
      expect(dialog).toHaveTextContent('登录状态已过期，请重新登录后继续使用。')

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

  it('logs out without an unsaved-draft confirmation dialog and clears persisted draft session', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('提货仓'), '青岛')
    expect(window.sessionStorage.getItem('formdesk:draft-session:user-1')).toContain('青岛')

    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    expect(screen.queryByRole('dialog', { name: '放弃未保存的制单内容？' })).not.toBeInTheDocument()
    expect(window.confirm).not.toHaveBeenCalled()
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(window.sessionStorage.getItem('formdesk:draft-session:user-1')).toBeNull()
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

  it('keeps draft edits available when PassAuth logout fails and completes on retry without blocking prompts', async () => {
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

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('PassAuth 退出失败')
    await userEvent.type(warehouseInput, '港')
    expect(warehouseInput).toHaveValue('青岛港')
    await userEvent.click(within(alert).getByRole('button', { name: '重试退出' }))

    expect(screen.queryByRole('dialog', { name: '放弃未保存的制单内容？' })).not.toBeInTheDocument()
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

    expect(screen.queryByRole('dialog', { name: '放弃未保存的制单内容？' })).not.toBeInTheDocument()
    expect(window.confirm).not.toHaveBeenCalled()

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/auth/permission-debug'), expect.objectContaining({
      method: 'DELETE',
    })))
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

    expect(await screen.findByRole('heading', { name: '尚未开通 FormDesk 访问权限' })).toBeInTheDocument()
    expect(screen.queryByText('FormDesk module access denied')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '使用 PassAuth 登录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument()
  })


})
