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
  xsyGroupId: 'grp-xsy',
  warehouseGroups: [
    { id: 'grp-xsy', name: '星双耀集团' },
    { id: 'grp-other', name: '其他供应商集团' },
  ],
  products: [
    {
      productId: 'SKU-001',
      productCode: 'SKU-001',
      productName: '黄维艺起酥油',
      productFamily: '起酥油',
      specification: '16kg/箱',
      hasSavedOrder: true,
      warehouseGroupId: 'grp-xsy',
      warehouseGroupName: '星双耀集团',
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
    { warehouseId: 'WH-007', folioRecordId: 'loc-cq', code: '03-CQ', name: '重庆仓', portName: '重庆', region: '西南', adopted: true, groupId: 'grp-xsy', groupName: '星双耀集团', isXsy: true },
    { warehouseId: 'WH-001', folioRecordId: 'loc-sh', code: '02-SH', name: '上海仓', portName: '上海', region: '华东', adopted: true, groupId: 'grp-xsy', groupName: '星双耀集团', isXsy: true },
    { warehouseId: null, folioRecordId: 'loc-nb', code: 'FL-000071', name: '浙江宁波仓', portName: '浙江宁波', region: '浙江', adopted: false, groupId: 'grp-xsy', groupName: '星双耀集团', isXsy: true },
    { warehouseId: null, folioRecordId: 'loc-other', code: 'FL-000088', name: '江苏昆山仓', portName: '江苏昆山', region: '江苏', adopted: false, groupId: 'grp-other', groupName: '其他供应商集团', isXsy: false },
  ],
}

