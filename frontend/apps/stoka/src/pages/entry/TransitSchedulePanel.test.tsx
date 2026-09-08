// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData } from '../../types'
import { TransitSchedulePanel } from './TransitSchedulePanel'

describe('TransitSchedulePanel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', window.location.pathname)
  })

  it('keeps weekly arrival rows visible when the optional snapshot summary cannot load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'temporary failure' }), { status: 503, headers: { 'Content-Type': 'application/json' } })))
    render(<TransitSchedulePanel data={{ ...emptyData, shipments: [{ id: 'SHIP-1', snapshot_id: 'SNAP-1', product_id: 'SKU-1', target_warehouse_id: 'WH-1', quantity_ton: '8', schedule_year: 2026, schedule_week: 36, available_date: '2026-09-06', snapshot_date: '2026-09-01', product_name: '产品 A', warehouse_name: '上海仓' }] }} canRead />)

    expect(await screen.findByText('最近快照摘要暂不可用；周度到港记录仍可查看。')).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /产品 A.*上海仓.*2026 年第 36 周.*8/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /筛选结果合计/ })).toHaveTextContent('8')
    expect(screen.queryByText(/Sheet 名/)).not.toBeInTheDocument()
    expect(screen.queryByText(/B 列/)).not.toBeInTheDocument()
    expect(screen.queryByText(/ISO/)).not.toBeInTheDocument()
  })

  it('filters weekly arrival totals to the current visible rows', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    render(<TransitSchedulePanel data={{
      ...emptyData,
      products: [
        { id: 'SKU-1', product_code: 'SKU-1', product_name: '产品 A', product_family: 'A', specification: '', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' },
        { id: 'SKU-2', product_code: 'SKU-2', product_name: '产品 B', product_family: 'B', specification: '', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' },
      ],
      warehouses: [
        { id: 'WH-1', warehouse_code: 'WH-1', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '港口大仓', status: 'active' },
      ],
      shipments: [
        { id: 'SHIP-1', snapshot_id: 'SNAP-1', product_id: 'SKU-1', target_warehouse_id: 'WH-1', quantity_ton: '8', schedule_year: 2026, schedule_week: 36, available_date: '2026-09-06', snapshot_date: '2026-09-01', product_name: '产品 A', warehouse_name: '上海仓' },
        { id: 'SHIP-2', snapshot_id: 'SNAP-1', product_id: 'SKU-2', target_warehouse_id: 'WH-1', quantity_ton: '12', schedule_year: 2026, schedule_week: 37, available_date: '2026-09-13', snapshot_date: '2026-09-01', product_name: '产品 B', warehouse_name: '上海仓' },
      ],
    }} canRead />)

    expect(screen.getByRole('row', { name: /筛选结果合计/ })).toHaveTextContent('20')
    const productHeader = within(screen.getByRole('table', { name: '周度到港表' })).getByRole('columnheader', { name: /产品/ })
    await user.click(within(productHeader).getByRole('button', { name: '产品筛选' }))
    await user.click(screen.getByRole('option', { name: '产品 A' }))
    expect(screen.getByRole('row', { name: /筛选结果合计/ })).toHaveTextContent('8')
    expect(screen.queryByRole('row', { name: /产品 B/ })).not.toBeInTheDocument()
  })

  it('shows the current snapshot source-date range instead of relying on response order', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: [
      { id: 'SNAP-OLD', snapshot_date: '2026-09-05', snapshot_date_start: '2026-09-05', snapshot_date_end: '2026-09-06', is_current: false, schedule_year: 2026, template_name: '旧快照', line_count: 3, total_quantity_ton: '20' },
      { id: 'SNAP-CURRENT', snapshot_date: '2026-09-01', snapshot_date_start: '2026-09-01', snapshot_date_end: '2026-09-04', is_current: true, schedule_year: 2026, template_name: '当前快照', line_count: 2, total_quantity_ton: '8' },
    ] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    render(<TransitSchedulePanel data={{ ...emptyData }} canRead />)

    expect(await screen.findByText(/当前快照：2026\/09\/01 至 2026\/09\/04，2 条，8 吨。/)).toBeInTheDocument()
    expect(screen.queryByText(/旧快照/)).not.toBeInTheDocument()
  })
})
