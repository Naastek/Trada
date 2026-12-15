import { resolvePrintableContractRef, titleContainsContractToken } from '@trada/formdesk-domain/contractRef'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  Download,
  Eye,
  FilePlus2,
  Maximize2,
  PenLine,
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
  findReceiverWarehouseMatch,
  getDraftAttentionMissingFields,
  getDraftExportMissingFields,
  normalizeLineItems,
  parseKilogramsPerUnit,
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
import { Button, copyTextToClipboard, IconButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { formatDecimal, MISSING_VALUE } from '@trada/ui/format'
import {
  DateInput,
  Field as TextField,
  FileInput,
  NumericControl,
  SelectField,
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
  applyVehicleKeys,
  buildRawInputForRecognition,
  compactRecognizedRawInputs,
  createEmptyRawInputs,
  groupHasRecognitionContent,
  lineHasCargoContent,
  RAW_INPUT_TEMPLATES,
  syncProductLineInRawInput,
  vehicleKeyForLine,
  type DraftVehicleGroup,
  type RecognitionMode,
} from '../../../../integrations/logisticsDraftWorkbench'
import '../../../../integrations/logisticsDraftWorkbench/draftWorkbench.css'
import './pactaDraftWorkbench.css'
import { api, ApiError, toast } from '../api'
import { getContractsCache } from '../dataCache'
import {
  applyContractLockedFields,
  buildDocumentBootstrapFromPacta,
  buildPactaOrderPayloadFromDraft,
  buildPrefilledDraftFromContracts,
  extractActiveDraftLines,
  hydrateDraftFromBatch,
  resolveDefaultReceivingWarehouse,
  resolveDefaultShipFromWarehouse,
  resolveInitialContractPair,
  resolveUniqueCommonProductId,
  sortAndFormatPactaContractOptions,
  type OrderEntryLaunch,
} from '../draftLaunch'
import { formatBoxQty, formatTonQty } from '../utils/format'
import type {
  CrossContractSplitPreview,
  PactaBootstrapResponse,
  PactaBusinessType,
  PactaContractSummary,
  PactaDispatchBatch,
} from '../types'
import { PactaContractQuotaBar } from './PactaContractQuotaBar'
import { PactaPasteAccordion, type AppliedPasteReceipt } from './PactaPasteAccordion'
import { PactaWarehouseCombobox, type PactaWarehouseOption } from './PactaWarehouseCombobox'

type FulfillmentMode = 'direct' | 'stockpile' | 'outbound' | 'transfer'
type PreviewDocTab = 'both' | 'pickup' | 'delivery'

const CONTRACT_LOCKED_FIELDS = new Set<string>([
  'serviceCompanyId',
  'pickupServiceCompanyId',
  'deliveryServiceCompanyId',
  'upstreamCompanyName',
  'customerId',
  'upstreamContractNumber',
  'downstreamContractNumber',
])

const CONTRACT_DERIVED_MISSING_LABELS = new Set<string>([
  '提货抬头',
  '送货抬头',
  '客户',
  '上游公司',
  '合同编号',
])

const SESSION_PREFIX = 'pacta:draft-session:'

const FULFILLMENT_MODE_OPTIONS: ReadonlyArray<{ value: FulfillmentMode; label: string }> = [
  { value: 'direct', label: '采销同车直发' },
  { value: 'stockpile', label: '提货入备库仓' },
  { value: 'outbound', label: '备库出仓送货' },
  { value: 'transfer', label: '移库调拨' },
]

const SHIPPING_DATE_PRESETS: ReadonlyArray<{ offsetDays: number; label: string }> = [
  { offsetDays: 0, label: '今天' },
  { offsetDays: 1, label: '明天' },
  { offsetDays: 2, label: '后天' },
]

const ARRIVAL_OFFSET_PRESETS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 0, label: '当日' },
  { days: 1, label: '次日' },
  { days: 2, label: '+2天' },
  { days: 3, label: '+3天' },
]

