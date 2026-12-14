import { resolvePrintableContractRef } from '@trada/formdesk-domain/contractRef'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  FilePlus2,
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
  applyVehicleKeys,
  buildRawInputForRecognition,
  compactRecognizedRawInputs,
  createEmptyRawInputs,
  groupHasRecognitionContent,
  lineHasCargoContent,
  RAW_INPUT_EXAMPLE_PLACEHOLDER,
  RAW_INPUT_TEMPLATES,
  syncProductLineInRawInput,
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
  PactaContractProductProgress,
  PactaContractSummary,
  PactaDispatchBatch,
} from '../types'

type QuickCreateEntityTarget = 'pickupServiceCompany' | 'deliveryServiceCompany' | 'upstreamCompany' | 'customer'
type FulfillmentMode = 'direct' | 'stockpile' | 'outbound' | 'transfer'
type PreviewLayout = 'modal' | 'split'
type PreviewDocTab = 'pickup' | 'delivery' | 'both'
type PasteStage = 'idle' | 'editing' | 'applied'
type DispatchMode = 'assigned' | 'pending_truck'

interface AppliedPasteReceipt {
  matchedCount: number
  totalCount: number
  highlights: string[]
}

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
  { value: 'single', label: '单车' },
  { value: 'multi', label: '多车批量' },
]

const DISPATCH_MODE_OPTIONS: ReadonlyArray<{ value: DispatchMode; label: string }> = [
  { value: 'assigned', label: '立即派车' },
  { value: 'pending_truck', label: '暂不排车（先锁量）' },
]

const ARRIVAL_OFFSET_PRESETS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 0, label: '当日' },
  { days: 1, label: '次日' },
  { days: 2, label: '+2天' },
  { days: 3, label: '+3天' },
]

