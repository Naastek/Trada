import type { SupplyDemandCell, SupplyDemandDataset, SupplyDemandRow } from '../../server/modules/inspection/supplyDemandTypes.js'

export function supplyDemandTestDataset(count = 3): SupplyDemandDataset {
  const periods = [
    { key: '2026-09-07', label: '近期', start: '2026-09-07', end: '2026-09-13' },
    { key: '2026-09-14', label: '中期', start: '2026-09-14', end: '2026-10-06' },
    { key: '2026-10-07', label: '远期', start: '2026-10-07', end: '2026-12-05' },
  ]
  const rows: SupplyDemandRow[] = Array.from({ length: count }, (_, index) => {
    const stock = index === 1 ? 0 : index === 2 ? null : 100 + index
    const cells: Record<string, SupplyDemandCell> = Object.fromEntries(periods.map((period, p) => [period.key, {
      openingBalanceQtyTon: stock, customerOrderQtyTon: 10 * (p + 1), uncoveredPlannedQtyTon: 5,
      projectedDemandQtyTon: 10 * (p + 1) + 5, inboundQtyTon: p === 2 ? 200 : 0,
      projectedBalanceQtyTon: stock === null ? null : index === 1 ? [-15, -40, 125][p] : stock - 15,
      intraPeriodLowestBalanceQtyTon: stock === null ? null : index === 1 ? [-15, -40, -45][p] : stock - 15,
      intraPeriodStockoutDate: index === 1 ? ['2026-09-08', '2026-09-14', '2026-10-07'][p] : null,
      intraPeriodStockoutGapQtyTon: stock === null ? null : index === 1 ? 15 : 0,
      status: stock === null ? 'missing' : index === 1 ? 'critical' : 'covered',
      openAlertCount: index === 1 && p === 0 ? 1 : 0, alertTypes: index === 1 && p === 0 ? ['order_coverage_shortage'] : [],
      alertRiskLevel: index === 1 && p === 0 ? 'P1' : null, alertIds: index === 1 && p === 0 ? ['alert-dated'] : [],
    }]))
    return {
      rowKey: `SKU-${index}::WH-${index % 2}`, warehouseId: `WH-${index % 2}`, warehouseCode: `WH-${index % 2}`,
      warehouseName: index % 2 ? '青岛仓' : '上海仓', productId: `SKU-${index}`, productCode: `SKU-${index}`, productName: index <= 1 ? '同名产品' : `产品${index}`,
      productFamily: '系列A', specification: '16kg/箱', unit: '吨', onHandQtyTon: stock, allocatedQtyTon: stock === null ? null : 0,
      frozenQtyTon: stock === null ? null : 0, currentInventoryQtyTon: stock, balanceDate: stock === null ? null : '2026-09-06', balanceDateTo: stock === null ? null : '2026-09-06',
      updateSource: stock === null ? [] : ['import'], inventoryUpdatedAt: stock === null ? null : '2026-09-06T08:00:00Z', dailyConsumptionQtyTon: 1,
      consumptionSource: 'actual_pickups', consumptionLookbackDays: 30, consumptionBaseDate: '2026-09-07', currentRunwayDays: stock,
      projectedCurrentInventoryQtyTon: stock, inventoryEffectiveDate: stock === null ? null : '2026-09-06',
      projectionStartDate: stock === null ? null : '2026-09-07', replayedUntil: stock === null ? null : '2026-09-06',
      currentProjectedRunwayDays: stock, forecastUnavailableReason: stock === null ? '库存资料缺失' : null,
      dataStatus: stock === null ? 'missing' : 'complete', earliestRiskDate: index === 1 ? '2026-09-08' : null,
      earliestStockoutDate: index === 1 ? '2026-09-08' : null, lowestProjectedBalanceQtyTon: stock === null ? null : index === 1 ? -45 : stock - 15,
      openAlertCount: index === 1 ? 2 : 0, alertTypes: index === 1 ? ['order_coverage_shortage', 'master_data_missing'] : [], alertStatuses: index === 1 ? ['open'] : [],
      nearestRiskLevel: index === 1 ? 'P1' : null, hasRisk: index === 1 || stock === null, hasDemand: true, hasInbound: true,
      undatedAlertCount: index === 1 ? 1 : 0, alertIds: index === 1 ? ['alert-dated', 'alert-undated'] : [], cells,
    }
  })
  return {
    businessDate: '2026-09-07', readAt: '2026-09-07T04:00:00.000Z', planModel: 'iso_week_linear', calculationFreshness: { status: 'current', message: null },
    calculationRunId: 'test-run', calculatedAt: '2026-09-07T03:00:00Z', periods, rows,
    alerts: count > 1 ? [
      { id: 'alert-dated', rowKey: rows[1].rowKey, type: 'order_coverage_shortage', riskLevel: 'P1', status: 'open', affectedDate: '2026-09-08', qtyTon: 15,
        reason: '近期库存不足', suggestedAction: '检查补货', customerId: 'C-A', customerName: '客户甲', owner: null, calculationRunId: 'test-run' },
      { id: 'alert-undated', rowKey: rows[1].rowKey, type: 'master_data_missing', riskLevel: 'P2', status: 'open', affectedDate: null, qtyTon: null,
        reason: '缺少资料', suggestedAction: '补齐资料', customerId: 'C-A', customerName: '客户甲', owner: null, calculationRunId: 'test-run' },
    ] : [],
    sources: rows.map((row, index) => ({ id: `inventory-${index}`, kind: 'inventory', rowKey: row.rowKey, date: row.balanceDate, label: '库存来源', qtyTon: row.onHandQtyTon,
      facts: [{ label: '当前可用库存', value: row.currentInventoryQtyTon }] })),
  }
}
