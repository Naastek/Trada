import { displayRemark } from '@trada/ui/displayRemark'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BookUser,
  Building2,
  ChevronDown,
  Copy,
  Database,
  Download,
  FileText,
  LogOut,
  Minus,
  Package,
  Pencil,
  Plus,
  ScrollText,
  Settings,
  Signature,
  Trash2,
  UserRound,
  Warehouse,
} from 'lucide-react'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { normalizeBatchText } from '@trada/formdesk-domain/intake'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { Button, IconButton, TextAction } from '@trada/ui/controls'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { FloatingAction, FloatingPopover, FloatingToolbar } from '@trada/ui/floating'
import { HelpTip, Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { Checkbox, CheckboxField } from '@trada/ui/checkbox'
import { Field as TextField, FileInput, SelectField } from '@trada/ui/form'
import { AppShell, MobileMenuLogoutAction, PermissionDebugFloatingNotice as PermissionDebugNotice } from '@trada/ui/shell'
import { TableActions } from '@trada/ui/layout'
import { TableEmptyState } from '@trada/ui/table'
import {
  AccessDeniedScreen as SharedAccessDeniedScreen,
  PassAuthRedirectScreen as SharedPassAuthRedirectScreen,
  SessionExpiredDialog,
} from '@trada/ui/authScreens'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import type { ToastTone } from '@trada/ui/toast'

import { recognizeDraftFromRawInput } from '../shared/autoFill'
import {
  applyCustomerServiceCompanyDefaults,
  calculateArrivalDate,
  createBlankDraftValues,
  createEmptyLineItem,
  DEFAULT_ARRIVAL_OFFSET_DAYS,
  draftRequiresContract,
  getDraftAttentionMissingFields,
  getDraftExportMissingFields,
  findReceiverWarehouseMatch,
  readArrivalOffsetDays,
  syncDraftFromLineItems,
  syncReceiverWarehouseFromMasterData,
  todayInputValue,
} from '../shared/draftModel'
import { resolveDocument } from '../shared/documentResolver'
import { getProductFormalName, getProductInternalName } from '../shared/productDisplay'
import {
  applyAutomaticSigningLayers,
  createEmptySignatureLayers,
  createSignatureLayerFromPreset,
  getSigningPresetDefaultLayers,
} from '../shared/signingLayers'
import {
  DocumentPreview,
  type PreviewEditableField,
  type PreviewFieldOption,
  type PreviewFieldValues,
} from './components/DocumentPreview'
import { DOCUMENT_DETAIL_LINE_COUNT } from '../shared/documentLines'
import { optimizeSigningImageDataUrl, readOptimizedSigningImage } from './signingImage'
import {
  clearCachedBootstrap,
  clearLegacyBridgeBootstrapHandoff,
  downloadDocumentPdfs,
  fetchBootstrapWithCache,
  requestErrorMessage,
  requestErrorStatus,
  requestJson,
  refreshPassAuthSession,
  revokePassAuthSession,
  SESSION_EXPIRED_EVENT,
} from './api/client'
import { dispatchFormDeskToast } from './components/toastEvents'
import { FolioChangeInbox } from './folio/FolioChangeInbox'
import { FolioCreateModal } from './folio/FolioCreateModal'
import { FolioLogoLink } from './folio/FolioLogoLink'
import {
  folioRoleLabel,
  folioStatusLabel,
  type FolioCatalogPayload,
  type FolioCreateKind,
  type FolioCreateValues,
} from './folio/types'
import type {
  BootstrapPayload,
  ContractRecord,
  CustomerAssignmentsPayload,
  CreateRecordInputMap,
  MasterDataSet,
  MasterDataVisibilityPayload,
  MasterDataVisibilityResource,
  CustomerRecord,
  DraftFormValues,
  DraftLineItem,
  ResolvedDocumentDraft,
  ResolvedDocumentLineItem,
  SignatureLayer,
  SignatureLayerState,
  SigningLayerGeometry,
  SigningPresetDefaultLayers,
  SigningPresetInput,
  SigningPresetKind,
  SigningPresetRecord,
  UpstreamCompanyRecord,
  UserRecord,
} from '../shared/types'

type MasterDataSettingsPanel =
  | 'customers'
  | 'upstreamCompanies'
  | 'serviceCompanies'
  | 'products'
  | 'contracts'
  | 'warehouses'
type SettingsPanel = MasterDataSettingsPanel | 'signingPresets'
type ViewKey = 'draft' | SettingsPanel | 'settings' | 'accounts'
type DocumentSide = 'pickup' | 'delivery'
type FieldHighlight = false | 'required' | 'optional'

type FormDeskPagePermissionKey =
  | 'formdesk.page.draft'
  | 'formdesk.page.customers'
  | 'formdesk.page.serviceCompanies'
  | 'formdesk.page.upstreamCompanies'
  | 'formdesk.page.products'
  | 'formdesk.page.contracts'
  | 'formdesk.page.warehouses'
  | 'formdesk.page.signingPresets'
  | 'formdesk.page.settings'
  | 'formdesk.page.accounts'

function displayDate(value: string | null | undefined, fallback = '/') {
  const normalized = value?.trim() ?? ''
  return normalized ? normalized.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1/$2/$3') : fallback
}
type NavItem = { id: ViewKey; label: string; icon: typeof FileText; permissionKey: FormDeskPagePermissionKey }
type LocationHashMode = 'push' | 'replace'
type DataTableColumnKind =
  | 'customer'
  | 'name'
  | 'short-name'
  | 'company'
  | 'assignees'
  | 'alias'
  | 'spec'
  | 'unit'
  | 'requirement'
  | 'contract-number'
  | 'contract-type'
  | 'date'
  | 'description'
  | 'destination'
  | 'receiver'
  | 'phone'
  | 'address'
  | 'username'
  | 'role'
  | 'signature'
  | 'permissions'
  | 'actions'
  | 'tax-id'
  | 'group'
  | 'contact'
  | 'status'
  | 'code'
  | 'category'
type DataTableColumn = { label: string; kind: DataTableColumnKind; nowrap?: boolean }
type RecognitionMode = 'single' | 'multi'
type DraftVehicleGroup = { key: string; lineIndexes: number[] }
type RecognitionVehicleGroup = DraftVehicleGroup & { isPlaceholder: boolean }

const viewKeys: readonly ViewKey[] = [
  'draft',
  'customers',
  'upstreamCompanies',
  'serviceCompanies',
  'products',
  'contracts',
  'warehouses',
  'signingPresets',
  'settings',
  'accounts',
]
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

const BLANK_PREVIEW_VALUE = '\u200b'
const APP_NAME = 'FormDesk'
const APP_SWITCH_OPTIONS = appSwitchOptionsFor('formdesk')
const PREVIEW_FIELDS: PreviewEditableField[] = [
  'serviceCompanyId',
  'customerId',
  'productId',
  'upstreamCompanyName',
  'pickupWarehouseName',
  'originName',
  'destinationName',
  'receiverWarehouseName',
  'receiverName',
  'receiverPhone',
  'receiverAddress',
  'pickupDate',
  'shippingDate',
  'arrivalDate',
  'fillDate',
  'pickupTonnage',
  'deliveryTonnage',
  'pickupQuantity',
  'deliveryQuantity',
  'shipmentQuantity',
  'batch',
  'upstreamContractNumber',
  'downstreamContractNumber',
  'customerReceivingTime',
  'vehicleNumber',
  'vehicleType',
  'driverName',
  'driverPhone',
  'driverIdCard',
  'pickupNotes',
  'deliveryNotes',
]

const BLANK_PREVIEW_FIELD_VALUES = Object.fromEntries(
  PREVIEW_FIELDS.map((field) => [field, '']),
) as PreviewFieldValues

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

function formatCustomerName(customer: CustomerRecord | undefined): string {
  if (!customer) {
    return ''
  }

  return customer.shortName && customer.shortName !== customer.name
    ? `${customer.shortName}（${customer.name}）`
    : customer.name
}

function tableColumnClassName(block: string, column: DataTableColumn): string {
  return `${block}__col ${block}__col--${column.kind}`
}

function tableCellClassName(column: DataTableColumn, extraClassName = ''): string | undefined {
  const classNames = [
    extraClassName,
    column.nowrap ? 'data-table__cell--nowrap' : '',
    column.kind === 'actions' ? 'data-table__cell--actions' : '',
  ].filter(Boolean)

  return classNames.length ? classNames.join(' ') : undefined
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

function compareContractsByAddedDateDesc(a: ContractRecord, b: ContractRecord): number {
  const dateOrder = b.addedDate.localeCompare(a.addedDate)

  if (dateOrder !== 0) {
    return dateOrder
  }

  return a.contractNumber.localeCompare(b.contractNumber, 'zh-Hans-CN')
}

function sortContractsByAddedDateDesc(contracts: ContractRecord[]): ContractRecord[] {
  return [...contracts].sort(compareContractsByAddedDateDesc)
}

function defaultWarehouseCustomerFilter(bootstrap: BootstrapPayload): string {
  if (isAdminUser(bootstrap.currentUser)) {
    return ''
  }

  const visibleCustomerIds = new Set(bootstrap.masterData.customers.map((customer) => customer.id))

  return (bootstrap.currentUser.customerIds ?? []).find((customerId) => visibleCustomerIds.has(customerId)) ?? ''
}

function contractTypeLabel(type: ContractRecord['contractType']): string {
  if (type === 'upstream') return '上游采购'
  if (type === 'downstream') return '下游销售'
  return '通用'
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

function sideLabel(side: DocumentSide): string {
  return side === 'pickup' ? '提货单' : '送货单'
}

function signingKindLabel(kind: SigningPresetKind): string {
  return kind === 'signature' ? '签名' : '图章'
}

function isAdminUser(user: UserRecord): boolean {
  return user.role === 'admin'
}

function userRoleLabel(user: UserRecord): string {
  if (user.role === 'admin') return '管理员'
  return '普通用户'
}

function parseViewHash(hash: string): ViewKey | null {
  const value = decodeURIComponent(hash.replace(/^#/, '')).trim()

  return viewKeys.includes(value as ViewKey) ? (value as ViewKey) : null
}

function getInitialActiveView(): ViewKey {
  if (typeof window === 'undefined') {
    return 'draft'
  }

  return parseViewHash(window.location.hash) ?? 'draft'
}

function writeActiveViewHash(view: ViewKey, mode: LocationHashMode = 'push') {
  if (typeof window === 'undefined') {
    return
  }

  const nextHash = `#${encodeURIComponent(view)}`

  if (window.location.hash === nextHash) {
    return
  }

  if (mode === 'replace') {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${nextHash}`)
    return
  }

  window.location.hash = nextHash
}

function isSigningPresetVisibleForUser(preset: SigningPresetRecord, user: UserRecord): boolean {
  return preset.kind !== 'signature' || preset.userId === user.id
}

function canManageSigningPreset(preset: SigningPresetRecord, user: UserRecord): boolean {
  if (!canWriteSigningPresetsForUser(user)) {
    return false
  }

  return preset.kind === 'signature' ? preset.userId === user.id : isAdminUser(user)
}

function signingPresetDefaultScopeMatches(
  current: SigningPresetRecord,
  saved: SigningPresetRecord,
): boolean {
  if (current.kind !== saved.kind) {
    return false
  }

  return current.kind !== 'signature' || (current.userId ?? '') === (saved.userId ?? '')
}

function signingPresetOwnerLabel(preset: SigningPresetRecord, users: UserRecord[], currentUser: UserRecord): string {
  if (preset.kind !== 'signature') {
    return ''
  }

  const owner = users.find((user) => user.id === preset.userId)

  if (owner) {
    return owner.name || owner.username
  }

  if (preset.userId === currentUser.id) {
    return currentUser.name || currentUser.username
  }

  return preset.userId ? '未知用户' : '未关联用户'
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

function createEmptySigningPresetForm(
  kind: SigningPresetKind = 'signature',
  currentUser?: UserRecord,
): SigningPresetInput {
  return {
    kind,
    name: '',
    imageData: '',
    userId: kind === 'signature' ? currentUser?.id ?? '' : '',
    serviceCompanyId: '',
    isDefault: false,
    documentSides: ['pickup', 'delivery'],
    defaultLayers: getSigningPresetDefaultLayers({ kind }),
  }
}

function createEmptyServiceCompanyForm(): CreateRecordInputMap['serviceCompanies'] {
  return {
    name: '',
    shortName: '',
    stamp: {
      name: '',
      imageData: '',
      documentSides: ['pickup', 'delivery'],
    },
  }
}

function signingPresetToForm(preset: SigningPresetRecord): SigningPresetInput {
  return {
    kind: preset.kind,
    name: preset.name,
    imageData: preset.imageData,
    userId: preset.userId ?? '',
    serviceCompanyId: preset.serviceCompanyId ?? '',
    isDefault: preset.isDefault,
    documentSides: preset.documentSides ?? ['pickup', 'delivery'],
    defaultLayers: getSigningPresetDefaultLayers(preset),
  }
}

function updateSigningDefaultLayer(
  defaultLayers: SigningPresetDefaultLayers | undefined,
  kind: SigningPresetKind,
  side: DocumentSide,
  field: keyof SigningLayerGeometry,
  value: string,
): SigningPresetDefaultLayers {
  const numericValue = Number.parseInt(value, 10)
  const nextValue = Number.isFinite(numericValue) ? numericValue : 0
  const current = defaultLayers ?? getSigningPresetDefaultLayers({ kind })

  return {
    ...current,
    [side]: {
      ...current[side],
      [field]: nextValue,
    },
  }
}

function createBlankPreviewLineItem(): ResolvedDocumentLineItem {
  return {
    productId: BLANK_PREVIEW_VALUE,
    productName: BLANK_PREVIEW_VALUE,
    productSpecification: BLANK_PREVIEW_VALUE,
    productUnit: BLANK_PREVIEW_VALUE,
    vehicleNumber: BLANK_PREVIEW_VALUE,
    vehicleType: BLANK_PREVIEW_VALUE,
    driverName: BLANK_PREVIEW_VALUE,
    driverPhone: BLANK_PREVIEW_VALUE,
    driverIdCard: BLANK_PREVIEW_VALUE,
    pickupTonnage: BLANK_PREVIEW_VALUE,
    deliveryTonnage: BLANK_PREVIEW_VALUE,
    pickupQuantity: BLANK_PREVIEW_VALUE,
    deliveryQuantity: BLANK_PREVIEW_VALUE,
    shipmentQuantity: BLANK_PREVIEW_VALUE,
    batch: BLANK_PREVIEW_VALUE,
    pickupNotes: BLANK_PREVIEW_VALUE,
    deliveryNotes: BLANK_PREVIEW_VALUE,
  }
}

function createSigningPresetPreviewLayers(form: SigningPresetInput): SignatureLayerState {
  if (!form.imageData) {
    return createEmptySignatureLayers()
  }

  const defaultLayers = form.defaultLayers ?? getSigningPresetDefaultLayers(form)
  const name = form.name.trim() || signingKindLabel(form.kind)
  const createLayer = (side: DocumentSide): SignatureLayer => ({
    id: `signing-default-preview-${side}`,
    kind: form.kind,
    name,
    imageUrl: form.imageData,
    ...defaultLayers[side],
  })

  return {
    pickup: form.kind === 'stamp' && !(form.documentSides ?? ['pickup', 'delivery']).includes('pickup') ? [] : [createLayer('pickup')],
    delivery: form.kind === 'stamp' && !(form.documentSides ?? ['pickup', 'delivery']).includes('delivery') ? [] : [createLayer('delivery')],
  }
}

function createBlankSigningPreviewDraft(signatureLayers: SignatureLayerState): ResolvedDocumentDraft {
  const lineItems = Array.from({ length: DOCUMENT_DETAIL_LINE_COUNT }, createBlankPreviewLineItem)
  const deliveryDocument: ResolvedDocumentDraft['deliveryDocument'] = {
    title: '送货单',
    serviceCompanyName: BLANK_PREVIEW_VALUE,
    customerName: BLANK_PREVIEW_VALUE,
    downstreamContractNumber: BLANK_PREVIEW_VALUE,
    shippingDate: BLANK_PREVIEW_VALUE,
    arrivalDate: BLANK_PREVIEW_VALUE,
    originName: BLANK_PREVIEW_VALUE,
    destinationName: BLANK_PREVIEW_VALUE,
    receiverWarehouseName: BLANK_PREVIEW_VALUE,
    receiverName: BLANK_PREVIEW_VALUE,
    receiverPhone: BLANK_PREVIEW_VALUE,
    receiverAddress: BLANK_PREVIEW_VALUE,
    customerReceivingTime: BLANK_PREVIEW_VALUE,
    productName: BLANK_PREVIEW_VALUE,
    productSpecification: BLANK_PREVIEW_VALUE,
    productUnit: BLANK_PREVIEW_VALUE,
    deliveryTonnage: BLANK_PREVIEW_VALUE,
    deliveryQuantity: BLANK_PREVIEW_VALUE,
    shipmentQuantity: BLANK_PREVIEW_VALUE,
    vehicleNumber: BLANK_PREVIEW_VALUE,
    vehicleType: BLANK_PREVIEW_VALUE,
    driverName: BLANK_PREVIEW_VALUE,
    driverPhone: BLANK_PREVIEW_VALUE,
    driverIdCard: BLANK_PREVIEW_VALUE,
    batch: BLANK_PREVIEW_VALUE,
    notes: BLANK_PREVIEW_VALUE,
    lineItems,
    totalShipmentQuantity: BLANK_PREVIEW_VALUE,
    signatureLayers,
  }

  return {
    pickupDocument: {
      title: '提货委托书（汽车自提）',
      upstreamCompanyName: BLANK_PREVIEW_VALUE,
      serviceCompanyName: BLANK_PREVIEW_VALUE,
      vehicleNumber: BLANK_PREVIEW_VALUE,
      productName: BLANK_PREVIEW_VALUE,
      productSpecification: BLANK_PREVIEW_VALUE,
      productUnit: BLANK_PREVIEW_VALUE,
      pickupTonnage: BLANK_PREVIEW_VALUE,
      pickupQuantity: BLANK_PREVIEW_VALUE,
      shipmentQuantity: BLANK_PREVIEW_VALUE,
      driverName: BLANK_PREVIEW_VALUE,
      driverPhone: BLANK_PREVIEW_VALUE,
      driverIdCard: BLANK_PREVIEW_VALUE,
      pickupDate: BLANK_PREVIEW_VALUE,
      pickupWarehouseName: BLANK_PREVIEW_VALUE,
      pickupNotes: BLANK_PREVIEW_VALUE,
      contractNumber: BLANK_PREVIEW_VALUE,
      contractRequired: true,
      fillDate: BLANK_PREVIEW_VALUE,
      operatorName: BLANK_PREVIEW_VALUE,
      operatorPhone: BLANK_PREVIEW_VALUE,
      lineItems,
      signatureLayers,
    },
    deliveryDocument,
    deliveryDocuments: [deliveryDocument],
  }
}

function createDraftWithBootstrap(bootstrap: BootstrapPayload): DraftFormValues {
  return createBlankDraftValues(bootstrap)
}

function serializeDraftState(draft: DraftFormValues | null): string {
  return draft ? JSON.stringify(draft) : ''
}

type InitialAppState = {
  bootstrap: BootstrapPayload | null
  cleanDraftSnapshot: string
  draft: DraftFormValues | null
  loading: boolean
}

function createInitialAppState(): InitialAppState {
  clearLegacyBridgeBootstrapHandoff()

  return {
    bootstrap: null,
    cleanDraftSnapshot: '',
    draft: null,
    loading: true,
  }
}

function hasManualSignatureLayers(layers: SignatureLayerState): boolean {
  return layers.pickup.length > 0 || layers.delivery.length > 0
}

function buildSavedDataExport(bootstrap: BootstrapPayload) {
  return {
    exportedAt: new Date().toISOString(),
    exportedBy: {
      id: bootstrap.currentUser.id,
      username: bootstrap.currentUser.username,
      name: bootstrap.currentUser.name,
      phone: bootstrap.currentUser.phone,
      customerIds: bootstrap.currentUser.customerIds ?? [],
      signatureImage: bootstrap.currentUser.signatureImage ?? '',
    },
    masterData: bootstrap.masterData,
    signingPresets: bootstrap.signingPresets,
  }
}

function downloadJsonFile(fileName: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')

  anchor.href = url
  anchor.download = fileName
  anchor.click()
  URL.revokeObjectURL(url)
}

const settingsPanelLabels: Record<SettingsPanel, string> = {
  customers: '客户',
  serviceCompanies: '主体',
  upstreamCompanies: '上游',
  products: '产品',
  contracts: '合同',
  warehouses: '仓库',
  signingPresets: '签章',
}

function isFolioCatalogPanel(
  panel: SettingsPanel,
): panel is 'customers' | 'upstreamCompanies' | 'serviceCompanies' | 'products' {
  return panel === 'customers'
    || panel === 'upstreamCompanies'
    || panel === 'serviceCompanies'
    || panel === 'products'
}

function usesSettingsModal(
  panel: SettingsPanel,
): panel is 'customers' | 'upstreamCompanies' | 'serviceCompanies' | 'products' | 'warehouses' {
  return isFolioCatalogPanel(panel) || panel === 'warehouses'
}

function createActionLabel(panel: MasterDataSettingsPanel): string {
  if (panel === 'customers') return '新建客户'
  if (panel === 'serviceCompanies') return '新建主体'
  if (panel === 'upstreamCompanies') return '新建上游'
  if (panel === 'products') return '新建产品'
  if (panel === 'warehouses') return '新建仓库'
  return '新建合同'
}

const settingsTableColumns: Record<MasterDataSettingsPanel, DataTableColumn[]> = {
  customers: [
    { label: '单位名称', kind: 'name' },
    { label: '税号', kind: 'tax-id' },
    { label: '往来集团', kind: 'group' },
    { label: '角色', kind: 'role', nowrap: true },
    { label: '联系人', kind: 'contact' },
    { label: '联系电话', kind: 'phone', nowrap: true },
    { label: '状态', kind: 'status', nowrap: true },
    { label: '负责用户', kind: 'assignees' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  serviceCompanies: [
    { label: '单位名称', kind: 'name' },
    { label: '简称', kind: 'short-name' },
    { label: '税号', kind: 'tax-id' },
    { label: '状态', kind: 'status', nowrap: true },
    { label: '可见用户', kind: 'assignees' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  upstreamCompanies: [
    { label: '单位名称', kind: 'name' },
    { label: '税号', kind: 'tax-id' },
    { label: '往来集团', kind: 'group' },
    { label: '角色', kind: 'role', nowrap: true },
    { label: '联系人', kind: 'contact' },
    { label: '联系电话', kind: 'phone', nowrap: true },
    { label: '状态', kind: 'status', nowrap: true },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  products: [
    { label: '编号', kind: 'code', nowrap: true },
    { label: '名称', kind: 'name' },
    { label: '品类', kind: 'category' },
    { label: '规格', kind: 'spec' },
    { label: '状态', kind: 'status', nowrap: true },
    { label: '可见用户', kind: 'assignees' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  contracts: [
    { label: '绑定客户', kind: 'customer' },
    { label: '合同编号', kind: 'contract-number', nowrap: true },
    { label: '合同类型', kind: 'contract-type', nowrap: true },
    { label: '添加日期', kind: 'date', nowrap: true },
    { label: '说明', kind: 'description' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  warehouses: [
    { label: '绑定客户', kind: 'customer' },
    { label: '到货仓/目的地', kind: 'destination' },
    { label: '收货人', kind: 'receiver' },
    { label: '收货电话', kind: 'phone', nowrap: true },
    { label: '收货地址', kind: 'address' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
}

const settingsTableEmptyCopy: Record<MasterDataSettingsPanel, { title: string; message: string }> = {
  customers: { title: '暂无客户', message: '新增客户后会显示在这里。' },
  serviceCompanies: { title: '暂无主体', message: '新增主体后会显示在这里。' },
  upstreamCompanies: { title: '暂无上游公司', message: '新增上游公司后会显示在这里。' },
  products: { title: '暂无产品', message: '新增产品后会显示在这里。' },
  contracts: { title: '暂无合同', message: '新增合同后会显示在这里。' },
  warehouses: { title: '暂无仓库', message: '新增仓库后会显示在这里。' },
}

const settingsNavItems: NavItem[] = [
  { id: 'customers', label: settingsPanelLabels.customers, icon: BookUser, permissionKey: 'formdesk.page.customers' },
  { id: 'serviceCompanies', label: settingsPanelLabels.serviceCompanies, icon: Building2, permissionKey: 'formdesk.page.serviceCompanies' },
  { id: 'upstreamCompanies', label: settingsPanelLabels.upstreamCompanies, icon: Database, permissionKey: 'formdesk.page.upstreamCompanies' },
  { id: 'products', label: settingsPanelLabels.products, icon: Package, permissionKey: 'formdesk.page.products' },
  { id: 'contracts', label: settingsPanelLabels.contracts, icon: ScrollText, permissionKey: 'formdesk.page.contracts' },
  { id: 'warehouses', label: settingsPanelLabels.warehouses, icon: Warehouse, permissionKey: 'formdesk.page.warehouses' },
  { id: 'signingPresets', label: settingsPanelLabels.signingPresets, icon: Signature, permissionKey: 'formdesk.page.signingPresets' },
]

const masterDataWritePermissionKeys: Record<MasterDataSettingsPanel, string> = {
  customers: 'formdesk.masterData.customers.write',
  serviceCompanies: 'formdesk.masterData.serviceCompanies.write',
  upstreamCompanies: 'formdesk.masterData.upstreamCompanies.write',
  products: 'formdesk.masterData.products.write',
  contracts: 'formdesk.masterData.contracts.write',
  warehouses: 'formdesk.masterData.warehouses.write',
}

function isSettingsPanel(view: ViewKey): view is SettingsPanel {
  return view !== 'draft' && view !== 'settings' && view !== 'accounts'
}

function formDeskEffectivePermissionKeys(user: UserRecord): string[] | null {
  const keys = user.modulePermissions?.effectivePermissionKeys
  return Array.isArray(keys) ? keys : null
}

function canAccessFormDeskPermission(user: UserRecord, permissionKey: string): boolean {
  const keys = formDeskEffectivePermissionKeys(user)
  if (!keys) return true

  return keys.includes(permissionKey)
}

function viewPermissionKey(view: ViewKey): FormDeskPagePermissionKey {
  if (view === 'draft') return 'formdesk.page.draft'
  if (view === 'settings') return 'formdesk.page.settings'
  if (view === 'accounts') return 'formdesk.page.accounts'
  return `formdesk.page.${view}` as FormDeskPagePermissionKey
}

function canAccessFormDeskView(user: UserRecord, view: ViewKey): boolean {
  return canAccessFormDeskPermission(user, viewPermissionKey(view))
}

function canWriteMasterDataPanel(user: UserRecord, resource: MasterDataSettingsPanel): boolean {
  if (!formDeskEffectivePermissionKeys(user)) {
    return true
  }

  return canAccessFormDeskView(user, resource) &&
    canAccessFormDeskPermission(user, masterDataWritePermissionKeys[resource])
}

function canManageVisibilityAssignmentsForUser(
  user: UserRecord,
  resource: 'customers' | MasterDataVisibilityResource,
): boolean {
  if (!formDeskEffectivePermissionKeys(user)) {
    return isAdminUser(user)
  }

  return canAccessFormDeskView(user, resource) &&
    canAccessFormDeskPermission(user, 'formdesk.customerAssignments.manage')
}

function canWriteSigningPresetsForUser(user: UserRecord): boolean {
  if (!formDeskEffectivePermissionKeys(user)) {
    return true
  }

  return canAccessFormDeskView(user, 'signingPresets') &&
    canAccessFormDeskPermission(user, 'formdesk.signingPresets.write')
}

function canExportSavedDataForUser(user: UserRecord): boolean {
  if (!formDeskEffectivePermissionKeys(user)) {
    return true
  }

  return canAccessFormDeskView(user, 'settings') &&
    canAccessFormDeskPermission(user, 'formdesk.settings.exportData')
}

function firstAccessibleFormDeskView(user: UserRecord): ViewKey {
  return createNavigationItems(user)[0]?.id ?? 'draft'
}

function createNavigationItems(user: UserRecord): NavItem[] {
  const items: NavItem[] = [
    { id: 'draft', label: '制单台', icon: FileText, permissionKey: 'formdesk.page.draft' },
    ...settingsNavItems,
    { id: 'settings', label: '设置', icon: Settings, permissionKey: 'formdesk.page.settings' },
    { id: 'accounts', label: '账号', icon: UserRound, permissionKey: 'formdesk.page.accounts' },
  ]

  return items.filter((item) => canAccessFormDeskPermission(user, item.permissionKey))
}

function viewLabel(view: ViewKey): string {
  if (view === 'draft') return '制单台'
  if (view === 'settings') return '设置'
  if (view === 'accounts') return '账号'
  return settingsPanelLabels[view]
}

function PassAuthRedirectScreen() {
  return <SharedPassAuthRedirectScreen eyebrow={`${APP_NAME} 1.0`} module="formdesk" />
}

function AccessDeniedScreen({ message }: { message: string }) {
  return <SharedAccessDeniedScreen eyebrow={`${APP_NAME} 1.0`} heading="暂无 FormDesk 访问权限" message={message} />
}

function FormDeskSidebarNav({
  activeView,
  user,
  onNavigate,
}: {
  activeView: ViewKey
  user: UserRecord
  onNavigate: (view: ViewKey) => Promise<boolean>
}) {
  const navItems = createNavigationItems(user)
  const mainNavItems = navItems.filter((item) => item.id !== 'accounts')
  const accountItem = navItems.find((item) => item.id === 'accounts')
  const renderItem = (item: NavItem) => {
    const Icon = item.icon

    return (
      <button
        key={item.id}
        aria-current={activeView === item.id ? 'page' : undefined}
        className={activeView === item.id ? 'nav-item nav-item--active' : 'nav-item'}
        onClick={() => void onNavigate(item.id)}
        type="button"
      >
        <Icon aria-hidden="true" size={16} />
        <span className="nav-item__label">{item.label}</span>
      </button>
    )
  }

  return (
    <>
      <nav aria-label="主导航" className="nav-list sidebar-main-nav">
        {mainNavItems[0] ? renderItem(mainNavItems[0]) : null}
        {mainNavItems.length > 1 ? <div aria-hidden="true" className="nav-separator" /> : null}
        {mainNavItems.slice(1).map(renderItem)}
      </nav>
      {accountItem ? (
        <nav aria-label="账号导航" className="nav-list sidebar-account-nav">
          {renderItem(accountItem)}
        </nav>
      ) : null}
    </>
  )
}

function FormDeskMobileMenu({
  activeView,
  logoutDisabled,
  user,
  onLogout,
  onNavigate,
}: {
  activeView: ViewKey
  logoutDisabled: boolean
  user: UserRecord
  onLogout: () => void
  onNavigate: (view: ViewKey) => Promise<void>
}) {
  const navItems = createNavigationItems(user)

  return (
    <>
      {navItems.map((item) => {
        const Icon = item.icon

        return (
          <button
            key={item.id}
            aria-current={activeView === item.id ? 'page' : undefined}
            className={activeView === item.id ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
            onClick={() => void onNavigate(item.id)}
            type="button"
          >
            <Icon aria-hidden="true" size={16} />
            <span>{item.label}</span>
          </button>
        )
      })}
      {APP_SWITCH_OPTIONS.map((option) => (
        <a
          aria-current={option.current ? 'page' : undefined}
          aria-label={`${option.label} ${option.description}`}
          className="mobile-menu__item"
          href={option.href}
          key={option.label}
          onClick={option.current ? (event) => event.preventDefault() : undefined}
        >
          <span>{option.label}</span>
          <strong>{option.description}</strong>
        </a>
      ))}
      <MobileMenuLogoutAction disabled={logoutDisabled} onLogout={onLogout} />
    </>
  )
}

function ArrivalDateField({
  arrivalDate,
  highlight = false,
  offsetDaysText,
  disabled = false,
  onArrivalDateChange,
  onOffsetDaysChange,
  onOffsetStep,
}: {
  arrivalDate: string
  highlight?: boolean | FieldHighlight
  offsetDaysText: string
  disabled?: boolean
  onArrivalDateChange: (value: string) => void
  onOffsetDaysChange: (value: string) => void
  onOffsetStep: (step: number) => void
}) {
  const isRequiredHighlight = highlight === true || highlight === 'required'
  const className = [
    'field field--arrival-date',
    isRequiredHighlight ? 'field--missing' : '',
    highlight === 'optional' ? 'field--optional' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={className}>
      <span>到货日期</span>
      <div className="arrival-date-control">
        <input
          aria-label="到货日期"
          aria-invalid={isRequiredHighlight || undefined}
          disabled={disabled}
          type="date"
          value={arrivalDate}
          onChange={(event) => onArrivalDateChange(event.target.value)}
        />
        <div className="arrival-offset-control" aria-label="到货日期偏移">
          <button
            aria-label="到货日期减少一天"
            className="arrival-offset-control__button"
            disabled={disabled}
            onClick={() => onOffsetStep(-1)}
            type="button"
          >
            <Minus aria-hidden="true" size={14} />
          </button>
          <input
            aria-label="到货偏移天数"
            disabled={disabled}
            inputMode="numeric"
            step="1"
            type="number"
            value={offsetDaysText}
            onChange={(event) => onOffsetDaysChange(event.target.value)}
          />
          <button
            aria-label="到货日期增加一天"
            className="arrival-offset-control__button"
            disabled={disabled}
            onClick={() => onOffsetStep(1)}
            type="button"
          >
            <Plus aria-hidden="true" size={14} />
          </button>
          <span className="arrival-offset-control__unit">天</span>
        </div>
      </div>
    </div>
  )
}

function DraftWorkbench({
  bootstrap,
  draft,
  resolved,
  signatureLayers,
  onDraftChange,
  onBootstrapChange,
  onDraftReset,
  onRawInputDirtyChange,
  onSignatureLayersChange,
  onToast,
}: {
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
  const [rawInputs, setRawInputs] = useState<string[]>(createEmptyRawInputs)
  const [vehicleRawInputs, setVehicleRawInputs] = useState<string[]>(createEmptyRawInputs)
  const [recognitionMode, setRecognitionMode] = useState<RecognitionMode>('single')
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
  const [summaryInitialFocus, setSummaryInitialFocus] = useState(false)
  const summaryTriggerRef = useRef<HTMLButtonElement>(null)
  const vehicleKeySequence = useRef(1)
  const isReadOnly = false
  const arrivalOffsetDays = readArrivalOffsetDays(draft.pickupDate, draft.arrivalDate)
  const contractRequired = draftRequiresContract(draft, bootstrap.masterData.products)

  const missingFields = getDraftExportMissingFields(draft, bootstrap.masterData.products)
  const attentionMissingFields = getDraftAttentionMissingFields(draft, bootstrap.masterData.products)
  const canExport = !isReadOnly &&
    canAccessFormDeskPermission(bootstrap.currentUser, 'formdesk.document.exportPdf') &&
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
  const upstreamContracts = filterContracts(bootstrap.masterData.contracts, 'upstream')
  const downstreamContracts = filterContracts(bootstrap.masterData.contracts, 'downstream')
  const selectedUpstreamCompany =
    bootstrap.masterData.upstreamCompanies.find((company) => company.name === draft.upstreamCompanyName) ??
    null
  const upstreamCompanySelectValue =
    selectedUpstreamCompany?.name ?? (draft.upstreamCompanyName ? '__current__' : '')
  const previewFieldOptions = useMemo<Partial<Record<PreviewEditableField, PreviewFieldOption[]>>>(
    () => ({
      serviceCompanyId: [
        { label: '请选择', value: '' },
        ...bootstrap.masterData.serviceCompanies.map((company) => ({
          label: company.shortName || company.name,
          value: company.id,
        })),
      ],
      customerId: [
        { label: '请选择', value: '' },
        ...bootstrap.masterData.customers.map((customer) => ({
          label: formatCustomerName(customer),
          value: customer.id,
        })),
      ],
      productId: [
        { label: '请选择', value: '' },
        ...bootstrap.masterData.products.map((product) => ({
          label: getProductInternalName(product),
          value: product.id,
        })),
      ],
    }),
    [bootstrap.masterData.customers, bootstrap.masterData.products, bootstrap.masterData.serviceCompanies],
  )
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

  function updateDraft(key: keyof DraftFormValues, value: string) {
    if (isReadOnly) {
      return
    }

    if (key === 'productId') {
      syncRawInputProduct(0, value)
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
    let nextDraft: DraftFormValues = { ...draft, ...linkedValues }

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
      nextDraft = applyCustomerServiceCompanyDefaults(nextDraft, bootstrap)
    }

    if (key === 'customerId' || key === 'destinationName' || key === 'receiverWarehouseName') {
      nextDraft = syncReceiverWarehouseFromMasterData(nextDraft, bootstrap)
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
      const nextLineItems = [...draft.lineItems]
      nextLineItems[0] = {
        ...(nextLineItems[0] ?? createEmptyLineItem()),
        [lineField]: value,
      }
      nextDraft.lineItems = nextLineItems
    }

    onDraftChange(syncDraftFromLineItems(nextDraft, bootstrap))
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
      return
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
    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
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
        rawInput: rawInputs[lineIndex] ?? '',
        vehicleRawInput: lineIndex === primaryIndex ? vehicleRawInputs[lineIndex] ?? '' : '',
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
        rawInput: rawInputs[lineIndex] ?? '',
        vehicleRawInput: cargoIndex === 0 ? vehicleRawInputs[lineIndex] ?? '' : '',
      }))
    })
    const nextLineItems = nextEntries.map(({ item }) => item)
    const nextRawInputs = nextEntries.map(({ rawInput }) => rawInput)
    const nextVehicleRawInputs = nextEntries.map(({ vehicleRawInput }) => vehicleRawInput)

    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
    setRawInputs(nextRawInputs)
    setVehicleRawInputs(nextVehicleRawInputs)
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

  function syncRawInputProduct(index: number, productId: string) {
    const product = bootstrap.masterData.products.find((candidate) => candidate.id === productId)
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
      ...bootstrap.masterData.upstreamCompanies.map((company) => ({ value: company.name, label: formatUpstreamCompanyName(company) })),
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
          updateLineItem(index, lineField, value)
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
      await downloadDocumentPdfs([
        { draft, side: 'pickup', signatureLayers },
        ...Array.from({ length: deliveryCount }, (_, deliveryIndex) => ({
          ...(deliveryCount > 1 ? { deliveryIndex } : {}),
          draft,
          side: 'delivery' as const,
          signatureLayers,
        })),
      ])
      setRawInputs(createEmptyRawInputs())
      setVehicleRawInputs(createEmptyRawInputs())
      setIsMultiLineMode(false)
      setUnrecognizedItems([])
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
        </div>
        {recognitionMode === 'single' ? <div className="line-items__global-controls">
          <SelectField ariaLabel="产品" disabled={isReadOnly} label="产品" options={bootstrap.masterData.products.map((product) => ({ value: product.id, label: getProductInternalName(product) }))} sortOptions={false} value={draft.productId} onChange={(value) => updateDraft('productId', value)} highlight={hasMissingField('产品')} />
        </div> : null}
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
                          <ChoiceSelectControl ariaLabel={`第${vehicleIndex}车货物${cargoIndex + 1}产品`} label="产品" options={bootstrap.masterData.products.map((product) => ({ value: product.id, label: getProductInternalName(product) }))} rootClassName="choice-select line-item__choice-select" selectedValues={item.productId ? [item.productId] : []} onSelectedValuesChange={(values) => updateLineItem(lineIndex, 'productId', values[0] ?? '')} sortOptions={false} triggerClassName="choice-select-trigger line-item__choice-trigger" />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货件数`} placeholder="提货件数" readOnly={isReadOnly} value={item.pickupQuantity} onChange={(event) => updateLineItem(lineIndex, 'pickupQuantity', event.target.value)} />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货件数`} placeholder="送货件数" readOnly={isReadOnly} value={item.deliveryQuantity} onBlur={() => commitLineItem(lineIndex, 'deliveryQuantity')} onChange={(event) => updateLineItem(lineIndex, 'deliveryQuantity', event.target.value)} />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}提货吨数`} placeholder="提货吨数" readOnly={isReadOnly} value={item.pickupTonnage} onChange={(event) => updateLineItem(lineIndex, 'pickupTonnage', event.target.value)} />
                          <input aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}送货吨数`} placeholder="送货吨数" readOnly={isReadOnly} value={item.deliveryTonnage} onBlur={() => commitLineItem(lineIndex, 'deliveryTonnage')} onChange={(event) => updateLineItem(lineIndex, 'deliveryTonnage', event.target.value)} />
                          <textarea aria-label={`第${vehicleIndex}车货物${cargoIndex + 1}批次`} className="line-item__batch-input" placeholder="批次" readOnly={isReadOnly} rows={1} value={item.batch} onChange={(event) => updateLineItem(lineIndex, 'batch', event.target.value)} />
                          <Button variant="danger" className="cargo-row__remove" disabled={group.lineIndexes.length <= 1} icon={<Trash2 aria-hidden="true" size={14} />} onClick={() => removeCargoFromVehicle(group.key, lineIndex)}>删除货物</Button>
                        </div>
                      })}
                      {isMultiLineMode ? (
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
      <FloatingToolbar label="制单工具">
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
              <div className="form-grid form-grid--dense form-grid--document">
                <SelectField ariaLabel="提货抬头" disabled={isReadOnly} label="提货抬头" options={bootstrap.masterData.serviceCompanies.map((company) => ({ value: company.id, label: company.shortName || company.name }))} sortOptions={false} value={draft.pickupServiceCompanyId || draft.serviceCompanyId} onChange={(value) => updateDraft('pickupServiceCompanyId', value)} highlight={hasMissingField('提货抬头')} />
                <SelectField ariaLabel="上游公司" disabled={isReadOnly} label="上游公司" options={upstreamCompanyOptions()} sortOptions={false} value={upstreamCompanySelectValue} onChange={applyUpstreamCompany} highlight={hasMissingField('上游公司')} />
                <SelectField ariaLabel={contractRequired ? '合同编号' : '合同编号（选填）'} disabled={isReadOnly} label={contractRequired ? '合同编号' : '合同编号（选填）'} options={contractOptions(upstreamContracts, draft.upstreamContractNumber)} sortOptions={false} value={draft.upstreamContractNumber} onChange={(value) => updateDraft('upstreamContractNumber', value)} highlight={hasMissingField('合同编号')} />
                <TextField label="提货仓" value={draft.pickupWarehouseName} onChange={(value) => updateDraft('pickupWarehouseName', value)} highlight={hasMissingField('提货仓')} readOnly={isReadOnly} />
                <TextField label="提货日期" type="date" value={draft.pickupDate} onChange={(value) => updateDraft('pickupDate', value)} highlight={hasMissingField('提货日期')} readOnly={isReadOnly} />
                <TextField label="填表日期" type="date" value={draft.fillDate} onChange={(value) => updateDraft('fillDate', value)} highlight={hasMissingField('填表日期')} readOnly={isReadOnly} />
                <TextField label="负责人签字" value={bootstrap.documentDefaults.operatorName} onChange={() => undefined} readOnly />
                <TextField label="联系电话" value={bootstrap.documentDefaults.operatorPhone} onChange={() => undefined} readOnly />
              </div>
            </section>

            <section className={draftInfoPanelClassName}>
              <div className="panel-heading">
                <h2>送货单信息</h2>
              </div>
              <div className="form-grid form-grid--dense form-grid--document">
                <SelectField ariaLabel="送货抬头" disabled={isReadOnly} label="送货抬头" options={bootstrap.masterData.serviceCompanies.map((company) => ({ value: company.id, label: company.shortName || company.name }))} sortOptions={false} value={draft.deliveryServiceCompanyId || draft.serviceCompanyId} onChange={(value) => updateDraft('deliveryServiceCompanyId', value)} highlight={hasMissingField('送货抬头')} />
                <SelectField ariaLabel="客户" disabled={isReadOnly} label="客户" options={bootstrap.masterData.customers.map((customer) => ({ value: customer.id, label: formatCustomerName(customer) }))} sortOptions={false} value={draft.customerId} onChange={(value) => updateDraft('customerId', value)} highlight={hasMissingField('客户')} />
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

function SettingsWorkspace({
  activePanel,
  bootstrap,
  onBootstrapChange,
  onToast,
}: {
  activePanel: SettingsPanel
  bootstrap: BootstrapPayload
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const [editingRecord, setEditingRecord] = useState<{ resource: SettingsPanel; id: string } | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [customizeOpen, setCustomizeOpen] = useState(false)
  const [folioCatalog, setFolioCatalog] = useState<FolioCatalogPayload>({})
  const [warehouseCustomerFilter, setWarehouseCustomerFilter] = useState(() => defaultWarehouseCustomerFilter(bootstrap))
  const [signingFile, setSigningFile] = useState<File | null>(null)
  const [serviceStampFile, setServiceStampFile] = useState<File | null>(null)
  const [signingPreviewSelection, setSigningPreviewSelection] =
    useState<{ side: DocumentSide; id: string } | null>({ side: 'pickup', id: 'signing-default-preview-pickup' })
  const [customerForm, setCustomerForm] = useState<CreateRecordInputMap['customers']>({
    name: '',
    shortName: '',
    pickupServiceCompanyId: '',
    deliveryServiceCompanyId: '',
  })
  const [upstreamCompanyForm, setUpstreamCompanyForm] = useState({ name: '', shortName: '' })
  const [serviceForm, setServiceForm] = useState<CreateRecordInputMap['serviceCompanies']>(
    createEmptyServiceCompanyForm,
  )
  const [productForm, setProductForm] = useState({
    officialName: '',
    aliasName: '',
    specification: '',
    unit: '',
    requiresContract: true,
  })
  const [contractForm, setContractForm] = useState<CreateRecordInputMap['contracts']>({
    customerId: bootstrap.masterData.customers[0]?.id ?? '',
    contractNumber: '',
    contractType: 'upstream',
    addedDate: todayInputValue(),
    description: '',
  })
  const [warehouseForm, setWarehouseForm] = useState<CreateRecordInputMap['warehouses']>({
    customerId: bootstrap.masterData.customers[0]?.id ?? '',
    destinationName: '',
    warehouseName: '',
    receiverName: '',
    receiverPhone: '',
    receiverAddress: '',
  })
  const [signingPresetForm, setSigningPresetForm] = useState<SigningPresetInput>(() =>
    createEmptySigningPresetForm('signature', bootstrap.currentUser),
  )
  const [signingUsers, setSigningUsers] = useState<UserRecord[]>(() => [bootstrap.currentUser])
  const [customerAssignments, setCustomerAssignments] = useState<CustomerAssignmentsPayload | null>(null)
  const [savingCustomerAssignmentId, setSavingCustomerAssignmentId] = useState<string | null>(null)
  const [masterDataVisibility, setMasterDataVisibility] = useState<MasterDataVisibilityPayload | null>(null)
  const [savingMasterDataVisibilityId, setSavingMasterDataVisibilityId] = useState<string | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const canWriteActivePanel =
    activePanel !== 'signingPresets' && canWriteMasterDataPanel(bootstrap.currentUser, activePanel)
  const canWriteSigningPresets = canWriteSigningPresetsForUser(bootstrap.currentUser)
  const canManageCustomerAssignments = canManageVisibilityAssignmentsForUser(bootstrap.currentUser, 'customers')
  const canManageActiveVisibility =
    (activePanel === 'serviceCompanies' || activePanel === 'products') &&
    canManageVisibilityAssignmentsForUser(bootstrap.currentUser, activePanel)
  const isEditingCurrentPanel = editingRecord?.resource === activePanel
  const visibleSigningPresets = useMemo(
    () => bootstrap.signingPresets.filter((preset) => isSigningPresetVisibleForUser(preset, bootstrap.currentUser)),
    [bootstrap.currentUser, bootstrap.signingPresets],
  )
  const signingOwnerOptions = signingUsers
  const signingPresetDefaultLayers = signingPresetForm.defaultLayers ?? getSigningPresetDefaultLayers(signingPresetForm)
  const signingPresetPreviewLayers = useMemo(
    () => createSigningPresetPreviewLayers({
      ...signingPresetForm,
      defaultLayers: signingPresetDefaultLayers,
    }),
    [signingPresetDefaultLayers, signingPresetForm],
  )
  const signingPresetPreviewDraft = useMemo(
    () => createBlankSigningPreviewDraft(signingPresetPreviewLayers),
    [signingPresetPreviewLayers],
  )
  const filteredWarehouses =
    activePanel === 'warehouses' && warehouseCustomerFilter
      ? bootstrap.masterData.warehouses.filter((record) => record.customerId === warehouseCustomerFilter)
      : bootstrap.masterData.warehouses
  const activeMasterDataRecords =
    activePanel === 'signingPresets'
      ? null
      : activePanel === 'warehouses'
        ? filteredWarehouses
        : bootstrap.masterData[activePanel]
  const activeRecordCount = activeMasterDataRecords?.length ?? 0
  const activeTableEmptyCopy =
    activePanel === 'signingPresets'
      ? null
      : activePanel === 'warehouses' && warehouseCustomerFilter && bootstrap.masterData.warehouses.length > 0
        ? { title: '该客户暂无仓库', message: '切换其他客户或新增仓库。' }
        : settingsTableEmptyCopy[activePanel]

  const resetForms = useCallback((options?: { keepCreate?: boolean }) => {
    setCustomerForm({ name: '', shortName: '', pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
    setUpstreamCompanyForm({ name: '', shortName: '' })
    setServiceForm(createEmptyServiceCompanyForm())
    setProductForm({ officialName: '', aliasName: '', specification: '', unit: '', requiresContract: true })
    setContractForm({
      customerId: bootstrap.masterData.customers[0]?.id ?? '',
      contractNumber: '',
      contractType: 'upstream',
      addedDate: todayInputValue(),
      description: '',
    })
    setWarehouseForm({
      customerId: bootstrap.masterData.customers[0]?.id ?? '',
      destinationName: '',
      warehouseName: '',
      receiverName: '',
      receiverPhone: '',
      receiverAddress: '',
    })
    setSigningPresetForm(createEmptySigningPresetForm('signature', bootstrap.currentUser))
    setSigningFile(null)
    setServiceStampFile(null)
    setSigningPreviewSelection({ side: 'pickup', id: 'signing-default-preview-pickup' })
    setEditingRecord(null)
    if (!options?.keepCreate) {
      setCreateOpen(false)
    }
    setCustomizeOpen(false)
  }, [bootstrap.currentUser, bootstrap.masterData.customers])

  useEffect(() => {
    setCreateOpen(false)
    setCustomizeOpen(false)
    setEditingRecord(null)
    if (activePanel === 'warehouses') {
      setWarehouseCustomerFilter((current) => current || defaultWarehouseCustomerFilter(bootstrap))
    }
    // Folio catalog refresh must not close an open create/customize modal.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- panel switches are the only close trigger
  }, [activePanel])

  useEffect(() => {
    if (!isFolioCatalogPanel(activePanel)) {
      return
    }

    let active = true
    requestJson('/api/folio/sync', { method: 'POST' })
      .then(async () => {
        const [nextBootstrap, catalog] = await Promise.all([
          requestJson<BootstrapPayload>('/api/bootstrap'),
          requestJson<FolioCatalogPayload>('/api/folio/catalog'),
        ])
        if (!active) {
          return
        }
        onBootstrapChange(nextBootstrap)
        setFolioCatalog(catalog)
      })
      .catch(() => {
        requestJson<FolioCatalogPayload>('/api/folio/catalog')
          .then((catalog) => {
            if (active) setFolioCatalog(catalog)
          })
          .catch(() => undefined)
      })

    return () => {
      active = false
    }
  }, [activePanel, onBootstrapChange])

  useEffect(() => {
    if (activePanel !== 'signingPresets') {
      return
    }

    setSigningUsers([bootstrap.currentUser])
  }, [activePanel, bootstrap.currentUser])

  useEffect(() => {
    if (activePanel !== 'customers' || !canManageCustomerAssignments) {
      return
    }

    let active = true
    requestJson<CustomerAssignmentsPayload>('/api/customer-assignments')
      .then((payload) => {
        if (active) {
          setCustomerAssignments(payload)
        }
      })
      .catch((error) => {
        if (active) {
          onToast(requestErrorMessage(error, '客户权限加载失败。'), 'error')
        }
      })

    return () => {
      active = false
    }
  }, [activePanel, canManageCustomerAssignments, onToast])

  useEffect(() => {
    if ((activePanel !== 'serviceCompanies' && activePanel !== 'products') || !canManageActiveVisibility) {
      return
    }

    let active = true
    setMasterDataVisibility(null)
    requestJson<MasterDataVisibilityPayload>(`/api/master-data-visibility/${activePanel}`)
      .then((payload) => {
        if (active) setMasterDataVisibility(payload)
      })
      .catch((error) => {
        if (active) onToast(requestErrorMessage(error, '可见用户加载失败。'), 'error')
      })

    return () => {
      active = false
    }
  }, [activePanel, canManageActiveVisibility, onToast])

  function getFormPayload(resource: MasterDataSettingsPanel): CreateRecordInputMap[MasterDataSettingsPanel] {
    if (resource === 'customers') {
      return customerForm
    }
    if (resource === 'upstreamCompanies') {
      return upstreamCompanyForm
    }
    if (resource === 'serviceCompanies') {
      return {
        ...serviceForm,
        stamp: serviceForm.stamp
          ? { ...serviceForm.stamp, documentSides: ['pickup', 'delivery'] }
          : undefined,
      }
    }
    if (resource === 'products') {
      return productForm
    }
    if (resource === 'contracts') {
      return contractForm
    }

    return {
      ...warehouseForm,
      warehouseName: warehouseForm.destinationName,
    }
  }

  function editRecord(resource: MasterDataSettingsPanel, record: MasterDataSet[MasterDataSettingsPanel][number]) {
    if (!canWriteMasterDataPanel(bootstrap.currentUser, resource)) {
      return
    }

    setEditingRecord({ resource, id: record.id })
    if (usesSettingsModal(resource)) {
      setCustomizeOpen(true)
      setCreateOpen(false)
    }

    if (resource === 'customers') {
      const body = record as BootstrapPayload['masterData']['customers'][number]
      setCustomerForm({
        name: body.name,
        shortName: body.shortName,
        pickupServiceCompanyId: body.pickupServiceCompanyId ?? '',
        deliveryServiceCompanyId: body.deliveryServiceCompanyId ?? '',
      })
    } else if (resource === 'upstreamCompanies') {
      const body = record as BootstrapPayload['masterData']['upstreamCompanies'][number]
      setUpstreamCompanyForm({ name: body.name, shortName: body.shortName })
    } else if (resource === 'serviceCompanies') {
      const body = record as BootstrapPayload['masterData']['serviceCompanies'][number]
      const stamp = bootstrap.signingPresets.find(
        (preset) => preset.kind === 'stamp' && preset.serviceCompanyId === body.id,
      )
      setServiceForm({
        name: body.name,
        shortName: body.shortName,
        stamp: {
          name: stamp?.name ?? '',
          imageData: stamp?.imageData ?? '',
          documentSides: stamp?.documentSides ?? ['pickup', 'delivery'],
        },
      })
      setServiceStampFile(null)
    } else if (resource === 'products') {
      const body = record as BootstrapPayload['masterData']['products'][number]
      setProductForm({
        officialName: body.officialName,
        aliasName: body.aliasName,
        specification: body.specification,
        unit: body.unit,
        requiresContract: body.requiresContract,
      })
    } else if (resource === 'contracts') {
      const body = record as BootstrapPayload['masterData']['contracts'][number]
      setContractForm({
        customerId: body.customerId,
        contractNumber: body.contractNumber,
        contractType: body.contractType,
        addedDate: body.addedDate,
        description: body.description,
      })
    } else {
      const body = record as BootstrapPayload['masterData']['warehouses'][number]
      setWarehouseForm({
        customerId: body.customerId,
        destinationName: body.destinationName,
        warehouseName: body.destinationName,
        receiverName: body.receiverName,
        receiverPhone: body.receiverPhone,
        receiverAddress: body.receiverAddress,
      })
    }
  }

  async function saveRecord(resource: MasterDataSettingsPanel) {
    if (!canWriteMasterDataPanel(bootstrap.currentUser, resource)) {
      return
    }

    try {
      const payload = getFormPayload(resource)
      const editing = editingRecord?.resource === resource ? editingRecord : null
      const saved = await requestJson<MasterDataSet[MasterDataSettingsPanel][number]>(
        editing ? `/api/master-data/${resource}/${editing.id}` : `/api/master-data/${resource}`,
        { method: editing ? 'PUT' : 'POST', body: JSON.stringify(payload) },
      )
      const nextRecords = editing
        ? bootstrap.masterData[resource].map((record) => (record.id === editing.id ? saved : record))
        : [...bootstrap.masterData[resource], saved]
      const orderedRecords =
        resource === 'contracts'
          ? sortContractsByAddedDateDesc(nextRecords as ContractRecord[])
          : nextRecords

      if (resource === 'serviceCompanies') {
        onBootstrapChange(await requestJson<BootstrapPayload>('/api/bootstrap'))
      } else {
        onBootstrapChange({
          ...bootstrap,
          masterData: {
            ...bootstrap.masterData,
            [resource]: orderedRecords,
          },
        })
      }
      resetForms()
      onToast(editing ? '资料已更新。' : '资料已保存。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '资料保存失败。'), 'error')
    }
  }

  async function saveFolioCreate(kind: FolioCreateKind, values: FolioCreateValues) {
    if (!canWriteMasterDataPanel(bootstrap.currentUser, kind)) {
      return
    }

    const path =
      kind === 'customers' ? '/api/folio/customers'
        : kind === 'upstreamCompanies' ? '/api/folio/upstream'
          : kind === 'serviceCompanies' ? '/api/folio/entities'
            : '/api/folio/products'
    const payload = kind === 'products'
      ? {
          name: values.name,
          categoryId: values.categoryId || undefined,
          newCategoryName: values.newCategoryName || undefined,
          specification: values.specification || undefined,
        }
      : kind === 'serviceCompanies'
        ? {
            name: values.name,
            shortName: values.shortName || undefined,
            taxId: values.taxId || undefined,
          }
        : {
            name: values.name,
            taxId: values.taxId || undefined,
            customerGroupId: values.customerGroupId || undefined,
            newCustomerGroupName: values.newCustomerGroupName || undefined,
            contactName: values.contactName || undefined,
            contactPhone: values.contactPhone || undefined,
          }

    try {
      await requestJson(path, { method: 'POST', body: JSON.stringify(payload) })
      onBootstrapChange(await requestJson<BootstrapPayload>('/api/bootstrap'))
      const catalog = await requestJson<FolioCatalogPayload>('/api/folio/catalog').catch(() => folioCatalog)
      setFolioCatalog(catalog)
      setCreateOpen(false)
      const savedLabel =
        kind === 'customers' ? '客户已保存。'
          : kind === 'upstreamCompanies' ? '上游已保存。'
            : kind === 'serviceCompanies' ? '主体已保存。'
              : '产品已保存。'
      onToast(savedLabel, 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '资料保存失败。'), 'error')
      throw error
    }
  }

  async function deleteRecord(resource: MasterDataSettingsPanel, id: string, label: string) {
    if (!canWriteMasterDataPanel(bootstrap.currentUser, resource)) {
      return
    }

    const confirmed = await confirm({
      title: `确认删除${recordActionLabel(resource)}`,
      message: `确定删除 ${label}？`,
      confirmLabel: '删除',
    })

    if (!confirmed) {
      return
    }

    try {
      await requestJson<void>(`/api/master-data/${resource}/${id}`, { method: 'DELETE' })
      onBootstrapChange({
        ...bootstrap,
        masterData: {
          ...bootstrap.masterData,
          [resource]: bootstrap.masterData[resource].filter((record) => record.id !== id),
        },
      })
      onToast('资料已删除。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '资料删除失败。'), 'error')
    }
  }

  function renderMasterDataFields(resource: MasterDataSettingsPanel) {
    if (resource === 'customers') {
      return (
        <div className="form-grid settings-inline-grid">
          <TextField label="客户全称" value={customerForm.name} onChange={(value) => setCustomerForm((current) => ({ ...current, name: value }))} />
          <TextField label="客户简称" value={customerForm.shortName} onChange={(value) => setCustomerForm((current) => ({ ...current, shortName: value }))} />
          <SelectField
            ariaLabel="默认提货抬头"
            emptyLabel="不指定"
            label="默认提货抬头"
            options={bootstrap.masterData.serviceCompanies.map((company) => ({ value: company.id, label: company.shortName || company.name }))}
            sortOptions={false}
            value={customerForm.pickupServiceCompanyId ?? ''}
            onChange={(value) => setCustomerForm((current) => ({ ...current, pickupServiceCompanyId: value }))}
          />
          <SelectField
            ariaLabel="默认送货抬头"
            emptyLabel="不指定"
            label="默认送货抬头"
            options={bootstrap.masterData.serviceCompanies.map((company) => ({ value: company.id, label: company.shortName || company.name }))}
            sortOptions={false}
            value={customerForm.deliveryServiceCompanyId ?? ''}
            onChange={(value) => setCustomerForm((current) => ({ ...current, deliveryServiceCompanyId: value }))}
          />
        </div>
      )
    }

    if (resource === 'serviceCompanies') {
      const stamp = serviceForm.stamp ?? createEmptyServiceCompanyForm().stamp!
      return (
        <div className="form-grid settings-inline-grid settings-inline-grid--service-company">
          <TextField label="公司名称" value={serviceForm.name} onChange={(value) => setServiceForm((current) => ({ ...current, name: value }))} />
          <TextField label="简称" value={serviceForm.shortName} onChange={(value) => setServiceForm((current) => ({ ...current, shortName: value }))} />
          <TextField
            label="用章名称"
            value={stamp.name}
            onChange={(value) => setServiceForm((current) => ({
              ...current,
              stamp: { ...(current.stamp ?? stamp), name: value },
            }))}
          />
          <FileInput
            accept="image/*"
            file={serviceStampFile}
            label="用章图片"
            placeholder="未选择图片"
            instruction="选择、拖拽或粘贴图片"
            onFileSelect={(file) => void readServiceStampFile(file)}
            onReject={(message) => onToast(message, 'error')}
          />
          {stamp.imageData ? (
            <div className="signing-preset-preview">
              <img alt="主体用章预览" src={stamp.imageData} />
              <span className="muted">{serviceStampFile?.name || '已配置用章'}</span>
            </div>
          ) : null}
        </div>
      )
    }

    if (resource === 'upstreamCompanies') {
      return (
        <div className="form-grid settings-inline-grid">
          <TextField
            label="上游公司全称"
            value={upstreamCompanyForm.name}
            onChange={(value) => setUpstreamCompanyForm((current) => ({ ...current, name: value }))}
          />
          <TextField
            label="上游公司简称"
            value={upstreamCompanyForm.shortName}
            onChange={(value) => setUpstreamCompanyForm((current) => ({ ...current, shortName: value }))}
          />
        </div>
      )
    }

    if (resource === 'products') {
      return (
        <div className="form-grid settings-inline-grid">
          <TextField label="正式名称" value={productForm.officialName} onChange={(value) => setProductForm((current) => ({ ...current, officialName: value }))} />
          <TextField label="内部别称" value={productForm.aliasName} onChange={(value) => setProductForm((current) => ({ ...current, aliasName: value }))} />
          <TextField label="规格" value={productForm.specification} onChange={(value) => setProductForm((current) => ({ ...current, specification: value }))} />
          <TextField label="单位" value={productForm.unit} onChange={(value) => setProductForm((current) => ({ ...current, unit: value }))} />
          <CheckboxField
            checked={productForm.requiresContract}
            label="该产品有合同，制单时必须填写"
            onCheckedChange={(requiresContract) => setProductForm((current) => ({ ...current, requiresContract }))}
          />
        </div>
      )
    }

    if (resource === 'warehouses') {
      return (
        <div className="form-grid form-grid--warehouse settings-inline-grid">
          <SelectField
            ariaLabel="绑定客户"
            emptyLabel="请选择"
            label="绑定客户"
            options={bootstrap.masterData.customers.map((customer) => ({ value: customer.id, label: formatCustomerName(customer) }))}
            sortOptions={false}
            value={warehouseForm.customerId}
            onChange={(value) => setWarehouseForm((current) => ({ ...current, customerId: value }))}
          />
          <TextField
            label="到货仓/目的地"
            value={warehouseForm.destinationName}
            onChange={(value) =>
              setWarehouseForm((current) => ({
                ...current,
                destinationName: value,
                warehouseName: value,
              }))
            }
          />
          <TextField
            label="收货人"
            value={warehouseForm.receiverName}
            onChange={(value) => setWarehouseForm((current) => ({ ...current, receiverName: value }))}
          />
          <TextField
            label="收货电话"
            value={warehouseForm.receiverPhone}
            onChange={(value) => setWarehouseForm((current) => ({ ...current, receiverPhone: value }))}
          />
          <TextField
            label="收货地址"
            value={warehouseForm.receiverAddress}
            onChange={(value) => setWarehouseForm((current) => ({ ...current, receiverAddress: value }))}
          />
        </div>
      )
    }

    return (
      <div className="form-grid settings-inline-grid">
        <SelectField
          ariaLabel="绑定客户"
          emptyLabel="请选择"
          label="绑定客户"
          options={bootstrap.masterData.customers.map((customer) => ({ value: customer.id, label: formatCustomerName(customer) }))}
          sortOptions={false}
          value={contractForm.customerId}
          onChange={(value) => setContractForm((current) => ({ ...current, customerId: value }))}
        />
        <TextField label="合同编号" value={contractForm.contractNumber} onChange={(value) => setContractForm((current) => ({ ...current, contractNumber: value }))} />
        <SelectField
          ariaLabel="合同类型"
          label="合同类型"
          options={[{ value: 'upstream', label: '上游采购' }, { value: 'downstream', label: '下游销售' }, { value: 'general', label: '通用' }]}
          sortOptions={false}
          value={contractForm.contractType}
          onChange={(value) =>
            setContractForm((current) => ({
              ...current,
              contractType: value as CreateRecordInputMap['contracts']['contractType'],
            }))
          }
        />
        <TextField
          label="添加日期"
          type="date"
          value={contractForm.addedDate}
          onChange={(value) => setContractForm((current) => ({ ...current, addedDate: value }))}
        />
        <TextField label="说明" value={contractForm.description} onChange={(value) => setContractForm((current) => ({ ...current, description: value }))} />
      </div>
    )
  }

  function renderOverlayFields(resource: MasterDataSettingsPanel) {
    if (resource === 'customers') {
      return (
        <div className="form-grid settings-inline-grid">
          <TextField label="客户简称" value={customerForm.shortName} onChange={(value) => setCustomerForm((current) => ({ ...current, shortName: value }))} />
          <SelectField
            ariaLabel="默认提货抬头"
            emptyLabel="不指定"
            label="默认提货抬头"
            options={bootstrap.masterData.serviceCompanies.map((company) => ({ value: company.id, label: company.shortName || company.name }))}
            sortOptions={false}
            value={customerForm.pickupServiceCompanyId ?? ''}
            onChange={(value) => setCustomerForm((current) => ({ ...current, pickupServiceCompanyId: value }))}
          />
          <SelectField
            ariaLabel="默认送货抬头"
            emptyLabel="不指定"
            label="默认送货抬头"
            options={bootstrap.masterData.serviceCompanies.map((company) => ({ value: company.id, label: company.shortName || company.name }))}
            sortOptions={false}
            value={customerForm.deliveryServiceCompanyId ?? ''}
            onChange={(value) => setCustomerForm((current) => ({ ...current, deliveryServiceCompanyId: value }))}
          />
        </div>
      )
    }

    if (resource === 'upstreamCompanies') {
      return (
        <div className="form-grid settings-inline-grid">
          <TextField
            label="上游公司简称"
            value={upstreamCompanyForm.shortName}
            onChange={(value) => setUpstreamCompanyForm((current) => ({ ...current, shortName: value }))}
          />
        </div>
      )
    }

    if (resource === 'serviceCompanies') {
      const stamp = serviceForm.stamp ?? createEmptyServiceCompanyForm().stamp!
      return (
        <div className="form-grid settings-inline-grid settings-inline-grid--service-company">
          <TextField
            label="用章名称"
            value={stamp.name}
            onChange={(value) => setServiceForm((current) => ({
              ...current,
              stamp: { ...(current.stamp ?? stamp), name: value },
            }))}
          />
          <FileInput
            accept="image/*"
            file={serviceStampFile}
            label="用章图片"
            placeholder="未选择图片"
            instruction="选择、拖拽或粘贴图片"
            onFileSelect={(file) => void readServiceStampFile(file)}
            onReject={(message) => onToast(message, 'error')}
          />
          {stamp.imageData ? (
            <div className="signing-preset-preview">
              <img alt="主体用章预览" src={stamp.imageData} />
              <span className="muted">{serviceStampFile?.name || '已配置用章'}</span>
            </div>
          ) : null}
        </div>
      )
    }

    if (resource === 'products') {
      return (
        <div className="form-grid settings-inline-grid">
          <TextField label="内部别称" value={productForm.aliasName} onChange={(value) => setProductForm((current) => ({ ...current, aliasName: value }))} />
          <TextField label="单位" value={productForm.unit} onChange={(value) => setProductForm((current) => ({ ...current, unit: value }))} />
          <CheckboxField
            checked={productForm.requiresContract}
            label="该产品有合同，制单时必须填写"
            onCheckedChange={(requiresContract) => setProductForm((current) => ({ ...current, requiresContract }))}
          />
        </div>
      )
    }

    return renderMasterDataFields(resource)
  }

  function recordActionLabel(resource: MasterDataSettingsPanel): string {
    if (resource === 'customers') return '客户'
    if (resource === 'serviceCompanies') return '主体'
    if (resource === 'upstreamCompanies') return '上游公司'
    if (resource === 'products') return '产品'
    if (resource === 'warehouses') return '仓库'
    return '合同'
  }

  function customerAssignmentLabel(customerId: string): string {
    const userIds = customerAssignments?.assignments[customerId] ?? []
    const names = userIds
      .map((userId) => customerAssignments?.users.find((user) => user.id === userId))
      .filter((user): user is CustomerAssignmentsPayload['users'][number] => Boolean(user))
      .map((user) => user.name || user.username)

    return names.length ? names.join('、') : '/'
  }

  async function updateCustomerAssignment(customerId: string, userId: string, checked: boolean) {
    if (!customerAssignments) {
      return
    }

    const currentIds = customerAssignments.assignments[customerId] ?? []
    const nextUserIds = checked
      ? [...new Set([...currentIds, userId])]
      : currentIds.filter((currentUserId) => currentUserId !== userId)

    setSavingCustomerAssignmentId(customerId)
    try {
      const payload = await requestJson<CustomerAssignmentsPayload>(`/api/customer-assignments/${customerId}`, {
        method: 'PUT',
        body: JSON.stringify({ userIds: nextUserIds }),
      })
      setCustomerAssignments(payload)
      onToast('客户权限已更新。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '客户权限更新失败。'), 'error')
    } finally {
      setSavingCustomerAssignmentId(null)
    }
  }

  function renderCustomerAssignmentCell(customerId: string) {
    if (!canManageCustomerAssignments) {
      return customerAssignmentLabel(customerId)
    }

    if (!customerAssignments) {
      return <span className="muted">加载中</span>
    }

    const assignedUserIds = new Set(customerAssignments.assignments[customerId] ?? [])
    const disabled = savingCustomerAssignmentId === customerId

    return (
      <div className="customer-assignment-list">
        {customerAssignments.users.map((user) => (
          <Checkbox
            ariaLabel={user.name || user.username}
            checked={assignedUserIds.has(user.id)}
            className="customer-assignment-option"
            disabled={disabled}
            key={user.id}
            onCheckedChange={(checked) => void updateCustomerAssignment(customerId, user.id, checked)}
          >
            <span>{user.name || user.username}</span>
          </Checkbox>
        ))}
      </div>
    )
  }

  async function updateMasterDataVisibility(
    resource: MasterDataVisibilityResource,
    recordId: string,
    userId: string,
    checked: boolean,
  ) {
    if (!masterDataVisibility || masterDataVisibility.resource !== resource) return
    const currentIds = masterDataVisibility.assignments[recordId] ?? []
    const nextUserIds = checked
      ? [...new Set([...currentIds, userId])]
      : currentIds.filter((currentUserId) => currentUserId !== userId)

    setSavingMasterDataVisibilityId(recordId)
    try {
      const payload = await requestJson<MasterDataVisibilityPayload>(
        `/api/master-data-visibility/${resource}/${recordId}`,
        { method: 'PUT', body: JSON.stringify({ userIds: nextUserIds }) },
      )
      setMasterDataVisibility(payload)
      onToast(`${resource === 'serviceCompanies' ? '主体' : '产品'}可见用户已更新。`, 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '可见用户更新失败。'), 'error')
    } finally {
      setSavingMasterDataVisibilityId(null)
    }
  }

  function renderMasterDataVisibilityCell(resource: MasterDataVisibilityResource, recordId: string) {
    if (!canManageVisibilityAssignmentsForUser(bootstrap.currentUser, resource)) return '/'
    if (!masterDataVisibility || masterDataVisibility.resource !== resource) {
      return <span className="muted">加载中</span>
    }

    const assignedUserIds = new Set(masterDataVisibility.assignments[recordId] ?? [])
    const disabled = savingMasterDataVisibilityId === recordId
    return (
      <div className="customer-assignment-list">
        {masterDataVisibility.users.length ? masterDataVisibility.users.map((user) => (
          <Checkbox
            ariaLabel={user.name || user.username}
            checked={assignedUserIds.has(user.id)}
            className="customer-assignment-option"
            disabled={disabled}
            key={user.id}
            onCheckedChange={(checked) => void updateMasterDataVisibility(resource, recordId, user.id, checked)}
          >
            <span>{user.name || user.username}</span>
          </Checkbox>
        )) : <span className="muted">暂无已开通 FormDesk 的普通用户</span>}
      </div>
    )
  }

  function renderRecordActions(
    resource: MasterDataSettingsPanel,
    record: MasterDataSet[MasterDataSettingsPanel][number],
    label: string,
  ) {
    const actionLabel = recordActionLabel(resource)
    const actionName = usesSettingsModal(resource) ? '自定义' : '编辑'
    const actionsColumn = settingsTableColumns[resource][settingsTableColumns[resource].length - 1]
    const folioResource = isFolioCatalogPanel(resource) ? resource : null
    const folioId = 'folioId' in record ? record.folioId : undefined

    if (!canWriteMasterDataPanel(bootstrap.currentUser, resource) && !folioId) {
      return <td className={tableCellClassName(actionsColumn, 'settings-actions-cell')} data-label="操作" />
    }

    return (
      <td className={tableCellClassName(actionsColumn, 'settings-actions-cell')} data-label="操作">
        <TableActions>
          {folioResource && folioId ? <FolioLogoLink resource={folioResource} /> : null}
          {canWriteMasterDataPanel(bootstrap.currentUser, resource) ? (
            <TextAction
              aria-label={`${actionName}${actionLabel} ${label}`}
              icon={<Pencil aria-hidden="true" size={14} />}
              onClick={() => editRecord(resource, record)}
            >
              {actionName}
            </TextAction>
          ) : null}
          {canWriteMasterDataPanel(bootstrap.currentUser, resource) && !isFolioCatalogPanel(resource) ? (
            <TextAction
              aria-label={`删除${actionLabel} ${label}`}
              danger
              icon={<Trash2 aria-hidden="true" size={14} />}
              onClick={() => void deleteRecord(resource, record.id, label)}
            >
              删除
            </TextAction>
          ) : null}
        </TableActions>
      </td>
    )
  }

  function renderInlineEditRow(resource: MasterDataSettingsPanel, id: string, label: string) {
    if (usesSettingsModal(resource) || !canWriteMasterDataPanel(bootstrap.currentUser, resource)) {
      return null
    }

    if (editingRecord?.resource !== resource || editingRecord.id !== id) {
      return null
    }

    return (
      <tr className="settings-edit-row">
        <td colSpan={settingsTableColumns[resource].length} data-label="编辑">
          <section aria-label={`编辑${recordActionLabel(resource)} ${label}`} className="settings-inline-editor" role="region">
            {renderMasterDataFields(resource)}
            <div className="form-actions">
              <Button variant="primary" onClick={() => void saveRecord(resource)}>
                保存修改
              </Button>
              <Button onClick={() => resetForms()}>
                取消编辑
              </Button>
            </div>
          </section>
        </td>
      </tr>
    )
  }

  async function readSigningFile(file: File | null) {
    if (!file) {
      return
    }

    setSigningFile(file)

    try {
      const imageData = await readOptimizedSigningImage(file, signingPresetForm.kind)
      setSigningPresetForm((current) => ({
        ...current,
        imageData,
      }))
    } catch (error) {
      onToast(requestErrorMessage(error, '图片读取失败。'), 'error')
    }
  }

  async function readServiceStampFile(file: File | null) {
    if (!file) {
      return
    }

    setServiceStampFile(file)

    try {
      const imageData = await readOptimizedSigningImage(file, 'stamp')
      setServiceForm((current) => ({
        ...current,
        stamp: {
          ...(current.stamp ?? createEmptyServiceCompanyForm().stamp!),
          imageData,
        },
      }))
    } catch (error) {
      onToast(requestErrorMessage(error, '用章图片读取失败。'), 'error')
    }
  }

  function editSigningPreset(record: SigningPresetRecord) {
    if (!canManageSigningPreset(record, bootstrap.currentUser)) {
      return
    }

    setEditingRecord({ resource: 'signingPresets', id: record.id })
    setSigningPresetForm(signingPresetToForm(record))
    setSigningFile(null)
    setSigningPreviewSelection({ side: 'pickup', id: 'signing-default-preview-pickup' })
  }

  function updateSigningPresetDefaultFromPreview(
    side: DocumentSide,
    _id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) {
    setSigningPresetForm((current) => {
      const defaultLayers = current.defaultLayers ?? getSigningPresetDefaultLayers(current)

      return {
        ...current,
        defaultLayers: {
          ...defaultLayers,
          [side]: {
            ...defaultLayers[side],
            ...patch,
          },
        },
      }
    })
  }

  async function saveSigningPreset() {
    if (!canWriteSigningPresets) {
      return
    }

    try {
      const editing = editingRecord?.resource === 'signingPresets' ? editingRecord : null
      const payload: SigningPresetInput = {
        ...signingPresetForm,
        imageData: await optimizeSigningImageDataUrl(signingPresetForm.imageData, signingPresetForm.kind),
        userId: signingPresetForm.kind === 'signature'
          ? signingPresetForm.userId || bootstrap.currentUser.id
          : '',
        serviceCompanyId: signingPresetForm.kind === 'stamp' ? signingPresetForm.serviceCompanyId ?? '' : '',
        documentSides: signingPresetForm.kind === 'stamp' ? ['pickup', 'delivery'] : signingPresetForm.documentSides,
      }
      const saved = await requestJson<SigningPresetRecord>(
        editing ? `/api/signing-presets/${editing.id}` : '/api/signing-presets',
        {
          method: editing ? 'PUT' : 'POST',
          body: JSON.stringify(payload),
        },
      )

      onBootstrapChange({
        ...bootstrap,
        signingPresets: (
          editing
            ? bootstrap.signingPresets.map((preset) => (preset.id === saved.id ? saved : preset))
            : [...bootstrap.signingPresets, saved]
        ).map((preset) =>
          saved.isDefault && signingPresetDefaultScopeMatches(preset, saved)
            ? { ...preset, isDefault: preset.id === saved.id }
            : preset,
        ),
      })
      resetForms()
      onToast('签章素材已保存。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '签章素材保存失败。'), 'error')
    }
  }

  async function setDefaultSigningPreset(preset: SigningPresetRecord) {
    if (!canManageSigningPreset(preset, bootstrap.currentUser)) {
      return
    }

    try {
      const saved = await requestJson<SigningPresetRecord>(`/api/signing-presets/${preset.id}`, {
        method: 'PUT',
        body: JSON.stringify({ ...preset, isDefault: true }),
      })

      onBootstrapChange({
        ...bootstrap,
        signingPresets: bootstrap.signingPresets.map((current) =>
          signingPresetDefaultScopeMatches(current, saved)
            ? { ...current, isDefault: current.id === saved.id }
            : current,
        ),
      })
      onToast('默认签章已更新。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '默认签章更新失败。'), 'error')
    }
  }

  async function deleteSigningPreset(id: string, name: string) {
    const preset = bootstrap.signingPresets.find((item) => item.id === id)
    if (!preset || !canManageSigningPreset(preset, bootstrap.currentUser)) {
      return
    }

    const confirmed = await confirm({
      title: '确认删除签章素材',
      message: `确定删除 ${name}？`,
      confirmLabel: '删除',
    })

    if (!confirmed) {
      return
    }

    try {
      await requestJson<void>(`/api/signing-presets/${id}`, { method: 'DELETE' })
      const nextPresets = bootstrap.signingPresets.filter((preset) => preset.id !== id)

      onBootstrapChange({
        ...bootstrap,
        signingPresets: nextPresets,
      })
      onToast('签章素材已删除。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '签章素材删除失败。'), 'error')
    }
  }

  function renderSigningPresetCards() {
    return (
      <div aria-label="签章素材列表" className="signing-preset-list" role="list">
        {visibleSigningPresets.map((record) => {
          const ownerLabel = signingPresetOwnerLabel(record, signingUsers, bootstrap.currentUser)
          const serviceCompany = bootstrap.masterData.serviceCompanies.find(
            (company) => company.id === record.serviceCompanyId,
          )
          const meta = [
            signingKindLabel(record.kind),
            record.isDefault ? '默认' : '',
            ownerLabel ? `归属：${ownerLabel}` : '',
            serviceCompany ? `联动：${serviceCompany.shortName || serviceCompany.name}` : '',
            record.kind === 'stamp'
              ? `用章：${(record.documentSides ?? ['pickup', 'delivery']).map(sideLabel).join('、') || '未启用'}`
              : '',
          ].filter(Boolean)
          const manageable = canManageSigningPreset(record, bootstrap.currentUser)

          return (
            <article className="signing-preset-item" key={record.id} role="listitem">
              <img alt={record.name} className="signing-preset-thumb" src={record.imageData} />
              <div className="signing-preset-item__body">
                <div className="signing-preset-item__main">
                  <strong>{record.name}</strong>
                  <span>{meta.join(' / ')}</span>
                </div>
                <div className="signing-preset-item__actions">
                  {manageable ? (
                    <>
                      <button
                        aria-label={`编辑签章素材 ${record.name}`}
                        className="table-action"
                        onClick={() => editSigningPreset(record)}
                        type="button"
                      >
                        <Pencil aria-hidden="true" size={14} />
                        编辑
                      </button>
                      <button
                        className="table-action"
                        disabled={record.isDefault}
                        onClick={() => void setDefaultSigningPreset(record)}
                        type="button"
                      >
                        设为默认
                      </button>
                      <button
                        aria-label={`删除签章素材 ${record.name}`}
                        className="table-action table-action--danger"
                        onClick={() => void deleteSigningPreset(record.id, record.name)}
                        type="button"
                      >
                        <Trash2 aria-hidden="true" size={14} />
                        删除
                      </button>
                    </>
                  ) : (
                    <span className="muted signing-preset-item__readonly">无维护权限</span>
                  )}
                </div>
              </div>
            </article>
          )
        })}
      </div>
    )
  }

  function renderRecords() {
    if (activePanel === 'signingPresets') {
      return null
    }

    if (activePanel === 'customers') {
      const columns = settingsTableColumns.customers

      return bootstrap.masterData.customers.map((record) => (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="单位名称">{record.name}</td>
            <td className={tableCellClassName(columns[1])} data-label="税号">{record.taxId || '/'}</td>
            <td className={tableCellClassName(columns[2])} data-label="往来集团">{record.customerGroupName || '/'}</td>
            <td className={tableCellClassName(columns[3])} data-label="角色">{record.roles?.length ? record.roles.map(folioRoleLabel).join('、') : '/'}</td>
            <td className={tableCellClassName(columns[4])} data-label="联系人">{record.contactName || '/'}</td>
            <td className={tableCellClassName(columns[5])} data-label="联系电话">{record.contactPhone || '/'}</td>
            <td className={tableCellClassName(columns[6])} data-label="状态">{folioStatusLabel(record.folioStatus, record.folioDeleted)}</td>
            <td className={tableCellClassName(columns[7])} data-label="负责用户">{renderCustomerAssignmentCell(record.id)}</td>
            {renderRecordActions('customers', record, record.name)}
          </tr>
        </Fragment>
      ))
    }

    if (activePanel === 'serviceCompanies') {
      const columns = settingsTableColumns.serviceCompanies

      return bootstrap.masterData.serviceCompanies.map((record) => (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="单位名称">{record.name}</td>
            <td className={tableCellClassName(columns[1])} data-label="简称">{record.shortName || '/'}</td>
            <td className={tableCellClassName(columns[2])} data-label="税号">{record.taxId || '/'}</td>
            <td className={tableCellClassName(columns[3])} data-label="状态">{folioStatusLabel(record.folioStatus, record.folioDeleted)}</td>
            <td className={tableCellClassName(columns[4])} data-label="可见用户">{renderMasterDataVisibilityCell('serviceCompanies', record.id)}</td>
            {renderRecordActions('serviceCompanies', record, record.name)}
          </tr>
        </Fragment>
      ))
    }

    if (activePanel === 'upstreamCompanies') {
      const columns = settingsTableColumns.upstreamCompanies

      return bootstrap.masterData.upstreamCompanies.map((record) => (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="单位名称">{record.name}</td>
            <td className={tableCellClassName(columns[1])} data-label="税号">{record.taxId || '/'}</td>
            <td className={tableCellClassName(columns[2])} data-label="往来集团">{record.customerGroupName || '/'}</td>
            <td className={tableCellClassName(columns[3])} data-label="角色">{record.roles?.length ? record.roles.map(folioRoleLabel).join('、') : '/'}</td>
            <td className={tableCellClassName(columns[4])} data-label="联系人">{record.contactName || '/'}</td>
            <td className={tableCellClassName(columns[5])} data-label="联系电话">{record.contactPhone || '/'}</td>
            <td className={tableCellClassName(columns[6])} data-label="状态">{folioStatusLabel(record.folioStatus, record.folioDeleted)}</td>
            {renderRecordActions('upstreamCompanies', record, record.name)}
          </tr>
        </Fragment>
      ))
    }

    if (activePanel === 'products') {
      const columns = settingsTableColumns.products

      return bootstrap.masterData.products.map((record) => {
        const label = getProductInternalName(record)

        return (
          <Fragment key={record.id}>
            <tr>
              <td className={tableCellClassName(columns[0])} data-label="编号">{record.code || '/'}</td>
              <td className={tableCellClassName(columns[1])} data-label="名称">{record.officialName || '/'}</td>
              <td className={tableCellClassName(columns[2])} data-label="品类">{record.categoryName || '/'}</td>
              <td className={tableCellClassName(columns[3])} data-label="规格">{record.specification || '/'}</td>
              <td className={tableCellClassName(columns[4])} data-label="状态">{folioStatusLabel(record.folioStatus, record.folioDeleted)}</td>
              <td className={tableCellClassName(columns[5])} data-label="可见用户">{renderMasterDataVisibilityCell('products', record.id)}</td>
              {renderRecordActions('products', record, label)}
            </tr>
          </Fragment>
        )
      })
    }

    if (activePanel === 'warehouses') {
      const columns = settingsTableColumns.warehouses

      return filteredWarehouses.map((record) => {
        const customer = bootstrap.masterData.customers.find((item) => item.id === record.customerId)

        return (
          <Fragment key={record.id}>
            <tr>
              <td className={tableCellClassName(columns[0])} data-label="绑定客户">{formatCustomerName(customer) || '/'}</td>
              <td className={tableCellClassName(columns[1])} data-label="到货仓/目的地">{record.destinationName || '/'}</td>
              <td className={tableCellClassName(columns[2])} data-label="收货人">{record.receiverName || '/'}</td>
              <td className={tableCellClassName(columns[3])} data-label="收货电话">{record.receiverPhone || '/'}</td>
              <td className={tableCellClassName(columns[4])} data-label="收货地址">{record.receiverAddress || '/'}</td>
              {renderRecordActions('warehouses', record, record.destinationName)}
            </tr>
            {renderInlineEditRow('warehouses', record.id, record.destinationName)}
          </Fragment>
        )
      })
    }

    const columns = settingsTableColumns.contracts

    return sortContractsByAddedDateDesc(bootstrap.masterData.contracts).map((record) => {
      const customer = bootstrap.masterData.customers.find((item) => item.id === record.customerId)

      return (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="绑定客户">{formatCustomerName(customer) || '/'}</td>
            <td className={tableCellClassName(columns[1])} data-label="合同编号">{record.contractNumber || '/'}</td>
            <td className={tableCellClassName(columns[2])} data-label="合同类型">{contractTypeLabel(record.contractType)}</td>
            <td className={tableCellClassName(columns[3])} data-label="添加日期">{displayDate(record.addedDate)}</td>
            <td className={tableCellClassName(columns[4])} data-label="说明">{record.description || '/'}</td>
            {renderRecordActions('contracts', record, record.contractNumber)}
          </tr>
          {renderInlineEditRow('contracts', record.id, record.contractNumber)}
        </Fragment>
      )
    })
  }

  return (
    <Page
      action={
        usesSettingsModal(activePanel) && canWriteActivePanel ? (
          <Button
            variant="primary"
            onClick={() => {
              resetForms({ keepCreate: true })
              setCreateOpen(true)
            }}
          >
            {createActionLabel(activePanel)}
          </Button>
        ) : undefined
      }
      title={settingsPanelLabels[activePanel]}
    >
      <div className={activePanel === 'signingPresets' ? 'settings-layout settings-layout--signing' : 'settings-layout settings-layout--single'}>
        {activePanel !== 'signingPresets' && !usesSettingsModal(activePanel) && !isEditingCurrentPanel && canWriteActivePanel ? (
          <section className="panel settings-create-panel">
            <div className="panel-heading">
              <h2>新增</h2>
            </div>
            <div className="settings-create-form">
              {renderMasterDataFields(activePanel)}
              <div className="form-actions">
                <Button variant="primary" onClick={() => void saveRecord(activePanel)}>
                  保存资料
                </Button>
              </div>
            </div>
          </section>
        ) : null}
        <section className="panel settings-table-panel">
          {activePanel === 'warehouses' ? (
            <div className="form-grid form-grid--dense form-grid--filter">
              <SelectField ariaLabel="筛选客户" emptyLabel="全部客户" label="筛选客户" options={bootstrap.masterData.customers.map((customer) => ({ value: customer.id, label: formatCustomerName(customer) }))} sortOptions={false} value={warehouseCustomerFilter} onChange={setWarehouseCustomerFilter} />
            </div>
          ) : null}
          {activePanel === 'signingPresets' ? (
            renderSigningPresetCards()
          ) : (
            <div className="table-viewport settings-table-viewport">
              <table className={`data-table settings-data-table settings-data-table--${activePanel}`}>
                <colgroup>
                  {settingsTableColumns[activePanel].map((column) => (
                    <col className={tableColumnClassName('settings-data-table', column)} key={column.label} />
                  ))}
                </colgroup>
                <thead>
                  <tr>
                    {settingsTableColumns[activePanel].map((column) => (
                      <th key={column.label}>{column.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {activeRecordCount === 0 && activeTableEmptyCopy ? (
                    <TableEmptyState colSpan={settingsTableColumns[activePanel].length} {...activeTableEmptyCopy} />
                  ) : renderRecords()}
                </tbody>
              </table>
            </div>
          )}
        </section>
        {activePanel === 'signingPresets' && canWriteSigningPresets ? (
        <section className="panel settings-form-panel settings-form-panel--signing">
          <div className="panel-heading">
            <h2>{isEditingCurrentPanel ? '编辑' : '新增'}</h2>
          </div>
          <div className="form-grid signing-preset-form">
              <SelectField
                ariaLabel="素材类型"
                label="素材类型"
                options={[{ value: 'signature', label: '签名' }, { value: 'stamp', label: '图章', disabled: !isAdminUser(bootstrap.currentUser) }]}
                sortOptions={false}
                value={signingPresetForm.kind}
                onChange={(value) =>
                  setSigningPresetForm((current) => ({
                    ...current,
                    kind: value as SigningPresetKind,
                    userId: value === 'signature' ? current.userId || bootstrap.currentUser.id : '',
                    serviceCompanyId: value === 'stamp' ? current.serviceCompanyId : '',
                    documentSides: ['pickup', 'delivery'],
                    defaultLayers: getSigningPresetDefaultLayers({ kind: value as SigningPresetKind }),
                  }))
                }
              />
              <TextField
                label="素材名称"
                value={signingPresetForm.name}
                onChange={(value) => setSigningPresetForm((current) => ({ ...current, name: value }))}
              />
              {signingPresetForm.kind === 'signature' ? (
                <SelectField
                  ariaLabel="关联用户"
                  disabled
                  label="关联用户"
                  options={signingOwnerOptions.map((user) => ({ value: user.id, label: user.name || user.username }))}
                  sortOptions={false}
                  value={signingPresetForm.userId || bootstrap.currentUser.id}
                  onChange={(value) => setSigningPresetForm((current) => ({ ...current, userId: value }))}
                />
              ) : (
                <SelectField
                  ariaLabel="关联抬头"
                  emptyLabel="不联动"
                  label="关联抬头"
                  options={bootstrap.masterData.serviceCompanies.map((company) => ({ value: company.id, label: company.shortName || company.name }))}
                  sortOptions={false}
                  value={signingPresetForm.serviceCompanyId ?? ''}
                  onChange={(value) => setSigningPresetForm((current) => ({ ...current, serviceCompanyId: value }))}
                />
              )}
              <FileInput
                accept="image/*"
                file={signingFile}
                label="图片文件"
                placeholder="未选择图片"
                instruction="选择、拖拽或粘贴图片"
                onFileSelect={(file) => void readSigningFile(file)}
                onReject={(message) => onToast(message, 'error')}
              />
              <CheckboxField
                checked={Boolean(signingPresetForm.isDefault)}
                label="设为默认"
                onCheckedChange={(isDefault) => setSigningPresetForm((current) => ({ ...current, isDefault }))}
              />
              {signingPresetForm.imageData ? (
                <div className="signing-preset-preview">
                  <img alt="签章预览" src={signingPresetForm.imageData} />
                </div>
              ) : null}
              <div className="signing-defaults-preview" aria-label="签章默认值预览">
                <DocumentPreview
                  draft={signingPresetPreviewDraft}
                  editableField={null}
                  fieldOptions={{}}
                  fieldValues={BLANK_PREVIEW_FIELD_VALUES}
                  selectedSignatureLayer={signingPreviewSelection}
                  zoom="fit"
                  onActivateField={() => undefined}
                  onChangeField={() => undefined}
                  onChangeSignatureLayer={updateSigningPresetDefaultFromPreview}
                  onSelectSignatureLayer={setSigningPreviewSelection}
                />
              </div>
              <div className="signing-defaults-editor">
                {(['pickup', 'delivery'] as DocumentSide[]).map((side) => (
                  <fieldset className="signing-defaults-editor__side" key={side}>
                    <legend>{sideLabel(side)}默认参数</legend>
                    <TextField
                      label={`${sideLabel(side)}横向位置`}
                      type="number"
                      value={String(signingPresetDefaultLayers[side].x)}
                      onChange={(value) =>
                        setSigningPresetForm((current) => ({
                          ...current,
                          defaultLayers: updateSigningDefaultLayer(current.defaultLayers, current.kind, side, 'x', value),
                        }))
                      }
                    />
                    <TextField
                      label={`${sideLabel(side)}纵向位置`}
                      type="number"
                      value={String(signingPresetDefaultLayers[side].y)}
                      onChange={(value) =>
                        setSigningPresetForm((current) => ({
                          ...current,
                          defaultLayers: updateSigningDefaultLayer(current.defaultLayers, current.kind, side, 'y', value),
                        }))
                      }
                    />
                    <TextField
                      label={`${sideLabel(side)}宽度`}
                      type="number"
                      value={String(signingPresetDefaultLayers[side].width)}
                      onChange={(value) =>
                        setSigningPresetForm((current) => ({
                          ...current,
                          defaultLayers: updateSigningDefaultLayer(current.defaultLayers, current.kind, side, 'width', value),
                        }))
                      }
                    />
                    <TextField
                      label={`${sideLabel(side)}高度`}
                      type="number"
                      value={String(signingPresetDefaultLayers[side].height)}
                      onChange={(value) =>
                        setSigningPresetForm((current) => ({
                          ...current,
                          defaultLayers: updateSigningDefaultLayer(current.defaultLayers, current.kind, side, 'height', value),
                        }))
                      }
                    />
                    <TextField
                      label={`${sideLabel(side)}角度`}
                      type="number"
                      value={String(signingPresetDefaultLayers[side].rotation)}
                      onChange={(value) =>
                        setSigningPresetForm((current) => ({
                          ...current,
                          defaultLayers: updateSigningDefaultLayer(current.defaultLayers, current.kind, side, 'rotation', value),
                        }))
                      }
                    />
                  </fieldset>
                ))}
              </div>
              {signingFile ? <p className="muted">已选择：{signingFile.name}</p> : null}
          </div>
          <div className="form-actions form-actions--sticky">
            <Button
              variant="primary"
              disabled={!signingPresetForm.imageData}
              onClick={() => void saveSigningPreset()}
            >
              保存签章
            </Button>
            {isEditingCurrentPanel ? (
              <Button onClick={() => resetForms()}>
                取消编辑
              </Button>
            ) : null}
          </div>
        </section>
        ) : null}
      </div>
      {isFolioCatalogPanel(activePanel) ? (
        <FolioCreateModal
          categories={folioCatalog.categories ?? []}
          customerGroups={folioCatalog.customerGroups ?? []}
          kind={activePanel}
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          onSubmit={(values) => saveFolioCreate(activePanel, values)}
        />
      ) : null}
      {activePanel === 'warehouses' ? (
        <Modal
          open={createOpen}
          title="新建仓库"
          onClose={() => setCreateOpen(false)}
        >
          {renderMasterDataFields('warehouses')}
          <ModalActions>
            <Button onClick={() => setCreateOpen(false)}>取消</Button>
            <Button variant="primary" onClick={() => void saveRecord('warehouses')}>保存</Button>
          </ModalActions>
        </Modal>
      ) : null}
      {usesSettingsModal(activePanel) && editingRecord?.resource === activePanel ? (
        <Modal
          open={customizeOpen}
          title={`自定义${recordActionLabel(activePanel)}`}
          onClose={() => {
            setCustomizeOpen(false)
            setEditingRecord(null)
          }}
        >
          <div className={activePanel === 'serviceCompanies' ? 'settings-create-form settings-create-form--service-company' : undefined}>
            {renderOverlayFields(activePanel)}
            <ModalActions>
              <Button
                onClick={() => {
                  setCustomizeOpen(false)
                  setEditingRecord(null)
                }}
              >
                取消
              </Button>
              <Button variant="primary" onClick={() => void saveRecord(activePanel)}>
                保存自定义
              </Button>
            </ModalActions>
          </div>
        </Modal>
      ) : null}
      {confirmDialog}
    </Page>
  )
}

function AppSettingsWorkspace({
  bootstrap,
  onToast,
}: {
  bootstrap: BootstrapPayload
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const exportCounts = [
    ['客户', bootstrap.masterData.customers.length],
    ['主体', bootstrap.masterData.serviceCompanies.length],
    ['上游', bootstrap.masterData.upstreamCompanies.length],
    ['产品', bootstrap.masterData.products.length],
    ['合同', bootstrap.masterData.contracts.length],
    ['仓库', bootstrap.masterData.warehouses.length],
    ['签章', bootstrap.signingPresets.length],
  ] as const
  const canExportSavedData = canExportSavedDataForUser(bootstrap.currentUser)

  function handleExport() {
    if (!canExportSavedData) {
      return
    }

    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)

    downloadJsonFile(`formdesk-saved-data-${bootstrap.currentUser.username}-${stamp}.json`, buildSavedDataExport(bootstrap))
    onToast('数据已导出。', 'success')
  }

  return (
    <Page title="设置">
      <div className="app-settings-layout">
        {canExportSavedData ? (
          <section className="panel app-settings-panel">
            <div className="panel-heading">
              <div className="panel-title-row">
                <h2>数据导出</h2>
                <HelpTip content="导出当前账号可见的已保存基础资料和签章素材，不包含历史单据导出记录。" label="数据导出说明" />
              </div>
              <Button
                variant="primary"
                className="settings-export-button"
                icon={<Download aria-hidden="true" size={16} />}
                onClick={handleExport}
              >
                导出基础资料与签章
              </Button>
            </div>
            <div className="export-summary" aria-label="导出范围">
              {exportCounts.map(([label, count]) => (
                <span key={label}>{`${label} ${count}`}</span>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </Page>
  )
}

function AccountsWorkspace({
  bootstrap,
  onBootstrapChange,
  onToast,
}: {
  bootstrap: BootstrapPayload
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const account = bootstrap.authenticatedUser ?? bootstrap.currentUser
  const [signatureImage, setSignatureImage] = useState(account.signatureImage ?? '')
  const [signatureFile, setSignatureFile] = useState<File | null>(null)
  const [isSaving, setIsSaving] = useState(false)

  useEffect(() => {
    setSignatureImage(account.signatureImage ?? '')
    setSignatureFile(null)
  }, [account.id, account.signatureImage])

  async function readAccountSignatureFile(file: File | null) {
    if (!file) {
      return
    }

    setSignatureFile(file)
    try {
      setSignatureImage(await readOptimizedSigningImage(file, 'signature'))
    } catch (error) {
      onToast(requestErrorMessage(error, '签名图片读取失败。'), 'error')
    }
  }

  function renderCustomerPermissions(): string {
    const customerIds = account.customerIds ?? []

    if (customerIds.length === 0) {
      return '无客户权限'
    }

    const customerNames = customerIds
      .map((customerId) => bootstrap.masterData.customers.find((customer) => customer.id === customerId))
      .filter(Boolean)
      .map((customer) => formatCustomerName(customer))

    return customerNames.length > 0 ? customerNames.join('、') : '无客户权限'
  }

  async function saveSignature() {
    setIsSaving(true)
    try {
      const payload = await requestJson<BootstrapPayload>('/api/account/signature', {
        method: 'PUT',
        body: JSON.stringify({ signatureImage }),
      })
      onBootstrapChange(payload)
      onToast('签名已更新。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '签名保存失败。'), 'error')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Page title="账号">
      <div className="settings-layout settings-layout--single accounts-layout accounts-layout--single">
        <section className="panel account-profile-panel" aria-labelledby="account-profile-title">
          <div className="panel-heading">
            <h2 id="account-profile-title">当前账号</h2>
          </div>
          <dl className="account-profile-list">
            <div>
              <dt>用户名</dt>
              <dd>{account.username}</dd>
            </div>
            <div>
              <dt>姓名</dt>
              <dd>{account.name || '/'}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>{userRoleLabel(account)}</dd>
            </div>
            <div>
              <dt>客户权限</dt>
              <dd>{renderCustomerPermissions()}</dd>
            </div>
          </dl>
        </section>

        <section className="panel account-signature-panel" aria-labelledby="account-signature-title">
          <div className="panel-heading">
            <h2 id="account-signature-title">我的签名</h2>
          </div>
          <FileInput
            accept="image/*"
            file={signatureFile}
            label="签名图片"
            placeholder="未选择图片"
            instruction="选择、拖拽或粘贴图片"
            onFileSelect={(file) => void readAccountSignatureFile(file)}
            onReject={(message) => onToast(message, 'error')}
          />
          {signatureImage ? (
            <div className="account-signature-preview">
              <img alt="当前账号签名" src={signatureImage} />
              <Button variant="danger" onClick={() => setSignatureImage('')}>
                移除签名
              </Button>
            </div>
          ) : (
            <EmptyState className="muted account-signature-empty" title={null} message="未配置签名图片。" />
          )}
          <div className="form-actions">
            <Button variant="primary" disabled={isSaving} onClick={() => void saveSignature()}>
              保存签名
            </Button>
          </div>
        </section>
      </div>
    </Page>
  )
}

function permissionDebugAccountLabel(account: { displayName: string; username: string }) {
  return account.displayName.trim() || account.username
}

function removePassAuthDebugQuery() {
  const url = new URL(window.location.href)

  if (!url.searchParams.has('passauthDebug')) {
    return
  }

  url.searchParams.delete('passauthDebug')
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

function PermissionDebugFloatingNotice({
  permissionDebug,
  isExiting,
  onExit,
}: {
  permissionDebug: NonNullable<BootstrapPayload['permissionDebug']>
  isExiting: boolean
  onExit: () => void
}) {
  return (
    <PermissionDebugNotice
      title={`正在模拟：${permissionDebugAccountLabel(permissionDebug.target)}`}
      subtitle={`默认账号：${permissionDebugAccountLabel(permissionDebug.actor)}`}
      isExiting={isExiting}
      onExit={onExit}
    />
  )
}

/**
 * 会话守卫：
 * - 用户在页面上有真实操作（点击、键盘、滚动、触摸）时，定期向服务端发心跳，
 *   让共享登录会话按"最近操作时间"滑动续期；无操作则不续期，服务端按空闲超时自动过期。
 * - 任何请求返回 401（notifySessionExpired 派发 SESSION_EXPIRED_EVENT）即标记会话过期。
 */
function useSessionGuard(enabled: boolean) {
  return useIdleSessionGuard({
    enabled,
    keepAlive: (signal) => requestJson('/api/me', { signal }),
    passAuthKeepAlive: refreshPassAuthSession,
    sessionExpiredEventName: SESSION_EXPIRED_EVENT,
  })
}

export default function App() {
  const [initialAppState] = useState(createInitialAppState)
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(initialAppState.bootstrap)
  const [draft, setDraft] = useState<DraftFormValues | null>(initialAppState.draft)
  const [cleanDraftSnapshot, setCleanDraftSnapshot] = useState(initialAppState.cleanDraftSnapshot)
  const [rawInputDirty, setRawInputDirty] = useState(false)
  const [signatureLayers, setSignatureLayers] = useState<SignatureLayerState>(() => createEmptySignatureLayers())
  const [activeView, setActiveView] = useState<ViewKey>(() => getInitialActiveView())
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [loading, setLoading] = useState(initialAppState.loading)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [accessDeniedMessage, setAccessDeniedMessage] = useState('')
  const [permissionDebugExiting, setPermissionDebugExiting] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const logoutInFlightRef = useRef(false)
  const logoutProgressRef = useRef({
    authenticatedUserId: null as string | null,
    draftExitConfirmed: false,
    passAuthRevoked: false,
    localRevoked: false,
  })
  const { confirm, confirmDialog } = useConfirmDialog()
  const sessionExpired = useSessionGuard(Boolean(bootstrap) && !needsLogin && !loggingOut)

  function pushToast(text: string, tone: ToastTone = 'info') {
    dispatchFormDeskToast(text, tone)
  }

  function replaceBootstrapForActiveUser(payload: BootstrapPayload) {
    const nextDraft = createDraftWithBootstrap(payload)

    setBootstrap(payload)
    setDraft(nextDraft)
    setCleanDraftSnapshot(serializeDraftState(nextDraft))
    setRawInputDirty(false)
    setSignatureLayers(createEmptySignatureLayers())
  }

  useEffect(() => {
    if (!loading) {
      return
    }

    async function loadBootstrap() {
      setLoading(true)
      try {
        const payload = await fetchBootstrapWithCache()
        setBootstrap(payload)
        setDraft((current) => {
          if (current) {
            return current
          }

          const nextDraft = createDraftWithBootstrap(payload)
          setCleanDraftSnapshot(serializeDraftState(nextDraft))
          return nextDraft
        })
        setNeedsLogin(false)
        setAccessDeniedMessage('')
      } catch (error) {
        const status = requestErrorStatus(error)
        setBootstrap(null)
        setDraft(null)
        setNeedsLogin(status === 401)
        setAccessDeniedMessage(status === 401 ? '' : requestErrorMessage(error, '暂无 FormDesk 访问权限'))
      } finally {
        setLoading(false)
      }
    }

      void loadBootstrap()
  }, [loading])

  useEffect(() => {
    function handleHashChange() {
      const requestedView = parseViewHash(window.location.hash) ?? 'draft'
      if (bootstrap && !canAccessFormDeskView(bootstrap.currentUser, requestedView)) {
        const fallbackView = firstAccessibleFormDeskView(bootstrap.currentUser)
        setActiveView(fallbackView)
        writeActiveViewHash(fallbackView, 'replace')
        return
      }
      setActiveView(requestedView)
    }

    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [bootstrap])

  useEffect(() => {
    if (!bootstrap || canAccessFormDeskView(bootstrap.currentUser, activeView)) {
      return
    }

    const fallbackView = firstAccessibleFormDeskView(bootstrap.currentUser)
    setActiveView(fallbackView)
    writeActiveViewHash(fallbackView, 'replace')
  }, [activeView, bootstrap])

  const hasUnsavedDraftWork =
    Boolean(draft && cleanDraftSnapshot && serializeDraftState(draft) !== cleanDraftSnapshot) ||
    rawInputDirty ||
    hasManualSignatureLayers(signatureLayers)
  const effectiveSignatureLayers = useMemo(() => {
    if (!bootstrap || !draft) {
      return signatureLayers
    }

    return applyAutomaticSigningLayers(bootstrap, draft, signatureLayers)
  }, [bootstrap, draft, signatureLayers])

  const resolved = useMemo(() => {
    if (!bootstrap || !draft) {
      return null
    }

    return resolveDocument(bootstrap, draft, effectiveSignatureLayers)
  }, [bootstrap, draft, effectiveSignatureLayers])

  useEffect(() => {
    if (!hasUnsavedDraftWork) {
      return undefined
    }

    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = '你确认要离开吗？'
    }

    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [hasUnsavedDraftWork])

  async function confirmDraftExit(): Promise<boolean> {
    if (!hasUnsavedDraftWork) {
      return true
    }

    return confirm({
      title: '放弃未保存的制单内容？',
      message: '当前制单内容尚未保存。继续操作会丢失这些修改。',
      confirmLabel: '放弃并继续',
    })
  }

  async function handleNavigate(view: ViewKey): Promise<boolean> {
    if (view === activeView) {
      return true
    }

    if (!bootstrap || !canAccessFormDeskView(bootstrap.currentUser, view)) {
      return false
    }

    if (activeView === 'draft' && !(await confirmDraftExit())) {
      return false
    }

    setActiveView(view)
    writeActiveViewHash(view)
    return true
  }

  async function handleMobileNavigate(view: ViewKey) {
    if (await handleNavigate(view)) {
      setMobileMenuOpen(false)
    }
  }

  function resetDraftWorkbench() {
    if (!bootstrap) {
      return
    }

    const nextDraft = createDraftWithBootstrap(bootstrap)

    setDraft(nextDraft)
    setCleanDraftSnapshot(serializeDraftState(nextDraft))
    setRawInputDirty(false)
    setSignatureLayers(createEmptySignatureLayers())
  }

  async function handleLogout() {
    if (logoutInFlightRef.current) {
      return
    }

    logoutInFlightRef.current = true
    setLoggingOut(true)
    try {
      const authenticatedUserId = (bootstrap?.authenticatedUser ?? bootstrap?.currentUser)?.id ?? null
      if (logoutProgressRef.current.authenticatedUserId !== authenticatedUserId) {
        logoutProgressRef.current = {
          authenticatedUserId,
          draftExitConfirmed: false,
          passAuthRevoked: false,
          localRevoked: false,
        }
        setLogoutError('')
      }

      if (!logoutProgressRef.current.draftExitConfirmed) {
        if (!(await confirmDraftExit())) {
          return
        }
        logoutProgressRef.current.draftExitConfirmed = true
      }

      if (!logoutProgressRef.current.passAuthRevoked) {
        try {
          await revokePassAuthSession()
          logoutProgressRef.current.passAuthRevoked = true
        } catch (error) {
          const detail = requestErrorMessage(error, 'PassAuth 会话撤销请求失败')
          logoutProgressRef.current.draftExitConfirmed = false
          setLogoutError(`PassAuth 退出失败：${detail}。FormDesk 工作区仍保留，本地会话尚未撤销，请重试。`)
          return
        }
      }

      if (!logoutProgressRef.current.localRevoked) {
        try {
          await requestJson('/api/auth/logout', { method: 'POST' })
          logoutProgressRef.current.localRevoked = true
        } catch (error) {
          const detail = requestErrorMessage(error, 'FormDesk 会话撤销请求失败')
          logoutProgressRef.current.draftExitConfirmed = false
          setLogoutError(`PassAuth 已退出，但 FormDesk 退出失败：${detail}。当前 FormDesk 会话仍可能有效，请重试完成退出。`)
          return
        }
      }

      clearCachedBootstrap()
      notifySessionRevoked()
      setBootstrap(null)
      setDraft(null)
      setCleanDraftSnapshot('')
      setRawInputDirty(false)
      setSignatureLayers(createEmptySignatureLayers())
      setAccessDeniedMessage('')
      setNeedsLogin(true)
    } finally {
      logoutInFlightRef.current = false
      setLoggingOut(false)
    }
  }

  async function handlePermissionDebugExit() {
    if (!(await confirmDraftExit())) {
      return
    }

    setPermissionDebugExiting(true)
    try {
      await requestJson('/api/auth/permission-debug', { method: 'DELETE' })
      clearCachedBootstrap()
      removePassAuthDebugQuery()
      const payload = await fetchBootstrapWithCache()
      replaceBootstrapForActiveUser(payload)
      setAccessDeniedMessage('')
      setNeedsLogin(false)
      pushToast('已回到默认账号。', 'success')
    } catch (error) {
      pushToast(requestErrorMessage(error, '退出模拟失败。'), 'error')
    } finally {
      setPermissionDebugExiting(false)
    }
  }

  if (loading) {
    return <FullscreenState loading><LoadingState message="正在准备制单台。" /></FullscreenState>
  }

  if (accessDeniedMessage) {
    return <AccessDeniedScreen message={accessDeniedMessage} />
  }

  if (needsLogin || !bootstrap || !draft || !resolved) {
    return <PassAuthRedirectScreen />
  }

  return (
    <AppShell
      collapsed={sidebarCollapsed}
      onToggleCollapsed={() => setSidebarCollapsed((current) => !current)}
      brand={{ title: APP_NAME, subtitle: '制单' }}
      brandHiddenWhenCollapsed
      collapseLabel="折叠菜单"
      expandLabel="展开菜单"
      mainClassName="main-area"
      appSwitchOptions={APP_SWITCH_OPTIONS}
      version={getAppReleaseVersion('formdesk')}
      nav={<FormDeskSidebarNav activeView={activeView} user={bootstrap.currentUser} onNavigate={handleNavigate} />}
      footer={
        <>
          <div>
            <strong>{(bootstrap.authenticatedUser ?? bootstrap.currentUser).name}</strong>
            <span>
              {(() => {
                const currentUser = bootstrap.authenticatedUser ?? bootstrap.currentUser
                const platformAdmin = currentUser.modulePermissions?.locked === true
                const effectiveRole = platformAdmin ? '管理员' : userRoleLabel(currentUser)
                const roleRemark = displayRemark(currentUser.roleLabel, [platformAdmin ? 'admin' : currentUser.role, effectiveRole, ...(platformAdmin ? ['平台管理员'] : [])])

                return roleRemark ? `${effectiveRole} · 备注：${roleRemark}` : effectiveRole
              })()}
            </span>
          </div>
          <IconButton
            disabled={loggingOut}
            icon={<LogOut aria-hidden="true" size={16} />}
            label="退出登录"
            light={false}
            onClick={() => void handleLogout()}
          />
        </>
      }
      mobile={{
        menuOpen: mobileMenuOpen,
        onToggleMenu: () => setMobileMenuOpen((current) => !current),
        subtitle: viewLabel(activeView),
        menu: (
          <FormDeskMobileMenu
            activeView={activeView}
            logoutDisabled={loggingOut}
            user={bootstrap.currentUser}
            onLogout={() => void handleLogout()}
            onNavigate={handleMobileNavigate}
          />
        ),
      }}
      overlay={
        <>
          {logoutError && !sessionExpired ? (
            <ErrorState
              className="logout-error-banner"
              message={logoutError}
              action={<Button disabled={loggingOut} onClick={() => void handleLogout()}>重试退出</Button>}
            />
          ) : null}
          {confirmDialog}
          <SessionExpiredDialog
            open={sessionExpired}
            loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.formdesk}`}
          />
        </>
      }
    >
      <>
        {bootstrap.permissionDebug ? (
          <PermissionDebugFloatingNotice
            isExiting={permissionDebugExiting}
            onExit={() => void handlePermissionDebugExit()}
            permissionDebug={bootstrap.permissionDebug}
          />
        ) : null}
        <FolioChangeInbox
          onCatalogChanged={() => {
            void requestJson<BootstrapPayload>('/api/bootstrap').then(setBootstrap)
          }}
          onToast={pushToast}
        />
        <ContentRefreshTransition preserveScroll={false} transitionKey={activeView}>
          {activeView === 'draft' ? (
            <DraftWorkbench
              bootstrap={bootstrap}
              draft={draft}
              resolved={resolved}
              signatureLayers={effectiveSignatureLayers}
              onDraftChange={setDraft}
              onBootstrapChange={setBootstrap}
              onDraftReset={resetDraftWorkbench}
              onRawInputDirtyChange={setRawInputDirty}
              onSignatureLayersChange={setSignatureLayers}
              onToast={pushToast}
            />
          ) : null}
          {isSettingsPanel(activeView) ? (
            <SettingsWorkspace
              activePanel={activeView}
              bootstrap={bootstrap}
              onBootstrapChange={setBootstrap}
              onToast={pushToast}
            />
          ) : null}
          {activeView === 'settings' ? (
            <AppSettingsWorkspace
              bootstrap={bootstrap}
              onToast={pushToast}
            />
          ) : null}
          {activeView === 'accounts' ? (
            <AccountsWorkspace
              bootstrap={bootstrap}
              onBootstrapChange={replaceBootstrapForActiveUser}
              onToast={pushToast}
            />
          ) : null}
        </ContentRefreshTransition>
      </>
    </AppShell>
  )
}
