// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type CustomerOrdersOverviewResponse } from '../../types'
import { requestJson } from '../../api/client'
import { CustomerOrdersPage } from './CustomerOrdersPage'

const overviewFixture: CustomerOrdersOverviewResponse = {
  period: { startDate: '2026-11-01', endDate: '2026-11-30' },
  source: 'pacta',
  summary: {
    contractCount: 1,
    frameworkContractCount: 0,
    totalContractAgreedTon: '80.000',
    periodOrderedBoxQty: 1500,
    periodOrderedTon: '24.000',
    periodPendingPickupBoxQty: 500,
    periodPendingPickupTon: '8.000',
    periodPickedUpInTransitBoxQty: 1000,
    periodPickedUpInTransitTon: '16.000',
    periodReceivedBoxQty: 0,
    periodReceivedTon: '0.000',
    periodPlanTon: '48.000',
    orderCount: 2,
  },
  contractProgressRows: [
    {
      key: 'CUST-001::SKU-001',
      customerId: 'CUST-001',
      customerName: '正新鸡排',
      productId: 'SKU-001',
      productName: '紫维艺起酥油',
      productSpec: '16 kg/箱',
      packageUnit: '箱',
      unitWeightKg: 16,
      agreedQtyTon: '80.000',
      hasFrameworkContract: false,
      contractCount: 1,
      contractRemainingTon: '56.000',
      periodOrderedBoxQty: 1500,
      periodOrderedTon: '24.000',
      periodPendingPickupBoxQty: 500,
      periodPendingPickupTon: '8.000',
      periodPickedUpInTransitBoxQty: 1000,
      periodPickedUpInTransitTon: '16.000',
      periodReceivedBoxQty: 0,
      periodReceivedTon: '0.000',
      periodVarianceBoxQty: 0,
      periodPlanTon: '48.000',
      planFulfillmentPct: 50,
      contracts: [
        {
          contractId: 'CON-1',
          contractCode: 'FC-000001',
          originalContractNumber: 'HT-2026-1101',
          title: '正新销售合同',
          documentNature: 'contract',
          status: 'active',
          effectiveDate: '2026-11-01',
          expiryDate: '2026-11-30',
          agreedQuantity: 5000,
          agreedUnit: '箱',
          agreedQtyTon: 80,
          isFrameworkUnlimited: false,
          cumulativeOrderedPendingPickupBoxQty: 500,
          cumulativeOrderedPendingPickupTon: '8.000',
          cumulativePickedUpInTransitBoxQty: 1000,
          cumulativePickedUpInTransitTon: '16.000',
          cumulativeActualPickedUpBoxQty: 1000,
          cumulativeActualPickedUpTon: '16.000',
          cumulativeReceivedBoxQty: 0,
          cumulativeReceivedTon: '0.000',
          remainingAvailableQty: 3500,
          remainingAvailableTon: '56.000',
          periodOrderedBoxQty: 1500,
          periodOrderedTon: '24.000',
          periodPickedUpBoxQty: 1000,
          periodPickedUpTon: '16.000',
          periodReceivedBoxQty: 0,
          periodReceivedTon: '0.000',
        },
      ],
    },
  ],
  orders: [
    {
      id: 'LINE-1',
      batchCode: 'PD-000001',
      customerId: 'CUST-001',
      customerName: '正新鸡排',
      warehouseId: 'WH-001',
      warehouseName: '星双耀上海仓',
      productId: 'SKU-001',
      productName: '紫维艺起酥油',
      productSpec: '16 kg/箱',
      packageUnit: '箱',
      orderDate: '2026-11-09',
      pickupDate: '2026-11-10',
      shippingDate: '2026-11-10',
      arrivalDate: '2026-11-12',
      warehouseDeductionDate: '2026-11-10',
      actualReceivedDate: null,
      pickupStatus: 'picked_up',
      receiptStatus: 'pending_receipt',
      attributionStatus: 'matched',
      orderedBoxQty: 1000,
      orderedQtyTon: '16.000',
      outboundBoxQty: 1000,
      outboundQtyTon: '16.000',
      receivedBoxQty: null,
      receivedQtyTon: null,
      shipToLocationName: '正新华东DC',
      destinationCity: '上海',
      saleContracts: [
        {
          allocationId: 'ALLOC-1',
          folioContractId: 'CON-1',
          contractCode: 'FC-000001',
          originalContractNumber: 'HT-2026-1101',
          allocatedOrderedBoxQty: 1000,
          allocatedReceivedBoxQty: null,
          allocationStatus: 'confirmed',
        },
      ],
      coverageKnown: false,
      coverageShortageQtyTon: null,
      hasCoverageRisk: false,
      source: 'pacta',
    },
    {
      id: 'LINE-2',
      batchCode: 'PD-000002',
      customerId: 'CUST-001',
      customerName: '正新鸡排',
      warehouseId: 'WH-001',
      warehouseName: '星双耀上海仓',
      productId: 'SKU-001',
      productName: '紫维艺起酥油',
      productSpec: '16 kg/箱',
      packageUnit: '箱',
      orderDate: '2026-11-10',
      pickupDate: null,
      shippingDate: null,
      arrivalDate: '2026-11-15',
      warehouseDeductionDate: '2026-11-15',
      actualReceivedDate: null,
      pickupStatus: 'pending_pickup',
      receiptStatus: 'pending_receipt',
      attributionStatus: 'matched',
      orderedBoxQty: 500,
      orderedQtyTon: '8.000',
      outboundBoxQty: 500,
      outboundQtyTon: '8.000',
      receivedBoxQty: null,
      receivedQtyTon: null,
      shipToLocationName: null,
      destinationCity: null,
      saleContracts: [],
      coverageKnown: true,
      coverageShortageQtyTon: '2.000',
      hasCoverageRisk: true,
      source: 'pacta',
    },
  ],
}

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    requestJson: vi.fn(async (url: string) => {
      if (url.startsWith('/api/customer-orders/overview')) return overviewFixture
      return actual.requestJson(url)
    }),
  }
})

