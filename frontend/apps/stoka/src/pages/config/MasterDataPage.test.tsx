import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { ProductPage, WarehousePage } from './MasterDataPage'
import { postJson } from '../../api/client'

vi.mock('../../api/client', () => ({
  deleteJson: vi.fn(),
  patchJson: vi.fn(),
  postJson: vi.fn(),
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

describe('MasterDataPage', () => {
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
    await user.type(screen.getByLabelText('每包装净重 kg'), '20')
    await user.click(within(screen.getByRole('dialog', { name: '新增产品规格' })).getByRole('button', { name: '新增产品' }))

    expect(postJson).toHaveBeenCalledWith('/api/products', expect.objectContaining({
      productName: '桶装起酥油',
      packageUnit: '桶',
      boxWeightKg: '20.000',
    }))
  })

  it('keeps product and warehouse management on separate pages', () => {
    const { rerender } = render(<ProductPage data={masterData} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('heading', { name: '产品管理' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '产品规格列表' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '我方仓库 / 港口列表' })).not.toBeInTheDocument()

    rerender(<WarehousePage data={masterData} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('heading', { name: '仓库管理' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '我方仓库 / 港口列表' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '产品规格列表' })).not.toBeInTheDocument()
  })

  it('warns that live business records will block warehouse deletion', () => {
    expect(masterDataSource).toContain('如果已有客户计划、客户订单、库存或船期安排，系统会拒绝删除。')
  })
})
