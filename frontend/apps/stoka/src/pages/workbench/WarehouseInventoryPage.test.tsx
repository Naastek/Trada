// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WarehouseInventoryPage } from './WarehouseInventoryPage'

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
      currentAvailableQtyTon: '20.000',
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '40.000',
      futureShortageQtyTon: '0.000',
      nearestShortageDate: '2026-06-10',
      riskLevel: 'critical',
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
      currentAvailableQtyTon: '80.000',
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '25.000',
      nearestShortageDate: '2026-07-02',
      riskLevel: 'warning',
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
      currentOnHandQtyTon: '20.000',
      currentAvailableQtyTon: '20.000',
      currentAllocatedQtyTon: '0.000',
      frozenQtyTon: '0.000',
      safetyStockQtyTon: '0.000',
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '40.000',
      futureShortageQtyTon: '0.000',
      nearestShortageDate: '2026-06-10',
      nearestShortageCustomerId: 'CUST-001',
      nearestShortageCustomerName: '塔斯汀',
      riskLevel: 'critical',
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
      currentOnHandQtyTon: '80.000',
      currentAvailableQtyTon: '80.000',
      currentAllocatedQtyTon: '0.000',
      frozenQtyTon: '0.000',
      safetyStockQtyTon: '0.000',
      futureInboundQtyTon: '0.000',
      currentShortageQtyTon: '0.000',
      futureShortageQtyTon: '25.000',
      nearestShortageDate: '2026-07-02',
      nearestShortageCustomerId: 'CUST-002',
      nearestShortageCustomerName: '正新鸡排',
      riskLevel: 'warning',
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
    expect(screen.getByRole('status', { name: '数据同步状态' })).toHaveTextContent('已同步')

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
    expect(screen.queryByRole('status', { name: '数据同步状态' })).not.toBeInTheDocument()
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
