import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  customers: [
    { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' },
    { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '正新鸡排' },
  ],
  warehouses: [{
    id: 'WH-001',
    warehouse_code: 'WH-001',
    warehouse_name: '南沙仓',
    port_name: '南沙',
    region: '华南',
    warehouse_type: '星双耀港口大仓',
    status: 'active',
  }],
  bindings: [
    { id: 'BIND-001', product_id: 'SKU-001', customer_id: 'CUST-001' },
    { id: 'BIND-002', product_id: 'SKU-001', customer_id: 'CUST-002' },
  ],
}

const timelineSource = readFileSync(resolve(__dirname, 'InventoryTimelinePage.tsx'), 'utf8')

describe('InventoryTimelinePage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('shows unknown inventory as pending and leaves a gap instead of plotting a zero balance', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      productId: 'SKU-001', customerId: null, warehouseId: null,
      from: '2026-09-01', to: '2026-09-02', openingInventoryQtyTon: null,
      openingInventoryWarning: '库存有效日期缺失，预计库存待确认',
      points: ['2026-09-01', '2026-09-02'].map((date) => ({
        date, openingBalanceQtyTon: null, plannedQtyTon: '10.000', bufferedPlannedQtyTon: '10.000',
        customerOrderQtyTon: '0.000', inboundQtyTon: '0.000', inventoryBalanceQtyTon: null,
      })),
    }))
    const view = render(<InventoryTimelinePage data={data} initialContext={{ productId: 'SKU-001', from: '2026-09-01', to: '2026-09-02' }} />)
    expect(await screen.findByText('库存有效日期缺失，预计库存待确认')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /期初库存.*待确认/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /最早断货.*待确认/ })).toBeInTheDocument()
    expect(screen.queryByText('不断货')).not.toBeInTheDocument()
    expect(view.container.querySelector('.trend-chart__balance-line')).toHaveAttribute('d', '')
    expect(view.container.querySelectorAll('.trend-chart__balance-point')).toHaveLength(0)
  })

  it('keeps missing transit arrivals pending instead of summing them as zero', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      productId: 'SKU-001', customerId: null, warehouseId: 'WH-001',
      from: '2026-09-07', to: '2026-09-08', openingInventoryQtyTon: '20.000',
      openingInventoryWarning: '缺少当前在途快照，预计到货及预测库存余额待确认',
      transitSnapshotAvailable: false,
      points: [
        { date: '2026-09-07', openingBalanceQtyTon: '20.000', plannedQtyTon: '0.000', bufferedPlannedQtyTon: '0.000', customerOrderQtyTon: '0.000', inboundQtyTon: null, inventoryBalanceQtyTon: '20.000' },
        { date: '2026-09-08', openingBalanceQtyTon: '20.000', plannedQtyTon: '0.000', bufferedPlannedQtyTon: '0.000', customerOrderQtyTon: '0.000', inboundQtyTon: null, inventoryBalanceQtyTon: null },
      ],
    }))

    render(<InventoryTimelinePage data={data} initialContext={{ warehouseId: 'WH-001', productId: 'SKU-001', from: '2026-09-07', to: '2026-09-08' }} />)

    expect(await screen.findByText('缺少当前在途快照，预计到货及预测库存余额待确认')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /窗口预计入仓.*待确认/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /最早断货.*待确认/ })).toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: '库存变更总表' })).getAllByText('待确认').length).toBeGreaterThan(0)
    expect(screen.queryByText('所选周期内预测库存余量未跌破 0')).not.toBeInTheDocument()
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
      expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取失败')
    })
    expect(screen.queryByRole('button', { name: '刷新' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '重新读取当前数据' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取')
    })
  })

  it('clears old timeline evidence and marks every summary item failed after a refresh error', async () => {
    let requestCount = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      requestCount += 1
      if (requestCount === 1) return jsonResponse({
        productId: 'SKU-001', customerId: null, warehouseId: null,
        from: '2026-05-04', to: '2026-05-05', openingInventoryQtyTon: '32.000', openingInventoryWarning: null,
        points: [{ date: '2026-05-04', customerOrderQtyTon: '8.000', inboundQtyTon: '0.000', inventoryBalanceQtyTon: '24.000' }],
      })
      return new Response(JSON.stringify({ message: '趋势加载失败' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    })
    const view = render(<InventoryTimelinePage data={data} initialContext={{ productId: 'SKU-001', from: '2026-05-04', to: '2026-05-05' }} />)
    await screen.findByRole('button', { name: /期初库存.*32 吨/ })

    view.rerender(<InventoryTimelinePage data={data} initialContext={{ productId: 'SKU-001', from: '2026-05-11', to: '2026-05-12' }} />)

    await waitFor(() => expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取失败'))
    const summary = screen.getByRole('group', { name: 'SKU 时间线摘要' })
    await userEvent.setup().click(within(summary).getByRole('button', { name: /全部展开/ }))
    expect(within(summary).getAllByText('读取失败')).toHaveLength(7)
    expect(summary).not.toHaveTextContent('32 吨')
    expect(summary).not.toHaveTextContent('8 吨')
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

  it('restores the customer filter and sends customerId to the SKU trend endpoint', async () => {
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
      expect(latestTrendRequest).toContain('customerId=CUST-001')
    })

    const filterLabels = Array.from(document.querySelectorAll('.form-grid > .field > span')).map((node) => node.textContent)
    expect(filterLabels).toEqual(['客户', 'SKU', '港口大仓', '开始日期', '结束日期'])
    expect(screen.getByRole('combobox', { name: '选择客户' })).toBeInTheDocument()
  })

  it('ignores legacy URL scenarios and reloads the shared saved-plan trend on a data-change event', async () => {
    const requests: URL[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      requests.push(new URL(String(input), window.location.origin))
      return jsonResponse({
        productId: 'SKU-001', customerId: null, warehouseId: null,
        from: '2026-06-01', to: '2026-06-08', openingInventoryQtyTon: '100.000', openingInventoryWarning: null, points: [],
      })
    })
    const legacyScenario = JSON.stringify({ 'CUST-001': '120.00', 'CUST-002': '130.00' })
    window.history.replaceState(null, '', `/?planScenario=${encodeURIComponent(legacyScenario)}`)
    render(<InventoryTimelinePage data={data} initialContext={{ productId: 'SKU-001', from: '2026-06-01', to: '2026-06-08' }} />)

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0].searchParams.has('planScenario')).toBe(false)

    window.dispatchEvent(new Event('stoka:data-changed'))
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1].searchParams.has('planScenario')).toBe(false)
  })

  it('does not let a delayed pre-refresh trend response overwrite the shared-plan refresh', async () => {
    let resolveFirst: (response: Response) => void = () => {}
    let resolveSecond: (response: Response) => void = () => {}
    const firstResponse = new Promise<Response>((resolve) => { resolveFirst = resolve })
    const secondResponse = new Promise<Response>((resolve) => { resolveSecond = resolve })
    let calls = 0
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls += 1
      if (calls === 1) return firstResponse
      if (calls === 2) return secondResponse
      return jsonResponse({ productId: 'SKU-001', customerId: null, warehouseId: null, from: '2026-06-01', to: '2026-06-08', openingInventoryQtyTon: '100.000', openingInventoryWarning: null, points: [] })
    })
    window.history.replaceState(null, '', '/')
    render(<InventoryTimelinePage data={data} initialContext={{ productId: 'SKU-001', from: '2026-06-01', to: '2026-06-08' }} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    window.dispatchEvent(new Event('stoka:data-changed'))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    await act(async () => { resolveSecond(jsonResponse({
      productId: 'SKU-001', customerId: null, warehouseId: null,
      from: '2026-06-01', to: '2026-06-08', openingInventoryQtyTon: '222.000', openingInventoryWarning: null, points: [],
    })) })
    expect(await screen.findByRole('button', { name: /期初库存.*222 吨/ })).toBeInTheDocument()
    await act(async () => { resolveFirst(jsonResponse({
      productId: 'SKU-001', customerId: null, warehouseId: null,
      from: '2026-06-01', to: '2026-06-08', openingInventoryQtyTon: '111.000', openingInventoryWarning: null, points: [],
    })) })
    await waitFor(() => expect(screen.queryByRole('button', { name: /期初库存.*111 吨/ })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: /期初库存.*222 吨/ })).toBeInTheDocument()
  })

  it('defaults to a today-centered 61 day window and marks today on the chart', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-06-17T09:00:00+08:00'))
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requests.push(url)
      const params = new URLSearchParams(url.split('?')[1] ?? '')
      const from = params.get('from') ?? '2026-05-18'
      const points = Array.from({ length: 61 }, (_, index) => {
        const date = new Date(`${from}T00:00:00.000Z`)
        date.setUTCDate(date.getUTCDate() + index)
        return {
          date: date.toISOString().slice(0, 10),
          openingBalanceQtyTon: '100.000',
          plannedQtyTon: '0.000',
          bufferedPlannedQtyTon: '0.000',
          customerOrderQtyTon: '0.000',
          inboundQtyTon: '0.000',
          inventoryBalanceQtyTon: '100.000',
          inboundShipments: [],
          customerOrders: [],
        }
      })
      return jsonResponse({
        productId: 'SKU-001',
        customerId: null,
        warehouseId: null,
        from,
        to: params.get('to') ?? '2026-07-17',
        openingInventoryQtyTon: '100.000',
        openingInventoryWarning: null,
        points,
      })
    })

    render(
      <InventoryTimelinePage
        data={data}
        initialContext={{ productId: 'SKU-001' }}
      />,
    )

    await waitFor(() => {
      const latestTrendRequest = requests.filter((url) => url.includes('/api/inspection/sku-trend')).at(-1) ?? ''
      expect(latestTrendRequest).toContain('from=2026-05-18')
      expect(latestTrendRequest).toContain('to=2026-07-17')
    })
    expect(await screen.findByTestId('trend-today-marker')).toBeInTheDocument()
    expect(screen.getByText('今天')).toBeInTheDocument()
  })

  it('hides planned and buffered plan series for dates before today but keeps them for future dates', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-06-17T09:00:00+08:00'))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      productId: 'SKU-001',
      customerId: null,
      warehouseId: 'WH-001',
      from: '2026-06-16',
      to: '2026-06-18',
      openingInventoryQtyTon: '100.000',
      openingInventoryWarning: null,
      points: [
        {
          date: '2026-06-16',
          openingBalanceQtyTon: '100.000',
          plannedQtyTon: '9.000',
          bufferedPlannedQtyTon: '10.800',
          customerOrderQtyTon: '3.000',
          inboundQtyTon: '0.000',
          inventoryBalanceQtyTon: '97.000',
          inboundShipments: [],
          customerOrders: [{ id: 'ORDER-PAST', customerId: 'CUST-001', customerName: '塔斯汀', qtyTon: '3.000' }],
        },
        {
          date: '2026-06-18',
          openingBalanceQtyTon: '97.000',
          plannedQtyTon: '7.000',
          bufferedPlannedQtyTon: '8.400',
          customerOrderQtyTon: '0.000',
          inboundQtyTon: '0.000',
          inventoryBalanceQtyTon: '90.000',
          inboundShipments: [],
          customerOrders: [],
        },
      ],
    }))

    const { container } = render(
      <InventoryTimelinePage
        data={data}
        initialContext={{ warehouseId: 'WH-001', productId: 'SKU-001', from: '2026-06-16', to: '2026-06-18' }}
      />,
    )

    const table = await screen.findByRole('table', { name: '库存变更总表' })
    expect(within(table).getByText('2026/06/16')).toBeInTheDocument()
    expect(within(table).queryByText('9.000')).not.toBeInTheDocument()
    expect(within(table).queryByText('10.800')).not.toBeInTheDocument()
    expect(within(table).getByText('7.000')).toBeInTheDocument()
    expect(within(table).queryByText('8.400')).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '放大计划' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('trend-demand-bar-2026-06-16-plannedQtyTon')).not.toBeInTheDocument()
    expect(screen.queryByTestId('trend-demand-bar-2026-06-16-bufferedPlannedQtyTon')).not.toBeInTheDocument()
    expect(container.querySelector('[data-testid="trend-demand-bar-2026-06-18-plannedQtyTon"]')).toBeInTheDocument()
  })

  it('shows shipment and customer order contributors in the selected day detail', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      productId: 'SKU-001',
      customerId: null,
      warehouseId: 'WH-001',
      from: '2026-06-18',
      to: '2026-06-18',
      openingInventoryQtyTon: '100.000',
      openingInventoryWarning: null,
      points: [{
        date: '2026-06-18',
        openingBalanceQtyTon: '100.000',
        plannedQtyTon: '0.000',
        bufferedPlannedQtyTon: '0.000',
        customerOrderQtyTon: '30.000',
        inboundQtyTon: '80.000',
        inventoryBalanceQtyTon: '150.000',
        inboundShipments: [{ id: 'SHIP-001', shipmentCode: 'SHIP-001', qtyTon: '80.000' }],
        customerOrders: [{ id: 'ORDER-001', customerId: 'CUST-001', customerName: '塔斯汀', qtyTon: '30.000' }],
      }],
    }))

    render(
      <InventoryTimelinePage
        data={data}
        initialContext={{ warehouseId: 'WH-001', productId: 'SKU-001', from: '2026-06-18', to: '2026-06-18' }}
      />,
    )

    const detail = await screen.findByLabelText('选中日期明细')
    expect(within(detail).getByText('增加项')).toBeInTheDocument()
    expect(within(detail).getByText(/SHIP-001/)).toBeInTheDocument()
    expect(within(detail).getAllByText(/80.000 吨/).length).toBeGreaterThan(0)
    expect(within(detail).getByText('减少项')).toBeInTheDocument()
    expect(within(detail).getByText(/塔斯汀/)).toBeInTheDocument()
    expect(within(detail).getAllByText(/30.000 吨/).length).toBeGreaterThan(0)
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
