import { STOKA_DATA_CHANGED_EVENT } from '../../api/client'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FullMatrixPage } from './FullMatrixPage'
import { createFullMatrixFixtures, jsonResponse } from '../../../tests/fixtures/fullMatrixTestFixtures'

type MatrixFixtures = ReturnType<typeof createFullMatrixFixtures>
let data: MatrixFixtures['data']
let matrixResponse: MatrixFixtures['matrixResponse']
let detailResponse: MatrixFixtures['detailResponse']

beforeEach(() => {
  const fixtures = createFullMatrixFixtures()
  data = fixtures.data
  matrixResponse = fixtures.matrixResponse
  detailResponse = fixtures.detailResponse
})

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

})
