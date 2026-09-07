// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type ActualPickupRow, type AppData } from '../../types'
import { requestJson } from '../../api/client'
import { OrderEntrySection } from './OrderEntrySection'

vi.mock('../../api/client', () => ({
  patchJson: vi.fn(),
  requestJson: vi.fn(async () => ({ updatedCount: 1 })),
}))

const baseOrder: ActualPickupRow = {
  id: 'ORDER-RISK', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
  outboundDate: '2026-05-05', qtyTon: '12.000', boxQty: 120, status: 'posted', source: 'feishu',
  coverageKnown: true, hasCoverageRisk: true, coverageShortageQtyTon: '10.000',
  createdBy: null, createdAt: '2026-05-01T00:00:00.000Z', cancelledBy: null, cancelledAt: null, remark: '风险订单',
}

const data: AppData = {
  ...emptyData,
  customers: [
    { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '甲客户' },
    { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '乙客户' },
  ],
  warehouses: [
    { id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '港口大仓', status: 'active' },
    { id: 'WH-002', warehouse_code: 'WH-002', warehouse_name: '天津仓', port_name: '天津', region: '华北', warehouse_type: '港口大仓', status: 'active' },
  ],
  products: [
    { id: 'SKU-001', product_code: 'SKU-001', product_name: '起酥油', product_family: '起酥油', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' },
    { id: 'SKU-002', product_code: 'SKU-002', product_name: '人造奶油', product_family: '奶油', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' },
  ],
  bindings: [
    { id: 'BIND-001', customer_id: 'CUST-001', product_id: 'SKU-001' },
    { id: 'BIND-002', customer_id: 'CUST-002', product_id: 'SKU-002' },
  ],
  actualPickups: [
    baseOrder,
    { ...baseOrder, id: 'ORDER-UNKNOWN', outboundDate: '2026-05-06', qtyTon: '8.000', boxQty: 80, coverageKnown: false, hasCoverageRisk: false, coverageShortageQtyTon: null, remark: '待确认订单' },
    { ...baseOrder, id: 'ORDER-MISSING', customerId: 'CUST-002', warehouseId: 'WH-002', productId: 'SKU-002', outboundDate: '2026-05-04', qtyTon: null as unknown as string, boxQty: null as unknown as number, coverageKnown: true, hasCoverageRisk: false, coverageShortageQtyTon: null, remark: '缺数量订单' },
  ],
}

function renderOrders() {
  return render(<OrderEntrySection data={data} reload={async () => undefined} customerId="__all_customers__" />)
}

async function filterCustomer(user: ReturnType<typeof userEvent.setup>, customerName: string) {
  await user.click(screen.getByRole('button', { name: '客户筛选' }))
  await user.click(screen.getByRole('option', { name: customerName }))
}

afterEach(() => {
  vi.mocked(requestJson).mockClear()
  window.history.replaceState(null, '', '/trada/stoka/?view=demands&focus=orders')
})

describe('OrderEntrySection table controls', () => {
  it('filters from a customer header, sorts, summarizes unknown values, and restores the URL state after remount', async () => {
    const user = userEvent.setup()
    const first = renderOrders()
    const table = screen.getByRole('table', { name: '客户订单记录表' })

    const initialFooter = table.querySelector('tfoot')
    expect(initialFooter).toHaveTextContent('待确认 1 条')
    expect(initialFooter).toHaveTextContent('已知风险组 1 个 / 缺 10')
    await filterCustomer(user, '乙客户')
    await user.click(screen.getByRole('button', { name: '订单吨数' }))
    await waitFor(() => {
      const params = new URLSearchParams(window.location.search)
      expect(params.get('orderCu')).toBe('CUST-002')
      expect(params.get('orderSort')).toBe('qty.asc')
    })
    expect(within(table).queryByText('甲客户')).not.toBeInTheDocument()
    expect(table.querySelector('tfoot')).toHaveTextContent('待确认 1 条')

    first.unmount()
    renderOrders()
    expect(screen.getByRole('table', { name: '客户订单记录表' })).toHaveTextContent('乙客户')
    await user.click(screen.getByRole('button', { name: '清除筛选和排序' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('orderCu')).toBeNull())
    expect(screen.getByRole('table', { name: '客户订单记录表' })).toHaveTextContent('甲客户')
  })

  it('sends a bulk patch only for selected rows still visible after a header filter', async () => {
    const user = userEvent.setup()
    renderOrders()
    await filterCustomer(user, '乙客户')
    await user.click(screen.getByRole('button', { name: '批量操作' }))
    await user.click(screen.getByRole('checkbox', { name: '选择订单 ORDER-MISSING' }))
    await user.click(screen.getByRole('button', { name: '修改所选订单' }))
    const dialog = await screen.findByRole('dialog', { name: '修改所选订单' })
    await user.type(within(dialog).getByLabelText('批量修改订单吨数'), '9')
    await user.click(within(dialog).getByRole('button', { name: '修改所选订单' }))

    await waitFor(() => expect(requestJson).toHaveBeenCalledWith(
      '/api/customer-orders/bulk-update',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ ids: ['ORDER-MISSING'], patch: { qtyTon: '9.000' } }) }),
    ))
  })

  it('does not let a header filter remove the currently edited order', async () => {
    const user = userEvent.setup()
    renderOrders()
    await user.click(screen.getAllByRole('button', { name: '编辑订单' })[0])
    expect(screen.getByLabelText('编辑出货日期')).toBeInTheDocument()
    await filterCustomer(user, '乙客户')

    expect(screen.getByLabelText('编辑出货日期')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '客户订单记录表' })).toHaveTextContent('甲客户')
  })

  it('restores browser navigation state while keeping unrelated plan query and hash state', async () => {
    renderOrders()
    act(() => {
      window.history.replaceState(null, '', '/trada/stoka/?view=demands&focus=orders&planMonth=2026-05&orderCu=CUST-002&orderSort=qty.desc#orders')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    const table = screen.getByRole('table', { name: '客户订单记录表' })
    await waitFor(() => expect(within(table).queryByText('甲客户')).not.toBeInTheDocument())
    expect(within(table).getByText('乙客户')).toBeInTheDocument()
    expect(within(table).getByRole('button', { name: '订单吨数↓' })).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: '清除筛选和排序' }))
    const url = new URL(window.location.href)
    expect(url.searchParams.get('orderCu')).toBeNull()
    expect(url.searchParams.get('orderSort')).toBeNull()
    expect(url.searchParams.get('planMonth')).toBe('2026-05')
    expect(url.searchParams.get('focus')).toBe('orders')
    expect(url.hash).toBe('#orders')
  })
})
