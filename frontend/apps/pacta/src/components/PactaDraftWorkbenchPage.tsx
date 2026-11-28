import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Copy,
  Download,
  FilePlus2,
  FileText,
  Minus,
  Plus,
  Signature,
  Trash2,
  X,
} from 'lucide-react'
import { recognizeDraftFromRawInput } from '@trada/formdesk-domain/autoFill'
import { DOCUMENT_DETAIL_LINE_COUNT } from '@trada/formdesk-domain/documentLines'
import { resolveDocument } from '@trada/formdesk-domain/documentResolver'
import {
  calculateArrivalDate,
  createBlankDraftValues,
  createEmptyLineItem,
  DEFAULT_ARRIVAL_OFFSET_DAYS,
  draftRequiresContract,
  findReceiverWarehouseMatch,
  getDraftAttentionMissingFields,
  getDraftExportMissingFields,
  normalizeLineItems,
  readArrivalOffsetDays,
  receiverFields,
  syncDraftFromLineItems,
  syncReceiverFields,
  syncReceiverWarehouseFromMasterData,
} from '@trada/formdesk-domain/draftModel'
import { normalizeBatchText } from '@trada/formdesk-domain/intake'
import { getProductFormalName, getProductInternalName } from '@trada/formdesk-domain/productDisplay'
import {
  applyAutomaticSigningLayers,
  createEmptySignatureLayers,
  createSignatureLayerFromPreset,
  isFormDeskShippingStamp,
} from '@trada/formdesk-domain/signingLayers'
import type {
  DraftFormValues,
  DraftLineItem,
  ExportDocumentSide,
  SignatureLayer,
  SignatureLayerState,
  SigningPresetKind,
} from '@trada/formdesk-domain/types'
import { CheckboxField } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import {
  Field as TextField,
  FilterGrid,
  FileInput,
  SelectField,
  TextAreaControl,
} from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { EmptyState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions, Page, Panel } from '@trada/ui/surfaces'
import {
  DocumentPreview,
  PreviewReturnScope,
  type PreviewEditableField,
  type PreviewFieldOption,
  type PreviewFieldValues,
  type SignatureLayerSelection,
} from '../../../../integrations/logisticsDocumentPreview'
import {
  ArrivalDateField,
  applyMultiLineRawInputTemplates,
  applyVehicleKeys,
  buildRawInputForRecognition,
  CARGO_RAW_INPUT_TEMPLATE,
  compactRecognizedRawInputs,
  createEmptyRawInputs,
  groupHasRecognitionContent,
  lineHasCargoContent,
  mergeRawInputsFromMultiLine,
  RAW_INPUT_EXAMPLE_PLACEHOLDER,
  RAW_INPUT_TEMPLATES,
  rawInputTextForCopy,
  separateRawInputsForMultiLine,
  syncProductLineInRawInput,
  VEHICLE_RAW_INPUT_TEMPLATE,
  vehicleKeyForLine,
  type DraftVehicleGroup,
  type RecognitionMode,
} from '../../../../integrations/logisticsDraftWorkbench'
import '../../../../integrations/logisticsDraftWorkbench/draftWorkbench.css'
import { FolioRecordEditorModal, type FolioRecord } from '../../../../integrations/folioCatalog'
import { api, ApiError, TOAST_EVENT, toast } from '../api'
import { getContractsCache } from '../dataCache'
import {
  buildDocumentBootstrapFromPacta,
  buildPactaOrderPayloadFromDraft,
  buildPrefilledDraftFromContracts,
  extractActiveDraftLines,
  hydrateDraftFromBatch,
  resolveInitialContractPair,
  sortAndFormatPactaContractOptions,
  type OrderEntryLaunch,
} from '../draftLaunch'
import type {
  CrossContractSplitPreview,
  PactaBootstrapResponse,
  PactaContractSummary,
  PactaDispatchBatch,
} from '../types'

type QuickCreateEntityTarget = 'pickupServiceCompany' | 'deliveryServiceCompany' | 'upstreamCompany' | 'customer'

const QUICK_CREATE_ENTITY_INITIAL_FIELDS: Record<QuickCreateEntityTarget, Record<string, unknown>> = {
  pickupServiceCompany: { 主体用途: ['我方主体'] },
  deliveryServiceCompany: { 主体用途: ['我方主体'] },
  upstreamCompany: { 主体用途: ['往来主体'], 往来角色: ['供应商'] },
  customer: { 主体用途: ['往来主体'], 往来角色: ['客户'] },
}

const SESSION_PREFIX = 'pacta:draft-session:'

interface PersistedPactaDraftSession {
  version: 1
  draft: DraftFormValues
  purchaseContractId: string
  saleContractId: string
  rawInputs: string[]
  vehicleRawInputs: string[]
  recognitionMode: RecognitionMode
  isMultiLineMode: boolean
  signatureLayers: SignatureLayerState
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

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText && window.isSecureContext !== false) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // fallback below
    }
  }
  const textArea = document.createElement('textarea')
  textArea.value = text
  textArea.setAttribute('readonly', '')
  textArea.style.position = 'fixed'
  textArea.style.left = '-9999px'
  document.body.appendChild(textArea)
  textArea.select()
  const ok = document.execCommand?.('copy')
  document.body.removeChild(textArea)
  if (!ok) throw new Error('Clipboard unavailable')
}

