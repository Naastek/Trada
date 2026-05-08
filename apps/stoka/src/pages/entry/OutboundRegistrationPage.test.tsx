// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type ActualPickupRow, type AppData } from '../../types'
import { downloadXlsx } from '../../api/client'
import { STOKA_TOAST_EVENT } from '../../components/toastEvents'
import { OutboundRegistrationPage } from './OutboundRegistrationPage'

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    downloadXlsx: vi.fn(async () => undefined),
  }
})

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const pickupRow: ActualPickupRow = {
  id: 'PICKUP-001',
  customerId: 'CUST-001',
  warehouseId: 'WH-001',
  productId: 'SKU-001',
  outboundDate: '2026-05-05',
  qtyTon: '12.000',
  boxQty: 120,
  status: 'posted',
  source: 'manual',
  createdBy: 'USER-PLANNER',
  createdAt: new Date().toISOString(),
  cancelledBy: null,
  cancelledAt: null,
  remark: null,
}

const data: AppData = {
  ...emptyData,
  customers: [{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' }],
  products: [{ id: 'SKU-001', product_code: 'SKU-001', product_name: '土维艺起酥油', product_family: '起酥油', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' }],
  bindings: [{ id: 'PCB-001', customer_id: 'CUST-001', product_id: 'SKU-001' }],
  warehouses: [{ id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '星双耀港口大仓', status: 'active' }],
  actualPickups: [pickupRow],
}

describe('OutboundRegistrationPage', () => {
  afterEach(() => {
    vi.mocked(downloadXlsx).mockClear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('checks actual pickup feasibility against the selected warehouse', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/actual-pickups/feasibility') && init?.method === 'POST') {
        return jsonResponse({
          canSave: false,
          warehouseId: 'WH-001',
          requestedQtyTon: '99.000',
          availableQtyTon: '88.000',
          shortageQtyTon: '11.000',
          currentStockQtyTon: '88.000',
          inboundBeforeOutboundQtyTon: '0.000',
          alreadyPostedPickupQtyTon: '0.000',
        })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const toastPromise = new Promise<CustomEvent<{ message: string; tone?: string }>>((resolve) => {
      window.addEventListener(STOKA_TOAST_EVENT, (event) => resolve(event as CustomEvent<{ message: string; tone?: string }>), { once: true })
    })

    render(<OutboundRegistrationPage data={data} reload={async () => undefined} onRecalculate={async () => undefined} />)

    await user.selectOptions(screen.getByLabelText('港口大仓'), 'WH-001')
    await user.selectOptions(screen.getByLabelText('SKU'), 'SKU-001')
    await user.type(screen.getByLabelText('提货吨数'), '99')
    await user.click(screen.getByRole('button', { name: '校验库存' }))

    await expect(toastPromise).resolves.toMatchObject({
      detail: { message: '库存不足，请先手动调拨或修改大仓库存', tone: 'error' },
    })
    expect(screen.queryByText('库存不足，请先手动调拨或修改大仓库存')).not.toBeInTheDocument()
    expect(screen.getByText(/可用 88 吨，缺口 11 吨/)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/actual-pickups/feasibility'), expect.objectContaining({ method: 'POST' }))
  })

  it('saves actual pickup through the new calculation-only endpoint', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.endsWith('/api/actual-pickups') && init?.method === 'POST') {
        return jsonResponse({ row: pickupRow }, 201)
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const reload = vi.fn(async () => undefined)
    const recalculate = vi.fn(async () => undefined)

    render(<OutboundRegistrationPage data={data} reload={reload} onRecalculate={recalculate} />)

    await user.selectOptions(screen.getByLabelText('港口大仓'), 'WH-001')
    await user.selectOptions(screen.getByLabelText('SKU'), 'SKU-001')
    await user.type(screen.getByLabelText('提货吨数'), '12')
    await user.click(screen.getByRole('button', { name: '保存实际提货' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/actual-pickups'), expect.objectContaining({ method: 'POST' }))
    })
    expect(recalculate).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('shows saved actual pickup rows', () => {
    render(<OutboundRegistrationPage data={data} reload={async () => undefined} onRecalculate={async () => undefined} />)

    expect(screen.getByText('2026-05-05')).toBeInTheDocument()
    expect(screen.getAllByText('上海仓').length).toBeGreaterThan(0)
    expect(screen.getByText('120')).toBeInTheDocument()
  })

  it('moves actual pickup template actions into the entry panel and uses a segmented customer selector', async () => {
    const user = userEvent.setup()
    const twoCustomerData: AppData = {
      ...data,
      customers: [
        ...data.customers,
        { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
      ],
      bindings: [
        ...data.bindings,
        { id: 'PCB-002', customer_id: 'CUST-002', product_id: 'SKU-001' },
      ],
    }
    const { container } = render(<OutboundRegistrationPage data={twoCustomerData} reload={async () => undefined} onRecalculate={async () => undefined} />)

    expect(container.querySelector('.workspace-header .page-actions')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '下载提货模板' })).not.toBeInTheDocument()

    const customerGroup = screen.getByRole('group', { name: '客户' })
    expect(within(customerGroup).getByRole('button', { name: '塔斯汀' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(customerGroup).getByRole('button', { name: '正新鸡排' }))
    expect(within(customerGroup).getByRole('button', { name: '正新鸡排' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('combobox', { name: '客户' })).not.toBeInTheDocument()

    const entryPanel = screen.getByRole('heading', { name: '实际提货录入' }).closest('section')
    expect(entryPanel).not.toBeNull()
    expect(within(entryPanel as HTMLElement).getByRole('button', { name: '下载提货模板' })).toBeInTheDocument()
    expect(within(entryPanel as HTMLElement).getByRole('button', { name: '上传提货数据' })).toBeInTheDocument()
    await user.click(within(entryPanel as HTMLElement).getByRole('button', { name: '下载提货模板' }))
    expect(vi.mocked(downloadXlsx)).toHaveBeenCalledWith(
      '/api/actual-pickups/template?customerId=CUST-002',
      'stoka-actual-pickup-template-CUST-002.xlsx',
    )
  })

  it('uploads pickup data with the active customer id', async () => {
    const user = userEvent.setup()
    const twoCustomerData: AppData = {
      ...data,
      customers: [
        ...data.customers,
        { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
      ],
      bindings: [
        ...data.bindings,
        { id: 'PCB-002', customer_id: 'CUST-002', product_id: 'SKU-001' },
      ],
    }
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes('/api/actual-pickups/import/preview?customerId=CUST-002')) {
        return jsonResponse({
          summary: { totalRows: 1, importRows: 1, overwriteRows: 0, skippedRows: 0, errorRows: 0 },
          errors: [],
        })
      }
      if (href.includes('/api/actual-pickups/import/confirm?customerId=CUST-002')) {
        return jsonResponse({
          summary: { totalRows: 1, importRows: 1, overwriteRows: 0, skippedRows: 0, errorRows: 0 },
        })
      }
      return jsonResponse({ rows: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const reload = vi.fn(async () => undefined)
    const recalculate = vi.fn(async () => undefined)
    render(<OutboundRegistrationPage data={twoCustomerData} reload={reload} onRecalculate={recalculate} />)

    const customerGroup = screen.getByRole('group', { name: '客户' })
    await user.click(within(customerGroup).getByRole('button', { name: '正新鸡排' }))
    const entryPanel = screen.getByRole('heading', { name: '实际提货录入' }).closest('section')
    await user.click(within(entryPanel as HTMLElement).getByRole('button', { name: '上传提货数据' }))
    await user.upload(screen.getByLabelText('已填写提货数据文件'), new File(['xlsx'], 'pickups.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    await user.click(screen.getByRole('button', { name: '预检提货数据' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/actual-pickups/import/preview?customerId=CUST-002'),
        expect.objectContaining({ method: 'POST' }),
      )
    })
    await user.click(screen.getByRole('button', { name: '确认同步' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/actual-pickups/import/confirm?customerId=CUST-002'),
        expect.objectContaining({ method: 'POST' }),
      )
    })
    expect(recalculate).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
