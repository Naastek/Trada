// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type ActualPickupRow, type AppData } from '../../types'
import { OrderEntrySection } from './OrderEntrySection'

const order: ActualPickupRow = {
  id: 'ORDER-001', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
  arrivalDate: '2026-09-08', qtyTon: '12.000', boxQty: 120, status: 'posted', source: 'feishu',
  coverageKnown: true, hasCoverageRisk: true, coverageShortageQtyTon: '10.000',
  createdBy: null, createdAt: '2026-09-01T00:00:00.000Z', cancelledBy: null, cancelledAt: null, remark: null,
}

const data: AppData = {
  ...emptyData,
  customers: [{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '甲客户' }],
  warehouses: [{ id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '港口大仓', status: 'active' }],
  products: [{ id: 'SKU-001', product_code: 'SKU-001', product_name: '起酥油', product_family: '起酥油', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' }],
  actualPickups: [order],
}

describe('OrderEntrySection', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
  it('keeps Feishu orders readable and searchable without any local write action', async () => {
    const user = userEvent.setup()
    render(<OrderEntrySection data={data} reload={async () => undefined} customerId="__all_customers__" canEdit />)

    const table = screen.getByRole('table', { name: '客户订单记录表' })
    expect(within(table).getByText('甲客户')).toBeInTheDocument()
    expect(within(table).getByText('12')).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /^规格\b|^规格\s/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /^规格数量/ })).toBeInTheDocument()
    expect(within(table).getByText('10 kg/箱')).toBeInTheDocument()
    expect(within(table).getByText('1,200 箱')).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '订单覆盖' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '导出 CSV' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /新增|编辑|批量|保存/ })).not.toBeInTheDocument()

    await user.type(screen.getByRole('searchbox', { name: '搜索客户订单' }), '不存在')
    expect(within(table).queryByText('甲客户')).not.toBeInTheDocument()
  })

  it.each([
    ['桶', '20', '1.000', '20 kg/桶', '50 桶'],
    ['瓶', '0.5', '1.000', '0.5 kg/瓶', '2,000 瓶'],
    ['袋', '16', '0.020', '16 kg/袋', '1.25 袋'],
    ['箱', '10', '0', '10 kg/箱', '0 箱'],
    ['桶', null, '1.000', '旧规格说明', '待配置'],
    ['桶', '0', '1.000', '旧规格说明', '待配置'],
    ['桶', 'invalid', '1.000', '旧规格说明', '待配置'],
    ['桶', '20', '', '20 kg/桶', '待确认'],
    ['桶', '20', 'invalid', '20 kg/桶', '待确认'],
    ['桶', '20', '-1', '20 kg/桶', '待确认'],
  ])('shows package unit %s with weight %s and tonnage %s honestly', (packageUnit, weight, qtyTon, specification, quantity) => {
    render(<OrderEntrySection data={{
      ...data,
      products: [{ ...data.products[0], package_unit: packageUnit, box_weight_kg: weight, specification: '旧规格说明' }],
      actualPickups: [{ ...order, qtyTon }],
    }} reload={async () => undefined} customerId="__all_customers__" />)
    const table = screen.getByRole('table', { name: '客户订单记录表' })
    expect(within(table).getByText(specification)).toBeInTheDocument()
    expect(within(table).getByText(quantity)).toBeInTheDocument()
  })

  it('keeps unknown products unconfirmed instead of inventing box quantities', () => {
    render(<OrderEntrySection data={{ ...data, products: [] }} reload={async () => undefined} customerId="__all_customers__" />)
    const table = screen.getByRole('table', { name: '客户订单记录表' })
    expect(within(table).getAllByText('待确认')).toHaveLength(2)
    expect(within(table).queryByText(/\d+ 箱/)).not.toBeInTheDocument()
  })

  it('keeps identically named SKU options in their original order even when an arrival date is missing', async () => {
    const user = userEvent.setup()
    const products = [data.products[0], { ...data.products[0], id: 'second-sku' }]
    const orders = [order, { ...order, id: 'undated', productId: 'second-sku', arrivalDate: null }]
    render(<OrderEntrySection data={{ ...data, products, actualPickups: orders }} reload={async () => undefined} customerId={order.customerId} />)
    const table = within(screen.getByRole('table', { name: '客户订单记录表' }))
    await user.click(table.getByRole('button', { name: 'SKU筛选' }))
    const options = screen.getAllByRole('option', { name: '起酥油' })
    expect(options).toHaveLength(2)
    await user.click(options[0])
    expect(table.getByText('待填写')).toBeInTheDocument()
    expect(table.queryByText('2026/09/08')).toBeNull()
  })

  it('exports exactly the displayed posted orders after customer, keyword and multiple SKU filters', async () => {
    const user = userEvent.setup()
    const blobs: Blob[] = []
    vi.stubGlobal('URL', { createObjectURL: vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:orders' }), revokeObjectURL: vi.fn() })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const products = [...data.products, ...['豆油', '菜油'].map(name => ({
      ...data.products[0], id: name, product_name: name,
    }))]
    const orders: ActualPickupRow[] = [
      order, { ...order, id: 'later', arrivalDate: '2026-09-10', productId: '豆油' },
      { ...order, id: 'third-sku', productId: '菜油' },
      { ...order, id: 'other-customer', customerId: 'CUST-002', arrivalDate: '2026-09-12' },
      { ...order, id: 'cancelled', status: 'cancelled', arrivalDate: '2026-09-13' },
      { ...order, id: 'snapshot', arrivalDate: '2026-09-14', folioSnapshot: { customerName: '原客户', warehouseName: '原仓', productName: '历史起酥油' } },
    ]
    render(<OrderEntrySection data={{ ...data, products, actualPickups: orders }} reload={async () => undefined} customerId={order.customerId} />)
    const table = within(screen.getByRole('table', { name: '客户订单记录表' }))
    expect(table.getByText('历史起酥油')).toBeInTheDocument()
    expect(table.queryByText('2026/09/12')).not.toBeInTheDocument()
    expect(table.queryByText('2026/09/13')).not.toBeInTheDocument()

    await user.click(table.getByRole('button', { name: 'SKU筛选' }))
    await user.click(screen.getByRole('button', { name: '启用筛选 SKU多选' }))
    await user.click(screen.getByRole('checkbox', { name: '选择筛选 SKU 起酥油' }))
    await user.click(screen.getByRole('checkbox', { name: '选择筛选 SKU 豆油' }))
    const search = screen.getByRole('searchbox', { name: '搜索客户订单' })
    await user.type(search, '  甲客户 上海仓 ')
    const dates = table.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[0].textContent)
    expect(dates).toEqual(['2026/09/10', '2026/09/08'])
    const download = screen.getByRole('button', { name: '导出 CSV' })
    await user.click(download)
    const csv = await new Promise<string>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.readAsText(blobs[0])
    })
    expect(csv.trim().split('\n')).toEqual([
      '"客户","港口大仓","SKU","规格","规格数量","到货日期","订单量（吨）"',
      '"甲客户","上海仓","豆油","10 kg/箱","1,200 箱","2026/09/10","12"',
      '"甲客户","上海仓","起酥油","10 kg/箱","1,200 箱","2026/09/08","12"',
    ])
    await user.type(search, '不存在')
    expect(table.getByText('当前筛选下没有客户订单。')).toBeInTheDocument()
    expect(download).toBeDisabled()
  })
})