interface PersistedPactaDraftSession {
  version: 1
  draft: DraftFormValues
  purchaseContractId: string
  saleContractId: string
  rawInputs: string[]
  recognitionMode: RecognitionMode
  signatureLayers: SignatureLayerState
  fulfillmentMode?: FulfillmentMode
  dispatchMode?: DispatchMode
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

function formatMobilePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (/^1\d{10}$/.test(digits)) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`
  }
  return raw.trim()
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
        <div className="pacta-wb-quota__row pacta-wb-quota__row--muted">
          <span>未选定{direction === 'purchase' ? '采购' : '销售'}合同</span>
          <span className="pacta-wb-quota__remain pacta-wb-quota__remain--muted">{MISSING_VALUE}</span>
        </div>
        <div className="pacta-wb-quota__track" aria-hidden="true" />
      </div>
    )
  }

  if (!primaryProductId) {
    return (
      <div className="pacta-wb-quota" role="status">
        <div className="pacta-wb-quota__row pacta-wb-quota__row--muted">
          <span>选定产品后实时核算合同余量</span>
          <span className="pacta-wb-quota__remain pacta-wb-quota__remain--muted">{MISSING_VALUE}</span>
        </div>
        <div className="pacta-wb-quota__track" aria-hidden="true" />
      </div>
    )
  }

  if (!progress) {
    return (
      <div className="pacta-wb-quota" role="status">
        <div className="pacta-wb-quota__row pacta-wb-quota__row--muted">
          <span>该合同未绑定当前所选产品</span>
          <span className="pacta-wb-quota__remain pacta-wb-quota__remain--muted">{MISSING_VALUE}</span>
        </div>
        <div className="pacta-wb-quota__track" aria-hidden="true" />
      </div>
    )
  }

  if (progress.isFrameworkUnlimited) {
    return (
      <div className="pacta-wb-quota" role="status">
        <div className="pacta-wb-quota__row pacta-wb-quota__row--muted">
          <span>框架不限量合同（按实履约）</span>
          <span className="pacta-wb-quota__remain pacta-wb-quota__remain--muted">{MISSING_VALUE}</span>
        </div>
        <div className="pacta-wb-quota__track" aria-hidden="true" />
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
        <div className="pacta-wb-quota__row pacta-wb-quota__row--muted">
          <span>合同总额度未定</span>
          <span className="pacta-wb-quota__remain pacta-wb-quota__remain--muted">{MISSING_VALUE}</span>
        </div>
        <div className="pacta-wb-quota__track" aria-hidden="true" />
      </div>
    )
  }

  let usedPct = 0
  let currPct = 0
  let isOver = false
  let usedText = ''
  let deltaText = ''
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
    usedText = `${verb} ${formatTonQty(used)}`
    deltaText = curr > 0 ? `本单 +${formatTonQty(curr)}` : ''
    rightText = isOver
      ? `超出 ${formatTonQty(Math.abs(remainAfter))} / ${formatTonQty(total)}`
      : `扣后余 ${formatTonQty(remainAfter, { withUnit: false })} / ${formatTonQty(total)}`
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
    usedText = `${verb} ${formatBoxQty(used, unit)}`
    deltaText = curr > 0 ? `本单 +${formatBoxQty(curr, unit)}` : ''
    rightText = isOver
      ? `超出 ${formatBoxQty(Math.abs(remainAfter), unit)} / ${formatBoxQty(total, unit)}`
      : `扣后余 ${formatBoxQty(remainAfter, '')} / ${formatBoxQty(total, unit)}`
  }

  return (
    <>
      <div className="pacta-wb-quota" role="status">
        <div className="pacta-wb-quota__row">
          <span className="pacta-wb-quota__used-text">
            {usedText}
            {deltaText ? (
              <>
                {' · '}
                <span className={isOver ? 'pacta-wb-quota__delta pacta-wb-quota__delta--over' : 'pacta-wb-quota__delta'}>
                  {deltaText}
                </span>
              </>
            ) : null}
          </span>
          <span className={isOver ? 'pacta-wb-quota__remain pacta-wb-quota__remain--over' : 'pacta-wb-quota__remain'}>
            {rightText}
          </span>
        </div>
        <div className="pacta-wb-quota__track" aria-hidden="true">
          <div className="pacta-wb-quota__seg-used" style={{ width: `${usedPct}%` }} />
          {currPct > 0 ? (
            <div
              className={
                isOver
                  ? 'pacta-wb-quota__seg-current pacta-wb-quota__seg-current--over'
                  : 'pacta-wb-quota__seg-current'
              }
              style={{ width: `${currPct}%` }}
            />
          ) : null}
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
  const [recognitionMode, setRecognitionMode] = useState<RecognitionMode>('single')
  const [pasteStage, setPasteStage] = useState<PasteStage>('idle')
  const [appliedPasteReceipt, setAppliedPasteReceipt] = useState<AppliedPasteReceipt | null>(null)
  const [expandedLineItems, setExpandedLineItems] = useState<Set<number>>(() => new Set([0]))
  const [unrecognizedItems, setUnrecognizedItems] = useState<string[]>([])
  const [signatureLayers, setSignatureLayers] = useState<SignatureLayerState>(() => createEmptySignatureLayers())
  const [selectedSignatureLayer, setSelectedSignatureLayer] = useState<SignatureLayerSelection | null>(null)
  const [activePreviewField, setActivePreviewField] = useState<string | null>(null)
  const [preferredOffsetDays, setPreferredOffsetDays] = useState<number>(DEFAULT_ARRIVAL_OFFSET_DAYS)

  const [showUpstreamParty, setShowUpstreamParty] = useState(false)
  const [showDownstreamParty, setShowDownstreamParty] = useState(false)
  const [showSplitQuantities, setShowSplitQuantities] = useState(false)
  const [expandedSplitCargoLines, setExpandedSplitCargoLines] = useState<Set<number>>(() => new Set())
  const [showReceiverDetails, setShowReceiverDetails] = useState(false)
  const [dispatchMode, setDispatchMode] = useState<DispatchMode>('assigned')
  const [isEditingVehicle, setIsEditingVehicle] = useState(true)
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

  const handleFulfillmentModeChange = (nextMode: FulfillmentMode) => {
    setFulfillmentMode(nextMode)
    if (nextMode === 'stockpile') {
      setActivePreviewSide('pickup')
    } else if (nextMode === 'outbound') {
      setActivePreviewSide('delivery')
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
      if (parsed.dispatchMode === 'pending_truck' || parsed.dispatchMode === 'assigned') {
        setDispatchMode(parsed.dispatchMode)
      }
      if (Array.isArray(parsed.rawInputs)) setRawInputs(parsed.rawInputs)
      if (parsed.recognitionMode === 'multi') setRecognitionMode('multi')
      if (parsed.signatureLayers) setSignatureLayers(parsed.signatureLayers)
      const firstLine = mergedDraft.lineItems[0]
      if (firstLine?.vehicleNumber && firstLine?.driverName) {
        setIsEditingVehicle(false)
      }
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
          setRawInputs(createEmptyRawInputs())
          setPasteStage('idle')
          setAppliedPasteReceipt(null)
          setSignatureLayers(createEmptySignatureLayers())
          setDispatchMode('assigned')
          setIsEditingVehicle(!(hydrated.draft.vehicleNumber && hydrated.draft.driverName))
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
      setRecognitionMode('single')
      setPasteStage('idle')
      setAppliedPasteReceipt(null)
      setSignatureLayers(createEmptySignatureLayers())
      setDispatchMode(launch.primaryAction === 'order' ? 'pending_truck' : 'assigned')
      setIsEditingVehicle(true)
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
    setRecognitionMode('single')
    setPasteStage('idle')
    setAppliedPasteReceipt(null)
    setSignatureLayers(createEmptySignatureLayers())
    setDispatchMode(launch.primaryAction === 'order' ? 'pending_truck' : 'assigned')
    setIsEditingVehicle(true)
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
        dispatchMode,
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
    dispatchMode,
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

  const arrivalOffsetDays =
    draft.pickupDate && draft.arrivalDate ? readArrivalOffsetDays(draft.pickupDate, draft.arrivalDate) : null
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
  const draftCompletionPercent = Math.round((Math.max(0, 12 - missingFields.length) / 12) * 100)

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

  const shipFromQuickCandidates = useMemo(
    () =>
      bootstrap.catalog.shipFromWarehouses
        .filter((w) => w.name.trim() !== draft.pickupWarehouseName.trim())
        .slice(0, 4),
    [bootstrap.catalog.shipFromWarehouses, draft.pickupWarehouseName],
  )

  const receivingQuickCandidates = useMemo(() => {
    const currentName = (draft.receiverWarehouseName || draft.destinationName).trim()
    return availableCustomerWarehouses
      .filter((w) => w.id !== draft.receiverWarehouseId && w.name.trim() !== currentName)
      .slice(0, 4)
  }, [availableCustomerWarehouses, draft.receiverWarehouseId, draft.receiverWarehouseName, draft.destinationName])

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
    [
      docBootstrap.masterData,
      selectableProductOptions,
      upstreamCompanyOptions,
      purchaseOptions,
      saleOptions,
      purchaseContracts,
      saleContracts,
    ],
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
        const offsetToKeep = arrivalOffsetDays ?? preferredOffsetDays
        next.arrivalDate = calculateArrivalDate(value, offsetToKeep)
      }
    }
    if (field === 'arrivalDate' && typeof value === 'string' && current.pickupDate && value) {
      setPreferredOffsetDays(readArrivalOffsetDays(current.pickupDate, value))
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
      updateDraftField('upstreamContractNumber', '')
      return
    }
    const upstreamEntityId = selected.counterpartyEntityIds[0] ?? ''
    const upstreamEntity = upstreamEntityId
      ? bootstrap.catalog.entities.find((e) => e.id === upstreamEntityId)
      : null
    const upstreamName = upstreamEntity?.name || selected.counterpartyEntityNames[0] || current.upstreamCompanyName
    const nextPickupSvc = selected.ownEntityIds[0] || current.pickupServiceCompanyId || ''
    const uniqueCommonProd = resolveUniqueCommonProductId(selected, effectiveSaleContract)
    const nextProductId =
      uniqueCommonProd || current.productId || selected.productProgress[0]?.productId || ''
    const defaultShipFrom = !current.pickupWarehouseName
      ? resolveDefaultShipFromWarehouse(bootstrap, selected)
      : null

    const nextLineItems = current.lineItems.map((item, idx) =>
      idx === 0 && nextProductId ? { ...item, productId: nextProductId } : item,
    )
    const next = syncDraftFromLineItems(
      {
        ...current,
        upstreamContractNumber: resolvePrintableContractRef(selected.title, selected.code),
        upstreamCompanyName: upstreamName,
        pickupServiceCompanyId: nextPickupSvc,
        serviceCompanyId: current.serviceCompanyId || nextPickupSvc,
        productId: nextProductId,
        ...(defaultShipFrom
          ? {
              pickupWarehouseName: defaultShipFrom.name,
              originName: defaultShipFrom.region || defaultShipFrom.name,
            }
          : {}),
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
      headerDefaults?.deliveryServiceEntityId ||
      selected.ownEntityIds[0] ||
      current.deliveryServiceCompanyId ||
      ''
    const uniqueCommonProd = resolveUniqueCommonProductId(purchaseContract, selected)
    const nextProductId =
      uniqueCommonProd || current.productId || selected.productProgress[0]?.productId || ''
    const customerChanged = nextCustomerId && nextCustomerId !== current.customerId
    const defaultReceiving =
      (!current.receiverWarehouseName || customerChanged) && nextCustomerId
        ? resolveDefaultReceivingWarehouse(bootstrap, nextCustomerId)
        : null

    const nextLineItems = current.lineItems.map((item, idx) =>
      idx === 0
        ? {
            ...item,
            ...(nextProductId ? { productId: nextProductId } : {}),
            ...(defaultReceiving
              ? {
                  receiverWarehouseId: defaultReceiving.id,
                  receiverWarehouseName: defaultReceiving.name,
                  destinationName: defaultReceiving.region || defaultReceiving.name,
                  receiverName: defaultReceiving.receiverName || '',
                  receiverPhone: defaultReceiving.receiverPhone || '',
                  receiverAddress: defaultReceiving.receiverAddress || '',
                }
              : {}),
          }
        : item,
    )
    const next = syncDraftFromLineItems(
      {
        ...current,
        downstreamContractNumber: resolvePrintableContractRef(selected.title, selected.code),
        customerId: nextCustomerId,
        deliveryServiceCompanyId: nextDeliverySvc,
        serviceCompanyId: current.serviceCompanyId || nextDeliverySvc,
        productId: nextProductId,
        ...(defaultReceiving
          ? {
              receiverWarehouseId: defaultReceiving.id,
              receiverWarehouseName: defaultReceiving.name,
              destinationName: defaultReceiving.region || defaultReceiving.name,
              receiverName: defaultReceiving.receiverName || '',
              receiverPhone: defaultReceiving.receiverPhone || '',
              receiverAddress: defaultReceiving.receiverAddress || '',
            }
          : {}),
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
    setIsEditingVehicle(true)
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
    setDispatchMode('assigned')
    setRecognitionMode('multi')
    setExpandedLineItems((curr) => new Set([...curr, 0, availableIndex]))
  }

  function removeVehicle(vehicleKey: string) {
    const current = latestDraftRef.current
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
    const nextMode: RecognitionMode = remainingKeys.length <= 1 ? 'single' : 'multi'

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
    latestDraftRef.current = synchronized
    setDraft(synchronized)
    setRawInputs(compactedRawInputs)
    setExpandedSplitCargoLines(new Set())
    if (nextMode === 'single') {
      setRecognitionMode('single')
      setIsEditingVehicle(true)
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

  function openPasteEditor(targetMode: RecognitionMode) {
    if (targetMode === 'multi') {
      if (recognitionMode !== 'multi') {
        const ensured = syncDraftFromLineItems(applyVehicleKeys(latestDraftRef.current, 'multi'), docBootstrap)
        latestDraftRef.current = ensured
        setDraft(ensured)
        setRecognitionMode('multi')
      }
    } else if (recognitionMode !== 'single' && vehicleGroups.length <= 1) {
      const emptyVehicleInputs = createEmptyRawInputs()
      const hasExtraRaw = recognitionVehicleGroups
        .slice(1)
        .some((g) => groupHasRecognitionContent(rawInputs, g, emptyVehicleInputs))
      if (!hasExtraRaw) {
        setRecognitionMode('single')
      }
    }
    setPasteStage('editing')
  }

  function handleCollapsePasteEditor() {
    if (recognitionMode === 'multi' && vehicleGroups.length <= 1) {
      const emptyVehicleInputs = createEmptyRawInputs()
      const hasExtraRaw = recognitionVehicleGroups
        .slice(1)
        .some((g) => groupHasRecognitionContent(rawInputs, g, emptyVehicleInputs))
      if (!hasExtraRaw) {
        setRecognitionMode('single')
      }
    }
    setPasteStage(appliedPasteReceipt ? 'applied' : 'idle')
  }

  const runRecognitionOnText = useCallback(
    (sourceRawInput: string, nextRawInputsSnapshot?: string[]) => {
      if (!sourceRawInput.trim()) {
        toast('请先粘贴派车原始文本。', 'error')
        return
      }
      const prepared = splitImplicitMultiVehiclePaste(sourceRawInput)
      const baseDraft = latestDraftRef.current
      const result = recognizeDraftFromRawInput(docBootstrap, baseDraft, prepared.text)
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
      const nextDraft = syncDraftFromLineItems(applyVehicleKeys(result.draftValues, effectiveMode), docBootstrap)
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
        setDispatchMode('assigned')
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

        if (firstItem?.vehicleNumber && firstItem?.driverName) {
          setDispatchMode('assigned')
          setIsEditingVehicle(false)
        }
      }

      setAppliedPasteReceipt({
        matchedCount: result.stats.matchedCount,
        totalCount: result.stats.recognizedCount,
        highlights,
      })
      setPasteStage('applied')
      const unmatchedCount = Math.max(result.stats.recognizedCount - result.stats.matchedCount, 0)
      toast(
        unmatchedCount > 0
          ? `已识别填入 ${result.stats.matchedCount}/${result.stats.recognizedCount} 项，另有 ${unmatchedCount} 项待核对`
          : `已识别填入 ${result.stats.matchedCount} 项`,
        'success',
      )
    },
    [docBootstrap, recognitionMode, rawInputs, recognitionVehicleGroups, primaryPackageUnit, bootstrap.catalog],
  )

  function handleRecognizeFromEditor() {
    const sourceRawInput = buildRawInputForRecognition(
      rawInputs,
      createEmptyRawInputs(),
      recognitionVehicleGroups,
      recognitionMode,
      false,
    )
    runRecognitionOnText(sourceRawInput)
  }

  function handleClearPasteAndReset() {
    setRawInputs(createEmptyRawInputs())
    setAppliedPasteReceipt(null)
    setPasteStage('idle')
  }

  // Global Cmd+V / Ctrl+V recognition when paste bar is idle and no input/modal holds focus
  useEffect(() => {
    if (pasteStage !== 'idle' || isPdfPreviewOpen || isSigningOpen || quickCreateTarget || unrecognizedItems.length > 0) {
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
  }, [pasteStage, isPdfPreviewOpen, isSigningOpen, quickCreateTarget, unrecognizedItems.length, runRecognitionOnText])

  function applyArrivalOffsetDays(days: number) {
    const clamped = Math.max(0, Math.min(30, days))
    setPreferredOffsetDays(clamped)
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
    setRecognitionMode('single')
    setPasteStage('idle')
    setAppliedPasteReceipt(null)
    setSignatureLayers(createEmptySignatureLayers())
    setDispatchMode('assigned')
    setIsEditingVehicle(true)
    setExpandedLineItems(new Set([0]))
    setExpandedSplitCargoLines(new Set())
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
    if (['提货抬头', '上游公司', '填表日期'].includes(field)) setShowUpstreamParty(true)
    if (['送货抬头', '客户', '发货日期'].includes(field)) setShowDownstreamParty(true)
    if (['收货人', '收货电话', '收货地址', '客户收货时间'].includes(field)) setShowReceiverDetails(true)
    if (['车牌号', '车型', '司机', '司机电话', '司机身份证'].includes(field)) {
      setDispatchMode('assigned')
      setIsEditingVehicle(true)
    }

    setIsSummaryOpen(false)
    window.requestAnimationFrame(() => {
      const root = formCardsRef.current ?? document
      const controls = Array.from(root.querySelectorAll<HTMLElement>('input, textarea, .choice-select-trigger'))
      const aliasMap: Record<string, string[]> = {
        合同编号: ['上游采购合同'],
        上游采购合同: ['上游采购合同'],
        提货仓: ['提货仓库', '提货仓'],
        收货仓: ['收货仓库', '入库备库仓', '调入仓库', '收货仓'],
        车牌号: ['车牌号', '第1车车号', '车号'],
        司机: ['司机姓名', '第1车司机', '司机'],
        司机电话: ['手机号', '司机电话', '第1车电话', '电话'],
        司机身份证: ['身份证号', '司机身份证号', '第1车身份证', '身份证'],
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

  function openPdfPreview(side?: PreviewDocTab) {
    const nextSide =
      side ??
      (fulfillmentMode === 'stockpile'
        ? 'pickup'
        : fulfillmentMode === 'outbound'
          ? 'delivery'
          : activePreviewSide)
    setActivePreviewSide(nextSide)
    if (previewLayout === 'split') {
      const sideLabel =
        nextSide === 'pickup'
          ? '提货委托书'
          : nextSide === 'delivery'
            ? fulfillmentMode === 'transfer'
              ? '移库调拨单'
              : '客户送货单'
            : '全部单据'
      toast(`已在右侧预览切换至${sideLabel}`, 'info')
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
  const expectedDocCount =
    (fulfillmentMode !== 'outbound' ? 1 : 0) + (fulfillmentMode !== 'stockpile' ? deliveryDocCount : 0)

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
        ? [{ value: 'delivery', label: '客户送货单' }]
        : [
            { value: 'pickup', label: '提货委托书' },
            { value: 'delivery', label: fulfillmentMode === 'transfer' ? '移库调拨单' : '客户送货单' },
            { value: 'both', label: '全部' },
          ]

  const receiverContactSummary = [
    draft.receiverName,
    draft.receiverPhone ? formatMobilePhone(draft.receiverPhone) : '',
    draft.receiverAddress,
    draft.customerReceivingTime ? `收货时间 ${draft.customerReceivingTime}` : '',
  ]
    .filter(Boolean)
    .join(' · ')

  const hasAnyPrimaryVehicleInfo = Boolean(
    primaryItem.vehicleNumber ||
      primaryItem.vehicleType ||
      primaryItem.driverName ||
      primaryItem.driverPhone ||
      primaryItem.driverIdCard ||
      primaryItem.pickupNotes,
  )

  const primaryVehicleSummaryParts = [
    primaryItem.vehicleType,
    primaryItem.driverName,
    primaryItem.driverPhone ? formatMobilePhone(primaryItem.driverPhone) : '',
    primaryItem.driverIdCard ? '身份证已录' : '',
    primaryItem.pickupNotes,
  ].filter(Boolean)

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
  const lastFilledRawSlot = rawInputs.reduce((max, val, idx) => (val.trim() ? idx : max), -1)
  const visibleMultiPasteSlots = Math.min(
    DOCUMENT_DETAIL_LINE_COUNT,
    Math.max(vehicleGroups.length + 1, lastFilledRawSlot + 2, 2),
  )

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
                onChange={handleFulfillmentModeChange}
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
                  <strong>{dealAttributionLabel}</strong>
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
              <Button onClick={() => setIsSigningOpen(true)}>签章设置</Button>
            </div>
          </header>

          {/* Main 3-Card Workspace + Optional Split Live A4 Paper Pane */}
          <div className={previewLayout === 'split' ? 'pacta-wb-workspace pacta-wb-workspace--split' : 'pacta-wb-workspace'}>
            <div className="pacta-wb-cards" ref={formCardsRef}>
              {/* Top Slim Paste Strip (3-state machine: idle | editing | applied) */}
              <section
                aria-label="粘贴识别"
                className={
                  pasteStage === 'editing'
                    ? 'pacta-wb-paste pacta-wb-paste--editing'
                    : pasteStage === 'applied'
                      ? 'pacta-wb-paste pacta-wb-paste--slim pacta-wb-paste--applied'
                      : 'pacta-wb-paste pacta-wb-paste--slim'
                }
              >
                {pasteStage === 'idle' ? (
                  <>
                    <div className="pacta-wb-paste__lead">
                      <strong>粘贴微信派车信息自动填单</strong>
                      <span className="pacta-wb-paste__hint">
                        在页面空白处按 <kbd className="pacta-wb-kbd">⌘V</kbd> / <kbd className="pacta-wb-kbd">Ctrl+V</kbd> 直接识别
                      </span>
                    </div>
                    <div className="pacta-wb-paste__actions">
                      <button
                        className="pacta-wb-paste-btn"
                        type="button"
                        onClick={() => openPasteEditor('single')}
                      >
                        单车粘贴
                      </button>
                      <span aria-hidden="true" className="pacta-wb-paste__sep">·</span>
                      <button
                        className="pacta-wb-paste-btn"
                        type="button"
                        onClick={() => openPasteEditor('multi')}
                      >
                        多车粘贴
                      </button>
                      <span aria-hidden="true" className="pacta-wb-paste__sep">·</span>
                      <button
                        className={
                          templateCopied
                            ? 'pacta-wb-paste-btn pacta-wb-paste-btn--copied'
                            : 'pacta-wb-paste-btn'
                        }
                        type="button"
                        onClick={() => void handleCopyTemplate()}
                      >
                        {templateCopied ? '已复制模板' : '复制模板'}
                      </button>
                    </div>
                  </>
                ) : pasteStage === 'applied' && appliedPasteReceipt ? (
                  <>
                    <div className="pacta-wb-paste__lead" role="status">
                      <strong>已从粘贴文本填入 {appliedPasteReceipt.matchedCount} 项</strong>
                      {appliedPasteReceipt.highlights.length > 0 ? (
                        <span>（{appliedPasteReceipt.highlights.join(' · ')}）</span>
                      ) : null}
                    </div>
                    <div className="pacta-wb-paste__actions">
                      <button
                        className="pacta-wb-paste-btn"
                        type="button"
                        onClick={() => setPasteStage('editing')}
                      >
                        查看原文
                      </button>
                      <span aria-hidden="true" className="pacta-wb-paste__sep">·</span>
                      <button
                        className="pacta-wb-paste-btn"
                        type="button"
                        onClick={handleClearPasteAndReset}
                      >
                        清空重填
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="pacta-wb-paste__head">
                      <div className="pacta-wb-paste__head-left">
                        <span className="pacta-wb-section-title">粘贴识别</span>
                        <SegmentedControl
                          ariaLabel="车辆识别模式"
                          mode="group"
                          options={RECOGNITION_MODE_OPTIONS}
                          value={recognitionMode}
                          onChange={handleRecognitionModeChange}
                        />
                      </div>
                      <div className="pacta-wb-paste__actions">
                        <button
                          className={
                            templateCopied
                              ? 'pacta-wb-paste-btn pacta-wb-paste-btn--copied'
                              : 'pacta-wb-paste-btn'
                          }
                          type="button"
                          onClick={() => void handleCopyTemplate()}
                        >
                          {templateCopied ? '已复制模板' : '复制模板'}
                        </button>
                        <span aria-hidden="true" className="pacta-wb-paste__sep">·</span>
                        <button
                          className="pacta-wb-paste-btn"
                          type="button"
                          onClick={handleCollapsePasteEditor}
                        >
                          收起
                        </button>
                      </div>
                    </div>

                    {recognitionMode === 'single' ? (
                      <TextAreaControl
                        aria-label="原文识别"
                        className="pacta-wb-raw-textarea"
                        placeholder="粘贴派车原文（自动识别提货日期、起止仓库、产品、箱数/吨数、批次、车牌、司机电话与身份证）"
                        rows={3}
                        value={rawInputs[0] ?? ''}
                        onChange={(event) =>
                          setRawInputs((curr) => curr.map((item, idx) => (idx === 0 ? event.target.value : item)))
                        }
                      />
                    ) : (
                      <div className="pacta-wb-paste-multi">
                        {recognitionVehicleGroups.slice(0, visibleMultiPasteSlots).map((group, vehicleOffset) => {
                          const vehicleIndex = vehicleOffset + 1
                          const primaryLineIndex = group.lineIndexes[0] ?? vehicleOffset
                          return (
                            <div className="pacta-wb-paste-multi__group" key={group.key}>
                              <div className="pacta-wb-paste-multi__head">
                                <strong>第{vehicleIndex}车</strong>
                                <span>{group.isPlaceholder ? '待粘贴车辆信息' : `${group.lineIndexes.length} 条货物`}</span>
                              </div>
                              <TextAreaControl
                                aria-label={`第${vehicleIndex}车原文识别`}
                                className="pacta-wb-raw-textarea"
                                placeholder={RAW_INPUT_EXAMPLE_PLACEHOLDER}
                                rows={4}
                                value={rawInputs[primaryLineIndex] ?? ''}
                                onChange={(event) =>
                                  setRawInputs((curr) =>
                                    curr.map((item, idx) => (idx === primaryLineIndex ? event.target.value : item)),
                                  )
                                }
                              />
                            </div>
                          )
                        })}
                      </div>
                    )}

                    <div className="pacta-wb-paste__footer">
                      <Button variant="secondary" onClick={handleRecognizeFromEditor}>
                        填入表单
                      </Button>
                    </div>
                  </>
                )}
              </section>

              {/* Card 1: Contract Attribution & Separate Two-Tier Quota Meter */}
              <section className="pacta-wb-card" aria-label="合同与额度归属">
                <div className="pacta-wb-contracts-grid">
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
                        {purchaseContract?.code || (fulfillmentMode === 'outbound' ? '备库池核算' : MISSING_VALUE)}
                      </span>
                    </div>

                    <ChoiceSelectControl
                      allLabel="请选择上游采购合同"
                      ariaLabel="上游采购合同"
                      invalid={Boolean(hasMissingField('上游采购合同') || hasMissingField('合同编号'))}
                      label="上游采购合同"
                      options={purchaseOptions.map((o) => ({ value: o.value, label: o.label, group: o.group }))}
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
                        我方抬头：{pickupServiceCompany ? pickupServiceCompany.name : MISSING_VALUE}
                        {hasMissingField('提货抬头') || hasMissingField('上游公司') ? (
                          <span className="pacta-wb-meta-caption__warn">（待补）</span>
                        ) : null}
                      </span>
                      <TextAction onClick={() => setShowUpstreamParty((prev) => !prev)}>
                        {showUpstreamParty ? '收起' : '更改'}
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
                    <div className="pacta-wb-contract-col">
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
                        <TextAction onClick={() => handleFulfillmentModeChange('direct')}>关联销售合同</TextAction>
                      </div>
                      <div className="pacta-wb-quota" role="status">
                        <div className="pacta-wb-quota__row pacta-wb-quota__row--muted">
                          <span>不扣减下游销售合同余量</span>
                          <span className="pacta-wb-quota__remain pacta-wb-quota__remain--muted">{MISSING_VALUE}</span>
                        </div>
                        <div className="pacta-wb-quota__track" aria-hidden="true" />
                      </div>
                      <div className="pacta-wb-meta-caption">
                        <span className="pacta-wb-meta-caption__text">
                          我方抬头：{deliveryServiceCompany ? deliveryServiceCompany.name : MISSING_VALUE}
                        </span>
                        <TextAction onClick={() => setShowDownstreamParty((prev) => !prev)}>
                          {showDownstreamParty ? '收起' : '更改'}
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
                        options={saleOptions.map((o) => ({ value: o.value, label: o.label, group: o.group }))}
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
                          我方抬头：{deliveryServiceCompany ? deliveryServiceCompany.name : MISSING_VALUE}
                          {hasMissingField('送货抬头') || hasMissingField('客户') ? (
                            <span className="pacta-wb-meta-caption__warn">（待补）</span>
                          ) : null}
                        </span>
                        <TextAction onClick={() => setShowDownstreamParty((prev) => !prev)}>
                          {showDownstreamParty ? '收起' : '更改'}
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
                </div>
              </section>

              {/* Card 2: Cargo Quantities & Pickup / Delivery Route */}
              <section className="pacta-wb-card" aria-label="货品数量与提送路线">
                <div className="pacta-wb-cargo-grid">
                  <div className="pacta-wb-cargo-col">
                    <div className="pacta-wb-product-batch">
                      <div className="pacta-wb-field-col">
                        <div className="pacta-wb-field-head">
                          <span className="pacta-wb-field-label">产品名称</span>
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
                          <span className="pacta-wb-field-label">发运数量</span>
                          {primaryIsWholeBox === false && primaryExactBoxes !== null ? (
                            <span className="pacta-wb-status-warn">
                              <AlertCircle aria-hidden="true" size={13} />
                              <span>
                                非整{primaryPackageUnit} · 折合 {formatDecimal(primaryExactBoxes, { scale: 1 })} {primaryPackageUnit}
                              </span>
                            </span>
                          ) : (
                            <span className="pacta-wb-field-code">{specCaption}</span>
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
                            <ArrowLeftRight size={14} />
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
                          {quickTruckPresets.map((preset) => (
                            <button
                              key={preset.boxes}
                              aria-pressed={parsedPrimaryBoxes === preset.boxes}
                              className="pacta-wb-choice-chip"
                              type="button"
                              onClick={() => handlePrimaryBoxChange(String(preset.boxes))}
                            >
                              {formatTonQty(preset.tons)}
                            </button>
                          ))}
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
                            <span>请在下方承运派车区分别维护每辆车的货物行与数量</span>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="pacta-wb-card-divider" aria-hidden="true" />

                {/* Lower Row: Pickup Warehouse & Date | Delivery Warehouse & Arrival Date */}
                <div className="pacta-wb-route-grid">
                  <div className="pacta-wb-route-col">
                    <div className="pacta-wb-wh-date-row">
                      <div className="pacta-wb-field-col">
                        <div className="pacta-wb-field-head">
                          <label className="pacta-wb-field-label" htmlFor="pacta-wb-pickup-wh">
                            提货仓库
                          </label>
                        </div>
                        <input
                          aria-label="提货仓库"
                          className={
                            hasMissingField('提货仓')
                              ? 'pacta-wb-input pacta-wb-input--missing'
                              : 'pacta-wb-input'
                          }
                          id="pacta-wb-pickup-wh"
                          placeholder="输入或点选发货大仓"
                          type="text"
                          value={draft.pickupWarehouseName}
                          onChange={(event) => updateDraftField('pickupWarehouseName', event.target.value)}
                        />
                      </div>

                      <div className="pacta-wb-field-col">
                        <div className="pacta-wb-field-head">
                          <label className="pacta-wb-field-label" htmlFor="pacta-wb-pickup-date">
                            提货日期
                          </label>
                        </div>
                        <DateInput
                          ariaInvalid={Boolean(hasMissingField('提货日期'))}
                          ariaLabel="提货日期"
                          className="pacta-wb-date-control"
                          id="pacta-wb-pickup-date"
                          value={draft.pickupDate}
                          onChange={(value) => updateDraftField('pickupDate', value)}
                        />
                      </div>
                    </div>

                    {shipFromQuickCandidates.length > 0 || selectableShipFromOptions.length > 5 ? (
                      <div className="pacta-wb-chip-row" role="group" aria-label="常用提货仓">
                        {shipFromQuickCandidates.map((wh) => (
                          <button
                            key={wh.id}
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
                              allLabel="更多发货大仓"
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

                  <div className="pacta-wb-route-col">
                    <div className="pacta-wb-wh-arrival-row">
                      <div className="pacta-wb-field-col">
                        <div className="pacta-wb-field-head">
                          <label className="pacta-wb-field-label" htmlFor="pacta-wb-receiver-wh">
                            {fulfillmentMode === 'stockpile'
                              ? '入库备库仓'
                              : fulfillmentMode === 'transfer'
                                ? '调入仓库'
                                : '收货仓库'}
                          </label>
                        </div>
                        <input
                          aria-label={
                            fulfillmentMode === 'stockpile'
                              ? '入库备库仓'
                              : fulfillmentMode === 'transfer'
                                ? '调入仓库'
                                : '收货仓库'
                          }
                          className={
                            hasMissingField('收货仓')
                              ? 'pacta-wb-input pacta-wb-input--missing'
                              : 'pacta-wb-input'
                          }
                          id="pacta-wb-receiver-wh"
                          placeholder="输入或点选收货仓"
                          type="text"
                          value={draft.receiverWarehouseName || draft.destinationName}
                          onChange={(event) => updateDraftField('receiverWarehouseName', event.target.value)}
                        />
                      </div>

                      <div className="pacta-wb-field-col">
                        <div className="pacta-wb-field-head">
                          <label className="pacta-wb-field-label" htmlFor="pacta-wb-arrival-date">
                            到货日期
                          </label>
                          <div className="pacta-wb-offset-chips" role="group" aria-label="快捷到货天数">
                            {ARRIVAL_OFFSET_PRESETS.map((preset) => (
                              <button
                                key={preset.days}
                                aria-pressed={arrivalOffsetDays === preset.days}
                                className="pacta-wb-choice-chip pacta-wb-choice-chip--xs"
                                type="button"
                                onClick={() => applyArrivalOffsetDays(preset.days)}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <DateInput
                          ariaInvalid={Boolean(hasMissingField('到货日期'))}
                          ariaLabel="到货日期"
                          className="pacta-wb-date-control"
                          id="pacta-wb-arrival-date"
                          value={draft.arrivalDate}
                          onChange={(value) => updateDraftField('arrivalDate', value)}
                        />
                      </div>
                    </div>

                    {receivingQuickCandidates.length > 0 || selectableWarehouseOptions.length > 5 ? (
                      <div className="pacta-wb-chip-row" role="group" aria-label="常用收货仓">
                        {receivingQuickCandidates.map((wh) => (
                          <button
                            key={wh.id}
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
                              allLabel="更多收货仓"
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
                        {showReceiverDetails ? '收起' : '编辑'}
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
                </div>
              </section>

              {/* Card 3: Carrier Dispatch (dispatchMode: assigned | pending_truck) */}
              <section className="pacta-wb-card" aria-label="承运派车">
                <div className="pacta-wb-carrier-head">
                  <div className="pacta-wb-carrier-head__left">
                    <span className="pacta-wb-section-title">
                      {recognitionMode === 'multi' ? `承运派车（共 ${vehicleGroups.length} 车）` : '承运派车'}
                    </span>
                    <SegmentedControl
                      ariaLabel="排车方式"
                      mode="group"
                      options={DISPATCH_MODE_OPTIONS}
                      value={dispatchMode}
                      onChange={setDispatchMode}
                    />
                  </div>

                  {dispatchMode === 'assigned' ? (
                    <div className="pacta-wb-carrier-head__right">
                      {recognitionMode === 'single' ? (
                        <>
                          {isEditingVehicle ? (
                            hasAnyPrimaryVehicleInfo ? (
                              <TextAction onClick={() => setIsEditingVehicle(false)}>收起</TextAction>
                            ) : null
                          ) : (
                            <TextAction onClick={() => setIsEditingVehicle(true)}>编辑</TextAction>
                          )}
                          {hasAnyPrimaryVehicleInfo ? (
                            <TextAction onClick={clearPrimaryVehicle}>清空</TextAction>
                          ) : null}
                        </>
                      ) : vehicleGroups.length <= 1 ? (
                        <TextAction onClick={() => handleRecognitionModeChange('single')}>切回单车</TextAction>
                      ) : null}
                      <button
                        className="pacta-wb-paste-btn pacta-wb-paste-btn--accent"
                        disabled={!canAddVehicle}
                        title={
                          isAtMaxVehicles
                            ? `最多支持 ${DOCUMENT_DETAIL_LINE_COUNT} 辆车`
                            : !hasFreeLineSlot
                              ? `最多可维护 ${DOCUMENT_DETAIL_LINE_COUNT} 条货物/车辆行`
                              : '添加车辆，切换一单多车'
                        }
                        type="button"
                        onClick={addVehicle}
                      >
                        {isAtMaxVehicles ? `已达 ${DOCUMENT_DETAIL_LINE_COUNT} 车上限` : '+ 添加车辆'}
                      </button>
                    </div>
                  ) : null}
                </div>

                {dispatchMode === 'pending_truck' ? (
                  <p className="pacta-wb-carrier-notice" role="status">
                    暂未指派车辆，保存后进入订单管理「待排车」队列
                  </p>
                ) : recognitionMode === 'single' ? (
                  isEditingVehicle ? (
                    <div className="pacta-wb-carrier-grid">
                      <div className="pacta-wb-field-col">
                        <label className="pacta-wb-field-label" htmlFor="pacta-wb-vehicle-number">
                          车牌号
                        </label>
                        <input
                          aria-label="车牌号"
                          className={
                            hasMissingField('车牌号')
                              ? 'pacta-wb-input pacta-wb-input--sm pacta-wb-input--missing'
                              : 'pacta-wb-input pacta-wb-input--sm'
                          }
                          id="pacta-wb-vehicle-number"
                          placeholder="如 豫J27921"
                          type="text"
                          value={primaryItem.vehicleNumber}
                          onChange={(event) => updateVehicleFields(0, 'vehicleNumber', event.target.value)}
                        />
                      </div>
                      <div className="pacta-wb-field-col">
                        <label className="pacta-wb-field-label" htmlFor="pacta-wb-vehicle-type">
                          车型
                        </label>
                        <input
                          aria-label="车型"
                          className="pacta-wb-input pacta-wb-input--sm"
                          id="pacta-wb-vehicle-type"
                          placeholder="如 17.5米挂车"
                          type="text"
                          value={primaryItem.vehicleType}
                          onChange={(event) => updateVehicleFields(0, 'vehicleType', event.target.value)}
                        />
                      </div>
                      <div className="pacta-wb-field-col">
                        <label className="pacta-wb-field-label" htmlFor="pacta-wb-driver-name">
                          司机姓名
                        </label>
                        <input
                          aria-label="司机姓名"
                          className={
                            hasMissingField('司机')
                              ? 'pacta-wb-input pacta-wb-input--sm pacta-wb-input--missing'
                              : 'pacta-wb-input pacta-wb-input--sm'
                          }
                          id="pacta-wb-driver-name"
                          placeholder="司机姓名"
                          type="text"
                          value={primaryItem.driverName}
                          onChange={(event) => updateVehicleFields(0, 'driverName', event.target.value)}
                        />
                      </div>
                      <div className="pacta-wb-field-col">
                        <label className="pacta-wb-field-label" htmlFor="pacta-wb-driver-phone">
                          手机号
                        </label>
                        <input
                          aria-label="手机号"
                          className="pacta-wb-input pacta-wb-input--sm"
                          id="pacta-wb-driver-phone"
                          placeholder="司机联系电话"
                          type="tel"
                          value={primaryItem.driverPhone}
                          onChange={(event) => updateVehicleFields(0, 'driverPhone', event.target.value)}
                        />
                      </div>
                      <div className="pacta-wb-field-col">
                        <label className="pacta-wb-field-label" htmlFor="pacta-wb-driver-id">
                          身份证号
                        </label>
                        <input
                          aria-label="身份证号"
                          className="pacta-wb-input pacta-wb-input--sm"
                          id="pacta-wb-driver-id"
                          placeholder="18 位身份证号"
                          type="text"
                          value={primaryItem.driverIdCard}
                          onChange={(event) => updateVehicleFields(0, 'driverIdCard', event.target.value)}
                        />
                      </div>
                      <div className="pacta-wb-field-col">
                        <label className="pacta-wb-field-label" htmlFor="pacta-wb-pickup-notes">
                          随车备注
                        </label>
                        <input
                          aria-label="随车备注"
                          className="pacta-wb-input pacta-wb-input--sm"
                          id="pacta-wb-pickup-notes"
                          placeholder="如 随货 COA"
                          type="text"
                          value={primaryItem.pickupNotes}
                          onChange={(event) => updateVehicleFields(0, 'pickupNotes', event.target.value)}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="pacta-wb-carrier-summary-line">
                      <strong>{primaryItem.vehicleNumber || MISSING_VALUE}</strong>
                      {primaryVehicleSummaryParts.length > 0 ? (
                        <span className="pacta-wb-carrier-summary-line__muted">
                          · {primaryVehicleSummaryParts.join(' · ')}
                        </span>
                      ) : null}
                    </div>
                  )
                ) : (
                  <div className="pacta-wb-multi-vehicles">
                    {vehicleGroups.map((group, vehicleOffset) => {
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
                      const vehicleWarehouseCandidates = availableCustomerWarehouses
                        .filter(
                          (w) =>
                            w.id !== primary.receiverWarehouseId &&
                            w.name.trim() !== (primary.receiverWarehouseName || primary.destinationName || '').trim(),
                        )
                        .slice(0, 3)

                      return (
                        <div className="pacta-wb-vehicle-row" key={group.key}>
                          <div className="pacta-wb-vehicle-row__head">
                            <div className="pacta-wb-carrier-summary-line">
                              <strong>第{vehicleIndex}车</strong>
                              {isExpanded ? (
                                vehicleQtyParts.length > 0 ? (
                                  <span className="pacta-wb-carrier-summary-line__muted">
                                    · {vehicleQtyParts.join(' / ')}
                                  </span>
                                ) : null
                              ) : (
                                <span className="pacta-wb-carrier-summary-line__muted">
                                  · {primary.vehicleNumber || '待填车号'}
                                  {' · '}
                                  {primary.driverName || '待填司机'}
                                  {vehicleQtyParts.length > 0 ? ` · ${vehicleQtyParts.join(' / ')}` : ''}
                                  {primary.receiverWarehouseName || primary.destinationName
                                    ? ` · ${primary.receiverWarehouseName || primary.destinationName}`
                                    : ''}
                                </span>
                              )}
                            </div>
                            <div className="pacta-wb-carrier-head__right">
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
                            <div className="pacta-wb-vehicle-row__body">
                              <div className="pacta-wb-carrier-grid">
                                <div className="pacta-wb-field-col">
                                  <span className="pacta-wb-field-label">车牌号</span>
                                  <input
                                    aria-label={`第${vehicleIndex}车车号`}
                                    className="pacta-wb-input pacta-wb-input--sm"
                                    placeholder="如 豫J27921"
                                    type="text"
                                    value={primary.vehicleNumber}
                                    onChange={(event) => updateVehicleFields(primaryIndex, 'vehicleNumber', event.target.value)}
                                  />
                                </div>
                                <div className="pacta-wb-field-col">
                                  <span className="pacta-wb-field-label">车型</span>
                                  <input
                                    aria-label={`第${vehicleIndex}车车型`}
                                    className="pacta-wb-input pacta-wb-input--sm"
                                    placeholder="如 17.5米挂车"
                                    type="text"
                                    value={primary.vehicleType}
                                    onChange={(event) => updateVehicleFields(primaryIndex, 'vehicleType', event.target.value)}
                                  />
                                </div>
                                <div className="pacta-wb-field-col">
                                  <span className="pacta-wb-field-label">司机姓名</span>
                                  <input
                                    aria-label={`第${vehicleIndex}车司机`}
                                    className="pacta-wb-input pacta-wb-input--sm"
                                    placeholder="司机姓名"
                                    type="text"
                                    value={primary.driverName}
                                    onChange={(event) => updateVehicleFields(primaryIndex, 'driverName', event.target.value)}
                                  />
                                </div>
                                <div className="pacta-wb-field-col">
                                  <span className="pacta-wb-field-label">手机号</span>
                                  <input
                                    aria-label={`第${vehicleIndex}车电话`}
                                    className="pacta-wb-input pacta-wb-input--sm"
                                    placeholder="司机联系电话"
                                    type="tel"
                                    value={primary.driverPhone}
                                    onChange={(event) => updateVehicleFields(primaryIndex, 'driverPhone', event.target.value)}
                                  />
                                </div>
                                <div className="pacta-wb-field-col">
                                  <span className="pacta-wb-field-label">身份证号</span>
                                  <input
                                    aria-label={`第${vehicleIndex}车身份证`}
                                    className="pacta-wb-input pacta-wb-input--sm"
                                    placeholder="18 位身份证号"
                                    type="text"
                                    value={primary.driverIdCard}
                                    onChange={(event) => updateVehicleFields(primaryIndex, 'driverIdCard', event.target.value)}
                                  />
                                </div>
                                <div className="pacta-wb-field-col">
                                  <span className="pacta-wb-field-label">送达仓</span>
                                  <input
                                    aria-label={`第${vehicleIndex}车送达仓`}
                                    className="pacta-wb-input pacta-wb-input--sm"
                                    placeholder="输入或点选送达仓"
                                    type="text"
                                    value={primary.receiverWarehouseName || primary.destinationName}
                                    onChange={(event) => updateVehicleFields(primaryIndex, 'receiverWarehouseName', event.target.value)}
                                  />
                                </div>
                              </div>

                              {vehicleWarehouseCandidates.length > 0 ? (
                                <div className="pacta-wb-chip-row" role="group" aria-label={`第${vehicleIndex}车快捷送达仓`}>
                                  {vehicleWarehouseCandidates.map((wh) => (
                                    <button
                                      key={wh.id}
                                      className="pacta-wb-choice-chip pacta-wb-choice-chip--xs"
                                      type="button"
                                      onClick={() => selectVehicleWarehouse(primaryIndex, wh.id)}
                                    >
                                      {wh.name}
                                    </button>
                                  ))}
                                </div>
                              ) : null}

                              <div className="pacta-wb-vehicle-cargos" role="group" aria-label={`第${vehicleIndex}车货物`}>
                                {group.lineIndexes.map((lineIndex, cargoIndex) => {
                                  const item = draft.lineItems[lineIndex] ?? createEmptyLineItem()
                                  const lineProduct =
                                    bootstrap.catalog.products.find((p) => p.id === (item.productId || primaryProductId)) ?? null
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
                                            showEmptyOption={false}
                                            ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}产品`}
                                            label="产品"
                                            options={selectableProductOptions}
                                            selectedValues={item.productId ? [item.productId] : []}
                                            sortOptions={false}
                                            onSelectedValuesChange={(values) => updateLineItem(lineIndex, 'productId', values[0] ?? '')}
                                          />
                                        </div>
                                        <div className="pacta-wb-field-col">
                                          <span className="pacta-wb-field-label">吨数</span>
                                          <div className="pacta-wb-metric-box pacta-wb-metric-box--sm">
                                            <input
                                              aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货吨数`}
                                              inputMode="decimal"
                                              placeholder="0"
                                              type="text"
                                              value={lineTonDisplay}
                                              onChange={(event) => handleLineTonnageChange(lineIndex, event.target.value)}
                                            />
                                            <span className="pacta-wb-metric-unit">吨</span>
                                          </div>
                                        </div>
                                        <div className="pacta-wb-field-col">
                                          <span className="pacta-wb-field-label">箱数</span>
                                          <div className="pacta-wb-metric-box pacta-wb-metric-box--sm">
                                            <input
                                              aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货件数`}
                                              inputMode="numeric"
                                              placeholder="0"
                                              type="text"
                                              value={item.pickupQuantity}
                                              onChange={(event) => handleLineBoxChange(lineIndex, event.target.value)}
                                            />
                                            <span className="pacta-wb-metric-unit">{lineUnit}</span>
                                          </div>
                                        </div>
                                        <div className="pacta-wb-field-col">
                                          <span className="pacta-wb-field-label">生产批次</span>
                                          <input
                                            aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}批次`}
                                            className="pacta-wb-input pacta-wb-input--sm"
                                            placeholder="如 20261201"
                                            type="text"
                                            value={item.batch}
                                            onChange={(event) => updateLineItem(lineIndex, 'batch', event.target.value)}
                                          />
                                        </div>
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
                                          <div className="pacta-wb-field-col">
                                            <span className="pacta-wb-field-label">送货件数</span>
                                            <input
                                              aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货件数`}
                                              className="pacta-wb-input pacta-wb-input--sm"
                                              placeholder="送货件数"
                                              type="text"
                                              value={item.deliveryQuantity}
                                              onChange={(event) => updateLineItem(lineIndex, 'deliveryQuantity', event.target.value)}
                                            />
                                          </div>
                                          <div className="pacta-wb-field-col">
                                            <span className="pacta-wb-field-label">送货吨数</span>
                                            <input
                                              aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货吨数`}
                                              className="pacta-wb-input pacta-wb-input--sm"
                                              placeholder="送货吨数"
                                              type="text"
                                              value={item.deliveryTonnage}
                                              onChange={(event) => updateLineItem(lineIndex, 'deliveryTonnage', event.target.value)}
                                            />
                                          </div>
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
                                    {group.lineIndexes.some((idx) => expandedSplitCargoLines.has(idx)) ? '收起提送分项' : '提送分项微调'}
                                  </TextAction>
                                </div>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </div>

            {/* Optional Side-by-Side Live A4 Paper Pane */}
            {previewLayout === 'split' ? (
              <aside className="pacta-wb-split-preview" aria-label="单据实时纸面预览">
                <div className="pacta-wb-split-preview__head">
                  <SegmentedControl
                    ariaLabel="切换预览单据"
                    mode="group"
                    options={previewDocTabOptions}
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
                options={previewDocTabOptions}
                value={activePreviewSide}
                onChange={setActivePreviewSide}
              />
              <div className="pacta-wb-pdf-modal__bar-right">
                <span className="pacta-wb-pdf-modal__tip">
                  点击纸面字段可直接微调，支持拖动公章与签名图层
                </span>
                <TextAction
                  onClick={() => {
                    setIsPdfPreviewOpen(false)
                    setPreviewLayout('split')
                  }}
                >
                  切至并排预览
                </TextAction>
              </div>
            </div>
            <div className="pacta-wb-pdf-modal__stage">{renderDocumentPreview(true)}</div>
          </Stack>
          <ModalActions>
            <Button variant="secondary" onClick={() => setIsPdfPreviewOpen(false)}>
              返回表单
            </Button>
            <Button
              disabled={!canExport || exporting || savingPending}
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

      {/* Bottom Sticky Delivery Dock: Pure-text actions, strictly ONE primary button */}
      <footer className="pacta-wb-dock" role="group" aria-label="制单工具">
        <div className="pacta-wb-dock__left">
          <button
            ref={summaryTriggerRef}
            aria-expanded={isSummaryOpen}
            aria-haspopup="dialog"
            aria-label="制单检查"
            className={
              missingFields.length > 0 && dispatchMode === 'assigned'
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
            {dispatchMode === 'pending_truck' ? (
              <>
                <CheckCircle2 aria-hidden="true" size={14} />
                <span>{canSavePending ? '可存待排车' : '待补货量'}</span>
              </>
            ) : missingFields.length > 0 ? (
              <>
                <AlertCircle aria-hidden="true" size={14} />
                <span>
                  待补{' '}
                  <span aria-label={`缺少 ${missingFields.length} 项必填信息`} role="status">
                    {missingFields.length}
                  </span>{' '}
                  项
                </span>
              </>
            ) : (
              <>
                <CheckCircle2 aria-hidden="true" size={14} />
                <span>就绪</span>
              </>
            )}
          </button>

          <span className="pacta-wb-dock__summary">
            将生成：<strong>{expectedDocNames.join('、')}</strong>（{stampSummary}）
            {dockCargoHint ? ` · ${dockCargoHint}` : ''}
          </span>
        </div>

        <div className="pacta-wb-dock__actions">
          <Button variant="secondary" onClick={() => openPdfPreview()}>
            预览单据 ({expectedDocCount})
          </Button>
          {dispatchMode === 'pending_truck' ? (
            <Button
              disabled={!canSavePending || savingPending || exporting}
              variant="primary"
              onClick={() => void handleSavePendingOrder()}
            >
              {savingPending ? '保存中…' : editingBatch ? '更新待排车订单' : '保存待排车订单'}
            </Button>
          ) : (
            <>
              <Button
                disabled={!canSavePending || savingPending || exporting}
                variant="secondary"
                onClick={() => void handleSavePendingOrder()}
              >
                {savingPending ? '保存中…' : editingBatch ? '更新待排车' : '存为待排车'}
              </Button>
              <Button
                disabled={!canExport || exporting || savingPending}
                variant="primary"
                onClick={() => void handleExport()}
              >
                {exporting ? '导出中…' : '制单并导出'}
              </Button>
            </>
          )}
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