function getLocalDateString(offsetDays = 0): string {
  const date = new Date()
  date.setHours(12, 0, 0, 0)
  date.setDate(date.getDate() + offsetDays)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

interface PersistedPactaDraftSession {
  version: 1
  draft: DraftFormValues
  purchaseContractId: string
  saleContractId: string
  rawInputs: string[]
  recognitionMode: RecognitionMode
  signatureLayers: SignatureLayerState
  fulfillmentMode?: FulfillmentMode
}

function mapFulfillmentModeToBusinessType(mode: FulfillmentMode): PactaBusinessType {
  if (mode === 'stockpile') return 'stockpile'
  if (mode === 'transfer') return 'transfer'
  return 'normal_trade'
}

function inferFulfillmentModeFromBatch(
  businessType: PactaBusinessType,
  purchaseContractId: string,
  saleContractId: string,
): FulfillmentMode {
  if (businessType === 'stockpile') return 'stockpile'
  if (businessType === 'transfer') return 'transfer'
  if (purchaseContractId && !saleContractId) return 'stockpile'
  return 'direct'
}

function parseNumericToken(value: string): number | null {
  const cleaned = value.replace(/,/g, '').replace(/[吨箱件袋桶包瓶罐\s]/g, '').trim()
  if (!cleaned) return null
  const num = Number.parseFloat(cleaned)
  return Number.isFinite(num) && num >= 0 ? num : null
}

function stripTonUnit(value: string): string {
  return value.replace(/吨$/u, '').trim()
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  return Boolean(target.closest('[contenteditable="true"]'))
}

const EXPLICIT_MULTI_VEHICLE_MARKER_PATTERN =
  /(?:^|\r?\n)[^\S\r\n]*第[^\S\r\n]*[一二两三四五六七八九十\d]+[^\S\r\n]*车[^\S\r\n]*[:：]?/
const VEHICLE_PLATE_LINE_PATTERN = /^[^\S\r\n]*(?:车牌号|汽车号|车号|车牌)\s*[:：]/
const VEHICLE_LEAD_HEADER_PATTERN =
  /^[^\S\r\n]*(?:客户|合同编号|合同号|合同|日期|提货日期|提货仓|发货仓|起止地|起止|路线|线路)\s*[:：]/

function splitImplicitMultiVehiclePaste(rawText: string): { text: string; segments: string[] | null } {
  const trimmed = rawText.trim()
  if (!trimmed || EXPLICIT_MULTI_VEHICLE_MARKER_PATTERN.test(trimmed)) {
    return { text: trimmed, segments: null }
  }
  const lines = trimmed.split(/\r?\n/)
  const plateLineIndexes: number[] = []
  lines.forEach((line, index) => {
    if (VEHICLE_PLATE_LINE_PATTERN.test(line)) {
      plateLineIndexes.push(index)
    }
  })
  if (plateLineIndexes.length < 2) {
    return { text: trimmed, segments: null }
  }

  const starts: number[] = [0]
  for (let k = 1; k < plateLineIndexes.length; k += 1) {
    const prevPlateIdx = plateLineIndexes[k - 1]!
    let startIdx = plateLineIndexes[k]!
    while (startIdx - 1 > prevPlateIdx) {
      const prevLine = lines[startIdx - 1] ?? ''
      if (!prevLine.trim()) break
      if (VEHICLE_LEAD_HEADER_PATTERN.test(prevLine)) {
        startIdx -= 1
      } else {
        break
      }
    }
    starts.push(startIdx)
  }

  const segments = starts
    .map((startIdx, idx) => {
      const endIdx = starts[idx + 1] ?? lines.length
      return lines.slice(startIdx, endIdx).join('\n').trim()
    })
    .filter(Boolean)

  if (segments.length < 2) {
    return { text: trimmed, segments: null }
  }

  const text = segments.map((seg, idx) => `第${idx + 1}车：\n${seg}`).join('\n\n')
  return { text, segments }
}

function buildQuickTruckPresets(unitWeightKg: number | null): Array<{ boxes: number; tons: number }> {
  if (!unitWeightKg || unitWeightKg <= 0) return []
  if (unitWeightKg === 16) {
    return [
      { boxes: 1100, tons: 17.6 },
      { boxes: 1500, tons: 24 },
      { boxes: 2000, tons: 32 },
    ]
  }
  if (unitWeightKg === 25) {
    return [
      { boxes: 800, tons: 20 },
      { boxes: 1000, tons: 25 },
      { boxes: 1280, tons: 32 },
    ]
  }
  if (unitWeightKg === 20) {
    return [
      { boxes: 1000, tons: 20 },
      { boxes: 1250, tons: 25 },
      { boxes: 1600, tons: 32 },
    ]
  }
  const targets = [18, 24, 32]
  const seen = new Set<number>()
  const result: Array<{ boxes: number; tons: number }> = []
  for (const targetTon of targets) {
    const rawBoxes = (targetTon * 1000) / unitWeightKg
    const boxes = Math.max(50, Math.round(rawBoxes / 50) * 50)
    if (seen.has(boxes)) continue
    seen.add(boxes)
    const tons = Math.round(((boxes * unitWeightKg) / 1000 + Number.EPSILON) * 1000) / 1000
    result.push({ boxes, tons })
  }
  return result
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
  const [fulfillmentMode, setFulfillmentMode] = useState<FulfillmentMode>('direct')
  const [activePreviewSide, setActivePreviewSide] = useState<PreviewDocTab>('both')
  const [isPdfPreviewOpen, setIsPdfPreviewOpen] = useState(false)

  const [editingBatch, setEditingBatch] = useState<PactaDispatchBatch | null>(null)
  const [mergeBatchIds, setMergeBatchIds] = useState<string[]>([])
  const [rawInputs, setRawInputs] = useState<string[]>(() => createEmptyRawInputs())
  const [recognitionMode, setRecognitionMode] = useState<RecognitionMode>('single')
  const [multiPasteSlotCount, setMultiPasteSlotCount] = useState(2)
  const [isPasteOpen, setIsPasteOpen] = useState(false)
  const [appliedPasteReceipt, setAppliedPasteReceipt] = useState<AppliedPasteReceipt | null>(null)
  const [expandedLineItems, setExpandedLineItems] = useState<Set<number>>(() => new Set([0]))
  const [unrecognizedItems, setUnrecognizedItems] = useState<string[]>([])
  const [signatureLayers, setSignatureLayers] = useState<SignatureLayerState>(() => createEmptySignatureLayers())
  const [selectedSignatureLayer, setSelectedSignatureLayer] = useState<SignatureLayerSelection | null>(null)
  const [activePreviewField, setActivePreviewField] = useState<string | null>(null)
  const [preferredOffsetDays, setPreferredOffsetDays] = useState<number>(DEFAULT_ARRIVAL_OFFSET_DAYS)

  const [showSplitQuantities, setShowSplitQuantities] = useState(false)
  const [expandedSplitCargoLines, setExpandedSplitCargoLines] = useState<Set<number>>(() => new Set())
  const [templateCopied, setTemplateCopied] = useState(false)
  const copyFeedbackTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current)
      }
    }
  }, [])

  const [isSummaryOpen, setIsSummaryOpen] = useState(false)
  const [summaryInitialFocus, setSummaryInitialFocus] = useState(false)
  const summaryTriggerRef = useRef<HTMLSpanElement>(null)
  const previewSectionRef = useRef<HTMLElement>(null)

  const [isSigningOpen, setIsSigningOpen] = useState(false)
  const [signingTargetSide, setSigningTargetSide] = useState<ExportDocumentSide>('pickup')
  const [selectedSignaturePresetId, setSelectedSignaturePresetId] = useState('')
  const [selectedStampPresetId, setSelectedStampPresetId] = useState('')
  const [operatorPhoneDraft, setOperatorPhoneDraft] = useState(bootstrap.preferences?.phone || bootstrap.actor.phone || '')
  const [savingOperatorPhone, setSavingOperatorPhone] = useState(false)
  const [uploadingOwnSignature, setUploadingOwnSignature] = useState(false)

  const [purchaseSplitPreview, setPurchaseSplitPreview] = useState<CrossContractSplitPreview | null>(null)
  const [saleSplitPreview, setSaleSplitPreview] = useState<CrossContractSplitPreview | null>(null)
  const [exporting, setExporting] = useState(false)

  const issueDateId = useId()
  const stageRef = useRef<HTMLDivElement>(null)
  const formCardsRef = useRef<HTMLDivElement>(null)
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
    const hasRawText = rawInputs.some((t) => t.trim().length > 0)
    const hasLineContent = draft.lineItems.some(
      (item) =>
        Boolean(
          item.productId ||
            item.pickupQuantity ||
            item.deliveryQuantity ||
            item.pickupTonnage ||
            item.deliveryTonnage ||
            item.vehicleNumber ||
            item.receiverName,
        ),
    )
    const isDirty = Boolean(
      hasRawText || hasLineContent || draft.customerId || draft.upstreamCompanyName || purchaseContractId || saleContractId,
    )
    if (prevDirtyRef.current !== isDirty) {
      prevDirtyRef.current = isDirty
      onDirtyChangeRef.current?.(isDirty)
    }
  }, [rawInputs, draft, purchaseContractId, saleContractId])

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
      const restoredMode: FulfillmentMode = parsed.fulfillmentMode ?? 'direct'
      const restoredPurchaseId = parsed.purchaseContractId ?? ''
      const restoredSaleId = parsed.saleContractId ?? ''
      const restoredPurchase = contracts.find(
        (c) =>
          c.contractId === restoredPurchaseId &&
          c.contractKind === 'purchase' &&
          c.documentNature !== 'framework' &&
          c.addendumMode !== 'override',
      ) ?? null
      const restoredSale = contracts.find(
        (c) =>
          c.contractId === restoredSaleId &&
          c.contractKind === 'sale' &&
          c.documentNature !== 'framework' &&
          c.addendumMode !== 'override',
      ) ?? null
      const mergedDraft = syncDraftFromLineItems(
        applyContractLockedFields(
          {
            ...blank,
            ...parsed.draft,
            lineItems: normalizeLineItems(docBootstrap, parsed.draft),
          },
          {
            purchaseContract: restoredPurchase,
            saleContract: restoredSale,
            isSaleUnbound: restoredMode === 'stockpile' || restoredMode === 'transfer',
            catalog: bootstrap.catalog,
          },
        ),
        docBootstrap,
      )
      latestDraftRef.current = mergedDraft
      setDraft(mergedDraft)
      setPurchaseContractId(restoredPurchase?.contractId ?? '')
      setSaleContractId(restoredSale?.contractId ?? '')
      if (parsed.fulfillmentMode) {
        setFulfillmentMode(parsed.fulfillmentMode)
        if (parsed.fulfillmentMode === 'stockpile') setActivePreviewSide('pickup')
        else if (parsed.fulfillmentMode === 'outbound') setActivePreviewSide('delivery')
      }
      if (Array.isArray(parsed.rawInputs)) setRawInputs(parsed.rawInputs)
      if (parsed.recognitionMode === 'multi') setRecognitionMode('multi')
      if (parsed.signatureLayers) setSignatureLayers(parsed.signatureLayers)
    } catch {
      // ignore corrupted storage
    }
  }, [loadingContracts, launch, persistSession, storageKey, docBootstrap, contracts, bootstrap.catalog])

  // Apply external launch (from purchase contract, sale contract, contract group, or historical pending batch)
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
          const nextMode = inferFulfillmentModeFromBatch(
            hydrated.businessType,
            hydrated.purchaseContractId,
            hydrated.saleContractId,
          )
          setEditingBatch(primary)
          setMergeBatchIds(extras.map((b) => b.id))
          setDraft(hydrated.draft)
          setPurchaseContractId(hydrated.purchaseContractId)
          setSaleContractId(hydrated.saleContractId)
          setFulfillmentMode(nextMode)
          setActivePreviewSide(nextMode === 'stockpile' ? 'pickup' : nextMode === 'outbound' ? 'delivery' : 'both')
          setRecognitionMode(hydrated.recognitionMode)
          setMultiPasteSlotCount(2)
          setRawInputs(createEmptyRawInputs())
          setIsPasteOpen(false)
          setAppliedPasteReceipt(null)
          setSignatureLayers(createEmptySignatureLayers())
          setExpandedLineItems(new Set([0]))
          onClearLaunch()
        })
        .catch((cause) => {
          if (!cancelled) {
            toast(cause instanceof ApiError ? cause.message : '加载批次信息失败', 'error')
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
      setFulfillmentMode('direct')
      setActivePreviewSide('both')
      setRawInputs(createEmptyRawInputs())
      setRecognitionMode('single')
      setMultiPasteSlotCount(2)
      setIsPasteOpen(false)
      setAppliedPasteReceipt(null)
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
    setFulfillmentMode('direct')
    setActivePreviewSide('both')
    setRawInputs(createEmptyRawInputs())
    setRecognitionMode('single')
    setMultiPasteSlotCount(2)
    setIsPasteOpen(false)
    setAppliedPasteReceipt(null)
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
        recognitionMode,
        signatureLayers,
        fulfillmentMode,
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
    recognitionMode,
    signatureLayers,
    fulfillmentMode,
  ])

  const purchaseContracts = useMemo(
    () =>
      contracts.filter(
        (c) =>
          c.contractKind === 'purchase' &&
          c.documentNature !== 'framework' &&
          c.addendumMode !== 'override',
      ),
    [contracts],
  )
  const saleContracts = useMemo(
    () =>
      contracts.filter(
        (c) =>
          c.contractKind === 'sale' &&
          c.documentNature !== 'framework' &&
          c.addendumMode !== 'override',
      ),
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

  const isSaleUnboundMode = fulfillmentMode === 'stockpile' || fulfillmentMode === 'transfer'
  const effectiveSaleContract = isSaleUnboundMode ? null : saleContract

  const handleFulfillmentModeChange = (nextMode: FulfillmentMode) => {
    setFulfillmentMode(nextMode)
    if (nextMode === 'stockpile') {
      setActivePreviewSide('pickup')
    } else if (nextMode === 'outbound') {
      setActivePreviewSide('delivery')
    } else {
      setActivePreviewSide('both')
    }
    const nextIsSaleUnbound = nextMode === 'stockpile' || nextMode === 'transfer'
    const current = latestDraftRef.current
    if (!editingBatch || purchaseContract || saleContract) {
      const synced = syncDraftFromLineItems(
        applyContractLockedFields(current, {
          purchaseContract,
          saleContract,
          isSaleUnbound: nextIsSaleUnbound,
          catalog: bootstrap.catalog,
        }),
        docBootstrap,
      )
      latestDraftRef.current = synced
      setDraft(synced)
    }
  }

  const primaryItem = draft.lineItems[0] ?? createEmptyLineItem()
  const primaryProductId = primaryItem.productId || draft.productId || ''
  const primaryProduct = useMemo(
    () => bootstrap.catalog.products.find((p) => p.id === primaryProductId) ?? null,
    [bootstrap.catalog.products, primaryProductId],
  )
  const primaryUnitWeightKg = useMemo(() => {
    if (!primaryProduct) return null
    if (primaryProduct.unitWeightKg && primaryProduct.unitWeightKg > 0) return primaryProduct.unitWeightKg
    return parseKilogramsPerUnit(primaryProduct.specification)
  }, [primaryProduct])
  const primaryPackageUnit = primaryProduct?.packageUnit || '箱'

  const purchaseOptions = useMemo(
    () =>
      sortAndFormatPactaContractOptions(
        purchaseContracts,
        effectiveSaleContract,
        primaryProductId,
        bootstrap.catalog.entities,
      ),
    [purchaseContracts, effectiveSaleContract, primaryProductId, bootstrap.catalog.entities],
  )
  const saleOptions = useMemo(
    () =>
      sortAndFormatPactaContractOptions(
        saleContracts,
        purchaseContract,
        primaryProductId,
        bootstrap.catalog.entities,
      ),
    [saleContracts, purchaseContract, primaryProductId, bootstrap.catalog.entities],
  )

  const activeDraftLines = useMemo(
    () => extractActiveDraftLines(draft, bootstrap.catalog),
    [draft, bootstrap.catalog],
  )
  const primaryActiveQty = activeDraftLines.length === 1 ? activeDraftLines[0]!.orderedBoxQty : 0
  const totalActiveBoxes = useMemo(
    () => activeDraftLines.reduce((sum, line) => sum + line.orderedBoxQty, 0),
    [activeDraftLines],
  )
  const totalActiveTons = useMemo<number | null>(() => {
    if (activeDraftLines.length === 0) return null
    let sum = 0
    for (const line of activeDraftLines) {
      if (!line.unitWeightKg || line.unitWeightKg <= 0) return null
      sum += (line.orderedBoxQty * line.unitWeightKg) / 1000
    }
    return Math.round((sum + Number.EPSILON) * 1000) / 1000
  }, [activeDraftLines])

  const purchaseProductProgress = useMemo(
    () => purchaseContract?.productProgress.find((p) => p.productId === primaryProductId) ?? null,
    [purchaseContract, primaryProductId],
  )
  const saleProductProgress = useMemo(
    () => effectiveSaleContract?.productProgress.find((p) => p.productId === primaryProductId) ?? null,
    [effectiveSaleContract, primaryProductId],
  )

  // Live cross-contract split preview when single-line qty exceeds remaining quota (180ms debounce)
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
      effectiveSaleContract &&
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
      if (needSaleSplit && effectiveSaleContract && saleProductProgress) {
        void api
          .previewSplit({
            primaryContractId: effectiveSaleContract.contractId,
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
  }, [purchaseContract, purchaseProductProgress, effectiveSaleContract, saleProductProgress, primaryProductId, primaryActiveQty])

  const effectiveSignatureLayers = useMemo(
    () => applyAutomaticSigningLayers(docBootstrap, draft, signatureLayers),
    [docBootstrap, draft, signatureLayers],
  )
  const resolved = useMemo(
    () => resolveDocument(docBootstrap, draft, effectiveSignatureLayers),
    [docBootstrap, draft, effectiveSignatureLayers],
  )

  const purchaseContractLabel =
    fulfillmentMode === 'outbound'
      ? '货源采购合同'
      : fulfillmentMode === 'transfer'
        ? '调拨货源合同'
        : '上游采购合同'

  const effectiveDateAnchor = draft.shippingDate || draft.pickupDate
  const arrivalOffsetDays =
    effectiveDateAnchor && draft.arrivalDate ? readArrivalOffsetDays(effectiveDateAnchor, draft.arrivalDate) : null
  const missingRequiredContracts: string[] = []
  if (!purchaseContract) missingRequiredContracts.push(purchaseContractLabel)
  if (!isSaleUnboundMode && !effectiveSaleContract) missingRequiredContracts.push('下游销售合同')

  const baseMissingFields = getDraftExportMissingFields(draft, docBootstrap.masterData.products).filter((field) => {
    if (CONTRACT_DERIVED_MISSING_LABELS.has(field)) return false
    if (fulfillmentMode === 'stockpile' && field === '收货人') return false
    return true
  })
  const missingFields = [...missingRequiredContracts, ...baseMissingFields]

  const baseAttentionMissingFields = getDraftAttentionMissingFields(draft, docBootstrap.masterData.products)
    .filter((field) => {
      if (CONTRACT_DERIVED_MISSING_LABELS.has(field)) return false
      if (
        fulfillmentMode === 'stockpile' &&
        (field === '收货人' || field === '收货电话' || field === '收货地址' || field === '客户收货时间')
      ) {
        return false
      }
      return true
    })
    .map((field) => (field === '填表日期' ? '出单日期' : field))
  const attentionMissingFields = Array.from(new Set([...missingRequiredContracts, ...baseAttentionMissingFields]))
  const canExport = missingFields.length === 0
  const highlightMissing = attentionMissingFields.length > 0
  const draftCompletionPercent = Math.round((Math.max(0, 10 - missingFields.length) / 10) * 100)

  const hasMissingField = (label: string): false | 'required' | 'optional' => {
    if (!highlightMissing) return false
    if (missingFields.includes(label)) return 'required'
    return attentionMissingFields.includes(label) ? 'optional' : false
  }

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

  const isSingleCargoDirect = recognitionMode === 'single' && (vehicleGroups[0]?.lineIndexes.length ?? 1) === 1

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

  const selectedShipFromWarehouseId = useMemo(
    () =>
      bootstrap.catalog.shipFromWarehouses.find((w) => w.name === draft.pickupWarehouseName)?.id ??
      bootstrap.catalog.locations.find((w) => w.name === draft.pickupWarehouseName)?.id ??
      '',
    [bootstrap.catalog.shipFromWarehouses, bootstrap.catalog.locations, draft.pickupWarehouseName],
  )

  const selectedUpstreamEntityId = useMemo(() => {
    if (purchaseContract?.counterpartyEntityIds[0]) {
      return purchaseContract.counterpartyEntityIds[0]
    }
    const trimmed = draft.upstreamCompanyName.trim()
    if (trimmed) {
      const matched =
        bootstrap.catalog.upstreamCompanies.find((u) => u.name === trimmed || u.shortName === trimmed) ??
        bootstrap.catalog.entities.find((e) => e.name === trimmed || e.shortName === trimmed)
      if (matched) return matched.id
    }
    return ''
  }, [purchaseContract, draft.upstreamCompanyName, bootstrap.catalog.upstreamCompanies, bootstrap.catalog.entities])

  const pickupWarehouseOptions = useMemo<PactaWarehouseOption[]>(() => {
    const isOwnStockMode = fulfillmentMode === 'outbound' || fulfillmentMode === 'transfer'
    const ownEntityIds = new Set([
      ...bootstrap.catalog.serviceCompanies.map((s) => s.id),
      ...(purchaseContract?.ownEntityIds ?? []),
    ])
    const favorites = new Set(bootstrap.preferences?.favoriteWarehouseIds ?? [])
    const contractDefault = purchaseContract ? resolveDefaultShipFromWarehouse(bootstrap, purchaseContract) : null
    const contractOrderWarehouses = new Set(
      (purchaseContract?.orders ?? [])
        .map((o) => o.shipFromWarehouseName?.trim() || '')
        .filter(Boolean),
    )

    const pool: typeof bootstrap.catalog.locations = []
    const seenIds = new Set<string>()
    const seenNames = new Set<string>()
    const pushUnique = (wh: (typeof bootstrap.catalog.locations)[number]) => {
      const normName = wh.name.trim()
      if (!normName || seenIds.has(wh.id) || seenNames.has(normName)) return
      seenIds.add(wh.id)
      seenNames.add(normName)
      pool.push(wh)
    }

    bootstrap.catalog.shipFromWarehouses.forEach(pushUnique)
    if (selectedUpstreamEntityId) {
      bootstrap.catalog.locations
        .filter((loc) => loc.entityIds.includes(selectedUpstreamEntityId))
        .forEach(pushUnique)
    }
    bootstrap.catalog.locations
      .filter((loc) => loc.entityIds.some((id) => ownEntityIds.has(id)))
      .forEach(pushUnique)

    return pool
      .map((wh, index) => {
        const isContractDefault = Boolean(
          (contractDefault && wh.id === contractDefault.id) || contractOrderWarehouses.has(wh.name.trim()),
        )
        const isOwnWarehouse =
          wh.locationKind === 'xsy_port_warehouse' || wh.entityIds.some((id) => ownEntityIds.has(id))
        const isUpstreamLinked = Boolean(selectedUpstreamEntityId && wh.entityIds.includes(selectedUpstreamEntityId))
        const isFavorite = favorites.has(wh.id)

        let rank = 50
        let tag = '系统仓'
        let tone: PactaWarehouseOption['tone'] = 'neutral'

        if (isContractDefault) {
          rank = 10
          tag = '合同默认'
          tone = 'brand'
        } else if (isOwnStockMode && isOwnWarehouse) {
          rank = 15
          tag = '自有备库'
          tone = 'brand'
        } else if (isUpstreamLinked) {
          rank = 20
          tag = wh.locationKind === 'supplier_factory' ? '供应商仓' : '上游常用'
          tone = 'ok'
        } else if (isFavorite) {
          rank = 30
          tag = '常用仓'
          tone = 'ok'
        } else if (isOwnWarehouse) {
          rank = 35
          tag = wh.locationKind === 'xsy_port_warehouse' ? '自有备库' : '自有仓'
          tone = 'neutral'
        } else if (wh.locationKind === 'supplier_factory') {
          rank = 40
          tag = '供应商仓'
          tone = 'neutral'
        }

        const regionMeta = wh.region && !wh.name.includes(wh.region) ? wh.region : ''
        return {
          rank,
          index,
          option: {
            id: wh.id,
            name: wh.name,
            tag,
            tone,
            meta: regionMeta || undefined,
            searchText: [wh.code, wh.region, wh.address].filter(Boolean).join(' '),
          } satisfies PactaWarehouseOption,
        }
      })
      .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
      .map((entry) => entry.option)
  }, [
    bootstrap,
    fulfillmentMode,
    purchaseContract,
    selectedUpstreamEntityId,
  ])

  const receivingWarehouseOptions = useMemo<PactaWarehouseOption[]>(() => {
    const isStockTargetMode = fulfillmentMode === 'stockpile' || fulfillmentMode === 'transfer'
    const effectiveCustomerId = effectiveSaleContract?.counterpartyEntityIds[0] || draft.customerId || ''
    const customerEntity = effectiveCustomerId
      ? bootstrap.catalog.entities.find((e) => e.id === effectiveCustomerId)
      : null
    const customerGroupIds = new Set([
      ...(customerEntity?.groupIds ?? []),
      ...(effectiveSaleContract?.customerGroupId ? [effectiveSaleContract.customerGroupId] : []),
    ])
    const ownEntityIds = new Set([
      ...bootstrap.catalog.serviceCompanies.map((s) => s.id),
      ...(purchaseContract?.ownEntityIds ?? []),
    ])
    const favorites = new Set(bootstrap.preferences?.favoriteWarehouseIds ?? [])
    const contractDefault =
      !isStockTargetMode && effectiveCustomerId
        ? resolveDefaultReceivingWarehouse(bootstrap, effectiveCustomerId)
        : null
    const contractOrderDests = new Set(
      (effectiveSaleContract?.orders ?? [])
        .map((o) => o.shipToLocationName?.trim() || '')
        .filter(Boolean),
    )

    const pool: typeof bootstrap.catalog.locations = []
    const seenIds = new Set<string>()
    const seenNames = new Set<string>()
    const pushUnique = (wh: (typeof bootstrap.catalog.locations)[number]) => {
      const normName = wh.name.trim()
      if (!normName || seenIds.has(wh.id) || seenNames.has(normName)) return
      seenIds.add(wh.id)
      seenNames.add(normName)
      pool.push(wh)
    }

    if (isStockTargetMode) {
      bootstrap.catalog.shipFromWarehouses.forEach(pushUnique)
      bootstrap.catalog.receivingWarehouses.forEach(pushUnique)
    } else {
      bootstrap.catalog.receivingWarehouses.forEach(pushUnique)
      if (effectiveCustomerId) {
        bootstrap.catalog.locations
          .filter((loc) => loc.entityIds.includes(effectiveCustomerId))
          .forEach(pushUnique)
      }
    }

    return pool
      .map((wh, index) => {
        const isOwnWarehouse =
          wh.locationKind === 'xsy_port_warehouse' ||
          wh.entityIds.some((id) => ownEntityIds.has(id)) ||
          bootstrap.catalog.shipFromWarehouses.some((s) => s.id === wh.id)
        const isContractDefault = Boolean(
          !isStockTargetMode &&
            ((contractDefault && wh.id === contractDefault.id) || contractOrderDests.has(wh.name.trim())),
        )
        const isCustomerLinked = Boolean(effectiveCustomerId && wh.entityIds.includes(effectiveCustomerId))
        const isSameGroup = wh.groupIds.some((gid) => customerGroupIds.has(gid))
        const isFavorite = favorites.has(wh.id)

        let rank = 50
        let tag = '系统仓'
        let tone: PactaWarehouseOption['tone'] = 'neutral'

        if (isStockTargetMode && isOwnWarehouse) {
          rank = 10
          tag = '自有备库'
          tone = 'brand'
        } else if (isContractDefault) {
          rank = 10
          tag = '合同默认'
          tone = 'brand'
        } else if (isCustomerLinked) {
          rank = 20
          tag = '客户常用'
          tone = 'ok'
        } else if (isSameGroup) {
          rank = 25
          tag = '同集团仓'
          tone = 'ok'
        } else if (isFavorite) {
          rank = 30
          tag = '常用仓'
          tone = 'ok'
        } else if (isOwnWarehouse) {
          rank = 35
          tag = '自有备库'
          tone = 'neutral'
        }

        const metaParts = [
          wh.region && !wh.name.includes(wh.region) ? wh.region : '',
          wh.receiverName || '',
        ].filter(Boolean)
        return {
          rank,
          index,
          option: {
            id: wh.id,
            name: wh.name,
            tag,
            tone,
            meta: metaParts.length > 0 ? metaParts.join(' · ') : undefined,
            searchText: [wh.code, wh.region, wh.address, wh.receiverName, wh.receiverAddress].filter(Boolean).join(' '),
          } satisfies PactaWarehouseOption,
        }
      })
      .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
      .map((entry) => entry.option)
  }, [
    bootstrap,
    draft.customerId,
    effectiveSaleContract,
    fulfillmentMode,
    purchaseContract,
  ])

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
  }, [
    docBootstrap.signingPresets,
    signingTargetSide,
    draft.pickupServiceCompanyId,
    draft.deliveryServiceCompanyId,
    draft.serviceCompanyId,
  ])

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
      productId: selectableProductOptions,
    }),
    [selectableProductOptions],
  )

  function updateDraftField<K extends keyof DraftFormValues>(field: K, value: DraftFormValues[K]) {
    if (CONTRACT_LOCKED_FIELDS.has(field as string)) {
      return
    }
    const current = latestDraftRef.current
    let next: DraftFormValues = { ...current, [field]: value }
    if (field === 'pickupDate' && typeof value === 'string') {
      if (!current.shippingDate || current.shippingDate === current.pickupDate) {
        next.shippingDate = value
      }
      if (value) {
        const offsetToKeep = arrivalOffsetDays ?? preferredOffsetDays
        next.arrivalDate = calculateArrivalDate(value, offsetToKeep)
      }
    }
    if (field === 'shippingDate' && typeof value === 'string') {
      if (!current.pickupDate || current.pickupDate === current.shippingDate) {
        next.pickupDate = value
      }
      if (value) {
        const baseForOffset = current.shippingDate || current.pickupDate
        const offsetToKeep =
          baseForOffset && current.arrivalDate
            ? readArrivalOffsetDays(baseForOffset, current.arrivalDate)
            : preferredOffsetDays
        next.arrivalDate = calculateArrivalDate(value, offsetToKeep)
      }
    }
    if (field === 'arrivalDate' && typeof value === 'string' && (current.shippingDate || current.pickupDate) && value) {
      setPreferredOffsetDays(readArrivalOffsetDays(current.shippingDate || current.pickupDate, value))
    }
    if (field === 'receiverWarehouseName' && typeof value === 'string') {
      next.destinationName = value
      next = syncReceiverWarehouseFromMasterData(next, docBootstrap)
    }
    if (field === 'productId' && typeof value === 'string') {
      const nextLineItems = [...next.lineItems]
      const prevLine = nextLineItems[0] ?? createEmptyLineItem()
      nextLineItems[0] = {
        ...prevLine,
        productId: value,
        isPickupTonnageManual: false,
      }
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

  function resolveLineUnitWeightKg(lineItem: DraftLineItem, lineIndex: number, current: DraftFormValues): number | null {
    const productId = lineItem.productId || (lineIndex === 0 ? current.productId : '')
    if (!productId) return null
    const product = bootstrap.catalog.products.find((p) => p.id === productId) ?? null
    if (!product) return null
    if (product.unitWeightKg && product.unitWeightKg > 0) return product.unitWeightKg
    return parseKilogramsPerUnit(product.specification)
  }

  function handleLineBoxChange(lineIndex: number, raw: string) {
    const current = latestDraftRef.current
    const nextLineItems = [...current.lineItems]
    const prev = nextLineItems[lineIndex] ?? createEmptyLineItem()
    const trimmed = raw.trim()
    const nextItem: DraftLineItem = {
      ...prev,
      pickupQuantity: raw,
      shipmentQuantity: raw,
      isPickupQuantityManual: trimmed.length > 0,
      isPickupTonnageManual: false,
      ...(trimmed.length === 0 ? { pickupTonnage: '' } : {}),
      ...(!prev.isDeliveryQuantityManual
        ? {
            deliveryQuantity: raw,
            isDeliveryTonnageManual: false,
            ...(trimmed.length === 0 ? { deliveryTonnage: '' } : {}),
          }
        : {}),
    }
    nextLineItems[lineIndex] = nextItem
    const topLevelPatch: Partial<DraftFormValues> =
      lineIndex === 0
        ? {
            pickupQuantity: raw,
            shipmentQuantity: raw,
            ...(trimmed.length === 0 ? { pickupTonnage: '' } : {}),
            ...(!prev.isDeliveryQuantityManual
              ? {
                  deliveryQuantity: raw,
                  ...(trimmed.length === 0 ? { deliveryTonnage: '' } : {}),
                }
              : {}),
          }
        : {}
    const synchronized = syncDraftFromLineItems(
      {
        ...current,
        ...topLevelPatch,
        lineItems: nextLineItems,
      },
      docBootstrap,
    )
    latestDraftRef.current = synchronized
    setDraft(synchronized)
  }

  function handleLineTonnageChange(lineIndex: number, raw: string) {
    const current = latestDraftRef.current
    const nextLineItems = [...current.lineItems]
    const prev = nextLineItems[lineIndex] ?? createEmptyLineItem()
    const trimmed = raw.trim()
    const parsedTon = parseNumericToken(trimmed)
    const unitWeightKg = resolveLineUnitWeightKg(prev, lineIndex, current)

    let nextBoxes = prev.pickupQuantity
    if (trimmed.length === 0) {
      nextBoxes = ''
    } else if (parsedTon !== null && unitWeightKg && unitWeightKg > 0) {
      nextBoxes = parsedTon > 0 ? String(Math.round((parsedTon * 1000) / unitWeightKg)) : ''
    }

    const nextItem: DraftLineItem = {
      ...prev,
      pickupTonnage: raw,
      isPickupTonnageManual: trimmed.length > 0,
      pickupQuantity: nextBoxes,
      shipmentQuantity: nextBoxes,
      isPickupQuantityManual: nextBoxes.trim().length > 0,
      ...(!prev.isDeliveryQuantityManual
        ? {
            deliveryQuantity: nextBoxes,
            deliveryTonnage: raw,
            isDeliveryTonnageManual: trimmed.length > 0,
          }
        : {}),
    }
    nextLineItems[lineIndex] = nextItem
    const topLevelPatch: Partial<DraftFormValues> =
      lineIndex === 0
        ? {
            pickupTonnage: raw,
            pickupQuantity: nextBoxes,
            shipmentQuantity: nextBoxes,
            ...(!prev.isDeliveryQuantityManual
              ? {
                  deliveryQuantity: nextBoxes,
                  deliveryTonnage: raw,
                }
              : {}),
          }
        : {}
    const synchronized = syncDraftFromLineItems(
      {
        ...current,
        ...topLevelPatch,
        lineItems: nextLineItems,
      },
      docBootstrap,
    )
    latestDraftRef.current = synchronized
    setDraft(synchronized)
  }

  function handlePrimaryBoxChange(raw: string) {
    handleLineBoxChange(0, raw)
  }

  function handlePrimaryTonnageChange(raw: string) {
    handleLineTonnageChange(0, raw)
  }

  function handleSelectPurchaseContract(nextContractId: string) {
    setPurchaseContractId(nextContractId)
    const selected = purchaseContracts.find((c) => c.contractId === nextContractId) ?? null
    const current = latestDraftRef.current
    if (!selected) {
      const cleared = syncDraftFromLineItems(
        applyContractLockedFields(current, {
          purchaseContract: null,
          saleContract,
          isSaleUnbound: isSaleUnboundMode,
          catalog: bootstrap.catalog,
        }),
        docBootstrap,
      )
      latestDraftRef.current = cleared
      setDraft(cleared)
      return
    }
    const upstreamEntityId = selected.counterpartyEntityIds[0] ?? ''
    const upstreamEntity = upstreamEntityId
      ? bootstrap.catalog.entities.find((e) => e.id === upstreamEntityId)
      : null
    const nextUpstreamName = upstreamEntity?.name || selected.counterpartyEntityNames[0] || ''
    const upstreamChanged = nextUpstreamName !== current.upstreamCompanyName
    const contractChanged = nextContractId !== purchaseContractId
    const uniqueCommonProd = resolveUniqueCommonProductId(selected, effectiveSaleContract)
    const nextProductId =
      uniqueCommonProd || current.productId || selected.productProgress[0]?.productId || ''
    const defaultShipFrom =
      !current.pickupWarehouseName || upstreamChanged || contractChanged
        ? resolveDefaultShipFromWarehouse(bootstrap, selected)
        : null

    const nextLineItems = current.lineItems.map((item, idx) =>
      idx === 0 && nextProductId ? { ...item, productId: nextProductId } : item,
    )
    const locked = applyContractLockedFields(
      {
        ...current,
        productId: nextProductId,
        ...(defaultShipFrom
          ? {
              pickupWarehouseName: defaultShipFrom.name,
              originName: defaultShipFrom.region || defaultShipFrom.name,
            }
          : {}),
        lineItems: nextLineItems,
      },
      {
        purchaseContract: selected,
        saleContract,
        isSaleUnbound: isSaleUnboundMode,
        catalog: bootstrap.catalog,
      },
    )
    const next = syncDraftFromLineItems(locked, docBootstrap)
    latestDraftRef.current = next
    setDraft(next)
  }

  function handleSelectSaleContract(nextContractId: string) {
    setSaleContractId(nextContractId)
    const selected = saleContracts.find((c) => c.contractId === nextContractId) ?? null
    const current = latestDraftRef.current
    if (!selected) {
      const cleared = syncDraftFromLineItems(
        applyContractLockedFields(current, {
          purchaseContract,
          saleContract: null,
          isSaleUnbound: isSaleUnboundMode,
          catalog: bootstrap.catalog,
        }),
        docBootstrap,
      )
      latestDraftRef.current = cleared
      setDraft(cleared)
      return
    }
    const nextCustomerId = selected.counterpartyEntityIds[0] || ''
    const uniqueCommonProd = resolveUniqueCommonProductId(purchaseContract, selected)
    const nextProductId =
      uniqueCommonProd || current.productId || selected.productProgress[0]?.productId || ''
    const customerChanged = Boolean(nextCustomerId && nextCustomerId !== current.customerId)
    const defaultReceiving =
      (!current.receiverWarehouseName || customerChanged) && nextCustomerId
        ? resolveDefaultReceivingWarehouse(bootstrap, nextCustomerId)
        : null

    const receiverPatch = defaultReceiving
      ? {
          receiverWarehouseId: defaultReceiving.id,
          receiverWarehouseName: defaultReceiving.name,
          destinationName: defaultReceiving.region || defaultReceiving.name,
          receiverName: defaultReceiving.receiverName || '',
          receiverPhone: defaultReceiving.receiverPhone || '',
          receiverAddress: defaultReceiving.receiverAddress || '',
        }
      : customerChanged
        ? {
            receiverWarehouseId: undefined,
            receiverWarehouseName: '',
            destinationName: '',
            receiverName: '',
            receiverPhone: '',
            receiverAddress: '',
          }
        : null

    const nextLineItems = current.lineItems.map((item, idx) =>
      idx === 0
        ? {
            ...item,
            ...(nextProductId ? { productId: nextProductId } : {}),
            ...(receiverPatch ?? {}),
          }
        : item,
    )
    const locked = applyContractLockedFields(
      {
        ...current,
        productId: nextProductId,
        ...(receiverPatch ?? {}),
        lineItems: nextLineItems,
      },
      {
        purchaseContract,
        saleContract: selected,
        isSaleUnbound: isSaleUnboundMode,
        catalog: bootstrap.catalog,
      },
    )
    const next = syncDraftFromLineItems(locked, docBootstrap)
    latestDraftRef.current = next
    setDraft(next)
  }

  function findCatalogWarehouseById(warehouseId: string) {
    return (
      bootstrap.catalog.locations.find((w) => w.id === warehouseId) ??
      bootstrap.catalog.shipFromWarehouses.find((w) => w.id === warehouseId) ??
      bootstrap.catalog.receivingWarehouses.find((w) => w.id === warehouseId) ??
      null
    )
  }

  function selectShipFromWarehouse(warehouseId: string) {
    const wh = findCatalogWarehouseById(warehouseId)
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
    const wh = findCatalogWarehouseById(warehouseId)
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
    const wh = findCatalogWarehouseById(warehouseId)
    if (!wh) return
    setDraft((current) => {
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
      return syncDraftFromLineItems(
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
    })
  }

  function updateLineItem(index: number, field: keyof DraftLineItem, value: string) {
    setDraft((current) => {
      const nextLineItems = [...current.lineItems]
      const manualFlags: Partial<DraftLineItem> =
        field === 'pickupTonnage'
          ? { isPickupTonnageManual: value.trim().length > 0 }
          : field === 'deliveryTonnage'
            ? { isDeliveryTonnageManual: value.trim().length > 0 }
            : field === 'pickupQuantity'
              ? {
                  shipmentQuantity: value,
                  isPickupQuantityManual: value.trim().length > 0,
                  isPickupTonnageManual: false,
                  ...(value.trim().length === 0 ? { pickupTonnage: '' } : {}),
                }
              : field === 'deliveryQuantity'
                ? {
                    isDeliveryQuantityManual: value.trim().length > 0,
                    ...(value.trim().length === 0 ? { deliveryTonnage: '', isDeliveryTonnageManual: false } : {}),
                  }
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
      const topLevelPatch: Partial<DraftFormValues> =
        index === 0 && field in current
          ? ({ [field]: normalizedValue } as Partial<DraftFormValues>)
          : {}
      return syncDraftFromLineItems({ ...current, ...topLevelPatch, lineItems: nextLineItems }, docBootstrap)
    })
  }

  function updateVehicleFields(index: number, field: keyof DraftLineItem, value: string) {
    setDraft((current) => {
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
      const topLevelPatch: Partial<DraftFormValues> =
        index === 0 && field in current
          ? field === 'destinationName' || field === 'receiverWarehouseName'
            ? { destinationName: value, receiverWarehouseName: value, receiverWarehouseId: undefined }
            : ({ [field]: value } as Partial<DraftFormValues>)
          : {}
      return syncDraftFromLineItems({ ...current, ...topLevelPatch, lineItems: nextLineItems }, docBootstrap)
    })
  }

  function clearPrimaryVehicle() {
    const current = latestDraftRef.current
    const vKey = vehicleKeyForLine(current.lineItems[0] ?? createEmptyLineItem(), 0, recognitionMode)
    const nextLineItems = current.lineItems.map((item, lineIndex) => {
      if (vehicleKeyForLine(item, lineIndex, recognitionMode) !== vKey) return item
      return {
        ...item,
        vehicleNumber: '',
        vehicleType: '',
        driverName: '',
        driverPhone: '',
        driverIdCard: '',
        pickupNotes: '',
      }
    })
    const synchronized = syncDraftFromLineItems(
      {
        ...current,
        vehicleNumber: '',
        vehicleType: '',
        driverName: '',
        driverPhone: '',
        driverIdCard: '',
        pickupNotes: '',
        lineItems: nextLineItems,
      },
      docBootstrap,
    )
    latestDraftRef.current = synchronized
    setDraft(synchronized)
    toast('已清空承运车辆信息', 'info')
  }

  function createVehicleKey(sourceItems: DraftLineItem[] = latestDraftRef.current.lineItems) {
    const used = new Set(sourceItems.map((i) => i.vehicleKey?.trim()).filter(Boolean))
    let candidate = vehicleKeySequence.current + 1
    while (used.has(`vehicle-${candidate}`)) candidate += 1
    vehicleKeySequence.current = candidate
    return `vehicle-${candidate}`
  }

  function addVehicle() {
    const current = latestDraftRef.current
    const keyed = applyVehicleKeys(current, 'multi')
    const currentVehicleCount = new Set(
      keyed.lineItems.map((item) => item.vehicleKey?.trim()).filter(Boolean),
    ).size
    if (currentVehicleCount >= DOCUMENT_DETAIL_LINE_COUNT) {
      toast(`最多支持 ${DOCUMENT_DETAIL_LINE_COUNT} 辆车，请先删除不需要的车辆。`, 'error')
      return
    }
    const availableIndex = keyed.lineItems.findIndex(
      (item, idx) =>
        idx !== 0 &&
        !item.vehicleKey?.trim() &&
        !lineHasCargoContent(item) &&
        !item.vehicleNumber &&
        !item.driverName,
    )
    if (availableIndex < 0) {
      toast(`最多可维护 ${DOCUMENT_DETAIL_LINE_COUNT} 条货物/车辆行，请先删除不需要的货物。`, 'error')
      return
    }
    const first = keyed.lineItems[0] ?? createEmptyLineItem()
    const nextLineItems = [...keyed.lineItems]
    nextLineItems[availableIndex] = {
      ...createEmptyLineItem(),
      vehicleKey: createVehicleKey(keyed.lineItems),
      productId: first.productId || keyed.productId || '',
      receiverWarehouseId: first.receiverWarehouseId || keyed.receiverWarehouseId,
      receiverWarehouseName: first.receiverWarehouseName || keyed.receiverWarehouseName,
      destinationName: first.destinationName || keyed.destinationName,
      receiverName: first.receiverName || keyed.receiverName,
      receiverPhone: first.receiverPhone || keyed.receiverPhone,
      receiverAddress: first.receiverAddress || keyed.receiverAddress,
      customerReceivingTime: first.customerReceivingTime || keyed.customerReceivingTime,
    }
    const synchronized = syncDraftFromLineItems({ ...keyed, lineItems: nextLineItems }, docBootstrap)
    latestDraftRef.current = synchronized
    setDraft(synchronized)
    setRecognitionMode('multi')
    setExpandedLineItems((curr) => new Set([...curr, 0, availableIndex]))
  }

  function removeVehicle(vehicleKey: string, options?: { keepRecognitionMode?: boolean }) {
    const current = draft
    const keptEntries: Array<{ item: DraftLineItem; raw: string }> = []
    current.lineItems.forEach((item, idx) => {
      if (vehicleKeyForLine(item, idx, recognitionMode) === vehicleKey) return
      const isPopulated = Boolean(
        item.vehicleKey?.trim() || lineHasCargoContent(item) || item.vehicleNumber || item.driverName,
      )
      if (!isPopulated) return
      keptEntries.push({ item, raw: rawInputs[idx] ?? '' })
    })

    const remainingKeys = [...new Set(keptEntries.map((entry) => entry.item.vehicleKey?.trim()).filter(Boolean))]
    const nextMode: RecognitionMode = options?.keepRecognitionMode
      ? recognitionMode
      : remainingKeys.length <= 1
        ? 'single'
        : 'multi'

    const compactedItems: DraftLineItem[] = Array.from({ length: DOCUMENT_DETAIL_LINE_COUNT }, (_, idx) => {
      const entry = keptEntries[idx]
      if (!entry) return createEmptyLineItem()
      return nextMode === 'single' ? { ...entry.item, vehicleKey: 'vehicle-1' } : entry.item
    })
    const compactedRawInputs: string[] = Array.from({ length: DOCUMENT_DETAIL_LINE_COUNT }, (_, idx) => {
      return keptEntries[idx]?.raw ?? ''
    })

    const primaryNext = compactedItems[0] ?? createEmptyLineItem()
    const synchronized = syncDraftFromLineItems(
      {
        ...current,
        productId: primaryNext.productId || current.productId,
        vehicleNumber: primaryNext.vehicleNumber,
        vehicleType: primaryNext.vehicleType,
        driverName: primaryNext.driverName,
        driverPhone: primaryNext.driverPhone,
        driverIdCard: primaryNext.driverIdCard,
        pickupQuantity: primaryNext.pickupQuantity,
        deliveryQuantity: primaryNext.deliveryQuantity,
        shipmentQuantity: primaryNext.shipmentQuantity,
        pickupTonnage: primaryNext.pickupTonnage,
        deliveryTonnage: primaryNext.deliveryTonnage,
        batch: primaryNext.batch,
        pickupNotes: primaryNext.pickupNotes,
        deliveryNotes: primaryNext.deliveryNotes ?? '',
        lineItems: compactedItems,
      },
      docBootstrap,
    )
    setDraft(synchronized)
    setRawInputs(compactedRawInputs)
    setExpandedSplitCargoLines(new Set())
    setMultiPasteSlotCount((curr) => Math.max(2, Math.min(curr, Math.max(2, remainingKeys.length))))
    if (nextMode === 'single') {
      setRecognitionMode('single')
      setExpandedLineItems(new Set([0]))
    } else {
      const seenKeys = new Set<string>()
      const nextExpanded = new Set<number>()
      compactedItems.forEach((item, idx) => {
        const key = item.vehicleKey?.trim()
        if (key && !seenKeys.has(key)) {
          seenKeys.add(key)
          nextExpanded.add(idx)
        }
      })
      setExpandedLineItems(nextExpanded)
    }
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

  function handleRecognitionModeChange(nextMode: RecognitionMode) {
    if (nextMode === recognitionMode) return
    const emptyVehicleInputs = createEmptyRawInputs()
    const hasExtra = recognitionVehicleGroups
      .slice(1)
      .some((g) => groupHasRecognitionContent(rawInputs, g, emptyVehicleInputs))
    if (nextMode === 'single' && (vehicleGroups.length > 1 || hasExtra)) {
      toast('当前已有多辆车，请先删除多余车辆后再切换单车模式。', 'error')
      return
    }
    setRecognitionMode(nextMode)
    if (nextMode === 'multi') {
      setMultiPasteSlotCount((curr) => Math.max(2, curr, vehicleGroups.length))
      setDraft(syncDraftFromLineItems(applyVehicleKeys(draft, nextMode), docBootstrap))
    }
  }

  const handleCopyTemplate = useCallback(async () => {
    const ok = await copyTextToClipboard(RAW_INPUT_TEMPLATES[recognitionMode])
    if (!ok) {
      toast('复制失败，请手动复制模板。', 'error')
      return
    }
    setTemplateCopied(true)
    toast('模板已复制。', 'success')
    if (copyFeedbackTimerRef.current !== null) {
      window.clearTimeout(copyFeedbackTimerRef.current)
    }
    copyFeedbackTimerRef.current = window.setTimeout(() => {
      copyFeedbackTimerRef.current = null
      setTemplateCopied(false)
    }, 1800)
  }, [recognitionMode])

  const runRecognitionOnText = useCallback(
    (sourceRawInput: string, nextRawInputsSnapshot?: string[]) => {
      if (!sourceRawInput.trim()) {
        toast('请先粘贴派车原始文本。', 'error')
        return
      }
      const prepared = splitImplicitMultiVehiclePaste(sourceRawInput)
      const baseDraft = latestDraftRef.current
      const result = recognizeDraftFromRawInput(docBootstrap, baseDraft, prepared.text)

      // Assist matching contracts from pasted contract ref or unambiguous single-contract company match
      // ONLY when the corresponding contract side is not yet selected; never override a selected contract.
      let matchedPurchaseContract = purchaseContract
      if (!matchedPurchaseContract) {
        const pastedUpRef = result.draftValues.upstreamContractNumber.trim()
        if (pastedUpRef) {
          const matched = purchaseContracts.find(
            (c) =>
              resolvePrintableContractRef(c.title, c.code) === pastedUpRef ||
              c.code === pastedUpRef ||
              c.title === pastedUpRef ||
              titleContainsContractToken(c.title, pastedUpRef),
          )
          if (matched) {
            matchedPurchaseContract = matched
            setPurchaseContractId(matched.contractId)
          }
        } else if (result.draftValues.upstreamCompanyName.trim()) {
          const upName = result.draftValues.upstreamCompanyName.trim()
          const upEntity = bootstrap.catalog.entities.find((e) => e.name === upName || e.shortName === upName)
          const candidates = purchaseContracts.filter(
            (c) =>
              (upEntity && c.counterpartyEntityIds.includes(upEntity.id)) ||
              c.counterpartyEntityNames.includes(upName),
          )
          if (candidates.length === 1) {
            matchedPurchaseContract = candidates[0]!
            setPurchaseContractId(matchedPurchaseContract.contractId)
          }
        }
      }

      let matchedSaleContract = saleContract
      if (!isSaleUnboundMode && !matchedSaleContract) {
        const pastedDownRef = result.draftValues.downstreamContractNumber.trim()
        if (pastedDownRef) {
          const matched = saleContracts.find(
            (c) =>
              resolvePrintableContractRef(c.title, c.code) === pastedDownRef ||
              c.code === pastedDownRef ||
              c.title === pastedDownRef ||
              titleContainsContractToken(c.title, pastedDownRef),
          )
          if (matched) {
            matchedSaleContract = matched
            setSaleContractId(matched.contractId)
          }
        } else if (result.draftValues.customerId) {
          const candidates = saleContracts.filter((c) =>
            c.counterpartyEntityIds.includes(result.draftValues.customerId),
          )
          if (candidates.length === 1) {
            matchedSaleContract = candidates[0]!
            setSaleContractId(matchedSaleContract.contractId)
          }
        }
      }

      const distinctVehicles = new Set(
        result.draftValues.lineItems
          .filter((item) => Boolean(item.vehicleNumber?.trim() || item.driverName?.trim() || lineHasCargoContent(item)))
          .map((item) => item.vehicleKey?.trim() || item.vehicleNumber?.trim())
          .filter(Boolean),
      )
      const effectiveMode: RecognitionMode = distinctVehicles.size > 1 ? 'multi' : 'single'
      if (effectiveMode !== recognitionMode) {
        setRecognitionMode(effectiveMode)
      }
      const lockedDraft = applyContractLockedFields(
        applyVehicleKeys(result.draftValues, effectiveMode),
        {
          purchaseContract: matchedPurchaseContract,
          saleContract: matchedSaleContract,
          isSaleUnbound: isSaleUnboundMode,
          catalog: bootstrap.catalog,
        },
      )
      const nextDraft = syncDraftFromLineItems(lockedDraft, docBootstrap)
      latestDraftRef.current = nextDraft
      setDraft(nextDraft)

      if (prepared.segments && prepared.segments.length >= 2) {
        const segmentedRawInputs = createEmptyRawInputs()
        prepared.segments.slice(0, DOCUMENT_DETAIL_LINE_COUNT).forEach((seg, idx) => {
          segmentedRawInputs[idx] = seg
        })
        setRawInputs(segmentedRawInputs)
      } else {
        const sourceArray = nextRawInputsSnapshot ?? rawInputs
        const compacted = compactRecognizedRawInputs(sourceArray, createEmptyRawInputs(), recognitionVehicleGroups)
        setRawInputs(compacted.rawInputs)
      }
      setUnrecognizedItems(result.warnings)

      const highlights: string[] = []
      if (effectiveMode === 'multi') {
        const seenKeys = new Set<string>()
        const nextExpanded = new Set<number>()
        const plates: string[] = []
        nextDraft.lineItems.forEach((item, idx) => {
          const vKey = item.vehicleKey?.trim()
          const populated = Boolean(item.vehicleNumber?.trim() || item.driverName?.trim() || lineHasCargoContent(item))
          if (!vKey || !populated || seenKeys.has(vKey)) return
          seenKeys.add(vKey)
          nextExpanded.add(idx)
          if (item.vehicleNumber?.trim()) plates.push(item.vehicleNumber.trim())
        })
        if (nextExpanded.size > 0) setExpandedLineItems(nextExpanded)
        setMultiPasteSlotCount(Math.max(2, seenKeys.size))
        highlights.push(`共 ${seenKeys.size} 车`)
        if (plates.length > 0) {
          highlights.push(plates.slice(0, 2).join(' / ') + (plates.length > 2 ? ' 等' : ''))
        }
        const recognizedActiveLines = extractActiveDraftLines(nextDraft, bootstrap.catalog)
        const multiTons = recognizedActiveLines.reduce((sum, line) => {
          if (!line.unitWeightKg || line.unitWeightKg <= 0) return sum
          return sum + (line.orderedBoxQty * line.unitWeightKg) / 1000
        }, 0)
        if (multiTons > 0) {
          highlights.push(formatTonQty(Math.round((multiTons + Number.EPSILON) * 1000) / 1000))
        }
      } else {
        const firstItem = nextDraft.lineItems[0]
        if (firstItem?.vehicleNumber) highlights.push(firstItem.vehicleNumber)
        const parsedTon = parseNumericToken(stripTonUnit(firstItem?.pickupTonnage || nextDraft.pickupTonnage || ''))
        const parsedBox = parseNumericToken(firstItem?.pickupQuantity || nextDraft.pickupQuantity || '')
        if (parsedTon && parsedTon > 0) {
          highlights.push(formatTonQty(parsedTon))
        } else if (parsedBox && parsedBox > 0) {
          highlights.push(formatBoxQty(parsedBox, primaryPackageUnit))
        }
      }

      setAppliedPasteReceipt({
        matchedCount: result.stats.matchedCount,
        totalCount: result.stats.recognizedCount,
        highlights,
      })
      setIsPasteOpen(false)
      const unmatchedCount = Math.max(result.stats.recognizedCount - result.stats.matchedCount, 0)
      toast(
        unmatchedCount > 0
          ? `已识别填入 ${result.stats.matchedCount}/${result.stats.recognizedCount} 项，另有 ${unmatchedCount} 项待核对`
          : `已识别填入 ${result.stats.matchedCount} 项`,
        'success',
      )
    },
    [
      docBootstrap,
      recognitionMode,
      rawInputs,
      recognitionVehicleGroups,
      primaryPackageUnit,
      bootstrap.catalog,
      purchaseContract,
      saleContract,
      purchaseContracts,
      saleContracts,
      isSaleUnboundMode,
    ],
  )

  function handleRecognizeFromEditor() {
    const groupsForRecognition =
      recognitionMode === 'multi'
        ? recognitionVehicleGroups.slice(0, visibleMultiPasteSlots)
        : recognitionVehicleGroups
    const sourceRawInput = buildRawInputForRecognition(
      rawInputs,
      createEmptyRawInputs(),
      groupsForRecognition,
      recognitionMode,
      false,
    )
    runRecognitionOnText(sourceRawInput)
  }

  function handleRawInputChange(slotIndex: number, value: string) {
    setRawInputs((curr) => curr.map((item, idx) => (idx === slotIndex ? value : item)))
    setAppliedPasteReceipt(null)
  }

  function handleClearPaste() {
    setRawInputs(createEmptyRawInputs())
    setAppliedPasteReceipt(null)
    setMultiPasteSlotCount(Math.max(2, vehicleGroups.length))
  }

  // Global Cmd+V / Ctrl+V recognition when accordion is collapsed and no input/modal holds focus
  useEffect(() => {
    if (isPasteOpen || isPdfPreviewOpen || isSigningOpen || unrecognizedItems.length > 0) {
      return
    }
    const handleGlobalPaste = (event: ClipboardEvent) => {
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return
      const text = event.clipboardData?.getData('text/plain')?.trim() ?? ''
      if (!text) return
      event.preventDefault()
      const nextInputs = createEmptyRawInputs()
      nextInputs[0] = text
      setRawInputs(nextInputs)
      runRecognitionOnText(text, nextInputs)
    }
    window.addEventListener('paste', handleGlobalPaste)
    return () => window.removeEventListener('paste', handleGlobalPaste)
  }, [isPasteOpen, isPdfPreviewOpen, isSigningOpen, unrecognizedItems.length, runRecognitionOnText])

  function applyArrivalOffsetDays(days: number) {
    const clamped = Math.max(0, Math.min(30, days))
    setPreferredOffsetDays(clamped)
    const baseDate = draft.shippingDate || draft.pickupDate
    if (baseDate) {
      updateDraftField('arrivalDate', calculateArrivalDate(baseDate, clamped))
    }
  }

  function handleResetBlank() {
    setEditingBatch(null)
    setMergeBatchIds([])
    setPurchaseContractId('')
    setSaleContractId('')
    setFulfillmentMode('direct')
    setActivePreviewSide('both')
    setDraft(createBlankDraftValues(docBootstrap))
    setRawInputs(createEmptyRawInputs())
    setRecognitionMode('single')
    setMultiPasteSlotCount(2)
    setIsPasteOpen(false)
    setAppliedPasteReceipt(null)
    setSignatureLayers(createEmptySignatureLayers())
    setExpandedLineItems(new Set([0]))
    setExpandedSplitCargoLines(new Set())
    try {
      window.sessionStorage.removeItem(storageKey)
    } catch {
      // ignore
    }
  }

  async function handleExport() {
    if (missingRequiredContracts.length > 0) {
      toast(`请先选择${missingRequiredContracts.join(' / ')}`, 'error')
      return
    }
    if (!canExport) {
      toast(`请先补全：${missingFields.join('、')}`, 'error')
      return
    }
    const { payload, error } = buildPactaOrderPayloadFromDraft({
      draft,
      catalog: bootstrap.catalog,
      purchaseContract,
      saleContract: effectiveSaleContract,
      purchaseSplitPreview,
      saleSplitPreview: isSaleUnboundMode ? null : saleSplitPreview,
      includeVehicles: true,
      mergeBatchIds,
      businessType: mapFulfillmentModeToBusinessType(fulfillmentMode),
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
      let exportedCount = 0

      if (fulfillmentMode !== 'outbound') {
        const pickupPdf = await api.exportDocumentPdf('pickup', {
          dispatchBatchId: batchId,
          vehicleGroupId,
          draft: exportDraft,
          signatureLayers: effectiveSignatureLayers,
        })
        triggerBlobDownload(pickupPdf.blob, pickupPdf.filename)
        exportedCount += 1
      }

      if (fulfillmentMode !== 'stockpile') {
        for (let i = 0; i < deliveryCount; i += 1) {
          const deliveryPdf = await api.exportDocumentPdf('delivery', {
            dispatchBatchId: batchId,
            vehicleGroupId: saved.batch.vehicles[i]?.id ?? vehicleGroupId,
            draft: exportDraft,
            signatureLayers: effectiveSignatureLayers,
            ...(deliveryCount > 1 ? { deliveryIndex: i } : {}),
          })
          triggerBlobDownload(deliveryPdf.blob, deliveryPdf.filename)
          exportedCount += 1
        }
      }

      toast(`已导出 ${exportedCount} 份 PDF 并完成批次 ${saved.batchCode} 派车扣减`, 'success')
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
    setIsSummaryOpen(false)
    window.requestAnimationFrame(() => {
      const root = stageRef.current ?? formCardsRef.current ?? document
      const controls = Array.from(root.querySelectorAll<HTMLElement>('input, textarea, .choice-select-trigger'))
      const aliasMap: Record<string, string[]> = {
        合同编号: ['上游采购合同'],
        上游采购合同: ['上游采购合同'],
        货源采购合同: ['上游采购合同'],
        调拨货源合同: ['上游采购合同'],
        下游销售合同: ['下游销售合同'],
        出单日期: ['出单日期'],
        提货仓: ['提货仓库', '出库备库仓', '调出仓库', '提货仓'],
        收货仓: ['收货仓库', '入库备库仓', '调入仓库', '收货仓'],
        车牌号: ['车牌号', '第1车车号', '车号'],
        司机: ['司机姓名', '第1车司机', '司机'],
        司机电话: ['司机电话', '手机号', '第1车电话', '电话'],
        司机身份证: ['司机身份证', '身份证号', '司机身份证号', '第1车身份证', '身份证'],
        车型: ['车型', '第1车车型'],
        产品: ['产品', '产品名称'],
        批次: ['生产批次', '批次'],
      }
      const candidates = aliasMap[field] ?? [field]
      const target = controls.find((control) => {
        const aria = control.getAttribute('aria-label')?.trim() ?? ''
        const placeholder = control.getAttribute('placeholder')?.trim() ?? ''
        if (candidates.includes(aria) || candidates.includes(placeholder)) return true
        const labelledBy = control.getAttribute('aria-labelledby')
        if (labelledBy) {
          const labelText = document.getElementById(labelledBy)?.textContent?.trim() ?? ''
          if (candidates.includes(labelText)) return true
        }
        const labelEl = control.closest('.field')
        const labelText = labelEl
          ? Array.from(labelEl.children).find((c) => c.tagName === 'SPAN')?.textContent?.trim() ?? ''
          : ''
        return candidates.includes(labelText)
      })
      target?.focus({ preventScroll: true })
      target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
    })
  }

  function scrollToPreview() {
    previewSectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }

  if (loadingContracts) {
    return (
      <Page title="制单台" className="workspace--draft">
        <LoadingState motif="document" message="正在加载制单台与有效合同..." />
      </Page>
    )
  }

  const totalLayerCount = signatureLayers.pickup.length + signatureLayers.delivery.length

  const dealAttributionLabel = (() => {
    if (fulfillmentMode === 'stockpile') return '备货与公共采购池'
    if (fulfillmentMode === 'transfer') return '仓间移库调拨'
    const anchor = effectiveSaleContract ?? purchaseContract
    if (!anchor) return null
    const parts = [anchor.customerGroupName, anchor.dealName].filter(Boolean)
    return parts.length > 0 ? parts.join(' · ') : anchor.counterpartyEntityNames[0] || null
  })()

  const primaryBoxDisplay = primaryItem.pickupQuantity
  const primaryTonDisplay = stripTonUnit(primaryItem.pickupTonnage)
  const parsedPrimaryTon = parseNumericToken(primaryTonDisplay)
  const parsedPrimaryBoxes = parseNumericToken(primaryBoxDisplay)
  const primaryExactBoxes =
    parsedPrimaryTon != null && parsedPrimaryTon > 0 && primaryUnitWeightKg && primaryUnitWeightKg > 0
      ? (parsedPrimaryTon * 1000) / primaryUnitWeightKg
      : null
  const primaryIsWholeBox =
    primaryExactBoxes !== null ? Math.abs(primaryExactBoxes - Math.round(primaryExactBoxes)) < 0.001 : null

  const quickTruckPresets = buildQuickTruckPresets(primaryUnitWeightKg)
  const specCaption = primaryUnitWeightKg
    ? `${formatDecimal(primaryUnitWeightKg, { scale: 2, trimZeros: true })} kg/${primaryPackageUnit} · ${formatDecimal(1000 / primaryUnitWeightKg, { scale: 1, trimZeros: true })} ${primaryPackageUnit}/吨`
    : primaryProduct?.specification || MISSING_VALUE

  const deliveryDocCount = Math.max(resolved.deliveryDocuments.length, 1)
  const expectedDocNames: string[] = []
  if (fulfillmentMode !== 'outbound') expectedDocNames.push('提货委托书')
  if (fulfillmentMode !== 'stockpile') {
    const deliveryTitle = fulfillmentMode === 'transfer' ? '移库调拨单' : '客户送货单'
    expectedDocNames.push(deliveryDocCount > 1 ? `${deliveryTitle} ×${deliveryDocCount}` : deliveryTitle)
  }

  const stampSummary = (() => {
    const pickupStamped = draft.pickupStampEnabled !== false
    const deliveryStamped = draft.deliveryStampEnabled !== false
    if (fulfillmentMode === 'stockpile') return pickupStamped ? '已套章' : '未套章'
    if (fulfillmentMode === 'outbound') return deliveryStamped ? '已套章' : '未套章'
    if (pickupStamped && deliveryStamped) return '已套章'
    if (!pickupStamped && !deliveryStamped) return '未套章'
    return pickupStamped ? '仅提货单套章' : '仅送货单套章'
  })()

  const previewDocTabOptions: ReadonlyArray<{ value: PreviewDocTab; label: string }> =
    fulfillmentMode === 'stockpile'
      ? [{ value: 'pickup', label: '提货委托书' }]
      : fulfillmentMode === 'outbound'
        ? [{ value: 'delivery', label: '送货单' }]
        : [
            { value: 'both', label: '全部' },
            { value: 'pickup', label: '提货委托书' },
            { value: 'delivery', label: fulfillmentMode === 'transfer' ? '移库调拨单' : '送货单' },
          ]

  const effectivePreviewVisibleSide: 'pickup' | 'delivery' | undefined = (() => {
    if (fulfillmentMode === 'stockpile') return 'pickup'
    if (fulfillmentMode === 'outbound') return 'delivery'
    return activePreviewSide === 'both' ? undefined : activePreviewSide
  })()

  const hasAnyPrimaryVehicleInfo = Boolean(
    primaryItem.vehicleNumber ||
      primaryItem.vehicleType ||
      primaryItem.driverName ||
      primaryItem.driverPhone ||
      primaryItem.driverIdCard ||
      primaryItem.pickupNotes,
  )

  const hasFreeLineSlot = draft.lineItems.some(
    (item, idx) =>
      idx !== 0 &&
      !item.vehicleKey?.trim() &&
      !lineHasCargoContent(item) &&
      !item.vehicleNumber &&
      !item.driverName,
  )
  const canAddVehicle = vehicleGroups.length < DOCUMENT_DETAIL_LINE_COUNT && hasFreeLineSlot
  const isAtMaxVehicles = vehicleGroups.length >= DOCUMENT_DETAIL_LINE_COUNT
  const maxMultiPasteSlots = Math.min(
    DOCUMENT_DETAIL_LINE_COUNT,
    Math.max(recognitionSlotGroups.length, 2),
  )
  const lastFilledRawSlot = recognitionSlotGroups.reduce((max, group, offset) => {
    const lineIdx = group.lineIndexes[0] ?? offset
    return rawInputs[lineIdx]?.trim() ? offset : max
  }, -1)
  const visibleMultiPasteSlots = Math.min(
    maxMultiPasteSlots,
    Math.max(multiPasteSlotCount, vehicleGroups.length, lastFilledRawSlot + 1, 2),
  )

  function handleAddMultiPasteSlot(): number | null {
    if (visibleMultiPasteSlots >= maxMultiPasteSlots) {
      toast(`最多支持 ${maxMultiPasteSlots} 辆车。`, 'error')
      return null
    }
    const nextCount = visibleMultiPasteSlots + 1
    setMultiPasteSlotCount(nextCount)
    return nextCount - 1
  }

  function handleRemoveMultiPasteSlot(vehicleOffset: number) {
    if (vehicleOffset <= 0 || visibleMultiPasteSlots <= 2) return
    const displayed = recognitionSlotGroups.slice(0, visibleMultiPasteSlots)
    const targetGroup = displayed[vehicleOffset]
    if (!targetGroup) return

    if (!targetGroup.isPlaceholder && vehicleGroups.length > 1) {
      removeVehicle(targetGroup.key, { keepRecognitionMode: true })
      setMultiPasteSlotCount(Math.max(2, visibleMultiPasteSlots - 1))
      return
    }

    const slotLineIndexes = displayed.map((group, idx) => group.lineIndexes[0] ?? idx)
    setRawInputs((curr) => {
      const next = [...curr]
      for (let i = vehicleOffset; i < slotLineIndexes.length - 1; i += 1) {
        const curLine = slotLineIndexes[i]!
        const nextLine = slotLineIndexes[i + 1]!
        next[curLine] = curr[nextLine] ?? ''
      }
      const lastLine = slotLineIndexes[slotLineIndexes.length - 1]
      if (lastLine !== undefined) {
        next[lastLine] = ''
      }
      return next
    })
    setAppliedPasteReceipt(null)
    setMultiPasteSlotCount(Math.max(2, visibleMultiPasteSlots - 1))
  }

  const dockCargoHint = (() => {
    const parts: string[] = []
    if (totalActiveTons != null && totalActiveTons > 0) parts.push(formatTonQty(totalActiveTons))
    else if (totalActiveBoxes > 0) parts.push(formatBoxQty(totalActiveBoxes, primaryPackageUnit))
    const dest = draft.receiverWarehouseName || draft.destinationName
    if (draft.pickupWarehouseName && dest) {
      parts.push(`${draft.pickupWarehouseName} → ${dest}`)
    }
    return parts.join(' · ')
  })()

  const pickupPanelTitle =
    fulfillmentMode === 'outbound'
      ? '货源与出库信息'
      : fulfillmentMode === 'transfer'
        ? '调出信息'
        : '提货信息'

  const pickupWarehouseLabel =
    fulfillmentMode === 'outbound'
      ? '出库备库仓'
      : fulfillmentMode === 'transfer'
        ? '调出仓库'
        : '提货仓库'

  const deliveryPanelTitle =
    fulfillmentMode === 'stockpile'
      ? '入库备库去向'
      : fulfillmentMode === 'transfer'
        ? '调入仓库与到货信息'
        : '送货信息'

  const receiverWarehouseLabel =
    fulfillmentMode === 'stockpile'
      ? '入库备库仓'
      : fulfillmentMode === 'transfer'
        ? '调入仓库'
        : '收货仓库'

  const cargoPanelTitle =
    vehicleGroups.length > 1
      ? `产品和运输（共 ${vehicleGroups.length} 车）`
      : '产品和运输'

  const primaryVehicleQtyParts = [
    parsedPrimaryTon != null && parsedPrimaryTon > 0 ? formatTonQty(parsedPrimaryTon) : '',
    parsedPrimaryBoxes != null && parsedPrimaryBoxes > 0 ? formatBoxQty(parsedPrimaryBoxes, primaryPackageUnit) : '',
  ].filter(Boolean)

  const renderDocumentPreview = (inModal = false) => (
    <DocumentPreview
      draft={resolved}
      editableField={activePreviewField}
      fieldOptions={previewFieldOptions}
      fieldValues={previewFieldValues}
      fillDateLabel="出单日期"
      fitWithinViewport={inModal && effectivePreviewVisibleSide !== undefined}
      highlightMissing={highlightMissing}
      missingFields={attentionMissingFields}
      requiredMissingFields={missingFields}
      showDeliveryIssueDate
      visibleSide={effectivePreviewVisibleSide}
      onActivateField={(fieldKey) => {
        if (!fieldKey) {
          setActivePreviewField(null)
          return
        }
        const fieldName = fieldKey.split(':')[0] ?? ''
        if (CONTRACT_LOCKED_FIELDS.has(fieldName)) {
          setActivePreviewField(null)
          toast('抬头、往来公司与合同编号由所选合同锁定，请通过上方合同选择框切换', 'info')
          return
        }
        setActivePreviewField(fieldKey)
      }}
      onChangeField={(field, value) => {
        if (CONTRACT_LOCKED_FIELDS.has(field)) {
          return
        }
        if (field in draft) {
          updateDraftField(field as keyof DraftFormValues, value as never)
        }
      }}
      onChangeSignatureLayer={updateSignatureLayerValues}
      onSelectSignatureLayer={setSelectedSignatureLayer}
      selectedSignatureLayer={selectedSignatureLayer}
      zoom="fit"
    />
  )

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
        placement="top-start"
        role="dialog"
        width={340}
        onClose={() => {
          setIsSummaryOpen(false)
          setSummaryInitialFocus(false)
          summaryTriggerRef.current?.querySelector('button')?.focus({ preventScroll: true })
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
            <div className="pacta-wb-missing-actions" aria-label="导出必填项">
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
        <div className="pacta-wb-stage" ref={stageRef}>
          {/* Top 32px Single-Row Workspace Rail */}
          <header className="pacta-wb-rail">
            <div className="pacta-wb-rail__left">
              <SegmentedControl
                ariaLabel="履约模式"
                mode="group"
                options={FULFILLMENT_MODE_OPTIONS}
                value={fulfillmentMode}
                onChange={handleFulfillmentModeChange}
              />
              {editingBatch ? (
                <span className="pacta-wb-context-meta" role="status">
                  <span className="pacta-wb-context-meta__deal">
                    批次 <strong>{editingBatch.code}</strong>
                    {mergeBatchIds.length > 0 ? `（拼车 +${mergeBatchIds.length} 单）` : ''}
                  </span>
                  <TextAction icon={<FilePlus2 size={13} aria-hidden="true" />} onClick={handleResetBlank}>
                    新建空白单
                  </TextAction>
                </span>
              ) : dealAttributionLabel ? (
                <span
                  className="pacta-wb-context-meta"
                  title={`${dealAttributionLabel} · ${bootstrap.actor.displayName || bootstrap.actor.username}`}
                >
                  <strong className="pacta-wb-context-meta__deal">{dealAttributionLabel}</strong>
                  <span aria-hidden="true" className="pacta-wb-context-meta__sep">·</span>
                  <span className="pacta-wb-context-meta__actor">{bootstrap.actor.displayName || bootstrap.actor.username}</span>
                </span>
              ) : null}
            </div>

            <div className="pacta-wb-rail__right">
              <div className="pacta-wb-issue-date">
                <label className="pacta-wb-issue-date__label" htmlFor={issueDateId}>
                  出单日期
                </label>
                <DateInput
                  ariaInvalid={Boolean(hasMissingField('出单日期'))}
                  ariaLabel="出单日期"
                  className="pacta-wb-issue-date__input"
                  id={issueDateId}
                  value={draft.fillDate}
                  onChange={(value) => updateDraftField('fillDate', value)}
                />
              </div>
              <Button icon={<Eye aria-hidden="true" size={14} />} onClick={scrollToPreview}>
                单据预览
              </Button>
              <Button icon={<PenLine aria-hidden="true" size={14} />} onClick={() => setIsSigningOpen(true)}>
                签章设置
              </Button>
            </div>
          </header>

          {/* Dynamic Focus-Expand / Blur-Collapse Input Recognition Accordion (Overlay, 0px layout shift) */}
          <PactaPasteAccordion
            appliedPasteReceipt={appliedPasteReceipt}
            isOpen={isPasteOpen}
            maxMultiPasteSlots={maxMultiPasteSlots}
            rawInputs={rawInputs}
            recognitionMode={recognitionMode}
            recognitionVehicleGroups={recognitionVehicleGroups}
            templateCopied={templateCopied}
            visibleMultiPasteSlots={visibleMultiPasteSlots}
            onAddMultiPasteSlot={handleAddMultiPasteSlot}
            onClear={handleClearPaste}
            onCopyTemplate={() => void handleCopyTemplate()}
            onOpenChange={setIsPasteOpen}
            onRawInputChange={handleRawInputChange}
            onRecognize={handleRecognizeFromEditor}
            onRecognitionModeChange={handleRecognitionModeChange}
            onRemoveMultiPasteSlot={handleRemoveMultiPasteSlot}
          />

          {/* FormDesk-Style 3 Full-Width Flat Panels */}
          <div className="pacta-wb-panels" ref={formCardsRef}>
            {/* Panel 1: 提货信息 */}
            <Panel className="pacta-wb-panel" title={pickupPanelTitle}>
              <div className="pacta-wb-panel__body">
                <div className="pacta-wb-contract-band">
                  <span className="pacta-wb-contract-band__label">{purchaseContractLabel}</span>
                  <ChoiceSelectControl
                    allLabel={`请选择${purchaseContractLabel}`}
                    ariaLabel="上游采购合同"
                    invalid={Boolean(hasMissingField(purchaseContractLabel))}
                    label={purchaseContractLabel}
                    options={purchaseOptions.map((o) => ({ value: o.value, label: o.label, group: o.group }))}
                    selectedValues={purchaseContractId ? [purchaseContractId] : []}
                    showEmptyOption={false}
                    sortOptions={false}
                    triggerClassName={
                      hasMissingField(purchaseContractLabel)
                        ? 'choice-select-trigger pacta-wb-contract-trigger pacta-wb-contract-trigger--missing'
                        : 'choice-select-trigger pacta-wb-contract-trigger'
                    }
                    onSelectedValuesChange={(values) => handleSelectPurchaseContract(values[0] ?? '')}
                  />
                  <PactaContractQuotaBar
                    contract={purchaseContract}
                    currentBoxes={totalActiveBoxes}
                    currentTons={totalActiveTons}
                    direction="purchase"
                    primaryProductId={primaryProductId}
                    progress={purchaseProductProgress}
                    splitPreview={purchaseSplitPreview}
                  />
                </div>

                {purchaseSplitPreview?.overflowPendingBoxQty ? (
                  <span className="pacta-wb-split-hint pacta-wb-split-hint--over" role="status">
                    上游采购合同超出可用余量 {formatBoxQty(purchaseSplitPreview.overflowPendingBoxQty, purchaseProductProgress?.agreedUnit || primaryPackageUnit)}，请补充续签合同或调减数量
                  </span>
                ) : purchaseSplitPreview?.needsSplit ? (
                  <span className="pacta-wb-split-hint" role="status">
                    上游采购合同超出单份余量，保存时将自动顺延拆分至 {purchaseSplitPreview.allocations.length} 份同组有效合同
                  </span>
                ) : null}

                <div className="pacta-wb-field-grid pacta-wb-field-grid--2">
                  <div className="pacta-wb-field-col">
                    <div className="pacta-wb-field-head">
                      <span className="pacta-wb-field-label">{pickupWarehouseLabel}</span>
                    </div>
                    <PactaWarehouseCombobox
                      highlight={hasMissingField('提货仓')}
                      label={pickupWarehouseLabel}
                      options={pickupWarehouseOptions}
                      placeholder="输入或选择提货仓库"
                      selectedId={selectedShipFromWarehouseId}
                      value={draft.pickupWarehouseName}
                      onChange={(value) => updateDraftField('pickupWarehouseName', value)}
                      onSelectOption={(opt) => selectShipFromWarehouse(opt.id)}
                    />
                  </div>

                  <TextField
                    highlight={hasMissingField('提货日期')}
                    label={fulfillmentMode === 'outbound' ? '出库日期' : '提货日期'}
                    type="date"
                    value={draft.pickupDate}
                    onChange={(value) => updateDraftField('pickupDate', value)}
                  />
                </div>
              </div>
            </Panel>

            {/* Panel 2: 送货信息 */}
            <Panel className="pacta-wb-panel" title={deliveryPanelTitle}>
              <div className="pacta-wb-panel__body">
                {isSaleUnboundMode ? (
                  <div className="pacta-wb-contract-band pacta-wb-contract-band--unbound" role="status">
                    <div className="pacta-wb-contract-band__unbound-text">
                      <strong>
                        {fulfillmentMode === 'stockpile' ? '备货入我方公共采购池' : '我方仓库间移库调拨'}
                      </strong>
                      <span>
                        {fulfillmentMode === 'stockpile'
                          ? `不扣减下游销售合同余量（余量显示 ${MISSING_VALUE}），后续出库时再关联销售合同`
                          : `不扣减下游销售合同余量（余量显示 ${MISSING_VALUE}），按移库调拨单执行`}
                      </span>
                    </div>
                    <TextAction onClick={() => handleFulfillmentModeChange('direct')}>
                      切换为关联销售合同
                    </TextAction>
                  </div>
                ) : (
                  <>
                    <div className="pacta-wb-contract-band">
                      <span className="pacta-wb-contract-band__label">下游销售合同</span>
                      <ChoiceSelectControl
                        allLabel="请选择下游销售合同"
                        ariaLabel="下游销售合同"
                        invalid={Boolean(hasMissingField('下游销售合同'))}
                        label="下游销售合同"
                        options={saleOptions.map((o) => ({ value: o.value, label: o.label, group: o.group }))}
                        selectedValues={saleContractId ? [saleContractId] : []}
                        showEmptyOption={false}
                        sortOptions={false}
                        triggerClassName={
                          hasMissingField('下游销售合同')
                            ? 'choice-select-trigger pacta-wb-contract-trigger pacta-wb-contract-trigger--missing'
                            : 'choice-select-trigger pacta-wb-contract-trigger'
                        }
                        onSelectedValuesChange={(values) => handleSelectSaleContract(values[0] ?? '')}
                      />
                      <PactaContractQuotaBar
                        contract={saleContract}
                        currentBoxes={totalActiveBoxes}
                        currentTons={totalActiveTons}
                        direction="sale"
                        primaryProductId={primaryProductId}
                        progress={saleProductProgress}
                        splitPreview={saleSplitPreview}
                      />
                    </div>
                    {saleSplitPreview?.overflowPendingBoxQty ? (
                      <span className="pacta-wb-split-hint pacta-wb-split-hint--over" role="status">
                        下游销售合同超出可用余量 {formatBoxQty(saleSplitPreview.overflowPendingBoxQty, saleProductProgress?.agreedUnit || primaryPackageUnit)}，请补充续签合同或调减数量
                      </span>
                    ) : saleSplitPreview?.needsSplit ? (
                      <span className="pacta-wb-split-hint" role="status">
                        下游销售合同超出单份余量，保存时将自动顺延拆分至 {saleSplitPreview.allocations.length} 份同组有效合同
                      </span>
                    ) : null}
                  </>
                )}

                {/* Delivery Row 1: Left Warehouse, Right Dates (mirrored with Pickup Panel) */}
                <div
                  className={
                    isSaleUnboundMode
                      ? 'pacta-wb-field-grid pacta-wb-field-grid--2'
                      : 'pacta-wb-field-grid pacta-wb-field-grid--delivery-row1'
                  }
                >
                  <div className="pacta-wb-field-col">
                    <div className="pacta-wb-field-head">
                      <span className="pacta-wb-field-label">{receiverWarehouseLabel}</span>
                    </div>
                    <PactaWarehouseCombobox
                      highlight={hasMissingField('收货仓')}
                      label={receiverWarehouseLabel}
                      options={receivingWarehouseOptions}
                      placeholder="输入或选择收货仓库"
                      selectedId={draft.receiverWarehouseId}
                      value={draft.receiverWarehouseName || draft.destinationName}
                      onChange={(value) => updateDraftField('receiverWarehouseName', value)}
                      onSelectOption={(opt) => selectCustomerWarehouse(opt.id)}
                    />
                  </div>

                  {!isSaleUnboundMode ? (
                    <div className="pacta-wb-field-col">
                      <div className="pacta-wb-field-head">
                        <span className="pacta-wb-field-label">发货日期</span>
                        <div className="pacta-wb-chip-row pacta-wb-chip-row--nowrap" role="group" aria-label="快捷发货日期">
                          {SHIPPING_DATE_PRESETS.map((preset) => {
                            const targetDate = getLocalDateString(preset.offsetDays)
                            return (
                              <Button
                                key={preset.label}
                                aria-pressed={draft.shippingDate === targetDate}
                                className="pacta-wb-chip"
                                onClick={() => updateDraftField('shippingDate', targetDate)}
                              >
                                {preset.label}
                              </Button>
                            )
                          })}
                        </div>
                      </div>
                      <DateInput
                        ariaInvalid={Boolean(hasMissingField('提货日期'))}
                        ariaLabel="发货日期"
                        className="pacta-wb-date-control"
                        value={draft.shippingDate}
                        onChange={(value) => updateDraftField('shippingDate', value)}
                      />
                    </div>
                  ) : null}

                  <div className="pacta-wb-field-col">
                    <div className="pacta-wb-field-head">
                      <span className="pacta-wb-field-label">到货日期</span>
                      <div className="pacta-wb-chip-row pacta-wb-chip-row--nowrap" role="group" aria-label="快捷到货天数">
                        {ARRIVAL_OFFSET_PRESETS.map((preset) => (
                          <Button
                            key={preset.days}
                            aria-pressed={arrivalOffsetDays === preset.days}
                            className="pacta-wb-chip"
                            onClick={() => applyArrivalOffsetDays(preset.days)}
                          >
                            {preset.label}
                          </Button>
                        ))}
                      </div>
                    </div>
                    <DateInput
                      ariaInvalid={Boolean(hasMissingField('到货日期'))}
                      ariaLabel="到货日期"
                      className="pacta-wb-date-control"
                      value={draft.arrivalDate}
                      onChange={(value) => updateDraftField('arrivalDate', value)}
                    />
                  </div>
                </div>

                {/* Delivery Row 2: Flat Receiver Contact Fields (zero hidden fold!) */}
                {fulfillmentMode !== 'stockpile' ? (
                  <div className="pacta-wb-field-grid pacta-wb-field-grid--delivery-row2">
                    <TextField
                      highlight={hasMissingField('收货人')}
                      label="收货人"
                      placeholder="收货联系人"
                      value={draft.receiverName}
                      onChange={(value) => updateDraftField('receiverName', value)}
                    />
                    <TextField
                      highlight={hasMissingField('收货电话')}
                      label="收货电话"
                      placeholder="联系电话"
                      type="tel"
                      value={draft.receiverPhone}
                      onChange={(value) => updateDraftField('receiverPhone', value)}
                    />
                    <TextField
                      highlight={hasMissingField('客户收货时间')}
                      label="客户收货时间"
                      placeholder="如 08:00 - 17:00"
                      value={draft.customerReceivingTime}
                      onChange={(value) => updateDraftField('customerReceivingTime', value)}
                    />
                    <TextField
                      highlight={hasMissingField('收货地址')}
                      label="收货地址"
                      placeholder="详细收货地址"
                      value={draft.receiverAddress}
                      onChange={(value) => updateDraftField('receiverAddress', value)}
                    />
                  </div>
                ) : null}
              </div>
            </Panel>

            {/* Panel 3: 产品和运输 */}
            <Panel
              actions={
                <div className="pacta-wb-panel__actions">
                  {recognitionMode === 'multi' && vehicleGroups.length <= 1 ? (
                    <Button
                      className="pacta-wb-btn-compact pacta-wb-btn-ghost"
                      onClick={() => handleRecognitionModeChange('single')}
                    >
                      切回单车
                    </Button>
                  ) : null}
                  <Button
                    className="pacta-wb-btn-compact pacta-wb-btn-accent-soft"
                    disabled={!canAddVehicle}
                    title={
                      isAtMaxVehicles
                        ? `最多支持 ${DOCUMENT_DETAIL_LINE_COUNT} 辆车`
                        : !hasFreeLineSlot
                          ? `最多可维护 ${DOCUMENT_DETAIL_LINE_COUNT} 条货物/车辆行`
                          : '添加车辆，切换一单多车'
                    }
                    onClick={addVehicle}
                  >
                    {isAtMaxVehicles
                      ? `已达 ${DOCUMENT_DETAIL_LINE_COUNT} 车上限`
                      : `+ 添加车辆 (${vehicleGroups.length}/${DOCUMENT_DETAIL_LINE_COUNT})`}
                  </Button>
                </div>
              }
              className="pacta-wb-panel"
              title={cargoPanelTitle}
            >
              <div className="pacta-wb-panel__body">
                {/* Global Product + Coupled Ton <-> Box Converter + Batch */}
                <div className="pacta-wb-cargo-top-row">
                  <div className="pacta-wb-field-col">
                    <div className="pacta-wb-field-head">
                      <span className="pacta-wb-field-label">产品名称</span>
                      <span className="pacta-wb-field-code">{specCaption}</span>
                    </div>
                    <ChoiceSelectControl
                      ariaLabel="产品"
                      invalid={Boolean(hasMissingField('产品'))}
                      label="产品"
                      options={selectableProductOptions}
                      selectedValues={primaryProductId ? [primaryProductId] : []}
                      showEmptyOption={false}
                      sortOptions={false}
                      triggerClassName={
                        hasMissingField('产品')
                          ? 'choice-select-trigger pacta-wb-contract-trigger pacta-wb-contract-trigger--missing'
                          : 'choice-select-trigger pacta-wb-contract-trigger'
                      }
                      onSelectedValuesChange={(values) => updateDraftField('productId', values[0] ?? '')}
                    />
                  </div>

                  {isSingleCargoDirect ? (
                    <div className="pacta-wb-field-col">
                      <div className="pacta-wb-field-head">
                        <span className="pacta-wb-field-label">发运数量（吨 ⇄ 箱实时互算）</span>
                        {primaryIsWholeBox === false && primaryExactBoxes !== null ? (
                          <span className="pacta-wb-status-warn">
                            <AlertCircle aria-hidden="true" size={13} />
                            <span>
                              非整{primaryPackageUnit} · 折合 {formatDecimal(primaryExactBoxes, { scale: 1 })} {primaryPackageUnit}
                            </span>
                          </span>
                        ) : quickTruckPresets.length > 0 ? (
                          <div className="pacta-wb-chip-row" role="group" aria-label="常用整车数量">
                            {quickTruckPresets.map((preset) => (
                              <Button
                                key={preset.boxes}
                                aria-pressed={parsedPrimaryBoxes === preset.boxes}
                                className="pacta-wb-chip"
                                onClick={() => handlePrimaryBoxChange(String(preset.boxes))}
                              >
                                {formatTonQty(preset.tons)}
                              </Button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                      <div className="pacta-wb-coupled-scale">
                        <NumericControl
                          allowNegative={false}
                          ariaLabel="发运吨数"
                          className="pacta-wb-metric-control"
                          placeholder="0"
                          suffix="吨"
                          value={primaryTonDisplay}
                          onChange={handlePrimaryTonnageChange}
                        />
                        <div className="pacta-wb-coupled-icon" aria-hidden="true">
                          <ArrowLeftRight size={14} />
                        </div>
                        <NumericControl
                          allowNegative={false}
                          ariaLabel="发运箱数"
                          className="pacta-wb-metric-control"
                          integer
                          placeholder="0"
                          suffix={primaryPackageUnit}
                          value={primaryBoxDisplay}
                          onChange={handlePrimaryBoxChange}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="pacta-wb-field-col">
                      <div className="pacta-wb-field-head">
                        <span className="pacta-wb-field-label">
                          {recognitionMode === 'multi' ? '多车合计发运量' : '一车多货合计发运量'}
                        </span>
                        <span className="pacta-wb-field-code">{vehicleGroups.length} 车</span>
                      </div>
                      <div className="pacta-wb-multi-total-strip">
                        <strong>{totalActiveTons != null ? formatTonQty(totalActiveTons) : MISSING_VALUE}</strong>
                        <span>{totalActiveBoxes > 0 ? formatBoxQty(totalActiveBoxes, primaryPackageUnit) : MISSING_VALUE}</span>
                      </div>
                    </div>
                  )}

                  <TextField
                    label="生产批次"
                    placeholder="如 20261201"
                    value={primaryItem.batch}
                    onChange={(value) => updateLineItem(0, 'batch', value)}
                  />
                </div>

                {/* Quiet inline cargo tools (一车多货 & 提送分项微调) */}
                {recognitionMode === 'single' ? (
                  <div className="pacta-wb-cargo-tools">
                    <TextAction
                      icon={<Plus aria-hidden="true" size={13} />}
                      onClick={() => addCargoToVehicle(vehicleGroups[0]?.key || 'vehicle-1')}
                    >
                      一车多货
                    </TextAction>
                    {isSingleCargoDirect ? (
                      <TextAction muted onClick={() => setShowSplitQuantities((prev) => !prev)}>
                        {showSplitQuantities ? '收起提送分项' : '提送分项微调'}
                      </TextAction>
                    ) : null}
                  </div>
                ) : null}

                {isSingleCargoDirect && showSplitQuantities ? (
                  <div className="pacta-wb-split-qty-grid">
                    <TextField
                      label="提货件数"
                      value={primaryItem.pickupQuantity}
                      onChange={(value) => updateLineItem(0, 'pickupQuantity', value)}
                    />
                    <TextField
                      label="送货件数"
                      value={primaryItem.deliveryQuantity}
                      onChange={(value) => updateLineItem(0, 'deliveryQuantity', value)}
                    />
                    <TextField
                      label="提货吨数"
                      value={primaryItem.pickupTonnage}
                      onChange={(value) => updateLineItem(0, 'pickupTonnage', value)}
                    />
                    <TextField
                      label="送货吨数"
                      value={primaryItem.deliveryTonnage}
                      onChange={(value) => updateLineItem(0, 'deliveryTonnage', value)}
                    />
                  </div>
                ) : null}

                {/* Single-vehicle multi-cargo rows */}
                {recognitionMode === 'single' && !isSingleCargoDirect && vehicleGroups[0] ? (
                  <div className="pacta-wb-cargo-rows" role="group" aria-label="第1车货物">
                    {vehicleGroups[0].lineIndexes.map((lineIndex, cargoIndex) => {
                      const item = draft.lineItems[lineIndex] ?? createEmptyLineItem()
                      return (
                        <div className="pacta-wb-cargo-row" key={lineIndex}>
                          <span className="pacta-wb-cargo-row__idx">货物 {cargoIndex + 1}</span>
                          <ChoiceSelectControl
                            ariaLabel={`第1车货物${cargoIndex + 1}产品`}
                            label="产品"
                            options={selectableProductOptions}
                            selectedValues={item.productId ? [item.productId] : []}
                            showEmptyOption={false}
                            sortOptions={false}
                            onSelectedValuesChange={(values) => updateLineItem(lineIndex, 'productId', values[0] ?? '')}
                          />
                          <TextField
                            label={`第1车货物${cargoIndex + 1}提货件数`}
                            labelVisibility="hidden"
                            placeholder="提货件数"
                            value={item.pickupQuantity}
                            onChange={(value) => updateLineItem(lineIndex, 'pickupQuantity', value)}
                          />
                          <TextField
                            label={`第1车货物${cargoIndex + 1}送货件数`}
                            labelVisibility="hidden"
                            placeholder="送货件数"
                            value={item.deliveryQuantity}
                            onChange={(value) => updateLineItem(lineIndex, 'deliveryQuantity', value)}
                          />
                          <TextField
                            label={`第1车货物${cargoIndex + 1}提货吨数`}
                            labelVisibility="hidden"
                            placeholder="提货吨数"
                            value={item.pickupTonnage}
                            onChange={(value) => updateLineItem(lineIndex, 'pickupTonnage', value)}
                          />
                          <TextField
                            label={`第1车货物${cargoIndex + 1}送货吨数`}
                            labelVisibility="hidden"
                            placeholder="送货吨数"
                            value={item.deliveryTonnage}
                            onChange={(value) => updateLineItem(lineIndex, 'deliveryTonnage', value)}
                          />
                          <TextField
                            label={`第1车货物${cargoIndex + 1}批次`}
                            labelVisibility="hidden"
                            placeholder="批次"
                            value={item.batch}
                            onChange={(value) => updateLineItem(lineIndex, 'batch', value)}
                          />
                          <IconButton
                            danger
                            disabled={vehicleGroups[0]!.lineIndexes.length <= 1}
                            icon={<X aria-hidden="true" size={14} />}
                            label="删除货物"
                            onClick={() => removeCargoFromVehicle(vehicleGroups[0]!.key, lineIndex)}
                          />
                        </div>
                      )
                    })}
                  </div>
                ) : null}

                {/* Carrier Vehicle Rows (Single & Multi up to 5, flat subtle surface, zero nested boxes) */}
                <div className="pacta-wb-vehicle-list">
                  {recognitionMode === 'single' ? (
                    <div className="pacta-wb-vehicle-item">
                      <div className="pacta-wb-vehicle-item__head">
                        <div className="pacta-wb-vehicle-item__summary">
                          <strong>第1车</strong>
                          <span>{primaryItem.vehicleNumber || '待填车号'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{primaryItem.driverName || '待填司机'}</span>
                          {primaryVehicleQtyParts.length > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{primaryVehicleQtyParts.join(' / ')}</span>
                            </>
                          ) : null}
                        </div>
                        {hasAnyPrimaryVehicleInfo ? (
                          <div className="pacta-wb-vehicle-item__head-actions">
                            <TextAction muted onClick={clearPrimaryVehicle}>
                              清空车辆
                            </TextAction>
                          </div>
                        ) : null}
                      </div>

                      <div className="pacta-wb-vehicle-grid">
                        <TextField
                          highlight={hasMissingField('车牌号')}
                          label="车牌号"
                          placeholder="如 豫J27921"
                          value={primaryItem.vehicleNumber}
                          onChange={(value) => updateVehicleFields(0, 'vehicleNumber', value)}
                        />
                        <TextField
                          label="车型"
                          placeholder="如 17.5米厢式车"
                          value={primaryItem.vehicleType}
                          onChange={(value) => updateVehicleFields(0, 'vehicleType', value)}
                        />
                        <TextField
                          highlight={hasMissingField('司机')}
                          label="司机姓名"
                          placeholder="司机姓名"
                          value={primaryItem.driverName}
                          onChange={(value) => updateVehicleFields(0, 'driverName', value)}
                        />
                        <TextField
                          label="司机电话"
                          placeholder="联系电话"
                          type="tel"
                          value={primaryItem.driverPhone}
                          onChange={(value) => updateVehicleFields(0, 'driverPhone', value)}
                        />
                        <TextField
                          label="司机身份证"
                          placeholder="18 位身份证号"
                          value={primaryItem.driverIdCard}
                          onChange={(value) => updateVehicleFields(0, 'driverIdCard', value)}
                        />
                        <TextField
                          label="提货备注"
                          placeholder="如 随货 COA"
                          value={primaryItem.pickupNotes}
                          onChange={(value) => updateVehicleFields(0, 'pickupNotes', value)}
                        />
                      </div>
                    </div>
                  ) : (
                    vehicleGroups.map((group, vehicleOffset) => {
                      const primaryIndex = group.lineIndexes[0] ?? 0
                      const primary = draft.lineItems[primaryIndex] ?? createEmptyLineItem()
                      const isExpanded = expandedLineItems.has(primaryIndex)
                      const vehicleIndex = vehicleOffset + 1
                      const vehicleBoxes = group.lineIndexes.reduce(
                        (total, lineIndex) =>
                          total +
                          (parseNumericToken(
                            draft.lineItems[lineIndex]?.deliveryQuantity ||
                              draft.lineItems[lineIndex]?.pickupQuantity ||
                              '',
                          ) ?? 0),
                        0,
                      )
                      const vehicleTons = group.lineIndexes.reduce((total, lineIndex) => {
                        const line = draft.lineItems[lineIndex]
                        if (!line) return total
                        const parsed = parseNumericToken(stripTonUnit(line.pickupTonnage || line.deliveryTonnage || ''))
                        return total + (parsed ?? 0)
                      }, 0)
                      const vehicleQtyParts = [
                        vehicleTons > 0 ? formatTonQty(Math.round((vehicleTons + Number.EPSILON) * 1000) / 1000) : '',
                        vehicleBoxes > 0 ? formatBoxQty(vehicleBoxes, primaryPackageUnit) : '',
                      ].filter(Boolean)

                      return (
                        <div className="pacta-wb-vehicle-item" key={group.key}>
                          <div className="pacta-wb-vehicle-item__head">
                            <div className="pacta-wb-vehicle-item__summary">
                              <strong>第{vehicleIndex}车</strong>
                              <span>{primary.vehicleNumber || '待填车号'}</span>
                              <span aria-hidden="true">·</span>
                              <span>{primary.driverName || '待填司机'}</span>
                              {vehicleQtyParts.length > 0 ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{vehicleQtyParts.join(' / ')}</span>
                                </>
                              ) : null}
                            </div>
                            <div className="pacta-wb-vehicle-item__head-actions">
                              <TextAction
                                aria-expanded={isExpanded}
                                aria-label={isExpanded ? `收起第${vehicleIndex}车明细` : `展开第${vehicleIndex}车明细`}
                                icon={<ChevronDown aria-hidden="true" size={14} />}
                                muted
                                onClick={() =>
                                  setExpandedLineItems((curr) => {
                                    const next = new Set(curr)
                                    if (next.has(primaryIndex)) next.delete(primaryIndex)
                                    else next.add(primaryIndex)
                                    return next
                                  })
                                }
                              >
                                {isExpanded ? '收起' : '展开'}
                              </TextAction>
                              {vehicleGroups.length > 1 ? (
                                <TextAction
                                  danger
                                  aria-label={`删除第${vehicleIndex}车`}
                                  onClick={() => removeVehicle(group.key)}
                                >
                                  删除车辆
                                </TextAction>
                              ) : null}
                            </div>
                          </div>

                          {isExpanded ? (
                            <>
                              <div className="pacta-wb-vehicle-grid">
                                <TextField
                                  label={`第${vehicleIndex}车车号`}
                                  placeholder="如 豫J27921"
                                  value={primary.vehicleNumber}
                                  onChange={(value) => updateVehicleFields(primaryIndex, 'vehicleNumber', value)}
                                />
                                <TextField
                                  label={`第${vehicleIndex}车车型`}
                                  placeholder="如 17.5米挂车"
                                  value={primary.vehicleType}
                                  onChange={(value) => updateVehicleFields(primaryIndex, 'vehicleType', value)}
                                />
                                <TextField
                                  label={`第${vehicleIndex}车司机`}
                                  placeholder="司机姓名"
                                  value={primary.driverName}
                                  onChange={(value) => updateVehicleFields(primaryIndex, 'driverName', value)}
                                />
                                <TextField
                                  label={`第${vehicleIndex}车电话`}
                                  placeholder="司机联系电话"
                                  type="tel"
                                  value={primary.driverPhone}
                                  onChange={(value) => updateVehicleFields(primaryIndex, 'driverPhone', value)}
                                />
                                <TextField
                                  label={`第${vehicleIndex}车身份证`}
                                  placeholder="18 位身份证号"
                                  value={primary.driverIdCard}
                                  onChange={(value) => updateVehicleFields(primaryIndex, 'driverIdCard', value)}
                                />
                                <TextField
                                  label={`第${vehicleIndex}车备注`}
                                  placeholder="如 随货 COA"
                                  value={primary.pickupNotes}
                                  onChange={(value) => updateVehicleFields(primaryIndex, 'pickupNotes', value)}
                                />
                              </div>

                              <div className="pacta-wb-vehicle-cargos" role="group" aria-label={`第${vehicleIndex}车货物`}>
                                <div className="pacta-wb-vehicle-dest-row">
                                  <div className="pacta-wb-field-col">
                                    <div className="pacta-wb-field-head">
                                      <span className="pacta-wb-field-label">本车送达仓</span>
                                    </div>
                                    <PactaWarehouseCombobox
                                      label={`第${vehicleIndex}车送达仓`}
                                      options={receivingWarehouseOptions}
                                      placeholder="输入或选择送达仓"
                                      selectedId={primary.receiverWarehouseId}
                                      value={primary.receiverWarehouseName || primary.destinationName || ''}
                                      onChange={(value) =>
                                        updateVehicleFields(primaryIndex, 'receiverWarehouseName', value)
                                      }
                                      onSelectOption={(opt) => selectVehicleWarehouse(primaryIndex, opt.id)}
                                    />
                                  </div>
                                </div>

                                {group.lineIndexes.map((lineIndex, cargoIndex) => {
                                  const item = draft.lineItems[lineIndex] ?? createEmptyLineItem()
                                  const lineProduct =
                                    bootstrap.catalog.products.find(
                                      (p) => p.id === (item.productId || primaryProductId),
                                    ) ?? null
                                  const lineUnit = lineProduct?.packageUnit || primaryPackageUnit
                                  const lineTonDisplay = stripTonUnit(item.pickupTonnage)
                                  const isSplitVisible =
                                    expandedSplitCargoLines.has(lineIndex) ||
                                    Boolean(item.isDeliveryQuantityManual || item.isDeliveryTonnageManual)
                                  return (
                                    <div className="pacta-wb-vehicle-cargo-block" key={lineIndex}>
                                      <div
                                        className={
                                          group.lineIndexes.length > 1
                                            ? 'pacta-wb-vehicle-cargo-grid pacta-wb-vehicle-cargo-grid--removable'
                                            : 'pacta-wb-vehicle-cargo-grid'
                                        }
                                      >
                                        <div className="pacta-wb-field-col">
                                          <span className="pacta-wb-field-label">
                                            {group.lineIndexes.length > 1 ? `货物 ${cargoIndex + 1} · 产品` : '承运产品'}
                                          </span>
                                          <ChoiceSelectControl
                                            ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}产品`}
                                            label="产品"
                                            options={selectableProductOptions}
                                            selectedValues={item.productId ? [item.productId] : []}
                                            showEmptyOption={false}
                                            sortOptions={false}
                                            onSelectedValuesChange={(values) =>
                                              updateLineItem(lineIndex, 'productId', values[0] ?? '')
                                            }
                                          />
                                        </div>
                                        <div className="pacta-wb-field-col">
                                          <span className="pacta-wb-field-label">本车吨数</span>
                                          <NumericControl
                                            allowNegative={false}
                                            ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}提货吨数`}
                                            className="pacta-wb-metric-control pacta-wb-metric-control--sm"
                                            placeholder="0"
                                            suffix="吨"
                                            value={lineTonDisplay}
                                            onChange={(value) => handleLineTonnageChange(lineIndex, value)}
                                          />
                                        </div>
                                        <div className="pacta-wb-field-col">
                                          <span className="pacta-wb-field-label">本车箱数</span>
                                          <NumericControl
                                            allowNegative={false}
                                            ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}提货件数`}
                                            className="pacta-wb-metric-control pacta-wb-metric-control--sm"
                                            integer
                                            placeholder="0"
                                            suffix={lineUnit}
                                            value={item.pickupQuantity}
                                            onChange={(value) => handleLineBoxChange(lineIndex, value)}
                                          />
                                        </div>
                                        <TextField
                                          label={`第${vehicleIndex}车货物${cargoIndex + 1}批次`}
                                          placeholder="如 20261201"
                                          value={item.batch}
                                          onChange={(value) => updateLineItem(lineIndex, 'batch', value)}
                                        />
                                        {group.lineIndexes.length > 1 ? (
                                          <div className="pacta-wb-vehicle-cargo-remove">
                                            <IconButton
                                              danger
                                              icon={<X aria-hidden="true" size={14} />}
                                              label={`删除第${vehicleIndex}车货物${cargoIndex + 1}`}
                                              onClick={() => removeCargoFromVehicle(group.key, lineIndex)}
                                            />
                                          </div>
                                        ) : null}
                                      </div>

                                      {isSplitVisible ? (
                                        <div className="pacta-wb-vehicle-split-grid">
                                          <TextField
                                            label={`第${vehicleIndex}车货物${cargoIndex + 1}送货件数`}
                                            placeholder="送货件数"
                                            value={item.deliveryQuantity}
                                            onChange={(value) => updateLineItem(lineIndex, 'deliveryQuantity', value)}
                                          />
                                          <TextField
                                            label={`第${vehicleIndex}车货物${cargoIndex + 1}送货吨数`}
                                            placeholder="送货吨数"
                                            value={item.deliveryTonnage}
                                            onChange={(value) => updateLineItem(lineIndex, 'deliveryTonnage', value)}
                                          />
                                        </div>
                                      ) : null}
                                    </div>
                                  )
                                })}
                                <div className="pacta-wb-vehicle-cargo-actions">
                                  {hasFreeLineSlot ? (
                                    <TextAction
                                      icon={<Plus aria-hidden="true" size={13} />}
                                      onClick={() => addCargoToVehicle(group.key)}
                                    >
                                      同车加货
                                    </TextAction>
                                  ) : null}
                                  <TextAction
                                    muted
                                    onClick={() =>
                                      setExpandedSplitCargoLines((curr) => {
                                        const next = new Set(curr)
                                        const anyExpanded = group.lineIndexes.some((idx) => next.has(idx))
                                        group.lineIndexes.forEach((idx) => {
                                          if (anyExpanded) next.delete(idx)
                                          else next.add(idx)
                                        })
                                        return next
                                      })
                                    }
                                  >
                                    {group.lineIndexes.some((idx) => expandedSplitCargoLines.has(idx))
                                      ? '收起提送分项'
                                      : '提送分项微调'}
                                  </TextAction>
                                </div>
                              </div>
                            </>
                          ) : null}
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            </Panel>
          </div>

          {/* FormDesk-Style Full-Width Live A4 Document Preview Directly Below Form */}
          <section
            ref={previewSectionRef}
            aria-label="单据预览"
            className="pacta-wb-preview-section"
            id="pacta-wb-preview-section"
          >
            <div className="pacta-wb-preview-section__head">
              <h2>单据预览</h2>
              <div className="pacta-wb-preview-section__actions">
                <SegmentedControl
                  ariaLabel="单据预览过滤"
                  mode="group"
                  options={previewDocTabOptions}
                  value={
                    fulfillmentMode === 'stockpile'
                      ? 'pickup'
                      : fulfillmentMode === 'outbound'
                        ? 'delivery'
                        : activePreviewSide
                  }
                  onChange={setActivePreviewSide}
                />
                <Button
                  icon={<Maximize2 aria-hidden="true" size={14} />}
                  onClick={() => setIsPdfPreviewOpen(true)}
                >
                  弹窗放大
                </Button>
              </div>
            </div>

            <div className="pacta-wb-preview-stage">{renderDocumentPreview(false)}</div>
          </section>
        </div>

        {/* Fullscreen Wide A4 Landscape Preview Modal */}
        <Modal
          className="pacta-wb-pdf-modal"
          mobilePresentation="sheet"
          open={isPdfPreviewOpen}
          title="单据 A4 纸面预览"
          onClose={() => setIsPdfPreviewOpen(false)}
        >
          <Stack>
            <div className="pacta-wb-pdf-modal__bar">
              <SegmentedControl
                ariaLabel="弹窗切换预览单据"
                mode="group"
                options={previewDocTabOptions}
                value={
                  fulfillmentMode === 'stockpile'
                    ? 'pickup'
                    : fulfillmentMode === 'outbound'
                      ? 'delivery'
                      : activePreviewSide
                }
                onChange={setActivePreviewSide}
              />
              <span className="pacta-wb-pdf-modal__tip">
                点击纸面字段可直接微调，支持拖动公章与签名图层
              </span>
            </div>
            <div className="pacta-wb-pdf-modal__stage">{renderDocumentPreview(true)}</div>
          </Stack>
          <ModalActions>
            <Button variant="secondary" onClick={() => setIsPdfPreviewOpen(false)}>
              返回表单
            </Button>
            <Button
              disabled={!canExport || exporting}
              variant="primary"
              onClick={() => {
                setIsPdfPreviewOpen(false)
                void handleExport()
              }}
            >
              {exporting ? '导出中…' : '确认并导出 PDF'}
            </Button>
          </ModalActions>
        </Modal>

        {/* Signing Settings Modal */}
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
                    ariaLabel="目标单据"
                    label="目标单据"
                    options={[
                      { value: 'pickup', label: '提货单' },
                      { value: 'delivery', label: '送货单' },
                    ]}
                    showEmptyOption={false}
                    sortOptions={false}
                    value={signingTargetSide}
                    onChange={(value) => setSigningTargetSide(value as ExportDocumentSide)}
                  />
                  <div className="signing-add-group">
                    <SelectField
                      ariaLabel="签名素材"
                      emptyLabel={signaturePresets.length ? '请选择' : '暂无签名'}
                      label="签名素材"
                      options={signaturePresets.map((p) => ({
                        value: p.id,
                        label: p.isDefault ? `${p.name}（默认）` : p.name,
                      }))}
                      showEmptyOption={false}
                      sortOptions={false}
                      value={selectedSignaturePresetId}
                      onChange={setSelectedSignaturePresetId}
                    />
                    <Button onClick={() => addSignatureLayer('signature')}>加入签名</Button>
                  </div>
                  <div className="signing-add-group">
                    <SelectField
                      ariaLabel="图章素材"
                      emptyLabel={stampPresets.length ? '请选择' : '未绑定发货章'}
                      label="发货章素材"
                      options={stampPresets.map((p) => ({
                        value: p.id,
                        label: p.isDefault ? `${p.name}（默认）` : p.name,
                      }))}
                      showEmptyOption={false}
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
                              <Button
                                className="signing-layer-select"
                                onClick={() => setSelectedSignatureLayer({ side, id: layer.id })}
                              >
                                <span>
                                  {layer.name}，{side === 'pickup' ? '提货单' : '送货单'}
                                </span>
                                <small>{layer.kind === 'stamp' ? '发货章' : '签名'}</small>
                              </Button>
                              <IconButton
                                danger
                                icon={<Trash2 aria-hidden="true" size={14} />}
                                label={`删除签章图层 ${layer.name}`}
                                onClick={() => {
                                  setSignatureLayers((prev) => ({
                                    ...prev,
                                    [side]: prev[side].filter((l) => l.id !== layer.id),
                                  }))
                                  setSelectedSignatureLayer((curr) => (curr?.id === layer.id ? null : curr))
                                }}
                              />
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
      </PreviewReturnScope>

      {/* Bottom Sticky Delivery Dock: Clean & restrained, strictly ONE primary button */}
      <footer className="pacta-wb-dock" role="group" aria-label="制单工具">
        <div className="pacta-wb-dock__left">
          <span ref={summaryTriggerRef} className="pacta-wb-dock__check-anchor">
            <TextAction
              aria-expanded={isSummaryOpen}
              aria-haspopup="dialog"
              aria-label="制单检查"
              className={
                missingFields.length > 0
                  ? 'pacta-wb-dock__check-trigger pacta-wb-dock__check-trigger--warn'
                  : 'pacta-wb-dock__check-trigger pacta-wb-dock__check-trigger--ok'
              }
              icon={
                missingFields.length > 0 ? (
                  <AlertCircle aria-hidden="true" size={14} />
                ) : (
                  <CheckCircle2 aria-hidden="true" size={14} />
                )
              }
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
                  待补{' '}
                  <span aria-label={`缺少 ${missingFields.length} 项必填信息`} role="status">
                    {missingFields.length}
                  </span>{' '}
                  项
                </>
              ) : (
                '检查通过'
              )}
            </TextAction>
          </span>

          {missingRequiredContracts.length > 0 ? (
            <span className="pacta-wb-dock__summary pacta-wb-dock__summary--warn" role="status">
              请先选择<strong>{missingRequiredContracts.join(' / ')}</strong>（无合同不可出单）
            </span>
          ) : (
            <span className="pacta-wb-dock__summary">
              将生成：<strong>{expectedDocNames.join('、')}</strong>（{stampSummary}）
              {dockCargoHint ? ` · ${dockCargoHint}` : ''}
            </span>
          )}
        </div>

        <div className="pacta-wb-dock__actions">
          <Button
            disabled={!canExport || exporting}
            icon={<Download aria-hidden="true" size={14} />}
            variant="primary"
            onClick={() => void handleExport()}
          >
            {exporting ? '导出中…' : '制单并导出'}
          </Button>
        </div>
      </footer>
    </Page>
  )
}
