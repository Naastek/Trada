// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { InventoryPage } from './InventoryPage'
import { todayLocalDate } from '../../utils/format'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function findUploadDialog() {
  return screen.findByRole('dialog', { name: '上传库存数据' })
}

async function findTemplateManager() {
  return screen.findByRole('dialog', { name: '库存导入模板管理' })
}

async function openTemplateManager(user: ReturnType<typeof userEvent.setup>, uploadDialog: HTMLElement) {
  await user.click(within(uploadDialog).getByRole('button', { name: '管理模板' }))
  return findTemplateManager()
}

const data: AppData = {
  ...emptyData,
  products: [
    {
      id: 'SKU-001',
      product_code: 'SKU-001',
      product_name: '土维艺起酥油',
      product_family: '起酥油',
      specification: '10kg/箱',
      box_weight_kg: '10',
      box_conversion_rate: '100',
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
  ],
  warehouses: [
    {
      id: 'WH-001',
      warehouse_code: 'WH-001',
      warehouse_name: '上海仓',
      port_name: '上海',
      region: '华东',
      warehouse_type: '星双耀港口大仓',
      status: 'active',
    },
  ],
  inventories: [
    {
      id: 'INV-001',
      warehouse_id: 'WH-001',
      product_id: 'SKU-001',
      on_hand_qty_ton: '100.000',
      available_qty_ton: '65.000',
      allocated_qty_ton: '20.000',
      frozen_qty_ton: '5.000',
      safety_stock_qty_ton: '10.000',
      daily_consumption_ton: '3.000',
      runway_days: '21.7',
      update_source: 'manual',
      update_time: '2026-05-07T08:00:00.000Z',
      status: 'normal',
      warehouse_name: '上海仓',
      product_name: '土维艺起酥油',
    },
  ],
}

describe('InventoryPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps the inventory page focused on on-hand, allocated, and unallocated quantities', () => {
    render(<InventoryPage data={data} reload={async () => undefined} />)

    expect(screen.getByRole('group', { name: '库存录入概览' })).toHaveClass('summary-strip--metrics')
    expect(screen.getByRole('button', { name: /待确认项/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /可用库存/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /账面库存/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /库存组合/ })).not.toBeInTheDocument()
    const table = screen.getByRole('table')
    expect(within(table).getByRole('columnheader', { name: '库存余量' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '已分配' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '未分配' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '冻结' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '安全库存' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '日消耗' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '见底天数' })).not.toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '操作' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '矩阵' })).not.toBeInTheDocument()
    expect(screen.getByRole('row', { name: /上海仓.*土维艺起酥油.*100.*20.*65/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '100' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: /库存记录/ })).not.toBeInTheDocument()
  })

  it('lists and filters inventory by active warehouses while ignoring inactive or deleted warehouses', async () => {
    const user = userEvent.setup()

    render(
      <InventoryPage
        data={{
          ...data,
          warehouses: [
            data.warehouses[0],
            {
              id: 'WH-003',
              warehouse_code: '07-GZHP',
              warehouse_name: '广州黄埔/深圳蛇口仓',
              port_name: '广州黄埔/深圳蛇口',
              region: '未分区',
              warehouse_type: '星双耀港口大仓',
              status: 'active',
            },
            {
              id: 'WH-INACTIVE',
              warehouse_code: '99-INACTIVE',
              warehouse_name: '停用示例仓',
              port_name: '停用示例港',
              region: '未分区',
              warehouse_type: '星双耀港口大仓',
              status: 'inactive',
            },
          ],
          inventories: [
            data.inventories[0],
            {
              ...data.inventories[0],
              id: 'INV-INACTIVE',
              warehouse_id: 'WH-INACTIVE',
              warehouse_name: '停用示例仓',
              on_hand_qty_ton: '8.000',
              available_qty_ton: '8.000',
              allocated_qty_ton: '0.000',
            },
            {
              ...data.inventories[0],
              id: 'INV-DELETED',
              warehouse_id: 'WH-008',
              warehouse_name: '深圳蛇口仓',
              on_hand_qty_ton: '12.000',
              available_qty_ton: '12.000',
              allocated_qty_ton: '0.000',
            },
          ],
        }}
        reload={async () => undefined}
      />,
    )

    expect(screen.getByRole('row', { name: /上海仓.*土维艺起酥油/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /广州黄埔\/深圳蛇口仓.*土维艺起酥油/ })).toBeInTheDocument()
    expect(screen.queryByText('停用示例仓')).not.toBeInTheDocument()
    expect(screen.queryByText('深圳蛇口仓')).not.toBeInTheDocument()

    const table = screen.getByRole('table')
    const warehouseHeader = within(table).getByRole('columnheader', { name: /仓库/ })
    await user.click(within(warehouseHeader).getByRole('button', { name: '仓库筛选' }))
    const warehouseFilter = screen.getByRole('listbox', { name: '筛选仓库' })
    expect(within(warehouseFilter).getByRole('option', { name: '上海仓' })).toBeInTheDocument()
    expect(within(warehouseFilter).getByRole('option', { name: '广州黄埔/深圳蛇口仓' })).toBeInTheDocument()
    expect(within(warehouseFilter).queryByRole('option', { name: '停用示例仓' })).not.toBeInTheDocument()
    expect(within(warehouseFilter).queryByRole('option', { name: '深圳蛇口仓' })).not.toBeInTheDocument()
  })

  it('opens inventory filters from their column filter buttons and makes every data column sortable', async () => {
    const user = userEvent.setup()

    render(<InventoryPage data={data} reload={async () => undefined} />)

    const table = screen.getByRole('table')
    const warehouseHeader = within(table).getByRole('columnheader', { name: /仓库/ })
    const productHeader = within(table).getByRole('columnheader', { name: /产品/ })
    const statusHeader = within(table).getByRole('columnheader', { name: /状态/ })

    expect(within(warehouseHeader).getByRole('button', { name: '仓库筛选' })).toBeInTheDocument()
    expect(within(productHeader).getByRole('button', { name: '产品筛选' })).toBeInTheDocument()
    expect(within(statusHeader).getByRole('button', { name: '状态筛选' })).toBeInTheDocument()
    expect(within(warehouseHeader).queryByRole('listbox', { name: '筛选仓库' })).not.toBeInTheDocument()
    expect(within(productHeader).queryByRole('listbox', { name: '筛选产品' })).not.toBeInTheDocument()
    expect(within(statusHeader).queryByRole('listbox', { name: '筛选状态' })).not.toBeInTheDocument()

    await user.click(within(warehouseHeader).getByRole('button', { name: '仓库筛选' }))
    expect(within(warehouseHeader).queryByRole('listbox', { name: '筛选仓库' })).not.toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '筛选仓库' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '上海仓' })).toBeInTheDocument()
    await user.click(within(productHeader).getByRole('button', { name: '产品筛选' }))
    expect(within(productHeader).queryByRole('listbox', { name: '筛选产品' })).not.toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '筛选产品' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '土维艺起酥油' })).toBeInTheDocument()
    await user.click(within(statusHeader).getByRole('button', { name: '状态筛选' }))
    expect(within(statusHeader).queryByRole('listbox', { name: '筛选状态' })).not.toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '筛选状态' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '正常' })).toBeInTheDocument()
    expect(screen.queryByText('点列名排序，点漏斗筛选')).not.toBeInTheDocument()

    for (const columnName of ['仓库', '产品', '库存余量', '已分配', '未分配', '更新', '状态']) {
      const header = within(table).getByRole('columnheader', { name: new RegExp(columnName) })
      expect(within(header).getByRole('button', { name: new RegExp(`^${columnName}[↑↓]?$`) })).toBeInTheDocument()
    }
  })

  it('manually aligns an existing inventory balance after a second confirmation', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/inventories/align') && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'INV-001', onHandQtyTon: '128.000' } })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)

    render(<InventoryPage data={data} reload={reload} />)

    const row = screen.getByRole('row', { name: /上海仓.*土维艺起酥油.*100.*20.*65/ })
    await user.click(within(row).getByRole('button', { name: '手动对齐库存' }))

    const dialog = await screen.findByRole('dialog', { name: '手动对齐库存' })
    expect(within(dialog).getByLabelText('仓库')).toHaveValue('上海仓')
    expect(within(dialog).getByLabelText('产品')).toHaveValue('土维艺起酥油')
    const balanceInput = within(dialog).getByLabelText('库存余量')
    expect(balanceInput).toHaveValue(100)

    await user.clear(balanceInput)
    await user.type(balanceInput, '128')
    await user.type(within(dialog).getByLabelText('对齐原因'), '月末盘点对齐')
    await user.click(within(dialog).getByRole('button', { name: '保存对齐' }))

    expect(fetchMock).not.toHaveBeenCalled()
    const confirmDialog = await screen.findByRole('dialog', { name: '确认手动对齐库存' })
    expect(confirmDialog).toHaveTextContent('月末盘点对齐')
    await user.click(within(confirmDialog).getByRole('button', { name: '确认对齐' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/inventories/align'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            id: 'INV-001',
            warehouseId: 'WH-001',
            productId: 'SKU-001',
            onHandQtyTon: '128.000',
            balanceDate: todayLocalDate(),
            reason: '月末盘点对齐',
          }),
        }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('manually aligns a missing warehouse product inventory row without an existing id', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/inventories/align') && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'INV-NEW', onHandQtyTon: '36.000' } }, 201)
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    const expandedData: AppData = {
      ...data,
      products: [
        ...data.products,
        {
          id: 'SKU-002',
          product_code: 'SKU-002',
          product_name: '紫维艺起酥油',
          product_family: '起酥油',
          specification: '10kg/箱',
          box_weight_kg: '10',
          box_conversion_rate: '100',
          shelf_life_days: null,
          min_production_qty: null,
          status: 'active',
        },
      ],
    }

    render(<InventoryPage data={expandedData} reload={reload} />)

    const placeholderRow = screen.getByRole('row', { name: /上海仓.*紫维艺起酥油.*0.*0.*0/ })
    await user.click(within(placeholderRow).getByRole('button', { name: '手动对齐库存' }))
    const dialog = await screen.findByRole('dialog', { name: '手动对齐库存' })
    await user.clear(within(dialog).getByLabelText('库存余量'))
    await user.type(within(dialog).getByLabelText('库存余量'), '36')
    await user.click(within(dialog).getByRole('button', { name: '保存对齐' }))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(within(dialog).getByLabelText('对齐原因')).toBeInvalid()

    await user.type(within(dialog).getByLabelText('对齐原因'), '新增盘点记录')
    await user.click(within(dialog).getByRole('button', { name: '保存对齐' }))
    await user.click(within(await screen.findByRole('dialog', { name: '确认手动对齐库存' })).getByRole('button', { name: '确认对齐' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/inventories/align'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            warehouseId: 'WH-001',
            productId: 'SKU-002',
            onHandQtyTon: '36.000',
            balanceDate: todayLocalDate(),
            reason: '新增盘点记录',
          }),
        }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('retires the old fixed template and only exposes the configurable-template upload flow', async () => {
    const user = userEvent.setup()

    render(<InventoryPage data={data} reload={async () => undefined} />)

    expect(screen.queryByRole('button', { name: '新增库存记录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '下载旧固定模板（兼容）' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下载旧固定模板（兼容）' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '上传库存数据' }))

    const dialog = await findUploadDialog()
    expect(within(dialog).getByLabelText('已填写库存数据文件')).toHaveAttribute('accept', '.xlsx')
    expect(within(dialog).getByRole('button', { name: '预检库存数据' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: '管理模板' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '库存导入模板管理' })).not.toBeInTheDocument()
  })

  it('inspects from the AAStar data start row so repeated headers are excluded, then includes template and balance date in preview requests', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates')) {
        return jsonResponse({ rows: [{ id: 'TPL-AASTAR', name: 'AAStar 货代模板', isDefault: true, totalRowPolicy: 'ignore', sheetProductMappings: {}, warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', warehouseMappings: { '上海仓': 'WH-001', 'HUANGPU+SHEKOU': null } }] })
      }
      if (href.includes('/inventories/import/inspect')) {
        return jsonResponse({ sheets: [{ sheetName: '土维艺起酥油', rowCount: 2, columns: [{ column: 'B', header: '仓库', distinctValues: ['上海仓'] }] }] })
      }
      if (href.includes('/inventories/import/preview')) {
        return jsonResponse({ summary: { totalRows: 1, updateRows: 1, zeroRows: 0, skippedRows: 0, missingSystemRows: 0, errorRows: 0 }, errors: [] })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InventoryPage data={data} reload={async () => undefined} />)

    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: '选择导入模板' })).toHaveTextContent('AAStar 货代模板'))
    expect(within(dialog).getByLabelText('更新日期')).toHaveValue(todayLocalDate())

    await user.upload(
      within(dialog).getByLabelText('已填写库存数据文件'),
      new File(['inventory'], 'inventory.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    )
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/inventories/import/inspect?dataStartRow=3'),
      expect.objectContaining({ method: 'POST' }),
    ))
    await user.click(within(dialog).getByRole('button', { name: '预检库存数据' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/inventories\/import\/preview\?templateId=TPL-AASTAR&balanceDate=\d{4}-\d{2}-\d{2}/),
      expect.objectContaining({ method: 'POST' }),
    ))
  })

  it('sets an explicitly selected non-default template as the next default', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates') && !init?.method) {
        return jsonResponse({ rows: [
          { id: 'TPL-AASTAR', name: 'AAStar 货代模板', isDefault: true, totalRowPolicy: 'ignore', sheetProductMappings: {}, warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', warehouseMappings: {} },
          { id: 'TPL-SOUTH', name: 'AAStar 华南模板', isDefault: false, totalRowPolicy: 'ignore', sheetProductMappings: {}, warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', warehouseMappings: {} },
        ] })
      }
      if (href.includes('/inventory-import-templates/TPL-SOUTH/default') && init?.method === 'POST') return jsonResponse({ row: { id: 'TPL-SOUTH' } })
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InventoryPage data={data} reload={async () => undefined} />)
    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    const templateSelect = within(dialog).getByRole('combobox', { name: '选择导入模板' })
    await waitFor(() => expect(templateSelect).toHaveTextContent('AAStar 货代模板'))
    await user.click(templateSelect)
    await user.click(screen.getByRole('option', { name: 'AAStar 华南模板' }))
    const manager = await openTemplateManager(user, dialog)
    await user.click(within(manager).getByRole('button', { name: '设为默认模板' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/inventory-import-templates/TPL-SOUTH/default'),
      expect.objectContaining({ method: 'POST' }),
    ))
    expect(within(manager).queryByRole('button', { name: '设为默认模板' })).not.toBeInTheDocument()
    await user.click(within(manager).getByRole('combobox', { name: '选择当前模板' }))
    await user.click(screen.getByRole('option', { name: 'AAStar 货代模板' }))
    expect(within(manager).getByRole('button', { name: '设为默认模板' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '上传库存数据' })).toBeInTheDocument()
  })

  it('shows the selected template mappings and total-row policy in the upload dialog', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates')) {
        return jsonResponse({ rows: [{
          id: 'TPL-AASTAR',
          name: 'AAStar 货代模板',
          isDefault: true,
          totalRowPolicy: 'ignore',
          sheetProductMappings: { 土维艺: 'SKU-001' },
          ignoredSheetNames: ['说明'],
          warehouseColumn: 'B',
          quantityColumn: 'C',
          dataStartRow: 3,
          quantityUnit: 'ton',
          warehouseMappings: { SHANGHAI: 'WH-001', 'HUANGPU\nSHEKOU': 'WH-001' },
        }] })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InventoryPage data={data} reload={async () => undefined} />)
    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await findUploadDialog()
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: '选择导入模板' })).toHaveTextContent('AAStar 货代模板'))
    expect(within(dialog).queryByText('忽略合计行')).not.toBeInTheDocument()
    const manager = await openTemplateManager(user, dialog)
    await waitFor(() => expect(within(manager).getByText('忽略合计行')).toBeInTheDocument())
    expect(within(manager).getByText('第 3 行起 · B 仓库 · C 库存 · 吨')).toBeInTheDocument()
    expect(within(manager).getByText('土维艺 → 土维艺起酥油')).toBeInTheDocument()
    expect(within(manager).getByText('说明（忽略）')).toBeInTheDocument()
    expect(within(manager).getByText('SHANGHAI → 上海仓')).toBeInTheDocument()
    expect(within(manager).getByText('HUANGPU + SHEKOU → 上海仓')).toBeInTheDocument()
    expect(within(manager).getByRole('button', { name: '按此规则新建模板' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '上传库存数据' })).toBeInTheDocument()
  })

  it('deletes the selected import template after confirmation and keeps the remaining default', async () => {
    const user = userEvent.setup()
    let rows = [
      { id: 'TPL-AASTAR', name: 'AAStar 货代模板', isDefault: true, totalRowPolicy: 'ignore', sheetProductMappings: {}, warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', warehouseMappings: {} },
      { id: 'TPL-SOUTH', name: 'AAStar 华南模板', isDefault: false, totalRowPolicy: 'ignore', sheetProductMappings: {}, warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', warehouseMappings: {} },
    ]
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates/TPL-SOUTH') && init?.method === 'DELETE') {
        rows = rows.filter((row) => row.id !== 'TPL-SOUTH')
        return jsonResponse({ row: { id: 'TPL-SOUTH', name: 'AAStar 华南模板' } })
      }
      if (href.includes('/inventory-import-templates') && !init?.method) {
        return jsonResponse({ rows })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InventoryPage data={data} reload={async () => undefined} />)
    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    const templateSelect = within(dialog).getByRole('combobox', { name: '选择导入模板' })
    await waitFor(() => expect(templateSelect).toHaveTextContent('AAStar 货代模板'))
    await user.click(templateSelect)
    await user.click(screen.getByRole('option', { name: 'AAStar 华南模板' }))
    const manager = await openTemplateManager(user, dialog)
    await user.click(within(manager).getByRole('button', { name: '删除模板' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '确认删除导入模板' })
    await user.click(within(confirmDialog).getByRole('button', { name: '删除模板' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/inventory-import-templates/TPL-SOUTH'),
      expect.objectContaining({ method: 'DELETE' }),
    ))
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: '选择导入模板' })).toHaveTextContent('AAStar 货代模板'))
    expect(within(manager).getByRole('button', { name: '删除模板' })).toBeDisabled()
  })

  it('locks template selection and file inspection until template loading has completed', async () => {
    const user = userEvent.setup()
    let resolveTemplates: ((response: Response) => void) | undefined
    const fetchMock = vi.fn((url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates')) {
        return new Promise<Response>((resolve) => { resolveTemplates = resolve })
      }
      if (href.includes('/inventories/import/inspect')) {
        return Promise.resolve(jsonResponse({ sheets: [{ sheetName: '土维艺起酥油', columns: [{ column: 'B', header: '仓库', distinctValues: ['上海仓'] }] }] }))
      }
      return Promise.resolve(jsonResponse({ rows: [] }))
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InventoryPage data={data} reload={async () => undefined} />)
    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    expect(within(dialog).getByRole('combobox', { name: '选择导入模板' })).toBeDisabled()
    await user.upload(
      within(dialog).getByLabelText('已填写库存数据文件'),
      new File(['inventory'], 'inventory.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    )
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/inventories/import/inspect'), expect.anything())
    resolveTemplates?.(jsonResponse({ rows: [{ id: 'TPL-AASTAR', name: 'AAStar 货代模板', isDefault: true, totalRowPolicy: 'ignore', sheetProductMappings: {}, warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 4, quantityUnit: 'ton', warehouseMappings: {} }] }))
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: '选择导入模板' })).toHaveTextContent('AAStar 货代模板'))
    await user.upload(
      within(dialog).getByLabelText('已填写库存数据文件'),
      new File(['inventory'], 'loaded-template.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    )
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('dataStartRow=4'), expect.anything()))
  })

  it('creates a new template only after every discovered source warehouse is mapped', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates') && !init?.method) {
        return jsonResponse({ rows: [{
          id: 'TPL-AASTAR',
          name: 'AAStar 货代模板',
          isDefault: true,
          totalRowPolicy: 'ignore',
          sheetProductMappings: { '土维艺': 'SKU-001' },
          warehouseColumn: 'B',
          quantityColumn: 'C',
          dataStartRow: 3,
          quantityUnit: 'ton',
          warehouseMappings: { SHANGHAI: 'WH-001', 'HUANGPU\nSHEKOU': null },
        }] })
      }
      if (href.includes('/inventories/import/inspect')) {
        return jsonResponse({
          sheets: [
            {
              sheetName: '土维艺',
              columns: [
                { column: 'B', header: '仓库', distinctValues: ['SHEKOU\r\nHUANGPU'] },
                { column: 'C', header: '库存', distinctValues: ['12.5'] },
              ],
            },
            {
              sheetName: '说明',
              columns: [{ column: 'B', header: '仓库', distinctValues: ['合计'] }],
            },
          ],
        })
      }
      if (href.includes('/inventory-import-templates') && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'TPL-NEW', name: 'AAStar 华南', isDefault: true, totalRowPolicy: 'ignore', sheetProductMappings: {}, warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', warehouseMappings: {} } }, 201)
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InventoryPage data={data} reload={async () => undefined} />)
    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: '选择导入模板' })).toHaveTextContent('AAStar 货代模板'))
    await user.click(within(dialog).getByRole('combobox', { name: '选择导入模板' }))
    await user.click(screen.getByRole('button', { name: '＋ 新建导入模板' }))
    const manager = await findTemplateManager()
    expect(within(manager).getByText('新建库存导入模板')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '上传库存数据' })).toBeInTheDocument()
    await user.type(within(manager).getByLabelText('模板名称'), 'AAStar 华南')
    await user.upload(
      within(manager).getByLabelText('用于识别 Sheet 的库存文件'),
      new File(['inventory'], 'aastar.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    )
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/inventories/import/inspect?dataStartRow=3'),
      expect.objectContaining({ method: 'POST' }),
    ))
    await waitFor(() => expect(manager).toHaveTextContent(/SHEKOU/))
    expect(within(manager).getByRole('combobox', { name: '选择数据起始行' })).toHaveTextContent('第 3 行')
    expect(within(manager).getByRole('combobox', { name: '选择仓库映射：HUANGPU + SHEKOU' })).toBeInTheDocument()

    await user.click(within(manager).getByRole('combobox', { name: '选择Sheet「说明」对应产品或处理方式' }))
    await user.click(screen.getByRole('option', { name: '忽略此 Sheet（说明或备注）' }))

    await user.click(within(manager).getByRole('combobox', { name: '选择是否设为默认模板' }))
    await user.click(screen.getByRole('option', { name: '设为默认' }))

    const quantityColumn = within(manager).getByRole('combobox', { name: '选择库存列' })
    await user.click(quantityColumn)
    await user.click(screen.getByRole('option', { name: 'B · 仓库' }))
    expect(within(manager).getAllByText('仓库列和库存列必须不同，且每个作为库存数据的 Sheet 都必须同时包含这两列，才能保存模板。').length).toBeGreaterThan(0)
    await user.click(within(manager).getByRole('button', { name: '保存模板' }))
    expect(within(manager).getAllByText('仓库列和库存列必须不同，且每个作为库存数据的 Sheet 都必须同时包含这两列，才能保存模板。').length).toBeGreaterThan(0)
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/inventory-import-templates'),
      expect.objectContaining({ method: 'POST' }),
    )
    await user.click(quantityColumn)
    await user.click(screen.getByRole('option', { name: 'C · 库存' }))

    const warehouseSelect = within(manager).getByRole('combobox', { name: /选择仓库映射：/ })
    await user.click(warehouseSelect)
    await user.click(screen.getByRole('option', { name: '上海仓' }))
    expect(within(manager).getByRole('button', { name: '保存模板' })).toBeEnabled()
    await user.click(within(manager).getByRole('button', { name: '保存模板' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/inventory-import-templates'),
      expect.objectContaining({ method: 'POST' }),
    ))
    const createCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST' && String(init.body).includes('sheetProductMappings'))
    expect(createCall).toBeDefined()
    expect(JSON.parse(String(createCall?.[1]?.body)).warehouseMappings).toEqual({ 'HUANGPU\nSHEKOU': 'WH-001' })
    expect(JSON.parse(String(createCall?.[1]?.body)).sheetProductMappings).toEqual({ 土维艺: 'SKU-001' })
    expect(JSON.parse(String(createCall?.[1]?.body)).ignoredSheetNames).toEqual(['说明'])
    expect(JSON.parse(String(createCall?.[1]?.body)).isDefault).toBe(true)
    const templateSelect = within(manager).getByRole('combobox', { name: '选择当前模板' })
    await user.click(templateSelect)
    await user.click(screen.getByRole('option', { name: 'AAStar 货代模板' }))
    expect(within(manager).getByRole('button', { name: '设为默认模板' })).toBeInTheDocument()
  })

  it('keeps save errors inside the create-template dialog and omits leftover mappings from the previous template', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates') && !init?.method) {
        return jsonResponse({ rows: [{
          id: 'TPL-AASTAR',
          name: 'AAStar 货代模板',
          isDefault: true,
          totalRowPolicy: 'ignore',
          sheetProductMappings: { 土维艺: 'SKU-001' },
          warehouseColumn: 'B',
          quantityColumn: 'C',
          dataStartRow: 3,
          quantityUnit: 'ton',
          warehouseMappings: {
            SHANGHAI: 'WH-001',
            HUANGPU: 'WH-003',
            SHEKOU: 'WH-008',
            'HUANGPU\nSHEKOU': null,
          },
        }] })
      }
      if (href.includes('/inventories/import/inspect')) {
        return jsonResponse({
          sheets: [{
            sheetName: '土维艺',
            columns: [
              { column: 'B', header: '仓库', distinctValues: ['CHONGQING', 'HUANGPU\nSHEKOU', 'QINGDAO'] },
              { column: 'C', header: '库存', distinctValues: ['450', '501', '1855'] },
            ],
          }],
        })
      }
      if (href.includes('/inventory-import-templates') && init?.method === 'POST') {
        return jsonResponse({ message: '模板映射包含未启用的系统主数据' }, 400)
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InventoryPage data={data} reload={async () => undefined} />)
    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: '选择导入模板' })).toHaveTextContent('AAStar 货代模板'))
    await user.upload(
      within(dialog).getByLabelText('已填写库存数据文件'),
      new File(['inventory'], '库存与在途明细_2026.09.01.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    )
    await user.click(await within(dialog).findByRole('button', { name: '新建模板并补齐仓库映射' }))
    const manager = await findTemplateManager()
    await user.type(within(manager).getByLabelText('模板名称'), '星双耀货代模板')
    await waitFor(() => expect(within(manager).getByRole('combobox', { name: '选择仓库映射：HUANGPU + SHEKOU' })).toBeInTheDocument())

    for (const sourceLabel of ['CHONGQING', 'HUANGPU + SHEKOU', 'QINGDAO']) {
      await user.click(within(manager).getByRole('combobox', { name: `选择仓库映射：${sourceLabel}` }))
      await user.click(screen.getByRole('option', { name: '上海仓' }))
    }

    await user.click(within(manager).getByRole('button', { name: '保存模板' }))
    expect(await within(manager).findByText('模板映射包含未启用的系统主数据')).toBeInTheDocument()
    const createCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST' && String(init.body).includes('星双耀货代模板'))
    expect(JSON.parse(String(createCall?.[1]?.body)).warehouseMappings).toEqual({
      CHONGQING: 'WH-001',
      'HUANGPU\nSHEKOU': 'WH-001',
      QINGDAO: 'WH-001',
    })
    expect(JSON.parse(String(createCall?.[1]?.body)).warehouseMappings).not.toHaveProperty('HUANGPU')
    expect(JSON.parse(String(createCall?.[1]?.body)).warehouseMappings).not.toHaveProperty('SHEKOU')
    expect(JSON.parse(String(createCall?.[1]?.body)).warehouseMappings).not.toHaveProperty('SHANGHAI')
  })

  it('offers a visible in-dialog action to fix warehouses missing from the selected template', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates') && !init?.method) {
        return jsonResponse({ rows: [{
          id: 'TPL-AASTAR',
          name: 'AAStar 货代模板',
          isDefault: true,
          totalRowPolicy: 'ignore',
          sheetProductMappings: { '土维艺': 'SKU-001' },
          ignoredSheetNames: [],
          warehouseColumn: 'B',
          quantityColumn: 'C',
          dataStartRow: 3,
          quantityUnit: 'ton',
          warehouseMappings: { 'HUANGPU\nSHEKOU': null },
        }] })
      }
      if (href.includes('/inventories/import/inspect')) {
        return jsonResponse({
          sheets: [{
            sheetName: '土维艺',
            columns: [
              { column: 'B', header: '仓库', distinctValues: ['SHEKOU\r\nHUANGPU'] },
              { column: 'C', header: '库存', distinctValues: ['12.5'] },
            ],
          }],
        })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InventoryPage data={data} reload={async () => undefined} />)
    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: '选择导入模板' })).toHaveTextContent('AAStar 货代模板'))
    await user.upload(
      within(dialog).getByLabelText('已填写库存数据文件'),
      new File(['inventory'], 'aastar.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    )

    const fixMappingButton = await within(dialog).findByRole('button', { name: '新建模板并补齐仓库映射' })
    expect(within(dialog).getByText(/存在未映射的源仓库/)).toBeInTheDocument()
    await user.click(fixMappingButton)

    const manager = await findTemplateManager()
    expect(within(manager).getByText('新建库存导入模板')).toBeInTheDocument()
    expect(within(dialog).getByText('aastar.xlsx')).toBeInTheDocument()
    await waitFor(() => expect(within(manager).getByRole('combobox', { name: /选择仓库映射：/ })).toBeInTheDocument())
  })

  it('auto-maps HUANGPU+SHEKOU onto the ordinary Huangpu/Shekou warehouse', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates') && !init?.method) {
        return jsonResponse({ rows: [{
          id: 'TPL-AASTAR',
          name: 'AAStar 货代模板',
          isDefault: true,
          totalRowPolicy: 'ignore',
          sheetProductMappings: { 土维艺: 'SKU-001' },
          ignoredSheetNames: [],
          warehouseColumn: 'B',
          quantityColumn: 'C',
          dataStartRow: 3,
          quantityUnit: 'ton',
          warehouseMappings: { 'HUANGPU\nSHEKOU': null },
        }] })
      }
      if (href.includes('/inventories/import/inspect')) {
        return jsonResponse({
          sheets: [{
            sheetName: '土维艺',
            columns: [
              { column: 'B', header: '仓库', distinctValues: ['SHEKOU\r\nHUANGPU'] },
              { column: 'C', header: '库存', distinctValues: ['501'] },
            ],
          }],
        })
      }
      if (href.includes('/inventory-import-templates') && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'TPL-MERGED', name: '星双耀货代模板', isDefault: false, totalRowPolicy: 'ignore', sheetProductMappings: { 土维艺: 'SKU-001' }, warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', warehouseMappings: { 'HUANGPU\nSHEKOU': 'WH-003' } } }, 201)
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InventoryPage data={{
      ...data,
      warehouses: [
        ...data.warehouses,
        {
          id: 'WH-003',
          warehouse_code: '07-GZHP',
          warehouse_name: '广州黄埔/深圳蛇口仓',
          port_name: '广州黄埔/深圳蛇口',
          region: '未分区',
          warehouse_type: '星双耀港口大仓',
          status: 'active',
        },
      ],
    }} reload={async () => undefined} />)
    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: '选择导入模板' })).toHaveTextContent('AAStar 货代模板'))
    await user.upload(
      within(dialog).getByLabelText('已填写库存数据文件'),
      new File(['inventory'], 'aastar.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    )
    await user.click(await within(dialog).findByRole('button', { name: '新建模板并补齐仓库映射' }))
    const manager = await findTemplateManager()
    await user.type(within(manager).getByLabelText('模板名称'), '星双耀货代模板')
    await waitFor(() => expect(within(manager).getByRole('combobox', { name: '选择仓库映射：HUANGPU + SHEKOU' })).toHaveTextContent('广州黄埔/深圳蛇口仓'))
    await user.click(within(manager).getByRole('button', { name: '保存模板' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/inventory-import-templates'),
      expect.objectContaining({ method: 'POST' }),
    ))
    const createCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST' && String(init.body).includes('星双耀货代模板'))
    expect(JSON.parse(String(createCall?.[1]?.body)).warehouseMappings).toEqual({ 'HUANGPU\nSHEKOU': 'WH-003' })
  })

  it('does not auto-split HUANGPU+SHEKOU across separate Huangpu and Shekou warehouses', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates') && !init?.method) {
        return jsonResponse({ rows: [{
          id: 'TPL-AASTAR',
          name: 'AAStar 货代模板',
          isDefault: true,
          totalRowPolicy: 'ignore',
          sheetProductMappings: { 土维艺: 'SKU-001' },
          ignoredSheetNames: [],
          warehouseColumn: 'B',
          quantityColumn: 'C',
          dataStartRow: 3,
          quantityUnit: 'ton',
          warehouseMappings: { HUANGPU: 'WH-003', SHEKOU: 'WH-008', 'HUANGPU\nSHEKOU': null },
        }] })
      }
      if (href.includes('/inventories/import/inspect')) {
        return jsonResponse({
          sheets: [{
            sheetName: '土维艺',
            columns: [
              { column: 'B', header: '仓库', distinctValues: ['HUANGPU\nSHEKOU'] },
              { column: 'C', header: '库存', distinctValues: ['501'] },
            ],
          }],
        })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InventoryPage data={{
      ...data,
      warehouses: [
        ...data.warehouses,
        {
          id: 'WH-003',
          warehouse_code: '07-GZHP',
          warehouse_name: '广州黄埔仓',
          port_name: '广州黄埔',
          region: '未分区',
          warehouse_type: '星双耀港口大仓',
          status: 'active',
        },
        {
          id: 'WH-008',
          warehouse_code: '08-SZSK',
          warehouse_name: '深圳蛇口仓',
          port_name: '深圳蛇口',
          region: '未分区',
          warehouse_type: '星双耀港口大仓',
          status: 'active',
        },
      ],
    }} reload={async () => undefined} />)
    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: '选择导入模板' })).toHaveTextContent('AAStar 货代模板'))
    await user.upload(
      within(dialog).getByLabelText('已填写库存数据文件'),
      new File(['inventory'], 'aastar.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    )
    await user.click(await within(dialog).findByRole('button', { name: '新建模板并补齐仓库映射' }))
    const manager = await findTemplateManager()
    await waitFor(() => expect(within(manager).getByRole('combobox', { name: '选择仓库映射：HUANGPU + SHEKOU' })).toHaveTextContent('请选择对应仓库'))
    expect(within(manager).getByText(/不会把一个吨数拆到多个独立仓库/)).toBeInTheDocument()
  })

  it('uses the Stoka confirmation dialog before confirming inventory XLSX import', async () => {
    const user = userEvent.setup()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('/inventory-import-templates') && !init?.method) {
        return jsonResponse({ rows: [{ id: 'TPL-AASTAR', name: 'AAStar 货代模板', isDefault: true, totalRowPolicy: 'ignore', sheetProductMappings: {}, warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 2, quantityUnit: 'ton', warehouseMappings: {} }] })
      }
      if (href.includes('/inventories/import/preview') && init?.method === 'POST') {
        return jsonResponse({
          confirmationToken: 'inventory-preview-token',
          summary: {
            totalRows: 2,
            updateRows: 2,
            zeroRows: 1,
            skippedRows: 0,
            missingSystemRows: 0,
            errorRows: 0,
          },
          errors: [],
        })
      }
      if (href.includes('/inventories/import/confirm') && init?.method === 'POST') {
        return jsonResponse({
          summary: {
            totalRows: 2,
            updateRows: 2,
            zeroRows: 1,
            skippedRows: 0,
            missingSystemRows: 0,
            errorRows: 0,
          },
        })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)

    render(<InventoryPage data={data} reload={reload} />)

    await user.click(screen.getByRole('button', { name: '上传库存数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    await user.upload(
      within(dialog).getByLabelText('已填写库存数据文件'),
      new File(['inventory'], 'inventory.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    )
    await user.click(within(dialog).getByRole('button', { name: '预检库存数据' }))
    await screen.findByText(/更新：/)

    await user.click(within(dialog).getByRole('button', { name: '确认同步' }))
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/inventories/import/confirm'),
      expect.anything(),
    )

    const confirmDialog = await screen.findByRole('dialog', { name: '确认同步库存数据' })
    await user.click(within(confirmDialog).getByRole('button', { name: '确认同步' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/inventories/import/confirm'),
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ 'X-Import-Preview-Token': 'inventory-preview-token' }),
        }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('hides all write controls in read-only mode', () => {
    render(<InventoryPage data={data} reload={async () => undefined} canEdit={false} />)

    expect(screen.getByRole('row', { name: /上海仓.*土维艺起酥油.*100.*20.*65/ })).toBeInTheDocument()
    expect(screen.getByText('当前账号仅可查看库存，不能修改')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下载库存模板' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传库存数据' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '手动对齐库存' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '选择库存 INV-001' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '修改所选库存' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除所选库存' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '清除筛选' })).toBeInTheDocument()
  })

  it('bulk aligns selected inventories and rejects deleting a selection containing a placeholder', async () => {
    const user = userEvent.setup()
    const expandedData: AppData = {
      ...data,
      products: [...data.products, { ...data.products[0], id: 'SKU-002', product_code: 'SKU-002', product_name: '紫维艺起酥油' }],
    }
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/api/inventories/bulk-align') && init?.method === 'POST') return jsonResponse({ updatedCount: 1 })
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    const toastMessages: string[] = []
    const onToast = (event: Event) => toastMessages.push((event as CustomEvent<{ message: string }>).detail.message)
    window.addEventListener('stoka:toast', onToast)
    render(<InventoryPage data={expandedData} reload={reload} />)

    await user.click(screen.getByRole('checkbox', { name: '选择库存 INV-001' }))
    await user.click(screen.getByRole('button', { name: '修改所选库存' }))
    const dialog = await screen.findByRole('dialog', { name: '批量手动对齐库存' })
    const qty = within(dialog).getByLabelText('上海仓 土维艺起酥油 批量库存余量')
    await user.clear(qty)
    await user.type(qty, '128')
    await user.type(within(dialog).getByLabelText('批量对齐原因'), '月末盘点对齐')
    await user.click(within(dialog).getByRole('button', { name: '保存批量对齐' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '确认批量手动对齐库存' })
    expect(within(confirmDialog).getByText('保存后会逐条写入库存快照并触发相关计算刷新。')).toBeInTheDocument()
    await user.click(within(confirmDialog).getByRole('button', { name: '确认批量对齐' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/inventories/bulk-align',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ rows: [{ id: 'INV-001', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: '128.000' }], balanceDate: todayLocalDate(), reason: '月末盘点对齐' }),
      }),
    ))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '批量手动对齐库存' })).not.toBeInTheDocument())

    await user.click(screen.getByRole('checkbox', { name: '选择库存 WH-001:SKU-002' }))
    await user.click(screen.getByRole('button', { name: '删除所选库存' }))
    await waitFor(() => expect(toastMessages).toContain('所选库存包含尚未创建的占位行，不能删除；请取消占位行后再删除真实库存记录。'))
    expect(fetchMock).not.toHaveBeenCalledWith('/api/inventories/bulk-delete', expect.anything())
    window.removeEventListener('stoka:toast', onToast)
  })

  it('bulk deletes real inventory records without deleting history snapshots', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/api/inventories/bulk-delete') && init?.method === 'POST') return jsonResponse({ deletedCount: 1 })
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    render(<InventoryPage data={data} reload={reload} />)

    await user.click(screen.getByRole('checkbox', { name: '选择库存 INV-001' }))
    await user.click(screen.getByRole('button', { name: '删除所选库存' }))
    const dialog = await screen.findByRole('dialog', { name: '确认批量删除库存记录' })
    expect(dialog).toHaveTextContent('只删除当前库存记录，不删除历史库存快照。')
    await user.click(within(dialog).getByRole('button', { name: '删除所选库存' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/inventories/bulk-delete',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ ids: ['INV-001'] }) }),
    ))
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
