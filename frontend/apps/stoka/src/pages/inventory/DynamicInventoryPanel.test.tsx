// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { DynamicInventoryPanel } from './DynamicInventoryPanel'
import { InventoryPage } from '../entry/InventoryPage'
import { addInventoryDays, inventoryBusinessDate, inventoryTimestamp, inventoryPeriods, periodBalance, readDynamicState, type DynamicInventoryResponse } from './dynamicInventory'

vi.mock('./InventoryChart', () => ({ InventoryChart: ({ warehouse }: { warehouse: { name: string; points: { balanceQtyTon: number | null }[] } }) =>
  warehouse.points.some((point) => point.balanceQtyTon !== null) ? <div role="img" aria-label={`${warehouse.name}预计库存走势图`} /> : <div>库存资料待确认</div> }))

const today = '2026-09-07'
const data: AppData = {
  ...emptyData,
  products: [{ id: 'SKU-A', product_code: 'SKU-A', product_name: '示例产品', product_family: '示例', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' }],
}
function fixture(): DynamicInventoryResponse {
  const points = Array.from({ length: 30 }, (_, index) => ({
    date: addInventoryDays(today, index), openingQtyTon: index === 0 ? 10 : index < 7 ? -5 : 25,
    inboundQtyTon: index === 6 ? 30 : 0, orderQtyTon: index === 0 ? 15 : 0, planQtyTon: 0,
    balanceQtyTon: index < 6 ? -5 : 25,
    events: index === 0 ? [{ type: 'order' as const, id: 'ORDER-A', label: '客户甲 · 订单 A', qtyTon: 15 }] : [],
  }))
  return {
    productId: 'SKU-A', today, from: today, to: addInventoryDays(today, 29), generatedAt: `${today}T04:00:00Z`, scoped: false,
    transitSnapshot: { snapshotDate: today, confirmedAt: `${today}T03:00:00Z` },
    warehouses: [
      { warehouseId: 'WH-A', name: '上海仓', inventoryDate: addInventoryDays(today, -1), projectionStartDate: today, inventoryUpdatedAt: `${today}T02:00:00Z`, openingQtyTon: 10, warning: null, points },
      { warehouseId: 'WH-B', name: '青岛仓', inventoryDate: null, inventoryUpdatedAt: null, openingQtyTon: null, warning: '尚未提供库存有效日期', points: points.map((point) => ({ ...point, openingQtyTon: null, balanceQtyTon: null, events: [] })) },
    ],
  }
}
function response(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }) }
function installFetch(value = fixture()) {
  const fetch = vi.fn(async (url: RequestInfo | URL) => response(String(url).includes('dynamic-inventory') ? value : { rows: [] }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-07T04:00:00Z'))
  window.history.replaceState({}, '', '/?view=inventory&keep=yes#anchor')
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('动态库存', () => {
  it('moves the date for every warehouse without refetching and preserves the URL', async () => {
    const fetch = installFetch()
    render(<DynamicInventoryPanel data={data} />)
    await screen.findByRole('table', { name: '各仓动态库存表' })
    expect(screen.getByRole('table', { name: '所选日期变动明细' })).toHaveTextContent('客户甲 · 订单 A')
    fireEvent.change(screen.getByRole('slider', { name: '拖动日期' }), { target: { value: '6' } })
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '2026-09-13')
    const table = screen.getByRole('table', { name: '各仓动态库存表' })
    expect(within(table).getByRole('row', { name: /上海仓/ })).toHaveTextContent('25')
    expect(within(table).getByRole('row', { name: /青岛仓/ })).toHaveTextContent('待确认')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(window.location.search).toContain('diDate=2026-09-13')
    expect(window.location.search).toContain('keep=yes')
    expect(window.location.hash).toBe('#anchor')
    fireEvent.click(screen.getByRole('button', { name: '今天' }))
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', today)
  })
  it('restores date, selected warehouse, and weekly mode on mount', async () => {
    window.history.replaceState({}, '', '/?view=inventory&diSku=SKU-A&diWh=WH-B&diDate=2026-09-13&diMode=week')
    installFetch()
    render(<DynamicInventoryPanel data={data} />)
    await screen.findByRole('table', { name: '各仓动态库存表' })
    expect(screen.getByRole('button', { name: '按周表格' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '2026-09-13')
    expect(screen.getByRole('heading', { name: '青岛仓，库存走势与变动' })).toBeInTheDocument()
    expect(screen.getByText('库存资料待确认')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /青岛仓预计库存/ })).not.toBeInTheDocument()
  })
  it('keeps a warning for a midweek shortage after Sunday supply restores a positive balance', async () => {
    installFetch()
    render(<DynamicInventoryPanel data={data} />)
    await screen.findByRole('table', { name: '各仓动态库存表' })
    fireEvent.click(screen.getByRole('button', { name: '按周表格' }))
    const table = screen.getByRole('table', { name: '各仓动态库存表' })
    const row = within(table).getByRole('row', { name: /上海仓/ })
    expect(row).toHaveTextContent('25')
    expect(row).toHaveTextContent('09-07 起曾有缺口')
    fireEvent.click(within(row).getByRole('button', { name: /25.*09-07/ }))
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '2026-09-13')
  })
  it('retains the last snapshot on a failed refresh with an explicit stale-data warning', async () => {
    const fetch = installFetch()
    render(<DynamicInventoryPanel data={data} />)
    await screen.findByRole('table', { name: '各仓动态库存表' })
    fetch.mockResolvedValueOnce(response({ error: '数据读取失败' }, 500))
    fireEvent.click(screen.getByRole('button', { name: '刷新数据' }))
    await screen.findByRole('alert')
    expect(screen.getByRole('alert')).toHaveTextContent('刷新失败，当前显示上次结果，数据待确认')
    expect(screen.getByRole('table', { name: '各仓动态库存表' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    await screen.findByRole('table', { name: '各仓动态库存表' })
  })
  it('ignores an old response after the plan model changes', async () => {
    let resolveOld!: (response: Response) => void
    const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveOld = resolve })).mockResolvedValue(response(fixture()))
    vi.stubGlobal('fetch', fetch)
    const view = render(<DynamicInventoryPanel data={data} planModel="iso_week_linear" />)
    view.rerender(<DynamicInventoryPanel data={data} planModel="daily_linear" />)
    await screen.findByRole('table', { name: '各仓动态库存表' })
    const stale = fixture(); stale.warehouses[0].name = '旧响应仓库'
    await act(async () => { resolveOld(response(stale)) })
    expect(screen.queryByText(/旧响应仓库/)).not.toBeInTheDocument()
  })
  it('restores the forecast tab from URL and falls back when permission is revoked', async () => {
    window.history.replaceState({}, '', '/?view=inventory&invView=dynamic&keep=yes')
    installFetch()
    const view = render(<InventoryPage data={data} reload={async () => {}} canReadDynamicInventory canEdit={false} canReadTransit={false} />)
    expect(screen.getByRole('tab', { name: '库存预测' })).toHaveAttribute('aria-selected', 'true')
    await screen.findByRole('slider')
    view.rerender(<InventoryPage data={data} reload={async () => {}} canReadDynamicInventory={false} canEdit={false} canReadTransit={false} />)
    expect(screen.queryByRole('tab', { name: '库存预测' })).not.toBeInTheDocument()
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    expect(window.location.search).toContain('invView=snapshot')
    expect(window.location.search).toContain('keep=yes')
  })
  it('forwards the global model and isolates the forecast from inventory and transit tables', async () => {
    const fetch = installFetch()
    const view = render(<InventoryPage data={data} reload={async () => {}} canReadDynamicInventory planModel="daily_linear" />)
    expect(screen.getByRole('tab', { name: '库存与船期' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: '库存预测' }))
    const table = await screen.findByRole('table', { name: '各仓动态库存表' })
    expect(screen.queryByRole('table', { name: /库存与船期录入表/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '周度到港与延迟管理' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '数据说明' })).not.toBeInTheDocument()
    expect(within(table).getByRole('row', { name: /青岛仓/ })).toHaveTextContent('资料待确认')
    fireEvent.click(screen.getByRole('button', { name: '青岛仓库存状态说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('尚未提供库存有效日期')
    expect(fetch.mock.calls.some(([url]) => String(url).includes('planModel=daily_linear'))).toBe(true)
    fireEvent.change(screen.getByRole('slider'), { target: { value: '6' } })
    view.rerender(<InventoryPage data={data} reload={async () => {}} canReadDynamicInventory planModel="iso_week_linear" />)
    await screen.findByRole('table', { name: '各仓动态库存表' })
    expect(fetch.mock.calls.some(([url]) => String(url).includes('planModel=iso_week_linear'))).toBe(true)
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '2026-09-13')
    fireEvent.click(screen.getByRole('tab', { name: '库存与船期' }))
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: '库存预测' }))
    await screen.findByRole('slider')
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '2026-09-13')
    expect(window.location.search).toContain('keep=yes')
    expect(window.location.hash).toBe('#anchor')
  })
  it('restores forecast navigation after remount and handles browser history and invalid tabs', async () => {
    window.history.replaceState({}, '', '/?view=inventory&invView=dynamic&diSku=SKU-A&diWh=WH-B&diDate=2026-09-13&diMode=week&keep=yes#anchor')
    installFetch()
    const view = render(<InventoryPage data={data} reload={async () => {}} canReadDynamicInventory />)
    await screen.findByRole('table', { name: '各仓动态库存表' })
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '2026-09-13')
    view.unmount()
    render(<InventoryPage data={data} reload={async () => {}} canReadDynamicInventory />)
    await screen.findByRole('table', { name: '各仓动态库存表' })
    expect(screen.getByRole('tab', { name: '库存预测' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('button', { name: '按周表格' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('heading', { name: '青岛仓，库存走势与变动' })).toBeInTheDocument()
    act(() => {
      window.history.replaceState({}, '', '/?view=inventory&invView=invalid&keep=yes#anchor')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(screen.getByRole('tab', { name: '库存与船期' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('invView=snapshot')
  })
  it('keeps unknown arrivals and dependent balances unknown when the current transit snapshot is absent', async () => {
    const value = fixture()
    value.transitSnapshot = null
    value.transitWarning = '当前在途周度快照缺失，预计到货待确认'
    value.warehouses = value.warehouses.map((warehouse) => ({ ...warehouse, points: warehouse.points.map((point, index) => ({ ...point, openingQtyTon: index === 0 ? warehouse.openingQtyTon : null, inboundQtyTon: null, balanceQtyTon: null })) }))
    installFetch(value)
    render(<DynamicInventoryPanel data={data} />)
    const table = await screen.findByRole('table', { name: '各仓动态库存表' })
    expect(within(table).getByRole('row', { name: /上海仓/ })).toHaveTextContent('待确认')
    expect(screen.queryByRole('img', { name: /上海仓预计库存/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /首次缺口/ })).not.toBeInTheDocument()
  })
  it('explains a carried-forward baseline as an estimate rather than a historical stock fact', async () => {
    const value = fixture()
    Object.assign(value.warehouses[0], { inventoryDate: '2026-09-02', projectionStartDate: '2026-09-03', carriedInEstimate: true, rollforwardOpeningQtyTon: 100, rollforwardInboundQtyTon: 30, rollforwardOrderQtyTon: 20, rollforwardPlanQtyTon: 0, openingQtyTon: 110 })
    installFetch(value)
    render(<DynamicInventoryPanel data={data} />)
    expect(await screen.findByText('今天的期初是估算值')).toBeInTheDocument()
    const explanation = screen.getByLabelText('今日起点推演依据')
    expect(explanation).toHaveTextContent('2026-09-03 至 2026-09-06')
    expect(explanation).toHaveTextContent('日终库存 100 ＋ 期间到货 30 − 期间订单 20 − 期间剩余计划 0 ＝ 今天预计期初 110 吨')
  })
  it('labels a restricted customer projection as incomplete warehouse demand', async () => {
    const value = fixture(); value.scoped = true
    installFetch(value)
    render(<DynamicInventoryPanel data={data} />)
    expect(await screen.findByText('当前按获准客户范围推演，不能代表整仓全部需求。')).toBeInTheDocument()
  })
  it('shows a same-day closing inventory as a baseline rather than subtracting that day again', async () => {
    const value = fixture()
    const warehouse = value.warehouses[0]
    Object.assign(warehouse, { inventoryDate: today, projectionStartDate: addInventoryDays(today, 1), openingQtyTon: null })
    warehouse.points[0] = { ...warehouse.points[0], isInventoryBaseline: true, openingQtyTon: null, inboundQtyTon: 0, orderQtyTon: 0, planQtyTon: 0, balanceQtyTon: 10, events: [] }
    installFetch(value)
    render(<DynamicInventoryPanel data={data} />)
    const table = await screen.findByRole('table', { name: '各仓动态库存表' })
    expect(within(table).getByRole('row', { name: /上海仓/ })).toHaveTextContent('日终盘点库存')
    expect(screen.getByText(/2026-09-07 日终盘点库存：/)).toHaveTextContent('从 2026-09-08 起计算变动')
    expect(screen.getByText(/日终盘点基线：2026-09-07/)).toHaveTextContent('预测起算日：2026-09-08')
    expect(screen.getByRole('table', { name: '所选日期变动明细' })).not.toHaveTextContent('订单 A')
    fireEvent.change(screen.getByRole('slider'), { target: { value: '1' } })
    expect(screen.queryByText(/2026-09-07 日终盘点库存：/)).not.toBeInTheDocument()
  })
  it('does not invent an intervening replay interval for yesterday’s closing inventory', async () => {
    const value = fixture()
    Object.assign(value.warehouses[0], { carriedInEstimate: true, rollforwardOpeningQtyTon: 10, rollforwardInboundQtyTon: 0, rollforwardOrderQtyTon: 0, rollforwardPlanQtyTon: 0 })
    installFetch(value)
    render(<DynamicInventoryPanel data={data} />)
    expect(await screen.findByText('今天期初承接昨日盘点库存')).toBeInTheDocument()
    expect(screen.getByLabelText('今日起点推演依据')).not.toHaveTextContent('2026-09-07 至 2026-09-06')
  })
})

describe('动态库存日期与周期', () => {
  it('uses the Beijing business day across the UTC day boundary', () => {
    expect(inventoryTimestamp('2026-09-07T04:00:00Z')).toContain('12:00')
    expect(inventoryTimestamp(null)).toBe('待确认')
    expect(inventoryBusinessDate(new Date('2026-09-07T15:59:59Z'))).toBe('2026-09-07')
    expect(inventoryBusinessDate(new Date('2026-09-07T16:00:00Z'))).toBe('2026-09-08')
  })
  it('rejects invalid dates and clamps past or out-of-range links', () => {
    expect(readDynamicState('?diDate=2026-02-30&diDays=-1', today)).toMatchObject({ date: today, days: 30 })
    expect(readDynamicState('?diDate=2025-01-01', today).date).toBe(today)
    expect(readDynamicState('?diDate=2027-01-01', today).date).toBe('2026-10-06')
  })
  it('does not sum balances over a week and preserves zero as a known quantity', () => {
    const points = fixture().warehouses[0].points
    const periods = inventoryPeriods(points, 'week')
    expect(periods[0]).toMatchObject({ start: 0, end: 6 })
    expect(periodBalance(points, 0, 6)).toEqual({ balance: 25, firstShortage: today })
    expect(periodBalance([{ ...points[0], balanceQtyTon: 0 }], 0, 0)).toEqual({ balance: 0, firstShortage: null })
  })
})
