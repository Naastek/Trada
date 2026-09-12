import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { ProductPage, WarehousePage } from './MasterDataPage'
import { postJson, rows, patchJson } from '../../api/client'

vi.mock('../../api/client', () => ({
  deleteJson: vi.fn(),
  patchJson: vi.fn(),
  postJson: vi.fn(),
  rows: vi.fn(),
}))

const masterData: AppData = {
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
  ],
}

const masterDataSource = readFileSync(resolve(__dirname, 'MasterDataPage.tsx'), 'utf8')
const multipleProducts: AppData = { ...masterData, products: [masterData.products[0], {
  ...masterData.products[0], id: 'SKU-002', product_code: 'SKU-002', product_name: '桶装棕榈油', product_family: '棕榈油',
}] }

describe('MasterDataPage', () => {
  afterEach(() => vi.unstubAllGlobals())
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })))
    vi.mocked(rows).mockResolvedValue([])
    window.history.replaceState(null, '', '/trada/stoka/?view=products')
  })
  it('locks only shared fields for a mapped SKU and leaves the local series editable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ record: { id: 'folio-sku-1' }, managedFields: ['productName'] }) })))
    const user = userEvent.setup()
    render(<ProductPage data={masterData} reload={vi.fn(async () => undefined)} />)
    await user.click(screen.getByRole('button', { name: '编辑' }))
    expect(await screen.findByRole('link', { name: '管理产品' })).toBeInTheDocument()
    expect(screen.getByLabelText('产品名称')).toHaveAttribute('readonly')
    expect(screen.getByRole('textbox', { name: '产品系列' })).not.toHaveAttribute('readonly')
    expect(screen.getByLabelText('每包装数值')).not.toBeDisabled()
  })
  it('creates a warehouse with an editable name, code and custom type', async () => {
    const user = userEvent.setup()
    render(<WarehousePage data={masterData} reload={vi.fn(async () => undefined)} />)
    await user.click(screen.getByRole('button', { name: '新增仓库' }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.queryByLabelText('港口')).not.toBeInTheDocument()
    await user.type(dialog.getByLabelText('仓库编号'), 'WH-SH')
    await user.type(dialog.getByLabelText('仓库名称'), '上海仓')
    await user.click(dialog.getByRole('combobox', { name: '选择类型' }))
    await user.click(screen.getByRole('button', { name: '新增仓库类型' }))
    await user.type(dialog.getByLabelText('新类型名称'), '自营仓')
    await user.click(dialog.getByRole('button', { name: '新增仓库' }))
    expect(postJson).toHaveBeenCalledWith('/api/warehouses', expect.objectContaining({ warehouseCode: 'WH-SH', warehouseName: '上海仓', warehouseType: '自营仓', portName: '' }))
  })

  it('reuses saved types and keeps the warehouse identity and port metadata when editing', async () => {
    const user = userEvent.setup()
    const warehouse = { id: 'WH-ID', warehouse_code: '01-SH', warehouse_name: '上海仓', warehouse_type: '自营仓', port_name: '上海港', region: '华东', status: 'active' }
    render(<WarehousePage data={{ ...masterData, warehouses: [warehouse] }} reload={vi.fn(async () => undefined)} />)
    expect(screen.getByText('01-SH')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '编辑' }))
    await user.clear(screen.getByLabelText('编辑仓库名称'))
    await user.type(screen.getByLabelText('编辑仓库名称'), '上海二仓')
    await user.click(screen.getByRole('combobox', { name: '选择类型' }))
    await user.click(screen.getByRole('option', { name: '普通仓库' }))
    await user.click(screen.getByRole('button', { name: '保存' }))
    expect(patchJson).toHaveBeenCalledWith('/api/warehouses/WH-ID', expect.objectContaining({ id: 'WH-ID', warehouseCode: '01-SH', warehouseName: '上海二仓', warehouseType: '普通仓库', portName: '上海港', region: '华东' }))
    await user.click(screen.getByRole('button', { name: '新增仓库' }))
    await user.click(screen.getByRole('combobox', { name: '选择类型' }))
    expect(screen.getByRole('option', { name: '自营仓' })).toBeInTheDocument()
  })

  it('shows warehouse save failures and hides mutation controls from readers', async () => {
    const user = userEvent.setup()
    vi.mocked(postJson).mockRejectedValueOnce(new Error('类型保存失败'))
    const view = render(<WarehousePage data={masterData} reload={vi.fn(async () => undefined)} />)
    await user.click(screen.getByRole('button', { name: '新增仓库' }))
    const dialog = within(screen.getByRole('dialog'))
    await user.type(dialog.getByLabelText('仓库名称'), '重庆仓')
    await user.click(dialog.getByRole('button', { name: '新增仓库' }))
    expect(await dialog.findByText('类型保存失败')).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: '取消' }))
    view.rerender(<WarehousePage data={masterData} reload={vi.fn(async () => undefined)} canManage={false} />)
    expect(screen.queryByRole('button', { name: '新增仓库' })).not.toBeInTheDocument()
  })

  it('keeps master data lists as fixed data panels instead of collapsible sections', () => {
    expect(masterDataSource).not.toContain('CollapsiblePanel')
  })

  it('does not expose substitutable controls on the product screen', async () => {
    const user = userEvent.setup()
    render(<ProductPage data={masterData} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('button', { name: /新增产品/ }))

    expect(screen.queryByText('同类替代')).not.toBeInTheDocument()
    expect(screen.queryByText('可替代')).not.toBeInTheDocument()
  })

  it('creates a SKU with its selected packaging unit and per-package weight', async () => {
    const user = userEvent.setup()
    vi.mocked(postJson).mockResolvedValueOnce({})
    render(<ProductPage data={masterData} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('button', { name: /新增产品/ }))
    await user.type(screen.getByLabelText('产品名称'), '桶装起酥油')
    await user.click(screen.getByRole('combobox', { name: '选择包装单位' }))
    await user.click(await screen.findByRole('option', { name: '桶' }))
    await user.type(screen.getByLabelText('每包装数值'), '20')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: '新增产品' }).at(-1)!)

    expect(postJson).toHaveBeenCalledWith('/api/products', expect.objectContaining({
      productName: '桶装起酥油',
      packageUnit: '桶',
      packageQuantity: '20.000',
      measureUnit: 'kg',
    }))
  })

  it('uses the shared plus action to save and select a reusable unit without another dialog', async () => {
    const user = userEvent.setup()
    vi.mocked(postJson).mockResolvedValueOnce({ row: { kind: 'package', name: '包' } }).mockResolvedValueOnce({})
    render(<ProductPage data={masterData} reload={vi.fn(async () => undefined)} />)
    await user.click(screen.getByRole('button', { name: /新增产品/ }))
    await user.type(screen.getByLabelText('产品名称'), '小包装')
    await user.type(screen.getByLabelText('每包装数值'), '500')
    await user.click(screen.getByRole('combobox', { name: '选择计量单位' }))
    await user.click(screen.getByRole('option', { name: 'g' }))
    await user.click(screen.getByRole('combobox', { name: '选择包装单位' }))
    await user.click(screen.getByRole('button', { name: '新增包装单位' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByLabelText('新增包装单位名称')).toHaveFocus()
    await user.type(screen.getByLabelText('新增包装单位名称'), '包{Enter}')
    expect(postJson).toHaveBeenCalledWith('/api/product-units', { kind: 'package', name: '包' })
    expect(screen.getByRole('combobox', { name: '选择包装单位' })).toHaveTextContent('包')
    expect(screen.getByText('500 g/包')).toBeInTheDocument()
    expect(screen.getByLabelText('规格说明').tagName).toBe('OUTPUT')
    await user.click(screen.getAllByRole('button', { name: '新增产品' }).at(-1)!)
    expect(postJson).toHaveBeenLastCalledWith('/api/products', expect.objectContaining({ packageQuantity: '500.000', measureUnit: 'g', packageUnit: '包' }))
  })

  it('retains failed unit input and selection instead of showing false success', async () => {
    const user = userEvent.setup()
    vi.mocked(postJson).mockRejectedValueOnce(new Error('没有修改权限'))
    render(<ProductPage data={masterData} reload={vi.fn(async () => undefined)} />)
    await user.click(screen.getByRole('button', { name: /新增产品/ }))
    await user.click(screen.getByRole('combobox', { name: '选择计量单位' }))
    await user.click(screen.getByRole('button', { name: '新增计量单位' }))
    await user.type(screen.getByLabelText('新增计量单位名称'), 'L')
    await user.click(screen.getByRole('button', { name: '新增并选中' }))
    expect(screen.getByRole('alert')).toHaveTextContent('没有修改权限')
    expect(screen.getByLabelText('新增计量单位名称')).toHaveValue('L')
    expect(screen.getByRole('combobox', { name: '选择计量单位' })).toHaveTextContent('kg')
  })

  it('loads durable custom options and preserves unknown measurement without inventing kg', async () => {
    const user = userEvent.setup()
    vi.mocked(rows).mockResolvedValue([{ kind: 'measure', name: 'L' }])
    render(<ProductPage data={masterData} reload={vi.fn(async () => undefined)} />)
    await user.click(screen.getByRole('button', { name: /新增产品/ }))
    await user.type(screen.getByLabelText('每包装数值'), '20')
    await user.click(screen.getByRole('combobox', { name: '选择计量单位' }))
    await user.click(await screen.findByRole('option', { name: 'L' }))
    expect(screen.getByText('20 L/箱')).toBeInTheDocument()
    expect(screen.getByText(/重量换算待配置/)).toBeInTheDocument()
  })

  it('does not resubmit a created product when list refresh fails', async () => {
    const user = userEvent.setup()
    vi.mocked(postJson).mockResolvedValue({})
    const reload = vi.fn().mockRejectedValue(new Error('刷新失败'))
    render(<ProductPage data={masterData} reload={reload} />)
    await user.click(screen.getByRole('button', { name: /新增产品/ }))
    await user.type(screen.getByLabelText('产品名称'), '刷新失败验收')
    await user.type(screen.getByLabelText('每包装数值'), '16')
    await user.click(screen.getAllByRole('button', { name: '新增产品' }).at(-1)!)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('产品已保存，但列表刷新失败')
    await user.click(screen.getByRole('button', { name: '重新加载列表' }))
    expect(postJson).toHaveBeenCalledTimes(1)
  })

  it('identifies pending product records and promotes through the same edit endpoint', async () => {
    const user = userEvent.setup()
    const pendingData: AppData = { ...masterData, products: [{ ...masterData.products[0],
      id: 'PENDING-001', storage_state: 'pending', package_quantity: '2.000', measure_unit: 'L',
      package_unit: '瓶', specification: '2 L/瓶', specification_notes: '', box_weight_kg: null, box_conversion_rate: null,
    }] }
    render(<ProductPage data={pendingData} reload={vi.fn(async () => undefined)} />)
    expect(screen.getByText('待配置产品资料')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '编辑' }))
    expect(screen.getByLabelText('每包装数值')).toHaveValue('2')
    await user.click(screen.getByRole('combobox', { name: '选择计量单位' }))
    await user.click(screen.getByRole('option', { name: 'kg' }))
    await user.click(screen.getByRole('button', { name: '保存产品' }))
    expect(patchJson).toHaveBeenCalledWith('/api/products/PENDING-001', expect.objectContaining({ packageQuantity: '2.000', measureUnit: 'kg', packageUnit: '瓶' }))
  })

  it('edits in the current product panel, generates the specification and retains legacy notes', async () => {
    const user = userEvent.setup()
    vi.mocked(patchJson).mockResolvedValueOnce({})
    render(<ProductPage data={masterData} reload={vi.fn(async () => undefined)} />)
    await user.click(screen.getByRole('button', { name: '编辑' }))
    expect(screen.getByLabelText('备注')).toHaveValue('16kg/箱')
    await user.clear(screen.getByLabelText('每包装数值'))
    await user.type(screen.getByLabelText('每包装数值'), '0.016')
    await user.click(screen.getByRole('combobox', { name: '选择计量单位' }))
    await user.click(screen.getByRole('option', { name: '吨' }))
    expect(screen.getByText('0.016 吨/箱')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '保存产品' }))
    expect(patchJson).toHaveBeenCalledWith('/api/products/SKU-001', expect.objectContaining({ packageQuantity: '0.016', measureUnit: '吨', specificationNotes: '16kg/箱' }))
  })

  it('uses product-family tabs and restores the selected product workspace from URL state', async () => {
    const user = userEvent.setup()
    const products: AppData = {
      ...masterData,
      products: [masterData.products[0], {
        ...masterData.products[0],
        id: 'SKU-002',
        product_code: 'SKU-002',
        product_name: '桶装棕榈油',
        product_family: '棕榈油',
        specification: '20 kg/桶',
        package_quantity: '20.000',
        package_unit: '桶',
      }],
    }
    window.history.replaceState(null, '', '/trada/stoka/?view=products&productId=SKU-002&productFamily=棕榈油#product')
    render(<ProductPage data={products} reload={vi.fn(async () => undefined)} />)

    const tabs = screen.getByRole('tablist', { name: '产品系列' })
    expect(within(tabs).getByRole('tab', { name: '棕榈油' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('list', { name: '产品列表' })).toHaveTextContent('桶装棕榈油20 kg/桶')
    expect(screen.getByText('包装与换算')).toBeInTheDocument()
    expect(screen.getByLabelText('桶装棕榈油 摘要')).toHaveTextContent('20 kg/桶')
    expect(window.location.hash).toBe('#product')

    await user.click(within(tabs).getByRole('tab', { name: '起酥油' }))
    expect(new URLSearchParams(window.location.search).get('productId')).toBe('SKU-001')
    expect(new URLSearchParams(window.location.search).get('productFamily')).toBe('起酥油')
    expect(screen.getByRole('list', { name: '产品列表' })).toHaveTextContent('土维艺起酥油')
    expect(within(screen.getByRole('list', { name: '产品列表' })).getByRole('button', { name: /土维艺起酥油/ })).toHaveAttribute('aria-current', 'true')
    expect(screen.getByRole('list', { name: '产品列表' })).not.toHaveTextContent('桶装棕榈油')
  })

  it('keeps product and warehouse management on separate pages', () => {
    const { rerender } = render(<ProductPage data={masterData} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('heading', { name: '产品管理' })).toBeInTheDocument()
    expect(screen.getByRole('tablist', { name: '产品系列' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '仓库列表' })).not.toBeInTheDocument()

    rerender(<WarehousePage data={masterData} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('heading', { name: '仓库管理' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '仓库列表' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '产品规格列表' })).not.toBeInTheDocument()
  })

  it('closes an unchanged editor before selecting another SKU, so saving edits the selected SKU', async () => {
    const user = userEvent.setup()
    render(<ProductPage data={multipleProducts} reload={vi.fn(async () => undefined)} />)
    await user.click(screen.getByRole('button', { name: '编辑' }))
    await user.click(screen.getByRole('button', { name: /桶装棕榈油.*供应中/ }))
    expect(screen.queryByLabelText('产品名称')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '编辑' }))
    expect(screen.getByLabelText('产品名称')).toHaveValue('桶装棕榈油')
    await user.click(screen.getByRole('button', { name: '保存产品' }))
    expect(patchJson).toHaveBeenCalledWith('/api/products/SKU-002', expect.anything())
  })

  it('protects a draft when starting a new product or navigating browser history', async () => {
    const user = userEvent.setup()
    render(<ProductPage data={multipleProducts} reload={vi.fn(async () => undefined)} />)
    await user.click(screen.getByRole('button', { name: '编辑' }))
    await user.type(screen.getByLabelText('产品名称'), ' 草稿')
    await user.click(screen.getByRole('button', { name: '新增产品' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
    expect(screen.getByLabelText('产品名称')).toHaveValue('土维艺起酥油 草稿')
    await act(async () => {
      window.history.replaceState(null, '', '?view=products&productId=SKU-002&productFamily=棕榈油&keep=yes#anchor')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(new URLSearchParams(window.location.search).get('productId')).toBe('SKU-001')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
    expect(screen.getByLabelText('产品名称')).toHaveValue('土维艺起酥油 草稿')
    await user.click(screen.getByRole('tab', { name: '棕榈油' }))
    await user.click(screen.getByRole('button', { name: '放弃并继续' }))
    expect(screen.queryByLabelText('产品名称')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '桶装棕榈油' })).toBeVisible()
    expect(window.location.search).toContain('keep=yes')
    expect(window.location.hash).toBe('#anchor')
  })

  it('normalizes mismatched SKU/family links and follows a saved product into its new family', async () => {
    window.history.replaceState(null, '', '?view=products&productId=SKU-001&productFamily=棕榈油')
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const view = render(<ProductPage data={multipleProducts} reload={reload} />)
    expect(screen.getByRole('tab', { name: '起酥油' })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('button', { name: '编辑' }))
    await user.clear(screen.getByRole('textbox', { name: '产品系列' }))
    await user.type(screen.getByRole('textbox', { name: '产品系列' }), '棕榈油')
    await user.click(screen.getByRole('button', { name: '保存产品' }))
    view.rerender(<ProductPage data={{ ...multipleProducts, products: multipleProducts.products.map((row) => row.id === 'SKU-001' ? { ...row, product_family: '棕榈油' } : row) }} reload={reload} />)
    expect(screen.getByRole('tab', { name: '棕榈油' })).toHaveAttribute('aria-selected', 'true')
    expect(new URLSearchParams(window.location.search).get('productFamily')).toBe('棕榈油')
    expect(new URLSearchParams(window.location.search).get('productId')).toBe('SKU-001')
  })

  it('keeps read-only product browsing available without exposing maintenance actions', async () => {
    const user = userEvent.setup()
    render(<ProductPage data={multipleProducts} reload={vi.fn(async () => undefined)} canManage={false} />)
    expect(screen.queryByRole('button', { name: '新增产品' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: '棕榈油' }))
    expect(screen.getByRole('heading', { name: '桶装棕榈油' })).toBeVisible()
    expect(patchJson).not.toHaveBeenCalled()
    expect(postJson).not.toHaveBeenCalled()
  })

  it('warns that live business records will block warehouse deletion', () => {
    expect(masterDataSource).toContain('如果已有客户计划、客户订单、库存或船期安排，系统会拒绝删除。')
  })
})
