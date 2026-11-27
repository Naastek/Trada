import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Plus, Receipt, RefreshCw, Truck } from 'lucide-react'
import { CheckboxField } from '@trada/ui/checkbox'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions, Stack } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Page, Panel } from '@trada/ui/surfaces'
import { DataTableColumnGroup, TableEmptyState, TableToolbar, type DataTableColumnSpec } from '@trada/ui/table'
import { api, ApiError, toast } from '../api'
import { todayDateString } from '../draftBuilder'
import type {
  PactaContractAmountItemView,
  PactaOtherCostItemView,
  PactaVarianceCandidateView,
  PactaVehicleFreightItem,
} from '../types'

export type CostsViewMode = 'freight' | 'other-costs' | 'variances'

const CURRENCY_OPTIONS = [
  { value: 'CNY', label: 'CNY (¥)' },
  { value: 'USD', label: 'USD ($)' },
  { value: 'HKD', label: 'HKD (HK$)' },
  { value: 'EUR', label: 'EUR (€)' },
]

const OTHER_COST_TYPE_LABELS: Record<string, string> = {
  freight: '运费',
  warehousing: '仓储费',
  handling: '装卸费',
  customs: '报关清关费',
  inspection: '检验检疫费',
  insurance: '保险费',
  commission: '佣金',
  sample: '样品费',
  other: '其他杂费',
}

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

const FREIGHT_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'vehicle', width: 'identity', minWidth: 168 },
  { key: 'batches', width: 'content', minWidth: 150 },
  { key: 'tonnage', width: 'quantity', minWidth: 136 },
  { key: 'external', width: 'content', minWidth: 132 },
  { key: 'freight', width: 'wide-content', minWidth: 196 },
  { key: 'actions', width: 'actions', minWidth: 136 },
]

const OTHER_COST_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'label', width: 'identity', minWidth: 180 },
  { key: 'target', width: 'content', minWidth: 164 },
  { key: 'dates', width: 'date', minWidth: 148 },
  { key: 'estimated', width: 'amount', minWidth: 108 },
  { key: 'actual', width: 'amount', minWidth: 108 },
  { key: 'effective', width: 'amount', minWidth: 112 },
  { key: 'status', width: 'actions', minWidth: 148 },
]

const VARIANCE_CANDIDATE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'batch', width: 'identity', minWidth: 164 },
  { key: 'product', width: 'wide-content', minWidth: 196 },
  { key: 'contracts', width: 'content', minWidth: 156 },
  { key: 'status', width: 'status', minWidth: 96 },
  { key: 'actions', width: 'actions', minWidth: 144 },
]

const AMOUNT_ITEM_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'contract', width: 'identity', minWidth: 164 },
  { key: 'type', width: 'content', minWidth: 164 },
  { key: 'amount', width: 'amount', minWidth: 118 },
  { key: 'dates', width: 'date', minWidth: 148 },
  { key: 'reason', width: 'wide-content', minWidth: 188 },
  { key: 'status', width: 'actions', minWidth: 132 },
]

