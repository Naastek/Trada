import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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
    } as AppData['bindings'][number],
  ],
}

const customerCenterStyles = readFileSync(resolve(__dirname, 'customerCenter.css'), 'utf8')

describe('CustomerCenterPage', () => {
  afterEach(() => {
    vi.clearAllMocks()
    window.history.replaceState(null, '', '?view=customer_workbench')
  })

  it('uses a single content column with horizontally scrollable customer tabs and local styles', () => {
    expect(customerCenterStyles).toContain('.customer-center-content')
    expect(customerCenterStyles).toContain('.customer-center-customer-tabs')
    expect(customerCenterStyles).toContain('overflow-x: auto')
    expect(customerCenterStyles).not.toContain('.customer-management-layout')
    expect(customerCenterStyles).not.toContain('.workspace-header')
    expect(customerCenterStyles).not.toContain('.panel-heading')
  })

  it('keeps customer selection in direct top tabs and edit actions in the selected customer context', () => {
    render(<CustomerCenterPage data={customerCenterData} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('group', { name: '当前客户' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '塔斯汀1 SKU' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('combobox', { name: '当前客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑客户' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除客户' })).toBeInTheDocument()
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
      acceptedProducts: [{ productId: 'SKU-001', substituteProductIds: [] }],
      customerName: '自动编码客户',
    })))
    const payload = vi.mocked(postJson).mock.calls[0][1]
    expect(payload).not.toHaveProperty('id')
    expect(payload).not.toHaveProperty('customerCode')
  })

  it('does not offer pending product specifications as a customer supply product', async () => {
    const user = userEvent.setup()
    const pending = { ...customerCenterData.products[0], id: 'PENDING', product_name: '待配置容量产品', storage_state: 'pending' as const, box_weight_kg: null, box_conversion_rate: null }
    render(<CustomerCenterPage data={{ ...customerCenterData, products: [pending] }} reload={vi.fn(async () => undefined)} />)
    await user.click(screen.getByRole('button', { name: /新增客户/ }))
    expect(within(screen.getByRole('dialog', { name: '新增客户' })).queryByText(/待配置容量产品/)).not.toBeInTheDocument()
  })

  it('switches customers from the horizontal tabs and preserves the compact product chips', async () => {
    const user = userEvent.setup()
    const data: AppData = {
      ...customerCenterData,
      customers: [
        ...customerCenterData.customers,
        { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
      ],
      bindings: [
        ...customerCenterData.bindings,
        { id: 'PCB-SKU-004-CUST-002', product_id: 'SKU-004', customer_id: 'CUST-002' },
      ],
    }

    render(<CustomerCenterPage data={data} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('button', { name: '塔斯汀1 SKU' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('土维艺起酥油')).toHaveClass('customer-product-chip')
    expect(screen.getByLabelText('紫维艺起酥油')).toHaveClass('customer-product-chip')

    await user.click(screen.getByRole('button', { name: '正新鸡排1 SKU' }))
    expect(screen.getByRole('button', { name: '正新鸡排1 SKU' })).toHaveAttribute('aria-pressed', 'true')
    expect(window.location.search).toContain('customerId=CUST-002')
  })

  it('keeps the checked product indicator visible inside a selected supply product card', () => {
    render(<CustomerCenterPage data={customerCenterData} reload={vi.fn(async () => undefined)} />)

    const selectedProduct = screen.getByLabelText('土维艺起酥油')
    expect(selectedProduct).toHaveAttribute('aria-checked', 'true')
    expect(selectedProduct.querySelector('.trada-checkbox__indicator svg')).not.toBeNull()
    expect(customerCenterStyles).toContain('.customer-product-chip.trada-checkbox--checked .trada-checkbox__indicator')
    expect(customerCenterStyles).toContain('color: var(--color-brand-contrast)')
  })

  it('saves current supply products from the customer center without legacy priority controls', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)

    render(<CustomerCenterPage data={customerCenterData} reload={reload} />)

    const supplyPanel = screen.getByRole('heading', { name: '供应产品' }).closest('section')
    expect(supplyPanel).not.toBeNull()
    await user.click(within(supplyPanel as HTMLElement).getByLabelText('紫维艺起酥油'))
    expect(screen.queryByLabelText(/替代优先级/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /保存供应产品/ }))

    await waitFor(() => expect(putJson).toHaveBeenCalledWith('/api/customers/CUST-001/accepted-products', expect.objectContaining({
      acceptedProducts: [
        { productId: 'SKU-001', substituteProductIds: [] },
        { productId: 'SKU-002', substituteProductIds: [] },
      ],
    })))
  })

  it('restores the selected customer and configuration section from the URL without replacing unrelated state', () => {
    window.history.replaceState(null, '', '?view=customer_workbench&customerId=CUST-002&customerSection=priorities&keep=yes#anchor')
    const twoCustomers: AppData = {
      ...customerCenterData,
      customers: [...customerCenterData.customers, { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' }],
    }

    render(<CustomerCenterPage data={twoCustomers} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('button', { name: '正新鸡排0 SKU' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('tab', { name: '供应优先级' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('keep=yes')
    expect(window.location.hash).toBe('#anchor')
  })

  it('keeps an unsaved customer configuration until the user confirms a customer switch', async () => {
    const user = userEvent.setup()
    const twoCustomers: AppData = {
      ...customerCenterData,
      customers: [...customerCenterData.customers, { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' }],
    }
    render(<CustomerCenterPage data={twoCustomers} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByLabelText('紫维艺起酥油'))
    await user.click(screen.getByRole('button', { name: '正新鸡排0 SKU' }))
    expect(screen.getByRole('dialog', { name: '放弃未保存的客户配置？' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '塔斯汀1 SKU' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: '放弃并切换' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '正新鸡排0 SKU' })).toHaveAttribute('aria-pressed', 'true'))
  })

  it('keeps the customer workbench readable and navigable without management permission', async () => {
    const user = userEvent.setup()
    const twoCustomers: AppData = {
      ...customerCenterData,
      customers: [...customerCenterData.customers, { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' }],
    }

    render(<CustomerCenterPage canManage={false} data={twoCustomers} reload={vi.fn(async () => undefined)} />)

    expect(screen.queryByRole('button', { name: '新增客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /保存供应产品/ })).not.toBeInTheDocument()

    const product = screen.getByLabelText('紫维艺起酥油')
    expect(product).toHaveAttribute('aria-readonly', 'true')
    await user.click(product)
    expect(product).toHaveAttribute('aria-checked', 'false')

    await user.click(screen.getByRole('tab', { name: '供应优先级' }))
    expect(screen.queryByRole('button', { name: /保存供应优先级/ })).not.toBeInTheDocument()
    const substitute = screen.getByLabelText('紫维艺起酥油 作为土维艺起酥油库存不足时的备选产品')
    expect(substitute).toHaveAttribute('aria-readonly', 'true')
    await user.click(substitute)
    expect(substitute).toHaveAttribute('aria-checked', 'false')

    await user.click(screen.getByRole('button', { name: '正新鸡排0 SKU' }))
    expect(screen.getByRole('button', { name: '正新鸡排0 SKU' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('tab', { name: '供应优先级' })).toHaveAttribute('aria-selected', 'true')
    expect(putJson).not.toHaveBeenCalled()
  })

  it('falls back from the retired template URL to supply products while keeping unrelated navigation state', async () => {
    const dataWithStaleTemplate: AppData = {
      ...customerCenterData,
      planSplitTemplates: [{
        id: 'TEMPLATE-RETIRED',
        customerId: 'CUST-001',
        templateName: '旧分摊模板',
        seasonLabel: null,
        status: 'active',
        createdBy: null,
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T00:00:00.000Z',
        lines: [],
      }],
    }
    render(<CustomerCenterPage data={dataWithStaleTemplate} reload={vi.fn(async () => undefined)} />)
    await act(async () => {
      window.history.replaceState(null, '', '?view=customer_workbench&customerId=CUST-001&customerSection=templates&keep=yes#anchor')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    expect(screen.getByRole('tab', { name: '供应产品' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: '分摊模板' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '分摊模板' })).not.toBeInTheDocument()
    expect(screen.queryByText('旧分摊模板')).not.toBeInTheDocument()
    expect(window.location.search).toContain('customerSection=supply-products')
    expect(window.location.search).toContain('keep=yes')
    expect(window.location.hash).toBe('#anchor')
  })

  it('keeps customer-center instructional copy in title tooltips instead of visible panel text', async () => {
    const user = userEvent.setup()
    render(<CustomerCenterPage data={customerCenterData} reload={vi.fn(async () => undefined)} />)

    const selectedCustomerHelp = '当前客户的配置会保存在客户维度，不会影响其他客户。'
    const supplyHelp = '勾选当前客户正在供应、可录入计划的主要产品；备选产品只要同类即可在供应优先级中选择。'
    const productHelp = '备选产品配置仅保留为参考。当前库存预测和缺口计算按各产品独立计算，不自动替代。'

    for (const text of [selectedCustomerHelp, supplyHelp]) {
      expect(screen.queryByText(text)).not.toBeInTheDocument()
    }

    for (const name of ['塔斯汀说明', '供应产品说明']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }

    const supplyHelpButton = screen.getByRole('button', { name: '供应产品说明' })
    await user.click(supplyHelpButton)
    expect(screen.getByRole('tooltip')).toHaveTextContent(supplyHelp)
    fireEvent.blur(supplyHelpButton)
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument())

    await user.click(screen.getByRole('tab', { name: '供应优先级' }))
    await user.click(within(screen.getByRole('group', { name: '土维艺起酥油 供应优先级' })).getByRole('button', { name: '供应优先级说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent(productHelp)
  })

  it('saves same-family backup products in dragged supply priority order without adding them as current supply products', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)

    render(<CustomerCenterPage data={customerCenterData} reload={reload} />)

    expect(screen.queryByLabelText(/替代优先级/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: '供应优先级' }))
    expect(screen.getByRole('heading', { name: '供应优先级' })).toBeInTheDocument()

    const substituteGroup = screen.getByRole('group', { name: '土维艺起酥油 供应优先级' })
    expect(within(substituteGroup).getByText('主要产品')).toBeInTheDocument()
    expect(within(substituteGroup).getByText('第 1 顺位')).toBeInTheDocument()

    await user.click(within(substituteGroup).getByLabelText('紫维艺起酥油 作为土维艺起酥油库存不足时的备选产品'))
    await user.click(within(substituteGroup).getByLabelText('金维艺起酥油 作为土维艺起酥油库存不足时的备选产品'))

    const purple = within(substituteGroup).getByTestId('substitute-SKU-001-SKU-002')
    const gold = within(substituteGroup).getByTestId('substitute-SKU-001-SKU-003')
    fireEvent.dragStart(gold)
    fireEvent.dragOver(purple)
    fireEvent.drop(purple)

    await user.click(screen.getByRole('button', { name: /保存供应优先级/ }))

    await waitFor(() => expect(putJson).toHaveBeenCalledWith('/api/customers/CUST-001/accepted-products', expect.objectContaining({
      acceptedProducts: [
        { productId: 'SKU-001', substituteProductIds: ['SKU-003', 'SKU-002'] },
      ],
    })))
  })
})
