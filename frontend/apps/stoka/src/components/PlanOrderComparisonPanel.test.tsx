// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestJson } from '../api/client'
import { PlanOrderComparisonPanel } from './PlanOrderComparisonPanel'

vi.mock('../api/client', () => ({
  requestJson: vi.fn(async (url: string) => {
    const params = new URLSearchParams(url.split('?')[1] ?? '')
    const grain = params.get('grain') ?? 'week'
    const from = params.get('from') ?? '2026-06-01'
    const to = params.get('to') ?? '2026-06-30'
    const planModel = params.get('planModel') ?? 'iso_week_linear'
    const period = { key: '2026-06-01', label: 'W23 06-01~06-07', start: '2026-06-01', end: '2026-06-07' }

    return {
      customerId: params.has('customerId') ? params.get('customerId') : null,
      from,
      to,
      grain,
      planModel,
      planModelLabel: planModel === 'daily_linear' ? '日线性' : '周线性',
      summary: {
        plannedQtyTon: '50.000',
        orderQtyTon: '12.000',
        varianceQtyTon: '-38.000',
        fillRatePct: 24,
        rowCount: 1,
      },
      periods: [period],
      rows: [
        {
          productId: 'SKU-001',
          productName: '土维艺起酥油',
          warehouseId: 'WH-001',
          warehouseName: '上海仓',
          cells: {
            [period.key]: {
              plannedQtyTon: '50.000',
              orderQtyTon: '12.000',
              varianceQtyTon: '-38.000',
              fillRatePct: 24,
              uncoveredPlannedQtyTon: '38.000',
              status: 'under_ordered',
              orderCount: 1,
              planCount: 1,
              orders: [
                {
                  id: 'ORDER-001',
                  customerId: params.get('customerId') ?? 'CUST-1',
                  customerName: params.has('customerId') ? '塔斯汀' : '正新鸡排',
                  outboundDate: '2026-06-05',
                  qtyTon: '12.000',
                },
              ],
            },
          },
        },
      ],
    }
  }),
}))

const customers = [
  { id: 'CUST-1', customer_code: 'C001', customer_name: '塔斯汀' },
  { id: 'CUST-2', customer_code: 'C002', customer_name: '正新鸡排' },
]

const products = [
  {
    id: 'SKU-001',
    product_code: 'SKU-001',
    product_name: '土维艺起酥油',
    product_family: '油脂',
    specification: '10kg/箱',
    box_weight_kg: '10',
    box_conversion_rate: '100',
    shelf_life_days: null,
    min_production_qty: null,
    status: 'active',
  },
]

const warehouses = [
  {
    id: 'WH-001',
    warehouse_code: 'WH-001',
    warehouse_name: '上海仓',
    port_name: '上海',
    region: '华东',
    warehouse_type: '星双耀港口大仓',
    status: 'active',
  },
]

