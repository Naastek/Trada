import { act, cleanup, fireEvent, render as renderWithTestingLibrary, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import type { PlanModel } from './planModel'
import { requestJson } from './api/client'
import { Page } from './components/Primitives'
import { STOKA_TOAST_EVENT } from './components/toastEvents'
import { ToastProvider } from '@trada/ui/toast'
import { installResizeObserverFixture } from './test/resizeObserverFixture'

function resolveCssImport(fromFile: string, importPath: string): string {
  if (importPath.startsWith('@trada/ui/')) {
    return resolve(__dirname, '../../../../trada/design-system/src', importPath.slice('@trada/ui/'.length))
  }
  return resolve(dirname(fromFile), importPath)
}

function readCssWithImports(filePath: string, visited = new Set<string>()): string {
  if (visited.has(filePath)) return ''
  visited.add(filePath)
  const css = readFileSync(filePath, 'utf8')
  return css.replace(/@import ['"](.+)['"];/g, (_statement, importPath: string) =>
    readCssWithImports(resolveCssImport(filePath, importPath), visited),
  )
}

const appStyles = readCssWithImports(resolve(__dirname, 'App.css'))
const appSource = readFileSync(resolve(__dirname, 'App.tsx'), 'utf8')
const operationGuideSource = readFileSync(resolve(__dirname, 'pages/system/StokaOperationGuide.tsx'), 'utf8')

function render(
  ui: Parameters<typeof renderWithTestingLibrary>[0],
  options?: Parameters<typeof renderWithTestingLibrary>[1],
) {
  return renderWithTestingLibrary(
    <ToastProvider eventName={STOKA_TOAST_EVENT}>{ui}</ToastProvider>,
    options,
  )
}

const adminUser = {
  id: 'USER-ADMIN',
  username: 'admin',
  displayName: '管理员',
  role: 'admin',
}

const plannerUser = {
  id: 'USER-PLANNER',
  username: 'planner',
  displayName: '计划员',
  role: 'planner',
}

const dashboardViewerUser = {
  id: 'USER-DASHBOARD',
  username: 'viewer',
  displayName: '看板账号',
  role: 'dashboard_viewer',
}

const initialUsers = [
  {
    id: 'USER-ADMIN',
    username: 'admin',
    display_name: '管理员',
    role: 'admin',
    status: 'active',
  },
  {
    id: 'USER-JESSIE',
    username: 'jessie',
    display_name: '金洁华',
    role: 'planner',
    status: 'active',
  },
]

function rowsResponse(rows: unknown[] = []) {
  return jsonResponse({ rows, pagination: { page: 1, pageSize: 50, total: rows.length, totalPages: 1 } })
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function appFetchFallback(url: string) {
  if (url === '/api/feishu-bitable/login-sync') {
    return jsonResponse({ performed: false, outcome: 'skipped' })
  }
  return rowsResponse()
}

function isWarehouseProductOverviewUrl(url: string) {
  return url.startsWith('/api/coverage/overview?lens=warehouse_product')
}

function isShortageWorklistListUrl(url: string) {
  return url === '/api/shortage-worklist' || url.startsWith('/api/shortage-worklist?')
}

async function openWorkbenchOverviewTab() {
  expect(await screen.findByRole('heading', { name: '全盘透视', level: 1 })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('tab', { name: '总览' }))
  expect(screen.getByRole('tab', { name: '总览' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('heading', { name: '全盘透视', level: 1 })).toHaveClass('sr-only')
  expect(screen.queryByRole('heading', { name: '总览', level: 1 })).not.toBeInTheDocument()
  expect(screen.getByRole('toolbar', { name: '工作台视角切换' })).toBeInTheDocument()
  await expectWorkbenchToolbarSyncStatus()
  expect(screen.queryByText(/总览：结论\/摘要/)).not.toBeInTheDocument()
  await screen.findByRole('group', { name: '供货概况' })
}

async function expectWorkbenchToolbarSyncStatus() {
  const toolbar = screen.getByRole('toolbar', { name: '工作台视角切换' })
  expect(within(toolbar).getByRole('tablist', { name: '工作台视角' })).toBeInTheDocument()
  expect(within(toolbar).queryByRole('status')).not.toBeInTheDocument()
  expect(within(screen.getByRole('group', { name: '数据时效' })).getByRole('status', { name: '飞书拉取状态' })).toBeInTheDocument()
  await waitFor(() => {
    expect(within(screen.getByRole('group', { name: '数据时效' })).getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取')
  })
}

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
  let resizeObserverFixture: ReturnType<typeof installResizeObserverFixture>
  beforeEach(() => {
    resizeObserverFixture = installResizeObserverFixture()
    const localStorageData = new Map<string, string>()
    const localStorageMock = {
      getItem: vi.fn((key: string) => localStorageData.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        localStorageData.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        localStorageData.delete(key)
      }),
      clear: vi.fn(() => {
        localStorageData.clear()
      }),
    }
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    })
    window.history.replaceState(null, '', '/trada/stoka/')
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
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
    expect(within(footer as HTMLElement).getByText('总览看板 · 备注：供应链协调')).toBeInTheDocument()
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
    expect(within(footer as HTMLElement).getByText('管理员 · 备注：供应链协调')).toBeInTheDocument()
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
    expect(within(footer as HTMLElement).getByText('角色待确认 · 备注：供应链协调')).toBeInTheDocument()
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

  it('opens the full matrix workbench and drills into the plan-start week', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url.startsWith('/api/inspection/full-matrix-detail')) {
        return jsonResponse({
          orders: [],
          plans: [],
          inventories: [],
          shipments: [],
        })
      }

      if (url.startsWith('/api/inspection/full-matrix')) {
        return jsonResponse({
          from: '2026-06-08',
          to: '2026-07-19',
          grain: 'week',
          planPostingMode: 'linear',
          periods: [
            { key: '2026-06-08', label: 'W24 06-08~06-14', start: '2026-06-08', end: '2026-06-14' },
            { key: '2026-06-15', label: 'W25 06-15~06-21', start: '2026-06-15', end: '2026-06-21' },
            { key: '2026-06-22', label: 'W26 06-22~06-28', start: '2026-06-22', end: '2026-06-28' },
            { key: '2026-06-29', label: 'W27 06-29~07-05', start: '2026-06-29', end: '2026-07-05' },
            { key: '2026-07-06', label: 'W28 07-06~07-12', start: '2026-07-06', end: '2026-07-12' },
            { key: '2026-07-13', label: 'W29 07-13~07-19', start: '2026-07-13', end: '2026-07-19' },
          ],
          summary: {
            comboCount: 1,
            totalRowCount: 1,
            riskComboCount: 1,
            p0p1ComboCount: 1,
            openAlertCount: 1,
            lowestProjectedBalanceQtyTon: '-100.000',
            earliestStockoutDate: '2026-06-08',
          },
          rows: [{
            rowKey: 'CUST-001::SKU-001::WH-001',
            customerId: 'CUST-001',
            customerName: '黄维芝',
            productId: 'SKU-001',
            productCode: 'SKU-001',
            productName: '塔斯汀',
            warehouseId: 'WH-001',
            warehouseCode: 'SHA',
            warehouseName: '上海仓',
            currentInventoryQtyTon: '200.000',
            dailyConsumptionQtyTon: '10.000',
            currentRunwayDays: 20,
            lowestProjectedBalanceQtyTon: '-100.000',
            earliestRiskDate: '2026-06-08',
            nearestRiskLevel: 'P1',
            hasRisk: true,
            cells: {
              '2026-06-08': {
                periodKey: '2026-06-08',
                periodLabel: 'W24 06-08~06-14',
                periodStart: '2026-06-08',
                periodEnd: '2026-06-14',
                openingBalanceQtyTon: '200.000',
                inboundQtyTon: '0.000',
                customerOrderQtyTon: '0.000',
                actualPickupQtyTon: '0.000',
                plannedQtyTon: '300.000',
                bufferedPlannedQtyTon: '300.000',
                uncoveredPlannedQtyTon: '300.000',
                projectedDemandQtyTon: '300.000',
                shortageQtyTon: '100.000',
                openAlertCount: 1,
                riskLevel: 'P1',
                status: 'missing',
                netChangeQtyTon: '-300.000',
                projectedBalanceQtyTon: '-100.000',
                runwayDays: -10,
              },
              '2026-06-15': {
                periodKey: '2026-06-15',
                periodLabel: 'W25 06-15~06-21',
                periodStart: '2026-06-15',
                periodEnd: '2026-06-21',
                openingBalanceQtyTon: '-100.000',
                inboundQtyTon: '0.000',
                customerOrderQtyTon: '0.000',
                actualPickupQtyTon: '0.000',
                plannedQtyTon: '0.000',
                bufferedPlannedQtyTon: '0.000',
                uncoveredPlannedQtyTon: '0.000',
                projectedDemandQtyTon: '0.000',
                shortageQtyTon: '0.000',
                openAlertCount: 0,
                riskLevel: 'P1',
                status: 'missing',
                netChangeQtyTon: '0.000',
                projectedBalanceQtyTon: '-100.000',
                runwayDays: -10,
              },
            },
          }],
          truncated: false,
          totalRowCount: 1,
        })
      }

      return rowsResponse()
    })

    const mounted = render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { name: '全盘透视', level: 1 })).toHaveLength(1)
    const mainNav = screen.getByRole('navigation', { name: '主导航' })

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '总览' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '矩阵' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: '补货处理' })).not.toBeInTheDocument()
    await expectWorkbenchToolbarSyncStatus()
    expect(screen.queryByText(/矩阵：SKU x 大仓 x 周期 明细/)).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '供货总览' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '补货队列' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByText('库存信息')).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '库存走势' })).not.toBeInTheDocument()
    expect(await screen.findByRole('group', { name: '全盘透视摘要' })).toBeInTheDocument()
    const matrix = screen.getByRole('table', { name: '全盘透视矩阵' })
    expect(within(matrix).queryByText('SKU-001')).not.toBeInTheDocument()
    const planCellButton = within(matrix).queryByRole('button', { name: /来源 计划尾段 [−-]\s*300 吨/ }) ??
      within(matrix).getByRole('button', { name: /计划 [−-]\s*300 吨/ })
    expect(planCellButton).toHaveTextContent('300')
    expect(within(matrix).getAllByText('期末').length).toBeGreaterThan(0)
    expect(within(matrix).getAllByText('-100').length).toBeGreaterThan(0)
    expect(within(matrix).getByRole('columnheader', { name: 'W25 26/06/15-26/06/21' })).toBeInTheDocument()
    expect(within(matrix).queryByRole('columnheader', { name: 'W25' })).not.toBeInTheDocument()

    await userEvent.click(planCellButton)

    const detailDrawer = await screen.findByRole('dialog', { name: /单元格明细/ })
    expect(detailDrawer).toHaveTextContent('塔斯汀')
    expect(detailDrawer).toHaveTextContent('上海仓')
    expect(screen.getByRole('button', { name: '查看缺口明细' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '看 SKU 时间线' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '看 SKU 时间线' }))
    expect(await screen.findByRole('heading', { name: 'SKU 时间线' })).toBeInTheDocument()
    expect(screen.getByLabelText('库存时间线交互图')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '回到全盘透视' }))
    const restoredMatrix = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const restoredCell = within(restoredMatrix).queryByRole('button', { name: /来源 计划尾段 [−-]\s*300 吨/ }) ??
      within(restoredMatrix).getByRole('button', { name: /计划 [−-]\s*300 吨/ })
    await userEvent.click(restoredCell)
    await userEvent.click(await screen.findByRole('button', { name: '查看缺口明细' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('subview')).toBe('shortage_processing'))
    const drillContext = JSON.parse(new URLSearchParams(window.location.search).get('sdtContext')!)
    expect(drillContext).toMatchObject({ from: '2026-06-08', to: '2026-06-14' })
    expect(drillContext.productId).toBeTruthy()
    expect(drillContext.warehouseId).toBeTruthy()
    mounted.unmount()
    render(<App />)
    expect(await screen.findByRole('tab', { name: '总览' })).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining(`productId=${drillContext.productId}`), expect.any(Object)))
    expect(JSON.parse(new URLSearchParams(window.location.search).get('sdtContext')!)).toEqual(drillContext)
    await userEvent.click(screen.getByRole('button', { name: '返回总览' }))
    expect(new URLSearchParams(window.location.search).has('sdtContext')).toBe(false)
  })

  it('does not expose local account management in Stoka', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'users')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '账号管理' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '账号管理' })).not.toBeInTheDocument()
    expect(requests.map((request) => request.url)).not.toContain('/api/users')
  })

  it('hides operation logs from roles without backend log permission', async () => {
    const requests: string[] = []
    window.localStorage.setItem('stoka:active-view:USER-DASHBOARD', 'logs')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requests.push(url)

      if (url === '/api/me') {
        return jsonResponse({ user: dashboardViewerUser })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '操作日志' })).not.toBeInTheDocument()
    expect(requests).not.toContain('/api/operation-logs?page=1&pageSize=50')
  })

  it('hides the customer-plan switcher from roles without customer-plan responsibility', async () => {
    window.localStorage.setItem('stoka:active-view:USER-DASHBOARD', 'demands')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: dashboardViewerUser })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({ calculationRunId: null, periods: [], rows: [] })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    const mainNav = screen.getByRole('navigation', { name: '主导航' })

    expect(within(mainNav).queryByRole('button', { name: '计划与订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '计划与订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '操作客户' })).not.toBeInTheDocument()
  })

  it('does not turn operation log permission failures into an empty log table', async () => {
    window.localStorage.setItem('stoka:active-view:USER-PLANNER', 'logs')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: plannerUser })
      }

      if (url === '/api/operation-logs?page=1&pageSize=50') {
        return jsonResponse({ message: '仅管理员或计划员可查看操作日志' }, 403)
      }

      return appFetchFallback(url)
    })

    render(<App />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('操作日志加载失败')
    expect(alert).toHaveTextContent('仅管理员或计划员可查看操作日志')
    expect(screen.queryByText('暂无操作日志')).not.toBeInTheDocument()
  })

  it('shows PassAuth platform actor snapshots in operation logs when no Stoka user is linked', async () => {
    window.localStorage.setItem('stoka:active-view:USER-PLANNER', 'logs')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: plannerUser })
      }

      if (url === '/api/operation-logs?page=1&pageSize=50') {
        return rowsResponse([
          {
            id: 'LOG-PASSAUTH',
            username: null,
            display_name: null,
            action_type: 'platform_role_update',
            object_type: 'user',
            object_id: 'USER-JESSIE',
            reason: 'PassAuth adapter role update by auth-user-unmapped',
            created_at: '2026-05-05T00:00:00.000Z',
            new_value: {
              platformActor: {
                source: 'passauth',
                actorAuthUserId: 'auth-user-unmapped',
                actorUsername: 'platform-admin',
                actorDisplayName: 'PassAuth 管理员',
                stokaUserId: null,
              },
            },
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '操作日志' })).toBeInTheDocument()
    expect(await screen.findByText('PassAuth 管理员')).toBeInTheDocument()
  })

  it('keeps non-shipment business parameters in system settings and operation logs separate', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/parameters') {
        return rowsResponse([
          {
            key: 'planning_buffer_pct',
            value_json: 120,
            label: '计划安全库存放大比例',
            category: 'inventory',
            updated_at: '2026-05-01T08:00:00.000Z',
          },
          {
            key: 'arrival_delay_days',
            value_json: 0,
            label: '可能延迟到港天数',
            category: 'time',
            updated_at: '2026-05-01T08:00:00.000Z',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '业务规则' }))
    expect(screen.queryByRole('button', { name: '参数管理' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '系统设置' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '操作日志' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '业务参数' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '界面偏好' })).not.toBeInTheDocument()
    expect(screen.queryByText('计划安全库存放大比例')).not.toBeInTheDocument()
    expect(screen.queryByText('船期默认天数')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '主题' })).not.toBeInTheDocument()
    expect(screen.queryByText('主题会按当前账号保存。')).not.toBeInTheDocument()
    expect(appStyles).not.toContain('data-theme')
  })

  it('hides business parameters in system settings from non-admin roles', async () => {
    window.localStorage.setItem('stoka:active-view:USER-PLANNER', 'settings')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: plannerUser })
      }

      if (url === '/api/parameters') {
        return rowsResponse([
          {
            key: 'planning_buffer_pct',
            value_json: 120,
            label: '计划安全库存放大比例',
            category: 'inventory',
            updated_at: '2026-05-01T08:00:00.000Z',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '界面偏好' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: '收起左侧导航' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '业务参数' })).not.toBeInTheDocument()
    expect(screen.queryByText('计划安全库存放大比例')).not.toBeInTheDocument()
  })

  it('opens a searchable Stoka operation guide from system settings for regular users', async () => {
    window.localStorage.setItem('stoka:active-view:USER-PLANNER', 'settings')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: plannerUser })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '使用帮助' }))
    expect(screen.getByRole('heading', { name: 'Stoka 操作指南' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '打开操作指南' }))

    expect(await screen.findByRole('dialog', { name: 'Stoka 操作指南' })).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: '搜索操作指南' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '页面总览' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '抽屉、弹窗和确认动作' })).toBeInTheDocument()
    expect(screen.getByText('ISO 周连续性模拟')).toBeInTheDocument()

    await userEvent.type(screen.getByRole('searchbox', { name: '搜索操作指南' }), '备选产品')

    expect((await screen.findAllByText('客户级备选产品')).length).toBeGreaterThan(0)
    expect(await screen.findByText(/当前预测和缺口计算不自动替代产品/)).toBeInTheDocument()
  })

  it('renders the operation-guide filtered empty result through shared EmptyState', () => {
    expect(operationGuideSource).toContain("import { EmptyState } from '@trada/ui/states'")
    expect(operationGuideSource).toContain(
      '<EmptyState className="stoka-guide-empty" title="没有匹配内容" message="换一个关键词，例如“库存”“船期”“抽屉”“备选产品”。" />',
    )
    expect(operationGuideSource).not.toContain('<div className="empty-state stoka-guide-empty">')
  })

  it('lets upstream execution users enter system settings to read the guide only', async () => {
    window.localStorage.setItem('stoka:active-view:USER-UPSTREAM-CHINA', 'settings')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({
          user: {
            id: 'USER-UPSTREAM-CHINA',
            username: 'aastar',
            displayName: '上游库存',
            role: 'upstream_china',
          },
        })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '使用帮助' }))
    expect(screen.getByRole('heading', { name: 'Stoka 操作指南' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '业务参数' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '备份管理' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '库存与在途' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '系统设置' })).toBeInTheDocument()
  })

  it('uses Stoka effective page permissions instead of role-only navigation', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'inventory')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({
          user: {
            ...adminUser,
            modulePermissions: {
              mode: 'role-defaults-plus-overrides',
              role: 'admin',
              locked: false,
              defaultPermissionKeys: [],
              overrides: { allow: [], deny: [] },
              effectivePermissionKeys: ['entry.inventory.read'],
            },
          },
        })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '库存与在途' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '库存与在途' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '全盘透视' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '系统设置' })).not.toBeInTheDocument()
  })

  it('saves ordered personal customer preferences and opens the default group without relogin', async () => {
    window.history.replaceState(null, '', '?view=settings&section=preferences')
    const requests: Array<{ url: string; init?: RequestInit }> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })
      if (url === '/api/me') return jsonResponse({ user: {
        ...plannerUser, defaultCustomerId: 'CUST-001', defaultAllCustomers: false,
        defaultManagedCustomerIds: ['CUST-001'], defaultCustomerIds: null, responsibleCustomerIds: [],
      } })
      if (url === '/api/customers') return rowsResponse([
        { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' },
        { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
      ])
      if (url === '/api/user-preferences/customer-directory') return rowsResponse([{
        userId: 'USER-COLLEAGUE', displayName: '同事', status: 'active', isCurrentUser: false,
        responsibleCustomers: [], defaultCustomers: [], defaultAllCustomers: true, updatedAt: null,
      }])
      if (url === '/api/user-preferences/customer-workspace' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as {
          responsibleCustomerIds: string[]; defaultCustomerIds: string[]; defaultAllCustomers: boolean
        }
        return jsonResponse({
          ...body, userId: 'USER-PLANNER', defaultCustomerId: body.defaultCustomerIds[0] ?? null,
          defaultManagedCustomerIds: body.defaultCustomerIds,
          defaultManagedCustomers: body.defaultCustomerIds.map((customerId) => ({
            customerId, customerName: customerId === 'CUST-001' ? '塔斯汀' : '正新鸡排',
          })),
        })
      }
      return rowsResponse()
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    expect(await screen.findByRole('table', { name: '团队客户配置' })).toHaveTextContent('同事')
    await userEvent.click(screen.getByRole('checkbox', { name: '我负责的客户：正新鸡排' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '我负责的客户：塔斯汀' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '我的默认客户：正新鸡排' }))
    await userEvent.click(within(screen.getByLabelText('我的默认客户')).getByRole('button', { name: '将正新鸡排上移' }))
    await userEvent.click(screen.getByRole('button', { name: '保存个人偏好' }))
    expect(await screen.findByText('个人客户偏好已保存。')).toBeInTheDocument()
    expect(requests).toContainEqual(expect.objectContaining({
      url: '/api/user-preferences/customer-workspace',
      init: expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ responsibleCustomerIds: ['CUST-002', 'CUST-001'], defaultCustomerIds: ['CUST-002', 'CUST-001'], defaultAllCustomers: false }),
      }),
    }))
    await userEvent.click(screen.getByRole('button', { name: '计划与订单' }))
    expect(await screen.findByRole('button', { name: '我的默认客户 · 默认' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '已是默认客户' })).toBeDisabled()
    expect(within(screen.getByRole('group', { name: '客户' })).getAllByRole('button').map((button) => button.textContent)).toEqual([
      '全部客户', '我的默认客户 · 默认', '正新鸡排', '塔斯汀',
    ])
  })

  it('keeps backup management inside system settings and uses distinct SVG navigation icons', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const requests: Array<{ url: string; init?: RequestInit }> = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/backups') {
        if (init?.method === 'POST') {
          return jsonResponse({ row: { id: 'BACKUP-NEW', status: 'completed' } }, 201)
        }
        return rowsResponse([
          {
            id: 'BACKUP-1',
            file_name: 'stoka-backup.json',
            file_size_bytes: '2048',
            backup_type: 'manual',
            status: 'completed',
            created_at: '2026-05-01T08:00:00.000Z',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    expect(screen.queryByRole('button', { name: '备份管理' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '备份管理' })).toBeInTheDocument()
    expect(await screen.findByText('stoka-backup.json')).toBeInTheDocument()

    expect(screen.getByRole('button', { name: '系统设置' }).querySelector('svg')).toHaveClass('lucide-cog')
    expect(screen.getByRole('button', { name: '操作日志' }).querySelector('svg')).toHaveClass('lucide-file-clock')

    await userEvent.click(screen.getByRole('button', { name: '立即备份' }))

    await waitFor(() => {
      expect(requests).toContainEqual(
        expect.objectContaining({
          url: '/api/backups',
          init: expect.objectContaining({ method: 'POST' }),
        }),
      )
    })
  })

  it('uses the unified shell tokens and mobile top menu instead of a full-width mobile sidebar', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    expect(appStyles).toContain('--sidebar-width: 184px;')
    expect(appStyles).toContain('--sidebar-collapsed-width: 72px;')
    expect(appStyles).toContain('grid-template-columns: var(--sidebar-width) minmax(0, 1fr);')
    expect(appStyles).toContain('@media (min-width: 1024px)')
    expect(appStyles).toContain('height: 100dvh;')
    expect(appStyles).toContain('overflow: hidden;')
    expect(appStyles).toContain('overflow-y: auto;')
    expect(appStyles).toContain('overscroll-behavior: contain;')
    expect(appStyles).toContain('@media (max-width: 1023px)')
    expect(appStyles).toContain('.mobile-header')
    expect(appStyles).toContain('.sidebar {\n    display: none;')

    expect(screen.getByRole('button', { name: '打开导航菜单' })).toBeInTheDocument()
  })

  it('keeps the sidebar collapse control centered and visually simple', async () => {
    window.localStorage.setItem('stoka:sidebar', 'collapsed')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      return rowsResponse()
    })

    render(<App />)

    const expandButton = await screen.findByRole('button', { name: '展开导航' })
    expect(expandButton).toHaveClass('sidebar-collapse-button')
    expect(expandButton.querySelector('svg')).toHaveClass('lucide-chevron-right')
    expect(appSource).toContain('<AppShell')
    expect(appSource).not.toContain('ChevronLeft')
    expect(appSource).not.toContain('ChevronRight')

    await userEvent.click(expandButton)

    const collapseButton = screen.getByRole('button', { name: '收起导航' })
    expect(collapseButton).toHaveClass('sidebar-collapse-button')
    expect(collapseButton.querySelector('svg')).toHaveClass('lucide-chevron-left')

    expect(appStyles).toContain('.sidebar-collapse-button')
    expect(appStyles).toContain('width: 34px;')
    expect(appStyles).toContain('height: 34px;')
    expect(appStyles).toContain('.app-shell--collapsed .brand-row')
    expect(appStyles).toContain('grid-template-columns: 1fr;')
    expect(appStyles).toContain('justify-items: center;')
    expect(appStyles).toContain('place-self: center;')
  })

  it('falls back to full matrix when an old localStorage view is saved', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'alerts')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({ calculationRunId: null, periods: [], rows: [] })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '补货清单' })).not.toBeInTheDocument()
  })

  it('frames the workbench around supply decisions and surfaces the urgent replenishment priority', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({
          calculationRunId: 'RUN-SUPPLY',
          periods: [
            { key: 'this_week', label: '本周 (W19)', start: '2026-05-04', end: '2026-05-10' },
            { key: 'next_week', label: '下周 (W20)', start: '2026-05-11', end: '2026-05-17' },
          ],
          rows: [
            {
              rowKey: 'WH-1::SKU-001',
              labelPrimary: '广州黄埔仓',
              labelSecondary: '土维艺起酥油',
              warehouseId: 'WH-1',
              productId: 'SKU-001',
              cells: {
                this_week: {
                  periodKey: 'this_week',
                  periodLabel: '本周 (W19)',
                  periodStart: '2026-05-04',
                  periodEnd: '2026-05-10',
                  lens: 'warehouse_product',
                  rowKey: 'WH-1::SKU-001',
                  warehouseId: 'WH-1',
                  productId: 'SKU-001',
                  requiredQtyTon: '500.000',
                  allocatedQtyTon: '380.000',
                  shortageQtyTon: '120.000',
                  coveragePercent: '76.0',
                  openAlertCount: 1,
                  totalAlertCount: 1,
                  status: 'risk',
                },
                next_week: {
                  periodKey: 'next_week',
                  periodLabel: '下周 (W20)',
                  periodStart: '2026-05-11',
                  periodEnd: '2026-05-17',
                  lens: 'warehouse_product',
                  rowKey: 'WH-1::SKU-001',
                  warehouseId: 'WH-1',
                  productId: 'SKU-001',
                  requiredQtyTon: '0.000',
                  allocatedQtyTon: '0.000',
                  shortageQtyTon: '0.000',
                  coveragePercent: '100.0',
                  openAlertCount: 0,
                  totalAlertCount: 0,
                  status: 'none',
                },
              },
            },
          ],
        })
      }

      if (isShortageWorklistListUrl(url)) {
        return jsonResponse({
          rows: [
            {
              id: 'SHORT-1',
              demandId: 'PLAN-SPLIT-1',
              customerId: 'CUST-001',
              warehouseId: 'WH-1',
              productId: 'SKU-001',
              customerName: '塔斯汀',
              warehouseName: '广州黄埔仓',
              productName: '土维艺起酥油',
              demandDate: '2026-05-08',
              requiredQtyTon: '500.000',
              allocatedQtyTon: '380.000',
              shortageQtyTon: '120.000',
              riskLevel: 'P1',
              reason: '当前库存不足',
              suggestedAction: '补充船期安排',
              status: 'open',
              rowKey: 'WH-1::SKU-001',
            },
          ],
        })
      }

      return rowsResponse()
    })

    render(<App />)

    await openWorkbenchOverviewTab()
    const supplySummary = await screen.findByRole('group', { name: '供货概况' })
    await waitFor(() => expect(supplySummary).toHaveTextContent('120 吨缺口'))
    expect(supplySummary).toHaveTextContent('需求 500 吨，预警 1 条')
    expect(screen.queryByRole('table', { name: '周期摘要' })).not.toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '供货矩阵' })).not.toBeInTheDocument()
    expect(screen.queryByText('大数字：覆盖率/缺口 · 明细：需求 / 已供 / 预警')).not.toBeInTheDocument()
    const mainNav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(mainNav).queryByRole('button', { name: '供货总览' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '补货队列' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByText('库存信息')).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '库存走势' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '补货清单' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '覆盖看板' })).not.toBeInTheDocument()
    expect(await screen.findByText('客户缺口')).toBeInTheDocument()
    expect(screen.queryByText('每一行=客户+SKU+目标仓+到仓截止的一条缺口；按到仓截止和需安排吨数排序')).not.toBeInTheDocument()
    const priorityPanel = screen.getByText('客户缺口').closest('section') as HTMLElement
    expect(within(priorityPanel).queryByRole('button', { name: /船期安排/ })).not.toBeInTheDocument()
    expect(screen.getAllByText('塔斯汀 / 土维艺起酥油').length).toBeGreaterThan(0)
    expect(within(priorityPanel).getByRole('columnheader', { name: '预计断货周' })).toBeInTheDocument()
    expect(within(priorityPanel).getByText('2026/05/04 当周')).toBeInTheDocument()
    expect(screen.getAllByText('广州黄埔仓').length).toBeGreaterThan(0)
    expect(screen.getAllByText('120 吨').length).toBeGreaterThan(0)
  })

  it('keeps the current session plan model after saving a different default and initializes a new session from that default', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    let persistedDefaultPlanModel: PlanModel = 'daily_linear'
    const requests: Array<{ url: string; init?: RequestInit }> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: { ...adminUser, defaultPlanModel: persistedDefaultPlanModel } })
      }

      if (url === '/api/user-preferences/default-plan-model') {
        persistedDefaultPlanModel = 'iso_week_linear'
        return jsonResponse({ userId: adminUser.id, defaultPlanModel: persistedDefaultPlanModel })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({ calculationRunId: 'RUN-PLAN-MODEL', planModel: 'iso_week_linear', periods: [], rows: [] })
      }

      if (isShortageWorklistListUrl(url)) {
        return jsonResponse({ planModel: 'iso_week_linear', rows: [] })
      }

      return rowsResponse()
    })

    const mounted = render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '计划口径：日线性' })).toHaveAttribute('aria-expanded', 'false')

    await userEvent.click(screen.getByRole('button', { name: '计划口径：日线性' }))
    expect(screen.getByRole('menu', { name: '计划口径选项' })).toBeInTheDocument()
    expect(screen.getByRole('menuitemradio', { name: '日线性' })).toHaveAttribute('aria-checked', 'true')

    await userEvent.click(screen.getByRole('menuitemradio', { name: '日线性' }))

    await waitFor(() => {
      expect(requests.some((request) => request.url.startsWith('/api/user-preferences/default-plan-model'))).toBe(false)
      expect(requests.some((request) => request.url.includes('/api/inspection/full-matrix') && request.url.includes('planModel=daily_linear'))).toBe(true)
    })
    expect(screen.getByRole('button', { name: '计划口径：日线性' })).toHaveAttribute('aria-expanded', 'false')

    await userEvent.click(screen.getByRole('button', { name: '系统设置' }))
    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('combobox', { name: '默认计划口径' }))
    await userEvent.click(screen.getByRole('option', { name: '周线性' }))
    await userEvent.click(screen.getByRole('button', { name: '保存默认口径' }))

    await waitFor(() => expect(requests).toContainEqual(expect.objectContaining({
      url: '/api/user-preferences/default-plan-model',
      init: expect.objectContaining({ method: 'PUT', body: JSON.stringify({ planModel: 'iso_week_linear' }) }),
    })))

    await userEvent.click(screen.getByRole('button', { name: '全盘透视' }))
    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '计划口径：日线性' })).toBeInTheDocument()
    expect(scrollTo).not.toHaveBeenCalled()

    mounted.unmount()
    render(<App />)
    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '计划口径：周线性' })).toBeInTheDocument()
  })

  it('explains overview metrics and opens warning details from the supply overview', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'coverage_board')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({
          calculationRunId: 'RUN-SUPPLY',
          periods: [
            { key: 'this_week', label: '本周 (W19)', start: '2026-05-04', end: '2026-05-10' },
          ],
          rows: [
            {
              rowKey: 'WH-1::SKU-001',
              labelPrimary: '广州黄埔仓',
              labelSecondary: '土维艺起酥油',
              warehouseId: 'WH-1',
              productId: 'SKU-001',
              cells: {
                this_week: {
                  periodKey: 'this_week',
                  periodLabel: '本周 (W19)',
                  periodStart: '2026-05-04',
                  periodEnd: '2026-05-10',
                  lens: 'warehouse_product',
                  rowKey: 'WH-1::SKU-001',
                  warehouseId: 'WH-1',
                  productId: 'SKU-001',
                  requiredQtyTon: '500.000',
                  allocatedQtyTon: '380.000',
                  shortageQtyTon: '120.000',
                  coveragePercent: '76.0',
                  openAlertCount: 1,
                  totalAlertCount: 1,
                  status: 'risk',
                },
              },
            },
          ],
        })
      }

      if (isShortageWorklistListUrl(url)) {
        return jsonResponse({
          rows: [
            {
              id: 'SHORT-1',
              demandId: 'PLAN-SPLIT-1',
              customerId: 'CUST-001',
              warehouseId: 'WH-1',
              productId: 'SKU-001',
              customerName: '塔斯汀',
              warehouseName: '广州黄埔仓',
              productName: '土维艺起酥油',
              demandDate: '2026-05-08',
              requiredQtyTon: '500.000',
              allocatedQtyTon: '380.000',
              shortageQtyTon: '120.000',
              riskLevel: 'P1',
              reason: '当前库存不足',
              suggestedAction: '补充船期安排',
              status: 'open',
              rowKey: 'CUST-001::SKU-001',
            },
          ],
        })
      }

      if (url.startsWith('/api/coverage/period-detail?lens=warehouse_product&periodKey=this_week&from=2026-05-04&to=2026-05-10')) {
        return jsonResponse({
          period: { key: 'this_week', label: '本周 (W19)', start: '2026-05-04', end: '2026-05-10' },
          demands: [
            {
              source_demand_id: 'PLAN-SPLIT-1:2026-05-08',
              customer_name: '塔斯汀',
              product_name: '土维艺起酥油',
              warehouse_name: '广州黄埔仓',
              demand_date: '2026-05-08',
              quantity_ton: '500.000',
            },
          ],
          shortages: [
            {
              id: 'SHORT-1',
              customer_name: '塔斯汀',
              product_name: '土维艺起酥油',
              warehouse_name: '广州黄埔仓',
              demand_date: '2026-05-08',
              shortage_qty_ton: '120.000',
              reason: '当前库存不足',
              risk_level: 'P1',
            },
          ],
          alerts: [
            {
              id: 'ALERT-1',
              alert_type: 'order_coverage_shortage',
              risk_level: 'P1',
              customer_name: '塔斯汀',
              product_name: '土维艺起酥油',
              warehouse_name: '广州黄埔仓',
              affected_date: '2026-05-08',
              affected_qty_ton: '120.000',
              reason: '订单覆盖不足',
            },
          ],
          allocations: [],
          replenishmentRequirements: [],
        })
      }

      return rowsResponse()
    })

    render(<App />)

    await openWorkbenchOverviewTab()
    const summary = await screen.findByRole('group', { name: '供货概况' })
    expect(summary).toHaveTextContent('缺口 120 吨')

    await userEvent.click(screen.getByRole('button', { name: /本周供货.*120 吨缺口/ }))

    expect(await screen.findByRole('dialog', { name: '覆盖率明细' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '缺口明细' })).toBeInTheDocument()
    expect(screen.getAllByText('订单覆盖不足').length).toBeGreaterThan(0)
    expect(screen.getAllByText('广州黄埔仓').length).toBeGreaterThan(0)
    expect(screen.getAllByText('2026/05/08').length).toBeGreaterThan(0)
  })

  it('scopes replenishment summary cards to the visible supply overview period', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'coverage_board')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({
          calculationRunId: 'RUN-SUPPLY',
          periods: [
            { key: 'this_month', label: '本月 (2026年5月)', start: '2026-05-01', end: '2026-05-31' },
          ],
          rows: [{ rowKey: 'WH-1::SKU-001', cells: { this_month: { requiredQtyTon: '10', allocatedQtyTon: '10', shortageQtyTon: '0', openAlertCount: 0, forecastKnown: true } } }],
        })
      }

      if (isShortageWorklistListUrl(url)) {
        return jsonResponse({
          rows: [
            {
              id: 'SHORT-NEXT-WEEK',
              demandId: 'PLAN-SPLIT-2',
              customerId: 'CUST-001',
              warehouseId: 'WH-1',
              productId: 'SKU-001',
              customerName: '塔斯汀',
              warehouseName: '广州黄埔仓',
              productName: '土维艺起酥油',
              demandDate: '2026-06-01',
              requiredQtyTon: '260.000',
              allocatedQtyTon: '100.000',
              shortageQtyTon: '160.000',
              riskLevel: 'P2',
              reason: '船期安排不足',
              suggestedAction: '安排下周船期',
              status: 'open',
              rowKey: 'CUST-001::SKU-001',
            },
          ],
        })
      }

      if (url.startsWith('/api/coverage/period-detail?lens=warehouse_product&periodKey=this_month&from=2026-05-01&to=2026-05-31')) {
        return jsonResponse({
          lens: 'warehouse_product',
          period: { key: 'this_month', label: '本月 (2026年5月)', start: '2026-05-01', end: '2026-05-31' },
          demands: [],
          shortages: [],
          alerts: [],
          allocations: [],
          replenishmentRequirements: [],
        })
      }

      return rowsResponse()
    })

    render(<App />)

    await openWorkbenchOverviewTab()
    expect(screen.queryByText('2026/06/01 当周')).not.toBeInTheDocument()
    const monthSummary = screen.getByRole('button', { name: /本月供货/ })
    expect(monthSummary).toHaveTextContent('预警 0 条')

    await userEvent.click(monthSummary)

    expect((await screen.findAllByRole('heading', { name: '缺口明细' })).length).toBeGreaterThan(0)
    expect(screen.getAllByText('当前周期没有缺口').length).toBeGreaterThan(0)
  })

  it('shows warehouse-level demand and shortage details from the overview period summary', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'coverage_board')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({
          calculationRunId: 'RUN-SUPPLY',
          periods: [
            { key: 'this_week', label: '本周 (W19)', start: '2026-05-04', end: '2026-05-10' },
          ],
          rows: [
            {
              rowKey: 'WH-1::SKU-001',
              labelPrimary: '广州黄埔仓',
              labelSecondary: '土维艺起酥油',
              warehouseId: 'WH-1',
              productId: 'SKU-001',
              cells: {
                this_week: {
                  periodKey: 'this_week',
                  periodLabel: '本周 (W19)',
                  periodStart: '2026-05-04',
                  periodEnd: '2026-05-10',
                  lens: 'warehouse_product',
                  rowKey: 'WH-1::SKU-001',
                  warehouseId: 'WH-1',
                  productId: 'SKU-001',
                  requiredQtyTon: '500.000',
                  allocatedQtyTon: '380.000',
                  shortageQtyTon: '120.000',
                  coveragePercent: '76.0',
                  openAlertCount: 1,
                  totalAlertCount: 1,
                  status: 'risk',
                },
              },
            },
          ],
        })
      }

      if (isShortageWorklistListUrl(url)) {
        return jsonResponse({ rows: [] })
      }

      if (url.startsWith('/api/coverage/period-detail?lens=warehouse_product&periodKey=this_week&from=2026-05-04&to=2026-05-10')) {
        return jsonResponse({
          lens: 'warehouse_product',
          period: { key: 'this_week', label: '本周 (W19)', start: '2026-05-04', end: '2026-05-10' },
          context: {
            customerId: null,
            warehouseId: 'WH-1',
            productId: 'SKU-001',
            customerName: null,
            warehouseName: '广州黄埔仓',
            productName: '土维艺起酥油',
          },
          demands: [
            {
              source_demand_id: 'PLAN-SPLIT-1:2026-05-08',
              customer_name: '塔斯汀',
              product_name: '土维艺起酥油',
              warehouse_name: '广州黄埔仓',
              demand_date: '2026-05-08',
              quantity_ton: '500.000',
            },
          ],
          shortages: [
            {
              id: 'SHORT-1',
              customer_name: '塔斯汀',
              product_name: '土维艺起酥油',
              warehouse_name: '广州黄埔仓',
              demand_date: '2026-05-08',
              shortage_qty_ton: '120.000',
              risk_level: 'P1',
              reason: '当前库存不足',
            },
          ],
          alerts: [
            {
              id: 'ALERT-1',
              alert_type: 'order_coverage_shortage',
              risk_level: 'P1',
              customer_name: '塔斯汀',
              product_name: '土维艺起酥油',
              warehouse_name: '广州黄埔仓',
              affected_date: '2026-05-08',
              affected_qty_ton: '120.000',
              reason: '订单覆盖不足',
            },
          ],
          allocations: [
            {
              id: 'ALLOC-1',
              warehouse_name: '广州黄埔仓',
              available_date: '2026-05-06',
              allocated_qty_ton: '380.000',
              source_type: 'inventory',
            },
          ],
          replenishmentRequirements: [],
        })
      }

      return rowsResponse()
    })

    render(<App />)

    await openWorkbenchOverviewTab()
    await userEvent.click(await screen.findByRole('button', { name: /本周供货.*120 吨缺口/ }))

    expect(await screen.findByRole('dialog', { name: '覆盖率明细' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '需求明细' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '缺口明细' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '已覆盖来源' })).toBeInTheDocument()
    expect(screen.getAllByText('广州黄埔仓').length).toBeGreaterThan(0)
    expect(screen.getByText('当前库存不足')).toBeInTheDocument()
  })

  it('shows replenishment handling as the single worklist entry', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'shortage_worklist')
    const worklistRow = {
      id: 'SHORT-1',
      demandId: 'PLAN-SPLIT-1',
      customerId: 'CUST-1',
      warehouseId: 'WH-1',
      productId: 'PROD-1',
      customerName: '塔斯汀',
      warehouseName: '华南仓',
      productName: '土维艺起酥油',
      demandDate: '2026-05-10',
      requiredQtyTon: '100.000',
      allocatedQtyTon: '40.000',
      shortageQtyTon: '60.000',
      riskLevel: 'P1',
      reason: '当前库存不足',
      suggestedAction: '补充船期安排',
      owner: '计划部',
      status: 'open',
      rowKey: 'CUST-1::PROD-1',
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (isShortageWorklistListUrl(url)) {
        return jsonResponse({
          rows: [worklistRow],
        })
      }

      if (url === '/api/shortage-worklist/SHORT-1' && init?.method === 'PATCH') {
        return jsonResponse({
          row: {
            ...worklistRow,
            ...(JSON.parse(String(init.body)) as Record<string, unknown>),
          },
        })
      }

      if (url.startsWith('/api/coverage/drill')) {
        return jsonResponse({ allocations: [], alerts: [], replenishmentRequirements: [] })
      }

      return rowsResponse()
    })
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('tab', { name: '总览' })).toHaveAttribute('aria-selected', 'true')
    const mainNav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(mainNav).queryByRole('button', { name: '补货队列' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByText('库存信息')).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '库存走势' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '补货清单' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '建议总览' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '分配建议' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '缺口列表' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '预警中心' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '结果工作区' })).not.toBeInTheDocument()
    expect(await screen.findByText('土维艺起酥油')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /负责人/ })).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '负责人' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '处理状态' })).toBeInTheDocument()
    expect(screen.getByText('计划部')).toBeInTheDocument()
    expect(screen.getByText('待处理')).toBeInTheDocument()
    expect(screen.queryByText('下一步动作')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '看原因' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '筛选条件' })).not.toBeInTheDocument()
    const priorityTable = screen.getByRole('table', { name: '补货优先级' })
    expect(within(priorityTable).getByRole('button', { name: /到仓截止↑/ })).toBeInTheDocument()
    expect(within(priorityTable).getByRole('button', { name: '到仓截止筛选' })).toBeInTheDocument()
    expect(within(priorityTable).getByRole('button', { name: '客户筛选' })).toBeInTheDocument()
    expect(within(priorityTable).queryByRole('button', { name: '状态筛选' })).not.toBeInTheDocument()
    expect(within(priorityTable).queryByRole('button', { name: '风险筛选' })).not.toBeInTheDocument()
    expect(within(priorityTable).queryByRole('columnheader', { name: '风险' })).not.toBeInTheDocument()
    expect(within(priorityTable).getByRole('columnheader', { name: '处理状态' })).toBeInTheDocument()
    expect(screen.queryByText('P0紧急缺口')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /状态 塔斯汀 土维艺起酥油/i })).not.toBeInTheDocument()
    expect(within(priorityTable).getByRole('button', { name: '编辑 塔斯汀 土维艺起酥油' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '排序优先级 1 到仓截止 升序，拖动调整顺序' })).toBeInTheDocument()
    expect(screen.getAllByText('到仓截止').length).toBeGreaterThan(0)
    expect(screen.getAllByText('需安排吨数').length).toBeGreaterThan(0)

    await user.click(screen.getByText('土维艺起酥油'))
    const suggestionPanel = (await screen.findByRole('heading', { name: /安排建议：塔斯汀/ })).closest('section') as HTMLElement
    expect(screen.getByText(/补充船期安排/)).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '已覆盖来源' })).toBeInTheDocument()
    expect(within(suggestionPanel).queryByText('风险')).not.toBeInTheDocument()
    expect(within(suggestionPanel).queryByText('P1')).not.toBeInTheDocument()

    await user.click(within(suggestionPanel).getByRole('button', { name: '库存与在途' }))
    expect(await screen.findByRole('heading', { name: '库存与在途' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '周度到港' })).toBeInTheDocument()
    expect(screen.getByText(/暂无周度到港数据/)).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/shortage-worklist/SHORT-1',
      expect.objectContaining({ method: 'PATCH' }),
    )
  })

  it('lets shipment planners open replenishment recommendations without loading restricted modules', async () => {
    window.localStorage.setItem('stoka:active-view:USER-SHIPPER', 'shortage_worklist')
    const requests: string[] = []
    const worklistRow = {
      id: 'SHORT-SHIPPER-1',
      demandId: 'PLAN-SPLIT-1',
      customerId: 'CUST-1',
      warehouseId: 'WH-1',
      productId: 'PROD-1',
      customerName: '塔斯汀',
      warehouseName: '华南仓',
      productName: '土维艺起酥油',
      demandDate: '2026-05-10',
      requiredQtyTon: '100.000',
      allocatedQtyTon: '40.000',
      shortageQtyTon: '60.000',
      riskLevel: 'P1',
      reason: '当前库存不足',
      suggestedAction: '补充船期安排',
      owner: '计划部',
      status: 'open',
      rowKey: 'CUST-1::PROD-1',
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requests.push(url)

      if (url === '/api/me') {
        return jsonResponse({
          user: {
            id: 'USER-SHIPPER',
            username: 'KPNSG',
            displayName: '船期计划员',
            role: 'upstream_singapore',
          },
        })
      }

      if (isShortageWorklistListUrl(url)) {
        return jsonResponse({ rows: [worklistRow] })
      }

      if (url.startsWith('/api/coverage/drill')) {
        return jsonResponse({ allocations: [], alerts: [], replenishmentRequirements: [] })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('tab', { name: '总览' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: '补货处理' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '矩阵' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '供需明细表' })).not.toBeInTheDocument()
    const mainNav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(mainNav).queryByRole('button', { name: '补货队列' })).not.toBeInTheDocument()
    expect(within(mainNav).getByRole('button', { name: '库存与在途' })).toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '供货总览' })).not.toBeInTheDocument()
    expect(await screen.findByText('土维艺起酥油')).toBeInTheDocument()

    await userEvent.click(screen.getByText('土维艺起酥油'))
    const suggestionPanel = (await screen.findByRole('heading', { name: /安排建议：塔斯汀/ })).closest('section') as HTMLElement
    expect(within(suggestionPanel).queryByRole('button', { name: 'SKU 时间线' })).not.toBeInTheDocument()
    expect(within(suggestionPanel).getByRole('button', { name: '库存与在途' })).toBeInTheDocument()

    const priorityTable = screen.getByRole('table', { name: '补货优先级' })
    await userEvent.click(within(priorityTable).getByRole('button', { name: '客户筛选' }))
    expect(within(await screen.findByRole('dialog', { name: '客户筛选选单' })).getByRole('option', { name: '塔斯汀' })).toBeInTheDocument()

    expect(requests.some((url) => isShortageWorklistListUrl(url))).toBe(true)
    expect(requests).not.toContain('/api/customers')
    expect(requests).not.toContain('/api/product-customer-bindings')
    expect(requests).not.toContain('/api/customer-plans')
    expect(requests).not.toContain('/api/customer-orders')
    expect(requests).not.toContain('/api/inventories')
  })

  it('lets shipment planners schedule shipments without inventory-entry controls', async () => {
    window.localStorage.setItem('stoka:active-view:USER-SHIPPER', 'shipments')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({
          user: {
            id: 'USER-SHIPPER',
            username: 'KPNSG',
            displayName: '船期计划员',
            role: 'upstream_singapore',
          },
        })
      }

      if (url === '/api/shipments') {
        return jsonResponse({
          rows: [{
            id: 'SHIPLINE-ROLE-001',
            snapshot_id: 'SHIPSNAP-ROLE-001',
            product_id: 'SKU-001',
            target_warehouse_id: 'WH-001',
            quantity_ton: '16.000',
            schedule_year: 2026,
            schedule_week: 23,
            available_date: '2026-06-07',
            product_name: '土维艺起酥油',
            warehouse_name: '上海仓',
            snapshot_date: '2026-06-01',
          }],
        })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '库存与在途' })).toBeInTheDocument()
    expect(within(screen.getByRole('banner')).getByText('库存与在途')).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '库存与在途' })).toHaveClass('nav-item--active')
    expect(screen.getByRole('row', { name: /土维艺起酥油.*2026 年第 23 周/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传库存与在途' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增船期安排' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '直接录入库存' })).not.toBeInTheDocument()
  })

  it('shows a session expired modal with a login link when an api call returns 401', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '登录已过期' })).not.toBeInTheDocument()

    fetchMock.mockImplementation(async () => jsonResponse({ message: '请先登录 PassAuth' }, 401))
    await act(async () => {
      await requestJson('/api/parameters').catch(() => undefined)
    })

    const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
    expect(dialog).toHaveTextContent('登录已过期，可能因超过 1 小时没有操作或已在其他标签页退出')
    expect(within(dialog).getByRole('link', { name: '重新登录' })).toHaveAttribute('href', '/trada/login?next=/trada/stoka/')
  })

  it('locks cached Stoka pages after 1 hour idle and blocks page actions', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input)

        if (url === '/api/me') {
          return jsonResponse({ user: adminUser })
        }

        return rowsResponse()
      })

      render(<App />)

      expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(60 * 60 * 1000)
      })

      const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
      expect(dialog).toHaveTextContent('登录已过期，可能因超过 1 小时没有操作或已在其他标签页退出')

      const requestCountBeforeClick = fetchMock.mock.calls.length
      fireEvent.click(screen.getByRole('tab', { name: '总览' }))

      expect(screen.getByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
      expect(screen.queryByRole('tab', { name: '总览' })).not.toHaveAttribute('aria-selected', 'true')
      expect(fetchMock.mock.calls).toHaveLength(requestCountBeforeClick)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops PassAuth keepalive immediately after logout starts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input)

        if (url === '/api/me') {
          return jsonResponse({ user: adminUser })
        }

        if (url === '/trada/passauth/api/auth/me') {
          return jsonResponse({ account: { username: adminUser.username } })
        }

        if ((url === '/api/auth/logout' || url === '/trada/passauth/api/auth/logout') && init?.method === 'POST') {
          return new Promise<Response>(() => undefined)
        }

        return rowsResponse()
      })

      render(<App />)

      expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
      await act(async () => undefined)

      const moduleKeepAliveCalls = () => fetchMock.mock.calls.filter(([input]) => String(input) === '/api/me').length
      const passAuthKeepAliveCalls = () =>
        fetchMock.mock.calls.filter(([input]) => String(input) === '/trada/passauth/api/auth/me').length
      const initialModuleKeepAliveCalls = moduleKeepAliveCalls()

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000)
      })
      expect(moduleKeepAliveCalls()).toBe(initialModuleKeepAliveCalls + 1)
      expect(passAuthKeepAliveCalls()).toBe(1)

      fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: '退出' }))
      })

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000)
      })
      expect(moduleKeepAliveCalls()).toBe(initialModuleKeepAliveCalls + 1)
      expect(passAuthKeepAliveCalls()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps supply analysis views in the workbench without embedding calculation history in the supply overview', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({ calculationRunId: null, periods: [], rows: [] })
      }

      if (url === '/api/calculation-history') {
        return jsonResponse({
          rows: [
            {
              id: 'RUN-LATEST',
              createdAt: '2026-05-09T10:00:00.000Z',
              pinned: false,
              summary: { coveragePercent: '80.0', shortageQtyTon: '12.000', openAlerts: 1 },
            },
            {
              id: 'RUN-BASELINE',
              createdAt: '2026-05-08T10:00:00.000Z',
              pinned: false,
              summary: { coveragePercent: '70.0', shortageQtyTon: '20.000', openAlerts: 2 },
            },
          ],
        })
      }

      if (url === '/api/calculation-history/diff?baseline=RUN-BASELINE&target=RUN-LATEST') {
        return jsonResponse({ baseline: 'RUN-BASELINE', target: 'RUN-LATEST', rows: [] })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    const mainNav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(mainNav).queryByRole('button', { name: '供货总览' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '补货队列' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByText('库存信息')).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '库存走势' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '总览' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '矩阵' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: '补货处理' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '补货清单' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByText('分析处理')).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '计算历史' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('批次列表')).not.toBeInTheDocument())
  })

  it('shows warehouse inventory in the overview instead of a separate workbench tab', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url.startsWith('/api/warehouse-inventory/overview')) {
        return jsonResponse({
          today: '2026-06-09',
          horizonEnd: '2026-09-07',
          summary: {
            currentShortageCount: 0,
            futureShortageCount: 1,
            okCount: 0,
            currentShortageQtyTon: '0.000',
            futureShortageQtyTon: '60.000',
            earliestShortageDate: '2026-06-20',
            affectedCustomerCount: 1,
          },
          pools: [{
            id: 'WH-001::起酥油',
            warehouseId: 'WH-001',
            warehouseCode: 'WH-001',
            warehouseName: '上海仓',
            productFamily: '起酥油',
            productIds: ['SKU-001', 'SKU-002'],
            productLabels: ['土维艺起酥油 / SKU-001', '紫维艺起酥油 / SKU-002'],
            acceptedCoverageProductIds: ['SKU-001', 'SKU-002'],
            acceptedCoverageProductLabels: ['土维艺起酥油 / SKU-001', '紫维艺起酥油 / SKU-002'],
            currentInventoryQtyTon: '180.000',
            futureInboundQtyTon: '0.000',
            currentShortageQtyTon: '0.000',
            futureShortageQtyTon: '60.000',
            nearestShortageDate: '2026-06-20',
            riskLevel: 'warning',
            acceptedCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }],
            demandCustomers: [{
              customerId: 'CUST-001',
              customerName: '塔斯汀',
              requiredQtyTon: '120.000',
              allocatedQtyTon: '60.000',
              shortageQtyTon: '60.000',
              nearestShortageDate: '2026-06-20',
              acceptedProductIds: ['SKU-001', 'SKU-002'],
            }],
            demandCustomerCount: 1,
            affectedCustomerCount: 1,
            skuRows: [],
            suggestedAction: '2026-06-20前为塔斯汀安排起酥油备选覆盖 SKU 入仓，预计缺口60.000吨。',
          }],
          rows: [
            {
              warehouseId: 'WH-001',
              warehouseCode: 'WH-001',
              warehouseName: '上海仓',
              productId: 'SKU-001',
              productCode: 'SKU-001',
              productName: '土维艺起酥油',
              productFamily: '起酥油',
              currentInventoryQtyTon: '100.000',
              futureInboundQtyTon: '0.000',
              currentShortageQtyTon: '0.000',
              futureShortageQtyTon: '60.000',
              nearestShortageDate: '2026-06-20',
              nearestShortageCustomerId: 'CUST-001',
              nearestShortageCustomerName: '塔斯汀',
              riskLevel: 'warning',
              acceptedCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }],
              demandCustomers: [],
              suggestedAction: '2026-06-20前为塔斯汀补足60.000吨。',
            },
            {
              warehouseId: 'WH-001',
              warehouseCode: 'WH-001',
              warehouseName: '上海仓',
              productId: 'SKU-002',
              productCode: 'SKU-002',
              productName: '紫维艺起酥油',
              productFamily: '起酥油',
              currentInventoryQtyTon: '80.000',
              futureInboundQtyTon: '0.000',
              currentShortageQtyTon: '0.000',
              futureShortageQtyTon: '0.000',
              nearestShortageDate: null,
              nearestShortageCustomerId: null,
              nearestShortageCustomerName: null,
              riskLevel: 'ok',
              acceptedCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }],
              demandCustomers: [],
              suggestedAction: '当前至预测窗口内库存满足已录入客户计划。',
            },
          ],
        })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: '总览' }))
    expect(screen.getByRole('tab', { name: '总览' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: '仓库产品池' })).not.toBeInTheDocument()
  })

  it.each([
    'result',
    'allocations',
    'shortages',
    'weekly_matrix',
    'snapshot_diff',
    'quotas',
  ])('ignores retired page %s and opens the coverage board', async (storedView) => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', storedView)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({ calculationRunId: null, periods: [], rows: [] })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
  })

  it('requires confirmation then performs ordered logout and returns to PassAuth after restoring a backup', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const user = userEvent.setup()
    const requests: Array<{ url: string; init?: RequestInit }> = []
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('取消')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/backups/BACKUP-1/restore' && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'RESTORE-1', status: 'completed' } })
      }

      if (url === '/api/backups') {
        return rowsResponse([
          {
            id: 'BACKUP-1',
            file_name: 'stoka-backup.json',
            file_size_bytes: '2048',
            backup_type: 'manual',
            status: 'completed',
            created_at: '2026-05-01T08:00:00.000Z',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    await user.click(await screen.findByRole('button', { name: '恢复' }))

    expect(prompt).not.toHaveBeenCalled()
    const cancelDialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    expect(within(cancelDialog).getByRole('button', { name: '恢复备份' })).toBeDisabled()
    await user.click(within(cancelDialog).getByRole('button', { name: '取消' }))
    expect(requests.some((request) => request.url === '/api/backups/BACKUP-1/restore')).toBe(false)

    await user.click(screen.getByRole('button', { name: '恢复' }))
    const restoreDialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await user.type(within(restoreDialog).getByRole('textbox'), '确认恢复')
    await user.click(within(restoreDialog).getByRole('button', { name: '恢复备份' }))

    await waitFor(() => {
      expect(requests).toContainEqual(
        expect.objectContaining({
          url: '/api/backups/BACKUP-1/restore',
          init: expect.objectContaining({
            body: JSON.stringify({ confirmation: '确认恢复' }),
            method: 'POST',
          }),
        }),
      )
    })
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(requests
      .filter(({ url }) => [
        '/api/backups/BACKUP-1/restore',
        '/trada/passauth/api/auth/logout',
        '/api/auth/logout',
      ].includes(url))
      .map(({ url }) => url))
      .toEqual([
        '/api/backups/BACKUP-1/restore',
        '/trada/passauth/api/auth/logout',
        '/api/auth/logout',
      ])
  })

  it('hard-gates the restored workspace when PassAuth logout fails and retries the full unfinished sequence', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const user = userEvent.setup()
    const requests: Array<{ url: string; init?: RequestInit }> = []
    let passAuthLogoutAttempts = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/users') return rowsResponse(initialUsers)
      if (url === '/api/backups') {
        return rowsResponse([{
          id: 'BACKUP-1',
          file_name: 'stoka-backup.json',
          file_size_bytes: '2048',
          backup_type: 'manual',
          status: 'completed',
          created_at: '2026-05-01T08:00:00.000Z',
        }])
      }
      if (url === '/api/backups/BACKUP-1/restore' && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'RESTORE-1', status: 'completed' } })
      }
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        return passAuthLogoutAttempts === 1
          ? jsonResponse({ message: 'PassAuth 暂时不可用' }, 503)
          : jsonResponse({ ok: true })
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        return jsonResponse({ ok: true })
      }
      return rowsResponse()
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    const detachedWriteButton = screen.getByRole('button', { name: '立即备份' })
    await user.click(await screen.findByRole('button', { name: '恢复' }))
    const dialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await user.type(within(dialog).getByRole('textbox'), '确认恢复')
    await user.click(within(dialog).getByRole('button', { name: '恢复备份' }))

    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '主导航' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '立即备份' })).not.toBeInTheDocument()
    fireEvent.click(detachedWriteButton)
    expect(requests.filter(({ url, init }) => url === '/api/backups' && init?.method === 'POST')).toEqual([])
    expect(requests.filter(({ url }) => url === '/api/auth/logout')).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: '重试退出并重新登录' }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(requests
      .filter(({ url }) => ['/trada/passauth/api/auth/logout', '/api/auth/logout'].includes(url))
      .map(({ url }) => url))
      .toEqual([
        '/trada/passauth/api/auth/logout',
        '/trada/passauth/api/auth/logout',
        '/api/auth/logout',
      ])
  })

  it('enters the restore hard gate when the server rejects a write even without a browser marker', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const user = userEvent.setup()
    const requestOrder: string[] = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/users') return rowsResponse(initialUsers)
      if (url === '/api/backups' && init?.method === 'POST') {
        requestOrder.push('blocked-write')
        return jsonResponse({
          code: 'STOKA_REAUTH_REQUIRED_AFTER_RESTORE',
          message: '数据恢复后需要重新登录 PassAuth 才能继续修改',
          reauthRequired: true,
        }, 423)
      }
      if (url === '/api/backups') return rowsResponse([])
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        requestOrder.push('passauth-logout')
        return jsonResponse({ message: 'PassAuth 暂时不可用' }, 503)
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        requestOrder.push('local-logout')
        return jsonResponse({ ok: true })
      }
      return appFetchFallback(url)
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    expect(window.localStorage.getItem('stoka:restore-relogin-required:USER-ADMIN')).toBeNull()

    await user.click(await screen.findByRole('button', { name: '立即备份' }))

    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '主导航' })).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('PassAuth 退出失败')
    expect(requestOrder).toEqual(['blocked-write', 'passauth-logout'])
    expect(window.localStorage.getItem('stoka:restore-relogin-required:USER-ADMIN'))
      .toBe(JSON.stringify({ version: 2 }))
  })

  it('starts only one ordered logout when concurrent writes both receive the restore re-auth response', async () => {
    let passAuthLogoutAttempts = 0
    let resolvePassAuthLogout!: (response: Response) => void
    const pendingPassAuthLogout = new Promise<Response>((resolve) => {
      resolvePassAuthLogout = resolve
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/reauth-one' || url === '/api/reauth-two') {
        return jsonResponse({
          code: 'STOKA_REAUTH_REQUIRED_AFTER_RESTORE',
          message: '数据恢复后需要重新登录 PassAuth 才能继续修改',
          reauthRequired: true,
        }, 423)
      }
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        return pendingPassAuthLogout
      }
      return rowsResponse()
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()

    const writes = [
      requestJson('/api/reauth-one', { method: 'POST' }).catch((error) => error),
      requestJson('/api/reauth-two', { method: 'PATCH' }).catch((error) => error),
    ]
    await waitFor(() => expect(passAuthLogoutAttempts).toBe(1))

    resolvePassAuthLogout(jsonResponse({ message: 'PassAuth 暂时不可用' }, 503))
    await Promise.all(writes)
    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    expect(passAuthLogoutAttempts).toBe(1)
  })

  it('re-runs both logout phases after a remount instead of trusting persisted completion flags', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const user = userEvent.setup()
    const logoutOrder: string[] = []
    let localLogoutAttempts = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/users') return rowsResponse(initialUsers)
      if (url === '/api/backups') {
        return rowsResponse([{
          id: 'BACKUP-1',
          file_name: 'stoka-backup.json',
          file_size_bytes: '2048',
          backup_type: 'manual',
          status: 'completed',
          created_at: '2026-05-01T08:00:00.000Z',
        }])
      }
      if (url === '/api/backups/BACKUP-1/restore' && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'RESTORE-1', status: 'completed' } })
      }
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('passauth')
        return jsonResponse({ ok: true })
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        localLogoutAttempts += 1
        logoutOrder.push('local')
        return localLogoutAttempts === 1
          ? jsonResponse({ message: 'Stoka 暂时不可用' }, 503)
          : jsonResponse({ ok: true })
      }
      return rowsResponse()
    })

    const view = render(<App />)
    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    await user.click(await screen.findByRole('button', { name: '恢复' }))
    const dialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await user.type(within(dialog).getByRole('textbox'), '确认恢复')
    await user.click(within(dialog).getByRole('button', { name: '恢复备份' }))

    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '主导航' })).not.toBeInTheDocument()
    expect(logoutOrder).toEqual(['passauth', 'local'])

    view.unmount()
    render(<App />)
    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '主导航' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '重试退出并重新登录' }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(logoutOrder).toEqual(['passauth', 'local', 'passauth', 'local'])
  })

  it('retries only the unfinished local logout phase within the same mounted session', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const user = userEvent.setup()
    const logoutOrder: string[] = []
    let localLogoutAttempts = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/users') return rowsResponse(initialUsers)
      if (url === '/api/backups') {
        return rowsResponse([{
          id: 'BACKUP-1',
          file_name: 'stoka-backup.json',
          file_size_bytes: '2048',
          backup_type: 'manual',
          status: 'completed',
          created_at: '2026-05-01T08:00:00.000Z',
        }])
      }
      if (url === '/api/backups/BACKUP-1/restore' && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'RESTORE-1', status: 'completed' } })
      }
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('passauth')
        return jsonResponse({ ok: true })
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        localLogoutAttempts += 1
        logoutOrder.push('local')
        return localLogoutAttempts === 1
          ? jsonResponse({ message: 'Stoka 暂时不可用' }, 503)
          : jsonResponse({ ok: true })
      }
      return rowsResponse()
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    await user.click(await screen.findByRole('button', { name: '恢复' }))
    const dialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await user.type(within(dialog).getByRole('textbox'), '确认恢复')
    await user.click(within(dialog).getByRole('button', { name: '恢复备份' }))
    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '重试退出并重新登录' }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(logoutOrder).toEqual(['passauth', 'local', 'local'])
  })

  it.each([
    ['legacy v1', { version: 1, passAuthRevoked: true, localRevoked: true }],
    ['current v2 with client-edited flags', { version: 2, passAuthRevoked: true, localRevoked: true }],
  ] as const)('treats %s persisted completed flags only as a hard-gate marker and calls both logout endpoints', async (_label, marker) => {
    window.localStorage.setItem('stoka:restore-relogin-required:USER-ADMIN', JSON.stringify(marker))
    const user = userEvent.setup()
    const logoutOrder: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('passauth')
        return jsonResponse({ ok: true })
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('local')
        return jsonResponse({ ok: true })
      }
      return rowsResponse()
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重试退出并重新登录' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(logoutOrder).toEqual(['passauth', 'local'])
  })

  it('scopes a persisted restore hard gate to its owning user', async () => {
    window.localStorage.setItem('stoka:restore-relogin-required:USER-A', JSON.stringify({ version: 2 }))
    const otherAdmin = { ...adminUser, id: 'USER-B', username: 'other-admin' }
    const logoutRequests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: otherAdmin })
      if (url.includes('/auth/logout') && init?.method === 'POST') logoutRequests.push(url)
      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '恢复已完成，请重新登录' })).not.toBeInTheDocument()
    expect(logoutRequests).toEqual([])
  })

  it('shows customer supplied products without binding status or customer status clutter', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customer_workbench')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/products') {
        return rowsResponse([
          {
            id: 'SKU-001',
            product_code: 'SKU-001',
            product_name: '土维艺起酥油',
	            product_family: '起酥油系列',
	            specification: '16kg/箱',
	            box_weight_kg: '16.000',
	            box_conversion_rate: '62.500',
	            shelf_life_days: null,
	            min_production_qty: null,
	            status: 'active',
	          },
          {
            id: 'SKU-002',
            product_code: 'SKU-002',
            product_name: '紫维艺起酥油',
            product_family: '起酥油系列',
            specification: '16kg/箱',
            box_weight_kg: '16.000',
	            box_conversion_rate: '62.500',
	            shelf_life_days: null,
	            min_production_qty: null,
	            status: 'inactive',
	          },
        ])
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
	            customer_name: '塔斯汀',
	          },
	        ])
	      }

	      if (url === '/api/product-customer-bindings') {
	        return rowsResponse([
	          { id: 'PCB-ACTIVE', product_id: 'SKU-001', customer_id: 'CUST-001' },
	          { id: 'PCB-STOPPED-PRODUCT', product_id: 'SKU-002', customer_id: 'CUST-001' },
	        ])
	      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '客户管理' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('土维艺起酥油')).toBeChecked())
    expect(screen.queryByLabelText('紫维艺起酥油')).not.toBeInTheDocument()
    expect(screen.queryByText('绑定产品')).not.toBeInTheDocument()
    expect(screen.queryByText('新增供应 SKU')).not.toBeInTheDocument()
    expect(screen.queryByText('启用产品')).not.toBeInTheDocument()
    expect(screen.queryByText('客户状态')).not.toBeInTheDocument()
    expect(screen.queryByText('绑定状态')).not.toBeInTheDocument()
    expect(screen.queryByText('停用')).not.toBeInTheDocument()
  })

  it('does not load retired customer split templates from the shared bootstrap', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customer_workbench')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
            customer_name: '塔斯汀',
            status: 'active',
          },
        ])
      }

      if (url === '/api/warehouses') {
        return rowsResponse([
          {
            id: 'WH-001',
            warehouse_code: 'WH-001',
            warehouse_name: '上海仓',
            port_name: '上海',
            region: '华东',
            warehouse_type: '我方仓库',
            status: 'active',
          },
        ])
      }

      if (url === '/api/customer-plan-split-templates') {
        return rowsResponse([
          {
            id: 'TPL-001',
            customerId: 'CUST-001',
            templateName: '默认模板',
            seasonLabel: null,
            status: 'active',
            lines: [{ warehouseId: 'WH-001', splitRatioPct: '33.33' }],
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '客户管理' })).toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/api/customer-plan-split-templates'))).toBe(false)
    expect(screen.queryByRole('row', { name: /默认模板/ })).not.toBeInTheDocument()
  })

  it('removes local plan management while preserving customer scope and the saved-plan view', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'demands')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
            customer_name: '塔斯汀',
            status: 'active',
          },
        ])
      }

      if (url === '/api/products') {
        return rowsResponse([
          {
            id: 'SKU-001',
            product_code: 'SKU-001',
            product_name: '土维艺起酥油',
            product_family: '起酥油系列',
            specification: '16kg/箱',
            box_weight_kg: '16.000',
            box_conversion_rate: '62.500',
            shelf_life_days: null,
            min_production_qty: null,
            status: 'active',
          },
        ])
      }

      if (url === '/api/product-customer-bindings') {
        return rowsResponse([{ id: 'PCB-TST', product_id: 'SKU-001', customer_id: 'CUST-001' }])
      }

      if (url === '/api/warehouses') {
        return rowsResponse([
          {
            id: 'WH-001',
            warehouse_code: 'WH-001',
            warehouse_name: '上海仓',
            port_name: '上海',
            region: '华东',
            warehouse_type: '我方仓库',
            status: 'active',
          },
        ])
      }

      if (url === '/api/customer-plan-split-templates') {
        return rowsResponse([
          {
            id: 'TPL-TST',
            customerId: 'CUST-001',
            templateName: '默认模板',
            seasonLabel: null,
            status: 'active',
            lines: [{ warehouseId: 'WH-001', splitRatioPct: '100.00' }],
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: '计划与订单' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '操作客户' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: '客户' })).getByRole('button', { name: '塔斯汀' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('heading', { level: 2, name: '已保存计划' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '已保存计划' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /新增计划|编辑计划|管理分摊模板|批量/ })).not.toBeInTheDocument()
  })

  it('keeps shared plan settings global and discards obsolete personal ratios without losing other navigation state', async () => {
    window.history.replaceState(null, '', '/?view=demands&keep=yes&planScenario=%7B%22CUST-001%22%3A%22150%22%7D#anchor')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/customers') return rowsResponse([{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '全局示例客户' }])
      return rowsResponse()
    })
    render(<App />)
    await screen.findByRole('heading', { level: 1, name: '计划与订单' })
    expect(screen.getByLabelText('全局计划工具')).toBeInTheDocument()
    expect(within(screen.getByLabelText('全局计划工具')).getByRole('button', { name: '计划放大' })).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: '计划放大' }))
    expect(await screen.findByRole('dialog', { name: '计划放大设置' })).toBeInTheDocument()
    expect(screen.getAllByRole('dialog', { name: '计划放大设置' })).toHaveLength(1)
    await userEvent.setup().click(screen.getByRole('button', { name: '关闭弹窗' }))
    await userEvent.setup().click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '系统设置' }))
    await screen.findByRole('heading', { level: 1, name: '系统设置' })
    expect(within(screen.getByLabelText('全局计划工具')).getByRole('button', { name: '计划放大' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).has('planScenario')).toBe(false)
    expect(new URLSearchParams(window.location.search).get('keep')).toBe('yes')
    expect(window.location.hash).toBe('#anchor')
  })

  it('opens the unified plan and order workspace from the legacy order bookmark', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'outbound_registration')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: '计划与订单' })).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '计划与订单' })).toHaveClass('nav-item--active')
    expect(screen.getByRole('heading', { name: '已保存计划' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '客户订单记录' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '订单录入' })).not.toBeInTheDocument()
  })

  it('keeps Feishu plan records readable without restoring local plan editing', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'demands')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
            customer_name: '塔斯汀',
            status: 'active',
          },
        ])
      }

      if (url === '/api/products') {
        return rowsResponse([
          {
            id: 'SKU-001',
            product_code: 'SKU-001',
            product_name: '土维艺起酥油',
            product_family: '起酥油系列',
            specification: '16kg/箱',
            box_weight_kg: '16.000',
            box_conversion_rate: '62.500',
            shelf_life_days: null,
            min_production_qty: null,
            status: 'active',
          },
          {
            id: 'SKU-002',
            product_code: 'SKU-002',
            product_name: '紫维艺起酥油',
            product_family: '起酥油系列',
            specification: '16kg/箱',
            box_weight_kg: '16.000',
            box_conversion_rate: '62.500',
            shelf_life_days: null,
            min_production_qty: null,
            status: 'active',
          },
          {
            id: 'SKU-003',
            product_code: 'SKU-003',
            product_name: '同系列不可替代起酥油',
            product_family: '起酥油系列',
            specification: '16kg/箱',
            box_weight_kg: '16.000',
            box_conversion_rate: '62.500',
            shelf_life_days: null,
            min_production_qty: null,
            status: 'active',
          },
        ])
      }

      if (url === '/api/product-customer-bindings') {
        return rowsResponse([
          { id: 'PCB-TST-TWY', product_id: 'SKU-001', customer_id: 'CUST-001', substitute_product_ids: ['SKU-002'] },
          { id: 'PCB-TST-ZWY', product_id: 'SKU-002', customer_id: 'CUST-001', substitute_product_ids: [] },
        ])
      }

      if (url === '/api/warehouses') {
        return rowsResponse([
          {
            id: 'WH-001',
            warehouse_code: 'WH-001',
            warehouse_name: '上海仓',
            port_name: '上海',
            region: '华东',
            warehouse_type: '我方仓库',
            status: 'active',
          },
        ])
      }

      if (url === '/api/plan-amplifications') {
        return rowsResponse([
          {
            id: 'PLAN-TST',
            customerId: 'CUST-001',
            productId: 'SKU-001',
            planStartDate: '2026-06-01',
            planEndDate: '2026-06-30',
            totalQtyTon: '100.000',
            totalBoxQty: 6250,
            source: 'feishu_bitable',
            status: 'active',
            createdBy: null,
            createdAt: '2026-06-09T00:00:00.000Z',
            updatedAt: '2026-06-09T00:00:00.000Z',
            splits: [{
              id: 'SPLIT-TST',
              planId: 'PLAN-TST',
              customerId: 'CUST-001',
              productId: 'SKU-001',
              mappedWarehouseId: 'WH-001',
              warehouseId: 'WH-001',
              splitQtyTon: '100.000',
              splitBoxQty: 6250,
            }],
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: '计划与订单' })).toBeInTheDocument()
    const planTable = screen.getByRole('table', { name: '已保存计划' })
    expect(within(planTable).getByRole('columnheader', { name: '原始计划（吨）' })).toBeInTheDocument()
    expect(within(planTable.closest('.panel') as HTMLElement).getByRole('button', { name: '导出 CSV' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /新增计划|编辑计划|管理分摊模板|批量/ })).not.toBeInTheDocument()
  })

  it('uses direct customer tabs and removes legacy demand mode labels', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customer_workbench')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
            customer_name: '塔斯汀',
            status: 'active',
          },
          {
            id: 'CUST-002',
            customer_code: 'CUST-002',
            customer_name: '正新鸡排',
            status: 'active',
          },
        ])
      }

      if (url === '/api/products') {
        return rowsResponse([
          {
            id: 'SKU-001',
            product_code: 'SKU-001',
            product_name: '土维艺起酥油',
            product_family: '起酥油系列',
            specification: '16kg/箱',
            box_weight_kg: '16.000',
            box_conversion_rate: '62.500',
            shelf_life_days: null,
            min_production_qty: null,
            status: 'active',
          },
        ])
      }

      if (url === '/api/product-customer-bindings') {
        return rowsResponse([
	          { id: 'PCB-TST', product_id: 'SKU-001', customer_id: 'CUST-001' },
	          { id: 'PCB-ZX', product_id: 'SKU-001', customer_id: 'CUST-002' },
	        ])
      }

      if (url === '/api/warehouses') {
        return rowsResponse([
          {
            id: 'WH-001',
            warehouse_code: 'WH-001',
            warehouse_name: '上海仓',
            port_name: '上海',
            region: '华东',
            warehouse_type: '我方仓库',
            status: 'active',
          },
        ])
      }

      if (url === '/api/customer-plan-split-templates') {
        return rowsResponse([
          {
            id: 'TPL-TST',
            customerId: 'CUST-001',
            templateName: '默认模板',
            seasonLabel: null,
            status: 'active',
            lines: [{ warehouseId: 'WH-001', splitRatioPct: '50.00' }],
          },
          {
            id: 'TPL-ZX',
            customerId: 'CUST-002',
            templateName: '默认模板',
            seasonLabel: null,
            status: 'active',
            lines: [{ warehouseId: 'WH-001', splitRatioPct: '100.00' }],
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '客户管理' })).toBeInTheDocument()
    const customerSelector = await screen.findByRole('group', { name: '当前客户' })
    const selectedCustomerTab = await screen.findByRole('button', { name: /^塔斯汀\d+ SKU$/ })
    const selectedCustomerHeading = await screen.findByRole('heading', { name: '塔斯汀' })
    const selectedProductsHeading = await screen.findByRole('heading', { name: '供应产品' })

    expect(screen.queryByRole('heading', { name: '切换客户' })).not.toBeInTheDocument()
    expect(screen.queryByText('需求模式')).not.toBeInTheDocument()
    expect(screen.queryByText('预估 + 精确')).not.toBeInTheDocument()
    expect(screen.queryByText('历史预测 + 人工调整')).not.toBeInTheDocument()
    expect(screen.queryByText(/客户 DC/)).not.toBeInTheDocument()
    expect(screen.queryByText(/启用 DC/)).not.toBeInTheDocument()
    expect(customerSelector).toBeInTheDocument()
    expect(selectedCustomerTab).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('combobox', { name: '当前客户' })).not.toBeInTheDocument()
    expect(selectedCustomerHeading).toBeInTheDocument()
    expect(selectedProductsHeading).toBeInTheDocument()

    expect(screen.queryByRole('list', { name: '客户列表' })).not.toBeInTheDocument()
    const nextCustomerTab = screen.getByRole('button', { name: /^正新鸡排\d+ SKU$/ })
    expect(nextCustomerTab).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(nextCustomerTab)

    expect(await screen.findByRole('heading', { name: '正新鸡排' })).toBeInTheDocument()
    expect(nextCustomerTab).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('tab', { name: '分摊模板' })).not.toBeInTheDocument()
  })

})
