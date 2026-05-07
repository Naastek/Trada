// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { InventoryPage } from './InventoryPage'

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
  it('keeps the inventory page focused on on-hand, allocated, and unallocated quantities', async () => {
    const user = userEvent.setup()

    render(<InventoryPage data={data} reload={async () => undefined} />)

    const table = screen.getByRole('table')
    expect(within(table).getByRole('columnheader', { name: '库存余量' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '已分配' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '未分配' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '冻结' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '安全库存' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '日消耗' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '见底天数' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '矩阵' })).not.toBeInTheDocument()
    expect(screen.getByRole('row', { name: /上海仓.*土维艺起酥油.*100.*20.*80/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '100' }))

    const dialog = await screen.findByRole('dialog', { name: '编辑库存记录' })
    expect(within(dialog).getByLabelText('库存余量（吨）')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('已分配（吨）')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('冻结（吨）')).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('安全库存（吨）')).not.toBeInTheDocument()
    expect(within(dialog).getByText(/未分配：/)).toHaveTextContent('未分配：80 吨')
  })

  it('exposes inventory xlsx template actions from the current inventory page', async () => {
    const user = userEvent.setup()

    render(<InventoryPage data={data} reload={async () => undefined} />)

    const downloadLink = screen.getByRole('link', { name: '下载库存模板' })
    expect(downloadLink).toHaveAttribute('href', '/api/inventories/template')
    expect(downloadLink).toHaveAttribute('download', 'stoka-inventory-template.xlsx')

    await user.click(screen.getByRole('button', { name: '上传库存模板' }))

    const dialog = await screen.findByRole('dialog', { name: '上传库存模板' })
    expect(within(dialog).getByLabelText('库存模板文件')).toHaveAttribute('accept', '.xlsx')
    expect(within(dialog).getByRole('button', { name: '预检库存模板' })).toBeDisabled()
  })
})
