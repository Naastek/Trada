import type { Bootstrap } from '../../api'
import {
  VALUATION_STATUS_LABELS,
  type ArApCurrency,
  type ArApDirection,
  type ArApInvoice,
  type ArApPayment,
  type ArApSourceType,
  type ArApStatement,
  type PactaInvoiceSubmission,
} from '../../arApApi'
import { formatAmount, labelOfOwnEntity, labelOfParty } from '../../workspaceModel'

export { VALUATION_STATUS_LABELS }

export type StatusTone = 'neutral' | 'positive' | 'warning' | 'critical'

export function shanghaiToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

export function diffCalendarDays(fromDate: string, toDate: string): number {
  const fromUtc = Date.parse(`${fromDate}T00:00:00Z`)
  const toUtc = Date.parse(`${toDate}T00:00:00Z`)
  return Math.round((toUtc - fromUtc) / 86_400_000)
}

export function formatDueBadge(
  dueDate: string | null,
  asOfDate: string,
): { label: string; tone: StatusTone } {
  if (!dueDate) return { label: '无到期日', tone: 'neutral' }
  const days = diffCalendarDays(asOfDate, dueDate)
  if (days < 0) return { label: `已逾期 ${Math.abs(days)} 天`, tone: 'critical' }
  if (days === 0) return { label: '今日到期', tone: 'critical' }
  if (days <= 7) return { label: `${days} 天后到期`, tone: 'warning' }
  if (days <= 30) return { label: `${days} 天后到期`, tone: 'positive' }
  return { label: `${days} 天后`, tone: 'neutral' }
}

export function formatMoneyStrict(
  value: string | bigint | null | undefined,
  currency: ArApCurrency | null | undefined,
): string {
  if (value === null || value === undefined || value === '') return '—'
  return formatAmount(value, currency ?? null)
}

export function directionLabel(direction: ArApDirection): string {
  return direction === 'receivable' ? '销售应收' : '采购应付'
}

export const SOURCE_TYPE_LABELS: Record<ArApSourceType, string> = {
  execution_sale: '销售订单',
  execution_purchase: '采购订单',
  freight_order: '整车运费',
  other_cost_entry: '业务费用',
  other_cost_item: '业务费用',
  contract_amount_item: '合同增减项',
}

export const SUBMISSION_KIND_LABELS: Record<string, string> = {
  sale_invoice: '销售开票',
  purchase_invoice: '采购收票',
  freight_invoice: '费用收票',
}

export const SUBMISSION_STATUS_META: Record<string, { label: string; tone: StatusTone }> = {
  pending_verification: { label: '待财务核验', tone: 'warning' },
  posted: { label: '已入账', tone: 'positive' },
  returned: { label: '已退回', tone: 'critical' },
  withdrawn: { label: '已撤回', tone: 'neutral' },
}

export const STATEMENT_STATUS_META: Record<ArApStatement['status'], { label: string; tone: StatusTone }> = {
  draft: { label: '草稿', tone: 'neutral' },
  under_review: { label: '核对中', tone: 'warning' },
  confirmed: { label: '已确认锁账', tone: 'positive' },
  reopened: { label: '已重开', tone: 'warning' },
  voided: { label: '已作废', tone: 'critical' },
}

export const INVOICE_STATUS_META: Record<ArApInvoice['status'], { label: string; tone: StatusTone }> = {
  posted: { label: '待核销', tone: 'warning' },
  partially_settled: { label: '部分核销', tone: 'warning' },
  settled: { label: '已核销结清', tone: 'positive' },
  voided: { label: '已作废', tone: 'critical' },
}

export const PAYMENT_STATUS_META: Record<ArApPayment['status'], { label: string; tone: StatusTone }> = {
  unallocated: { label: '挂账待对冲', tone: 'warning' },
  partially_allocated: { label: '部分核销', tone: 'warning' },
  allocated: { label: '已全额核销', tone: 'positive' },
  voided: { label: '已作废', tone: 'critical' },
}

