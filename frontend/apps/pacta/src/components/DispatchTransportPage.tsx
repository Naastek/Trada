import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Download, FileText, Layers, Plus, RefreshCw, Sparkles, Trash2, Truck, Zap } from 'lucide-react'
import type {
  ExportDocumentSide,
  ResolvedDocumentDraft,
  SignatureLayer,
  SignatureLayerState,
} from '@trada/formdesk-domain/types'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, NumericField, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, InlineStatus, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Page } from '@trada/ui/surfaces'
import { DataTableColumnGroup, TableEmptyState, TableToolbar, type DataTableColumnSpec } from '@trada/ui/table'
import { DocumentPreview, type PreviewFieldValues, type SignatureLayerSelection } from '../../../../integrations/logisticsDocumentPreview'
import { api, ApiError, toast } from '../api'
import {
  buildDraftFormValuesFromDispatch,
  formatContractNumbersForBatch,
  parseFleetTextToVehicles,
  todayDateString,
  type LineDispatchDraftRow,
  type VehicleDraftRow,
} from '../draftBuilder'
import type {
  PactaCatalog,
  PactaContractSummary,
  PactaDispatchBatch,
  PactaDispatchLine,
  PactaShipFromWarehouseKind,
  PactaUserProfile,
} from '../types'

type StageFilter = 'pending_pickup' | 'in_transit' | 'received' | 'all'

const WAREHOUSE_KIND_OPTIONS: Array<{ value: PactaShipFromWarehouseKind; label: string }> = [
  { value: 'xsy_port_warehouse', label: '星双耀港口大仓' },
  { value: 'supplier_factory', label: '上游工厂直发' },
  { value: 'external_other', label: '其他外部仓库' },
]

const DISPATCH_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'batch', width: 'identity', minWidth: 168 },
  { key: 'contracts', width: 'content', minWidth: 150 },
  { key: 'customerProduct', width: 'wide-content', minWidth: 184 },
  { key: 'quantities', width: 'quantity', minWidth: 132 },
  { key: 'warehouses', width: 'content', minWidth: 156 },
  { key: 'vehicles', width: 'content', minWidth: 140 },
  { key: 'dates', width: 'date', minWidth: 120 },
  { key: 'documents', width: 'status', minWidth: 72 },
  { key: 'actions', width: 'wide-actions', minWidth: 196 },
]

