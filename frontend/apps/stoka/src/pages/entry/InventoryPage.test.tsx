// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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
  schedule_week: 48,
  available_date: '2026-11-29',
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

// 2026-11-26 is ISO week 2026-W48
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
        // Include a past week W47 to verify it is filtered out on render
        { year: 2026, week: 47, key: '2026-W47', availableDate: '2026-11-22' },
        { year: 2026, week: 48, key: '2026-W48', availableDate: '2026-11-29' },
        { year: 2026, week: 49, key: '2026-W49', availableDate: '2026-12-06' },
      ],
      rows: [
        {
          warehouseId: 'WH-007',
          warehouseCode: '03-CQ',
          warehouseName: '重庆仓',
          portName: '重庆',
          sortOrder: 0,
          onHandQtyTon: '310.000',
          transitByWeek: { '2026-W47': '999.000', '2026-W48': '102.000' },
          delayByWeek: {},
        },
        {
          warehouseId: 'WH-001',
          warehouseCode: '02-SH',
          warehouseName: '上海仓',
          portName: '上海',
          sortOrder: 1,
          onHandQtyTon: '1800.000',
          transitByWeek: { '2026-W49': '484.000' },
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

  it('hides past weeks, defaults to 12 future weeks from current week, supports inline Folio add-row, handle-only drag, row edit popover, auto-today dates, and selection overwrite paste', async () => {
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
    // Past week 2026-W47 (999) is hidden; only current week W48 (102) + W49 (484) = 586 are shown
    expect(within(table).queryByText(/W47/)).not.toBeInTheDocument()
    expect(within(table).getByText('2026 W48')).toBeInTheDocument()
    expect(screen.getByText(/本周起共 12 周/)).toBeInTheDocument()
    expect(screen.getByTestId('matrix-inventory-total')).toHaveTextContent('2,110')
    expect(screen.getByTestId('matrix-transit-total')).toHaveTextContent('586')

    // No ArrowUp/ArrowDown, no standalone 移除 button, no modal 添加星双耀大仓 top button
    expect(within(table).queryByRole('button', { name: /上移|下移|移除/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '添加星双耀大仓' })).not.toBeInTheDocument()

    // 1. Handle-only drag reorder: tr is NOT draggable, only left handle is draggable
    const dragHandle = within(table).getByLabelText('拖动调整 上海仓 顺序')
    const rowEl = dragHandle.closest('tr')!
    expect(rowEl).not.toHaveAttribute('draggable', 'true')
    expect(dragHandle).toHaveAttribute('draggable', 'true')

    const firstRowEl = within(table).getByLabelText('拖动调整 重庆仓 顺序').closest('tr')!
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn(), getData: vi.fn() }
    fireEvent.dragStart(dragHandle, { dataTransfer })
    fireEvent.dragOver(firstRowEl, { dataTransfer })
    fireEvent.drop(firstRowEl, { dataTransfer })
    fireEvent.dragEnd(dragHandle)

    const rowHeaders = within(table).getAllByRole('rowheader')
    expect(rowHeaders[0]).toHaveTextContent('上海仓')
    expect(rowHeaders[1]).toHaveTextContent('重庆仓')

    // 2. Paste 2 rows x 4 cols (inventory + W48, W49, W50) -> auto-updates inventoryDate & transitDate to today (2026-11-26)
    const firstInput = within(table).getByLabelText('上海仓 当前库存')
    fireEvent.paste(firstInput, {
      clipboardData: { getData: () => '2000\t100\t200\t300\n400\t50\t\t150\n' },
    })
    expect(screen.getByTestId('matrix-inventory-total')).toHaveTextContent('2,400')
    expect(screen.getByTestId('matrix-transit-total')).toHaveTextContent('800')

    // 3. Inline bottom empty row dropdown adds unadopted Folio 星双耀港口大仓 (浙江宁波仓) without modal
    const addTrigger = within(table).getByRole('button', { name: '选择星双耀大仓添加新行' })
    await user.click(addTrigger)
    const option = await screen.findByRole('option', { name: /浙江宁波仓/ })
    await user.click(option)
    await waitFor(() => expect(within(table).getByText('浙江宁波仓')).toBeInTheDocument())

    // 4. Row edit button opens inline edit popover (can remove or replace)
    const editBtn = within(table).getByRole('button', { name: '编辑 浙江宁波仓' })
    await user.click(editBtn)
    expect(await screen.findByRole('button', { name: '移出当前矩阵' })).toBeInTheDocument()
    // Close popover by clicking editBtn again
    await user.click(editBtn)

    // 5. Save matrix -> verify dates auto-updated to today (2026-11-26) and 12 future weeks from W48
    await user.click(screen.getByRole('button', { name: '保存矩阵' }))
    await waitFor(() => {
      expect(savedBodies.some((call) => call.url === '/api/inventory-matrix/products/SKU-001' && call.method === 'PUT')).toBe(true)
    })
    const putPayload = savedBodies.find((call) => call.method === 'PUT')?.body as Record<string, unknown>
    expect(putPayload.inventoryDate).toBe('2026-11-26')
    expect(putPayload.transitDate).toBe('2026-11-26')
    expect(putPayload.warehouseIds).toEqual(['WH-001', 'WH-007', 'loc-nb'])
    expect(putPayload.inventoryByWarehouse).toEqual({ 'WH-001': '2000', 'WH-007': '400', 'loc-nb': '0' })
    expect((putPayload.weeks as Array<{ week: number }>)[0].week).toBe(48)
    expect((putPayload.weeks as Array<{ week: number }>).length).toBe(12)
  })

  it('lifts container-type: inline-size on .inventory-matrix-scroll.table-viewport so fit-content does not collapse to 0px', () => {
    const inventoryMatrixCss = readFileSync(resolve(__dirname, './inventoryMatrix.css'), 'utf8')
    expect(inventoryMatrixCss).toMatch(/\.inventory-matrix-scroll\.table-viewport\s*\{[^}]*container-type:\s*normal/s)
    expect(inventoryMatrixCss).toMatch(/\.trada-table-scroll-area:has\(>\s*\.inventory-matrix-scroll\)\s*\{[^}]*width:\s*fit-content/s)
    expect(inventoryMatrixCss).toMatch(/\.inventory-matrix-scroll\s*>\s*\.inventory-matrix-table\s*\{[^}]*min-width:\s*0/s)
  })
})
