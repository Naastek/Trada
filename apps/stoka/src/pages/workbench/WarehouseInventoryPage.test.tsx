// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WarehouseInventoryPage } from './WarehouseInventoryPage'

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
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
      suggestedAction: '关注未来入仓',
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
      isSubstitutable: true,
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
      isSubstitutable: true,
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
      suggestedAction: '关注未来入仓',
    },
  ],
}

describe('WarehouseInventoryPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('marks shortage summary cards and inventory rows with restrained risk colors', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(overviewResponse))

    render(<WarehouseInventoryPage />)

    await screen.findByRole('heading', { name: '仓库产品池风险' })

    const summary = screen.getByLabelText('仓库库存风险汇总')
    expect(within(summary).getByText('当前缺口产品池').closest('.coverage-summary-card')).toHaveClass('coverage-summary-card--critical')
    expect(within(summary).getByText('未来缺口产品池').closest('.coverage-summary-card')).toHaveClass('coverage-summary-card--warning')
    expect(within(summary).getByText('最早缺货').closest('.coverage-summary-card')).toHaveClass('coverage-summary-card--critical')

    const poolPanel = screen.getByRole('heading', { name: '仓库产品池风险' }).closest('section') as HTMLElement
    const skuPanel = screen.getByRole('heading', { name: 'SKU 明细追溯' }).closest('section') as HTMLElement
    await waitFor(() => {
      expect(within(poolPanel).getByRole('row', { name: /当前缺口.*南沙仓.*起酥油/ })).toHaveClass('table-row--risk-critical')
      expect(within(poolPanel).getByRole('row', { name: /未来缺口.*上海仓.*奶油/ })).toHaveClass('table-row--risk-warning')
      expect(within(skuPanel).getByRole('row', { name: /当前缺口.*南沙仓.*土维艺起酥油/ })).toHaveClass('table-row--risk-critical')
      expect(within(skuPanel).getByRole('row', { name: /未来缺口.*上海仓.*稀奶油/ })).toHaveClass('table-row--risk-warning')
    })
  })
})
