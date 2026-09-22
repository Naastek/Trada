import { observeFolioCatalog } from '../../components/observeFolioCatalog'
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ChevronDown, Copy, Download, FileText, Minus, Plus, Signature, Trash2 } from "lucide-react"
import { normalizeBatchText } from "@trada/formdesk-domain/intake"
import { Button } from "@trada/ui/controls"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { FloatingAction, FloatingPopover, FloatingToolbar } from "@trada/ui/floating"
import { Modal, ModalActions, Page } from "@trada/ui/surfaces"
import { EmptyState, ErrorState } from "@trada/ui/states"
import { CheckboxField } from "@trada/ui/checkbox"
import { Field as TextField, FilterGrid, SelectField } from "@trada/ui/form"
import type { ToastTone } from "@trada/ui/toast"
import { recognizeDraftFromRawInput } from "../../../shared/autoFill"
import { applyCustomerServiceCompanyDefaults, calculateArrivalDate, createBlankDraftValues, createEmptyLineItem, DEFAULT_ARRIVAL_OFFSET_DAYS, draftRequiresContract, getDraftAttentionMissingFields, getDraftExportMissingFields, findReceiverWarehouseMatch, readArrivalOffsetDays, syncDraftFromLineItems, syncReceiverWarehouseFromMasterData, todayInputValue } from "../../../shared/draftModel"
import { getProductFormalName, getProductInternalName } from "../../../shared/productDisplay"
import { createSignatureLayerFromPreset, getSigningPresetDefaultLayers } from "../../../shared/signingLayers"
import { DocumentPreview, type PreviewEditableField, type PreviewFieldOption, type PreviewFieldValues } from "../../components/DocumentPreview"
import { resolveDocument } from "../../../shared/documentResolver"
import { DOCUMENT_DETAIL_LINE_COUNT } from "../../../shared/documentLines"
import { downloadDocumentPdfs, requestErrorMessage, requestErrorStatus, requestJson } from "../../api/client"
import { ArrivalDateField } from "./ArrivalDateField"
import type { BootstrapPayload, ContractRecord, CreateRecordInputMap, DraftFormValues, DraftLineItem, FolioDocumentSnapshotReference, ResolvedDocumentDraft, SignatureLayer, SignatureLayerState, SigningPresetKind, SigningPresetRecord, UpstreamCompanyRecord } from "../../../shared/types"
import { displayDate, sortContractsByAddedDateDesc, type DocumentSide, canAccessFormDeskPermission, formatCustomerName, isSigningPresetVisibleForUser, signingKindLabel, sideLabel } from "../../workspaceModel"
import { emptyFolioCatalog, folioSourceTable, type FolioCatalogPayload, type FolioViewResource } from "../../components/folioCatalog"

import { directFolioValue, directFolioId, directFolioKind, isDirectFolioRecord, directFolioLabel, directFolioProductOptions } from "../../components/folioSelectionOptions"
import { isPreferenceVisible, localPreferenceKeys, useMasterDataPreferences } from "../../components/masterDataPreferences"

type FieldHighlight = false | 'required' | 'optional'

type RecognitionMode = 'single' | 'multi'
type ProductSelectionScope = 'favorites' | 'all'

type DraftVehicleGroup = { key: string; lineIndexes: number[] }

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

type CapturedFolioSnapshot = FolioDocumentSnapshotReference & { fields: Record<string, string> }

function selectedFolioSourceKeys(values: DraftFormValues) {
  return new Set([
    ...(values.customerId ? [`customers:${values.customerId}`] : []),
    ...[values.serviceCompanyId, values.pickupServiceCompanyId, values.deliveryServiceCompanyId].filter(Boolean).map(id => `service_companies:${id}`),
    ...[values.productId, ...values.lineItems.map(item => item.productId)].filter(Boolean).map(id => `products:${id}`),
  ])
}

function retainFolioSnapshots(snapshots: CapturedFolioSnapshot[], values: DraftFormValues) {
  const selected = selectedFolioSourceKeys(values)
  return snapshots.filter(snapshot => selected.has(`${snapshot.sourceTable}:${snapshot.sourceRecordId}`))
}

const SINGLE_VEHICLE_RAW_INPUT_TEMPLATE = `提货日期：
起止地：
车号：
车型：
产品：
装运数量：
司机姓名：
电话：
身份证：
批次：；

备注：随货 COA
本车实装*件，需要换纸箱*个`

const RAW_INPUT_EXAMPLE_PLACEHOLDER = `提货日期：2026/09/01
起止地：青岛-徐州
车号：京A12345
车型：9.6米厢式车
产品：维艺起酥油
装运数量：194件
司机姓名：张三
电话：13900000001
身份证：110101199001010012
批次：20260101 100袋；20260102 94袋

备注：随货 COA
本车实装194件，需要换纸箱2个`

const CARGO_RAW_INPUT_TEMPLATE = `产品：
装运数量：
批次：；

本车实装*件，需要换纸箱*个`

const VEHICLE_RAW_INPUT_TEMPLATE = `提货日期：
起止地：
车号：
车型：
司机姓名：
电话：
身份证：

备注：随货 COA`

const CARGO_RAW_INPUT_LINE_PATTERN = /^(?:产品|装运数量|发运数量|运输数量|提货数量|送货数量|提货件数|送货件数|提货吨数|送货吨数|吨数|重量|件数|箱数|数量|批次)\s*[：:]/

const CARGO_RAW_INPUT_SENTENCE_PATTERN = /^(?:本车实装|本车装)/

const VEHICLE_RAW_INPUT_LINE_PATTERN = /^(?:客户|合同编号|合同号|合同|日期|提货日期|提货仓|发货仓|起止地|起止|路线|线路|送达仓|收货仓|目的地|接收人|收货人|收货电话|接收电话|收货地址|客户收货时间|车牌号|汽车号|车号|车牌|车辆|车型|驾驶员姓名|司机姓名|驾驶员|司机|驾驶员电话|司机电话|电话|司机身份证号码|司机身份证号|身份证号码|身份证号|身份证|备注)\s*[：:]/

const MULTI_VEHICLE_RAW_INPUT_TEMPLATE = SINGLE_VEHICLE_RAW_INPUT_TEMPLATE

const RAW_INPUT_TEMPLATES: Record<RecognitionMode, string> = {
  single: SINGLE_VEHICLE_RAW_INPUT_TEMPLATE,
  multi: MULTI_VEHICLE_RAW_INPUT_TEMPLATE,
}

function createEmptyRawInputs(): string[] {
  return Array.from({ length: DOCUMENT_DETAIL_LINE_COUNT }, () => '')
}

function isUnfilledRawInputTemplate(value: string, template: string): boolean {
  const normalized = value.trim()
  return !normalized || normalized === template.trim()
}

function meaningfulRawInput(value: string, template: string): string {
  return isUnfilledRawInputTemplate(value, template) ? '' : value
}

function withDefaultRawInputTemplate(value: string, template: string): string {
  return value.trim() ? value : template
}

function rawInputTextForCopy(value: string, template: string): string {
  return value.trim() ? value : template
}

function applyMultiLineRawInputTemplates(
  rawInputs: string[],
  vehicleRawInputs: string[],
  vehicleGroups: DraftVehicleGroup[],
): { rawInputs: string[]; vehicleRawInputs: string[] } {
  const nextRawInputs = [...rawInputs]
  const nextVehicleRawInputs = [...vehicleRawInputs]

  vehicleGroups.forEach((group) => {
    const primaryLineIndex = group.lineIndexes[0]

    if (primaryLineIndex === undefined) {
      return
    }

    nextVehicleRawInputs[primaryLineIndex] = withDefaultRawInputTemplate(
      nextVehicleRawInputs[primaryLineIndex] ?? '',
      VEHICLE_RAW_INPUT_TEMPLATE,
    )
    group.lineIndexes.forEach((lineIndex) => {
      nextRawInputs[lineIndex] = withDefaultRawInputTemplate(
        nextRawInputs[lineIndex] ?? '',
        CARGO_RAW_INPUT_TEMPLATE,
      )
    })
  })

  return { rawInputs: nextRawInputs, vehicleRawInputs: nextVehicleRawInputs }
}

function trimRawInputBoundaryLines(lines: string[]): string {
  let start = 0
  let end = lines.length

  while (start < end && !lines[start]?.trim()) start += 1
  while (end > start && !lines[end - 1]?.trim()) end -= 1

  return lines.slice(start, end).join('\n')
}

function splitVehicleAndCargoRawInput(rawInput: string): { vehicle: string; cargo: string } {
  const vehicleLines: string[] = []
  const cargoLines: string[] = []
  let activeSection: 'vehicle' | 'cargo' = 'vehicle'

  rawInput.split(/\r?\n/).forEach((line) => {
    const normalizedLine = line.trim()

    if (CARGO_RAW_INPUT_LINE_PATTERN.test(normalizedLine) || CARGO_RAW_INPUT_SENTENCE_PATTERN.test(normalizedLine)) {
      activeSection = 'cargo'
    } else if (VEHICLE_RAW_INPUT_LINE_PATTERN.test(normalizedLine)) {
      activeSection = 'vehicle'
    }

    if (activeSection === 'cargo') {
      cargoLines.push(line)
    } else {
      vehicleLines.push(line)
    }
  })

  return {
    vehicle: trimRawInputBoundaryLines(vehicleLines),
    cargo: trimRawInputBoundaryLines(cargoLines),
  }
}

function combineVehicleAndCargoRawInput(vehicleRawInput: string, cargoRawInput: string): string {
  return [vehicleRawInput.trim(), cargoRawInput.trim()].filter(Boolean).join('\n\n')
}

function separateRawInputsForMultiLine(
  rawInputs: string[],
  vehicleGroups: DraftVehicleGroup[],
): { rawInputs: string[]; vehicleRawInputs: string[] } {
  const nextRawInputs = [...rawInputs]
  const nextVehicleRawInputs = createEmptyRawInputs()

  vehicleGroups.forEach((group) => {
    const primaryLineIndex = group.lineIndexes[0]

    if (primaryLineIndex === undefined) {
      return
    }

    const separated = splitVehicleAndCargoRawInput(rawInputs[primaryLineIndex] ?? '')
    nextRawInputs[primaryLineIndex] = separated.cargo
    nextVehicleRawInputs[primaryLineIndex] = separated.vehicle
  })

  return { rawInputs: nextRawInputs, vehicleRawInputs: nextVehicleRawInputs }
}

