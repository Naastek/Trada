import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PlanModel } from './planModel'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { render, installAppTestEnvironment, createAdminUser, rowsResponse, jsonResponse, isWarehouseProductOverviewUrl, isShortageWorklistListUrl, openWorkbenchOverviewTab } from '../tests/fixtures/appTestFixtures'

describe('App account management', () => {
  let adminUser: ReturnType<typeof createAdminUser>
  let resizeObserverFixture: ReturnType<typeof installAppTestEnvironment>
  beforeEach(() => {
    resizeObserverFixture = installAppTestEnvironment()
    adminUser = createAdminUser()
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


})
