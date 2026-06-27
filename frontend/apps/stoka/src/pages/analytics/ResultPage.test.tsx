import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { ResultPage } from './ResultPage'

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

const data: AppData = {
  ...emptyData,
  customers: [
    { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' },
    { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
  ],
  products: [
    {
      id: 'SKU-001',
      product_code: 'SKU-001',
      product_name: '土维艺起酥油',
      product_family: '起酥油',
      specification: '',
      box_weight_kg: '10.000',
      box_conversion_rate: '0.010',
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
  ],
  warehouses: [
    {
      id: 'WH-001',
      warehouse_code: 'WH-001',
      warehouse_name: '华南仓',
      port_name: '广州',
      region: '华南',
      warehouse_type: '星双耀港口大仓',
      status: 'active',
    },
  ],
}

const context = {
  customerId: 'CUST-001',
  warehouseId: 'WH-001',
  productId: 'SKU-001',
  periodKey: '2026-06-01',
  from: '2026-06-01',
  to: '2026-06-07',
  rowKey: 'CUST-001::SKU-001::WH-001',
}

const worklistRow = {
  id: 'SHORT-1',
  demandId: 'PLAN-SPLIT-1',
  customerId: 'CUST-001',
  warehouseId: 'WH-001',
  productId: 'SKU-001',
  customerName: '塔斯汀',
  warehouseName: '华南仓',
  productName: '土维艺起酥油',
  demandDate: '2026-06-05',
  requiredQtyTon: '100.000',
  allocatedQtyTon: '40.000',
  shortageQtyTon: '60.000',
  riskLevel: 'P1',
  reason: '当前库存不足',
  suggestedAction: '补充船期安排',
  owner: '计划部',
  status: 'open',
  rowKey: 'CUST-001::SKU-001',
}

describe('ResultPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('uses sync status instead of the page refresh button', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))

    render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: '补货队列' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '刷新' })).not.toBeInTheDocument()
    expect(screen.getByRole('status', { name: '数据同步状态' })).toHaveTextContent('已同步')
  })

  it('keeps replenishment filters independent after applying an external context once', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))
    const user = userEvent.setup()
    const props = {
      data,
      initialContext: context,
      onOpenTrend: vi.fn(),
      onOpenShipments: vi.fn(),
    }

    const { rerender } = render(<ResultPage {...props} />)

    expect(await screen.findByRole('heading', { name: '补货队列' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '补货队列概览' })).toHaveClass('summary-strip--metrics')
    expect(screen.getByRole('button', { name: /缺口任务数/ })).toBeInTheDocument()
    expect(screen.queryByText('每一行=客户+SKU+目标仓+到仓截止的一条缺口；不是单纯仓库数量。')).not.toBeInTheDocument()
    expect(screen.getByText('客户/SKU/目标仓级缺口')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /客户：塔斯汀/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /客户：塔斯汀/ }))

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /客户：塔斯汀/ })).not.toBeInTheDocument()
    })

    rerender(<ResultPage {...props} initialContext={{ ...context }} />)
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })

    expect(screen.queryByRole('button', { name: /客户：塔斯汀/ })).not.toBeInTheDocument()
  })

  it('shows a display-only suggested production date from the editable lead days', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [worklistRow] }))
    const user = userEvent.setup()

    const { container } = render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)

    expect(await screen.findByRole('heading', { name: '补货队列' })).toBeInTheDocument()
    expect(container.querySelector('.eyebrow')).not.toBeInTheDocument()
    const priorityTable = await screen.findByRole('table', { name: '补货优先级' })
    expect(within(priorityTable).getByRole('columnheader', { name: '建议生产时间' })).toBeInTheDocument()
    expect(within(priorityTable).queryByRole('columnheader', { name: '状态' })).not.toBeInTheDocument()
    expect(within(priorityTable).queryByRole('button', { name: '状态筛选' })).not.toBeInTheDocument()
    expect(within(priorityTable).getByText('2026/05/29 开始安排')).toBeInTheDocument()
    expect(within(priorityTable).getByText('60 吨')).toHaveClass('shortage-quantity shortage-quantity--danger')
    expect(within(priorityTable).getByText('60 吨').closest('tr')).toHaveClass('table-row--danger')

    const leadDaysInput = screen.getByLabelText('生产提前期天数')
    expect(leadDaysInput).toHaveValue(7)

    await user.clear(leadDaysInput)
    await user.type(leadDaysInput, '35')

    expect(within(priorityTable).getByText('2026/05/01 开始安排')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('opens selected shortage details with the SKU timeline drilldown copy', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/coverage/drill')) {
        return jsonResponse({ allocations: [], alerts: [], replenishmentRequirements: [] })
      }
      return jsonResponse({ rows: [worklistRow] })
    })
    const user = userEvent.setup()

    render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)

    const priorityTable = await screen.findByRole('table', { name: '补货优先级' })
    await user.click(within(priorityTable).getByRole('row', { name: /塔斯汀.*土维艺起酥油/ }))

    const detailPanel = await screen.findByRole('heading', { name: '安排建议：塔斯汀 / 土维艺起酥油' })
    const panel = detailPanel.closest('section') as HTMLElement
    expect(within(panel).getByRole('button', { name: 'SKU 时间线' })).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: '库存走势' })).not.toBeInTheDocument()
  })

  it('keeps deadline sorting independent from shortage quantity', async () => {
    const firstRow = {
      ...worklistRow,
      id: 'SHORT-1',
      customerId: 'CUST-002',
      customerName: '正新鸡排',
      shortageQtyTon: '20.000',
    }
    const secondRow = {
      ...worklistRow,
      id: 'SHORT-2',
      customerId: 'CUST-001',
      customerName: '塔斯汀',
      shortageQtyTon: '60.000',
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [firstRow, secondRow] }))

    render(<ResultPage data={data} onOpenTrend={vi.fn()} onOpenShipments={vi.fn()} />)

    const priorityTable = await screen.findByRole('table', { name: '补货优先级' })
    const dataRows = within(priorityTable).getAllByRole('row').slice(1)

    expect(dataRows[0]).toHaveTextContent('正新鸡排')
    expect(dataRows[1]).toHaveTextContent('塔斯汀')
  })
})
