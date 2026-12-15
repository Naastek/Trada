import type {
  ContributionBlocker,
  ContributionBucket,
  ContributionDimension,
  ContributionFilters,
  ContributionReport,
  ContractAmountItem,
  CreateVerifiedProfitDeclarationInput,
  Currency,
  Execution,
  FreightOrder,
  OtherCostItem,
  SettlementPeriod,
  TradeDeal,
  VerifiedProfitDeclaration,
  VerifiedProfitDeclarationComponents,
  VerifiedProfitAdjustmentTreatment,
  VerifiedProfitComponentDeclaration,
  VerifiedProfitReview,
} from './domain.js'
import { DecimalValue, sumDecimals } from './decimal.js'
import { isContractAmountReflectedInExecutions } from './reporting.js'

export type ContributionExecution = { execution: Execution; currency: Currency }
export type ContributionContractAmount = { item: ContractAmountItem; dealId: string }

export type ContributionSourceData = {
  deals: TradeDeal[]
  executions: ContributionExecution[]
  freightOrders: FreightOrder[]
  settlements: SettlementPeriod[]
  otherCosts: OtherCostItem[]
  contractAmountItems: ContributionContractAmount[]
  declarations: VerifiedProfitDeclaration[]
}

export type DealScope = {
  deal: TradeDeal
  currency: Currency
  executions: Execution[]
}

type DealAmounts = {
  sales: DecimalValue
  profit: DecimalValue
}

type DealResult = DealAmounts & {
  scope: DealScope
  included: boolean
  blockers: ContributionBlocker[]
}

type VerifiedSources = {
  settlements: VerifiedProfitDeclarationComponents['settlements']
  revenue: DecimalValue
  purchase: DecimalValue
  freightOrderIds: string[]
  freightOrderAmount: DecimalValue
  freightOtherCostIds: string[]
  freightOtherCostAmount: DecimalValue
  freightOtherCostEvidenceIds: string[]
  directSnapshotIds: string[]
  directAmount: DecimalValue
  otherCostIds: string[]
  otherCostAmount: DecimalValue
  otherCostEvidenceIds: string[]
  adjustmentItems: ContractAmountItem[]
  blockers: ContributionBlocker[]
}

const zero = () => DecimalValue.parse('0')
const sum = (values: string[]) => sumDecimals(values.map(value => DecimalValue.parse(value)))
const signed = (amount: string, positive: boolean) => DecimalValue.parse(amount).multiply(DecimalValue.parse(positive ? '1' : '-1'))
const uniqueSorted = (values: string[]) => [...new Set(values)].sort()
const sameIds = (left: string[], right: string[]) => uniqueSorted(left).join('\u0000') === uniqueSorted(right).join('\u0000')
const monthStart = (month: string) => `${month}-01`

function rate(numerator: DecimalValue, denominator: DecimalValue) {
  return denominator.isZero() ? null : numerator.divide(denominator).multiply(DecimalValue.parse('100')).toString(2)
}

function sourceBlocker(code: string, message: string, dealId: string, sourceId?: string): ContributionBlocker {
  return { code, message, dealId, ...(sourceId ? { sourceId } : {}) }
}

function currentSettlementLines(scope: DealScope, periods: SettlementPeriod[]) {
  const byExecution = new Map<string, { receivable: string[]; payable: string[]; revenue: string[]; purchase: string[] }>()
  for (const execution of scope.executions) byExecution.set(execution.id, { receivable: [], payable: [], revenue: [], purchase: [] })
  for (const period of periods) {
    if (period.dealId !== scope.deal.id || period.status !== 'confirmed') continue
    const revision = period.revisions.find(row => row.revisionNumber === period.currentRevision)
    if (!revision) continue
    for (const line of revision.lines) {
      const target = byExecution.get(line.executionId)
      if (!target) continue
      if (period.direction === 'receivable') {
        target.receivable.push(line.id)
        target.revenue.push(line.confirmedAmount)
      } else {
        target.payable.push(line.id)
        target.purchase.push(line.confirmedAmount)
      }
    }
  }
  return byExecution
}

function attributedOtherCost(item: OtherCostItem, month: string) {
  const hasMonthActualOffset =
    actualOffsetsForMonth(item, month).length > 0 &&
    item.entries.some(entry => entry.entryType === 'actual')
  if (item.periodStart && item.periodEnd) {
    const startMonth = item.periodStart.slice(0, 7)
    const endMonth = item.periodEnd.slice(0, 7)
    if (startMonth !== endMonth) {
      if (item.periodStart <= `${month}-31` && item.periodEnd >= monthStart(month)) return 'allocation_required' as const
      return hasMonthActualOffset ? 'included' as const : 'outside' as const
    }
    return startMonth === month || hasMonthActualOffset ? 'included' as const : 'outside' as const
  }
  return item.entries.some(entry => entry.entryType === 'actual' && entry.occurredOn.startsWith(`${month}-`)) || hasMonthActualOffset
    ? 'included' as const
    : 'outside' as const
}

