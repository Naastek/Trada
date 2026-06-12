// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type ShipmentRow } from '../../types'
import { ShipmentPage } from './ShipmentPage'

const shipment: ShipmentRow = {
  id: 'SHIP-001',
  shipment_code: 'SHIP-001',
  product_id: 'SKU-001',
  quantity_ton: '80.000',
  origin: '印尼',
  destination_port: '上海',
  target_warehouse_id: 'WH-001',
  eta: '2026-05-20',
  customs_days: 7,
  arrival_delay_days: 2,
  customs_inspection_days: 1,
  ciq_days: 0,
  expected_arrival_date: '2026-05-20',
  expected_customs_complete_date: '2026-05-27',
  expected_customs_inspection_complete_date: '2026-05-28',
  expected_ciq_certification_date: '2026-05-27',
  expected_warehouse_date: '2026-05-30',
  port_to_warehouse_days: 3,
  expected_available_date: '2026-05-30',
  inventory_reminder_notified_at: null,
  inventory_reminder_notified_by: null,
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
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows only active ship schedule timing fields in the modal', async () => {
    const user = userEvent.setup()
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('button', { name: '新增船期安排' }))

    expect(screen.queryByLabelText('上游准备天数')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('海运天数')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('起运地')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('计划生产日期')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('预计开船日期')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('实际开船日期')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('实际到港日期')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('船只编号')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('状态')).not.toBeInTheDocument()
    expect(screen.getByLabelText('预计到港日期')).toBeRequired()
    expect(screen.getByLabelText('可能延迟到港天数')).toBeInTheDocument()
    expect(screen.getByLabelText('海关抽检查验天数')).toBeInTheDocument()
    expect(screen.queryByLabelText('ETD')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('ATD')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('ETA')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('ATA')).not.toBeInTheDocument()
  })

  it('uses Chinese date headings in the ship schedule table', () => {
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('button', { name: '船期编号' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^船只编号/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^预计开船/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^预计到港/ })).toBeInTheDocument()
    expect(screen.getByText('清关完成')).toBeInTheDocument()
    expect(screen.getByText('查验完成')).toBeInTheDocument()
    expect(screen.getByText('入仓可发货')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^状态/ })).not.toBeInTheDocument()
    expect(screen.queryByText('起运地')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'ETD' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'ETA' })).not.toBeInTheDocument()
  })

  it('shows configured timing days with their calculated dates in the same schedule cells', () => {
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const table = screen.getByRole('table')
    const row = within(table).getByRole('row', { name: /SHIP-001/ })

    expect(within(table).queryByRole('columnheader', { name: /延迟天数/ })).not.toBeInTheDocument()
    expect(within(row).getByRole('cell', { name: /^2天\s+2026\/05\/20$/ })).toBeInTheDocument()
    expect(within(row).getByRole('cell', { name: /^7天\s+2026\/05\/27$/ })).toBeInTheDocument()
    expect(within(row).getByRole('cell', { name: /^1天\s+2026\/05\/28$/ })).toBeInTheDocument()
    expect(within(row).getByRole('cell', { name: /^0天\s+2026\/05\/27$/ })).toBeInTheDocument()
    expect(within(row).getByRole('cell', { name: /^3天\s+2026\/05\/30$/ })).toBeInTheDocument()
  })

  it('opens ship schedule filters from their column filter buttons and makes every data column sortable', async () => {
    const user = userEvent.setup()

    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const table = screen.getByRole('table')
    const shipmentCodeHeader = within(table).getByRole('columnheader', { name: /船期编号/ })
    const productHeader = within(table).getByRole('columnheader', { name: /产品/ })
    const destinationHeader = within(table).getByRole('columnheader', { name: /到港港口/ })
    const warehouseHeader = within(table).getByRole('columnheader', { name: /目标仓/ })
    const availableDateHeader = within(table).getByRole('columnheader', { name: /入仓可发货/ })

    expect(within(shipmentCodeHeader).getByRole('button', { name: '船期编号筛选' })).toBeInTheDocument()
    expect(within(productHeader).getByRole('button', { name: '产品筛选' })).toBeInTheDocument()
    expect(within(destinationHeader).getByRole('button', { name: '到港港口筛选' })).toBeInTheDocument()
    expect(within(warehouseHeader).getByRole('button', { name: '目标仓筛选' })).toBeInTheDocument()
    expect(within(availableDateHeader).getByRole('button', { name: '入仓可发货筛选' })).toBeInTheDocument()
    expect(within(shipmentCodeHeader).queryByRole('listbox', { name: '筛选船期编号' })).not.toBeInTheDocument()
    expect(within(productHeader).queryByRole('listbox', { name: '筛选产品' })).not.toBeInTheDocument()
    expect(within(destinationHeader).queryByRole('listbox', { name: '筛选到港港口' })).not.toBeInTheDocument()
    expect(within(warehouseHeader).queryByRole('listbox', { name: '筛选目标仓库' })).not.toBeInTheDocument()
    expect(within(availableDateHeader).queryByLabelText('筛选入仓可发货')).not.toBeInTheDocument()

    await user.click(within(shipmentCodeHeader).getByRole('button', { name: '船期编号筛选' }))
    expect(within(shipmentCodeHeader).queryByRole('listbox', { name: '筛选船期编号' })).not.toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '筛选船期编号' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'SHIP-001' })).toBeInTheDocument()
    await user.click(within(productHeader).getByRole('button', { name: '产品筛选' }))
    expect(within(productHeader).queryByRole('listbox', { name: '筛选产品' })).not.toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '筛选产品' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '土维艺起酥油' })).toBeInTheDocument()
    await user.click(within(destinationHeader).getByRole('button', { name: '到港港口筛选' }))
    expect(within(destinationHeader).queryByRole('listbox', { name: '筛选到港港口' })).not.toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '筛选到港港口' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '上海' })).toBeInTheDocument()
    await user.click(within(warehouseHeader).getByRole('button', { name: '目标仓筛选' }))
    expect(within(warehouseHeader).queryByRole('listbox', { name: '筛选目标仓库' })).not.toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '筛选目标仓库' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '上海仓' })).toBeInTheDocument()
    await user.click(within(availableDateHeader).getByRole('button', { name: '入仓可发货筛选' }))
    expect(within(availableDateHeader).queryByLabelText('筛选入仓可发货')).not.toBeInTheDocument()
    expect(screen.getByLabelText('筛选入仓可发货')).toBeInTheDocument()
    expect(screen.queryByText('点列名排序，点漏斗筛选')).not.toBeInTheDocument()

    for (const columnName of [
      '船期编号',
      '产品',
      '数量吨',
      '到港港口',
      '目标仓',
      '预计到港',
      '延迟后到港',
      '清关完成',
      '查验完成',
      'CIQ 发证',
      '入仓可发货',
      '更新',
    ]) {
      const header = within(table).getByRole('columnheader', { name: new RegExp(columnName) })
      expect(within(header).getByRole('button', { name: new RegExp(`^${columnName}[↑↓]?$`) })).toBeInTheDocument()
    }
  })

  it('labels the expected arrival sort independently from inbound availability', () => {
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('button', { name: '排序优先级 1 预计到港 升序，拖动调整顺序' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /预计到港 \+ 入仓可发货/ })).not.toBeInTheDocument()
  })

  it('adds ship schedule template download and upload controls without removing single-row editing', async () => {
    const user = userEvent.setup()
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    expect(screen.queryByRole('link', { name: '下载模板' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下载模板' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上传数据' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增船期安排' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '编辑' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '上传数据' }))

    const dialog = await screen.findByRole('dialog', { name: '上传船期安排数据' })
    expect(within(dialog).getByLabelText('已填写船期安排数据文件')).toHaveAttribute('accept', '.xlsx')
    expect(within(dialog).getByRole('button', { name: '预检船期安排数据' })).toBeDisabled()
  })

  it('confirms shipment xlsx sync with the Stoka dialog before uploading', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes('/api/shipments/import/preview')) {
        return new Response(JSON.stringify({
          summary: { totalRows: 12, importRows: 12, createRows: 12, updateRows: 0, skippedRows: 0, errorRows: 0 },
          errors: [],
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (href.includes('/api/shipments/import/confirm')) {
        return new Response(JSON.stringify({
          summary: { totalRows: 12, importRows: 12, createRows: 12, updateRows: 0, skippedRows: 0, errorRows: 0 },
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const browserConfirm = vi.spyOn(window, 'confirm')
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)

    render(<ShipmentPage data={data} reload={reload} />)

    await user.click(screen.getByRole('button', { name: '上传数据' }))
    const dialog = await screen.findByRole('dialog', { name: '上传船期安排数据' })
    const file = new File(['xlsx'], 'shipments.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    await user.upload(within(dialog).getByLabelText('已填写船期安排数据文件'), file)
    await user.click(within(dialog).getByRole('button', { name: '预检船期安排数据' }))

    expect(await within(dialog).findByText('导入：')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '确认同步' }))

    const confirmDialog = await screen.findByRole('dialog', { name: '确认同步船期安排' })
    expect(within(confirmDialog).getByText('确认同步 12 条船期安排记录？')).toBeInTheDocument()
    expect(browserConfirm).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/api/shipments/import/confirm'), expect.anything())

    await user.click(within(confirmDialog).getByRole('button', { name: '确认同步' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/shipments/import/confirm', expect.objectContaining({ method: 'POST' }))
    })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: '上传船期安排数据' })).not.toBeInTheDocument()
  })

  it('shows due warehouse arrival reminders until a user confirms inventory notification', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ row: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const dueShipment = {
      ...shipment,
      expected_warehouse_date: '2000-01-02',
      expected_available_date: '2000-01-02',
    }

    render(<ShipmentPage data={{ ...data, shipments: [dueShipment] }} reload={reload} />)

    const dialog = screen.getByRole('dialog', { name: '入仓可发货提醒' })
    expect(dialog).toHaveTextContent('供应 SHIP-001 的货物已到达上海仓，请立即通知库存管理员更新库存')
    expect(within(dialog).getByRole('button', { name: '我已通知' })).toHaveClass('danger-button')
    expect(within(dialog).getByRole('button', { name: '知道了，暂不处理' })).toHaveClass('black-button')

    await user.click(within(dialog).getByRole('button', { name: '知道了，暂不处理' }))

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '入仓可发货提醒' })).not.toBeInTheDocument()
  })

  it('acknowledges due shipment reminders and highlights acknowledged inbound rows', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ row: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const dueShipment = {
      ...shipment,
      expected_warehouse_date: '2000-01-02',
      expected_available_date: '2000-01-02',
    }
    const acknowledgedShipment = {
      ...dueShipment,
      inventory_reminder_notified_at: '2000-01-03T00:00:00.000Z',
    }

    const { rerender } = render(<ShipmentPage data={{ ...data, shipments: [dueShipment] }} reload={reload} />)

    await user.click(screen.getByRole('button', { name: '我已通知' }))

    expect(fetchMock).toHaveBeenCalledWith('/api/shipments/SHIP-001/inventory-reminder/notify', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(reload).toHaveBeenCalledTimes(1)

    rerender(<ShipmentPage data={{ ...data, shipments: [acknowledgedShipment] }} reload={reload} />)

    expect(screen.queryByRole('dialog', { name: '入仓可发货提醒' })).not.toBeInTheDocument()
    expect(screen.getByRole('row', { name: /SHIP-001.*土维艺起酥油/ })).toHaveClass('table-row--inbound-ready')
  })

  it('deletes a ship schedule row through the Stoka confirmation dialog', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ row: { id: 'SHIP-001', deleted: true } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const shipments = [
      shipment,
      { ...shipment, id: 'SHIP-002', shipment_code: 'SHIP-002', quantity_ton: '40.000' },
      { ...shipment, id: 'SHIP-003', shipment_code: 'SHIP-003', quantity_ton: '20.000' },
    ]

    render(<ShipmentPage data={{ ...data, shipments }} reload={reload} />)

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    await user.click(within(shipmentRow).getByRole('button', { name: '删除' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '确认删除船期安排' })
    expect(within(confirmDialog).getByText('确认删除这条船期安排记录？')).toBeInTheDocument()
    await user.click(within(confirmDialog).getByRole('button', { name: '删除记录' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/shipments/SHIP-001', {
        method: 'DELETE',
        credentials: 'include',
        headers: {},
      })
    })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: '确认删除船期安排' })).not.toBeInTheDocument()
  })

  it('bulk deletes selected ship schedule rows through the Stoka confirmation dialog', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ deletedCount: 2 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const shipments = [
      shipment,
      { ...shipment, id: 'SHIP-002', shipment_code: 'SHIP-002', quantity_ton: '40.000' },
      { ...shipment, id: 'SHIP-003', shipment_code: 'SHIP-003', quantity_ton: '20.000' },
    ]

    render(<ShipmentPage data={{ ...data, shipments }} reload={reload} />)

    const bulkDelete = screen.getByRole('button', { name: '删除所选船期安排' })
    expect(bulkDelete).toBeDisabled()

    await user.click(screen.getByRole('checkbox', { name: '选择船期安排 SHIP-001' }))
    await user.click(screen.getByRole('checkbox', { name: '选择船期安排 SHIP-002' }))

    expect(screen.getByText('已选择 2 / 3 条')).toBeInTheDocument()
    expect(bulkDelete).not.toBeDisabled()

    await user.click(bulkDelete)
    const confirmDialog = await screen.findByRole('dialog', { name: '确认批量删除船期安排' })
    expect(within(confirmDialog).getByText('确认删除 2 条船期安排记录？')).toBeInTheDocument()
    await user.click(within(confirmDialog).getByRole('button', { name: '删除所选' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/shipments/bulk-delete', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['SHIP-001', 'SHIP-002'] }),
      })
    })
    expect(reload).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(screen.getByText('已选择 0 / 3 条')).toBeInTheDocument()
      expect(bulkDelete).toBeDisabled()
    })
  })

  it('hides write controls and inbound reminders in read-only mode', () => {
    const dueShipment = {
      ...shipment,
      expected_warehouse_date: '2000-01-02',
      expected_available_date: '2000-01-02',
    }

    render(<ShipmentPage data={{ ...data, shipments: [dueShipment] }} reload={vi.fn(async () => undefined)} canEdit={false} />)

    expect(screen.getByRole('row', { name: /SHIP-001.*土维艺起酥油/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下载模板' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传数据' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增船期安排' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '入仓可发货提醒' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '清除筛选' })).toBeInTheDocument()
  })
})
