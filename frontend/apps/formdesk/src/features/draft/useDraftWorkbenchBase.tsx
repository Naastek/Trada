import { useConfirmDialog } from '@trada/ui/surfaces'
import { normalizeBatchText } from "@trada/formdesk-domain/intake"
import type { ToastTone } from "@trada/ui/toast"
import { useEffect,useMemo,useRef,useState,type ReactNode } from "react"
import { resolveDocument } from "../../../shared/documentResolver"
import { applyCustomerServiceCompanyDefaults,calculateArrivalDate,createEmptyLineItem,DEFAULT_ARRIVAL_OFFSET_DAYS,receiverFields,syncReceiverFields,draftRequiresContract,findReceiverWarehouseMatch,getDraftAttentionMissingFields,getDraftExportMissingFields,readArrivalOffsetDays,syncDraftFromLineItems,syncReceiverWarehouseFromMasterData } from "../../../shared/draftModel"
import { getProductFormalName,getProductInternalName } from "../../../shared/productDisplay"
import { isFormDeskShippingStamp } from "../../../shared/signingLayers"
import type { BootstrapPayload,ContractRecord,DraftFormValues,DraftLineItem,ResolvedDocumentDraft,SignatureLayerState } from "../../../shared/types"
import { requestErrorMessage,requestJson } from "../../api/client"
import { type PreviewEditableField,type PreviewFieldOption,type PreviewFieldValues } from "../../components/DocumentPreview"
import { isPreferenceVisible,localPreferenceKeys,useMasterDataPreferences } from "../../components/masterDataPreferences"
import { canAccessFormDeskPermission,formatCustomerName,isSigningPresetVisibleForUser,sortContractsByAddedDateDesc,type DocumentSide } from "../../workspaceModel"
import { retainFolioSnapshots,selectedFolioSourceKeys,type CapturedFolioSnapshot } from "./draftFolioSnapshots"
import { type DraftInputSessionState } from "./draftSessionStorage"
import {
createEmptyRawInputs,
syncProductLineInRawInput,
vehicleKeyForLine,
type DraftVehicleGroup,
type RecognitionMode
} from "./rawInput"
type FieldHighlight = false | 'required' | 'optional'

type ProductSelectionScope = 'favorites' | 'all'

type RecognitionVehicleGroup = DraftVehicleGroup & { isPlaceholder: boolean }

const FOLIO_SOURCE_TABLE: Record<'customers' | 'serviceCompanies' | 'products', string> = {
  customers: 'customers',
  serviceCompanies: 'service_companies',
  products: 'products',
}

function filterContracts(
  contracts: ContractRecord[],
  targetType: 'upstream' | 'downstream',
): ContractRecord[] {
  return sortContractsByAddedDateDesc(
    contracts.filter(
      (contract) => contract.contractType === targetType || contract.contractType === 'general',
    ),
  )
}