function actualEntriesForMonth(item: OtherCostItem, month: string) {
  if (item.periodStart && item.periodEnd && item.periodStart.slice(0, 7) === item.periodEnd.slice(0, 7)) {
    return item.periodStart.startsWith(`${month}-`)
      ? item.entries.filter(entry => entry.entryType === 'actual')
      : []
  }
  return item.entries.filter(entry => entry.entryType === 'actual' && entry.occurredOn.startsWith(`${month}-`))
}

function actualOffsetsForMonth(item: OtherCostItem, month: string) {
  // Final #3: Attribute actual-side offsets STRICTLY by their own occurredOn month (NEVER pulling a later month's
  // claim deduction back into periodStart/periodEnd's month, which would double-count across months!).
  const entryTypeById = new Map(item.entries.map(e => [e.id, e.entryType]))
  return item.entries.filter(entry => {
    if (entry.entryType !== 'offset') return false
    if (!entry.occurredOn.startsWith(`${month}-`)) return false
    const key = entry.idempotencyKey ?? ''
    const reversedType = entry.reversalOfEntryId ? entryTypeById.get(entry.reversalOfEntryId) : undefined
    const isExplicitEstimateOffset =
      key.includes(':est_offset') ||
      key.includes(':reopen_rev_estimate:') ||
      key.includes(':void_rev_estimate:') ||
      reversedType === 'estimate'
    if (isExplicitEstimateOffset) return false
    const isExplicitActualOffset =
      key.includes(':act_offset') ||
      key.includes(':reopen_rev_actual:') ||
      key.includes(':void_rev_actual:') ||
      key.includes(':claim') ||
      reversedType === 'actual'
    return isExplicitActualOffset
  })
}

function hasVerifiedMonthAdjustments(sources: VerifiedSources): boolean {
  return (
    sources.freightOtherCostIds.length > 0 ||
    sources.otherCostIds.length > 0 ||
    sources.adjustmentItems.length > 0
  )
}

