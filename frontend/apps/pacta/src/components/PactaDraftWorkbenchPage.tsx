import { resolvePrintableContractRef } from '@trada/formdesk-domain/contractRef'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  Download,
  Eye,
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
import { Button, CopyButton, IconButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { formatDecimal, MISSING_VALUE } from '@trada/ui/format'
import {
  Field as TextField,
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
import './pactaDraftWorkbench.css'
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
import { formatBoxQty, formatTonQty } from '../utils/format'
import type {
  CrossContractSplitPreview,
  PactaBootstrapResponse,
  PactaBusinessType,
  PactaContractProductProgress,
  PactaContractSummary,
  PactaDispatchBatch,
} from '../types'

type QuickCreateEntityTarget = 'pickupServiceCompany' | 'deliveryServiceCompany' | 'upstreamCompany' | 'customer'
type FulfillmentMode = 'direct' | 'stockpile' | 'outbound' | 'transfer'
type PreviewLayout = 'modal' | 'split'
type PreviewDocTab = 'pickup' | 'delivery' | 'both'

const QUICK_CREATE_ENTITY_INITIAL_FIELDS: Record<QuickCreateEntityTarget, Record<string, unknown>> = {
  pickupServiceCompany: { 角色: ['我方'] },
  deliveryServiceCompany: { 角色: ['我方'] },
  upstreamCompany: { 角色: ['供应商'], 供应商细分: ['货品'] },
  customer: { 角色: ['客户'] },
}

const SESSION_PREFIX = 'pacta:draft-session:'
const PREVIEW_LAYOUT_STORAGE_KEY = 'pacta:draft-workbench:preview-layout'

const FULFILLMENT_MODE_OPTIONS: ReadonlyArray<{ value: FulfillmentMode; label: string }> = [
  { value: 'direct', label: '采销同车直发' },
  { value: 'stockpile', label: '提货入备库仓' },
  { value: 'outbound', label: '备库出仓送货' },
  { value: 'transfer', label: '移库调拨' },
]

const PREVIEW_LAYOUT_OPTIONS: ReadonlyArray<{ value: PreviewLayout; label: string }> = [
  { value: 'modal', label: '单屏宽表' },
  { value: 'split', label: '并排 PDF 预览' },
]

const RECOGNITION_MODE_OPTIONS: ReadonlyArray<{ value: RecognitionMode; label: string }> = [
  { value: 'single', label: '单车模式' },
  { value: 'multi', label: '多车模式' },
]

const PREVIEW_DOC_TAB_OPTIONS: ReadonlyArray<{ value: PreviewDocTab; label: string }> = [
  { value: 'pickup', label: '提货委托书' },
  { value: 'delivery', label: '客户送货单' },
  { value: 'both', label: '全部' },
]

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
  fulfillmentMode?: FulfillmentMode
}

function readStoredPreviewLayout(): PreviewLayout {
  try {
    const stored = window.localStorage.getItem(PREVIEW_LAYOUT_STORAGE_KEY)
    return stored === 'split' ? 'split' : 'modal'
  } catch {
    return 'modal'
  }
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

function RecognitionRawInputBox({
  label,
  ariaLabel,
  copyAriaLabel,
  className,
  placeholder,
  template,
  value,
  onChange,
  onCopied,
  onCopyError,
}: {
  label: string
  ariaLabel: string
  copyAriaLabel: string
  className: string
  placeholder: string
  template: string
  value: string
  onChange: (value: string) => void
  onCopied: () => void
  onCopyError: () => void
}) {
  return (
    <div className="recognition-cargo-input">
      <div className="recognition-cargo-input__header">
        <span>{label}</span>
        <CopyButton
          aria-label={copyAriaLabel}
          className="recognition-cargo-input__copy"
          copiedLabel="已复制"
          getValue={() => rawInputTextForCopy(value, template)}
          label="复制模板"
          onCopied={onCopied}
          onCopyError={onCopyError}
        />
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

function ContractQuotaMeter({
  contract,
  progress,
  primaryProductId,
  currentBoxes,
  currentTons,
  splitPreview,
  direction,
}: {
  contract: PactaContractSummary | null
  progress: PactaContractProductProgress | null
  primaryProductId: string
  currentBoxes: number
  currentTons: number | null
  splitPreview: CrossContractSplitPreview | null
  direction: 'purchase' | 'sale'
}) {
  const verb = direction === 'purchase' ? '已提' : '已发'

  if (!contract) {
    return (
      <div className="pacta-wb-quota" role="status">
        <div className="pacta-wb-quota__labels pacta-wb-quota__labels--muted">
          <span>未选定{direction === 'purchase' ? '采购' : '销售'}合同</span>
          <span className="pacta-wb-quota__remain">{MISSING_VALUE}</span>
        </div>
      </div>
    )
  }

  if (!primaryProductId) {
    return (
      <div className="pacta-wb-quota" role="status">
        <div className="pacta-wb-quota__labels pacta-wb-quota__labels--muted">
          <span>选定产品后实时核算合同余量</span>
          <span className="pacta-wb-quota__remain">{MISSING_VALUE}</span>
        </div>
      </div>
    )
  }

  if (!progress) {
    return (
      <div className="pacta-wb-quota" role="status">
        <div className="pacta-wb-quota__labels pacta-wb-quota__labels--muted">
          <span>该合同未绑定当前所选产品</span>
          <span className="pacta-wb-quota__remain">{MISSING_VALUE}</span>
        </div>
      </div>
    )
  }

  if (progress.isFrameworkUnlimited) {
    return (
      <div className="pacta-wb-quota" role="status">
        <div className="pacta-wb-quota__labels pacta-wb-quota__labels--muted">
          <span>框架不限量合同（按实履约）</span>
          <span className="pacta-wb-quota__remain">{MISSING_VALUE}</span>
        </div>
      </div>
    )
  }

  const useTons =
    progress.agreedQtyTon != null &&
    progress.agreedQtyTon > 0 &&
    progress.remainingAvailableTon != null

  const useBoxes =
    !useTons &&
    progress.agreedQuantity != null &&
    progress.agreedQuantity > 0 &&
    progress.remainingAvailableQty != null

  if (!useTons && !useBoxes) {
    return (
      <div className="pacta-wb-quota" role="status">
        <div className="pacta-wb-quota__labels pacta-wb-quota__labels--muted">
          <span>合同总额度未定</span>
          <span className="pacta-wb-quota__remain">{MISSING_VALUE}</span>
        </div>
      </div>
    )
  }

  let usedPct = 0
  let currPct = 0
  let isOver = false
  let leftText = ''
  let rightText = ''

  if (useTons) {
    const total = progress.agreedQtyTon!
    const remainBefore = progress.remainingAvailableTon!
    const used = Math.max(0, total - remainBefore)
    const curr =
      currentTons != null && currentTons > 0
        ? currentTons
        : currentBoxes > 0 && progress.unitWeightKg
          ? (currentBoxes * progress.unitWeightKg) / 1000
          : 0
    const remainAfter = remainBefore - curr
    usedPct = Math.min(100, Math.max(0, (used / total) * 100))
    currPct = Math.min(Math.max(0, 100 - usedPct), Math.max(0, (curr / total) * 100))
    isOver = remainAfter < -0.0005
    leftText = `${verb} ${formatTonQty(used, { withUnit: false })} + 本单 ${formatTonQty(curr, { withUnit: false })} / ${formatTonQty(total)}`
    rightText = isOver
      ? `超出 ${formatTonQty(Math.abs(remainAfter))}`
      : `扣后余 ${formatTonQty(remainAfter)}`
  } else {
    const total = progress.agreedQuantity!
    const remainBefore = progress.remainingAvailableQty!
    const unit = progress.agreedUnit || progress.packageUnit || '箱'
    const used = Math.max(0, total - remainBefore)
    const curr = Math.max(0, currentBoxes)
    const remainAfter = remainBefore - curr
    usedPct = Math.min(100, Math.max(0, (used / total) * 100))
    currPct = Math.min(Math.max(0, 100 - usedPct), Math.max(0, (curr / total) * 100))
    isOver = remainAfter < 0
    leftText = `${verb} ${formatBoxQty(used, '')} + 本单 ${formatBoxQty(curr, '')} / ${formatBoxQty(total, unit)}`
    rightText = isOver
      ? `超出 ${formatBoxQty(Math.abs(remainAfter), unit)}`
      : `扣后余 ${formatBoxQty(remainAfter, unit)}`
  }

  return (
    <>
      <div className="pacta-wb-quota" role="status">
        <div className="pacta-wb-quota__fills" aria-hidden="true">
          <div className="pacta-wb-quota__used" style={{ width: `${usedPct}%` }} />
          <div
            className={isOver ? 'pacta-wb-quota__current pacta-wb-quota__current--over' : 'pacta-wb-quota__current'}
            style={{ width: `${currPct}%` }}
          />
        </div>
        <div className="pacta-wb-quota__labels">
          <span>{leftText}</span>
          <span className={isOver ? 'pacta-wb-quota__remain pacta-wb-quota__remain--over' : 'pacta-wb-quota__remain'}>
            {rightText}
          </span>
        </div>
      </div>
      {splitPreview?.overflowPendingBoxQty ? (
        <span className="pacta-wb-split-hint pacta-wb-split-hint--over">
          超出可用余量 {formatBoxQty(splitPreview.overflowPendingBoxQty, progress.agreedUnit || '箱')}，请补充续签合同或调减数量
        </span>
      ) : splitPreview?.needsSplit ? (
        <span className="pacta-wb-split-hint">
          超出单份余量，保存时将自动顺延拆分至 {splitPreview.allocations.length} 份同组有效合同
        </span>
      ) : null}
    </>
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
  const [fulfillmentMode, setFulfillmentMode] = useState<FulfillmentMode>('direct')
  const [previewLayout, setPreviewLayoutState] = useState<PreviewLayout>(() => readStoredPreviewLayout())
  const [activePreviewSide, setActivePreviewSide] = useState<PreviewDocTab>('pickup')
  const [isPdfPreviewOpen, setIsPdfPreviewOpen] = useState(false)

  const [editingBatch, setEditingBatch] = useState<PactaDispatchBatch | null>(null)
  const [mergeBatchIds, setMergeBatchIds] = useState<string[]>([])
  const [rawInputs, setRawInputs] = useState<string[]>(() => createEmptyRawInputs())
  const [vehicleRawInputs, setVehicleRawInputs] = useState<string[]>(() => createEmptyRawInputs())
  const [recognitionMode, setRecognitionMode] = useState<RecognitionMode>('single')
  const [isMultiLineMode, setIsMultiLineMode] = useState(false)
  const [lastRecognitionSummary, setLastRecognitionSummary] = useState<string | null>(null)
  const [expandedLineItems, setExpandedLineItems] = useState<Set<number>>(() => new Set([0]))
  const [unrecognizedItems, setUnrecognizedItems] = useState<string[]>([])
  const [signatureLayers, setSignatureLayers] = useState<SignatureLayerState>(() => createEmptySignatureLayers())
  const [selectedSignatureLayer, setSelectedSignatureLayer] = useState<SignatureLayerSelection | null>(null)
  const [activePreviewField, setActivePreviewField] = useState<string | null>(null)
  const [arrivalOffsetInput, setArrivalOffsetInput] = useState(String(DEFAULT_ARRIVAL_OFFSET_DAYS))

  const [showUpstreamParty, setShowUpstreamParty] = useState(false)
  const [showDownstreamParty, setShowDownstreamParty] = useState(false)
  const [showSplitQuantities, setShowSplitQuantities] = useState(false)
  const [showReceiverDetails, setShowReceiverDetails] = useState(false)
  const [carrierExpanded, setCarrierExpanded] = useState(true)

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

  const ledgerRef = useRef<HTMLDivElement>(null)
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

  const setPreviewLayout = (next: PreviewLayout) => {
    setPreviewLayoutState(next)
    if (next === 'split') {
      setIsPdfPreviewOpen(false)
    }
    try {
      window.localStorage.setItem(PREVIEW_LAYOUT_STORAGE_KEY, next)
    } catch {
      // ignore storage errors
    }
  }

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
      if (parsed.fulfillmentMode) setFulfillmentMode(parsed.fulfillmentMode)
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
          setFulfillmentMode(
            inferFulfillmentModeFromBatch(
              hydrated.businessType,
              hydrated.purchaseContractId,
              hydrated.saleContractId,
            ),
          )
          setRecognitionMode(hydrated.recognitionMode)
          setIsMultiLineMode(hydrated.isMultiLineMode)
          setRawInputs(createEmptyRawInputs())
          setVehicleRawInputs(createEmptyRawInputs())
          setSignatureLayers(createEmptySignatureLayers())
          setLastRecognitionSummary(null)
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
      setFulfillmentMode('direct')
      setRawInputs(createEmptyRawInputs())
      setVehicleRawInputs(createEmptyRawInputs())
      setRecognitionMode('single')
      setIsMultiLineMode(false)
      setSignatureLayers(createEmptySignatureLayers())
      setLastRecognitionSummary(null)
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
    setRawInputs(createEmptyRawInputs())
    setVehicleRawInputs(createEmptyRawInputs())
    setRecognitionMode('single')
    setIsMultiLineMode(false)
    setSignatureLayers(createEmptySignatureLayers())
    setLastRecognitionSummary(null)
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
    vehicleRawInputs,
    recognitionMode,
    isMultiLineMode,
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
    () => sortAndFormatPactaContractOptions(purchaseContracts, effectiveSaleContract, primaryProductId),
    [purchaseContracts, effectiveSaleContract, primaryProductId],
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

  const arrivalOffsetDays = readArrivalOffsetDays(draft.pickupDate, draft.arrivalDate)
  const baseMissingFields = getDraftExportMissingFields(draft, docBootstrap.masterData.products)
  const missingFields = purchaseContractId
    ? baseMissingFields
    : baseMissingFields.includes('合同编号')
      ? baseMissingFields
      : [...baseMissingFields, '上游采购合同']
  const baseAttentionMissingFields = getDraftAttentionMissingFields(draft, docBootstrap.masterData.products)
  const attentionMissingFields = purchaseContractId
    ? baseAttentionMissingFields
    : baseAttentionMissingFields.includes('合同编号') || baseAttentionMissingFields.includes('上游采购合同')
      ? baseAttentionMissingFields
      : [...baseAttentionMissingFields, '上游采购合同']
  const canExport = missingFields.length === 0
  const canSavePending = activeDraftLines.length > 0 && Boolean(purchaseContractId)
  const highlightMissing = attentionMissingFields.length > 0
  const draftCompletionPercent = Math.round(((Math.max(0, 12 - missingFields.length) / 12) * 100))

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
    if (fulfillmentMode === 'stockpile' || fulfillmentMode === 'transfer') {
      return bootstrap.catalog.shipFromWarehouses.length > 0
        ? bootstrap.catalog.shipFromWarehouses
        : bootstrap.catalog.receivingWarehouses
    }
    if (!draft.customerId) return bootstrap.catalog.receivingWarehouses
    const matched = bootstrap.catalog.receivingWarehouses.filter(
      (w) => w.entityIds.includes(draft.customerId) || w.entityIds.length === 0,
    )
    return matched.length > 0 ? matched : bootstrap.catalog.receivingWarehouses
  }, [bootstrap.catalog.receivingWarehouses, bootstrap.catalog.shipFromWarehouses, draft.customerId, fulfillmentMode])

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
      upstreamContractNumber: purchaseOptions.map((o) => {
        const c = purchaseContracts.find((item) => item.contractId === o.value)
        return { value: c ? resolvePrintableContractRef(c.title, c.code) : o.value, label: o.label }
      }),
      downstreamContractNumber: saleOptions.map((o) => {
        const c = saleContracts.find((item) => item.contractId === o.value)
        return { value: c ? resolvePrintableContractRef(c.title, c.code) : o.value, label: o.label }
      }),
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

  function handlePrimaryBoxChange(raw: string) {
    const current = latestDraftRef.current
    const nextLineItems = [...current.lineItems]
    const prev = nextLineItems[0] ?? createEmptyLineItem()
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
    nextLineItems[0] = nextItem
    const synchronized = syncDraftFromLineItems(
      {
        ...current,
        pickupQuantity: raw,
        shipmentQuantity: raw,
        ...(trimmed.length === 0 ? { pickupTonnage: '' } : {}),
        ...(!prev.isDeliveryQuantityManual
          ? {
              deliveryQuantity: raw,
              ...(trimmed.length === 0 ? { deliveryTonnage: '' } : {}),
            }
          : {}),
        lineItems: nextLineItems,
      },
      docBootstrap,
    )
    latestDraftRef.current = synchronized
    setDraft(synchronized)
  }

  function handlePrimaryTonnageChange(raw: string) {
    const current = latestDraftRef.current
    const nextLineItems = [...current.lineItems]
    const prev = nextLineItems[0] ?? createEmptyLineItem()
    const trimmed = raw.trim()
    const parsedTon = parseNumericToken(trimmed)

    let nextBoxes = prev.pickupQuantity
    if (trimmed.length === 0) {
      nextBoxes = ''
    } else if (parsedTon !== null && primaryUnitWeightKg && primaryUnitWeightKg > 0) {
      nextBoxes = parsedTon > 0 ? String(Math.round((parsedTon * 1000) / primaryUnitWeightKg)) : ''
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
    nextLineItems[0] = nextItem
    const synchronized = syncDraftFromLineItems(
      {
        ...current,
        pickupTonnage: raw,
        pickupQuantity: nextBoxes,
        shipmentQuantity: nextBoxes,
        ...(!prev.isDeliveryQuantityManual
          ? {
              deliveryQuantity: nextBoxes,
              deliveryTonnage: raw,
            }
          : {}),
        lineItems: nextLineItems,
      },
      docBootstrap,
    )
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
        upstreamContractNumber: resolvePrintableContractRef(selected.title, selected.code),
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
        downstreamContractNumber: resolvePrintableContractRef(selected.title, selected.code),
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
            ? { isPickupQuantityManual: value.trim().length > 0, isPickupTonnageManual: false }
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
    const topLevelPatch: Partial<DraftFormValues> =
      index === 0 && field in current
        ? ({ [field]: normalizedValue } as Partial<DraftFormValues>)
        : {}
    const synchronized = syncDraftFromLineItems({ ...current, ...topLevelPatch, lineItems: nextLineItems }, docBootstrap)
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
    const topLevelPatch: Partial<DraftFormValues> =
      index === 0 && field in current
        ? field === 'destinationName' || field === 'receiverWarehouseName'
          ? { destinationName: value, receiverWarehouseName: value, receiverWarehouseId: undefined }
          : ({ [field]: value } as Partial<DraftFormValues>)
        : {}
    const synchronized = syncDraftFromLineItems({ ...current, ...topLevelPatch, lineItems: nextLineItems }, docBootstrap)
    latestDraftRef.current = synchronized
    setDraft(synchronized)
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
        lineItems: nextLineItems,
      },
      docBootstrap,
    )
    latestDraftRef.current = synchronized
    setDraft(synchronized)
    toast('已清空承运车辆信息，可先保存待排车订单锁定合同余量', 'info')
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
    setLastRecognitionSummary(`已识别填入 ${result.stats.matchedCount}/${totalCount} 项`)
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
    setFulfillmentMode('direct')
    setDraft(createBlankDraftValues(docBootstrap))
    setRawInputs(createEmptyRawInputs())
    setVehicleRawInputs(createEmptyRawInputs())
    setRecognitionMode('single')
    setIsMultiLineMode(false)
    setSignatureLayers(createEmptySignatureLayers())
    setLastRecognitionSummary(null)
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
      saleContract: effectiveSaleContract,
      purchaseSplitPreview,
      saleSplitPreview: isSaleUnboundMode ? null : saleSplitPreview,
      includeVehicles: false,
      mergeBatchIds,
      businessType: mapFulfillmentModeToBusinessType(fulfillmentMode),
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
        purchaseContract && effectiveSaleContract
          ? '双合同余量已同步占住'
          : '上游采购合同余量已占住'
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
    if (['提货抬头', '上游公司', '填表日期'].includes(field)) setShowUpstreamParty(true)
    if (['送货抬头', '客户', '发货日期'].includes(field)) setShowDownstreamParty(true)
    if (['收货人', '收货电话', '收货地址', '客户收货时间'].includes(field)) setShowReceiverDetails(true)
    if (['车牌号', '车型', '司机', '司机电话', '司机身份证'].includes(field)) setCarrierExpanded(true)

    setIsSummaryOpen(false)
    window.requestAnimationFrame(() => {
      const root = ledgerRef.current ?? document
      const controls = Array.from(
        root.querySelectorAll<HTMLElement>(
          'input, textarea, .choice-select-trigger',
        ),
      )
      const aliasMap: Record<string, string[]> = {
        合同编号: ['上游采购合同'],
        上游采购合同: ['上游采购合同'],
        提货仓: ['提货仓库', '提货仓'],
        收货仓: ['收货仓库', '入库备库仓', '收货仓'],
        车牌号: ['车牌号', '第1车车号', '车号'],
        司机: ['司机姓名', '第1车司机', '司机'],
        司机电话: ['司机电话', '第1车电话', '电话'],
        司机身份证: ['司机身份证号', '第1车身份证', '身份证'],
        车型: ['车型', '第1车车型'],
        产品: ['产品', '产品名称'],
        批次: ['生产批次', '批次'],
      }
      const candidates = aliasMap[field] ?? [field]
      const target = controls.find((control) => {
        const aria = control.getAttribute('aria-label')?.trim() ?? ''
        const placeholder = control.getAttribute('placeholder')?.trim() ?? ''
        if (candidates.includes(aria) || candidates.includes(placeholder)) return true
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

  function openPdfPreview(side: PreviewDocTab) {
    setActivePreviewSide(side)
    if (previewLayout === 'split') {
      toast(`已在右侧预览切换至${side === 'pickup' ? '提货委托书' : side === 'delivery' ? '客户送货单' : '全部单据'}`, 'info')
    } else {
      setIsPdfPreviewOpen(true)
    }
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
        <LoadingState motif="document" message="正在加载制单台与有效合同..." />
      </Page>
    )
  }

  const totalLayerCount = signatureLayers.pickup.length + signatureLayers.delivery.length

  const pickupServiceCompany = docBootstrap.masterData.serviceCompanies.find(
    (c) => c.id === (draft.pickupServiceCompanyId || draft.serviceCompanyId),
  )
  const deliveryServiceCompany = docBootstrap.masterData.serviceCompanies.find(
    (c) => c.id === (draft.deliveryServiceCompanyId || draft.serviceCompanyId),
  )
  const selectedCustomer = docBootstrap.masterData.customers.find((c) => c.id === draft.customerId)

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
  const pdfDocEntries = [
    {
      key: 'pickup',
      side: 'pickup' as PreviewDocTab,
      name: '提货委托书.pdf',
      meta: `${draft.pickupWarehouseName || '待填提货仓'} · ${draft.pickupStampEnabled !== false ? '已套印公章' : '未启用公章'}`,
    },
    ...Array.from({ length: deliveryDocCount }, (_, idx) => ({
      key: `delivery-${idx}`,
      side: 'delivery' as PreviewDocTab,
      name: deliveryDocCount > 1 ? `客户送货单（第 ${idx + 1} 份）.pdf` : '客户送货单.pdf',
      meta: `${draft.receiverWarehouseName || draft.destinationName || '待填收货仓'} · ${totalActiveBoxes > 0 ? formatBoxQty(totalActiveBoxes, primaryPackageUnit) : '待填数量'}`,
    })),
  ]

  const receiverContactSummary = [
    draft.receiverName,
    draft.receiverPhone,
    draft.receiverAddress,
    draft.customerReceivingTime ? `收货时间 ${draft.customerReceivingTime}` : '',
  ]
    .filter(Boolean)
    .join(' · ')

  const dockCargoSummary = (() => {
    const docProd = docBootstrap.masterData.products.find((p) => p.id === primaryProductId)
    const prodName = docProd ? getProductFormalName(docProd) : primaryProduct?.officialName || '待选产品'
    const qtyParts: string[] = []
    if (totalActiveTons != null && totalActiveTons > 0) qtyParts.push(formatTonQty(totalActiveTons))
    if (totalActiveBoxes > 0) qtyParts.push(formatBoxQty(totalActiveBoxes, primaryPackageUnit))
    const qtyText = qtyParts.length > 0 ? qtyParts.join('（') + (qtyParts.length > 1 ? '）' : '') : '待填数量'
    const routeText = `${draft.pickupWarehouseName || MISSING_VALUE} → ${draft.receiverWarehouseName || draft.destinationName || MISSING_VALUE}`
    return { prodName, qtyText, routeText }
  })()

  const renderDocumentPreview = (inModal = false) => (
    <DocumentPreview
      draft={resolved}
      editableField={activePreviewField}
      fieldOptions={previewFieldOptions}
      fieldValues={previewFieldValues}
      fitWithinViewport={inModal && activePreviewSide !== 'both'}
      highlightMissing={highlightMissing}
      missingFields={attentionMissingFields}
      requiredMissingFields={missingFields}
      visibleSide={activePreviewSide === 'both' ? undefined : activePreviewSide}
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
        <div className="pacta-wb-stage">
          {/* Top 32px Single-Row Workspace Rail */}
          <header className="pacta-wb-rail">
            <div className="pacta-wb-rail__left">
              <SegmentedControl
                ariaLabel="履约模式"
                mode="group"
                options={FULFILLMENT_MODE_OPTIONS}
                value={fulfillmentMode}
                onChange={setFulfillmentMode}
              />
              {editingBatch ? (
                <span className="pacta-wb-context-meta" role="status">
                  <span>
                    批次 <strong>{editingBatch.code}</strong>
                    {mergeBatchIds.length > 0 ? `（拼车 +${mergeBatchIds.length} 单）` : ''}
                  </span>
                  <TextAction icon={<FilePlus2 size={13} aria-hidden="true" />} onClick={handleResetBlank}>
                    新建空白单
                  </TextAction>
                </span>
              ) : dealAttributionLabel ? (
                <span className="pacta-wb-context-meta">
                  <span>
                    归属业务：<strong>{dealAttributionLabel}</strong>
                  </span>
                  <span className="pacta-wb-context-meta__sep">{bootstrap.actor.displayName || bootstrap.actor.username}</span>
                </span>
              ) : null}
            </div>

            <div className="pacta-wb-rail__right">
              <SegmentedControl
                ariaLabel="单据预览布局"
                mode="group"
                options={PREVIEW_LAYOUT_OPTIONS}
                value={previewLayout}
                onChange={setPreviewLayout}
              />
              <Button
                icon={<Signature aria-hidden="true" size={14} />}
                onClick={() => setIsSigningOpen(true)}
              >
                签章设置
              </Button>
            </div>
          </header>

          {/* Main Unified Ledger Panel + Optional Split Live A4 Paper Pane */}
          <div className={previewLayout === 'split' ? 'pacta-wb-workspace pacta-wb-workspace--split' : 'pacta-wb-workspace'}>
            <div className="pacta-wb-ledger" ref={ledgerRef}>
              {/* Band 0: Paste Recognition */}
              <section className="pacta-wb-band--paste" aria-label="粘贴识别">
                <div className="pacta-wb-paste__bar">
                  <div className="pacta-wb-paste__title">
                    <span className="pacta-wb-band-title">
                      <ClipboardList aria-hidden="true" size={15} />
                      <span>粘贴识别</span>
                    </span>
                    <SegmentedControl
                      ariaLabel="车辆识别模式"
                      mode="group"
                      options={RECOGNITION_MODE_OPTIONS}
                      value={recognitionMode}
                      onChange={handleRecognitionModeChange}
                    />
                    {lastRecognitionSummary ? (
                      <span className="pacta-wb-status-inline">
                        <Check aria-hidden="true" size={14} />
                        <span>{lastRecognitionSummary}</span>
                      </span>
                    ) : null}
                  </div>

                  <div className="pacta-wb-paste__actions">
                    <TextAction
                      aria-pressed={isMultiLineMode}
                      icon={isMultiLineMode ? <Minus aria-hidden="true" size={13} /> : <Plus aria-hidden="true" size={13} />}
                      onClick={handleMultiLineModeToggle}
                    >
                      {isMultiLineMode ? '关闭多行模式' : '开启多行模式'}
                    </TextAction>
                    {isMultiLineMode ? null : (
                      <CopyButton
                        copiedLabel="已复制"
                        getValue={() => RAW_INPUT_TEMPLATES[recognitionMode]}
                        label="复制模板"
                        onCopied={() => toast('模板已复制。', 'success')}
                        onCopyError={() => toast('复制失败，请手动复制模板。', 'error')}
                      />
                    )}
                  </div>
                </div>

                {recognitionMode === 'single' && !isMultiLineMode ? (
                  <div className="pacta-wb-paste__controls">
                    <TextAreaControl
                      aria-label="原文识别"
                      className="pacta-wb-raw-textarea"
                      placeholder="粘贴派车原文（支持识别提货日期、起止仓库、产品、箱数/吨数、批次、车牌、司机电话与身份证）"
                      rows={2}
                      value={rawInputs[0] ?? ''}
                      onChange={(event) =>
                        setRawInputs((curr) => curr.map((item, idx) => (idx === 0 ? event.target.value : item)))
                      }
                    />
                    <Button
                      className="pacta-wb-recognize-btn"
                      icon={<FileText aria-hidden="true" size={14} />}
                      onClick={handleRecognize}
                    >
                      识别填入
                    </Button>
                  </div>
                ) : (
                  <div className="pacta-wb-paste-multi">
                    {recognitionVehicleGroups.map((group, vehicleOffset) => {
                      const vehicleIndex = vehicleOffset + 1
                      const primaryLineIndex = group.lineIndexes[0] ?? 0
                      return (
                        <div className="pacta-wb-paste-multi__group" key={group.key}>
                          <div className="pacta-wb-paste-multi__group-head">
                            <strong>第{vehicleIndex}车</strong>
                            <span>{group.isPlaceholder ? '待粘贴车辆信息' : `${group.lineIndexes.length} 条货物`}</span>
                          </div>
                          {isMultiLineMode ? (
                            <div className="pacta-wb-paste-multi__grid">
                              <RecognitionRawInputBox
                                key={`${group.key}-vehicle`}
                                ariaLabel={`第${vehicleIndex}车车辆信息原文识别`}
                                className="pacta-wb-raw-textarea"
                                copyAriaLabel={`复制第${vehicleIndex}车车辆信息模板`}
                                label="车辆信息"
                                placeholder={VEHICLE_RAW_INPUT_TEMPLATE}
                                template={VEHICLE_RAW_INPUT_TEMPLATE}
                                value={vehicleRawInputs[primaryLineIndex] ?? ''}
                                onChange={(val) =>
                                  setVehicleRawInputs((curr) => curr.map((item, idx) => (idx === primaryLineIndex ? val : item)))
                                }
                                onCopied={() => toast('模板已复制。', 'success')}
                                onCopyError={() => toast('复制失败', 'error')}
                              />
                              {group.lineIndexes.map((lineIndex, cargoIndex) => (
                                <RecognitionRawInputBox
                                  key={`${group.key}-${lineIndex}`}
                                  ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}原文识别`}
                                  className="pacta-wb-raw-textarea"
                                  copyAriaLabel={`复制第${vehicleIndex}车货物${cargoIndex + 1}模板`}
                                  label={`货物 ${cargoIndex + 1}`}
                                  placeholder={CARGO_RAW_INPUT_TEMPLATE}
                                  template={CARGO_RAW_INPUT_TEMPLATE}
                                  value={rawInputs[lineIndex] ?? ''}
                                  onChange={(val) =>
                                    setRawInputs((curr) => curr.map((item, idx) => (idx === lineIndex ? val : item)))
                                  }
                                  onCopied={() => toast('模板已复制。', 'success')}
                                  onCopyError={() => toast('复制失败', 'error')}
                                />
                              ))}
                            </div>
                          ) : (
                            <TextAreaControl
                              aria-label={recognitionMode === 'single' && vehicleIndex === 1 ? '原文识别' : `第${vehicleIndex}车原文识别`}
                              className="pacta-wb-raw-textarea"
                              placeholder={RAW_INPUT_EXAMPLE_PLACEHOLDER}
                              rows={2}
                              value={rawInputs[primaryLineIndex] ?? ''}
                              onChange={(event) =>
                                setRawInputs((curr) =>
                                  curr.map((item, idx) => (idx === primaryLineIndex ? event.target.value : item)),
                                )
                              }
                            />
                          )}
                          {isMultiLineMode ? (
                            <div>
                              <TextAction icon={<Plus aria-hidden="true" size={13} />} onClick={() => addCargoToVehicle(group.key)}>
                                添加货物填写框
                              </TextAction>
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                    <div className="pacta-wb-paste-multi__footer">
                      <Button icon={<FileText aria-hidden="true" size={14} />} onClick={handleRecognize}>
                        识别填入
                      </Button>
                    </div>
                  </div>
                )}
              </section>

              {/* Band 1: Contract Attribution Dual Column + 24px Two-Step Solid Quota Meter */}
              <section className="pacta-wb-band--contracts" aria-label="上下游合同归属">
                {/* Left Column: Upstream Purchase Contract */}
                <div className="pacta-wb-contract-col">
                  <div className="pacta-wb-field-head">
                    <span className="pacta-wb-field-label">
                      {fulfillmentMode === 'outbound'
                        ? '货源采购合同（备库出仓）'
                        : fulfillmentMode === 'transfer'
                          ? '调拨货源采购合同'
                          : '上游采购合同'}
                    </span>
                    <span className="pacta-wb-field-code">
                      {purchaseContract?.code || (fulfillmentMode === 'outbound' ? '现货备库池核算' : MISSING_VALUE)}
                    </span>
                  </div>

                  <ChoiceSelectControl
                    allLabel="请选择上游采购合同"
                    ariaLabel="上游采购合同"
                    invalid={Boolean(hasMissingField('上游采购合同') || hasMissingField('合同编号'))}
                    label="上游采购合同"
                    options={purchaseOptions.map((o) => ({ value: o.value, label: o.label }))}
                    selectedValues={purchaseContractId ? [purchaseContractId] : []}
                    sortOptions={false}
                    triggerClassName={
                      hasMissingField('上游采购合同') || hasMissingField('合同编号')
                        ? 'choice-select-trigger pacta-wb-contract-trigger pacta-wb-contract-trigger--missing'
                        : 'choice-select-trigger pacta-wb-contract-trigger'
                    }
                    onSelectedValuesChange={(values) => handleSelectPurchaseContract(values[0] ?? '')}
                  />

                  <ContractQuotaMeter
                    contract={purchaseContract}
                    currentBoxes={totalActiveBoxes}
                    currentTons={totalActiveTons}
                    direction="purchase"
                    primaryProductId={primaryProductId}
                    progress={purchaseProductProgress}
                    splitPreview={purchaseSplitPreview}
                  />

                  <div className="pacta-wb-meta-caption">
                    <span className="pacta-wb-meta-caption__text">
                      提货抬头：{pickupServiceCompany ? (pickupServiceCompany.shortName || pickupServiceCompany.name) : MISSING_VALUE}
                      {' · '}
                      上游：{draft.upstreamCompanyName || MISSING_VALUE}
                      {hasMissingField('提货抬头') || hasMissingField('上游公司') ? (
                        <span className="pacta-wb-meta-caption__warn">（待补）</span>
                      ) : null}
                    </span>
                    <TextAction onClick={() => setShowUpstreamParty((prev) => !prev)}>
                      {showUpstreamParty ? '收起抬头' : '编辑抬头/上游'}
                    </TextAction>
                  </div>

                  {showUpstreamParty ? (
                    <div className="pacta-wb-party-grid">
                      <SelectField
                        showEmptyOption={false}
                        ariaLabel="提货抬头"
                        createAction={{ label: '新增我方主体', onSelect: () => setQuickCreateTarget('pickupServiceCompany') }}
                        highlight={hasMissingField('提货抬头')}
                        label="提货抬头"
                        options={docBootstrap.masterData.serviceCompanies.map((c) => ({ value: c.id, label: c.shortName || c.name }))}
                        sortOptions={false}
                        value={draft.pickupServiceCompanyId || draft.serviceCompanyId}
                        onChange={(value) => updateDraftField('pickupServiceCompanyId', value)}
                      />
                      <SelectField
                        showEmptyOption={false}
                        ariaLabel="上游公司"
                        createAction={{ label: '新增上游公司', onSelect: () => setQuickCreateTarget('upstreamCompany') }}
                        highlight={hasMissingField('上游公司')}
                        label="上游公司"
                        options={upstreamCompanyOptions}
                        sortOptions={false}
                        value={draft.upstreamCompanyName}
                        onChange={(value) => updateDraftField('upstreamCompanyName', value)}
                      />
                      <TextField
                        highlight={hasMissingField('填表日期')}
                        label="填表日期"
                        type="date"
                        value={draft.fillDate}
                        onChange={(value) => updateDraftField('fillDate', value)}
                      />
                    </div>
                  ) : null}
                </div>

                {/* Right Column: Downstream Sale Contract or Stockpile/Transfer Guidance */}
                {isSaleUnboundMode ? (
                  <div className="pacta-wb-contract-col pacta-wb-contract-col--subtle">
                    <div className="pacta-wb-field-head">
                      <span className="pacta-wb-field-label">下游去向归属</span>
                      <span className="pacta-wb-field-code">
                        {fulfillmentMode === 'stockpile' ? '暂不绑定销售单' : '仓间移库调拨'}
                      </span>
                    </div>
                    <div className="pacta-wb-contract-note">
                      <span>
                        {fulfillmentMode === 'stockpile'
                          ? '提货入我方备货与公共采购池，后续出库时再关联合同'
                          : '我方仓库间移库调拨，不扣减下游销售合同额度'}
                      </span>
                      <TextAction onClick={() => setFulfillmentMode('direct')}>关联销售合同</TextAction>
                    </div>
                    <div className="pacta-wb-quota" role="status">
                      <div className="pacta-wb-quota__labels pacta-wb-quota__labels--muted">
                        <span>不扣减下游销售合同余量</span>
                        <span className="pacta-wb-quota__remain">{MISSING_VALUE}</span>
                      </div>
                    </div>
                    <div className="pacta-wb-meta-caption">
                      <span className="pacta-wb-meta-caption__text">
                        送货抬头：{deliveryServiceCompany ? (deliveryServiceCompany.shortName || deliveryServiceCompany.name) : MISSING_VALUE}
                        {' · '}
                        接收方：{selectedCustomer ? (selectedCustomer.shortName || selectedCustomer.name) : MISSING_VALUE}
                      </span>
                      <TextAction onClick={() => setShowDownstreamParty((prev) => !prev)}>
                        {showDownstreamParty ? '收起抬头' : '编辑抬头/客户'}
                      </TextAction>
                    </div>
                    {showDownstreamParty ? (
                      <div className="pacta-wb-party-grid">
                        <SelectField
                          showEmptyOption={false}
                          ariaLabel="送货抬头"
                          createAction={{ label: '新增我方主体', onSelect: () => setQuickCreateTarget('deliveryServiceCompany') }}
                          highlight={hasMissingField('送货抬头')}
                          label="送货抬头"
                          options={docBootstrap.masterData.serviceCompanies.map((c) => ({ value: c.id, label: c.shortName || c.name }))}
                          sortOptions={false}
                          value={draft.deliveryServiceCompanyId || draft.serviceCompanyId}
                          onChange={(value) => updateDraftField('deliveryServiceCompanyId', value)}
                        />
                        <SelectField
                          showEmptyOption={false}
                          ariaLabel="客户"
                          createAction={{ label: '新增客户', onSelect: () => setQuickCreateTarget('customer') }}
                          highlight={hasMissingField('客户')}
                          label="客户"
                          options={docBootstrap.masterData.customers.map((c) => ({
                            value: c.id,
                            label: c.shortName && c.shortName !== c.name ? `${c.shortName}（${c.name}）` : c.name,
                          }))}
                          sortOptions={false}
                          value={draft.customerId}
                          onChange={(value) => updateDraftField('customerId', value)}
                        />
                        <TextField
                          highlight={hasMissingField('提货日期')}
                          label="发货日期"
                          type="date"
                          value={draft.shippingDate}
                          onChange={(value) => updateDraftField('shippingDate', value)}
                        />
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="pacta-wb-contract-col">
                    <div className="pacta-wb-field-head">
                      <span className="pacta-wb-field-label">下游销售合同</span>
                      <span className="pacta-wb-field-code">{saleContract?.code || MISSING_VALUE}</span>
                    </div>

                    <ChoiceSelectControl
                      allLabel="不扣减销售合同（可选）"
                      ariaLabel="下游销售合同"
                      label="下游销售合同"
                      options={saleOptions.map((o) => ({ value: o.value, label: o.label }))}
                      selectedValues={saleContractId ? [saleContractId] : []}
                      sortOptions={false}
                      triggerClassName="choice-select-trigger pacta-wb-contract-trigger"
                      onSelectedValuesChange={(values) => handleSelectSaleContract(values[0] ?? '')}
                    />

                    <ContractQuotaMeter
                      contract={saleContract}
                      currentBoxes={totalActiveBoxes}
                      currentTons={totalActiveTons}
                      direction="sale"
                      primaryProductId={primaryProductId}
                      progress={saleProductProgress}
                      splitPreview={saleSplitPreview}
                    />

                    <div className="pacta-wb-meta-caption">
                      <span className="pacta-wb-meta-caption__text">
                        送货抬头：{deliveryServiceCompany ? (deliveryServiceCompany.shortName || deliveryServiceCompany.name) : MISSING_VALUE}
                        {' · '}
                        客户：{selectedCustomer ? (selectedCustomer.shortName || selectedCustomer.name) : MISSING_VALUE}
                        {hasMissingField('送货抬头') || hasMissingField('客户') ? (
                          <span className="pacta-wb-meta-caption__warn">（待补）</span>
                        ) : null}
                      </span>
                      <TextAction onClick={() => setShowDownstreamParty((prev) => !prev)}>
                        {showDownstreamParty ? '收起抬头' : '编辑抬头/客户'}
                      </TextAction>
                    </div>

                    {showDownstreamParty ? (
                      <div className="pacta-wb-party-grid">
                        <SelectField
                          showEmptyOption={false}
                          ariaLabel="送货抬头"
                          createAction={{ label: '新增我方主体', onSelect: () => setQuickCreateTarget('deliveryServiceCompany') }}
                          highlight={hasMissingField('送货抬头')}
                          label="送货抬头"
                          options={docBootstrap.masterData.serviceCompanies.map((c) => ({ value: c.id, label: c.shortName || c.name }))}
                          sortOptions={false}
                          value={draft.deliveryServiceCompanyId || draft.serviceCompanyId}
                          onChange={(value) => updateDraftField('deliveryServiceCompanyId', value)}
                        />
                        <SelectField
                          showEmptyOption={false}
                          ariaLabel="客户"
                          createAction={{ label: '新增客户', onSelect: () => setQuickCreateTarget('customer') }}
                          highlight={hasMissingField('客户')}
                          label="客户"
                          options={docBootstrap.masterData.customers.map((c) => ({
                            value: c.id,
                            label: c.shortName && c.shortName !== c.name ? `${c.shortName}（${c.name}）` : c.name,
                          }))}
                          sortOptions={false}
                          value={draft.customerId}
                          onChange={(value) => updateDraftField('customerId', value)}
                        />
                        <TextField
                          highlight={hasMissingField('提货日期')}
                          label="发货日期"
                          type="date"
                          value={draft.shippingDate}
                          onChange={(value) => updateDraftField('shippingDate', value)}
                        />
                      </div>
                    ) : null}
                  </div>
                )}
              </section>

              {/* Band 2: Product, Batch & Signature Ton <-> Box Coupled Scale */}
              <section className="pacta-wb-band--cargo" aria-label="发运货品与数量">
                <div className="pacta-wb-cargo-col">
                  <div className="pacta-wb-product-batch">
                    <div className="pacta-wb-field-col">
                      <div className="pacta-wb-field-head">
                        <span className="pacta-wb-field-label">产品名称</span>
                        <span className="pacta-wb-field-code">{specCaption}</span>
                      </div>
                      <ChoiceSelectControl
                        showEmptyOption={false}
                        ariaLabel="产品"
                        invalid={Boolean(hasMissingField('产品'))}
                        label="产品"
                        options={selectableProductOptions}
                        selectedValues={primaryProductId ? [primaryProductId] : []}
                        sortOptions={false}
                        triggerClassName={
                          hasMissingField('产品')
                            ? 'choice-select-trigger pacta-wb-contract-trigger pacta-wb-contract-trigger--missing'
                            : 'choice-select-trigger pacta-wb-contract-trigger'
                        }
                        onSelectedValuesChange={(values) => updateDraftField('productId', values[0] ?? '')}
                      />
                    </div>

                    <div className="pacta-wb-field-col">
                      <div className="pacta-wb-field-head">
                        <label className="pacta-wb-field-label" htmlFor="pacta-wb-batch-input">
                          生产批次
                        </label>
                      </div>
                      <input
                        aria-label="生产批次"
                        autoCorrect="off"
                        className="pacta-wb-input"
                        id="pacta-wb-batch-input"
                        placeholder="如 20261201"
                        spellCheck={false}
                        type="text"
                        value={primaryItem.batch}
                        onChange={(event) => updateLineItem(0, 'batch', event.target.value)}
                      />
                    </div>
                  </div>

                  <div className="pacta-wb-meta-caption">
                    <span>
                      我方提货抬头：{pickupServiceCompany ? pickupServiceCompany.name : MISSING_VALUE}
                    </span>
                    {recognitionMode === 'single' ? (
                      <TextAction
                        icon={<Plus aria-hidden="true" size={13} />}
                        onClick={() => addCargoToVehicle(vehicleGroups[0]?.key || 'vehicle-1')}
                      >
                        一车多货
                      </TextAction>
                    ) : (
                      <span>当前共 {vehicleGroups.length} 车 · {activeDraftLines.length} 条货物</span>
                    )}
                  </div>
                </div>

                <div className="pacta-wb-cargo-col">
                  {isSingleCargoDirect ? (
                    <>
                      <div className="pacta-wb-field-head">
                        <span className="pacta-wb-field-label">发运数量（吨与{primaryPackageUnit}实时互算）</span>
                        {primaryIsWholeBox === true ? (
                          <span className="pacta-wb-status-inline">
                            <Check aria-hidden="true" size={14} />
                            <span>整{primaryPackageUnit}无尾差</span>
                          </span>
                        ) : primaryIsWholeBox === false && primaryExactBoxes !== null ? (
                          <span className="pacta-wb-status-inline pacta-wb-status-inline--warn">
                            <AlertCircle aria-hidden="true" size={14} />
                            <span>
                              折合 {formatDecimal(primaryExactBoxes, { scale: 1 })} {primaryPackageUnit}，非整{primaryPackageUnit}
                            </span>
                          </span>
                        ) : (
                          <span className="pacta-wb-status-inline pacta-wb-status-inline--muted">
                            {primaryUnitWeightKg ? '待填发运数量' : '未配置单件重量'}
                          </span>
                        )}
                      </div>

                      <div className="pacta-wb-coupled-scale">
                        <div className="pacta-wb-metric-box">
                          <input
                            aria-label="发运吨数"
                            inputMode="decimal"
                            placeholder="0"
                            type="text"
                            value={primaryTonDisplay}
                            onChange={(event) => handlePrimaryTonnageChange(event.target.value)}
                          />
                          <span className="pacta-wb-metric-unit">吨</span>
                        </div>

                        <div className="pacta-wb-coupled-icon" aria-hidden="true">
                          <ArrowLeftRight size={16} />
                        </div>

                        <div className="pacta-wb-metric-box">
                          <input
                            aria-label="发运箱数"
                            inputMode="numeric"
                            placeholder="0"
                            type="text"
                            value={primaryBoxDisplay}
                            onChange={(event) => handlePrimaryBoxChange(event.target.value)}
                          />
                          <span className="pacta-wb-metric-unit">{primaryPackageUnit}</span>
                        </div>
                      </div>

                      <div className="pacta-wb-chip-row" role="group" aria-label="常用整车数量">
                        {quickTruckPresets.length > 0 ? (
                          <>
                            <span className="pacta-wb-field-label">常用整车：</span>
                            {quickTruckPresets.map((preset) => (
                              <button
                                key={preset.boxes}
                                aria-pressed={parsedPrimaryBoxes === preset.boxes}
                                className="pacta-wb-choice-chip"
                                type="button"
                                onClick={() => handlePrimaryBoxChange(String(preset.boxes))}
                              >
                                {formatTonQty(preset.tons)} / {formatBoxQty(preset.boxes, primaryPackageUnit)}
                              </button>
                            ))}
                          </>
                        ) : null}
                        <TextAction onClick={() => setShowSplitQuantities((prev) => !prev)}>
                          {showSplitQuantities ? '收起提送分项' : '提送分项微调'}
                        </TextAction>
                      </div>

                      {showSplitQuantities ? (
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
                    </>
                  ) : (
                    <>
                      <div className="pacta-wb-multi-summary">
                        <div className="pacta-wb-field-col">
                          <span className="pacta-wb-field-label">
                            {recognitionMode === 'multi' ? '多车合计发运量' : '一车多货合计发运量'}
                          </span>
                          <div className="pacta-wb-multi-summary__nums">
                            <strong>{totalActiveTons != null ? formatTonQty(totalActiveTons) : MISSING_VALUE}</strong>
                            <span>{totalActiveBoxes > 0 ? formatBoxQty(totalActiveBoxes, primaryPackageUnit) : MISSING_VALUE}</span>
                          </div>
                        </div>
                        {recognitionMode === 'single' ? (
                          <Button
                            icon={<Plus aria-hidden="true" size={14} />}
                            onClick={() => addCargoToVehicle(vehicleGroups[0]?.key || 'vehicle-1')}
                          >
                            添加货物
                          </Button>
                        ) : null}
                      </div>

                      {recognitionMode === 'single' && vehicleGroups[0] ? (
                        <div className="pacta-wb-cargo-rows" role="group" aria-label="第1车货物">
                          {vehicleGroups[0].lineIndexes.map((lineIndex, cargoIndex) => {
                            const item = draft.lineItems[lineIndex] ?? createEmptyLineItem()
                            return (
                              <div className="pacta-wb-cargo-row" key={lineIndex}>
                                <span className="pacta-wb-cargo-row__idx">货物 {cargoIndex + 1}</span>
                                <ChoiceSelectControl
                                  showEmptyOption={false}
                                  ariaLabel={`第1车货物${cargoIndex + 1}产品`}
                                  label="产品"
                                  options={selectableProductOptions}
                                  selectedValues={item.productId ? [item.productId] : []}
                                  sortOptions={false}
                                  onSelectedValuesChange={(values) => updateLineItem(lineIndex, 'productId', values[0] ?? '')}
                                />
                                <input
                                  aria-label={`第1车货物${cargoIndex + 1}提货件数`}
                                  className="pacta-wb-input pacta-wb-input--sm"
                                  placeholder="提货件数"
                                  type="text"
                                  value={item.pickupQuantity}
                                  onChange={(event) => updateLineItem(lineIndex, 'pickupQuantity', event.target.value)}
                                />
                                <input
                                  aria-label={`第1车货物${cargoIndex + 1}送货件数`}
                                  className="pacta-wb-input pacta-wb-input--sm"
                                  placeholder="送货件数"
                                  type="text"
                                  value={item.deliveryQuantity}
                                  onChange={(event) => updateLineItem(lineIndex, 'deliveryQuantity', event.target.value)}
                                />
                                <input
                                  aria-label={`第1车货物${cargoIndex + 1}提货吨数`}
                                  className="pacta-wb-input pacta-wb-input--sm"
                                  placeholder="提货吨数"
                                  type="text"
                                  value={item.pickupTonnage}
                                  onChange={(event) => updateLineItem(lineIndex, 'pickupTonnage', event.target.value)}
                                />
                                <input
                                  aria-label={`第1车货物${cargoIndex + 1}送货吨数`}
                                  className="pacta-wb-input pacta-wb-input--sm"
                                  placeholder="送货吨数"
                                  type="text"
                                  value={item.deliveryTonnage}
                                  onChange={(event) => updateLineItem(lineIndex, 'deliveryTonnage', event.target.value)}
                                />
                                <input
                                  aria-label={`第1车货物${cargoIndex + 1}批次`}
                                  className="pacta-wb-input pacta-wb-input--sm"
                                  placeholder="批次"
                                  type="text"
                                  value={item.batch}
                                  onChange={(event) => updateLineItem(lineIndex, 'batch', event.target.value)}
                                />
                                <Button
                                  aria-label="删除货物"
                                  disabled={vehicleGroups[0]!.lineIndexes.length <= 1}
                                  icon={<X aria-hidden="true" size={14} />}
                                  title="删除货物"
                                  variant="danger-subtle"
                                  onClick={() => removeCargoFromVehicle(vehicleGroups[0]!.key, lineIndex)}
                                >
                                  {null}
                                </Button>
                              </div>
                            )
                          })}
                        </div>
                      ) : (
                        <div className="pacta-wb-meta-caption">
                          <span>请在下方承运车辆区分别维护每辆车的货物行与数量</span>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </section>

              {/* Band 3: Pickup Warehouse -> Delivery Warehouse Direct Connection */}
              <section className="pacta-wb-band--route" aria-label="提送仓库与日期">
                <div className="pacta-wb-route-col">
                  <div className="pacta-wb-wh-date-grid">
                    <TextField
                      highlight={hasMissingField('提货仓')}
                      label="提货仓库"
                      placeholder="输入或下方点选发货大仓"
                      value={draft.pickupWarehouseName}
                      onChange={(value) => updateDraftField('pickupWarehouseName', value)}
                    />
                    <TextField
                      highlight={hasMissingField('提货日期')}
                      label="提货日期"
                      type="date"
                      value={draft.pickupDate}
                      onChange={(value) => updateDraftField('pickupDate', value)}
                    />
                  </div>

                  {bootstrap.catalog.shipFromWarehouses.length > 0 ? (
                    <div className="pacta-wb-chip-row" role="group" aria-label="常用提货仓">
                      {bootstrap.catalog.shipFromWarehouses.slice(0, 5).map((wh) => (
                        <button
                          key={wh.id}
                          aria-pressed={draft.pickupWarehouseName === wh.name}
                          className="pacta-wb-choice-chip"
                          type="button"
                          onClick={() => selectShipFromWarehouse(wh.id)}
                        >
                          {wh.name}
                        </button>
                      ))}
                      {selectableShipFromOptions.length > 5 ? (
                        <div className="pacta-wb-wh-picker">
                          <ChoiceSelectControl
                            allLabel="选择更多发货大仓"
                            ariaLabel="选择发货大仓"
                            label="选择发货大仓"
                            options={selectableShipFromOptions}
                            selectedValues={selectedShipFromWarehouseId ? [selectedShipFromWarehouseId] : []}
                            sortOptions={false}
                            onSelectedValuesChange={(values) => {
                              if (values[0]) selectShipFromWarehouse(values[0])
                            }}
                          />
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="pacta-wb-route-connector" aria-hidden="true">
                  <ArrowRight size={16} />
                </div>

                <div className="pacta-wb-route-col">
                  <div className="pacta-wb-wh-arrival-grid">
                    <TextField
                      highlight={hasMissingField('收货仓')}
                      label={fulfillmentMode === 'stockpile' ? '入库备库仓' : '收货仓库'}
                      placeholder="输入或下方点选收货仓"
                      value={draft.receiverWarehouseName || draft.destinationName}
                      onChange={(value) => updateDraftField('receiverWarehouseName', value)}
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
                  </div>

                  {availableCustomerWarehouses.length > 0 ? (
                    <div className="pacta-wb-chip-row" role="group" aria-label="常用收货仓">
                      {availableCustomerWarehouses.slice(0, 5).map((wh) => (
                        <button
                          key={wh.id}
                          aria-pressed={draft.receiverWarehouseId === wh.id || draft.receiverWarehouseName === wh.name}
                          className="pacta-wb-choice-chip"
                          type="button"
                          onClick={() => selectCustomerWarehouse(wh.id)}
                        >
                          {wh.name}
                        </button>
                      ))}
                      {selectableWarehouseOptions.length > 5 ? (
                        <div className="pacta-wb-wh-picker">
                          <ChoiceSelectControl
                            allLabel="选择更多收货仓"
                            ariaLabel="选择客户收货仓"
                            label="选择收货仓"
                            options={selectableWarehouseOptions}
                            selectedValues={draft.receiverWarehouseId ? [draft.receiverWarehouseId] : []}
                            sortOptions={false}
                            onSelectedValuesChange={(values) => {
                              if (values[0]) selectCustomerWarehouse(values[0])
                            }}
                          />
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="pacta-wb-meta-caption">
                    <span className="pacta-wb-meta-caption__text">
                      收货联系：{receiverContactSummary || MISSING_VALUE}
                      {hasMissingField('收货人') ? <span className="pacta-wb-meta-caption__warn">（待补收货人）</span> : null}
                    </span>
                    <TextAction onClick={() => setShowReceiverDetails((prev) => !prev)}>
                      {showReceiverDetails ? '收起收货信息' : '编辑收货信息'}
                    </TextAction>
                  </div>

                  {showReceiverDetails ? (
                    <div className="pacta-wb-receiver-grid">
                      <TextField
                        highlight={hasMissingField('收货人')}
                        label="收货人"
                        value={draft.receiverName}
                        onChange={(value) => updateDraftField('receiverName', value)}
                      />
                      <TextField
                        highlight={hasMissingField('收货电话')}
                        label="收货电话"
                        value={draft.receiverPhone}
                        onChange={(value) => updateDraftField('receiverPhone', value)}
                      />
                      <TextField
                        highlight={hasMissingField('客户收货时间')}
                        label="客户收货时间"
                        value={draft.customerReceivingTime}
                        onChange={(value) => updateDraftField('customerReceivingTime', value)}
                      />
                      <TextField
                        label="送货备注"
                        value={draft.deliveryNotes}
                        onChange={(value) => updateLineItem(0, 'deliveryNotes', value)}
                      />
                      <div className="pacta-wb-receiver-grid__wide">
                        <TextField
                          highlight={hasMissingField('收货地址')}
                          label="收货地址"
                          value={draft.receiverAddress}
                          onChange={(value) => updateDraftField('receiverAddress', value)}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              </section>

              {/* Band 4: Secondary Carrier Section + Quiet PDF Document Preview List */}
              <section className="pacta-wb-band--footer-split" aria-label="承运车辆与待出单据">
                <div className="pacta-wb-carrier-col">
                  {recognitionMode === 'single' ? (
                    <>
                      <div className="pacta-wb-carrier-summary">
                        <div className="pacta-wb-carrier-facts">
                          <span className="pacta-wb-band-title">承运车辆</span>
                          {primaryItem.vehicleNumber || primaryItem.driverName ? (
                            <span>
                              <strong>{primaryItem.vehicleNumber || MISSING_VALUE}</strong>
                              <span className="pacta-wb-carrier-facts__muted">
                                {' · '}
                                {primaryItem.vehicleType || MISSING_VALUE}
                                {' · '}
                                {primaryItem.driverName || MISSING_VALUE}
                                {primaryItem.driverPhone ? ` ${primaryItem.driverPhone}` : ''}
                                {primaryItem.driverIdCard ? ' · 身份证已录' : ''}
                              </span>
                            </span>
                          ) : (
                            <span className="pacta-wb-carrier-facts__empty">
                              未填车号（可先保存待排车订单锁定合同额度）
                            </span>
                          )}
                        </div>
                        <div className="pacta-wb-carrier-actions">
                          <TextAction
                            aria-expanded={carrierExpanded}
                            onClick={() => setCarrierExpanded((prev) => !prev)}
                          >
                            {carrierExpanded ? '收起明细' : '编辑明细'}
                          </TextAction>
                          {primaryItem.vehicleNumber || primaryItem.driverName ? (
                            <TextAction onClick={clearPrimaryVehicle}>清空车号</TextAction>
                          ) : null}
                        </div>
                      </div>

                      {carrierExpanded ? (
                        <div className="pacta-wb-carrier-grid">
                          <input
                            aria-label="车牌号"
                            className={hasMissingField('车牌号') ? 'pacta-wb-input pacta-wb-input--sm pacta-wb-input--missing' : 'pacta-wb-input pacta-wb-input--sm'}
                            placeholder="车牌号"
                            type="text"
                            value={primaryItem.vehicleNumber}
                            onChange={(event) => updateVehicleFields(0, 'vehicleNumber', event.target.value)}
                          />
                          <input
                            aria-label="车型"
                            className="pacta-wb-input pacta-wb-input--sm"
                            placeholder="车型"
                            type="text"
                            value={primaryItem.vehicleType}
                            onChange={(event) => updateVehicleFields(0, 'vehicleType', event.target.value)}
                          />
                          <input
                            aria-label="司机姓名"
                            className={hasMissingField('司机') ? 'pacta-wb-input pacta-wb-input--sm pacta-wb-input--missing' : 'pacta-wb-input pacta-wb-input--sm'}
                            placeholder="司机姓名"
                            type="text"
                            value={primaryItem.driverName}
                            onChange={(event) => updateVehicleFields(0, 'driverName', event.target.value)}
                          />
                          <input
                            aria-label="司机电话"
                            className="pacta-wb-input pacta-wb-input--sm"
                            placeholder="司机电话"
                            type="tel"
                            value={primaryItem.driverPhone}
                            onChange={(event) => updateVehicleFields(0, 'driverPhone', event.target.value)}
                          />
                          <input
                            aria-label="司机身份证号"
                            className="pacta-wb-input pacta-wb-input--sm"
                            placeholder="司机身份证号"
                            type="text"
                            value={primaryItem.driverIdCard}
                            onChange={(event) => updateVehicleFields(0, 'driverIdCard', event.target.value)}
                          />
                          <input
                            aria-label="提货备注"
                            className="pacta-wb-input pacta-wb-input--sm"
                            placeholder="随车 / 提货备注"
                            type="text"
                            value={primaryItem.pickupNotes}
                            onChange={(event) => updateVehicleFields(0, 'pickupNotes', event.target.value)}
                          />
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <div className="pacta-wb-carrier-summary">
                        <span className="pacta-wb-band-title">承运车辆（共 {vehicleGroups.length} 车）</span>
                        <Button icon={<Plus aria-hidden="true" size={14} />} onClick={addVehicle}>
                          添加车辆
                        </Button>
                      </div>

                      <div className="pacta-wb-multi-vehicles">
                        {vehicleGroups.map((group, vehicleOffset) => {
                          const primaryIndex = group.lineIndexes[0] ?? 0
                          const primary = draft.lineItems[primaryIndex] ?? createEmptyLineItem()
                          const isExpanded = expandedLineItems.has(primaryIndex)
                          const vehicleIndex = vehicleOffset + 1
                          const quantityLabel = group.lineIndexes.reduce(
                            (total, lineIndex) =>
                              total +
                              (parseNumericToken(
                                draft.lineItems[lineIndex]?.deliveryQuantity ||
                                  draft.lineItems[lineIndex]?.pickupQuantity ||
                                  '',
                              ) ?? 0),
                            0,
                          )

                          return (
                            <div className="pacta-wb-vehicle-row" key={group.key}>
                              <div className="pacta-wb-vehicle-row__head">
                                <div className="pacta-wb-carrier-facts">
                                  <strong>第{vehicleIndex}车</strong>
                                  <span>{primary.vehicleNumber || '未填车号'}</span>
                                  <span className="pacta-wb-carrier-facts__muted">
                                    · {primary.receiverWarehouseName || primary.destinationName || '未填送达仓'}
                                    {' · '}
                                    {primary.driverName || '未填司机'}
                                    {' · '}
                                    {group.lineIndexes.length} 条货物
                                    {' · '}
                                    {quantityLabel ? formatBoxQty(quantityLabel, primaryPackageUnit) : '件数未填'}
                                  </span>
                                </div>
                                <div className="pacta-wb-carrier-actions">
                                  <TextAction
                                    aria-expanded={isExpanded}
                                    aria-label={isExpanded ? `收起第${vehicleIndex}车明细` : `展开第${vehicleIndex}车明细`}
                                    icon={<ChevronDown aria-hidden="true" size={14} />}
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
                                    <Button
                                      icon={<Trash2 aria-hidden="true" size={13} />}
                                      variant="danger-subtle"
                                      onClick={() => removeVehicle(group.key)}
                                    >
                                      删除车辆
                                    </Button>
                                  ) : null}
                                </div>
                              </div>

                              {isExpanded ? (
                                <div className="pacta-wb-vehicle-row__body">
                                  <div className="pacta-wb-carrier-grid">
                                    <input
                                      aria-label={`第${vehicleIndex}车车号`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="车号"
                                      type="text"
                                      value={primary.vehicleNumber}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'vehicleNumber', event.target.value)}
                                    />
                                    <input
                                      aria-label={`第${vehicleIndex}车车型`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="车型"
                                      type="text"
                                      value={primary.vehicleType}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'vehicleType', event.target.value)}
                                    />
                                    <input
                                      aria-label={`第${vehicleIndex}车司机`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="司机"
                                      type="text"
                                      value={primary.driverName}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'driverName', event.target.value)}
                                    />
                                    <input
                                      aria-label={`第${vehicleIndex}车电话`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="电话"
                                      type="tel"
                                      value={primary.driverPhone}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'driverPhone', event.target.value)}
                                    />
                                    <input
                                      aria-label={`第${vehicleIndex}车身份证`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="身份证"
                                      type="text"
                                      value={primary.driverIdCard}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'driverIdCard', event.target.value)}
                                    />
                                    <input
                                      aria-label={`第${vehicleIndex}车提货备注`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="提货备注"
                                      type="text"
                                      value={primary.pickupNotes}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'pickupNotes', event.target.value)}
                                    />
                                    <input
                                      aria-label={`第${vehicleIndex}车送达仓`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="送达仓"
                                      type="text"
                                      value={primary.receiverWarehouseName || primary.destinationName || ''}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'receiverWarehouseName', event.target.value)}
                                    />
                                    {selectableWarehouseOptions.length > 0 ? (
                                      <ChoiceSelectControl
                                        allLabel="从可用收货仓选择"
                                        ariaLabel={`第${vehicleIndex}车选择客户收货仓`}
                                        label="选择收货仓"
                                        options={selectableWarehouseOptions}
                                        selectedValues={primary.receiverWarehouseId ? [primary.receiverWarehouseId] : []}
                                        sortOptions={false}
                                        onSelectedValuesChange={(values) => {
                                          if (values[0]) selectVehicleWarehouse(primaryIndex, values[0])
                                        }}
                                      />
                                    ) : null}
                                    <input
                                      aria-label={`第${vehicleIndex}车收货人`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="收货人"
                                      type="text"
                                      value={primary.receiverName ?? ''}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'receiverName', event.target.value)}
                                    />
                                    <input
                                      aria-label={`第${vehicleIndex}车收货电话`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="收货电话"
                                      type="tel"
                                      value={primary.receiverPhone ?? ''}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'receiverPhone', event.target.value)}
                                    />
                                    <input
                                      aria-label={`第${vehicleIndex}车客户收货时间`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="客户收货时间"
                                      type="text"
                                      value={primary.customerReceivingTime ?? ''}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'customerReceivingTime', event.target.value)}
                                    />
                                    <input
                                      aria-label={`第${vehicleIndex}车收货地址`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="收货地址"
                                      type="text"
                                      value={primary.receiverAddress ?? ''}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'receiverAddress', event.target.value)}
                                    />
                                    <input
                                      aria-label={`第${vehicleIndex}车送货备注`}
                                      className="pacta-wb-input pacta-wb-input--sm"
                                      placeholder="送货备注"
                                      type="text"
                                      value={primary.deliveryNotes ?? ''}
                                      onChange={(event) => updateVehicleFields(primaryIndex, 'deliveryNotes', event.target.value)}
                                    />
                                  </div>

                                  <div className="pacta-wb-cargo-rows" role="group" aria-label={`第${vehicleIndex}车货物`}>
                                    {group.lineIndexes.map((lineIndex, cargoIndex) => {
                                      const item = draft.lineItems[lineIndex] ?? createEmptyLineItem()
                                      return (
                                        <div className="pacta-wb-cargo-row" key={lineIndex}>
                                          <span className="pacta-wb-cargo-row__idx">货物 {cargoIndex + 1}</span>
                                          <ChoiceSelectControl
                                            showEmptyOption={false}
                                            ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}产品`}
                                            label="产品"
                                            options={selectableProductOptions}
                                            selectedValues={item.productId ? [item.productId] : []}
                                            sortOptions={false}
                                            onSelectedValuesChange={(values) => updateLineItem(lineIndex, 'productId', values[0] ?? '')}
                                          />
                                          <input
                                            aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货件数`}
                                            className="pacta-wb-input pacta-wb-input--sm"
                                            placeholder="提货件数"
                                            type="text"
                                            value={item.pickupQuantity}
                                            onChange={(event) => updateLineItem(lineIndex, 'pickupQuantity', event.target.value)}
                                          />
                                          <input
                                            aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货件数`}
                                            className="pacta-wb-input pacta-wb-input--sm"
                                            placeholder="送货件数"
                                            type="text"
                                            value={item.deliveryQuantity}
                                            onChange={(event) => updateLineItem(lineIndex, 'deliveryQuantity', event.target.value)}
                                          />
                                          <input
                                            aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货吨数`}
                                            className="pacta-wb-input pacta-wb-input--sm"
                                            placeholder="提货吨数"
                                            type="text"
                                            value={item.pickupTonnage}
                                            onChange={(event) => updateLineItem(lineIndex, 'pickupTonnage', event.target.value)}
                                          />
                                          <input
                                            aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货吨数`}
                                            className="pacta-wb-input pacta-wb-input--sm"
                                            placeholder="送货吨数"
                                            type="text"
                                            value={item.deliveryTonnage}
                                            onChange={(event) => updateLineItem(lineIndex, 'deliveryTonnage', event.target.value)}
                                          />
                                          <input
                                            aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}批次`}
                                            className="pacta-wb-input pacta-wb-input--sm"
                                            placeholder="批次"
                                            type="text"
                                            value={item.batch}
                                            onChange={(event) => updateLineItem(lineIndex, 'batch', event.target.value)}
                                          />
                                          <Button
                                            aria-label="删除货物"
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
                                    <div>
                                      <TextAction icon={<Plus aria-hidden="true" size={13} />} onClick={() => addCargoToVehicle(group.key)}>
                                        添加货物
                                      </TextAction>
                                    </div>
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          )
                        })}
                      </div>
                    </>
                  )}
                </div>

                {/* Right Column: Quiet PDF Document Preview List */}
                <div className="pacta-wb-docs-col">
                  <div className="pacta-wb-field-head">
                    <span className="pacta-wb-band-title">单据 PDF 预览</span>
                    <span className="pacta-wb-field-code">共 {pdfDocEntries.length} 份盖章 PDF</span>
                  </div>
                  <div className="pacta-wb-doc-list">
                    {pdfDocEntries.map((doc) => (
                      <button
                        key={doc.key}
                        className="pacta-wb-doc-row"
                        type="button"
                        onClick={() => openPdfPreview(doc.side)}
                      >
                        <span className="pacta-wb-doc-row__left">
                          <FileText aria-hidden="true" size={15} />
                          <span className="pacta-wb-doc-row__name">{doc.name}</span>
                          <span className="pacta-wb-doc-row__meta">{doc.meta}</span>
                        </span>
                        <span className="pacta-wb-doc-row__action">预览</span>
                      </button>
                    ))}
                  </div>
                </div>
              </section>
            </div>

            {/* Optional Side-by-Side Live A4 Paper Pane */}
            {previewLayout === 'split' ? (
              <aside className="pacta-wb-split-preview" aria-label="单据实时纸面预览">
                <div className="pacta-wb-split-preview__head">
                  <SegmentedControl
                    ariaLabel="切换预览单据"
                    mode="group"
                    options={PREVIEW_DOC_TAB_OPTIONS}
                    value={activePreviewSide}
                    onChange={setActivePreviewSide}
                  />
                  <TextAction onClick={() => setPreviewLayout('modal')}>收进弹窗</TextAction>
                </div>
                <div className="pacta-wb-paper-stage">{renderDocumentPreview()}</div>
              </aside>
            ) : null}
          </div>
        </div>

        {/* On-Demand Wide A4 Landscape Preview Modal */}
        <Modal
          className="pacta-wb-pdf-modal"
          mobilePresentation="sheet"
          open={isPdfPreviewOpen}
          title="单据 PDF 预览"
          onClose={() => setIsPdfPreviewOpen(false)}
        >
          <Stack>
            <div className="pacta-wb-pdf-modal__bar">
              <SegmentedControl
                ariaLabel="弹窗切换预览单据"
                mode="group"
                options={PREVIEW_DOC_TAB_OPTIONS}
                value={activePreviewSide}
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
              disabled={!canExport || exporting || savingPending}
              icon={<Download aria-hidden="true" size={15} />}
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

        {/* Signing Settings Modal (100% preserved) */}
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
                              <IconButton
                                danger
                                label={`删除签章图层 ${layer.name}`}
                                icon={<Trash2 aria-hidden="true" size={14} />}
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

      {/* Bottom Sticky Delivery Dock (Exactly ONE primary button!) */}
      <footer className="pacta-wb-dock" role="group" aria-label="制单工具">
        <div className="pacta-wb-dock__left">
          <button
            ref={summaryTriggerRef}
            aria-expanded={isSummaryOpen}
            aria-haspopup="dialog"
            aria-label="制单检查"
            className={
              missingFields.length > 0
                ? 'pacta-wb-dock__check-trigger pacta-wb-dock__check-trigger--warn'
                : 'pacta-wb-dock__check-trigger pacta-wb-dock__check-trigger--ok'
            }
            type="button"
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
                  <span aria-label={`缺少 ${missingFields.length} 项必填信息`} role="status">
                    {missingFields.length}
                  </span>{' '}
                  项（{draftCompletionPercent}%）
                </span>
              </>
            ) : (
              <>
                <CheckCircle2 aria-hidden="true" size={15} />
                <span>制单检查通过</span>
              </>
            )}
          </button>

          <span className="pacta-wb-dock__summary">
            <strong>{dockCargoSummary.prodName}</strong>
            {' · '}
            <strong>{dockCargoSummary.qtyText}</strong>
            {' · '}
            {dockCargoSummary.routeText}
          </span>
        </div>

        <div className="pacta-wb-dock__actions">
          <Button
            icon={<Eye aria-hidden="true" size={15} />}
            variant="secondary"
            onClick={() => openPdfPreview(activePreviewSide)}
          >
            预览 PDF（{pdfDocEntries.length}）
          </Button>
          <Button
            disabled={!canSavePending || savingPending || exporting}
            icon={<ClipboardCheck aria-hidden="true" size={15} />}
            variant="secondary"
            onClick={() => void handleSavePendingOrder()}
          >
            {savingPending ? '保存中…' : editingBatch ? '更新待排车订单' : '保存待排车订单'}
          </Button>
          <Button
            disabled={!canExport || exporting || savingPending}
            icon={<Download aria-hidden="true" size={15} />}
            variant="primary"
            onClick={() => void handleExport()}
          >
            {exporting ? '导出中…' : '制单导出'}
          </Button>
        </div>
      </footer>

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
