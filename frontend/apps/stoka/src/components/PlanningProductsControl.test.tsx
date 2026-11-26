// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Product } from '../types'
import { PlanningProductsControl } from './PlanningProductsControl'

const products: Product[] = [
  { id: 'SKU-001', product_code: 'SKU-001', product_name: '黄维艺起酥油', product_family: '起酥油', specification: '16kg/箱', box_weight_kg: '16', box_conversion_rate: '62.5', shelf_life_days: null, min_production_qty: null, status: 'active', planning_enabled: true, planning_sort_order: 0 },
  { id: 'SKU-002', product_code: 'SKU-002', product_name: '紫维艺起酥油', product_family: '起酥油', specification: '16kg/箱', box_weight_kg: '16', box_conversion_rate: '62.5', shelf_life_days: null, min_production_qty: null, status: 'active', planning_enabled: true, planning_sort_order: 1 },
  { id: 'SKU-003', product_code: 'SKU-003', product_name: '其他起酥油', product_family: '起酥油', specification: '16kg/箱', box_weight_kg: '16', box_conversion_rate: '62.5', shelf_life_days: null, min_production_qty: null, status: 'active', planning_enabled: false, planning_sort_order: null },
]

describe('PlanningProductsControl', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('allows toggling participating products and drag-reordering then saving to /api/planning-products', async () => {
    const user = userEvent.setup()
    let savedBody: unknown = null
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/planning-products' && init?.method === 'PUT') {
        savedBody = JSON.parse(String(init.body ?? '{}'))
        return new Response(JSON.stringify({ configured: true, items: [], calculation: { calculationRunId: 'RUN-9' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }))

    const onSaved = vi.fn(async () => undefined)
    render(<PlanningProductsControl products={products} canEdit onSaved={onSaved} />)

    await user.click(screen.getByRole('button', { name: '参与计划产品设置，当前 2 个' }))
    expect(await screen.findByText('参与计划产品及排序')).toBeInTheDocument()

    // Drag 紫维艺 above 黄维艺
    const dragHandle = screen.getByLabelText('拖动调整 紫维艺起酥油 顺序')
    const firstItem = screen.getByLabelText('拖动调整 黄维艺起酥油 顺序').closest('li')!
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn(), getData: vi.fn() }
    fireEvent.dragStart(dragHandle, { dataTransfer })
    fireEvent.dragOver(firstItem, { dataTransfer })
    fireEvent.drop(firstItem, { dataTransfer })
    fireEvent.dragEnd(dragHandle)

    // Enable 其他起酥油
    await user.click(screen.getByRole('button', { name: /其他起酥油/ }))

    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(savedBody).toEqual({ productIds: ['SKU-002', 'SKU-001', 'SKU-003'] }))
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
})