function verifiedSources(
  scope: DealScope,
  data: ContributionSourceData,
  month: string,
  options: { legacyFreightMode?: boolean } = {},
): VerifiedSources {
  const blockers: ContributionBlocker[] = []
  const lineGroups = currentSettlementLines(scope, data.settlements)
  const receivableLineIds: string[] = []
  const payableLineIds: string[] = []
  const revenueAmounts: string[] = []
  const purchaseAmounts: string[] = []
  for (const execution of scope.executions) {
    const lines = lineGroups.get(execution.id)!
    if (lines.receivable.length !== 1) blockers.push({ code: lines.receivable.length ? 'duplicate_receivable_confirmation' : 'missing_receivable_confirmation', message: lines.receivable.length ? '同一执行命中多条当前应收确认行' : '执行尚无当前已确认应收行', dealId: scope.deal.id, executionId: execution.id })
    if (lines.payable.length !== 1) blockers.push({ code: lines.payable.length ? 'duplicate_payable_confirmation' : 'missing_payable_confirmation', message: lines.payable.length ? '同一执行命中多条当前应付确认行' : '执行尚无当前已确认应付行', dealId: scope.deal.id, executionId: execution.id })
    receivableLineIds.push(...lines.receivable)
    payableLineIds.push(...lines.payable)
    revenueAmounts.push(...lines.revenue)
    purchaseAmounts.push(...lines.purchase)
  }

  const executionIds = new Set(scope.executions.map(row => row.id))
  const freightOrders = data.freightOrders.filter(order => order.borneBy === 'company' && order.allocations.some(allocation => executionIds.has(allocation.executionId)))
  const freightOrderAmount = sumDecimals(freightOrders.flatMap(order => order.allocations.filter(allocation => executionIds.has(allocation.executionId)).map(allocation => DecimalValue.parse(allocation.amount))))

  // Hard Constraint #2:
  //  - Exclude non-company-borne costs.
  //  - When re-evaluating a historical declaration whose freight source was 'freight_orders',
  //    skip migrated legacy_freight_order_id duplicates so existing verified declarations NEVER break!
  const companyOtherCosts = data.otherCosts.filter((item) => {
    if (item.borneBy && item.borneBy !== 'company') return false
    if (options.legacyFreightMode && item.legacyFreightOrderId) return false
    return true
  })

  const attributedCosts = companyOtherCosts.filter(item => item.dealId === scope.deal.id && item.currency === scope.currency).flatMap(item => {
    const attribution = attributedOtherCost(item, month)
    if (attribution === 'allocation_required') blockers.push(sourceBlocker('other_cost_allocation_required', '跨月其他费用缺少月度分摊，不能进入整月已核实利润', scope.deal.id, item.id))
    return attribution === 'included' ? [item] : []
  })
  const hasVerifiedOffsetOnly = (item: OtherCostItem) =>
    actualOffsetsForMonth(item, month).length > 0 && item.entries.some(entry => entry.entryType === 'actual')
  for (const item of attributedCosts) {
    const monthActuals = actualEntriesForMonth(item, month)
    if (!monthActuals.length && !hasVerifiedOffsetOnly(item)) {
      blockers.push(sourceBlocker('other_cost_not_actual', '其他费用仍只有预估金额', scope.deal.id, item.id))
    }
    if (monthActuals.some(entry => !entry.evidenceDocumentId)) {
      blockers.push(sourceBlocker('other_cost_evidence_missing', '实际其他费用缺少费用凭证', scope.deal.id, item.id))
    }
  }
  const actualCosts = attributedCosts.filter(item => actualEntriesForMonth(item, month).length || hasVerifiedOffsetOnly(item))
  const freightOtherCosts = actualCosts.filter(item => item.costType === 'freight')
  const otherCosts = actualCosts.filter(item => item.costType !== 'freight')
  const actualAmount = (items: OtherCostItem[]) =>
    sumDecimals(
      items.flatMap((item) => {
        const gross = sumDecimals(actualEntriesForMonth(item, month).map((entry) => DecimalValue.parse(entry.amount)))
        const offsets = sumDecimals(actualOffsetsForMonth(item, month).map((entry) => DecimalValue.parse(entry.amount)))
        // Preserve negative net amounts for standalone cross-month freight claim deductions (e.g. -400.00 in month M+1 => +400.00 profit recovery)
        return [gross.subtract(offsets)]
      }),
    )

  const directSnapshots = scope.executions.filter(execution => !DecimalValue.parse(execution.profitSnapshot.allocatedDirectCostAmount).isZero())
  const allExecutions = data.executions.map(row => row.execution)
  const adjustmentItems = data.contractAmountItems
    .filter(
      context =>
        context.dealId === scope.deal.id &&
        context.item.currency === scope.currency &&
        context.item.occurredOn.startsWith(`${month}-`) &&
        !isContractAmountReflectedInExecutions(context.item, allExecutions),
    )
    .map(context => context.item)
  for (const item of adjustmentItems) {
    if (item.status === 'expected') {
      blockers.push(sourceBlocker('contract_adjustment_not_confirmed', '合同额外金额仍为预计状态', scope.deal.id, item.id))
    } else if (item.contractId !== null && !item.evidenceDocumentId) {
      // Standalone carrier claims (contractId === null) may bind their claim proof directly via declaration components.adjustments.evidenceDocumentIds
      // (enforced by validateComponent below) when created from Pacta before Richer document upload.
      blockers.push(sourceBlocker('contract_adjustment_evidence_missing', '已确认合同额外金额缺少凭证', scope.deal.id, item.id))
    }
  }

  const verifiedEntriesForItem = (item: OtherCostItem) => [
    ...actualEntriesForMonth(item, month),
    ...actualOffsetsForMonth(item, month),
  ]

  return {
    settlements: { receivableLineIds: uniqueSorted(receivableLineIds), payableLineIds: uniqueSorted(payableLineIds) },
    revenue: sum(revenueAmounts),
    purchase: sum(purchaseAmounts),
    freightOrderIds: uniqueSorted(freightOrders.map(order => order.id)),
    freightOrderAmount,
    freightOtherCostIds: uniqueSorted(freightOtherCosts.flatMap(item => verifiedEntriesForItem(item).map(entry => entry.id))),
    freightOtherCostAmount: actualAmount(freightOtherCosts),
    freightOtherCostEvidenceIds: uniqueSorted(freightOtherCosts.flatMap(item => verifiedEntriesForItem(item).map(entry => entry.evidenceDocumentId).filter((value): value is string => Boolean(value)))),
    directSnapshotIds: uniqueSorted(directSnapshots.map(execution => execution.profitSnapshot.id)),
    directAmount: sum(directSnapshots.map(execution => execution.profitSnapshot.allocatedDirectCostAmount)),
    otherCostIds: uniqueSorted(otherCosts.flatMap(item => verifiedEntriesForItem(item).map(entry => entry.id))),
    otherCostAmount: actualAmount(otherCosts),
    otherCostEvidenceIds: uniqueSorted(otherCosts.flatMap(item => verifiedEntriesForItem(item).map(entry => entry.evidenceDocumentId).filter((value): value is string => Boolean(value)))),
    adjustmentItems: adjustmentItems.filter(item => item.status !== 'expected'),
    blockers,
  }
}