function RecognitionRawInputBox({
  label,
  ariaLabel,
  copyAriaLabel,
  className,
  placeholder,
  template,
  value,
  onChange,
  onCopyTemplate,
}: {
  label: string
  ariaLabel: string
  copyAriaLabel: string
  className: string
  placeholder: string
  template: string
  value: string
  onChange: (value: string) => void
  onCopyTemplate: (text: string) => void
}) {
  return (
    <div className="recognition-cargo-input">
      <div className="recognition-cargo-input__header">
        <span>{label}</span>
        <Button
          aria-label={copyAriaLabel}
          className="recognition-cargo-input__copy"
          icon={<Copy aria-hidden="true" size={14} />}
          onClick={() => onCopyTemplate(rawInputTextForCopy(value, template))}
        >
          复制模板
        </Button>
      </div>
      <TextAreaControl
        aria-label={ariaLabel}
        className={className}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

export function PactaDraftWorkbenchPage({
  bootstrap,
  launch,
  persistSession = true,
  onClearLaunch,
  onDataChanged,
  onDirtyChange,
}: {
  bootstrap: PactaBootstrapResponse
  launch: OrderEntryLaunch | null
  persistSession?: boolean
  onClearLaunch: () => void
  onDataChanged: () => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  const storageKey = `${SESSION_PREFIX}${bootstrap.actor.authUserId || 'anonymous'}`
  const contractsCache = getContractsCache('all', 'active')
  const [initialCachedContracts] = useState(() => contractsCache.read()?.contracts ?? null)
  const [contracts, setContracts] = useState<PactaContractSummary[]>(() => initialCachedContracts ?? [])
  const [loadingContracts, setLoadingContracts] = useState(() => !initialCachedContracts)

  const docBootstrap = useMemo(
    () => buildDocumentBootstrapFromPacta(bootstrap, contracts),
    [bootstrap, contracts],
  )

  const [draft, setDraft] = useState<DraftFormValues>(() => createBlankDraftValues(docBootstrap))
  const [purchaseContractId, setPurchaseContractId] = useState('')
  const [saleContractId, setSaleContractId] = useState('')
  const [editingBatch, setEditingBatch] = useState<PactaDispatchBatch | null>(null)
  const [mergeBatchIds, setMergeBatchIds] = useState<string[]>([])
  const [rawInputs, setRawInputs] = useState<string[]>(() => createEmptyRawInputs())
  const [vehicleRawInputs, setVehicleRawInputs] = useState<string[]>(() => createEmptyRawInputs())
  const [recognitionMode, setRecognitionMode] = useState<RecognitionMode>('single')
  const [isMultiLineMode, setIsMultiLineMode] = useState(false)
  const [expandedLineItems, setExpandedLineItems] = useState<Set<number>>(() => new Set([0]))
  const [unrecognizedItems, setUnrecognizedItems] = useState<string[]>([])
  const [signatureLayers, setSignatureLayers] = useState<SignatureLayerState>(() => createEmptySignatureLayers())
  const [selectedSignatureLayer, setSelectedSignatureLayer] = useState<SignatureLayerSelection | null>(null)
  const [activePreviewField, setActivePreviewField] = useState<string | null>(null)
  const [arrivalOffsetInput, setArrivalOffsetInput] = useState(String(DEFAULT_ARRIVAL_OFFSET_DAYS))

  const [isSummaryOpen, setIsSummaryOpen] = useState(false)
  const [summaryInitialFocus, setSummaryInitialFocus] = useState(false)
  const summaryTriggerRef = useRef<HTMLButtonElement>(null)
  const [isSigningOpen, setIsSigningOpen] = useState(false)
  const [signingTargetSide, setSigningTargetSide] = useState<ExportDocumentSide>('pickup')
  const [selectedSignaturePresetId, setSelectedSignaturePresetId] = useState('')
  const [selectedStampPresetId, setSelectedStampPresetId] = useState('')
  const [operatorPhoneDraft, setOperatorPhoneDraft] = useState(bootstrap.preferences?.phone || bootstrap.actor.phone || '')
  const [savingOperatorPhone, setSavingOperatorPhone] = useState(false)
  const [uploadingOwnSignature, setUploadingOwnSignature] = useState(false)
  const [quickCreateTarget, setQuickCreateTarget] = useState<QuickCreateEntityTarget | null>(null)

  const [purchaseSplitPreview, setPurchaseSplitPreview] = useState<CrossContractSplitPreview | null>(null)
  const [saleSplitPreview, setSaleSplitPreview] = useState<CrossContractSplitPreview | null>(null)
  const [savingPending, setSavingPending] = useState(false)
  const [exporting, setExporting] = useState(false)

  const latestDraftRef = useRef(draft)
  useEffect(() => {
    latestDraftRef.current = draft
  }, [draft])

  const onDirtyChangeRef = useRef(onDirtyChange)
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange
  }, [onDirtyChange])
  const prevDirtyRef = useRef<boolean | null>(null)
  useEffect(() => {
    const hasRawText = rawInputs.some((t) => t.trim().length > 0) || vehicleRawInputs.some((t) => t.trim().length > 0)
    const hasLineContent = draft.lineItems.some(
      (item) =>
        Boolean(item.productId || item.pickupQuantity || item.deliveryQuantity || item.pickupTonnage || item.deliveryTonnage || item.vehicleNumber || item.receiverName),
    )
    const isDirty = Boolean(hasRawText || hasLineContent || draft.customerId || draft.upstreamCompanyName || purchaseContractId || saleContractId)
    if (prevDirtyRef.current !== isDirty) {
      prevDirtyRef.current = isDirty
      onDirtyChangeRef.current?.(isDirty)
    }
  }, [rawInputs, vehicleRawInputs, draft, purchaseContractId, saleContractId])
  const sessionInitializedRef = useRef(false)
  const appliedLaunchNonceRef = useRef<number | null>(null)
  const vehicleKeySequence = useRef(1)

  const loadContracts = async (options?: { background?: boolean }): Promise<PactaContractSummary[]> => {
    const background = Boolean(options?.background && contractsCache.read())
    try {
      const res = await api.listContracts({ kind: 'all', status: 'active' })
      contractsCache.write(res)
      setContracts(res.contracts)
      return res.contracts
    } catch (cause) {
      if (!background) {
        toast(cause instanceof ApiError ? cause.message : '加载有效合同列表失败', 'error')
      }
      return contracts
    } finally {
      if (!background) setLoadingContracts(false)
    }
  }

  useEffect(() => {
    void loadContracts({ background: Boolean(initialCachedContracts) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    setOperatorPhoneDraft(bootstrap.preferences?.phone || bootstrap.actor.phone || '')
  }, [bootstrap.preferences?.phone, bootstrap.actor.phone])

  // Restore same-tab session draft on first load if no external launch is pending
  useEffect(() => {
    if (loadingContracts || sessionInitializedRef.current) return
    sessionInitializedRef.current = true
    if (launch || !persistSession) return

    try {
      const raw = window.sessionStorage.getItem(storageKey)
      if (!raw) return
      const parsed = JSON.parse(raw) as Partial<PersistedPactaDraftSession> | null
      if (!parsed || parsed.version !== 1 || !parsed.draft) return
      const blank = createBlankDraftValues(docBootstrap)
      const mergedDraft = syncDraftFromLineItems(
        {
          ...blank,
          ...parsed.draft,
          lineItems: normalizeLineItems(docBootstrap, parsed.draft),
        },
        docBootstrap,
      )
      setDraft(mergedDraft)
      setPurchaseContractId(parsed.purchaseContractId ?? '')
      setSaleContractId(parsed.saleContractId ?? '')
      if (Array.isArray(parsed.rawInputs)) setRawInputs(parsed.rawInputs)
      if (Array.isArray(parsed.vehicleRawInputs)) setVehicleRawInputs(parsed.vehicleRawInputs)
      if (parsed.recognitionMode === 'multi') setRecognitionMode('multi')
      if (typeof parsed.isMultiLineMode === 'boolean') setIsMultiLineMode(parsed.isMultiLineMode)
      if (parsed.signatureLayers) setSignatureLayers(parsed.signatureLayers)
    } catch {
      // ignore corrupted storage
    }
  }, [loadingContracts, launch, persistSession, storageKey, docBootstrap])

  // Apply external launch (from purchase contract, sale contract, contract group, or pending batch)
  useEffect(() => {
    if (loadingContracts || !launch) return
    const nonce = launch.nonce ?? 0
    if (appliedLaunchNonceRef.current === nonce) return
    appliedLaunchNonceRef.current = nonce

    if (launch.mode === 'from_batch' && launch.batchId) {
      let cancelled = false
      const idsToLoad = [launch.batchId, ...(launch.mergeBatchIds ?? [])]
      void Promise.all(idsToLoad.map((id) => api.getDispatch(id)))
        .then((results) => {
          if (cancelled) return
          const primary = results[0]?.batch
          if (!primary) return
          const extras = results.slice(1).map((r) => r.batch)
          const hydrated = hydrateDraftFromBatch({
            batch: primary,
            extraBatches: extras,
            docBootstrap,
            catalog: bootstrap.catalog,
            contracts,
          })
          setEditingBatch(primary)
          setMergeBatchIds(extras.map((b) => b.id))
          setDraft(hydrated.draft)
          setPurchaseContractId(hydrated.purchaseContractId)
          setSaleContractId(hydrated.saleContractId)
          setRecognitionMode(hydrated.recognitionMode)
          setIsMultiLineMode(hydrated.isMultiLineMode)
          setRawInputs(createEmptyRawInputs())
          setVehicleRawInputs(createEmptyRawInputs())
          setSignatureLayers(createEmptySignatureLayers())
          setExpandedLineItems(new Set([0]))
          onClearLaunch()
        })
        .catch((cause) => {
          if (!cancelled) {
            toast(cause instanceof ApiError ? cause.message : '加载待排车批次失败', 'error')
            onClearLaunch()
          }
        })
      return () => {
        cancelled = true
      }
    }

    if (launch.mode === 'direct' && !launch.purchaseContractId && !launch.saleContractId) {
      setEditingBatch(null)
      setMergeBatchIds([])
      setDraft(createBlankDraftValues(docBootstrap))
      setPurchaseContractId('')
      setSaleContractId('')
      setRawInputs(createEmptyRawInputs())
      setVehicleRawInputs(createEmptyRawInputs())
      setRecognitionMode('single')
      setIsMultiLineMode(false)
      setSignatureLayers(createEmptySignatureLayers())
      setExpandedLineItems(new Set([0]))
      onClearLaunch()
      return
    }

    const pair = resolveInitialContractPair(launch, contracts)
    const prefilled = buildPrefilledDraftFromContracts({
      docBootstrap,
      bootstrap,
      purchaseContract: pair.purchaseContract,
      saleContract: pair.saleContract,
      productId: pair.productId,
    })
    setEditingBatch(null)
    setMergeBatchIds([])
    setDraft(prefilled)
    setPurchaseContractId(pair.purchaseContract?.contractId ?? '')
    setSaleContractId(pair.saleContract?.contractId ?? '')
    setRawInputs(createEmptyRawInputs())
    setVehicleRawInputs(createEmptyRawInputs())
    setRecognitionMode('single')
    setIsMultiLineMode(false)
    setSignatureLayers(createEmptySignatureLayers())
    setExpandedLineItems(new Set([0]))
    if (pair.autoPairedOpposite) {
      toast('同归组仅有一份对应合同，已自动双侧带入（可随时切换）', 'info')
    }
    onClearLaunch()
  }, [loadingContracts, launch, contracts, docBootstrap, bootstrap, onClearLaunch])

  // Persist session draft for zero-prompt tab switching (only when not editing a saved batch)
  useEffect(() => {
    if (!sessionInitializedRef.current || editingBatch || !persistSession) return
    try {
      const payload: PersistedPactaDraftSession = {
        version: 1,
        draft,
        purchaseContractId,
        saleContractId,
        rawInputs,
        vehicleRawInputs,
        recognitionMode,
        isMultiLineMode,
        signatureLayers,
      }
      window.sessionStorage.setItem(storageKey, JSON.stringify(payload))
    } catch {
      // ignore storage errors
    }
  }, [
    storageKey,
    persistSession,
    editingBatch,
    draft,
    purchaseContractId,
    saleContractId,
    rawInputs,
    vehicleRawInputs,
    recognitionMode,
    isMultiLineMode,
    signatureLayers,
  ])

  const purchaseContracts = useMemo(
    () => contracts.filter((c) => c.contractKind === 'purchase'),
    [contracts],
  )
  const saleContracts = useMemo(
    () => contracts.filter((c) => c.contractKind === 'sale'),
    [contracts],
  )
  const purchaseContract = useMemo(
    () => purchaseContracts.find((c) => c.contractId === purchaseContractId) ?? null,
    [purchaseContracts, purchaseContractId],
  )
  const saleContract = useMemo(
    () => saleContracts.find((c) => c.contractId === saleContractId) ?? null,
    [saleContracts, saleContractId],
  )

  const primaryProductId = draft.lineItems[0]?.productId || draft.productId || ''
  const purchaseOptions = useMemo(
    () => sortAndFormatPactaContractOptions(purchaseContracts, saleContract, primaryProductId),
    [purchaseContracts, saleContract, primaryProductId],
  )
  const saleOptions = useMemo(
    () => sortAndFormatPactaContractOptions(saleContracts, purchaseContract, primaryProductId),
    [saleContracts, purchaseContract, primaryProductId],
  )

  const activeDraftLines = useMemo(
    () => extractActiveDraftLines(draft, bootstrap.catalog),
    [draft, bootstrap.catalog],
  )
  const primaryActiveQty = activeDraftLines.length === 1 ? activeDraftLines[0]!.orderedBoxQty : 0
  const purchaseProductProgress = useMemo(
    () => purchaseContract?.productProgress.find((p) => p.productId === primaryProductId) ?? null,
    [purchaseContract, primaryProductId],
  )
  const saleProductProgress = useMemo(
    () => saleContract?.productProgress.find((p) => p.productId === primaryProductId) ?? null,
    [saleContract, primaryProductId],
  )

  // Live cross-contract split preview when single-line qty exceeds remaining quota
  useEffect(() => {
    if (!primaryProductId || primaryActiveQty <= 0) {
      setPurchaseSplitPreview(null)
      setSaleSplitPreview(null)
      return
    }
    const needPurchaseSplit = Boolean(
      purchaseContract &&
        purchaseProductProgress &&
        !purchaseProductProgress.isFrameworkUnlimited &&
        purchaseProductProgress.remainingAvailableQty != null &&
        purchaseProductProgress.remainingAvailableQty < primaryActiveQty,
    )
    const needSaleSplit = Boolean(
      saleContract &&
        saleProductProgress &&
        !saleProductProgress.isFrameworkUnlimited &&
        saleProductProgress.remainingAvailableQty != null &&
        saleProductProgress.remainingAvailableQty < primaryActiveQty,
    )
    if (!needPurchaseSplit) setPurchaseSplitPreview(null)
    if (!needSaleSplit) setSaleSplitPreview(null)
    if (!needPurchaseSplit && !needSaleSplit) return

    let cancelled = false
    const timer = window.setTimeout(() => {
      if (needPurchaseSplit && purchaseContract && purchaseProductProgress) {
        void api
          .previewSplit({
            primaryContractId: purchaseContract.contractId,
            productId: primaryProductId,
            requestedBoxQty: primaryActiveQty,
            unitWeightKg: purchaseProductProgress.unitWeightKg,
          })
          .then((res) => {
            if (!cancelled) setPurchaseSplitPreview(res.preview)
          })
          .catch(() => {
            if (!cancelled) setPurchaseSplitPreview(null)
          })
      }
      if (needSaleSplit && saleContract && saleProductProgress) {
        void api
          .previewSplit({
            primaryContractId: saleContract.contractId,
            productId: primaryProductId,
            requestedBoxQty: primaryActiveQty,
            unitWeightKg: saleProductProgress.unitWeightKg,
          })
          .then((res) => {
            if (!cancelled) setSaleSplitPreview(res.preview)
          })
          .catch(() => {
            if (!cancelled) setSaleSplitPreview(null)
          })
      }
    }, 180)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [purchaseContract, purchaseProductProgress, saleContract, saleProductProgress, primaryProductId, primaryActiveQty])

  const effectiveSignatureLayers = useMemo(
    () => applyAutomaticSigningLayers(docBootstrap, draft, signatureLayers),
    [docBootstrap, draft, signatureLayers],
  )
  const resolved = useMemo(
    () => resolveDocument(docBootstrap, draft, effectiveSignatureLayers),
    [docBootstrap, draft, effectiveSignatureLayers],
  )

  const arrivalOffsetDays = readArrivalOffsetDays(draft.pickupDate, draft.arrivalDate)
  const contractRequired = draftRequiresContract(draft, docBootstrap.masterData.products)
  const missingFields = getDraftExportMissingFields(draft, docBootstrap.masterData.products)
  const attentionMissingFields = getDraftAttentionMissingFields(draft, docBootstrap.masterData.products)
  const canExport = missingFields.length === 0
  const canSavePending = activeDraftLines.length > 0
  const highlightMissing = attentionMissingFields.length > 0
  const draftCompletionPercent = Math.round(
    ((Math.max(0, 12 - missingFields.length) / 12) * 100),
  )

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

  const hasMissingField = (label: string): false | 'required' | 'optional' => {
    if (!highlightMissing) return false
    if (missingFields.includes(label)) return 'required'
    return attentionMissingFields.includes(label) ? 'optional' : false
  }
  const hasLineMissing = hasMissingField('产品')

  const vehicleGroups = useMemo<DraftVehicleGroup[]>(() => {
    const groups = new Map<string, DraftVehicleGroup>()
    draft.lineItems.forEach((item, index) => {
      const key = vehicleKeyForLine(item, index, recognitionMode)
      if (!key) return
      const current = groups.get(key) ?? { key, lineIndexes: [] }
      current.lineIndexes.push(index)
      groups.set(key, current)
    })
    return Array.from(groups.values())
  }, [draft.lineItems, recognitionMode])

  const recognitionSlotGroups = useMemo(() => {
    const actualGroups = vehicleGroups.map((group) => ({ ...group, isPlaceholder: false }))
    const assigned = new Set(actualGroups.flatMap((g) => g.lineIndexes))
    const placeholders = draft.lineItems.flatMap((_, index) =>
      assigned.has(index) ? [] : [{ key: `recognition-slot-${index}`, lineIndexes: [index], isPlaceholder: true }],
    )
    return [...actualGroups, ...placeholders].sort((a, b) => (a.lineIndexes[0] ?? 0) - (b.lineIndexes[0] ?? 0))
  }, [draft.lineItems, vehicleGroups])

  const recognitionVehicleGroups =
    recognitionMode === 'single'
      ? recognitionSlotGroups.filter((group) => !group.isPlaceholder)
      : recognitionSlotGroups

  const selectableProductOptions = useMemo(
    () =>
      docBootstrap.masterData.products.map((product) => {
        const formal = getProductFormalName(product)
        const duplicate = docBootstrap.masterData.products.some(
          (other) => other.id !== product.id && getProductFormalName(other) === formal,
        )
        const displayName =
          duplicate && formal && product.specification.trim()
            ? `${formal} ${product.specification.trim()}`
            : formal
        return {
          value: product.id,
          label: getProductInternalName({ ...product, officialName: displayName }),
        }
      }),
    [docBootstrap.masterData.products],
  )

  const selectableShipFromOptions = useMemo(
    () =>
      bootstrap.catalog.shipFromWarehouses.map((w) => ({
        value: w.id,
        label: w.region ? `${w.name}（${w.region}）` : w.name,
      })),
    [bootstrap.catalog.shipFromWarehouses],
  )

  const selectedShipFromWarehouseId = useMemo(
    () => bootstrap.catalog.shipFromWarehouses.find((w) => w.name === draft.pickupWarehouseName)?.id ?? '',
    [bootstrap.catalog.shipFromWarehouses, draft.pickupWarehouseName],
  )

  const availableCustomerWarehouses = useMemo(() => {
    if (!draft.customerId) return bootstrap.catalog.receivingWarehouses
    const matched = bootstrap.catalog.receivingWarehouses.filter(
      (w) => w.entityIds.includes(draft.customerId) || w.entityIds.length === 0,
    )
    return matched.length > 0 ? matched : bootstrap.catalog.receivingWarehouses
  }, [bootstrap.catalog.receivingWarehouses, draft.customerId])

  const selectableWarehouseOptions = useMemo(
    () =>
      availableCustomerWarehouses.map((w) => ({
        value: w.id,
        label: w.receiverAddress ? `${w.name}（${w.receiverAddress}）` : w.name,
      })),
    [availableCustomerWarehouses],
  )

  const upstreamCompanyOptions = useMemo(() => {
    const list = bootstrap.catalog.upstreamCompanies.map((u) => ({
      value: u.name,
      label: u.shortName && u.shortName !== u.name ? `${u.shortName}（${u.name}）` : u.name,
    }))
    if (draft.upstreamCompanyName && !list.some((o) => o.value === draft.upstreamCompanyName)) {
      return [{ value: draft.upstreamCompanyName, label: draft.upstreamCompanyName }, ...list]
    }
    return list
  }, [bootstrap.catalog.upstreamCompanies, draft.upstreamCompanyName])

  const signaturePresets = useMemo(
    () => docBootstrap.signingPresets.filter((p) => p.kind === 'signature'),
    [docBootstrap.signingPresets],
  )
  const stampPresets = useMemo(() => {
    const companyId =
      signingTargetSide === 'pickup'
        ? draft.pickupServiceCompanyId || draft.serviceCompanyId
        : draft.deliveryServiceCompanyId || draft.serviceCompanyId
    return docBootstrap.signingPresets.filter(
      (p) => p.kind === 'stamp' && isFormDeskShippingStamp(p) && (!companyId || p.serviceCompanyId === companyId),
    )
  }, [docBootstrap.signingPresets, signingTargetSide, draft.pickupServiceCompanyId, draft.deliveryServiceCompanyId, draft.serviceCompanyId])

  const selectedLayer = useMemo(() => {
    if (!selectedSignatureLayer) return null
    return signatureLayers[selectedSignatureLayer.side].find((l) => l.id === selectedSignatureLayer.id) ?? null
  }, [signatureLayers, selectedSignatureLayer])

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

  const previewFieldOptions = useMemo<Partial<Record<PreviewEditableField, PreviewFieldOption[]>>>(
    () => ({
      serviceCompanyId: docBootstrap.masterData.serviceCompanies.map((c) => ({ value: c.id, label: c.shortName || c.name })),
      customerId: docBootstrap.masterData.customers.map((c) => ({ value: c.id, label: c.shortName || c.name })),
      productId: selectableProductOptions,
      upstreamCompanyName: upstreamCompanyOptions,
      upstreamContractNumber: purchaseOptions.map((o) => ({ value: purchaseContracts.find((c) => c.contractId === o.value)?.originalContractNumber || o.value, label: o.label })),
      downstreamContractNumber: saleOptions.map((o) => ({ value: saleContracts.find((c) => c.contractId === o.value)?.originalContractNumber || o.value, label: o.label })),
    }),
    [docBootstrap.masterData, selectableProductOptions, upstreamCompanyOptions, purchaseOptions, saleOptions, purchaseContracts, saleContracts],
  )

  function updateDraftField<K extends keyof DraftFormValues>(field: K, value: DraftFormValues[K]) {
    const current = latestDraftRef.current
    let next: DraftFormValues = { ...current, [field]: value }
    if (field === 'pickupServiceCompanyId' && !current.serviceCompanyId) {
      next.serviceCompanyId = String(value)
    }
    if (field === 'deliveryServiceCompanyId' && !current.serviceCompanyId) {
      next.serviceCompanyId = String(value)
    }
    if (field === 'pickupDate' && typeof value === 'string') {
      if (!current.shippingDate || current.shippingDate === current.pickupDate) {
        next.shippingDate = value
      }
      if (value) {
        next.arrivalDate = calculateArrivalDate(value, arrivalOffsetDays)
      }
    }
    if (field === 'receiverWarehouseName' && typeof value === 'string') {
      next.destinationName = value
      next = syncReceiverWarehouseFromMasterData(next, docBootstrap)
    }
    if (field === 'productId' && typeof value === 'string') {
      const nextLineItems = [...next.lineItems]
      nextLineItems[0] = { ...(nextLineItems[0] ?? createEmptyLineItem()), productId: value }
      next.lineItems = nextLineItems
      const prod = docBootstrap.masterData.products.find((p) => p.id === value)
      if (prod) {
        setRawInputs((curr) => {
          const copy = [...curr]
          copy[0] = syncProductLineInRawInput(copy[0] ?? '', getProductFormalName(prod))
          return copy
        })
      }
    }
    const synchronized = syncDraftFromLineItems(next, docBootstrap)
    latestDraftRef.current = synchronized
    setDraft(synchronized)
  }

  function handleSelectPurchaseContract(nextContractId: string) {
    setPurchaseContractId(nextContractId)
    const selected = purchaseContracts.find((c) => c.contractId === nextContractId) ?? null
    const current = latestDraftRef.current
    if (!selected) {
      updateDraftField('upstreamContractNumber', '')
      return
    }
    const upstreamEntityId = selected.counterpartyEntityIds[0] ?? ''
    const upstreamEntity = upstreamEntityId
      ? bootstrap.catalog.entities.find((e) => e.id === upstreamEntityId)
      : null
    const upstreamName = upstreamEntity?.name || selected.counterpartyEntityNames[0] || current.upstreamCompanyName
    const nextPickupSvc = current.pickupServiceCompanyId || selected.ownEntityIds[0] || ''
    const nextProductId = current.productId || selected.productProgress[0]?.productId || ''
    const nextLineItems = current.lineItems.map((item, idx) =>
      idx === 0 && !item.productId && nextProductId ? { ...item, productId: nextProductId } : item,
    )
    const next = syncDraftFromLineItems(
      {
        ...current,
        upstreamContractNumber: selected.originalContractNumber || selected.code,
        upstreamCompanyName: upstreamName,
        pickupServiceCompanyId: nextPickupSvc,
        serviceCompanyId: current.serviceCompanyId || nextPickupSvc,
        productId: nextProductId,
        lineItems: nextLineItems,
      },
      docBootstrap,
    )
    latestDraftRef.current = next
    setDraft(next)
  }

  function handleSelectSaleContract(nextContractId: string) {
    setSaleContractId(nextContractId)
    const selected = saleContracts.find((c) => c.contractId === nextContractId) ?? null
    const current = latestDraftRef.current
    if (!selected) {
      updateDraftField('downstreamContractNumber', '')
      return
    }
    const nextCustomerId = selected.counterpartyEntityIds[0] || current.customerId
    const headerDefaults = nextCustomerId ? bootstrap.preferences?.customerHeaderDefaults?.[nextCustomerId] : undefined
    const nextDeliverySvc =
      current.deliveryServiceCompanyId ||
      headerDefaults?.deliveryServiceEntityId ||
      selected.ownEntityIds[0] ||
      ''
    const nextProductId = current.productId || selected.productProgress[0]?.productId || ''
    const nextLineItems = current.lineItems.map((item, idx) =>
      idx === 0 && !item.productId && nextProductId ? { ...item, productId: nextProductId } : item,
    )
    const next = syncDraftFromLineItems(
      {
        ...current,
        downstreamContractNumber: selected.originalContractNumber || selected.code,
        customerId: nextCustomerId,
        deliveryServiceCompanyId: nextDeliverySvc,
        serviceCompanyId: current.serviceCompanyId || nextDeliverySvc,
        productId: nextProductId,
        lineItems: nextLineItems,
      },
      docBootstrap,
    )
    latestDraftRef.current = next
    setDraft(next)
  }

  function selectShipFromWarehouse(warehouseId: string) {
    const wh = bootstrap.catalog.shipFromWarehouses.find((w) => w.id === warehouseId)
    if (!wh) return
    const current = latestDraftRef.current
    const next = syncDraftFromLineItems(
      {
        ...current,
        pickupWarehouseName: wh.name,
        originName: wh.region || wh.name,
      },
      docBootstrap,
    )
    latestDraftRef.current = next
    setDraft(next)
  }

  function selectCustomerWarehouse(warehouseId: string) {
    const wh = availableCustomerWarehouses.find((w) => w.id === warehouseId)
    if (!wh) return
    const current = latestDraftRef.current
    const next = syncReceiverWarehouseFromMasterData(
      {
        ...current,
        receiverWarehouseId: wh.id,
        receiverWarehouseName: wh.name,
        destinationName: wh.region || wh.name,
        receiverName: wh.receiverName || '',
        receiverPhone: wh.receiverPhone || '',
        receiverAddress: wh.receiverAddress || '',
      },
      docBootstrap,
    )
    const synchronized = syncDraftFromLineItems(next, docBootstrap)
    latestDraftRef.current = synchronized
    setDraft(synchronized)
  }

  function selectVehicleWarehouse(index: number, warehouseId: string) {
    const wh = availableCustomerWarehouses.find((w) => w.id === warehouseId)
    if (!wh) return
    const current = latestDraftRef.current
    const vKey = vehicleKeyForLine(current.lineItems[index] ?? createEmptyLineItem(), index, recognitionMode)
    const nextLineItems = current.lineItems.map((item, lineIndex) => {
      if (vehicleKeyForLine(item, lineIndex, recognitionMode) !== vKey) return item
      return {
        ...item,
        vehicleKey: vKey,
        receiverWarehouseId: wh.id,
        receiverWarehouseName: wh.name,
        destinationName: wh.region || wh.name,
        receiverName: wh.receiverName || '',
        receiverPhone: wh.receiverPhone || '',
        receiverAddress: wh.receiverAddress || '',
      }
    })
    const synchronized = syncDraftFromLineItems(
      {
        ...current,
        ...(index === 0
          ? {
              receiverWarehouseId: wh.id,
              receiverWarehouseName: wh.name,
              destinationName: wh.region || wh.name,
              receiverName: wh.receiverName || '',
              receiverPhone: wh.receiverPhone || '',
              receiverAddress: wh.receiverAddress || '',
            }
          : {}),
        lineItems: nextLineItems,
      },
      docBootstrap,
    )
    latestDraftRef.current = synchronized
    setDraft(synchronized)
  }

  function updateLineItem(index: number, field: keyof DraftLineItem, value: string) {
    const current = latestDraftRef.current
    const nextLineItems = [...current.lineItems]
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
    const linked =
      field === 'destinationName' || field === 'receiverWarehouseName'
        ? { destinationName: normalizedValue, receiverWarehouseName: normalizedValue }
        : { [field]: normalizedValue }
    const nextItem: DraftLineItem = {
      ...(nextLineItems[index] ?? createEmptyLineItem()),
      ...linked,
      ...manualFlags,
    }
    if (field === 'destinationName' || field === 'receiverWarehouseName') {
      const matched = findReceiverWarehouseMatch(docBootstrap, current.customerId, normalizedValue, nextItem.receiverWarehouseId)
      nextLineItems[index] = { ...syncReceiverFields(nextItem, matched), receiverWarehouseId: matched?.id }
    } else {
      nextLineItems[index] = nextItem
    }
    const synchronized = syncDraftFromLineItems({ ...current, lineItems: nextLineItems }, docBootstrap)
    latestDraftRef.current = synchronized
    setDraft(synchronized)
  }

  function updateVehicleFields(index: number, field: keyof DraftLineItem, value: string) {
    const current = latestDraftRef.current
    const vKey = vehicleKeyForLine(current.lineItems[index] ?? createEmptyLineItem(), index, recognitionMode)
    const nextLineItems = current.lineItems.map((item, lineIndex) => {
      if (vehicleKeyForLine(item, lineIndex, recognitionMode) !== vKey) return item
      const linked =
        field === 'destinationName' || field === 'receiverWarehouseName'
          ? { destinationName: value, receiverWarehouseName: value, receiverWarehouseId: undefined }
          : { [field]: value }
      return {
        ...item,
        vehicleKey: vKey,
        ...linked,
        ...(receiverFields.some((k) => k === field)
          ? { receiverManualFields: [...new Set([...(item.receiverManualFields ?? []), field as (typeof receiverFields)[number]])] }
          : {}),
      } as DraftLineItem
    })
    const synchronized = syncDraftFromLineItems({ ...current, lineItems: nextLineItems }, docBootstrap)
    latestDraftRef.current = synchronized
    setDraft(synchronized)
  }

  function createVehicleKey() {
    const used = new Set(draft.lineItems.map((i) => i.vehicleKey?.trim()).filter(Boolean))
    let candidate = vehicleKeySequence.current + 1
    while (used.has(`vehicle-${candidate}`)) candidate += 1
    vehicleKeySequence.current = candidate
    return `vehicle-${candidate}`
  }

  function addVehicle() {
    const current = latestDraftRef.current
    const availableIndex = current.lineItems.findIndex(
      (item, idx) => !item.vehicleKey && idx !== 0 && !lineHasCargoContent(item) && !item.vehicleNumber && !item.driverName,
    )
    if (availableIndex < 0) {
      toast(`最多可维护 ${DOCUMENT_DETAIL_LINE_COUNT} 条货物，请先删除不需要的货物。`, 'error')
      return
    }
    const nextLineItems = [...current.lineItems]
    nextLineItems[availableIndex] = {
      ...createEmptyLineItem(),
      vehicleKey: createVehicleKey(),
      productId: current.lineItems[0]?.productId || current.productId || '',
    }
    const synchronized = syncDraftFromLineItems({ ...current, lineItems: nextLineItems }, docBootstrap)
    latestDraftRef.current = synchronized
    setDraft(synchronized)
    setExpandedLineItems((curr) => new Set([...curr, availableIndex]))
  }

  function removeVehicle(vehicleKey: string) {
    const removed = draft.lineItems.flatMap((item, idx) =>
      vehicleKeyForLine(item, idx, recognitionMode) === vehicleKey ? [idx] : [],
    )
    const nextLineItems = draft.lineItems.map((item, idx) =>
      vehicleKeyForLine(item, idx, recognitionMode) === vehicleKey ? createEmptyLineItem() : item,
    )
    setDraft(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, docBootstrap))
    setRawInputs((curr) => curr.map((v, idx) => (removed.includes(idx) ? '' : v)))
    setVehicleRawInputs((curr) => curr.map((v, idx) => (removed.includes(idx) ? '' : v)))
  }

  function addCargoToVehicle(vehicleKey: string) {
    const group = vehicleGroups.find((g) => g.key === vehicleKey)
    if (!group) return
    const freeIndex = draft.lineItems.findIndex(
      (item, idx) => !item.vehicleKey && idx !== 0 && !lineHasCargoContent(item) && !item.vehicleNumber && !item.driverName,
    )
    if (freeIndex < 0) {
      toast(`最多可维护 ${DOCUMENT_DETAIL_LINE_COUNT} 条货物。`, 'error')
      return
    }
    const primary = draft.lineItems[group.lineIndexes[0] ?? 0] ?? createEmptyLineItem()
    const nextLineItems = [...draft.lineItems]
    nextLineItems[freeIndex] = {
      ...createEmptyLineItem(),
      vehicleKey,
      vehicleNumber: primary.vehicleNumber,
      vehicleType: primary.vehicleType,
      driverName: primary.driverName,
      driverPhone: primary.driverPhone,
      driverIdCard: primary.driverIdCard,
      destinationName: primary.destinationName,
      receiverWarehouseName: primary.receiverWarehouseName,
      receiverName: primary.receiverName,
      receiverPhone: primary.receiverPhone,
      receiverAddress: primary.receiverAddress,
      customerReceivingTime: primary.customerReceivingTime,
      pickupNotes: primary.pickupNotes,
      deliveryNotes: primary.deliveryNotes,
    }
    setDraft(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, docBootstrap))
    setIsMultiLineMode(true)
  }

  function removeCargoFromVehicle(vehicleKey: string, index: number) {
    const group = vehicleGroups.find((g) => g.key === vehicleKey)
    if (!group || group.lineIndexes.length <= 1) {
      toast('每辆车至少保留一条货物；如不需要该车，请删除车辆。', 'error')
      return
    }
    const nextLineItems = [...draft.lineItems]
    nextLineItems[index] = createEmptyLineItem()
    setDraft(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, docBootstrap))
  }

  function handleMultiLineModeToggle() {
    if (isMultiLineMode) {
      setRawInputs(mergeRawInputsFromMultiLine(rawInputs, vehicleRawInputs, recognitionVehicleGroups))
      setVehicleRawInputs(createEmptyRawInputs())
      setIsMultiLineMode(false)
      return
    }
    const sep = separateRawInputsForMultiLine(rawInputs, recognitionVehicleGroups)
    const templated = applyMultiLineRawInputTemplates(sep.rawInputs, sep.vehicleRawInputs, recognitionVehicleGroups)
    setRawInputs(templated.rawInputs)
    setVehicleRawInputs(templated.vehicleRawInputs)
    setIsMultiLineMode(true)
  }

  function handleRecognitionModeChange(nextMode: RecognitionMode) {
    if (nextMode === recognitionMode) return
    const hasExtra = recognitionVehicleGroups
      .slice(1)
      .some((g) => groupHasRecognitionContent(rawInputs, g, vehicleRawInputs))
    if (nextMode === 'single' && (vehicleGroups.length > 1 || hasExtra)) {
      toast('当前已有多辆车，请先删除多余车辆后再切换单车模式。', 'error')
      return
    }
    if (isMultiLineMode) {
      setRawInputs(mergeRawInputsFromMultiLine(rawInputs, vehicleRawInputs, recognitionVehicleGroups))
      setVehicleRawInputs(createEmptyRawInputs())
      setIsMultiLineMode(false)
    }
    setRecognitionMode(nextMode)
    if (nextMode === 'multi') {
      setDraft(syncDraftFromLineItems(applyVehicleKeys(draft, nextMode), docBootstrap))
    }
  }

  function handleRecognize() {
    const sourceRawInput = buildRawInputForRecognition(
      rawInputs,
      vehicleRawInputs,
      recognitionVehicleGroups,
      recognitionMode,
      isMultiLineMode,
    )
    if (!sourceRawInput.trim()) {
      toast('请先粘贴原始信息。', 'error')
      return
    }
    const baseDraft = latestDraftRef.current
    const result = recognizeDraftFromRawInput(docBootstrap, baseDraft, sourceRawInput)
    const nextDraft = syncDraftFromLineItems(applyVehicleKeys(result.draftValues, recognitionMode), docBootstrap)
    latestDraftRef.current = nextDraft
    setDraft(nextDraft)
    const compacted = compactRecognizedRawInputs(rawInputs, vehicleRawInputs, recognitionVehicleGroups)
    setRawInputs(compacted.rawInputs)
    setVehicleRawInputs(compacted.vehicleRawInputs)
    setUnrecognizedItems(result.warnings)
    const totalCount = result.stats.recognizedCount
    const unmatchedCount = Math.max(totalCount - result.stats.matchedCount, 0)
    toast(`识别填入 ${result.stats.matchedCount}/${totalCount} 项，还有 ${unmatchedCount} 项未填入。`, 'success')
  }

  function applyArrivalOffsetDays(days: number) {
    const clamped = Math.max(0, Math.min(30, days))
    setArrivalOffsetInput(String(clamped))
    if (draft.pickupDate) {
      updateDraftField('arrivalDate', calculateArrivalDate(draft.pickupDate, clamped))
    }
  }

  function handleResetBlank() {
    setEditingBatch(null)
    setMergeBatchIds([])
    setPurchaseContractId('')
    setSaleContractId('')
    setDraft(createBlankDraftValues(docBootstrap))
    setRawInputs(createEmptyRawInputs())
    setVehicleRawInputs(createEmptyRawInputs())
    setRecognitionMode('single')
    setIsMultiLineMode(false)
    setSignatureLayers(createEmptySignatureLayers())
    setExpandedLineItems(new Set([0]))
    try {
      window.sessionStorage.removeItem(storageKey)
    } catch {
      // ignore
    }
  }

  async function handleSavePendingOrder() {
    const { payload, error } = buildPactaOrderPayloadFromDraft({
      draft,
      catalog: bootstrap.catalog,
      purchaseContract,
      saleContract,
      purchaseSplitPreview,
      saleSplitPreview,
      includeVehicles: false,
      mergeBatchIds,
    })
    if (!payload || error) {
      toast(error || '请先选择产品并填写数量', 'error')
      return
    }
    setSavingPending(true)
    try {
      const saved = editingBatch
        ? await api.updateOrder(editingBatch.id, payload)
        : await api.createOrder(payload)
      setEditingBatch(saved.batch)
      setMergeBatchIds([])
      const modeLabel =
        purchaseContract && saleContract
          ? '双合同余量已同步占住'
          : purchaseContract
            ? '上游采购合同余量已占住'
            : saleContract
              ? '下游销售合同余量已占住'
              : '已进入待归属单据'
      toast(`${editingBatch ? '已更新' : '已保存'}待排车订单 ${saved.batchCode}（${modeLabel}）`, 'success')
      await loadContracts()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存待排车订单失败', 'error')
    } finally {
      setSavingPending(false)
    }
  }

  async function handleExport() {
    if (!canExport) {
      toast(`请先补全：${missingFields.join('、')}`, 'error')
      return
    }
    const { payload, error } = buildPactaOrderPayloadFromDraft({
      draft,
      catalog: bootstrap.catalog,
      purchaseContract,
      saleContract,
      purchaseSplitPreview,
      saleSplitPreview,
      includeVehicles: true,
      mergeBatchIds,
    })
    if (!payload || error) {
      toast(error || '请先补全产品与数量信息', 'error')
      return
    }

    setExporting(true)
    try {
      const saved = editingBatch
        ? await api.updateOrder(editingBatch.id, payload)
        : await api.createOrder(payload)
      const batchId = saved.dispatchBatchId
      const vehicleGroupId = saved.batch.vehicles[0]?.id ?? null
      const exportDraft: DraftFormValues = { ...draft, dispatchSessionId: batchId }
      const deliveryCount = Math.max(resolved.deliveryDocuments.length, 1)

      const pickupPdf = await api.exportDocumentPdf('pickup', {
        dispatchBatchId: batchId,
        vehicleGroupId,
        draft: exportDraft,
        signatureLayers: effectiveSignatureLayers,
      })
      triggerBlobDownload(pickupPdf.blob, pickupPdf.filename)

      for (let i = 0; i < deliveryCount; i += 1) {
        const deliveryPdf = await api.exportDocumentPdf('delivery', {
          dispatchBatchId: batchId,
          vehicleGroupId: saved.batch.vehicles[i]?.id ?? vehicleGroupId,
          draft: exportDraft,
          signatureLayers: effectiveSignatureLayers,
          ...(deliveryCount > 1 ? { deliveryIndex: i } : {}),
        })
        triggerBlobDownload(deliveryPdf.blob, deliveryPdf.filename)
      }

      toast(`已导出 ${deliveryCount + 1} 份 PDF 并完成批次 ${saved.batchCode} 派车扣减`, 'success')
      handleResetBlank()
      await loadContracts()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '制单导出失败', 'error')
    } finally {
      setExporting(false)
    }
  }

  async function handleSaveOperatorPhone() {
    setSavingOperatorPhone(true)
    try {
      await api.updatePreferences({ phone: operatorPhoneDraft.trim() })
      toast('负责人联系电话已保存', 'success')
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存联系电话失败', 'error')
    } finally {
      setSavingOperatorPhone(false)
    }
  }

  async function handleUploadOwnSignature(file: File | null | undefined) {
    if (!file) return
    setUploadingOwnSignature(true)
    try {
      const imageData = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(new Error('读取签名图片失败'))
        reader.readAsDataURL(file)
      })
      await api.uploadPersonalSignature({
        name: `${bootstrap.actor.displayName || bootstrap.actor.username}签名`,
        imageData,
      })
      toast('个人签名已更新', 'success')
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '上传个人签名失败', 'error')
    } finally {
      setUploadingOwnSignature(false)
    }
  }

  function addSignatureLayer(kind: SigningPresetKind) {
    const pool = kind === 'signature' ? signaturePresets : stampPresets
    const selectedId = kind === 'signature' ? selectedSignaturePresetId : selectedStampPresetId
    const preset = pool.find((p) => p.id === selectedId) ?? pool.find((p) => p.isDefault) ?? pool[0]
    if (!preset) {
      toast(kind === 'stamp' ? '当前主体未绑定图章' : '请先上传个人签名', 'error')
      return
    }
    const nextLayer = createSignatureLayerFromPreset(preset, signingTargetSide, signatureLayers[signingTargetSide].length)
    setSignatureLayers((prev) => ({
      ...prev,
      [signingTargetSide]: [...prev[signingTargetSide], nextLayer],
    }))
    setSelectedSignatureLayer({ side: signingTargetSide, id: nextLayer.id })
  }

  function updateSignatureLayerValues(
    side: ExportDocumentSide,
    id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) {
    setSignatureLayers((prev) => ({
      ...prev,
      [side]: prev[side].map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)),
    }))
  }

  function focusIncompleteField(field: string | null) {
    if (!field) return
    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.draft-info-panel input, .draft-info-panel textarea, .draft-info-panel .choice-select-trigger, .draft-lines-panel input, .draft-lines-panel textarea, .draft-lines-panel .choice-select-trigger',
      ),
    )
    const target = controls.find((control) => {
      if (control.getAttribute('aria-label') === field) return true
      if (control.getAttribute('placeholder') === (field === '车牌号' ? '车号' : field)) return true
      const labelEl = control.closest('.field')
      const labelText = labelEl
        ? Array.from(labelEl.children).find((c) => c.tagName === 'SPAN')?.textContent?.trim()
        : ''
      return labelText === field
    })
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }

  async function handleQuickCreateSaved(record: FolioRecord) {
    const target = quickCreateTarget
    setQuickCreateTarget(null)
    onDataChanged()
    if (!target) return
    const name = typeof record.fields['全名'] === 'string' ? record.fields['全名'].trim() : ''
    if (target === 'pickupServiceCompany') updateDraftField('pickupServiceCompanyId', record.id)
    else if (target === 'deliveryServiceCompany') updateDraftField('deliveryServiceCompanyId', record.id)
    else if (target === 'customer') updateDraftField('customerId', record.id)
    else if (target === 'upstreamCompany' && name) updateDraftField('upstreamCompanyName', name)
  }

  if (loadingContracts) {
    return (
      <Page title="制单台" className="workspace--draft">
        <LoadingState message="正在加载制单台与有效合同..." />
      </Page>
    )
  }

  const totalLayerCount = signatureLayers.pickup.length + signatureLayers.delivery.length

  return (
    <Page title="制单台" className="workspace--draft">
      <Modal
        className="unrecognized-info-dialog"
        open={unrecognizedItems.length > 0}
        title="未识别信息"
        onClose={() => setUnrecognizedItems([])}
      >
        <p className="summary-copy">以下内容没有匹配到资料或格式，请确认后手动补全。</p>
        <ScrollArea viewportClassName="unrecognized-info-dialog__viewport">
          <ul className="unrecognized-info-dialog__list">
            {unrecognizedItems.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </ScrollArea>
        <ModalActions>
          <Button variant="primary" onClick={() => setUnrecognizedItems([])}>
            知道了
          </Button>
        </ModalActions>
      </Modal>

      <FloatingPopover
        anchorRef={summaryTriggerRef}
        exclusiveGroup="pacta-draft-tools"
        initialFocus={summaryInitialFocus}
        label="制单完成度"
        open={isSummaryOpen}
        placement="top-end"
        returnFocusRef={summaryTriggerRef}
        role="dialog"
        width={340}
        onClose={() => {
          setIsSummaryOpen(false)
          setSummaryInitialFocus(false)
        }}
      >
        <div className="draft-completion" aria-label="制单完成度">
          <div className="draft-completion__summary">
            <strong>{canExport ? '可导出' : '不可导出'}</strong>
            <span>必填未完成 {missingFields.length} 项</span>
          </div>
          <div className="draft-completion__meter" aria-hidden="true">
            <span style={{ width: `${draftCompletionPercent}%` }} />
          </div>
          <Button disabled={!missingFields[0]} onClick={() => focusIncompleteField(missingFields[0] ?? null)}>
            定位第一个缺失字段
          </Button>
          {missingFields.length > 0 ? (
            <div aria-label="导出必填项">
              {missingFields.map((field) => (
                <Button key={field} onClick={() => focusIncompleteField(field)}>
                  补填{field}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      </FloatingPopover>

      <PreviewReturnScope>
        <div className="draft-top">
          <section className="panel draft-raw-panel">
            <div className="panel-heading">
              <h2>自动识别</h2>
              <div className="panel-heading__actions">
                <div className="recognition-mode-switch" role="group" aria-label="识别模式">
                  <button
                    aria-pressed={recognitionMode === 'single'}
                    className={
                      recognitionMode === 'single'
                        ? 'recognition-mode-switch__button recognition-mode-switch__button--active'
                        : 'recognition-mode-switch__button'
                    }
                    onClick={() => handleRecognitionModeChange('single')}
                    type="button"
                  >
                    单车模式
                  </button>
                  <button
                    aria-pressed={recognitionMode === 'multi'}
                    className={
                      recognitionMode === 'multi'
                        ? 'recognition-mode-switch__button recognition-mode-switch__button--active'
                        : 'recognition-mode-switch__button'
                    }
                    onClick={() => handleRecognitionModeChange('multi')}
                    type="button"
                  >
                    多车模式
                  </button>
                </div>
                <div className={isMultiLineMode ? 'recognition-action-stack recognition-action-stack--multiline' : 'recognition-action-stack'}>
                  <Button
                    aria-pressed={isMultiLineMode}
                    className="recognition-multiline-toggle"
                    icon={isMultiLineMode ? <Minus aria-hidden="true" size={14} /> : <Plus aria-hidden="true" size={14} />}
                    onClick={handleMultiLineModeToggle}
                  >
                    {isMultiLineMode ? '关闭多行模式' : '开启多行模式'}
                  </Button>
                  {isMultiLineMode ? null : (
                    <Button
                      icon={<Copy aria-hidden="true" size={14} />}
                      onClick={() =>
                        void copyTextToClipboard(RAW_INPUT_TEMPLATES[recognitionMode])
                          .then(() => toast('模板已复制。', 'success'))
                          .catch(() => toast('复制失败，请手动复制模板。', 'error'))
                      }
                    >
                      复制模板
                    </Button>
                  )}
                  <Button icon={<FileText aria-hidden="true" size={14} />} onClick={handleRecognize}>
                    识别填入
                  </Button>
                </div>
              </div>
            </div>
            <ScrollArea className="multi-recognition-list-scroll-area" viewportClassName="multi-recognition-list">
              {recognitionVehicleGroups.map((group, vehicleOffset) => {
                const vehicleIndex = vehicleOffset + 1
                const primaryLineIndex = group.lineIndexes[0] ?? 0
                return (
                  <article className="multi-recognition-card" key={group.key}>
                    <div className="multi-recognition-card__header">
                      <strong>第{vehicleIndex}车</strong>
                      <span>{group.isPlaceholder ? '待粘贴车辆信息' : `${group.lineIndexes.length} 条货物`}</span>
                    </div>
                    <ScrollArea className="recognition-cargo-inputs-scroll-area" viewportClassName="recognition-cargo-inputs">
                      {isMultiLineMode ? (
                        <>
                          <RecognitionRawInputBox
                            key={`${group.key}-vehicle`}
                            ariaLabel={`第${vehicleIndex}车车辆信息原文识别`}
                            className="raw-input multi-recognition-card__input"
                            copyAriaLabel={`复制第${vehicleIndex}车车辆信息模板`}
                            label="车辆信息"
                            placeholder={VEHICLE_RAW_INPUT_TEMPLATE}
                            template={VEHICLE_RAW_INPUT_TEMPLATE}
                            value={vehicleRawInputs[primaryLineIndex] ?? ''}
                            onChange={(val) =>
                              setVehicleRawInputs((curr) => curr.map((item, idx) => (idx === primaryLineIndex ? val : item)))
                            }
                            onCopyTemplate={(text) =>
                              void copyTextToClipboard(text)
                                .then(() => toast('模板已复制。', 'success'))
                                .catch(() => toast('复制失败', 'error'))
                            }
                          />
                          {group.lineIndexes.map((lineIndex, cargoIndex) => (
                            <RecognitionRawInputBox
                              key={`${group.key}-${lineIndex}`}
                              ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}原文识别`}
                              className="raw-input recognition-cargo-input__textarea"
                              copyAriaLabel={`复制第${vehicleIndex}车货物${cargoIndex + 1}模板`}
                              label={`货物 ${cargoIndex + 1}`}
                              placeholder={CARGO_RAW_INPUT_TEMPLATE}
                              template={CARGO_RAW_INPUT_TEMPLATE}
                              value={rawInputs[lineIndex] ?? ''}
                              onChange={(val) =>
                                setRawInputs((curr) => curr.map((item, idx) => (idx === lineIndex ? val : item)))
                              }
                              onCopyTemplate={(text) =>
                                void copyTextToClipboard(text)
                                  .then(() => toast('模板已复制。', 'success'))
                                  .catch(() => toast('复制失败', 'error'))
                              }
                            />
                          ))}
                        </>
                      ) : (
                        <label className="recognition-cargo-input" key={`${group.key}-${primaryLineIndex}`}>
                          <span>车辆与货物</span>
                          <TextAreaControl
                            aria-label={recognitionMode === 'single' && vehicleIndex === 1 ? '原文识别' : `第${vehicleIndex}车原文识别`}
                            className="raw-input multi-recognition-card__input"
                            placeholder={RAW_INPUT_EXAMPLE_PLACEHOLDER}
                            value={rawInputs[primaryLineIndex] ?? ''}
                            onChange={(event) =>
                              setRawInputs((curr) =>
                                curr.map((item, idx) => (idx === primaryLineIndex ? event.target.value : item)),
                              )
                            }
                          />
                        </label>
                      )}
                    </ScrollArea>
                    {isMultiLineMode ? (
                      <Button icon={<Plus aria-hidden="true" size={14} />} onClick={() => addCargoToVehicle(group.key)}>
                        添加货物填写框
                      </Button>
                    ) : null}
                  </article>
                )
              })}
            </ScrollArea>
          </section>

          <div className="draft-top__right">
            <section className={draftInfoPanelClassName}>
              <div className="panel-heading">
                <h2>提货单信息</h2>
                {highlightMissing ? <span className="muted">必填未完成 {missingFields.length} 项</span> : null}
              </div>
              <div className="draft-document-grid">
                <FilterGrid variant="compact">
                  <SelectField
                    showEmptyOption={false}
                    ariaLabel="提货抬头"
                    label="提货抬头"
                    options={docBootstrap.masterData.serviceCompanies.map((c) => ({ value: c.id, label: c.shortName || c.name }))}
                    sortOptions={false}
                    value={draft.pickupServiceCompanyId || draft.serviceCompanyId}
                    onChange={(value) => updateDraftField('pickupServiceCompanyId', value)}
                    highlight={hasMissingField('提货抬头')}
                    createAction={{ label: '新增我方主体', onSelect: () => setQuickCreateTarget('pickupServiceCompany') }}
                  />
                  <SelectField
                    showEmptyOption={false}
                    ariaLabel="上游公司"
                    label="上游公司"
                    options={upstreamCompanyOptions}
                    sortOptions={false}
                    value={draft.upstreamCompanyName}
                    onChange={(value) => updateDraftField('upstreamCompanyName', value)}
                    highlight={hasMissingField('上游公司')}
                    createAction={{ label: '新增上游公司', onSelect: () => setQuickCreateTarget('upstreamCompany') }}
                  />
                  <SelectField
                    ariaLabel={contractRequired ? '上游采购合同' : '上游采购合同（可选）'}
                    label={contractRequired ? '上游采购合同' : '上游采购合同（可选）'}
                    emptyLabel="不扣减采购合同（大仓现货直发）"
                    options={purchaseOptions.map((o) => ({ value: o.value, label: o.label }))}
                    sortOptions={false}
                    value={purchaseContractId}
                    onChange={handleSelectPurchaseContract}
                    highlight={hasMissingField('合同编号')}
                  />
                  <TextField
                    label="提货仓"
                    value={draft.pickupWarehouseName}
                    onChange={(value) => updateDraftField('pickupWarehouseName', value)}
                    highlight={hasMissingField('提货仓')}
                  />
                  {selectableShipFromOptions.length > 0 ? (
                    <SelectField
                      showEmptyOption={false}
                      ariaLabel="选择发货大仓"
                      emptyLabel="从 Folio 发货大仓选择"
                      label="选择发货大仓"
                      options={selectableShipFromOptions}
                      sortOptions={false}
                      value={selectedShipFromWarehouseId}
                      onChange={selectShipFromWarehouse}
                    />
                  ) : null}
                  <TextField
                    label="提货日期"
                    type="date"
                    value={draft.pickupDate}
                    onChange={(value) => updateDraftField('pickupDate', value)}
                    highlight={hasMissingField('提货日期')}
                  />
                  <TextField
                    label="填表日期"
                    type="date"
                    value={draft.fillDate}
                    onChange={(value) => updateDraftField('fillDate', value)}
                    highlight={hasMissingField('填表日期')}
                  />
                </FilterGrid>
              </div>
            </section>

            <section className={draftInfoPanelClassName}>
              <div className="panel-heading">
                <h2>送货单信息</h2>
              </div>
              <div className="draft-document-grid">
                <FilterGrid variant="compact">
                  <SelectField
                    showEmptyOption={false}
                    ariaLabel="送货抬头"
                    label="送货抬头"
                    options={docBootstrap.masterData.serviceCompanies.map((c) => ({ value: c.id, label: c.shortName || c.name }))}
                    sortOptions={false}
                    value={draft.deliveryServiceCompanyId || draft.serviceCompanyId}
                    onChange={(value) => updateDraftField('deliveryServiceCompanyId', value)}
                    highlight={hasMissingField('送货抬头')}
                    createAction={{ label: '新增我方主体', onSelect: () => setQuickCreateTarget('deliveryServiceCompany') }}
                  />
                  <SelectField
                    showEmptyOption={false}
                    ariaLabel="客户"
                    label="客户"
                    options={docBootstrap.masterData.customers.map((c) => ({
                      value: c.id,
                      label: c.shortName && c.shortName !== c.name ? `${c.shortName}（${c.name}）` : c.name,
                    }))}
                    sortOptions={false}
                    value={draft.customerId}
                    onChange={(value) => updateDraftField('customerId', value)}
                    highlight={hasMissingField('客户')}
                    createAction={{ label: '新增客户', onSelect: () => setQuickCreateTarget('customer') }}
                  />
                  <SelectField
                    ariaLabel="下游销售合同"
                    label="下游销售合同（可选）"
                    emptyLabel="不扣减销售合同（囤货入仓）"
                    options={saleOptions.map((o) => ({ value: o.value, label: o.label }))}
                    sortOptions={false}
                    value={saleContractId}
                    onChange={handleSelectSaleContract}
                  />
                  <TextField
                    label="发货日期"
                    type="date"
                    value={draft.shippingDate}
                    onChange={(value) => updateDraftField('shippingDate', value)}
                    highlight={hasMissingField('提货日期')}
                  />
                  <TextField
                    label="收货仓"
                    value={draft.receiverWarehouseName || draft.destinationName}
                    onChange={(value) => updateDraftField('receiverWarehouseName', value)}
                    highlight={hasMissingField('收货仓')}
                  />
                  {selectableWarehouseOptions.length > 0 ? (
                    <SelectField
                      showEmptyOption={false}
                      ariaLabel="选择客户收货仓"
                      emptyLabel="从可用收货仓选择"
                      label="选择收货仓"
                      options={selectableWarehouseOptions}
                      sortOptions={false}
                      value={draft.receiverWarehouseId || ''}
                      onChange={selectCustomerWarehouse}
                    />
                  ) : null}
                  <TextField
                    label="收货人"
                    value={draft.receiverName}
                    onChange={(value) => updateDraftField('receiverName', value)}
                    highlight={hasMissingField('收货人')}
                  />
                  <TextField
                    label="收货电话"
                    value={draft.receiverPhone}
                    onChange={(value) => updateDraftField('receiverPhone', value)}
                    highlight={hasMissingField('收货电话')}
                  />
                  <ArrivalDateField
                    arrivalDate={draft.arrivalDate}
                    highlight={hasMissingField('到货日期')}
                    offsetDaysText={arrivalOffsetInput}
                    onArrivalDateChange={(value) => updateDraftField('arrivalDate', value)}
                    onOffsetDaysChange={(value) => {
                      setArrivalOffsetInput(value)
                      const parsed = Number.parseInt(value, 10)
                      if (Number.isFinite(parsed) && parsed >= 0 && draft.pickupDate) {
                        updateDraftField('arrivalDate', calculateArrivalDate(draft.pickupDate, parsed))
                      }
                    }}
                    onOffsetStep={(step) => applyArrivalOffsetDays(arrivalOffsetDays + step)}
                  />
                  <TextField
                    label="客户收货时间"
                    value={draft.customerReceivingTime}
                    onChange={(value) => updateDraftField('customerReceivingTime', value)}
                    highlight={hasMissingField('客户收货时间')}
                  />
                  <TextField
                    label="收货地址"
                    value={draft.receiverAddress}
                    onChange={(value) => updateDraftField('receiverAddress', value)}
                    highlight={hasMissingField('收货地址')}
                  />
                </FilterGrid>
              </div>
            </section>

            <section
              aria-label="产品和运输信息"
              className={hasLineMissing ? 'panel draft-lines-panel panel--needs-attention' : 'panel draft-lines-panel'}
            >
              <div className="panel-heading">
                <h2>产品和运输信息</h2>
                <Button
                  aria-pressed={isMultiLineMode}
                  icon={<Plus aria-hidden="true" size={14} />}
                  onClick={handleMultiLineModeToggle}
                >
                  {isMultiLineMode ? '关闭多行模式' : '开启多行模式'}
                </Button>
              </div>

              {(purchaseContract || saleContract) && primaryProductId ? (
                <div className="draft-quota-strip" role="status">
                  {purchaseContract ? (
                    <span>
                      采购余量：
                      <strong
                        className={
                          purchaseProductProgress?.remainingAvailableQty != null &&
                          primaryActiveQty > purchaseProductProgress.remainingAvailableQty
                            ? 'draft-quota-strip__warn'
                            : undefined
                        }
                      >
                        {!purchaseProductProgress
                          ? '未绑此产品'
                          : purchaseProductProgress.isFrameworkUnlimited || purchaseProductProgress.remainingAvailableQty == null
                            ? '框架不限量'
                            : `${purchaseProductProgress.remainingAvailableQty.toLocaleString('zh-CN')} ${purchaseProductProgress.agreedUnit || '箱'}`}
                      </strong>
                      {purchaseSplitPreview?.needsSplit
                        ? `（超出将自动顺延拆分 ${purchaseSplitPreview.allocations.length} 份合同）`
                        : ''}
                    </span>
                  ) : null}
                  {saleContract ? (
                    <span>
                      销售余量：
                      <strong
                        className={
                          saleProductProgress?.remainingAvailableQty != null &&
                          primaryActiveQty > saleProductProgress.remainingAvailableQty
                            ? 'draft-quota-strip__warn'
                            : undefined
                        }
                      >
                        {!saleProductProgress
                          ? '未绑此产品'
                          : saleProductProgress.isFrameworkUnlimited || saleProductProgress.remainingAvailableQty == null
                            ? '框架不限量'
                            : `${saleProductProgress.remainingAvailableQty.toLocaleString('zh-CN')} ${saleProductProgress.agreedUnit || '箱'}`}
                      </strong>
                      {saleSplitPreview?.needsSplit
                        ? `（超出将自动顺延拆分 ${saleSplitPreview.allocations.length} 份合同）`
                        : ''}
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div className="line-items__global-controls">
                {recognitionMode === 'single' ? (
                  <SelectField
                    showEmptyOption={false}
                    ariaLabel="产品"
                    label="产品"
                    options={selectableProductOptions}
                    sortOptions={false}
                    value={draft.productId}
                    onChange={(value) => updateDraftField('productId', value)}
                    highlight={hasMissingField('产品')}
                  />
                ) : null}
              </div>

              <div className="line-items">
                {vehicleGroups.map((group, vehicleOffset) => {
                  const primaryIndex = group.lineIndexes[0] ?? 0
                  const primary = draft.lineItems[primaryIndex] ?? createEmptyLineItem()
                  const isExpanded = expandedLineItems.has(primaryIndex)
                  const vehicleIndex = vehicleOffset + 1
                  const quantityLabel = group.lineIndexes.reduce(
                    (total, lineIndex) =>
                      total +
                      (Number.parseFloat(
                        (draft.lineItems[lineIndex]?.deliveryQuantity || draft.lineItems[lineIndex]?.pickupQuantity || '0').replace(
                          /[^\d.]/g,
                          '',
                        ),
                      ) || 0),
                    0,
                  )

                  return (
                    <div className={isExpanded ? 'line-item line-item--expanded' : 'line-item'} key={group.key}>
                      <div className="line-item__summary line-item__summary--vehicle">
                        <strong>第{vehicleIndex}车</strong>
                        <span>{primary.vehicleNumber || '未填车号'}</span>
                        {recognitionMode === 'multi' ? (
                          <span>{primary.receiverWarehouseName || primary.destinationName || '未填送达仓'}</span>
                        ) : null}
                        <span>{primary.driverName || '未填司机'}</span>
                        <span>{group.lineIndexes.length} 条货物</span>
                        <span>{quantityLabel ? `${quantityLabel} 件` : '件数未填'}</span>
                        <button
                          aria-expanded={isExpanded}
                          aria-label={isExpanded ? `收起第${vehicleIndex}车明细` : `展开第${vehicleIndex}车明细`}
                          className="line-item__toggle"
                          onClick={() =>
                            setExpandedLineItems((curr) => {
                              const next = new Set(curr)
                              if (next.has(primaryIndex)) next.delete(primaryIndex)
                              else next.add(primaryIndex)
                              return next
                            })
                          }
                          type="button"
                        >
                          <ChevronDown aria-hidden="true" className="line-item__toggle-icon" size={16} />
                        </button>
                      </div>
                      {isExpanded ? (
                        <div className="line-item__body">
                          <fieldset className="line-item__section line-item__section--transport">
                            <legend>每车信息（只录一次）</legend>
                            <input
                              aria-label={`第${vehicleIndex}车车号`}
                              placeholder="车号"
                              value={primary.vehicleNumber}
                              onChange={(event) => updateVehicleFields(primaryIndex, 'vehicleNumber', event.target.value)}
                            />
                            <input
                              aria-label={`第${vehicleIndex}车车型`}
                              placeholder="车型"
                              value={primary.vehicleType}
                              onChange={(event) => updateVehicleFields(primaryIndex, 'vehicleType', event.target.value)}
                            />
                            <input
                              aria-label={`第${vehicleIndex}车司机`}
                              placeholder="司机"
                              value={primary.driverName}
                              onChange={(event) => updateVehicleFields(primaryIndex, 'driverName', event.target.value)}
                            />
                            <input
                              aria-label={`第${vehicleIndex}车电话`}
                              placeholder="电话"
                              value={primary.driverPhone}
                              onChange={(event) => updateVehicleFields(primaryIndex, 'driverPhone', event.target.value)}
                            />
                            <input
                              aria-label={`第${vehicleIndex}车身份证`}
                              className="line-item__transport-wide"
                              placeholder="身份证"
                              value={primary.driverIdCard}
                              onChange={(event) => updateVehicleFields(primaryIndex, 'driverIdCard', event.target.value)}
                            />
                            <input
                              aria-label={`第${vehicleIndex}车提货备注`}
                              className="line-item__transport-wide"
                              placeholder="备注"
                              value={primary.pickupNotes}
                              onChange={(event) => updateVehicleFields(primaryIndex, 'pickupNotes', event.target.value)}
                            />
                            {recognitionMode === 'multi' ? (
                              <>
                                <input
                                  aria-label={`第${vehicleIndex}车送达仓`}
                                  placeholder="送达仓"
                                  value={primary.receiverWarehouseName || primary.destinationName || ''}
                                  onChange={(event) => updateVehicleFields(primaryIndex, 'receiverWarehouseName', event.target.value)}
                                />
                                {selectableWarehouseOptions.length > 0 ? (
                                  <SelectField
                                    showEmptyOption={false}
                                    ariaLabel={`第${vehicleIndex}车选择客户收货仓`}
                                    emptyLabel="从可用收货仓选择"
                                    label="选择收货仓"
                                    options={selectableWarehouseOptions}
                                    sortOptions={false}
                                    value={primary.receiverWarehouseId || ''}
                                    onChange={(value) => selectVehicleWarehouse(primaryIndex, value)}
                                  />
                                ) : null}
                                <input
                                  aria-label={`第${vehicleIndex}车收货人`}
                                  placeholder="收货人"
                                  value={primary.receiverName ?? ''}
                                  onChange={(event) => updateVehicleFields(primaryIndex, 'receiverName', event.target.value)}
                                />
                                <input
                                  aria-label={`第${vehicleIndex}车收货电话`}
                                  placeholder="收货电话"
                                  value={primary.receiverPhone ?? ''}
                                  onChange={(event) => updateVehicleFields(primaryIndex, 'receiverPhone', event.target.value)}
                                />
                                <input
                                  aria-label={`第${vehicleIndex}车客户收货时间`}
                                  placeholder="客户收货时间"
                                  value={primary.customerReceivingTime ?? ''}
                                  onChange={(event) => updateVehicleFields(primaryIndex, 'customerReceivingTime', event.target.value)}
                                />
                                <input
                                  aria-label={`第${vehicleIndex}车收货地址`}
                                  className="line-item__transport-wide"
                                  placeholder="收货地址"
                                  value={primary.receiverAddress ?? ''}
                                  onChange={(event) => updateVehicleFields(primaryIndex, 'receiverAddress', event.target.value)}
                                />
                                <input
                                  aria-label={`第${vehicleIndex}车送货备注`}
                                  className="line-item__transport-wide"
                                  placeholder="送货备注"
                                  value={primary.deliveryNotes ?? ''}
                                  onChange={(event) => updateVehicleFields(primaryIndex, 'deliveryNotes', event.target.value)}
                                />
                              </>
                            ) : null}
                          </fieldset>

                          <div aria-label={`第${vehicleIndex}车货物`} className="cargo-list" role="group">
                            {group.lineIndexes.map((lineIndex, cargoIndex) => {
                              const item = draft.lineItems[lineIndex] ?? createEmptyLineItem()
                              return (
                                <div className="cargo-row" key={lineIndex}>
                                  <strong>货物 {cargoIndex + 1}</strong>
                                  <ChoiceSelectControl
                                    showEmptyOption={false}
                                    ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}产品`}
                                    label="产品"
                                    options={selectableProductOptions}
                                    rootClassName="choice-select line-item__choice-select"
                                    selectedValues={item.productId ? [item.productId] : []}
                                    onSelectedValuesChange={(values) => updateLineItem(lineIndex, 'productId', values[0] ?? '')}
                                    sortOptions={false}
                                    triggerClassName="choice-select-trigger line-item__choice-trigger"
                                  />
                                  <input
                                    aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货件数`}
                                    placeholder="提货件数"
                                    title="提货件数"
                                    value={item.pickupQuantity}
                                    onChange={(event) => updateLineItem(lineIndex, 'pickupQuantity', event.target.value)}
                                  />
                                  <input
                                    aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货件数`}
                                    placeholder="送货件数"
                                    title="送货件数"
                                    value={item.deliveryQuantity}
                                    onChange={(event) => updateLineItem(lineIndex, 'deliveryQuantity', event.target.value)}
                                  />
                                  <input
                                    aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货吨数`}
                                    placeholder="提货吨数"
                                    title="提货吨数"
                                    value={item.pickupTonnage}
                                    onChange={(event) => updateLineItem(lineIndex, 'pickupTonnage', event.target.value)}
                                  />
                                  <input
                                    aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货吨数`}
                                    placeholder="送货吨数"
                                    title="送货吨数"
                                    value={item.deliveryTonnage}
                                    onChange={(event) => updateLineItem(lineIndex, 'deliveryTonnage', event.target.value)}
                                  />
                                  <TextAreaControl
                                    aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}批次`}
                                    rootClassName="line-item__batch-scroll-area"
                                    className="line-item__batch-input"
                                    placeholder="批次"
                                    rows={1}
                                    value={item.batch}
                                    onChange={(event) => updateLineItem(lineIndex, 'batch', event.target.value)}
                                  />
                                  <Button
                                    aria-label="删除货物"
                                    className="cargo-row__remove"
                                    disabled={group.lineIndexes.length <= 1}
                                    icon={<X aria-hidden="true" size={14} />}
                                    title="删除货物"
                                    variant="danger-subtle"
                                    onClick={() => removeCargoFromVehicle(group.key, lineIndex)}
                                  >
                                    {null}
                                  </Button>
                                </div>
                              )
                            })}
                            <Button icon={<Plus aria-hidden="true" size={14} />} onClick={() => addCargoToVehicle(group.key)}>
                              添加货物
                            </Button>
                          </div>

                          {recognitionMode === 'multi' ? (
                            <Button
                              variant="danger-subtle"
                              className="line-item__remove-vehicle"
                              icon={<Trash2 aria-hidden="true" size={14} />}
                              onClick={() => removeVehicle(group.key)}
                            >
                              删除车辆
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>

              {recognitionMode === 'multi' ? (
                <Button icon={<Plus aria-hidden="true" size={14} />} onClick={addVehicle}>
                  添加车辆
                </Button>
              ) : null}
            </section>
          </div>
        </div>

        <Modal
          className="draft-signing-modal"
          mobilePresentation="sheet"
          open={isSigningOpen}
          title="签章设置"
          onClose={() => setIsSigningOpen(false)}
        >
          <Stack>
            <Panel title="个人默认信息" hint={bootstrap.actor.displayName || bootstrap.actor.username}>
              <div className="signing-personal-grid">
                <div className="signing-phone-row">
                  <TextField
                    label="负责人联系电话"
                    maxLength={40}
                    placeholder="用于提货单底栏"
                    value={operatorPhoneDraft}
                    onChange={setOperatorPhoneDraft}
                  />
                  <Button
                    disabled={savingOperatorPhone || operatorPhoneDraft.trim() === (bootstrap.preferences?.phone || '')}
                    loading={savingOperatorPhone}
                    variant="primary"
                    onClick={() => void handleSaveOperatorPhone()}
                  >
                    保存
                  </Button>
                </div>
                <div className="signing-own-signature" aria-label="个人签名">
                  <div className="signing-own-signature__header">
                    <span className="signing-own-signature__label">个人签名</span>
                    <MicroStatus tone={bootstrap.personalSignatures[0] ? 'ok' : 'neutral'}>
                      {bootstrap.personalSignatures[0] ? '已绑定' : '未绑定'}
                    </MicroStatus>
                  </div>
                  <div className="signing-own-signature__body">
                    <div className="signing-own-signature__thumb">
                      {bootstrap.personalSignatures[0] ? (
                        <img alt="" aria-hidden="true" src={bootstrap.personalSignatures[0].imageUrl} />
                      ) : (
                        <Signature aria-hidden="true" size={18} />
                      )}
                    </div>
                    <FileInput
                      accept="image/png,image/jpeg,image/webp"
                      buttonLabel={uploadingOwnSignature ? '上传中…' : bootstrap.personalSignatures[0] ? '更换图片' : '上传图片'}
                      className="signing-own-signature__upload"
                      disabled={uploadingOwnSignature}
                      label="上传或更换个人签名"
                      placeholder=""
                      onFileSelect={(file) => void handleUploadOwnSignature(file)}
                    />
                  </div>
                </div>
              </div>
            </Panel>

            <Panel title="本单用章">
              <div className="signing-stamp-toggles">
                <CheckboxField
                  checked={draft.pickupStampEnabled !== false}
                  label="提货单使用主体用章"
                  onCheckedChange={(pickupStampEnabled) => setDraft({ ...draft, pickupStampEnabled })}
                />
                <CheckboxField
                  checked={draft.deliveryStampEnabled !== false}
                  label="送货单使用主体用章"
                  onCheckedChange={(deliveryStampEnabled) => setDraft({ ...draft, deliveryStampEnabled })}
                />
              </div>
            </Panel>

            <Panel
              title="图层微调"
              actions={<MicroStatus tone="neutral" indicator="none">{totalLayerCount} 个图层</MicroStatus>}
            >
              <div className="signing-layer-module">
                <div className="signing-composer">
                  <SelectField
                    showEmptyOption={false}
                    ariaLabel="目标单据"
                    label="目标单据"
                    options={[
                      { value: 'pickup', label: '提货单' },
                      { value: 'delivery', label: '送货单' },
                    ]}
                    sortOptions={false}
                    value={signingTargetSide}
                    onChange={(value) => setSigningTargetSide(value as ExportDocumentSide)}
                  />
                  <div className="signing-add-group">
                    <SelectField
                      showEmptyOption={false}
                      ariaLabel="签名素材"
                      emptyLabel={signaturePresets.length ? '请选择' : '暂无签名'}
                      label="签名素材"
                      options={signaturePresets.map((p) => ({
                        value: p.id,
                        label: p.isDefault ? `${p.name}（默认）` : p.name,
                      }))}
                      sortOptions={false}
                      value={selectedSignaturePresetId}
                      onChange={setSelectedSignaturePresetId}
                    />
                    <Button onClick={() => addSignatureLayer('signature')}>加入签名</Button>
                  </div>
                  <div className="signing-add-group">
                    <SelectField
                      showEmptyOption={false}
                      ariaLabel="图章素材"
                      emptyLabel={stampPresets.length ? '请选择' : '未绑定发货章'}
                      label="发货章素材"
                      options={stampPresets.map((p) => ({
                        value: p.id,
                        label: p.isDefault ? `${p.name}（默认）` : p.name,
                      }))}
                      sortOptions={false}
                      value={selectedStampPresetId}
                      onChange={setSelectedStampPresetId}
                    />
                    <Button onClick={() => addSignatureLayer('stamp')}>加入图章</Button>
                  </div>
                </div>

                {totalLayerCount > 0 ? (
                  <div className="signing-workspace">
                    <div className="signing-layer-panel">
                      <div className="signing-subpanel-heading">
                        <h3>已添加</h3>
                        <span>{totalLayerCount} 项</span>
                      </div>
                      <div className="signing-layer-list" aria-label="已添加签章">
                        {(['pickup', 'delivery'] as ExportDocumentSide[]).flatMap((side) =>
                          signatureLayers[side].map((layer) => (
                            <div
                              className={
                                selectedSignatureLayer?.id === layer.id
                                  ? 'signing-layer-row signing-layer-row--active'
                                  : 'signing-layer-row'
                              }
                              key={layer.id}
                            >
                              <button
                                className="signing-layer-select"
                                type="button"
                                onClick={() => setSelectedSignatureLayer({ side, id: layer.id })}
                              >
                                <span>
                                  {layer.name}，{side === 'pickup' ? '提货单' : '送货单'}
                                </span>
                                <small>{layer.kind === 'stamp' ? '发货章' : '签名'}</small>
                              </button>
                              <button
                                aria-label={`删除签章图层 ${layer.name}`}
                                className="table-action table-action--danger"
                                onClick={() => {
                                  setSignatureLayers((prev) => ({
                                    ...prev,
                                    [side]: prev[side].filter((l) => l.id !== layer.id),
                                  }))
                                  setSelectedSignatureLayer((curr) => (curr?.id === layer.id ? null : curr))
                                }}
                                type="button"
                              >
                                <Trash2 aria-hidden="true" size={14} />
                              </button>
                            </div>
                          )),
                        )}
                      </div>
                    </div>
                    <div className="signing-adjustment-panel">
                      <div className="signing-subpanel-heading">
                        <h3>位置与样式</h3>
                        <span>{selectedLayer ? selectedLayer.name : '未选择'}</span>
                      </div>
                      {selectedLayer && selectedSignatureLayer ? (
                        <div className="signature-adjustments">
                          <TextField
                            label="横向位置"
                            type="number"
                            value={String(selectedLayer.x)}
                            onChange={(value) =>
                              updateSignatureLayerValues(selectedSignatureLayer.side, selectedSignatureLayer.id, {
                                x: Number.parseInt(value, 10) || 0,
                              })
                            }
                          />
                          <TextField
                            label="纵向位置"
                            type="number"
                            value={String(selectedLayer.y)}
                            onChange={(value) =>
                              updateSignatureLayerValues(selectedSignatureLayer.side, selectedSignatureLayer.id, {
                                y: Number.parseInt(value, 10) || 0,
                              })
                            }
                          />
                          <TextField
                            label="宽度"
                            type="number"
                            value={String(selectedLayer.width)}
                            onChange={(value) =>
                              updateSignatureLayerValues(selectedSignatureLayer.side, selectedSignatureLayer.id, {
                                width: Number.parseInt(value, 10) || 0,
                              })
                            }
                          />
                          <TextField
                            label="高度"
                            type="number"
                            value={String(selectedLayer.height)}
                            onChange={(value) =>
                              updateSignatureLayerValues(selectedSignatureLayer.side, selectedSignatureLayer.id, {
                                height: Number.parseInt(value, 10) || 0,
                              })
                            }
                          />
                          <TextField
                            label="角度"
                            type="number"
                            value={String(selectedLayer.rotation)}
                            onChange={(value) =>
                              updateSignatureLayerValues(selectedSignatureLayer.side, selectedSignatureLayer.id, {
                                rotation: Number.parseInt(value, 10) || 0,
                              })
                            }
                          />
                        </div>
                      ) : (
                        <EmptyState className="muted signing-empty-state" title={null} message="请选择左侧图层" />
                      )}
                    </div>
                  </div>
                ) : (
                  <EmptyState className="muted signing-empty-state" title={null} message="暂无图层" />
                )}
              </div>
            </Panel>
          </Stack>
        </Modal>

        <section className="draft-preview" aria-label="单据预览">
          <div className="draft-preview__heading">
            <h2>单据预览</h2>
            <span className="muted">
              提货委托书 + {resolved.deliveryDocuments.length > 1 ? `${resolved.deliveryDocuments.length} 张送货单` : '送货单'}
            </span>
          </div>
          <div className="preview-column">
            <DocumentPreview
              draft={resolved}
              editableField={activePreviewField}
              fieldOptions={previewFieldOptions}
              fieldValues={previewFieldValues}
              highlightMissing={highlightMissing}
              missingFields={attentionMissingFields}
              requiredMissingFields={missingFields}
              onActivateField={setActivePreviewField}
              onChangeField={(field, value) => {
                if (field in draft) {
                  updateDraftField(field as keyof DraftFormValues, value as never)
                }
              }}
              onChangeSignatureLayer={updateSignatureLayerValues}
              onSelectSignatureLayer={setSelectedSignatureLayer}
              selectedSignatureLayer={selectedSignatureLayer}
              zoom="fit"
            />
          </div>
        </section>
      </PreviewReturnScope>

      <div className="draft-delivery-dock" role="group" aria-label="制单工具">
        <div className="draft-delivery-dock__left">
          {editingBatch ? (
            <>
              <div className="draft-batch-banner" role="status">
                <span>
                  批次 {editingBatch.code}
                  {mergeBatchIds.length > 0 ? `（拼车 +${mergeBatchIds.length} 单）` : ''}
                </span>
                <TextAction icon={<FilePlus2 size={13} aria-hidden="true" />} onClick={handleResetBlank}>
                  新建空白单
                </TextAction>
              </div>
              <span className="draft-dock-sep" aria-hidden="true" />
            </>
          ) : null}
          <div
            className={
              draftCompletionPercent < 100
                ? 'draft-delivery-dock__progress draft-delivery-dock__progress--warn'
                : 'draft-delivery-dock__progress'
            }
            aria-hidden="true"
          >
            <span style={{ width: `${draftCompletionPercent}%` }} />
          </div>
          <span className="draft-delivery-dock__status">
            {missingFields.length > 0
              ? `制单完成度 ${draftCompletionPercent}% · 缺 ${missingFields.length} 项必填`
              : '制单检查全部通过，可直接导出'}
          </span>
        </div>
        <div className="draft-delivery-dock__right">
          <button
            type="button"
            ref={summaryTriggerRef}
            aria-label="制单检查"
            aria-expanded={isSummaryOpen}
            aria-haspopup="dialog"
            className={`draft-dock-action ${missingFields.length > 0 ? 'draft-dock-action--danger' : 'draft-dock-action--ok'}${isSummaryOpen ? ' is-open' : ''}`}
            onClick={() => {
              if (isSummaryOpen) setSummaryInitialFocus(false)
              setIsSummaryOpen(!isSummaryOpen)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') setSummaryInitialFocus(true)
            }}
            onPointerDown={() => setSummaryInitialFocus(false)}
          >
            {missingFields.length > 0 ? (
              <>
                <AlertCircle aria-hidden="true" size={15} />
                <span>
                  缺{' '}
                  <span aria-label={`缺少 ${missingFields.length} 项必填信息`} className="draft-dock-action__num" role="status">
                    {missingFields.length}
                  </span>{' '}
                  项
                </span>
              </>
            ) : (
              <>
                <CheckCircle2 aria-hidden="true" size={15} />
                <span>检查通过</span>
              </>
            )}
          </button>
          <span className="draft-dock-sep" aria-hidden="true" />
          <button
            type="button"
            className={`draft-dock-action${isSigningOpen ? ' is-open' : ''}`}
            onClick={() => setIsSigningOpen(true)}
          >
            <Signature aria-hidden="true" size={15} />
            <span>签章设置</span>
          </button>
          <Button
            className="draft-dock-secondary"
            disabled={!canSavePending || savingPending || exporting}
            icon={<ClipboardCheck aria-hidden="true" size={15} />}
            variant="secondary"
            onClick={() => void handleSavePendingOrder()}
          >
            {savingPending ? '保存中…' : editingBatch ? '更新待排车订单' : '保存待排车订单'}
          </Button>
          <Button
            className="draft-dock-primary"
            disabled={!canExport || exporting || savingPending}
            icon={<Download aria-hidden="true" size={15} />}
            variant={canExport ? 'primary' : 'secondary'}
            onClick={() => void handleExport()}
          >
            {exporting ? '导出中…' : '制单导出'}
          </Button>
        </div>
      </div>

      <FolioRecordEditorModal
        open={quickCreateTarget !== null}
        catalogKey="entities"
        recordId={null}
        initialFields={quickCreateTarget ? QUICK_CREATE_ENTITY_INITIAL_FIELDS[quickCreateTarget] : undefined}
        toastEventName={TOAST_EVENT}
        onClose={() => setQuickCreateTarget(null)}
        onSaved={(record) => {
          void handleQuickCreateSaved(record)
        }}
      />
    </Page>
  )
}
