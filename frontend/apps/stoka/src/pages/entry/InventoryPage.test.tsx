// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type ShipmentRow } from '../../types'
import { InventoryPage } from './InventoryPage'

const shipment: ShipmentRow = { id: 'SHIP-001', snapshot_id: 'SNAP-001', product_id: 'SKU-001', target_warehouse_id: 'WH-001', quantity_ton: '80.000', schedule_year: 2026, schedule_week: 36, available_date: '2026-09-06', product_name: '起酥油', warehouse_name: '上海仓', snapshot_date: '2026-09-01' }
const data: AppData = {
  ...emptyData,
  products: [{ id: 'SKU-001', product_code: 'SKU-001', product_name: '起酥油', product_family: '起酥油', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' }],
  warehouses: [{ id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '港口大仓', status: 'active' }],
  inventories: [{ id: 'INV-001', warehouse_id: 'WH-001', product_id: 'SKU-001', on_hand_qty_ton: '100.000', balance_date: '2026-09-01', update_source: 'feishu', update_time: '2026-09-02T08:00:00.000Z', status: 'normal', warehouse_name: '上海仓', product_name: '起酥油' }],
  shipments: [shipment],
}

describe('InventoryPage', () => {
  it('keeps Feishu inventory and transit readable, filterable, and free of legacy write actions', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    render(<InventoryPage data={data} reload={async () => undefined} canEdit canUploadInventoryTransit />)

    const inventory = screen.getByRole('table', { name: '库存表' })
    expect(within(inventory).getByText('上海仓')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '导出 CSV' })).toBeEnabled()
    expect(within(inventory).getByText('库存有效日期')).toBeInTheDocument()
    expect(within(inventory).queryByText('可用（吨）')).not.toBeInTheDocument()
    expect(within(inventory).queryByText('已分配（吨）')).not.toBeInTheDocument()
    expect(within(inventory).queryByText('冻结（吨）')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '周度到港' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /上传|导入|模板|手动|批量|修改有效日期|删除/ })).not.toBeInTheDocument()

    await user.type(screen.getByRole('searchbox', { name: '搜索库存' }), '不存在')
    expect(within(inventory).queryByText('上海仓')).not.toBeInTheDocument()
  })
})
