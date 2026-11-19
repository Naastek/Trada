import { useConfirmDialog } from '@trada/ui/surfaces'
import { normalizeBatchText } from "@trada/formdesk-domain/intake"
import type { ToastTone } from "@trada/ui/toast"
import { useEffect,useMemo,useRef,useState,type ReactNode } from "react"
import { resolveDocument } from "../../../shared/documentResolver"
import { applyCustomerServiceCompanyDefaults,calculateArrivalDate,createEmptyLineItem,DEFAULT_ARRIVAL_OFFSET_DAYS,receiverFields,syncReceiverFields,draftRequiresContract,findReceiverWarehouseMatch,getDraftAttentionMissingFields,getDraftExportMissingFields,readArrivalOffsetDays,syncDraftFromLineItems,syncReceiverWarehouseFromMasterData } from "../../../shared/draftModel"
import { getProductFormalName,getProductInternalName } from "../../../shared/productDisplay"
import type { BootstrapPayload,ContractRecord,DraftFormValues,DraftLineItem,ResolvedDocumentDraft,SignatureLayerState } from "../../../shared/types"
import { requestErrorMessage,requestErrorStatus,requestJson } from "../../api/client"
import { type PreviewEditableField,type PreviewFieldOption,type PreviewFieldValues } from "../../components/DocumentPreview"
import { emptyFolioCatalog,folioFieldText,folioRecordForLocalId,folioSourceTable,type FolioCatalogPayload,type FolioViewResource } from "../../components/folioCatalog"
import { directFolioId,directFolioLabel,directFolioProductOptions,directFolioValue,isDirectFolioRecord,isLegacyGroupCustomer,localFolioCustomerOptions } from "../../components/folioSelectionOptions"
import { folioPreferenceKeys,isPreferenceVisible,localPreferenceKeys,useMasterDataPreferences } from "../../components/masterDataPreferences"
import { observeFolioCatalog } from '../../components/observeFolioCatalog'
import { canAccessFormDeskPermission,isSigningPresetVisibleForUser,sortContractsByAddedDateDesc,type DocumentSide } from "../../workspaceModel"
import { retainFolioSnapshots,selectedFolioSourceKeys,type CapturedFolioSnapshot } from "./draftFolioSnapshots"
import {
createEmptyRawInputs,
syncProductLineInRawInput,
vehicleKeyForLine,
type DraftVehicleGroup,
type RecognitionMode
} from "./rawInput"
import { useDraftCustomerCatalog } from './useDraftCustomerCatalog'
type FieldHighlight = false | 'required' | 'optional'

type ProductSelectionScope = 'favorites' | 'all'

type RecognitionVehicleGroup = DraftVehicleGroup & { isPlaceholder: boolean }

type BoundFolioRecord = { id: string; name?: string }

