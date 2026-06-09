import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
    {
      id: 'SKU-003',
      product_code: 'SKU-003',
      product_name: '金维艺起酥油',
      product_family: '起酥油',
      specification: '16kg/箱',
      box_weight_kg: '16.000',
      box_conversion_rate: '62.500',
      is_substitutable: false,
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
    {
      id: 'SKU-004',
      product_code: 'SKU-004',
      product_name: '裹粉',
      product_family: '裹粉',
      specification: '20kg/箱',
      box_weight_kg: '20.000',
      box_conversion_rate: '50.000',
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

  it('saves customer product pool from the customer center without legacy priority controls', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)

    render(<CustomerCenterPage data={customerCenterData} reload={reload} />)

    await user.click(screen.getByLabelText('紫维艺起酥油'))
    expect(screen.queryByLabelText(/替代优先级/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /保存认可产品/ }))

    await waitFor(() => expect(putJson).toHaveBeenCalledWith('/api/customers/CUST-001/accepted-products', expect.objectContaining({
      acceptedProductIds: ['SKU-001', 'SKU-002'],
      acceptedProducts: [
        { productId: 'SKU-001', substituteProductIds: [] },
        { productId: 'SKU-002', substituteProductIds: [] },
      ],
    })))
  })

  it('saves directed substitute suppliers in dragged supply priority order from the customer center', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)

    render(<CustomerCenterPage data={customerCenterData} reload={reload} />)

    await user.click(screen.getByLabelText('紫维艺起酥油'))
    await user.click(screen.getByLabelText('金维艺起酥油'))

    expect(screen.queryByLabelText(/替代优先级/)).not.toBeInTheDocument()

    expect(screen.getByRole('heading', { name: '供应优先级' })).toBeInTheDocument()

    const substituteGroup = screen.getByRole('group', { name: '土维艺起酥油 供应优先级' })
    expect(within(substituteGroup).getByText('主要产品')).toBeInTheDocument()
    expect(within(substituteGroup).getByText('第 1 顺位')).toBeInTheDocument()

    await user.click(within(substituteGroup).getByLabelText('紫维艺起酥油 作为土维艺起酥油库存不足时的替代产品'))
    await user.click(within(substituteGroup).getByLabelText('金维艺起酥油 作为土维艺起酥油库存不足时的替代产品'))

    const purple = within(substituteGroup).getByTestId('substitute-SKU-001-SKU-002')
    const gold = within(substituteGroup).getByTestId('substitute-SKU-001-SKU-003')
    fireEvent.dragStart(gold)
    fireEvent.dragOver(purple)
    fireEvent.drop(purple)

    await user.click(screen.getByRole('button', { name: /保存认可产品/ }))

    await waitFor(() => expect(putJson).toHaveBeenCalledWith('/api/customers/CUST-001/accepted-products', expect.objectContaining({
      acceptedProductIds: ['SKU-001', 'SKU-002', 'SKU-003'],
      acceptedProducts: [
        { productId: 'SKU-001', substituteProductIds: ['SKU-003', 'SKU-002'] },
        { productId: 'SKU-002', substituteProductIds: [] },
        { productId: 'SKU-003', substituteProductIds: [] },
      ],
    })))
  })
})