export const SOURCE_CHANNEL_LABELS: Record<string, string> = {
  richer_direct: '财务直录',
  pacta_submission: 'Pacta 投递',
  erp_opening_import: '期初导入',
  manual: '手工登记',
}

export function ownEntityDisplay(boot: Bootstrap, ownEntityId: string | null | undefined): string {
  return labelOfOwnEntity(boot.ownEntities, ownEntityId)
}

export function partyDisplay(boot: Bootstrap, partyId: string | null | undefined): string {
  return labelOfParty(boot.parties, partyId)
}

export function contractDisplay(boot: Bootstrap, contractId: string | null | undefined): string {
  if (!contractId) return '—'
  const c = boot.legalContracts.find((item) => item.id === contractId)
  return c ? c.contractNumber : '合同已不可见'
}

export function dealDisplay(boot: Bootstrap, dealId: string | null | undefined): string {
  if (!dealId) return '—'
  const d = boot.deals.find((item) => item.id === dealId)
  return d ? `${d.name?.trim() || d.productName || d.code}（${d.code}）` : '—'
}

export function sourceKey(sourceType: string, sourceId: string): string {
  return `${sourceType}:${sourceId}`
}

export function toCents(value: string | null | undefined): bigint {
  if (!value) return 0n
  const clean = value.trim()
  if (!/^-?\d+(?:\.\d+)?$/.test(clean)) return 0n
  const negative = clean.startsWith('-')
  const [intPart = '0', fracPart = ''] = clean.replace(/^-/, '').split('.')
  const cents = BigInt(intPart) * 100n + BigInt(fracPart.padEnd(2, '0').slice(0, 2))
  return negative ? -cents : cents
}

export function centsToDecimalString(cents: bigint): string {
  const negative = cents < 0n
  const abs = negative ? -cents : cents
  const intPart = abs / 100n
  const fracPart = String(abs % 100n).padStart(2, '0')
  return `${negative ? '-' : ''}${intPart}.${fracPart}`
}

export function formatSubmissionLinkSummary(
  boot: Bootstrap,
  links: PactaInvoiceSubmission['links'],
): string {
  if (!links.length) return '未预设关联对象'
  return links
    .map((l) => {
      if (l.linkKind === 'folio_contract') {
        const lc = boot.legalContracts.find((c) => c.folioContractId === l.targetId || c.id === l.targetId)
        return lc ? `合同 ${lc.contractNumber}` : `合同 ${l.targetId.slice(0, 8)}`
      }
      if (l.linkKind === 'fulfillment_line') {
        const exec = boot.executions.find((e) => e.pactaFulfillmentLineId === l.targetId || e.id === l.targetId)
        return exec ? `订单 ${exec.reference || exec.pactaBatchCode || exec.id.slice(0, 8)}` : `履约单 ${l.targetId.slice(0, 8)}`
      }
      if (l.linkKind === 'vehicle_group') {
        const fo = boot.freightOrders.find((f) => f.pactaVehicleGroupId === l.targetId)
        return fo ? `车次 ${fo.pactaVehicleGroupCode || fo.reference}` : `车次 ${l.targetId.slice(0, 8)}`
      }
      if (l.linkKind === 'dispatch_batch') {
        const exec = boot.executions.find((e) => e.pactaBatchCode === l.targetId)
        return exec ? `批次 ${exec.pactaBatchCode}` : `批次 ${l.targetId.slice(0, 8)}`
      }
      if (l.linkKind === 'other_cost_item') {
        const oc = boot.otherCosts.find((c) => c.id === l.targetId)
        return oc ? `费用 ${oc.code || oc.label}` : `费用 ${l.targetId.slice(0, 8)}`
      }
      return `${l.linkKind}:${l.targetId.slice(0, 8)}`
    })
    .join(' · ')
}
