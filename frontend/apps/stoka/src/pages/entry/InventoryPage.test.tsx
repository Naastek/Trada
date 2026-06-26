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
    expect(screen.getByRole('row', { name: /上海仓.*土维艺起酥油.*100.*20.*80/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '100' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: /库存记录/ })).not.toBeInTheDocument()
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

  it('edits an existing inventory balance from the all warehouse product table', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/inventories/INV-001') && init?.method === 'PATCH') {
        return jsonResponse({ row: { id: 'INV-001', onHandQtyTon: '128.000' } })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)

    render(<InventoryPage data={data} reload={reload} />)

    const row = screen.getByRole('row', { name: /上海仓.*土维艺起酥油.*100.*20.*80/ })
    await user.click(within(row).getByRole('button', { name: '编辑库存余量' }))

    const dialog = await screen.findByRole('dialog', { name: '编辑库存余量' })
    expect(within(dialog).getByLabelText('仓库')).toHaveValue('上海仓')
    expect(within(dialog).getByLabelText('产品')).toHaveValue('土维艺起酥油')
    const balanceInput = within(dialog).getByLabelText('库存余量')
    expect(balanceInput).toHaveValue(100)

    await user.clear(balanceInput)
    await user.type(balanceInput, '128')
    await user.click(within(dialog).getByRole('button', { name: '保存库存余量' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/inventories/INV-001'),
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ onHandQtyTon: '128', balanceDate: todayLocalDate() }),
        }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('creates a missing warehouse product inventory record from a placeholder row', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/inventories') && init?.method === 'POST') {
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
    await user.click(within(placeholderRow).getByRole('button', { name: '编辑库存余量' }))
    const dialog = await screen.findByRole('dialog', { name: '编辑库存余量' })
    await user.clear(within(dialog).getByLabelText('库存余量'))
    await user.type(within(dialog).getByLabelText('库存余量'), '36')
    await user.click(within(dialog).getByRole('button', { name: '保存库存余量' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/inventories'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            warehouseId: 'WH-001',
            productId: 'SKU-002',
            onHandQtyTon: '36',
            balanceDate: todayLocalDate(),
            allocatedQtyTon: '0',
            frozenQtyTon: '0',
            safetyStockQtyTon: '0',
            updateSource: 'manual',
            status: 'normal',
          }),
        }),
      )
    })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('separates the inventory template download from filled data upload', async () => {
    const user = userEvent.setup()

    render(<InventoryPage data={data} reload={async () => undefined} />)

    expect(screen.queryByRole('button', { name: '新增库存记录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '下载库存模板' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下载库存模板' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '上传库存数据' }))

    const dialog = await screen.findByRole('dialog', { name: '上传库存数据' })
    expect(within(dialog).getByLabelText('已填写库存数据文件')).toHaveAttribute('accept', '.xlsx')
    expect(within(dialog).getByRole('button', { name: '预检库存数据' })).toBeDisabled()
  })

  it('hides all write controls in read-only mode', () => {
    render(<InventoryPage data={data} reload={async () => undefined} canEdit={false} />)

    expect(screen.getByRole('row', { name: /上海仓.*土维艺起酥油.*100.*20.*80/ })).toBeInTheDocument()
    expect(screen.getByText('当前账号仅可查看库存，不能修改')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下载库存模板' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传库存数据' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑库存余量' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '清除筛选' })).toBeInTheDocument()
  })
})
