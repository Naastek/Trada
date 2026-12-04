import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Coins, Plus, Receipt, RefreshCw, Truck } from 'lucide-react'
import { CheckboxField } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions, Stack, TableActions } from '@trada/ui/layout'
import { PendingCountBadge } from '@trada/ui/pendingCount'
import { EmptyState, ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions, Panel } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, type DataTableColumn } from '@trada/ui/table'
import { WorkspaceTabsPage, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import { api, ApiError, toast } from '../api'
import { pactaFreightCache, pactaOtherCostsCache, pactaVariancesCache } from '../dataCache'
import { todayDateString } from '../draftBuilder'
import {
  computeSplitFreightPreview,
  formatPactaMoney,
  formatTonQty,
} from '../utils/format'
import type {
  PactaContractAmountItemView,
  PactaOtherCostItemView,
  PactaVarianceCandidateView,
  PactaVehicleFreightItem,
} from '../types'

export type CostsTab = 'expenses' | 'claims'
export type CostsExpenseKind = 'freight' | 'other'

export interface CostsExpenseDeepLink {
  kind: CostsExpenseKind
  openModal?: boolean
  vehicleGroupId?: string | null
  dealId?: string | null
  contractId?: string | null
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

const CURRENCY_OPTIONS = [
  { value: 'CNY', label: 'CNY' },
  { value: 'USD', label: 'USD' },
  { value: 'HKD', label: 'HKD' },
  { value: 'EUR', label: 'EUR' },
]

const OTHER_COST_TYPE_OPTIONS = [
  { value: 'warehousing', label: '仓储费' },
  { value: 'handling', label: '装卸费' },
  { value: 'customs', label: '报关清关费' },
  { value: 'inspection', label: '检验检疫费' },
  { value: 'insurance', label: '保险费' },
  { value: 'commission', label: '佣金' },
  { value: 'sample', label: '样品费' },
  { value: 'other', label: '其他杂费' },
  { value: 'freight', label: '运费' },
]

const OTHER_COST_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  OTHER_COST_TYPE_OPTIONS.map((item) => [item.value, item.label]),
)

const AMOUNT_TYPE_LABELS: Record<string, string> = {
  compensation: '货损 / 责任方赔付',
  liquidated_damages: '违约金 / 扣款',
  price_adjustment: '价差调整',
  rebate_refund: '折让 / 退款',
  termination_compensation: '终止补偿',
  rescission_compensation: '解约补偿',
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

export function CostsVariancesPage({
  activeTab,
  onTabChange,
  expenseDeepLink = null,
  varianceClaimDeepLink = null,
  onClearExpenseDeepLink,
  onClearVarianceDeepLink,
  onDataChanged,
}: {
  activeTab: CostsTab
  onTabChange: (tab: CostsTab) => void
  expenseDeepLink?: CostsExpenseDeepLink | null
  varianceClaimDeepLink?: VarianceClaimDeepLink | null
  onClearExpenseDeepLink?: () => void
  onClearVarianceDeepLink?: () => void
  onDataChanged: () => void
}) {
  const initialFreight = pactaFreightCache.read()
  const initialOtherCosts = pactaOtherCostsCache.read()
  const initialVariances = pactaVariancesCache.read()
  const hasInitialCache = Boolean(initialFreight && initialOtherCosts && initialVariances)
  const [loading, setLoading] = useState(() => !hasInitialCache)
  const [error, setError] = useState('')

  // Expenses subview & filters
  const [expenseSubView, setExpenseSubView] = useState<CostsExpenseKind>(() =>
    expenseDeepLink?.kind === 'other' ? 'other' : 'freight',
  )
  const [expenseSearch, setExpenseSearch] = useState('')
  const [freightStatusFilter, setFreightStatusFilter] = useState<'all' | 'pending' | 'saved'>('all')
  const [otherStatusFilter, setOtherStatusFilter] = useState<'all' | 'estimated' | 'actual' | 'reconciled'>('all')

  // Freight data & modal fields
  const [vehicleGroups, setVehicleGroups] = useState<PactaVehicleFreightItem[]>(
    () => initialFreight?.vehicleGroups ?? [],
  )
  const [carriers, setCarriers] = useState<Array<{ id: string; name: string }>>(
    () => initialFreight?.carriers ?? [],
  )
  const [selectedVehicleGroupId, setSelectedVehicleGroupId] = useState('')
  const [carrierPartyId, setCarrierPartyId] = useState('')
  const [freightRef, setFreightRef] = useState('')
  const [grossVehicleAmount, setGrossVehicleAmount] = useState('')
  const [freightCurrency, setFreightCurrency] = useState('CNY')
  const [borneBy, setBorneBy] = useState<'company' | 'supplier' | 'customer'>('company')
  const [allocationBasis, setAllocationBasis] = useState<'received_tonnage' | 'dispatched_tonnage'>('received_tonnage')
  const [expectedPaymentDate, setExpectedPaymentDate] = useState('')
  const [includeExternal, setIncludeExternal] = useState(false)
  const [externalTonnage, setExternalTonnage] = useState('')
  const [externalNote, setExternalNote] = useState('')
  const [savingFreight, setSavingFreight] = useState(false)

  // Other costs data & modal fields
  const [otherCosts, setOtherCosts] = useState<PactaOtherCostItemView[]>(() => initialOtherCosts?.items ?? [])
  const [costDeals, setCostDeals] = useState<Array<{ id: string; code: string; name: string }>>(
    () => initialOtherCosts?.deals ?? [],
  )
  const [costContracts, setCostContracts] = useState<
    Array<{ id: string; contractNumber: string; title: string; dealId: string | null }>
  >(() => initialOtherCosts?.contracts ?? [])
  const [costDealId, setCostDealId] = useState('')
  const [costContractId, setCostContractId] = useState('')
  const [costType, setCostType] = useState('warehousing')
  const [costLabel, setCostLabel] = useState('')
  const [costCurrency, setCostCurrency] = useState('CNY')
  const [costEntryType, setCostEntryType] = useState<'estimate' | 'actual'>('estimate')
  const [costAmount, setCostAmount] = useState('')
  const [costOccurredOn, setCostOccurredOn] = useState(todayDateString())
  const [costPeriodStart, setCostPeriodStart] = useState('')
  const [costPeriodEnd, setCostPeriodEnd] = useState('')
  const [costExpectedPayDate, setCostExpectedPayDate] = useState('')
  const [costNotes, setCostNotes] = useState('')
  const [savingCost, setSavingCost] = useState(false)

  // Unified expense modal state
  const [expenseModalOpen, setExpenseModalOpen] = useState(false)
  const [expenseEntryMode, setExpenseEntryMode] = useState<CostsExpenseKind>('freight')

  // Reconcile modal state
  const [reconcileTarget, setReconcileTarget] = useState<PactaOtherCostItemView | null>(null)
  const [reconcileAmount, setReconcileAmount] = useState('')
  const [reconcileDate, setReconcileDate] = useState(todayDateString())
  const [reconcilePayDate, setReconcilePayDate] = useState('')
  const [reconcileNotes, setReconcileNotes] = useState('')
  const [savingReconcile, setSavingReconcile] = useState(false)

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
  const [varianceModalOpen, setVarianceModalOpen] = useState(false)
  const [varianceContextBanner, setVarianceContextBanner] = useState<{
    batchCode: string
    productName: string
    purchaseContractId?: string | null
    saleContractId?: string | null
  } | null>(null)
  const [varianceExecutionId, setVarianceExecutionId] = useState<string | null>(null)
  const [varianceContractId, setVarianceContractId] = useState('')
  const [varianceAmountType, setVarianceAmountType] = useState('compensation')
  const [varianceEffect, setVarianceEffect] = useState('decrease_payable')
  const [varianceAmount, setVarianceAmount] = useState('')
  const [varianceCurrency, setVarianceCurrency] = useState('CNY')
  const [varianceOccurredOn, setVarianceOccurredOn] = useState(todayDateString())
  const [variancePayDate, setVariancePayDate] = useState('')
  const [varianceStatus, setVarianceStatus] = useState('expected')
  const [varianceReason, setVarianceReason] = useState('')
  const [varianceNotes, setVarianceNotes] = useState('')
  const [savingVariance, setSavingVariance] = useState(false)

  const handledExpenseNonceRef = useRef<number | null>(null)
  const handledVarianceNonceRef = useRef<number | null>(null)

  const loadData = useCallback(async (options?: { background?: boolean }) => {
    const hasAllCache = Boolean(
      pactaFreightCache.read() && pactaOtherCostsCache.read() && pactaVariancesCache.read(),
    )
    const background = Boolean(options?.background && hasAllCache)
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      const [freightRes, otherRes, varianceRes] = await Promise.all([
        api.listVehicleFreight(),
        api.listOtherCosts(),
        api.listVariances(),
      ])
      const normalizedFreight = {
        vehicleGroups: freightRes?.vehicleGroups ?? [],
        carriers: freightRes?.carriers ?? [],
      }
      const normalizedOther = {
        items: otherRes?.items ?? [],
        deals: otherRes?.deals ?? [],
        contracts: otherRes?.contracts ?? [],
      }
      const normalizedVariances = {
        candidates: varianceRes?.candidates ?? [],
        amountItems: varianceRes?.amountItems ?? [],
        contracts: varianceRes?.contracts ?? [],
      }
      pactaFreightCache.write(normalizedFreight)
      pactaOtherCostsCache.write(normalizedOther)
      pactaVariancesCache.write(normalizedVariances)

      setVehicleGroups(normalizedFreight.vehicleGroups)
      setCarriers(normalizedFreight.carriers)
      setOtherCosts(normalizedOther.items)
      setCostDeals(normalizedOther.deals)
      setCostContracts(normalizedOther.contracts)
      setVarianceCandidates(normalizedVariances.candidates)
      setAmountItems(normalizedVariances.amountItems)
      setVarianceContracts(normalizedVariances.contracts)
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

  const populateFreightFields = useCallback(
    (vg: PactaVehicleFreightItem | null, carrierList: Array<{ id: string; name: string }>) => {
      if (!vg) {
        setSelectedVehicleGroupId('')
        setCarrierPartyId(carrierList[0]?.id ?? '')
        setFreightRef('')
        setGrossVehicleAmount('')
        setFreightCurrency('CNY')
        setBorneBy('company')
        setAllocationBasis('received_tonnage')
        setExpectedPaymentDate('')
        setIncludeExternal(false)
        setExternalTonnage('')
        setExternalNote('')
        return
      }
      const existing = vg.existingFreightOrder
      setSelectedVehicleGroupId(vg.vehicleGroupId)
      setCarrierPartyId(existing?.carrierPartyId ?? carrierList[0]?.id ?? '')
      setFreightRef(existing?.reference ?? `FRT-${vg.vehicleGroupCode}`)
      setGrossVehicleAmount(
        existing?.grossVehicleAmount != null
          ? String(existing.grossVehicleAmount)
          : existing?.amount != null
            ? String(existing.amount)
            : '',
      )
      setFreightCurrency(existing?.currency ?? 'CNY')
      setBorneBy(existing?.borneBy ?? 'company')
      setAllocationBasis(
        existing?.allocationBasis === 'dispatched_tonnage'
          ? 'dispatched_tonnage'
          : vg.hasAllReceivedTonnage
            ? 'received_tonnage'
            : 'dispatched_tonnage',
      )
      setExpectedPaymentDate(existing?.expectedPaymentDate ?? '')
      const ext = existing?.externalSharedTonnage ?? (Number(vg.externalSharedTonnage) > 0 ? vg.externalSharedTonnage : '')
      setIncludeExternal(Number(ext || 0) > 0)
      setExternalTonnage(ext || '')
      setExternalNote(existing?.externalTonnageNote ?? vg.externalTonnageNote ?? '')
    },
    [],
  )

  const resetOtherCostFields = useCallback(
    (overrides?: { dealId?: string; contractId?: string }) => {
      setCostDealId(overrides?.dealId ?? (overrides?.contractId ? '' : (costDeals[0]?.id ?? '')))
      setCostContractId(overrides?.contractId ?? '')
      setCostType('warehousing')
      setCostLabel('')
      setCostCurrency('CNY')
      setCostEntryType('estimate')
      setCostAmount('')
      setCostOccurredOn(todayDateString())
      setCostPeriodStart('')
      setCostPeriodEnd('')
      setCostExpectedPayDate('')
      setCostNotes('')
    },
    [costDeals],
  )

  const openUnifiedExpenseModal = useCallback(
    (mode: CostsExpenseKind, options?: { vehicleGroup?: PactaVehicleFreightItem; dealId?: string; contractId?: string }) => {
      setExpenseEntryMode(mode)
      if (mode === 'freight') {
        const targetVg = options?.vehicleGroup ?? vehicleGroups[0] ?? null
        populateFreightFields(targetVg, carriers)
        if (!options?.dealId && !options?.contractId) {
          resetOtherCostFields()
        }
      } else {
        const targetVg = vehicleGroups[0] ?? null
        populateFreightFields(targetVg, carriers)
        resetOtherCostFields({ dealId: options?.dealId, contractId: options?.contractId })
      }
      setExpenseModalOpen(true)
    },
    [carriers, populateFreightFields, resetOtherCostFields, vehicleGroups],
  )

  const handleSelectVehicleGroupInModal = (vgId: string) => {
    const match = vehicleGroups.find((vg) => vg.vehicleGroupId === vgId) ?? null
    populateFreightFields(match, carriers)
  }

  // Handle deep links into 业务费用 (from legacy ?view=freight / ?view=other-costs / ContractsOrdersPage)
  useEffect(() => {
    if (loading || !expenseDeepLink) return
    if (handledExpenseNonceRef.current === expenseDeepLink.nonce) return
    handledExpenseNonceRef.current = expenseDeepLink.nonce

    setExpenseSubView(expenseDeepLink.kind)
    if (expenseDeepLink.kind === 'freight') {
      if (expenseDeepLink.vehicleGroupId && vehicleGroups.length > 0) {
        const match = vehicleGroups.find(
          (vg) =>
            vg.vehicleGroupId === expenseDeepLink.vehicleGroupId ||
            vg.vehicleGroupCode === expenseDeepLink.vehicleGroupId,
        )
        if (match) {
          openUnifiedExpenseModal('freight', { vehicleGroup: match })
        }
      } else if (expenseDeepLink.openModal) {
        openUnifiedExpenseModal('freight')
      }
    } else if (expenseDeepLink.openModal || expenseDeepLink.dealId || expenseDeepLink.contractId) {
      openUnifiedExpenseModal('other', {
        dealId: expenseDeepLink.dealId ?? '',
        contractId: expenseDeepLink.contractId ?? '',
      })
    }
    onClearExpenseDeepLink?.()
  }, [loading, expenseDeepLink, vehicleGroups, openUnifiedExpenseModal, onClearExpenseDeepLink])

  const openVarianceFromCandidate = useCallback(
    (c: PactaVarianceCandidateView) => {
      setVarianceContextBanner({
        batchCode: c.batchCode,
        productName: c.productName,
        purchaseContractId: c.purchaseContractId,
        saleContractId: c.saleContractId,
      })
      setVarianceExecutionId(c.executionId)
      setVarianceContractId(c.purchaseContractId ?? c.saleContractId ?? varianceContracts[0]?.id ?? '')
      setVarianceAmountType('compensation')
      setVarianceEffect(c.purchaseContractId ? 'decrease_payable' : 'decrease_receivable')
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
    [varianceContracts],
  )

  const openBlankVarianceModal = useCallback(() => {
    setVarianceContextBanner(null)
    setVarianceExecutionId(null)
    setVarianceContractId(varianceContracts[0]?.id ?? '')
    setVarianceAmountType('compensation')
    setVarianceEffect('decrease_payable')
    setVarianceAmount('')
    setVarianceCurrency('CNY')
    setVarianceOccurredOn(todayDateString())
    setVariancePayDate('')
    setVarianceStatus('expected')
    setVarianceReason('')
    setVarianceNotes('')
    setVarianceModalOpen(true)
  }, [varianceContracts])

  // Handle deep links into 货损与扣款 (from OrdersPage shortcut or legacy ?view=variances)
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
      Boolean(!resolvedContract && varianceClaimDeepLink.purchaseContractId && preferredContractId === varianceClaimDeepLink.purchaseContractId)

    setVarianceContextBanner(
      varianceClaimDeepLink.batchCode
        ? {
            batchCode: varianceClaimDeepLink.batchCode,
            productName: varianceClaimDeepLink.productName ?? '',
            purchaseContractId: varianceClaimDeepLink.purchaseContractId ?? matchedCandidate?.purchaseContractId ?? null,
            saleContractId: varianceClaimDeepLink.saleContractId ?? matchedCandidate?.saleContractId ?? null,
          }
        : null,
    )
    setVarianceExecutionId(matchedCandidate?.executionId ?? null)
    setVarianceContractId(preferredContractId)
    setVarianceAmountType('compensation')
    setVarianceEffect(isPurchase ? 'decrease_payable' : 'decrease_receivable')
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
  }, [loading, varianceClaimDeepLink, varianceCandidates, varianceContracts, onClearVarianceDeepLink])

  const selectedFreightTarget = useMemo(
    () => vehicleGroups.find((vg) => vg.vehicleGroupId === selectedVehicleGroupId) ?? null,
    [selectedVehicleGroupId, vehicleGroups],
  )

  const freightPreview = useMemo(() => {
    if (!selectedFreightTarget) return null
    const bizTonnage =
      allocationBasis === 'received_tonnage' && Number(selectedFreightTarget.businessReceivedTonnage) > 0
        ? selectedFreightTarget.businessReceivedTonnage
        : selectedFreightTarget.businessDispatchedTonnage
    return computeSplitFreightPreview(grossVehicleAmount, bizTonnage, externalTonnage, includeExternal)
  }, [allocationBasis, externalTonnage, selectedFreightTarget, grossVehicleAmount, includeExternal])

  const handleSaveFreight = async () => {
    if (!selectedFreightTarget) {
      toast('请选择要登记运费的车次', 'error')
      return
    }
    if (!carrierPartyId) {
      toast('请选择承运商', 'error')
      return
    }
    setSavingFreight(true)
    try {
      await api.saveVehicleFreight(selectedFreightTarget.vehicleGroupId, {
        carrierPartyId,
        reference: freightRef.trim(),
        grossVehicleAmount: grossVehicleAmount.trim(),
        currency: freightCurrency,
        borneBy,
        allocationBasis,
        expectedPaymentDate: expectedPaymentDate.trim() || null,
        includeExternalSharedTonnage: includeExternal,
        externalSharedTonnageOverride: includeExternal && externalTonnage.trim() ? externalTonnage.trim() : null,
        externalTonnageNote: includeExternal && externalNote.trim() ? externalNote.trim() : null,
      })
      toast(`车次 ${selectedFreightTarget.vehicleGroupCode} 整车运费已保存并同步至核算`)
      setExpenseModalOpen(false)
      await loadData()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存整车运费失败', 'error')
    } finally {
      setSavingFreight(false)
    }
  }

  const handleSaveOtherCost = async () => {
    if (!costDealId && !costContractId) {
      toast('请至少选择一个合同归组或合同', 'error')
      return
    }
    if (!costLabel.trim() || !costAmount.trim()) {
      toast('请填写费用说明与金额', 'error')
      return
    }
    setSavingCost(true)
    try {
      await api.createOtherCost({
        dealId: costDealId || null,
        contractId: costContractId || null,
        costType,
        label: costLabel.trim(),
        currency: costCurrency,
        entryType: costEntryType,
        amount: costAmount.trim(),
        occurredOn: costOccurredOn,
        periodStart: costPeriodStart || null,
        periodEnd: costPeriodEnd || null,
        expectedPaymentDate: costExpectedPayDate || null,
        notes: costNotes.trim(),
      })
      toast('业务杂费已登记并实时同步至 Richer')
      setExpenseModalOpen(false)
      setExpenseSubView('other')
      setCostLabel('')
      setCostAmount('')
      setCostNotes('')
      await loadData()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存业务杂费失败', 'error')
    } finally {
      setSavingCost(false)
    }
  }

  const handleReconcileCost = async () => {
    if (!reconcileTarget || !reconcileAmount.trim()) {
      toast('请填写实际账单金额', 'error')
      return
    }
    setSavingReconcile(true)
    try {
      await api.reconcileOtherCost(reconcileTarget.id, {
        actualAmount: reconcileAmount.trim(),
        occurredOn: reconcileDate,
        expectedPaymentDate: reconcilePayDate || null,
        notes: reconcileNotes.trim(),
      })
      toast('已登记实际账单并冲抵原预估')
      setReconcileTarget(null)
      await loadData()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '冲抵核销失败', 'error')
    } finally {
      setSavingReconcile(false)
    }
  }

  const handleSaveVariance = async () => {
    if (!varianceContractId || !varianceAmount.trim() || !varianceReason.trim()) {
      toast('请填写关联合同、金额与原因说明', 'error')
      return
    }
    setSavingVariance(true)
    try {
      await api.createVariance({
        contractId: varianceContractId,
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
      toast('货损/差额记录已保存并同步至 Richer')
      setVarianceModalOpen(false)
      setVarianceExecutionId(null)
      setVarianceContextBanner(null)
      await loadData()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存货损差额失败', 'error')
    } finally {
      setSavingVariance(false)
    }
  }

  const filteredVehicleGroups = useMemo(() => {
    const q = expenseSearch.trim().toLowerCase()
    return vehicleGroups.filter((vg) => {
      if (freightStatusFilter === 'pending' && vg.existingFreightOrder) return false
      if (freightStatusFilter === 'saved' && !vg.existingFreightOrder) return false
      if (!q) return true
      const haystack = [
        vg.vehicleGroupCode,
        vg.vehicleNumber ?? '',
        vg.driverName ?? '',
        vg.batchCodes.join(' '),
        vg.existingFreightOrder?.carrierName ?? '',
        vg.existingFreightOrder?.reference ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [vehicleGroups, freightStatusFilter, expenseSearch])

  const filteredOtherCosts = useMemo(() => {
    const q = expenseSearch.trim().toLowerCase()
    return otherCosts.filter((item) => {
      if (otherStatusFilter !== 'all' && item.status !== otherStatusFilter) return false
      if (!q) return true
      const haystack = [
        item.label,
        OTHER_COST_TYPE_LABELS[item.costType] ?? item.costType,
        item.dealName ?? '',
        item.contractNumber ?? '',
        item.notes,
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [otherCosts, otherStatusFilter, expenseSearch])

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
    (expenseSubView === 'freight' ? freightStatusFilter !== 'all' : otherStatusFilter !== 'all')

  const resetExpenseFilters = () => {
    setExpenseSearch('')
    setFreightStatusFilter('all')
    setOtherStatusFilter('all')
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
                onClick={() => openUnifiedExpenseModal(expenseSubView)}
              >
                登记费用
              </Button>
            ) : (
              <Button
                variant="primary"
                icon={<Plus size={14} aria-hidden="true" />}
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
            <Panel
              title="业务费用台账"
              actions={
                <SegmentedControl
                  ariaLabel="业务费用列表切换"
                  value={expenseSubView}
                  onChange={(v) => setExpenseSubView(v as CostsExpenseKind)}
                  options={[
                    { value: 'freight', label: `整车运费（${vehicleGroups.length}）` },
                    { value: 'other', label: `业务杂费（${otherCosts.length}）` },
                  ]}
                />
              }
            >
              <TableToolbar
                label="筛选业务费用"
                summary={
                  expenseSubView === 'freight'
                    ? `共 ${filteredVehicleGroups.length} 个车次`
                    : `共 ${filteredOtherCosts.length} 条杂费`
                }
                onReset={hasExpenseFilterActive ? resetExpenseFilters : undefined}
              >
                <SearchField
                  ariaLabel="搜索费用记录"
                  placeholder={
                    expenseSubView === 'freight'
                      ? '搜索车次号、车牌、司机、批次或承运商'
                      : '搜索费用名称、类型、合同号或归组'
                  }
                  value={expenseSearch}
                  onValueChange={setExpenseSearch}
                />
                {expenseSubView === 'freight' ? (
                  <ChoiceSelectControl
                    label="登记状态"
                    options={[
                      { value: 'all', label: '全部车次' },
                      { value: 'pending', label: '待登记' },
                      { value: 'saved', label: '已登记' },
                    ]}
                    selectedValues={[freightStatusFilter]}
                    onSelectedValuesChange={(values) =>
                      setFreightStatusFilter((values[0] as 'all' | 'pending' | 'saved') ?? 'all')
                    }
                    sortOptions={false}
                  />
                ) : (
                  <ChoiceSelectControl
                    label="核平状态"
                    options={[
                      { value: 'all', label: '全部状态' },
                      { value: 'estimated', label: '预估待对账' },
                      { value: 'actual', label: '已登记实际' },
                      { value: 'reconciled', label: '已冲抵' },
                    ]}
                    selectedValues={[otherStatusFilter]}
                    onSelectedValuesChange={(values) =>
                      setOtherStatusFilter(
                        (values[0] as 'all' | 'estimated' | 'actual' | 'reconciled') ?? 'all',
                      )
                    }
                    sortOptions={false}
                  />
                )}
              </TableToolbar>

              {expenseSubView === 'freight' ? (
                <DataTable<PactaVehicleFreightItem>
                  tableId="pacta.vehicle_freight"
                  viewMode="full"
                  ariaLabel="整车运费台账"
                  rows={filteredVehicleGroups}
                  rowKey={(vg) => vg.vehicleGroupId}
                  stickyFirstColumn
                  emptyTitle="暂无可登记运费的车次"
                  emptyMessage="在「订单管理」或「制单台」中排车后，系统将按车次聚合显示在此。"
                  columns={[
                    {
                      key: 'vehicle',
                      title: '车次与车辆',
                      width: 'identity',
                      minWidth: 168,
                      required: true,
                      getValue: (vg) => `${vg.vehicleGroupCode} ${vg.vehicleNumber ?? ''} ${vg.driverName ?? ''}`.trim(),
                      render: (vg) => (
                        <div className="pacta-cell-stack">
                          <span className="pacta-cell-primary">{vg.vehicleGroupCode}</span>
                          <span className="pacta-cell-secondary">
                            {[vg.vehicleNumber, vg.vehicleType, vg.driverName].filter(Boolean).join(' · ') || '未填车辆信息'}
                          </span>
                        </div>
                      ),
                    },
                    {
                      key: 'batches',
                      title: '关联履约批次',
                      width: 'content',
                      minWidth: 150,
                      render: (vg) => (
                        <div className="pacta-cell-stack">
                          <span>{vg.batchCodes.join('、')}</span>
                          <span className="pacta-cell-secondary">{vg.lineCount} 条明细</span>
                        </div>
                      ),
                    },
                    {
                      key: 'tonnage',
                      title: '业务吨数（发 / 收）',
                      width: 'quantity',
                      minWidth: 144,
                      render: (vg) => (
                        <div className="pacta-cell-stack">
                          <span>发 {formatTonQty(vg.businessDispatchedTonnage)}</span>
                          <span className="pacta-cell-secondary">
                            收 {vg.hasAllReceivedTonnage ? formatTonQty(vg.businessReceivedTonnage) : '部分在途'}
                          </span>
                        </div>
                      ),
                    },
                    {
                      key: 'external',
                      title: '外部拼车吨位',
                      width: 'content',
                      minWidth: 132,
                      render: (vg) =>
                        Number(vg.externalSharedTonnage) > 0 ? (
                          <div className="pacta-cell-stack">
                            <span>{formatTonQty(vg.externalSharedTonnage)}</span>
                            {vg.externalTonnageNote ? (
                              <span className="pacta-cell-secondary">{vg.externalTonnageNote}</span>
                            ) : null}
                          </div>
                        ) : (
                          <span className="pacta-cell-secondary">无外部拼车</span>
                        ),
                    },
                    {
                      key: 'freight',
                      title: '已登记整车运费',
                      width: 'wide-content',
                      minWidth: 196,
                      render: (vg) =>
                        vg.existingFreightOrder ? (
                          <div className="pacta-cell-stack">
                            <strong>
                              {formatPactaMoney(vg.existingFreightOrder.amount, vg.existingFreightOrder.currency)}
                            </strong>
                            <span className="pacta-cell-secondary">
                              {vg.existingFreightOrder.carrierName}
                              {vg.existingFreightOrder.expectedPaymentDate
                                ? ` · 预计付 ${vg.existingFreightOrder.expectedPaymentDate}`
                                : ' · 未填付款日'}
                            </span>
                          </div>
                        ) : (
                          <MicroStatus tone="warning">待登记</MicroStatus>
                        ),
                    },
                    {
                      key: 'actions',
                      title: '操作',
                      width: 'actions',
                      minWidth: 136,
                      align: 'right',
                      resizable: false,
                      render: (vg) => (
                        <TableActions>
                          <TextAction
                            icon={<Truck size={13} aria-hidden="true" />}
                            onClick={() => openUnifiedExpenseModal('freight', { vehicleGroup: vg })}
                          >
                            {vg.existingFreightOrder ? '修改 / 重算' : '登记运费'}
                          </TextAction>
                        </TableActions>
                      ),
                    },
                  ] satisfies DataTableColumn<PactaVehicleFreightItem>[]}
                />
              ) : (
                <DataTable<PactaOtherCostItemView>
                  tableId="pacta.other_costs"
                  viewMode="full"
                  ariaLabel="业务杂费台账"
                  rows={filteredOtherCosts}
                  rowKey={(item) => item.id}
                  stickyFirstColumn
                  emptyTitle="暂无业务杂费记录"
                  emptyMessage="点击右上角「登记费用」记录仓储、装卸、清关、检验、保险或佣金。"
                  emptyAction={
                    <Button
                      variant="primary"
                      icon={<Plus size={14} aria-hidden="true" />}
                      onClick={() => openUnifiedExpenseModal('other')}
                    >
                      登记业务杂费
                    </Button>
                  }
                  columns={[
                    {
                      key: 'label',
                      title: '费用项目',
                      width: 'identity',
                      minWidth: 180,
                      required: true,
                      getValue: (item) => `${item.label} ${OTHER_COST_TYPE_LABELS[item.costType] ?? item.costType}`,
                      render: (item) => (
                        <div className="pacta-cell-stack">
                          <span className="pacta-cell-primary">{item.label}</span>
                          <span className="pacta-cell-secondary">
                            {OTHER_COST_TYPE_LABELS[item.costType] ?? item.costType}
                          </span>
                        </div>
                      ),
                    },
                    {
                      key: 'target',
                      title: '关联归组 / 合同',
                      width: 'content',
                      minWidth: 164,
                      render: (item) => (
                        <div className="pacta-cell-stack">
                          {item.dealName ? <span>{item.dealName}</span> : null}
                          {item.contractNumber ? (
                            <span className="pacta-cell-secondary">合同 {item.contractNumber}</span>
                          ) : null}
                        </div>
                      ),
                    },
                    {
                      key: 'dates',
                      title: '周期 / 预计付款日',
                      width: 'date',
                      minWidth: 160,
                      render: (item) => (
                        <div className="pacta-cell-stack">
                          <span>{item.periodStart || '—'} ~ {item.periodEnd || '—'}</span>
                          <span className="pacta-cell-secondary">预计付 {item.expectedPaymentDate || '未填'}</span>
                        </div>
                      ),
                    },
                    {
                      key: 'estimated',
                      title: '预估金额',
                      width: 'amount',
                      minWidth: 116,
                      numeric: true,
                      render: (item) => formatPactaMoney(item.estimatedAmount, item.currency),
                    },
                    {
                      key: 'actual',
                      title: '实际账单',
                      width: 'amount',
                      minWidth: 116,
                      numeric: true,
                      render: (item) =>
                        item.status === 'estimated' ? '—' : formatPactaMoney(item.actualAmount, item.currency),
                    },
                    {
                      key: 'effective',
                      title: '当前有效额',
                      width: 'amount',
                      minWidth: 120,
                      numeric: true,
                      render: (item) => <strong>{formatPactaMoney(item.effectiveAmount, item.currency)}</strong>,
                    },
                    {
                      key: 'status',
                      title: '状态与操作',
                      width: 'actions',
                      minWidth: 176,
                      align: 'right',
                      resizable: false,
                      render: (item) => (
                        <div className="pacta-inline-actions" style={{ justifyContent: 'flex-end' }}>
                          <MicroStatus tone={item.status === 'reconciled' ? 'ok' : 'warning'}>
                            {item.status === 'estimated' ? '预估待对账' : item.status === 'actual' ? '已登记实际' : '已冲抵'}
                          </MicroStatus>
                          {item.status === 'estimated' ? (
                            <TextAction
                              icon={<Receipt size={13} aria-hidden="true" />}
                              onClick={() => {
                                setReconcileTarget(item)
                                setReconcileAmount(item.estimatedAmount)
                                setReconcileDate(todayDateString())
                                setReconcilePayDate(item.expectedPaymentDate ?? '')
                                setReconcileNotes('')
                              }}
                            >
                              登记实际并冲抵
                            </TextAction>
                          ) : null}
                        </div>
                      ),
                    },
                  ] satisfies DataTableColumn<PactaOtherCostItemView>[]}
                />
              )}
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
                      minWidth: 156,
                      align: 'right',
                      resizable: false,
                      render: (c) =>
                        !c.resolvedAmountItemId ? (
                          <TableActions>
                            <TextAction
                              icon={<AlertTriangle size={13} aria-hidden="true" />}
                              onClick={() => openVarianceFromCandidate(c)}
                            >
                              登记赔付 / 扣款
                            </TextAction>
                          </TableActions>
                        ) : (
                          <MicroStatus tone="ok">已闭环</MicroStatus>
                        ),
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
                      title: '关联合同 / 归组',
                      width: 'identity',
                      minWidth: 164,
                      required: true,
                      getValue: (item) => `${item.contractNumber} ${item.dealName ?? ''}`.trim(),
                      render: (item) => (
                        <div className="pacta-cell-stack">
                          <span className="pacta-cell-primary">{item.contractNumber}</span>
                          {item.dealName ? <span className="pacta-cell-secondary">{item.dealName}</span> : null}
                        </div>
                      ),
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

      {/* Unified Expense Entry Modal */}
      <Modal
        open={expenseModalOpen}
        mobilePresentation="sheet"
        title={
          expenseEntryMode === 'freight'
            ? selectedFreightTarget
              ? `登记整车运费 · ${selectedFreightTarget.vehicleGroupCode}`
              : '登记整车运费（按车分摊）'
            : '登记仓储与业务杂费'
        }
        onClose={() => setExpenseModalOpen(false)}
      >
        <Stack>
          <SegmentedControl
            ariaLabel="费用录入模式"
            value={expenseEntryMode}
            onChange={(v) => setExpenseEntryMode(v as CostsExpenseKind)}
            options={[
              { value: 'freight', label: '整车运费（按车分摊）' },
              { value: 'other', label: '仓储与业务杂费' },
            ]}
          />

          {expenseEntryMode === 'freight' ? (
            <>
              {vehicleGroups.length === 0 ? (
                <EmptyState
                  title="暂无可登记运费的车次"
                  message="请先在「订单管理」或「制单台」中完成排车，或切换上方模式录入仓储与业务杂费。"
                />
              ) : (
                <>
                  <FormGrid>
                    <SelectField
                      label="选择车次"
                      required
                      value={selectedVehicleGroupId}
                      onChange={handleSelectVehicleGroupInModal}
                      options={vehicleGroups.map((vg) => ({
                        value: vg.vehicleGroupId,
                        label: `${vg.vehicleGroupCode}${vg.vehicleNumber ? ` · ${vg.vehicleNumber}` : ''}（${vg.batchCodes.join('、')}）`,
                      }))}
                      emptyLabel="请选择已排车次"
                    />
                    <SelectField
                      label="承运商"
                      required
                      value={carrierPartyId}
                      onChange={setCarrierPartyId}
                      options={carriers.map((c) => ({ value: c.id, label: c.name }))}
                      emptyLabel="请选择承运商"
                    />
                    <Field label="运费单号" value={freightRef} onChange={setFreightRef} placeholder="如 FRT-PV-2026-0001" />
                    <Field
                      label="整车运费总额"
                      required
                      inputMode="decimal"
                      value={grossVehicleAmount}
                      onChange={setGrossVehicleAmount}
                      placeholder="输入整车总运费"
                    />
                    <SelectField
                      label="币种"
                      value={freightCurrency}
                      onChange={setFreightCurrency}
                      options={CURRENCY_OPTIONS}
                      showEmptyOption={false}
                    />
                    <SelectField
                      label="承担方"
                      value={borneBy}
                      onChange={(v) => setBorneBy(v as 'company' | 'supplier' | 'customer')}
                      options={[
                        { value: 'company', label: '我方承担（计入毛利与应付）' },
                        { value: 'supplier', label: '供应商承担' },
                        { value: 'customer', label: '客户承担' },
                      ]}
                      showEmptyOption={false}
                    />
                    <SelectField
                      label="分摊权重口径"
                      value={allocationBasis}
                      onChange={(v) => setAllocationBasis(v as 'received_tonnage' | 'dispatched_tonnage')}
                      options={[
                        { value: 'received_tonnage', label: '按实收吨位分摊' },
                        { value: 'dispatched_tonnage', label: '按发运吨位分摊' },
                      ]}
                      showEmptyOption={false}
                    />
                    <Field
                      label="预计付款日"
                      type="date"
                      value={expectedPaymentDate}
                      onChange={setExpectedPaymentDate}
                    />
                  </FormGrid>

                  <CheckboxField
                    label="存在外部拼车捎带吨位（按吨位扣减表外分摊）"
                    checked={includeExternal}
                    onCheckedChange={setIncludeExternal}
                  />
                  {includeExternal ? (
                    <FormGrid>
                      <Field
                        label="外部拼车吨位（吨）"
                        inputMode="decimal"
                        value={externalTonnage}
                        onChange={setExternalTonnage}
                        placeholder="如 5.5"
                      />
                      <Field label="拼车备注" value={externalNote} onChange={setExternalNote} placeholder="说明表外拼车货主或备注" />
                    </FormGrid>
                  ) : null}

                  {freightPreview ? (
                    <div className="pacta-freight-preview">
                      <span>
                        业务吨位 {formatTonQty(freightPreview.bizMilli)} → 我方分摊{' '}
                        <strong>{formatPactaMoney(freightPreview.bizMinor, freightCurrency)}</strong>
                      </span>
                      {freightPreview.extMilli > 0n ? (
                        <span>
                          {' '}
                          · 外部拼车 {formatTonQty(freightPreview.extMilli)} → 扣减{' '}
                          {formatPactaMoney(freightPreview.extMinor, freightCurrency)}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}

              <ModalActions>
                <Button onClick={() => setExpenseModalOpen(false)}>取消</Button>
                <Button
                  variant="primary"
                  disabled={!selectedFreightTarget}
                  loading={savingFreight}
                  onClick={() => void handleSaveFreight()}
                >
                  保存并分摊
                </Button>
              </ModalActions>
            </>
          ) : (
            <>
              <FormGrid>
                <SelectField
                  label="关联合同归组"
                  value={costDealId}
                  onChange={setCostDealId}
                  options={costDeals.map((d) => ({ value: d.id, label: `${d.name}（${d.code}）` }))}
                  emptyLabel="不选归组（按合同挂接）"
                />
                <SelectField
                  label="关联合同（可选）"
                  value={costContractId}
                  onChange={setCostContractId}
                  options={costContracts.map((c) => ({ value: c.id, label: `${c.contractNumber} · ${c.title}` }))}
                  emptyLabel="归组级杂费"
                />
                <SelectField
                  label="费用类型"
                  value={costType}
                  onChange={setCostType}
                  options={OTHER_COST_TYPE_OPTIONS}
                  showEmptyOption={false}
                />
                <Field label="费用名称" required value={costLabel} onChange={setCostLabel} placeholder="如：4月上海仓冷库仓储费" />
                <SelectField
                  label="入账口径"
                  value={costEntryType}
                  onChange={(v) => setCostEntryType(v as 'estimate' | 'actual')}
                  options={[
                    { value: 'estimate', label: '预估金额（后续可对账冲抵）' },
                    { value: 'actual', label: '实际账单金额' },
                  ]}
                  showEmptyOption={false}
                />
                <Field label="金额" required inputMode="decimal" value={costAmount} onChange={setCostAmount} placeholder="0.00" />
                <SelectField
                  label="币种"
                  value={costCurrency}
                  onChange={setCostCurrency}
                  options={CURRENCY_OPTIONS}
                  showEmptyOption={false}
                />
                <Field label="发生日期" required type="date" value={costOccurredOn} onChange={setCostOccurredOn} />
                <Field label="预计付款日" type="date" value={costExpectedPayDate} onChange={setCostExpectedPayDate} />
                <Field label="费用周期开始" type="date" value={costPeriodStart} onChange={setCostPeriodStart} />
                <Field label="费用周期结束" type="date" value={costPeriodEnd} onChange={setCostPeriodEnd} />
              </FormGrid>
              <TextAreaField label="备注" value={costNotes} onChange={setCostNotes} rows={2} />
              <ModalActions>
                <Button onClick={() => setExpenseModalOpen(false)}>取消</Button>
                <Button variant="primary" loading={savingCost} onClick={() => void handleSaveOtherCost()}>
                  保存杂费
                </Button>
              </ModalActions>
            </>
          )}
        </Stack>
      </Modal>

      {/* Reconcile Cost Modal */}
      <Modal
        open={Boolean(reconcileTarget)}
        mobilePresentation="sheet"
        title={reconcileTarget ? `实际账单冲抵 · ${reconcileTarget.label}` : '实际账单冲抵'}
        onClose={() => setReconcileTarget(null)}
      >
        <Stack>
          <FormGrid>
            <Field
              label="实际账单金额"
              required
              inputMode="decimal"
              value={reconcileAmount}
              onChange={setReconcileAmount}
            />
            <Field label="对账发生日期" required type="date" value={reconcileDate} onChange={setReconcileDate} />
            <Field label="更新预计付款日" type="date" value={reconcilePayDate} onChange={setReconcilePayDate} />
          </FormGrid>
          <TextAreaField label="对账备注" value={reconcileNotes} onChange={setReconcileNotes} rows={2} />
          <ModalActions>
            <Button onClick={() => setReconcileTarget(null)}>取消</Button>
            <Button variant="primary" loading={savingReconcile} onClick={() => void handleReconcileCost()}>
              确认冲抵
            </Button>
          </ModalActions>
        </Stack>
      </Modal>

      {/* Variance / Contract Amount Modal */}
      <Modal
        open={varianceModalOpen}
        mobilePresentation="sheet"
        title="登记货损 / 差额与赔付"
        onClose={() => setVarianceModalOpen(false)}
      >
        <Stack>
          {varianceContextBanner ? (
            <div className="pacta-claim-context-strip">
              <span>
                关联订单：<strong>{varianceContextBanner.batchCode}</strong>
                {varianceContextBanner.productName ? ` · ${varianceContextBanner.productName}` : ''}
              </span>
              {(varianceContextBanner.purchaseContractId || varianceContextBanner.saleContractId) ? (
                <span className="pacta-claim-context-strip__actions">
                  {varianceContextBanner.purchaseContractId &&
                  varianceContracts.some((c) => c.id === varianceContextBanner.purchaseContractId) ? (
                    <TextAction
                      onClick={() => {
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
            <SelectField
              label="关联合同"
              required
              value={varianceContractId}
              onChange={setVarianceContractId}
              options={varianceContracts.map((c) => ({ value: c.id, label: `${c.contractNumber} · ${c.title}` }))}
              emptyLabel="请选择合同"
            />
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
              options={Object.entries(AMOUNT_EFFECT_LABELS).map(([value, label]) => ({ value, label }))}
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
              保存差额记录
            </Button>
          </ModalActions>
        </Stack>
      </Modal>
    </>
  )
}
