import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, FileText, X } from 'lucide-react'
import { Checkbox, CheckboxField } from '@trada/ui/checkbox'
import { Button, TextAction } from '@trada/ui/controls'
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
  deriveExpenseAttribution,
  type BusinessCostOrderCandidate,
} from '../utils/businessExpense'
import { formatPactaMoney, formatTonQty } from '../utils/format'
import { buildPinyinInitials, matchesSearchQuery } from '../utils/invoiceSubmission'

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

function formatOrderTonLabel(c: BusinessCostOrderCandidate): string {
  const isReceived = c.receiptStatus !== 'pending_receipt' && c.receivedQtyTon != null
  if (isReceived) return `实收 ${formatTonQty(c.receivedQtyTon)}`
  if (c.pickupQtyTon != null) return `实发 ${formatTonQty(c.pickupQtyTon)}`
  if (c.orderedQtyTon != null) return `下单 ${formatTonQty(c.orderedQtyTon)}`
  return '缺折算吨位'
}

function buildOrderCandidates(
  batches: ReadonlyArray<PactaDispatchBatch>,
  contracts: ReadonlyArray<PactaContractSummary>,
): BusinessCostOrderCandidate[] {
  const contractByFolioId = new Map<string, PactaContractSummary>()
  for (const c of contracts) contractByFolioId.set(c.contractId, c)

  const byLineId = new Map<string, BusinessCostOrderCandidate>()
  const attachContract = (
    candidate: BusinessCostOrderCandidate,
    contractId: string,
    direction: 'purchase' | 'sale',
    fallbackCode?: string,
    fallbackTitle?: string | null,
  ) => {
    if (candidate.contracts.some((x) => x.folioContractId === contractId)) return
    const summary = contractByFolioId.get(contractId)
    candidate.contracts.push({
      folioContractId: contractId,
      contractCode: fallbackCode || summary?.code || contractId.slice(0, 8),
      contractTitle: fallbackTitle ?? summary?.title ?? null,
      direction,
      ownEntityId: summary?.ownEntityIds[0] ?? null,
    })
  }

  for (const batch of batches) {
    if (batch.deletedAt || batch.fulfillmentStatus === 'cancelled') continue
    const customerName =
      batch.customerEntityName || batch.receivingCompanyName || batch.customerGroupName || null
    for (const line of batch.lines) {
      const candidate: BusinessCostOrderCandidate = {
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
        contracts: [],
      }
      for (const alloc of line.allocations) {
        if (alloc.allocationStatus === 'cancelled' || !alloc.folioContractId) continue
        attachContract(
          candidate,
          alloc.folioContractId,
          alloc.contractDirection,
          alloc.contractCode,
          alloc.contractTitle,
        )
      }
      byLineId.set(line.id, candidate)
    }
  }

  for (const contract of contracts) {
    if (contract.status === 'deleted') continue
    for (const ord of contract.orders) {
      let existing = byLineId.get(ord.fulfillmentLineId)
      if (!existing) {
        existing = {
          fulfillmentLineId: ord.fulfillmentLineId,
          dispatchBatchId: ord.dispatchBatchId,
          batchCode: ord.batchCode,
          vehicleGroupId: null,
          vehicleCode: ord.vehicleGroupCode,
          vehicleNumber: ord.vehicleNumber,
          productName: ord.productName,
          packageUnit: ord.packageUnit,
          orderedBoxQty: ord.allocatedOrderedBoxQty,
          pickupBoxQty: ord.allocatedPickupBoxQty,
          receivedBoxQty: ord.allocatedReceivedBoxQty,
          orderedQtyTon: ord.allocatedOrderedQtyTon,
          pickupQtyTon: ord.allocatedPickupQtyTon,
          receivedQtyTon: ord.allocatedReceivedQtyTon,
          receiptStatus: ord.receiptStatus,
          orderDate: ord.orderDate,
          customerName: ord.counterpartyName || ord.receivingCompanyName || contract.customerGroupName || null,
          contracts: [],
        }
        byLineId.set(ord.fulfillmentLineId, existing)
      }
      attachContract(existing, contract.contractId, ord.contractDirection, contract.code, contract.title)
    }
  }

  return [...byLineId.values()]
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
  const [selectedContractIds, setSelectedContractIds] = useState<string[]>([])
  const [wholeContractIds, setWholeContractIds] = useState<Set<string>>(() => new Set())
  const [linkQuery, setLinkQuery] = useState('')
  const [expandedDropdownContracts, setExpandedDropdownContracts] = useState<Set<string>>(() => new Set())
  const [expandedSelectedContracts, setExpandedSelectedContracts] = useState<Set<string>>(() => new Set())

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
  const ordersByContractId = useMemo(() => {
    const map = new Map<string, BusinessCostOrderCandidate[]>()
    for (const order of orderCandidates) {
      for (const c of order.contracts) {
        const list = map.get(c.folioContractId) ?? []
        list.push(order)
        map.set(c.folioContractId, list)
      }
    }
    return map
  }, [orderCandidates])
  const contractById = useMemo(
    () => new Map(contracts.map((c) => [c.contractId, c])),
    [contracts],
  )
  const legalToFolioContractId = useMemo(() => {
    const map = new Map<string, string>()
    for (const deal of deals) {
      for (const dc of deal.contracts) {
        if (dc.legalContractId && dc.folioContractId) {
          map.set(dc.legalContractId, dc.folioContractId)
        }
      }
    }
    return map
  }, [deals])

  useEffect(() => {
    if (!open || !seed) return
    setFormError('')
    setLinkQuery('')
    setExpandedDropdownContracts(new Set())
    setExpandedSelectedContracts(new Set())

    const normalizeContractIds = (rawIds: ReadonlyArray<string>): string[] =>
      [...new Set(rawIds.map((id) => legalToFolioContractId.get(id) ?? id).filter(Boolean))]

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

      const explicitContracts = normalizeContractIds(
        exp.contracts
          .map((c) => c.folioContractId || c.legalContractId)
          .filter((id): id is string => Boolean(id)),
      )
      const orderContractIds = new Set<string>()
      for (const lid of lineIds) {
        for (const oc of candidateByLineId.get(lid)?.contracts ?? []) {
          orderContractIds.add(oc.folioContractId)
        }
      }
      const mergedContracts = [...new Set([...orderContractIds, ...explicitContracts])]
      const nextWhole = new Set<string>()
      for (const cid of mergedContracts) {
        if (!orderContractIds.has(cid)) nextWhole.add(cid)
      }
      setSelectedContractIds(mergedContracts)
      setWholeContractIds(nextWhole)
      setAllocationBasis(exp.allocationBasis ?? 'auto_tonnage')
      const hasExt = Boolean(exp.externalSharedTonnage && Number(exp.externalSharedTonnage) > 0)
      setIncludeExternal(hasExt)
      setExternalTonnage(hasExt ? String(exp.externalSharedTonnage) : '')
      setExternalNote(exp.externalTonnageNote ?? '')
      return
    }

    const initLineIds = seed.initialOrderLineIds ?? []
    const initExplicitContracts = normalizeContractIds(seed.initialContractIds ?? [])
    const orderContractIds = new Set<string>()
    for (const lid of initLineIds) {
      for (const oc of candidateByLineId.get(lid)?.contracts ?? []) {
        orderContractIds.add(oc.folioContractId)
      }
    }
    const mergedContracts = [...new Set([...orderContractIds, ...initExplicitContracts])]
    const nextWhole = new Set<string>()
    for (const cid of initExplicitContracts) {
      if (!orderContractIds.has(cid)) nextWhole.add(cid)
    }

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
    setSelectedContractIds(mergedContracts)
    setWholeContractIds(nextWhole)
    setAllocationBasis('auto_tonnage')
    setManualAmounts({})
    setIncludeExternal(false)
    setExternalTonnage('')
    setExternalNote('')
  }, [candidateByLineId, legalToFolioContractId, open, seed])

  const selectedOrders = useMemo(
    () =>
      selectedLineIds
        .map((id) => candidateByLineId.get(id))
        .filter((item): item is BusinessCostOrderCandidate => Boolean(item)),
    [candidateByLineId, selectedLineIds],
  )

  const attribution = useMemo(
    () =>
      deriveExpenseAttribution({
        selectedOrders,
        selectedContractIds,
        contractById,
        legacyDeal: isEdit && editingExpense ? { dealId: editingExpense.dealId, dealName: editingExpense.dealName } : null,
      }),
    [contractById, editingExpense, isEdit, selectedContractIds, selectedOrders],
  )

  // Auto-derive ownEntityId when linked orders or contracts change (unless user explicitly chose one)
  const ownEntityScope = useMemo(() => {
    const ids = new Set<string>()
    for (const cid of attribution.effectiveContractIds) {
      const full = contractById.get(cid)
      for (const oe of full?.ownEntityIds ?? []) ids.add(oe)
    }
    return [...ids]
  }, [attribution.effectiveContractIds, contractById])

  useEffect(() => {
    if (!open || isEdit || ownEntityTouched) return
    if (ownEntityScope.length === 1) {
      setOwnEntityId(ownEntityScope[0]!)
    } else if (ownEntityScope.length === 0 && catalog.serviceCompanies.length === 1) {
      setOwnEntityId(catalog.serviceCompanies[0]!.id)
    }
  }, [catalog.serviceCompanies, isEdit, open, ownEntityScope, ownEntityTouched])

  const payeeOptions = useMemo(
    () => buildPayeeOptions(catalog, carriers, editingExpense?.payeePartyId, editingExpense?.payeePartyName),
    [carriers, catalog, editingExpense?.payeePartyId, editingExpense?.payeePartyName],
  )
  const ownEntityOptions = useMemo(
    () => buildOwnEntityOptions(catalog, editingExpense?.ownEntityId, editingExpense?.ownEntityName),
    [catalog, editingExpense?.ownEntityId, editingExpense?.ownEntityName],
  )

  const canPickOrders = !isEdit || editingExpense?.allocationScope === 'order_allocated'

  const searchableContracts = useMemo(() => {
    return contracts
      .filter((c) => c.status === 'active')
      .map((c) => {
        const dealLabel = (c.dealName?.trim() || c.dealCode) ?? ''
        const text = `${c.code} ${c.title} ${c.counterpartyEntityNames.join(' ')} ${dealLabel}`.toLowerCase()
        return {
          contract: c,
          searchText: text,
          pinyinInitials: buildPinyinInitials(text),
        }
      })
  }, [contracts])

  const searchableOrders = useMemo(() => {
    return orderCandidates.map((o) => {
      const dealLabels = o.contracts
        .map((ct) => {
          const summary = contractById.get(ct.folioContractId)
          return summary?.dealName?.trim() || summary?.dealCode || ''
        })
        .filter(Boolean)
        .join(' ')
      const text = [
        o.batchCode,
        o.vehicleCode ?? '',
        o.vehicleNumber ?? '',
        o.productName,
        o.customerName ?? '',
        o.contracts.map((x) => `${x.contractCode} ${x.contractTitle ?? ''}`).join(' '),
        dealLabels,
      ]
        .join(' ')
        .toLowerCase()
      return {
        order: o,
        searchText: text,
        pinyinInitials: buildPinyinInitials(text),
      }
    })
  }, [contractById, orderCandidates])

  const matchedContracts = useMemo(() => {
    return searchableContracts
      .filter((item) => matchesSearchQuery(item.searchText, item.pinyinInitials, linkQuery))
      .map((item) => item.contract)
      .slice(0, linkQuery.trim() ? 30 : 20)
  }, [linkQuery, searchableContracts])

  const matchedOrders = useMemo(() => {
    if (!canPickOrders) return []
    return searchableOrders
      .filter((item) => matchesSearchQuery(item.searchText, item.pinyinInitials, linkQuery))
      .map((item) => item.order)
      .slice(0, linkQuery.trim() ? 30 : 25)
  }, [canPickOrders, linkQuery, searchableOrders])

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

  const selectedTreeGroups = useMemo(() => {
    const selectedLineSet = new Set(selectedLineIds)
    const placedLineIds = new Set<string>()
    const contractGroups = attribution.effectiveContractIds.map((cid) => {
      const contract = contractById.get(cid) ?? null
      const legacyContractMeta = editingExpense?.contracts.find(
        (c) => (c.folioContractId || c.legalContractId) === cid,
      )
      const allOrders = ordersByContractId.get(cid) ?? []
      const childSelectedOrders = allOrders.filter((o) => selectedLineSet.has(o.fulfillmentLineId))
      for (const o of childSelectedOrders) placedLineIds.add(o.fulfillmentLineId)
      const dealName =
        (contract?.dealName?.trim() || contract?.dealCode) ??
        legacyContractMeta?.dealName ??
        null
      return {
        contractId: cid,
        code: contract?.code ?? legacyContractMeta?.contractNumber ?? cid.slice(0, 8),
        title: contract?.title ?? legacyContractMeta?.title ?? '关联合同',
        dealName,
        allOrders,
        selectedOrders: childSelectedOrders,
        isWholeContract: childSelectedOrders.length === 0 && (wholeContractIds.has(cid) || allOrders.length === 0),
      }
    })
    const standaloneOrders = selectedOrders.filter((o) => !placedLineIds.has(o.fulfillmentLineId))
    return { contractGroups, standaloneOrders }
  }, [
    attribution.effectiveContractIds,
    contractById,
    editingExpense?.contracts,
    ordersByContractId,
    selectedLineIds,
    selectedOrders,
    wholeContractIds,
  ])

  const toggleOrderLine = (lineId: string) => {
    if (readOnly || !canPickOrders) return
    const order = candidateByLineId.get(lineId)
    const parentContractIds = order?.contracts.map((c) => c.folioContractId) ?? []
    const currentlySelected = selectedLineIds.includes(lineId)

    if (currentlySelected) {
      if (isEdit && editingExpense?.allocationScope === 'order_allocated' && selectedLineIds.length <= 1) {
        return
      }
      const nextLineIds = selectedLineIds.filter((id) => id !== lineId)
      const remainingSet = new Set(nextLineIds)
      setSelectedLineIds(nextLineIds)
      setSelectedContractIds((prevContracts) =>
        prevContracts.filter((cid) => {
          if (!parentContractIds.includes(cid)) return true
          if (wholeContractIds.has(cid)) return true
          const contractOrders = ordersByContractId.get(cid) ?? []
          return contractOrders.some((o) => remainingSet.has(o.fulfillmentLineId))
        }),
      )
      return
    }

    setSelectedLineIds((prev) => (prev.includes(lineId) ? prev : [...prev, lineId]))
    if (parentContractIds.length > 0) {
      setSelectedContractIds((prev) => [...new Set([...prev, ...parentContractIds])])
    }
  }

  const toggleContract = (contractId: string) => {
    if (readOnly) return
    const currentlySelected = selectedContractIds.includes(contractId)

    if (currentlySelected) {
      const contractOrders = ordersByContractId.get(contractId) ?? []
      const contractLineSet = new Set(contractOrders.map((o) => o.fulfillmentLineId))
      const remainingContractSet = new Set(selectedContractIds.filter((id) => id !== contractId))
      const nextLineIds = selectedLineIds.filter((lid) => {
        if (!contractLineSet.has(lid)) return true
        const ord = candidateByLineId.get(lid)
        return Boolean(ord?.contracts.some((c) => remainingContractSet.has(c.folioContractId)))
      })
      if (isEdit && editingExpense?.allocationScope === 'order_allocated' && nextLineIds.length === 0) {
        setFormError('按订单分摊的费用编辑时至少需保留 1 笔关联订单')
        return
      }
      setWholeContractIds((prev) => {
        const next = new Set(prev)
        next.delete(contractId)
        return next
      })
      setSelectedContractIds((prev) => prev.filter((id) => id !== contractId))
      setSelectedLineIds(nextLineIds)
      return
    }

    setWholeContractIds((prev) => new Set(prev).add(contractId))
    setSelectedContractIds((prev) => (prev.includes(contractId) ? prev : [...prev, contractId]))
  }

  const toggleExpandDropdownContract = (contractId: string) => {
    setExpandedDropdownContracts((prev) => {
      const next = new Set(prev)
      if (next.has(contractId)) next.delete(contractId)
      else next.add(contractId)
      return next
    })
  }

  const toggleExpandSelectedContract = (contractId: string) => {
    setExpandedSelectedContracts((prev) => {
      const next = new Set(prev)
      if (next.has(contractId)) next.delete(contractId)
      else next.add(contractId)
      return next
    })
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
    } else if (attribution.effectiveContractIds.length === 0 && !attribution.isLegacyDealOnly) {
      setFormError('请至少关联 1 笔订单或 1 份合同')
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

    const contractIdsPayload = attribution.effectiveContractIds
    const derivedDealIdPayload = attribution.submitDealId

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
          dealId: derivedDealIdPayload,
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
          dealId: derivedDealIdPayload,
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
      className="pacta-business-expense-modal"
      open={open}
      mobilePresentation="sheet"
      title={
        isEdit
          ? `${readOnly ? '查看' : '编辑'}业务费用${editingExpense?.code ? ` · ${editingExpense.code}` : ''}`
          : '登记业务费用'
      }
      onClose={onClose}
    >
      {readOnly && editingExpense?.editBlockedReason ? (
        <div className="pacta-receipt-banner" role="status">
          <MicroStatus tone="warning">只读锁定</MicroStatus>
          <span>{editingExpense.editBlockedReason}</span>
        </div>
      ) : null}

      {formError ? <ErrorState message={formError} /> : null}

      <div className="pacta-expense-columns">
        {/* Left Column: Basics & Settlement Parties */}
        <section className="pacta-expense-col pacta-expense-col--basics" aria-label="基础与结算方">
          <div className="pacta-expense-col__head">
            <strong>基础与结算方</strong>
          </div>

          <div className="pacta-expense-form-stack">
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
          </div>

          <div className="pacta-expense-col__notes">
            <TextAreaField
              label="备注"
              disabled={readOnly}
              value={notes}
              onChange={setNotes}
              rows={2}
            />
          </div>
        </section>

        {/* Middle Column: Attribution (Core Workspace) */}
        <section className="pacta-expense-col pacta-expense-col--attribution" aria-label="费用归属">
          <div className="pacta-expense-col__head">
            <strong>
              {selectedOrders.length > 0
                ? `费用归属（已选 ${selectedOrders.length} 笔订单 · 自动按吨分摊）`
                : `费用归属（已选 ${attribution.effectiveContractIds.length} 份合同${
                    isEdit && editingExpense?.allocationScope === 'contract_only'
                      ? ' · 合同级费用'
                      : ' · 选订单后自动切入按单分摊'
                  }）`}
            </strong>
          </div>

          {selectedTreeGroups.contractGroups.length > 0 || selectedTreeGroups.standaloneOrders.length > 0 ? (
            <div className="pacta-invoice-selected-tree pacta-expense-selected-tree" aria-label="已选费用归属对象">
              {selectedTreeGroups.contractGroups.map((group) => {
                const expanded = expandedSelectedContracts.has(group.contractId)
                const canExpand = !readOnly && canPickOrders && group.allOrders.length > 0
                return (
                  <div key={group.contractId} className="pacta-invoice-tree-group">
                    <div className="pacta-invoice-tree-group__head">
                      <div className="pacta-invoice-tree-group__identity">
                        <span className="pacta-invoice-kind-tag">合同</span>
                        <span className="pacta-cell-primary pacta-row-code">{`${group.code} · ${group.title}`}</span>
                        <span
                          className={`pacta-invoice-deal-tag${
                            group.dealName ? '' : ' pacta-invoice-deal-tag--muted'
                          }`}
                        >
                          {group.dealName ? `归组 · ${group.dealName}` : '未归组'}
                        </span>
                        {group.isWholeContract ? <MicroStatus tone="info">整份合同</MicroStatus> : null}
                      </div>
                      <div className="pacta-invoice-tree-group__actions">
                        {canExpand ? (
                          <TextAction
                            icon={
                              expanded ? (
                                <ChevronDown size={13} aria-hidden="true" />
                              ) : (
                                <ChevronRight size={13} aria-hidden="true" />
                              )
                            }
                            onClick={() => toggleExpandSelectedContract(group.contractId)}
                          >
                            {expanded ? '收起订单' : `展开订单 (${group.allOrders.length})`}
                          </TextAction>
                        ) : null}
                        {!readOnly ? (
                          <button
                            type="button"
                            className="pacta-invoice-chip__remove"
                            aria-label={`移除关联合同 ${group.code}`}
                            onClick={() => toggleContract(group.contractId)}
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {group.selectedOrders.length > 0 ? (
                      <div className="pacta-invoice-tree-children" aria-label={`合同 ${group.code} 旗下已选订单`}>
                        {group.selectedOrders.map((ord) => (
                          <span key={ord.fulfillmentLineId} className="pacta-contract-chip pacta-invoice-chip">
                            <span>
                              订单 {ord.batchCode} · {ord.productName}（{formatOrderTonLabel(ord)}）
                            </span>
                            {!readOnly && !(isEdit && selectedLineIds.length <= 1) ? (
                              <button
                                type="button"
                                className="pacta-invoice-chip__remove"
                                aria-label={`移除订单 ${ord.batchCode}`}
                                onClick={() => toggleOrderLine(ord.fulfillmentLineId)}
                              >
                                <X size={12} aria-hidden="true" />
                              </button>
                            ) : null}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    {expanded && canExpand ? (
                      <div className="pacta-invoice-tree-expand-list" aria-label={`勾选合同 ${group.code} 名下订单`}>
                        {group.allOrders.map((ord) => {
                          const checked = selectedLineIds.includes(ord.fulfillmentLineId)
                          return (
                            <Checkbox
                              key={ord.fulfillmentLineId}
                              ariaLabel={`勾选合同内订单 ${ord.batchCode} ${ord.productName}`}
                              checked={checked}
                              disabled={isEdit && checked && selectedLineIds.length <= 1}
                              size="compact"
                              onCheckedChange={() => toggleOrderLine(ord.fulfillmentLineId)}
                            >
                              <span className="pacta-invoice-link-item__top">
                                <span className="pacta-row-code">{ord.batchCode}</span>
                                <span>
                                  {ord.productName}（{formatOrderTonLabel(ord)}）
                                </span>
                                {ord.orderDate ? <span className="pacta-cell-secondary">· {ord.orderDate}</span> : null}
                              </span>
                            </Checkbox>
                          )
                        })}
                      </div>
                    ) : null}
                  </div>
                )
              })}

              {selectedTreeGroups.standaloneOrders.length > 0 ? (
                <div className="pacta-invoice-selected-chips" aria-label="未关联合同的已选订单">
                  {selectedTreeGroups.standaloneOrders.map((o) => (
                    <span key={o.fulfillmentLineId} className="pacta-contract-chip pacta-invoice-chip">
                      <span>
                        订单 {o.batchCode} · {o.productName}（{formatOrderTonLabel(o)} · 未归属合同）
                      </span>
                      {!readOnly && !(isEdit && selectedLineIds.length <= 1) ? (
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
            </div>
          ) : null}

          {/* Real-time read-only derivation summary */}
          {attribution.contracts.length > 0 || attribution.isLegacyDealOnly ? (
            <div className="pacta-expense-derived-summary" aria-label="自动归属推导">
              {attribution.contracts.length > 0 ? (
                <div className="pacta-expense-derived-summary__row">
                  <span className="pacta-expense-derived-summary__label">
                    {selectedOrders.length > 0 ? '自动关联合同：' : '已关联合同：'}
                  </span>
                  <span className="pacta-cell-primary">
                    {attribution.contracts.map((c) => c.code).join('、')}
                  </span>
                </div>
              ) : null}
              <div className="pacta-expense-derived-summary__row">
                <span className="pacta-expense-derived-summary__label">所属合同归组：</span>
                {attribution.isLegacyDealOnly ? (
                  <span className="pacta-invoice-deal-tag">
                    {`历史仅挂归组（只读兼容）：${editingExpense?.dealName || editingExpense?.dealId}`}
                  </span>
                ) : (
                  <>
                    {attribution.deals.map((d) => (
                      <span key={d.dealId} className="pacta-invoice-deal-tag">
                        {d.dealName}
                      </span>
                    ))}
                    {attribution.hasUngrouped ? (
                      <span className="pacta-invoice-deal-tag pacta-invoice-deal-tag--muted">未归组</span>
                    ) : null}
                    {attribution.deals.length > 1 ? (
                      <span className="pacta-cell-secondary">
                        跨 {attribution.deals.length} 个归组拼单，将按各订单/合同分别汇总至所属归组
                      </span>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          ) : null}

          {!readOnly ? (
            <div className="pacta-expense-inline-picker">
              <SearchField
                ariaLabel="搜索关联合同或订单"
                clearable
                value={linkQuery}
                onValueChange={setLinkQuery}
                placeholder={
                  canPickOrders
                    ? '搜合同 FC-、订单 PD-、车次 PV-、产品、往来方或归组（支持拼音首字母）…'
                    : '搜合同 FC-、合同名称、往来方或合同归组…'
                }
              />

              <div className="pacta-expense-inline-candidates" role="region" aria-label="合同与订单联想候选">
                <div className="pacta-expense-inline-candidates__head">
                  <span className="pacta-cell-secondary">
                    {canPickOrders
                      ? `匹配 ${matchedContracts.length} 份合同 · ${matchedOrders.length} 笔订单（选订单自动带出合同与归组）`
                      : `匹配 ${matchedContracts.length} 份合同（合同级费用仅可调整关联合同）`}
                  </span>
                </div>

                <ScrollArea
                  className="pacta-expense-inline-scroll"
                  viewportClassName="pacta-expense-inline-scroll__viewport"
                >
                  {matchedContracts.length === 0 && matchedOrders.length === 0 ? (
                    <div className="pacta-invoice-link-empty">
                      <FileText size={16} aria-hidden="true" />
                      <span>没有匹配的活跃合同或订单明细</span>
                    </div>
                  ) : (
                    <div className="pacta-invoice-dropdown__sections">
                      {matchedContracts.length > 0 ? (
                        <div className="pacta-invoice-dropdown__section">
                          <div className="pacta-invoice-dropdown__section-title">
                            {canPickOrders
                              ? '合同（可直接整份关联，或展开选订单）'
                              : '合同（勾选自动带出所属合同归组）'}
                          </div>
                          <ul className="pacta-invoice-link-list" role="list">
                            {matchedContracts.map((c) => {
                              const checked = selectedContractIds.includes(c.contractId)
                              const contractOrders = canPickOrders ? (ordersByContractId.get(c.contractId) ?? []) : []
                              const expanded = expandedDropdownContracts.has(c.contractId)
                              const cDealLabel = (c.dealName?.trim() || c.dealCode) ?? null
                              return (
                                <li key={c.contractId} className="pacta-invoice-link-item">
                                  <div className="pacta-invoice-contract-option-row">
                                    <Checkbox
                                      ariaLabel={`选择合同 ${c.code} ${c.title}`}
                                      checked={checked}
                                      onCheckedChange={() => toggleContract(c.contractId)}
                                    >
                                      <span className="pacta-invoice-link-item__content">
                                        <span className="pacta-invoice-link-item__top">
                                          <span className="pacta-row-code">{c.code}</span>
                                          <span className="pacta-cell-primary">{c.title}</span>
                                          <span
                                            className={`pacta-invoice-deal-tag${
                                              cDealLabel ? '' : ' pacta-invoice-deal-tag--muted'
                                            }`}
                                          >
                                            {cDealLabel ?? '未归组'}
                                          </span>
                                        </span>
                                        <span className="pacta-cell-secondary">
                                          {[
                                            c.counterpartyEntityNames.join('、'),
                                            contractOrders.length > 0 ? `${contractOrders.length} 笔订单` : '',
                                          ]
                                            .filter(Boolean)
                                            .join(' · ') || '暂无往来方信息'}
                                        </span>
                                      </span>
                                    </Checkbox>
                                    {contractOrders.length > 0 ? (
                                      <TextAction
                                        icon={
                                          expanded ? (
                                            <ChevronDown size={13} aria-hidden="true" />
                                          ) : (
                                            <ChevronRight size={13} aria-hidden="true" />
                                          )
                                        }
                                        onClick={() => toggleExpandDropdownContract(c.contractId)}
                                      >
                                        {expanded ? '收起' : `展开订单 (${contractOrders.length})`}
                                      </TextAction>
                                    ) : null}
                                  </div>

                                  {expanded && contractOrders.length > 0 ? (
                                    <div className="pacta-invoice-tree-expand-list">
                                      {contractOrders.map((ord) => {
                                        const ordChecked = selectedLineIds.includes(ord.fulfillmentLineId)
                                        return (
                                          <Checkbox
                                            key={`${c.contractId}:${ord.fulfillmentLineId}`}
                                            ariaLabel={`选择订单 ${ord.batchCode} ${ord.productName}`}
                                            checked={ordChecked}
                                            disabled={isEdit && ordChecked && selectedLineIds.length <= 1}
                                            size="compact"
                                            onCheckedChange={() => toggleOrderLine(ord.fulfillmentLineId)}
                                          >
                                            <span className="pacta-invoice-link-item__top">
                                              <span className="pacta-row-code">{ord.batchCode}</span>
                                              <span>
                                                {ord.productName}（{formatOrderTonLabel(ord)}）
                                              </span>
                                              {ord.orderDate ? (
                                                <span className="pacta-cell-secondary">· {ord.orderDate}</span>
                                              ) : null}
                                            </span>
                                          </Checkbox>
                                        )
                                      })}
                                    </div>
                                  ) : null}
                                </li>
                              )
                            })}
                          </ul>
                        </div>
                      ) : null}

                      {canPickOrders && matchedOrders.length > 0 ? (
                        <div className="pacta-invoice-dropdown__section">
                          <div className="pacta-invoice-dropdown__section-title">
                            订单明细（勾选自动带出所属合同与归组）
                          </div>
                          <ul className="pacta-invoice-link-list" role="list">
                            {matchedOrders.map((c) => {
                              const checked = selectedLineIds.includes(c.fulfillmentLineId)
                              const orderDealNames = [
                                ...new Set(
                                  c.contracts
                                    .map((ct) => {
                                      const summary = contractById.get(ct.folioContractId)
                                      return (summary?.dealName?.trim() || summary?.dealCode) ?? null
                                    })
                                    .filter((v): v is string => Boolean(v)),
                                ),
                              ]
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
                                        <span className="pacta-cell-primary">
                                          {c.productName}（{formatOrderTonLabel(c)}）
                                        </span>
                                        {orderDealNames.length > 0 ? (
                                          <span className="pacta-invoice-deal-tag">
                                            {orderDealNames.join(' / ')}
                                          </span>
                                        ) : (
                                          <span className="pacta-invoice-deal-tag pacta-invoice-deal-tag--muted">
                                            未归组
                                          </span>
                                        )}
                                      </span>
                                      <span className="pacta-cell-secondary">
                                        {[
                                          c.vehicleCode
                                            ? `${c.vehicleCode}${c.vehicleNumber ? `·${c.vehicleNumber}` : ''}`
                                            : null,
                                          c.contracts.map((ct) => ct.contractCode).join(' / ') || '未关联合同',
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
                        </div>
                      ) : null}
                    </div>
                  )}
                </ScrollArea>
              </div>
            </div>
          ) : null}
        </section>

        {/* Right Column: Amount, Dates & Live Allocation */}
        <section className="pacta-expense-col pacta-expense-col--amount" aria-label="金额、日期与分摊">
          <div className="pacta-expense-col__head">
            <strong>金额、日期与分摊</strong>
          </div>

          <div className="pacta-expense-form-stack">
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

            <div className="pacta-expense-pair-grid">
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
            </div>

            <div className="pacta-expense-pair-grid">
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
            </div>

            <div className="pacta-expense-pair-grid">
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
            </div>
          </div>

          {isOrderAllocated && selectedOrders.length > 0 ? (
            <div className="pacta-expense-alloc-panel">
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

              <ScrollArea
                className="pacta-expense-alloc-scroll"
                viewportClassName="pacta-expense-alloc-scroll__viewport"
              >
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
              </ScrollArea>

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
                    <div className="pacta-expense-pair-grid">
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
                    </div>
                  ) : null}
                </div>
              </details>
            </div>
          ) : (
            <div className="pacta-expense-contract-hint" role="status">
              <MicroStatus tone="info">合同级费用</MicroStatus>
              <span className="pacta-cell-secondary">
                {isEdit && editingExpense?.allocationScope === 'contract_only'
                  ? '当前按合同级费用归属所选合同，不按订单明细拆分分摊。'
                  : '当前按合同级费用登记；在中栏勾选具体订单后将自动按吨分摊。'}
              </span>
            </div>
          )}
        </section>
      </div>

      <ModalActions>
        <Button onClick={onClose}>{readOnly ? '关闭' : '取消'}</Button>
        {!readOnly ? (
          <Button variant="primary" loading={saving} onClick={() => void handleSubmit()}>
            {isEdit ? '保存修改' : isOrderAllocated ? '保存并按单分摊' : '保存业务费用'}
          </Button>
        ) : null}
      </ModalActions>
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
