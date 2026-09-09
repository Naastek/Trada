import { atomKey, type PlanAnalysisPayload, type PlanAnalysisRow } from './planAnalysisModel'

export function analysisRow(patch: Partial<PlanAnalysisRow> = {}): PlanAnalysisRow {
  const row: PlanAnalysisRow = { key: '', month: '2026-08', periodStatus: 'closed', customerId: 'c1', customerName: '客户甲', productId: 'p1', productName: '起酥油', productCode: 'SKU-1', warehouseId: 'w1', warehouseName: '上海仓', planQtyTon: 100, orderQtyTon: 150, varianceQtyTon: 50, absoluteErrorQtyTon: 50, attainmentRatePct: 150, accuracyRatePct: 50, status: 'over_ordered', baseline: { mode: 'frozen_month_start', frozenAt: '2026-08-01T00:00:00+08:00', warning: null }, planDetails: [{ planId: 'plan1', splitId: 'split1', planStartDate: '2026-08-01', planEndDate: '2026-08-31', qtyTon: '100.000' }], orderDetails: [{ orderId: 'o1', outboundDate: '2026-08-10', qtyTon: '150.000' }], ...patch }
  row.key = atomKey(row); return row
}
export function analysisPayload(): PlanAnalysisPayload {
  const rows = [analysisRow(), analysisRow({ warehouseId: 'w2', warehouseName: '重庆仓', orderQtyTon: 50, varianceQtyTon: -50, attainmentRatePct: 50, status: 'under_ordered', orderDetails: [{ orderId: 'o2', outboundDate: '2026-08-12', qtyTon: '50.000' }] }), analysisRow({ customerId: 'c2', customerName: '客户乙', planQtyTon: 0, orderQtyTon: 25, varianceQtyTon: 25, absoluteErrorQtyTon: 25, attainmentRatePct: null, accuracyRatePct: null, status: 'unplanned_order', planDetails: [], orderDetails: [{ orderId: 'o3', outboundDate: '2026-08-20', qtyTon: '25.000' }] })]
  return { fromMonth: '2026-04', toMonth: '2026-09', asOfDate: '2026-09-09', rows: rows.map((row) => ({ ...row, planQtyTon: String(row.planQtyTon), orderQtyTon: String(row.orderQtyTon), varianceQtyTon: String(row.varianceQtyTon), absoluteErrorQtyTon: String(row.absoluteErrorQtyTon) })) }
}