describe('PlanOrderComparisonPanel', () => {
  afterEach(() => {
    vi.mocked(requestJson).mockClear()
  })

  it.each([
    ['iso_week_linear', '周', 'week'],
    ['daily_linear', '日', 'day'],
  ] as const)('offers only day/week and defaults to the selected %s model', async (model, label, grain) => {
    render(<PlanOrderComparisonPanel customerId="CUST-1" planModel={model} />)
    const group = screen.getByRole('group', { name: '汇总方式' })
    expect(within(group).getAllByRole('button')).toHaveLength(2)
    expect(within(group).queryByRole('button', { name: '月' })).not.toBeInTheDocument()
    expect(within(group).getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => {
      expect(vi.mocked(requestJson)).toHaveBeenLastCalledWith(expect.stringContaining(`grain=${grain}`))
    })
  })

  it('asks to shorten long weekly ranges without requesting month aggregation, and recovers', async () => {
    render(<PlanOrderComparisonPanel customerId="CUST-1" planModel="iso_week_linear" />)
    await screen.findByRole('button', { name: /订单量 12 吨/ })
    vi.mocked(requestJson).mockClear()
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-06-01' } })
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-08-31' } })
    expect(await screen.findByText('按周最多展示 13 个自然周，请缩短日期。')).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: '汇总方式' })).getByRole('button', { name: '周' })).toHaveAttribute('aria-pressed', 'true')
    expect(vi.mocked(requestJson)).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /订单量 12 吨/ })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-06-30' } })
    await screen.findByRole('button', { name: /订单量 12 吨/ })
    expect(vi.mocked(requestJson)).toHaveBeenLastCalledWith(expect.stringContaining('grain=week'))
  })

  it('shows order details beside the order quantity cell on hover', async () => {
    render(
      <PlanOrderComparisonPanel
        customerId="CUST-1"
        customers={customers}
        products={products}
        warehouses={warehouses}
      />,
    )

    fireEvent.mouseEnter(await screen.findByRole('button', { name: /订单量 12 吨/ }))

    const detail = screen.getByRole('tooltip', { name: '订单量明细' })
    expect(detail).toBeInTheDocument()
    expect(screen.getByText('W23 06-01~06-07 · 土维艺起酥油 · 上海仓')).toBeInTheDocument()
    expect(within(detail).getByText('2026/06/05')).toBeInTheDocument()
    expect(within(detail).getByText('塔斯汀')).toBeInTheDocument()
    expect(within(detail).getByText('12 吨')).toBeInTheDocument()
  })

  it('repositions the order detail popover when its table scrolls', async () => {
    render(
      <PlanOrderComparisonPanel
        customerId="CUST-1"
        customers={customers}
        products={products}
        warehouses={warehouses}
      />,
    )

    const trigger = await screen.findByRole('button', { name: /订单量 12 吨/ })
    const tableWrap = trigger.closest('.table-wrap') as HTMLElement
    Object.defineProperty(tableWrap, 'clientWidth', { value: 520, configurable: true })
    Object.defineProperty(tableWrap, 'scrollWidth', { value: 900, configurable: true })
    tableWrap.style.overflowX = 'auto'
    tableWrap.getBoundingClientRect = () => ({
      bottom: 360,
      height: 320,
      left: 24,
      right: 760,
      top: 40,
      width: 736,
      x: 24,
      y: 40,
      toJSON: () => ({}),
    })

    let triggerLeft = 120
    trigger.getBoundingClientRect = () => ({
      bottom: 148,
      height: 28,
      left: triggerLeft,
      right: triggerLeft + 96,
      top: 120,
      width: 96,
      x: triggerLeft,
      y: 120,
      toJSON: () => ({}),
    })

    fireEvent.mouseEnter(trigger)

    const detail = await screen.findByRole('tooltip', { name: '订单量明细' })
    const layer = detail.parentElement
    expect(layer).toHaveClass('trada-floating-layer')
    await waitFor(() => {
      expect(layer).toHaveStyle({ left: '224px' })
    })

    triggerLeft = 72
    fireEvent.scroll(tableWrap)

    await waitFor(() => {
      expect(layer).toHaveStyle({ left: '176px' })
    })
  })

  it('keeps the order detail popover open when a hovered order button is clicked', async () => {
    render(
      <PlanOrderComparisonPanel
        customerId="CUST-1"
        customers={customers}
        products={products}
        warehouses={warehouses}
      />,
    )

    const trigger = await screen.findByRole('button', { name: /订单量 12 吨/ })
    fireEvent.mouseEnter(trigger)
    fireEvent.click(trigger)

    expect(screen.getByRole('tooltip', { name: '订单量明细' })).toBeInTheDocument()
  })

  it('can switch the comparison window to all customers', async () => {
    render(
      <PlanOrderComparisonPanel
        customerId="CUST-1"
        customers={customers}
        products={products}
        warehouses={warehouses}
      />,
    )

    await waitFor(() => {
      expect(vi.mocked(requestJson)).toHaveBeenLastCalledWith(expect.stringContaining('customerId=CUST-1'))
    })

    fireEvent.click(screen.getByRole('combobox', { name: '选择客户窗口' }))
    fireEvent.click(screen.getByRole('button', { name: '全部客户' }))

    await waitFor(() => {
      expect(vi.mocked(requestJson)).toHaveBeenLastCalledWith(expect.not.stringContaining('customerId='))
    })
  })
})
