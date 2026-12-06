import { formatDecimal, formatQuantity, MISSING_VALUE } from '@trada/ui/format'
import type {
  PactaLineageBatchNode,
  PactaLineageContractNode,
  PactaLineageExpenseNode,
  PactaLineageFinanceMicroStatus,
  PactaLineageInvoiceSubmissionNode,
} from '../../types'
import { BUSINESS_COST_TYPE_LABELS } from '../../utils/businessExpense'
import {
  ORDER_INVOICE_MICRO_STATUS_META,
  ORDER_SETTLEMENT_MICRO_STATUS_META,
} from '../../utils/invoiceSubmission'

export const LINEAGE_CONTRACT_KIND_LABELS: Record<PactaLineageContractNode['contractKind'], string> = {
  purchase: '采购合同',
  sale: '销售合同',
  transport: '运输合同',
  tripartite: '三方协议',
  other: '其他合同',
}

export const LINEAGE_DOCUMENT_NATURE_LABELS: Record<PactaLineageContractNode['documentNature'], string> = {
  formal: '正式执行',
  framework: '框架协议',
  addendum: '补充协议',
  quotation: '报价单',
  other: '其他',
}

export const LINEAGE_FULFILLMENT_STATUS_META: Record<
  string,
  { label: string; tone: 'neutral' | 'info' | 'warning' | 'ok' | 'danger' }
> = {
  draft: { label: '草稿', tone: 'neutral' },
  ordered: { label: '待排车', tone: 'neutral' },
  dispatched: { label: '在途发运', tone: 'info' },
  partially_received: { label: '部分实收', tone: 'warning' },
  received: { label: '已实收', tone: 'ok' },
  rejected: { label: '整单拒收', tone: 'danger' },
  cancelled: { label: '已作废', tone: 'neutral' },
}

export const LINEAGE_RECONCILIATION_META: Record<
  PactaLineageFinanceMicroStatus['reconciliationStatus'],
  { label: string; tone: 'neutral' | 'warning' | 'ok' }
> = {
  unreconciled: { label: '未对账', tone: 'neutral' },
  reconciling: { label: '对账中', tone: 'warning' },
  reconciled: { label: '已对账', tone: 'ok' },
}

export const LINEAGE_SUBMISSION_STATUS_META: Record<
  PactaLineageInvoiceSubmissionNode['status'],
  { label: string; tone: 'neutral' | 'info' | 'warning' | 'ok' | 'danger' }
> = {
  pending_verification: { label: '待财务核验', tone: 'info' },
  posted: { label: '已核验入账', tone: 'ok' },
  returned: { label: '已退回补正', tone: 'danger' },
  withdrawn: { label: '已撤回', tone: 'neutral' },
}

export const LINEAGE_SUBMISSION_KIND_LABELS: Record<
  PactaLineageInvoiceSubmissionNode['submissionKind'],
  string
> = {
  sale_invoice: '销项开票',
  purchase_invoice: '进项收票',
  freight_invoice: '费用发票',
}

export interface ContractWaterlineMetrics {
  agreedLabel: string
  receivedPct: number
  inTransitPct: number
  isOver: boolean
  overLabel: string | null
  remainingLabel: string
}

export function computeContractWaterline(
  product: PactaLineageContractNode['products'][number] | undefined,
): ContractWaterlineMetrics {
  if (!product || product.isFrameworkUnlimited || product.agreedQuantity == null || product.agreedQuantity <= 0) {
    const dispatched = (product?.orderedPendingPickupBoxQty ?? 0) + (product?.pickedUpInTransitBoxQty ?? 0)
    const received = product?.receivedBoxQty ?? 0
    return {
      agreedLabel: product?.isFrameworkUnlimited ? '敞口框架' : MISSING_VALUE,
      receivedPct: 0,
      inTransitPct: 0,
      isOver: false,
      overLabel: null,
      remainingLabel:
        dispatched > 0 || received > 0
          ? `已收 ${formatQuantity(received, { scale: 0 })} / 在途 ${formatQuantity(dispatched, { scale: 0 })}`
          : MISSING_VALUE,
    }
  }

  const agreed = product.agreedQuantity
  const unit = product.agreedUnit || product.packageUnit || '箱'
  const received = Math.max(0, product.receivedBoxQty)
  const inTransit = Math.max(0, product.orderedPendingPickupBoxQty + product.pickedUpInTransitBoxQty)
  const remaining = product.remainingAvailableQty
  const isOver = remaining != null && remaining < 0

  const receivedPct = Math.min(100, Math.round((received / agreed) * 100))
  const inTransitPct = Math.min(Math.max(0, 100 - receivedPct), Math.round((inTransit / agreed) * 100))

  return {
    agreedLabel: `${formatQuantity(agreed, { scale: 0, unit })}`,
    receivedPct,
    inTransitPct,
    isOver,
    overLabel: isOver && remaining != null ? `超发 ${formatQuantity(Math.abs(remaining), { scale: 0, unit })}` : null,
    remainingLabel:
      remaining != null
        ? `余 ${formatQuantity(remaining, { scale: 0, unit })}`
        : MISSING_VALUE,
  }
}

export function formatLineageBatchProgress(batch: PactaLineageBatchNode): string {
  const ordered = formatQuantity(batch.orderedBoxQty, { scale: 0, unit: '箱' })
  if (batch.receivedBoxQty != null) {
    const received = formatQuantity(batch.receivedBoxQty, { scale: 0, unit: '箱' })
    if (batch.varianceBoxQty != null && batch.varianceBoxQty > 0) {
      return `实收 ${received} / 订 ${ordered}（差 ${formatQuantity(batch.varianceBoxQty, { scale: 0, unit: '箱' })}）`
    }
    return `实收 ${received} / 订 ${ordered}`
  }
  if (batch.pickupBoxQty != null) {
    return `已提 ${formatQuantity(batch.pickupBoxQty, { scale: 0, unit: '箱' })} / 订 ${ordered}`
  }
  return `下单 ${ordered}`
}

export function formatExpenseMetaSummary(expense: PactaLineageExpenseNode): string {
  const typeLabel = BUSINESS_COST_TYPE_LABELS[expense.costType] ?? expense.costType
  const borneLabel =
    expense.borneBy === 'company' ? '我方承担' : expense.borneBy === 'supplier' ? '供应商承担' : '客户承担'
  const scopeLabel = expense.allocationScope === 'order_allocated' ? '按单分摊' : '仅挂合同'
  return `${typeLabel} · ${borneLabel} · ${scopeLabel}`
}

export function formatExpenseShareLabel(sharePercent: number | null, weightTon: string | null): string {
  const tonPart = weightTon ? `${formatDecimal(weightTon, { scale: 3, trimZeros: true })} 吨` : MISSING_VALUE
  if (sharePercent == null) return tonPart
  return `${tonPart} (${formatDecimal(sharePercent, { scale: 1, trimZeros: true })}%)`
}

export function getMicroStatusBadges(status: PactaLineageFinanceMicroStatus): Array<{
  key: string
  label: string
  tone: 'neutral' | 'info' | 'warning' | 'ok' | 'danger'
}> {
  const recon = LINEAGE_RECONCILIATION_META[status.reconciliationStatus]
  const inv = ORDER_INVOICE_MICRO_STATUS_META[status.invoiceStatus]
  const settle = ORDER_SETTLEMENT_MICRO_STATUS_META[status.settlementStatus]
  return [
    { key: 'recon', label: recon.label, tone: recon.tone },
    { key: 'inv', label: inv.label, tone: inv.tone },
    { key: 'settle', label: settle.label, tone: settle.tone },
  ]
}