function validateComponent(component: VerifiedProfitComponentDeclaration, expectedSource: VerifiedProfitComponentDeclaration['source'], expectedIds: string[], amount: DecimalValue, name: string, sourceEvidenceIds: string[] = []) {
  if (typeof component.verificationBasis !== 'string' || !component.verificationBasis.trim()) throw new Error(`${name}必须填写逐项核实依据`)
  if (component.verificationBasis.trim().length > 500) throw new Error(`${name}核实依据过长`)
  if (!Array.isArray(component.evidenceDocumentIds) || component.evidenceDocumentIds.some(id => typeof id !== 'string' || !id.trim())) throw new Error(`${name}核实凭证格式无效`)
  const hasAmount = !amount.isZero() || expectedIds.length > 0
  if (!hasAmount) {
    if (!['verified_zero', 'not_applicable'].includes(component.state) || component.source !== 'none' || component.sourceIds.length) throw new Error(`${name}当前无金额，必须声明为已核实为零或不适用`)
    return
  }
  if (component.state !== 'verified_complete' || component.source !== expectedSource || !sameIds(component.sourceIds, expectedIds)) throw new Error(`${name}核实来源未完整覆盖当前金额`)
  if (!component.evidenceDocumentIds.length) throw new Error(`${name}存在金额时必须绑定本组件的人工核实凭证`)
  if (sourceEvidenceIds.some(id => !component.evidenceDocumentIds.includes(id))) throw new Error(`${name}必须绑定来源记录的全部凭证`)
}

function adjustmentImpact(item: ContractAmountItem, treatment: VerifiedProfitAdjustmentTreatment) {
  if (treatment === 'included_in_receivable' || treatment === 'included_in_payable') return { sales: zero(), profit: zero() }
  if (treatment === 'sales_adjustment') {
    if (item.financialEffect !== 'increase_receivable' && item.financialEffect !== 'decrease_receivable') throw new Error('销售调整必须使用应收方向的合同额外金额')
    const value = signed(item.amount, item.financialEffect === 'increase_receivable')
    return { sales: value, profit: value }
  }
  if (treatment === 'purchase_adjustment') {
    if (item.financialEffect !== 'increase_payable' && item.financialEffect !== 'decrease_payable') throw new Error('采购调整必须使用应付方向的合同额外金额')
    const purchase = signed(item.amount, item.financialEffect === 'increase_payable')
    return { sales: zero(), profit: purchase.multiply(DecimalValue.parse('-1')) }
  }
  return { sales: zero(), profit: signed(item.amount, treatment === 'profit_increase') }
}

export function prepareVerifiedProfitComponents(
  scope: DealScope,
  data: ContributionSourceData,
  input: CreateVerifiedProfitDeclarationInput,
) {
  const legacyFreightMode = input.components.freight.source === 'freight_orders'
  const sources = verifiedSources(scope, data, input.month, { legacyFreightMode })
  if (sources.blockers.length) throw new Error(sources.blockers[0]!.message)
  if (!scope.executions.length && !hasVerifiedMonthAdjustments(sources)) throw new Error('所选月份没有可核实执行')
  const freightSource = input.components.freight.source
  if (!['freight_orders', 'other_costs', 'none'].includes(freightSource)) throw new Error('运费核实来源不受支持')
  if (freightSource === 'none' && (sources.freightOrderIds.length || sources.freightOtherCostIds.length)) throw new Error('运费存在可核实金额，必须明确选择唯一权威来源')
  const freightIds = freightSource === 'freight_orders' ? sources.freightOrderIds : freightSource === 'other_costs' ? sources.freightOtherCostIds : []
  const freightAmount = freightSource === 'freight_orders' ? sources.freightOrderAmount : freightSource === 'other_costs' ? sources.freightOtherCostAmount : zero()
  validateComponent(input.components.freight, freightSource, freightIds, freightAmount, '运费', freightSource === 'other_costs' ? sources.freightOtherCostEvidenceIds : [])
  validateComponent(input.components.directCost, sources.directSnapshotIds.length ? 'profit_snapshots' : 'none', sources.directSnapshotIds, sources.directAmount, '合同直接成本')
  validateComponent(input.components.otherCost, sources.otherCostIds.length ? 'other_costs' : 'none', sources.otherCostIds, sources.otherCostAmount, '其他直接费用', sources.otherCostEvidenceIds)
  validateComponent(input.components.specialLoss, 'none', [], zero(), '特殊损失')

  const decisions = input.components.adjustments.decisions
  if (!sameIds(decisions.map(row => row.itemId), sources.adjustmentItems.map(item => item.id)) || new Set(decisions.map(row => row.itemId)).size !== decisions.length) throw new Error('合同额外金额处置未完整且唯一覆盖当前已确认事项')
  validateComponent(input.components.adjustments, sources.adjustmentItems.length ? 'contract_amount_items' : 'none', sources.adjustmentItems.map(item => item.id), sum(sources.adjustmentItems.map(item => item.amount)), '合同额外金额', sources.adjustmentItems.map(item => item.evidenceDocumentId).filter((value): value is string => Boolean(value)))
  for (const decision of decisions) {
    const item = sources.adjustmentItems.find(row => row.id === decision.itemId)!
    if (!allowedAdjustmentTreatments(item).includes(decision.treatment)) throw new Error('合同额外金额处置与应收应付方向不匹配')
    adjustmentImpact(item, decision.treatment)
  }
  const normalized = (component: VerifiedProfitComponentDeclaration) => ({ ...component, verificationBasis: component.verificationBasis.trim(), sourceIds: uniqueSorted(component.sourceIds), evidenceDocumentIds: uniqueSorted(component.evidenceDocumentIds) })
  return {
    settlements: sources.settlements,
    freight: normalized(input.components.freight),
    directCost: normalized(input.components.directCost),
    otherCost: normalized(input.components.otherCost),
    adjustments: { ...normalized(input.components.adjustments), decisions: input.components.adjustments.decisions },
    specialLoss: normalized(input.components.specialLoss),
  }
}

