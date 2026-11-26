import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { PlanningScopeSettings } from './PlanningScopeSettings'

const data: AppData = {
  ...emptyData,
  products: [
    { id: 'SKU-001', product_code: 'SKU-001', product_name: '黄维艺起酥油', product_family: '起酥油', specification: '16kg/箱', box_weight_kg: '16', box_conversion_rate: '62.5', shelf_life_days: null, min_production_qty: null, status: 'active', planning_enabled: true, planning_sort_order: 0 },
    { id: 'SKU-002', product_code: 'SKU-002', product_name: '紫维艺起酥油', product_family: '起酥油', specification: '16kg/箱', box_weight_kg: '16', box_conversion_rate: '62.5', shelf_life_days: null, min_production_qty: null, status: 'active', planning_enabled: true, planning_sort_order: 1 },
    { id: 'SKU-003', product_code: 'SKU-003', product_name: '其他起酥油', product_family: '起酥油', specification: '16kg/箱', box_weight_kg: '16', box_conversion_rate: '62.5', shelf_life_days: null, min_production_qty: null, status: 'active', planning_enabled: false, planning_sort_order: null },
  ],
  customers: [
    { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀', planning_enabled: true, planning_sort_order: 0 },
    { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '喜茶', planning_enabled: true, planning_sort_order: 1 },
    { id: 'CUST-003', customer_code: 'CUST-003', customer_name: '古茗', planning_enabled: false, planning_sort_order: null },
  ],
  bindings: [
    { id: 'BIND-1', customer_id: 'CUST-001', product_id: 'SKU-001' },
    { id: 'BIND-2', customer_id: 'CUST-001', product_id: 'SKU-002' },
    { id: 'BIND-3', customer_id: 'CUST-002', product_id: 'SKU-001' },
  ],
}

describe('PlanningScopeSettings', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('manages planning products and customers symmetrically and links to customer supply products', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const onOpenSupply = vi.fn()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    render(
      <PlanningScopeSettings
        data={data}
        reload={reload}
        canManagePlanningProducts
        canManagePlanningCustomers
        onOpenCustomerSupplyProducts={onOpenSupply}
      />,
    )

    const productList = screen.getByRole('list', { name: '参与计划产品列表' })
    expect(within(productList).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringContaining('黄维艺起酥油'),
      expect.stringContaining('紫维艺起酥油'),
      expect.stringContaining('其他起酥油'),
    ])

    await user.click(screen.getByRole('checkbox', { name: '选择 其他起酥油 参与计划' }))
    await user.click(screen.getByRole('button', { name: '将紫维艺起酥油上移' }))
    await user.click(screen.getByRole('button', { name: '保存计划产品' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/planning-products',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ productIds: ['SKU-002', 'SKU-001', 'SKU-003'] }),
      }),
    ))

    const customerList = screen.getByRole('list', { name: '参与计划客户列表' })
    expect(within(customerList).getByText('2 个供应产品')).toBeInTheDocument()
    await user.click(within(customerList).getAllByRole('button', { name: '供应产品' })[0])
    expect(onOpenSupply).toHaveBeenCalledWith('CUST-001')

    await user.click(screen.getByRole('checkbox', { name: '选择 古茗 参与计划' }))
    await user.click(screen.getByRole('button', { name: '将喜茶上移' }))
    await user.click(screen.getByRole('button', { name: '保存计划客户' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/planning-customers',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ customerIds: ['CUST-002', 'CUST-001', 'CUST-003'] }),
      }),
    ))
    expect(reload).toHaveBeenCalledTimes(2)
  })
})