function mergeRawInputsFromMultiLine(
  rawInputs: string[],
  vehicleRawInputs: string[],
  vehicleGroups: DraftVehicleGroup[],
): string[] {
  const nextRawInputs = [...rawInputs]

  vehicleGroups.forEach((group) => {
    const primaryLineIndex = group.lineIndexes[0]

    if (primaryLineIndex === undefined) {
      return
    }

    nextRawInputs[primaryLineIndex] = combineVehicleAndCargoRawInput(
      meaningfulRawInput(vehicleRawInputs[primaryLineIndex] ?? '', VEHICLE_RAW_INPUT_TEMPLATE),
      meaningfulRawInput(rawInputs[primaryLineIndex] ?? '', CARGO_RAW_INPUT_TEMPLATE),
    )
  })

  return nextRawInputs
}

function lineHasCargoContent(item: DraftLineItem): boolean {
  return Boolean(item.productId || item.pickupQuantity || item.deliveryQuantity || item.shipmentQuantity || item.batch)
}

function vehicleKeyForLine(item: DraftLineItem, index: number, mode: RecognitionMode): string {
  if (item.vehicleKey?.trim()) return item.vehicleKey
  if (mode === 'single') return index === 0 ? 'vehicle-1' : ''
  if (index === 0) return 'vehicle-1'
  return lineHasCargoContent(item) || item.vehicleNumber || item.driverName ? `legacy-vehicle-${index + 1}` : ''
}

function applyVehicleKeys(values: DraftFormValues, mode: RecognitionMode): DraftFormValues {
  const usedKeys = new Set(
    values.lineItems
      .map((item) => item.vehicleKey?.trim())
      .filter((key): key is string => Boolean(key)),
  )
  let nextVehicleNumber = 1
  const nextKey = () => {
    while (usedKeys.has(`vehicle-${nextVehicleNumber}`)) nextVehicleNumber += 1
    const key = `vehicle-${nextVehicleNumber}`
    usedKeys.add(key)
    nextVehicleNumber += 1
    return key
  }

  const lineItemsWithVehicleKeys = values.lineItems.map((item, index) => {
      if (item.vehicleKey?.trim()) return item
      if (!lineHasCargoContent(item) && !item.vehicleNumber && !item.driverName) {
        return { ...item, vehicleKey: index === 0 ? (mode === 'single' ? 'vehicle-1' : nextKey()) : '' }
      }
      return { ...item, vehicleKey: mode === 'single' ? 'vehicle-1' : nextKey() }
    })
  const firstVehicleKey = lineItemsWithVehicleKeys.find((item) => item.vehicleKey?.trim())?.vehicleKey
  const lineItems = lineItemsWithVehicleKeys.map((item) => {
    if (!firstVehicleKey || item.vehicleKey !== firstVehicleKey) {
      return item
    }

    // A single-document draft carries these fields at the draft level. When it
    // enters the multi-vehicle workspace, materialise them on the first
    // vehicle only, retaining any line-level recognition or manual override.
    return {
      ...item,
      destinationName: item.destinationName || values.destinationName,
      receiverWarehouseName: item.receiverWarehouseName || values.receiverWarehouseName,
      receiverName: item.receiverName || values.receiverName,
      receiverPhone: item.receiverPhone || values.receiverPhone,
      receiverAddress: item.receiverAddress || values.receiverAddress,
      customerReceivingTime: item.customerReceivingTime || values.customerReceivingTime,
    }
  })

  return {
    ...values,
    lineItems,
  }
}

function buildRawInputForRecognition(
  rawInputs: string[],
  vehicleRawInputs: string[],
  vehicleGroups: DraftVehicleGroup[],
  mode: RecognitionMode,
  isMultiLineMode: boolean,
): string {
  if (!isMultiLineMode && mode === 'single' && vehicleGroups.length === 1 && vehicleGroups[0]?.lineIndexes.length === 1) {
    return rawInputs[vehicleGroups[0].lineIndexes[0] ?? 0] ?? ''
  }

  return vehicleGroups
    .map((group, vehicleIndex) => {
      const [primaryLineIndex, ...cargoLineIndexes] = group.lineIndexes
      const storedPrimaryRawInput = rawInputs[primaryLineIndex ?? 0] ?? ''
      const primaryRawInput = isMultiLineMode
        ? meaningfulRawInput(storedPrimaryRawInput, CARGO_RAW_INPUT_TEMPLATE)
        : storedPrimaryRawInput.trim()
      const hasMultipleCargoes = cargoLineIndexes.length > 0
      const vehicleRawInput = meaningfulRawInput(
        vehicleRawInputs[primaryLineIndex ?? 0] ?? '',
        VEHICLE_RAW_INPUT_TEMPLATE,
      )
      const hasRecognitionContent = groupHasRecognitionContent(rawInputs, group, vehicleRawInputs)
      const cargoBlocks = cargoLineIndexes
        .map((lineIndex, cargoIndex) => {
          const cargoRawInput = meaningfulRawInput(rawInputs[lineIndex] ?? '', CARGO_RAW_INPUT_TEMPLATE)

          if (!cargoRawInput) {
            return ''
          }

          return [`货物${cargoIndex + 2}：`, cargoRawInput].join('\n')
        })
        .filter(Boolean)

      if (!hasRecognitionContent) {
        return ''
      }

      const primaryCargoBlock = primaryRawInput ? ['货物1：', primaryRawInput].join('\n') : ''
      const primaryBlock = isMultiLineMode
        ? [vehicleRawInput, primaryCargoBlock].filter(Boolean).join('\n\n')
        : hasMultipleCargoes
          ? primaryCargoBlock || primaryRawInput
          : primaryRawInput

      return [`第${vehicleIndex + 1}车：`, primaryBlock, ...cargoBlocks].filter(Boolean).join('\n\n')
    })
    .filter(Boolean)
    .join('\n\n')
}

function syncProductLineInRawInput(rawInput: string, productName: string): string {
  const productLinePattern = /^([ \t]*)产品[ \t]*[：:][^\r\n]*(?=\r?$)/m

  if (productLinePattern.test(rawInput)) {
    return rawInput.replace(productLinePattern, (_match, indentation: string) => (
      `${indentation}产品：${productName}`
    ))
  }

  if (!productName) {
    return rawInput
  }

  return `${rawInput}${rawInput && !rawInput.endsWith('\n') ? '\n' : ''}产品：${productName}`
}

function groupHasRecognitionContent(
  rawInputs: string[],
  group: DraftVehicleGroup,
  vehicleRawInputs: string[] = [],
): boolean {
  const primaryLineIndex = group.lineIndexes[0] ?? 0

  return Boolean(meaningfulRawInput(vehicleRawInputs[primaryLineIndex] ?? '', VEHICLE_RAW_INPUT_TEMPLATE))
    || group.lineIndexes.some((lineIndex) => (
      Boolean(meaningfulRawInput(rawInputs[lineIndex] ?? '', CARGO_RAW_INPUT_TEMPLATE))
    ))
}

function compactRecognizedRawInputs(
  rawInputs: string[],
  vehicleRawInputs: string[],
  recognitionVehicleGroups: DraftVehicleGroup[],
): { rawInputs: string[]; vehicleRawInputs: string[] } {
  const nextRawInputs = createEmptyRawInputs()
  const nextVehicleRawInputs = createEmptyRawInputs()
  let nextLineIndex = 0

  recognitionVehicleGroups.forEach((group) => {
    if (
      nextLineIndex >= DOCUMENT_DETAIL_LINE_COUNT ||
      !groupHasRecognitionContent(rawInputs, group, vehicleRawInputs)
    ) {
      return
    }

    const primaryLineIndex = group.lineIndexes[0] ?? 0
    nextVehicleRawInputs[nextLineIndex] = vehicleRawInputs[primaryLineIndex] ?? ''

    group.lineIndexes.forEach((lineIndex) => {
      if (nextLineIndex >= DOCUMENT_DETAIL_LINE_COUNT) {
        return
      }

      nextRawInputs[nextLineIndex] = rawInputs[lineIndex] ?? ''
      nextLineIndex += 1
    })
  })

  return { rawInputs: nextRawInputs, vehicleRawInputs: nextVehicleRawInputs }
}

function copyTextWithLegacyCommand(text: string): boolean {
  if (typeof document.execCommand !== 'function') {
    return false
  }

  const textArea = document.createElement('textarea')
  const selection = document.getSelection()
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
    : []

  textArea.value = text
  textArea.setAttribute('readonly', '')
  textArea.style.position = 'fixed'
  textArea.style.left = '-9999px'
  textArea.style.top = '0'
  textArea.style.opacity = '0'
  document.body.appendChild(textArea)
  textArea.focus()
  textArea.select()
  textArea.setSelectionRange(0, text.length)

  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    document.body.removeChild(textArea)
    if (selection) {
      selection.removeAllRanges()
      ranges.forEach((range) => selection.addRange(range))
    }
  }
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText && window.isSecureContext !== false) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      if (copyTextWithLegacyCommand(text)) {
        return
      }
      throw new Error('Clipboard write failed')
    }
  }

  if (copyTextWithLegacyCommand(text)) {
    return
  }

  throw new Error('Clipboard unavailable')
}

