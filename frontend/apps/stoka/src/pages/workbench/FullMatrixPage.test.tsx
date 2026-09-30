import { STOKA_DATA_CHANGED_EVENT } from '../../api/client'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData } from '../../types'
import { FullMatrixPage } from './FullMatrixPage'

function resolveCssImport(fromFile: string, importPath: string): string {
  if (importPath.startsWith('@trada/ui/')) {
    return resolve(__dirname, '../../../../../../trada/design-system/src', importPath.slice('@trada/ui/'.length))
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

const redesignStyles = readFileSync(resolve(__dirname, '../../styles/trada-redesign.css'), 'utf8')
const appStyles = readCssWithImports(resolve(__dirname, '../../App.css'))

function lastCssRule(selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matches = [...redesignStyles.matchAll(new RegExp(`${escapedSelector} \\{[^}]+\\}`, 'g'))]
  return matches.at(-1)?.[0] ?? ''
}

function firstCssRule(selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return redesignStyles.match(new RegExp(`${escapedSelector} \\{[^}]+\\}`, 'g'))?.[0] ?? ''
}

function appCssRules(selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...appStyles.matchAll(new RegExp(`${escapedSelector} \\{[^}]+\\}`, 'g'))].map((match) => match[0])
}

function appCssRuleContaining(selector: string, declaration: string) {
  return appCssRules(selector).find((rule) => rule.includes(declaration)) ?? ''
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

const data = {
  ...emptyData,
  customers: [{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' }],
  products: [{
    id: 'SKU-001',
    product_code: 'SKU-001',
    product_name: '起酥油',
    product_family: '起酥油',
    specification: '16kg',
    box_weight_kg: '16.000',
    box_conversion_rate: '62.500',
    shelf_life_days: null,
    min_production_qty: null,
    status: 'active',
  }],
  warehouses: [{
    id: 'WH-001',
    warehouse_code: 'WH-001',
    warehouse_name: '南沙仓',
    port_name: '南沙',
    region: '华南',
    warehouse_type: '星双耀港口大仓',
    status: 'active',
  }],
  bindings: [{ id: 'BIND-001', product_id: 'SKU-001', customer_id: 'CUST-001' }],
}

const matrixResponse = {
  from: '2026-06-01',
  to: '2026-06-07',
  grain: 'week',
  planPostingMode: 'linear',
  calculationRunId: null,
  asOf: null,
  periods: [{ key: '2026-06-01', label: 'W23 06-01~06-07', start: '2026-06-01', end: '2026-06-07' }],
  summary: {
    comboCount: 1,
    totalRowCount: 1,
    riskComboCount: 1,
    p0p1ComboCount: 1,
    openAlertCount: 0,
    lowestProjectedBalanceQtyTon: '-100.000',
    earliestStockoutDate: '2026-06-01',
  },
  rows: [{
    rowKey: 'SKU-001::WH-001',
    productId: 'SKU-001',
    productCode: 'SKU-001',
    productName: '起酥油',
    warehouseId: 'WH-001',
    warehouseCode: 'WH-001',
    warehouseName: '南沙仓',
    currentInventoryQtyTon: '200.000',
    dailyConsumptionQtyTon: '30.000',
    currentRunwayDays: 6.7,
    lowestProjectedBalanceQtyTon: '-100.000',
    earliestRiskDate: '2026-06-01',
    nearestRiskLevel: 'P1',
    hasRisk: true,
    cells: {
      '2026-06-01': {
        periodKey: '2026-06-01',
        periodLabel: 'W23 06-01~06-07',
        periodStart: '2026-06-01',
        periodEnd: '2026-06-07',
        openingBalanceQtyTon: '200.000',
        inboundQtyTon: '0.000',
        customerOrderQtyTon: '80.000',
        actualPickupQtyTon: '80.000',
        plannedQtyTon: '300.000',
        bufferedPlannedQtyTon: '360.000',
        uncoveredPlannedQtyTon: '220.000',
        projectedDemandQtyTon: '300.000',
        shortageQtyTon: '40.000',
        openAlertCount: 0,
        alertRiskLevel: null,
        riskLevel: 'P1',
        status: 'missing',
        netChangeQtyTon: '-300.000',
        projectedBalanceQtyTon: '-100.000',
        runwayDays: -3.3,
      },
    },
  }],
  truncated: false,
  totalRowCount: 1,
}

const detailResponse = {
  context: {
    customerId: null,
    productId: 'SKU-001',
    warehouseId: 'WH-001',
    from: '2026-06-01',
    to: '2026-06-07',
    today: '2026-06-01',
  },
  orders: [{
    id: 'PICK-FULL-MATRIX-DETAIL',
    customerId: 'CUST-001',
    customerName: '塔斯汀',
    outboundDate: '2026-06-02',
    qtyTon: '50.000',
    boxQty: 50,
    status: 'posted',
    source: 'manual',
    remark: '门店补货',
    createdAt: '2026-06-01T08:00:00.000Z',
  }],
  plans: [{
    splitId: 'SPLIT-FULL-MATRIX-DETAIL',
    planId: 'PLAN-FULL-MATRIX-DETAIL',
    customerId: 'CUST-001',
    customerName: '塔斯汀',
    warehouseId: 'WH-001',
    productId: 'SKU-001',
    planStartDate: '2026-06-01',
    planEndDate: '2026-06-30',
    lifecycleStatus: 'in_progress',
    remainingStartDate: '2026-06-03',
    remainingEndDate: '2026-06-30',
    periodStart: '2026-06-03',
    periodEnd: '2026-06-07',
    periodPlannedQtyTon: '50.000',
    periodBufferedQtyTon: '50.000',
    splitQtyTon: '300.000',
    bufferedQtyTon: '300.000',
  }],
  inventories: [{
    id: 'INV-FULL-MATRIX-DETAIL',
    onHandQtyTon: '200.000',
    balanceDate: '2026-06-01',
    updateSource: 'manual',
    updateTime: '2026-06-01T08:00:00.000Z',
    status: 'normal',
  }],
  shipments: [{
    id: 'SHIP-FULL-MATRIX-DETAIL',
    shipmentCode: 'SHIP-DETAIL-001',
    inboundDate: '2026-06-05',
    quantityTon: '80.000',
    eta: '2026-06-03',
    expectedWarehouseDate: '2026-06-05',
    expectedAvailableDate: '2026-06-05',
    status: 'planned',
    remark: '已订舱',
    updatedAt: '2026-06-01T08:00:00.000Z',
  }],
}

describe('FullMatrixPage', () => {
  it('groups each period progress with its own card and keeps elapsed time global', async () => {
    const response = { ...matrixResponse, progressMonth: '2026-09', monthElapsedPct: 76.7,
      rows: matrixResponse.rows.map(row => ({ ...row, cells: Object.fromEntries(Object.entries(row.cells).map(([key, cell]) => [key, { ...cell, planProgress: { planQtyTon: 4000, orderQtyTon: 5000, achievementPct: 125, status: 'ready' } }])) })) }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} />)
    const bars = await screen.findAllByRole('progressbar', { name: /订单落实/ })
    expect(bars[0]).toHaveAttribute('aria-valuenow', '100')
    expect(bars[0]).toHaveAttribute('aria-valuetext', '125%，超出 1,000 吨 · 25%')
    expect(bars[0].closest('td')).toHaveTextContent('超出 1,000 吨')
    expect(bars[0].closest('button')).toBeNull()
    expect(bars[0].closest('.full-matrix-period-group')?.querySelector('.full-matrix-cell')).not.toBeNull()
    expect(screen.getByRole('progressbar', { name: '9月时间进度' }).closest('th')).toBeNull()
    const progressHelp = screen.getByRole('button', { name: '9月已过 76.7%：时间与计划进度说明' })
    expect(progressHelp).toHaveTextContent('9月已过 76.7%')
    expect(progressHelp.querySelector('svg')).toBeNull()
    await userEvent.click(progressHelp)
    expect(screen.getByRole('tooltip')).toHaveTextContent('不代表实际提货')
  })

  it('keeps stockout red alongside yellow plan dependence and preserves weekly progress', async () => {
    window.history.replaceState(null, '', '/?matrixAlert=plan_risk')
    const response = { ...matrixResponse, rows: [{ ...matrixResponse.rows[0], cells: {
      '2026-06-01': { ...matrixResponse.rows[0].cells['2026-06-01'], planRisk: true,
        planProgress: { planQtyTon: 100, orderQtyTon: 40, achievementPct: 40, status: 'ready' } },
    } }] }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} />)
    const bar = await screen.findByRole('progressbar', { name: /订单落实/ })
    expect(bar.closest('td')?.querySelector('.full-matrix-cell')).toHaveClass('full-matrix-cell--missing')
    expect(bar.closest('td')?.querySelector('.full-matrix-cell')).toHaveClass('full-matrix-cell--plan-risk')
    expect(bar.closest('td')?.querySelector('.full-matrix-cell')).toHaveAttribute('data-matrix-alert-match', 'true')
    expect(screen.getByRole('button', { name: '计划风险说明' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '计划风险说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('不表示计划已被判定不准确')
    expect(screen.getByText('未下单 60 吨 · 60%')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('alertKind=plan_risk'))).toBe(true)
  })

  it('does not present plan dependence as confirmed when the forecast baseline is unavailable', async () => {
    const response = { ...matrixResponse, transitSnapshotAvailable: false, rows: [{
      ...matrixResponse.rows[0], projectionAvailable: false, cells: {
        '2026-06-01': { ...matrixResponse.rows[0].cells['2026-06-01'], planRisk: true, projectedBalanceQtyTon: null },
      },
    }] }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = document.querySelector('.full-matrix-cell')!
    expect(card).toHaveClass('full-matrix-cell--pending')
    expect(card).not.toHaveClass('full-matrix-cell--plan-risk')
    expect(card).not.toHaveTextContent('计划风险')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it.each([
    ['covered', '702.968', 32, false, '可撑 32 天'],
    ['warning', '702.968', 28, false, '风险 · 可撑 28 天'],
    ['critical', '50.123', 3, false, '高风险 · 可撑 3 天'],
    ['missing', '-26.2', 0, false, '断供'],
    ['none', null, null, false, '待确认'],
    ['none', '50', null, true, '预测待确认'],
  ])('preserves compact %s quantities, status and a single filter pair', async (status, balance, runway, recorded, expected) => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
    const row = matrixResponse.rows[0]
    const response = {
      ...matrixResponse,
      transitSnapshotAvailable: !recorded,
      rows: [{ ...row, inventoryBalanceDate: recorded ? '2026-06-01' : null, cells: {
        '2026-06-01': { ...row.cells['2026-06-01'], status, projectedBalanceQtyTon: balance, runwayDays: runway,
          periodEnd: recorded ? '2026-06-01' : '2026-06-07' },
      } }],
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const compact = table.querySelector('.full-matrix-cell__compact')!
    expect(compact.querySelector('strong')).toHaveTextContent(balance === null ? '待确认' : String(balance))
    expect(compact).toHaveTextContent(String(expected))
    if (recorded) expect(compact).toHaveTextContent('日终实绩')
    expect(screen.getAllByRole('combobox', { name: '选择大仓' })).toHaveLength(1)
    expect(screen.getAllByRole('combobox', { name: '选择产品' })).toHaveLength(1)
  })

  it('opens the original source detail from a compact cell and exposes touch status help', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => jsonResponse(
      String(input).includes('full-matrix-detail') ? detailResponse : matrixResponse,
    ))
    render(<FullMatrixPage data={data} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(screen.getByRole('button', { name: '状态说明' }))
    expect(screen.getByRole('tooltip', { name: '状态说明' })).toHaveTextContent('库存可撑 1-7 天')
    expect(screen.getByRole('tooltip', { name: '状态说明' })).toHaveTextContent('计划风险')
    await user.keyboard('{Escape}')
    await user.click(within(table).getByRole('button', { name: /起酥油.*南沙仓.*期末余量/ }))
    expect(await screen.findByText(/门店补货/)).toBeInTheDocument()
  })

  it('keeps compact filter labels, risk and urgency state connected to the matrix query', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    const sort = screen.getByRole('button', { name: '紧急优先' })
    expect(sort).toHaveTextContent('紧急优先')
    expect(sort).toHaveAttribute('aria-pressed', 'false')
    await user.click(sort)
    expect(screen.getByRole('button', { name: '紧急优先' })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('sort=urgency'))).toBe(true))
    await user.click(screen.getByRole('switch', { name: '只看风险' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('riskOnly=true'))).toBe(true))
    await user.click(screen.getByRole('button', { name: '紧急优先' }))
    expect(sort).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('switch', { name: '只看风险' })).toHaveAttribute('aria-checked', 'true')
  })

  it('requests server urgency sorting, restores it on reload and preserves other URL context', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/?view=workbench&lens=matrix&unrelated=keep#anchor')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    const rendered = render(<FullMatrixPage data={data} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(screen.getByRole('button', { name: '按紧急程度排序' }))
    await waitFor(() => expect(new URL(String(fetchMock.mock.calls.at(-1)?.[0]), 'http://localhost').searchParams.get('sort')).toBe('urgency'))
    expect(new URLSearchParams(window.location.search).get('matrixSort')).toBe('urgency')
    expect(new URLSearchParams(window.location.search).get('unrelated')).toBe('keep')
    expect(window.location.hash).toBe('#anchor')
    rendered.unmount()
    render(<FullMatrixPage data={data} />)
    expect(screen.getByRole('button', { name: '恢复默认排序' })).toHaveAttribute('aria-pressed', 'true')
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(screen.getByRole('button', { name: '恢复默认排序' }))
    await waitFor(() => expect(new URL(String(fetchMock.mock.calls.at(-1)?.[0]), 'http://localhost').searchParams.has('sort')).toBe(false))
    expect(new URLSearchParams(window.location.search).has('matrixSort')).toBe(false)
  })

  it('uses one full-width notice above ending balance and removes the runway dot', async () => {
    const response = structuredClone(matrixResponse)
    const baseCell = response.rows[0].cells['2026-06-01']
    Object.assign(baseCell, { intraPeriodStockoutDate: '2026-06-03', intraPeriodStockoutGapQtyTon: '10.000' })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = table.querySelector('.full-matrix-cell')!
    const notice = card.querySelector('.full-matrix-cell__footer')!
    expect(notice).toHaveTextContent('06/03断货｜缺口 10吨')
    expect(notice.children).toHaveLength(1)
    expect(notice.nextElementSibling).toHaveClass('full-matrix-cell__ending')
    expect(card.querySelector('.full-matrix-cell__runway i')).toBeNull()
  })

  it('makes a capped urgency result explicit instead of implying the whole scope is visible', async () => {
    window.history.replaceState(null, '', '/?matrixSort=urgency')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ ...matrixResponse, truncated: true, totalRowCount: 303 }))
    render(<FullMatrixPage data={data} />)
    expect(await screen.findByText('当前显示 1 / 303 个组合，已优先显示最紧急的仓库和产品；可筛选大仓或产品查看其余组合。')).toBeInTheDocument()
  })

  it('keeps every summary metric non-ready while the matrix is loading or has failed', async () => {
    let resolveFetch: ((response: Response) => void) | undefined
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>((resolve) => { resolveFetch = resolve }))
    const view = render(<FullMatrixPage data={data} />)
    const summary = screen.getByRole('group', { name: '全盘透视摘要' })
    await userEvent.setup().click(within(summary).getByRole('button', { name: /全部展开/ }))
    expect(within(summary).getAllByText('读取中')).toHaveLength(9)
    expect(summary).not.toHaveTextContent('高风险 0 个')

    resolveFetch?.(new Response(JSON.stringify({ message: '矩阵读取失败' }), { status: 500, headers: { 'Content-Type': 'application/json' } }))
    await screen.findByText('矩阵读取失败')
    expect(within(summary).getAllByText('读取失败')).toHaveLength(9)
    expect(summary).not.toHaveTextContent('当前观察范围内没有风险组合')
    view.unmount()
  })

  it('keeps a continuing negative balance in the later observed period risk window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-07T08:00:00Z'))
    const base = matrixResponse.rows[0]
    const periods = [
      { key: '2026-09-07', label: 'W37 09-07~09-13', start: '2026-09-07', end: '2026-09-13' },
      { key: '2026-09-14', label: 'W38 09-14~09-20', start: '2026-09-14', end: '2026-09-20' },
    ]
    const row = {
      ...base,
      earliestStockoutDate: '2026-09-08',
      cells: {
        '2026-09-07': {
          ...base.cells['2026-06-01'], periodKey: '2026-09-07', periodLabel: periods[0].label,
          periodStart: '2026-09-07', periodEnd: '2026-09-13', projectedBalanceQtyTon: '10.000',
          intraPeriodStockoutDate: '2026-09-08', intraPeriodLowestBalanceQtyTon: '-5.000',
        },
        '2026-09-14': {
          ...base.cells['2026-06-01'], periodKey: '2026-09-14', periodLabel: periods[1].label,
          periodStart: '2026-09-14', periodEnd: '2026-09-20', projectedBalanceQtyTon: '-20.000',
          intraPeriodStockoutDate: null, intraPeriodLowestBalanceQtyTon: '-20.000',
        },
      },
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse, from: '2026-09-07', to: '2026-09-20', periods, rows: [row],
    }))

    render(<FullMatrixPage data={data} />)

    const summary = await screen.findByRole('group', { name: '全盘透视摘要' })
    const nextWeek = within(summary).getByRole('button', { name: /下周预计缺口/ })
    expect(nextWeek).toHaveTextContent('1')
    expect(nextWeek).not.toHaveTextContent('待确认')
  })

  it('does not assign a cross-month weekly stockout date to the preceding month', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-15T08:00:00Z'))
    const base = matrixResponse.rows[0]
    const dailyPeriods = Array.from({ length: 27 }, (_, index) => {
      const date = `2026-09-${String(index + 1).padStart(2, '0')}`
      return { key: date, label: date, start: date, end: date }
    })
    const crossMonthPeriod = { key: '2026-09-28', label: 'W40 09-28~10-04', start: '2026-09-28', end: '2026-10-04' }
    const cells: Record<string, Record<string, unknown>> = Object.fromEntries(dailyPeriods.map((period) => [period.key, {
      ...base.cells['2026-06-01'], periodKey: period.key, periodLabel: period.label,
      periodStart: period.start, periodEnd: period.end, projectedBalanceQtyTon: '10.000', intraPeriodStockoutDate: null,
      intraPeriodLowestBalanceQtyTon: '10.000',
    }]))
    cells[crossMonthPeriod.key] = {
      ...base.cells['2026-06-01'], periodKey: crossMonthPeriod.key, periodLabel: crossMonthPeriod.label,
      periodStart: crossMonthPeriod.start, periodEnd: crossMonthPeriod.end, projectedBalanceQtyTon: '-20.000',
      intraPeriodStockoutDate: '2026-10-03', intraPeriodLowestBalanceQtyTon: '-20.000',
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse, from: '2026-09-01', to: '2026-10-04', periods: [...dailyPeriods, crossMonthPeriod],
      rows: [{ ...base, earliestStockoutDate: '2026-10-03', cells }],
    }))

    render(<FullMatrixPage data={data} />)

    const summary = await screen.findByRole('group', { name: '全盘透视摘要' })
    await userEvent.setup().click(within(summary).getByRole('button', { name: /全部展开/ }))
    const month = within(summary).getByRole('button', { name: /本月预计缺口/ })
    expect(month).toHaveTextContent('已观察范围内没有缺口')
    expect(month).not.toHaveTextContent('10/03')
  })

  it('keeps the earliest stockout date, warehouse and recovered-week drilldown on the same forecast row', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-03T08:00:00Z'))
    const user = userEvent.setup()
    const base = matrixResponse.rows[0]
    const stockoutRow = {
      ...base, rowKey: 'STOCKOUT', productName: '断货产品', warehouseName: '断货仓', earliestRiskDate: '2026-06-01',
      earliestStockoutDate: '2026-06-03', cells: { '2026-06-01': {
        ...base.cells['2026-06-01'], projectedBalanceQtyTon: '40.000', shortageQtyTon: '0.000',
        intraPeriodStockoutDate: '2026-06-03', intraPeriodStockoutGapQtyTon: '10.000',
      } },
    }
    const overstockRow = {
      ...base, rowKey: 'OVERSTOCK', productName: '积压产品', warehouseName: '积压仓', earliestRiskDate: '2026-05-01',
      earliestStockoutDate: null, cells: { '2026-06-01': {
        ...base.cells['2026-06-01'], projectedBalanceQtyTon: '1442.040', shortageQtyTon: '0.000', status: 'covered',
        intraPeriodStockoutDate: null,
      } },
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse, summary: { ...matrixResponse.summary, earliestStockoutDate: '2026-06-03' },
      rows: [overstockRow, stockoutRow],
    }))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const metric = await screen.findByRole('button', { name: /今日预计缺口/ })
    expect(metric).toHaveTextContent('断货产品 · 断货仓')
    expect(metric).not.toHaveTextContent('积压仓')
    await user.click(metric)
    const drawer = await screen.findByRole('dialog', { name: '今日预计缺口' })
    expect(within(drawer).getByText('断货仓')).toBeInTheDocument()
    expect(within(drawer).queryByText('积压仓')).not.toBeInTheDocument()
    expect(within(drawer).getByText('最早断货日')).toBeInTheDocument()
    expect(within(drawer).getByText('2026/06/03')).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: '看 SKU 时间线' })).toBeEnabled()
  })

  it('keeps a weekly-only non-stockout row pending instead of inferring today\'s state', async () => {
    const base = matrixResponse.rows[0]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse, summary: { ...matrixResponse.summary, earliestStockoutDate: null },
      rows: [{ ...base, earliestRiskDate: '2026-06-01', earliestStockoutDate: null, cells: {
        '2026-06-01': { ...base.cells['2026-06-01'], projectedBalanceQtyTon: '1442.040', status: 'covered', intraPeriodStockoutDate: null },
      } }],
    }))
    render(<FullMatrixPage data={data} />)
    const metric = await screen.findByRole('button', { name: /今日预计缺口.*待确认/ })
    expect(metric).toHaveTextContent('周粒度或预测资料不足，不能判断今日')
    expect(metric).not.toHaveTextContent('南沙仓')
  })

  it('keeps unavailable forecast balances pending instead of showing zero or an unchanged trend', async () => {
    const user = userEvent.setup()
    const row = matrixResponse.rows[0]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse,
      rows: [{ ...row, lowestProjectedBalanceQtyTon: null, cells: {
        '2026-06-01': { ...row.cells['2026-06-01'], openingBalanceQtyTon: null, projectedBalanceQtyTon: null, runwayDays: null },
      } }],
    }))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const cell = await screen.findByRole('button', { name: /起酥油.*南沙仓.*期初 待确认.*期末余量 待确认/ })
    expect(within(cell).getByLabelText('待确认')).toBeInTheDocument()
    expect(within(cell).queryByLabelText('持平')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /预测待确认.*待确认/ })).toBeInTheDocument()
    expect(screen.queryByText('当前筛选范围内不断货')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /全部展开/ }))
    await user.click(screen.getByRole('button', { name: /最低期末余量.*待确认/ }))
    expect(within(screen.getByRole('table', { name: '最低期末余量明细' })).getByText('待确认 吨')).toBeInTheDocument()
  })

  it('keeps an empty matrix with an unavailable transit snapshot pending instead of treating it as complete', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse,
      transitSnapshotAvailable: false,
      rows: [],
      summary: { ...matrixResponse.summary, comboCount: 0, riskComboCount: 0, p0p1ComboCount: 0, lowestProjectedBalanceQtyTon: null },
    }))

    render(<FullMatrixPage data={data} />)

    const pending = await screen.findByRole('button', { name: /预测待确认.*待确认/ })
    expect(pending).toHaveTextContent('缺少当前在途快照')
    expect(screen.getByRole('button', { name: /今日预计缺口.*待确认/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /本周预计缺口.*待确认/ })).toBeInTheDocument()
    expect(screen.queryByText('观察范围预测资料完整')).not.toBeInTheDocument()
    expect(screen.queryByText('当前观察范围没有预计入仓记录')).not.toBeInTheDocument()
  })

  it('keeps missing transit arrivals and projected balances neutral and pending', async () => {
    const row = matrixResponse.rows[0]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse,
      grain: 'day',
      periods: [
        { key: '2026-06-01', label: '06-01', start: '2026-06-01', end: '2026-06-01' },
        { key: '2026-06-02', label: '06-02', start: '2026-06-02', end: '2026-06-02' },
      ],
      transitSnapshotAvailable: false,
      rows: [{
        ...row,
        projectionAvailable: false,
        inventoryBalanceDate: '2026-06-01',
        lowestProjectedBalanceQtyTon: null,
        earliestRiskDate: null,
        cells: {
          '2026-06-01': {
            ...row.cells['2026-06-01'],
            periodEnd: '2026-06-01',
            openingBalanceQtyTon: null,
            inboundQtyTon: null,
            netChangeQtyTon: null,
            projectedBalanceQtyTon: '50.000',
            runwayDays: null,
            status: 'none',
          },
          '2026-06-02': {
            ...row.cells['2026-06-01'],
            periodKey: '2026-06-02',
            periodLabel: '06-02',
            periodStart: '2026-06-02',
            periodEnd: '2026-06-02',
            openingBalanceQtyTon: null,
            inboundQtyTon: null,
            netChangeQtyTon: null,
            projectedBalanceQtyTon: null,
            runwayDays: null,
            status: 'none',
          },
        },
      }],
    }))

    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)

    expect(await screen.findByText('缺少当前在途快照，预计到货及预测库存余额待确认。')).toBeInTheDocument()
    expect(screen.getAllByText('预测待确认').length).toBeGreaterThanOrEqual(2)
    const recordedBalanceCell = screen.getByRole('button', { name: /起酥油.*期初 待确认.*到货 待确认.*日终实绩 50 吨/ })
    expect(recordedBalanceCell).toHaveClass('full-matrix-cell--pending')
    expect(within(recordedBalanceCell).getByText('日终实绩')).toBeInTheDocument()
    expect(within(recordedBalanceCell).getByText('50')).toBeInTheDocument()
    const futureCell = screen.getByRole('button', { name: /起酥油.*期末余量 待确认/ })
    expect(futureCell).toHaveClass('full-matrix-cell--pending')
    expect(screen.queryByText('全部充足')).not.toBeInTheDocument()
  })

  it('ignores legacy URL scenarios and reads the shared saved-plan calculation for matrix and detail', async () => {
    const user = userEvent.setup()
    const scenario = JSON.stringify({ 'CUST-001': '150.00' })
    window.history.replaceState(null, '', `/?view=full_matrix&keep=yes&planScenario=${encodeURIComponent(scenario)}#anchor`)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      jsonResponse(String(input).includes('full-matrix-detail') ? detailResponse : matrixResponse))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    expect(screen.queryByText(/塔斯汀 150%/)).not.toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ }))
    await screen.findByRole('dialog', { name: /单元格明细/ })
    const requests = fetchMock.mock.calls.map(([input]) => new URL(String(input), window.location.origin))
    expect(requests.filter((url) => url.pathname.includes('inspection/')).every((url) => !url.searchParams.has('planScenario'))).toBe(true)
    expect(requests.some((url) => url.pathname.includes('full-matrix-detail'))).toBe(true)
  })

  it('restores compatible shared inspection filters into the matrix query', async () => {
    const context = JSON.stringify({
      from: '2026-06-01', to: '2026-06-07', grain: 'day',
      productIds: ['SKU-001'], warehouseIds: ['WH-001'], customerIds: ['CUST-001'],
    })
    window.history.replaceState(null, '', `/?view=full_matrix&sdtInspection=${encodeURIComponent(context)}`)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ ...matrixResponse, grain: 'day' }))

    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })

    const matrixRequest = new URL(String(fetchMock.mock.calls.find(([input]) => String(input).includes('/api/inspection/full-matrix?'))?.[0]), window.location.origin)
    expect(matrixRequest.searchParams.get('from')).toBe('2026-06-01')
    expect(matrixRequest.searchParams.get('to')).toBe('2026-06-07')
    expect(matrixRequest.searchParams.get('grain')).toBe('day')
    expect(matrixRequest.searchParams.get('productIds')).toBe('SKU-001')
    expect(matrixRequest.searchParams.get('warehouseIds')).toBe('WH-001')
    expect(matrixRequest.searchParams.get('customerIds')).toBe('CUST-001')
  })

  it('caps an overlong shared table range for the legacy matrix without overwriting the table context', async () => {
    const context = JSON.stringify({ from: '2026-06-01', to: '2027-05-31', grain: 'day', productIds: ['SKU-001'] })
    window.history.replaceState(null, '', `/?view=full_matrix&sdtInspection=${encodeURIComponent(context)}#keep`)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ ...matrixResponse, grain: 'day' }))

    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    expect(await screen.findByText(/超过矩阵容量/)).toHaveAttribute('role', 'status')
    const matrixRequest = new URL(String(fetchMock.mock.calls.find(([input]) => String(input).includes('/api/inspection/full-matrix?'))?.[0]), window.location.origin)
    expect(matrixRequest.searchParams.get('to')).toBe('2026-08-31')
    expect(new URLSearchParams(window.location.search).get('sdtInspection')).toBe(context)
    expect(window.location.hash).toBe('#keep')
  })

  it('refreshes shared plan data on a data-change event and closes an obsolete detail drawer', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      jsonResponse(String(input).includes('full-matrix-detail') ? detailResponse : matrixResponse))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    await userEvent.setup().click(within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ }))
    expect(await screen.findByRole('dialog', { name: /单元格明细/ })).toBeInTheDocument()

    window.dispatchEvent(new Event('stoka:data-changed'))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/inspection/full-matrix?')).length).toBeGreaterThanOrEqual(2))
    expect(screen.queryByRole('dialog', { name: /单元格明细/ })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls
      .map(([input]) => new URL(String(input), window.location.origin))
      .filter((url) => url.pathname.includes('inspection/'))
      .every((url) => !url.searchParams.has('planScenario'))).toBe(true)
  })

  it('keeps an open detail drawer and performs no business read on focus', async () => {
    const currentMatrix = { ...matrixResponse, calculationRunId: 'RUN-SAME', asOf: '2026-06-01T08:00:00.000Z' }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      jsonResponse(String(input).includes('full-matrix-detail') ? detailResponse : currentMatrix))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    await userEvent.setup().click(within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ }))
    expect(await screen.findByRole('dialog', { name: /单元格明细/ })).toBeInTheDocument()

    window.dispatchEvent(new Event('focus'))

    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/inspection/full-matrix?'))).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: /单元格明细/ })).toBeInTheDocument()
  })

  it('closes an open detail drawer on data-change refresh when the calculation version changes', async () => {
    let matrixCalls = 0
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('full-matrix-detail')) return jsonResponse(detailResponse)
      matrixCalls += 1
      return jsonResponse({
        ...matrixResponse,
        calculationRunId: matrixCalls === 1 ? 'RUN-OLD' : 'RUN-NEW',
        asOf: matrixCalls === 1 ? '2026-06-01T08:00:00.000Z' : '2026-06-01T09:00:00.000Z',
      })
    })
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    await userEvent.setup().click(within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ }))
    expect(await screen.findByRole('dialog', { name: /单元格明细/ })).toBeInTheDocument()

    window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { reason: 'feishu-sync' } }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/inspection/full-matrix?')).length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /单元格明细/ })).not.toBeInTheDocument())
  })

  it('lets a calculation-capable user refresh stale original-plan alerts, then reloads the matrix', async () => {
    const user = userEvent.setup()
    const staleMatrix = { ...matrixResponse, calculationFreshness: { status: 'stale' as const, message: '原始计划已变更' } }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === '/api/calculation/run') {
        expect(init).toMatchObject({ method: 'POST' })
        return jsonResponse({ calculationRunId: 'RUN-001' })
      }
      return jsonResponse(staleMatrix)
    })
    render(<FullMatrixPage canRecalculate data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    expect(await screen.findByRole('button', { name: '更新计划预警' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '更新计划预警' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => String(input) === '/api/calculation/run' && init?.method === 'POST')).toBe(true))
    await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/inspection/full-matrix')).length).toBeGreaterThanOrEqual(2))
  })

  it('shows the stale-plan permission hint without posting a recalculation for users without permission', async () => {
    const staleMatrix = { ...matrixResponse, calculationFreshness: { status: 'stale' as const, message: '原始计划已变更' } }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(staleMatrix))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    expect(await screen.findByText('请联系有计算权限的同事更新。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更新计划预警' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input]) => String(input) === '/api/calculation/run')).toBe(false)
  })

  it('keeps a recalculation failure visible instead of claiming stale alerts were refreshed', async () => {
    const user = userEvent.setup()
    const staleMatrix = { ...matrixResponse, calculationFreshness: { status: 'stale' as const, message: '原始计划已变更' } }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/calculation/run') return new Response(JSON.stringify({ message: '计算服务暂不可用' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
      return jsonResponse(staleMatrix)
    })
    render(<FullMatrixPage canRecalculate data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: '更新计划预警' }))
    expect(await screen.findByText('计算服务暂不可用')).toBeInTheDocument()
  })

  it('uses sync status instead of the page refresh button', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    expect(await screen.findByRole('table', { name: '全盘透视矩阵' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '刷新' })).not.toBeInTheDocument()
    expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取')
  })

  it('renders as an embedded matrix lens without its own page heading', async () => {
    const onSyncStatusChange = vi.fn()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        embedded
        onSyncStatusChange={onSyncStatusChange}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    expect(await screen.findByRole('table', { name: '全盘透视矩阵' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '矩阵视角' })).toHaveClass('full-matrix-page')
    expect(screen.queryByRole('heading', { name: '全盘透视', level: 1 })).not.toBeInTheDocument()
    expect(screen.queryByText(/矩阵：SKU x 大仓 x 周期 明细/)).not.toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '数据读取状态' })).not.toBeInTheDocument()
    await waitFor(() => {
      expect(onSyncStatusChange).toHaveBeenCalledWith(expect.any(Object))
    })
  })

  it('uses the unified segmented-control active treatment for workbench tabs', () => {
    const resultTabRules = appCssRules('.result-tab')
    const segmentedButtonRule = appCssRuleContaining('.segmented-button--active', 'background: var(--color-brand-strong);')

    expect(resultTabRules).toHaveLength(0)
    expect(segmentedButtonRule).toContain('color: var(--color-brand-contrast);')
    expect(segmentedButtonRule).toContain('box-shadow: none;')
    expect(segmentedButtonRule).not.toContain('var(--color-accent)')
  })

  it('keeps the desktop shell fixed while the main content owns scrolling', () => {
    const shellRule = appCssRuleContaining('.app-shell', 'height: 100dvh;')
    const sidebarRule = appCssRuleContaining('.sidebar', 'height: 100dvh;')
    const mainScrollRule = appCssRuleContaining('.main-content', 'overflow-y: auto;')

    expect(shellRule).toContain('height: 100dvh;')
    expect(shellRule).toContain('overflow: hidden;')
    expect(sidebarRule).toContain('height: 100dvh;')
    expect(sidebarRule).toContain('overflow-y: auto;')
    expect(sidebarRule).toContain('overscroll-behavior: contain;')
    expect(appStyles).toContain('.main-area,\n  .main-content {')
    expect(mainScrollRule).toContain('.main-content')
    expect(mainScrollRule).toContain('min-height: 0;')
    expect(mainScrollRule).toContain('overflow-y: auto;')
    expect(mainScrollRule).toContain('overscroll-behavior: contain;')
  })

  it('keeps period status chips centered inside their background pills', () => {
    const periodHeaderRule = lastCssRule('.full-matrix-table thead th.full-matrix-period-heading,\n.full-matrix-table thead th.full-matrix-period-status')
    const identityHeaderRule = lastCssRule('.full-matrix-table thead th.full-matrix-sticky--identity')
    const periodHeadingLineRule = lastCssRule('.full-matrix-period-heading__line')
    const statusPillRule = lastCssRule('.full-matrix-period-status__pill')
    const statusHeaderPillRule = lastCssRule('.full-matrix-table thead th span.full-matrix-period-status__pill.full-matrix-period-status__pill')
    const okStatusHeaderRule = lastCssRule('.full-matrix-table thead th span.full-matrix-period-status__pill--ok.full-matrix-period-status__pill--ok')
    const statusDotRule = lastCssRule('.full-matrix-period-status__pill::before')
    const weekBadgeRule = lastCssRule('.full-matrix-table thead th .full-matrix-week-badge')
    const dateLabelRule = lastCssRule('.full-matrix-table thead th .full-matrix-period-date-label')

    expect(identityHeaderRule).toContain('color: var(--color-heading);')
    expect(identityHeaderRule).toContain('font-size: 12.5px;')
    expect(identityHeaderRule).toContain('padding: 6px 14px;')
    expect(identityHeaderRule).toContain('text-align: center;')
    expect(identityHeaderRule).toContain('text-transform: none;')
    expect(periodHeaderRule).toContain('text-align: center;')
    expect(periodHeaderRule).toContain('vertical-align: middle;')
    expect(periodHeaderRule).toContain('padding: 6px 14px;')
    expect(periodHeaderRule).toContain('color: var(--color-text-secondary);')
    expect(periodHeadingLineRule).toContain('display: inline-flex;')
    expect(periodHeadingLineRule).toContain('align-items: center;')
    expect(periodHeadingLineRule).toContain('gap: 6px;')
    expect(statusPillRule).toContain('display: inline-flex;')
    expect(statusPillRule).toContain('align-items: center;')
    expect(statusPillRule).toContain('justify-content: center;')
    expect(statusPillRule).toContain('width: calc(100% - 8px);')
    expect(statusPillRule).toContain('box-sizing: border-box;')
    expect(statusPillRule).toContain('line-height: 1;')
    expect(statusPillRule).toContain('white-space: nowrap;')
    expect(statusPillRule).toContain('border: 1px solid color-mix(in srgb, var(--color-text-muted) 12%, transparent);')
    expect(statusPillRule).toContain('border-radius: var(--radius);')
    expect(statusPillRule).toContain('font-weight: 700;')
    expect(statusHeaderPillRule).toContain('display: inline-flex;')
    expect(statusHeaderPillRule).toContain('justify-content: center;')
    expect(statusHeaderPillRule).toContain('margin-top: 0;')
    expect(statusHeaderPillRule).toContain('font-weight: 700;')
    expect(statusDotRule).toContain('flex: 0 0 auto;')
    expect(statusDotRule).toContain('background: currentColor;')
    expect(weekBadgeRule).toContain('display: inline-flex;')
    expect(weekBadgeRule).toContain('align-items: center;')
    expect(weekBadgeRule).toContain('justify-content: center;')
    expect(weekBadgeRule).toContain('box-sizing: border-box;')
    expect(weekBadgeRule).toContain('font-family: var(--font-numeric);')
    expect(weekBadgeRule).toContain('font-size: 12px;')
    expect(weekBadgeRule).toContain('min-height: 22px;')
    expect(weekBadgeRule).toContain('border: 1px solid color-mix(in srgb, var(--color-brand) 16%, transparent);')
    expect(dateLabelRule).toContain('font-family: var(--font-mono);')
    expect(dateLabelRule).toContain('color: var(--color-text-secondary);')
    expect(okStatusHeaderRule).toContain('border-color: color-mix(in srgb, var(--color-ok) 18%, var(--color-border-panel));')
    expect(okStatusHeaderRule).toContain('background: color-mix(in srgb, var(--color-ok) 10%, var(--color-surface));')
    expect(okStatusHeaderRule).toContain('color: var(--color-ok);')
  })

  it('keeps filter controls aligned and removes inherited board gaps', () => {
    const filterGridRule = firstCssRule('#full-matrix-filters-panel .full-matrix-filter-grid')
    const boardRule = lastCssRule('.full-matrix-board')

    expect(appStyles).not.toContain('#full-matrix-filters-panel .panel')
    expect(appStyles).not.toContain('#full-matrix-filters-panel .panel-heading')
    expect(filterGridRule).toContain('justify-content: start;')
    expect(filterGridRule).toContain('gap: 8px;')
    expect(boardRule).toContain('display: block;')
    expect(boardRule).toContain('gap: 0;')
  })

  it('keeps the drill drawer on the shared modal layer below floating plan controls', () => {
    const drawerRule = appCssRuleContaining('.drill-drawer', 'z-index:')

    expect(drawerRule).toContain('z-index: var(--trada-z-modal);')
    expect(appStyles).not.toContain('--trada-z-top-layer')
  })

  it('renders the matrix identity column with warehouse as the primary label', () => {
    const identityRule = lastCssRule('.full-matrix-sticky--identity')
    const dimensionRule = lastCssRule('.full-matrix-table th.full-matrix-dimension')
    const warehouseRule = lastCssRule('.full-matrix-table th.full-matrix-dimension .full-matrix-dimension__warehouse')
    const warehouseTextRule = lastCssRule('.full-matrix-table th.full-matrix-dimension .full-matrix-dimension__warehouse > span')
    const productRule = lastCssRule('.full-matrix-table th.full-matrix-dimension .full-matrix-dimension__product')
    const productTextRule = lastCssRule('.full-matrix-table th.full-matrix-dimension .full-matrix-dimension__product > span')
    const stockRule = lastCssRule('.full-matrix-table th.full-matrix-dimension .full-matrix-dimension__stock')

    expect(identityRule).toContain('width: 190px;')
    expect(identityRule).toContain('min-width: 190px;')
    expect(dimensionRule).toContain('padding: 14px 16px;')
    expect(dimensionRule).toContain('vertical-align: middle;')
    expect(warehouseRule).toContain('display: flex;')
    expect(warehouseRule).toContain('align-items: center;')
    expect(warehouseTextRule).toContain('margin: 0;')
    expect(warehouseTextRule).toContain('color: inherit;')
    expect(productRule).toContain('display: flex;')
    expect(productRule).toContain('align-items: baseline;')
    expect(productRule).toContain('margin-top: 6px;')
    expect(productTextRule).toContain('display: inline;')
    expect(productTextRule).toContain('margin: 0;')
    expect(stockRule).toContain('display: inline;')
    expect(stockRule).toContain('font-family: var(--font-mono);')
  })

  it('uses the design-system numeric treatment and spaced signs inside matrix cards', () => {
    const valueRule = lastCssRule('.full-matrix-cell .full-matrix-cell__value,\n.full-matrix-cell .full-matrix-cell__row span:last-child,\n.full-matrix-cell .full-matrix-cell__num--in,\n.full-matrix-cell .full-matrix-cell__num--neg')

    expect(valueRule).toContain('font-family: var(--font-mono);')
    expect(valueRule).toContain('font-variant-numeric: tabular-nums;')
  })

  it('renders legend swatches with the same state treatment as matrix cards', () => {
    const overviewRule = redesignStyles.match(/\.full-matrix-page,\s*\.matrix-risk-badges\s*\{[^}]+\}/)?.[0] ?? ''
    const swatchRule = lastCssRule('.full-matrix-legend__swatch')
    const okRule = lastCssRule('.full-matrix-legend__swatch--ok')
    const riskRule = lastCssRule('.full-matrix-legend__swatch--risk')
    const criticalRule = lastCssRule('.full-matrix-legend__swatch--critical')
    const missingRule = lastCssRule('.full-matrix-legend__swatch--missing')
    const riskCriticalCellRule = lastCssRule('.full-matrix-cell--risk,\n.full-matrix-cell--critical')
    const missingCellRule = lastCssRule('.full-matrix-cell--missing')
    const missingTextRule = lastCssRule('.full-matrix-cell--missing .full-matrix-cell__label,\n.full-matrix-cell--missing .full-matrix-cell__row,\n.full-matrix-cell--missing .full-matrix-cell__row span:last-child,\n.full-matrix-cell--missing .full-matrix-cell__unit,\n.full-matrix-cell--missing .full-matrix-cell__value,\n.full-matrix-cell--missing .full-matrix-cell__num--in,\n.full-matrix-cell--missing .full-matrix-cell__row:nth-child(4) span:last-child,\n.full-matrix-cell--missing .full-matrix-cell__row .full-matrix-cell__num--neg,\n.full-matrix-cell--missing .full-matrix-cell__runway')
    const finalMissingTextRule = lastCssRule('.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__headline,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__headline > *,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__label,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__row,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__row > span,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__unit,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__value,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__num--in,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__row .full-matrix-cell__num--neg,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__footer,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__runway,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__runway > *,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__stockout')
    const finalMissingInboundRule = lastCssRule('.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__num--in')
    const sidebarMissingRule = lastCssRule('.matrix-risk-badge--missing')
    const sidebarCriticalRule = lastCssRule('.matrix-risk-badge--critical')
    const sidebarRiskRule = lastCssRule('.matrix-risk-badge--risk')

    expect(overviewRule).toContain('--full-matrix-risk-line: color-mix(in srgb, var(--coverage-warning-fg) 30%, var(--coverage-warning-bg));')
    expect(overviewRule).toContain('.matrix-risk-badges')
    expect(overviewRule).not.toContain('padding:')
    expect(appStyles).not.toContain('.workspace:has(.full-matrix-overview)')
    expect(swatchRule).toContain('width: 28px;')
    expect(swatchRule).not.toContain('border-left-width: 4px;')
    expect(okRule).not.toContain('border-left-color')
    expect(riskRule).toContain('border-color: color-mix(in srgb, var(--full-matrix-risk-line) 68%, var(--color-border-panel));')
    expect(riskRule).toContain('border-left-color: var(--full-matrix-risk-line);')
    expect(riskRule).toContain('border-left-width: 4px;')
    expect(criticalRule).toContain('border-left-color: var(--full-matrix-critical-line);')
    expect(criticalRule).toContain('border-left-width: 4px;')
    expect(missingRule).not.toContain('border-left-color')
    expect(missingRule).toContain('background: var(--full-matrix-missing-bg);')
    expect(riskCriticalCellRule).toContain('border-left-width: 4px;')
    expect(missingCellRule).not.toContain('border-left-color')
    expect(missingCellRule).toContain('background: var(--full-matrix-missing-bg);')
    expect(missingTextRule).toContain('color: var(--full-matrix-missing-fg);')
    expect(finalMissingTextRule).toContain('color: var(--full-matrix-missing-fg);')
    expect(finalMissingInboundRule).toContain('color: var(--full-matrix-missing-fg) !important;')
    expect(sidebarMissingRule).toContain('background: var(--full-matrix-missing-bg);')
    expect(sidebarMissingRule).toContain('border-color: var(--full-matrix-missing-line);')
    expect(sidebarMissingRule).toContain('color: var(--full-matrix-missing-fg);')
    expect(sidebarCriticalRule).toContain('background: var(--full-matrix-critical-bg);')
    expect(sidebarCriticalRule).toContain('border-color: var(--full-matrix-critical-line);')
    expect(sidebarCriticalRule).toContain('color: var(--full-matrix-critical-fg);')
    expect(sidebarRiskRule).toContain('background: var(--full-matrix-risk-bg);')
    expect(sidebarRiskRule).toContain('border-color: var(--full-matrix-risk-line);')
    expect(sidebarRiskRule).toContain('color: var(--full-matrix-risk-fg);')
  })

  it('distinguishes a forecast lower bound and keeps ending values prominent on red cards', async () => {
    const response = structuredClone(matrixResponse)
    Object.assign(response.rows[0].cells['2026-06-01'], { runwayDays: 7, runwayCensored: true })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    expect(within(table).getByRole('button', { name: /可撑 ≥ 7 天/ })).toBeInTheDocument()
    expect(table.querySelector('.full-matrix-cell__ending .formula-value__content')).toHaveTextContent('-100')
    expect(lastCssRule('.full-matrix-cell .full-matrix-cell__ending .formula-value__content')).toContain('font-size: 24px')
    expect(lastCssRule('.full-matrix-cell.full-matrix-cell--missing .formula-value__content,\n.full-matrix-cell.full-matrix-cell--missing .formula-value__content span,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__row span:last-child i')).toContain('color: var(--full-matrix-missing-fg)')
    expect(appCssRuleContaining('.full-matrix-scroll', '--trada-table-viewport-max-height: none')).toBeTruthy()
  })

  it('preserves the selected forecast model when switching display grain', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} planModel="daily_linear" onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(within(screen.getByRole('group', { name: '颗粒度' })).getByRole('button', { name: /^日$/ }))
    await waitFor(() => {
      const query = new URL(String(fetchMock.mock.calls.at(-1)?.[0]), 'http://localhost').searchParams
      expect(query.get('grain')).toBe('day')
      expect(query.get('planModel')).toBe('daily_linear')
    })
  })

  it('leaves zero and missing flow quantities blank without chips or signs', async () => {
    const response = structuredClone(matrixResponse)
    Object.assign(response.rows[0].cells['2026-06-01'], {
      customerOrderQtyTon: '0.000', uncoveredPlannedQtyTon: '0.000', inboundQtyTon: null,
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = table.querySelector('.full-matrix-cell')!
    expect(card.querySelectorAll('.full-matrix-cell__flow')).toHaveLength(0)
    for (const label of ['订单', '计划余量', '入仓']) {
      expect(within(card as HTMLElement).getByText(label).parentElement).toHaveTextContent(new RegExp(`^${label}$`))
    }
  })

  it('keeps incoming stock green and boxed independently of every risk background', async () => {
    const response = structuredClone(matrixResponse)
    Object.assign(response.rows[0].cells['2026-06-01'], { inboundQtyTon: '846.720', customerOrderQtyTon: '120.000' })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = table.querySelector('.full-matrix-cell')!
    const style = document.createElement('style')
    style.textContent = appStyles + readFileSync(resolve(__dirname, './FullMatrixPage.css'), 'utf8')
    document.head.append(style)
    try {
      for (const status of ['ok', 'risk', 'critical', 'missing', 'pending']) {
        card.className = `full-matrix-cell full-matrix-cell--${status}`
        const incoming = card.querySelector('.full-matrix-cell__row--in > .formula-value')!
        const outgoing = card.querySelector('.full-matrix-cell__row--out > .formula-value')!
        expect(incoming).toHaveTextContent('+ 846.72')
        expect(outgoing).toHaveTextContent('− 120')
        expect(getComputedStyle(incoming).backgroundColor, status).toBe('rgb(212, 244, 228)')
        expect(getComputedStyle(incoming).getPropertyValue('--matrix-flow-ink'), status).toBe('#13734e')
        expect(getComputedStyle(incoming.querySelector('.formula-value__content > span')!).color, status).toBe('var(--matrix-flow-ink)')
        expect(getComputedStyle(outgoing).backgroundColor, status).toBe('rgb(255, 235, 206)')
        expect(getComputedStyle(outgoing).getPropertyValue('--matrix-flow-ink'), status).toBe('#87420c')
        expect(getComputedStyle(incoming).borderTopWidth, status).toBe('0px')
      }
    } finally {
      style.remove()
    }
  })

  it('keeps long balances and stockout details on one line with uniform card tracks', async () => {
    const response = structuredClone(matrixResponse)
    Object.assign(response.rows[0].cells['2026-06-01'], {
      projectedBalanceQtyTon: '-1777.766',
      intraPeriodStockoutDate: '2026-06-01',
      intraPeriodStockoutShortageQtyTon: '1777.766',
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} embedded />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = table.querySelector('.full-matrix-cell')!
    const style = document.createElement('style')
    style.textContent = appStyles + readFileSync(resolve(__dirname, './FullMatrixPage.css'), 'utf8')
    document.head.append(style)
    try {
      for (const status of ['ok', 'risk', 'critical', 'missing', 'pending']) {
        card.className = `full-matrix-cell full-matrix-cell--${status}`
        expect(getComputedStyle(card).gridTemplateColumns, status).toBe('minmax(0, 1fr)')
        const ending = card.querySelector('.full-matrix-cell__ending')!
        expect(getComputedStyle(ending).display, status).toBe('grid')
        expect(getComputedStyle(ending).alignSelf, status).toBe('stretch')
        expect(getComputedStyle(ending).gridTemplateRows, status).toBe('auto')
        expect(ending.querySelector('.full-matrix-cell__ending-label > i')).not.toBeNull()
        expect(ending.querySelector('.formula-value__content > i')).toBeNull()
        expect(getComputedStyle(ending.firstElementChild!).whiteSpace, status).toBe('nowrap')
        const number = ending.querySelector('.formula-value__content > span')!
        expect(number).toHaveTextContent('-1,777.766')
        expect(getComputedStyle(number).whiteSpace, status).toBe('nowrap')
        expect(getComputedStyle(number).overflowWrap, status).toBe('normal')
        const stockout = card.querySelector('.full-matrix-cell__stockout')!
        expect(getComputedStyle(stockout).whiteSpace, status).toBe('nowrap')
        expect(getComputedStyle(stockout).overflow, status).toBe('visible')
      }
    } finally {
      style.remove()
    }
  })

  it('pins both header rows together without fixed offsets that overlap taller date headings', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const style = document.createElement('style')
    style.textContent = [...appStyles.matchAll(/[^{}]*\.full-matrix-[^{}]*\{[^{}]*\}/g)]
      .map(([rule]) => rule).join('\n')
    document.head.appendChild(style)
    try {
      const header = table.querySelector('thead')!
      expect(header.rows).toHaveLength(2)
      expect(getComputedStyle(header).position).toBe('sticky')
      expect(getComputedStyle(header).top).toBe('0px')
      for (const cell of header.querySelectorAll('th:not(.full-matrix-sticky)')) {
        expect(getComputedStyle(cell).position).toBe('static')
        expect(getComputedStyle(cell).top).toBe('auto')
      }
      const corner = header.querySelector('.full-matrix-sticky')!
      expect(getComputedStyle(corner).position).toBe('sticky')
      expect(getComputedStyle(corner).left).toBe('0px')
      expect(getComputedStyle(corner).top).toBe('auto')
      const rowHeader = table.querySelector('tbody .full-matrix-sticky')!
      expect(Number(getComputedStyle(header).zIndex)).toBeGreaterThan(Number(getComputedStyle(rowHeader).zIndex))
    } finally {
      style.remove()
    }
  })

  it('prioritizes ending readings across every matrix background through the complete CSS cascade', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} embedded onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = table.querySelector('.full-matrix-cell')!
    const style = document.createElement('style')
    style.textContent = appStyles
    document.head.append(style)
    try {
      for (const status of ['ok', 'risk', 'critical', 'missing', 'pending']) {
        card.className = `full-matrix-cell full-matrix-cell--${status}`
        const opening = getComputedStyle(card.querySelector('.full-matrix-cell__value')!)
        const ending = getComputedStyle(card.querySelector('.full-matrix-cell__ending .formula-value__content')!)
        const endingNumber = getComputedStyle(card.querySelector('.full-matrix-cell__ending .formula-value__content > span')!)
        expect(parseFloat(ending.fontSize), status).toBeGreaterThan(parseFloat(opening.fontSize))
        expect(Number(ending.fontWeight), status).toBeGreaterThan(Number(opening.fontWeight))
        expect(opening.color, status).toBe('var(--matrix-opening-ink)')
        expect(ending.color, status).toBe('var(--matrix-ending-ink)')
        expect(endingNumber.color, status).toBe('var(--matrix-ending-ink)')
      }
    } finally {
      style.remove()
    }
  })

  it('shows opening balance as the card headline with order plan and ending balance details', async () => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const matrixCell = within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ })

    expect(screen.queryByLabelText('指标')).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '库存缺口' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择客户' })).not.toBeInTheDocument()
    expect(screen.queryByText('全部客户')).not.toBeInTheDocument()
    expect(within(table).queryByText('SKU-001')).not.toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '大仓 · 产品' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '客户 / 产品' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '产品' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '大仓 / 当前库存' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '大仓库存' })).not.toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'W23 26/06/01-26/06/07' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: 'W23' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '26/06/01-26/06/07' })).not.toBeInTheDocument()
    expect(within(table).getByText('06/01-07')).toHaveClass('full-matrix-period-date-label')
    expect(within(table).queryByRole('columnheader', { name: '2026/06/01 至 2026/06/07' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: 'W23 06-01~06-07' })).not.toBeInTheDocument()
    expect(within(table).getByText('W23')).toHaveClass('full-matrix-week-badge')
    expect(within(table).queryByText('塔斯汀')).not.toBeInTheDocument()
    expect(within(table).getByText('起酥油')).toBeInTheDocument()
    expect(within(table).getByText('南沙仓')).toBeInTheDocument()
    expect(within(table).getByText('200吨')).toHaveClass('full-matrix-dimension__stock')
    expect(within(table).queryByText(/日耗/)).not.toBeInTheDocument()
    expect(within(table).queryByText(/周转/)).not.toBeInTheDocument()
    expect(matrixCell).toHaveAccessibleName(/起酥油/)
    expect(matrixCell).toHaveAccessibleName(/南沙仓/)
    expect(matrixCell).toHaveAccessibleName(/26\/06\/01-26\/06\/07/)
    expect(matrixCell).toHaveAccessibleName(/断供/)
    expect(matrixCell).toHaveAccessibleName(/期初 200 吨/)
    expect(matrixCell).toHaveAccessibleName(/订单 − 80 吨/)
    expect(matrixCell).toHaveAccessibleName(/计划 − 220 吨/)
    expect(matrixCell).toHaveAccessibleName(/期末余量 -100 吨/)
    expect(matrixCell).toHaveAccessibleName(/可撑 0 天/)
    expect(matrixCell).toHaveClass('full-matrix-cell--missing')
    expect(matrixCell).toHaveTextContent('200 吨')
    expect(matrixCell).toHaveTextContent('期初')
    await user.hover(within(matrixCell).getByText('200'))
    const openingTooltip = screen.getByRole('tooltip', { name: /期初库存/ })
    expect(openingTooltip.parentElement).toHaveClass('trada-floating-layer')
    expect(openingTooltip).toHaveTextContent('上周期期末余量')
    await user.unhover(within(matrixCell).getByText('200'))
    expect(matrixCell).not.toHaveTextContent('300 吨')
    expect(matrixCell).not.toHaveTextContent('断供')
    expect(within(matrixCell).queryByText('客户需求')).not.toBeInTheDocument()
    expect(screen.queryByText('大数字：期初 · 明细：订单 / 计划 / 期末')).not.toBeInTheDocument()
    expect(within(matrixCell).getByText('订单')).toBeInTheDocument()
    expect(within(matrixCell).getByText('− 80')).toBeInTheDocument()
    expect(within(matrixCell).getByText('计划余量')).toBeInTheDocument()
    expect(within(matrixCell).getByText('− 220')).toBeInTheDocument()
    await user.hover(within(matrixCell).getByText('− 220'))
    expect(screen.getByRole('tooltip', { name: /计划消耗/ })).toHaveTextContent('完整计划先按当前设置放大，再扣除同周期已登记订单后的剩余需求')
    await user.unhover(within(matrixCell).getByText('− 220'))
    expect(within(matrixCell).getByText('可撑 0 天')).toBeInTheDocument()
    expect(within(matrixCell).getByText('期末')).toBeInTheDocument()
    expect(within(matrixCell).getByText('-100')).toBeInTheDocument()
    await user.hover(within(matrixCell).getByText('-100'))
    const endingTooltip = screen.getByRole('tooltip', { name: /期末余量/ })
    expect(endingTooltip.parentElement).toHaveClass('trada-floating-layer')
    expect(endingTooltip).toHaveTextContent('期初库存 + 入仓补充 - 订单消耗 - 计划消耗')
    expect(within(matrixCell).queryByText('库存缺口')).not.toBeInTheDocument()
    expect(matrixCell).not.toHaveTextContent('预警')

    const legend = screen.getByRole('group', { name: '颜色说明' })
    expect(within(legend).getAllByText(/没问题|风险|高风险|断供/)).toHaveLength(5)
    expect(legend).toHaveTextContent('没问题')
    expect(legend).toHaveTextContent('风险')
    expect(legend).toHaveTextContent('高风险')
    expect(legend).toHaveTextContent('断供')
    expect(legend).toHaveTextContent('计划风险')
    expect(legend).not.toHaveTextContent('读数')
    expect(legend).not.toHaveTextContent('订单 / 计划')
    expect(legend).not.toHaveTextContent('入仓 到货')
    expect(legend).not.toHaveTextContent('期末 较期初')
    expect(screen.queryByText('期末 = 期初 + 入仓 - 订单 - 计划')).not.toBeInTheDocument()
    expect(legend).not.toHaveTextContent('稳')
    expect(legend).not.toHaveTextContent('关注')
    expect(legend).not.toHaveTextContent('无变化')
  })

  it('keeps a single legend explanation full width across the complete CSS cascade', () => {
    const surfaceRules = appCssRules('.full-matrix-legend-detail').join('\n')
    const itemRules = appCssRules('.full-matrix-legend-detail__item').join('\n')
    expect(surfaceRules).toContain('grid-template-columns: minmax(0, 1fr)')
    expect(surfaceRules).not.toMatch(/grid-template-columns:\s*repeat\(/)
    expect(surfaceRules).not.toMatch(/flex:\s*1\s+0\s+100%/)
    expect(itemRules).toContain('grid-template-columns: auto minmax(0, 1fr)')
    expect(appCssRules('.full-matrix-legend-detail__item > span').join('\n')).toContain('grid-column: 1 / -1')
  })

  it.each(['没问题', '风险', '高风险', '断供'])('keeps %s explanation in a single status-scoped portal', async (label) => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.hover(screen.getByLabelText(`${label}状态说明`))
    const detail = await screen.findByRole('tooltip', { name: `${label}说明` })
    expect(detail.parentElement).toHaveClass('trada-floating-layer')
    expect(detail).toHaveClass('full-matrix-page', 'full-matrix-legend-detail')
    expect(detail.querySelectorAll('.full-matrix-legend-detail__item')).toHaveLength(1)
    expect(detail.querySelector('strong')).toHaveTextContent(label)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('tooltip', { name: `${label}说明` })).not.toBeInTheDocument())
  })

  it('shows each status explanation on hover without a click-opened legend panel', async () => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })
    const legend = screen.getByRole('group', { name: '颜色说明' })
    const riskItem = within(legend).getByText('风险').closest('.full-matrix-legend__item')
    expect(riskItem).toBeTruthy()
    expect(within(legend).queryByRole('button', { name: '风险' })).not.toBeInTheDocument()
    expect(screen.queryByRole('note', { name: '颜色说明详情' })).not.toBeInTheDocument()

    await user.hover(riskItem as HTMLElement)

    const detail = await screen.findByRole('tooltip', { name: '风险说明' })
    expect(detail.parentElement).toHaveClass('trada-floating-layer')
    expect(detail).toHaveClass('full-matrix-page')
    expect(within(detail).getByText('风险')).toBeInTheDocument()
    expect(detail).not.toHaveTextContent('补货缺口')
    expect(detail).not.toHaveTextContent('未处理预警')
    expect(detail).toHaveTextContent('库存可撑 8-30 天')
    expect(detail).toHaveTextContent('30 天内可能断货')
    expect(detail).not.toHaveTextContent('库存可撑超过 30 天')
    expect(detail).not.toHaveTextContent('库存可撑 1-7 天')
    expect(detail).not.toHaveTextContent(/P[0-3]/)

    await user.unhover(riskItem as HTMLElement)
    await waitFor(() => expect(screen.queryByRole('tooltip', { name: '风险说明' })).not.toBeInTheDocument())
    expect(screen.queryByRole('tooltip', { name: '颜色说明' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '颜色说明' })).not.toBeInTheDocument()
  })

  it('labels dated arrivals before the word 到货 and uses the first stockout day gap', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse,
      rows: [{
        ...matrixResponse.rows[0],
        cells: {
          '2026-06-01': {
            ...matrixResponse.rows[0].cells['2026-06-01'],
            inboundQtyTon: '726.000',
            inboundEvents: [{ date: '2026-06-26', qtyTon: '726.000' }],
            intraPeriodStockoutDate: '2026-06-24',
            intraPeriodStockoutGapQtyTon: '14.000',
            intraPeriodLowestBalanceQtyTon: '-51.000',
            projectedBalanceQtyTon: '675.000',
            shortageQtyTon: '0.000',
          },
        },
      }],
    }))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const matrixCell = within(table).getByRole('button', { name: /06\/26 到货 \+ 726 吨/ })

    expect(matrixCell).toHaveAccessibleName(/06\/24断货｜缺口 14吨/)
    expect(within(matrixCell).getByText('入仓')).toBeInTheDocument()
    expect(within(matrixCell).getByText('+ 726')).toBeInTheDocument()
    expect(matrixCell).toHaveTextContent('06/24断货｜缺口 14吨')
    expect(matrixCell).not.toHaveTextContent('周内 06/24 断货')
    expect(matrixCell).not.toHaveTextContent('，缺口 14 吨')
    expect(matrixCell).not.toHaveTextContent('缺口 51 吨')
    expect(matrixCell).not.toHaveTextContent('缺口 0 吨')
    expect(matrixCell).not.toHaveTextContent('到货 06/26')
    expect(matrixCell).not.toHaveTextContent('透支')
  })

  it('maps backend matrix states into four visible card colors', async () => {
    const statusRows = [
      { key: 'covered', productName: '绿档 SKU', status: 'covered', label: '没问题', className: 'full-matrix-cell--ok' },
      { key: 'none', productName: '空档 SKU', status: 'none', label: '没问题', className: 'full-matrix-cell--ok' },
      { key: 'warning', productName: '黄档 SKU', status: 'warning', label: '风险', className: 'full-matrix-cell--risk' },
      { key: 'risk', productName: '橙档 SKU', status: 'risk', label: '风险', className: 'full-matrix-cell--risk' },
      { key: 'critical', productName: '红档 SKU', status: 'critical', label: '高风险', className: 'full-matrix-cell--critical' },
      { key: 'missing', productName: '黑档 SKU', status: 'missing', label: '断供', className: 'full-matrix-cell--missing' },
    ]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse,
      summary: {
        ...matrixResponse.summary,
        comboCount: statusRows.length,
        totalRowCount: statusRows.length,
      },
      rows: statusRows.map(({ key, productName, status }) => ({
        ...matrixResponse.rows[0],
        rowKey: `${key}::WH-001`,
        productId: key,
        productName,
        cells: {
          '2026-06-01': {
            ...matrixResponse.rows[0].cells['2026-06-01'],
            status,
            projectedDemandQtyTon: status === 'none' ? '0.000' : '300.000',
            projectedBalanceQtyTon: status === 'missing' ? '-100.000' : '100.000',
            shortageQtyTon: status === 'missing' ? '100.000' : '0.000',
          },
        },
      })),
      totalRowCount: statusRows.length,
    }))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    for (const row of statusRows) {
      const card = within(table).getByRole('button', { name: new RegExp(`${row.productName}.*${row.label}`) })
      expect(card).toHaveClass(row.className)
      expect(card.className).not.toMatch(/full-matrix-cell--covered|full-matrix-cell--warning|full-matrix-cell--none/)
    }
  })

  it('opens a matrix cell with source order plan inventory and inbound details', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/inspection/full-matrix-detail')) return jsonResponse(detailResponse)
      return jsonResponse(matrixResponse)
    })

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ }))

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith('/api/inspection/full-matrix-detail?'))).toBe(true)
    })

    const drawer = await screen.findByRole('dialog', { name: /单元格明细/ })
    expect(within(drawer).getByText('单元格明细 · W23 · 26/06/01-26/06/07')).toBeInTheDocument()
    expect(within(drawer).getByRole('heading', { name: '起酥油' })).toBeInTheDocument()
    expect(within(drawer).getByText('南沙仓')).toBeInTheDocument()
    expect(within(drawer).getByText('本期增减来源')).toBeInTheDocument()
    expect(within(drawer).getByText('期初')).toBeInTheDocument()
    expect(within(drawer).getByText('期末')).toBeInTheDocument()
    expect(within(drawer).getByText('可撑')).toBeInTheDocument()
    // Exercise the cascade, not just the presence of the warning declaration.
    const summaryStyle = document.createElement('style')
    summaryStyle.textContent = [...redesignStyles.matchAll(/[^{}]*\.full-matrix-drawer-summary[^{}]*\{[^{}]*\}/g)]
      .map(([rule]) => rule)
      .join('\n')
      .replaceAll('var(--color-heading)', '#1c2a25')
      .replaceAll('var(--color-warning)', '#b06f1c')
      .replaceAll('var(--color-text-secondary)', '#565f59')
      .replaceAll('color-mix(in srgb, var(--color-danger) 65%, #1c2a25)', '#753829')
    document.head.appendChild(summaryStyle)
    try {
      const summary = drawer.querySelector('.full-matrix-drawer-summary')!
      const opening = within(summary as HTMLElement).getByText('期初').nextElementSibling!
      const ending = within(summary as HTMLElement).getByText('期末').nextElementSibling!
      const runway = within(summary as HTMLElement).getByText('可撑').nextElementSibling!
      expect(getComputedStyle(opening).color).toBe('rgb(86, 95, 89)')
      expect(parseFloat(getComputedStyle(ending).fontSize)).toBeGreaterThan(parseFloat(getComputedStyle(opening).fontSize))
      expect(getComputedStyle(ending).color).toBe('rgb(117, 56, 41)')
      expect(getComputedStyle(runway).color).toBe('rgb(176, 111, 28)')
    } finally {
      summaryStyle.remove()
    }
    expect(within(drawer).getByText('− 80')).toBeInTheDocument()
    expect(within(drawer).getByText('− 220')).toBeInTheDocument()
    expect(within(drawer).getByText('本周期无到货 · 可安排船期补充')).toBeInTheDocument()
    expect(within(drawer).queryByRole('heading', { name: '库存明细' })).not.toBeInTheDocument()

    expect(within(drawer).getByRole('heading', { name: '订单' })).toBeInTheDocument()
    const orderList = within(drawer).getByRole('list', { name: '订单明细列表' })
    expect(within(orderList).getByText('塔斯汀')).toBeInTheDocument()
    expect(within(orderList).getByText('订单日期')).toBeInTheDocument()
    expect(within(orderList).getByText('订单量')).toBeInTheDocument()
    expect(within(orderList).getByText('到港')).toBeInTheDocument()
    expect(within(orderList).getByText('入仓')).toBeInTheDocument()
    expect(within(orderList).getByText('2026/06/02')).toBeInTheDocument()
    expect(within(orderList).getByText('50 吨')).toBeInTheDocument()
    expect(within(orderList).getByText('2026/06/03')).toBeInTheDocument()
    expect(within(orderList).getByText('2026/06/05')).toBeInTheDocument()
    expect(within(drawer).getByRole('heading', { name: '计划' })).toBeInTheDocument()
    expect(screen.getByText('PLAN-FULL-MATRIX-DETAIL')).toBeInTheDocument()
    expect(screen.getByText('2026/06/03 至 2026/06/07')).toBeInTheDocument()