describe('InventoryPage web matrix workspace', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it('renders flattened UI with top-left KPI totals, synced dates, header warehouse editor, no in-flow notice, and disabled exhausted add-row', async () => {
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
          warehouse: { warehouseId: 'loc-nb', folioRecordId: 'loc-nb', code: 'FL-000071', name: '浙江宁波仓', portName: '浙江宁波', region: '浙江', adopted: true, groupId: 'grp-xsy', groupName: '星双耀集团', isXsy: true },
        }), { status: 201, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === '/api/inventory-matrix/products/SKU-001' && method === 'PUT') {
        savedBodies.push({ url, method, body: JSON.parse(String(init?.body ?? '{}')) })
        return new Response(JSON.stringify({ snapshotId: 'SNAP-002', calculation: { calculationRunId: 'RUN-2' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<InventoryPage data={appData} reload={async () => undefined} canEdit canEditTransit />)

    const workspace = await screen.findByRole('region', { name: '库存与船期工作区' })
    const productTabs = within(workspace).getByRole('tablist', { name: '选择产品' })
    expect(productTabs).toHaveAttribute('aria-orientation', 'vertical')

    const table = within(workspace).getByRole('table', { name: '黄维艺起酥油库存与船期录入表' })
    // Past week 2026-W47 (999) is hidden; cross-year header uses merged 2026年/2027年 cells and pure W48/W1 week labels
    expect(within(table).queryByText(/W47/)).not.toBeInTheDocument()
    expect(within(table).getByText('2026年')).toBeInTheDocument()
    expect(within(table).getByText('2027年')).toBeInTheDocument()
    expect(within(table).getByText('W48')).toBeInTheDocument()
    expect(within(table).queryByText('2026 W48')).not.toBeInTheDocument()
    expect(within(table).queryByText('2027 W1')).not.toBeInTheDocument()

    // Manual week +/- controls, redundant title, week-count text, and old "保存矩阵" label are gone
    expect(within(workspace).queryByRole('button', { name: /减 1 周/ })).not.toBeInTheDocument()
    expect(within(workspace).queryByRole('button', { name: /加 1 周/ })).not.toBeInTheDocument()
    expect(within(workspace).queryByRole('button', { name: /加 4 周/ })).not.toBeInTheDocument()
    expect(within(workspace).queryByText(/黄维艺起酥油 库存与船期/)).not.toBeInTheDocument()
    expect(within(workspace).queryByText(/本周起共/)).not.toBeInTheDocument()
    expect(within(workspace).queryByRole('button', { name: '保存矩阵' })).not.toBeInTheDocument()
    expect(within(workspace).getByRole('button', { name: '保存' })).toBeInTheDocument()

    // KPI summary row appears below the date toolbar and matches table footer totals
    const dateToolbar = workspace.querySelector('.inventory-matrix-toolbar')!
    const kpiStrip = within(workspace).getByLabelText('库存与在途合计')
    expect(Boolean(dateToolbar.compareDocumentPosition(kpiStrip) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(screen.getByTestId('matrix-kpi-inventory')).toHaveTextContent('2,110')
    expect(screen.getByTestId('matrix-kpi-transit')).toHaveTextContent('586')
    expect(screen.getByTestId('matrix-inventory-total')).toHaveTextContent('2,110')
    expect(screen.getByTestId('matrix-transit-total')).toHaveTextContent('586')

    // Warehouse column header shows "仓库" + warehouse group subtitle ONLY (no product name), plus header edit button
    const warehouseHeader = within(table).getByRole('columnheader', { name: /仓库/ })
    expect(warehouseHeader).toHaveTextContent('仓库')
    expect(warehouseHeader).toHaveTextContent('星双耀集团')
    expect(warehouseHeader).not.toHaveTextContent('黄维艺起酥油')
    expect(within(warehouseHeader).getByRole('button', { name: '编辑仓库' })).toBeInTheDocument()
    expect(within(table).queryByRole('button', { name: '编辑 重庆仓' })).not.toBeInTheDocument()

    // 1. Handle-only drag reorder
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

    // 2. Paste 2 rows x 4 cols -> updates KPIs & dates with NO in-flow notice box
    const firstInput = within(table).getByLabelText('上海仓 当前库存')
    fireEvent.paste(firstInput, {
      clipboardData: { getData: () => '2000\t100\t200\t300\n400\t50\t\t150\n' },
    })
    expect(screen.getByTestId('matrix-kpi-inventory')).toHaveTextContent('2,400')
    expect(screen.getByTestId('matrix-kpi-transit')).toHaveTextContent('800')
    expect(document.querySelector('.inventory-matrix-notice')).toBeNull()

    // 3. Changing 库存日期 automatically syncs 船期更新日期
    const invDateInput = screen.getByLabelText('库存日期') as HTMLInputElement
    const transitDateInput = screen.getByLabelText('船期更新日期') as HTMLInputElement
    fireEvent.change(invDateInput, { target: { value: '2026-11-25' } })
    expect(invDateInput.value).toBe('2026-11-25')
    expect(transitDateInput.value).toBe('2026-11-25')

    // 4. Bottom add-row shows "新增仓库", adds 浙江宁波仓, then becomes disabled greyed-out "全部仓库已添加"
    const addTrigger = within(table).getByRole('button', { name: '新增仓库' })
    await user.click(addTrigger)
    const option = await screen.findByRole('option', { name: /浙江宁波仓/ })
    await user.click(option)
    await waitFor(() => expect(within(table).getByText('浙江宁波仓')).toBeInTheDocument())

    const exhaustedTrigger = within(table).getByRole('button', { name: '全部仓库已添加' })
    expect(exhaustedTrigger).toBeDisabled()

    // 5. Header edit button opens popover to manage product warehouse group & remove warehouses
    await user.click(within(warehouseHeader).getByRole('button', { name: '编辑仓库' }))
    const groupSelect = await screen.findByLabelText('关联仓库来源')
    expect(groupSelect).toHaveTextContent('星双耀集团')
    expect(screen.getByRole('button', { name: '移出 浙江宁波仓' })).toBeInTheDocument()
    // Close popover
    await user.click(within(warehouseHeader).getByRole('button', { name: '编辑仓库' }))

    // 6. Save -> verify synced dates, warehouseGroupId, and warehouseIds
    await user.click(within(workspace).getByRole('button', { name: '保存' }))
    await waitFor(() => {
      expect(savedBodies.some((call) => call.url === '/api/inventory-matrix/products/SKU-001' && call.method === 'PUT')).toBe(true)
    })
    const putPayload = savedBodies.find((call) => call.method === 'PUT')?.body as Record<string, unknown>
    expect(putPayload.inventoryDate).toBe('2026-11-25')
    expect(putPayload.transitDate).toBe('2026-11-25')
    expect(putPayload.warehouseGroupId).toBe('grp-xsy')
    expect(putPayload.warehouseIds).toEqual(['WH-001', 'WH-007', 'loc-nb'])
    expect(putPayload.inventoryByWarehouse).toEqual({ 'WH-001': '2000', 'WH-007': '400', 'loc-nb': '0' })
  })

  it('hides the merged year header row when all visible weeks fall within a single calendar year', async () => {
    const singleYearPayload: InventoryMatrixPayload = {
      ...matrixPayload,
      today: '2026-03-05', // ISO week 2026-W10 -> 12 weeks are W10..W21, all in 2026
      products: [
        {
          ...matrixPayload.products[0],
          weeks: [
            { year: 2026, week: 10, key: '2026-W10', availableDate: '2026-03-08' },
            { year: 2026, week: 11, key: '2026-W11', availableDate: '2026-03-15' },
          ],
          rows: [
            {
              ...matrixPayload.products[0].rows[0],
              transitByWeek: { '2026-W10': '102.000' },
            },
          ],
        },
      ],
    }

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/inventory-matrix') {
        return new Response(JSON.stringify(singleYearPayload), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<InventoryPage data={appData} reload={async () => undefined} canEdit canEditTransit />)
    const table = await screen.findByRole('table', { name: '黄维艺起酥油库存与船期录入表' })
    expect(within(table).getByText('W10')).toBeInTheDocument()
    expect(within(table).queryByText('2026年')).not.toBeInTheDocument()
    expect(table.querySelector('.inventory-matrix-year-row')).toBeNull()
  })

  it('keeps container-type: normal on .inventory-matrix-scroll.table-viewport and stretches full width', () => {
    const inventoryMatrixCss = readFileSync(resolve(__dirname, './inventoryMatrix.css'), 'utf8')
    expect(inventoryMatrixCss).toMatch(/\.inventory-matrix-scroll\.table-viewport\s*\{[^}]*container-type:\s*normal/s)
    expect(inventoryMatrixCss).toMatch(/\.trada-table-scroll-area:has\(>\s*\.inventory-matrix-scroll\)\s*\{[^}]*width:\s*100%/s)
    expect(inventoryMatrixCss).toMatch(/\.inventory-matrix-scroll\s*>\s*\.inventory-matrix-table\s*\{[^}]*width:\s*100%/s)
  })

  it('overrides shared table-layout: fixed and th position: relative while preserving narrow-screen sticky warehouse column rules', () => {
    const inventoryMatrixCss = readFileSync(resolve(__dirname, './inventoryMatrix.css'), 'utf8')
    const customerPlanMatrixCss = readFileSync(resolve(__dirname, './customerPlanMatrix.css'), 'utf8')
    const dataTableCss = readFileSync(
      resolve(__dirname, '../../../../../../trada/design-system/src/styles/components/data-table.css'),
      'utf8',
    )

    // Inject matrix CSS BEFORE data-table.css to prove specificity beats shared rules regardless of chunk order.
    const matrixStyle = document.createElement('style')
    matrixStyle.textContent = `${inventoryMatrixCss}\n${customerPlanMatrixCss}`
    const sharedStyle = document.createElement('style')
    sharedStyle.textContent = dataTableCss
    document.head.append(matrixStyle, sharedStyle)

    try {
      const host = document.createElement('div')
      host.innerHTML = `
        <div class="table-viewport inventory-matrix-scroll">
          <table class="trada-data-table trada-matrix-table inventory-matrix-table">
            <thead>
              <tr>
                <th class="inventory-matrix-th inventory-matrix-th--warehouse">仓库</th>
                <th class="inventory-matrix-th inventory-matrix-th--num">当前库存</th>
                <th class="inventory-matrix-th inventory-matrix-th--week">W49</th>
                <th class="inventory-matrix-th inventory-matrix-th--week plan-matrix-th-month">12月</th>
              </tr>
            </thead>
            <tbody>
              <tr class="inventory-matrix-row">
                <th scope="row" class="inventory-matrix-td inventory-matrix-td--warehouse">
                  <div class="inventory-matrix-warehouse-cell">
                    <span class="inventory-matrix-warehouse-name">广州黄埔/深圳蛇口仓</span>
                  </div>
                </th>
                <td class="inventory-matrix-td">438</td>
                <td class="inventory-matrix-td">2180</td>
                <td class="inventory-matrix-td">500</td>
              </tr>
            </tbody>
          </table>
        </div>
      `
      document.body.appendChild(host)
      const table = host.querySelector('table')!
      const headerWh = host.querySelector('.inventory-matrix-th--warehouse')!
      const headerNum = host.querySelector('.inventory-matrix-th--num')!
      const headerWeek = host.querySelector('.inventory-matrix-th--week:not(.plan-matrix-th-month)')!
      const headerMonth = host.querySelector('.plan-matrix-th-month')!
      const bodyWh = host.querySelector('.inventory-matrix-td--warehouse')!

      expect(getComputedStyle(table).tableLayout).toBe('auto')
      expect(getComputedStyle(headerWh).position).toBe('sticky')
      expect(getComputedStyle(headerWh).minWidth).toBe('184px')
      expect(getComputedStyle(headerWh).width).toBe('184px')
      expect(getComputedStyle(headerNum).minWidth).toBe('86px')
      expect(getComputedStyle(headerNum).width).toBe('88px')
      expect(getComputedStyle(headerWeek).minWidth).toBe('74px')
      expect(getComputedStyle(headerWeek).width).toBe('78px')
      expect(getComputedStyle(headerMonth).minWidth).toBe('78px')
      expect(getComputedStyle(headerMonth).width).toBe('84px')
      expect(getComputedStyle(bodyWh).position).toBe('sticky')
      expect(getComputedStyle(bodyWh).minWidth).toBe('184px')
      expect(getComputedStyle(bodyWh).width).toBe('184px')
      host.remove()
    } finally {
      matrixStyle.remove()
      sharedStyle.remove()
    }

    // Mobile compact sticky warehouse column override must come after desktop warehouse rules.
    const desktopWarehousePos = inventoryMatrixCss.indexOf('.inventory-matrix-table .inventory-matrix-td--warehouse')
    const mobileWarehousePos = inventoryMatrixCss.lastIndexOf('@media (max-width: 767px)')
    expect(desktopWarehousePos).toBeGreaterThan(-1)
    expect(mobileWarehousePos).toBeGreaterThan(desktopWarehousePos)
    expect(inventoryMatrixCss.slice(mobileWarehousePos)).toMatch(/max-width:\s*136px/)
  })

  it('applies unified MatrixTable column dividers and cross-year strong boundaries consistently across every planning product', async () => {
    const user = userEvent.setup()
    const multiProductPayload: InventoryMatrixPayload = {
      ...matrixPayload,
      products: [
        matrixPayload.products[0],
        {
          ...matrixPayload.products[0],
          productId: 'SKU-002',
          productCode: 'SKU-002',
          productName: '紫维艺起酥油',
          rows: [
            {
              warehouseId: 'WH-001',
              warehouseCode: '02-SH',
              warehouseName: '上海仓',
              portName: '上海',
              sortOrder: 0,
              onHandQtyTon: '520.000',
              transitByWeek: { '2026-W49': '242.000' },
              delayByWeek: {},
            },
          ],
        },
      ],
    }

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/inventory-matrix') {
        return new Response(JSON.stringify(multiProductPayload), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<InventoryPage data={appData} reload={async () => undefined} canEdit canEditTransit />)

    const assertMatrixDividers = (table: HTMLElement) => {
      expect(table).toHaveClass('trada-matrix-table', 'trada-data-table--column-dividers')
      expect(table).toHaveAttribute('data-column-dividers', 'true')

      // Strong dividers align vertically across thead, tbody rows, add-row placeholder, and tfoot
      const headerWarehouse = table.querySelector('thead .inventory-matrix-th--warehouse')
      const headerInventory = table.querySelector('thead .inventory-matrix-th--num:not(.inventory-matrix-th--summary)')
      const yearHeaders = [...table.querySelectorAll('thead .inventory-matrix-th--year')]
      const weekHeaders = [...table.querySelectorAll('thead .inventory-matrix-th--week')]
      expect(headerWarehouse).toHaveAttribute('data-col-divider', 'strong')
      expect(headerInventory).toHaveAttribute('data-col-divider', 'strong')
      expect(yearHeaders.length).toBeGreaterThanOrEqual(2)
      for (const yh of yearHeaders) expect(yh).toHaveAttribute('data-col-divider', 'strong')

      const strongWeekIndexes = weekHeaders
        .map((el, idx) => (el.getAttribute('data-col-divider') === 'strong' ? idx : -1))
        .filter((idx) => idx >= 0)
      // Year boundary (last week of 2026) + trailing week before summary column
      expect(strongWeekIndexes.length).toBeGreaterThanOrEqual(2)
      expect(strongWeekIndexes[strongWeekIndexes.length - 1]).toBe(weekHeaders.length - 1)

      for (const tr of [...table.querySelectorAll('tbody tr'), ...table.querySelectorAll('tfoot tr')]) {
        const cells = [...tr.children]
        expect(cells[0]).toHaveAttribute('data-col-divider', 'strong')
        expect(cells[1]).toHaveAttribute('data-col-divider', 'strong')
        for (const weekIdx of strongWeekIndexes) {
          expect(cells[2 + weekIdx]).toHaveAttribute('data-col-divider', 'strong')
        }
      }
    }

    const firstTable = await screen.findByRole('table', { name: '黄维艺起酥油库存与船期录入表' })
    assertMatrixDividers(firstTable)

    await user.click(screen.getByRole('tab', { name: '紫维艺起酥油' }))
    const secondTable = await screen.findByRole('table', { name: '紫维艺起酥油库存与船期录入表' })
    assertMatrixDividers(secondTable)
  })
})
