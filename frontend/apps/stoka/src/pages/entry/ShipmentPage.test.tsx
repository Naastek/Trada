// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type ShipmentRow } from '../../types'
import { downloadXlsx } from '../../api/client'
import { ShipmentPage } from './ShipmentPage'

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    downloadXlsx: vi.fn(async () => undefined),
  }
})

const shipmentStyles = readFileSync(resolve(__dirname, '../../styles/trada-redesign.css'), 'utf8')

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
  expected_customs_inspection_complete_date: '2026-05-21',
  expected_customs_complete_date: '2026-05-28',
  expected_ciq_certification_date: '2026-05-28',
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
  parameters: [
    {
      key: 'arrival_delay_days',
      value_json: 2,
      label: '可能延迟到港天数',
      category: 'time',
      updated_at: '2026-05-01T08:00:00.000Z',
    },
    {
      key: 'customs_inspection_days',
      value_json: 1,
      label: '海关抽检查验天数',
      category: 'time',
      updated_at: '2026-05-01T08:00:00.000Z',
    },
    {
      key: 'customs_days',
      value_json: 7,
      label: '清关时间天数',
      category: 'time',
      updated_at: '2026-05-01T08:00:00.000Z',
    },
    {
      key: 'ciq_days',
      value_json: 0,
      label: 'CIQ 发证过程天数',
      category: 'time',
      updated_at: '2026-05-01T08:00:00.000Z',
    },
    {
      key: 'port_to_warehouse_days',
      value_json: 3,
      label: '港口运输入仓天数',
      category: 'time',
      updated_at: '2026-05-01T08:00:00.000Z',
    },
  ],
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

function buildShipment(overrides: Partial<ShipmentRow> = {}): ShipmentRow {
  const id = overrides.id ?? shipment.id
  return {
    ...shipment,
    id,
    shipment_code: overrides.shipment_code ?? id,
    ...overrides,
  }
}

function shipmentCodesInTable(table: HTMLElement) {
  return within(table).getAllByRole('row')
    .map((row) => within(row).queryByText(/^SHIP-/)?.textContent)
    .filter((code): code is string => Boolean(code))
}

function stubRect(element: Element, rect: Partial<DOMRect>) {
  const fullRect = {
    x: rect.x ?? rect.left ?? 0,
    y: rect.y ?? rect.top ?? 0,
    width: rect.width ?? 0,
    height: rect.height ?? 0,
    top: rect.top ?? rect.y ?? 0,
    left: rect.left ?? rect.x ?? 0,
    right: rect.right ?? (rect.left ?? rect.x ?? 0) + (rect.width ?? 0),
    bottom: rect.bottom ?? (rect.top ?? rect.y ?? 0) + (rect.height ?? 0),
    toJSON: () => ({}),
  } as DOMRect
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(fullRect)
}

function numericStylePx(element: HTMLElement, property: 'left' | 'top') {
  const value = element.style[property]
  expect(value.endsWith('px')).toBe(true)
  return Number.parseFloat(value)
}

