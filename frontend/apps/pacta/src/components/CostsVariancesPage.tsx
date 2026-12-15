import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Coins, Edit3, Eye, GitBranch, Plus, Receipt, RefreshCw, Trash2 } from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions, Stack, TableActions } from '@trada/ui/layout'
import { PendingCountBadge } from '@trada/ui/pendingCount'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, type DataTableColumn } from '@trada/ui/table'
import { WorkspaceTabsPage, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import { api, ApiError, toast } from '../api'
import {
  getContractsCache,
  getDispatchesCache,
  pactaBusinessExpensesCache,
  pactaDealsCache,
  pactaFreightCache,
  pactaVariancesCache,
} from '../dataCache'
import { todayDateString } from '../draftBuilder'
import type {
  PactaActor,
  PactaBusinessExpenseView,
  PactaCatalog,
  PactaContractAmountItemView,
  PactaContractSummary,
  PactaDealSummary,
  PactaDispatchBatch,
  PactaVarianceCandidateView,
} from '../types'
import {
  BORNE_BY_SHORT_LABELS,
  BUSINESS_COST_TYPE_LABELS,
  BUSINESS_COST_TYPE_OPTIONS,
  CURRENCY_OPTIONS,
  EXPENSE_STATUS_META,
  RECONCILIATION_MICRO_STATUS_LABELS,
  resolveExpenseDealsForItem,
} from '../utils/businessExpense'
import { formatPactaMoney, formatTonQty } from '../utils/format'
import {
  canSubmitInvoices,
  ORDER_INVOICE_MICRO_STATUS_META,
  ORDER_SETTLEMENT_MICRO_STATUS_META,
} from '../utils/invoiceSubmission'
import {
  BusinessExpenseModal,
  ReconcileBusinessExpenseModal,
  type BusinessExpenseModalSeed,
} from './BusinessExpenseModal'
import { FulfillmentLineageModal, type FulfillmentLineageRequest } from './fulfillmentLineage/FulfillmentLineageModal'
import { InvoiceSubmissionModal, type InvoiceSubmissionModalRequest } from './InvoiceSubmissionModal'

export type CostsTab = 'expenses' | 'claims'
export type CostsExpenseKind = 'freight' | 'other'

export interface CostsExpenseDeepLink {
  kind: CostsExpenseKind
  openModal?: boolean
  vehicleGroupId?: string | null
  dealId?: string | null
  contractId?: string | null
  orderLineIds?: string[]
  nonce: number
}

export interface VarianceClaimDeepLink {
  fulfillmentLineId?: string | null
  dispatchBatchId?: string | null
  batchCode?: string | null
  productName?: string | null
  packageUnit?: string | null
  contractId?: string | null
  contractDirection?: 'purchase' | 'sale' | null
  purchaseContractId?: string | null
  saleContractId?: string | null
  varianceBoxQty?: number | null
  varianceReason?: string | null
  actualReceivedDate?: string | null
  nonce: number
}

const AMOUNT_TYPE_LABELS: Record<string, string> = {
  compensation: '货损 / 责任方赔付',
  penalty: '违约金 / 扣款',
  price_difference: '价差调整',
  discount_refund: '折让 / 退款',
  termination_compensation: '终止补偿',
  rescission_compensation: '解约补偿',
  other: '其他差额 / 扣款',
}

const AMOUNT_EFFECT_LABELS: Record<string, string> = {
  increase_receivable: '增加应收 / 追偿流入',
  decrease_receivable: '扣减应收 / 客户扣款',
  increase_payable: '增加应付 / 额外支出',
  decrease_payable: '扣减应付 / 上游折让',
}

const AMOUNT_STATUS_LABELS: Record<string, string> = {
  expected: '预计待确认',
  confirmed: '已确认',
  received: '已收款',
  paid: '已付款',
}

const EMPTY_CATALOG: PactaCatalog = {
  groups: [],
  entities: [],
  serviceCompanies: [],
  customers: [],
  upstreamCompanies: [],
  products: [],
  locations: [],
  shipFromWarehouses: [],
  receivingWarehouses: [],
}

export function CostsVariancesPage({
  actor = null,
  catalog = EMPTY_CATALOG,
  activeTab,
  onTabChange,
  expenseDeepLink = null,
  varianceClaimDeepLink = null,
  onClearExpenseDeepLink,
  onClearVarianceDeepLink,
  onInvoiceSubmitted,
  onDataChanged,
}: {
  actor?: PactaActor | null
  catalog?: PactaCatalog
  activeTab: CostsTab
  onTabChange: (tab: CostsTab) => void
  expenseDeepLink?: CostsExpenseDeepLink | null
  varianceClaimDeepLink?: VarianceClaimDeepLink | null
  onClearExpenseDeepLink?: () => void
  onClearVarianceDeepLink?: () => void
  onInvoiceSubmitted?: () => void
  onDataChanged: () => void
}) {
  const readOnlyPreview = isReadOnlyPreviewActive()
  const hasSubmitInvoicePerm = canSubmitInvoices(actor)
  const { confirm, confirmDialog } = useConfirmDialog()

  const initialExpenses = pactaBusinessExpensesCache.read()
  const initialVariances = pactaVariancesCache.read()
  const hasInitialCache = Boolean(initialExpenses && initialVariances)
  const [loading, setLoading] = useState(() => !hasInitialCache)
  const [error, setError] = useState('')

  // Unified expenses state & filters
  const [expenses, setExpenses] = useState<PactaBusinessExpenseView[]>(() => initialExpenses?.items ?? [])
  const [contracts, setContracts] = useState<PactaContractSummary[]>(
    () => getContractsCache('all', 'active').read()?.contracts ?? [],
  )
  const [batches, setBatches] = useState<PactaDispatchBatch[]>(
    () => getDispatchesCache('all').read()?.batches ?? [],
  )
  const [deals, setDeals] = useState<PactaDealSummary[]>(
    () => pactaDealsCache.read()?.deals ?? [],
  )
  const [carriers, setCarriers] = useState<Array<{ id: string; name: string }>>(
    () => pactaFreightCache.read()?.carriers ?? [],
  )

  const [expenseSearch, setExpenseSearch] = useState('')
  const [costTypeFilter, setCostTypeFilter] = useState<string>('all')
  const [borneByFilter, setBorneByFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [financeFilter, setFinanceFilter] = useState<string>('all')

  // Unified expense & reconcile & invoice modals
  const [expenseModalSeed, setExpenseModalSeed] = useState<BusinessExpenseModalSeed | null>(null)
  const [reconcileTarget, setReconcileTarget] = useState<PactaBusinessExpenseView | null>(null)
  const [invoiceModalRequest, setInvoiceModalRequest] = useState<InvoiceSubmissionModalRequest | null>(null)
  const [lineageRequest, setLineageRequest] = useState<FulfillmentLineageRequest | null>(null)

  // Variances / Claims state
  const [varianceCandidates, setVarianceCandidates] = useState<PactaVarianceCandidateView[]>(
    () => initialVariances?.candidates ?? [],
  )
  const [amountItems, setAmountItems] = useState<PactaContractAmountItemView[]>(
    () => initialVariances?.amountItems ?? [],
  )
  const [varianceContracts, setVarianceContracts] = useState<
    Array<{ id: string; contractNumber: string; title: string; direction: string }>
  >(() => initialVariances?.contracts ?? [])
  const [varianceCarriers, setVarianceCarriers] = useState<Array<{ id: string; name: string }>>(
    () => initialVariances?.carriers ?? [],
  )
  const [varianceOwnEntities, setVarianceOwnEntities] = useState<Array<{ id: string; name: string }>>(
    () => initialVariances?.ownEntities ?? [],
  )
  const [varianceModalOpen, setVarianceModalOpen] = useState(false)
  const [varianceContextBanner, setVarianceContextBanner] = useState<{
    batchCode: string
    productName: string
    purchaseContractId?: string | null
    saleContractId?: string | null
    suggestedCarrierPartyId?: string | null
    suggestedCarrierName?: string | null
  } | null>(null)
  const [varianceClaimTargetKind, setVarianceClaimTargetKind] = useState<'carrier' | 'contract'>('carrier')
  const [varianceFulfillmentLineId, setVarianceFulfillmentLineId] = useState<string | null>(null)
  const [varianceDealId, setVarianceDealId] = useState<string | null>(null)
  const [varianceExecutionId, setVarianceExecutionId] = useState<string | null>(null)
  const [varianceContractId, setVarianceContractId] = useState('')
  const [variancePartyId, setVariancePartyId] = useState('')
  const [varianceOwnEntityId, setVarianceOwnEntityId] = useState('')
  const [varianceAmountType, setVarianceAmountType] = useState('compensation')
  const [varianceEffect, setVarianceEffect] = useState('increase_receivable')
  const [varianceAmount, setVarianceAmount] = useState('')
  const [varianceCurrency, setVarianceCurrency] = useState('CNY')
  const [varianceOccurredOn, setVarianceOccurredOn] = useState(todayDateString())
  const [variancePayDate, setVariancePayDate] = useState('')
  const [varianceStatus, setVarianceStatus] = useState('expected')
  const [varianceReason, setVarianceReason] = useState('')
  const [varianceNotes, setVarianceNotes] = useState('')
  const [savingVariance, setSavingVariance] = useState(false)

  // Channel A: Freight / business expense damage claim deduction modal state
  const [claimDeductionTarget, setClaimDeductionTarget] = useState<{
    expense: PactaBusinessExpenseView
    fulfillmentLineId?: string | null
  } | null>(null)
  const [deductionAmount, setDeductionAmount] = useState('')
  const [deductionDate, setDeductionDate] = useState(todayDateString())
  const [deductionReason, setDeductionReason] = useState('')
  const [deductionNotes, setDeductionNotes] = useState('')
  const [savingDeduction, setSavingDeduction] = useState(false)

  const handledExpenseNonceRef = useRef<number | null>(null)
  const handledVarianceNonceRef = useRef<number | null>(null)

  const loadData = useCallback(async (options?: { background?: boolean }) => {
    const hasAllCache = Boolean(pactaBusinessExpensesCache.read() && pactaVariancesCache.read())
    const background = Boolean(options?.background && hasAllCache)
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      const [expRes, varianceRes, contractRes, dispatchRes, dealsRes, freightRes] = await Promise.all([
        api.listBusinessExpenses(),
        api.listVariances(),
        api.listContracts({ kind: 'all', status: 'active' }).catch(() => null),
        api.listDispatches({ stage: 'all' }).catch(() => null),
        api.listDeals().catch(() => null),
        api.listVehicleFreight().catch(() => null),
      ])

      const normalizedExpenses = { items: expRes?.items ?? [] }
      const normalizedVariances = {
        candidates: varianceRes?.candidates ?? [],
        amountItems: varianceRes?.amountItems ?? [],
        contracts: varianceRes?.contracts ?? [],
        carriers: varianceRes?.carriers ?? [],
        ownEntities: varianceRes?.ownEntities ?? [],
      }

      pactaBusinessExpensesCache.write(normalizedExpenses)
      pactaVariancesCache.write(normalizedVariances)

      setExpenses(normalizedExpenses.items)
      setVarianceCandidates(normalizedVariances.candidates)
      setAmountItems(normalizedVariances.amountItems)
      setVarianceContracts(normalizedVariances.contracts)
      setVarianceCarriers(normalizedVariances.carriers)
      setVarianceOwnEntities(normalizedVariances.ownEntities)

      if (contractRes) {
        getContractsCache('all', 'active').write(contractRes)
        setContracts(contractRes.contracts)
      }
      if (dispatchRes) {
        getDispatchesCache('all').write(dispatchRes)
        setBatches(dispatchRes.batches)
      }
      if (dealsRes) {
        pactaDealsCache.write(dealsRes)
        setDeals(dealsRes.deals)
      }
      if (freightRes) {
        pactaFreightCache.write(freightRes)
        setCarriers(freightRes.carriers ?? [])
      }
    } catch (cause) {
      if (!background) {
        setError(cause instanceof ApiError ? cause.message : '加载费用管理数据失败')
      }
    } finally {
      if (!background) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData({ background: hasInitialCache })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadData])

  // Handle deep links into unified 业务费用 (?view=freight / ?view=other-costs / ContractsOrdersPage)
  useEffect(() => {
    if (loading || !expenseDeepLink) return
    if (handledExpenseNonceRef.current === expenseDeepLink.nonce) return
    handledExpenseNonceRef.current = expenseDeepLink.nonce

    if (expenseDeepLink.orderLineIds?.length) {
      setExpenseModalSeed({
        mode: 'create',
        initialCostType: 'freight',
        initialOrderLineIds: expenseDeepLink.orderLineIds,
      })
    } else if (expenseDeepLink.vehicleGroupId) {
      const vgTarget = expenseDeepLink.vehicleGroupId
      const matchingLines = batches
        .filter((b) => !b.deletedAt && b.fulfillmentStatus !== 'cancelled')
        .flatMap((b) =>
          b.lines.filter((l) => l.vehicleGroupId === vgTarget || l.vehicleCode === vgTarget),
        )
      const matchedLineIds = matchingLines.map((l) => l.id)
      const existingVgExpense = expenses.find((e) =>
        matchedLineIds.some((lid) => e.orderAllocations.some((a) => a.fulfillmentLineId === lid)),
      )
      if (existingVgExpense) {
        setExpenseModalSeed({ mode: 'edit', expense: existingVgExpense })
      } else {
        setExpenseModalSeed({
          mode: 'create',
          initialCostType: 'freight',
          initialOrderLineIds: matchedLineIds,
        })
      }
    } else if (expenseDeepLink.openModal || expenseDeepLink.dealId || expenseDeepLink.contractId) {
      setExpenseModalSeed({
        mode: 'create',
        initialCostType: expenseDeepLink.kind === 'freight' ? 'freight' : 'warehousing',
        initialContractIds: expenseDeepLink.contractId ? [expenseDeepLink.contractId] : [],
        initialDealId: expenseDeepLink.dealId ?? null,
      })
    }
    onClearExpenseDeepLink?.()
  }, [loading, expenseDeepLink, batches, expenses, onClearExpenseDeepLink])

  const allCarrierOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>()
    for (const c of varianceCarriers) map.set(c.id, c)
    for (const c of carriers) {
      if (!map.has(c.id) && ![...map.values()].some((x) => x.name === c.name)) {
        map.set(c.id, c)
      }
    }
    for (const ent of catalog.entities ?? []) {
      if (
        ent.usage.includes('往来主体') &&
        !map.has(ent.id) &&
        ![...map.values()].some((x) => x.name === ent.name)
      ) {
        map.set(ent.id, { id: ent.id, name: ent.name })
      }
    }
    return [...map.values()]
  }, [varianceCarriers, carriers, catalog.entities])

  const allOwnEntityOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>()
    for (const oe of varianceOwnEntities) map.set(oe.id, oe)
    for (const sc of catalog.serviceCompanies ?? []) {
      if (!map.has(sc.id) && ![...map.values()].some((x) => x.name === sc.name)) {
        map.set(sc.id, { id: sc.id, name: sc.name })
      }
    }
    for (const ent of catalog.entities ?? []) {
      if (
        ent.usage.includes('我方主体') &&
        !map.has(ent.id) &&
        ![...map.values()].some((x) => x.name === ent.name)
      ) {
        map.set(ent.id, { id: ent.id, name: ent.name })
      }
    }
    return [...map.values()]
  }, [varianceOwnEntities, catalog.serviceCompanies, catalog.entities])

  const openClaimDeductionModal = useCallback(
    (expense: PactaBusinessExpenseView, options?: { fulfillmentLineId?: string | null; defaultReason?: string }) => {
      setClaimDeductionTarget({
        expense,
        fulfillmentLineId: options?.fulfillmentLineId ?? null,
      })
      setDeductionAmount('')
      setDeductionDate(todayDateString())
      setDeductionReason(
        options?.defaultReason ?? `物流运费货损扣减（${expense.code ?? expense.label}）`,
      )
      setDeductionNotes('')
    },
    [],
  )

  const openVarianceFromCandidate = useCallback(
    (c: PactaVarianceCandidateView) => {
      const preferCarrier =
        c.receiptStatus === 'partial_receipt' ||
        c.returnDisposition === 'damaged_loss' ||
        Boolean(c.suggestedCarrierPartyId)
      const defaultCarrierId = c.suggestedCarrierPartyId ?? allCarrierOptions[0]?.id ?? ''
      const defaultOwnEntityId = c.ownEntityId ?? allOwnEntityOptions[0]?.id ?? ''
      setVarianceContextBanner({
        batchCode: c.batchCode,
        productName: c.productName,
        purchaseContractId: c.purchaseContractId,
        saleContractId: c.saleContractId,
        suggestedCarrierPartyId: c.suggestedCarrierPartyId ?? null,
        suggestedCarrierName: c.suggestedCarrierName ?? null,
      })
      setVarianceClaimTargetKind(preferCarrier && allCarrierOptions.length > 0 ? 'carrier' : 'contract')
      setVarianceFulfillmentLineId(c.fulfillmentLineId)
      setVarianceDealId(c.dealId ?? null)
      setVarianceExecutionId(c.executionId)
      setVarianceContractId(c.purchaseContractId ?? c.saleContractId ?? varianceContracts[0]?.id ?? '')
      setVariancePartyId(defaultCarrierId)
      setVarianceOwnEntityId(defaultOwnEntityId)
      setVarianceAmountType('compensation')
      setVarianceEffect(
        preferCarrier && allCarrierOptions.length > 0
          ? 'increase_receivable'
          : c.purchaseContractId
            ? 'decrease_payable'
            : 'decrease_receivable',
      )
      setVarianceAmount('')
      setVarianceCurrency('CNY')
      setVarianceOccurredOn(c.actualReceivedDate ?? todayDateString())
      setVariancePayDate('')
      setVarianceStatus('expected')
      setVarianceReason(
        `批次 ${c.batchCode} 实收短少 ${c.varianceBoxQty} ${c.packageUnit}${c.varianceReason ? `（${c.varianceReason}）` : ''}`,
      )
      setVarianceNotes('')
      setVarianceModalOpen(true)
    },
    [varianceContracts, allCarrierOptions, allOwnEntityOptions],
  )

  const openBlankVarianceModal = useCallback(() => {
    setVarianceContextBanner(null)
    setVarianceClaimTargetKind(allCarrierOptions.length > 0 ? 'carrier' : 'contract')
    setVarianceFulfillmentLineId(null)
    setVarianceDealId(null)
    setVarianceExecutionId(null)
    setVarianceContractId(varianceContracts[0]?.id ?? '')
    setVariancePartyId(allCarrierOptions[0]?.id ?? '')
    setVarianceOwnEntityId(allOwnEntityOptions[0]?.id ?? '')
    setVarianceAmountType('compensation')
    setVarianceEffect(allCarrierOptions.length > 0 ? 'increase_receivable' : 'decrease_payable')
    setVarianceAmount('')
    setVarianceCurrency('CNY')
    setVarianceOccurredOn(todayDateString())
    setVariancePayDate('')
    setVarianceStatus('expected')
    setVarianceReason('')
    setVarianceNotes('')
    setVarianceModalOpen(true)
  }, [varianceContracts, allCarrierOptions, allOwnEntityOptions])

  // Handle deep links into 货损与扣款
  useEffect(() => {
    if (loading || !varianceClaimDeepLink) return
    if (handledVarianceNonceRef.current === varianceClaimDeepLink.nonce) return
    handledVarianceNonceRef.current = varianceClaimDeepLink.nonce

    const matchedCandidate = varianceClaimDeepLink.fulfillmentLineId
      ? varianceCandidates.find((c) => c.fulfillmentLineId === varianceClaimDeepLink.fulfillmentLineId)
      : undefined

    const preferredContractId =
      varianceClaimDeepLink.contractId &&
      varianceContracts.some((vc) => vc.id === varianceClaimDeepLink.contractId)
        ? varianceClaimDeepLink.contractId
        : (varianceClaimDeepLink.purchaseContractId ??
          varianceClaimDeepLink.saleContractId ??
          matchedCandidate?.purchaseContractId ??
          matchedCandidate?.saleContractId ??
          varianceContracts[0]?.id ??
          '')

    const resolvedContract = varianceContracts.find((vc) => vc.id === preferredContractId)
    const isPurchase =
      resolvedContract?.direction === 'purchase' ||
      varianceClaimDeepLink.contractDirection === 'purchase' ||
      Boolean(
        !resolvedContract &&
          varianceClaimDeepLink.purchaseContractId &&
          preferredContractId === varianceClaimDeepLink.purchaseContractId,
      )

    const preferCarrier =
      matchedCandidate?.receiptStatus === 'partial_receipt' ||
      matchedCandidate?.returnDisposition === 'damaged_loss' ||
      Boolean(matchedCandidate?.suggestedCarrierPartyId)
    const useCarrierDefault = preferCarrier && allCarrierOptions.length > 0

    setVarianceContextBanner(
      varianceClaimDeepLink.batchCode
        ? {
            batchCode: varianceClaimDeepLink.batchCode,
            productName: varianceClaimDeepLink.productName ?? '',
            purchaseContractId:
              varianceClaimDeepLink.purchaseContractId ?? matchedCandidate?.purchaseContractId ?? null,
            saleContractId:
              varianceClaimDeepLink.saleContractId ?? matchedCandidate?.saleContractId ?? null,
            suggestedCarrierPartyId: matchedCandidate?.suggestedCarrierPartyId ?? null,
            suggestedCarrierName: matchedCandidate?.suggestedCarrierName ?? null,
          }
        : null,
    )
    setVarianceClaimTargetKind(useCarrierDefault ? 'carrier' : 'contract')
    setVarianceFulfillmentLineId(varianceClaimDeepLink.fulfillmentLineId ?? matchedCandidate?.fulfillmentLineId ?? null)
    setVarianceDealId(matchedCandidate?.dealId ?? null)
    setVarianceExecutionId(matchedCandidate?.executionId ?? null)
    setVarianceContractId(preferredContractId)
    setVariancePartyId(matchedCandidate?.suggestedCarrierPartyId ?? allCarrierOptions[0]?.id ?? '')
    setVarianceOwnEntityId(matchedCandidate?.ownEntityId ?? allOwnEntityOptions[0]?.id ?? '')
    setVarianceAmountType('compensation')
    setVarianceEffect(useCarrierDefault ? 'increase_receivable' : isPurchase ? 'decrease_payable' : 'decrease_receivable')
    setVarianceAmount('')
    setVarianceCurrency('CNY')
    setVarianceOccurredOn(
      varianceClaimDeepLink.actualReceivedDate ?? matchedCandidate?.actualReceivedDate ?? todayDateString(),
    )
    setVariancePayDate('')
    setVarianceStatus('expected')

    if (varianceClaimDeepLink.batchCode) {
      const shortagePart =
        varianceClaimDeepLink.varianceBoxQty && varianceClaimDeepLink.varianceBoxQty > 0
          ? `实收短少 ${varianceClaimDeepLink.varianceBoxQty} ${varianceClaimDeepLink.packageUnit ?? '箱'}`
          : '货损赔付登记'
      const reasonPart = varianceClaimDeepLink.varianceReason ? `（${varianceClaimDeepLink.varianceReason}）` : ''
      setVarianceReason(
        `批次 ${varianceClaimDeepLink.batchCode}${varianceClaimDeepLink.productName ? ` · ${varianceClaimDeepLink.productName}` : ''} ${shortagePart}${reasonPart}`,
      )
    } else {
      setVarianceReason('')
    }
    setVarianceNotes('')
    setVarianceModalOpen(true)
    onClearVarianceDeepLink?.()
  }, [loading, varianceClaimDeepLink, varianceCandidates, varianceContracts, allCarrierOptions, allOwnEntityOptions, onClearVarianceDeepLink])

  const handleDeleteExpense = async (item: PactaBusinessExpenseView) => {
    const ok = await confirm({
      title: `删除业务费用 · ${item.code ?? item.label}`,
      message: `确定删除业务费用「${item.label}」吗？`,
      impact: ['删除后将不再计入 Richer 毛利核算与应付对账池（仅未对账、未开票、未付款的费用可删除）。'],
      confirmLabel: '确认删除',
      confirmVariant: 'danger',
    })
    if (!ok) return
    try {
      await api.deleteBusinessExpense(item.id)
      toast(`已删除业务费用 ${item.code ?? item.label}`)
      await loadData()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '删除业务费用失败', 'error')
    }
  }

  const handleSaveVariance = async () => {
    if (varianceClaimTargetKind === 'carrier') {
      if (!variancePartyId || !varianceOwnEntityId || !varianceAmount.trim() || !varianceReason.trim()) {
        toast('请选择物流承运商、我方收款主体，并填写赔款金额与原因说明', 'error')
        return
      }
    } else if (!varianceContractId || !varianceAmount.trim() || !varianceReason.trim()) {
      toast('请填写关联合同、金额与原因说明', 'error')
      return
    }
    setSavingVariance(true)
    try {
      await api.createVariance({
        claimTargetKind: varianceClaimTargetKind,
        contractId: varianceClaimTargetKind === 'contract' ? varianceContractId : null,
        partyId: varianceClaimTargetKind === 'carrier' ? variancePartyId : null,
        ownEntityId: varianceClaimTargetKind === 'carrier' ? varianceOwnEntityId : null,
        dealId: varianceDealId,
        fulfillmentLineId: varianceFulfillmentLineId,
        executionId: varianceExecutionId,
        amountType: varianceAmountType,
        financialEffect: varianceEffect,
        amount: varianceAmount.trim(),
        currency: varianceCurrency,
        occurredOn: varianceOccurredOn,
        expectedPaymentDate: variancePayDate || null,
        status: varianceStatus,
        reason: varianceReason.trim(),
        notes: varianceNotes.trim(),
      })
      toast(
        varianceClaimTargetKind === 'carrier'
          ? '应收物流赔款已保存并同步至 Richer 应收与毛利'
          : '货损/差额记录已保存并同步至 Richer',
      )
      setVarianceModalOpen(false)
      setVarianceExecutionId(null)
      setVarianceFulfillmentLineId(null)
      setVarianceDealId(null)
      setVarianceContextBanner(null)
      await loadData()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存货损差额失败', 'error')
    } finally {
      setSavingVariance(false)
    }
  }

  const handleSaveClaimDeduction = async () => {
    if (!claimDeductionTarget) return
    const parsedAmt = Number(deductionAmount)
    const maxRemaining = Number(claimDeductionTarget.expense.effectiveAmount ?? 0)
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      toast('货损扣减金额必须大于 0', 'error')
      return
    }
    if (parsedAmt > maxRemaining + 1e-6) {
      toast(
        `扣减金额不能超过当前剩余净应付（${formatPactaMoney(claimDeductionTarget.expense.effectiveAmount, claimDeductionTarget.expense.currency)}），超出部分请登记独立应收物流赔款`,
        'error',
      )
      return
    }
    if (!deductionReason.trim()) {
      toast('请填写货损扣减原因', 'error')
      return
    }
    setSavingDeduction(true)
    try {
      await api.applyBusinessExpenseClaimDeduction(claimDeductionTarget.expense.id, {
        deductionAmount: deductionAmount.trim(),
        occurredOn: deductionDate || todayDateString(),
        reason: deductionReason.trim(),
        fulfillmentLineId: claimDeductionTarget.fulfillmentLineId ?? null,
        notes: deductionNotes.trim(),
      })
      toast('已扣减该笔物流费应付并同步冲回当单经营毛利')
      setClaimDeductionTarget(null)
      await loadData()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '登记物流费货损扣减失败', 'error')
    } finally {
      setSavingDeduction(false)
    }
  }

  const contractById = useMemo(
    () => new Map(contracts.map((c) => [c.contractId, c])),
    [contracts],
  )

  const filteredExpenses = useMemo(() => {
    const q = expenseSearch.trim().toLowerCase()
    return expenses.filter((item) => {
      if (costTypeFilter !== 'all' && item.costType !== costTypeFilter) return false
      if (borneByFilter !== 'all' && item.borneBy !== borneByFilter) return false
      if (statusFilter !== 'all' && item.status !== statusFilter) return false
      if (financeFilter !== 'all') {
        const fs = item.financeStatus
        if (financeFilter === 'unreconciled' && fs.reconciliationStatus !== 'unreconciled') return false
        if (financeFilter === 'reconciling' && fs.reconciliationStatus !== 'reconciling') return false
        if (financeFilter === 'reconciled' && fs.reconciliationStatus !== 'reconciled') return false
        if (financeFilter === 'uninvoiced' && fs.invoiceStatus !== 'uninvoiced') return false
        if (financeFilter === 'invoiced' && fs.invoiceStatus !== 'invoiced') return false
        if (financeFilter === 'unsettled' && fs.settlementStatus !== 'unsettled') return false
        if (financeFilter === 'settled' && fs.settlementStatus !== 'settled') return false
      }
      if (!q) return true
      const resolvedDeals = resolveExpenseDealsForItem(item, contractById)
      const haystack = [
        item.code ?? '',
        item.referenceNo ?? '',
        item.label,
        BUSINESS_COST_TYPE_LABELS[item.costType] ?? item.costType,
        item.payeePartyName ?? '',
        item.ownEntityName ?? '',
        item.dealName ?? '',
        resolvedDeals.map((d) => `${d.dealCode ?? ''} ${d.dealName}`).join(' '),
        item.contracts.map((c) => `${c.contractNumber ?? ''} ${c.title ?? ''}`).join(' '),
        item.orderAllocations.map((a) => `${a.batchCode ?? ''} ${a.productName ?? ''}`).join(' '),
        item.notes,
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [expenses, costTypeFilter, borneByFilter, statusFilter, financeFilter, expenseSearch, contractById])

  const unresolvedCandidateCount = useMemo(
    () => varianceCandidates.filter((c) => !c.resolvedAmountItemId).length,
    [varianceCandidates],
  )

  const workspaceTabs = useMemo<WorkspaceTab<CostsTab>[]>(
    () => [
      {
        value: 'expenses',
        label: '业务费用',
        icon: <Coins size={14} aria-hidden="true" />,
      },
      {
        value: 'claims',
        label: '货损与扣款',
        icon: (
          <>
            <AlertTriangle size={14} aria-hidden="true" />
            <PendingCountBadge
              count={unresolvedCandidateCount}
              label="待定损货损"
              className="pacta-tab-pending-badge"
            />
          </>
        ),
      },
    ],
    [unresolvedCandidateCount],
  )

  const hasExpenseFilterActive =
    Boolean(expenseSearch.trim()) ||
    costTypeFilter !== 'all' ||
    borneByFilter !== 'all' ||
    statusFilter !== 'all' ||
    financeFilter !== 'all'

  const resetExpenseFilters = () => {
    setExpenseSearch('')
    setCostTypeFilter('all')
    setBorneByFilter('all')
    setStatusFilter('all')
    setFinanceFilter('all')
  }

  return (
    <>
      <WorkspaceTabsPage
        title="费用管理"
        label="费用管理分类"
        options={workspaceTabs}
        value={activeTab}
        onChange={onTabChange}
        actions={
          <PageActions>
            <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadData()}>
              刷新
            </Button>
            {activeTab === 'expenses' ? (
              <Button
                variant="primary"
                icon={<Plus size={14} aria-hidden="true" />}
                disabled={readOnlyPreview}
                onClick={() =>
                  setExpenseModalSeed({
                    mode: 'create',
                    initialCostType: 'freight',
                  })
                }
              >
                登记费用
              </Button>
            ) : (
              <Button
                variant="primary"
                icon={<Plus size={14} aria-hidden="true" />}
                disabled={readOnlyPreview}
                onClick={openBlankVarianceModal}
              >
                登记差额 / 赔付
              </Button>
            )}
          </PageActions>
        }
      >
        <Stack>
          {error ? <ErrorState message={error} action={<Button onClick={() => void loadData()}>重试</Button>} /> : null}
          {loading ? <LoadingState variant="page" message="正在加载费用管理数据..." /> : null}

          {!loading && activeTab === 'expenses' ? (
            <Panel title="业务费用台账">
              <TableToolbar
                label="筛选业务费用"
                summary={`共 ${filteredExpenses.length} 笔业务费用`}
                onReset={hasExpenseFilterActive ? resetExpenseFilters : undefined}
              >
                <SearchField
                  ariaLabel="搜索业务费用"
                  placeholder="搜索费用编号 BC-、名称、运单号、服务商、合同或订单批次"
                  value={expenseSearch}
                  onValueChange={setExpenseSearch}
                />
                <ChoiceSelectControl
                  label="费用类型"
                  options={[
                    { value: 'all', label: '全部类型' },
                    ...BUSINESS_COST_TYPE_OPTIONS,
                  ]}
                  selectedValues={[costTypeFilter]}
                  onSelectedValuesChange={(values) => setCostTypeFilter(values[0] ?? 'all')}
                  sortOptions={false}
                />
                <ChoiceSelectControl
                  label="承担方"
                  options={[
                    { value: 'all', label: '全部承担方' },
                    { value: 'company', label: '我方承担' },
                    { value: 'supplier', label: '供应商承担' },
                    { value: 'customer', label: '客户承担' },
                  ]}
                  selectedValues={[borneByFilter]}
                  onSelectedValuesChange={(values) => setBorneByFilter(values[0] ?? 'all')}
                  sortOptions={false}
                />
                <ChoiceSelectControl
                  label="入账口径"
                  options={[
                    { value: 'all', label: '全部口径' },
                    { value: 'estimated', label: '预估待核平' },
                    { value: 'actual', label: '已登记实际' },
                    { value: 'reconciled', label: '已核平冲抵' },
                  ]}
                  selectedValues={[statusFilter]}
                  onSelectedValuesChange={(values) => setStatusFilter(values[0] ?? 'all')}
                  sortOptions={false}
                />
                <ChoiceSelectControl
                  label="票款状态"
                  options={[
                    { value: 'all', label: '全部票款' },
                    { value: 'unreconciled', label: '财务未对账' },
                    { value: 'reconciling', label: '财务对账中' },
                    { value: 'reconciled', label: '财务已对账' },
                    { value: 'uninvoiced', label: '未收票' },
                    { value: 'invoiced', label: '已收票' },
                    { value: 'unsettled', label: '未付款' },
                    { value: 'settled', label: '已结清' },
                  ]}
                  selectedValues={[financeFilter]}
                  onSelectedValuesChange={(values) => setFinanceFilter(values[0] ?? 'all')}
                  sortOptions={false}
                />
              </TableToolbar>

              <DataTable<PactaBusinessExpenseView>
                tableId="pacta.business_costs"
                viewMode="full"
                ariaLabel="统一业务费用台账"
                rows={filteredExpenses}
                rowKey={(item) => item.id}
                stickyFirstColumn
                emptyTitle="暂无业务费用记录"
                emptyMessage="点击右上角「登记费用」或在「订单管理」多选订单登记运费、仓储、装卸、报关等业务费用。"
                emptyAction={
                  <Button
                    variant="primary"
                    icon={<Plus size={14} aria-hidden="true" />}
                    disabled={readOnlyPreview}
                    onClick={() =>
                      setExpenseModalSeed({
                        mode: 'create',
                        initialCostType: 'freight',
                      })
                    }
                  >
                    登记费用
                  </Button>
                }
                columns={[
                  {
                    key: 'codeAndLabel',
                    title: '费用编号 / 名称',
                    width: 'identity',
                    minWidth: 196,
                    required: true,
                    getValue: (item) => `${item.code ?? ''} ${item.label} ${item.referenceNo ?? ''}`.trim(),
                    render: (item) => (
                      <div className="pacta-cell-stack">
                        <span className="pacta-code-inline">
                          {item.code ? <span className="pacta-row-code">{item.code}</span> : null}
                          <span className="pacta-cell-primary">{item.label}</span>
                          {item.code ? (
                            <CopyButton iconOnly label={`复制费用编号 ${item.code}`} value={item.code} />
                          ) : null}
                        </span>
                        {item.referenceNo ? (
                          <span className="pacta-cell-secondary">单号 {item.referenceNo}</span>
                        ) : null}
                      </div>
                    ),
                  },
                  {
                    key: 'costType',
                    title: '费用类型',
                    width: 'content',
                    minWidth: 124,
                    getValue: (item) => BUSINESS_COST_TYPE_LABELS[item.costType] ?? item.costType,
                    render: (item) => (
                      <div className="pacta-cell-stack">
                        <span>{BUSINESS_COST_TYPE_LABELS[item.costType] ?? item.costType}</span>
                        <span className="pacta-cell-secondary">
                          {item.allocationScope === 'order_allocated'
                            ? `按单分摊 · ${item.orderAllocations.length} 笔`
                            : item.contracts.length > 0
                              ? '合同级'
                              : '历史仅挂归组'}
                        </span>
                      </div>
                    ),
                  },
                  {
                    key: 'target',
                    title: '归属合同 / 订单 / 归组',
                    width: 'wide-content',
                    minWidth: 210,
                    getValue: (item) => {
                      const contractsText = item.contracts.map((c) => c.contractNumber || c.title || '').join(' ')
                      const dealsText = resolveExpenseDealsForItem(item, contractById).map((d) => d.dealName).join(' ')
                      const batchText = item.orderAllocations.map((a) => a.batchCode || '').join(' ')
                      return `${contractsText} ${batchText} ${dealsText}`.trim()
                    },
                    render: (item) => {
                      const contractLabel = item.contracts.length
                        ? item.contracts.map((c) => c.contractNumber || c.title || '合同').join('、')
                        : ''
                      const batchLabel = item.orderAllocations
                        .map((a) => a.batchCode)
                        .filter((v): v is string => Boolean(v))
                      const totalTon = item.orderAllocations.reduce(
                        (sum, a) => sum + (a.weightTon ? Number(a.weightTon) : 0),
                        0,
                      )
                      const resolvedDeals = resolveExpenseDealsForItem(item, contractById)
                      const dealLabel = resolvedDeals.map((d) => d.dealName).join('、')
                      return (
                        <div className="pacta-cell-stack">
                          <span>{contractLabel || (dealLabel ? `仅挂归组：${dealLabel}` : '—')}</span>
                          {batchLabel.length > 0 ? (
                            <span className="pacta-cell-secondary">
                              {[...new Set(batchLabel)].slice(0, 3).join('、')}
                              {[...new Set(batchLabel)].length > 3 ? ` 等 ${[...new Set(batchLabel)].length} 单` : ''}
                              {totalTon > 0 ? ` · ${formatTonQty(totalTon)}` : ''}
                            </span>
                          ) : null}
                          {contractLabel && dealLabel ? (
                            <span className="pacta-cell-secondary">归组：{dealLabel}</span>
                          ) : contractLabel && !dealLabel ? (
                            <span className="pacta-cell-secondary">未归组</span>
                          ) : null}
                          {item.isScopeTruncated ? (
                            <MicroStatus tone="warning">跨集团拼单（仅显示授权内明细）</MicroStatus>
                          ) : null}
                        </div>
                      )
                    },
                  },
                  {
                    key: 'payeeAndBorne',
                    title: '收款服务商 / 承担方',
                    width: 'wide-content',
                    minWidth: 176,
                    render: (item) => (
                      <div className="pacta-cell-stack">
                        {item.payeePartyName ? (
                          <span>{item.payeePartyName}</span>
                        ) : item.borneBy === 'company' ? (
                          <MicroStatus tone="warning">待补收款服务商</MicroStatus>
                        ) : (
                          <span className="pacta-cell-secondary">—</span>
                        )}
                        <span className="pacta-cell-secondary">
                          {BORNE_BY_SHORT_LABELS[item.borneBy]}
                          {item.ownEntityName ? ` · ${item.ownEntityName}` : ''}
                        </span>
                      </div>
                    ),
                  },
                  {
                    key: 'effectiveAmount',
                    title: '有效金额',
                    width: 'amount',
                    minWidth: 140,
                    numeric: true,
                    render: (item) => {
                      const statusMeta = EXPENSE_STATUS_META[item.status]
                      const displayAmt =
                        item.effectiveAmount !== null
                          ? formatPactaMoney(item.effectiveAmount, item.currency)
                          : item.scopedAllocatedTotal !== null
                            ? `${formatPactaMoney(item.scopedAllocatedTotal, item.currency)}（授权内）`
                            : '—'
                      const claimDeducted =
                        item.claimDeductionAmount && Number(item.claimDeductionAmount) > 0
                          ? item.claimDeductionAmount
                          : null
                      return (
                        <div className="pacta-cell-stack">
                          <strong>{displayAmt}</strong>
                          <MicroStatus tone={statusMeta.tone}>{statusMeta.label}</MicroStatus>
                          {claimDeducted ? (
                            <span className="pacta-cell-secondary">
                              已货损扣减 {formatPactaMoney(claimDeducted, item.currency)}
                            </span>
                          ) : null}
                        </div>
                      )
                    },
                  },
                  {
                    key: 'dates',
                    title: '周期 / 预计付款日',
                    width: 'date',
                    minWidth: 152,
                    render: (item) => (
                      <div className="pacta-cell-stack">
                        <span>
                          {item.periodStart || item.periodEnd
                            ? `${item.periodStart || '—'} ~ ${item.periodEnd || '—'}`
                            : item.createdAt.slice(0, 10)}
                        </span>
                        <span className="pacta-cell-secondary">
                          {item.expectedPaymentDate ? `预计付 ${item.expectedPaymentDate}` : '未填付款日'}
                        </span>
                      </div>
                    ),
                  },
                  {
                    key: 'invoiceStatus',
                    title: '收票状态',
                    width: 'status',
                    minWidth: 108,
                    render: (item) => {
                      if (item.borneBy !== 'company') {
                        return <span className="pacta-cell-secondary">不适用</span>
                      }
                      const meta = ORDER_INVOICE_MICRO_STATUS_META[item.financeStatus.invoiceStatus]
                      return <MicroStatus tone={meta.tone}>{meta.label}</MicroStatus>
                    },
                  },
                  {
                    key: 'settlementStatus',
                    title: '付款状态',
                    width: 'status',
                    minWidth: 132,
                    render: (item) => {
                      if (item.borneBy !== 'company') {
                        return <span className="pacta-cell-secondary">不适用</span>
                      }
                      const meta = ORDER_SETTLEMENT_MICRO_STATUS_META[item.financeStatus.settlementStatus]
                      const reconLabel = RECONCILIATION_MICRO_STATUS_LABELS[item.financeStatus.reconciliationStatus]
                      return (
                        <div className="pacta-cell-stack">
                          <MicroStatus tone={meta.tone}>{meta.label}</MicroStatus>
                          <span className="pacta-cell-secondary">
                            {reconLabel}
                            {item.financeStatus.isLocked ? ' · 已锁账' : ''}
                          </span>
                        </div>
                      )
                    },
                  },
                  {
                    key: 'actions',
                    title: '操作',
                    width: 'actions',
                    minWidth: 210,
                    align: 'right',
                    resizable: false,
                    render: (item) => (
                      <TableActions>
                        <TextAction
                          icon={<GitBranch size={13} aria-hidden="true" />}
                          onClick={() =>
                            setLineageRequest({
                              rootKind: 'other_cost_item',
                              rootId: item.id,
                              title: item.code ? `${item.code} · ${item.label}` : item.label,
                            })
                          }
                        >
                          分摊链路
                        </TextAction>
                        <TextAction
                          icon={item.canEdit ? <Edit3 size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
                          onClick={() => setExpenseModalSeed({ mode: 'edit', expense: item })}
                        >
                          {item.canEdit ? '编辑' : '查看'}
                        </TextAction>
                        {item.status === 'estimated' && item.canEdit && !readOnlyPreview ? (
                          <TextAction
                            icon={<Coins size={13} aria-hidden="true" />}
                            onClick={() => setReconcileTarget(item)}
                          >
                            核平实际
                          </TextAction>
                        ) : null}
                        {item.borneBy === 'company' &&
                        item.canEdit &&
                        !readOnlyPreview &&
                        item.effectiveAmount !== null &&
                        Number(item.effectiveAmount) > 0 ? (
                          <TextAction
                            icon={<AlertTriangle size={13} aria-hidden="true" />}
                            onClick={() => openClaimDeductionModal(item)}
                          >
                            货损扣减
                          </TextAction>
                        ) : null}
                        {item.borneBy === 'company' && !item.isScopeTruncated && hasSubmitInvoicePerm && !readOnlyPreview ? (
                          <TextAction
                            icon={<Receipt size={13} aria-hidden="true" />}
                            onClick={() =>
                              setInvoiceModalRequest({
                                mode: 'create',
                                title: `提交费用发票 · ${item.code ?? item.label}`,
                                initialKind: 'freight_invoice',
                                initialLinks: [{ linkKind: 'other_cost_item', targetId: item.id }],
                                initialNote: `${item.code ? `${item.code} ` : ''}${item.label}`,
                              })
                            }
                          >
                            费用收票
                          </TextAction>
                        ) : null}
                        {item.canEdit && !readOnlyPreview ? (
                          <TextAction
                            danger
                            icon={<Trash2 size={13} aria-hidden="true" />}
                            onClick={() => void handleDeleteExpense(item)}
                          >
                            删除
                          </TextAction>
                        ) : null}
                      </TableActions>
                    ),
                  },
                ] satisfies DataTableColumn<PactaBusinessExpenseView>[]}
              />
            </Panel>
          ) : null}

          {!loading && activeTab === 'claims' ? (
            <>
              <Panel title={`待定损货损索赔待办（${unresolvedCandidateCount}）`}>
                <DataTable<PactaVarianceCandidateView>
                  tableId="pacta.variance_candidates"
                  viewMode="compact"
                  ariaLabel="待定损货损索赔待办"
                  rows={varianceCandidates}
                  rowKey={(c) => c.fulfillmentLineId}
                  stickyFirstColumn
                  emptyTitle="暂无待处理的实收差异"
                  emptyMessage="在「订单管理」回填实收出现短少或破损折损时，将自动汇总到此。"
                  columns={[
                    {
                      key: 'batch',
                      title: '履约批次 / 实收日',
                      width: 'identity',
                      minWidth: 164,
                      required: true,
                      getValue: (c) => `${c.batchCode} ${c.vehicleGroupCode ?? ''} ${c.actualReceivedDate ?? ''}`.trim(),
                      render: (c) => (
                        <div className="pacta-cell-stack">
                          <span className="pacta-cell-primary">{c.batchCode}</span>
                          <span className="pacta-cell-secondary">
                            {[c.vehicleGroupCode, c.actualReceivedDate].filter(Boolean).join(' · ') || '—'}
                          </span>
                        </div>
                      ),
                    },
                    {
                      key: 'product',
                      title: '产品与短少数量',
                      width: 'wide-content',
                      minWidth: 196,
                      render: (c) => (
                        <div className="pacta-cell-stack">
                          <span>{c.productName}</span>
                          <span className="pacta-cell-secondary">
                            提货 {c.pickupBoxQty} / 实收 {c.receivedBoxQty} / 短少 {c.varianceBoxQty} {c.packageUnit}
                          </span>
                          {c.varianceReason ? <span className="pacta-cell-secondary">{c.varianceReason}</span> : null}
                        </div>
                      ),
                    },
                    {
                      key: 'contracts',
                      title: '关联采销合同',
                      width: 'content',
                      minWidth: 156,
                      render: (c) => (
                        <div className="pacta-cell-stack">
                          {c.purchaseContractNumber ? <span>采：{c.purchaseContractNumber}</span> : null}
                          {c.saleContractNumber ? <span>销：{c.saleContractNumber}</span> : null}
                        </div>
                      ),
                    },
                    {
                      key: 'status',
                      title: '状态',
                      width: 'status',
                      minWidth: 96,
                      render: (c) => (
                        <MicroStatus tone={c.resolvedAmountItemId ? 'ok' : 'warning'}>
                          {c.resolvedAmountItemId ? '已登记差额' : '待定损'}
                        </MicroStatus>
                      ),
                    },
                    {
                      key: 'actions',
                      title: '操作',
                      width: 'actions',
                      minWidth: 210,
                      align: 'right',
                      resizable: false,
                      render: (c) => {
                        const editableFreight = c.linkedFreightExpenses?.find(
                          (f) => f.canEdit && Number(f.effectiveAmount) > 0,
                        )
                        const fullFreightExpense = editableFreight
                          ? expenses.find((e) => e.id === editableFreight.costItemId) ?? null
                          : null
                        return !c.resolvedAmountItemId ? (
                          <TableActions>
                            {fullFreightExpense && !readOnlyPreview ? (
                              <TextAction
                                icon={<Coins size={13} aria-hidden="true" />}
                                onClick={() =>
                                  openClaimDeductionModal(fullFreightExpense, {
                                    fulfillmentLineId: c.fulfillmentLineId,
                                    defaultReason: `批次 ${c.batchCode} 短少 ${c.varianceBoxQty} ${c.packageUnit} 运费扣减${c.varianceReason ? `（${c.varianceReason}）` : ''}`,
                                  })
                                }
                              >
                                运费扣减
                              </TextAction>
                            ) : null}
                            <TextAction
                              icon={<AlertTriangle size={13} aria-hidden="true" />}
                              onClick={() => openVarianceFromCandidate(c)}
                            >
                              登记赔付 / 扣款
                            </TextAction>
                          </TableActions>
                        ) : (
                          <MicroStatus tone="ok">已闭环</MicroStatus>
                        )
                      },
                    },
                  ] satisfies DataTableColumn<PactaVarianceCandidateView>[]}
                />
              </Panel>

              <Panel title={`合同金额调整台账（${amountItems.length}）`}>
                <DataTable<PactaContractAmountItemView>
                  tableId="pacta.variance_contract_amounts"
                  viewMode="compact"
                  ariaLabel="合同金额调整台账"
                  rows={amountItems}
                  rowKey={(item) => item.id}
                  stickyFirstColumn
                  emptyTitle="暂无已登记差额记录"
                  columns={[
                    {
                      key: 'contract',
                      title: '索赔对象 / 关联合同',
                      width: 'identity',
                      minWidth: 184,
                      required: true,
                      getValue: (item) =>
                        `${item.contractNumber ?? ''} ${item.partyName ?? ''} ${item.dealName ?? ''}`.trim(),
                      render: (item) => {
                        const isCarrier = item.claimTargetKind === 'carrier' || !item.contractId
                        return (
                          <div className="pacta-cell-stack">
                            <span className="pacta-cell-primary">
                              {isCarrier
                                ? `物流索赔 · ${item.partyName || '承运商'}`
                                : item.contractNumber || '—'}
                            </span>
                            {item.dealName || (isCarrier && item.ownEntityName) ? (
                              <span className="pacta-cell-secondary">
                                {[item.dealName, isCarrier ? item.ownEntityName : null].filter(Boolean).join(' · ')}
                              </span>
                            ) : null}
                          </div>
                        )
                      },
                    },
                    {
                      key: 'type',
                      title: '类型与财务影响',
                      width: 'content',
                      minWidth: 164,
                      render: (item) => (
                        <div className="pacta-cell-stack">
                          <span>{AMOUNT_TYPE_LABELS[item.amountType] ?? item.amountType}</span>
                          <span className="pacta-cell-secondary">
                            {AMOUNT_EFFECT_LABELS[item.financialEffect] ?? item.financialEffect}
                          </span>
                        </div>
                      ),
                    },
                    {
                      key: 'amount',
                      title: '金额',
                      width: 'amount',
                      minWidth: 120,
                      numeric: true,
                      render: (item) => <strong>{formatPactaMoney(item.amount, item.currency)}</strong>,
                    },
                    {
                      key: 'dates',
                      title: '发生日 / 预计收付日',
                      width: 'date',
                      minWidth: 156,
                      render: (item) => (
                        <div className="pacta-cell-stack">
                          <span>{item.occurredOn}</span>
                          <span className="pacta-cell-secondary">预计收付 {item.expectedPaymentDate || '未填'}</span>
                        </div>
                      ),
                    },
                    {
                      key: 'reason',
                      title: '原因说明',
                      width: 'wide-content',
                      minWidth: 188,
                      render: (item) => item.reason,
                    },
                    {
                      key: 'status',
                      title: '状态',
                      width: 'actions',
                      minWidth: 148,
                      align: 'right',
                      allowOverflow: true,
                      resizable: false,
                      render: (item) => (
                        <SelectField
                          label="状态"
                          value={item.status}
                          onChange={(nextStatus) =>
                            void api
                              .updateVarianceStatus(item.id, { status: nextStatus })
                              .then(() => {
                                toast('状态已更新')
                                return loadData()
                              })
                              .catch((cause) => toast(cause instanceof ApiError ? cause.message : '更新状态失败', 'error'))
                          }
                          options={Object.entries(AMOUNT_STATUS_LABELS).map(([value, label]) => ({ value, label }))}
                          showEmptyOption={false}
                        />
                      ),
                    },
                  ] satisfies DataTableColumn<PactaContractAmountItemView>[]}
                />
              </Panel>
            </>
          ) : null}
        </Stack>
      </WorkspaceTabsPage>

      <BusinessExpenseModal
        open={Boolean(expenseModalSeed)}
        seed={expenseModalSeed}
        catalog={catalog}
        contracts={contracts}
        batches={batches}
        deals={deals}
        carriers={carriers}
        onClose={() => setExpenseModalSeed(null)}
        onSaved={async () => {
          await loadData()
          onDataChanged()
        }}
      />

      <ReconcileBusinessExpenseModal
        target={reconcileTarget}
        catalog={catalog}
        batches={batches}
        contracts={contracts}
        carriers={carriers}
        onClose={() => setReconcileTarget(null)}
        onReconciled={async () => {
          await loadData()
          onDataChanged()
        }}
      />

      <InvoiceSubmissionModal
        request={invoiceModalRequest}
        actor={actor}
        contracts={contracts}
        batches={batches}
        expenses={expenses}
        onClose={() => setInvoiceModalRequest(null)}
        onSubmitted={async () => {
          await loadData()
          onInvoiceSubmitted?.()
          onDataChanged()
        }}
      />

      {/* Channel A: Freight / Business Expense Damage Claim Deduction Modal */}
      <Modal
        open={Boolean(claimDeductionTarget)}
        mobilePresentation="sheet"
        title={
          claimDeductionTarget
            ? `物流费用货损索赔扣减 · ${claimDeductionTarget.expense.code ?? claimDeductionTarget.expense.label}`
            : '物流费用货损索赔扣减'
        }
        onClose={() => setClaimDeductionTarget(null)}
      >
        {claimDeductionTarget ? (
          <Stack>
            <div className="pacta-receipt-banner pacta-receipt-banner--warning" role="note">
              <span>
                直接从本笔应付物流费中抵扣货损赔款（当前剩余净应付{' '}
                <strong>
                  {formatPactaMoney(
                    claimDeductionTarget.expense.effectiveAmount,
                    claimDeductionTarget.expense.currency,
                  )}
                </strong>
                ），应付物流减少并同步冲回当单经营毛利。若索赔额超过当单运费，余款可在「货损与扣款」登记独立应收物流赔款。
              </span>
            </div>
            <FormGrid>
              <Field
                label={`货损扣减金额（${claimDeductionTarget.expense.currency}）`}
                required
                inputMode="decimal"
                value={deductionAmount}
                onChange={setDeductionAmount}
                placeholder={`最多 ${claimDeductionTarget.expense.effectiveAmount ?? '0.00'}`}
              />
              <Field
                label="扣减发生日期"
                required
                type="date"
                value={deductionDate}
                onChange={setDeductionDate}
              />
            </FormGrid>
            <Field
              label="扣减原因说明"
              required
              value={deductionReason}
              onChange={setDeductionReason}
              placeholder="说明短少/破损箱数与物流扣减依据"
            />
            <TextAreaField
              label="补充备注（选填）"
              value={deductionNotes}
              onChange={setDeductionNotes}
              rows={2}
            />
            <ModalActions>
              <Button onClick={() => setClaimDeductionTarget(null)}>取消</Button>
              <Button variant="primary" loading={savingDeduction} onClick={() => void handleSaveClaimDeduction()}>
                确认扣减物流费
              </Button>
            </ModalActions>
          </Stack>
        ) : null}
      </Modal>

      {/* Channel B: Variance / Carrier Claim / Contract Amount Modal */}
      <Modal
        open={varianceModalOpen}
        mobilePresentation="sheet"
        title="登记货损 / 差额与赔付"
        onClose={() => setVarianceModalOpen(false)}
      >
        <Stack>
          <SegmentedControl
            ariaLabel="索赔或调整对象"
            value={varianceClaimTargetKind}
            onChange={(next) => {
              const kind = next as 'carrier' | 'contract'
              setVarianceClaimTargetKind(kind)
              if (kind === 'carrier') {
                setVarianceEffect('increase_receivable')
              } else {
                const resolvedContract = varianceContracts.find((c) => c.id === varianceContractId)
                setVarianceEffect(resolvedContract?.direction === 'purchase' ? 'decrease_payable' : 'decrease_receivable')
              }
            }}
            options={[
              { value: 'carrier', label: '向物流承运商索赔' },
              { value: 'contract', label: '关联采销合同调整' },
            ]}
          />

          {varianceClaimTargetKind === 'carrier' ? (
            <div className="pacta-receipt-banner" role="note">
              <span>
                无需绑定货品采销合同，直接生成应收物流承运商赔款并同步进入 Richer 应收对账、收款提醒与经营毛利冲回。
              </span>
            </div>
          ) : null}

          {varianceContextBanner ? (
            <div className="pacta-claim-context-strip">
              <span>
                关联订单：<strong>{varianceContextBanner.batchCode}</strong>
                {varianceContextBanner.productName ? ` · ${varianceContextBanner.productName}` : ''}
                {varianceContextBanner.suggestedCarrierName
                  ? ` · 承运商：${varianceContextBanner.suggestedCarrierName}`
                  : ''}
              </span>
              {(varianceContextBanner.purchaseContractId || varianceContextBanner.saleContractId) ? (
                <span className="pacta-claim-context-strip__actions">
                  {varianceContextBanner.purchaseContractId &&
                  varianceContracts.some((c) => c.id === varianceContextBanner.purchaseContractId) ? (
                    <TextAction
                      onClick={() => {
                        setVarianceClaimTargetKind('contract')
                        setVarianceContractId(varianceContextBanner.purchaseContractId!)
                        setVarianceEffect('decrease_payable')
                      }}
                    >
                      切换为采购合同
                    </TextAction>
                  ) : null}
                  {varianceContextBanner.saleContractId &&
                  varianceContracts.some((c) => c.id === varianceContextBanner.saleContractId) ? (
                    <TextAction
                      onClick={() => {
                        setVarianceClaimTargetKind('contract')
                        setVarianceContractId(varianceContextBanner.saleContractId!)
                        setVarianceEffect('decrease_receivable')
                      }}
                    >
                      切换为销售合同
                    </TextAction>
                  ) : null}
                </span>
              ) : null}
            </div>
          ) : null}

          <FormGrid>
            {varianceClaimTargetKind === 'carrier' ? (
              <>
                <SelectField
                  label="物流承运商 / 索赔对象"
                  required
                  value={variancePartyId}
                  onChange={setVariancePartyId}
                  options={allCarrierOptions.map((c) => ({ value: c.id, label: c.name }))}
                  emptyLabel="请选择物流承运商"
                />
                <SelectField
                  label="我方收款主体"
                  required
                  value={varianceOwnEntityId}
                  onChange={setVarianceOwnEntityId}
                  options={allOwnEntityOptions.map((oe) => ({ value: oe.id, label: oe.name }))}
                  emptyLabel="请选择我方主体"
                />
              </>
            ) : (
              <SelectField
                label="关联合同"
                required
                value={varianceContractId}
                onChange={setVarianceContractId}
                options={varianceContracts.map((c) => ({ value: c.id, label: `${c.contractNumber} · ${c.title}` }))}
                emptyLabel="请选择合同"
              />
            )}
            <SelectField
              label="差额类型"
              value={varianceAmountType}
              onChange={setVarianceAmountType}
              options={Object.entries(AMOUNT_TYPE_LABELS).map(([value, label]) => ({ value, label }))}
              showEmptyOption={false}
            />
            <SelectField
              label="财务影响方向"
              value={varianceEffect}
              onChange={setVarianceEffect}
              options={
                varianceClaimTargetKind === 'carrier'
                  ? [{ value: 'increase_receivable', label: AMOUNT_EFFECT_LABELS.increase_receivable! }]
                  : Object.entries(AMOUNT_EFFECT_LABELS).map(([value, label]) => ({ value, label }))
              }
              showEmptyOption={false}
            />
            <Field label="金额" required inputMode="decimal" value={varianceAmount} onChange={setVarianceAmount} placeholder="0.00" />
            <SelectField
              label="币种"
              value={varianceCurrency}
              onChange={setVarianceCurrency}
              options={CURRENCY_OPTIONS}
              showEmptyOption={false}
            />
            <Field label="发生日期" required type="date" value={varianceOccurredOn} onChange={setVarianceOccurredOn} />
            <Field label="预计收付日" type="date" value={variancePayDate} onChange={setVariancePayDate} />
            <SelectField
              label="状态"
              value={varianceStatus}
              onChange={setVarianceStatus}
              options={Object.entries(AMOUNT_STATUS_LABELS).map(([value, label]) => ({ value, label }))}
              showEmptyOption={false}
            />
          </FormGrid>
          <Field label="原因说明" required value={varianceReason} onChange={setVarianceReason} placeholder="说明短少箱数、扣款原因或赔付责任方" />
          <TextAreaField label="补充备注" value={varianceNotes} onChange={setVarianceNotes} rows={2} />
          <ModalActions>
            <Button onClick={() => setVarianceModalOpen(false)}>取消</Button>
            <Button variant="primary" loading={savingVariance} onClick={() => void handleSaveVariance()}>
              {varianceClaimTargetKind === 'carrier' ? '保存应收物流赔款' : '保存差额记录'}
            </Button>
          </ModalActions>
        </Stack>
      </Modal>

      <FulfillmentLineageModal
        request={lineageRequest}
        onClose={() => setLineageRequest(null)}
      />

      {confirmDialog}
    </>
  )
}
