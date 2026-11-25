import { StrictMode, useState, type ReactNode } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { SupplyDemandTablePage } from './SupplyDemandTablePage'

function today() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }) }
function addDays(date: string, amount: number) { const value = new Date(`${date}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + amount); return value.toISOString().slice(0, 10) }

const data: AppData = {
  ...emptyData,
  products: [{ id: 'SKU-1', product_code: 'SKU-1', product_name: '起酥油', product_family: '油脂', specification: '16kg', box_weight_kg: null, box_conversion_rate: null, shelf_life_days: null, min_production_qty: null, status: 'active' }],
  warehouses: [{ id: 'WH-1', warehouse_code: 'WH-1', warehouse_name: '南沙仓', port_name: '南沙', region: '华南', warehouse_type: '星双耀港口大仓', status: 'active' }],
}

function response() {
  const businessDate = today()
  return {
    queryId: 'query-1', expiresAt: '2026-09-07T09:00:00.000Z', businessDate, readAt: '2026-09-07T08:00:00.000Z', planModel: 'iso_week_linear', calculationFreshness: { status: 'current', message: null }, calculationRunId: 'run-1', calculatedAt: '2026-09-07T08:00:00.000Z',
    query: { planModel: 'iso_week_linear', from: businessDate, to: businessDate, mode: 'horizon', horizonEnds: [6, 29, 89], customEnds: [], layout: 'wide', customerIds: [], productIds: [], warehouseIds: [], includeEmpty: false, filter: null, periodFilter: null, sort: [{ field: 'earliestStockoutDate', direction: 'asc' }], groupBy: ['warehouseName'], groupSort: [], pageSize: 100 },
    periods: [{ key: businessDate, label: '近期', start: businessDate, end: businessDate }],
    fields: [{ key: 'warehouseName', label: '仓库', kind: 'text', group: '身份', identity: true }, { key: 'productName', label: '产品', kind: 'text', group: '身份', identity: true }, { key: 'currentProjectedRunwayDays', label: '当前预计覆盖天数', kind: 'number', group: '库存事实' }, { key: 'projectedBalanceQtyTon', label: '期末余量', kind: 'number', group: '近期', periodKey: businessDate, unit: 'ton' }],
    items: [{ key: 'SKU-1::WH-1', rowKey: 'SKU-1::WH-1', periodKey: null, values: { warehouseName: '南沙仓', productName: '起酥油', currentProjectedRunwayDays: null, projectedBalanceQtyTon: -10 }, groupPath: ['南沙仓'] }],
    groups: [{ key: 'warehouse:南沙仓', parentKey: null, depth: 0, field: 'warehouseName', label: '南沙仓', path: ['南沙仓'], summary: { comboCount: 1, recordCount: 1, riskComboCount: 1, stockoutComboCount: 1, openAlertCount: 1, undatedAlertCount: 0, earliestStockoutDate: businessDate, lowestBalanceQtyTon: -10, totals: {} } }],
    summary: { comboCount: 1, recordCount: 1, riskComboCount: 1, stockoutComboCount: 1, openAlertCount: 1, undatedAlertCount: 0, earliestStockoutDate: businessDate, lowestBalanceQtyTon: -10, totals: { projectedBalanceQtyTon: -10 } }, totalRecords: 101, page: 1, pageCount: 2, nextCursor: 'cursor-2', previousCursor: null,
  }
}

function json(body: unknown) { return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }) }

describe('SupplyDemandTablePage', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/') })

  it('labels a personal projection without claiming its alerts have not been calculated', async () => {
    const result = { ...response(), isPersonalView: true, readOnly: true, calculationRunId: null, calculationFreshness: { status: 'missing', message: '个人即时推演' } }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(result))
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    expect(await screen.findByText('当前为个人计划预测。')).toBeInTheDocument()
    expect(screen.queryByText(/当前没有可用的预警批次/)).not.toBeInTheDocument()
    expect(screen.queryByText('请重新计算预警')).not.toBeInTheDocument()
  })

  it.each(['stale', 'missing'])('hides invalid persisted alert counts while preserving live forecasts when the calculation is %s', async (freshness) => {
    const result = response()
    result.calculationFreshness.status = freshness
    result.summary.openAlertCount = 7
    result.summary.undatedAlertCount = 3
    if (freshness === 'missing') result.summary.stockoutComboCount = 0
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(result))
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const summary = await screen.findByRole('group', { name: '供需明细摘要' })
    for (const id of ['undated-alerts', 'open-alerts']) {
      const item = summary.querySelector(`[data-summary-id="${id}"]`)
      expect(item).toHaveAttribute('data-summary-state', freshness === 'stale' ? 'stale' : 'unknown')
      expect(item).toHaveTextContent(freshness === 'stale' ? '预警已过期' : '预警待计算')
      expect(item?.querySelector('.trada-dynamic-summary__value')).not.toHaveTextContent(/[37]/)
      expect(item).not.toHaveTextContent('3 条预警无法确定发生日期')
    }
    for (const id of ['predicted-stockout', 'risk-combinations', 'lowest-balance']) {
      expect(summary.querySelector(`[data-summary-id="${id}"]`)).toHaveAttribute('data-summary-state', 'ready')
    }
    if (freshness === 'missing') {
      expect(summary.querySelector('[data-summary-id="predicted-stockout"] .trada-dynamic-summary__value')).toHaveTextContent(/^0$/)
      expect(summary).not.toHaveTextContent('预警批次不完整，不能判断是否预计断货')
    }
  })

  it('reports the current table read failure and retries before showing a successful read time', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('读取失败')).mockImplementation(async () => json(response()))
    function Host() {
      const [status, setStatus] = useState<ReactNode>(null)
      return <>{status}<SupplyDemandTablePage embedded data={data} onSyncStatusChange={setStatus} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} /></>
    }
    render(<Host />)
    await waitFor(() => expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取失败'))
    await userEvent.click(screen.getByRole('button', { name: '重新读取当前数据' }))
    await waitFor(() => expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent(/数据读取 \d{2}:\d{2}/))
    expect(screen.queryByRole('button', { name: '重新读取当前数据' })).not.toBeInTheDocument()
  })

  it('uses standard date fields, keeps calendar selection, and permits correcting a cleared date', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(response()))
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    const user = userEvent.setup()
    const start = screen.getByRole('textbox', { name: '观察开始日期' })
    expect(start.closest('.field')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '观察结束日期' }).closest('.field')).toBeInTheDocument()
    await user.click(start)
    expect(screen.getByRole('dialog', { name: '观察开始日期日期选择' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.clear(start)
    expect(await screen.findByText('观察范围必须从今天起，结束日期不早于开始日期，且最多 365 天。')).toBeInTheDocument()
    await user.type(start, today())
    await screen.findByRole('table', { name: '供需明细表' })
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)).from).toBe(today())
    await user.click(screen.getByRole('button', { name: '自定义' }))
    for (const label of ['自定义第一段结束', '自定义第二段结束', '自定义第三段结束']) {
      expect(screen.getByRole('textbox', { name: label }).closest('.field')).toBeInTheDocument()
    }
  })

  it('shows the actual table default widths in column settings and restores them', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(response()))
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '列设置' }))
    expect(screen.getByRole('spinbutton', { name: '仓库列宽' })).toHaveValue(156)
    expect(screen.getByRole('spinbutton', { name: '期末余量列宽' })).toHaveValue(132)
    await user.click(screen.getByRole('button', { name: '完成' }))
    fireEvent.keyDown(screen.getByRole('separator', { name: '调整仓库列宽' }), { key: 'ArrowRight' })
    await user.click(screen.getByRole('button', { name: '列设置' }))
    expect(screen.getByRole('spinbutton', { name: '仓库列宽' })).toHaveValue(164)
    await user.click(screen.getByRole('button', { name: '恢复完整默认列' }))
    expect(screen.getByRole('spinbutton', { name: '仓库列宽' })).toHaveValue(156)
    expect(screen.getByRole('checkbox', { name: '显示当前预计覆盖天数' })).toBeChecked()
    await user.click(screen.getByRole('button', { name: '完成' }))
    expect(screen.getByRole('separator', { name: '调整仓库列宽' })).toHaveAttribute('aria-valuenow', '156')
  })

  it('does not show collapse actions when the result has no groups', async () => {
    const result = response()
    result.groups = []
    result.items[0].groupPath = []
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(result))
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    expect(screen.queryByRole('button', { name: '全部折叠' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '全部展开' })).not.toBeInTheDocument()
  })

  it('queries a server snapshot, shows primary period fields by default, and sends queryId for paging-safe refreshes', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(response()))
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    expect(await screen.findByRole('table', { name: '供需明细表' })).toBeInTheDocument()
    expect(screen.getByText('期末余量')).toBeInTheDocument()
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toMatchObject({ pageSize: 100, layout: 'wide', mode: 'horizon', horizonEnds: [7, 30, 90] })
    await userEvent.setup().click(screen.getByRole('button', { name: '下一页' }))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1))
    const refresh = fetchMock.mock.calls.at(-1)?.[1] as RequestInit
    expect(JSON.parse(String(refresh.body))).toMatchObject({ queryId: 'query-1' })
  })

  it('loads authenticated detail from the exact query snapshot and passes source context to the existing workspaces', async () => {
    const detail = { row: {}, period: {}, alerts: [{ id: 'A-1', type: '库存预警', riskLevel: 'P1', status: 'open', affectedDate: today(), reason: '余量为负', suggestedAction: '核对到货', qtyTon: 10 }], openingSources: [{ id: 'OPEN-1', kind: 'plan', label: '历史计划 PLAN-1', date: today(), qtyTon: 4, facts: [] }], sources: [{ id: 'S-1', kind: 'order', label: '订单 ORD-1', date: today(), qtyTon: 10, facts: [] }], context: { warehouseId: 'WH-1', productId: 'SKU-1', from: today(), to: today() } }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => json(String(input).includes('/detail?') ? detail : response()))
    const onOpenTrend = vi.fn(); const onOpenShortage = vi.fn()
    render(<SupplyDemandTablePage data={data} onOpenShortage={onOpenShortage} onOpenTrend={onOpenTrend} />)
    const table = await screen.findByRole('table', { name: '供需明细表' })
    await userEvent.setup().click(within(table).getByText('起酥油'))
    expect(await screen.findByRole('dialog', { name: '供需与预警明细' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('queryId=query-1') && String(input).includes('rowKey=SKU-1'))).toBe(true)
    expect(screen.getByText('期初形成过程')).toBeInTheDocument()
    expect(screen.getByText('历史计划 PLAN-1')).toBeInTheDocument()
    expect(screen.getByText('订单 ORD-1')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'SKU 时间线' }))
    expect(onOpenTrend).toHaveBeenCalledWith(expect.objectContaining({ warehouseId: 'WH-1', productId: 'SKU-1' }))
  })

  it('opens a wide-period cell with its period key instead of treating the row summary as the period', async () => {
    const detail = { row: {}, period: {}, alerts: [], sources: [], context: { warehouseId: 'WH-1', productId: 'SKU-1', from: today(), to: today() } }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => json(String(input).includes('/detail?') ? detail : response()))
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '供需明细表' })
    await userEvent.setup().click(within(table).getByRole('button', { name: /-10.*吨/ }))
    await screen.findByRole('dialog', { name: '供需与预警明细' })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes(`periodKey=${today()}`))).toBe(true)
  })

  it('leaves an unknown period balance as missing instead of treating it as zero', async () => {
    const result = response()
    result.items[0].values.projectedBalanceQtyTon = null as unknown as number
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(result))
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '供需明细表' })
    expect(within(table).getByRole('button', { name: '期末余量 —，查看明细' })).toHaveTextContent('—')
    expect(within(table).queryByText('—（已无法覆盖）')).not.toBeInTheDocument()
  })

  it('abandons an old detail request when a refreshed snapshot replaces its fields and periods', async () => {
    let queryCount = 0
    let resolveOldDetail: ((value: Response) => void) | undefined
    let oldDetailSignal: AbortSignal | undefined
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('/detail?')) {
        oldDetailSignal = (init as RequestInit | undefined)?.signal ?? undefined
        return await new Promise<Response>((resolve) => { resolveOldDetail = resolve })
      }
      queryCount += 1
      return json(queryCount === 1 ? response() : { ...response(), queryId: 'query-2', periods: [{ key: 'B-period', label: '新快照', start: today(), end: today() }] })
    })
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '供需明细表' })
    await user.click(within(table).getByText('起酥油'))
    await waitFor(() => expect(resolveOldDetail).toBeTypeOf('function'))

    await user.click(screen.getByRole('button', { name: '刷新快照' }))
    await waitFor(() => expect(queryCount).toBe(2))
    expect(oldDetailSignal?.aborted).toBe(true)
    resolveOldDetail!(json({ row: {}, period: {}, alerts: [], sources: [{ id: 'stale', kind: 'order', label: '过期明细', date: today(), qtyTon: 1, facts: [] }], context: { warehouseId: 'WH-1', productId: 'SKU-1', from: today(), to: today() } }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '供需与预警明细' })).not.toBeInTheDocument())
    expect(screen.queryByText('过期明细')).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalled()
  })

  it('rejects malformed URL state and preserves valid shared inspection context on first open', async () => {
    window.history.replaceState(null, '', `/?sdt=${encodeURIComponent('{bad-json')}&sdtInspection=${encodeURIComponent(JSON.stringify({ productIds: ['SKU-1'], warehouseIds: ['WH-1'], from: today(), to: today(), grain: 'day' }))}`)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(response()))
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    expect(JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body))).toMatchObject({ mode: 'day', productIds: ['SKU-1'], warehouseIds: ['WH-1'] })
  })

  it('creates valid custom periods and keeps the last custom end synchronized with the observation end', async () => {
    const result = response()
    result.query.to = addDays(today(), 89)
    result.query.horizonEnds = [7, 30, 90]
    window.history.replaceState(null, '', `/?sdt=${encodeURIComponent(JSON.stringify(result.query))}`)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(result))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    await user.click(screen.getByRole('button', { name: '自定义' }))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1))
    const body = JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body))
    expect(body).toMatchObject({ mode: 'custom' })
    expect(body.customEnds.at(-1)).toBe(body.to)
    expect(body.customEnds).toHaveLength(3)
  })

  it('uses the observation range as the custom-period boundary, including a one-day range', async () => {
    const businessDate = today()
    window.history.replaceState(null, '', `/?sdt=${encodeURIComponent(JSON.stringify({ from: businessDate, to: businessDate, mode: 'day', layout: 'wide', horizonEnds: [7, 30, 90], customEnds: [], customerIds: [], productIds: [], warehouseIds: [], includeEmpty: false, filter: null, periodFilter: null, sort: [], groupBy: [], groupSort: [] }))}`)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(response()))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })

    await user.click(screen.getByRole('button', { name: '自定义' }))
    await waitFor(() => expect(JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body))).toMatchObject({ mode: 'custom', to: businessDate, customEnds: [businessDate] }))

    const shortEnd = addDays(businessDate, 2)
    const observationEnd = screen.getByLabelText('观察结束日期')
    await user.clear(observationEnd)
    await user.type(observationEnd, shortEnd)
    await waitFor(() => expect(JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body))).toMatchObject({ mode: 'custom', to: shortEnd, customEnds: [shortEnd] }))
  })

  it('keeps the observation end authoritative when editing a custom-period end', async () => {
    const businessDate = today()
    const observedEnd = addDays(businessDate, 9)
    window.history.replaceState(null, '', `/?sdt=${encodeURIComponent(JSON.stringify({ from: businessDate, to: observedEnd, mode: 'day', layout: 'wide', horizonEnds: [7, 30, 90], customEnds: [], customerIds: [], productIds: [], warehouseIds: [], includeEmpty: false, filter: null, periodFilter: null, sort: [], groupBy: [], groupSort: [] }))}`)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(response()))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    await user.click(screen.getByRole('button', { name: '自定义' }))
    const firstCustomEnd = screen.getByLabelText('自定义第一段结束')
    const firstEnd = addDays(businessDate, 2)
    await user.click(firstCustomEnd)
    if (!screen.queryByRole('button', { name: `选择 ${firstEnd}` })) {
      await user.click(screen.getByRole('button', { name: /上个月|上一月/ }))
    }
    await user.click(screen.getByRole('button', { name: `选择 ${firstEnd}` }))
    await waitFor(() => expect(JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body))).toMatchObject({ mode: 'custom', to: observedEnd, customEnds: [firstEnd, observedEnd] }))
  })

  it('uses the existing snapshot for view-only changes and clears an incompatible long-table group when returning to wide', async () => {
    const start = today()
    window.history.replaceState(null, '', `/?sdt=${encodeURIComponent(JSON.stringify({ from: start, to: start, mode: 'day', layout: 'long', horizonEnds: [7, 30, 90], customEnds: [], customerIds: [], productIds: [], warehouseIds: [], includeEmpty: false, filter: null, periodFilter: null, sort: [], groupBy: ['periodLabel'], groupSort: [{ field: 'warehouseName', direction: 'asc' }] }))}`)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(response()))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    expect(JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body))).toMatchObject({ layout: 'long', groupSort: [] })
    await user.click(screen.getByRole('button', { name: '日期横向对比' }))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1))
    expect(JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body))).toMatchObject({ queryId: 'query-1', layout: 'wide', groupBy: [] })
    expect(screen.getByText('已移除当前布局不支持的日期分组、筛选或排序条件。')).toBeInTheDocument()
  })

  it('searches all identity terms as one removable OR condition', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(response()))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    await user.type(screen.getByLabelText('编码或名称搜索'), '南沙')
    await user.click(screen.getByRole('button', { name: '应用搜索' }))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1))
    const filter = JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body)).filter
    expect(filter).toMatchObject({ kind: 'group', logic: 'or' })
    expect(filter.children.map((rule: { field: string }) => rule.field)).toEqual(['productCode', 'productName', 'warehouseCode', 'warehouseName', 'productFamily', 'specification'])
  })

  it('clears an applied identity search when its input is emptied', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(response()))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    const input = screen.getByLabelText('编码或名称搜索')
    await user.type(input, '南沙')
    await user.click(screen.getByRole('button', { name: '应用搜索' }))
    await waitFor(() => expect(JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body)).filter).not.toBeNull())

    await user.clear(input)
    await user.click(screen.getByRole('button', { name: '应用搜索' }))
    await waitFor(() => expect(JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body)).filter).toBeNull())
  })

  it('assigns a snapshot period before applying a specific-period rule', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(response()))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    await user.click(screen.getByRole('button', { name: '高级条件' }))
    await user.click(screen.getByRole('combobox', { name: '选择日期指标' }))
    await user.click(screen.getByRole('option', { name: '期末余量' }))
    await user.type(screen.getByLabelText('日期条件值'), '0')
    await user.click(screen.getByRole('button', { name: '应用同一期条件' }))
    await waitFor(() => expect(JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body)).periodFilter).not.toBeNull())

    await user.click(screen.getByRole('combobox', { name: '选择日期条件范围' }))
    await user.click(screen.getByRole('option', { name: '指定期' }))
    await waitFor(() => expect(JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body)).periodFilter).toMatchObject({ quantifier: 'specific', periodKey: today() }))
  })

  it('keeps an existing period rule unchanged when the snapshot has no selectable period', async () => {
    const withoutPeriods = { ...response(), periods: [] }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(withoutPeriods))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    await user.click(screen.getByRole('button', { name: '高级条件' }))
    await user.click(screen.getByRole('combobox', { name: '选择日期指标' }))
    await user.click(screen.getByRole('option', { name: '期末余量' }))
    await user.type(screen.getByLabelText('日期条件值'), '0')
    await user.click(screen.getByRole('button', { name: '应用同一期条件' }))
    await waitFor(() => expect(JSON.parse(String((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).body)).periodFilter).toMatchObject({ quantifier: 'any' }))
    const requestCount = fetchMock.mock.calls.length

    await user.click(screen.getByRole('combobox', { name: '选择日期条件范围' }))
    await user.click(screen.getByRole('option', { name: '指定期' }))
    expect(await screen.findByText('当前快照没有可用于“指定期”条件的日期段。')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(requestCount)
  })

  it('loads a stored default view before writing URL state when entry URL has no supply-demand query', async () => {
    const businessDate = today()
    const values = new Map([['stoka:supply-demand-table:viewer', JSON.stringify([{
      id: 'default-long', name: '默认日期明细', isDefault: true,
      state: { from: businessDate, to: addDays(businessDate, 9), mode: 'horizon', horizonEnds: [3, 6, 10], customEnds: [], layout: 'long', customerIds: [], productIds: [], warehouseIds: [], includeEmpty: false, filter: null, periodFilter: null, sort: [], groupBy: [], groupSort: [] },
      columnSettings: {}, relativeRange: { fromOffset: 0, toOffset: 9 },
    }])]])
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) })
    window.history.replaceState(null, '', '/?view=full_matrix&subview=supply_demand_table')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(response()))
    render(<SupplyDemandTablePage data={data} user={{ id: 'viewer', username: 'viewer', displayName: '查看者', role: 'viewer' }} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    expect(JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body))).toMatchObject({ mode: 'horizon', layout: 'long', horizonEnds: [3, 6, 10] })
    expect(new URLSearchParams(window.location.search).get('view')).toBe('full_matrix')
    expect(new URLSearchParams(window.location.search).get('sdt')).toBeTruthy()
  })

  it('restarts the initial query after StrictMode cancels the development probe request', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => new Promise((resolve, reject) => {
      const signal = (init as RequestInit | undefined)?.signal
      if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      queueMicrotask(() => resolve(json(response())))
    }))
    render(<StrictMode><SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} /></StrictMode>)
    expect(await screen.findByRole('table', { name: '供需明细表' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1)
  })

  it('puts stockout risk before period metrics and keeps inventory evidence available in column settings', async () => {
    const result = response()
    result.fields.push(
      { key: 'currentInventoryQtyTon', label: '实盘可用库存', kind: 'number', group: '实盘库存' },
      { key: 'earliestStockoutDate', label: '最早预计断货日', kind: 'date', group: '观察范围' },
      { key: 'nearestRiskLevel', label: '最高严重程度', kind: 'enum', group: '观察范围' },
      { key: 'dataStatus', label: '库存资料状态', kind: 'enum', group: '观察范围' },
    )
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(result))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '供需明细表' })
    const headers = Array.from(table.querySelectorAll('th[scope="col"]')).map((element) => element.textContent)
    expect(headers.slice(0, 5).map((text) => text?.replace(/[12↑]/g, ''))).toEqual(['仓库', '产品', '预计断货日', '风险等级', '库存资料状态'])
    expect(within(table).queryByText('实盘可用库存')).not.toBeInTheDocument()
    expect(within(table).getByRole('button', { name: /-10.*吨/ })).toHaveTextContent('-10')
    expect(within(table).getByRole('button', { name: /-10.*吨/ })).not.toHaveTextContent('吨')
    await user.click(screen.getByRole('button', { name: '列设置' }))
    expect(screen.getByRole('checkbox', { name: '显示实盘可用库存' })).not.toBeChecked()
    await user.click(screen.getByRole('checkbox', { name: '显示实盘可用库存' }))
    await user.click(screen.getByRole('button', { name: '完成' }))
    expect(within(table).getByText('实盘可用库存')).toBeInTheDocument()
  })

  it('expands the actual sort rules without changing the query', async () => {
    const result = response()
    result.fields.push({ key: 'earliestStockoutDate', label: '最早预计断货日', kind: 'date', group: '观察范围' })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(result))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '供需明细表' })
    const count = fetchMock.mock.calls.length
    const toggle = screen.getByRole('button', { name: '断货优先' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(fetchMock).toHaveBeenCalledTimes(count)
  })

  it('restores legacy default view columns, preserves absent field preferences, and exports the visible order', async () => {
    const savedView = {
      id: 'saved', name: '已保存视图', isDefault: true,
      state: { ...response().query, sort: [], groupBy: [] },
      columnSettings: { order: ['productName', 'warehouseName', 'currentProjectedRunwayDays', 'projectedBalanceQtyTon'], columns: { productName: { pinned: false }, warehouseName: { pinned: false }, currentProjectedRunwayDays: { visible: true, pixelWidth: 200, pinned: true }, projectedBalanceQtyTon: { visible: false }, 'cell:openingBalanceQtyTon': { visible: true, pixelWidth: 240 } } },
    }
    const storage = new Map([['stoka:supply-demand-table:viewer', JSON.stringify([savedView])]])
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => String(input).includes('/export') ? new Response('test export rejected', { status: 500 }) : json(response()))
    const user = userEvent.setup()
    render(<SupplyDemandTablePage data={data} user={{ id: 'viewer', username: 'viewer', displayName: '查看者', role: 'viewer' }} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '供需明细表' })
    expect(Array.from(table.querySelectorAll('th[scope="col"]')).map((element) => element.textContent)).toEqual(['当前预计覆盖天数', '产品', '仓库'])
    await user.click(screen.getByRole('button', { name: '列设置' }))
    expect(screen.getByRole('spinbutton', { name: '当前预计覆盖天数列宽' })).toHaveValue(200)
    fireEvent.change(screen.getByRole('spinbutton', { name: '当前预计覆盖天数列宽' }), { target: { value: '208' } })
    await user.click(screen.getByRole('button', { name: '完成' }))
    await user.click(screen.getByRole('button', { name: '导出' }))
    await user.click(screen.getByRole('button', { name: '全部匹配 Excel' }))
    await screen.findByText('导出失败')
    const exportCall = fetchMock.mock.calls.find(([input]) => String(input).includes('/export'))
    expect(JSON.parse(String(exportCall?.[1]?.body)).fields).toEqual(['currentProjectedRunwayDays', 'productName', 'warehouseName'])
    await user.click(screen.getByRole('button', { name: '关闭弹窗' }))
    await user.click(screen.getByRole('button', { name: '个人视图' }))
    await user.type(screen.getByLabelText('视图名称'), '保留偏好')
    await user.click(screen.getByRole('button', { name: '保存当前视图' }))
    const saved = JSON.parse(storage.get('stoka:supply-demand-table:viewer')!).find((view: { name: string }) => view.name === '保留偏好')
    expect(saved.columnSettings.columns['cell:openingBalanceQtyTon']).toEqual({ visible: true, pixelWidth: 240 })
  })

})
