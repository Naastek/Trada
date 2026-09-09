// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WarehouseInventoryPage } from './WarehouseInventoryPage'
import { useLayoutEffect } from 'react'

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

const historyResponse = {
  warehouseId: 'WH-001',
  warehouseName: '南沙仓',
  productId: 'SKU-001',
  productName: '土维艺起酥油',
  points: [
    {
      id: 'SNAP-001',
      kind: 'confirmed',
      source: 'manual_alignment',
      sourceLabel: '手动对齐',
      happenedAt: '2026-06-08T10:00:00.000Z',
      effectiveDate: '2026-06-08',
      qtyTon: '20.000',
      balanceQtyTon: '20.000',
      reason: '月末盘点对齐',
    },
    {
      id: 'SHIP-001',
      kind: 'expected',
      source: 'shipment',
      sourceLabel: '预计入仓',
      happenedAt: '2026-06-11T00:00:00.000Z',
      effectiveDate: '2026-06-11',
      qtyTon: '45.000',
      shipmentId: 'SHIP-001',
      shipmentCode: 'STK-20260611',
    },
  ],
}

const overviewResponse = {
  transitSnapshotAvailable: true,
  today: '2026-06-09',
  horizonEnd: '2026-09-07',
  summary: {
    currentShortageCount: 1,
    futureShortageCount: 1,
    okCount: 1,
    currentShortageQtyTon: '40.000',
    futureShortageQtyTon: '80.000',
    earliestShortageDate: '2026-06-10',
    affectedCustomerCount: 2,
  },
  pools: [
    {
      id: 'WH-001::起酥油',
      warehouseId: 'WH-001',
      warehouseCode: 'WH-001',
      warehouseName: '南沙仓',
      productFamily: '起酥油',
      productIds: ['SKU-001'],
      productLabels: ['土维艺起酥油'],
      acceptedCoverageProductIds: ['SKU-001'],
      acceptedCoverageProductLabels: ['土维艺起酥油'],
      currentInventoryQtyTon: '20.000',
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '40.000',
      futureShortageQtyTon: '0.000',
      nearestShortageDate: '2026-06-10',
      riskLevel: 'critical',
      forecastKnown: true,
      acceptedCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }],
      demandCustomers: [{
        customerId: 'CUST-001',
        customerName: '塔斯汀',
        requiredQtyTon: '60.000',
        allocatedQtyTon: '20.000',
        shortageQtyTon: '40.000',
        nearestShortageDate: '2026-06-10',
        acceptedProductIds: ['SKU-001'],
      }],
      demandCustomerCount: 1,
      affectedCustomerCount: 1,
      suggestedAction: '立刻安排补货',
      skuRows: [],
    },
    {
      id: 'WH-002::奶油',
      warehouseId: 'WH-002',
      warehouseCode: 'WH-002',
      warehouseName: '上海仓',
      productFamily: '奶油',
      productIds: ['SKU-002'],
      productLabels: ['稀奶油'],
      acceptedCoverageProductIds: ['SKU-002'],
      acceptedCoverageProductLabels: ['稀奶油'],
      currentInventoryQtyTon: '80.000',
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '25.000',
      nearestShortageDate: '2026-07-02',
      riskLevel: 'warning',
      forecastKnown: true,
      acceptedCustomers: [{ customerId: 'CUST-002', customerName: '正新鸡排' }],
      demandCustomers: [{
        customerId: 'CUST-002',
        customerName: '正新鸡排',
        requiredQtyTon: '105.000',
        allocatedQtyTon: '80.000',
        shortageQtyTon: '25.000',
        nearestShortageDate: '2026-07-02',
        acceptedProductIds: ['SKU-002'],
      }],
      demandCustomerCount: 1,
      affectedCustomerCount: 1,
      suggestedAction: '关注船期安排',
      skuRows: [],
    },
  ],
  rows: [
    {
      warehouseId: 'WH-001',
      warehouseCode: 'WH-001',
      warehouseName: '南沙仓',
      productId: 'SKU-001',
      productCode: 'SKU-001',
      productName: '土维艺起酥油',
      productFamily: '起酥油',
      currentInventoryQtyTon: '20.000',
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '40.000',
      futureShortageQtyTon: '0.000',
      nearestShortageDate: '2026-06-10',
      nearestShortageCustomerId: 'CUST-001',
      nearestShortageCustomerName: '塔斯汀',
      riskLevel: 'critical',
      forecastKnown: true,
      acceptedCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }],
      demandCustomers: [{
        customerId: 'CUST-001',
        customerName: '塔斯汀',
        requiredQtyTon: '60.000',
        allocatedQtyTon: '20.000',
        shortageQtyTon: '40.000',
        nearestShortageDate: '2026-06-10',
        acceptedProductIds: ['SKU-001'],
      }],
      suggestedAction: '立刻安排补货',
    },
    {
      warehouseId: 'WH-002',
      warehouseCode: 'WH-002',
      warehouseName: '上海仓',
      productId: 'SKU-002',
      productCode: 'SKU-002',
      productName: '稀奶油',
      productFamily: '奶油',
      currentInventoryQtyTon: '80.000',
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '25.000',
      nearestShortageDate: '2026-07-02',
      nearestShortageCustomerId: 'CUST-002',
      nearestShortageCustomerName: '正新鸡排',
      riskLevel: 'warning',
      forecastKnown: true,
      acceptedCustomers: [{ customerId: 'CUST-002', customerName: '正新鸡排' }],
      demandCustomers: [{
        customerId: 'CUST-002',
        customerName: '正新鸡排',
        requiredQtyTon: '105.000',
        allocatedQtyTon: '80.000',
        shortageQtyTon: '25.000',
        nearestShortageDate: '2026-07-02',
        acceptedProductIds: ['SKU-002'],
      }],
      suggestedAction: '关注船期安排',
    },
  ],
}