const DIRECT_FOLIO_RESOURCES: readonly FolioViewResource[] = ['customers', 'serviceCompanies', 'upstreamCompanies', 'products', 'warehouses']
const directFolioWritePermissionKeys: Record<FolioViewResource, string> = {
  customers: 'formdesk.masterData.customers.write',
  serviceCompanies: 'formdesk.masterData.serviceCompanies.write',
  upstreamCompanies: 'formdesk.masterData.upstreamCompanies.write',
  products: 'formdesk.masterData.products.write',
  warehouses: 'formdesk.masterData.warehouses.write',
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
  resolved: liveResolved,
  signatureLayers,
  onDraftChange,
  onBootstrapChange,
  onRawInputDirtyChange,
  onToast,
}: {
  notices?: ReactNode
  bootstrap: BootstrapPayload
  draft: DraftFormValues
  resolved: ResolvedDocumentDraft
  signatureLayers: SignatureLayerState
  onDraftChange: (draft: DraftFormValues) => void
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onDraftReset: () => void
  onRawInputDirtyChange: (dirty: boolean) => void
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
  const [rawInputs, setRawInputs] = useState<string[]>(createEmptyRawInputs)
  const [vehicleRawInputs, setVehicleRawInputs] = useState<string[]>(createEmptyRawInputs)
  const [recognitionMode, setRecognitionMode] = useState<RecognitionMode>('single')
  const [productSelectionScope, setProductSelectionScope] = useState<ProductSelectionScope>('favorites')
  const [isMultiLineMode, setIsMultiLineMode] = useState(false)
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
  const [folioCatalogs, setFolioCatalogs] = useState<Record<FolioViewResource, FolioCatalogPayload>>(() => ({
    customers: emptyFolioCatalog(),
    serviceCompanies: emptyFolioCatalog(),
    upstreamCompanies: emptyFolioCatalog(),
    products: emptyFolioCatalog(),
    warehouses: emptyFolioCatalog(),
  }))
  const { catalog: customerIdentityCatalog, error: customerIdentityError } = useDraftCustomerCatalog(bootstrap.currentUser.id)
  const [folioCatalogErrors, setFolioCatalogErrors] = useState<Partial<Record<FolioViewResource, string>>>({})
  const folioCaptureGenerations = useRef(new Map<string, number>())
  const [pendingFolioSnapshots, setPendingFolioSnapshots] = useState(0)
  const [folioSnapshotErrors, setFolioSnapshotErrors] = useState<Set<string>>(() => new Set())
  const [bindingFolioResource, setBindingFolioResource] = useState<FolioViewResource | null>(null)
  const bindingFolioResourceRef = useRef<FolioViewResource | null>(null)
  const directFolioResources = useMemo(
    () => DIRECT_FOLIO_RESOURCES.filter((resource) => (
      canAccessFormDeskPermission(bootstrap.currentUser, directFolioWritePermissionKeys[resource]) &&
      (bootstrap.currentUser.role === 'admin' || (resource !== 'customers' && resource !== 'serviceCompanies'))
    )),
    [bootstrap.currentUser],
  )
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
    ...(!customerIdentityCatalog ? [customerIdentityError || '客户身份正在核对，请稍后重试'] : []),
    ...(isLegacyGroupCustomer(customerIdentityCatalog, draft.customerId) ? ['请选择具体客户公司，集团仅作为归属线索'] : []),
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
      return selected || isPreferenceVisible(preferences.hiddenKeys, resource, localPreferenceKeys(record.id, resource === 'contracts' ? null : folioCatalogs[resource as FolioViewResource]))
    }) as BootstrapPayload['masterData'][K]
  }
  const upstreamContracts = filterContracts(visibleLocal('contracts'), 'upstream')
  const downstreamContracts = filterContracts(visibleLocal('contracts'), 'downstream')
  const favoriteProductIds = new Set(bootstrap.currentUser.favoriteProductIds ?? [])
  const selectedProductIds = new Set([draft.productId, ...draft.lineItems.map(item => item.productId)])
  function productNameForDraft(product: BootstrapPayload['masterData']['products'][number], products = bootstrap.masterData.products) {
    const fullName = folioFieldText(folioRecordForLocalId(folioCatalogs.products, product.id, 'products'), '产品全名')
    const name = getProductFormalName(product)
    const specification = product.specification.trim()
    const duplicateName = products.some(other => other.id !== product.id && getProductFormalName(other) === name)
    return fullName || (duplicateName && name && specification ? `${name} ${specification}` : name)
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
          preset.kind === 'stamp' &&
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
    const stop = directFolioResources.map((resource) => observeFolioCatalog(resource,
      (catalog) => {
        setFolioCatalogs((current) => ({ ...current, [resource]: catalog }))
        setFolioCatalogErrors((current) => ({ ...current, [resource]: undefined }))
      },
      (error) => {
        if ([401, 403].includes(requestErrorStatus(error) ?? 0)) setFolioCatalogs((current) => ({ ...current, [resource]: emptyFolioCatalog() }))
        // Lack of a Folio grant leaves local FormDesk selection available.
        setFolioCatalogErrors((current) => ({ ...current, [resource]: [401, 403].includes(requestErrorStatus(error) ?? 0) ? undefined : 'Folio 资料加载失败，正在重试。' }))
      },
    ))
    return () => stop.forEach((dispose) => dispose())
  }, [directFolioResources])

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

    onRawInputDirtyChange(hasRawInputWork)
  }, [onRawInputDirtyChange, rawInputs, vehicleRawInputs])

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

  function canDirectlyBindFolio(resource: FolioViewResource) {
    if (!canAccessFormDeskPermission(bootstrap.currentUser, directFolioWritePermissionKeys[resource])) {
      return false
    }
    return bootstrap.currentUser.role === 'admin' || (resource !== 'customers' && resource !== 'serviceCompanies')
  }

  function directFolioOptions(resource: FolioViewResource) {
    if (!canDirectlyBindFolio(resource) || (resource === 'customers' && !customerIdentityCatalog)) {
      return []
    }
    const catalog = folioCatalogs[resource]
    if (resource === 'products') {
      return directFolioProductOptions(catalog).filter(option => preferences.showAll || isPreferenceVisible(preferences.hiddenKeys, resource, folioPreferenceKeys(directFolioId(resource, option.value)!, catalog)))
    }
    const boundIds = new Set(catalog.boundRecordIds)
    return catalog.records
      .filter((record) => isDirectFolioRecord(resource, record) && !boundIds.has(record.id) && (preferences.showAll || isPreferenceVisible(preferences.hiddenKeys, resource, [`folio:${record.id}`])))
      .map((record) => ({ value: directFolioValue(resource, record.id), label: directFolioLabel(resource, record) }))
  }
  const legacyGroupCustomer = isLegacyGroupCustomer(customerIdentityCatalog, draft.customerId)
  const legacyCustomerName = bootstrap.masterData.customers.find(customer => customer.id === draft.customerId)?.name || '集团'
  const previewFieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>> = {
    serviceCompanyId: [
      { label: '请选择', value: '' },
      ...visibleLocal('serviceCompanies').map((company) => ({ label: company.shortName || company.name, value: company.id })),
      ...directFolioOptions('serviceCompanies'),
    ],
    customerId: [
      { label: '请选择', value: '' },
      ...localFolioCustomerOptions(visibleLocal('customers'), customerIdentityCatalog),
      ...directFolioOptions('customers'),
    ],
    productId: [
      { label: '请选择', value: '' },
      ...selectableProductOptions,
      ...directFolioOptions('products'),
    ],
  }

  async function bindFolioRecord(resource: FolioViewResource, value: string, settings?: Record<string, string>) {
    if (!canDirectlyBindFolio(resource)) {
      return null
    }
    if (bindingFolioResourceRef.current) {
      return null
    }
    const folioId = directFolioId(resource, value)
    if (!folioId) return null
    const selected = folioCatalogs[resource].records.find((record) => record.id === folioId && isDirectFolioRecord(resource, record))
    if (!selected) {
      onToast('共同资料已变化，请刷新后重试。', 'error')
      return null
    }

    bindingFolioResourceRef.current = resource
    setBindingFolioResource(resource)
    try {
      const result = await requestJson<{ record?: BoundFolioRecord }>(`/api/folio-bindings/${resource}`, {
        method: 'POST',
        body: JSON.stringify({
          folioRecordId: selected.id,
          recordVersion: selected.version,
          ...(settings ? { settings } : {}),
        }),
      })
      if (!result.record?.id) {
        throw new Error('共同资料接入失败。')
      }
      const boundSourceId = result.record.id
      const refreshed = await requestJson<BootstrapPayload>('/api/bootstrap')
      onBootstrapChange(refreshed)
      setFolioCatalogs((current) => ({
        ...current,
        [resource]: {
          ...current[resource],
          boundRecordIds: [...new Set([...current[resource].boundRecordIds, selected.id])],
          bindings: [...(current[resource].bindings ?? []).filter(binding => binding.folioRecordId !== selected.id || binding.sourceRecordId !== boundSourceId), { folioRecordId: selected.id, sourceRecordId: boundSourceId }],
        },
      }))
      return { record: result.record, bootstrap: refreshed }
    } catch (error) {
      onToast(requestErrorMessage(error, '共同资料接入失败，请重试。'), 'error')
      return null
    } finally {
      if (bindingFolioResourceRef.current === resource) {
        bindingFolioResourceRef.current = null
        setBindingFolioResource(null)
      }
    }
  }

  function bootstrapWithPreferences(source = bootstrap) {
    if (preferences.loading) return source
    const hiddenServiceCompanyIds = source.masterData.serviceCompanies.filter(row => !isPreferenceVisible(preferences.hiddenKeys, 'serviceCompanies', [...localPreferenceKeys(row.id, folioCatalogs.serviceCompanies), ...(preferences.options?.serviceCompanies.find(option => option.keys.includes(`local:${row.id}`))?.keys ?? [])])).map(row => row.id)
    const hiddenWarehouseIds = source.masterData.warehouses.filter(row => !isPreferenceVisible(preferences.hiddenKeys, 'warehouses', [...localPreferenceKeys(row.id, folioCatalogs.warehouses), ...(preferences.options?.warehouses.find(option => option.keys.includes(`local:${row.id}`))?.keys ?? [])])).map(row => row.id)
    return { ...source, hiddenServiceCompanyIds, hiddenWarehouseIds }
  }

  useEffect(() => {
    if (!bootstrap.receivingRelations && !bootstrap.receivingRelationsError) return
    const current = latestDraftRef.current
    const next = syncReceiverWarehouseFromMasterData(current, bootstrapWithPreferences())
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      latestDraftRef.current = next
      onDraftChange(next)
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
    if (folioSnapshots.some(snapshot => snapshot.sourceTable === folioSourceTable(resource) && snapshot.sourceRecordId === sourceId)) return
    const key = `${folioSourceTable(resource)}:${sourceId}`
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
          sources: [{ sourceTable: folioSourceTable(resource), sourceRecordId: sourceId }],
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
    if (!directFolioId('products', value)) {
      const next = await updateDraft('productId', value)
      if (next) void captureFolioSnapshot('products', value, next)
      return
    }
    void bindFolioRecord('products', value).then(async (bound) => {
      if (!bound) return
      const next = await updateDraft('productId', bound.record.id, bound.bootstrap)
      if (next) void captureFolioSnapshot('products', bound.record.id, next)
    })
  }
  async function selectFolioCustomer(value: string) {
    if (!customerIdentityCatalog) { onToast('客户身份尚未核对完成，请稍后重试。', 'error'); return }
    if (isLegacyGroupCustomer(customerIdentityCatalog, value)) { onToast('集团仅表示归属，请选择具体客户公司。', 'error'); return }
    if (!directFolioId('customers', value)) {
      const next = await updateDraft('customerId', value)
      if (next) void captureFolioSnapshot('customers', value, next)
      return
    }
    void bindFolioRecord('customers', value).then(async (bound) => {
      if (!bound) return
      const next = await updateDraft('customerId', bound.record.id, bound.bootstrap)
      if (next) void captureFolioSnapshot('customers', bound.record.id, next)
    })
  }

  async function selectFolioServiceCompany(value: string, field: 'pickupServiceCompanyId' | 'deliveryServiceCompanyId') {
    if (!directFolioId('serviceCompanies', value)) {
      const next = await updateDraft(field, value)
      if (next) void captureFolioSnapshot('serviceCompanies', value, next)
      return
    }
    void bindFolioRecord('serviceCompanies', value).then(async (bound) => {
      if (!bound) return
      const next = await updateDraft(field, bound.record.id, bound.bootstrap)
      if (next) void captureFolioSnapshot('serviceCompanies', bound.record.id, next)
    })
  }

  async function selectFolioPrimaryServiceCompany(value: string) {
    if (!directFolioId('serviceCompanies', value)) {
      const next = await updateDraft('serviceCompanyId', value)
      if (next) void captureFolioSnapshot('serviceCompanies', value, next)
      return
    }
    void bindFolioRecord('serviceCompanies', value).then(async (bound) => {
      if (!bound) return
      const next = await updateDraft('serviceCompanyId', bound.record.id, bound.bootstrap)
      if (next) void captureFolioSnapshot('serviceCompanies', bound.record.id, next)
    })
  }

  function selectFolioUpstreamCompany(value: string) {
    if (!directFolioId('upstreamCompanies', value)) {
      applyUpstreamCompany(value)
      return
    }
    void bindFolioRecord('upstreamCompanies', value).then(async (bound) => {
      if (!bound?.record.name) return
      updateDraft('upstreamCompanyName', bound.record.name, bound.bootstrap)
    })
  }

  function selectFolioWarehouse(value: string) {
    if (!directFolioId('warehouses', value)) return
    const customerId = latestDraftRef.current.customerId
    if (!customerId) {
      onToast('请先选择客户，再选用共同仓库。', 'error')
      return
    }
    void bindFolioRecord('warehouses', value, { customerId }).then(async (bound) => {
      if (!bound) return
      const warehouse = bound.record as BoundFolioRecord & {
        destinationName?: string
        warehouseName?: string
        receiverName?: string
        receiverPhone?: string
        receiverAddress?: string
      }
      const destinationName = warehouse.destinationName || warehouse.warehouseName || ''
      if (!destinationName) {
        onToast('共同仓库信息不完整，请刷新后重试。', 'error')
        return
      }
      const currentDraft = latestDraftRef.current
      if (currentDraft.customerId !== customerId) {
        return
      }
      const next = syncReceiverWarehouseFromMasterData({
        ...currentDraft,
        destinationName,
        receiverWarehouseName: warehouse.warehouseName || destinationName,
        receiverWarehouseId: bound.record.id,
      }, bootstrapWithPreferences(bound.bootstrap))
      latestDraftRef.current = next
      onDraftChange(syncDraftFromLineItems(next, bound.bootstrap))
    })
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

  function syncLineItemReceiverFromMasterData(lineItem: DraftLineItem): DraftLineItem {
    const warehouse = findReceiverWarehouseMatch(
      bootstrapWithPreferences(),
      draft.customerId,
      lineItem.receiverWarehouseName || lineItem.destinationName || '',
      lineItem.receiverWarehouseId,
    )

    return { ...syncReceiverFields(lineItem, warehouse), receiverWarehouseId: warehouse?.id }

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

    const nextLineItems = [...draft.lineItems]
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
        ? syncLineItemReceiverFromMasterData(nextLineItem)
        : nextLineItem
    const synchronized = syncDraftFromLineItems({ ...latestDraftRef.current, ...(index === 0 ? primaryReceiverValues(nextLineItems[0]) : {}), lineItems: nextLineItems }, bootstrap)
    latestDraftRef.current = synchronized
    setFolioSnapshots(current => retainFolioSnapshots(current, synchronized))
    onDraftChange(synchronized)
    return synchronized
  }

  function updateVehicleFields(index: number, field: keyof DraftLineItem, value: string) {
    const vehicleKey = vehicleKeyForLine(draft.lineItems[index] ?? createEmptyLineItem(), index, recognitionMode)
    const nextLineItems = draft.lineItems.map((item, lineIndex) => {
      if (vehicleKeyForLine(item, lineIndex, recognitionMode) !== vehicleKey) return item
      const linkedValues =
        field === 'destinationName' || field === 'receiverWarehouseName'
          ? { destinationName: value, receiverWarehouseName: value }
          : { [field]: value }
      const nextItem = { ...item, vehicleKey, ...linkedValues, ...(receiverFields.some(key => key === field) ? { receiverManualFields: [...new Set([...(item.receiverManualFields ?? []), field as typeof receiverFields[number]])] } : {}) } as DraftLineItem

      return field === 'destinationName' || field === 'receiverWarehouseName' || field === 'receiverWarehouseId'
        ? syncLineItemReceiverFromMasterData(nextItem)
        : nextItem
    })

    onDraftChange(syncDraftFromLineItems({ ...draft, ...(index === 0 ? primaryReceiverValues(nextLineItems[0]) : {}), lineItems: nextLineItems }, bootstrap))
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
    bindFolioRecord, latestDraftRef, syncRawInputProduct, setFolioSnapshots,
    captureFolioSnapshot, selectFolioProduct, selectFolioCustomer, selectFolioPrimaryServiceCompany,
    updateVehicleFields, updateLineItem, updateDraft, setUnrecognizedItems,
    setRecognitionMode, signaturePresets, stampPresets, selectedSignaturePresetId,
    selectedStampPresetId, signingTargetSide, setSelectedSignatureLayer, selectedSignatureLayer,
    selectedLayer, canExport, exportBlockers, missingFields, resolved,
    folioSnapshots, setFolioSnapshotErrors, firstIncompleteField, hasLineMissing,
    bindingFolioResource, selectableProductOptions, directFolioOptions, hasMissingField,
    setProductSelectionScope, productSelectionScope, expandedLineItems, unrecognizedItems,
    directFolioResources, folioCatalogErrors, isSummaryOpen, summaryTriggerRef,
    setSummaryInitialFocus, setIsSummaryOpen, isSigningOpen, setIsSigningOpen,
    summaryInitialFocus, attentionMissingFields, draftCompletionPercent, draftInfoPanelClassName,
    highlightMissing, selectFolioServiceCompany, selectFolioUpstreamCompany, contractRequired,
    upstreamContracts, customerIdentityCatalog, customerIdentityError, legacyGroupCustomer,
    legacyCustomerName, selectFolioWarehouse, downstreamContracts, arrivalOffsetInput,
    updateArrivalOffsetInput, applyArrivalOffsetDays, arrivalOffsetDays, setSigningTargetSide,
    setSelectedSignaturePresetId, setSelectedStampPresetId, activePreviewField, previewFieldOptions,
    previewFieldValues, setActivePreviewField,
  }
}
