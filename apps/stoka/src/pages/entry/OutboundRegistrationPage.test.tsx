// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type OutboundLogRow } from '../../types'
import { OutboundRegistrationPage } from './OutboundRegistrationPage'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const outboundRow: OutboundLogRow = {
  id: 'OUT-001',
  customerId: 'CUST-001',
  dcId: 'DC-001',
  warehouseId: 'WH-001',
  productId: 'SKU-001',
  inventoryId: 'INV-001',
  demandId: 'DEM-001',
  quantityTon: '12.000',
  pickupDate: '2026-05-05',
  status: 'posted',
  createdBy: 'USER-PLANNER',
  createdAt: new Date().toISOString(),
  undoneBy: null,
  undoneAt: null,
  remark: null,
}

const data: AppData = {
  ...emptyData,
  customers: [{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀', demand_mode: 'estimated_precise', default_forecast_method: null }],
  dcs: [{ id: 'DC-001', customer_id: 'CUST-001', dc_code: 'DC-001', dc_name: '华东 DC', region: '华东', safety_stock_ratio: '0', demand_split_ratio: '100', status: 'active' }],
  products: [{ id: 'SKU-001', product_code: 'SKU-001', product_name: '土维艺起酥油', product_family: '起酥油', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '10', shelf_life_days: null, min_production_qty: null, status: 'active' }],
  bindings: [{ id: 'PCB-001', customer_id: 'CUST-001', product_id: 'SKU-001' }],
  warehouses: [{ id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '星双耀港口大仓', status: 'active' }],
  inventories: [{
    id: 'INV-001',
    warehouse_id: 'WH-001',
    product_id: 'SKU-001',
    on_hand_qty_ton: '100.000',
    available_qty_ton: '88.000',
    allocated_qty_ton: '0.000',
    frozen_qty_ton: '0.000',
    safety_stock_qty_ton: '0.000',
    daily_consumption_ton: '0.000',
    runway_days: null,
    update_source: 'manual',
    update_time: '2026-05-05T10:00:00+08:00',
    status: 'normal',
    warehouse_name: '上海仓',
    product_name: '土维艺起酥油',
  }],
}

describe('OutboundRegistrationPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('requires ConfirmDialog text before posting undo', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/outbound/OUT-001/undo') && init?.method === 'POST') {
        return jsonResponse({ row: { ...outboundRow, status: 'undone' } })
      }
      if (href.endsWith('/api/outbound')) {
        return jsonResponse({ rows: [outboundRow] })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    const recalculate = vi.fn(async () => undefined)

    render(<OutboundRegistrationPage data={data} reload={reload} onRecalculate={recalculate} />)

    await user.click(await screen.findByRole('button', { name: /撤销/ }))
    const confirmButton = screen.getByRole('button', { name: '撤销出库' })
    expect(confirmButton).toBeDisabled()
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/api/outbound/OUT-001/undo'), expect.anything())

    await user.type(screen.getByLabelText('输入"确认"后确认'), '确认')
    expect(confirmButton).toBeEnabled()
    await user.click(confirmButton)

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/outbound/OUT-001/undo'), expect.objectContaining({ method: 'POST' }))
    })
    expect(recalculate).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('blocks submit when requested quantity exceeds available stock', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.endsWith('/api/outbound')) return jsonResponse({ rows: [] })
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<OutboundRegistrationPage data={data} reload={async () => undefined} onRecalculate={async () => undefined} />)

    await user.selectOptions(screen.getByLabelText('客户 DC'), 'DC-001')
    await user.selectOptions(screen.getByLabelText('SKU'), 'SKU-001')
    await user.selectOptions(screen.getByLabelText('港口大仓'), 'WH-001')
    await user.type(screen.getByLabelText('出库吨数'), '99')

    expect(screen.getByText('库存不足，当前 88 吨，需 99 吨')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '登记出库' })).toBeDisabled()
  })

  it('shows the undo window message for stale outbound rows', async () => {
    const staleRow = {
      ...outboundRow,
      id: 'OUT-STALE',
      createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
    }
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.endsWith('/api/outbound')) return jsonResponse({ rows: [staleRow] })
      return jsonResponse({ rows: [] })
    }))

    render(<OutboundRegistrationPage data={data} reload={async () => undefined} onRecalculate={async () => undefined} />)

    expect(await screen.findByText('已超撤销窗口，请联系管理员')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /撤销/ })).not.toBeInTheDocument()
  })
})