expect(screen.getByText('200 吨')).toBeInTheDocument()
    expect(screen.getByText('库存有效日期 2026/06/01 · 来源 manual')).toBeInTheDocument()
    expect(within(drawer).queryByText('冻结')).not.toBeInTheDocument()
    expect(within(drawer).getByRole('heading', { name: '入仓' })).toBeInTheDocument()
    expect(screen.getByText('SHIP-DETAIL-001')).toBeInTheDocument()
    expect(screen.getByText('已订舱')).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /查看缺口明细/ })).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /看 SKU 时间线/ })).toBeInTheDocument()
  })

  it('hides unavailable replenishment and timeline destinations in summary drawers', async () => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(screen.getByRole('button', { name: /风险组合/ }))
    const drawer = await screen.findByRole('dialog', { name: /风险组合/ })
    expect(within(drawer).queryByRole('button', { name: '查看缺口明细' })).not.toBeInTheDocument()
    expect(within(drawer).queryByRole('button', { name: '看 SKU 时间线' })).not.toBeInTheDocument()
  })

  it('opens summary cards in a drawer before drilling into the matrix', async () => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(screen.getByRole('button', { name: /风险组合/ }))

    const drawer = await screen.findByRole('dialog', { name: /风险组合/ })
    expect(within(drawer).queryByText('塔斯汀')).not.toBeInTheDocument()
    expect(within(drawer).getByText('起酥油')).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /查看缺口明细/ })).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /看 SKU 时间线/ })).toBeInTheDocument()
  })

  it('uses explicit choice menus for product and warehouse filters without customer filtering', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    const user = userEvent.setup()

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })

    expect(screen.queryByRole('combobox', { name: '搜索客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '搜索产品' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '搜索大仓' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '客户选项' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('combobox', { name: '选择产品' }))
    await user.click(screen.getByRole('button', { name: '启用产品多选' }))
    await user.click(screen.getByRole('checkbox', { name: '选择产品 起酥油' }))
    expect(screen.getByRole('combobox', { name: '选择产品' })).toHaveTextContent('起酥油')

    await user.click(screen.getByRole('combobox', { name: '选择大仓' }))
    await user.click(screen.getByRole('option', { name: '南沙仓' }))
    expect(screen.getByRole('combobox', { name: '选择大仓' })).toHaveTextContent('南沙仓')

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('productIds=SKU-001'))).toBe(true)
    })
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('warehouseIds=WH-001'))).toBe(true)
    })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds='))).toBe(false)
  })

  it('uses the ordered unified default customer group for the full matrix and its detail', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      jsonResponse(String(input).includes('full-matrix-detail') ? detailResponse : matrixResponse))
    const multiCustomerData = {
      ...data,
      customers: [...data.customers, { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' }],
    }

    render(<FullMatrixPage
      data={multiCustomerData}
      user={{
        id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
        defaultAllCustomers: false, defaultCustomerIds: ['CUST-002', 'CUST-001'],
      }}
      onOpenShortage={vi.fn()}
      onOpenTrend={vi.fn()}
    />)

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds=CUST-002%2CCUST-001'))).toBe(true)
    await user.click(within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => (
      String(input).includes('full-matrix-detail') && String(input).includes('customerIds=CUST-002%2CCUST-001')
    ))).toBe(true))
  })

  it('gives an explicit URL customer group precedence over saved full-matrix defaults', async () => {
    window.history.replaceState(null, '', '/?view=full_matrix&customerIds=CUST-001')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(<FullMatrixPage
      data={data}
      user={{
        id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
        defaultAllCustomers: false, defaultCustomerIds: ['CUST-001'],
      }}
      onOpenShortage={vi.fn()}
      onOpenTrend={vi.fn()}
    />)

    await screen.findByRole('table', { name: '全盘透视矩阵' })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds=CUST-001'))).toBe(true)
  })

  it('keeps default-all and legacy unconfigured full-matrix behavior unfiltered', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    const props = { data, onOpenShortage: vi.fn(), onOpenTrend: vi.fn() }
    const { unmount } = render(<FullMatrixPage {...props} user={{
      id: 'USER-PLANNER', username: 'planner', displayName: '计划员', role: 'planner',
      defaultAllCustomers: true, defaultCustomerIds: ['CUST-001'],
    }} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('customerIds=')

    unmount()
    render(<FullMatrixPage {...props} user={{
      id: 'USER-LEGACY', username: 'legacy', displayName: '旧账号', role: 'planner',
      defaultCustomerIds: null, defaultManagedCustomerIds: ['CUST-001'],
    }} />)
    await waitFor(() => {
      const lastMatrixRequest = [...fetchMock.mock.calls].reverse().find(([input]) => String(input).includes('/api/inspection/full-matrix?'))
      expect(String(lastMatrixRequest?.[0])).not.toContain('customerIds=')
    })
  })

  it('places warehouse and product filters in the table header with single-select menus by default', async () => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    const { container } = render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })

    const filterGrid = container.querySelector('.full-matrix-filter-grid')
    expect(filterGrid).toBeInTheDocument()
    expect(container.querySelector('.full-matrix-filter-row--primary')).not.toBeInTheDocument()
    expect(container.querySelector('.full-matrix-filter-row--dimensions')).not.toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).getByLabelText('开始')).toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).getByLabelText('结束')).toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).getByRole('group', { name: '颗粒度' })).toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).getByRole('switch', { name: '只看风险' })).toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).queryByRole('combobox', { name: '选择客户' })).not.toBeInTheDocument()
    expect(within(filterGrid as HTMLElement).queryByRole('combobox', { name: '选择产品' })).not.toBeInTheDocument()
    const header = container.querySelector('thead .full-matrix-dimension-filters') as HTMLElement
    expect(within(header).getByRole('combobox', { name: '选择产品' })).toBeInTheDocument()
    expect(within(header).getByRole('combobox', { name: '选择大仓' })).toBeInTheDocument()

    await user.click(within(header).getByRole('combobox', { name: '选择产品' }))

    const menu = screen.getByRole('group', { name: '产品选项' })
    expect(within(menu).getByRole('button', { name: '全部产品' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(menu).getByRole('button', { name: '启用产品多选' })).toHaveTextContent('多选')
    expect(within(menu).queryByRole('checkbox', { name: '选择产品 起酥油' })).not.toBeInTheDocument()
  })

  it('keeps compact signed chips scoped to the matrix without inherited inbound overrides', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ })
    expect(card.querySelectorAll('.formula-value.full-matrix-cell__flow--out')).toHaveLength(2)
    expect(card.querySelectorAll('.formula-value.full-matrix-cell__flow--in')).toHaveLength(0)
    expect(card.querySelector('.full-matrix-cell__num--in')).toBeNull()
    const compactStyles = readFileSync(resolve(__dirname, './FullMatrixPage.css'), 'utf8')
    expect(compactStyles).toContain('.full-matrix-page .formula-value.full-matrix-cell__flow {')
    expect(compactStyles).toContain('table-layout: fixed;')
    expect(compactStyles).toContain('var(--matrix-flow-ink)')
    expect(compactStyles).toContain('.full-matrix-page .full-matrix-table .full-matrix-cell__row--in > .formula-value')
  })

  it('keeps header filters available when the selected scope has no rows', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ ...matrixResponse, rows: [] }))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByText('暂无可透视组合')
    await user.click(screen.getByRole('combobox', { name: '选择大仓' }))
    await user.click(screen.getByRole('option', { name: '南沙仓' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes('warehouseIds=WH-001'))).toBe(true))
    await user.click(screen.getByRole('combobox', { name: '选择大仓' }))
    await user.click(screen.getByRole('button', { name: '全部大仓' }))
    await waitFor(() => expect(String(fetchMock.mock.calls.at(-1)?.[0])).not.toContain('warehouseIds='))
  })

  it('applies the local risk-only switch to the matrix query', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })

    await user.click(screen.getByRole('switch', { name: '只看风险' }))

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('riskOnly=true'))).toBe(true)
    })
  })
  it('keeps summary content, table DOM and scroll position during a deferred data-change refresh', async () => {
    let finish!: (response: Response) => void
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(matrixResponse))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
    render(<FullMatrixPage data={data} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const summary = screen.getByRole('group', { name: '全盘透视摘要' })
    const text = summary.textContent
    const scroller = table.closest('.full-matrix-scroll')!
    scroller.scrollLeft = 125
    act(() => window.dispatchEvent(new CustomEvent(STOKA_DATA_CHANGED_EVENT, { detail: { reason: 'feishu-sync' } })))
    expect(screen.getByRole('table', { name: '全盘透视矩阵' })).toBe(table)
    expect(summary.textContent).toBe(text)
    expect(scroller.scrollLeft).toBe(125)
    expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveClass('data-sync-status--loading')
    await act(async () => { finish(jsonResponse(matrixResponse)) })
    expect(screen.getByRole('table', { name: '全盘透视矩阵' })).toBe(table)
    expect(summary.textContent).toBe(text)
    expect(scroller.scrollLeft).toBe(125)
  })

})