function allowedAdjustmentTreatments(item: ContractAmountItem): VerifiedProfitAdjustmentTreatment[] {
  const profitTreatment = item.financialEffect === 'increase_receivable' || item.financialEffect === 'decrease_payable'
    ? 'profit_increase' : 'profit_decrease'
  // Standalone logistics carrier claims (contractId === null) recover cargo-damage loss into profit ONLY;
  // they are NEVER sales revenue and NEVER included_in_receivable of a customer settlement!
  if (item.contractId === null) {
    return [profitTreatment]
  }
  if (item.financialEffect === 'increase_receivable' || item.financialEffect === 'decrease_receivable') {
    return ['included_in_receivable', 'sales_adjustment', profitTreatment]
  }
  return ['included_in_payable', 'purchase_adjustment', profitTreatment]
}

export function buildVerifiedProfitReview(
  scope: DealScope,
  data: ContributionSourceData,
  month: string,
): VerifiedProfitReview {
  const sources = verifiedSources(scope, data, month)
  const blockers = [...sources.blockers]
  if (scope.deal.status !== 'active') blockers.push(sourceBlocker('deal_not_active', '只有进行中的业务可以新增已核实利润声明', scope.deal.id))
  if (!scope.executions.length && !hasVerifiedMonthAdjustments(sources)) blockers.push(sourceBlocker('execution_missing', '所选月份没有可核实执行', scope.deal.id))
  const current = currentDeclaration(scope, data.declarations, month) ?? null
  const candidate = (source: VerifiedProfitComponentDeclaration['source'], sourceIds: string[], amount: DecimalValue, evidenceDocumentIds: string[] = []) => ({ source, sourceIds, evidenceDocumentIds: uniqueSorted(evidenceDocumentIds), amount: amount.toString(2) })
  const freightCandidates = [
    ...(sources.freightOrderIds.length ? [candidate('freight_orders', sources.freightOrderIds, sources.freightOrderAmount)] : []),
    ...(sources.freightOtherCostIds.length ? [candidate('other_costs', sources.freightOtherCostIds, sources.freightOtherCostAmount, sources.freightOtherCostEvidenceIds)] : []),
  ]
  if (!freightCandidates.length) freightCandidates.push(candidate('none', [], zero()))
  return {
    dealId: scope.deal.id,
    month,
    currency: scope.currency,
    executionIds: scope.executions.map(row => row.id).sort(),
    settlement: {
      ...sources.settlements,
      revenueAmount: sources.revenue.toString(2),
      purchaseAmount: sources.purchase.toString(2),
    },
    components: {
      freight: { candidates: freightCandidates },
      directCost: { candidates: [sources.directSnapshotIds.length ? candidate('profit_snapshots', sources.directSnapshotIds, sources.directAmount) : candidate('none', [], zero())] },
      otherCost: { candidates: [sources.otherCostIds.length ? candidate('other_costs', sources.otherCostIds, sources.otherCostAmount, sources.otherCostEvidenceIds) : candidate('none', [], zero())] },
      adjustments: {
        sourceIds: sources.adjustmentItems.map(row => row.id).sort(),
        items: sources.adjustmentItems.map(item => ({
          id: item.id,
          amount: item.amount,
          financialEffect: item.financialEffect,
          status: item.status,
          evidenceDocumentId: item.evidenceDocumentId,
          allowedTreatments: allowedAdjustmentTreatments(item),
        })),
      },
      specialLoss: { allowedStates: ['verified_zero', 'not_applicable'] },
    },
    currentDeclaration: current,
    baseRevision: current?.revision ?? 0,
    blockers,
    canSubmit: blockers.length === 0,
  }
}