function RecognitionRawInputBox({
  label,
  ariaLabel,
  copyAriaLabel,
  className,
  placeholder,
  readOnly,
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
  readOnly: boolean
  template: string
  value: string
  onChange: (value: string) => void
  onCopyTemplate: (text: string) => void
}) {
  return (
    <div className="recognition-cargo-input">
      <div className="recognition-cargo-input__header">
        <span>{label}</span>
        {readOnly ? null : (
          <Button
            aria-label={copyAriaLabel}
            className="recognition-cargo-input__copy"
            icon={<Copy aria-hidden="true" size={14} />}
            onClick={() => onCopyTemplate(rawInputTextForCopy(value, template))}
          >
            复制模板
          </Button>
        )}
      </div>
      <textarea
        aria-label={ariaLabel}
        className={className}
        placeholder={placeholder}
        readOnly={readOnly}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

function formatUpstreamCompanyName(company: UpstreamCompanyRecord | undefined): string {
  if (!company) {
    return ''
  }

  return company.shortName && company.shortName !== company.name
    ? company.shortName
    : company.name
}

function formatContractLabel(contract: ContractRecord): string {
  return contract.description.trim()
    ? `${contract.contractNumber}（${contract.description}）`
    : contract.contractNumber
}

function formatContractOptionLabel(contract: ContractRecord): string {
  const label = formatContractLabel(contract)

  return contract.addedDate ? `${label} - ${displayDate(contract.addedDate)}` : label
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

function pickSigningPreset(
  presets: SigningPresetRecord[],
  kind: SigningPresetKind,
  selectedId: string,
): SigningPresetRecord | null {
  const candidates = presets.filter((preset) => preset.kind === kind)

  return (
    candidates.find((preset) => preset.id === selectedId) ??
    candidates.find((preset) => preset.isDefault) ??
    candidates[0] ??
    null
  )
}

export function DraftWorkbench({
  notices,
  bootstrap: liveBootstrap,
  draft,
  resolved: liveResolved,
  signatureLayers,
  onDraftChange,
  onBootstrapChange,
  onDraftReset,
  onRawInputDirtyChange,
  onSignatureLayersChange,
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
  const canExport = !isReadOnly &&
    canAccessFormDeskPermission(bootstrap.currentUser, 'formdesk.document.exportPdf') &&
    pendingFolioSnapshots === 0 &&
    ![...folioSnapshotErrors].some(key => selectedFolioSourceKeys(draft).has(key)) &&
    missingFields.length === 0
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
  const selectableProducts = visibleLocal('products').filter(product => preferences.showAll || productSelectionScope === 'all' || favoriteProductIds.size === 0 || favoriteProductIds.has(product.id) || selectedProductIds.has(product.id))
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
    if (!canDirectlyBindFolio(resource)) {
      return []
    }
    const catalog = folioCatalogs[resource]
    if (resource === 'products') {
      return directFolioProductOptions(catalog).filter(option => preferences.showAll || isPreferenceVisible(preferences.hiddenKeys, resource, [`folio:${directFolioId(resource, option.value)}`]))
    }
    const boundIds = new Set(catalog.boundRecordIds)
    return catalog.records
      .filter((record) => record.kind === directFolioKind(resource) && !boundIds.has(record.id) && (preferences.showAll || isPreferenceVisible(preferences.hiddenKeys, resource, [`folio:${record.id}`])))
      .map((record) => ({ value: directFolioValue(resource, record.id), label: directFolioLabel(resource, record) }))
  }

  const previewFieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>> = {
    serviceCompanyId: [
      { label: '请选择', value: '' },
      ...visibleLocal('serviceCompanies').map((company) => ({ label: company.shortName || company.name, value: company.id })),
      ...directFolioOptions('serviceCompanies'),
    ],
    customerId: [
      { label: '请选择', value: '' },
      ...visibleLocal('customers').map((customer) => ({ label: formatCustomerName(customer), value: customer.id })),
      ...directFolioOptions('customers'),
    ],
    productId: [
      { label: '请选择', value: '' },
      ...selectableProducts.map((product) => ({ label: getProductInternalName(product), value: product.id })),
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

  function updateDraft(key: keyof DraftFormValues, value: string, sourceBootstrap = bootstrap) {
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

    if (key === 'serviceCompanyId') {
      nextDraft = {
        ...nextDraft,
        pickupServiceCompanyId: value,
        deliveryServiceCompanyId: value,
      }
    } else if (key === 'deliveryServiceCompanyId') {
      nextDraft = {
        ...nextDraft,
        serviceCompanyId: value,
      }
    }

    if (key === 'customerId') {
      nextDraft = applyCustomerServiceCompanyDefaults(nextDraft, sourceBootstrap)
    }

    if (key === 'customerId' || key === 'destinationName' || key === 'receiverWarehouseName') {
      nextDraft = syncReceiverWarehouseFromMasterData(nextDraft, sourceBootstrap)
    }

    const lineFieldMap: Partial<Record<keyof DraftFormValues, keyof DraftLineItem>> = {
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

  function selectFolioProduct(value: string) {
    if (!directFolioId('products', value)) {
      const next = updateDraft('productId', value)
      if (next) void captureFolioSnapshot('products', value, next)
      return
    }
    void bindFolioRecord('products', value).then((bound) => {
      if (!bound) return
      const next = updateDraft('productId', bound.record.id, bound.bootstrap)
      if (next) void captureFolioSnapshot('products', bound.record.id, next)
    })
  }

  function selectFolioCustomer(value: string) {
    if (!directFolioId('customers', value)) {
      const next = updateDraft('customerId', value)
      if (next) void captureFolioSnapshot('customers', value, next)
      return
    }
    void bindFolioRecord('customers', value).then((bound) => {
      if (!bound) return
      const next = updateDraft('customerId', bound.record.id, bound.bootstrap)
      if (next) void captureFolioSnapshot('customers', bound.record.id, next)
    })
  }

  function selectFolioServiceCompany(value: string, field: 'pickupServiceCompanyId' | 'deliveryServiceCompanyId') {
    if (!directFolioId('serviceCompanies', value)) {
      const next = updateDraft(field, value)
      if (next) void captureFolioSnapshot('serviceCompanies', value, next)
      return
    }
    void bindFolioRecord('serviceCompanies', value).then((bound) => {
      if (!bound) return
      const next = updateDraft(field, bound.record.id, bound.bootstrap)
      if (next) void captureFolioSnapshot('serviceCompanies', bound.record.id, next)
    })
  }

  function selectFolioPrimaryServiceCompany(value: string) {
    if (!directFolioId('serviceCompanies', value)) {
      const next = updateDraft('serviceCompanyId', value)
      if (next) void captureFolioSnapshot('serviceCompanies', value, next)
      return
    }
    void bindFolioRecord('serviceCompanies', value).then((bound) => {
      if (!bound) return
      const next = updateDraft('serviceCompanyId', bound.record.id, bound.bootstrap)
      if (next) void captureFolioSnapshot('serviceCompanies', bound.record.id, next)
    })
  }

  function selectFolioUpstreamCompany(value: string) {
    if (!directFolioId('upstreamCompanies', value)) {
      applyUpstreamCompany(value)
      return
    }
    void bindFolioRecord('upstreamCompanies', value).then((bound) => {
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
    void bindFolioRecord('warehouses', value, { customerId }).then((bound) => {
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
      onDraftChange(syncDraftFromLineItems({
        ...currentDraft,
        destinationName,
        receiverWarehouseName: warehouse.warehouseName || destinationName,
        receiverName: warehouse.receiverName || '',
        receiverPhone: warehouse.receiverPhone || '',
        receiverAddress: warehouse.receiverAddress || '',
      }, bound.bootstrap))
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
      bootstrap,
      draft.customerId,
      lineItem.receiverWarehouseName || lineItem.destinationName || '',
    )

    if (!warehouse) {
      return lineItem
    }

    return {
      ...lineItem,
      destinationName: warehouse.destinationName,
      receiverWarehouseName: warehouse.warehouseName,
      receiverName: lineItem.receiverName || warehouse.receiverName,
      receiverPhone: lineItem.receiverPhone || warehouse.receiverPhone,
      receiverAddress: lineItem.receiverAddress || warehouse.receiverAddress,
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
      ...manualFlags,
    } as DraftLineItem
    nextLineItems[index] =
      field === 'destinationName' || field === 'receiverWarehouseName'
        ? syncLineItemReceiverFromMasterData(nextLineItem)
        : nextLineItem
    const synchronized = syncDraftFromLineItems({ ...latestDraftRef.current, lineItems: nextLineItems }, bootstrap)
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
      const nextItem = { ...item, vehicleKey, ...linkedValues } as DraftLineItem

      return field === 'destinationName' || field === 'receiverWarehouseName'
        ? syncLineItemReceiverFromMasterData(nextItem)
        : nextItem
    })

    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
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

  function addCargoToVehicle(vehicleKey: string, primaryIndexOverride?: number) {
    if (isReadOnly) return
    const group = vehicleGroups.find((candidate) => candidate.key === vehicleKey)
    const targetSlotGroup = recognitionSlotGroups.find((candidate) => (
      group
        ? candidate.key === group.key
        : candidate.key === vehicleKey && candidate.lineIndexes[0] === primaryIndexOverride
    ))

    if (!targetSlotGroup) {
      return
    }

    const targetGroupOffset = recognitionSlotGroups.indexOf(targetSlotGroup)
    const availableSlotGroups = recognitionSlotGroups
      .map((candidate, index) => ({ candidate, index }))
      .filter(({ candidate }) => {
        if (!candidate.isPlaceholder || candidate.key === targetSlotGroup.key) {
          return false
        }

        const lineIndex = candidate.lineIndexes[0] ?? -1
        const item = draft.lineItems[lineIndex] ?? createEmptyLineItem()

        return !item.vehicleKey &&
          !lineHasCargoContent(item) &&
          !item.vehicleNumber &&
          !item.driverName &&
          !meaningfulRawInput(rawInputs[lineIndex] ?? '', CARGO_RAW_INPUT_TEMPLATE) &&
          !meaningfulRawInput(vehicleRawInputs[lineIndex] ?? '', VEHICLE_RAW_INPUT_TEMPLATE)
      })
    const availableSlotGroup = availableSlotGroups.find(({ index }) => index > targetGroupOffset)?.candidate
      ?? availableSlotGroups[0]?.candidate

    if (!availableSlotGroup) {
      onToast(`最多可维护 ${DOCUMENT_DETAIL_LINE_COUNT} 条货物，请先删除不需要的货物。`, 'error')
      return
    }

    const cargoRawInputs = isMultiLineMode
      ? { rawInputs, vehicleRawInputs }
      : separateRawInputsForMultiLine(rawInputs, recognitionVehicleGroups)
    const resolvedVehicleKey = group?.key ?? createVehicleKey()
    const primaryIndex = targetSlotGroup.lineIndexes[0] ?? 0
    const primary = draft.lineItems[primaryIndex] ?? createEmptyLineItem()
    const addedCargo: DraftLineItem = {
      ...createEmptyLineItem(),
      vehicleKey: resolvedVehicleKey,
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
    const targetEntries = [
      ...targetSlotGroup.lineIndexes.map((lineIndex) => ({
        item: { ...(draft.lineItems[lineIndex] ?? createEmptyLineItem()), vehicleKey: resolvedVehicleKey },
        rawInput: cargoRawInputs.rawInputs[lineIndex] ?? '',
        vehicleRawInput: lineIndex === primaryIndex ? cargoRawInputs.vehicleRawInputs[lineIndex] ?? '' : '',
      })),
      { item: addedCargo, rawInput: CARGO_RAW_INPUT_TEMPLATE, vehicleRawInput: '' },
    ]
    const nextEntries = recognitionSlotGroups.flatMap((candidate) => {
      if (candidate.key === availableSlotGroup.key) {
        return []
      }

      if (candidate.key === targetSlotGroup.key) {
        return targetEntries
      }

      return candidate.lineIndexes.map((lineIndex, cargoIndex) => ({
        item: draft.lineItems[lineIndex] ?? createEmptyLineItem(),
        rawInput: cargoRawInputs.rawInputs[lineIndex] ?? '',
        vehicleRawInput: cargoIndex === 0 ? cargoRawInputs.vehicleRawInputs[lineIndex] ?? '' : '',
      }))
    })
    const nextLineItems = nextEntries.map(({ item }) => item)
    const nextRawInputs = nextEntries.map(({ rawInput }) => rawInput)
    const nextVehicleRawInputs = nextEntries.map(({ vehicleRawInput }) => vehicleRawInput)

    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
    setRawInputs(nextRawInputs)
    setVehicleRawInputs(nextVehicleRawInputs)
    setIsMultiLineMode(true)
    setExpandedLineItems((current) => {
      const expandedVehicleKeys = new Set(
        vehicleGroups
          .filter((candidate) => current.has(candidate.lineIndexes[0] ?? -1))
          .map((candidate) => candidate.key),
      )
      expandedVehicleKeys.add(resolvedVehicleKey)
      const next = new Set<number>()
      const seenVehicleKeys = new Set<string>()

      nextLineItems.forEach((item, index) => {
        const key = vehicleKeyForLine(item, index, recognitionMode)

        if (!key || seenVehicleKeys.has(key)) {
          return
        }

        seenVehicleKeys.add(key)
        if (expandedVehicleKeys.has(key)) {
          next.add(index)
        }
      })

      return next
    })
  }

  function removeCargoFromVehicle(vehicleKey: string, index: number) {
    const group = vehicleGroups.find((candidate) => candidate.key === vehicleKey)
    if (!group || group.lineIndexes.length <= 1) {
      onToast('每辆车至少保留一条货物；如不需要该车，请删除车辆。', 'error')
      return
    }
    const nextLineItems = [...draft.lineItems]
    const primaryIndex = group.lineIndexes[0] ?? index
    const replacementIndex = index === primaryIndex ? group.lineIndexes[1] : undefined
    const emptiedIndex = replacementIndex ?? index

    if (replacementIndex !== undefined) {
      nextLineItems[primaryIndex] = {
        ...(draft.lineItems[replacementIndex] ?? createEmptyLineItem()),
        vehicleKey,
      }
    }
    nextLineItems[emptiedIndex] = createEmptyLineItem()
    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
    setRawInputs((current) => {
      const next = [...current]
      if (replacementIndex !== undefined) {
        next[primaryIndex] = current[replacementIndex] ?? ''
      }
      next[emptiedIndex] = ''
      return next
    })
    setVehicleRawInputs((current) => {
      const next = [...current]
      next[emptiedIndex] = ''
      return next
    })
  }

  function addVehicle() {
    const availableIndex = draft.lineItems.findIndex((item, index) =>
      !item.vehicleKey && index !== 0 && !lineHasCargoContent(item) && !item.vehicleNumber && !item.driverName,
    )
    if (availableIndex < 0) {
      onToast(`最多可维护 ${DOCUMENT_DETAIL_LINE_COUNT} 条货物，请先删除不需要的货物。`, 'error')
      return
    }
    const nextLineItems = [...draft.lineItems]
    nextLineItems[availableIndex] = { ...createEmptyLineItem(), vehicleKey: createVehicleKey() }
    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
    setExpandedLineItems((current) => new Set([...current, availableIndex]))
  }

  function removeVehicle(vehicleKey: string) {
    const removedLineIndexes = draft.lineItems.flatMap((item, index) =>
      vehicleKeyForLine(item, index, recognitionMode) === vehicleKey ? [index] : [],
    )
    const nextLineItems = draft.lineItems.map((item, index) =>
      vehicleKeyForLine(item, index, recognitionMode) === vehicleKey ? createEmptyLineItem() : item,
    )
    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
    setRawInputs((current) => {
      const next = [...current]
      removedLineIndexes.forEach((index) => {
        next[index] = ''
      })
      return next
    })
    setVehicleRawInputs((current) => {
      const next = [...current]
      removedLineIndexes.forEach((index) => {
        next[index] = ''
      })
      return next
    })
  }

  function commitLineItem(index: number, field: keyof DraftLineItem) {
    if (isReadOnly) {
      return
    }

    const currentItem = draft.lineItems[index] ?? createEmptyLineItem()
    const value = currentItem[field]

    if (typeof value !== 'string' || value.trim()) {
      return
    }

    const nextLineItems = [...draft.lineItems]
    const manualFlags: Partial<DraftLineItem> =
      field === 'deliveryTonnage'
        ? { isDeliveryTonnageManual: false }
        : field === 'deliveryQuantity'
          ? { isDeliveryQuantityManual: false }
          : {}

    if (Object.keys(manualFlags).length === 0) {
      return
    }

    nextLineItems[index] = {
      ...currentItem,
      ...manualFlags,
    }
    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
  }

  function updateRawInput(index: number, value: string) {
    setRawInputs((current) => {
      const next = [...current]
      next[index] = value
      return next
    })
  }

  function updateVehicleRawInput(index: number, value: string) {
    setVehicleRawInputs((current) => {
      const next = [...current]
      next[index] = value
      return next
    })
  }

  function syncRawInputProduct(index: number, productId: string, sourceBootstrap = bootstrap) {
    const product = sourceBootstrap.masterData.products.find((candidate) => candidate.id === productId)
    const productName = getProductFormalName(product)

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

  function contractOptions(contracts: ContractRecord[], currentValue: string) {
    const hasCurrent = currentValue && contracts.some((contract) => contract.contractNumber === currentValue)

    return [
      ...(!hasCurrent && currentValue ? [{ value: currentValue, label: currentValue }] : []),
      ...contracts.map((contract) => ({ value: contract.contractNumber, label: formatContractOptionLabel(contract) })),
    ]
  }

  function upstreamCompanyOptions() {
    return [
      ...(upstreamCompanySelectValue === '__current__' ? [{ value: '__current__', label: draft.upstreamCompanyName }] : []),
      ...visibleLocal('upstreamCompanies').map((company) => ({ value: company.name, label: formatUpstreamCompanyName(company) })),
    ]
  }

  async function syncPreviewContractToMasterData(field: PreviewEditableField, value: string) {
    if (isReadOnly) {
      return
    }

    if (field !== 'upstreamContractNumber') {
      return
    }

    const contractNumber = value.trim()

    if (!contractNumber || !draft.customerId) {
      return
    }

    const exists = bootstrap.masterData.contracts.some(
      (contract) => contract.contractNumber.trim().toLowerCase() === contractNumber.toLowerCase(),
    )

    if (exists) {
      return
    }

    try {
      const saved = await requestJson<ContractRecord>('/api/master-data/contracts', {
        method: 'POST',
        body: JSON.stringify({
          customerId: draft.customerId,
          contractNumber,
          contractType: 'upstream',
          addedDate: todayInputValue(),
          description: '',
        } satisfies CreateRecordInputMap['contracts']),
      })

      onBootstrapChange({
        ...bootstrap,
        masterData: {
          ...bootstrap.masterData,
          contracts: sortContractsByAddedDateDesc([...bootstrap.masterData.contracts, saved]),
        },
      })
      onToast('合同已同步到合同资料。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '合同同步失败。'), 'error')
    }
  }

  async function updatePreviewField(
    field: PreviewEditableField,
    value: string,
    slot?: string,
    interaction: 'change' | 'commit' = 'change',
  ) {
    if (isReadOnly) {
      return
    }

    const lineMatch = slot?.match(/(?:pickup|delivery)-row-(\d+)-/)

    const directResource: FolioViewResource | null =
      field === 'productId'
        ? 'products'
        : field === 'customerId'
          ? 'customers'
          : field === 'serviceCompanyId'
            ? 'serviceCompanies'
            : null
    if (directResource && directFolioId(directResource, value)) {
      if (directResource === 'products' && lineMatch) {
        const index = Number.parseInt(lineMatch[1], 10) - 1
        void bindFolioRecord('products', value).then((bound) => {
          if (!bound) return
          const currentDraft = latestDraftRef.current
          if (index < 0 || index >= currentDraft.lineItems.length) return
          syncRawInputProduct(index, bound.record.id, bound.bootstrap)
          const lineItems = [...currentDraft.lineItems]
          lineItems[index] = { ...(lineItems[index] ?? createEmptyLineItem()), productId: bound.record.id }
          const next = syncDraftFromLineItems({ ...currentDraft, lineItems }, bound.bootstrap)
          latestDraftRef.current = next
          setFolioSnapshots(current => retainFolioSnapshots(current, next))
          onDraftChange(next)
          void captureFolioSnapshot('products', bound.record.id, next)
        })
      } else if (directResource === 'products') {
        selectFolioProduct(value)
      } else if (directResource === 'customers') {
        selectFolioCustomer(value)
      } else {
        selectFolioPrimaryServiceCompany(value)
      }
      return
    }

    if (lineMatch) {
      const index = Number.parseInt(lineMatch[1], 10) - 1
      const lineFields: Partial<Record<PreviewEditableField, keyof DraftLineItem>> = {
        productId: 'productId',
        vehicleNumber: 'vehicleNumber',
        vehicleType: 'vehicleType',
        driverName: 'driverName',
        driverPhone: 'driverPhone',
        driverIdCard: 'driverIdCard',
        pickupTonnage: 'pickupTonnage',
        deliveryTonnage: 'deliveryTonnage',
        pickupQuantity: 'pickupQuantity',
        deliveryQuantity: 'deliveryQuantity',
        shipmentQuantity: 'shipmentQuantity',
        batch: 'batch',
        pickupNotes: 'pickupNotes',
        deliveryNotes: 'deliveryNotes',
        destinationName: 'destinationName',
        receiverWarehouseName: 'receiverWarehouseName',
        receiverName: 'receiverName',
        receiverPhone: 'receiverPhone',
        receiverAddress: 'receiverAddress',
        customerReceivingTime: 'customerReceivingTime',
      }
      const lineField = lineFields[field]

      if (lineField) {
        if ([
          'vehicleNumber',
          'vehicleType',
          'driverName',
          'driverPhone',
          'driverIdCard',
          'pickupNotes',
          'deliveryNotes',
          'destinationName',
          'receiverWarehouseName',
          'receiverName',
          'receiverPhone',
          'receiverAddress',
          'customerReceivingTime',
        ].includes(lineField)) {
          updateVehicleFields(index, lineField, value)
        } else {
        const next = updateLineItem(index, lineField, value)
        if (lineField === 'productId' && next) void captureFolioSnapshot('products', value, next)
        }
        if (interaction === 'commit') {
          commitLineItem(index, lineField)
        }
        return
      }
    }

    const draftFields: Partial<Record<PreviewEditableField, keyof DraftFormValues>> = {
      serviceCompanyId: 'serviceCompanyId',
      customerId: 'customerId',
      productId: 'productId',
      upstreamCompanyName: 'upstreamCompanyName',
      pickupWarehouseName: 'pickupWarehouseName',
      originName: 'originName',
      destinationName: 'destinationName',
      receiverWarehouseName: 'receiverWarehouseName',
      receiverName: 'receiverName',
      receiverPhone: 'receiverPhone',
      receiverAddress: 'receiverAddress',
      pickupDate: 'pickupDate',
      shippingDate: 'shippingDate',
      arrivalDate: 'arrivalDate',
      fillDate: 'fillDate',
      pickupTonnage: 'pickupTonnage',
      deliveryTonnage: 'deliveryTonnage',
      pickupQuantity: 'pickupQuantity',
      deliveryQuantity: 'deliveryQuantity',
      shipmentQuantity: 'shipmentQuantity',
      batch: 'batch',
      upstreamContractNumber: 'upstreamContractNumber',
      downstreamContractNumber: 'downstreamContractNumber',
      customerReceivingTime: 'customerReceivingTime',
      vehicleNumber: 'vehicleNumber',
      vehicleType: 'vehicleType',
      driverName: 'driverName',
      driverPhone: 'driverPhone',
      driverIdCard: 'driverIdCard',
      pickupNotes: 'pickupNotes',
      deliveryNotes: 'deliveryNotes',
    }
    const draftField = draftFields[field]

    if (draftField) {
      updateDraft(draftField, value)
      if (interaction === 'commit') {
        await syncPreviewContractToMasterData(field, value)
      }
    }
  }

  function createRecognitionBaseDraft(): DraftFormValues {
    if (recognitionMode === 'multi' || vehicleGroups.some((group) => group.lineIndexes.length > 1)) {
      return draft
    }

    const blankDraft = createBlankDraftValues(bootstrap)

    return {
      ...blankDraft,
      serviceCompanyId: draft.serviceCompanyId,
      pickupServiceCompanyId: draft.pickupServiceCompanyId,
      deliveryServiceCompanyId: draft.deliveryServiceCompanyId,
      pickupStampEnabled: draft.pickupStampEnabled,
      deliveryStampEnabled: draft.deliveryStampEnabled,
      customerId: draft.customerId,
      productId: draft.productId,
      upstreamCompanyName: draft.upstreamCompanyName,
      upstreamContractNumber: draft.upstreamContractNumber,
      downstreamContractNumber: draft.downstreamContractNumber,
      lineItems: blankDraft.lineItems.map((item, index) => ({
        ...item,
        productId: index === 0 ? draft.productId : '',
      })),
    }
  }

  function handleRecognize() {
    if (isReadOnly) {
      return
    }

    const sourceRawInput = buildRawInputForRecognition(
      rawInputs,
      vehicleRawInputs,
      recognitionVehicleGroups,
      recognitionMode,
      isMultiLineMode,
    )

    if (!sourceRawInput.trim()) {
      onToast('请先粘贴原始信息。', 'error')
      return
    }

    const result = recognizeDraftFromRawInput(bootstrap, createRecognitionBaseDraft(), sourceRawInput)
    onDraftChange(syncDraftFromLineItems(applyVehicleKeys(result.draftValues, recognitionMode), bootstrap))
    const compactedRawInputs = compactRecognizedRawInputs(
      rawInputs,
      vehicleRawInputs,
      recognitionVehicleGroups,
    )
    setRawInputs(compactedRawInputs.rawInputs)
    setVehicleRawInputs(compactedRawInputs.vehicleRawInputs)
    setUnrecognizedItems(result.warnings)
    const totalCount = result.stats.recognizedCount
    const unmatchedCount = Math.max(totalCount - result.stats.matchedCount, 0)
    onToast(
      `识别填入 ${result.stats.matchedCount}/${totalCount} 项，还有 ${unmatchedCount} 项未填入。`,
      'success',
    )
  }

  function handleMultiLineModeToggle() {
    if (isReadOnly) {
      return
    }

    if (isMultiLineMode) {
      setRawInputs(mergeRawInputsFromMultiLine(rawInputs, vehicleRawInputs, recognitionVehicleGroups))
      setVehicleRawInputs(createEmptyRawInputs())
      setIsMultiLineMode(false)
      return
    }

    const separatedRawInputs = separateRawInputsForMultiLine(rawInputs, recognitionVehicleGroups)
    const templatedRawInputs = applyMultiLineRawInputTemplates(
      separatedRawInputs.rawInputs,
      separatedRawInputs.vehicleRawInputs,
      recognitionVehicleGroups,
    )
    setRawInputs(templatedRawInputs.rawInputs)
    setVehicleRawInputs(templatedRawInputs.vehicleRawInputs)
    setIsMultiLineMode(true)
  }

  function handleRecognitionModeChange(nextMode: RecognitionMode) {
    if (isReadOnly || nextMode === recognitionMode) {
      return
    }

    const hasAdditionalRecognitionVehicleContent = recognitionVehicleGroups
      .slice(1)
      .some((group) => groupHasRecognitionContent(rawInputs, group, vehicleRawInputs))

    if (nextMode === 'single' && (vehicleGroups.length > 1 || hasAdditionalRecognitionVehicleContent)) {
      onToast('当前已有多辆车，请先删除多余车辆后再切换单车模式。', 'error')
      return
    }

    if (isMultiLineMode) {
      setRawInputs(mergeRawInputsFromMultiLine(rawInputs, vehicleRawInputs, recognitionVehicleGroups))
      setVehicleRawInputs(createEmptyRawInputs())
      setIsMultiLineMode(false)
    }
    setRecognitionMode(nextMode)
    if (nextMode === 'multi') onDraftChange(syncDraftFromLineItems(applyVehicleKeys(draft, nextMode), bootstrap))
  }

  async function handleCopyRawInputTemplate(template: string) {
    if (isReadOnly) {
      return
    }

    try {
      await copyTextToClipboard(template)
      onToast('模板已复制。', 'success')
    } catch {
      onToast('复制失败，请手动复制模板。', 'error')
    }
  }

  function toggleLineItemExpanded(index: number) {
    setExpandedLineItems((current) => {
      const next = new Set(current)
      if (next.has(index)) {
        next.delete(index)
      } else {
        next.add(index)
      }
      return next
    })
  }

  function addSignatureLayer(kind: SigningPresetKind) {
    if (isReadOnly) {
      return
    }

    const preset = pickSigningPreset(
      kind === 'signature' ? signaturePresets : stampPresets,
      kind,
      kind === 'signature' ? selectedSignaturePresetId : selectedStampPresetId,
    )

    if (!preset) {
      onToast(
        kind === 'stamp'
          ? '当前主体未绑定图章，请先在资料设置中完成绑定。'
          : `请先在资料设置里添加${signingKindLabel(kind)}素材。`,
        'error',
      )
      return
    }

    const nextLayer = createSignatureLayerFromPreset(
      preset,
      signingTargetSide,
      signatureLayers[signingTargetSide].length,
    )
    const nextLayers = {
      ...signatureLayers,
      [signingTargetSide]: [...signatureLayers[signingTargetSide], nextLayer],
    }

    onSignatureLayersChange(nextLayers)
    setSelectedSignatureLayer({ side: signingTargetSide, id: nextLayer.id })
  }

  function removeSignatureLayer(side: DocumentSide, id: string) {
    if (isReadOnly) {
      return
    }

    onSignatureLayersChange({
      ...signatureLayers,
      [side]: signatureLayers[side].filter((layer) => layer.id !== id),
    })
    setSelectedSignatureLayer((current) => (current?.id === id ? null : current))
  }

  function updateSignatureLayerValues(
    side: DocumentSide,
    id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) {
    if (isReadOnly) {
      return
    }

    onSignatureLayersChange({
      ...signatureLayers,
      [side]: signatureLayers[side].map((layer) =>
        layer.id === id ? { ...layer, ...patch } : layer,
      ),
    })
  }

  function updateSignatureLayer(field: 'x' | 'y' | 'width' | 'height' | 'rotation', value: string) {
    if (!selectedSignatureLayer) {
      return
    }

    const numericValue = Number.parseInt(value, 10)
    const nextValue = Number.isFinite(numericValue) ? numericValue : 0

    updateSignatureLayerValues(selectedSignatureLayer.side, selectedSignatureLayer.id, { [field]: nextValue })
  }

  async function saveSelectedSignatureLayerAsPresetDefault() {
    if (isReadOnly) {
      return
    }

    if (!selectedSignatureLayer || !selectedLayer?.presetId) {
      onToast('当前图层没有关联签章素材，无法保存默认参数。', 'error')
      return
    }

    const preset = bootstrap.signingPresets.find((record) => record.id === selectedLayer.presetId)

    if (!preset) {
      onToast('未找到关联签章素材。', 'error')
      return
    }

    try {
      const defaultLayers = getSigningPresetDefaultLayers(preset)
      const saved = await requestJson<SigningPresetRecord>(`/api/signing-presets/${preset.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...preset,
          defaultLayers: {
            ...defaultLayers,
            [selectedSignatureLayer.side]: {
              x: selectedLayer.x,
              y: selectedLayer.y,
              width: selectedLayer.width,
              height: selectedLayer.height,
              rotation: selectedLayer.rotation,
            },
          },
        }),
      })

      onBootstrapChange({
        ...bootstrap,
        signingPresets: bootstrap.signingPresets.map((record) =>
          record.id === saved.id ? saved : record,
        ),
      })
      onToast('签章默认参数已保存。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '签章默认参数保存失败。'), 'error')
    }
  }

  async function handleExport() {
    if (!canExport) {
      onToast(`请先补全：${missingFields.join('、')}`, 'error')
      return
    }

    try {
      const deliveryCount = Math.max(resolved.deliveryDocuments.length, 1)
      const exportId = globalThis.crypto.randomUUID()
      const references = folioSnapshots.map(({ sourceTable, sourceRecordId, fieldRefs }) => ({ sourceTable, sourceRecordId, fieldRefs }))
      await downloadDocumentPdfs([
        { draft, exportId, folioSnapshots: references, side: 'pickup', signatureLayers },
        ...Array.from({ length: deliveryCount }, (_, deliveryIndex) => ({
          ...(deliveryCount > 1 ? { deliveryIndex } : {}),
          draft,
          exportId,
          folioSnapshots: references,
          side: 'delivery' as const,
          signatureLayers,
        })),
      ])
      setRawInputs(createEmptyRawInputs())
      setVehicleRawInputs(createEmptyRawInputs())
      setIsMultiLineMode(false)
      setUnrecognizedItems([])
      setFolioSnapshots([])
      setFolioSnapshotErrors(new Set())
      onDraftReset()
      onRawInputDirtyChange(false)
      onToast(`${deliveryCount + 1} 份 PDF 已导出，制单台已清空。`, 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, 'PDF 导出失败。'), 'error')
    }
  }

  function focusFirstIncompleteField() {
    if (!firstIncompleteField) {
      return
    }

    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.draft-info-panel input, .draft-info-panel textarea, .draft-info-panel .choice-select-trigger, .draft-lines-panel input, .draft-lines-panel textarea, .draft-lines-panel .choice-select-trigger',
      ),
    )
    const target = controls.find((control) => {
      if (control.getAttribute('aria-label') === firstIncompleteField) {
        return true
      }
      if (control.getAttribute('placeholder') === firstIncompleteField) {
        return true
      }

      const fieldLabel = control.closest('.field')
      const fieldLabelText = fieldLabel
        ? Array.from(fieldLabel.children)
            .find((child) => child.tagName === 'SPAN')
            ?.textContent
            ?.trim()
        : ''

      return fieldLabelText === firstIncompleteField
    })

    target?.focus({ preventScroll: true })
    if (typeof target?.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }

  function renderLineItemsPanel() {
    return (
      <section
        aria-label="产品和运输信息"
        className={hasLineMissing ? 'panel draft-lines-panel panel--needs-attention' : 'panel draft-lines-panel'}
      >
        <div className="panel-heading">
          <h2>产品和运输信息</h2>
          {!isReadOnly ? (
            <Button aria-pressed={isMultiLineMode} icon={<Plus aria-hidden="true" size={14} />} onClick={handleMultiLineModeToggle}>
              {isMultiLineMode ? '关闭多行模式' : '开启多行模式'}
            </Button>
          ) : null}
        </div>
        <div className="line-items__global-controls">
          {recognitionMode === 'single' ? <SelectField ariaLabel="产品" disabled={isReadOnly || Boolean(bindingFolioResource)} label="产品" options={[...selectableProducts.map((product) => ({ value: product.id, label: getProductInternalName(product) })), ...directFolioOptions('products')]} sortOptions={false} value={draft.productId} onChange={selectFolioProduct} highlight={hasMissingField('产品')} /> : null}
          <Button disabled={isReadOnly} onClick={() => setProductSelectionScope((current) => current === 'favorites' ? 'all' : 'favorites')}>
            {productSelectionScope === 'favorites' ? '显示全部产品' : '仅看常用产品'}
          </Button>
        </div>
        <div className="line-items">
          {vehicleGroups.map((group, vehicleOffset) => {
            const primaryIndex = group.lineIndexes[0] ?? 0
            const primary = draft.lineItems[primaryIndex] ?? createEmptyLineItem()
            const isExpanded = expandedLineItems.has(primaryIndex)
            const vehicleIndex = vehicleOffset + 1
            const quantityLabel = group.lineIndexes.reduce((total, lineIndex) => total + Number.parseFloat((draft.lineItems[lineIndex]?.deliveryQuantity || draft.lineItems[lineIndex]?.pickupQuantity || '0').replace(/[^\d.]/g, '')) || total, 0)

            return (
              <div className={isExpanded ? 'line-item line-item--expanded' : 'line-item'} key={group.key}>
                <div className="line-item__summary line-item__summary--vehicle">
                  <strong>第{vehicleIndex}车</strong>
                  <span>{primary.vehicleNumber || '未填车号'}</span>
                  {recognitionMode === 'multi' ? <span>{primary.receiverWarehouseName || primary.destinationName || '未填送达仓'}</span> : null}
                  <span>{primary.driverName || '未填司机'}</span>
                  <span>{group.lineIndexes.length} 条货物</span>
                  <span>{quantityLabel ? `${quantityLabel} 件` : '件数未填'}</span>
                  <button aria-expanded={isExpanded} aria-label={isExpanded ? `收起第${vehicleIndex}车明细` : `展开第${vehicleIndex}车明细`} className="line-item__toggle" onClick={() => toggleLineItemExpanded(primaryIndex)} type="button">
                    <ChevronDown aria-hidden="true" className="line-item__toggle-icon" size={16} />
                  </button>
                </div>
                {isExpanded ? (
                  <div className="line-item__body">
                    <fieldset className="line-item__section line-item__section--transport">
                      <legend>每车信息（只录一次）</legend>
                      <input aria-label={`第${vehicleIndex}车车号`} placeholder="车号" readOnly={isReadOnly} value={primary.vehicleNumber} onChange={(event) => updateVehicleFields(primaryIndex, 'vehicleNumber', event.target.value)} />
                      <input aria-label={`第${vehicleIndex}车车型`} placeholder="车型" readOnly={isReadOnly} value={primary.vehicleType} onChange={(event) => updateVehicleFields(primaryIndex, 'vehicleType', event.target.value)} />
                      <input aria-label={`第${vehicleIndex}车司机`} placeholder="司机" readOnly={isReadOnly} value={primary.driverName} onChange={(event) => updateVehicleFields(primaryIndex, 'driverName', event.target.value)} />
                      <input aria-label={`第${vehicleIndex}车电话`} placeholder="电话" readOnly={isReadOnly} value={primary.driverPhone} onChange={(event) => updateVehicleFields(primaryIndex, 'driverPhone', event.target.value)} />
                      <input aria-label={`第${vehicleIndex}车身份证`} className="line-item__transport-wide" placeholder="身份证" readOnly={isReadOnly} value={primary.driverIdCard} onChange={(event) => updateVehicleFields(primaryIndex, 'driverIdCard', event.target.value)} />
                      <input aria-label={`第${vehicleIndex}车提货备注`} className="line-item__transport-wide" placeholder="备注" readOnly={isReadOnly} value={primary.pickupNotes} onChange={(event) => updateVehicleFields(primaryIndex, 'pickupNotes', event.target.value)} />
                      {recognitionMode === 'multi' ? <>
                        <input aria-label={`第${vehicleIndex}车送达仓`} placeholder="送达仓" readOnly={isReadOnly} value={primary.receiverWarehouseName || primary.destinationName || ''} onChange={(event) => updateVehicleFields(primaryIndex, 'receiverWarehouseName', event.target.value)} />
                        <input aria-label={`第${vehicleIndex}车收货人`} placeholder="收货人" readOnly={isReadOnly} value={primary.receiverName ?? ''} onChange={(event) => updateVehicleFields(primaryIndex, 'receiverName', event.target.value)} />
                        <input aria-label={`第${vehicleIndex}车收货电话`} placeholder="收货电话" readOnly={isReadOnly} value={primary.receiverPhone ?? ''} onChange={(event) => updateVehicleFields(primaryIndex, 'receiverPhone', event.target.value)} />
                        <input aria-label={`第${vehicleIndex}车客户收货时间`} placeholder="客户收货时间" readOnly={isReadOnly} value={primary.customerReceivingTime ?? ''} onChange={(event) => updateVehicleFields(primaryIndex, 'customerReceivingTime', event.target.value)} />
                        <input aria-label={`第${vehicleIndex}车收货地址`} className="line-item__transport-wide" placeholder="收货地址" readOnly={isReadOnly} value={primary.receiverAddress ?? ''} onChange={(event) => updateVehicleFields(primaryIndex, 'receiverAddress', event.target.value)} />
                        <input aria-label={`第${vehicleIndex}车送货备注`} className="line-item__transport-wide" placeholder="送货备注" readOnly={isReadOnly} value={primary.deliveryNotes ?? ''} onChange={(event) => updateVehicleFields(primaryIndex, 'deliveryNotes', event.target.value)} />
                      </> : null}
                    </fieldset>
                    <div aria-label={`第${vehicleIndex}车货物`} className="cargo-list" role="group">
                      {group.lineIndexes.map((lineIndex, cargoIndex) => {
                        const item = draft.lineItems[lineIndex] ?? createEmptyLineItem()
                        return <div className="cargo-row" key={lineIndex}>
                          <strong>货物 {cargoIndex + 1}</strong>
                          <ChoiceSelectControl ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}产品`} disabled={isReadOnly || Boolean(bindingFolioResource)} label="产品" options={[...selectableProducts.map((product) => ({ value: product.id, label: getProductInternalName(product) })), ...directFolioOptions('products')]} rootClassName="choice-select line-item__choice-select" selectedValues={item.productId ? [item.productId] : []} onSelectedValuesChange={(values) => {
                            const value = values[0] ?? ''
                            if (!directFolioId('products', value)) {
                              const next = updateLineItem(lineIndex, 'productId', value)
                              if (next) void captureFolioSnapshot('products', value, next)
                              return
                            }
                            void bindFolioRecord('products', value).then((bound) => {
                              if (!bound) return
                              syncRawInputProduct(lineIndex, bound.record.id, bound.bootstrap)
                              const currentDraft = latestDraftRef.current
                              const nextLineItems = [...currentDraft.lineItems]
                              nextLineItems[lineIndex] = { ...(nextLineItems[lineIndex] ?? createEmptyLineItem()), productId: bound.record.id }
                              const next = syncDraftFromLineItems({ ...currentDraft, lineItems: nextLineItems }, bound.bootstrap)
                              latestDraftRef.current = next
                              setFolioSnapshots(current => retainFolioSnapshots(current, next))
                              onDraftChange(next)
                              void captureFolioSnapshot('products', bound.record.id, next)
                            })
                          }} sortOptions={false} triggerClassName="choice-select-trigger line-item__choice-trigger" />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货件数`} placeholder="提货件数" readOnly={isReadOnly} value={item.pickupQuantity} onChange={(event) => updateLineItem(lineIndex, 'pickupQuantity', event.target.value)} />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货件数`} placeholder="送货件数" readOnly={isReadOnly} value={item.deliveryQuantity} onBlur={() => commitLineItem(lineIndex, 'deliveryQuantity')} onChange={(event) => updateLineItem(lineIndex, 'deliveryQuantity', event.target.value)} />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货吨数`} placeholder="提货吨数" readOnly={isReadOnly} value={item.pickupTonnage} onChange={(event) => updateLineItem(lineIndex, 'pickupTonnage', event.target.value)} />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货吨数`} placeholder="送货吨数" readOnly={isReadOnly} value={item.deliveryTonnage} onBlur={() => commitLineItem(lineIndex, 'deliveryTonnage')} onChange={(event) => updateLineItem(lineIndex, 'deliveryTonnage', event.target.value)} />
                          <textarea aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}批次`} className="line-item__batch-input" placeholder="批次" readOnly={isReadOnly} rows={1} value={item.batch} onChange={(event) => updateLineItem(lineIndex, 'batch', event.target.value)} />
                          <Button variant="danger" className="cargo-row__remove" disabled={group.lineIndexes.length <= 1} icon={<Trash2 aria-hidden="true" size={14} />} onClick={() => removeCargoFromVehicle(group.key, lineIndex)}>删除货物</Button>
                        </div>
                      })}
                      {!isReadOnly ? (
                        <Button icon={<Plus aria-hidden="true" size={14} />} onClick={() => addCargoToVehicle(group.key)}>
                          添加货物
                        </Button>
                      ) : null}
                    </div>
                    {recognitionMode === 'multi' ? <Button variant="danger" className="line-item__remove-vehicle" icon={<Trash2 aria-hidden="true" size={14} />} onClick={() => removeVehicle(group.key)}>删除车辆</Button> : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
        {recognitionMode === 'multi' ? <Button icon={<Plus aria-hidden="true" size={14} />} onClick={addVehicle}>添加车辆</Button> : null}
      </section>
    )
  }

  return (
    <Page
      title="制单台"
      className="workspace--draft"
    >
      <Modal
        className="unrecognized-info-dialog"
        open={unrecognizedItems.length > 0}
        title="未识别信息"
        onClose={() => setUnrecognizedItems([])}
      >
        <p className="summary-copy">以下内容没有匹配到资料或格式，请确认后手动补全。</p>
        <ul className="unrecognized-info-dialog__list">
          {unrecognizedItems.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <ModalActions>
          <Button variant="primary" onClick={() => setUnrecognizedItems([])}>
            知道了
          </Button>
        </ModalActions>
      </Modal>
      {directFolioResources.some(resource => folioCatalogErrors[resource]) ? <ErrorState message="Folio 资料加载失败，正在重试。" /> : null}
      <FloatingToolbar label="制单工具">
        {notices}
        <FloatingAction
          active={isSummaryOpen}
          aria-label="制单检查"
          aria-expanded={isSummaryOpen}
          aria-haspopup="dialog"
          icon={missingFields.length > 0 ? <span aria-label={`缺少 ${missingFields.length} 项必填信息`} className="draft-completion__missing-badge" role="status">{missingFields.length}</span> : undefined}
          label="制单检查"
          ref={summaryTriggerRef}
          onClick={() => {
            if (isSummaryOpen) setSummaryInitialFocus(false)
            setIsSummaryOpen(!isSummaryOpen)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') setSummaryInitialFocus(true)
          }}
          onPointerDown={() => setSummaryInitialFocus(false)}
        />
        {!isReadOnly ? (
          <FloatingAction
            active={isSigningOpen}
            icon={<Signature aria-hidden="true" size={16} />}
            label="签章设置"
            onClick={() => setIsSigningOpen(true)}
          />
        ) : null}
        {!isReadOnly ? (
          <FloatingAction
            disabled={!canExport}
            icon={<Download aria-hidden="true" size={16} />}
            label="制单导出"
            onClick={() => void handleExport()}
          />
        ) : null}
      </FloatingToolbar>
      <FloatingPopover
        anchorRef={summaryTriggerRef}
        exclusiveGroup="formdesk-draft-tools"
        initialFocus={summaryInitialFocus}
        label="制单完成度"
        open={isSummaryOpen}
        placement="bottom-end"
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
            <span>建议补充 {attentionMissingFields.length} 项</span>
          </div>
          <div className="draft-completion__meter" aria-hidden="true"><span style={{ width: `${draftCompletionPercent}%` }} /></div>
          <Button disabled={!firstIncompleteField} onClick={focusFirstIncompleteField}>定位第一个缺失字段</Button>
        </div>
      </FloatingPopover>

      <div className="draft-layout">
        <div className="draft-top">
          <section className="panel draft-raw-panel">
            <div className="panel-heading">
              <h2>自动识别</h2>
              {!isReadOnly ? (
                <div className="panel-heading__actions">
                  <div className="recognition-mode-switch" role="group" aria-label="识别模式">
                    <button
                      aria-pressed={recognitionMode === 'single'}
                      className={recognitionMode === 'single' ? 'recognition-mode-switch__button recognition-mode-switch__button--active' : 'recognition-mode-switch__button'}
                      onClick={() => handleRecognitionModeChange('single')}
                      type="button"
                    >
                      单车模式
                    </button>
                    <button
                      aria-pressed={recognitionMode === 'multi'}
                      className={recognitionMode === 'multi' ? 'recognition-mode-switch__button recognition-mode-switch__button--active' : 'recognition-mode-switch__button'}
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
                      icon={isMultiLineMode
                        ? <Minus aria-hidden="true" size={14} />
                        : <Plus aria-hidden="true" size={14} />}
                      onClick={handleMultiLineModeToggle}
                    >
                      {isMultiLineMode ? '关闭多行模式' : '开启多行模式'}
                    </Button>
                    {isMultiLineMode ? null : (
                      <Button
                        icon={<Copy aria-hidden="true" size={14} />}
                        onClick={() => void handleCopyRawInputTemplate(RAW_INPUT_TEMPLATES[recognitionMode])}
                      >
                        复制模板
                      </Button>
                    )}
                    <Button icon={<FileText aria-hidden="true" size={14} />} onClick={handleRecognize}>
                      识别填入
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
            <div className="multi-recognition-list">
              {recognitionVehicleGroups.map((group, vehicleOffset) => {
                const vehicleIndex = vehicleOffset + 1
                const primaryLineIndex = group.lineIndexes[0] ?? 0

                return (
                  <article className="multi-recognition-card" key={group.key}>
                    <div className="multi-recognition-card__header">
                      <strong>第{vehicleIndex}车</strong>
                      <span>{group.isPlaceholder ? '待粘贴车辆信息' : `${group.lineIndexes.length} 条货物`}</span>
                    </div>
                    <div className="recognition-cargo-inputs">
                      {isMultiLineMode ? (
                        <>
                          <RecognitionRawInputBox
                            key={`${group.key}-vehicle`}
                            ariaLabel={`第${vehicleIndex}车车辆信息原文识别`}
                            className="raw-input multi-recognition-card__input"
                            copyAriaLabel={`复制第${vehicleIndex}车车辆信息模板`}
                            label="车辆信息"
                            placeholder={VEHICLE_RAW_INPUT_TEMPLATE}
                            readOnly={isReadOnly}
                            template={VEHICLE_RAW_INPUT_TEMPLATE}
                            value={vehicleRawInputs[primaryLineIndex] ?? ''}
                            onChange={(value) => updateVehicleRawInput(primaryLineIndex, value)}
                            onCopyTemplate={(text) => void handleCopyRawInputTemplate(text)}
                          />
                          {group.lineIndexes.map((lineIndex, cargoIndex) => (
                            <RecognitionRawInputBox
                              key={`${group.key}-${lineIndex}`}
                              ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}原文识别`}
                              className="raw-input recognition-cargo-input__textarea"
                              copyAriaLabel={`复制第${vehicleIndex}车货物${cargoIndex + 1}模板`}
                              label={`货物 ${cargoIndex + 1}`}
                              placeholder={CARGO_RAW_INPUT_TEMPLATE}
                              readOnly={isReadOnly}
                              template={CARGO_RAW_INPUT_TEMPLATE}
                              value={rawInputs[lineIndex] ?? ''}
                              onChange={(value) => updateRawInput(lineIndex, value)}
                              onCopyTemplate={(text) => void handleCopyRawInputTemplate(text)}
                            />
                          ))}
                        </>
                      ) : (
                        <label className="recognition-cargo-input" key={`${group.key}-${primaryLineIndex}`}>
                          <span>车辆与货物</span>
                          <textarea
                            aria-label={recognitionMode === 'single' && vehicleIndex === 1
                              ? '原文识别'
                              : `第${vehicleIndex}车原文识别`}
                            className="raw-input multi-recognition-card__input"
                            placeholder={RAW_INPUT_EXAMPLE_PLACEHOLDER}
                            readOnly={isReadOnly}
                            value={rawInputs[primaryLineIndex] ?? ''}
                            onChange={(event) => updateRawInput(primaryLineIndex, event.target.value)}
                          />
                        </label>
                      )}
                    </div>
                    {!isReadOnly && isMultiLineMode ? (
                      <Button
                        icon={<Plus aria-hidden="true" size={14} />}
                        onClick={() => addCargoToVehicle(group.key, group.lineIndexes[0])}
                      >
                        添加货物填写框
                      </Button>
                    ) : null}
                  </article>
                )
              })}
            </div>
          </section>

          <div className="draft-top__right">
            <section className={draftInfoPanelClassName}>
              <div className="panel-heading">
                <h2>提货单信息</h2>
                {highlightMissing ? (
                  <span className="muted">建议补充 {attentionMissingFields.length} 项</span>
                ) : null}
              </div>
              <div className="draft-document-grid">
              <FilterGrid variant="compact">
                <SelectField ariaLabel="提货抬头" disabled={isReadOnly || Boolean(bindingFolioResource)} label="提货抬头" options={[...visibleLocal('serviceCompanies').map((company) => ({ value: company.id, label: company.shortName || company.name })), ...directFolioOptions('serviceCompanies')]} sortOptions={false} value={draft.pickupServiceCompanyId || draft.serviceCompanyId} onChange={(value) => selectFolioServiceCompany(value, 'pickupServiceCompanyId')} highlight={hasMissingField('提货抬头')} />
                <SelectField ariaLabel="上游公司" disabled={isReadOnly || Boolean(bindingFolioResource)} label="上游公司" options={[...upstreamCompanyOptions(), ...directFolioOptions('upstreamCompanies')]} sortOptions={false} value={upstreamCompanySelectValue} onChange={selectFolioUpstreamCompany} highlight={hasMissingField('上游公司')} />
                <SelectField ariaLabel={contractRequired ? '合同编号' : '合同编号（选填）'} disabled={isReadOnly} label={contractRequired ? '合同编号' : '合同编号（选填）'} options={contractOptions(upstreamContracts, draft.upstreamContractNumber)} sortOptions={false} value={draft.upstreamContractNumber} onChange={(value) => updateDraft('upstreamContractNumber', value)} highlight={hasMissingField('合同编号')} />
                <TextField label="提货仓" value={draft.pickupWarehouseName} onChange={(value) => updateDraft('pickupWarehouseName', value)} highlight={hasMissingField('提货仓')} readOnly={isReadOnly} />
                <TextField label="提货日期" type="date" value={draft.pickupDate} onChange={(value) => updateDraft('pickupDate', value)} highlight={hasMissingField('提货日期')} readOnly={isReadOnly} />
                <TextField label="填表日期" type="date" value={draft.fillDate} onChange={(value) => updateDraft('fillDate', value)} highlight={hasMissingField('填表日期')} readOnly={isReadOnly} />
                <TextField label="负责人签字" value={bootstrap.documentDefaults.operatorName} onChange={() => undefined} readOnly />
                <TextField label="联系电话" value={bootstrap.documentDefaults.operatorPhone} onChange={() => undefined} readOnly />
              </FilterGrid>
              </div>
            </section>

            <section className={draftInfoPanelClassName}>
              <div className="panel-heading">
                <h2>送货单信息</h2>
              </div>
              <div className="draft-document-grid">
              <FilterGrid variant="compact">
                <SelectField ariaLabel="送货抬头" disabled={isReadOnly || Boolean(bindingFolioResource)} label="送货抬头" options={[...visibleLocal('serviceCompanies').map((company) => ({ value: company.id, label: company.shortName || company.name })), ...directFolioOptions('serviceCompanies')]} sortOptions={false} value={draft.deliveryServiceCompanyId || draft.serviceCompanyId} onChange={(value) => selectFolioServiceCompany(value, 'deliveryServiceCompanyId')} highlight={hasMissingField('送货抬头')} />
                <SelectField ariaLabel="客户" disabled={isReadOnly || Boolean(bindingFolioResource)} label="客户" options={[...visibleLocal('customers').map((customer) => ({ value: customer.id, label: formatCustomerName(customer) })), ...directFolioOptions('customers')]} sortOptions={false} value={draft.customerId} onChange={selectFolioCustomer} highlight={hasMissingField('客户')} />
                <SelectField ariaLabel="共同仓库" disabled={isReadOnly || !draft.customerId || Boolean(bindingFolioResource)} emptyLabel={draft.customerId ? '请选择' : '请先选择客户'} label="共同仓库" options={directFolioOptions('warehouses')} sortOptions={false} value="" onChange={selectFolioWarehouse} />
                <SelectField ariaLabel="下游销售合同编号" disabled={isReadOnly} label="下游销售合同编号" options={contractOptions(downstreamContracts, draft.downstreamContractNumber)} sortOptions={false} value={draft.downstreamContractNumber} onChange={(value) => updateDraft('downstreamContractNumber', value)} />
                <TextField label="发货日期" type="date" value={draft.shippingDate} onChange={(value) => updateDraft('shippingDate', value)} highlight={hasMissingField('提货日期')} readOnly={isReadOnly} />
                <TextField label="收货仓" value={draft.destinationName} onChange={(value) => updateDraft('destinationName', value)} highlight={hasMissingField('收货仓')} readOnly={isReadOnly} />
                <TextField label="收货人" value={draft.receiverName} onChange={(value) => updateDraft('receiverName', value)} highlight={hasMissingField('收货人')} readOnly={isReadOnly} />
                <TextField label="收货电话" value={draft.receiverPhone} onChange={(value) => updateDraft('receiverPhone', value)} highlight={hasMissingField('收货电话')} readOnly={isReadOnly} />
                <ArrivalDateField
                  arrivalDate={draft.arrivalDate}
                  highlight={hasMissingField('到货日期')}
                  offsetDaysText={arrivalOffsetInput}
                  onArrivalDateChange={(value) => updateDraft('arrivalDate', value)}
                  onOffsetDaysChange={updateArrivalOffsetInput}
                  onOffsetStep={(step) => applyArrivalOffsetDays(arrivalOffsetDays + step)}
                  disabled={isReadOnly}
                />
                <TextField label="客户收货时间" value={draft.customerReceivingTime} onChange={(value) => updateDraft('customerReceivingTime', value)} highlight={hasMissingField('客户收货时间')} readOnly={isReadOnly} />
                <TextField label="收货地址" value={draft.receiverAddress} onChange={(value) => updateDraft('receiverAddress', value)} highlight={hasMissingField('收货地址')} readOnly={isReadOnly} />
              </FilterGrid>
              </div>
            </section>

            {renderLineItemsPanel()}
          </div>
        </div>

        <Modal className="draft-signing-modal" open={isSigningOpen} title="签章设置" onClose={() => setIsSigningOpen(false)}>
          <div className="draft-signing-modal__content">
          <p className="muted">签章调整只用于当前草稿，并会随本次导出临时生成。</p>
          <fieldset className="draft-stamp-options">
            <legend>本次用章</legend>
            <CheckboxField
              checked={draft.pickupStampEnabled !== false}
              disabled={isReadOnly}
              label="提货单使用主体用章"
              onCheckedChange={(pickupStampEnabled) => onDraftChange({ ...draft, pickupStampEnabled })}
            />
            <CheckboxField
              checked={draft.deliveryStampEnabled !== false}
              disabled={isReadOnly}
              label="送货单使用主体用章"
              onCheckedChange={(deliveryStampEnabled) => onDraftChange({ ...draft, deliveryStampEnabled })}
            />
            <small className="muted">默认均使用；取消仅影响本次制单。</small>
          </fieldset>
          {!isReadOnly ? (
            <div className="signing-composer">
              <SelectField
                ariaLabel="目标单据"
                label="目标单据"
                options={[{ value: 'pickup', label: '提货单' }, { value: 'delivery', label: '送货单' }]}
                sortOptions={false}
                value={signingTargetSide}
                onChange={(value) => setSigningTargetSide(value as DocumentSide)}
              />
              <div className="signing-add-group">
                <SelectField
                  ariaLabel="签名素材"
                  emptyLabel={signaturePresets.length ? '请选择' : '暂无签名'}
                  label="签名素材"
                  options={signaturePresets.map((preset) => ({ value: preset.id, label: preset.isDefault ? `${preset.name}（默认）` : preset.name }))}
                  sortOptions={false}
                  value={selectedSignaturePresetId}
                  onChange={setSelectedSignaturePresetId}
                />
                <Button onClick={() => addSignatureLayer('signature')}>
                  加入签名
                </Button>
              </div>
              <div className="signing-add-group">
                <SelectField ariaLabel="图章素材" emptyLabel={stampPresets.length ? '请选择' : '当前主体未绑定图章'} label="图章素材" options={stampPresets.map((preset) => ({ value: preset.id, label: preset.isDefault ? `${preset.name}（默认）` : preset.name }))} sortOptions={false} value={selectedStampPresetId} onChange={setSelectedStampPresetId} />
                <Button onClick={() => addSignatureLayer('stamp')}>
                  加入图章
                </Button>
              </div>
            </div>
          ) : null}
          {!isReadOnly ? (
            <div className="signing-workspace">
              <fieldset className="signing-layer-panel">
                <legend>
                  <strong>已添加</strong>
                  <span>{signatureLayers.pickup.length + signatureLayers.delivery.length} 个图层</span>
                </legend>
                <div className="signing-layer-list" aria-label="已添加签章">
                  {(['pickup', 'delivery'] as DocumentSide[]).flatMap((side) =>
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
                          <span>{layer.name} · {sideLabel(side)}</span>
                          <small>{signingKindLabel(layer.kind)}</small>
                        </button>
                        <button
                          aria-label={`删除签章图层 ${layer.name}`}
                          className="table-action table-action--danger"
                          onClick={() => removeSignatureLayer(side, layer.id)}
                          type="button"
                        >
                          <Trash2 aria-hidden="true" size={14} />
                        </button>
                      </div>
                    )),
                  )}
                  {signatureLayers.pickup.length + signatureLayers.delivery.length === 0 ? (
                    <EmptyState className="muted signing-empty-state" title={null} message="暂无签章图层。" />
                  ) : null}
                </div>
              </fieldset>
              <fieldset className="signing-adjustment-panel">
                <legend>
                  <strong>位置与样式</strong>
                  <span>{selectedLayer ? selectedLayer.name : '选择图层后调整'}</span>
                </legend>
                {selectedLayer && selectedSignatureLayer ? (
                  <div className="signature-adjustments">
                    <TextField
                      label="横向位置"
                      type="number"
                      value={String(selectedLayer.x)}
                      onChange={(value) => updateSignatureLayer('x', value)}
                    />
                    <TextField
                      label="纵向位置"
                      type="number"
                      value={String(selectedLayer.y)}
                      onChange={(value) => updateSignatureLayer('y', value)}
                    />
                    <TextField
                      label="宽度"
                      type="number"
                      value={String(selectedLayer.width)}
                      onChange={(value) => updateSignatureLayer('width', value)}
                    />
                    <TextField
                      label="高度"
                      type="number"
                      value={String(selectedLayer.height)}
                      onChange={(value) => updateSignatureLayer('height', value)}
                    />
                    <TextField
                      label="角度"
                      type="number"
                      value={String(selectedLayer.rotation)}
                      onChange={(value) => updateSignatureLayer('rotation', value)}
                    />
                    <Button
                      className="signature-default-save"
                      onClick={() => void saveSelectedSignatureLayerAsPresetDefault()}
                    >
                      保存为默认参数
                    </Button>
                  </div>
                ) : (
                  <EmptyState
                    className="muted signing-empty-state"
                    title={null}
                    message="从左侧或预览图选择一个签名或图章后，可调整位置、大小和角度。"
                  />
                )}
              </fieldset>
            </div>
          ) : null}
          </div>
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
              onActivateField={isReadOnly ? () => undefined : setActivePreviewField}
              onChangeField={isReadOnly ? () => undefined : updatePreviewField}
              onChangeSignatureLayer={isReadOnly ? undefined : updateSignatureLayerValues}
              onSelectSignatureLayer={isReadOnly ? () => undefined : setSelectedSignatureLayer}
              selectedSignatureLayer={selectedSignatureLayer}
              zoom="fit"
            />
          </div>
        </section>
      </div>
    </Page>
  )
}
