import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData } from '../../types'
import { FullMatrixPage } from './FullMatrixPage'

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

const data = {
  ...emptyData,
  customers: [{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' }],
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

const matrixResponse = {
  from: '2026-06-01',
  to: '2026-06-07',
  grain: 'week',
  planPostingMode: 'linear',
  calculationRunId: null,
  asOf: null,
  periods: [{ key: '2026-06-01', label: 'W23 06-01~06-07', start: '2026-06-01', end: '2026-06-07' }],
  summary: {
    comboCount: 1,
    totalRowCount: 1,
    riskComboCount: 1,
    p0p1ComboCount: 1,
    openAlertCount: 0,
    lowestProjectedBalanceQtyTon: '-100.000',
    earliestStockoutDate: '2026-06-01',
  },
  rows: [{
    rowKey: 'CUST-001::SKU-001::WH-001',
    customerId: 'CUST-001',
    customerName: '塔斯汀',
    productId: 'SKU-001',
    productCode: 'SKU-001',
    productName: '起酥油',
    warehouseId: 'WH-001',
    warehouseCode: 'WH-001',
    warehouseName: '南沙仓',
    currentInventoryQtyTon: '200.000',
    dailyConsumptionQtyTon: '30.000',
    currentRunwayDays: 6.7,
    lowestProjectedBalanceQtyTon: '-100.000',
    earliestRiskDate: '2026-06-01',
    nearestRiskLevel: 'P1',
    hasRisk: true,
    cells: {
      '2026-06-01': {
        periodKey: '2026-06-01',
        periodLabel: 'W23 06-01~06-07',
        periodStart: '2026-06-01',
        periodEnd: '2026-06-07',
        openingBalanceQtyTon: '200.000',
        inboundQtyTon: '0.000',
        customerOrderQtyTon: '80.000',
        actualPickupQtyTon: '80.000',
        plannedQtyTon: '300.000',
        bufferedPlannedQtyTon: '360.000',
        uncoveredPlannedQtyTon: '220.000',
        projectedDemandQtyTon: '300.000',
        shortageQtyTon: '40.000',
        openAlertCount: 0,
        alertRiskLevel: null,
        riskLevel: 'P1',
        status: 'missing',
        netChangeQtyTon: '-300.000',
        projectedBalanceQtyTon: '-100.000',
        runwayDays: -3.3,
      },
    },
  }],
  truncated: false,
  totalRowCount: 1,
}

const detailResponse = {
  context: {
    customerId: 'CUST-001',
    productId: 'SKU-001',
    warehouseId: 'WH-001',
    from: '2026-06-01',
    to: '2026-06-07',
    today: '2026-06-01',
  },
  orders: [{
    id: 'PICK-FULL-MATRIX-DETAIL',
    outboundDate: '2026-06-02',
    qtyTon: '50.000',
    boxQty: 50,
    status: 'posted',
    source: 'manual',
    remark: '门店补货',
    createdAt: '2026-06-01T08:00:00.000Z',
  }],
  plans: [{
    splitId: 'SPLIT-FULL-MATRIX-DETAIL',
    planId: 'PLAN-FULL-MATRIX-DETAIL',
    customerId: 'CUST-001',
    warehouseId: 'WH-001',
    productId: 'SKU-001',
    planStartDate: '2026-06-01',
    planEndDate: '2026-06-30',
    lifecycleStatus: 'in_progress',
    orderHorizon: 'current',
    remainingStartDate: '2026-06-03',
    remainingEndDate: '2026-06-30',
    periodStart: '2026-06-03',
    periodEnd: '2026-06-07',
    periodPlannedQtyTon: '50.000',
    periodBufferedQtyTon: '50.000',
    splitQtyTon: '300.000',
    bufferedQtyTon: '300.000',
  }],
  inventories: [{
    id: 'INV-FULL-MATRIX-DETAIL',
    onHandQtyTon: '200.000',
    availableQtyTon: '185.000',
    allocatedQtyTon: '10.000',
    frozenQtyTon: '5.000',
    safetyStockQtyTon: '0.000',
    balanceDate: '2026-06-01',
    updateSource: 'manual',
    updateTime: '2026-06-01T08:00:00.000Z',
    status: 'normal',
  }],
  shipments: [{
    id: 'SHIP-FULL-MATRIX-DETAIL',
    shipmentCode: 'SHIP-DETAIL-001',
    inboundDate: '2026-06-05',
    quantityTon: '80.000',
    eta: '2026-06-03',
    expectedWarehouseDate: '2026-06-05',
    expectedAvailableDate: '2026-06-05',
    status: 'planned',
    remark: '已订舱',
    updatedAt: '2026-06-01T08:00:00.000Z',
  }],
}

describe('FullMatrixPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows customer period demand as the default matrix signal', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
        onOpenShipments={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const demandCell = within(table).getByRole('button', { name: /塔斯汀.*客户需求 300 吨/ })

    await waitFor(() => {
      expect(screen.getByLabelText('指标')).toHaveValue('demand')
    })
    expect(within(table).queryByText('SKU-001')).not.toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '客户 / 产品' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '产品' })).not.toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '大仓 / 当前库存' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '大仓库存' })).not.toBeInTheDocument()
    expect(within(table).getByText('南沙仓')).toBeInTheDocument()
    expect(within(table).getByText('200 吨')).toBeInTheDocument()
    expect(within(table).queryByText(/日耗/)).not.toBeInTheDocument()
    expect(within(table).queryByText(/周转/)).not.toBeInTheDocument()
    expect(demandCell).toHaveAccessibleName(/起酥油/)
    expect(demandCell).toHaveAccessibleName(/南沙仓/)
    expect(demandCell).toHaveAccessibleName(/2026\/06\/01 至 2026\/06\/07/)
    expect(demandCell).toHaveAccessibleName(/断供/)
    expect(demandCell).toHaveClass('full-matrix-cell--missing')
    expect(demandCell).toHaveTextContent('300 吨')
    expect(demandCell).not.toHaveTextContent('断供')
    expect(within(demandCell).queryByText('客户需求')).not.toBeInTheDocument()
    expect(screen.getByText('主值：客户需求 · 单位：吨')).toBeInTheDocument()
    expect(within(demandCell).getByText('订单')).toBeInTheDocument()
    expect(within(demandCell).getByText('80')).toBeInTheDocument()
    expect(within(demandCell).getByText('计划')).toBeInTheDocument()
    expect(within(demandCell).getByText('220')).toBeInTheDocument()
    expect(within(demandCell).getByText('期末')).toBeInTheDocument()
    expect(within(demandCell).getByText('-100')).toBeInTheDocument()
    expect(within(demandCell).getByText('库存缺口')).toBeInTheDocument()
    expect(within(demandCell).getByText('100')).toBeInTheDocument()
    expect(demandCell).not.toHaveTextContent('期末余量')
    expect(demandCell).not.toHaveTextContent('预警')

    const legend = screen.getByRole('img', { name: '颜色说明' })
    expect(within(legend).getAllByText(/没问题|风险|高风险|断供/)).toHaveLength(4)
    expect(legend).toHaveTextContent('没问题')
    expect(legend).toHaveTextContent('风险')
    expect(legend).toHaveTextContent('高风险')
    expect(legend).toHaveTextContent('断供')
    expect(legend).not.toHaveTextContent('稳')
    expect(legend).not.toHaveTextContent('关注')
    expect(legend).not.toHaveTextContent('无变化')
  })

  it('maps backend matrix states into four visible card colors', async () => {
    const statusRows = [
      { key: 'covered', customerName: '绿档客户', status: 'covered', label: '没问题', className: 'full-matrix-cell--ok' },
      { key: 'none', customerName: '空档客户', status: 'none', label: '没问题', className: 'full-matrix-cell--ok' },
      { key: 'warning', customerName: '黄档客户', status: 'warning', label: '风险', className: 'full-matrix-cell--risk' },
      { key: 'risk', customerName: '橙档客户', status: 'risk', label: '风险', className: 'full-matrix-cell--risk' },
      { key: 'critical', customerName: '红档客户', status: 'critical', label: '高风险', className: 'full-matrix-cell--critical' },
      { key: 'missing', customerName: '黑档客户', status: 'missing', label: '断供', className: 'full-matrix-cell--missing' },
    ]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse,
      summary: {
        ...matrixResponse.summary,
        comboCount: statusRows.length,
        totalRowCount: statusRows.length,
      },
      rows: statusRows.map(({ key, customerName, status }) => ({
        ...matrixResponse.rows[0],
        rowKey: key,
        customerId: key,
        customerName,
        cells: {
          '2026-06-01': {
            ...matrixResponse.rows[0].cells['2026-06-01'],
            status,
            projectedDemandQtyTon: status === 'none' ? '0.000' : '300.000',
            projectedBalanceQtyTon: status === 'missing' ? '-100.000' : '100.000',
            shortageQtyTon: status === 'missing' ? '100.000' : '0.000',
          },
        },
      })),
      totalRowCount: statusRows.length,
    }))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
        onOpenShipments={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    for (const row of statusRows) {
      const card = within(table).getByRole('button', { name: new RegExp(`${row.customerName}.*${row.label}`) })
      expect(card).toHaveClass(row.className)
      expect(card.className).not.toMatch(/full-matrix-cell--covered|full-matrix-cell--warning|full-matrix-cell--none/)
    }
  })

  it('keeps customer demand details visible after switching matrix metric', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
        onOpenShipments={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })
    fireEvent.change(screen.getByLabelText('指标'), { target: { value: 'projected' } })

    const projectedCell = screen.getByRole('button', { name: /塔斯汀.*客户需求 300 吨/ })
    expect(projectedCell).toHaveTextContent('-100 吨')
    expect(screen.getByText('主值：期末余量 · 单位：吨')).toBeInTheDocument()
    expect(within(projectedCell).queryByText('期末')).not.toBeInTheDocument()
    expect(within(projectedCell).getByText('需求')).toBeInTheDocument()
    expect(within(projectedCell).getByText('300')).toBeInTheDocument()
    expect(within(projectedCell).getByText('订单')).toBeInTheDocument()
    expect(within(projectedCell).getByText('80')).toBeInTheDocument()
    expect(within(projectedCell).getByText('计划')).toBeInTheDocument()
    expect(within(projectedCell).getByText('220')).toBeInTheDocument()
  })

  it('uses projected balance for the shortage metric instead of replenishment shortage rows', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
        onOpenShipments={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })
    expect(screen.getByRole('option', { name: '库存缺口' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('指标'), { target: { value: 'shortage' } })

    const shortageCell = screen.getByRole('button', { name: /塔斯汀.*库存缺口 100 吨/ })
    expect(shortageCell).toHaveTextContent('100 吨')
    expect(shortageCell).not.toHaveTextContent('40 吨')
    expect(screen.getByText('主值：库存缺口 · 单位：吨')).toBeInTheDocument()
  })

  it('opens a matrix cell with source order plan inventory and inbound details', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/inspection/full-matrix-detail')) return jsonResponse(detailResponse)
      return jsonResponse(matrixResponse)
    })

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
        onOpenShipments={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(within(table).getByRole('button', { name: /塔斯汀.*客户需求 300 吨/ }))

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith('/api/inspection/full-matrix-detail?'))).toBe(true)
    })

    expect(screen.getByRole('heading', { name: '订单明细' })).toBeInTheDocument()
    expect(screen.getByText('2026/06/02')).toBeInTheDocument()
    expect(screen.getByText('门店补货')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '计划明细' })).toBeInTheDocument()
    expect(screen.getByText('PLAN-FULL-MATRIX-DETAIL')).toBeInTheDocument()
    expect(screen.getByText('2026/06/03 至 2026/06/07')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '库存明细' })).toBeInTheDocument()
    expect(screen.getByText('185 吨')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '入仓明细' })).toBeInTheDocument()
    expect(screen.getByText('SHIP-DETAIL-001')).toBeInTheDocument()
    expect(screen.getByText('已订舱')).toBeInTheDocument()
  })

  it('uses explicit choice menus for customer product and warehouse filters', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    const user = userEvent.setup()

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
        onOpenShipments={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })

    expect(screen.queryByRole('combobox', { name: '搜索客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '搜索产品' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '搜索大仓' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '选择客户' }))
    expect(screen.getByRole('group', { name: '客户选项' })).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: '选择客户 塔斯汀' }))

    expect(screen.getByRole('button', { name: '选择客户' })).toHaveTextContent('塔斯汀')

    await user.click(screen.getByRole('button', { name: '选择产品' }))
    await user.click(screen.getByRole('checkbox', { name: '选择产品 起酥油' }))
    expect(screen.getByRole('button', { name: '选择产品' })).toHaveTextContent('起酥油')

    await user.click(screen.getByRole('button', { name: '选择大仓' }))
    await user.click(screen.getByRole('checkbox', { name: '选择大仓 南沙仓' }))
    expect(screen.getByRole('button', { name: '选择大仓' })).toHaveTextContent('南沙仓')

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('customerIds=CUST-001'))).toBe(true)
    })
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('productIds=SKU-001'))).toBe(true)
    })
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('warehouseIds=WH-001'))).toBe(true)
    })
  })
})
