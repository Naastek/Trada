import { dateOnly } from '../../shared/dates.js'
import { toFixedTon, toNumber } from '../../shared/numbers.js'

export type CustomerPlanRow = {
  id: string
  customer_id: string
  product_id: string
  plan_start_date: unknown
  plan_end_date: unknown
  total_qty_ton: string
  total_box_qty: number
  amplification_pct: string
  amplification_revision: number
  package_weight_kg?: string
  effective_package_weight_kg?: string
  source: string
  status: string
  feishu_record_id: string | null
  created_by: string | null
  created_at: unknown
  updated_at: unknown
}

export type CustomerPlanSplitRow = {
  id: string
  plan_id: string
  customer_id: string
  warehouse_id: string
  product_id: string
  split_qty_ton: string
  split_box_qty: number
}

export function planDto(row: CustomerPlanRow, splits: CustomerPlanSplitRow[]) {
  return {
    id: row.id,
    customerId: row.customer_id,
    productId: row.product_id,
    planStartDate: dateOnly(row.plan_start_date),
    planEndDate: dateOnly(row.plan_end_date),
    totalQtyTon: toFixedTon(toNumber(row.total_qty_ton)),
    totalBoxQty: Number(row.total_box_qty),
    amplificationPct: Number(row.amplification_pct).toFixed(2),
    amplificationRevision: Number(row.amplification_revision),
    source: row.source,
    status: row.status,
    feishuRecordId: row.feishu_record_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    splits: splits.map((split) => ({
      id: split.id,
      planId: split.plan_id,
      customerId: split.customer_id,
      productId: split.product_id,
      mappedWarehouseId: split.warehouse_id,
      warehouseId: split.warehouse_id,
      splitQtyTon: toFixedTon(toNumber(split.split_qty_ton)),
      splitBoxQty: Number(split.split_box_qty),
    })),
  }
}
