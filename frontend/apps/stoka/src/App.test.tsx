import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Page } from './components/Primitives'
import { STOKA_TOAST_EVENT } from './components/toastEvents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { render, installAppTestEnvironment, createAdminUser, createDashboardViewerUser, appStyles, appSource, rowsResponse, jsonResponse, appFetchFallback, expectWorkbenchToolbarSyncStatus } from '../tests/fixtures/appTestFixtures'

describe('Shared Page chrome in Stoka', () => {
  it('keeps page titles accessible but removes visible title and description chrome', () => {
    render(
      <Page
        title="库存录入"
        description="重复的页面说明"
        action={<button type="button">同步状态</button>}
      >
        <p>页面主体</p>
      </Page>,
    )

    expect(screen.getByRole('heading', { name: '库存录入', level: 1 })).toHaveClass('sr-only')
    expect(screen.queryByText('重复的页面说明')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '同步状态' })).toBeInTheDocument()
    expect(screen.getByText('页面主体')).toBeInTheDocument()
  })
})

describe('App account management', () => {
  let adminUser: ReturnType<typeof createAdminUser>
  let dashboardViewerUser: ReturnType<typeof createDashboardViewerUser>
  let resizeObserverFixture: ReturnType<typeof installAppTestEnvironment>
  beforeEach(() => {
    resizeObserverFixture = installAppTestEnvironment()
    adminUser = createAdminUser()
    dashboardViewerUser = createDashboardViewerUser()
  })

  afterEach(() => {
    try {
      cleanup()
      expect(resizeObserverFixture.activeTargets()).toHaveLength(0)
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      window.localStorage.clear()
    }
  })

  it('receives the App-owned toast event through the real workspace listener', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') return jsonResponse({ user: adminUser })
      return rowsResponse()
    })

    render(<App />)
    await screen.findByRole('heading', { name: '全盘透视' })
    expect(document.querySelector('.trada-toast-viewport')).toHaveAttribute('aria-live', 'polite')

    act(() => {
      window.dispatchEvent(new CustomEvent(STOKA_TOAST_EVENT, {
        detail: { message: 'Stoka 真实事件通知', tone: 'error' },
      }))
    })

    expect(screen.getByText('Stoka 真实事件通知')).toHaveClass('trada-toast--error')
  })

  it('shows at most three priority-ordered risk badges and opens the selected matrix alert without stale filters', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url.startsWith('/api/inspection/risk-badges')) return jsonResponse({
        from: '2026-10-05', to: '2026-10-25', grain: 'week', incomplete: false,
        counts: { missing: 1, plan_risk: 2, critical: 3, risk: 4 },
        firstTargets: {
          missing: { rowKey: 'P::W', productId: 'P', warehouseId: 'W', periodKey: '2026-09-28' },
          plan_risk: { rowKey: 'P::W', productId: 'P', warehouseId: 'W', periodKey: '2026-09-28' }, critical: null, risk: null,
        },
      })
      return appFetchFallback(url)
    })
    window.history.replaceState(null, '', '/trada/stoka/?view=full_matrix&customerIds=CUST-1&productIds=P&warehouseIds=W')
    render(<App />)

    const missing = await screen.findByRole('button', { name: '断供 1 项，查看矩阵' })
    const planRisk = screen.getByRole('button', { name: '计划风险 2 项，查看矩阵' })
    const critical = screen.getByRole('button', { name: '高风险 3 项，查看矩阵' })
    expect(missing.compareDocumentPosition(planRisk) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(planRisk.compareDocumentPosition(critical) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('button', { name: '风险 4 项，查看矩阵' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '风险角标说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('同仓同SKU连续缺货跨周只计一次')
    expect(screen.getByRole('tooltip')).toHaveTextContent('库存恢复后再次缺货另计')
    await userEvent.keyboard('{Escape}')

    await userEvent.click(planRisk)
    await waitFor(() => {
      const params = new URLSearchParams(window.location.search)
      expect(params.get('matrixAlert')).toBe('plan_risk')
      expect(params.get('matrixAlertFrom')).toBe('2026-10-05')
      expect(params.get('matrixAlertTo')).toBe('2026-10-25')
      expect(params.get('matrixAlertGrain')).toBe('week')
      expect(params.has('customerIds')).toBe(false)
      expect(params.has('productIds')).toBe(false)
      expect(params.has('warehouseIds')).toBe(false)
      expect(JSON.parse(params.get('matrixTarget')!)).toEqual({ rowKey: 'P::W', productId: 'P', warehouseId: 'W', periodKey: '2026-09-28' })
    })
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/api/inspection/full-matrix') && String(input).includes('alertKind=plan_risk') && String(input).includes('from=2026-10-05') && String(input).includes('to=2026-10-25') && String(input).includes('grain=week'))).toBe(true))
    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const mobileNav = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(mobileNav).getAllByRole('button', { name: /项，查看矩阵/ })).toHaveLength(3)
    await userEvent.click(within(mobileNav).getByRole('button', { name: '断供 1 项，查看矩阵' }))
    await waitFor(() => expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument())
    expect(new URLSearchParams(window.location.search).get('matrixAlert')).toBe('missing')

  })

  it('routes unauthenticated users to PassAuth without local login', async () => {
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requests.push(url)

      if (url === '/api/me') {
        return jsonResponse({ message: '请先登录 PassAuth' }, 401)
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '使用 PassAuth 登录' })).toHaveAttribute('href', '/trada/login?next=/trada/stoka/')
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument()
    expect(requests).toEqual(['/api/me'])
  })

  it('shows access denied instead of redirecting when PassAuth denies Stoka access', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') {
        return jsonResponse({ message: '没有库存调度访问权限' }, 403)
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '无权访问库存调度' })).toBeInTheDocument()
    expect(screen.getByText('没有库存调度访问权限')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '使用 PassAuth 登录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument()
  })

  it('logs out of PassAuth when leaving Stoka', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/auth/logout' || url === '/trada/passauth/api/auth/logout') {
        return jsonResponse({ ok: true })
      }

      return rowsResponse()
    })

    render(<App />)

    await userEvent.click(await screen.findByRole('button', { name: '用户菜单' }))
    const logoutButton = await screen.findByRole('menuitem', { name: '退出' })
    await userEvent.click(logoutButton)

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(requests).toContainEqual(
      expect.objectContaining({
        url: '/trada/passauth/api/auth/logout',
        init: expect.objectContaining({ credentials: 'include', method: 'POST' }),
      }),
    )
  })

  it('starts ordered logout from the real mobile menu and disables it while PassAuth is pending', async () => {
    const logoutOrder: string[] = []
    let resolvePassAuthLogout!: (response: Response) => void
    const pendingPassAuthLogout = new Promise<Response>((resolve) => {
      resolvePassAuthLogout = resolve
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('passauth')
        return pendingPassAuthLogout
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('local')
        return jsonResponse({ ok: true })
      }
      return appFetchFallback(url)
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))

    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' })
    const mobileLogout = within(mobileNavigation).getByRole('button', { name: '退出' })
    expect(mobileLogout).toBeEnabled()

    fireEvent.click(mobileLogout)
    await waitFor(() => expect(logoutOrder).toEqual(['passauth']))
    expect(mobileLogout).toBeDisabled()
    fireEvent.click(mobileLogout)
    expect(logoutOrder).toEqual(['passauth'])

    resolvePassAuthLogout(jsonResponse({ message: 'PassAuth 暂时不可用' }, 503))
    expect(await screen.findByRole('alert')).toHaveTextContent('Stoka 工作区仍保留')
    expect(logoutOrder).toEqual(['passauth'])
    expect(mobileLogout).toBeEnabled()
  })

  it('retains the workspace after PassAuth logout fails and retries PassAuth before local logout', async () => {
    const logoutRequestOrder: string[] = []
    let localLogoutAttempts = 0
    let passAuthLogoutAttempts = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/auth/logout' && init?.method === 'POST') {
        localLogoutAttempts += 1
        logoutRequestOrder.push('local')
        return jsonResponse({ ok: true })
      }

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        logoutRequestOrder.push('passauth')
        return passAuthLogoutAttempts === 1
          ? jsonResponse({ message: 'PassAuth 暂时不可用' }, 503)
          : jsonResponse({ ok: true })
      }

      return appFetchFallback(url)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('PassAuth 退出失败')
    expect(alert).toHaveTextContent('PassAuth 暂时不可用')
    expect(alert).toHaveTextContent('Stoka 工作区仍保留')
    expect(screen.getByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(logoutRequestOrder).toEqual(['passauth'])
    expect(localLogoutAttempts).toBe(0)

    await userEvent.click(within(alert).getByRole('button', { name: '重试退出' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(passAuthLogoutAttempts).toBe(2)
    expect(localLogoutAttempts).toBe(1)
    expect(logoutRequestOrder).toEqual(['passauth', 'passauth', 'local'])
  })

  it('retries only local logout after PassAuth succeeds and local logout fails', async () => {
    let localLogoutAttempts = 0
    let passAuthLogoutAttempts = 0
    const logoutRequestOrder: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        logoutRequestOrder.push('passauth')
        return jsonResponse({ ok: true })
      }

      if (url === '/api/auth/logout' && init?.method === 'POST') {
        localLogoutAttempts += 1
        logoutRequestOrder.push('local')
        return localLogoutAttempts === 1
          ? jsonResponse({ message: 'Stoka 暂时不可用' }, 503)
          : jsonResponse({ ok: true })
      }

      return appFetchFallback(url)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '退出' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('PassAuth 已退出')
    expect(alert).toHaveTextContent('Stoka 退出失败')
    expect(alert).toHaveTextContent('Stoka 会话仍可能有效')
    expect(screen.getByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(logoutRequestOrder).toEqual(['passauth', 'local'])

    await userEvent.click(within(alert).getByRole('button', { name: '重试退出' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(passAuthLogoutAttempts).toBe(1)
    expect(localLogoutAttempts).toBe(2)
  })

  it('loads operation logs and backups only after their owning views open', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'inventory')
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requests.push(url)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '库存与在途' })).toBeInTheDocument()
    expect(requests).not.toContain('/api/operation-logs?page=1&pageSize=50')
    expect(requests).not.toContain('/api/backups')

    await userEvent.click(screen.getByRole('button', { name: '操作日志' }))
    expect(await screen.findByRole('heading', { name: '操作日志' })).toBeInTheDocument()
    await waitFor(() => expect(requests).toContain('/api/operation-logs?page=1&pageSize=50'))
    expect(requests).not.toContain('/api/backups')

    await userEvent.click(screen.getByRole('button', { name: '系统设置' }))
    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    expect(requests).not.toContain('/api/backups')
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    await waitFor(() => expect(requests).toContain('/api/backups'))
  })

  it('shows an operation-log network failure in the owning view and retries it', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'logs')
    let logAttempts = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/operation-logs?page=1&pageSize=50') {
        logAttempts += 1
        if (logAttempts === 1) throw new Error('网络暂时中断')
        return rowsResponse([{
          id: 'LOG-RETRY',
          username: 'admin',
          display_name: '管理员',
          action_type: 'update',
          object_type: 'customer_plan',
          object_id: 'PLAN-001',
          reason: '重试成功',
          created_at: '2026-06-18T08:00:00.000Z',
        }])
      }

      return appFetchFallback(url)
    })

    render(<App />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/操作日志.*加载失败/)
    expect(alert).toHaveTextContent('网络暂时中断')
    await userEvent.click(within(alert).getByRole('button', { name: '重试加载操作日志' }))

    expect(await screen.findByText('重试成功')).toBeInTheDocument()
    expect(logAttempts).toBe(2)
  })

  it('shows a backup 500 response in system settings and retries it', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    let backupAttempts = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/backups') {
        backupAttempts += 1
        if (backupAttempts === 1) return jsonResponse({ message: '备份服务不可用' }, 500)
        return rowsResponse([{
          id: 'BACKUP-RETRY',
          file_name: 'stoka-retry.json',
          file_size_bytes: '2048',
          backup_type: 'manual',
          status: 'completed',
          created_at: '2026-06-18T08:00:00.000Z',
          completed_at: '2026-06-18T08:00:01.000Z',
          message: null,
        }])
      }

      return appFetchFallback(url)
    })

    render(<App />)
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/备份.*加载失败/)
    expect(alert).toHaveTextContent('备份服务不可用')
    await userEvent.click(within(alert).getByRole('button', { name: '重试加载备份' }))

    expect(await screen.findByText('stoka-retry.json')).toBeInTheDocument()
    expect(backupAttempts).toBe(2)
  })

  it('shows a floating PassAuth debug notice and exits back to the default account', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    const debugUser = {
      ...adminUser,
      id: 'USER-OPERATOR',
      username: 'operator',
      displayName: '运营账号',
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
        moduleKey: 'stoka',
        expiresAt: '2026-05-22T08:30:00.000Z',
      },
    }
    let meRequests = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        meRequests += 1
        return jsonResponse({ user: meRequests === 1 ? debugUser : adminUser })
      }

      if (url === '/api/auth/permission-debug' && init?.method === 'DELETE') {
        return jsonResponse({ ok: true })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.getByText(/正在模拟：运营账号/i)).toBeInTheDocument()
    expect(screen.getByText(/默认账号：管理员/i)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /退出模拟并回到默认账号/i }))

    expect(requests).toContainEqual(
      expect.objectContaining({
        url: '/api/auth/permission-debug',
        init: expect.objectContaining({ method: 'DELETE' }),
      }),
    )
    await waitFor(() => expect(screen.queryByText(/正在模拟：运营账号/i)).not.toBeInTheDocument())
    expect(screen.getAllByText(/管理员/i).length).toBeGreaterThan(0)
  })

  it('labels software switch choices by what each platform does', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      return rowsResponse()
    })

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()

    const switcher = container.querySelector('.sidebar-app-switch')
    expect(switcher).not.toBeNull()
    const switcherScope = within(switcher as HTMLElement)

    await userEvent.click(switcherScope.getByRole('button', { name: /切换软件/ }))
    const menu = screen.getByRole('menu', { name: '切换软件' })
    expect(within(menu).getByText('Stoka')).toBeInTheDocument()
    expect(within(menu).getByText('计划')).toBeInTheDocument()
    expect(within(menu).getByText('FormDesk')).toBeInTheDocument()
    expect(within(menu).getByText('制单')).toBeInTheDocument()
    expect(within(menu).getByText('PassAuth')).toBeInTheDocument()
    expect(within(menu).getByText('账号')).toBeInTheDocument()
    expect(switcherScope.queryByText('当前')).not.toBeInTheDocument()
    expect(switcherScope.queryByText('进入')).not.toBeInTheDocument()
    expect(switcherScope.queryByText('管理')).not.toBeInTheDocument()
  })

  it('shows the Stoka role label instead of the raw role id in the sidebar footer', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: dashboardViewerUser })
      }

      return rowsResponse()
    })

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    expect(within(footer as HTMLElement).getByText('总览看板')).toBeInTheDocument()
    expect(within(footer as HTMLElement).queryByText('dashboard_viewer')).not.toBeInTheDocument()
  })

  it('keeps the effective Stoka role primary and renders a PassAuth label as a remark', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: { ...dashboardViewerUser, roleLabel: '供应链协调' } })
      }

      return rowsResponse()
    })

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    expect(footer?.querySelector('.sidebar-user-menu__metadata')).toHaveTextContent(/^总览看板 · 备注：供应链协调$/)
    expect(footer?.querySelector('.sidebar-user-menu__role')).toHaveTextContent(/^总览看板$/)
    expect(footer?.querySelector('.sidebar-user-menu__remark')).toHaveTextContent(/^· 备注：供应链协调$/)
  })

  it('gives the PassAuth platform administrator label precedence while keeping its remark', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') {
        return jsonResponse({
          user: {
            ...dashboardViewerUser,
            isPlatformAdmin: true,
            roleLabel: '供应链协调',
          },
        })
      }

      return rowsResponse()
    })

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    expect(footer?.querySelector('.sidebar-user-menu__metadata')).toHaveTextContent(/^管理员 · 备注：供应链协调$/)
    expect(footer?.querySelector('.sidebar-user-menu__role')).toHaveTextContent(/^管理员$/)
    expect(footer?.querySelector('.sidebar-user-menu__remark')).toHaveTextContent(/^· 备注：供应链协调$/)
  })

  it.each(['admin', ' ADMIN ', '管理员', '平台管理员', '  '])('suppresses redundant sidebar role remark %j', async (remark) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') {
        return jsonResponse({
          user: {
            ...dashboardViewerUser,
            isPlatformAdmin: true,
            roleLabel: remark,
          },
        })
      }

      return rowsResponse()
    })

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    expect(footer).not.toHaveTextContent('备注：')
    expect(within(footer as HTMLElement).getByText('管理员')).toBeInTheDocument()
  })

  it('does not guess an unknown Stoka role from its custom label', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') {
        return jsonResponse({ user: { ...dashboardViewerUser, role: 'unrecognized', roleLabel: '供应链协调' } })
      }

      return rowsResponse()
    })

    const { container } = render(<App />)
    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    const footer = container.querySelector('.sidebar-footer')
    expect(footer?.querySelector('.sidebar-user-menu__metadata')).toHaveTextContent(/^角色待确认 · 备注：供应链协调$/)
    expect(footer?.querySelector('.sidebar-user-menu__role')).toHaveTextContent(/^角色待确认$/)
    expect(footer?.querySelector('.sidebar-user-menu__remark')).toHaveTextContent(/^· 备注：供应链协调$/)
  })

  it('uses theme surface tokens for the desktop software switch menu', async () => {
    expect(appStyles).toContain('.sidebar-app-switch__menu')
    expect(appStyles).toContain('background: var(--color-surface);')
    expect(appStyles).toContain('color: var(--color-text);')
    expect(appStyles).toContain('border: 1px solid var(--color-border-medium);')
    expect(appStyles).toContain('background: color-mix(in srgb, var(--color-brand) 12%, var(--color-surface));')
    expect(appStyles).not.toContain('background: color-mix(in srgb, var(--color-sidebar-bg) 92%, black 8%);')
  })

  it('animates the lazy page loading fallback used during sidebar switches', () => {
    expect(appSource).toContain('function PageLoadingFallback')
    expect(appSource).toContain('className="page-loading-fallback stoka-page-loading-fallback trada-route-loading"')
    expect(appSource).toContain('<PageLoadingFallback>读取数据中</PageLoadingFallback>')
    expect(appSource).toContain('<div className="page-loading-fallback stoka-page-loading-fallback">')
    expect(appSource).toContain('<Suspense fallback={<PageLoadingFallback />}>')
    expect(appStyles).toContain('.stoka-page-loading-fallback {')
    expect(appStyles).toContain('display: grid;')
    expect(appStyles).toContain('place-items: center;')
    expect(appStyles).toContain('text-align: center;')
    expect(appStyles).toContain('min-height: min(420px, calc(100vh - 80px));')
  })

  it('keeps data-load failures inside the workspace and retries them explicitly', async () => {
    let initialFailurePending = true
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') return jsonResponse({ user: adminUser })
      if (String(input) === '/api/feishu-bitable/login-sync') return appFetchFallback(String(input))
      if (initialFailurePending && String(input) === '/api/products') {
        initialFailurePending = false
        return jsonResponse({ message: '测试数据加载失败' }, 500)
      }
      return appFetchFallback(String(input))
    })

    render(<App />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('数据加载失败')
    expect(alert).toHaveTextContent('测试数据加载失败')
    expect(document.querySelector('.app-shell')).not.toBeNull()
    expect(document.querySelector('.trada-fullscreen-state')).toBeNull()

    await userEvent.click(within(alert).getByRole('button', { name: '重试' }))

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
  })

  it('uses the shared workspace tabs for workbench views', () => {
    const viewStart = appSource.indexOf('function renderSupplyWorkbenchView')
    const viewEnd = appSource.indexOf('function renderActiveView', viewStart)
    const viewSource = appSource.slice(viewStart, viewEnd)

    expect(viewSource).toContain('<WorkspaceTabsPage')
    expect(viewSource).toContain('options={workbenchSubviewOptions}')
    expect(appStyles).not.toContain('.result-tabs')
    expect(appStyles).not.toContain('.result-tab')
  })

  it('keeps software switching available inside the mobile menu', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))

    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(mobileNavigation).getByRole('link', { name: 'Stoka 计划' })).toHaveAttribute('href', '/trada/stoka/')
    expect(within(mobileNavigation).getByRole('link', { name: 'FormDesk 制单' })).toHaveAttribute('href', '/trada/formdesk/')
    expect(within(mobileNavigation).getByRole('link', { name: 'PassAuth 账号' })).toHaveAttribute('href', '/trada/passauth/')
  })

  it('ignores a retired dashboard view and opens the full matrix', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'dashboard')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') {
        return jsonResponse({ user: adminUser })
      }
      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(window.localStorage.setItem).toHaveBeenCalledWith('stoka:active-view:USER-ADMIN', 'full_matrix')
  })

  it('restores the full-matrix subview selected in the URL', async () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=full_matrix&subview=overview&filter=alerts#summary')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') return jsonResponse({ user: adminUser })
      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '总览' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toBe('?view=full_matrix&subview=overview&filter=alerts')
    expect(window.location.hash).toBe('#summary')
  })

  it('maps a legacy replenishment bookmark into the composite workbench without dropping context', async () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=shortage_worklist&subview=supply_demand_table&filter=alerts&sdtContext=%7B%22productId%22%3A%22SKU-1%22%7D#worklist')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') return jsonResponse({ user: adminUser })
      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('tab', { name: '总览' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toBe('?view=full_matrix&subview=shortage_processing&filter=alerts&sdtContext=%7B%22productId%22%3A%22SKU-1%22%7D')
    expect(window.location.hash).toBe('#worklist')
  })

  it('restores the supply-demand table entry and exposes a real retry on query failure', async () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=full_matrix&subview=supply_demand_table&external=keep#table')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') return jsonResponse({ user: adminUser })
      if (String(input) === '/api/inspection/supply-demand-table/query') return jsonResponse({ message: '表格测试暂时不可用' }, 503)
      return rowsResponse()
    })
    render(<App />)
    expect(await screen.findByRole('tab', { name: '供需明细表' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('表格测试暂时不可用')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('external')).toBe('keep')
    expect(window.location.hash).toBe('#table')
    const count = fetchMock.mock.calls.filter(([url]) => String(url) === '/api/inspection/supply-demand-table/query').length
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/inspection/supply-demand-table/query').length).toBeGreaterThan(count))
  })

  it('restores workbench tabs on history navigation and validates invalid subviews', async () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=full_matrix&subview=overview&filter=alerts#summary')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') return jsonResponse({ user: adminUser })
      return rowsResponse()
    })
    render(<App />)
    await screen.findByRole('tab', { name: '总览' })
    for (const [subview, name, normalized] of [['warehouse_pool', '总览', 'overview'], ['invalid', '矩阵', 'matrix'], ['invalid-again', '矩阵', 'matrix'], ['overview', '总览', 'overview']]) {
      await act(async () => {
        window.history.replaceState(null, '', `/trada/stoka/?view=full_matrix&subview=${subview}&filter=alerts#summary`)
        window.dispatchEvent(new PopStateEvent('popstate'))
      })
      expect(screen.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true')
      const params = new URLSearchParams(window.location.search)
      const inspectionContext = params.get('sdtInspection')
      if (normalized === 'matrix' && inspectionContext) {
        expect(JSON.parse(inspectionContext)).toMatchObject({ grain: 'week', productIds: [], warehouseIds: [], customerIds: [] })
      }
      params.delete('sdtInspection')
      expect(params.toString()).toBe(`view=full_matrix&subview=${normalized}&filter=alerts`)
      expect(window.location.hash).toBe('#summary')
    }
  })

  it('restores the SKU timeline drilldown selected in the URL', async () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=sku_trend&filter=shortage#chart')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') return jsonResponse({ user: adminUser })
      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'SKU 时间线' })).toBeInTheDocument()
    expect(window.location.search).toBe('?view=sku_trend&filter=shortage')
    expect(window.location.hash).toBe('#chart')
  })

  it('keeps the workbench sync status when re-clicking the active tab', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    const activeTab = screen.getByRole('tab', { name: '矩阵' })
    expect(activeTab).toHaveAttribute('aria-selected', 'true')
    await expectWorkbenchToolbarSyncStatus()

    await userEvent.click(activeTab)

    await expectWorkbenchToolbarSyncStatus()
  })


})
