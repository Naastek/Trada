import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Plus, Receipt, RefreshCw, Truck } from 'lucide-react'
import { CheckboxField } from '@trada/ui/checkbox'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions, Stack, TableActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions, Page, Panel } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, type DataTableColumn } from '@trada/ui/table'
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

export type CostsViewMode = 'freight' | 'other-costs' | 'variances'

const CURRENCY_OPTIONS = [
  { value: 'CNY', label: 'CNY' },
  { value: 'USD', label: 'USD' },
  { value: 'HKD', label: 'HKD' },
  { value: 'EUR', label: 'EUR' },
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
  const initialFreight = mode === 'freight' ? pactaFreightCache.read() : null
  const initialOtherCosts = mode === 'other-costs' ? pactaOtherCostsCache.read() : null
  const initialVariances = mode === 'variances' ? pactaVariancesCache.read() : null
  const hasInitialCache = Boolean(
    mode === 'freight' ? initialFreight : mode === 'other-costs' ? initialOtherCosts : initialVariances,
  )
  const [loading, setLoading] = useState(() => !hasInitialCache)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  // Freight state
  const [vehicleGroups, setVehicleGroups] = useState<PactaVehicleFreightItem[]>(() => initialFreight?.vehicleGroups ?? [])
  const [carriers, setCarriers] = useState<Array<{ id: string; name: string }>>(() => initialFreight?.carriers ?? [])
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
  const [otherCosts, setOtherCosts] = useState<PactaOtherCostItemView[]>(() => initialOtherCosts?.items ?? [])
  const [costDeals, setCostDeals] = useState<Array<{ id: string; code: string; name: string }>>(() => initialOtherCosts?.deals ?? [])
  const [costContracts, setCostContracts] = useState<
    Array<{ id: string; contractNumber: string; title: string; dealId: string | null }>
  >(() => initialOtherCosts?.contracts ?? [])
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
  const [varianceCandidates, setVarianceCandidates] = useState<PactaVarianceCandidateView[]>(() => initialVariances?.candidates ?? [])
  const [amountItems, setAmountItems] = useState<PactaContractAmountItemView[]>(() => initialVariances?.amountItems ?? [])
  const [varianceContracts, setVarianceContracts] = useState<
    Array<{ id: string; contractNumber: string; title: string; direction: string }>
  >(() => initialVariances?.contracts ?? [])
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

  const loadData = useCallback(async (options?: { background?: boolean }) => {
    const cachedForMode =
      mode === 'freight'
        ? pactaFreightCache.read()
        : mode === 'other-costs'
          ? pactaOtherCostsCache.read()
          : pactaVariancesCache.read()
    const background = Boolean(options?.background && cachedForMode)
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      if (mode === 'freight') {
        const res = await api.listVehicleFreight()
        pactaFreightCache.write(res)
        setVehicleGroups(res.vehicleGroups)
        setCarriers(res.carriers)
      } else if (mode === 'other-costs') {
        const res = await api.listOtherCosts()
        pactaOtherCostsCache.write(res)
        setOtherCosts(res.items)
        setCostDeals(res.deals)
        setCostContracts(res.contracts)
      } else {
        const res = await api.listVariances()
        pactaVariancesCache.write(res)
        setVarianceCandidates(res.candidates)
        setAmountItems(res.amountItems)
        setVarianceContracts(res.contracts)
      }
    } catch (cause) {
      if (!background) {
        setError(cause instanceof ApiError ? cause.message : '加载费用与差额数据失败')
      }
    } finally {
      if (!background) setLoading(false)
    }
  }, [mode])

  useEffect(() => {
    setQuery('')
    const hasCache = Boolean(
      mode === 'freight'
        ? pactaFreightCache.read()
        : mode === 'other-costs'
          ? pactaOtherCostsCache.read()
          : pactaVariancesCache.read(),
    )
    void loadData({ background: hasCache })
  }, [loadData, mode])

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
    const bizTonnage =
      allocationBasis === 'received_tonnage' && Number(freightTarget.businessReceivedTonnage) > 0
        ? freightTarget.businessReceivedTonnage
        : freightTarget.businessDispatchedTonnage
    return computeSplitFreightPreview(grossVehicleAmount, bizTonnage, externalTonnage, includeExternal)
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

            <DataTable<PactaVehicleFreightItem>
              ariaLabel="整车运费台账"
              rows={filteredVehicleGroups}
              rowKey={(vg) => vg.vehicleGroupId}
              stickyFirstColumn
              emptyTitle="暂无可登记运费的车次"
              emptyMessage="在「提货与运输」中排车后，系统将按车次聚合显示在此。"
              columns={[
                {
                  key: 'vehicle',
                  title: '车次与车辆',
                  width: 'identity',
                  minWidth: 168,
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
                        onClick={() => openFreightModal(vg)}
                      >
                        {vg.existingFreightOrder ? '修改 / 重算' : '登记运费'}
                      </TextAction>
                    </TableActions>
                  ),
                },
              ] satisfies DataTableColumn<PactaVehicleFreightItem>[]}
            />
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

            <DataTable<PactaOtherCostItemView>
              ariaLabel="业务其他杂费台账"
              rows={filteredOtherCosts}
              rowKey={(item) => item.id}
              stickyFirstColumn
              emptyTitle="暂无业务杂费记录"
              emptyMessage="点击右上角「登记杂费」记录仓储、装卸、清关、检验、保险或佣金。"
              columns={[
                {
                  key: 'label',
                  title: '费用项目',
                  width: 'identity',
                  minWidth: 180,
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
          </Panel>
        ) : null}

        {!loading && mode === 'variances' ? (
          <>
            <Panel title={`待处理实收短少 / 途损候选（${varianceCandidates.length}）`}>
              <DataTable<PactaVarianceCandidateView>
                ariaLabel="待处理实收短少与途损候选"
                rows={varianceCandidates}
                rowKey={(c) => c.fulfillmentLineId}
                stickyFirstColumn
                emptyTitle="暂无待处理的实收差异"
                emptyMessage="在「提货与运输」回填实收出现短少或破损时，将自动汇总到此。"
                columns={[
                  {
                    key: 'batch',
                    title: '履约批次 / 实收日',
                    width: 'identity',
                    minWidth: 164,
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
                        {c.resolvedAmountItemId ? '已登记差额' : '待处理'}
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

              <DataTable<PactaContractAmountItemView>
                ariaLabel="已登记货损与合同额外金额"
                rows={filteredAmountItems}
                rowKey={(item) => item.id}
                stickyFirstColumn
                emptyTitle="暂无已登记差额记录"
                columns={[
                  {
                    key: 'contract',
                    title: '关联合同 / 归组',
                    width: 'identity',
                    minWidth: 164,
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
