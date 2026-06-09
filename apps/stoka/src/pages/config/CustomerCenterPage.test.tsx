import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { postJson, putJson } from '../../api/client'
import { emptyData, type AppData } from '../../types'
import { CustomerCenterPage } from './CustomerCenterPage'

vi.mock('../../api/client', () => ({
  deleteJson: vi.fn(),
  patchJson: vi.fn(),
  postJson: vi.fn(async () => ({ row: {} })),
  putJson: vi.fn(),
}))

const customerCenterData: AppData = {
  ...emptyData,
  products: [
    {
      id: 'SKU-001',
      product_code: 'SKU-001',
      product_name: '土维艺起酥油',
      product_family: '起酥油',
      specification: '16kg/箱',
      box_weight_kg: '16.000',
      box_conversion_rate: '62.500',
      is_substitutable: true,
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
    {
      id: 'SKU-002',
      product_code: 'SKU-002',
      product_name: '紫维艺起酥油',
      product_family: '起酥油',
      specification: '16kg/箱',
      box_weight_kg: '16.000',
      box_conversion_rate: '62.500',
      is_substitutable: false,
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
  ],
  customers: [
    {
      id: 'CUST-001',
      customer_code: 'CUST-001',
      customer_name: '塔斯汀',
    },
  ],
  bindings: [
    {
      id: 'PCB-SKU-001-CUST-001',
      product_id: 'SKU-001',
      customer_id: 'CUST-001',
      is_substitutable: false,
      substitution_priority: 1,
    } as AppData['bindings'][number],
  ],
}

describe('CustomerCenterPage', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('uses the backend generated customer code when adding a guided customer', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)

    render(<CustomerCenterPage data={customerCenterData} reload={reload} />)

    await user.click(screen.getByRole('button', { name: /新增客户/ }))

    const dialog = screen.getByRole('dialog', { name: '新增客户' })
    expect(within(dialog).queryByLabelText('客户编码')).not.toBeInTheDocument()

    await user.type(within(dialog).getByLabelText('客户名称'), '自动编码客户')
    await user.click(within(dialog).getByRole('button', { name: '新增客户' }))

    await waitFor(() => expect(postJson).toHaveBeenCalledWith('/api/customers/guided', expect.objectContaining({
      acceptedProductIds: ['SKU-001'],
      customerName: '自动编码客户',
    })))
    const payload = vi.mocked(postJson).mock.calls[0][1]
    expect(payload).not.toHaveProperty('id')
    expect(payload).not.toHaveProperty('customerCode')
  })

  it('saves customer-scoped substitutable products and priority from the customer center', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)

    render(<CustomerCenterPage data={customerCenterData} reload={reload} />)

    await user.click(screen.getByLabelText('紫维艺起酥油'))
    await user.click(screen.getByLabelText('紫维艺起酥油 可替代'))
    await user.clear(screen.getByLabelText('紫维艺起酥油 替代优先级'))
    await user.type(screen.getByLabelText('紫维艺起酥油 替代优先级'), '1')
    await user.click(screen.getByRole('button', { name: /保存认可产品/ }))

    await waitFor(() => expect(putJson).toHaveBeenCalledWith('/api/customers/CUST-001/accepted-products', expect.objectContaining({
      acceptedProductIds: ['SKU-001', 'SKU-002'],
      acceptedProducts: [
        { productId: 'SKU-001', isSubstitutable: false, substitutionPriority: 1 },
        { productId: 'SKU-002', isSubstitutable: true, substitutionPriority: 1 },
      ],
    })))
  })
})
