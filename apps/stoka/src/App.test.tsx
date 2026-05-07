import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'

function readCssWithImports(filePath: string, visited = new Set<string>()): string {
  if (visited.has(filePath)) return ''
  visited.add(filePath)
  const css = readFileSync(filePath, 'utf8')
  return css.replace(/@import ['"](.+)['"];/g, (_statement, importPath: string) =>
    readCssWithImports(resolve(dirname(filePath), importPath), visited),
  )
}

const appStyles = readCssWithImports(resolve(__dirname, 'App.css'))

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
  return new Response(JSON.stringify({ rows }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('App account management', () => {
  beforeEach(() => {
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
    window.history.replaceState(null, '', '/stoka/')
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'coverage_board')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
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
    expect(screen.getByRole('link', { name: '使用 PassAuth 登录' })).toHaveAttribute('href', '/login?next=/stoka/')
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument()
    expect(requests).toEqual(['/api/me'])
  })

  it('shows access denied instead of redirecting when PassAuth denies Stoka access', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') {
        return jsonResponse({ message: 'Stoka module access denied' }, 403)
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'Stoka access denied' })).toBeInTheDocument()
    expect(screen.getByText('Stoka module access denied')).toBeInTheDocument()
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

      if (url === '/api/auth/logout' || url === '/passauth/api/auth/logout') {
        return jsonResponse({ ok: true })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '覆盖看板' })).toBeInTheDocument()
    await userEvent.click(screen.getByTitle('退出'))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(requests).toContainEqual(
      expect.objectContaining({
        url: '/passauth/api/auth/logout',
        init: expect.objectContaining({ credentials: 'include', method: 'POST' }),
      }),
    )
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

    expect(await screen.findByRole('heading', { name: '覆盖看板' })).toBeInTheDocument()

    const switcher = container.querySelector('.sidebar-app-switch')
    expect(switcher).not.toBeNull()
    const switcherScope = within(switcher as HTMLElement)

    expect(switcherScope.getByText('Stoka')).toBeInTheDocument()
    expect(switcherScope.getByText('计划')).toBeInTheDocument()
    expect(switcherScope.getByText('FormDesk')).toBeInTheDocument()
    expect(switcherScope.getByText('制单')).toBeInTheDocument()
    expect(switcherScope.getByText('PassAuth')).toBeInTheDocument()
    expect(switcherScope.getByText('账号')).toBeInTheDocument()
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

    expect(await screen.findByRole('heading', { name: '覆盖看板' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    expect(within(footer as HTMLElement).getByText('总览看板')).toBeInTheDocument()
    expect(within(footer as HTMLElement).queryByText('dashboard_viewer')).not.toBeInTheDocument()
  })

  it('uses theme surface tokens for the desktop software switch menu', async () => {
    expect(appStyles).toContain('.sidebar-app-switch__menu')
    expect(appStyles).toContain('background: var(--color-surface);')
    expect(appStyles).toContain('color: var(--color-text);')
    expect(appStyles).toContain('border: 1px solid var(--color-border-medium);')
    expect(appStyles).toContain('background: color-mix(in srgb, var(--color-brand) 12%, var(--color-surface));')
    expect(appStyles).not.toContain('background: color-mix(in srgb, var(--color-sidebar-bg) 92%, black 8%);')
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

    expect(await screen.findByRole('heading', { name: '覆盖看板' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '打开手机菜单' }))

    expect(screen.getByRole('menuitem', { name: 'Stoka 计划' })).toHaveAttribute('href', '/stoka/')
    expect(screen.getByRole('menuitem', { name: 'FormDesk 制单' })).toHaveAttribute('href', '/formdesk/')
    expect(screen.getByRole('menuitem', { name: 'PassAuth 账号' })).toHaveAttribute('href', '/passauth/')
  })

  it('redirects the legacy dashboard view to the coverage board', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'dashboard')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') {
        return jsonResponse({ user: adminUser })
      }
      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '覆盖看板' })).toBeInTheDocument()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('legacy view "dashboard"'))
    expect(window.localStorage.setItem).toHaveBeenCalledWith('stoka:active-view:USER-ADMIN', 'coverage_board')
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

    expect(await screen.findByRole('heading', { name: '覆盖看板' })).toBeInTheDocument()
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

    expect(await screen.findByRole('heading', { name: '覆盖看板' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '操作日志' })).not.toBeInTheDocument()
    expect(requests).not.toContain('/api/operation-logs')
  })

  it('does not turn operation log permission failures into an empty log table', async () => {
    window.localStorage.setItem('stoka:active-view:USER-PLANNER', 'logs')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: plannerUser })
      }

      if (url === '/api/operation-logs') {
        return jsonResponse({ message: '仅管理员或计划员可查看操作日志' }, 403)
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByText('数据加载失败')).toBeInTheDocument()
    expect(screen.getByText('仅管理员或计划员可查看操作日志')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '操作日志' })).not.toBeInTheDocument()
  })

  it('shows PassAuth platform actor snapshots in operation logs when no Stoka user is linked', async () => {
    window.localStorage.setItem('stoka:active-view:USER-PLANNER', 'logs')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: plannerUser })
      }

      if (url === '/api/operation-logs') {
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
    expect(screen.getByText('PassAuth 管理员')).toBeInTheDocument()
  })

  it('splits business parameters from system settings and removes the footer theme toggle', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'parameters')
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

    expect(await screen.findByRole('heading', { name: '参数管理' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '参数管理' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '系统设置' })).toBeInTheDocument()
    expect(screen.queryByText('界面设置')).not.toBeInTheDocument()
    expect(screen.queryByTitle('切换主题')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '系统设置' }))

    expect(screen.getByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '主题' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '松石绿' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '海港蓝' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '暖陶土' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '暗夜' })).not.toBeInTheDocument()
    expect(screen.getByText('主题会按当前账号保存。')).toBeInTheDocument()
    expect(screen.queryByText('业务参数')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '海港蓝' }))

    expect(document.documentElement).toHaveAttribute('data-theme', 'blue')
    expect(window.localStorage.setItem).toHaveBeenCalledWith('stoka-theme:USER-ADMIN', 'blue')
    expect(appStyles).toContain(":root[data-theme='blue']")
    expect(appStyles).toContain(":root[data-theme='clay']")
    expect(appStyles).not.toContain(":root[data-theme='dark']")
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
    expect(screen.queryByRole('button', { name: '备份管理' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '备份管理' })).toBeInTheDocument()
    expect(screen.getByText('stoka-backup.json')).toBeInTheDocument()

    expect(screen.getByRole('button', { name: '参数管理' }).querySelector('svg')).toHaveClass('lucide-sliders-horizontal')
    expect(screen.getByRole('button', { name: '系统设置' }).querySelector('svg')).toHaveClass('lucide-cog')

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
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'parameters')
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

    expect(await screen.findByRole('heading', { name: '参数管理' })).toBeInTheDocument()
    expect(appStyles).toContain('--sidebar-width: 210px;')
    expect(appStyles).toContain('--sidebar-collapsed-width: 72px;')
    expect(appStyles).toContain('grid-template-columns: var(--sidebar-width) minmax(0, 1fr);')
    expect(appStyles).toContain('@media (max-width: 1023px)')
    expect(appStyles).toContain('.mobile-header')
    expect(appStyles).toContain('.sidebar {\n    display: none;')

    expect(screen.getByRole('button', { name: '打开手机菜单' })).toBeInTheDocument()
  })

  it('turns the alert center into a focused risk workspace with filters', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'alerts')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/alerts') {
        return rowsResponse([
          {
            id: 'ALERT-1',
            alert_type: 'current_shortage',
            risk_level: 'P1',
            customer_id: 'CUST-1',
            dc_id: 'DC-1',
            product_id: 'PROD-1',
            affected_qty_ton: '80.000',
            affected_date: '2026-05-02',
            reason: '当前库存不足',
            suggested_action: '补充未来供应',
            status: 'open',
            created_at: '2026-05-02T08:00:00.000Z',
          },
          {
            id: 'ALERT-2',
            alert_type: 'master_data_missing',
            risk_level: 'P2',
            customer_id: 'CUST-2',
            dc_id: 'DC-2',
            product_id: 'PROD-2',
            affected_qty_ton: null,
            affected_date: null,
            reason: '客户 DC 未配置供货仓映射',
            suggested_action: '维护服务大仓',
            status: 'completed',
            created_at: '2026-05-02T09:00:00.000Z',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '结果工作区' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '预警中心' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByText('未处理预警').length).toBeGreaterThan(0)
    expect(screen.getAllByText('高优先级').length).toBeGreaterThan(0)
    expect(screen.getByText('主数据预警')).toBeInTheDocument()
    expect(screen.getByLabelText('风险等级')).toBeInTheDocument()
    expect(screen.getByLabelText('预警类型')).toBeInTheDocument()
    expect(screen.getByLabelText('处理状态')).toBeInTheDocument()

    await userEvent.selectOptions(screen.getByLabelText('风险等级'), 'P1')

    expect(screen.getByText('当前库存不足')).toBeInTheDocument()
    expect(screen.queryByText('客户 DC 未配置供货仓映射')).not.toBeInTheDocument()

    await userEvent.selectOptions(screen.getByLabelText('处理状态'), 'completed')

    expect(screen.getByText('暂无匹配预警')).toBeInTheDocument()
  })

  it('combines suggestion, allocation, shortage, and alert pages into one result workspace', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'result')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/calculation/result') {
        return rowsResponse([
          {
            demandId: 'DEM-1',
            customerName: '塔斯汀',
            dcName: '华南 DC',
            productName: '土维艺起酥油',
            demandDate: '2026-05-10',
            requiredQtyTon: '100.000',
            allocatedQtyTon: '40.000',
            shortageQtyTon: '60.000',
            riskLevel: 'P1',
            reason: '当前库存不足',
            suggestedAction: '补充未来供应',
          },
        ])
      }

      if (url === '/api/allocations') {
        return rowsResponse([
          {
            id: 'ALLOC-1',
            customer_id: 'CUST-1',
            dc_id: 'DC-1',
            product_id: 'PROD-1',
            source_type: 'shipment',
            source_warehouse_id: 'WH-1',
            required_date: '2026-05-10',
            available_date: '2026-05-08',
            allocated_qty_ton: '40.000',
          },
        ])
      }

      if (url === '/api/alerts') {
        return rowsResponse([
          {
            id: 'ALERT-1',
            alert_type: 'current_shortage',
            risk_level: 'P1',
            customer_id: 'CUST-1',
            dc_id: 'DC-1',
            product_id: 'PROD-1',
            affected_qty_ton: '60.000',
            affected_date: '2026-05-10',
            reason: '当前库存不足',
            suggested_action: '补充未来供应',
            status: 'open',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '结果工作区' })).toBeInTheDocument()
    const mainNav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(mainNav).getByRole('button', { name: '结果工作区' })).toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '建议总览' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '分配建议' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '缺口列表' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '预警中心' })).not.toBeInTheDocument()

    expect(screen.getByRole('tab', { name: '缺口与建议' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: '缺口与建议' })).toBeInTheDocument()
    expect(screen.getByText('补充未来供应')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: '分配明细' }))

    expect(screen.getByRole('tabpanel', { name: '分配明细' })).toBeInTheDocument()
    const allocationPanel = screen.getByRole('heading', { name: '库存分配明细' }).closest('section')
    expect(allocationPanel).not.toBeNull()
    expect(within(allocationPanel as HTMLElement).getByText('未来供应')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: '预警中心' }))

    expect(screen.getByRole('tabpanel', { name: '预警中心' })).toBeInTheDocument()
    expect(screen.getByText('预警筛选')).toBeInTheDocument()
    expect(screen.getAllByText('未处理预警').length).toBeGreaterThan(0)
  })

  it.each([
    ['allocations', '分配明细'],
    ['shortages', '缺口与建议'],
    ['alerts', '预警中心'],
  ])('opens the result workspace %s tab when a user had a legacy page saved', async (storedView, tabLabel) => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', storedView)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '结果工作区' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: tabLabel })).toHaveAttribute('aria-selected', 'true')
  })

  it('persists the selected result workspace tab across remounts', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'result')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      return rowsResponse()
    })

    const { unmount } = render(<App />)

    expect(await screen.findByRole('heading', { name: '结果工作区' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: '预警中心' }))
    expect(window.localStorage.setItem).toHaveBeenCalledWith('stoka:result-tab:USER-ADMIN', 'alerts')

    unmount()
    render(<App />)

    expect(await screen.findByRole('heading', { name: '结果工作区' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '预警中心' })).toHaveAttribute('aria-selected', 'true')
  })

  it('requires typed confirmation before restoring a backup from settings', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const requests: Array<{ url: string; init?: RequestInit }> = []
    const prompt = vi.spyOn(window, 'prompt')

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
    prompt.mockReturnValueOnce('取消')
    await userEvent.click(screen.getByRole('button', { name: '恢复' }))

    expect(prompt).toHaveBeenCalledWith(expect.stringContaining('确认恢复'), '')
    expect(requests.some((request) => request.url === '/api/backups/BACKUP-1/restore')).toBe(false)

    prompt.mockReturnValueOnce('确认恢复')
    await userEvent.click(screen.getByRole('button', { name: '恢复' }))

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
  })

  it('shows customer supplied products without binding status or customer status clutter', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customers')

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

    expect(await screen.findByRole('heading', { name: '客户工作台' })).toBeInTheDocument()
    const suppliedRow = screen.getByRole('row', { name: /土维艺起酥油/ })

    expect(within(suppliedRow).getByRole('button', { name: '删除' })).toBeInTheDocument()
    expect(screen.queryByRole('row', { name: /紫维艺起酥油/ })).not.toBeInTheDocument()
    expect(screen.queryByText('绑定产品')).not.toBeInTheDocument()
    expect(screen.queryByText('启用产品')).not.toBeInTheDocument()
    expect(screen.queryByText('客户状态')).not.toBeInTheDocument()
    expect(screen.queryByText('绑定状态')).not.toBeInTheDocument()
    expect(screen.queryByText('停用')).not.toBeInTheDocument()
  })

  it('keeps decimal precision for customer DC percentage fields', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customers')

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

      if (url === '/api/customer-dcs') {
        return rowsResponse([
          {
            id: 'DC-001',
            customer_id: 'CUST-001',
            dc_code: 'DC-001',
            dc_name: '塔斯汀 华东 DC',
            region: '华东',
            safety_stock_ratio: '0.10',
            demand_split_ratio: '33.33',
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

      if (url === '/api/customer-dc-warehouse-routes') {
        return rowsResponse([
          {
            id: 'ROUTE-001',
            customer_id: 'CUST-001',
            dc_id: 'DC-001',
            warehouse_id: 'WH-001',
            route_role: 'default',
            priority: 1,
            transport_days: 2,
            status: 'active',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '客户工作台' })).toBeInTheDocument()
    const dcRow = screen.getAllByRole('row', { name: /华东/ })[0]

    expect(within(dcRow).getByText('0.1')).toBeInTheDocument()
    expect(within(dcRow).getByText('33.33')).toBeInTheDocument()
    expect(within(dcRow).queryByText('33')).not.toBeInTheDocument()
  })

  it('uses the customer list as the selector and removes legacy demand mode labels', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customers')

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

      if (url === '/api/customer-dcs') {
        return rowsResponse([
          {
            id: 'TST-DC-001',
            customer_id: 'CUST-001',
            dc_code: 'TST-DC-001',
            dc_name: '塔斯汀华东 DC',
            region: '华东',
            safety_stock_ratio: '0.10',
            demand_split_ratio: '50',
            status: 'active',
          },
          {
            id: 'ZX-DC-001',
            customer_id: 'CUST-002',
            dc_code: 'ZX-DC-001',
            dc_name: '正新鸡排华东 DC',
            region: '华东',
            safety_stock_ratio: '0.20',
            demand_split_ratio: '100',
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

      if (url === '/api/customer-dc-warehouse-routes') {
        return rowsResponse([
          {
            id: 'ROUTE-TST',
            customer_id: 'CUST-001',
            dc_id: 'TST-DC-001',
            warehouse_id: 'WH-001',
            route_role: 'default',
            priority: 1,
            transport_days: 2,
            status: 'active',
          },
          {
            id: 'ROUTE-ZX',
            customer_id: 'CUST-002',
            dc_id: 'ZX-DC-001',
            warehouse_id: 'WH-001',
            route_role: 'default',
            priority: 1,
            transport_days: 3,
            status: 'active',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '客户工作台' })).toBeInTheDocument()
    const customerListHeading = await screen.findByRole('heading', { name: '客户列表' })
    const selectedConfigHeading = await screen.findByRole('heading', { name: '塔斯汀 配置' })
    const mappingHeading = screen.getByRole('heading', { name: '客户 DC 与默认供应商映射' })
    const isBefore = (first: HTMLElement, second: HTMLElement) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)

    expect(screen.queryByRole('heading', { name: '切换客户' })).not.toBeInTheDocument()
    expect(screen.queryByText('需求模式')).not.toBeInTheDocument()
    expect(screen.queryByText('预估 + 精确')).not.toBeInTheDocument()
    expect(screen.queryByText('历史预测 + 人工调整')).not.toBeInTheDocument()
    expect(isBefore(selectedConfigHeading, mappingHeading)).toBe(true)
    expect(isBefore(customerListHeading, selectedConfigHeading)).toBe(true)

    const tastiRow = screen.getByRole('row', { name: /塔斯汀/ })
    expect(within(tastiRow).getByText('1 个 SKU')).toBeInTheDocument()
    expect(within(tastiRow).getByText('1 个启用 DC')).toBeInTheDocument()
    expect(within(tastiRow).getByText('1/1 已配置')).toBeInTheDocument()
    expect(within(tastiRow).getByText('50%')).toBeInTheDocument()

    const zhengxinSelector = screen.getByRole('button', { name: '在客户列表选择 正新鸡排' })
    await userEvent.click(zhengxinSelector)

    expect(await screen.findByRole('heading', { name: '正新鸡排 配置' })).toBeInTheDocument()
    expect(zhengxinSelector).toHaveAttribute('aria-pressed', 'true')
  })

  it('uses the normal product delete action for permanent SKU deletion', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'master')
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

      if (url === '/api/products/SKU-HARD-UI' && init?.method === 'DELETE') {
        return jsonResponse({ row: { id: 'SKU-HARD-UI', deleted: true } })
      }

      if (url === '/api/products') {
        return rowsResponse([
          {
            id: 'SKU-HARD-UI',
            product_code: 'SKU-HARD-UI',
            product_name: '待彻底删除产品',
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

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '产品与仓库' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '产品规格列表' }))
    const productRow = screen.getByRole('row', { name: /待彻底删除产品/ })

    expect(within(productRow).getByText('62.5')).toBeInTheDocument()
    expect(within(productRow).queryByText('63')).not.toBeInTheDocument()
    await userEvent.click(within(productRow).getByRole('button', { name: '删除' }))

    await waitFor(() => {
      expect(requests).toContainEqual(
        expect.objectContaining({
          url: '/api/products/SKU-HARD-UI',
          init: expect.objectContaining({ method: 'DELETE' }),
        }),
      )
    })
  })
})
