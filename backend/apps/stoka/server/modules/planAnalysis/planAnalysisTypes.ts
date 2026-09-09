export type PlanAnalysisPeriodStatus = 'closed' | 'in_progress' | 'future'

export type PlanAnalysisBaseline = {
  mode: 'frozen_month_start' | 'latest_plan_fallback'
  frozenAt: string | null
  sourceKey: string | null
  warning: string | null
}

export type PlanAnalysisStatus =
  | 'empty'
  | 'matched'
  | 'under_ordered'
  | 'over_ordered'
  | 'no_order'
  | 'unplanned_order'

export type PlanAnalysisPlanDetail = {
  planId: string
  splitId: string
  sourceKey: string
  sourceRecordId: string
  planStartDate: string
  planEndDate: string
  qtyTon: string
}

export type PlanAnalysisOrderDetail = {
  orderId: string
  sourceKey: string
  sourceRecordId: string
  outboundDate: string
  qtyTon: string
}

export type PlanAnalysisRow = {
  month: string
  periodStatus: PlanAnalysisPeriodStatus
  customerId: string
  customerCode: string
  customerName: string
  productId: string
  productCode: string
  productName: string
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  planQtyTon: string
  orderQtyTon: string
  varianceQtyTon: string
  absoluteErrorQtyTon: string
  attainmentRatePct: number | null
  accuracyRatePct: number | null
  status: PlanAnalysisStatus
  baseline: PlanAnalysisBaseline
  planDetails: PlanAnalysisPlanDetail[]
  orderDetails: PlanAnalysisOrderDetail[]
}

export type PlanAnalysisResponse = {
  fromMonth: string
  toMonth: string
  asOfDate: string
  planBasis: 'original_100_percent'
  orderDateBasis: 'outbound_date'
  accuracyFormula: 'max(0,1-sum(abs(order-plan))/sum(plan))*100'
  accuracyPeriodBasis: 'closed_months_only'
  rows: PlanAnalysisRow[]
}
