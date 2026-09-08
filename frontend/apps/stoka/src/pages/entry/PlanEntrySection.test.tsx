// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { PlanEntrySection } from './PlanEntrySection'

const data: AppData = {
  ...emptyData,
  customers: [{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '甲客户' }],
  warehouses: [{ id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '港口大仓', status: 'active' }],
  products: [{ id: 'SKU-001', product_code: 'SKU-001', product_name: '起酥油', product_family: '起酥油', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' }],
  customerPlans: [{
    id: 'PLAN-001', customerId: 'CUST-001', productId: 'SKU-001', planStartDate: '2026-09-01', planEndDate: '2026-09-30', totalQtyTon: '50.000', totalBoxQty: 5000, planningBufferPct: '100', totalBufferedQtyTon: '50.000', totalBufferExtraQtyTon: '0.000', source: 'feishu', status: 'confirmed', createdBy: null, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', splits: [{ id: 'SPLIT-001', planId: 'PLAN-001', customerId: 'CUST-001', productId: 'SKU-001', mappedWarehouseId: 'WH-001', warehouseId: 'WH-001', splitQtyTon: '50.000', splitBoxQty: 5000, remainingQtyTon: '50.000', adjustedQtyTon: '50.000', extraQtyTon: '0.000', bufferedQtyTon: '50.000', bufferedBoxQty: 5000, bufferExtraQtyTon: '0.000' }],
  }],
}

describe('PlanEntrySection', () => {
  it.each(['active', 'confirmed'])('keeps %s Feishu plans readable without legacy editing actions', async (status) => {
    const user = userEvent.setup()
    render(<PlanEntrySection data={{ ...data, customerPlans: data.customerPlans.map((plan) => ({ ...plan, status })) }} reload={async () => undefined} customerId="CUST-001" />)

    const table = screen.getByRole('table', { name: '已保存计划' })
    expect(within(table).getByText('甲客户')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '导出 CSV' })).toBeEnabled()
    expect(screen.queryAllByRole('button', { name: /^(新增计划|编辑计划|批量操作|管理分摊模板)$/ })).toHaveLength(0)

    await user.type(screen.getByRole('searchbox', { name: '搜索客户计划' }), '不存在')
    expect(within(table).queryByText('甲客户')).not.toBeInTheDocument()
  })
})