function currentDeclaration(scope: DealScope, declarations: VerifiedProfitDeclaration[], month: string) {
  return declarations.filter(row => row.dealId === scope.deal.id && row.month === month && row.currency === scope.currency).sort((left, right) => right.revision - left.revision)[0]
}

function verifiedDeal(scope: DealScope, data: ContributionSourceData, month: string): DealResult {
  const declaration = currentDeclaration(scope, data.declarations, month)
  if (!declaration) return { scope, sales: zero(), profit: zero(), included: false, blockers: [sourceBlocker('verification_declaration_missing', '该业务月份尚未完成费用与损失核实声明', scope.deal.id)] }
  const legacyFreightMode = declaration.components.freight.source === 'freight_orders'
  const sources = verifiedSources(scope, data, month, { legacyFreightMode })
  const blockers = [...sources.blockers]
  if (!sameIds(declaration.components.settlements.receivableLineIds, sources.settlements.receivableLineIds) || !sameIds(declaration.components.settlements.payableLineIds, sources.settlements.payableLineIds)) blockers.push(sourceBlocker('settlement_revision_changed', '结算确认修订已变化，原核实声明失效', scope.deal.id))
  try {
    prepareVerifiedProfitComponents(scope, data, {
      month,
      currency: scope.currency,
      reason: declaration.reason,
      evidenceDocumentIds: declaration.evidenceDocumentIds,
      components: declaration.components,
      idempotencyKey: declaration.idempotencyKey,
    })
  } catch (error) {
    blockers.push(sourceBlocker('verification_sources_changed', error instanceof Error ? error.message : '核实来源已经变化', scope.deal.id))
  }
  if (blockers.length) return { scope, sales: zero(), profit: zero(), included: false, blockers }

  const freight = declaration.components.freight.source === 'freight_orders' ? sources.freightOrderAmount : declaration.components.freight.source === 'other_costs' ? sources.freightOtherCostAmount : zero()
  let sales = sources.revenue
  let profitAdjustments = zero()
  for (const decision of declaration.components.adjustments.decisions) {
    const item = sources.adjustmentItems.find(row => row.id === decision.itemId)!
    const impact = adjustmentImpact(item, decision.treatment)
    sales = sales.add(impact.sales)
    profitAdjustments = profitAdjustments.add(impact.profit)
  }
  const profit = sources.revenue.subtract(sources.purchase).subtract(freight).subtract(sources.directAmount).subtract(sources.otherCostAmount).add(profitAdjustments)
  return { scope, sales, profit, included: true, blockers: [] }
}

function estimatedDeal(scope: DealScope, data: ContributionSourceData, month: string): DealResult {
  const snapshots = scope.executions.map(row => row.profitSnapshot)
  let sales = sum(snapshots.map(row => row.revenueAmount))
  let profit = sum(snapshots.map(row => row.contributionMarginAmount))

  // Only deduct contract_only company-borne costs here; order_allocated costs in the same month are already
  // deducted in profit_snapshots (preventing double subtraction!).
  const contractOnlyOtherCosts = data.otherCosts.filter(
    (item) =>
      (!item.borneBy || item.borneBy === 'company') &&
      (item.allocationScope ?? 'contract_only') === 'contract_only' &&
      item.dealId === scope.deal.id &&
      item.currency === scope.currency &&
      item.entries.some(entry => entry.occurredOn.startsWith(`${month}-`)),
  )
  profit = profit.subtract(
    sum(
      contractOnlyOtherCosts.map((item) =>
        item.entries
          .filter((entry) => entry.occurredOn.startsWith(`${month}-`))
          .reduce(
            (total, entry) =>
              entry.entryType === 'offset'
                ? total.subtract(DecimalValue.parse(entry.amount))
                : total.add(DecimalValue.parse(entry.amount)),
            zero(),
          )
          .toString(2),
      ),
    ),
  )

  // Hard Constraint #2: Apply cross-month allocation ledger deltas attributed to (dealId, currency, month)
  // whose execution belongs to another (locked) month, so prior locked month stays immutable and net delta lands cleanly in `month`.
  const execMonthById = new Map(data.executions.map((row) => [row.execution.id, row.execution.executionDate.slice(0, 7)]))
  const crossMonthDeltas: string[] = []
  for (const item of data.otherCosts) {
    if (item.borneBy && item.borneBy !== 'company') continue
    if (item.allocationScope !== 'order_allocated' || item.currency !== scope.currency) continue
    for (const ledger of item.allocationLedgerEntries ?? []) {
      if (ledger.effectiveMonth !== month) continue
      if (ledger.entryKind === 'initial' || ledger.entryKind === 'migration') continue
      if (ledger.dealId !== scope.deal.id) continue
      const origExecMonth = ledger.executionId ? execMonthById.get(ledger.executionId) : null
      if (!origExecMonth || origExecMonth !== month) {
        crossMonthDeltas.push(ledger.deltaAmount)
      }
    }
  }
  if (crossMonthDeltas.length > 0) {
    profit = profit.subtract(sum(crossMonthDeltas))
  }

  const allExecutions = data.executions.map(row => row.execution)
  const adjustments = data.contractAmountItems
    .filter(
      context =>
        context.dealId === scope.deal.id &&
        context.item.currency === scope.currency &&
        context.item.occurredOn.startsWith(`${month}-`) &&
        !isContractAmountReflectedInExecutions(context.item, allExecutions),
    )
    .map(context => context.item)
  for (const item of adjustments) {
    if (item.financialEffect === 'increase_receivable' || item.financialEffect === 'decrease_receivable') {
      const impact = signed(item.amount, item.financialEffect === 'increase_receivable')
      // Standalone logistics carrier claims (contractId === null) recover cargo-damage loss into profit ONLY;
      // NEVER add carrier claim recoveries into sales revenue!
      if (item.contractId !== null) {
        sales = sales.add(impact)
      }
      profit = profit.add(impact)
    } else {
      const impact = signed(item.amount, item.financialEffect === 'increase_payable')
      profit = profit.subtract(impact)
    }
  }
  return { scope, sales, profit, included: true, blockers: [] }
}

