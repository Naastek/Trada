import { useEffect, useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { Checkbox, CheckboxField } from '@trada/ui/checkbox'
import { Button } from '@trada/ui/controls'
import { Field, FormGrid, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { api, ApiError, toast } from '../api'
import { todayDateString } from '../draftBuilder'
import type {
  PactaBusinessCostAllocationBasis,
  PactaBusinessCostBorneBy,
  PactaBusinessExpenseView,
  PactaCatalog,
  PactaContractSummary,
  PactaDealSummary,
  PactaDispatchBatch,
} from '../types'
import {
  BORNE_BY_OPTIONS,
  BUSINESS_COST_TYPE_LABELS,
  BUSINESS_COST_TYPE_OPTIONS,
  computeBusinessCostPreview,
  CURRENCY_OPTIONS,
  type BusinessCostOrderCandidate,
} from '../utils/businessExpense'
import { formatPactaMoney, formatTonQty } from '../utils/format'

export interface BusinessExpenseModalSeed {
  mode: 'create' | 'edit'
  expense?: PactaBusinessExpenseView | null
  initialCostType?: string
  initialOrderLineIds?: string[]
  initialContractIds?: string[]
  initialDealId?: string | null
  initialPayeePartyId?: string | null
  initialReferenceNo?: string | null
  initialLabel?: string | null
}

function buildOrderCandidates(
  batches: ReadonlyArray<PactaDispatchBatch>,
  contracts: ReadonlyArray<PactaContractSummary>,
): BusinessCostOrderCandidate[] {
  const contractByFolioId = new Map<string, PactaContractSummary>()
  for (const c of contracts) contractByFolioId.set(c.contractId, c)

  const candidates: BusinessCostOrderCandidate[] = []
  for (const batch of batches) {
    if (batch.deletedAt || batch.fulfillmentStatus === 'cancelled') continue
    const customerName =
      batch.customerEntityName || batch.receivingCompanyName || batch.customerGroupName || null
    for (const line of batch.lines) {
      const seenContracts = new Set<string>()
      const lineContracts: BusinessCostOrderCandidate['contracts'] = []
      for (const alloc of line.allocations) {
        if (!alloc.folioContractId || seenContracts.has(alloc.folioContractId)) continue
        seenContracts.add(alloc.folioContractId)
        const summary = contractByFolioId.get(alloc.folioContractId)
        lineContracts.push({
          folioContractId: alloc.folioContractId,
          contractCode: alloc.contractCode || summary?.code || alloc.folioContractId.slice(0, 8),
          contractTitle: alloc.contractTitle ?? summary?.title ?? null,
          direction: alloc.contractDirection,
          ownEntityId: summary?.ownEntityIds[0] ?? null,
        })
      }
      candidates.push({
        fulfillmentLineId: line.id,
        dispatchBatchId: batch.id,
        batchCode: batch.code,
        vehicleGroupId: line.vehicleGroupId,
        vehicleCode: line.vehicleCode,
        vehicleNumber: line.vehicleNumber,
        productName: line.productName,
        packageUnit: line.packageUnit,
        orderedBoxQty: line.orderedBoxQty,
        pickupBoxQty: line.pickupBoxQty,
        receivedBoxQty: line.receivedBoxQty,
        orderedQtyTon: line.orderedQtyTon,
        pickupQtyTon: line.pickupQtyTon,
        receivedQtyTon: line.receivedQtyTon,
        receiptStatus: line.receiptStatus,
        orderDate: batch.orderDate,
        customerName,
        contracts: lineContracts,
      })
    }
  }
  return candidates
}

function buildPayeeOptions(
  catalog: PactaCatalog,
  carriers: ReadonlyArray<{ id: string; name: string }>,
  existingId?: string | null,
  existingName?: string | null,
): Array<{ value: string; label: string }> {
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()
  const options: Array<{ value: string; label: string }> = []

  if (existingId) {
    seenIds.add(existingId)
    const label = existingName || existingId
    seenNames.add(label)
    options.push({ value: existingId, label })
  }

  const suppliers = catalog.entities.filter(
    (e) => e.usage.includes('往来主体') && (e.roles.includes('供应商') || (e.supplierSubtypes?.length ?? 0) > 0),
  )
  const otherEntities = catalog.entities.filter(
    (e) => e.usage.includes('往来主体') && !suppliers.some((s) => s.id === e.id),
  )

  for (const e of [...suppliers, ...otherEntities]) {
    if (seenIds.has(e.id) || seenNames.has(e.name)) continue
    seenIds.add(e.id)
    seenNames.add(e.name)
    const tag = e.supplierSubtypes?.length ? `（${e.supplierSubtypes.join('/')}）` : ''
    options.push({ value: e.id, label: `${e.name}${tag}` })
  }

  for (const c of carriers) {
    if (seenIds.has(c.id) || seenNames.has(c.name)) continue
    seenIds.add(c.id)
    seenNames.add(c.name)
    options.push({ value: c.id, label: c.name })
  }

  return options
}

function buildOwnEntityOptions(
  catalog: PactaCatalog,
  existingId?: string | null,
  existingName?: string | null,
): Array<{ value: string; label: string }> {
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()
  const options: Array<{ value: string; label: string }> = []

  if (existingId) {
    seenIds.add(existingId)
    const label = existingName || existingId
    seenNames.add(label)
    options.push({ value: existingId, label })
  }

  const sourceList =
    catalog.serviceCompanies.length > 0
      ? catalog.serviceCompanies
      : catalog.entities.filter((e) => e.usage.includes('我方主体'))

  for (const e of sourceList) {
    if (seenIds.has(e.id) || seenNames.has(e.name)) continue
    seenIds.add(e.id)
    seenNames.add(e.name)
    options.push({ value: e.id, label: e.name })
  }
  return options
}

export function BusinessExpenseModal({
  open,
  seed,
  catalog,
  contracts,
  batches,
  deals,
  carriers = [],
  onClose,
  onSaved,
}: {
  open: boolean
  seed: BusinessExpenseModalSeed | null
  catalog: PactaCatalog
  contracts: ReadonlyArray<PactaContractSummary>
  batches: ReadonlyArray<PactaDispatchBatch>
  deals: ReadonlyArray<PactaDealSummary>
  carriers?: ReadonlyArray<{ id: string; name: string }>
  onClose: () => void
  onSaved: (item: PactaBusinessExpenseView) => void | Promise<void>
}) {
  const isEdit = seed?.mode === 'edit' && Boolean(seed.expense)
  const editingExpense = isEdit ? seed!.expense! : null
  const readOnly = Boolean(editingExpense && !editingExpense.canEdit)
  const hasActualInEdit = Boolean(editingExpense && editingExpense.status !== 'estimated')

  const [costType, setCostType] = useState('freight')
  const [label, setLabel] = useState('')
  const [referenceNo, setReferenceNo] = useState('')
  const [borneBy, setBorneBy] = useState<PactaBusinessCostBorneBy>('company')
  const [payeePartyId, setPayeePartyId] = useState('')
  const [ownEntityId, setOwnEntityId] = useState('')
  const [ownEntityTouched, setOwnEntityTouched] = useState(false)

  const [entryType, setEntryType] = useState<'estimate' | 'actual'>('estimate')
  const [grossAmount, setGrossAmount] = useState('')
  const [currency, setCurrency] = useState('CNY')
  const [occurredOn, setOccurredOn] = useState(todayDateString())
  const [expectedPaymentDate, setExpectedPaymentDate] = useState('')
  const [periodStart, setPeriodStart] = useState('')
  const [periodEnd, setPeriodEnd] = useState('')
  const [notes, setNotes] = useState('')

  const [selectedLineIds, setSelectedLineIds] = useState<string[]>([])
  const [orderSearch, setOrderSearch] = useState('')
  const [selectedContractIds, setSelectedContractIds] = useState<string[]>([])
  const [contractSearch, setContractSearch] = useState('')
  const [dealId, setDealId] = useState('')

  const [allocationBasis, setAllocationBasis] = useState<PactaBusinessCostAllocationBasis>('auto_tonnage')
  const [manualAmounts, setManualAmounts] = useState<Record<string, string>>({})
  const [includeExternal, setIncludeExternal] = useState(false)
  const [externalTonnage, setExternalTonnage] = useState('')
  const [externalNote, setExternalNote] = useState('')

  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  const orderCandidates = useMemo(() => buildOrderCandidates(batches, contracts), [batches, contracts])
  const candidateByLineId = useMemo(
    () => new Map(orderCandidates.map((c) => [c.fulfillmentLineId, c])),
    [orderCandidates],
  )
  const contractById = useMemo(
    () => new Map(contracts.map((c) => [c.contractId, c])),
    [contracts],
  )

  useEffect(() => {
    if (!open || !seed) return
    setFormError('')
    setOrderSearch('')
    setContractSearch('')

    if (seed.mode === 'edit' && seed.expense) {
      const exp = seed.expense
      setCostType(exp.costType)
      setLabel(exp.label)
      setReferenceNo(exp.referenceNo ?? '')
      setBorneBy(exp.borneBy)
      setPayeePartyId(exp.payeePartyId ?? '')
      setOwnEntityId(exp.ownEntityId ?? '')
      setOwnEntityTouched(Boolean(exp.ownEntityId))
      setEntryType(exp.status === 'estimated' ? 'estimate' : 'actual')
      setGrossAmount(exp.grossAmount ?? exp.effectiveAmount ?? '')
      setCurrency(exp.currency || 'CNY')
      setOccurredOn(todayDateString())
      setExpectedPaymentDate(exp.expectedPaymentDate ?? '')
      setPeriodStart(exp.periodStart ?? '')
      setPeriodEnd(exp.periodEnd ?? '')
      setNotes(exp.notes ?? '')

      const lineIds = exp.orderAllocations
        .map((a) => a.fulfillmentLineId)
        .filter((id): id is string => Boolean(id))
      setSelectedLineIds(lineIds)

      const manuals: Record<string, string> = {}
      for (const a of exp.orderAllocations) {
        if (a.fulfillmentLineId) manuals[a.fulfillmentLineId] = a.allocatedAmount
      }
      setManualAmounts(manuals)

      setSelectedContractIds(
        exp.contracts
          .map((c) => c.folioContractId || c.legalContractId)
          .filter((id): id is string => Boolean(id)),
      )
      setDealId(exp.dealId ?? '')
      setAllocationBasis(exp.allocationBasis ?? 'auto_tonnage')
      const hasExt = Boolean(exp.externalSharedTonnage && Number(exp.externalSharedTonnage) > 0)
      setIncludeExternal(hasExt)
      setExternalTonnage(hasExt ? String(exp.externalSharedTonnage) : '')
      setExternalNote(exp.externalTonnageNote ?? '')
      return
    }

    const initLineIds = seed.initialOrderLineIds ?? []
    const initContractIds = seed.initialContractIds ?? []
    setCostType(seed.initialCostType ?? 'freight')
    setLabel(seed.initialLabel ?? '')
    setReferenceNo(seed.initialReferenceNo ?? '')
    setBorneBy('company')
    setPayeePartyId(seed.initialPayeePartyId ?? '')
    setOwnEntityId('')
    setOwnEntityTouched(false)
    setEntryType('estimate')
    setGrossAmount('')
    setCurrency('CNY')
    setOccurredOn(todayDateString())
    setExpectedPaymentDate('')
    setPeriodStart('')
    setPeriodEnd('')
    setNotes('')
    setSelectedLineIds(initLineIds)
    setSelectedContractIds(initContractIds)
    setDealId(seed.initialDealId ?? '')
    setAllocationBasis('auto_tonnage')
    setManualAmounts({})
    setIncludeExternal(false)
    setExternalTonnage('')
    setExternalNote('')
  }, [open, seed])

  const selectedOrders = useMemo(
    () =>
      selectedLineIds
        .map((id) => candidateByLineId.get(id))
        .filter((item): item is BusinessCostOrderCandidate => Boolean(item)),
    [candidateByLineId, selectedLineIds],
  )

  const derivedContractsFromOrders = useMemo(() => {
    const map = new Map<string, { folioContractId: string; code: string; title: string | null; ownEntityId: string | null }>()
    for (const order of selectedOrders) {
      for (const c of order.contracts) {
        if (!map.has(c.folioContractId)) {
          map.set(c.folioContractId, {
            folioContractId: c.folioContractId,
            code: c.contractCode,
            title: c.contractTitle,
            ownEntityId: c.ownEntityId ?? null,
          })
        }
      }
    }
    return [...map.values()]
  }, [selectedOrders])

  // Auto-derive ownEntityId and dealId when linked orders or contracts change (unless user explicitly chose one)
  const ownEntityScope = useMemo(() => {
    const ids = new Set<string>()
    if (selectedOrders.length > 0) {
      for (const c of derivedContractsFromOrders) {
        const full = contractById.get(c.folioContractId)
        for (const oe of full?.ownEntityIds ?? []) ids.add(oe)
      }
    } else {
      for (const cid of selectedContractIds) {
        const full = contractById.get(cid)
        for (const oe of full?.ownEntityIds ?? []) ids.add(oe)
      }
    }
    return [...ids]
  }, [contractById, derivedContractsFromOrders, selectedContractIds, selectedOrders.length])

  useEffect(() => {
    if (!open || isEdit || ownEntityTouched) return
    if (ownEntityScope.length === 1) {
      setOwnEntityId(ownEntityScope[0]!)
    } else if (ownEntityScope.length === 0 && catalog.serviceCompanies.length === 1) {
      setOwnEntityId(catalog.serviceCompanies[0]!.id)
    }
  }, [catalog.serviceCompanies, isEdit, open, ownEntityScope, ownEntityTouched])

  useEffect(() => {
    if (!open || isEdit || selectedLineIds.length > 0) return
    if (selectedContractIds.length > 0) {
      const matchedDeals = new Set(
        selectedContractIds
          .map((cid) => contractById.get(cid)?.dealId)
          .filter((d): d is string => Boolean(d)),
      )
      if (matchedDeals.size === 1) {
        setDealId([...matchedDeals][0]!)
      }
    }
  }, [contractById, isEdit, open, selectedContractIds, selectedLineIds.length])

  const payeeOptions = useMemo(
    () => buildPayeeOptions(catalog, carriers, editingExpense?.payeePartyId, editingExpense?.payeePartyName),
    [carriers, catalog, editingExpense?.payeePartyId, editingExpense?.payeePartyName],
  )
  const ownEntityOptions = useMemo(
    () => buildOwnEntityOptions(catalog, editingExpense?.ownEntityId, editingExpense?.ownEntityName),
    [catalog, editingExpense?.ownEntityId, editingExpense?.ownEntityName],
  )

  const filteredOrderCandidates = useMemo(() => {
    const q = orderSearch.trim().toLowerCase()
    return orderCandidates
      .filter((c) => {
        if (!q) return true
        const haystack = [
          c.batchCode,
          c.vehicleCode ?? '',
          c.vehicleNumber ?? '',
          c.productName,
          c.customerName ?? '',
          c.contracts.map((x) => `${x.contractCode} ${x.contractTitle ?? ''}`).join(' '),
        ]
          .join(' ')
          .toLowerCase()
        return haystack.includes(q)
      })
      .slice(0, 60)
  }, [orderCandidates, orderSearch])

  const filteredContracts = useMemo(() => {
    const q = contractSearch.trim().toLowerCase()
    return contracts
      .filter((c) => c.status === 'active')
      .filter((c) => {
        if (!q) return true
        return `${c.code} ${c.title} ${c.counterpartyEntityNames.join(' ')} ${c.dealName ?? ''}`
          .toLowerCase()
          .includes(q)
      })
      .slice(0, 60)
  }, [contractSearch, contracts])

  const isOrderAllocated = isEdit
    ? editingExpense!.allocationScope === 'order_allocated'
    : selectedLineIds.length > 0

  const preview = useMemo(() => {
    if (!isOrderAllocated || selectedOrders.length === 0) return null
    return computeBusinessCostPreview({
      grossAmount,
      allocationBasis,
      rows: selectedOrders,
      manualAmounts,
      includeExternal,
      externalSharedTonnage: externalTonnage,
    })
  }, [allocationBasis, externalTonnage, grossAmount, includeExternal, isOrderAllocated, manualAmounts, selectedOrders])

  const toggleOrderLine = (lineId: string) => {
    if (readOnly) return
    setSelectedLineIds((prev) =>
      prev.includes(lineId) ? prev.filter((id) => id !== lineId) : [...prev, lineId],
    )
  }

  const toggleContract = (contractId: string) => {
    if (readOnly) return
    setSelectedContractIds((prev) =>
      prev.includes(contractId) ? prev.filter((id) => id !== contractId) : [...prev, contractId],
    )
  }

  const handleManualAmountChange = (lineId: string, nextVal: string) => {
    setManualAmounts((prev) => {
      const next = { ...prev }
      if (allocationBasis !== 'manual_override' && preview) {
        for (const [k, row] of preview.allocations.entries()) {
          if (!(k in next) || next[k] === '') {
            next[k] = row.allocatedAmount
          }
        }
      }
      next[lineId] = nextVal
      return next
    })
    if (allocationBasis !== 'manual_override') {
      setAllocationBasis('manual_override')
    }
  }

  const handleSubmit = async () => {
    if (readOnly) return
    setFormError('')

    const trimmedLabel = label.trim()
    if (!trimmedLabel || trimmedLabel.length > 160) {
      setFormError('请填写费用说明（1~160 字）')
      return
    }
    const parsedAmount = Number(grossAmount)
    if (!grossAmount.trim() || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setFormError('请填写大于 0 的账单总额')
      return
    }
    if (!occurredOn) {
      setFormError('请选择发生日期')
      return
    }
    if (periodStart && periodEnd && periodEnd < periodStart) {
      setFormError('费用周期结束日不能早于开始日')
      return
    }

    const strictActual = borneBy === 'company' && (entryType === 'actual' || hasActualInEdit)
    if (strictActual) {
      if (!payeePartyId) {
        setFormError('我方承担的实际费用必须填写收款服务商')
        return
      }
      if (!ownEntityId) {
        setFormError('我方承担的实际费用必须填写我方付款主体')
        return
      }
    }

    if (isOrderAllocated) {
      if (selectedOrders.length === 0) {
        setFormError('按订单分摊的费用请至少选择 1 笔订单')
        return
      }
      if (preview?.error) {
        setFormError(preview.error)
        return
      }
    } else if (!dealId && selectedContractIds.length === 0) {
      setFormError('未选择关联订单时，请至少关联 1 份合同或 1 个合同归组')
      return
    }

    const orderAllocations = isOrderAllocated
      ? selectedOrders.map((o) => ({
          dispatchBatchId: o.dispatchBatchId,
          fulfillmentLineId: o.fulfillmentLineId,
          ...(allocationBasis === 'manual_override'
            ? { manualAllocatedAmount: manualAmounts[o.fulfillmentLineId] ?? '0.00' }
            : {}),
        }))
      : undefined

    const contractIdsPayload = isOrderAllocated
      ? derivedContractsFromOrders.map((c) => c.folioContractId)
      : selectedContractIds

    setSaving(true)
    try {
      let saved: PactaBusinessExpenseView
      if (isEdit && editingExpense) {
        const res = await api.updateBusinessExpense(editingExpense.id, {
          costType,
          label: trimmedLabel,
          referenceNo: referenceNo.trim(),
          allocationBasis: isOrderAllocated ? allocationBasis : null,
          borneBy,
          grossAmount: grossAmount.trim(),
          occurredOn,
          ownEntityId: ownEntityId || null,
          payeePartyId: payeePartyId || null,
          periodStart: periodStart || null,
          periodEnd: periodEnd || null,
          expectedPaymentDate: expectedPaymentDate || null,
          externalSharedTonnage: includeExternal && externalTonnage.trim() ? externalTonnage.trim() : null,
          externalTonnageNote: includeExternal && externalNote.trim() ? externalNote.trim() : null,
          notes: notes.trim(),
          ...(orderAllocations ? { orderAllocations } : {}),
          contractIds: contractIdsPayload,
        })
        saved = res.item
        toast(`业务费用 ${saved.code ?? saved.label} 已更新`)
      } else {
        const res = await api.createBusinessExpense({
          costType,
          label: trimmedLabel,
          referenceNo: referenceNo.trim(),
          allocationScope: isOrderAllocated ? 'order_allocated' : 'contract_only',
          allocationBasis: isOrderAllocated ? allocationBasis : null,
          borneBy,
          currency,
          entryType,
          grossAmount: grossAmount.trim(),
          occurredOn,
          dealId: isOrderAllocated ? null : dealId || null,
          ownEntityId: ownEntityId || null,
          payeePartyId: payeePartyId || null,
          periodStart: periodStart || null,
          periodEnd: periodEnd || null,
          expectedPaymentDate: expectedPaymentDate || null,
          externalSharedTonnage: includeExternal && externalTonnage.trim() ? externalTonnage.trim() : null,
          externalTonnageNote: includeExternal && externalNote.trim() ? externalNote.trim() : null,
          notes: notes.trim(),
          ...(orderAllocations ? { orderAllocations } : {}),
          contractIds: contractIdsPayload,
        })
        saved = res.item
        toast(`业务费用 ${saved.code ?? saved.label} 已登记`)
      }
      await onSaved(saved)
      onClose()
    } catch (cause) {
      setFormError(cause instanceof ApiError ? cause.message : '保存业务费用失败')
    } finally {
      setSaving(false)
    }
  }

  const requiresPayeeAndOwnEntity = borneBy === 'company' && (entryType === 'actual' || hasActualInEdit)

  return (
    <Modal
      open={open}
      mobilePresentation="sheet"
      title={
        isEdit
          ? `${readOnly ? '查看' : '编辑'}业务费用${editingExpense?.code ? ` · ${editingExpense.code}` : ''}`
          : '登记业务费用'
      }
      onClose={onClose}
    >
      <Stack>
        {readOnly && editingExpense?.editBlockedReason ? (
          <div className="pacta-receipt-banner" role="status">
            <MicroStatus tone="warning">只读锁定</MicroStatus>
            <span>{editingExpense.editBlockedReason}</span>
          </div>
        ) : null}

        {formError ? <ErrorState message={formError} /> : null}

        <FormGrid>
          <SelectField
            label="费用类型"
            required
            disabled={readOnly}
            value={costType}
            onChange={setCostType}
            options={BUSINESS_COST_TYPE_OPTIONS}
            showEmptyOption={false}
          />
          <Field
            label="费用说明"
            required
            disabled={readOnly}
            value={label}
            onChange={setLabel}
            placeholder="如：4月冷链干线运费 / 上海港冷库仓储费"
          />
          <Field
            label="外部单号 / 运单号"
            disabled={readOnly}
            value={referenceNo}
            onChange={setReferenceNo}
            placeholder="可选，如运单号或服务商账单号"
          />
          <SelectField
            label="承担方"
            required
            disabled={readOnly}
            value={borneBy}
            onChange={(v) => setBorneBy(v as PactaBusinessCostBorneBy)}
            options={BORNE_BY_OPTIONS}
            showEmptyOption={false}
          />
          <SelectField
            label={requiresPayeeAndOwnEntity ? '收款服务商' : '收款服务商（预估可暂空）'}
            required={requiresPayeeAndOwnEntity}
            disabled={readOnly}
            value={payeePartyId}
            onChange={setPayeePartyId}
            options={payeeOptions}
            emptyLabel="暂未确定服务商（预估可空）"
          />
          {borneBy === 'company' ? (
            <SelectField
              label={requiresPayeeAndOwnEntity ? '我方付款主体' : '我方付款主体（单合同自动带出）'}
              required={requiresPayeeAndOwnEntity}
              disabled={readOnly}
              value={ownEntityId}
              onChange={(val) => {
                setOwnEntityTouched(true)
                setOwnEntityId(val)
              }}
              options={ownEntityOptions}
              emptyLabel="自动带出或请选择我方主体"
              description={
                ownEntityScope.length > 1
                  ? '所选订单涉及多个我方签约主体，请确认本次付款主体'
                  : undefined
              }
            />
          ) : null}
        </FormGrid>

        {/* Scope & Order Selection */}
        {(!isEdit || isOrderAllocated) ? (
          <div className="pacta-expense-scope-block">
            <div className="pacta-expense-scope-block__head">
              <strong>
                关联订单（已选 {selectedOrders.length} 笔
                {selectedOrders.length === 0 ? ' · 未选订单将按合同/归组级费用登记' : ' · 将自动按吨分摊'}）
              </strong>
              {selectedOrders.length > 0 && derivedContractsFromOrders.length > 0 ? (
                <span className="pacta-cell-secondary">
                  自动带出关联合同：{derivedContractsFromOrders.map((c) => c.code).join('、')}
                </span>
              ) : null}
            </div>

            {selectedOrders.length > 0 ? (
              <div className="pacta-invoice-selected-chips" aria-label="已选关联订单">
                {selectedOrders.map((o) => (
                  <span key={o.fulfillmentLineId} className="pacta-contract-chip pacta-invoice-chip">
                    <span>
                      {o.batchCode} · {o.productName}
                      {o.contracts.length > 0 ? ` (${o.contracts.map((c) => c.contractCode).join('/')})` : ''}
                    </span>
                    {!readOnly && !(isEdit && selectedOrders.length <= 1) ? (
                      <button
                        type="button"
                        className="pacta-invoice-chip__remove"
                        aria-label={`移除订单 ${o.batchCode}`}
                        onClick={() => toggleOrderLine(o.fulfillmentLineId)}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                  </span>
                ))}
              </div>
            ) : null}

            {!readOnly ? (
              <>
                <SearchField
                  ariaLabel="搜索关联订单"
                  value={orderSearch}
                  onValueChange={setOrderSearch}
                  placeholder="搜索 PD- 批次号、PV- 车次号、车牌、产品、客户或合同号（支持跨合同多选）…"
                />
                <ScrollArea className="pacta-expense-candidate-scroll" viewportClassName="pacta-expense-candidate-scroll__viewport">
                  {filteredOrderCandidates.length === 0 ? (
                    <div className="pacta-invoice-link-empty">暂无匹配的活跃订单明细</div>
                  ) : (
                    <ul className="pacta-invoice-link-list" role="list">
                      {filteredOrderCandidates.map((c) => {
                        const checked = selectedLineIds.includes(c.fulfillmentLineId)
                        const isReceived = c.receiptStatus !== 'pending_receipt' && c.receivedQtyTon != null
                        const tonLabel = isReceived
                          ? `实收 ${formatTonQty(c.receivedQtyTon)}`
                          : c.pickupQtyTon != null
                            ? `实发 ${formatTonQty(c.pickupQtyTon)}`
                            : c.orderedQtyTon != null
                              ? `下单 ${formatTonQty(c.orderedQtyTon)}`
                              : '缺折算吨位'
                        return (
                          <li key={c.fulfillmentLineId} className="pacta-invoice-link-item">
                            <Checkbox
                              ariaLabel={`选择订单 ${c.batchCode} ${c.productName}`}
                              checked={checked}
                              disabled={isEdit && checked && selectedLineIds.length <= 1}
                              onCheckedChange={() => toggleOrderLine(c.fulfillmentLineId)}
                            >
                              <span className="pacta-invoice-link-item__content">
                                <span className="pacta-invoice-link-item__top">
                                  <span className="pacta-row-code">{c.batchCode}</span>
                                  <span className="pacta-cell-primary">{c.productName}</span>
                                  <span className="pacta-cell-secondary">({tonLabel})</span>
                                </span>
                                <span className="pacta-cell-secondary">
                                  {[
                                    c.vehicleCode ? `${c.vehicleCode}${c.vehicleNumber ? `·${c.vehicleNumber}` : ''}` : null,
                                    c.contracts.map((ct) => ct.contractCode).join(' / ') || null,
                                    c.customerName,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </span>
                              </span>
                            </Checkbox>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </ScrollArea>
              </>
            ) : null}
          </div>
        ) : null}

        {/* Contract / Deal binding when 0 orders selected */}
        {!isOrderAllocated ? (
          <div className="pacta-expense-scope-block">
            <FormGrid>
              <SelectField
                label="关联合同归组（可选）"
                disabled={readOnly}
                value={dealId}
                onChange={setDealId}
                options={deals.map((d) => ({ value: d.id, label: `${d.name}（${d.code}）` }))}
                emptyLabel="不选归组（按合同挂接）"
              />
            </FormGrid>

            <div className="pacta-expense-scope-block__head">
              <strong>关联合同（已选 {selectedContractIds.length} 份）</strong>
            </div>

            {selectedContractIds.length > 0 ? (
              <div className="pacta-invoice-selected-chips" aria-label="已选关联合同">
                {selectedContractIds.map((cid) => {
                  const c = contractById.get(cid)
                  return (
                    <span key={cid} className="pacta-contract-chip pacta-invoice-chip">
                      <span>{c ? `${c.code} · ${c.title}` : cid.slice(0, 8)}</span>
                      {!readOnly ? (
                        <button
                          type="button"
                          className="pacta-invoice-chip__remove"
                          aria-label={`移除合同 ${c?.code ?? cid}`}
                          onClick={() => toggleContract(cid)}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      ) : null}
                    </span>
                  )
                })}
              </div>
            ) : null}

            {!readOnly ? (
              <>
                <SearchField
                  ariaLabel="搜索关联合同"
                  value={contractSearch}
                  onValueChange={setContractSearch}
                  placeholder="搜索合同编号 FC-、名称、往来方或归组…"
                />
                <ScrollArea className="pacta-expense-candidate-scroll" viewportClassName="pacta-expense-candidate-scroll__viewport">
                  {filteredContracts.length === 0 ? (
                    <div className="pacta-invoice-link-empty">暂无匹配的合同</div>
                  ) : (
                    <ul className="pacta-invoice-link-list" role="list">
                      {filteredContracts.map((c) => (
                        <li key={c.contractId} className="pacta-invoice-link-item">
                          <Checkbox
                            ariaLabel={`选择合同 ${c.code} ${c.title}`}
                            checked={selectedContractIds.includes(c.contractId)}
                            onCheckedChange={() => toggleContract(c.contractId)}
                          >
                            <span className="pacta-invoice-link-item__content">
                              <span className="pacta-invoice-link-item__top">
                                <span className="pacta-row-code">{c.code}</span>
                                <span className="pacta-cell-primary">{c.title}</span>
                              </span>
                              <span className="pacta-cell-secondary">
                                {[c.counterpartyEntityNames.join('、'), c.dealName].filter(Boolean).join(' · ') || '未归组'}
                              </span>
                            </span>
                          </Checkbox>
                        </li>
                      ))}
                    </ul>
                  )}
                </ScrollArea>
              </>
            ) : null}
          </div>
        ) : null}

        {/* Amount & Dates */}
        <FormGrid>
          {!isEdit ? (
            <SelectField
              label="入账口径"
              value={entryType}
              onChange={(v) => setEntryType(v as 'estimate' | 'actual')}
              options={[
                { value: 'estimate', label: '预估金额（后续可核平冲抵）' },
                { value: 'actual', label: '实际账单金额' },
              ]}
              showEmptyOption={false}
            />
          ) : null}
          <Field
            label={includeExternal ? '账单总额（含表外拼车）' : '费用金额'}
            required
            disabled={readOnly}
            inputMode="decimal"
            value={grossAmount}
            onChange={setGrossAmount}
            placeholder="0.00"
          />
          <SelectField
            label="币种"
            disabled={readOnly || isEdit}
            value={currency}
            onChange={setCurrency}
            options={CURRENCY_OPTIONS}
            showEmptyOption={false}
            description={isEdit ? '已生成流水的费用不支持修改币种' : undefined}
          />
          <Field
            label={isEdit ? '调整发生日期' : '发生日期'}
            required
            disabled={readOnly}
            type="date"
            value={occurredOn}
            onChange={setOccurredOn}
          />
          <Field
            label="预计付款日"
            disabled={readOnly}
            type="date"
            value={expectedPaymentDate}
            onChange={setExpectedPaymentDate}
          />
          <Field
            label="费用周期开始"
            disabled={readOnly}
            type="date"
            value={periodStart}
            onChange={setPeriodStart}
          />
          <Field
            label="费用周期结束"
            disabled={readOnly}
            type="date"
            value={periodEnd}
            onChange={setPeriodEnd}
          />
        </FormGrid>

        {/* Order Allocation Breakdown & External Shared Tonnage */}
        {isOrderAllocated && selectedOrders.length > 0 ? (
          <div className="pacta-expense-scope-block">
            <FormGrid>
              <SelectField
                label="分摊口径"
                disabled={readOnly}
                value={allocationBasis}
                onChange={(v) => setAllocationBasis(v as PactaBusinessCostAllocationBasis)}
                options={[
                  { value: 'auto_tonnage', label: '自动按吨（已收按实收，未收按实发）' },
                  { value: 'received_tonnage', label: '按实收吨位分摊' },
                  { value: 'dispatched_tonnage', label: '按发运吨位分摊' },
                  { value: 'manual_override', label: '手动微调各单金额' },
                ]}
                showEmptyOption={false}
              />
            </FormGrid>

            <div className="pacta-expense-alloc-table" role="region" aria-label="按吨分摊明细">
              {selectedOrders.map((o) => {
                const rowPreview = preview?.allocations.get(o.fulfillmentLineId)
                const displayValue =
                  allocationBasis === 'manual_override'
                    ? (manualAmounts[o.fulfillmentLineId] ?? rowPreview?.allocatedAmount ?? '')
                    : (rowPreview?.allocatedAmount ?? '')
                return (
                  <div key={o.fulfillmentLineId} className="pacta-expense-alloc-row">
                    <div className="pacta-expense-alloc-row__meta">
                      <span className="pacta-row-code">{o.batchCode}</span>
                      <span>{o.productName}</span>
                      <span className="pacta-cell-secondary">
                        {rowPreview?.weightTonText
                          ? `${formatTonQty(rowPreview.weightTonText)} · ${rowPreview.weightSourceLabel}`
                          : rowPreview?.weightSourceLabel ?? '输入总额后自动测算'}
                      </span>
                    </div>
                    <div className="pacta-expense-alloc-row__amount">
                      <Field
                        label={`${o.batchCode} 分摊金额`}
                        labelVisibility="hidden"
                        disabled={readOnly}
                        inputMode="decimal"
                        value={displayValue}
                        onChange={(val) => handleManualAmountChange(o.fulfillmentLineId, val)}
                        placeholder="0.00"
                      />
                    </div>
                  </div>
                )
              })}
            </div>

            {preview && !preview.error ? (
              <div className="pacta-freight-preview">
                <span>
                  {preview.totalBusinessTonText ? `业务总吨位 ${formatTonQty(preview.totalBusinessTonText)} · ` : ''}
                  我方入账有效总额 <strong>{formatPactaMoney(preview.effectiveBusinessAmount, currency)}</strong>
                </span>
                {preview.externalSharedAmount ? (
                  <span> · 表外拼车扣减 {formatPactaMoney(preview.externalSharedAmount, currency)}</span>
                ) : null}
              </div>
            ) : preview?.error ? (
              <div className="pacta-receipt-banner pacta-receipt-banner--danger" role="status">
                <MicroStatus tone="danger">{preview.error}</MicroStatus>
              </div>
            ) : null}

            <details className="pacta-expense-external-details" open={includeExternal}>
              <summary className="pacta-cell-secondary">含表外拼车捎带吨位（按吨扣减非本公司货主分摊）</summary>
              <div className="pacta-expense-external-details__body">
                <CheckboxField
                  label="启用表外拼车捎带吨位扣减"
                  disabled={readOnly}
                  checked={includeExternal}
                  onCheckedChange={setIncludeExternal}
                />
                {includeExternal ? (
                  <FormGrid>
                    <Field
                      label="外部拼车吨位（吨）"
                      disabled={readOnly}
                      inputMode="decimal"
                      value={externalTonnage}
                      onChange={setExternalTonnage}
                      placeholder="如 5.5"
                    />
                    <Field
                      label="拼车备注"
                      disabled={readOnly}
                      value={externalNote}
                      onChange={setExternalNote}
                      placeholder="说明表外拼车货主或备注"
                    />
                  </FormGrid>
                ) : null}
              </div>
            </details>
          </div>
        ) : null}

        <TextAreaField
          label="备注"
          disabled={readOnly}
          value={notes}
          onChange={setNotes}
          rows={2}
        />

        <ModalActions>
          <Button onClick={onClose}>{readOnly ? '关闭' : '取消'}</Button>
          {!readOnly ? (
            <Button variant="primary" loading={saving} onClick={() => void handleSubmit()}>
              {isEdit ? '保存修改' : isOrderAllocated ? '保存并按单分摊' : '保存业务费用'}
            </Button>
          ) : null}
        </ModalActions>
      </Stack>
    </Modal>
  )
}

export function ReconcileBusinessExpenseModal({
  target,
  catalog,
  batches,
  contracts,
  carriers = [],
  onClose,
  onReconciled,
}: {
  target: PactaBusinessExpenseView | null
  catalog: PactaCatalog
  batches: ReadonlyArray<PactaDispatchBatch>
  contracts: ReadonlyArray<PactaContractSummary>
  carriers?: ReadonlyArray<{ id: string; name: string }>
  onClose: () => void
  onReconciled: (item: PactaBusinessExpenseView) => void | Promise<void>
}) {
  const [actualGross, setActualGross] = useState('')
  const [occurredOn, setOccurredOn] = useState(todayDateString())
  const [expectedPayDate, setExpectedPayDate] = useState('')
  const [payeePartyId, setPayeePartyId] = useState('')
  const [ownEntityId, setOwnEntityId] = useState('')
  const [allocationBasis, setAllocationBasis] = useState<PactaBusinessCostAllocationBasis>('auto_tonnage')
  const [manualAmounts, setManualAmounts] = useState<Record<string, string>>({})
  const [includeExternal, setIncludeExternal] = useState(false)
  const [externalTonnage, setExternalTonnage] = useState('')
  const [externalNote, setExternalNote] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const orderCandidates = useMemo(() => buildOrderCandidates(batches, contracts), [batches, contracts])
  const candidateByLineId = useMemo(
    () => new Map(orderCandidates.map((c) => [c.fulfillmentLineId, c])),
    [orderCandidates],
  )

  useEffect(() => {
    if (!target) return
    setError('')
    setActualGross(target.grossAmount ?? target.effectiveAmount ?? '')
    setOccurredOn(todayDateString())
    setExpectedPayDate(target.expectedPaymentDate ?? '')
    setPayeePartyId(target.payeePartyId ?? '')
    setOwnEntityId(target.ownEntityId ?? '')
    setAllocationBasis(target.allocationBasis ?? 'auto_tonnage')
    const manuals: Record<string, string> = {}
    for (const a of target.orderAllocations) {
      if (a.fulfillmentLineId) manuals[a.fulfillmentLineId] = a.allocatedAmount
    }
    setManualAmounts(manuals)
    const hasExt = Boolean(target.externalSharedTonnage && Number(target.externalSharedTonnage) > 0)
    setIncludeExternal(hasExt)
    setExternalTonnage(hasExt ? String(target.externalSharedTonnage) : '')
    setExternalNote(target.externalTonnageNote ?? '')
    setNotes('')
  }, [target])

  const targetOrders = useMemo(() => {
    if (!target || target.allocationScope !== 'order_allocated') return []
    return target.orderAllocations
      .map((a) => (a.fulfillmentLineId ? candidateByLineId.get(a.fulfillmentLineId) : undefined))
      .filter((item): item is BusinessCostOrderCandidate => Boolean(item))
  }, [candidateByLineId, target])

  const preview = useMemo(() => {
    if (!target || target.allocationScope !== 'order_allocated' || targetOrders.length === 0) return null
    return computeBusinessCostPreview({
      grossAmount: actualGross,
      allocationBasis,
      rows: targetOrders,
      manualAmounts,
      includeExternal,
      externalSharedTonnage: externalTonnage,
    })
  }, [actualGross, allocationBasis, externalTonnage, includeExternal, manualAmounts, target, targetOrders])

  const payeeOptions = useMemo(
    () => buildPayeeOptions(catalog, carriers, target?.payeePartyId, target?.payeePartyName),
    [carriers, catalog, target?.payeePartyId, target?.payeePartyName],
  )
  const ownEntityOptions = useMemo(
    () => buildOwnEntityOptions(catalog, target?.ownEntityId, target?.ownEntityName),
    [catalog, target?.ownEntityId, target?.ownEntityName],
  )

  const handleConfirm = async () => {
    if (!target) return
    setError('')
    const parsed = Number(actualGross)
    if (!actualGross.trim() || !Number.isFinite(parsed) || parsed <= 0) {
      setError('请填写大于 0 的实际账单金额')
      return
    }
    if (!occurredOn) {
      setError('请选择实际确认日期')
      return
    }
    if (target.borneBy === 'company') {
      if (!payeePartyId) {
        setError('转实际账单前必须补齐收款服务商')
        return
      }
      if (!ownEntityId) {
        setError('转实际账单前必须补齐我方付款主体')
        return
      }
    }
    if (preview?.error) {
      setError(preview.error)
      return
    }

    setSaving(true)
    try {
      const orderAllocations =
        target.allocationScope === 'order_allocated'
          ? target.orderAllocations.map((a) => ({
              dispatchBatchId: a.dispatchBatchId,
              fulfillmentLineId: a.fulfillmentLineId,
              ...(allocationBasis === 'manual_override' && a.fulfillmentLineId
                ? { manualAllocatedAmount: manualAmounts[a.fulfillmentLineId] ?? a.allocatedAmount }
                : {}),
            }))
          : undefined

      const res = await api.reconcileBusinessExpense(target.id, {
        actualAmount: actualGross.trim(),
        grossAmount: actualGross.trim(),
        occurredOn,
        payeePartyId: payeePartyId || null,
        ownEntityId: ownEntityId || null,
        expectedPaymentDate: expectedPayDate || null,
        ...(target.allocationScope === 'order_allocated' ? { allocationBasis } : {}),
        externalSharedTonnage: includeExternal && externalTonnage.trim() ? externalTonnage.trim() : null,
        externalTonnageNote: includeExternal && externalNote.trim() ? externalNote.trim() : null,
        ...(orderAllocations ? { orderAllocations } : {}),
        notes: notes.trim(),
      })
      toast(`已核平实际账单并冲抵原预估（${res.item.code ?? res.item.label}）`)
      await onReconciled(res.item)
      onClose()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '核平实际账单失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={Boolean(target)}
      mobilePresentation="sheet"
      title={target ? `核平实际账单 · ${target.code ?? target.label}` : '核平实际账单'}
      onClose={onClose}
    >
      {target ? (
        <Stack>
          <div className="pacta-claim-context-strip">
            <span>
              <strong>{BUSINESS_COST_TYPE_LABELS[target.costType] ?? target.costType}</strong> · {target.label}
            </span>
            <span>
              原有效金额：{formatPactaMoney(target.effectiveAmount, target.currency)}
            </span>
          </div>

          {error ? <ErrorState message={error} /> : null}

          <FormGrid>
            <Field
              label={includeExternal ? '实际账单总额（含表外拼车）' : '实际账单金额'}
              required
              inputMode="decimal"
              value={actualGross}
              onChange={setActualGross}
            />
            <Field
              label="实际确认日期"
              required
              type="date"
              value={occurredOn}
              onChange={setOccurredOn}
            />
            <Field
              label="更新预计付款日"
              type="date"
              value={expectedPayDate}
              onChange={setExpectedPayDate}
            />
            {target.borneBy === 'company' ? (
              <>
                <SelectField
                  label="收款服务商"
                  required
                  value={payeePartyId}
                  onChange={setPayeePartyId}
                  options={payeeOptions}
                  emptyLabel="请选择收款服务商"
                />
                <SelectField
                  label="我方付款主体"
                  required
                  value={ownEntityId}
                  onChange={setOwnEntityId}
                  options={ownEntityOptions}
                  emptyLabel="请选择我方付款主体"
                />
              </>
            ) : null}
          </FormGrid>

          {target.allocationScope === 'order_allocated' && targetOrders.length > 0 ? (
            <div className="pacta-expense-scope-block">
              <FormGrid>
                <SelectField
                  label="重算分摊口径"
                  value={allocationBasis}
                  onChange={(v) => setAllocationBasis(v as PactaBusinessCostAllocationBasis)}
                  options={[
                    { value: 'auto_tonnage', label: '自动按最新实收/实发吨位重算' },
                    { value: 'received_tonnage', label: '按实收吨位重算' },
                    { value: 'dispatched_tonnage', label: '按发运吨位重算' },
                    { value: 'manual_override', label: '手动指定各单金额' },
                  ]}
                  showEmptyOption={false}
                />
              </FormGrid>
              <div className="pacta-expense-alloc-table">
                {targetOrders.map((o) => {
                  const rowPreview = preview?.allocations.get(o.fulfillmentLineId)
                  const displayValue =
                    allocationBasis === 'manual_override'
                      ? (manualAmounts[o.fulfillmentLineId] ?? rowPreview?.allocatedAmount ?? '')
                      : (rowPreview?.allocatedAmount ?? '')
                  return (
                    <div key={o.fulfillmentLineId} className="pacta-expense-alloc-row">
                      <div className="pacta-expense-alloc-row__meta">
                        <span className="pacta-row-code">{o.batchCode}</span>
                        <span>{o.productName}</span>
                        <span className="pacta-cell-secondary">
                          {rowPreview?.weightTonText
                            ? `${formatTonQty(rowPreview.weightTonText)} · ${rowPreview.weightSourceLabel}`
                            : rowPreview?.weightSourceLabel ?? ''}
                        </span>
                      </div>
                      <div className="pacta-expense-alloc-row__amount">
                        <Field
                          label={`${o.batchCode} 核平分摊`}
                          labelVisibility="hidden"
                          inputMode="decimal"
                          value={displayValue}
                          onChange={(val) => {
                            setAllocationBasis('manual_override')
                            setManualAmounts((prev) => ({ ...prev, [o.fulfillmentLineId]: val }))
                          }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
              {preview && !preview.error ? (
                <div className="pacta-freight-preview">
                  <span>
                    核平后我方有效金额 <strong>{formatPactaMoney(preview.effectiveBusinessAmount, target.currency)}</strong>
                  </span>
                  {preview.externalSharedAmount ? (
                    <span> · 表外扣减 {formatPactaMoney(preview.externalSharedAmount, target.currency)}</span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <TextAreaField label="核平备注" value={notes} onChange={setNotes} rows={2} />

          <ModalActions>
            <Button onClick={onClose}>取消</Button>
            <Button variant="primary" loading={saving} onClick={() => void handleConfirm()}>
              确认核平并冲抵预估
            </Button>
          </ModalActions>
        </Stack>
      ) : null}
    </Modal>
  )
}
