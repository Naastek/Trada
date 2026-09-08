// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type ShipmentRow } from '../../types'
import { InventoryPage } from './InventoryPage'
import { defaultInventoryEffectiveDate } from './inventoryEffectiveDate'
import { InventoryTransitImportModal } from './InventoryTransitImportModal'

const shipment: ShipmentRow = {
  id: 'SHIPLINE-001', snapshot_id: 'SHIPSNAP-001', product_id: 'SKU-001', target_warehouse_id: 'WH-001', quantity_ton: '80.000',
  schedule_year: 2026, schedule_week: 36, available_date: '2026-09-06', product_name: '土维艺起酥油', warehouse_name: '上海仓', snapshot_date: '2026-09-01',
}

const data: AppData = {
  ...emptyData,
  products: [{ id: 'SKU-001', product_code: 'SKU-001', product_name: '土维艺起酥油', product_family: '起酥油', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' }],
  warehouses: [{ id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '星双耀港口大仓', status: 'active' }],
  inventories: [{ id: 'INV-001', warehouse_id: 'WH-001', product_id: 'SKU-001', on_hand_qty_ton: '100.000', available_qty_ton: '65.000', allocated_qty_ton: '20.000', frozen_qty_ton: '5.000', safety_stock_qty_ton: '10.000', daily_consumption_ton: '3.000', runway_days: '21.7', balance_date: '2026-09-01', update_source: 'manual', update_time: '2026-09-02T08:00:00.000Z', status: 'normal', warehouse_name: '上海仓', product_name: '土维艺起酥油' }],
  shipments: [shipment],
}

const preview = {
  summary: { totalRows: 20, updateRows: 1, arrivalRows: 2, zeroRows: 1, zeroCells: 4, errorRows: 0, replacedRows: 3, totalInventoryTon: '100.000', totalTransitTon: '120.000' },
  inventoryRows: [], transitRows: [], errors: [], confirmationToken: 'preview-token', snapshotDate: '2026-09-01', scheduleYear: 2026, templateName: '库存与在途模板',
}

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function installFetch(overrides: { preview?: unknown } = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    void _init
    const url = String(input)
    if (url.includes('/api/shipments/snapshots')) return json({ rows: [{ id: 'SHIPSNAP-001', snapshot_date: '2026-09-01', schedule_year: 2026, template_name: '库存与在途模板', is_current: true, line_count: 1, total_quantity_ton: '80.000' }] })
    if (url.includes('/api/inventory-transit/import/templates')) return json({ rows: [{ id: 'TEMPLATE-001', name: '库存与在途模板', isDefault: true }] })
    if (url.includes('/api/inventory-transit/import/preview')) return json(overrides.preview ?? preview)
    if (url.includes('/api/inventory-transit/import/confirm')) return json({ inventory: { summary: { updateRows: 1, zeroRows: 1 } }, transit: { snapshotId: 'SHIPSNAP-002', importedRows: 2, totalQuantityTon: '120.000' }, calculation: {} })
    return json({ rows: [] })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('InventoryPage', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('refreshes the default date and arrival year when reopening after Shanghai midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T15:59:59Z'))
    installFetch()
    const props = { onClose: vi.fn(), onCompleted: vi.fn(), reload: async () => undefined }
    const view = render(<InventoryTransitImportModal open {...props} />)
    expect(screen.getByLabelText('库存有效日期')).toHaveValue('2025-12-31')
    expect(screen.getByLabelText('计划年份')).toHaveValue(2025)
    fireEvent.change(screen.getByLabelText('库存有效日期'), { target: { value: '2025-09-02' } })
    view.rerender(<InventoryTransitImportModal open={false} {...props} />)
    vi.setSystemTime(new Date('2026-01-01T16:00:00Z'))
    view.rerender(<InventoryTransitImportModal open {...props} />)
    expect(screen.getByLabelText('库存有效日期')).toHaveValue('2026-01-01')
    expect(screen.getByLabelText('计划年份')).toHaveValue(2026)
    await waitFor(() => expect(screen.getByLabelText('导入模板')).toBeEnabled())
  })

  it('shows current inventory and weekly arrivals together, with Sunday availability', async () => {
    installFetch()
    render(<InventoryPage data={data} reload={async () => undefined} canUploadInventoryTransit />)

    expect(screen.getByRole('heading', { name: '库存与在途' })).toHaveClass('sr-only')
    expect(screen.getByRole('group', { name: '库存与在途概览' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '库存有效日期' })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /上海仓.*土维艺起酥油.*2026\/09\/01.*2026\/09\/02/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '周度到港' })).toBeInTheDocument()
    expect(await screen.findByRole('row', { name: /土维艺起酥油.*上海仓.*2026 年第 36 周.*2026\/09\/06.*80/ })).toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: '库存表' })).getByRole('row', { name: /筛选结果合计/ })).toHaveTextContent('100')
    expect(within(screen.getByRole('table', { name: '周度到港表' })).getByRole('row', { name: /筛选结果合计/ })).toHaveTextContent('80')
    expect(screen.queryByText(/Sheet 名/)).not.toBeInTheDocument()
    expect(screen.queryByText('船期默认天数')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传库存数据' })).not.toBeInTheDocument()
  })

  it('consolidates inventory totals and explains allocations and frozen stock', async () => {
    installFetch()
    const fixture = { ...data, inventories: [{ ...data.inventories[0], available_qty_ton: '75.000' }] }
    render(<InventoryPage data={fixture} reload={async () => undefined} />)
    const overview = screen.getByRole('group', { name: '库存与在途概览' })
    expect(within(overview).getByRole('button', { name: /当前库存/ })).toHaveTextContent('100 吨')
    expect(overview).toHaveTextContent('可用 75 吨')
    expect(within(overview).queryByRole('button', { name: /^可用库存|^账面库存/ })).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '冻结' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /可用库存/ })).toBeInTheDocument()
  })

  it('keeps a single total when all inventory is available', () => {
    installFetch()
    const fixture = { ...data, inventories: [{ ...data.inventories[0], available_qty_ton: '100.000', allocated_qty_ton: '0.000', frozen_qty_ton: '0.000' }] }
    render(<InventoryPage data={fixture} reload={async () => undefined} />)
    const overview = screen.getByRole('group', { name: '库存与在途概览' })
    expect(overview.querySelectorAll('.trada-dynamic-summary__metric')).toHaveLength(3)
    expect(overview).toHaveTextContent('可用 100 吨')
  })

  it('omits the inbound summary and its unavailable scroll action without transit permission', () => {
    installFetch()
    render(<InventoryPage data={data} reload={async () => undefined} canReadTransit={false} />)

    const overview = screen.getByRole('group', { name: '库存与在途概览' })
    expect(within(overview).queryByRole('button', { name: /本周预计入仓/ })).not.toBeInTheDocument()
    expect(within(overview).queryByText('不适用')).not.toBeInTheDocument()
  })

  it('binds the combined file and fields to preview, invalidates the token, then confirms a full replacement', async () => {
    const fetchMock = installFetch()
    const reload = vi.fn(async () => undefined)
    const user = userEvent.setup()
    render(<InventoryPage data={data} reload={reload} canUploadInventoryTransit />)

    await user.click(screen.getByRole('button', { name: '上传库存与在途' }))
    const dialog = await screen.findByRole('dialog', { name: '上传库存与在途数据' })
    expect(dialog).not.toHaveTextContent('选择后自动预检')
    await user.click(within(dialog).getByRole('button', { name: '库存与在途导入说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('选择后自动预检，确认后才更新库存与本期在途')
    await user.keyboard('{Escape}')
    expect(within(dialog).getByLabelText('库存有效日期')).toHaveValue(defaultInventoryEffectiveDate())
    expect(within(dialog).getByRole('button', { name: '确认同步库存与在途' })).toBeDisabled()
    const file = new File(['xlsx'], '库存与在途明细.xlsx')
    await user.upload(within(dialog).getByLabelText('已填写库存与在途数据文件'), file)
    fireEvent.change(within(dialog).getByLabelText('库存有效日期'), { target: { value: '2026-09-01' } })
    fireEvent.change(within(dialog).getByLabelText('计划年份'), { target: { value: '2026' } })
    expect(within(dialog).queryByRole('button', { name: '预检库存与在途数据' })).not.toBeInTheDocument()
    await screen.findByText('库存更新：')

    const previewCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/inventory-transit/import/preview'))
    const body = previewCalls.at(-1)?.[1]?.body as FormData
    expect(body.get('file')).toBe(file)
    expect(body.get('templateId')).toBe('TEMPLATE-001')
    expect(body.get('snapshotDate')).toBe('2026-09-01')
    expect(body.get('scheduleYear')).toBe('2026')
    expect(within(dialog).getByRole('button', { name: '确认同步库存与在途' })).toBeEnabled()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/inventory-transit/import/confirm'))).toBe(false)

    fireEvent.change(within(dialog).getByLabelText('计划年份'), { target: { value: '2027' } })
    expect(within(dialog).getByRole('button', { name: '确认同步库存与在途' })).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('计划年份'), { target: { value: '2026' } })
    await screen.findByText('替换旧在途：')
    await user.click(within(dialog).getByRole('button', { name: '确认同步库存与在途' }))
    const confirmation = await screen.findByRole('dialog', { name: '确认同步库存与在途快照' })
    expect(confirmation).toHaveTextContent('库存有效日期：2026-09-01')
    expect(confirmation).toHaveTextContent('整体替换当前快照')
    expect(confirmation).toHaveTextContent('不会在旧库存或旧在途记录上追加数据')
    await user.click(within(confirmation).getByRole('button', { name: '确认同步' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/inventory-transit/import/confirm'), expect.objectContaining({ headers: expect.objectContaining({ 'X-Import-Preview-Token': 'preview-token' }) })))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('shows only the authorized transit section for a read-only transit user', async () => {
    installFetch()
    render(<InventoryPage data={data} reload={async () => undefined} canEdit={false} canReadInventory={false} canReadTransit canUploadInventoryTransit={false} />)

    expect(screen.queryByRole('group', { name: '库存与在途概览' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '周度到港' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传库存与在途' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '管理导入模板' })).not.toBeInTheDocument()
  })
})
