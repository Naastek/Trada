// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { InventoryPage } from './InventoryPage'
import { todayLocalDate } from '../../utils/format'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const data: AppData = {
  ...emptyData,
  products: [{
    id: 'SKU-001', product_code: 'SKU-001', product_name: '土维艺起酥油', product_family: '起酥油',
    specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null,
    min_production_qty: null, status: 'active',
  }],
  warehouses: [{
    id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东',
    warehouse_type: '港口大仓', status: 'active',
  }],
  inventories: [{
    id: 'INV-001', warehouse_id: 'WH-001', product_id: 'SKU-001', on_hand_qty_ton: '100.000',
    available_qty_ton: '65.000', allocated_qty_ton: '20.000', frozen_qty_ton: '5.000', safety_stock_qty_ton: '10.000',
    daily_consumption_ton: '3.000', runway_days: '21.7', balance_date: '2026-09-01', update_source: 'manual',
    update_time: '2026-09-02T08:00:00.000Z', status: 'normal', warehouse_name: '上海仓', product_name: '土维艺起酥油',
  }],
}

function renderStockControls(props: Partial<React.ComponentProps<typeof InventoryPage>> = {}) {
  return render(<InventoryPage data={data} reload={async () => undefined} canReadTransit={false} {...props} />)
}