const data: AppData = {
  ...emptyData,
  customers: [{ id: 'CUST-001', customer_code: 'ZX', customer_name: '正新鸡排' }],
  warehouses: [
    {
      id: 'WH-001',
      warehouse_code: 'SH',
      warehouse_name: '星双耀上海仓',
      port_name: '上海',
      region: '华东',
      warehouse_type: '星双耀港口大仓',
      status: 'active',
    },
  ],
  products: [
    {
      id: 'SKU-001',
      product_code: 'OIL-16',
      product_name: '紫维艺起酥油',
      product_family: '起酥油',
      specification: '16 kg/箱',
      box_weight_kg: '16',
      box_conversion_rate: '62.5',
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
  ],
}

describe('CustomerOrdersPage read-only view', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-12T10:00:00+08:00'))
  })

  afterEach(() => {
    vi.mocked(requestJson).mockClear()
    vi.useRealTimers()
    window.history.replaceState(null, '', '/trada/stoka/')
  })

  it('renders contract-vs-order summary, expandable contracts, and read-only order details with zero write actions', async () => {
    const user = userEvent.setup()
    render(<CustomerOrdersPage data={data} />)

    expect(await screen.findByRole('table', { name: '期间合同与订单拿货汇总表' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: '客户订单' })).toBeInTheDocument()
    expect(screen.getByText('50%')).toBeInTheDocument()
    expect(screen.getByText('剩余可用 56 吨')).toBeInTheDocument()

    // Expand contract sub-rows
    await user.click(screen.getByRole('button', { name: /展开 正新鸡排 紫维艺起酥油 合同明细/ }))
    const subtable = screen.getByRole('table', { name: '正新鸡排 紫维艺起酥油 关联销售合同明细' })
    expect(within(subtable).getByText('HT-2026-1101')).toBeInTheDocument()
    expect(within(subtable).getByText('FC-000001')).toBeInTheDocument()

    // Lower detail table shows both orders, contract numbers, statuses, and zero write actions
    const detailTable = screen.getByRole('table', { name: '客户订单履约明细表' })
    expect(within(detailTable).getByText('PD-000001')).toBeInTheDocument()
    expect(within(detailTable).getByText('PD-000002')).toBeInTheDocument()
    expect(within(detailTable).getByText('已提货在途')).toBeInTheDocument()
    expect(within(detailTable).getByText('未提货')).toBeInTheDocument()
    expect(within(detailTable).getByText('缺口 2 吨')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /新增|编辑|删除|保存订单/ })).not.toBeInTheDocument()

    // Quick link to Pacta order entry workbench
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    await user.click(screen.getByRole('button', { name: '去 Pacta 录单' }))
    expect(openSpy).toHaveBeenCalledWith('/trada/pacta/?view=orders', '_blank', 'noopener,noreferrer')
    openSpy.mockRestore()
  })
})
