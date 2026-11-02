import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { postJson, putJson, requestJson } from '../../api/client'
import { emptyData, type AppData } from '../../types'
import { CustomerCenterPage } from './CustomerCenterPage'

vi.mock('../../api/client', () => ({
  putJson: vi.fn(),
  postJson: vi.fn(),
  requestErrorStatus: vi.fn(() => null),
  requestJson: vi.fn(async () => ({ records: [], mappings: [] })),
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

  it('keeps customer selection in direct top tabs and retires shared customer mutations', () => {
    render(<CustomerCenterPage data={customerCenterData} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('group', { name: '当前往来集团' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '塔斯汀1 SKU' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('combobox', { name: '当前往来集团' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑客户|删除客户|新增客户/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选用共同客户' })).not.toBeInTheDocument()
  })

  it('selects a Folio customer in the existing customer tab control and binds it once', async () => {
    vi.mocked(requestJson).mockImplementation(async (url) => {
      if (url.includes('sourceTable=customers')) return {
        records: [{ id: 'folio-customer', kind: 'groups', availability: 'available', fields: { 集团名称: '共同客户', 往来角色: ['客户'] } }],
        mappings: [],
      }
      return { records: [], mappings: [] }
    })
    vi.mocked(postJson).mockResolvedValue({ sourceId: 'CUST-002' })
    const user = userEvent.setup()
    render(<CustomerCenterPage data={customerCenterData} reload={vi.fn(async () => undefined)} />)

    const folioCustomer = await screen.findByRole('button', { name: '选用 Folio 往来集团 共同客户' })
    expect(within(screen.getByRole('group', { name: '当前往来集团' })).getByRole('button', { name: '选用 Folio 往来集团 共同客户' })).toBe(folioCustomer)
    await user.click(folioCustomer)

    await waitFor(() => expect(postJson).toHaveBeenCalledWith('/api/folio-bindings', {
      sourceTable: 'customers', folioRecordId: 'folio-customer',
    }))
    expect(screen.queryByRole('dialog', { name: '选用 Folio 往来集团' })).not.toBeInTheDocument()
  })

  it('keeps the Folio customer selector available when product catalog access is denied', async () => {
    vi.mocked(requestJson).mockImplementation(async (url) => {
      if (url.includes('sourceTable=customers')) return {
        records: [{ id: 'folio-customer', kind: 'groups', availability: 'available', fields: { 集团名称: '共同客户', 往来角色: ['客户'] } }],
        mappings: [],
      }
      throw Object.assign(new Error('没有资料配置权限'), { status: 403 })
    })

    render(<CustomerCenterPage data={customerCenterData} reload={vi.fn(async () => undefined)} />)

    expect(await screen.findByRole('button', { name: '选用 Folio 往来集团 共同客户' })).toBeInTheDocument()
    expect(screen.queryByText('Folio 共同产品')).not.toBeInTheDocument()
  })

  it('adds a directly selected Folio SKU from the supply product control without granting it until save', async () => {
    vi.mocked(requestJson).mockImplementation(async (url) => {
      if (url.includes('sourceTable=products')) return {
        records: [
          { id: 'folio-product', kind: 'products', availability: 'available', fields: { 产品名称: '共同产品' } },
          { id: 'folio-sku', kind: 'skus', availability: 'available', fields: { 所属产品: ['folio-product'], 规格名称: '16kg/箱' } },
        ],
        mappings: [],
      }
      return { records: [], mappings: [] }
    })
    vi.mocked(postJson).mockResolvedValue({ sourceId: 'SKU-004' })
    const user = userEvent.setup()
    render(<CustomerCenterPage data={customerCenterData} reload={vi.fn(async () => undefined)} />)

    const folioSku = await screen.findByLabelText('Folio：共同产品 / 16kg/箱')
    expect(folioSku).toHaveClass('customer-product-chip')
    await user.click(folioSku)

    await waitFor(() => expect(postJson).toHaveBeenCalledWith('/api/folio-bindings', {
      sourceTable: 'products', folioRecordId: 'folio-product', folioSkuRecordId: 'folio-sku',
    }))
    expect(screen.getByLabelText('裹粉')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('button', { name: '保存供应产品' })).toBeEnabled()
    expect(putJson).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '选用 Folio 产品规格' })).not.toBeInTheDocument()
  })

  it('keeps the originating customer selected while a Folio SKU binding is pending', async () => {
    let resolveBinding: ((value: { sourceId: string }) => void) | undefined
    vi.mocked(requestJson).mockImplementation(async (url) => {
      if (url.includes('sourceTable=products')) return {
        records: [
          { id: 'folio-product', kind: 'products', availability: 'available', fields: { 产品名称: '共同产品' } },
          { id: 'folio-sku', kind: 'skus', availability: 'available', fields: { 所属产品: ['folio-product'], 规格名称: '16kg/箱' } },
        ],
        mappings: [],
      }
      return { records: [], mappings: [] }
    })
    vi.mocked(postJson).mockImplementation(() => new Promise((resolve) => { resolveBinding = resolve }))
    const user = userEvent.setup()
    const twoCustomers: AppData = {
      ...customerCenterData,
      customers: [...customerCenterData.customers, { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' }],
    }
    render(<CustomerCenterPage data={twoCustomers} reload={vi.fn(async () => undefined)} />)

    await user.click(await screen.findByLabelText('Folio：共同产品 / 16kg/箱'))
    await waitFor(() => expect(postJson).toHaveBeenCalledTimes(1))

    const otherCustomer = screen.getByRole('button', { name: '正新鸡排0 SKU' })
    expect(otherCustomer).toBeDisabled()
    await user.click(otherCustomer)
    expect(screen.getByRole('button', { name: '塔斯汀1 SKU' })).toHaveAttribute('aria-pressed', 'true')

    await act(async () => {
      window.history.replaceState(null, '', '?view=customer_workbench&customerId=CUST-002&customerSection=priorities&keep=yes#anchor')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(window.location.search).toContain('customerId=CUST-001')
    expect(window.location.search).toContain('customerSection=supply-products')
    expect(window.location.search).toContain('keep=yes')
    expect(window.location.hash).toBe('#anchor')

    await act(async () => { resolveBinding?.({ sourceId: 'SKU-004' }) })
    await waitFor(() => expect(screen.getByLabelText('裹粉')).toHaveAttribute('aria-checked', 'true'))
    expect(screen.getByRole('button', { name: '塔斯汀1 SKU' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '正新鸡排0 SKU' })).toHaveAttribute('aria-pressed', 'false')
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
    render(<CustomerCenterPage data={customerCenterData} reload={vi.fn(async () => undefined)} />)
    await act(async () => {
      window.history.replaceState(null, '', '?view=customer_workbench&customerId=CUST-001&customerSection=templates&keep=yes#anchor')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    expect(screen.getByRole('tab', { name: '供应产品' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: '分摊模板' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '分摊模板' })).not.toBeInTheDocument()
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
