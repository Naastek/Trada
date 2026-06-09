import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { MasterDataPage } from './MasterDataPage'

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
      is_substitutable: true,
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
  ],
}

describe('MasterDataPage', () => {
  it('does not expose substitutable controls on the product screen', async () => {
    const user = userEvent.setup()
    render(<MasterDataPage data={masterData} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('button', { name: /新增产品/ }))

    expect(screen.queryByText('同类替代')).not.toBeInTheDocument()
    expect(screen.queryByText('可替代')).not.toBeInTheDocument()
  })
})