describe('ShipmentPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.mocked(downloadXlsx).mockClear()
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
    const inspectionInput = screen.getByLabelText('海关抽检查验天数')
    const customsInput = screen.getByLabelText('清关时间天数')
    expect(Boolean(inspectionInput.compareDocumentPosition(customsInput) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(screen.queryByLabelText('ETD')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('ATD')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('ETA')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('ATA')).not.toBeInTheDocument()
  })

  it('groups ship schedule modal fields into consistent vertical sections', async () => {
    const user = userEvent.setup()
    const { container } = render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('button', { name: '新增船期安排' }))

    const dialog = screen.getByRole('dialog', { name: '新增船期安排' })
    expect(within(dialog).getByRole('heading', { name: '到港与入仓' })).toBeInTheDocument()
    expect(within(dialog).getByRole('heading', { name: '产品与数量' })).toBeInTheDocument()
    expect(within(dialog).getByRole('heading', { name: '节点耗时' })).toBeInTheDocument()
    expect(within(dialog).getByRole('heading', { name: '备注' })).toBeInTheDocument()
    expect(container.querySelectorAll('.shipment-modal-section')).toHaveLength(4)
  })

  it('uses the redesigned milestone column in the ship schedule table', () => {
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('button', { name: '下载船期模板' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上传船期数据' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增船期安排' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传数据' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '船期编号' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^船只编号/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^预计开船/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '到港 → 入仓↑' })).toBeInTheDocument()
    const milestoneHeader = screen.getByRole('columnheader', { name: /到港 → 入仓/ })
    expect(within(milestoneHeader).getByText('延期')).toBeInTheDocument()
    expect(within(milestoneHeader).getByText('到港')).toBeInTheDocument()
    const inspectionLabel = within(milestoneHeader).getByText('查验')
    const customsLabel = within(milestoneHeader).getByText('清关')
    expect(Boolean(inspectionLabel.compareDocumentPosition(customsLabel) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(within(milestoneHeader).getByText('CIQ')).toBeInTheDocument()
    expect(within(milestoneHeader).getByText('入仓')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^延迟后到港/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^清关完成/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^查验完成/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^CIQ 发证/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^入仓可发货/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^状态/ })).not.toBeInTheDocument()
    expect(screen.queryByText('起运地')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'ETD' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'ETA' })).not.toBeInTheDocument()
    expect(screen.getByText('双击单元格行内编辑 · 点击行打开操作菜单')).toBeInTheDocument()
  })

  it('keeps the internal shipment code while showing and searching XSY booking and vessel details', async () => {
    const user = userEvent.setup()
    const xsyShipment = buildShipment({
      id: 'SUP-XSY-001',
      shipment_code: 'SUP-XSY-001',
      booking_no: 'BC-2026-0108',
      vessel_name: 'PACIFIC STAR',
      etd: '2026-08-01',
      eta: '2026-08-18',
    })
    render(<ShipmentPage data={{ ...data, shipments: [shipment, xsyShipment] }} reload={vi.fn(async () => undefined)} />)

    const xsyRow = screen.getByRole('row', { name: /SUP-XSY-001/ })
    expect(within(xsyRow).getByText('SUP-XSY-001')).toBeInTheDocument()
    expect(within(xsyRow).getByText('订舱 BC-2026-0108')).toBeInTheDocument()
    expect(within(xsyRow).getByText('PACIFIC STAR')).toBeInTheDocument()
    expect(within(xsyRow).getByText('2026/08/01')).toBeInTheDocument()
    expect(within(xsyRow).getByText('2026/08/18')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'ETD POL' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'ETA POD' })).toBeInTheDocument()

    await user.type(screen.getByRole('searchbox', { name: '搜索船期编号、订舱号、船名或产品' }), 'PACIFIC')
    expect(screen.getByRole('row', { name: /SUP-XSY-001/ })).toBeInTheDocument()
    expect(screen.queryByRole('row', { name: /SHIP-001/ })).not.toBeInTheDocument()
  })

  it('shows shipment timing defaults to every reader but only lets administrators save them', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ row: data.parameters[0] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const view = render(
      <ShipmentPage
        data={data}
        reload={reload}
        canEdit={false}
        canManageParameters={false}
      />,
    )

    await user.click(screen.getByRole('button', { name: '船期默认天数设置' }))
    const readOnlyDialog = screen.getByRole('dialog', { name: '船期默认天数' })
    expect(within(readOnlyDialog).getByText('可能延迟到港天数')).toBeInTheDocument()
    expect(within(readOnlyDialog).getByText('2 天')).toBeInTheDocument()
    expect(within(readOnlyDialog).getByText(/仅管理员可以修改；当前为只读。/)).toBeInTheDocument()
    expect(within(readOnlyDialog).queryByRole('button', { name: '保存' })).not.toBeInTheDocument()

    view.unmount()
    render(
      <ShipmentPage
        data={data}
        reload={reload}
        canManageParameters
      />,
    )
    await user.click(screen.getByRole('button', { name: '船期默认天数设置' }))
    const adminDialog = screen.getByRole('dialog', { name: '船期默认天数' })
    let delayInput = within(adminDialog).getByLabelText('可能延迟到港天数 当前值')
    await user.clear(delayInput)
    await user.type(delayInput, '9')
    await user.click(within(adminDialog).getByRole('button', { name: '关闭弹窗' }))
    await user.click(screen.getByRole('button', { name: '船期默认天数设置' }))
    delayInput = within(screen.getByRole('dialog', { name: '船期默认天数' }))
      .getByLabelText('可能延迟到港天数 当前值')
    expect(delayInput).toHaveValue(2)
    await user.clear(delayInput)
    await user.type(delayInput, '4')
    await user.click(within(screen.getByRole('dialog', { name: '船期默认天数' }))
      .getByRole('button', { name: '保存可能延迟到港天数' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/parameters/arrival_delay_days', expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ value: 4 }),
      }))
    })
    expect(reload).toHaveBeenCalled()
  })

  it('opens the persistent XSY mapping check for shipment editors only', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      mappingRevision: 4,
      mappings: [{
        kind: 'product',
        sourceValue: 'TST',
        resolution: 'mapped',
        targetId: 'SKU-001',
        targetLabel: '起酥油',
        updatedAt: '2026-07-24T10:00:00Z',
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    const view = render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} canEdit />)
    await user.click(screen.getByRole('button', { name: 'XSY 映射设置' }))
    const dialog = await screen.findByRole('dialog', { name: 'XSY 产品与港口映射' })
    expect(within(dialog).getByRole('table', { name: '已保存的 XSY 产品与港口映射' })).toHaveTextContent('TST')

    view.unmount()
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} canEdit={false} />)
    expect(screen.queryByRole('button', { name: 'XSY 映射设置' })).not.toBeInTheDocument()
  })

  it('keeps the milestone header scale aligned with the row milestone bar', () => {
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const milestoneHeader = screen.getByRole('columnheader', { name: /到港 → 入仓/ })

    expect(within(milestoneHeader).getByText('到港 → 入仓')).toHaveClass('milestone-heading__title')
    expect(shipmentStyles).toMatch(
      /\.table-control-head:has\(\.milestone-heading\) \.table-header-title-row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);/s,
    )
    expect(shipmentStyles).toMatch(
      /\.table-control-head:has\(\.milestone-heading\) \.sort-indicator\s*\{[^}]*position:\s*absolute;/s,
    )
    expect(shipmentStyles).toMatch(
      /\.milestone-heading,\s*\.milestone-header,\s*\.milestone-bar\s*\{[^}]*width:\s*100%;/s,
    )
  })

  it('renders configured timing days inside one continuous milestone bar', () => {
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const table = screen.getByRole('table')
    const row = within(table).getByRole('row', { name: /SHIP-001/ })

    expect(within(table).queryByRole('columnheader', { name: /延迟天数/ })).not.toBeInTheDocument()
    const milestoneBar = within(row).getByLabelText(/SHIP-001 到港到入仓里程碑/)
    expect(milestoneBar).toHaveClass('milestone-bar')
    expect(within(milestoneBar).getByLabelText('延期 2026/05/20 +2天')).toHaveClass('milestone-cell--delay')
    expect(within(milestoneBar).getByLabelText('查验 2026/05/21 1天')).toHaveClass('milestone-cell--done')
    expect(within(milestoneBar).getByLabelText('清关 2026/05/28 7天')).toHaveClass('milestone-cell--done')
    expect(within(milestoneBar).getByLabelText('CIQ 2026/05/28 0天')).toHaveClass('milestone-cell--done')
    expect(within(milestoneBar).getByLabelText('入仓 2026/05/30 3天')).toHaveClass('milestone-cell--done')
  })

  it('formats ship schedule list quantities with two decimal places', () => {
    const shipments = [
      shipment,
      { ...shipment, id: 'SHIP-002', shipment_code: 'SHIP-002', quantity_ton: '12.345' },
    ]

    render(<ShipmentPage data={{ ...data, shipments }} reload={vi.fn(async () => undefined)} />)

    const firstRow = screen.getByRole('row', { name: /SHIP-001/ })
    const secondRow = screen.getByRole('row', { name: /SHIP-002/ })
    expect(within(firstRow).getByText('80.00')).toBeInTheDocument()
    expect(within(secondRow).getByText('12.35')).toBeInTheDocument()
  })

  it('marks the next unfinished shipment milestone as current in sequence', () => {
    const pendingCustomsShipment = {
      ...shipment,
      id: 'SHIP-SEQ',
      shipment_code: 'SHIP-SEQ',
      arrival_delay_days: 0,
      expected_arrival_date: '2000-01-01',
      eta: '2000-01-01',
      expected_customs_inspection_complete_date: '2999-01-05',
      expected_customs_complete_date: '2999-01-07',
      expected_ciq_certification_date: '2999-01-08',
      expected_warehouse_date: '2999-01-10',
      expected_available_date: '2999-01-10',
    }

    render(<ShipmentPage data={{ ...data, shipments: [pendingCustomsShipment] }} reload={vi.fn(async () => undefined)} />)

    const row = screen.getByRole('row', { name: /SHIP-SEQ/ })
    const milestoneBar = within(row).getByLabelText(/SHIP-SEQ 到港到入仓里程碑/)

    expect(within(milestoneBar).getByLabelText('到港 2000/01/01 到港')).toHaveClass('milestone-cell--done')
    expect(within(milestoneBar).getByLabelText('查验 2999/01/05 1天')).toHaveClass('milestone-cell--current')
    expect(within(milestoneBar).getByLabelText('清关 2999/01/07 7天')).toHaveClass('milestone-cell--todo')
    expect(within(milestoneBar).getByLabelText('入仓 2999/01/10 3天')).toHaveClass('milestone-cell--todo')
  })

  it('opens ship schedule filters from their column filter buttons and makes every data column sortable', async () => {
    const user = userEvent.setup()

    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const table = screen.getByRole('table')
    const shipmentCodeHeader = within(table).getByRole('columnheader', { name: /船期编号/ })
    const productHeader = within(table).getByRole('columnheader', { name: /产品/ })
    const routeHeader = within(table).getByRole('columnheader', { name: /到港 \/ 目标仓/ })
    const milestoneHeader = within(table).getByRole('columnheader', { name: /到港 → 入仓/ })

    expect(within(shipmentCodeHeader).getByRole('button', { name: '船期编号筛选' })).toBeInTheDocument()
    expect(within(productHeader).getByRole('button', { name: '产品筛选' })).toBeInTheDocument()
    expect(within(routeHeader).getByRole('button', { name: '到港 / 目标仓筛选' })).toBeInTheDocument()
    expect(within(milestoneHeader).getByRole('button', { name: '到港 → 入仓筛选' })).toBeInTheDocument()
    expect(within(shipmentCodeHeader).queryByRole('listbox', { name: '筛选船期编号' })).not.toBeInTheDocument()
    expect(within(productHeader).queryByRole('listbox', { name: '筛选产品' })).not.toBeInTheDocument()
    expect(within(routeHeader).queryByRole('listbox', { name: '筛选到港港口' })).not.toBeInTheDocument()
    expect(within(milestoneHeader).queryByLabelText('筛选入仓可发货')).not.toBeInTheDocument()

    await user.click(within(shipmentCodeHeader).getByRole('button', { name: '船期编号筛选' }))
    expect(within(shipmentCodeHeader).queryByRole('listbox', { name: '筛选船期编号' })).not.toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '筛选船期编号' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'SHIP-001' })).toBeInTheDocument()
    await user.click(within(productHeader).getByRole('button', { name: '产品筛选' }))
    expect(within(productHeader).queryByRole('listbox', { name: '筛选产品' })).not.toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '筛选产品' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '土维艺起酥油' })).toBeInTheDocument()
    await user.click(within(routeHeader).getByRole('button', { name: '到港 / 目标仓筛选' }))
    expect(within(routeHeader).queryByRole('listbox', { name: '筛选到港港口' })).not.toBeInTheDocument()
    expect(screen.getByRole('listbox', { name: '筛选到港港口' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '上海' })).toBeInTheDocument()
    await user.click(within(milestoneHeader).getByRole('button', { name: '到港 → 入仓筛选' }))
    expect(within(milestoneHeader).queryByLabelText('筛选入仓可发货')).not.toBeInTheDocument()
    expect(screen.getByLabelText('筛选入仓可发货')).toBeInTheDocument()
    expect(screen.queryByText('点列名排序，点漏斗筛选')).not.toBeInTheDocument()

    for (const columnName of [
      '船期编号',
      '产品',
      '数量吨',
      '到港 / 目标仓',
      '到港 → 入仓',
      '更新',
    ]) {
      const header = within(table).getByRole('columnheader', { name: new RegExp(columnName) })
      expect(within(header).getByRole('button', { name: new RegExp(`^${columnName}[↑↓]?$`) })).toBeInTheDocument()
    }
  })

  it('labels the expected arrival sort independently from inbound availability', () => {
    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('button', { name: '排序优先级 1 到港 → 入仓 升序，拖动调整顺序' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /预计到港 \+ 入仓可发货/ })).not.toBeInTheDocument()
  })

  it('adds page-level ship schedule template download and upload controls without removing single-row editing', async () => {
    const user = userEvent.setup()
    const { container } = render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const headerActions = container.querySelector('.workspace-header .page-actions')
    expect(headerActions).not.toBeNull()
    expect(screen.queryByRole('link', { name: '下载船期模板' })).not.toBeInTheDocument()
    expect(within(headerActions as HTMLElement).getByRole('button', { name: '下载船期模板' })).toBeInTheDocument()
    expect(within(headerActions as HTMLElement).getByRole('button', { name: '上传船期数据' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传数据' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增船期安排' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: '操作' })).not.toBeInTheDocument()

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    const actionMenu = await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })
    expect(within(actionMenu).getByRole('button', { name: '编辑' })).toBeInTheDocument()
    await user.keyboard('{Escape}')

    await user.click(within(headerActions as HTMLElement).getByRole('button', { name: '下载船期模板' }))
    expect(vi.mocked(downloadXlsx)).toHaveBeenCalledWith(
      '/api/shipments/template',
      'stoka-shipment-template.xlsx',
    )

    await user.click(within(headerActions as HTMLElement).getByRole('button', { name: '上传船期数据' }))

    const dialog = await screen.findByRole('dialog', { name: '上传船期安排数据' })
    expect(dialog).toHaveClass('shipment-import-modal')
    expect(within(dialog).getByRole('button', { name: '下载模板' })).toBeInTheDocument()
    expect(within(dialog).getByLabelText('已填写船期安排数据文件')).toHaveAttribute('accept', '.xlsx')
    expect(within(dialog).getByRole('button', { name: '预检船期安排数据' })).toBeDisabled()
  })

  it('adds the handoff summary strip, search field, and table legend', async () => {
    const user = userEvent.setup()
    const shipments = [
      shipment,
      { ...shipment, id: 'SHIP-002', shipment_code: 'SHIP-002', product_name: '棕榈油', quantity_ton: '40.000' },
    ]

    render(<ShipmentPage data={{ ...data, shipments }} reload={vi.fn(async () => undefined)} />)

    expect(screen.getByRole('group', { name: '船期概览' })).toHaveClass('shipment-summary-strip')
    expect(screen.getByText('即将入仓')).toBeInTheDocument()
    expect(screen.getByText('延误中')).toBeInTheDocument()
    expect(screen.getByText('在途')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('搜索船期编号 / 订舱号 / 船名 / 产品')).toHaveClass('trada-search-field__input')
    expect(screen.getByRole('list', { name: '船期里程碑图例' })).toBeInTheDocument()
    expect(screen.getByText('深色：进行中')).toBeInTheDocument()

    await user.type(screen.getByPlaceholderText('搜索船期编号 / 订舱号 / 船名 / 产品'), 'SHIP-002')

    expect(screen.queryByRole('row', { name: /SHIP-001/ })).not.toBeInTheDocument()
    expect(screen.getByRole('row', { name: /SHIP-002/ })).toBeInTheDocument()
  })

  it('pins inbound-ready shipment rows above future rows while preserving sorted order', () => {
    const shipments = [
      buildShipment({
        id: 'SHIP-FUTURE-1',
        eta: '2000-01-01',
        expected_warehouse_date: '2999-01-03',
        expected_available_date: '2999-01-03',
      }),
      buildShipment({
        id: 'SHIP-READY-1',
        eta: '2000-01-02',
        expected_warehouse_date: '2000-01-04',
        expected_available_date: '2000-01-04',
      }),
      buildShipment({
        id: 'SHIP-READY-2',
        eta: '2000-01-03',
        expected_warehouse_date: '2000-01-05',
        expected_available_date: '2000-01-05',
      }),
      buildShipment({
        id: 'SHIP-FUTURE-2',
        eta: '2000-01-04',
        expected_warehouse_date: '2999-01-04',
        expected_available_date: '2999-01-04',
      }),
    ]

    render(<ShipmentPage data={{ ...data, shipments }} reload={vi.fn(async () => undefined)} />)

    expect(shipmentCodesInTable(screen.getByRole('table'))).toEqual([
      'SHIP-READY-1',
      'SHIP-READY-2',
      'SHIP-FUTURE-1',
      'SHIP-FUTURE-2',
    ])
  })

  it('keeps inbound-ready rows pinned after search, column filtering, and non-default sorting', async () => {
    const user = userEvent.setup()
    const alternateProduct = {
      ...data.products[0]!,
      id: 'SKU-002',
      product_code: 'SKU-002',
      product_name: '棕榈油',
      product_family: '油脂',
    }
    const testData = {
      ...data,
      products: [...data.products, alternateProduct],
    }
    const shipments = [
      buildShipment({
        id: 'SHIP-PIN-FUTURE-EARLY',
        eta: '2999-01-01',
        expected_warehouse_date: '2999-01-03',
        expected_available_date: '2999-01-03',
      }),
      buildShipment({
        id: 'SHIP-PIN-READY-EARLY',
        eta: '2000-01-01',
        expected_warehouse_date: '2000-01-03',
        expected_available_date: '2000-01-03',
      }),
      buildShipment({
        id: 'SHIP-PIN-READY-LATE',
        eta: '2000-01-04',
        expected_warehouse_date: '2000-01-06',
        expected_available_date: '2000-01-06',
      }),
      buildShipment({
        id: 'SHIP-PIN-FUTURE-LATE',
        eta: '2999-01-05',
        expected_warehouse_date: '2999-01-06',
        expected_available_date: '2999-01-06',
      }),
      buildShipment({
        id: 'SHIP-NOISE-READY',
        eta: '2000-01-02',
        expected_warehouse_date: '2000-01-04',
        expected_available_date: '2000-01-04',
      }),
      buildShipment({
        id: 'SHIP-PIN-OTHER-PRODUCT',
        product_id: alternateProduct.id,
        product_name: alternateProduct.product_name,
        eta: '2000-01-05',
        expected_warehouse_date: '2000-01-07',
        expected_available_date: '2000-01-07',
      }),
    ]

    render(<ShipmentPage data={{ ...testData, shipments }} reload={vi.fn(async () => undefined)} />)

    await user.type(screen.getByPlaceholderText('搜索船期编号 / 订舱号 / 船名 / 产品'), 'PIN')
    expect(shipmentCodesInTable(screen.getByRole('table'))).not.toContain('SHIP-NOISE-READY')
    expect(shipmentCodesInTable(screen.getByRole('table'))).toContain('SHIP-PIN-OTHER-PRODUCT')
    const productHeader = within(screen.getByRole('table')).getByRole('columnheader', { name: /产品/ })
    await user.click(within(productHeader).getByRole('button', { name: '产品筛选' }))
    await user.click(screen.getByRole('option', { name: '土维艺起酥油' }))
    expect(within(productHeader).getByRole('button', { name: '产品筛选，已筛选' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '到港 → 入仓↑' }))

    expect(screen.getByRole('button', { name: '到港 → 入仓↓' })).toBeInTheDocument()
    const finalCodes = shipmentCodesInTable(screen.getByRole('table'))
    expect(finalCodes).not.toContain('SHIP-NOISE-READY')
    expect(finalCodes).not.toContain('SHIP-PIN-OTHER-PRODUCT')
    expect(finalCodes).toEqual([
      'SHIP-PIN-READY-LATE',
      'SHIP-PIN-READY-EARLY',
      'SHIP-PIN-FUTURE-LATE',
      'SHIP-PIN-FUTURE-EARLY',
    ])
  })

  it('removes operation columns from current and history tables and keeps entered badges in the shipment code cell', async () => {
    const user = userEvent.setup()
    const enteredCurrentShipment = {
      ...buildShipment({
        id: 'SHIP-ENTERED-CURRENT',
        expected_warehouse_date: '2999-01-03',
        expected_available_date: '2999-01-03',
      }),
      inventory_entered_at: '2000-01-04T00:00:00.000Z',
      inventory_entered_by: 'USER-001',
      inventory_entry_snapshot_id: 'SNAP-001',
    }
    const enteredHistoryShipment = {
      ...buildShipment({
        id: 'SHIP-ENTERED-HISTORY',
        expected_warehouse_date: '2000-01-03',
        expected_available_date: '2000-01-03',
      }),
      inventory_entered_at: '2000-01-04T00:00:00.000Z',
      inventory_entered_by: 'USER-001',
      inventory_entry_snapshot_id: 'SNAP-001',
      inventory_reminder_notified_at: '2000-01-04T00:00:00.000Z',
    }

    render(<ShipmentPage data={{ ...data, shipments: [enteredCurrentShipment, enteredHistoryShipment] }} reload={vi.fn(async () => undefined)} />)

    const currentTable = screen.getByRole('table')
    expect(within(currentTable).queryByRole('columnheader', { name: '操作' })).not.toBeInTheDocument()
    const currentRow = within(currentTable).getByRole('row', { name: /SHIP-ENTERED-CURRENT/ })
    const currentCodeCell = within(currentRow).getByText('SHIP-ENTERED-CURRENT').closest('.shipment-code-cell')
    expect(currentCodeCell).toBeInstanceOf(HTMLElement)
    expect(within(currentCodeCell as HTMLElement).getByText('已录入')).toHaveClass('shipment-inventory-entered')
    expect(within(currentRow).queryByRole('button', { name: '撤销录入' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /历史船期/ }))

    const tables = screen.getAllByRole('table')
    const historyTable = tables[tables.length - 1]!
    expect(within(historyTable).queryByRole('columnheader', { name: '操作' })).not.toBeInTheDocument()
    const historyRow = within(historyTable).getByRole('row', { name: /SHIP-ENTERED-HISTORY/ })
    const historyCodeCell = within(historyRow).getByText('SHIP-ENTERED-HISTORY').closest('.shipment-code-cell')
    expect(historyCodeCell).toBeInstanceOf(HTMLElement)
    expect(within(historyCodeCell as HTMLElement).getByText('已录入')).toHaveClass('shipment-inventory-entered')
    expect(within(historyRow).queryByRole('button', { name: '直接录入库存' })).not.toBeInTheDocument()
  })

  it('shows a future direct-entered shipment in history after inventory entry confirms arrival', async () => {
    const user = userEvent.setup()
    const futureEnteredShipment = {
      ...buildShipment({
        id: 'SHIP-FUTURE-ENTERED',
        expected_warehouse_date: '2999-01-03',
        expected_available_date: '2999-01-03',
      }),
      inventory_entered_at: '2000-01-04T00:00:00.000Z',
      inventory_entered_by: 'USER-001',
      inventory_entry_snapshot_id: 'SNAP-001',
      inventory_reminder_notified_at: '2000-01-04T00:00:00.000Z',
    }

    render(<ShipmentPage data={{ ...data, shipments: [futureEnteredShipment] }} reload={vi.fn(async () => undefined)} />)

    expect(screen.queryByRole('row', { name: /SHIP-FUTURE-ENTERED/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /历史船期/ }))
    expect(screen.getByRole('row', { name: /SHIP-FUTURE-ENTERED/ })).toBeInTheDocument()
  })

  it('marks arrived shipment rows with inventory prompts, entered status, and alert styling', () => {
    const dueShipment = buildShipment({
      id: 'SHIP-DUE',
      expected_warehouse_date: '2000-01-02',
      expected_available_date: '2000-01-02',
    })
    const enteredShipment = {
      ...buildShipment({
        id: 'SHIP-ENTERED',
        expected_warehouse_date: '2000-01-03',
        expected_available_date: '2000-01-03',
      }),
      inventory_entered_at: '2000-01-04T00:00:00.000Z',
      inventory_entered_by: 'USER-001',
      inventory_entry_snapshot_id: 'SNAP-001',
    }

    render(<ShipmentPage data={{ ...data, shipments: [dueShipment, enteredShipment] }} reload={vi.fn(async () => undefined)} />)

    const dueRow = screen.getByRole('row', { name: /SHIP-DUE/ })
    expect(dueRow).toHaveClass('table-row--arrival-alert')
    expect(within(dueRow).getByText(/已到仓.*是否.*手动入库/)).toHaveClass('shipment-arrival-prompt')
    expect(within(dueRow).queryByText('已录入库存')).not.toBeInTheDocument()

    const enteredRow = screen.getByRole('row', { name: /SHIP-ENTERED/ })
    expect(enteredRow).toHaveClass('table-row--arrival-alert')
    expect(within(enteredRow).queryByText(/是否.*手动入库/)).not.toBeInTheDocument()
    expect(within(enteredRow).getByText('已录入')).toHaveClass('shipment-inventory-entered')
  })

  it('opens the shipment action menu at the mouse click position and opens the edit modal from it', async () => {
    const user = userEvent.setup()

    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    fireEvent.click(within(shipmentRow).getByText('土维艺起酥油'), { clientX: 260, clientY: 180 })

    const actionMenu = await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })
    await waitFor(() => {
      expect(numericStylePx(actionMenu, 'left')).toBe(260)
      expect(numericStylePx(actionMenu, 'top')).toBeGreaterThanOrEqual(180)
      expect(numericStylePx(actionMenu, 'top')).toBeLessThan(200)
    })
    expect(actionMenu).toHaveAttribute('data-placement', 'bottom-start')
    expect(within(actionMenu).getByRole('button', { name: '直接录入库存' })).toBeInTheDocument()
    expect(within(actionMenu).getByRole('button', { name: '编辑' })).toBeInTheDocument()
    expect(within(actionMenu).getByRole('button', { name: '删除' })).toBeInTheDocument()

    await user.click(within(actionMenu).getByRole('button', { name: '编辑' }))

    expect(await screen.findByRole('dialog', { name: '编辑船期安排' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '船期 SHIP-001 操作' })).not.toBeInTheDocument()
    await new Promise<void>((resolve) => {
      window.setTimeout(() => resolve(), 0)
    })
    expect(shipmentRow).not.toHaveFocus()
  })

  it('does not open the shipment action menu when clicking the row checkbox', async () => {
    const user = userEvent.setup()
    const shipments = [
      shipment,
      buildShipment({ id: 'SHIP-002', shipment_code: 'SHIP-002', quantity_ton: '40.000' }),
    ]

    render(<ShipmentPage data={{ ...data, shipments }} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('checkbox', { name: '选择船期安排 SHIP-001' }))

    expect(screen.getByText('已选择 1 / 2 条')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '船期 SHIP-001 操作' })).not.toBeInTheDocument()
  })

  it('moves focus into the shipment action menu from keyboard and restores it on Escape', async () => {
    const user = userEvent.setup()

    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    expect(shipmentRow).toHaveAttribute('aria-haspopup', 'dialog')
    expect(shipmentRow).toHaveAttribute('aria-expanded', 'false')
    stubRect(shipmentRow, { left: 80, top: 100, right: 480, bottom: 132, width: 400, height: 32 })
    shipmentRow.focus()

    await user.keyboard('{Enter}')

    const actionMenu = await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })
    expect(shipmentRow).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => {
      expect(numericStylePx(actionMenu, 'left')).toBeGreaterThanOrEqual(80)
      expect(numericStylePx(actionMenu, 'left')).toBeLessThanOrEqual(480)
      expect(numericStylePx(actionMenu, 'top')).toBeGreaterThanOrEqual(132)
    })
    expect(actionMenu).toHaveAttribute('data-placement', 'bottom-end')
    await waitFor(() => {
      expect(within(actionMenu).getByRole('button', { name: '直接录入库存' })).toHaveFocus()
    })

    await user.keyboard('{Escape}')

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '船期 SHIP-001 操作' })).not.toBeInTheDocument()
    })
    expect(shipmentRow).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => {
      expect(shipmentRow).toHaveFocus()
    })
  })

  it('cancels queued row focus restore before opening the edit modal from a reopened shipment action menu', async () => {
    const user = userEvent.setup()

    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    expect(await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '船期 SHIP-001 操作' })).not.toBeInTheDocument()

    fireEvent.click(within(shipmentRow).getByText('土维艺起酥油'))
    const reopenedActionMenu = screen.getByRole('dialog', { name: '船期 SHIP-001 操作' })
    fireEvent.click(within(reopenedActionMenu).getByRole('button', { name: '编辑' }))

    const editDialog = screen.getByRole('dialog', { name: '编辑船期安排' })
    const etaInput = within(editDialog).getByLabelText('预计到港日期')
    etaInput.focus()
    expect(etaInput).toHaveFocus()

    await new Promise<void>((resolve) => {
      window.setTimeout(() => resolve(), 0)
    })

    expect(etaInput).toHaveFocus()
    expect(shipmentRow).not.toHaveFocus()
    expect(editDialog).toBeInTheDocument()
  })

  it('closes the shipment action menu when clicking outside and restores row focus', async () => {
    const user = userEvent.setup()

    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    expect(await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })).toBeInTheDocument()

    await user.click(screen.getByText('即将入仓'))

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '船期 SHIP-001 操作' })).not.toBeInTheDocument()
    })
    await waitFor(() => {
      expect(shipmentRow).toHaveFocus()
    })
  })

  it('toggles the shipment action menu closed when clicking the same row again', async () => {
    const user = userEvent.setup()

    render(<ShipmentPage data={data} reload={vi.fn(async () => undefined)} />)

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    expect(await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })).toBeInTheDocument()
    expect(shipmentRow).toHaveAttribute('aria-expanded', 'true')

    await user.click(within(shipmentRow).getByText('土维艺起酥油'))

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '船期 SHIP-001 操作' })).not.toBeInTheDocument()
    })
    expect(shipmentRow).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => {
      expect(shipmentRow).toHaveFocus()
    })
  })

  it('disables shipment inventory menu actions while the inventory request is busy', async () => {
    let resolveEnterInventory: (() => void) | undefined
    let resolveUndoInventory: (() => void) | undefined
    const fetchMock = vi.fn((url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes('/api/shipments/SHIP-001/enter-inventory')) {
        return new Promise<Response>((resolve) => {
          resolveEnterInventory = () => resolve(new Response(JSON.stringify({ row: {} }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }))
        })
      }
      if (href.includes('/api/shipments/SHIP-001/undo-inventory-entry')) {
        return new Promise<Response>((resolve) => {
          resolveUndoInventory = () => resolve(new Response(JSON.stringify({ row: {} }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }))
        })
      }
      return Promise.resolve(new Response(JSON.stringify({ row: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const enteredShipment: ShipmentRow & {
      inventory_entered_at: string
      inventory_entered_by: string
      inventory_entry_snapshot_id: string
    } = {
      ...shipment,
      inventory_entered_at: '2026-05-30T08:00:00.000Z',
      inventory_entered_by: 'USER-001',
      inventory_entry_snapshot_id: 'SNAP-001',
    }

    const { unmount } = render(<ShipmentPage data={data} reload={reload} />)

    let shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    let actionMenu = await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })
    await user.click(within(actionMenu).getByRole('button', { name: '直接录入库存' }))
    await user.click(within(await screen.findByRole('dialog', { name: '确认直接录入库存' })).getByRole('button', { name: '确认录入' }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/shipments/SHIP-001/enter-inventory', expect.anything())
    })

    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    actionMenu = await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })
    expect(within(actionMenu).getByRole('button', { name: '直接录入库存' })).toBeDisabled()
    resolveEnterInventory?.()
    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1)
    })
    unmount()

    render(<ShipmentPage data={{ ...data, shipments: [enteredShipment] }} reload={reload} />)

    shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    actionMenu = await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })
    await user.click(within(actionMenu).getByRole('button', { name: '撤销录入' }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/shipments/SHIP-001/undo-inventory-entry', expect.anything())
    })
    await waitFor(() => {
      expect(shipmentRow).toHaveFocus()
    })

    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    actionMenu = await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })
    expect(within(actionMenu).getByRole('button', { name: '撤销录入' })).toBeDisabled()
    resolveUndoInventory?.()
    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(2)
    })
  })

  it('does not enable row action menus when edit and inventory permissions are both disabled', async () => {
    const user = userEvent.setup()

    render(
      <ShipmentPage
        data={data}
        reload={vi.fn(async () => undefined)}
        canEdit={false}
        canEnterInventory={false}
      />,
    )

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    expect(shipmentRow).not.toHaveClass('data-table-row--clickable')

    await user.click(within(shipmentRow).getByText('土维艺起酥油'))

    expect(screen.queryByRole('dialog', { name: '船期 SHIP-001 操作' })).not.toBeInTheDocument()
  })

  it('opens the history shipment action menu with only move-out and edit actions', async () => {
    const user = userEvent.setup()
    const historicalShipment = buildShipment({
      id: 'SHIP-HISTORY',
      expected_warehouse_date: '2000-01-02',
      expected_available_date: '2000-01-02',
      inventory_reminder_notified_at: '2000-01-03T00:00:00.000Z',
    })

    render(<ShipmentPage data={{ ...data, shipments: [historicalShipment] }} reload={vi.fn(async () => undefined)} />)

    await user.click(screen.getByRole('button', { name: /历史船期/ }))
    const historyRow = screen.getByRole('row', { name: /SHIP-HISTORY/ })
    await user.click(within(historyRow).getByText('土维艺起酥油'))

    const actionMenu = await screen.findByRole('dialog', { name: '船期 SHIP-HISTORY 操作' })
    expect(within(actionMenu).getByRole('button', { name: '移出历史' })).toBeInTheDocument()
    expect(within(actionMenu).getByRole('button', { name: '编辑' })).toBeInTheDocument()
    expect(within(actionMenu).queryByRole('button', { name: '删除' })).not.toBeInTheDocument()
    expect(within(actionMenu).queryByRole('button', { name: '直接录入库存' })).not.toBeInTheDocument()
    expect(within(actionMenu).queryByRole('button', { name: '撤销录入' })).not.toBeInTheDocument()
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

    await user.click(screen.getByRole('button', { name: '上传船期数据' }))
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
      quantity_ton: '362.880',
      expected_warehouse_date: '2000-01-02',
      expected_available_date: '2000-01-02',
    }

    render(<ShipmentPage data={{ ...data, shipments: [dueShipment] }} reload={reload} />)

    const banner = screen.getByRole('status', { name: '入仓可发货提醒' })
    expect(screen.queryByRole('dialog', { name: '入仓可发货提醒' })).not.toBeInTheDocument()
    expect(banner).toHaveTextContent('供应 SHIP-001 的货物已到达上海仓，请立即通知库存管理员更新库存')
    expect(banner).toHaveTextContent('362.88 吨')
    expect(banner).not.toHaveTextContent('363 吨')
    expect(within(banner).getByRole('button', { name: '确认到货' })).toHaveClass('primary-button')
    expect(within(banner).getByRole('button', { name: '知道了，暂不处理' })).toHaveClass('secondary-button')

    await user.click(within(banner).getByRole('button', { name: '知道了，暂不处理' }))

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('status', { name: '入仓可发货提醒' })).not.toBeInTheDocument()
  })

  it('acknowledges due shipment reminders and moves acknowledged inbound rows into history', async () => {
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

    await user.click(screen.getByRole('button', { name: '确认到货' }))

    expect(fetchMock).toHaveBeenCalledWith('/api/shipments/SHIP-001/inventory-reminder/notify', {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(reload).toHaveBeenCalledTimes(1)

    rerender(<ShipmentPage data={{ ...data, shipments: [acknowledgedShipment] }} reload={reload} />)

    expect(screen.queryByRole('status', { name: '入仓可发货提醒' })).not.toBeInTheDocument()
    expect(screen.queryByRole('row', { name: /SHIP-001.*土维艺起酥油/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /历史船期/ }))
    expect(screen.getByRole('row', { name: /SHIP-001.*土维艺起酥油/ })).toHaveClass('data-row--muted')
  })

  it('confirms before entering a shipment row into inventory through the shipment transaction endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ row: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const toastMessages: string[] = []
    window.addEventListener('stoka:toast', ((event: CustomEvent<{ message: string }>) => {
      toastMessages.push(event.detail.message)
    }) as EventListener)
    const enteredShipment: ShipmentRow & {
      inventory_entered_at: string
      inventory_entered_by: string
      inventory_entry_snapshot_id: string
    } = {
      ...shipment,
      inventory_entered_at: '2026-05-30T08:00:00.000Z',
      inventory_entered_by: 'USER-001',
      inventory_entry_snapshot_id: 'SNAP-001',
    }

    const { rerender } = render(<ShipmentPage data={data} reload={reload} />)

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    const actionMenu = await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })
    await user.click(within(actionMenu).getByRole('button', { name: '直接录入库存' }))

    const cancelDialog = await screen.findByRole('dialog', { name: '确认直接录入库存' })
    expect(within(cancelDialog).getByText('将把 80.00 吨 土维艺起酥油 录入 上海仓 库存，并把该船期归档到历史船期。')).toBeInTheDocument()
    await user.click(within(cancelDialog).getByRole('button', { name: '取消' }))
    expect(fetchMock).not.toHaveBeenCalled()

    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    await user.click(within(await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })).getByRole('button', { name: '直接录入库存' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '确认直接录入库存' })
    await waitFor(() => {
      expect(within(confirmDialog).getByRole('button', { name: '确认录入' })).toHaveFocus()
    })
    await user.click(within(confirmDialog).getByRole('button', { name: '确认录入' }))

    expect(fetchMock).toHaveBeenCalledWith('/api/shipments/SHIP-001/enter-inventory', {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(reload).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(toastMessages).toContain('已录入库存并归档到历史船期'))

    rerender(<ShipmentPage data={{ ...data, shipments: [enteredShipment] }} reload={reload} />)

    const updatedShipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    expect(within(updatedShipmentRow).getByText('已录入')).toBeInTheDocument()
    await user.click(within(updatedShipmentRow).getByText('土维艺起酥油'))
    expect(within(await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })).getByRole('button', { name: '撤销录入' })).toBeInTheDocument()
  })

  it('undoes shipment inventory entry through the shipment transaction endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ row: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const toastMessages: string[] = []
    window.addEventListener('stoka:toast', ((event: CustomEvent<{ message: string }>) => {
      toastMessages.push(event.detail.message)
    }) as EventListener)
    const enteredShipment: ShipmentRow & {
      inventory_entered_at: string
      inventory_entered_by: string
      inventory_entry_snapshot_id: string
    } = {
      ...shipment,
      inventory_entered_at: '2026-05-30T08:00:00.000Z',
      inventory_entered_by: 'USER-001',
      inventory_entry_snapshot_id: 'SNAP-001',
    }

    render(<ShipmentPage data={{ ...data, shipments: [enteredShipment] }} reload={reload} />)

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    expect(within(shipmentRow).getByText('已录入')).toBeInTheDocument()
    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    await user.click(within(await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })).getByRole('button', { name: '撤销录入' }))

    expect(fetchMock).toHaveBeenCalledWith('/api/shipments/SHIP-001/undo-inventory-entry', {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(reload).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(toastMessages).toContain('已撤销船期库存录入'))
  })

  it('shows the backend error when direct shipment inventory entry fails', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ message: '该库存已被后续调整覆盖，请先手动核对后再录入' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const toastMessages: string[] = []
    window.addEventListener('stoka:toast', ((event: CustomEvent<{ message: string }>) => {
      toastMessages.push(event.detail.message)
    }) as EventListener)

    render(<ShipmentPage data={data} reload={reload} />)

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    await user.click(within(await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })).getByRole('button', { name: '直接录入库存' }))
    await user.click(within(await screen.findByRole('dialog', { name: '确认直接录入库存' })).getByRole('button', { name: '确认录入' }))

    await waitFor(() => expect(toastMessages).toContain('该库存已被后续调整覆盖，请先手动核对后再录入'))
    expect(reload).not.toHaveBeenCalled()
  })

  it('keeps shipment edit controls visible while hiding inventory-entry controls without inventory permission', () => {
    const enteredShipment: ShipmentRow & {
      inventory_entered_at: string
      inventory_entered_by: string
      inventory_entry_snapshot_id: string
    } = {
      ...shipment,
      inventory_entered_at: '2026-05-30T08:00:00.000Z',
      inventory_entered_by: 'USER-001',
      inventory_entry_snapshot_id: 'SNAP-001',
    }

    render(<ShipmentPage data={{ ...data, shipments: [enteredShipment] }} reload={vi.fn(async () => undefined)} canEdit canEnterInventory={false} />)

    const shipmentRow = screen.getByRole('row', { name: /SHIP-001/ })
    expect(within(shipmentRow).getByText('已录入')).toBeInTheDocument()
    fireEvent.click(within(shipmentRow).getByText('土维艺起酥油'))
    const actionMenu = screen.getByRole('dialog', { name: '船期 SHIP-001 操作' })
    expect(within(actionMenu).getByRole('button', { name: '编辑' })).toBeInTheDocument()
    expect(within(actionMenu).getByRole('button', { name: '删除' })).toBeInTheDocument()
    expect(within(shipmentRow).queryByRole('button', { name: '直接录入库存' })).not.toBeInTheDocument()
    expect(within(shipmentRow).queryByRole('button', { name: '撤销录入' })).not.toBeInTheDocument()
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
    await user.click(within(shipmentRow).getByText('土维艺起酥油'))
    await user.click(within(await screen.findByRole('dialog', { name: '船期 SHIP-001 操作' })).getByRole('button', { name: '删除' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '确认删除船期安排' })
    expect(within(confirmDialog).getByText('确认删除这条船期安排记录？')).toBeInTheDocument()
    await user.click(within(confirmDialog).getByRole('button', { name: '删除记录' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/shipments/SHIP-001', {
        method: 'DELETE',
        credentials: 'include',
        headers: { Accept: 'application/json' },
      })
    })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: '确认删除船期安排' })).not.toBeInTheDocument()
  })

  it('moves a history shipment back to the current list after confirmation', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ row: { id: 'SHIP-HISTORY' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const toastMessages: string[] = []
    window.addEventListener('stoka:toast', ((event: CustomEvent<{ message: string }>) => {
      toastMessages.push(event.detail.message)
    }) as EventListener)
    const historicalShipment = {
      ...buildShipment({
        id: 'SHIP-HISTORY',
        expected_warehouse_date: '2000-01-02',
        expected_available_date: '2000-01-02',
      }),
      inventory_entered_at: '2000-01-03T00:00:00.000Z',
      inventory_entry_snapshot_id: 'SNAP-001',
      inventory_reminder_notified_at: '2000-01-03T00:00:00.000Z',
    }

    render(<ShipmentPage data={{ ...data, shipments: [historicalShipment] }} reload={reload} />)

    await user.click(screen.getByRole('button', { name: /历史船期/ }))
    const historyRow = screen.getByRole('row', { name: /SHIP-HISTORY/ })
    await user.click(within(historyRow).getByText('土维艺起酥油'))
    await user.click(within(await screen.findByRole('dialog', { name: '船期 SHIP-HISTORY 操作' })).getByRole('button', { name: '移出历史' }))

    const confirmDialog = await screen.findByRole('dialog', { name: '确认移出历史船期' })
    expect(within(confirmDialog).getByText('将把该船期移回当前列表；若已录入库存，同时从 上海仓 回减 80.00 吨库存。')).toBeInTheDocument()
    await user.click(within(confirmDialog).getByRole('button', { name: '移出历史' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/shipments/SHIP-HISTORY/remove-from-history', {
        method: 'POST',
        credentials: 'include',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: '{}',
      })
    })
    expect(reload).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(toastMessages).toContain('已将船期移回当前列表'))
  })

  it('shows the backend error when moving a history shipment fails', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ message: '已月结锁账，不能移出历史船期' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    const toastMessages: string[] = []
    window.addEventListener('stoka:toast', ((event: CustomEvent<{ message: string }>) => {
      toastMessages.push(event.detail.message)
    }) as EventListener)
    const historicalShipment = {
      ...buildShipment({
        id: 'SHIP-HISTORY',
        expected_warehouse_date: '2000-01-02',
        expected_available_date: '2000-01-02',
      }),
      inventory_reminder_notified_at: '2000-01-03T00:00:00.000Z',
    }

    render(<ShipmentPage data={{ ...data, shipments: [historicalShipment] }} reload={reload} />)

    await user.click(screen.getByRole('button', { name: /历史船期/ }))
    const historyRow = screen.getByRole('row', { name: /SHIP-HISTORY/ })
    await user.click(within(historyRow).getByText('土维艺起酥油'))
    await user.click(within(await screen.findByRole('dialog', { name: '船期 SHIP-HISTORY 操作' })).getByRole('button', { name: '移出历史' }))
    await user.click(within(await screen.findByRole('dialog', { name: '确认移出历史船期' })).getByRole('button', { name: '移出历史' }))

    await waitFor(() => expect(toastMessages).toContain('已月结锁账，不能移出历史船期'))
    expect(reload).not.toHaveBeenCalled()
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
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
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
    expect(screen.queryByRole('button', { name: '上传船期数据' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下载船期模板' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下载模板' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传数据' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增船期安排' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '入仓可发货提醒' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '清除筛选' })).toBeInTheDocument()
  })
})