function emptyPreviewFieldValues(): PreviewFieldValues {
  return {
    serviceCompanyId: '',
    customerId: '',
    productId: '',
    upstreamCompanyName: '',
    pickupWarehouseName: '',
    originName: '',
    destinationName: '',
    receiverWarehouseName: '',
    receiverName: '',
    receiverPhone: '',
    receiverAddress: '',
    pickupDate: '',
    shippingDate: '',
    arrivalDate: '',
    fillDate: '',
    pickupTonnage: '',
    deliveryTonnage: '',
    pickupQuantity: '',
    deliveryQuantity: '',
    shipmentQuantity: '',
    batch: '',
    upstreamContractNumber: '',
    downstreamContractNumber: '',
    customerReceivingTime: '',
    vehicleNumber: '',
    vehicleType: '',
    driverName: '',
    driverPhone: '',
    driverIdCard: '',
    pickupNotes: '',
    deliveryNotes: '',
  }
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function DispatchTransportPage({
  catalog,
  preferences,
  initialBatchId,
  onClearInitialBatchId,
  onOpenVehicleFreight,
  onOpenVariances,
  onDataChanged,
}: {
  catalog: PactaCatalog
  preferences: PactaUserProfile | null
  initialBatchId: string | null
  onClearInitialBatchId: () => void
  onOpenVehicleFreight?: (vehicleGroupId: string) => void
  onOpenVariances?: () => void
  onDataChanged: () => void
}) {
  const [stage, setStage] = useState<StageFilter>('pending_pickup')
  const [search, setSearch] = useState('')
  const [batches, setBatches] = useState<PactaDispatchBatch[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([])

  // Active Dispatch & Document Studio state
  const [studioBatch, setStudioBatch] = useState<PactaDispatchBatch | null>(null)
  const [mergeBatchIds, setMergeBatchIds] = useState<string[]>([])
  const [rawFleetText, setRawFleetText] = useState('')
  const [pickupServiceEntityId, setPickupServiceEntityId] = useState('')
  const [deliveryServiceEntityId, setDeliveryServiceEntityId] = useState('')
  const [pickupStampEnabled, setPickupStampEnabled] = useState(true)
  const [deliveryStampEnabled, setDeliveryStampEnabled] = useState(true)
  const [shipFromWarehouseId, setShipFromWarehouseId] = useState('')
  const [shipFromWarehouseKind, setShipFromWarehouseKind] = useState<PactaShipFromWarehouseKind>('xsy_port_warehouse')
  const [shipFromWarehouseRaw, setShipFromWarehouseRaw] = useState('')
  const [shipToLocationId, setShipToLocationId] = useState('')
  const [destinationCity, setDestinationCity] = useState('')
  const [receiverName, setReceiverName] = useState('')
  const [receiverPhone, setReceiverPhone] = useState('')
  const [receiverAddress, setReceiverAddress] = useState('')
  const [customerReceivingTime, setCustomerReceivingTime] = useState('')
  const [fillDate, setFillDate] = useState(todayDateString())
  const [pickupDate, setPickupDate] = useState(todayDateString())
  const [shippingDate, setShippingDate] = useState(todayDateString())
  const [arrivalDate, setArrivalDate] = useState('')
  const [vehicles, setVehicles] = useState<VehicleDraftRow[]>([])
  const [linesDraft, setLinesDraft] = useState<LineDispatchDraftRow[]>([])
  const [signatureLayers, setSignatureLayers] = useState<SignatureLayerState>({ pickup: [], delivery: [] })
  const [selectedLayer, setSelectedLayer] = useState<SignatureLayerSelection | null>(null)
  const [previewSide, setPreviewSide] = useState<ExportDocumentSide>('pickup')
  const [resolvedPreview, setResolvedPreview] = useState<ResolvedDocumentDraft | null>(null)
  const [savingDispatch, setSavingDispatch] = useState(false)
  const [exportingSide, setExportingSide] = useState<ExportDocumentSide | null>(null)
  const [studioError, setStudioError] = useState('')

  // Receipt Confirmation Modal state
  const [receiptTarget, setReceiptTarget] = useState<{ batch: PactaDispatchBatch; line: PactaDispatchLine } | null>(null)
  const [receivedBoxQty, setReceivedBoxQty] = useState('')
  const [actualReceivedDate, setActualReceivedDate] = useState(todayDateString())
  const [varianceReason, setVarianceReason] = useState('')
  const [varianceDisposition, setVarianceDisposition] = useState<'keep_open' | 'close_as_fulfilled'>('keep_open')
  const [savingReceipt, setSavingReceipt] = useState(false)
  const [receiptError, setReceiptError] = useState('')

  // Urgent Quick-Order + Dispatch Modal state
  const [urgentModalOpen, setUrgentModalOpen] = useState(false)
  const [urgentContracts, setUrgentContracts] = useState<PactaContractSummary[]>([])
  const [urgentContractId, setUrgentContractId] = useState('')
  const [urgentProductId, setUrgentProductId] = useState('')
  const [urgentQty, setUrgentQty] = useState('')
  const [urgentSubmitting, setUrgentSubmitting] = useState(false)
  const [urgentError, setUrgentError] = useState('')

  const loadBatches = async () => {
    setLoading(true)
    setError('')
    try {
      const data = await api.listDispatches({ stage })
      setBatches(data.batches)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '加载提货运输台账失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadBatches()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage])

  const openStudioForBatch = (batch: PactaDispatchBatch, extraMergeBatches: PactaDispatchBatch[] = []) => {
    setStudioBatch(batch)
    setMergeBatchIds(extraMergeBatches.map((b) => b.id))
    setRawFleetText('')
    setStudioError('')
    setPreviewSide('pickup')
    setSignatureLayers({ pickup: [], delivery: [] })
    setSelectedLayer(null)

    const defaultSvc = catalog.serviceCompanies[0]?.id ?? ''
    setPickupServiceEntityId(batch.pickupServiceEntityId || defaultSvc)
    setDeliveryServiceEntityId(batch.deliveryServiceEntityId || defaultSvc)
    setPickupStampEnabled(true)
    setDeliveryStampEnabled(true)
    setShipFromWarehouseId(batch.shipFromWarehouseId || preferences?.favoriteWarehouseIds?.[0] || '')
    setShipFromWarehouseKind(batch.shipFromWarehouseKind || 'xsy_port_warehouse')
    setShipFromWarehouseRaw(batch.shipFromWarehouseRaw || '')
    setShipToLocationId(batch.shipToLocationId || '')
    setDestinationCity(batch.destinationCity || '')
    setReceiverName(batch.receiverName || '')
    setReceiverPhone(batch.receiverPhone || '')
    setReceiverAddress(batch.receiverAddress || '')
    setCustomerReceivingTime(batch.customerReceivingTime || '')
    setFillDate(batch.fillDate || todayDateString())
    setPickupDate(batch.pickupDate || todayDateString())
    setShippingDate(batch.shippingDate || todayDateString())
    setArrivalDate(batch.arrivalDate || '')

    const initialVehicles: VehicleDraftRow[] =
      batch.vehicles.length > 0
        ? batch.vehicles.map((v, idx) => ({
            vehicleKey: v.vehicleKey || `vehicle-${idx + 1}`,
            vehicleNumber: v.vehicleNumber || '',
            vehicleType: v.vehicleType || '',
            driverName: v.driverName || '',
            driverPhone: v.driverPhone || '',
            driverIdCard: v.driverIdCard || '',
            externalSharedTonnage: v.externalSharedTonnage != null ? String(v.externalSharedTonnage) : '',
            externalTonnageNote: v.externalTonnageNote || '',
          }))
        : [
            {
              vehicleKey: 'vehicle-1',
              vehicleNumber: '',
              vehicleType: '',
              driverName: '',
              driverPhone: '',
              driverIdCard: '',
              externalSharedTonnage: '',
              externalTonnageNote: '',
            },
          ]
    setVehicles(initialVehicles)

    const combinedLines = [...batch.lines, ...extraMergeBatches.flatMap((b) => b.lines)]
    setLinesDraft(
      combinedLines.map((line) => {
        const vIdx = Math.max(
          0,
          batch.vehicles.findIndex((v) => v.id === line.vehicleGroupId),
        )
        return {
          fulfillmentLineId: line.id,
          productId: line.productId,
          productName: line.productName,
          productSpec: line.productSpec,
          packageUnit: line.packageUnit,
          unitWeightKg: line.unitWeightKg,
          orderedBoxQty: line.orderedBoxQty,
          vehicleIndex: vIdx,
          pickupBoxQty: String(line.pickupBoxQty ?? line.orderedBoxQty),
          batchText: line.batchText || '',
          pickupNotes: line.pickupNotes || '',
          deliveryNotes: line.deliveryNotes || '',
        }
      }),
    )
  }

  // Deep-link from ContractsOrdersPage -> open specific batch directly in studio
  useEffect(() => {
    if (!initialBatchId) return
    void api
      .getDispatch(initialBatchId)
      .then((res) => {
        openStudioForBatch(res.batch)
        onClearInitialBatchId()
      })
      .catch(() => {
        onClearInitialBatchId()
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialBatchId])

  const currentDraftValues = useMemo(() => {
    if (!studioBatch) return null
    return buildDraftFormValuesFromDispatch({
      batch: studioBatch,
      catalog,
      pickupServiceEntityId,
      deliveryServiceEntityId,
      pickupStampEnabled,
      deliveryStampEnabled,
      shipFromWarehouseId,
      shipFromWarehouseRaw,
      shipToLocationId,
      destinationCity,
      receiverName,
      receiverPhone,
      receiverAddress,
      customerReceivingTime,
      fillDate,
      pickupDate,
      shippingDate,
      arrivalDate,
      vehicles,
      lines: linesDraft,
    })
  }, [
    studioBatch,
    catalog,
    pickupServiceEntityId,
    deliveryServiceEntityId,
    pickupStampEnabled,
    deliveryStampEnabled,
    shipFromWarehouseId,
    shipFromWarehouseRaw,
    shipToLocationId,
    destinationCity,
    receiverName,
    receiverPhone,
    receiverAddress,
    customerReceivingTime,
    fillDate,
    pickupDate,
    shippingDate,
    arrivalDate,
    vehicles,
    linesDraft,
  ])

  // Live resolve A4 paper preview via backend @trada/formdesk-domain + folio.signing_assets
  useEffect(() => {
    if (!currentDraftValues) {
      setResolvedPreview(null)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void api
        .resolveDocument(currentDraftValues, signatureLayers)
        .then((resolved) => {
          if (!cancelled) {
            setResolvedPreview(resolved)
            setSignatureLayers((prev) =>
              prev.pickup.length === 0 && prev.delivery.length === 0
                ? resolved.pickupDocument.signatureLayers
                : prev,
            )
          }
        })
        .catch(() => {
          // Keep last preview on transient validation
        })
    }, 150)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [currentDraftValues, signatureLayers])

  const filteredBatches = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return batches
    return batches.filter((b) => {
      const hay = [
        b.code,
        b.customerGroupName,
        b.customerEntityName,
        b.receivingCompanyName,
        b.shipFromWarehouseName,
        b.shipToLocationName,
        b.destinationCity,
        ...b.vehicles.map((v) => `${v.code} ${v.vehicleNumber ?? ''} ${v.driverName ?? ''}`),
        ...b.lines.flatMap((l) => [
          l.productName,
          ...l.allocations.map((a) => `${a.contractCode} ${a.originalContractNumber ?? ''}`),
        ]),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [batches, search])

  const handleParseFleetText = () => {
    if (!rawFleetText.trim()) return
    const parsed = parseFleetTextToVehicles(rawFleetText)
    if (parsed.vehicles.length > 0) {
      setVehicles((prev) => {
        const first = prev[0] ?? parsed.vehicles[0]!
        const nextFirst: VehicleDraftRow = {
          ...first,
          vehicleNumber: parsed.vehicles[0]!.vehicleNumber || first.vehicleNumber,
          vehicleType: parsed.vehicles[0]!.vehicleType || first.vehicleType,
          driverName: parsed.vehicles[0]!.driverName || first.driverName,
          driverPhone: parsed.vehicles[0]!.driverPhone || first.driverPhone,
          driverIdCard: parsed.vehicles[0]!.driverIdCard || first.driverIdCard,
        }
        return [nextFirst, ...prev.slice(1)]
      })
    }
    if (parsed.pickupDate) {
      setPickupDate(parsed.pickupDate)
      setShippingDate(parsed.pickupDate)
    }
    if (parsed.arrivalDate) setArrivalDate(parsed.arrivalDate)
    if (parsed.batchText) {
      setLinesDraft((prev) => prev.map((l) => ({ ...l, batchText: l.batchText || parsed.batchText! })))
    }
    toast('已解析车队文本并填入车辆与日期')
  }

  const handleSplitLineToNewVehicle = (lineIndex: number) => {
    const target = linesDraft[lineIndex]
    if (!target) return
    const nextVehicleIndex = vehicles.length
    const halfA = Math.max(1, Math.floor(Number.parseInt(target.pickupBoxQty || String(target.orderedBoxQty), 10) / 2))
    const halfB = Math.max(1, Number.parseInt(target.pickupBoxQty || String(target.orderedBoxQty), 10) - halfA)
    setVehicles((prev) => [
      ...prev,
      {
        vehicleKey: `vehicle-${prev.length + 1}`,
        vehicleNumber: '',
        vehicleType: prev[0]?.vehicleType || '',
        driverName: '',
        driverPhone: '',
        driverIdCard: '',
        externalSharedTonnage: '',
        externalTonnageNote: '',
      },
    ])
    setLinesDraft((prev) => {
      const next = [...prev]
      next[lineIndex] = { ...target, pickupBoxQty: String(halfA) }
      next.splice(lineIndex + 1, 0, {
        ...target,
        vehicleIndex: nextVehicleIndex,
        pickupBoxQty: String(halfB),
      })
      return next
    })
  }

  const handleSaveDispatch = async (): Promise<PactaDispatchBatch | null> => {
    if (!studioBatch) return null
    setSavingDispatch(true)
    setStudioError('')
    try {
      // Detect lines that were split across multiple vehicles (same fulfillmentLineId appearing > 1 times)
      const byLineId = new Map<string, LineDispatchDraftRow[]>()
      for (const row of linesDraft) {
        const list = byLineId.get(row.fulfillmentLineId) ?? []
        list.push(row)
        byLineId.set(row.fulfillmentLineId, list)
      }

      const lineSplits: Array<{
        sourceLineId: string
        splits: Array<{ vehicleIndex: number; boxQty: number; batchText?: string | null; pickupNotes?: string | null; deliveryNotes?: string | null }>
      }> = []
      const splitLineIds = new Set<string>()

      for (const [lid, parts] of byLineId.entries()) {
        if (parts.length > 1) {
          splitLineIds.add(lid)
          lineSplits.push({
            sourceLineId: lid,
            splits: parts.map((p) => ({
              vehicleIndex: p.vehicleIndex,
              boxQty: Math.max(1, Number.parseInt(p.pickupBoxQty || '1', 10) || 1),
              batchText: p.batchText.trim() || null,
              pickupNotes: p.pickupNotes.trim() || null,
              deliveryNotes: p.deliveryNotes.trim() || null,
            })),
          })
        }
      }

      const vehiclePayloads = vehicles.map((v, vIdx) => ({
        vehicleKey: v.vehicleKey,
        vehicleNumber: v.vehicleNumber.trim() || null,
        vehicleType: v.vehicleType.trim() || null,
        driverName: v.driverName.trim() || null,
        driverPhone: v.driverPhone.trim() || null,
        driverIdCard: v.driverIdCard.trim() || null,
        externalSharedTonnage: v.externalSharedTonnage.trim() ? Number(v.externalSharedTonnage) : null,
        externalTonnageNote: v.externalTonnageNote.trim() || null,
        lineUpdates: linesDraft
          .filter((l) => l.vehicleIndex === vIdx && !splitLineIds.has(l.fulfillmentLineId))
          .map((l) => ({
            fulfillmentLineId: l.fulfillmentLineId,
            pickupBoxQty: Math.max(1, Number.parseInt(l.pickupBoxQty || String(l.orderedBoxQty), 10) || l.orderedBoxQty),
            batchText: l.batchText.trim() || null,
            pickupNotes: l.pickupNotes.trim() || null,
            deliveryNotes: l.deliveryNotes.trim() || null,
          })),
      }))

      const res = await api.assignDispatch(studioBatch.id, {
        fillDate: fillDate || null,
        pickupDate: pickupDate || null,
        shippingDate: shippingDate || null,
        arrivalDate: arrivalDate || null,
        pickupServiceEntityId: pickupServiceEntityId || null,
        deliveryServiceEntityId: deliveryServiceEntityId || null,
        shipFromWarehouseId: shipFromWarehouseId || null,
        shipFromWarehouseKind,
        shipFromWarehouseRaw: shipFromWarehouseRaw.trim() || null,
        shipToLocationId: shipToLocationId || null,
        destinationCity: destinationCity.trim() || null,
        receiverName: receiverName.trim() || null,
        receiverPhone: receiverPhone.trim() || null,
        receiverAddress: receiverAddress.trim() || null,
        customerReceivingTime: customerReceivingTime.trim() || null,
        vehicles: vehiclePayloads,
        mergeBatchIds,
        lineSplits,
      })

      setStudioBatch(res.batch)
      setMergeBatchIds([])
      setSelectedBatchIds([])
      toast(`已保存排车提货信息（${res.batch.code}），实时同步 Folio`)
      await loadBatches()
      onDataChanged()
      return res.batch
    } catch (cause) {
      setStudioError(cause instanceof ApiError ? cause.message : '保存排车失败')
      return null
    } finally {
      setSavingDispatch(false)
    }
  }

  const handleExportPdf = async (side: ExportDocumentSide) => {
    if (!studioBatch || !currentDraftValues) return
    setExportingSide(side)
    setStudioError('')
    try {
      // Persist dispatch state before exporting if still pending_pickup
      let activeBatch = studioBatch
      if (studioBatch.fulfillmentStatus === 'ordered' || studioBatch.fulfillmentStatus === 'draft') {
        const saved = await handleSaveDispatch()
        if (!saved) return
        activeBatch = saved
      }
      const { blob, filename } = await api.exportDocumentPdf(side, {
        dispatchBatchId: activeBatch.id,
        draft: currentDraftValues,
        signatureLayers,
      })
      triggerBlobDownload(blob, filename)
      toast(`已导出${side === 'pickup' ? '提货委托书' : '送货单'} PDF`)
      const refreshed = await api.getDispatch(activeBatch.id)
      setStudioBatch(refreshed.batch)
      await loadBatches()
      onDataChanged()
    } catch (cause) {
      setStudioError(cause instanceof ApiError ? cause.message : 'PDF 导出失败')
    } finally {
      setExportingSide(null)
    }
  }

  const handleQuickFullReceipt = async (batch: PactaDispatchBatch, line: PactaDispatchLine) => {
    try {
      await api.recordReceipt(line.id, {
        receivedBoxQty: line.orderedBoxQty,
        actualReceivedDate: todayDateString(),
        varianceDisposition: 'keep_open',
      })
      toast(`已确认足额实收 ${line.orderedBoxQty} ${line.packageUnit}（${batch.code}）`)
      await loadBatches()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '实收确认失败', 'error')
    }
  }

  const openVarianceReceiptModal = (batch: PactaDispatchBatch, line: PactaDispatchLine) => {
    setReceiptTarget({ batch, line })
    setReceivedBoxQty(String(line.receivedBoxQty ?? line.orderedBoxQty))
    setActualReceivedDate(batch.actualReceivedDate || todayDateString())
    setVarianceReason(line.varianceReason || '')
    setVarianceDisposition('keep_open')
    setReceiptError('')
  }

  const handleSubmitReceipt = async () => {
    if (!receiptTarget) return
    const qty = Number.parseInt(receivedBoxQty, 10)
    if (!Number.isInteger(qty) || qty < 0) {
      setReceiptError('实收箱数必须是非负整数')
      return
    }
    setSavingReceipt(true)
    setReceiptError('')
    try {
      await api.recordReceipt(receiptTarget.line.id, {
        receivedBoxQty: qty,
        actualReceivedDate: actualReceivedDate || todayDateString(),
        varianceReason: varianceReason.trim() || null,
        varianceDisposition,
      })
      toast(`已回填实收 ${qty} ${receiptTarget.line.packageUnit}，合同余量已实时更新`)
      setReceiptTarget(null)
      await loadBatches()
      onDataChanged()
    } catch (cause) {
      setReceiptError(cause instanceof ApiError ? cause.message : '实收回填失败')
    } finally {
      setSavingReceipt(false)
    }
  }

  const openUrgentModal = async () => {
    setUrgentModalOpen(true)
    setUrgentError('')
    setUrgentContractId('')
    setUrgentProductId('')
    setUrgentQty('')
    try {
      const data = await api.listContracts({ kind: 'sale', status: 'active' })
      setUrgentContracts(data.contracts)
      if (data.contracts[0]) {
        setUrgentContractId(data.contracts[0].contractId)
        setUrgentProductId(data.contracts[0].productProgress[0]?.productId ?? '')
      }
    } catch (cause) {
      setUrgentError(cause instanceof ApiError ? cause.message : '加载合同列表失败')
    }
  }

  const handleUrgentCreateAndOpenStudio = async () => {
    const qty = Number.parseInt(urgentQty, 10)
    if (!urgentContractId || !urgentProductId || !Number.isInteger(qty) || qty <= 0) {
      setUrgentError('请选择销售合同、产品并填写正整数箱数')
      return
    }
    const contract = urgentContracts.find((c) => c.contractId === urgentContractId)
    if (!contract) return
    const prod = contract.productProgress.find((p) => p.productId === urgentProductId)

    setUrgentSubmitting(true)
    setUrgentError('')
    try {
      const created = await api.createOrder({
        businessType: 'normal_trade',
        customerGroupId: contract.customerGroupId,
        customerEntityId: contract.counterpartyEntityIds[0] ?? null,
        receivingCompanyName: contract.counterpartyEntityNames[0] ?? null,
        pickupServiceEntityId: contract.ownEntityIds[0] ?? catalog.serviceCompanies[0]?.id ?? null,
        deliveryServiceEntityId: contract.ownEntityIds[0] ?? catalog.serviceCompanies[0]?.id ?? null,
        shipFromWarehouseId: preferences?.favoriteWarehouseIds?.[0] ?? catalog.shipFromWarehouses[0]?.id ?? null,
        orderDate: todayDateString(),
        rawDownstreamContractNumber: contract.originalContractNumber || contract.code,
        lines: [
          {
            productId: urgentProductId,
            packageUnit: prod?.packageUnit || '箱',
            unitWeightKg: prod?.unitWeightKg ?? null,
            orderedBoxQty: qty,
            allocations: [
              {
                contractDirection: 'sale',
                folioContractId: contract.contractId,
                allocatedOrderedBoxQty: qty,
              },
            ],
          },
        ],
      })
      setUrgentModalOpen(false)
      await loadBatches()
      onDataChanged()
      openStudioForBatch(created.batch)
      toast(`急单 ${created.batchCode} 已建单，请继续录入车辆并导出 PDF`)
    } catch (cause) {
      setUrgentError(cause instanceof ApiError ? cause.message : '急单创建失败')
    } finally {
      setUrgentSubmitting(false)
    }
  }

  const handleChangeSignatureLayer = (
    side: 'pickup' | 'delivery',
    id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) => {
    setSignatureLayers((prev) => ({
      ...prev,
      [side]: prev[side].map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)),
    }))
  }

  const pendingSelectedBatches = batches.filter(
    (b) => selectedBatchIds.includes(b.id) && (b.fulfillmentStatus === 'ordered' || b.fulfillmentStatus === 'draft'),
  )

  return (
    <Page
      title="提货与运输"
      action={
        <PageActions>
          {pendingSelectedBatches.length >= 2 ? (
            <Button
              variant="primary"
              icon={<Layers size={14} aria-hidden="true" />}
              onClick={() => openStudioForBatch(pendingSelectedBatches[0]!, pendingSelectedBatches.slice(1))}
            >
              拼车派单制单 ({pendingSelectedBatches.length})
            </Button>
          ) : null}
          <Button
            variant="primary"
            icon={<Zap size={14} aria-hidden="true" />}
            onClick={() => void openUrgentModal()}
          >
            急单连填直出
          </Button>
          <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadBatches()}>
            刷新
          </Button>
        </PageActions>
      }
    >
      <section className="panel">
        <TableToolbar
          label="筛选提货单据"
          summary={`共 ${filteredBatches.length} 笔履约批次`}
        >
          <SegmentedControl
            ariaLabel="履约阶段"
            value={stage}
            onChange={(v) => {
              setStage(v as StageFilter)
              setSelectedBatchIds([])
            }}
            options={[
              { value: 'pending_pickup', label: '待排车提货' },
              { value: 'in_transit', label: '在途待实收' },
              { value: 'received', label: '已实收' },
              { value: 'all', label: '全部' },
            ]}
          />
          <SearchField
            ariaLabel="搜索批次号、合同号、车牌、客户或产品"
            className="pacta-toolbar-search"
            placeholder="搜索批次、合同号、车牌、司机、产品..."
            value={search}
            onValueChange={setSearch}
          />
        </TableToolbar>

        {error ? (
          <ErrorState message={error} action={<Button onClick={() => void loadBatches()}>重试</Button>} />
        ) : null}
        {loading ? (
          <LoadingState message="正在加载提货与运输列表..." />
        ) : (
          <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
            <table className="trada-data-table trada-data-table--sticky-first-col">
              <DataTableColumnGroup columns={DISPATCH_TABLE_COLUMNS} stickyFirstColumn />
              <thead>
                <tr>
                  <th>批次号</th>
                  <th>关联合同</th>
                  <th>客户 / 产品</th>
                  <th className="pacta-num">订单 / 提货 / 实收</th>
                  <th>发货大仓 → 收货仓</th>
                  <th>车辆 / 司机</th>
                  <th>日期</th>
                  <th>单据</th>
                  <th className="pacta-actions-col">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredBatches.length === 0 ? (
                  <TableEmptyState colSpan={DISPATCH_TABLE_COLUMNS.length} title="当前阶段暂无履约订单" />
                ) : filteredBatches.map((batch) => {
                  const isPendingPickup = batch.fulfillmentStatus === 'ordered' || batch.fulfillmentStatus === 'draft'
                  const checked = selectedBatchIds.includes(batch.id)
                  const saleContracts = formatContractNumbersForBatch(batch, 'sale')
                  const purchaseContracts = formatContractNumbersForBatch(batch, 'purchase')
                  const primaryLine = batch.lines[0]

                  return (
                    <tr key={batch.id} className="pacta-row">
                      <td>
                        <div className="pacta-contract-cell">
                          {isPendingPickup ? (
                            <Checkbox
                              ariaLabel={`选择批次 ${batch.code} 参与拼车`}
                              checked={checked}
                              onCheckedChange={(next) =>
                                setSelectedBatchIds((prev) =>
                                  next ? [...prev, batch.id] : prev.filter((id) => id !== batch.id),
                                )
                              }
                            />
                          ) : null}
                          <div className="pacta-cell-stack">
                            <span className="pacta-row-code">{batch.code}</span>
                            <span
                              className={`pacta-badge ${
                                batch.fulfillmentStatus === 'received'
                                  ? 'pacta-badge--success'
                                  : batch.fulfillmentStatus === 'dispatched' || batch.fulfillmentStatus === 'partially_received'
                                    ? 'pacta-badge--purchase'
                                    : ''
                              }`}
                            >
                              {batch.fulfillmentStatus === 'received'
                                ? '已实收'
                                : batch.fulfillmentStatus === 'partially_received'
                                  ? '部分实收'
                                  : batch.fulfillmentStatus === 'dispatched'
                                    ? '已派车在途'
                                    : '待排车'}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="pacta-cell-stack">
                          {saleContracts ? <span>销：{saleContracts}</span> : null}
                          {purchaseContracts ? (
                            <span className="pacta-cell-secondary">采：{purchaseContracts}</span>
                          ) : null}
                          {!saleContracts && !purchaseContracts ? (
                            <span className="pacta-badge pacta-badge--warn">待归属</span>
                          ) : null}
                        </div>
                      </td>
                      <td>
                        <div className="pacta-cell-stack">
                          <span className="pacta-cell-primary">
                            {batch.receivingCompanyName || batch.customerEntityName || batch.customerGroupName || '—'}
                          </span>
                          <span className="pacta-cell-secondary">
                            {batch.lines.map((l) => `${l.productName} ×${l.orderedBoxQty}`).join('；')}
                          </span>
                        </div>
                      </td>
                      <td className="pacta-num">
                        {batch.lines.map((l) => (
                          <div key={l.id}>
                            {l.orderedBoxQty} / {l.pickupBoxQty ?? '—'} /{' '}
                            {l.receivedBoxQty != null ? (
                              <strong className={l.varianceBoxQty ? 'pacta-remaining-warn' : undefined}>
                                {l.receivedBoxQty}
                              </strong>
                            ) : (
                              '—'
                            )}
                          </div>
                        ))}
                      </td>
                      <td>
                        <div className="pacta-cell-stack">
                          <span>{batch.shipFromWarehouseName || '待定大仓'}</span>
                          <span className="pacta-cell-secondary">
                            → {batch.shipToLocationName || batch.destinationCity || '—'}
                          </span>
                        </div>
                      </td>
                      <td>
                        {batch.vehicles.length > 0 ? (
                          <div className="pacta-cell-stack">
                            {batch.vehicles.map((v) => (
                              <span key={v.id}>
                                {v.vehicleNumber || v.code} {v.driverName ? `· ${v.driverName}` : ''}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="pacta-cell-secondary">未排车</span>
                        )}
                      </td>
                      <td className="pacta-cell-secondary">
                        <div>提：{batch.pickupDate || '—'}</div>
                        <div>到：{batch.arrivalDate || '—'}</div>
                      </td>
                      <td>
                        <span className="pacta-cell-secondary">{batch.documents.length} 份</span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="pacta-row-actions">
                          {isPendingPickup ? (
                            <Button
                              variant="primary"
                              icon={<Truck size={14} aria-hidden="true" />}
                              onClick={() => openStudioForBatch(batch)}
                            >
                              排车制单
                            </Button>
                          ) : (
                            <>
                              {primaryLine && primaryLine.receiptStatus === 'pending_receipt' ? (
                                <>
                                  <Button
                                    variant="primary"
                                    icon={<CheckCircle2 size={14} aria-hidden="true" />}
                                    onClick={() => void handleQuickFullReceipt(batch, primaryLine)}
                                  >
                                    足额实收
                                  </Button>
                                  <Button onClick={() => openVarianceReceiptModal(batch, primaryLine)}>
                                    差异回填
                                  </Button>
                                </>
                              ) : null}
                              <TextAction
                                icon={<FileText size={13} aria-hidden="true" />}
                                onClick={() => openStudioForBatch(batch)}
                              >
                                制单预览
                              </TextAction>
                              {onOpenVehicleFreight && batch.vehicles[0]?.id ? (
                                <TextAction
                                  className="pacta-row-secondary-action"
                                  onClick={() => onOpenVehicleFreight(batch.vehicles[0]!.id)}
                                >
                                  记运费
                                </TextAction>
                              ) : null}
                              {onOpenVariances && batch.lines.some((l) => (l.varianceBoxQty ?? 0) > 0) ? (
                                <TextAction
                                  className="pacta-row-secondary-action"
                                  onClick={() => onOpenVariances()}
                                >
                                  处理货损
                                </TextAction>
                              ) : null}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ScrollArea>
        )}
      </section>

      {/* Dispatch, Transport & Document Preview Studio Modal */}
      <Modal
        open={Boolean(studioBatch)}
        onClose={() => setStudioBatch(null)}
        title={
          studioBatch
            ? `提货运输与制单导出 · ${studioBatch.code}${mergeBatchIds.length ? `（拼车 +${mergeBatchIds.length} 单）` : ''}`
            : '提货运输与制单导出'
        }
        mobilePresentation="sheet"
        className="modal-panel--wide"
      >
        {studioBatch ? (
          <div className="pacta-form-stack">
            {studioError ? <InlineStatus status="error" message={studioError} /> : null}

            <div className="pacta-studio">
              <div className="pacta-studio__form">
                <div className="pacta-studio__section">
                  <div className="pacta-studio__section-head">
                    <h3>车队文本快速解析</h3>
                    <Button
                      icon={<Sparkles size={13} aria-hidden="true" />}
                      onClick={handleParseFleetText}
                    >
                      解析填入
                    </Button>
                  </div>
                  <TextAreaField
                    label="粘贴车队微信文本"
                    value={rawFleetText}
                    onChange={setRawFleetText}
                    rows={2}
                    placeholder="粘贴车牌、车型、司机姓名/电话/身份证及提货日期..."
                  />
                </div>

                <div className="pacta-studio__section">
                  <div className="pacta-studio__section-head">
                    <h3>提货大仓、收货点与日期</h3>
                  </div>
                  <FormGrid>
                    <SelectField
                      label="提货发货大仓"
                      value={shipFromWarehouseId}
                      onChange={(id) => {
                        setShipFromWarehouseId(id)
                        const loc = catalog.locations.find((l) => l.id === id)
                        if (loc) setShipFromWarehouseKind(loc.locationKind)
                      }}
                      options={catalog.shipFromWarehouses.map((w) => ({ value: w.id, label: w.name }))}
                      emptyLabel="选择或手填发货大仓"
                    />
                    <SelectField
                      label="发货大仓性质"
                      value={shipFromWarehouseKind}
                      onChange={(v) => setShipFromWarehouseKind((v as PactaShipFromWarehouseKind) || 'external_other')}
                      options={WAREHOUSE_KIND_OPTIONS}
                      showEmptyOption={false}
                    />
                    <Field
                      label="发货大仓手填补充"
                      value={shipFromWarehouseRaw}
                      onChange={setShipFromWarehouseRaw}
                      placeholder="若主档暂无可补充名称"
                    />
                    <SelectField
                      label="客户收货仓 / DC"
                      value={shipToLocationId}
                      onChange={(id) => {
                        setShipToLocationId(id)
                        const loc = catalog.locations.find((l) => l.id === id)
                        if (loc) {
                          if (loc.region) setDestinationCity(loc.region)
                          if (loc.receiverName) setReceiverName(loc.receiverName)
                          if (loc.receiverPhone) setReceiverPhone(loc.receiverPhone)
                          if (loc.receiverAddress) setReceiverAddress(loc.receiverAddress)
                        }
                      }}
                      options={catalog.receivingWarehouses.map((w) => ({ value: w.id, label: w.name }))}
                      emptyLabel="请选择客户收货仓"
                    />
                    <Field label="送达城市" value={destinationCity} onChange={setDestinationCity} />
                    <Field label="收货人" value={receiverName} onChange={setReceiverName} />
                    <Field label="收货电话" value={receiverPhone} onChange={setReceiverPhone} />
                    <Field label="客户收货时间" value={customerReceivingTime} onChange={setCustomerReceivingTime} />
                    <Field label="提货日期" type="date" value={pickupDate} onChange={setPickupDate} />
                    <Field label="发货日期" type="date" value={shippingDate} onChange={setShippingDate} />
                    <Field label="预计到货日" type="date" value={arrivalDate} onChange={setArrivalDate} />
                    <Field label="填表日期" type="date" value={fillDate} onChange={setFillDate} />
                    <SelectField
                      label="提货单我方抬头"
                      value={pickupServiceEntityId}
                      onChange={setPickupServiceEntityId}
                      options={catalog.serviceCompanies.map((s) => ({ value: s.id, label: s.name }))}
                    />
                    <SelectField
                      label="送货单我方抬头"
                      value={deliveryServiceEntityId}
                      onChange={setDeliveryServiceEntityId}
                      options={catalog.serviceCompanies.map((s) => ({ value: s.id, label: s.name }))}
                    />
                  </FormGrid>
                  <Field label="详细收货地址" value={receiverAddress} onChange={setReceiverAddress} />
                  <div className="pacta-inline-actions">
                    <Checkbox checked={pickupStampEnabled} onCheckedChange={setPickupStampEnabled}>
                      提货单自动盖发运章
                    </Checkbox>
                    <Checkbox checked={deliveryStampEnabled} onCheckedChange={setDeliveryStampEnabled}>
                      送货单自动盖发运章
                    </Checkbox>
                  </div>
                </div>

                <div className="pacta-studio__section">
                  <div className="pacta-studio__section-head">
                    <h3>车辆与装车明细（支持一单拆多车）</h3>
                    <Button
                      icon={<Plus size={13} aria-hidden="true" />}
                      onClick={() =>
                        setVehicles((prev) => [
                          ...prev,
                          {
                            vehicleKey: `vehicle-${prev.length + 1}`,
                            vehicleNumber: '',
                            vehicleType: '',
                            driverName: '',
                            driverPhone: '',
                            driverIdCard: '',
                            externalSharedTonnage: '',
                            externalTonnageNote: '',
                          },
                        ])
                      }
                    >
                      增加车辆
                    </Button>
                  </div>

                  {vehicles.map((v, vIdx) => (
                    <div key={v.vehicleKey} className="pacta-vehicle-block">
                      <div className="pacta-studio__section-head">
                        <strong>第 {vIdx + 1} 车</strong>
                        {vehicles.length > 1 ? (
                          <TextAction
                            danger
                            icon={<Trash2 size={13} aria-hidden="true" />}
                            onClick={() => {
                              setVehicles((prev) => prev.filter((_, i) => i !== vIdx))
                              setLinesDraft((prev) =>
                                prev.map((l) => ({
                                  ...l,
                                  vehicleIndex: l.vehicleIndex === vIdx ? 0 : l.vehicleIndex > vIdx ? l.vehicleIndex - 1 : l.vehicleIndex,
                                })),
                              )
                            }}
                          >
                            移除车辆
                          </TextAction>
                        ) : null}
                      </div>
                      <FormGrid>
                        <Field
                          label="车牌号"
                          value={v.vehicleNumber}
                          onChange={(val) =>
                            setVehicles((prev) => prev.map((x, i) => (i === vIdx ? { ...x, vehicleNumber: val } : x)))
                          }
                          placeholder="如：沪A88888"
                        />
                        <Field
                          label="车型"
                          value={v.vehicleType}
                          onChange={(val) =>
                            setVehicles((prev) => prev.map((x, i) => (i === vIdx ? { ...x, vehicleType: val } : x)))
                          }
                          placeholder="如：9.6米冷藏"
                        />
                        <Field
                          label="司机姓名"
                          value={v.driverName}
                          onChange={(val) =>
                            setVehicles((prev) => prev.map((x, i) => (i === vIdx ? { ...x, driverName: val } : x)))
                          }
                        />
                        <Field
                          label="司机电话"
                          value={v.driverPhone}
                          onChange={(val) =>
                            setVehicles((prev) => prev.map((x, i) => (i === vIdx ? { ...x, driverPhone: val } : x)))
                          }
                        />
                        <Field
                          label="司机身份证（送货单自动脱敏）"
                          value={v.driverIdCard}
                          onChange={(val) =>
                            setVehicles((prev) => prev.map((x, i) => (i === vIdx ? { ...x, driverIdCard: val } : x)))
                          }
                        />
                        <NumericField
                          label="拼车表外吨数（可选）"
                          value={v.externalSharedTonnage}
                          onChange={(val) =>
                            setVehicles((prev) =>
                              prev.map((x, i) => (i === vIdx ? { ...x, externalSharedTonnage: val } : x)),
                            )
                          }
                          placeholder="如：8"
                        />
                      </FormGrid>
                    </div>
                  ))}

                  {linesDraft.map((line, lIdx) => (
                    <div key={`${line.fulfillmentLineId}-${lIdx}`} className="pacta-vehicle-block">
                      <div className="pacta-studio__section-head">
                        <strong>
                          {line.productName} {line.productSpec ? `(${line.productSpec})` : ''}
                        </strong>
                        <TextAction onClick={() => handleSplitLineToNewVehicle(lIdx)}>拆到新车</TextAction>
                      </div>
                      <FormGrid>
                        <SelectField
                          label="分配车辆"
                          value={String(line.vehicleIndex)}
                          onChange={(val) =>
                            setLinesDraft((prev) =>
                              prev.map((x, i) => (i === lIdx ? { ...x, vehicleIndex: Number(val) || 0 } : x)),
                            )
                          }
                          options={vehicles.map((v, i) => ({
                            value: String(i),
                            label: `第 ${i + 1} 车${v.vehicleNumber ? ` (${v.vehicleNumber})` : ''}`,
                          }))}
                          showEmptyOption={false}
                        />
                        <NumericField
                          label={`实装件数（${line.packageUnit}）`}
                          value={line.pickupBoxQty}
                          onChange={(val) =>
                            setLinesDraft((prev) => prev.map((x, i) => (i === lIdx ? { ...x, pickupBoxQty: val } : x)))
                          }
                        />
                        <Field
                          label="生产批次"
                          value={line.batchText}
                          onChange={(val) =>
                            setLinesDraft((prev) => prev.map((x, i) => (i === lIdx ? { ...x, batchText: val } : x)))
                          }
                        />
                        <Field
                          label="单据备注"
                          value={line.deliveryNotes}
                          onChange={(val) =>
                            setLinesDraft((prev) =>
                              prev.map((x, i) => (i === lIdx ? { ...x, deliveryNotes: val, pickupNotes: val } : x)),
                            )
                          }
                        />
                      </FormGrid>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pacta-studio__preview">
                <div className="pacta-studio__preview-bar">
                  <SegmentedControl
                    ariaLabel="预览单据类型"
                    value={previewSide}
                    onChange={(v) => setPreviewSide(v as ExportDocumentSide)}
                    options={[
                      { value: 'pickup', label: '提货委托书预览' },
                      { value: 'delivery', label: '送货单预览' },
                    ]}
                  />
                  <div className="pacta-inline-actions">
                    <Button
                      icon={<Download size={14} aria-hidden="true" />}
                      loading={exportingSide === 'pickup'}
                      onClick={() => void handleExportPdf('pickup')}
                    >
                      导出提货单 PDF
                    </Button>
                    <Button
                      variant="primary"
                      icon={<Download size={14} aria-hidden="true" />}
                      loading={exportingSide === 'delivery'}
                      onClick={() => void handleExportPdf('delivery')}
                    >
                      导出送货单 PDF
                    </Button>
                  </div>
                </div>

                <div className="pacta-studio__preview-canvas">
                  <DocumentPreview
                    draft={resolvedPreview}
                    editableField={null}
                    fieldOptions={{}}
                    fieldValues={emptyPreviewFieldValues()}
                    visibleSide={previewSide}
                    zoom="fit"
                    selectedSignatureLayer={selectedLayer}
                    onSelectSignatureLayer={setSelectedLayer}
                    onChangeSignatureLayer={handleChangeSignatureLayer}
                    onActivateField={() => undefined}
                    onChangeField={() => undefined}
                  />
                </div>
              </div>
            </div>

            <ModalActions>
              <Button onClick={() => setStudioBatch(null)}>关闭</Button>
              <Button variant="primary" loading={savingDispatch} onClick={() => void handleSaveDispatch()}>
                保存排车与提货信息
              </Button>
            </ModalActions>
          </div>
        ) : null}
      </Modal>

      {/* Receipt Confirmation Modal */}
      <Modal
        open={Boolean(receiptTarget)}
        onClose={() => setReceiptTarget(null)}
        title={receiptTarget ? `到货实收回填 · ${receiptTarget.batch.code}` : '到货实收回填'}
        mobilePresentation="sheet"
      >
        {receiptTarget ? (
          <div className="pacta-form-stack">
            <div className="pacta-summary-strip">
              <div className="pacta-summary-metric">
                <span>产品</span>
                <strong>{receiptTarget.line.productName}</strong>
              </div>
              <div className="pacta-summary-metric">
                <span>发运订单量</span>
                <strong>
                  {receiptTarget.line.orderedBoxQty} {receiptTarget.line.packageUnit}
                </strong>
              </div>
              <div className="pacta-summary-metric">
                <span>实际提货量</span>
                <strong>
                  {receiptTarget.line.pickupBoxQty ?? receiptTarget.line.orderedBoxQty} {receiptTarget.line.packageUnit}
                </strong>
              </div>
            </div>

            {receiptError ? <InlineStatus status="error" message={receiptError} /> : null}

            <FormGrid>
              <NumericField
                label={`客户实收数量（${receiptTarget.line.packageUnit}）`}
                value={receivedBoxQty}
                onChange={setReceivedBoxQty}
                required
              />
              <Field
                label="实际签收日期"
                type="date"
                value={actualReceivedDate}
                onChange={setActualReceivedDate}
              />
              <SelectField
                label="短少途损余量处理"
                value={varianceDisposition}
                onChange={(v) => setVarianceDisposition((v as 'keep_open' | 'close_as_fulfilled') || 'keep_open')}
                options={[
                  { value: 'keep_open', label: '按实收计履约，释放短少余量' },
                  { value: 'close_as_fulfilled', label: '不再补发，短少按已履约结清' },
                ]}
                showEmptyOption={false}
              />
            </FormGrid>

            <TextAreaField
              label="途损 / 差异原因说明"
              value={varianceReason}
              onChange={setVarianceReason}
              rows={2}
              placeholder="如：运输途中破损 1 箱（足额实收可留空）"
            />

            <ModalActions>
              <Button onClick={() => setReceiptTarget(null)}>取消</Button>
              <Button variant="primary" loading={savingReceipt} onClick={() => void handleSubmitReceipt()}>
                确认实收并同步合同余量
              </Button>
            </ModalActions>
          </div>
        ) : null}
      </Modal>

      {/* Urgent Quick-Order + Dispatch Modal */}
      <Modal
        open={urgentModalOpen}
        onClose={() => setUrgentModalOpen(false)}
        title="急单连填直出"
        mobilePresentation="sheet"
      >
        <div className="pacta-form-stack">
          {urgentError ? <InlineStatus status="error" message={urgentError} /> : null}
          <FormGrid>
            <SelectField
              label="销售合同"
              value={urgentContractId}
              onChange={(id) => {
                setUrgentContractId(id)
                const c = urgentContracts.find((x) => x.contractId === id)
                setUrgentProductId(c?.productProgress[0]?.productId ?? '')
              }}
              options={urgentContracts.map((c) => ({
                value: c.contractId,
                label: `${c.originalContractNumber || c.code} · ${c.counterpartyEntityNames[0] || c.title}`,
              }))}
              required
            />
            <SelectField
              label="产品"
              value={urgentProductId}
              onChange={setUrgentProductId}
              options={(urgentContracts.find((c) => c.contractId === urgentContractId)?.productProgress ?? []).map(
                (p) => ({
                  value: p.productId,
                  label: `${p.productName}${p.productSpec ? ` (${p.productSpec})` : ''}`,
                }),
              )}
              required
            />
            <NumericField label="订单箱数" value={urgentQty} onChange={setUrgentQty} required placeholder="输入箱数" />
          </FormGrid>
          <ModalActions>
            <Button onClick={() => setUrgentModalOpen(false)}>取消</Button>
            <Button
              variant="primary"
              loading={urgentSubmitting}
              onClick={() => void handleUrgentCreateAndOpenStudio()}
            >
              建单并进入排车制单
            </Button>
          </ModalActions>
        </div>
      </Modal>
    </Page>
  )
}
