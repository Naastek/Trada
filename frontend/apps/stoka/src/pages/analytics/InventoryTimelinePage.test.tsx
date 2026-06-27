import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData } from '../../types'
import { InventoryTimelinePage } from './InventoryTimelinePage'

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

const data = {
  ...emptyData,
  products: [{
    id: 'SKU-001',
    product_code: 'SKU-001',
    product_name: '起酥油',
    product_family: '起酥油',
    specification: '16kg',
    box_weight_kg: '16.000',
    box_conversion_rate: '62.500',
    shelf_life_days: null,
    min_production_qty: null,
    status: 'active',
  }],
  customers: [{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' }],
  warehouses: [{
    id: 'WH-001',
    warehouse_code: 'WH-001',
    warehouse_name: '南沙仓',
    port_name: '南沙',
    region: '华南',
    warehouse_type: '星双耀港口大仓',
    status: 'active',
  }],
  bindings: [{ id: 'BIND-001', product_id: 'SKU-001', customer_id: 'CUST-001' }],
}

const timelineSource = readFileSync(resolve(__dirname, 'InventoryTimelinePage.tsx'), 'utf8')

describe('InventoryTimelinePage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reloads trend when the same customer SKU context changes period', async () => {
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      requests.push(String(input))
      return jsonResponse({
        productId: 'SKU-001',
        customerId: 'CUST-001',
        warehouseId: null,
        from: '2026-05-04',
        to: '2026-05-10',
        openingInventoryQtyTon: '0.000',
        openingInventoryWarning: null,
        points: [],
      })
    })

    const { rerender } = render(
      <InventoryTimelinePage
        data={data}
        initialContext={{ customerId: 'CUST-001', productId: 'SKU-001', from: '2026-05-04', to: '2026-05-10' }}
      />,
    )

    expect(await screen.findByRole('heading', { name: 'SKU 时间线' })).toBeInTheDocument()
    await waitFor(() => {
      expect(requests.some((url) => url.includes('from=2026-05-04') && url.includes('to=2026-05-10'))).toBe(true)
    })

    rerender(
      <InventoryTimelinePage
        data={data}
        initialContext={{ customerId: 'CUST-001', productId: 'SKU-001', from: '2026-05-11', to: '2026-05-17' }}
      />,
    )

    await waitFor(() => {
      expect(requests.some((url) => url.includes('from=2026-05-11') && url.includes('to=2026-05-17'))).toBe(true)
    })
  })

  it('shows sync failure retry instead of a refresh button', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async () => new Response(JSON.stringify({ message: '趋势加载失败' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockImplementation(async () => jsonResponse({
        productId: 'SKU-001',
        customerId: null,
        warehouseId: null,
        from: '2026-05-04',
        to: '2026-05-10',
        openingInventoryQtyTon: '32.000',
        openingInventoryWarning: null,
        points: [],
      }))

    render(
      <InventoryTimelinePage
        data={data}
        initialContext={{ productId: 'SKU-001', from: '2026-05-04', to: '2026-05-10' }}
      />,
    )

    await waitFor(() => {
      expect(screen.getByRole('status', { name: '数据同步状态' })).toHaveTextContent('同步失败')
    })
    expect(screen.queryByRole('button', { name: '刷新' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '重新同步当前数据' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(screen.getByRole('status', { name: '数据同步状态' })).toHaveTextContent('已同步')
    })
  })

  it('keeps rendering an empty timeline when the trend response omits points', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      productId: 'SKU-001',
      customerId: null,
      warehouseId: 'WH-001',
      from: '2026-06-01',
      to: '2026-06-08',
      openingInventoryQtyTon: '100.000',
      openingInventoryWarning: null,
    }))

    render(
      <InventoryTimelinePage
        data={data}
        initialContext={{ warehouseId: 'WH-001', productId: 'SKU-001', from: '2026-06-01', to: '2026-06-08' }}
      />,
    )

    expect(await screen.findByRole('heading', { name: 'SKU 时间线' })).toBeInTheDocument()
    expect(screen.getByLabelText('库存时间线交互图')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '库存变更总表' })).toBeInTheDocument()
  })

  it('shows a large inventory change table and aggregates it by week', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      productId: 'SKU-001',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      from: '2026-06-01',
      to: '2026-06-08',
      openingInventoryQtyTon: '32.000',
      openingInventoryWarning: null,
      points: [
        {
          date: '2026-06-01',
          openingBalanceQtyTon: '32.000',
          plannedQtyTon: '8.000',
          bufferedPlannedQtyTon: '9.600',
          customerOrderQtyTon: '8.000',
          uncoveredPlannedQtyTon: '0.000',
          projectedDemandQtyTon: '8.000',
          inboundQtyTon: '0.000',
          inventoryBalanceQtyTon: '24.000',
        },
        {
          date: '2026-06-02',
          openingBalanceQtyTon: '24.000',
          plannedQtyTon: '8.000',
          bufferedPlannedQtyTon: '9.600',
          customerOrderQtyTon: '0.000',
          uncoveredPlannedQtyTon: '8.000',
          projectedDemandQtyTon: '8.000',
          inboundQtyTon: '0.000',
          inventoryBalanceQtyTon: '16.000',
        },
        {
          date: '2026-06-08',
          openingBalanceQtyTon: '16.000',
          plannedQtyTon: '4.000',
          bufferedPlannedQtyTon: '4.800',
          customerOrderQtyTon: '1.000',
          uncoveredPlannedQtyTon: '3.000',
          projectedDemandQtyTon: '4.000',
          inboundQtyTon: '10.000',
          inventoryBalanceQtyTon: '22.000',
        },
      ],
    }))

    render(
      <InventoryTimelinePage
        data={data}
        initialContext={{ customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001', from: '2026-06-01', to: '2026-06-08' }}
      />,
    )

    const table = await screen.findByRole('table', { name: '库存变更总表' })
    expect(within(table).getByRole('columnheader', { name: '期初余量' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '期末余量' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '周' }))

    await waitFor(() => {
      expect(within(table).getByText('2026/06/01 至 2026/06/07')).toBeInTheDocument()
      expect(within(table).getByText('2026/06/08 至 2026/06/08')).toBeInTheDocument()
    })
    expect(within(table).getByText('32.000')).toBeInTheDocument()
    expect(within(table).getAllByText('16.000').length).toBeGreaterThan(0)
    expect(within(table).getByText('10.000')).toBeInTheDocument()
    expect(within(table).getByText('22.000')).toBeInTheDocument()
  })

  it('renders SKU and warehouse filters without applying customer context', async () => {
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      requests.push(String(input))
      return jsonResponse({
        productId: 'SKU-001',
        customerId: null,
        warehouseId: null,
        from: '2026-06-01',
        to: '2026-06-08',
        openingInventoryQtyTon: '100.000',
        openingInventoryWarning: null,
        points: [],
      })
    })

    render(
      <InventoryTimelinePage
        data={{
          ...data,
          products: [
            data.products[0],
            {
              ...data.products[0],
              id: 'SKU-002',
              product_code: 'SKU-002',
              product_name: '裹粉',
              product_family: '裹粉',
            },
          ],
          bindings: [
            ...data.bindings,
            { id: 'BIND-002', product_id: 'SKU-002', customer_id: 'CUST-001' },
          ],
        }}
        initialContext={{ customerId: 'CUST-001', productId: 'SKU-001', from: '2026-06-01', to: '2026-06-08' }}
      />,
    )

    await waitFor(() => {
      const latestTrendRequest = requests.filter((url) => url.includes('/api/inspection/sku-trend')).at(-1) ?? ''
      expect(latestTrendRequest).toContain('productId=SKU-001')
      expect(latestTrendRequest).not.toContain('customerId=')
    })

    expect(screen.queryByRole('button', { name: '选择客户' })).not.toBeInTheDocument()
    const filterLabels = Array.from(document.querySelectorAll('.form-grid > .field > span')).map((node) => node.textContent)
    expect(filterLabels).toEqual(['SKU', '港口大仓', '开始日期', '结束日期'])
  })

  it('routes trend series colors through design-system tokens instead of inline hex', () => {
    expect(timelineSource).not.toMatch(/#[0-9a-fA-F]{6}/)
    expect(timelineSource).toContain("tone: 'order'")
    expect(timelineSource).toContain('legend-row__swatch--')
    expect(timelineSource).toContain('trend-detail-card__line--')
  })
})

