import { render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData } from '../../types'
import { InventoryTimelinePage } from './InventoryTimelinePage'

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

const data = {
  ...emptyData,
  products: [{
    id: 'SKU-001',
    product_code: 'SKU-001',
    product_name: '起酥油',
    product_family: '起酥油',
    specification: '16kg',
    box_weight_kg: '16.000',
    box_conversion_rate: '62.500',
    shelf_life_days: null,
    min_production_qty: null,
    status: 'active',
  }],
  customers: [{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' }],
  dcs: [{
    id: 'DC-001',
    customer_id: 'CUST-001',
    dc_code: 'DC-001',
    dc_name: '华南 DC',
    region: '华南',
    safety_stock_ratio: '0',
    demand_split_ratio: '100',
    status: 'active',
  }],
  warehouses: [{
    id: 'WH-001',
    warehouse_code: 'WH-001',
    warehouse_name: '南沙仓',
    port_name: '南沙',
    region: '华南',
    warehouse_type: '星双耀港口大仓',
    status: 'active',
  }],
  bindings: [{ id: 'BIND-001', product_id: 'SKU-001', customer_id: 'CUST-001' }],
}

describe('InventoryTimelinePage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reloads trend when the same customer SKU context changes period', async () => {
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      requests.push(String(input))
      return jsonResponse({
        productId: 'SKU-001',
        customerId: 'CUST-001',
        dcId: null,
        warehouseId: null,
        from: '2026-05-04',
        to: '2026-05-10',
        openingInventoryQtyTon: '0.000',
        openingInventoryWarning: null,
        points: [],
      })
    })

    const { rerender } = render(
      <InventoryTimelinePage
        data={data}
        initialContext={{ customerId: 'CUST-001', productId: 'SKU-001', from: '2026-05-04', to: '2026-05-10' }}
      />,
    )

    await waitFor(() => {
      expect(requests.some((url) => url.includes('from=2026-05-04') && url.includes('to=2026-05-10'))).toBe(true)
    })

    rerender(
      <InventoryTimelinePage
        data={data}
        initialContext={{ customerId: 'CUST-001', productId: 'SKU-001', from: '2026-05-11', to: '2026-05-17' }}
      />,
    )

    await waitFor(() => {
      expect(requests.some((url) => url.includes('from=2026-05-11') && url.includes('to=2026-05-17'))).toBe(true)
    })
  })
})
