import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { render, installAppTestEnvironment, createAdminUser, createPlannerUser, createDashboardViewerUser, createInitialUsers, appStyles, appSource, operationGuideSource, rowsResponse, jsonResponse, appFetchFallback, isWarehouseProductOverviewUrl, expectWorkbenchToolbarSyncStatus } from '../tests/fixtures/appTestFixtures'

describe('App account management', () => {
  let adminUser: ReturnType<typeof createAdminUser>
  let plannerUser: ReturnType<typeof createPlannerUser>
  let dashboardViewerUser: ReturnType<typeof createDashboardViewerUser>
  let initialUsers: ReturnType<typeof createInitialUsers>
  let resizeObserverFixture: ReturnType<typeof installAppTestEnvironment>
  beforeEach(() => {
    resizeObserverFixture = installAppTestEnvironment()
    adminUser = createAdminUser()
    plannerUser = createPlannerUser()
    dashboardViewerUser = createDashboardViewerUser()
    initialUsers = createInitialUsers()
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
    const matrix = await screen.findByRole('table', { name: '全盘透视矩阵' })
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
    await userEvent.click(await screen.findByRole('button', { name: '返回总览' }))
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
    const localCssFiles = readdirSync(__dirname, { recursive: true })
      .filter((file): file is string => typeof file === 'string' && file.endsWith('.css'))
    expect(localCssFiles.length).toBeGreaterThan(0)
    for (const file of localCssFiles) {
      const localCss = readFileSync(resolve(__dirname, file), 'utf8')
      expect(localCss, file).not.toMatch(/data-theme|theme-choice|theme-swatch/)
      expect(localCss, file).not.toMatch(/--color-(?:brand|sidebar)(?:-[\w-]+)?\s*:/)
    }
    for (const theme of ['turquoise', 'indigo', 'terracotta', 'graphite']) {
      expect(appStyles).toContain(`[data-theme-swatch="${theme}"]`)
    }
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


})