describe('WarehouseInventoryPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('renders independent overlapping period quantities and retains partially unknown combinations', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-09T04:00:00Z'))
    const ranges = [
      { key: 'this_week', label: '本周', start: '2026-06-08', end: '2026-06-14' },
      { key: 'next_week', label: '下周', start: '2026-06-15', end: '2026-06-21' },
      { key: 'this_month', label: '本月', start: '2026-06-01', end: '2026-06-30' },
      { key: 'next_month', label: '下月', start: '2026-07-01', end: '2026-07-31' },
    ]
    const base = overviewResponse.rows[0]
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost')
      const partial = url.searchParams.get('today') === '2026-07-01'
      return jsonResponse({ ...overviewResponse, rows: [
        { ...base, currentShortageQtyTon: '0', futureShortageQtyTon: '12', riskLevel: 'warning' },
        { ...base, productId: 'PARTIAL', productName: '部分待确认', currentShortageQtyTon: '0', futureShortageQtyTon: '0', riskLevel: 'ok', forecastKnown: !partial },
        { ...base, productId: 'OK', productName: '全部已满足', currentShortageQtyTon: '0', futureShortageQtyTon: '0', riskLevel: 'ok' },
      ] })
    })
    render(<WarehouseInventoryPage overviewOnly ranges={ranges} />)
    expect(await screen.findByText('部分待确认')).toBeInTheDocument()
    expect(screen.getAllByText('12 吨缺口')).toHaveLength(4)
    expect(screen.queryByText('48 吨缺口')).not.toBeInTheDocument()
    expect(screen.getByText('预测待确认')).toBeInTheDocument()
    expect(screen.queryByText('全部已满足')).not.toBeInTheDocument()
    expect(screen.getByText(/其余已满足，1 个仓库/)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(fetchMock.mock.calls.map(([input]) => new URL(String(input), 'http://localhost').searchParams.get('horizonDays'))).toEqual(['6', '7', '22', '31'])
  })

  it('retains known period gaps when another period request fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-09T04:00:00Z'))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => String(input).includes('horizonDays=7')
      ? new Response(JSON.stringify({ message: '暂不可用' }), { status: 503, headers: { 'Content-Type': 'application/json' } })
      : jsonResponse(overviewResponse))
    render(<WarehouseInventoryPage overviewOnly ranges={[
      { key: 'this_week', label: '本周', start: '2026-06-09', end: '2026-06-14' },
      { key: 'next_week', label: '下周', start: '2026-06-15', end: '2026-06-21' },
    ]} />)
    expect(await screen.findByText('40 吨缺口')).toBeInTheDocument()
    expect(screen.getAllByText('读取失败')).toHaveLength(2)
    expect(screen.queryByText(/全部满足/)).not.toBeInTheDocument()
  })

  it('shows every shortage and unknown row while collapsing satisfied combinations', async () => {
    const onOpenShortage = vi.fn()
    const base = overviewResponse.rows[0]
    const satisfied = { ...base, productId: 'OK', productName: '已满足产品', riskLevel: 'ok', forecastKnown: true, currentShortageQtyTon: '0', futureShortageQtyTon: '0' }
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ ...overviewResponse, transitSnapshotAvailable: true, rows: [
      satisfied,
      { ...satisfied, productId: 'UNKNOWN', productName: '待确认产品', forecastKnown: false },
      ...Array.from({ length: 8 }, (_, index) => ({ ...base, productId: `GAP-${index}`, productName: `缺口产品${index}`, forecastKnown: true })),
      { ...base, productId: 'FUTURE', productName: '未来缺口产品', currentShortageQtyTon: '0', futureShortageQtyTon: '10', riskLevel: 'warning', forecastKnown: true },
    ] }))
    render(<WarehouseInventoryPage embedded overviewOnly onOpenShortage={onOpenShortage} />)
    expect(await screen.findByText(/其余已满足，1 个仓库/)).toBeInTheDocument()
    expect(screen.queryByText('已满足产品 / 起酥油')).not.toBeInTheDocument()
    expect(screen.getByText('待确认产品 / 起酥油')).toBeInTheDocument()
    expect(screen.getByText('缺口产品7 / 起酥油')).toBeInTheDocument()
    expect(screen.getByText('未来缺口产品 / 起酥油')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '风险筛选' })).not.toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: '查看缺口明细' })[0])
    expect(onOpenShortage).toHaveBeenCalledWith(expect.objectContaining({ warehouseId: 'WH-001', productId: 'GAP-0' }))
    expect(screen.queryByText(/全部满足/)).not.toBeInTheDocument()
  })

  it.each([
    ['confirmed', true, [{ forecastKnown: true, currentShortageQtyTon: '0', futureShortageQtyTon: '0' }], true],
    ['missing transit', false, [{ forecastKnown: true, currentShortageQtyTon: '0', futureShortageQtyTon: '0' }], false],
    ['unknown stock', true, [{ forecastKnown: false, currentShortageQtyTon: '0', futureShortageQtyTon: '0' }], false],
    ['missing evidence', undefined, [{ forecastKnown: undefined, currentShortageQtyTon: '0', futureShortageQtyTon: '0' }], false],
    ['missing quantity', true, [{ forecastKnown: true, currentShortageQtyTon: null, futureShortageQtyTon: '0' }], false],
    ['empty', true, [], false],
  ])('only declares all satisfied with usable evidence: %s', async (_name, transitSnapshotAvailable, entries, allSatisfied) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ ...overviewResponse, transitSnapshotAvailable, rows: entries.map((entry) => ({ ...overviewResponse.rows[0], riskLevel: 'ok', ...entry })) }))
    render(<WarehouseInventoryPage embedded overviewOnly />)
    await waitFor(() => expect(screen.queryByText('读取中')).not.toBeInTheDocument())
    expect(Boolean(screen.queryByText(/全部满足/))).toBe(allSatisfied)
    if (allSatisfied) expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('merges inventory and customer demand into one table and follows the overview period', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-09T04:00:00Z'))
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (
      jsonResponse(String(input).includes('inventory-history') ? historyResponse : overviewResponse)
    ))
    const page = render(<WarehouseInventoryPage embedded overviewOnly range={{ start: '2026-06-01', end: '2026-06-30' }} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('today=2026-06-09&horizonDays=22'), expect.any(Object)))
    expect(screen.getByRole('heading', { name: '仓库缺口与待确认' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '仓库产品池风险' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '查询条件' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('预测窗口')).not.toBeInTheDocument()
    await user.click((await screen.findAllByRole('button', { name: '查看历史' }))[0])
    expect(await screen.findByRole('dialog', { name: '库存历史' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '关闭' }))
    page.rerender(<WarehouseInventoryPage embedded overviewOnly range={{ start: '2026-07-01', end: '2026-07-31' }} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('today=2026-07-01&horizonDays=31'), expect.any(Object)))
  })

  it('does not request a forecast for a historical period or retain a late response from it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-09T04:00:00Z'))
    let finish!: (response: Response) => void
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const page = render(<WarehouseInventoryPage embedded overviewOnly range={{ start: '2026-06-01', end: '2026-06-30' }} />)
    page.rerender(<WarehouseInventoryPage embedded overviewOnly range={{ start: '2026-05-01', end: '2026-05-31' }} />)
    expect(screen.getByText('所选周期已结束，当前库存不用于历史预测')).toBeInTheDocument()
    finish(jsonResponse(overviewResponse))
    await waitFor(() => expect(screen.queryByRole('button', { name: '查看历史' })).not.toBeInTheDocument())
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('hides previous inventory on the first commit of a changed period before passive effects', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-09T04:00:00Z'))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(overviewResponse))
    const firstCommitRows = new Map<string, number>()
    function Probe({ start, end }: { start: string; end: string }) {
      useLayoutEffect(() => {
        firstCommitRows.set(start, screen.queryAllByRole('button', { name: '查看历史' }).length)
      }, [start])
      return <WarehouseInventoryPage embedded overviewOnly range={{ start, end }} />
    }
    const page = render(<Probe start="2026-06-01" end="2026-06-30" />)
    await screen.findAllByRole('button', { name: '查看历史' })
    page.rerender(<Probe start="2026-07-01" end="2026-07-31" />)
    expect(firstCommitRows.get('2026-07-01')).toBe(0)
    await screen.findAllByRole('button', { name: '查看历史' })
    page.rerender(<Probe start="2026-05-01" end="2026-05-31" />)
    expect(firstCommitRows.get('2026-05-01')).toBe(0)
  })

  it('does not replace a newly opened inventory history with an older response', async () => {
    const user = userEvent.setup()
    let finishFirst!: (response: Response) => void
    let historyCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('inventory-history')) {
        historyCalls += 1
        if (historyCalls === 1) return new Promise((resolve) => { finishFirst = resolve })
        return jsonResponse({ ...historyResponse, warehouseName: '第二次库存历史', points: [] })
      }
      return jsonResponse(overviewResponse)
    })
    render(<WarehouseInventoryPage />)
    const actions = await screen.findAllByRole('button', { name: '查看历史' })
    await user.click(actions[0])
    await user.click(screen.getByRole('button', { name: '关闭' }))
    await user.click(actions[1])
    expect(await screen.findByText('第二次库存历史 / 土维艺起酥油')).toBeInTheDocument()
    finishFirst(jsonResponse(historyResponse))
    await waitFor(() => expect(screen.getByText('第二次库存历史 / 土维艺起酥油')).toBeInTheDocument())
    expect(screen.queryByText('南沙仓 / 土维艺起酥油')).not.toBeInTheDocument()
  })

  it('renders risk rows first, removes the summary grid, and leaves filters last', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(overviewResponse))

    render(<WarehouseInventoryPage />)

    expect(await screen.findByRole('heading', { name: '仓库产品池' })).toBeInTheDocument()
    await screen.findByRole('heading', { name: '仓库产品池风险' })
    expect(screen.queryByLabelText('仓库产品池风险汇总')).not.toBeInTheDocument()
    expect(screen.queryByText('当前缺口池')).not.toBeInTheDocument()
    expect(screen.queryByText('未来缺口池')).not.toBeInTheDocument()
    expect(screen.queryByText('影响客户数')).not.toBeInTheDocument()

    const poolPanel = screen.getByRole('heading', { name: '仓库产品池风险' }).closest('section') as HTMLElement
    const skuPanel = screen.getByRole('heading', { name: 'SKU 明细追溯' }).closest('section') as HTMLElement
    const filterPanel = screen.getByRole('heading', { name: '查询条件' }).closest('section') as HTMLElement
    await waitFor(() => {
      expect(within(poolPanel).getByRole('row', { name: /当前缺口.*南沙仓.*起酥油/ })).toHaveClass('table-row--risk-critical')
      expect(within(poolPanel).getByRole('row', { name: /未来缺口.*上海仓.*奶油/ })).toHaveClass('table-row--risk-warning')
      expect(within(skuPanel).getByRole('row', { name: /当前缺口.*南沙仓.*土维艺起酥油/ })).toHaveClass('table-row--risk-critical')
      expect(within(skuPanel).getByRole('row', { name: /未来缺口.*上海仓.*稀奶油/ })).toHaveClass('table-row--risk-warning')
    })
    expect(poolPanel.compareDocumentPosition(filterPanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(skuPanel.compareDocumentPosition(filterPanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(filterPanel.parentElement?.lastElementChild).toBe(filterPanel)
  })

  it('keeps a missing current transit snapshot neutral and pending instead of treating zero forecast values as covered', async () => {
    const unknownPool = {
      ...overviewResponse.pools[0],
      riskLevel: 'unknown',
      forecastKnown: false,
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '0.000',
      nearestShortageDate: null,
      suggestedAction: '缺少当前在途快照，预计到货及预测缺口待确认',
    }
    const unknownRow = {
      ...overviewResponse.rows[0],
      riskLevel: 'unknown',
      forecastKnown: false,
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '0.000',
      nearestShortageDate: null,
      suggestedAction: '缺少当前在途快照，预计到货及预测缺口待确认',
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...overviewResponse,
      transitSnapshotAvailable: false,
      summary: { ...overviewResponse.summary, unknownCount: 1 },
      pools: [unknownPool],
      rows: [unknownRow],
    }))

    render(<WarehouseInventoryPage />)

    expect(await screen.findByText('缺少当前在途快照，窗口入仓、预测缺口和断货日期待确认。')).toBeInTheDocument()
    const poolPanel = screen.getByRole('heading', { name: '仓库产品池风险' }).closest('section') as HTMLElement
    const skuPanel = screen.getByRole('heading', { name: 'SKU 明细追溯' }).closest('section') as HTMLElement
    expect(within(poolPanel).getByRole('row', { name: /预测待确认.*南沙仓.*起酥油.*待确认.*待确认.*待确认/ })).toHaveClass('table-row--risk-neutral')
    expect(within(skuPanel).getByRole('row', { name: /预测待确认.*南沙仓.*土维艺起酥油.*待确认.*待确认.*待确认/ })).toHaveClass('table-row--risk-neutral')
    expect(screen.getByRole('button', { name: '预测待确认' })).toBeInTheDocument()
    expect(screen.queryByText('不断货')).not.toBeInTheDocument()
  })

  it('marks missing current inventory as pending instead of displaying zero', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      ...overviewResponse,
      pools: [{ ...overviewResponse.pools[0], currentInventoryQtyTon: null }],
      rows: [{ ...overviewResponse.rows[0], currentInventoryQtyTon: null }],
    }))

    render(<WarehouseInventoryPage />)

    const poolPanel = (await screen.findByRole('heading', { name: '仓库产品池风险' })).closest('section') as HTMLElement
    const skuPanel = screen.getByRole('heading', { name: 'SKU 明细追溯' }).closest('section') as HTMLElement
    const poolRow = within(poolPanel).getByRole('row', { name: /南沙仓.*起酥油.*待确认/ }) as HTMLTableRowElement
    const skuRow = within(skuPanel).getByRole('row', { name: /南沙仓.*土维艺起酥油.*待确认/ }) as HTMLTableRowElement
    expect(poolRow.cells[3]).toHaveTextContent('待确认')
    expect(poolRow.cells[3]).not.toHaveTextContent('0 吨')
    expect(skuRow.cells[3]).toHaveTextContent('待确认')
    expect(skuRow.cells[3]).not.toHaveTextContent('0 吨')
  })

  it('shows sync status instead of a refresh button and reloads when date controls change', async () => {
    const user = userEvent.setup()
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      requests.push(String(input))
      return jsonResponse(overviewResponse)
    })

    render(<WarehouseInventoryPage />)

    expect(await screen.findByRole('heading', { name: '仓库产品池' })).toBeInTheDocument()
    await screen.findByRole('heading', { name: '仓库产品池风险' })
    expect(screen.queryByRole('button', { name: '刷新' })).not.toBeInTheDocument()
    expect(screen.getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取')

    await user.clear(screen.getByLabelText('起始日期'))
    await user.type(screen.getByLabelText('起始日期'), '2026-06-18')
    await waitFor(() => {
      expect(requests.some((url) => url.includes('today=2026-06-18'))).toBe(true)
    })

    await user.click(screen.getByRole('combobox', { name: '选择预测窗口' }))
    await user.click(within(screen.getByRole('group', { name: '预测窗口选项' })).getByRole('option', { name: '60 天' }))
    await waitFor(() => {
      expect(requests.some((url) => url.includes('horizonDays=60'))).toBe(true)
    })
  })

  it('renders as an embedded warehouse-pool lens without its own page heading', async () => {
    const onSyncStatusChange = vi.fn()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(overviewResponse))

    render(<WarehouseInventoryPage embedded onSyncStatusChange={onSyncStatusChange} />)

    await screen.findByRole('heading', { name: '仓库产品池风险' })
    expect(screen.queryByRole('heading', { name: '仓库产品池', level: 1 })).not.toBeInTheDocument()
    expect(screen.queryByText(/仓库产品池：大仓 x 产品系列 库存与备选覆盖/)).not.toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '数据读取状态' })).not.toBeInTheDocument()
    await waitFor(() => {
      expect(onSyncStatusChange).toHaveBeenCalledWith(expect.any(Object))
    })
  })

  it('opens the SKU timeline from SKU detail rows when supplied by the workbench', async () => {
    const user = userEvent.setup()
    const onOpenTrend = vi.fn()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(overviewResponse))

    render(<WarehouseInventoryPage onOpenTrend={onOpenTrend} />)

    const skuPanel = (await screen.findByRole('heading', { name: 'SKU 明细追溯' })).closest('section') as HTMLElement
    await user.click(within(skuPanel).getAllByRole('button', { name: '看 SKU 时间线' })[0])

    expect(onOpenTrend).toHaveBeenCalledWith({
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      from: expect.any(String),
      to: '2026-09-07',
    })
  })

  it('opens SKU inventory history on demand and shows confirmed and expected points', async () => {
    const user = userEvent.setup()
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requests.push(url)
      if (url.includes('/api/warehouses/WH-001/inventory-history')) return jsonResponse(historyResponse)
      return jsonResponse(overviewResponse)
    })

    render(<WarehouseInventoryPage />)

    const skuPanel = (await screen.findByRole('heading', { name: 'SKU 明细追溯' })).closest('section') as HTMLElement
    await user.click(within(skuPanel).getAllByRole('button', { name: '查看历史' })[0])

    expect(requests.some((url) => url.includes('/api/warehouses/WH-001/inventory-history?productId=SKU-001'))).toBe(true)
    const drawer = await screen.findByRole('dialog', { name: '库存历史' })
    expect(within(drawer).getByText('南沙仓 / 土维艺起酥油')).toBeInTheDocument()
    expect(within(drawer).getByRole('row', { name: /已确认.*手动对齐.*2026\/06\/08.*20.*20.*月末盘点对齐/ })).toHaveClass('table-row--risk-covered')
    expect(within(drawer).getByRole('row', { name: /预计.*预计入仓.*2026\/06\/11.*45.*STK-20260611/ })).toHaveClass('table-row--risk-warning')
  })
})
