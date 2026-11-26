// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type ShipmentRow } from '../../types'
import { InventoryPage } from './InventoryPage'
import type { InventoryMatrixPayload } from './inventoryMatrixModel'

const shipment: ShipmentRow = {
  id: 'SHIP-001',
  snapshot_id: 'SNAP-001',
  product_id: 'SKU-001',
  target_warehouse_id: 'WH-007',
  quantity_ton: '102.000',
  schedule_year: 2026,
  schedule_week: 47,
  available_date: '2026-11-22',
  product_name: '黄维艺起酥油',
  warehouse_name: '重庆仓',
  snapshot_date: '2026-11-17',
}

const appData: AppData = {
  ...emptyData,
  products: [
    { id: 'SKU-001', product_code: 'SKU-001', product_name: '黄维艺起酥油', product_family: '起酥油', specification: '16kg/箱', box_weight_kg: '16', box_conversion_rate: '62.5', shelf_life_days: null, min_production_qty: null, status: 'active' },
    { id: 'SKU-002', product_code: 'SKU-002', product_name: '紫维艺起酥油', product_family: '起酥油', specification: '16kg/箱', box_weight_kg: '16', box_conversion_rate: '62.5', shelf_life_days: null, min_production_qty: null, status: 'active' },
  ],
  warehouses: [
    { id: 'WH-007', warehouse_code: '03-CQ', warehouse_name: '重庆仓', port_name: '重庆', region: '西南', warehouse_type: '星双耀港口大仓', status: 'active' },
    { id: 'WH-001', warehouse_code: '02-SH', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '星双耀港口大仓', status: 'active' },
  ],
  shipments: [shipment],
}

const matrixPayload: InventoryMatrixPayload = {
  permissions: { canReadInventory: true, canWriteInventory: true, canReadShipments: true, canWriteShipments: true },
  today: '2026-11-26',
  snapshot: { id: 'SNAP-001', snapshotDate: '2026-11-17', confirmedAt: '2026-11-24T01:05:11.502Z', updatedByName: '管理员' },
  products: [
    {
      productId: 'SKU-001',
      productCode: 'SKU-001',
      productName: '黄维艺起酥油',
      productFamily: '起酥油',
      specification: '16kg/箱',
      hasSavedOrder: true,
      inventoryDate: '2026-11-17',
      transitDate: '2026-11-17',
      weeks: [
        { year: 2026, week: 47, key: '2026-W47', availableDate: '2026-11-22' },
        { year: 2026, week: 48, key: '2026-W48', availableDate: '2026-11-29' },
      ],
      rows: [
        {
          warehouseId: 'WH-007',
          warehouseCode: '03-CQ',
          warehouseName: '重庆仓',
          portName: '重庆',
          sortOrder: 0,
          onHandQtyTon: '310.000',
          transitByWeek: { '2026-W47': '102.000' },
          delayByWeek: {},
        },
        {
          warehouseId: 'WH-001',
          warehouseCode: '02-SH',
          warehouseName: '上海仓',
          portName: '上海',
          sortOrder: 1,
          onHandQtyTon: '1800.000',
          transitByWeek: { '2026-W48': '484.000' },
          delayByWeek: {},
        },
      ],
    },
  ],
  availableWarehouses: [
    { warehouseId: 'WH-007', folioRecordId: 'loc-cq', code: '03-CQ', name: '重庆仓', portName: '重庆', region: '西南', adopted: true },
    { warehouseId: 'WH-001', folioRecordId: 'loc-sh', code: '02-SH', name: '上海仓', portName: '上海', region: '华东', adopted: true },
    { warehouseId: null, folioRecordId: 'loc-nb', code: 'FL-000071', name: '浙江宁波仓', portName: '浙江宁波', region: '浙江', adopted: false },
  ],
}

describe('InventoryPage web matrix workspace', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it('supports Excel rectangular paste, row reorder, Folio 星双耀大仓 add, and saving without CSV export or Feishu sync', async () => {
    const user = userEvent.setup()
    const savedBodies: Array<{ url: string; method: string; body: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/inventory-matrix' && method === 'GET') {
        return new Response(JSON.stringify(matrixPayload), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === '/api/inventory-matrix/warehouses/adopt' && method === 'POST') {
        savedBodies.push({ url, method, body: JSON.parse(String(init?.body ?? '{}')) })
        return new Response(JSON.stringify({
          warehouse: { warehouseId: 'loc-nb', folioRecordId: 'loc-nb', code: 'FL-000071', name: '浙江宁波仓', portName: '浙江宁波', region: '浙江', adopted: true },
        }), { status: 201, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === '/api/inventory-matrix/products/SKU-001' && method === 'PUT') {
        savedBodies.push({ url, method, body: JSON.parse(String(init?.body ?? '{}')) })
        return new Response(JSON.stringify({ snapshotId: 'SNAP-002', calculation: { calculationRunId: 'RUN-2' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<InventoryPage data={appData} reload={async () => undefined} canEdit canEditTransit />)

    const table = await screen.findByRole('table', { name: '黄维艺起酥油库存与船期录入表' })
    expect(screen.getByTestId('matrix-inventory-total')).toHaveTextContent('2,110')
    expect(screen.getByTestId('matrix-transit-total')).toHaveTextContent('586')
    expect(screen.queryByRole('button', { name: /导出 CSV|同步飞书|上传|导入/ })).not.toBeInTheDocument()

    // 1. Reorder: move 上海仓 up above 重庆仓
    await user.click(within(table).getByRole('button', { name: '上移 上海仓' }))
    const rowHeaders = within(table).getAllByRole('rowheader')
    expect(rowHeaders[0]).toHaveTextContent('上海仓')
    expect(rowHeaders[1]).toHaveTextContent('重庆仓')

    // 2. Paste 2 rows x 4 cols (inventory + 3 weeks -> auto-expands W49!)
    const firstInput = within(table).getByLabelText('上海仓 当前库存')
    fireEvent.paste(firstInput, {
      clipboardData: { getData: () => '2000\t100\t200\t300\n400\t50\t\t150\n' },
    })
    expect(within(table).getByText('W49')).toBeInTheDocument()
    expect(screen.getByTestId('matrix-inventory-total')).toHaveTextContent('2,400')
    expect(screen.getByTestId('matrix-transit-total')).toHaveTextContent('800')

    // 3. Add unadopted Folio 星双耀港口大仓 (浙江宁波仓)
    await user.click(screen.getByRole('button', { name: '添加星双耀大仓' }))
    const dialog = await screen.findByRole('dialog', { name: '添加星双耀港口大仓' })
    expect(within(dialog).getByText('浙江宁波仓')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '添加' }))
    await waitFor(() => expect(within(table).getByText('浙江宁波仓')).toBeInTheDocument())

    // 4. Save matrix
    await user.click(screen.getByRole('button', { name: '保存矩阵' }))
    await waitFor(() => {
      expect(savedBodies.some((call) => call.url === '/api/inventory-matrix/products/SKU-001' && call.method === 'PUT')).toBe(true)
    })
    const putPayload = savedBodies.find((call) => call.method === 'PUT')?.body as Record<string, unknown>
    expect(putPayload.warehouseIds).toEqual(['WH-001', 'WH-007', 'loc-nb'])
    expect(putPayload.inventoryByWarehouse).toEqual({ 'WH-001': '2000', 'WH-007': '400', 'loc-nb': '0' })
    expect((putPayload.weeks as Array<{ week: number }>).map((w) => w.week)).toEqual([47, 48, 49])
  })
})