describe('InventoryPage stock controls', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', window.location.pathname)
  })

  it('lists and filters only active warehouses', async () => {
    const user = userEvent.setup()
    renderStockControls({
      data: {
        ...data,
        warehouses: [
          data.warehouses[0],
          { id: 'WH-003', warehouse_code: '07-GZHP', warehouse_name: '广州黄埔/深圳蛇口仓', port_name: '广州黄埔/深圳蛇口', region: '华南', warehouse_type: '港口大仓', status: 'active' },
          { id: 'WH-INACTIVE', warehouse_code: '99-INACTIVE', warehouse_name: '停用示例仓', port_name: '停用示例港', region: '华南', warehouse_type: '港口大仓', status: 'inactive' },
        ],
        inventories: [
          data.inventories[0],
          { ...data.inventories[0], id: 'INV-INACTIVE', warehouse_id: 'WH-INACTIVE', warehouse_name: '停用示例仓' },
          { ...data.inventories[0], id: 'INV-DELETED', warehouse_id: 'WH-DELETED', warehouse_name: '已删除仓' },
        ],
      },
    })

    expect(screen.getByRole('row', { name: /上海仓.*土维艺起酥油/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /广州黄埔\/深圳蛇口仓.*土维艺起酥油/ })).toBeInTheDocument()
    expect(screen.queryByText('停用示例仓')).not.toBeInTheDocument()
    expect(screen.queryByText('已删除仓')).not.toBeInTheDocument()

    const warehouseHeader = within(screen.getByRole('table')).getByRole('columnheader', { name: /仓库/ })
    await user.click(within(warehouseHeader).getByRole('button', { name: '仓库筛选' }))
    const filter = screen.getByRole('listbox', { name: '筛选仓库' })
    expect(within(filter).getByRole('option', { name: '上海仓' })).toBeInTheDocument()
    expect(within(filter).getByRole('option', { name: '广州黄埔/深圳蛇口仓' })).toBeInTheDocument()
    expect(within(filter).queryByRole('option', { name: '停用示例仓' })).not.toBeInTheDocument()
  })

  it('keeps inventory totals on the filtered rows', async () => {
    const user = userEvent.setup()
    renderStockControls({
      data: {
        ...data,
        warehouses: [
          data.warehouses[0],
          { id: 'WH-003', warehouse_code: '07-GZHP', warehouse_name: '广州黄埔/深圳蛇口仓', port_name: '广州黄埔/深圳蛇口', region: '华南', warehouse_type: '港口大仓', status: 'active' },
        ],
        inventories: [
          data.inventories[0],
          { ...data.inventories[0], id: 'INV-003', warehouse_id: 'WH-003', warehouse_name: '广州黄埔/深圳蛇口仓', on_hand_qty_ton: '40.000', available_qty_ton: '40.000', allocated_qty_ton: '0.000' },
        ],
      },
    })

    const table = screen.getByRole('table', { name: '库存表' })
    expect(within(table).getByRole('row', { name: /筛选结果合计/ })).toHaveTextContent('140')
    const warehouseHeader = within(table).getByRole('columnheader', { name: /仓库/ })
    await user.click(within(warehouseHeader).getByRole('button', { name: '仓库筛选' }))
    await user.click(screen.getByRole('option', { name: '上海仓' }))
    expect(within(table).getByRole('row', { name: /筛选结果合计/ })).toHaveTextContent('100')
    expect(within(table).queryByRole('row', { name: /广州黄埔/ })).not.toBeInTheDocument()
  })

  it('aligns an existing inventory only after confirmation', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const fetchMock = vi.fn(async () => jsonResponse({ row: { id: 'INV-001' } }))
    vi.stubGlobal('fetch', fetchMock)
    renderStockControls({ reload })

    await user.click(within(screen.getByRole('row', { name: /上海仓.*土维艺起酥油/ })).getByRole('button', { name: '手动对齐库存' }))
    const dialog = await screen.findByRole('dialog', { name: '手动对齐库存' })
    await user.clear(within(dialog).getByLabelText('库存余量'))
    await user.type(within(dialog).getByLabelText('库存余量'), '128')
    await user.type(within(dialog).getByLabelText('对齐原因'), '月末盘点对齐')
    await user.click(within(dialog).getByRole('button', { name: '保存对齐' }))
    expect(fetchMock).not.toHaveBeenCalled()
    await user.click(within(await screen.findByRole('dialog', { name: '确认手动对齐库存' })).getByRole('button', { name: '确认对齐' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/inventories/align',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({
        id: 'INV-001', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: '128.000',
        balanceDate: todayLocalDate(), reason: '月末盘点对齐',
      }) }),
    ))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('bulk deletes a selected real inventory record only after confirmation', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const fetchMock = vi.fn(async () => jsonResponse({ deletedCount: 1 }))
    vi.stubGlobal('fetch', fetchMock)
    renderStockControls({ reload })

    await user.click(screen.getByRole('checkbox', { name: '选择库存 INV-001' }))
    await user.click(screen.getByRole('button', { name: '删除所选库存' }))
    const dialog = await screen.findByRole('dialog', { name: '确认批量删除库存记录' })
    expect(dialog).toHaveTextContent('只删除当前库存记录，不删除历史库存快照。')
    await user.click(within(dialog).getByRole('button', { name: '删除所选库存' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/inventories/bulk-delete', expect.objectContaining({ method: 'POST', body: JSON.stringify({ ids: ['INV-001'] }) }),
    ))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('opens template management directly and saves only a complete source-warehouse mapping', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href === '/api/inventory-import-templates' && !init?.method) {
        return jsonResponse({ rows: [{
          id: 'TPL-AASTAR', name: 'AAStar 模板', isDefault: true, totalRowPolicy: 'ignore',
          sheetProductMappings: { 土维艺: 'SKU-001' }, ignoredSheetNames: [], warehouseColumn: 'B',
          quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', warehouseMappings: { SHANGHAI: 'WH-001' },
        }] })
      }
      if (href.includes('/api/inventories/import/inspect')) {
        return jsonResponse({ sheets: [{ sheetName: '土维艺', columns: [
          { column: 'B', header: '仓库', distinctValues: ['SHANGHAI'] },
          { column: 'C', header: '库存', distinctValues: ['12.5'] },
        ] }] })
      }
      if (href === '/api/inventory-import-templates' && init?.method === 'POST') {
        return jsonResponse({ row: {
          id: 'TPL-NEW', name: '华东模板', isDefault: false, totalRowPolicy: 'ignore',
          sheetProductMappings: { 土维艺: 'SKU-001' }, ignoredSheetNames: [], warehouseColumn: 'B',
          quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', warehouseMappings: { SHANGHAI: 'WH-001' },
        } }, 201)
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    renderStockControls()

    await user.click(screen.getByRole('button', { name: '管理导入模板' }))
    const manager = await screen.findByRole('dialog', { name: '库存导入模板管理' })
    await waitFor(() => expect(within(manager).getByRole('combobox', { name: '选择当前模板' })).toHaveTextContent('AAStar 模板'))
    await user.click(within(manager).getByRole('button', { name: '按此规则新建模板' }))
    await user.type(within(manager).getByLabelText('模板名称'), '华东模板')
    await user.upload(within(manager).getByLabelText('用于识别工作表的库存文件'), new File(['xlsx'], 'inventory.xlsx'))
    await waitFor(() => expect(within(manager).getByRole('combobox', { name: '选择仓库映射：SHANGHAI' })).toBeInTheDocument())
    expect(within(manager).queryByText(/Sheet/)).not.toBeInTheDocument()
    await user.click(within(manager).getByRole('button', { name: '保存模板' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/inventory-import-templates', expect.objectContaining({ method: 'POST' }),
    ))
    const save = fetchMock.mock.calls.find(([url, init]) => String(url) === '/api/inventory-import-templates' && init?.method === 'POST')
    expect(JSON.parse(String(save?.[1]?.body))).toMatchObject({
      name: '华东模板', sheetProductMappings: { 土维艺: 'SKU-001' }, warehouseMappings: { SHANGHAI: 'WH-001' },
    })
  })
})