describe('InventoryTrendChartInteraction', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('uses sparse date ticks and a separate demand lane for month-long trends', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      productId: 'SKU-001',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      from: '2026-06-01',
      to: '2026-06-30',
      openingInventoryQtyTon: '1539.000',
      openingInventoryWarning: null,
      points: Array.from({ length: 30 }, (_, index) => {
        const day = String(index + 1).padStart(2, '0')
        const order = index % 4 === 0 ? '80.000' : '0.000'
        return {
          date: `2026-06-${day}`,
          openingBalanceQtyTon: String(1539 - index * 12),
          plannedQtyTon: index === 0 ? '120.000' : '0.000',
          bufferedPlannedQtyTon: index === 0 ? '144.000' : '0.000',
          customerOrderQtyTon: order,
          inboundQtyTon: index === 17 ? '180.000' : '0.000',
          inventoryBalanceQtyTon: String(1539 - index * 12 - (order === '80.000' ? 80 : 0) + (index > 17 ? 180 : 0)),
        }
      }),
    }))

    render(
      <InventoryTimelinePage
        data={data}
        initialContext={{
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          from: '2026-06-01',
          to: '2026-06-30',
        }}
      />,
    )

    await screen.findByRole('img', { name: '库存时间线交互图' })

    const ticks = screen.getAllByTestId(/trend-axis-tick-/)
    expect(ticks).toHaveLength(6)
    expect(within(ticks[0]).getByText('2026/06/01')).toBeInTheDocument()
    expect(within(ticks[ticks.length - 1]).getByText('2026/06/30')).toBeInTheDocument()
    expect(screen.getByTestId('trend-demand-lane')).toBeInTheDocument()
  })

  it('shows date and quantities on hover point', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      productId: 'SKU-001',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      from: '2026-06-01',
      to: '2026-06-08',
      openingInventoryQtyTon: '32.000',
      openingInventoryWarning: null,
      points: [
        {
          date: '2026-06-01',
          openingBalanceQtyTon: '32.000',
          plannedQtyTon: '8.000',
          bufferedPlannedQtyTon: '9.600',
          customerOrderQtyTon: '8.000',
          uncoveredPlannedQtyTon: '0.000',
          projectedDemandQtyTon: '8.000',
          inboundQtyTon: '0.000',
          inventoryBalanceQtyTon: '24.000',
        },
        {
          date: '2026-06-02',
          openingBalanceQtyTon: '24.000',
          plannedQtyTon: '8.000',
          bufferedPlannedQtyTon: '9.600',
          customerOrderQtyTon: '0.000',
          uncoveredPlannedQtyTon: '8.000',
          projectedDemandQtyTon: '8.000',
          inboundQtyTon: '0.000',
          inventoryBalanceQtyTon: '16.000',
        },
      ],
    }))

    const { container } = render(
      <InventoryTimelinePage
        data={data}
        initialContext={{
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          from: '2026-06-01',
          to: '2026-06-08',
        }}
      />,
    )

    const changedNode = await screen.findByTestId('trend-point-inventoryBalanceQtyTon-1')
    fireEvent.mouseOver(changedNode)

    await waitFor(() => {
      expect(screen.getByLabelText('选中日期明细')).toBeInTheDocument()
      expect(screen.getByText('日期：2026/06/02')).toBeInTheDocument()
      expect(screen.getByText('预测库存余量: 16.000 吨')).toBeInTheDocument()
    })
    const activeMarker = container.querySelector('.trend-chart__active-date-line')
    expect(activeMarker?.tagName.toLowerCase()).toBe('line')
    expect(container.querySelector('.trend-chart__active-band')).not.toBeInTheDocument()
  })

  it('marks stockout windows directly on the trend chart', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      productId: 'SKU-001',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      from: '2026-06-01',
      to: '2026-06-04',
      openingInventoryQtyTon: '10.000',
      openingInventoryWarning: null,
      points: [
        {
          date: '2026-06-01',
          openingBalanceQtyTon: '10.000',
          plannedQtyTon: '4.000',
          bufferedPlannedQtyTon: '4.800',
          customerOrderQtyTon: '4.000',
          inboundQtyTon: '0.000',
          inventoryBalanceQtyTon: '6.000',
        },
        {
          date: '2026-06-02',
          openingBalanceQtyTon: '6.000',
          plannedQtyTon: '12.000',
          bufferedPlannedQtyTon: '14.400',
          customerOrderQtyTon: '12.000',
          inboundQtyTon: '0.000',
          inventoryBalanceQtyTon: '-6.000',
        },
        {
          date: '2026-06-03',
          openingBalanceQtyTon: '-6.000',
          plannedQtyTon: '2.000',
          bufferedPlannedQtyTon: '2.400',
          customerOrderQtyTon: '2.000',
          inboundQtyTon: '8.000',
          inventoryBalanceQtyTon: '0.000',
        },
      ],
    }))

    render(
      <InventoryTimelinePage
        data={data}
        initialContext={{
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          from: '2026-06-01',
          to: '2026-06-04',
        }}
      />,
    )

    expect(await screen.findByTestId('stockout-window-0')).toBeInTheDocument()
    expect(screen.getByText('断货窗口：2026/06/02 至 2026/06/02')).toBeInTheDocument()
    expect(screen.getByText('至少补 6 吨可回正')).toBeInTheDocument()
  })
})