export function useDraftWorkbenchBase({
  bootstrap: liveBootstrap,
  draft,
  draftInputSession,
  resolved: liveResolved,
  signatureLayers,
  onDraftChange,
  onDraftAutoSync,
  onDraftInputSessionChange,
  onBootstrapChange,
  onRawInputDirtyChange,
  onToast,
}: {
  notices?: ReactNode
  bootstrap: BootstrapPayload
  draft: DraftFormValues
  draftInputSession?: DraftInputSessionState
  resolved: ResolvedDocumentDraft
  signatureLayers: SignatureLayerState
  onDraftChange: (draft: DraftFormValues) => void
  onDraftAutoSync?: (draft: DraftFormValues) => void
  onDraftInputSessionChange?: (session: DraftInputSessionState) => void
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onDraftReset: () => void
  onRawInputDirtyChange?: (dirty: boolean) => void
  onSignatureLayersChange: (layers: SignatureLayerState) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const preferences = useMasterDataPreferences()
  const { confirm, confirmDialog } = useConfirmDialog()
  const [folioSnapshots, setFolioSnapshots] = useState<CapturedFolioSnapshot[]>([])
  const bootstrap = useMemo(() => {
    let masterData = liveBootstrap.masterData
    for (const snapshot of folioSnapshots) {
      const { sourceTable, sourceRecordId, fields } = snapshot
      const names = sourceTable === 'products' ? ['officialName', 'specification'] : ['name', 'shortName']
      const overlay = Object.fromEntries(names.filter(name => Object.hasOwn(fields, name)).map(name => [name, fields[name]]))
      if (sourceTable === 'products') {
        masterData = { ...masterData, products: masterData.products.map(record => record.id === sourceRecordId ? { ...record, ...overlay } : record) }
      } else if (sourceTable === 'customers') {
        masterData = { ...masterData, customers: masterData.customers.map(record => record.id === sourceRecordId ? { ...record, ...overlay } : record) }
      } else if (sourceTable === 'service_companies') {
        masterData = { ...masterData, serviceCompanies: masterData.serviceCompanies.map(record => record.id === sourceRecordId ? { ...record, ...overlay } : record) }
      }
    }
    return { ...liveBootstrap, masterData }
  }, [liveBootstrap, folioSnapshots])
  const resolved = useMemo(() => folioSnapshots.length ? resolveDocument(bootstrap, draft, signatureLayers) : liveResolved,
    [bootstrap, draft, signatureLayers, folioSnapshots.length, liveResolved])
  const [rawInputs, setRawInputs] = useState<string[]>(() => draftInputSession?.rawInputs ?? createEmptyRawInputs())
  const [vehicleRawInputs, setVehicleRawInputs] = useState<string[]>(() => draftInputSession?.vehicleRawInputs ?? createEmptyRawInputs())
  const [recognitionMode, setRecognitionMode] = useState<RecognitionMode>(() => draftInputSession?.recognitionMode ?? 'single')
  const [productSelectionScope, setProductSelectionScope] = useState<ProductSelectionScope>('favorites')
  const [isMultiLineMode, setIsMultiLineMode] = useState(() => draftInputSession?.isMultiLineMode ?? false)
  const [expandedLineItems, setExpandedLineItems] = useState<Set<number>>(() => new Set([0]))
  const [unrecognizedItems, setUnrecognizedItems] = useState<string[]>([])
  const [activePreviewField, setActivePreviewField] = useState<string | null>(null)
  const [signingTargetSide, setSigningTargetSide] = useState<DocumentSide>('pickup')
  const [selectedSignaturePresetId, setSelectedSignaturePresetId] = useState('')
  const [selectedStampPresetId, setSelectedStampPresetId] = useState('')
  const [selectedSignatureLayer, setSelectedSignatureLayer] = useState<{ side: DocumentSide; id: string } | null>(null)
  const [arrivalOffsetInput, setArrivalOffsetInput] = useState(String(DEFAULT_ARRIVAL_OFFSET_DAYS))
  const [isSummaryOpen, setIsSummaryOpen] = useState(false)
  const [isSigningOpen, setIsSigningOpen] = useState(false)
  const folioCaptureGenerations = useRef(new Map<string, number>())
  const [pendingFolioSnapshots, setPendingFolioSnapshots] = useState(0)
  const [folioSnapshotErrors, setFolioSnapshotErrors] = useState<Set<string>>(() => new Set())
  void onBootstrapChange
  const [summaryInitialFocus, setSummaryInitialFocus] = useState(false)
  const summaryTriggerRef = useRef<HTMLButtonElement>(null)
  const latestDraftRef = useRef(draft)
  const vehicleKeySequence = useRef(1)
  const isReadOnly = Boolean(preferences.readOnly)
  const arrivalOffsetDays = readArrivalOffsetDays(draft.pickupDate, draft.arrivalDate)
  const contractRequired = draftRequiresContract(draft, bootstrap.masterData.products)
  const missingFields = getDraftExportMissingFields(draft, bootstrap.masterData.products)
  const attentionMissingFields = getDraftAttentionMissingFields(draft, bootstrap.masterData.products)
  const exportBlockers = [
    ...(isReadOnly ? ['当前为只读模式'] : []),
    ...(!canAccessFormDeskPermission(bootstrap.currentUser, 'formdesk.document.exportPdf') ? ['当前账号没有单据导出权限'] : []),
    ...(pendingFolioSnapshots > 0 ? ['正在获取共同目录资料，请稍后重试'] : []),
    ...([...folioSnapshotErrors].some(key => selectedFolioSourceKeys(draft).has(key)) ? ['共同目录资料获取失败，请重新选择相关资料'] : []),
  ]
  const canExport = exportBlockers.length === 0 && missingFields.length === 0
  const highlightMissing = attentionMissingFields.length > 0
  const draftInfoPanelClassName = [
    'panel draft-info-panel',
    missingFields.length > 0
      ? 'panel--needs-attention'
      : highlightMissing
        ? 'panel--optional-attention'
        : '',
  ]
    .filter(Boolean)
    .join(' ')
  const hasMissingField = (label: string): FieldHighlight => {
    if (!highlightMissing) {
      return false
    }

    if (missingFields.includes(label)) {
      return 'required'
    }

    return attentionMissingFields.includes(label) ? 'optional' : false
  }
  const hasLineMissing = ['产品'].some((label) => hasMissingField(label))
  const vehicleGroups = useMemo(() => {
    const groups = new Map<string, { key: string; lineIndexes: number[] }>()
    draft.lineItems.forEach((item, index) => {
      const key = vehicleKeyForLine(item, index, recognitionMode)
      if (!key) return
      const current = groups.get(key) ?? { key, lineIndexes: [] }
      current.lineIndexes.push(index)
      groups.set(key, current)
    })
    return Array.from(groups.values())
  }, [draft.lineItems, recognitionMode])
  const recognitionSlotGroups = useMemo<RecognitionVehicleGroup[]>(() => {
    const actualGroups = vehicleGroups.map((group) => ({ ...group, isPlaceholder: false }))
    const assignedLineIndexes = new Set(actualGroups.flatMap((group) => group.lineIndexes))
    const placeholderGroups = draft.lineItems.flatMap((_, index) => (
      assignedLineIndexes.has(index)
        ? []
        : [{ key: `recognition-slot-${index}`, lineIndexes: [index], isPlaceholder: true }]
    ))

    return [...actualGroups, ...placeholderGroups]
      .sort((left, right) => (left.lineIndexes[0] ?? 0) - (right.lineIndexes[0] ?? 0))
  }, [draft.lineItems, vehicleGroups])
  const recognitionVehicleGroups = recognitionMode === 'single'
    ? recognitionSlotGroups.filter((group) => !group.isPlaceholder)
    : recognitionSlotGroups
  function visibleLocal<K extends keyof BootstrapPayload['masterData']>(resource: K): BootstrapPayload['masterData'][K] {
    if (preferences.showAll) return bootstrap.masterData[resource]
    return bootstrap.masterData[resource].filter(record => {
      const selected = resource === 'customers' ? record.id === draft.customerId
        : resource === 'serviceCompanies' ? [draft.serviceCompanyId, draft.pickupServiceCompanyId, draft.deliveryServiceCompanyId].includes(record.id)
        : resource === 'products' ? [draft.productId, ...draft.lineItems.map(item => item.productId)].includes(record.id)
        : resource === 'upstreamCompanies' ? 'name' in record && record.name === draft.upstreamCompanyName
        : resource === 'contracts' ? 'contractNumber' in record && [draft.upstreamContractNumber, draft.downstreamContractNumber].includes(record.contractNumber)
        : false
      return selected || isPreferenceVisible(preferences.hiddenKeys, resource, localPreferenceKeys(record.id))
    }) as BootstrapPayload['masterData'][K]
  }
  const upstreamContracts = filterContracts(visibleLocal('contracts'), 'upstream')
  const downstreamContracts = filterContracts(visibleLocal('contracts'), 'downstream')
  const favoriteProductIds = new Set(bootstrap.currentUser.favoriteProductIds ?? [])
  const selectedProductIds = new Set([draft.productId, ...draft.lineItems.map(item => item.productId)])
  function productNameForDraft(product: BootstrapPayload['masterData']['products'][number], products = bootstrap.masterData.products) {
    const name = getProductFormalName(product)
    const specification = product.specification.trim()
    const duplicateName = products.some(other => other.id !== product.id && getProductFormalName(other) === name)
    return duplicateName && name && specification ? `${name} ${specification}` : name
  }
  const selectableProductOptions = visibleLocal('products')
    .filter(product => preferences.showAll || productSelectionScope === 'all' || favoriteProductIds.size === 0 || favoriteProductIds.has(product.id) || selectedProductIds.has(product.id))
    .map(product => ({ value: product.id, label: getProductInternalName({ ...product, officialName: productNameForDraft(product) }) }))
  const selectedUpstreamCompany =
    bootstrap.masterData.upstreamCompanies.find((company) => company.name === draft.upstreamCompanyName) ??
    null
  const upstreamCompanySelectValue =
    selectedUpstreamCompany?.name ?? (draft.upstreamCompanyName ? '__current__' : '')
  const previewFieldValues = useMemo<PreviewFieldValues>(
    () => ({
      serviceCompanyId: draft.serviceCompanyId,
      customerId: draft.customerId,
      productId: draft.productId,
      upstreamCompanyName: draft.upstreamCompanyName,
      pickupWarehouseName: draft.pickupWarehouseName,
      originName: draft.originName,
      destinationName: draft.destinationName,
      receiverWarehouseName: draft.receiverWarehouseName,
      receiverName: draft.receiverName,
      receiverPhone: draft.receiverPhone,
      receiverAddress: draft.receiverAddress,
      pickupDate: draft.pickupDate,
      shippingDate: draft.shippingDate,
      arrivalDate: draft.arrivalDate,
      fillDate: draft.fillDate,
      pickupTonnage: draft.pickupTonnage,
      deliveryTonnage: draft.deliveryTonnage,
      pickupQuantity: draft.pickupQuantity,
      deliveryQuantity: draft.deliveryQuantity,
      shipmentQuantity: draft.shipmentQuantity,
      batch: draft.batch,
      upstreamContractNumber: draft.upstreamContractNumber,
      downstreamContractNumber: draft.downstreamContractNumber,
      customerReceivingTime: draft.customerReceivingTime,
      vehicleNumber: draft.vehicleNumber,
      vehicleType: draft.vehicleType,
      driverName: draft.driverName,
      driverPhone: draft.driverPhone,
      driverIdCard: draft.driverIdCard,
      pickupNotes: draft.pickupNotes,
      deliveryNotes: draft.deliveryNotes,
    }),
    [draft],
  )
  const signaturePresets = useMemo(
    () =>
      bootstrap.signingPresets.filter(
        (preset) => preset.kind === 'signature' && isSigningPresetVisibleForUser(preset, bootstrap.currentUser),
      ),
    [bootstrap.currentUser, bootstrap.signingPresets],
  )
  const signingTargetServiceCompanyId =
    signingTargetSide === 'pickup'
      ? draft.pickupServiceCompanyId || draft.serviceCompanyId
      : draft.deliveryServiceCompanyId || draft.serviceCompanyId
  const stampPresets = useMemo(
    () =>
      bootstrap.signingPresets.filter(
        (preset) =>
          isFormDeskShippingStamp(preset) &&
          preset.serviceCompanyId === signingTargetServiceCompanyId,
      ),
    [bootstrap.signingPresets, signingTargetServiceCompanyId],
  )
  const selectedLayer = selectedSignatureLayer
    ? signatureLayers[selectedSignatureLayer.side].find((layer) => layer.id === selectedSignatureLayer.id) ?? null
    : null
  const firstIncompleteField = missingFields.includes('合同编号')
    ? '合同编号'
    : missingFields[0] ?? attentionMissingFields[0] ?? null
  const draftCompletionPercent = canExport
    ? highlightMissing ? 92 : 100
    : Math.max(12, Math.round(100 - Math.min(missingFields.length * 9 + attentionMissingFields.length * 3, 88)))

  useEffect(() => {
    latestDraftRef.current = draft
  }, [draft])

  useEffect(() => {
    const defaultSignature = signaturePresets.find((preset) => preset.isDefault) ?? signaturePresets[0]
    const defaultStamp = stampPresets.find((preset) => preset.isDefault) ?? stampPresets[0]

    setSelectedSignaturePresetId((current) =>
      signaturePresets.some((preset) => preset.id === current) ? current : defaultSignature?.id ?? '',
    )
    setSelectedStampPresetId((current) =>
      stampPresets.some((preset) => preset.id === current) ? current : defaultStamp?.id ?? '',
    )
  }, [signaturePresets, stampPresets])

  useEffect(() => {
    const hasRawInputWork = rawInputs.some((value) => value.trim().length > 0) ||
      vehicleRawInputs.some((value) => value.trim().length > 0)

    onRawInputDirtyChange?.(hasRawInputWork)
  }, [onRawInputDirtyChange, rawInputs, vehicleRawInputs])

  useEffect(() => {
    onDraftInputSessionChange?.({
      rawInputs,
      vehicleRawInputs,
      recognitionMode,
      isMultiLineMode,
    })
  }, [isMultiLineMode, onDraftInputSessionChange, rawInputs, recognitionMode, vehicleRawInputs])

  useEffect(() => {
    setArrivalOffsetInput(String(arrivalOffsetDays))
  }, [arrivalOffsetDays])

  function applyArrivalOffsetDays(offsetDays: number) {
    if (isReadOnly) {
      return
    }

    const normalizedOffset = Number.isFinite(offsetDays)
      ? Math.trunc(offsetDays)
      : DEFAULT_ARRIVAL_OFFSET_DAYS

    setArrivalOffsetInput(String(normalizedOffset))
    onDraftChange(
      syncDraftFromLineItems(
        {
          ...draft,
          arrivalDate: calculateArrivalDate(draft.pickupDate, normalizedOffset),
        },
        bootstrap,
      ),
    )
  }

  function updateArrivalOffsetInput(value: string) {
    if (isReadOnly) {
      return
    }

    setArrivalOffsetInput(value)

    if (!value.trim()) {
      return
    }

    const parsed = Number.parseInt(value, 10)

    if (Number.isFinite(parsed)) {
      applyArrivalOffsetDays(parsed)
    }
  }

  function directFolioOptions(_resource?: string) {
    void _resource
    return [] as Array<{ value: string; label: string }>
  }
  const availableCustomerWarehouses = useMemo(() => {
    if (!draft.customerId || bootstrap.receivingRelationsError) return []
    const effective = bootstrapWithPreferences()
    const hidden = new Set(effective.hiddenWarehouseIds ?? [])
    const relation = effective.receivingRelations?.find((row) => row.customerId === draft.customerId)
    if (effective.receivingRelations && !relation) return []
    const allowed = effective.masterData.warehouses.filter((warehouse) => (
      !hidden.has(warehouse.id) &&
      (warehouse.customerId === draft.customerId || Boolean(relation?.warehouseIds.includes(warehouse.id)))
    ))
    return [...new Map(allowed.map((row) => [row.id, row])).values()]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootstrap, draft.customerId, preferences.hiddenKeys, preferences.loading])
  const selectableWarehouseOptions = useMemo(
    () => availableCustomerWarehouses.map((warehouse) => {
      const name = warehouse.warehouseName || warehouse.destinationName
      const detail = [warehouse.receiverName, warehouse.receiverAddress].filter(Boolean).join(' · ')
      return { value: warehouse.id, label: detail ? `${name}（${detail}）` : name }
    }),
    [availableCustomerWarehouses],
  )
  const shipFromWarehouses = useMemo(
    () => bootstrap.shipFromWarehouses ?? [],
    [bootstrap.shipFromWarehouses],
  )
  const selectableShipFromOptions = useMemo(
    () => shipFromWarehouses.map((warehouse) => {
      const kindLabel = warehouse.warehouseKind === 'xsy_port_warehouse' ? '星双耀大仓' : '上游工厂'
      const detail = [kindLabel, warehouse.groupName, warehouse.region].filter(Boolean).join(' · ')
      return {
        value: warehouse.id,
        label: detail ? `${warehouse.warehouseName}（${detail}）` : warehouse.warehouseName,
      }
    }),
    [shipFromWarehouses],
  )
  const selectedShipFromWarehouseId = useMemo(() => {
    const raw = (draft.pickupWarehouseName || draft.originName || '').trim().toLowerCase()
    if (!raw) return ''
    return shipFromWarehouses.find((warehouse) => warehouse.warehouseName.trim().toLowerCase() === raw)?.id ?? ''
  }, [draft.originName, draft.pickupWarehouseName, shipFromWarehouses])
  const previewFieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>> = {
    serviceCompanyId: [
      { label: '请选择', value: '' },
      ...visibleLocal('serviceCompanies').map((company) => ({ label: company.shortName || company.name, value: company.id })),
    ],
    customerId: [
      { label: '请选择', value: '' },
      ...visibleLocal('customers').map((customer) => ({ label: formatCustomerName(customer), value: customer.id })),
    ],
    productId: [
      { label: '请选择', value: '' },
      ...selectableProductOptions,
    ],
  }

  function bootstrapWithPreferences(source = bootstrap) {
    if (preferences.loading) return source
    const hiddenServiceCompanyIds = source.masterData.serviceCompanies.filter(row => !isPreferenceVisible(preferences.hiddenKeys, 'serviceCompanies', [...localPreferenceKeys(row.id), ...(preferences.options?.serviceCompanies.find(option => option.keys.includes(`local:${row.id}`))?.keys ?? [])])).map(row => row.id)
    const hiddenWarehouseIds = source.masterData.warehouses.filter(row => !isPreferenceVisible(preferences.hiddenKeys, 'warehouses', [...localPreferenceKeys(row.id), ...(preferences.options?.warehouses.find(option => option.keys.includes(`local:${row.id}`))?.keys ?? [])])).map(row => row.id)
    return { ...source, hiddenServiceCompanyIds, hiddenWarehouseIds }
  }

  useEffect(() => {
    if (!bootstrap.receivingRelations && !bootstrap.receivingRelationsError) return
    const current = latestDraftRef.current
    const next = syncReceiverWarehouseFromMasterData(current, bootstrapWithPreferences())
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      latestDraftRef.current = next
      ;(onDraftAutoSync ?? onDraftChange)(next)
    }
    // Reconcile only when the directory or personal visibility changes, not on typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootstrap, preferences.hiddenKeys])

  async function updateDraft(key: keyof DraftFormValues, value: string, sourceBootstrap = bootstrap) {
    if (isReadOnly) {
      return null
    }
    const currentDraft = latestDraftRef.current

    if (key === 'productId') {
      syncRawInputProduct(0, value, sourceBootstrap)
    }

    const linkedValues: Partial<DraftFormValues> =
      key === 'pickupWarehouseName' || key === 'originName'
        ? { pickupWarehouseName: value, originName: value }
        : key === 'destinationName' || key === 'receiverWarehouseName'
          ? { destinationName: value, receiverWarehouseName: value }
          : key === 'pickupDate' || key === 'shippingDate'
            ? {
                pickupDate: value,
                shippingDate: value,
                arrivalDate: calculateArrivalDate(value, arrivalOffsetDays),
              }
          : { [key]: value }
    let nextDraft: DraftFormValues = { ...currentDraft, ...linkedValues }

    if (receiverFields.some(field => field === key)) {
      nextDraft.receiverManualFields = [...new Set([...(currentDraft.receiverManualFields ?? []), key as typeof receiverFields[number]])]
    }
    if (key === 'destinationName' || key === 'receiverWarehouseName') nextDraft.receiverWarehouseId = undefined
    if (key === 'customerId') nextDraft.receiverWarehouseId = undefined
    if (['serviceCompanyId', 'pickupServiceCompanyId', 'deliveryServiceCompanyId'].includes(key)) {
      nextDraft.manualHeaderFields = [...new Set([...(currentDraft.manualHeaderFields ?? []), ...(key === 'serviceCompanyId' ? ['serviceCompanyId', 'pickupServiceCompanyId', 'deliveryServiceCompanyId'] : [key])])]
    }
    if (key === 'serviceCompanyId') {
      nextDraft = {
        ...nextDraft,
        pickupServiceCompanyId: value,
        deliveryServiceCompanyId: value,
      }
    } else if (key === 'deliveryServiceCompanyId') {
      const pickup = currentDraft.pickupServiceCompanyId || currentDraft.serviceCompanyId
      nextDraft = { ...nextDraft, pickupServiceCompanyId: pickup, serviceCompanyId: pickup && value ? value : '' }
    } else if (key === 'pickupServiceCompanyId') {
      const delivery = currentDraft.deliveryServiceCompanyId || currentDraft.serviceCompanyId
      nextDraft = { ...nextDraft, deliveryServiceCompanyId: delivery, serviceCompanyId: delivery && value ? delivery : '' }
    }

    if (key === 'customerId') {
      const defaults = sourceBootstrap.customerHeaderDefaults?.[value]
      const effectiveBootstrap = bootstrapWithPreferences(sourceBootstrap)
      const hiddenIds = effectiveBootstrap.hiddenServiceCompanyIds ?? []
      const hidden = [defaults?.pickupServiceCompanyId, defaults?.deliveryServiceCompanyId].some(id => id && hiddenIds.includes(id))
      nextDraft = applyCustomerServiceCompanyDefaults(nextDraft, effectiveBootstrap)
      if (hidden || [defaults?.pickupServiceCompanyId, defaults?.deliveryServiceCompanyId].filter(Boolean).some(id => !sourceBootstrap.masterData.serviceCompanies.some(row => row.id === id))) onToast('默认抬头已隐藏、归档或失效，请在个人偏好处理；本次请手选抬头。', 'error')
    }

    if (key === 'customerId' || key === 'destinationName' || key === 'receiverWarehouseName' || key === 'receiverWarehouseId') {
      nextDraft = syncReceiverWarehouseFromMasterData(nextDraft, bootstrapWithPreferences(sourceBootstrap))
    }

    const lineFieldMap: Partial<Record<keyof DraftFormValues, keyof DraftLineItem>> = {
      receiverName: 'receiverName', receiverPhone: 'receiverPhone', receiverAddress: 'receiverAddress',
      productId: 'productId',
      vehicleNumber: 'vehicleNumber',
      vehicleType: 'vehicleType',
      driverName: 'driverName',
      driverPhone: 'driverPhone',
      driverIdCard: 'driverIdCard',
      pickupQuantity: 'pickupQuantity',
      deliveryQuantity: 'deliveryQuantity',
      deliveryTonnage: 'deliveryTonnage',
      batch: 'batch',
      pickupNotes: 'pickupNotes',
      deliveryNotes: 'deliveryNotes',
    }
    const lineField = lineFieldMap[key]

    if (lineField) {
      const nextLineItems = [...currentDraft.lineItems]
      nextLineItems[0] = {
        ...(nextLineItems[0] ?? createEmptyLineItem()),
        [lineField]: value,
        receiverManualFields: nextDraft.receiverManualFields,
      }
      nextDraft.lineItems = nextLineItems
    }

    const synchronized = syncDraftFromLineItems(nextDraft, sourceBootstrap)
    latestDraftRef.current = synchronized
    setFolioSnapshots(current => retainFolioSnapshots(current, synchronized))
    onDraftChange(synchronized)
    return synchronized
  }

  async function captureFolioSnapshot(resource: 'customers' | 'serviceCompanies' | 'products', sourceId: string, values: DraftFormValues) {
    const sourceTable = FOLIO_SOURCE_TABLE[resource]
    if (folioSnapshots.some(snapshot => snapshot.sourceTable === sourceTable && snapshot.sourceRecordId === sourceId)) return
    const key = `${sourceTable}:${sourceId}`
    const generation = (folioCaptureGenerations.current.get(key) ?? 0) + 1
    folioCaptureGenerations.current.set(key, generation)
    const isCurrentSelection = () => {
      if (folioCaptureGenerations.current.get(key) !== generation) return false
      const values = latestDraftRef.current
      return resource === 'customers'
        ? values.customerId === sourceId
        : resource === 'serviceCompanies'
          ? [values.serviceCompanyId, values.pickupServiceCompanyId, values.deliveryServiceCompanyId].includes(sourceId)
          : [values.productId, ...values.lineItems.map(item => item.productId)].includes(sourceId)
    }
    setPendingFolioSnapshots(current => current + 1)
    setFolioSnapshotErrors(current => { const next = new Set(current); next.delete(key); return next })
    try {
      const response = await requestJson<{ snapshots?: CapturedFolioSnapshot[] }>('/api/folio-document-snapshots', {
        method: 'POST',
        body: JSON.stringify({
          draft: values,
          sources: [{ sourceTable, sourceRecordId: sourceId }],
        }),
      })
      if (!isCurrentSelection()) return
      const snapshot = response.snapshots?.[0]
      if (!snapshot) return
      if (!snapshot.fields || typeof snapshot.fields !== 'object') throw new Error('共同资料版本字段缺失')
      const currentDraft = latestDraftRef.current
      setFolioSnapshots(current => retainFolioSnapshots([
        ...current.filter(item => !(item.sourceTable === snapshot.sourceTable && item.sourceRecordId === snapshot.sourceRecordId)),
        snapshot,
      ], currentDraft))
    } catch (error) {
      if (!isCurrentSelection()) return
      setFolioSnapshotErrors(current => new Set(current).add(key))
      onToast(requestErrorMessage(error, '共同资料版本核对失败，请重新选用。'), 'error')
    } finally {
      setPendingFolioSnapshots(current => Math.max(0, current - 1))
    }
  }
  async function selectFolioProduct(value: string) {
    const next = await updateDraft('productId', value)
    if (next) void captureFolioSnapshot('products', value, next)
  }
  async function selectFolioCustomer(value: string, sourceBootstrap = bootstrap) {
    const next = await updateDraft('customerId', value, sourceBootstrap)
    if (next) void captureFolioSnapshot('customers', value, next)
  }

  async function selectFolioServiceCompany(
    value: string,
    field: 'pickupServiceCompanyId' | 'deliveryServiceCompanyId',
    sourceBootstrap = bootstrap,
  ) {
    const next = await updateDraft(field, value, sourceBootstrap)
    if (next) void captureFolioSnapshot('serviceCompanies', value, next)
  }

  async function selectFolioPrimaryServiceCompany(value: string) {
    const next = await updateDraft('serviceCompanyId', value)
    if (next) void captureFolioSnapshot('serviceCompanies', value, next)
  }

  function selectFolioUpstreamCompany(value: string) {
    applyUpstreamCompany(value)
  }

  function selectFolioShipFromWarehouse(warehouseId: string) {
    if (isReadOnly || !warehouseId) return
    const warehouse = shipFromWarehouses.find((item) => item.id === warehouseId)
    if (!warehouse) return
    void updateDraft('pickupWarehouseName', warehouse.warehouseName)
  }

  function selectFolioWarehouse(warehouseId: string) {
    if (isReadOnly || !warehouseId) return
    const currentDraft = latestDraftRef.current
    if (!currentDraft.customerId) {
      onToast('请先选择客户，再选择收货仓。', 'error')
      return
    }
    const warehouse = availableCustomerWarehouses.find((item) => item.id === warehouseId)
    if (!warehouse) return
    const destinationName = warehouse.destinationName || warehouse.warehouseName || ''
    const warehouseName = warehouse.warehouseName || destinationName
    const next = syncReceiverWarehouseFromMasterData(
      {
        ...currentDraft,
        destinationName,
        receiverWarehouseName: warehouseName,
        receiverWarehouseId: warehouse.id,
        receiverName: '',
        receiverPhone: '',
        receiverAddress: '',
        receiverAutoValues: undefined,
        receiverManualFields: [],
      },
      bootstrapWithPreferences(),
    )
    const synchronized = syncDraftFromLineItems(next, bootstrap)
    latestDraftRef.current = synchronized
    onDraftChange(synchronized)
  }

  function applyUpstreamCompany(value: string) {
    if (isReadOnly) {
      return
    }

    if (value === '__current__') {
      return
    }

    updateDraft('upstreamCompanyName', value)
  }

  function syncLineItemReceiverFromMasterData(
    lineItem: DraftLineItem,
    customerId = latestDraftRef.current.customerId,
  ): DraftLineItem {
    const warehouse = findReceiverWarehouseMatch(
      bootstrapWithPreferences(),
      customerId,
      lineItem.receiverWarehouseName || lineItem.destinationName || '',
      lineItem.receiverWarehouseId,
    )

    return { ...syncReceiverFields(lineItem, warehouse), receiverWarehouseId: warehouse?.id }

  }

  function selectFolioVehicleWarehouse(index: number, warehouseId: string) {
    if (isReadOnly || !warehouseId) return
    const currentDraft = latestDraftRef.current
    if (!currentDraft.customerId) {
      onToast('请先选择客户，再选择收货仓。', 'error')
      return
    }
    const warehouse = availableCustomerWarehouses.find((item) => item.id === warehouseId)
    if (!warehouse) return
    const destinationName = warehouse.destinationName || warehouse.warehouseName || ''
    const warehouseName = warehouse.warehouseName || destinationName
    const vehicleKey = vehicleKeyForLine(currentDraft.lineItems[index] ?? createEmptyLineItem(), index, recognitionMode)
    const nextLineItems = currentDraft.lineItems.map((item, lineIndex) => {
      if (vehicleKeyForLine(item, lineIndex, recognitionMode) !== vehicleKey) return item
      const nextItem: DraftLineItem = {
        ...item,
        vehicleKey,
        destinationName,
        receiverWarehouseName: warehouseName,
        receiverWarehouseId: warehouse.id,
        receiverName: '',
        receiverPhone: '',
        receiverAddress: '',
        receiverAutoValues: undefined,
        receiverManualFields: [],
      }
      return { ...syncReceiverFields(nextItem, warehouse), receiverWarehouseId: warehouse.id }
    })
    const synchronized = syncDraftFromLineItems(
      {
        ...currentDraft,
        ...(index === 0 ? primaryReceiverValues(nextLineItems[0]) : {}),
        lineItems: nextLineItems,
      },
      bootstrap,
    )
    latestDraftRef.current = synchronized
    onDraftChange(synchronized)
  }

  function primaryReceiverValues(item: DraftLineItem) {
    return {
      receiverWarehouseId: item.receiverWarehouseId,
      destinationName: item.destinationName ?? '',
      receiverWarehouseName: item.receiverWarehouseName ?? '',
      receiverName: item.receiverName ?? '',
      receiverPhone: item.receiverPhone ?? '',
      receiverAddress: item.receiverAddress ?? '',
      receiverAutoValues: item.receiverAutoValues,
      receiverManualFields: item.receiverManualFields,
    }
  }

  function updateLineItem(index: number, field: keyof DraftLineItem, value: string) {
    if (isReadOnly) {
      return null
    }

    if (field === 'productId') {
      syncRawInputProduct(index, value)
    }

    const currentDraft = latestDraftRef.current
    const previousFirstProductId = currentDraft.lineItems[0]?.productId || currentDraft.productId || ''
    const nextLineItems = [...currentDraft.lineItems]
    const manualFlags: Partial<DraftLineItem> =
      field === 'pickupTonnage'
        ? { isPickupTonnageManual: value.trim().length > 0 }
        : field === 'deliveryTonnage'
          ? { isDeliveryTonnageManual: true }
          : field === 'pickupQuantity'
            ? { isPickupQuantityManual: value.trim().length > 0 }
            : field === 'deliveryQuantity'
              ? { isDeliveryQuantityManual: true }
              : {}

    const normalizedValue = field === 'batch' ? normalizeBatchText(value) : value
    const linkedLineValues =
      field === 'destinationName' || field === 'receiverWarehouseName'
        ? { destinationName: normalizedValue, receiverWarehouseName: normalizedValue }
        : { [field]: normalizedValue }
    const nextLineItem = {
      ...(nextLineItems[index] ?? createEmptyLineItem()),
      ...linkedLineValues,
      ...(receiverFields.some(key => key === field) ? { receiverManualFields: [...new Set([...(nextLineItems[index]?.receiverManualFields ?? []), field as typeof receiverFields[number]])] } : {}),
      ...manualFlags,
    } as DraftLineItem
    nextLineItems[index] =
      field === 'destinationName' || field === 'receiverWarehouseName' || field === 'receiverWarehouseId'
        ? syncLineItemReceiverFromMasterData(nextLineItem, currentDraft.customerId)
        : nextLineItem

    if (recognitionMode === 'multi' && field === 'productId' && index === 0) {
      for (let lineIndex = 1; lineIndex < nextLineItems.length; lineIndex += 1) {
        const candidate = nextLineItems[lineIndex]
        if (!candidate?.vehicleKey?.trim()) continue
        if (!candidate.productId || (previousFirstProductId && candidate.productId === previousFirstProductId)) {
          nextLineItems[lineIndex] = { ...candidate, productId: value }
        }
      }
    }

    const synchronized = syncDraftFromLineItems({ ...currentDraft, ...(index === 0 ? primaryReceiverValues(nextLineItems[0]) : {}), lineItems: nextLineItems }, bootstrap)
    latestDraftRef.current = synchronized
    setFolioSnapshots(current => retainFolioSnapshots(current, synchronized))
    onDraftChange(synchronized)
    return synchronized
  }

  function updateVehicleFields(index: number, field: keyof DraftLineItem, value: string) {
    if (isReadOnly) {
      return
    }
    const currentDraft = latestDraftRef.current
    const vehicleKey = vehicleKeyForLine(currentDraft.lineItems[index] ?? createEmptyLineItem(), index, recognitionMode)
    const nextLineItems = currentDraft.lineItems.map((item, lineIndex) => {
      if (vehicleKeyForLine(item, lineIndex, recognitionMode) !== vehicleKey) return item
      const linkedValues =
        field === 'destinationName' || field === 'receiverWarehouseName'
          ? { destinationName: value, receiverWarehouseName: value, receiverWarehouseId: undefined }
          : { [field]: value }
      const nextItem = { ...item, vehicleKey, ...linkedValues, ...(receiverFields.some(key => key === field) ? { receiverManualFields: [...new Set([...(item.receiverManualFields ?? []), field as typeof receiverFields[number]])] } : {}) } as DraftLineItem

      return field === 'destinationName' || field === 'receiverWarehouseName' || field === 'receiverWarehouseId'
        ? syncLineItemReceiverFromMasterData(nextItem, currentDraft.customerId)
        : nextItem
    })

    const synchronized = syncDraftFromLineItems({ ...currentDraft, ...(index === 0 ? primaryReceiverValues(nextLineItems[0]) : {}), lineItems: nextLineItems }, bootstrap)
    latestDraftRef.current = synchronized
    onDraftChange(synchronized)
  }

  function createVehicleKey() {
    const usedKeys = new Set(
      draft.lineItems
        .map((item) => item.vehicleKey?.trim())
        .filter((key): key is string => Boolean(key)),
    )
    const highestNumber = Math.max(
      0,
      ...Array.from(usedKeys).map((key) => Number.parseInt(key.match(/^vehicle-(\d+)$/)?.[1] ?? '0', 10)),
      vehicleKeySequence.current,
    )
    let candidate = highestNumber + 1
    while (usedKeys.has(`vehicle-${candidate}`)) candidate += 1
    vehicleKeySequence.current = candidate
    return `vehicle-${candidate}`
  }

  function syncRawInputProduct(index: number, productId: string, sourceBootstrap = bootstrap) {
    const product = sourceBootstrap.masterData.products.find((candidate) => candidate.id === productId)
    const productName = product ? productNameForDraft(product, sourceBootstrap.masterData.products) : ''

    if (productId && !productName) {
      return
    }

    setRawInputs((current) => {
      const currentRawInput = current[index] ?? ''
      const nextRawInput = syncProductLineInRawInput(currentRawInput, productName)

      if (nextRawInput === currentRawInput) {
        return current
      }

      const next = [...current]
      next[index] = nextRawInput
      return next
    })
  }

  return {
    confirm, confirmDialog, bootstrapWithPreferences,
    isReadOnly, vehicleGroups, recognitionSlotGroups, rawInputs,
    vehicleRawInputs, isMultiLineMode, recognitionVehicleGroups, createVehicleKey,
    bootstrap, setRawInputs, setVehicleRawInputs, setIsMultiLineMode,
    setExpandedLineItems, recognitionMode, upstreamCompanySelectValue, visibleLocal,
    latestDraftRef, syncRawInputProduct, setFolioSnapshots,
    captureFolioSnapshot, selectFolioProduct, selectFolioCustomer, selectFolioPrimaryServiceCompany,
    updateVehicleFields, updateLineItem, updateDraft, setUnrecognizedItems,
    setRecognitionMode, signaturePresets, stampPresets, selectedSignaturePresetId,
    selectedStampPresetId, signingTargetSide, setSelectedSignatureLayer, selectedSignatureLayer,
    selectedLayer, canExport, exportBlockers, missingFields, resolved,
    folioSnapshots, setFolioSnapshotErrors, firstIncompleteField, hasLineMissing,
    selectableProductOptions, selectableWarehouseOptions, selectableShipFromOptions, selectedShipFromWarehouseId, directFolioOptions, hasMissingField,
    setProductSelectionScope, productSelectionScope, expandedLineItems, unrecognizedItems,
    isSummaryOpen, summaryTriggerRef,
    setSummaryInitialFocus, setIsSummaryOpen, isSigningOpen, setIsSigningOpen,
    summaryInitialFocus, attentionMissingFields, draftCompletionPercent, draftInfoPanelClassName,
    highlightMissing, selectFolioServiceCompany, selectFolioUpstreamCompany, selectFolioShipFromWarehouse, contractRequired,
    upstreamContracts,
    selectFolioWarehouse, selectFolioVehicleWarehouse, downstreamContracts, arrivalOffsetInput,
    updateArrivalOffsetInput, applyArrivalOffsetDays, arrivalOffsetDays, setSigningTargetSide,
    setSelectedSignaturePresetId, setSelectedStampPresetId, activePreviewField, previewFieldOptions,
    previewFieldValues, setActivePreviewField,
  }
}