function dimensionIdentity(deal: TradeDeal, dimension: ContributionDimension) {
  if (dimension === 'customer_group') return { id: deal.customerGroupId ?? '__unassigned__', label: deal.customerGroupName ?? '未归类客户集团', customerGroupId: deal.customerGroupId, businessPortfolioId: null, dealId: null }
  if (dimension === 'business_portfolio') return { id: deal.businessPortfolioId ?? '__unassigned__', label: deal.businessPortfolioName ?? '未归类业务组', customerGroupId: deal.customerGroupId, businessPortfolioId: deal.businessPortfolioId, dealId: null }
  return { id: deal.id, label: deal.code, customerGroupId: deal.customerGroupId, businessPortfolioId: deal.businessPortfolioId, dealId: deal.id }
}

function bucketResults(results: DealResult[], dimension: ContributionDimension, currency: Currency): ContributionBucket {
  const groups = new Map<string, DealResult[]>()
  for (const result of results) {
    const identity = dimensionIdentity(result.scope.deal, dimension)
    groups.set(identity.id, [...(groups.get(identity.id) ?? []), result])
  }
  const rows: ContributionBucket['rows'] = [...groups.entries()].map(([id, entries]) => {
    const identity = dimensionIdentity(entries[0]!.scope.deal, dimension)
    const included = entries.filter(row => row.included)
    const sales = sumDecimals(included.map(row => row.sales))
    const profit = sumDecimals(included.map(row => row.profit))
    const selectedExecutionCount = entries.reduce((total, row) => total + row.scope.executions.length, 0)
    const includedExecutionCount = included.reduce((total, row) => total + row.scope.executions.length, 0)
    return {
      ...identity,
      id,
      currency,
      salesAmount: sales.toString(2),
      profitAmount: profit.toString(2),
      profitRate: rate(profit, sales),
      salesShareRate: null,
      profitShareRate: null,
      selectedDealCount: entries.length,
      includedDealCount: included.length,
      selectedExecutionCount,
      includedExecutionCount,
      coverage: (included.length === entries.length && included.length ? 'complete' : included.length ? 'partial' : 'unavailable') as 'complete' | 'partial' | 'unavailable',
      blockers: entries.flatMap(row => row.blockers),
    }
  }).sort((left, right) => {
    const amountDifference = DecimalValue.parse(right.salesAmount).units - DecimalValue.parse(left.salesAmount).units
    if (amountDifference !== 0n) return amountDifference > 0n ? 1 : -1
    return left.label.localeCompare(right.label) || left.id.localeCompare(right.id)
  })
  const totalSales = sum(rows.map(row => row.salesAmount))
  const totalProfit = sum(rows.map(row => row.profitAmount))
  const salesShareAvailable = totalSales.isGreaterThan(zero()) && rows.every(row => DecimalValue.parse(row.salesAmount).units >= 0n)
  const profitShareAvailable = totalProfit.isGreaterThan(zero()) && rows.every(row => DecimalValue.parse(row.profitAmount).units >= 0n)
  for (const row of rows) {
    row.salesShareRate = salesShareAvailable ? rate(DecimalValue.parse(row.salesAmount), totalSales) : null
    row.profitShareRate = profitShareAvailable ? rate(DecimalValue.parse(row.profitAmount), totalProfit) : null
  }
  return {
    currency,
    totalSalesAmount: totalSales.toString(2),
    totalProfitAmount: totalProfit.toString(2),
    totalProfitRate: rate(totalProfit, totalSales),
    salesShareAvailable,
    profitShareAvailable,
    selectedDealCount: new Set(results.map(row => row.scope.deal.id)).size,
    includedDealCount: new Set(results.filter(row => row.included).map(row => row.scope.deal.id)).size,
    selectedExecutionCount: results.reduce((total, row) => total + row.scope.executions.length, 0),
    includedExecutionCount: results.filter(row => row.included).reduce((total, row) => total + row.scope.executions.length, 0),
    rows,
  }
}

