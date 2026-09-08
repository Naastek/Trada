// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { emptyData, type ActualPickupRow, type AppData } from '../../types'
import { OrderEntrySection } from './OrderEntrySection'

const order: ActualPickupRow = {
  id: 'ORDER-001', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
  outboundDate: '2026-09-08', qtyTon: '12.000', boxQty: 120, status: 'posted', source: 'feishu',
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
  it('keeps Feishu orders readable and searchable without any local write action', async () => {
    const user = userEvent.setup()
    render(<OrderEntrySection data={data} reload={async () => undefined} customerId="__all_customers__" canEdit />)

    const table = screen.getByRole('table', { name: '客户订单记录表' })
    expect(within(table).getByText('甲客户')).toBeInTheDocument()
    expect(within(table).getByText('12')).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '订单覆盖' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '导出 CSV' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /新增|编辑|批量|保存/ })).not.toBeInTheDocument()

    await user.type(screen.getByRole('searchbox', { name: '搜索客户订单' }), '不存在')
    expect(within(table).queryByText('甲客户')).not.toBeInTheDocument()
  })
})
