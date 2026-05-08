// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type ShipmentRow } from '../../types'
import { ShipmentPage } from './ShipmentPage'

const shipment: ShipmentRow = {
  id: 'SHIP-001',
  shipment_code: 'SHIP-001',
  vessel_code: 'VESSEL-001',
  product_id: 'SKU-001',
  quantity_ton: '80.000',
  origin: '印尼',
  destination_port: '上海',
  target_warehouse_id: 'WH-001',
  eta: '2026-05-20',
  planned_production_date: null,
  production_finish_date: null,
  etd: '2026-05-01',
  atd: null,
  ata: null,
  production_days: 15,
  ocean_days: 30,
  customs_days: 7,
  ciq_days: 0,
  expected_arrival_date: '2026-05-20',
  expected_customs_complete_date: '2026-05-27',
  expected_ciq_certification_date: '2026-05-27',
  expected_warehouse_date: '2026-05-30',
  port_to_warehouse_days: 3,
  expected_available_date: '2026-05-30',
  status: 'planned',
  remark: null,
  updated_at: '2026-05-01T08:00:00.000Z',
  product_name: '土维艺起酥油',
  warehouse_name: '上海仓',
}

const data: AppData = {
  ...emptyData,
  products: [
    {
      id: 'SKU-001',
      product_code: 'SKU-001',
      product_name: '土维艺起酥油',
      product_family: '起酥油',
      specification: '16kg/箱',
      box_weight_kg: '16',
      box_conversion_rate: '62.5',
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
  ],
  warehouses: [
    {
      id: 'WH-001',
      warehouse_code: 'WH-001',
      warehouse_name: '上海仓',
      port_name: '上海',
      region: '华东',
      warehouse_type: '星双耀港口大仓',
      status: 'active',
    },
  ],
  shipments: [shipment],
}

describe('ShipmentPage', () => {
  it('uses clear Chinese shipment date labels and hides upstream preparation days from the modal', async () => {
    const user = userEvent.setup()
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('button', { name: '新增未来供应' }))

    expect(screen.queryByLabelText('上游准备天数')).not.toBeInTheDocument()
    expect(screen.getByLabelText('预计开船日期')).toBeInTheDocument()
    expect(screen.getByLabelText('实际开船日期')).toBeInTheDocument()
    expect(screen.getByLabelText('预计到港日期')).toBeInTheDocument()
    expect(screen.getByLabelText('实际到港日期')).toBeInTheDocument()
    expect(screen.queryByLabelText('ETD')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('ATD')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('ETA')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('ATA')).not.toBeInTheDocument()
  })

  it('uses Chinese date headings in the future supply table', () => {
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('button', { name: /^预计开船/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^预计到港/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'ETD' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'ETA' })).not.toBeInTheDocument()
  })

  it('adds future supply template download and upload controls without removing single-row editing', async () => {
    const user = userEvent.setup()
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    expect(screen.queryByRole('link', { name: '下载未来供应模板' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下载未来供应模板' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上传未来供应数据' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增未来供应' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '编辑' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '上传未来供应数据' }))

    const dialog = await screen.findByRole('dialog', { name: '上传未来供应数据' })
    expect(within(dialog).getByLabelText('已填写未来供应数据文件')).toHaveAttribute('accept', '.xlsx')
    expect(within(dialog).getByRole('button', { name: '预检未来供应数据' })).toBeDisabled()
  })
})