function formatMoney(amount: string | null | undefined, currency = 'CNY'): string {
  if (!amount) return '—'
  const n = Number(amount)
  if (!Number.isFinite(n)) return '—'
  const sym = currency === 'USD' ? '$' : currency === 'HKD' ? 'HK$' : currency === 'EUR' ? '€' : '¥'
  return `${sym}${n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function CostsVariancesPage({
  mode,
  initialVehicleGroupId,
  initialDealId,
  initialContractId,
  onClearDeepLink,
  onDataChanged,
}: {
  mode: CostsViewMode
  initialVehicleGroupId?: string | null
  initialDealId?: string | null
  initialContractId?: string | null
  onClearDeepLink?: () => void
  onDataChanged: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  // Freight state
  const [vehicleGroups, setVehicleGroups] = useState<PactaVehicleFreightItem[]>([])
  const [carriers, setCarriers] = useState<Array<{ id: string; name: string }>>([])
  const [freightTarget, setFreightTarget] = useState<PactaVehicleFreightItem | null>(null)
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

  // Other costs state
  const [otherCosts, setOtherCosts] = useState<PactaOtherCostItemView[]>([])
  const [costDeals, setCostDeals] = useState<Array<{ id: string; code: string; name: string }>>([])
  const [costContracts, setCostContracts] = useState<
    Array<{ id: string; contractNumber: string; title: string; dealId: string | null }>
  >([])
  const [costModalOpen, setCostModalOpen] = useState(false)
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

  // Reconcile modal state
  const [reconcileTarget, setReconcileTarget] = useState<PactaOtherCostItemView | null>(null)
  const [reconcileAmount, setReconcileAmount] = useState('')
  const [reconcileDate, setReconcileDate] = useState(todayDateString())
  const [reconcilePayDate, setReconcilePayDate] = useState('')
  const [reconcileNotes, setReconcileNotes] = useState('')
  const [savingReconcile, setSavingReconcile] = useState(false)

  // Variances state
  const [varianceCandidates, setVarianceCandidates] = useState<PactaVarianceCandidateView[]>([])
  const [amountItems, setAmountItems] = useState<PactaContractAmountItemView[]>([])
  const [varianceContracts, setVarianceContracts] = useState<
    Array<{ id: string; contractNumber: string; title: string; direction: string }>
  >([])
  const [varianceModalOpen, setVarianceModalOpen] = useState(false)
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

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      if (mode === 'freight') {
        const res = await api.listVehicleFreight()
        setVehicleGroups(res.vehicleGroups)
        setCarriers(res.carriers)
      } else if (mode === 'other-costs') {
        const res = await api.listOtherCosts()
        setOtherCosts(res.items)
        setCostDeals(res.deals)
        setCostContracts(res.contracts)
      } else {
        const res = await api.listVariances()
        setVarianceCandidates(res.candidates)
        setAmountItems(res.amountItems)
        setVarianceContracts(res.contracts)
      }
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '加载费用与差额数据失败')
    } finally {
      setLoading(false)
    }
  }, [mode])

  useEffect(() => {
    setQuery('')
    void loadData()
  }, [loadData])

  const openFreightModal = useCallback(
    (vg: PactaVehicleFreightItem) => {
      const existing = vg.existingFreightOrder
      setFreightTarget(vg)
      setCarrierPartyId(existing?.carrierPartyId ?? carriers[0]?.id ?? '')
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
    [carriers],
  )

  useEffect(() => {
    if (loading) return
    if (mode === 'freight' && initialVehicleGroupId && vehicleGroups.length > 0) {
      const match = vehicleGroups.find(
        (vg) => vg.vehicleGroupId === initialVehicleGroupId || vg.vehicleGroupCode === initialVehicleGroupId,
      )
      if (match) openFreightModal(match)
      onClearDeepLink?.()
    } else if (mode === 'other-costs' && (initialDealId || initialContractId)) {
      setCostDealId(initialDealId ?? '')
      setCostContractId(initialContractId ?? '')
      setCostModalOpen(true)
      onClearDeepLink?.()
    } else if (mode === 'variances' && initialContractId) {
      setVarianceContractId(initialContractId)
      setVarianceModalOpen(true)
      onClearDeepLink?.()
    }
  }, [
    loading,
    mode,
    initialVehicleGroupId,
    initialDealId,
    initialContractId,
    vehicleGroups,
    openFreightModal,
    onClearDeepLink,
  ])

  const freightPreview = useMemo(() => {
    if (!freightTarget) return null
    const gross = Number(grossVehicleAmount)
    if (!Number.isFinite(gross) || gross <= 0) return null
    const bizWeight =
      allocationBasis === 'received_tonnage' && Number(freightTarget.businessReceivedTonnage) > 0
        ? Number(freightTarget.businessReceivedTonnage)
        : Number(freightTarget.businessDispatchedTonnage)
    const extWeight = includeExternal ? Math.max(0, Number(externalTonnage || 0)) : 0
    const total = bizWeight + extWeight
    if (total <= 0) return null
    const extAmt = extWeight > 0 ? Number(((gross * extWeight) / total).toFixed(2)) : 0
    const bizAmt = Number((gross - extAmt).toFixed(2))
    return {
      bizWeight: bizWeight.toFixed(3),
      extWeight: extWeight.toFixed(3),
      bizAmt: bizAmt.toFixed(2),
      extAmt: extAmt.toFixed(2),
    }
  }, [allocationBasis, externalTonnage, freightTarget, grossVehicleAmount, includeExternal])

  const handleSaveFreight = async () => {
    if (!freightTarget) return
    if (!carrierPartyId) {
      toast('请选择承运商', 'error')
      return
    }
    setSavingFreight(true)
    try {
      await api.saveVehicleFreight(freightTarget.vehicleGroupId, {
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
      toast(`车次 ${freightTarget.vehicleGroupCode} 整车运费已保存并同步至核算`)
      setFreightTarget(null)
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
      setCostModalOpen(false)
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

  const openVarianceFromCandidate = (c: PactaVarianceCandidateView) => {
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
      await loadData()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存货损差额失败', 'error')
    } finally {
      setSavingVariance(false)
    }
  }

  const filteredVehicleGroups = useMemo(() => {
    if (!deferredQuery) return vehicleGroups
    return vehicleGroups.filter((vg) =>
      `${vg.vehicleGroupCode} ${vg.vehicleNumber ?? ''} ${vg.driverName ?? ''} ${vg.batchCodes.join(' ')}`
        .toLowerCase()
        .includes(deferredQuery),
    )
  }, [vehicleGroups, deferredQuery])

  const filteredOtherCosts = useMemo(() => {
    if (!deferredQuery) return otherCosts
    return otherCosts.filter((item) =>
      `${item.label} ${item.dealName ?? ''} ${item.contractNumber ?? ''} ${OTHER_COST_TYPE_LABELS[item.costType] ?? ''}`
        .toLowerCase()
        .includes(deferredQuery),
    )
  }, [otherCosts, deferredQuery])

  const filteredAmountItems = useMemo(() => {
    if (!deferredQuery) return amountItems
    return amountItems.filter((item) =>
      `${item.contractNumber} ${item.dealName ?? ''} ${item.reason}`.toLowerCase().includes(deferredQuery),
    )
  }, [amountItems, deferredQuery])

  const pageTitle =
    mode === 'freight' ? '整车运费与拼车分摊' : mode === 'other-costs' ? '业务其他杂费' : '货损与差额处理'

  return (
    <Page
      title={pageTitle}
      action={
        <PageActions>
          <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadData()}>
            刷新
          </Button>
          {mode === 'other-costs' ? (
            <Button
              variant="primary"
              icon={<Plus size={14} aria-hidden="true" />}
              onClick={() => {
                setCostDealId(costDeals[0]?.id ?? '')
                setCostContractId('')
                setCostLabel('')
                setCostAmount('')
                setCostOccurredOn(todayDateString())
                setCostModalOpen(true)
              }}
            >
              登记杂费
            </Button>
          ) : null}
          {mode === 'variances' ? (
            <Button
              variant="primary"
              icon={<Plus size={14} aria-hidden="true" />}
              onClick={() => {
                setVarianceExecutionId(null)
                setVarianceContractId(varianceContracts[0]?.id ?? '')
                setVarianceAmount('')
                setVarianceReason('')
                setVarianceOccurredOn(todayDateString())
                setVarianceModalOpen(true)
              }}
            >
              登记差额 / 赔付
            </Button>
          ) : null}
        </PageActions>
      }
    >
      <Stack>
        {error ? <ErrorState message={error} action={<Button onClick={() => void loadData()}>重试</Button>} /> : null}
        {loading ? <LoadingState message="正在加载数据..." /> : null}

        {!loading && mode === 'freight' ? (
          <Panel title={`车次运费台账（${filteredVehicleGroups.length}）`}>
            <TableToolbar
              label="筛选车次运费"
              summary={`${filteredVehicleGroups.length} 个车次`}
              onReset={query ? () => setQuery('') : undefined}
            >
              <SearchField
                ariaLabel="搜索车次"
                placeholder="搜索车次号、车牌、司机或履约批次"
                value={query}
                onValueChange={setQuery}
              />
            </TableToolbar>

            <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
              <table className="trada-data-table trada-data-table--sticky-first-col">
                <DataTableColumnGroup columns={FREIGHT_COLUMNS} stickyFirstColumn />
                <thead>
                  <tr>
                    <th>车次与车辆</th>
                    <th>关联履约批次</th>
                    <th>业务吨数（发 / 收）</th>
                    <th>外部拼车吨位</th>
                    <th>已登记整车运费</th>
                    <th className="pacta-actions-col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredVehicleGroups.length === 0 ? (
                    <TableEmptyState
                      colSpan={FREIGHT_COLUMNS.length}
                      title="暂无可登记运费的车次"
                      message="在「提货与运输」中排车后，系统将按车次聚合显示在此。"
                    />
                  ) : (
                    filteredVehicleGroups.map((vg) => (
                      <tr key={vg.vehicleGroupId} className="pacta-row">
                        <td>
                          <div className="pacta-cell-stack">
                            <span className="pacta-cell-primary">{vg.vehicleGroupCode}</span>
                            <span className="pacta-cell-secondary">
                              {[vg.vehicleNumber, vg.vehicleType, vg.driverName].filter(Boolean).join(' · ') || '未填车辆信息'}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="pacta-cell-stack">
                            <span>{vg.batchCodes.join('、')}</span>
                            <span className="pacta-cell-secondary">{vg.lineCount} 条明细</span>
                          </div>
                        </td>
                        <td>
                          <div>发 {vg.businessDispatchedTonnage} 吨</div>
                          <div className="pacta-cell-secondary">
                            收 {vg.hasAllReceivedTonnage ? `${vg.businessReceivedTonnage} 吨` : '部分在途'}
                          </div>
                        </td>
                        <td>
                          {Number(vg.externalSharedTonnage) > 0 ? (
                            <div className="pacta-cell-stack">
                              <span>{vg.externalSharedTonnage} 吨</span>
                              {vg.externalTonnageNote ? (
                                <span className="pacta-cell-secondary">{vg.externalTonnageNote}</span>
                              ) : null}
                            </div>
                          ) : (
                            <span className="pacta-cell-secondary">无外部拼车</span>
                          )}
                        </td>
                        <td>
                          {vg.existingFreightOrder ? (
                            <div className="pacta-cell-stack">
                              <strong>
                                {formatMoney(vg.existingFreightOrder.amount, vg.existingFreightOrder.currency)}
                              </strong>
                              <span className="pacta-cell-secondary">
                                {vg.existingFreightOrder.carrierName}
                                {vg.existingFreightOrder.expectedPaymentDate
                                  ? ` · 预计付 ${vg.existingFreightOrder.expectedPaymentDate}`
                                  : ' · 未填付款日'}
                              </span>
                            </div>
                          ) : (
                            <span className="pacta-status-tag pacta-status-tag--warn">待登记</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <Button
                            icon={<Truck size={14} aria-hidden="true" />}
                            onClick={() => openFreightModal(vg)}
                          >
                            {vg.existingFreightOrder ? '修改 / 重算' : '登记运费'}
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </ScrollArea>
          </Panel>
        ) : null}

        {!loading && mode === 'other-costs' ? (
          <Panel title={`业务其他杂费台账（${filteredOtherCosts.length}）`}>
            <TableToolbar
              label="筛选业务杂费"
              summary={`${filteredOtherCosts.length} 笔杂费`}
              onReset={query ? () => setQuery('') : undefined}
            >
              <SearchField
                ariaLabel="搜索业务杂费"
                placeholder="搜索费用名称、类型、合同归组或合同号"
                value={query}
                onValueChange={setQuery}
              />
            </TableToolbar>

            <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
              <table className="trada-data-table trada-data-table--sticky-first-col">
                <DataTableColumnGroup columns={OTHER_COST_COLUMNS} stickyFirstColumn />
                <thead>
                  <tr>
                    <th>费用项目</th>
                    <th>关联归组 / 合同</th>
                    <th>周期 / 预计付款日</th>
                    <th>预估金额</th>
                    <th>实际账单</th>
                    <th>当前有效额</th>
                    <th className="pacta-actions-col">状态与操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOtherCosts.length === 0 ? (
                    <TableEmptyState
                      colSpan={OTHER_COST_COLUMNS.length}
                      title="暂无业务杂费记录"
                      message="点击右上角「登记杂费」记录仓储、装卸、清关、检验、保险或佣金。"
                    />
                  ) : (
                    filteredOtherCosts.map((item) => (
                      <tr key={item.id} className="pacta-row">
                        <td>
                          <div className="pacta-cell-stack">
                            <span className="pacta-cell-primary">{item.label}</span>
                            <span className="pacta-cell-secondary">
                              {OTHER_COST_TYPE_LABELS[item.costType] ?? item.costType}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="pacta-cell-stack">
                            {item.dealName ? <span>{item.dealName}</span> : null}
                            {item.contractNumber ? (
                              <span className="pacta-cell-secondary">合同 {item.contractNumber}</span>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          <div>{item.periodStart || '—'} ~ {item.periodEnd || '—'}</div>
                          <div className="pacta-cell-secondary">预计付 {item.expectedPaymentDate || '未填'}</div>
                        </td>
                        <td>{formatMoney(item.estimatedAmount, item.currency)}</td>
                        <td>{item.status === 'estimated' ? '—' : formatMoney(item.actualAmount, item.currency)}</td>
                        <td><strong>{formatMoney(item.effectiveAmount, item.currency)}</strong></td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="pacta-inline-actions" style={{ justifyContent: 'flex-end' }}>
                            <span className={`pacta-status-tag ${item.status === 'reconciled' ? 'pacta-status-tag--ok' : 'pacta-status-tag--warn'}`}>
                              {item.status === 'estimated' ? '预估待对账' : item.status === 'actual' ? '已登记实际' : '已冲抵'}
                            </span>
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
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </ScrollArea>
          </Panel>
        ) : null}

        {!loading && mode === 'variances' ? (
          <>
            <Panel title={`待处理实收短少 / 途损候选（${varianceCandidates.length}）`}>
              <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
                <table className="trada-data-table trada-data-table--sticky-first-col">
                  <DataTableColumnGroup columns={VARIANCE_CANDIDATE_COLUMNS} stickyFirstColumn />
                  <thead>
                    <tr>
                      <th>履约批次 / 实收日</th>
                      <th>产品与短少数量</th>
                      <th>关联采销合同</th>
                      <th>状态</th>
                      <th className="pacta-actions-col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {varianceCandidates.length === 0 ? (
                      <TableEmptyState
                        colSpan={VARIANCE_CANDIDATE_COLUMNS.length}
                        title="暂无待处理的实收差异"
                        message="在「提货与运输」回填实收出现短少或破损时，将自动汇总到此。"
                      />
                    ) : (
                      varianceCandidates.map((c) => (
                        <tr key={c.fulfillmentLineId} className="pacta-row">
                          <td>
                            <div className="pacta-cell-stack">
                              <span className="pacta-cell-primary">{c.batchCode}</span>
                              <span className="pacta-cell-secondary">
                                {[c.vehicleGroupCode, c.actualReceivedDate].filter(Boolean).join(' · ') || '—'}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="pacta-cell-stack">
                              <span>{c.productName}</span>
                              <span className="pacta-cell-secondary">
                                提货 {c.pickupBoxQty} / 实收 {c.receivedBoxQty} / 短少 {c.varianceBoxQty} {c.packageUnit}
                              </span>
                              {c.varianceReason ? <span className="pacta-cell-secondary">{c.varianceReason}</span> : null}
                            </div>
                          </td>
                          <td>
                            {c.purchaseContractNumber ? <div>采：{c.purchaseContractNumber}</div> : null}
                            {c.saleContractNumber ? <div>销：{c.saleContractNumber}</div> : null}
                          </td>
                          <td>
                            <span className={`pacta-status-tag ${c.resolvedAmountItemId ? 'pacta-status-tag--ok' : 'pacta-status-tag--warn'}`}>
                              {c.resolvedAmountItemId ? '已登记差额' : '待处理'}
                            </span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {!c.resolvedAmountItemId ? (
                              <Button
                                icon={<AlertTriangle size={14} aria-hidden="true" />}
                                onClick={() => openVarianceFromCandidate(c)}
                              >
                                登记赔付 / 扣款
                              </Button>
                            ) : (
                              <span className="pacta-cell-secondary">
                                <CheckCircle2 size={13} aria-hidden="true" /> 已闭环
                              </span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </ScrollArea>
            </Panel>

            <Panel title={`已登记货损与合同额外金额（${filteredAmountItems.length}）`}>
              <TableToolbar
                label="筛选差额记录"
                summary={`${filteredAmountItems.length} 笔差额`}
                onReset={query ? () => setQuery('') : undefined}
              >
                <SearchField
                  ariaLabel="搜索差额记录"
                  placeholder="搜索合同号、归组或原因说明"
                  value={query}
                  onValueChange={setQuery}
                />
              </TableToolbar>

              <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
                <table className="trada-data-table trada-data-table--sticky-first-col">
                  <DataTableColumnGroup columns={AMOUNT_ITEM_COLUMNS} stickyFirstColumn />
                  <thead>
                    <tr>
                      <th>关联合同 / 归组</th>
                      <th>类型与财务影响</th>
                      <th>金额</th>
                      <th>发生日 / 预计收付日</th>
                      <th>原因说明</th>
                      <th className="pacta-actions-col">状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAmountItems.length === 0 ? (
                      <TableEmptyState colSpan={AMOUNT_ITEM_COLUMNS.length} title="暂无已登记差额记录" />
                    ) : (
                      filteredAmountItems.map((item) => (
                        <tr key={item.id} className="pacta-row">
                          <td>
                            <div className="pacta-cell-stack">
                              <span className="pacta-cell-primary">{item.contractNumber}</span>
                              {item.dealName ? <span className="pacta-cell-secondary">{item.dealName}</span> : null}
                            </div>
                          </td>
                          <td>
                            <div>{AMOUNT_TYPE_LABELS[item.amountType] ?? item.amountType}</div>
                            <div className="pacta-cell-secondary">
                              {AMOUNT_EFFECT_LABELS[item.financialEffect] ?? item.financialEffect}
                            </div>
                          </td>
                          <td><strong>{formatMoney(item.amount, item.currency)}</strong></td>
                          <td>
                            <div>{item.occurredOn}</div>
                            <div className="pacta-cell-secondary">预计收付 {item.expectedPaymentDate || '未填'}</div>
                          </td>
                          <td>{item.reason}</td>
                          <td style={{ textAlign: 'right' }}>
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
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </ScrollArea>
            </Panel>
          </>
        ) : null}
      </Stack>

      {/* Freight Modal */}
      <Modal
        open={Boolean(freightTarget)}
        mobilePresentation="sheet"
        title={freightTarget ? `登记整车运费 · ${freightTarget.vehicleGroupCode}` : '登记整车运费'}
        onClose={() => setFreightTarget(null)}
      >
        <Stack>
          <FormGrid>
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
              <span>业务吨位 {freightPreview.bizWeight} 吨 → 我方分摊 <strong>{formatMoney(freightPreview.bizAmt, freightCurrency)}</strong></span>
              {Number(freightPreview.extWeight) > 0 ? (
                <span> · 外部拼车 {freightPreview.extWeight} 吨 → 扣减 {formatMoney(freightPreview.extAmt, freightCurrency)}</span>
              ) : null}
            </div>
          ) : null}

          <ModalActions>
            <Button onClick={() => setFreightTarget(null)}>取消</Button>
            <Button variant="primary" loading={savingFreight} onClick={() => void handleSaveFreight()}>
              保存并分摊
            </Button>
          </ModalActions>
        </Stack>
      </Modal>

      {/* Other Cost Modal */}
      <Modal
        open={costModalOpen}
        mobilePresentation="sheet"
        title="登记业务杂费"
        onClose={() => setCostModalOpen(false)}
      >
        <Stack>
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
              options={Object.entries(OTHER_COST_TYPE_LABELS).map(([value, label]) => ({ value, label }))}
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
            <Button onClick={() => setCostModalOpen(false)}>取消</Button>
            <Button variant="primary" loading={savingCost} onClick={() => void handleSaveOtherCost()}>
              保存杂费
            </Button>
          </ModalActions>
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
    </Page>
  )
}