export function buildContributionReport(data: ContributionSourceData, filters: ContributionFilters, scope: ContributionReport['scope']): ContributionReport {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month ?? '')) throw new Error('month 必须是 YYYY-MM')
  const month = filters.month!
  const selectedDeals = data.deals.filter(deal =>
    (!filters.customerGroupId || deal.customerGroupId === filters.customerGroupId)
    && (!filters.businessPortfolioId || deal.businessPortfolioId === filters.businessPortfolioId)
    && (!filters.dealId || deal.id === filters.dealId)
    && (!filters.customerPartyId || deal.customerPartyId === filters.customerPartyId)
    && (!filters.productId || deal.productId === filters.productId))
  const dealIds = new Set(selectedDeals.map(deal => deal.id))
  const selectedExecutions = data.executions.filter(row => Boolean(row.execution.dealId) && dealIds.has(row.execution.dealId!) && row.execution.executionDate.startsWith(`${month}-`) && (!filters.currency || row.currency === filters.currency))
  const scopes = new Map<string, DealScope>()
  for (const row of selectedExecutions) {
    const key = `${row.execution.dealId}\u0000${row.currency}`
    const current = scopes.get(key)
    if (current) current.executions.push(row.execution)
    else scopes.set(key, { deal: selectedDeals.find(deal => deal.id === row.execution.dealId)!, currency: row.currency, executions: [row.execution] })
  }
  // Ensure deals with pure-adjustment activity in `month` (cross-month freight claim deductions, standalone carrier claims,
  // or cross-month allocation ledger deltas) appear even when there are 0 new executions in `month` (both estimated & verified modes).
  const ensureZeroExecScope = (dealId: string | null | undefined, currency: Currency) => {
    if (!dealId || !dealIds.has(dealId)) return
    if (filters.currency && currency !== filters.currency) return
    const key = `${dealId}\u0000${currency}`
    if (!scopes.has(key)) {
      const deal = selectedDeals.find((d) => d.id === dealId)
      if (deal) scopes.set(key, { deal, currency, executions: [] })
    }
  }
  const allExecutionsForReport = data.executions.map((row) => row.execution)
  for (const item of data.otherCosts) {
    if (item.borneBy && item.borneBy !== 'company') continue
    if (filters.currency && item.currency !== filters.currency) continue
    if (item.dealId && attributedOtherCost(item, month) === 'included') {
      ensureZeroExecScope(item.dealId, item.currency)
    }
    if (filters.mode === 'estimated' && item.allocationScope === 'order_allocated') {
      for (const ledger of item.allocationLedgerEntries ?? []) {
        if (ledger.effectiveMonth !== month) continue
        if (ledger.entryKind === 'initial' || ledger.entryKind === 'migration') continue
        ensureZeroExecScope(ledger.dealId, item.currency)
      }
    }
  }
  for (const ctx of data.contractAmountItems) {
    if (!ctx.item.occurredOn.startsWith(`${month}-`)) continue
    if (isContractAmountReflectedInExecutions(ctx.item, allExecutionsForReport)) continue
    ensureZeroExecScope(ctx.dealId, ctx.item.currency)
  }
  if (filters.mode === 'verified') {
    for (const decl of data.declarations) {
      if (decl.month === month) ensureZeroExecScope(decl.dealId, decl.currency)
    }
  }
  const results = [...scopes.values()].map(dealScope => filters.mode === 'verified' ? verifiedDeal(dealScope, data, month) : estimatedDeal(dealScope, data, month))
  const currencies = uniqueSorted(results.map(row => row.scope.currency)) as Currency[]
  return {
    mode: filters.mode,
    dimension: filters.dimension,
    month,
    scope,
    buckets: currencies.map(currency => bucketResults(results.filter(row => row.scope.currency === currency), filters.dimension, currency)),
    generatedAt: new Date().toISOString(),
  }
}
