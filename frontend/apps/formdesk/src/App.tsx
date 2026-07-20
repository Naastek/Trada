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
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { Button, IconButton } from '@trada/ui/controls'
import { Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Field as TextField, NativeSelectField as SelectField } from '@trada/ui/form'
import { AppShell, PermissionDebugFloatingNotice as PermissionDebugNotice } from '@trada/ui/shell'
import {
  AccessDeniedScreen as SharedAccessDeniedScreen,
  PassAuthRedirectScreen as SharedPassAuthRedirectScreen,
  SessionExpiredDialog,
} from '@trada/ui/authScreens'
import { useIdleSessionGuard } from '@trada/ui/sessionGuard'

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
import { getProductInternalName } from '../shared/productDisplay'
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
  downloadDocumentPdf,
  downloadDocumentPdfs,
  fetchBootstrapWithCache,
  requestErrorMessage,
  requestErrorStatus,
  requestJson,
  refreshPassAuthSession,
  revokePassAuthSession,
  SESSION_EXPIRED_EVENT,
} from './api/client'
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
type ToastTone = 'info' | 'success' | 'error'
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
type DataTableColumn = { label: string; kind: DataTableColumnKind; nowrap?: boolean }
type RecognitionMode = 'single' | 'multi'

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
interface ToastState {
  text: string
  tone: ToastTone
}

const SINGLE_VEHICLE_RAW_INPUT_TEMPLATE = `提货日期：
起止地：
车号：
车型：
装运数量：
司机姓名：
电话：
身份证：
运价：
铅封号：？个
备注：随货 COA
本车实装*件，需要换纸箱*个`

function createVehicleRawInputTemplate(vehicleIndex: number) {
  return `第${vehicleIndex}车：
${SINGLE_VEHICLE_RAW_INPUT_TEMPLATE}`
}

const MULTI_VEHICLE_RAW_INPUT_TEMPLATE = SINGLE_VEHICLE_RAW_INPUT_TEMPLATE

const RAW_INPUT_TEMPLATES: Record<RecognitionMode, string> = {
  single: SINGLE_VEHICLE_RAW_INPUT_TEMPLATE,
  multi: MULTI_VEHICLE_RAW_INPUT_TEMPLATE,
}

function createEmptyMultiRawInputs(): string[] {
  return Array.from({ length: DOCUMENT_DETAIL_LINE_COUNT }, () => '')
}

function buildMultiRawInput(rawInputs: string[]): string {
  return rawInputs
    .map((value, index) => {
      const trimmed = value.trim()

      return trimmed ? `${createVehicleRawInputTemplate(index + 1).split('\n')[0]}\n${trimmed}` : ''
    })
    .filter(Boolean)
    .join('\n\n')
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
  'sealNumber',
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
    sealNumber: BLANK_PREVIEW_VALUE,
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
    sealNumber: BLANK_PREVIEW_VALUE,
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

const settingsTableColumns: Record<MasterDataSettingsPanel, DataTableColumn[]> = {
  customers: [
    { label: '客户全称', kind: 'name' },
    { label: '客户简称', kind: 'short-name' },
    { label: '默认提货抬头', kind: 'company' },
    { label: '默认送货抬头', kind: 'company' },
    { label: '负责用户', kind: 'assignees' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  serviceCompanies: [
    { label: '公司名称', kind: 'name' },
    { label: '简称', kind: 'short-name' },
    { label: '可见用户', kind: 'assignees' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  upstreamCompanies: [
    { label: '上游公司全称', kind: 'name' },
    { label: '上游公司简称', kind: 'short-name' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  products: [
    { label: '正式名称', kind: 'name' },
    { label: '内部别称', kind: 'alias' },
    { label: '规格', kind: 'spec' },
    { label: '单位', kind: 'unit', nowrap: true },
    { label: '是否有合同', kind: 'requirement', nowrap: true },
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
    { label: '接收人', kind: 'receiver' },
    { label: '接收电话', kind: 'phone', nowrap: true },
    { label: '接收地址', kind: 'address' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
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
  return <SharedAccessDeniedScreen eyebrow={`${APP_NAME} 1.0`} heading="FormDesk access denied" message={message} />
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
      <button
        className="mobile-menu__item mobile-menu__item--logout"
        disabled={logoutDisabled}
        onClick={onLogout}
        type="button"
      >
        <LogOut aria-hidden="true" size={16} />
        <span>退出登录</span>
      </button>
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
  const [rawInput, setRawInput] = useState('')
  const [multiRawInputs, setMultiRawInputs] = useState<string[]>(createEmptyMultiRawInputs)
  const [recognitionMode, setRecognitionMode] = useState<RecognitionMode>('single')
  const [expandedLineItems, setExpandedLineItems] = useState<Set<number>>(() => new Set([0]))
  const [unrecognizedItems, setUnrecognizedItems] = useState<string[]>([])
  const [activePreviewField, setActivePreviewField] = useState<string | null>(null)
  const [signingTargetSide, setSigningTargetSide] = useState<DocumentSide>('pickup')
  const [selectedSignaturePresetId, setSelectedSignaturePresetId] = useState('')
  const [selectedStampPresetId, setSelectedStampPresetId] = useState('')
  const [selectedSignatureLayer, setSelectedSignatureLayer] = useState<{ side: DocumentSide; id: string } | null>(null)
  const [arrivalOffsetInput, setArrivalOffsetInput] = useState(String(DEFAULT_ARRIVAL_OFFSET_DAYS))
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
  const productNameById = useMemo(
    () =>
      new Map(
        bootstrap.masterData.products.map((product) => [
          product.id,
          getProductInternalName(product),
        ]),
      ),
    [bootstrap.masterData.products],
  )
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
      sealNumber: draft.sealNumber,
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
          preset.serviceCompanyId === signingTargetServiceCompanyId &&
          (preset.documentSides ?? ['pickup', 'delivery']).includes(signingTargetSide),
      ),
    [bootstrap.signingPresets, signingTargetServiceCompanyId, signingTargetSide],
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
    const hasRawInputWork =
      recognitionMode === 'multi'
        ? multiRawInputs.some((value) => value.trim().length > 0)
        : rawInput.trim().length > 0

    onRawInputDirtyChange(hasRawInputWork)
  }, [multiRawInputs, onRawInputDirtyChange, rawInput, recognitionMode])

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
      sealNumber: 'sealNumber',
      pickupNotes: 'pickupNotes',
      deliveryNotes: 'deliveryNotes',
    }
    const lineField = lineFieldMap[key]

    if (lineField) {
      const nextLineItems = key === 'productId' && recognitionMode === 'multi'
        ? draft.lineItems.map((item) => ({ ...item, productId: value }))
        : [...draft.lineItems]

      if (!(key === 'productId' && recognitionMode === 'multi')) {
        nextLineItems[0] = {
          ...(nextLineItems[0] ?? createEmptyLineItem()),
          [lineField]: value,
        }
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

    const linkedLineValues =
      field === 'destinationName' || field === 'receiverWarehouseName'
        ? { destinationName: value, receiverWarehouseName: value }
        : { [field]: value }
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

  function updateMultiRawInput(index: number, value: string) {
    setMultiRawInputs((current) => {
      const next = [...current]
      next[index] = value
      return next
    })
  }

  function renderContractOptions(contracts: ContractRecord[], currentValue: string) {
    const hasCurrent = currentValue && contracts.some((contract) => contract.contractNumber === currentValue)

    return (
      <>
        <option value="">请选择</option>
        {hasCurrent ? null : currentValue ? <option value={currentValue}>{currentValue}</option> : null}
        {contracts.map((contract) => (
          <option key={contract.id} value={contract.contractNumber}>
            {formatContractOptionLabel(contract)}
          </option>
        ))}
      </>
    )
  }

  function renderUpstreamCompanyOptions() {
    return (
      <>
        <option value="">请选择</option>
        {upstreamCompanySelectValue === '__current__' ? (
          <option value="__current__">{draft.upstreamCompanyName}</option>
        ) : null}
        {bootstrap.masterData.upstreamCompanies.map((company) => (
          <option key={company.id} value={company.name}>
            {formatUpstreamCompanyName(company)}
          </option>
        ))}
      </>
    )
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
      onToast(error instanceof Error ? error.message : '合同同步失败。', 'error')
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
        sealNumber: 'sealNumber',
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
        updateLineItem(index, lineField, value)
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
      sealNumber: 'sealNumber',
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
    if (recognitionMode === 'multi') {
      return draft
    }

    const blankDraft = createBlankDraftValues(bootstrap)

    return {
      ...blankDraft,
      serviceCompanyId: draft.serviceCompanyId,
      pickupServiceCompanyId: draft.pickupServiceCompanyId,
      deliveryServiceCompanyId: draft.deliveryServiceCompanyId,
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

    const sourceRawInput = recognitionMode === 'multi' ? buildMultiRawInput(multiRawInputs) : rawInput

    if (!sourceRawInput.trim()) {
      onToast('请先粘贴原始信息。', 'error')
      return
    }

    const result = recognizeDraftFromRawInput(bootstrap, createRecognitionBaseDraft(), sourceRawInput)
    onDraftChange(result.draftValues)
    setUnrecognizedItems(result.warnings)
    const totalCount = result.stats.recognizedCount
    const unmatchedCount = Math.max(totalCount - result.stats.matchedCount, 0)
    onToast(
      `识别填入 ${result.stats.matchedCount}/${totalCount} 项，还有 ${unmatchedCount} 项未填入。`,
      'success',
    )
  }

  function handleRecognitionModeChange(nextMode: RecognitionMode) {
    if (isReadOnly || nextMode === recognitionMode) {
      return
    }

    const currentTemplate = RAW_INPUT_TEMPLATES[recognitionMode]

    setRecognitionMode(nextMode)
    if (nextMode === 'single') {
      setRawInput((current) =>
        current.trim().length === 0 || current === currentTemplate ? RAW_INPUT_TEMPLATES.single : current,
      )
    } else if (draft.productId) {
      onDraftChange(
        syncDraftFromLineItems(
          {
            ...draft,
            lineItems: draft.lineItems.map((item) => ({ ...item, productId: draft.productId })),
          },
          bootstrap,
        ),
      )
    }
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
      const deliveryCount = recognitionMode === 'multi'
        ? Math.max(resolved.deliveryDocuments.length, 1)
        : 1
      if (recognitionMode === 'multi') {
        await downloadDocumentPdfs([
          { draft, side: 'pickup', signatureLayers },
          ...Array.from({ length: deliveryCount }, (_, deliveryIndex) => ({
            deliveryIndex,
            draft,
            side: 'delivery' as const,
            signatureLayers,
          })),
        ])
      } else {
        await downloadDocumentPdf({ draft, side: 'pickup', signatureLayers })
        await downloadDocumentPdf({ draft, side: 'delivery', signatureLayers })
      }
      setRawInput('')
      setMultiRawInputs(createEmptyMultiRawInputs())
      setUnrecognizedItems([])
      onDraftReset()
      onRawInputDirtyChange(false)
      onToast(`${deliveryCount + 1} 份 PDF 已导出，制单台已清空。`, 'success')
    } catch (error) {
      onToast(error instanceof Error ? error.message : '导出失败', 'error')
    }
  }

  function focusFirstIncompleteField() {
    if (!firstIncompleteField) {
      return
    }

    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.draft-info-panel input, .draft-info-panel select, .draft-info-panel textarea, .draft-lines-panel input, .draft-lines-panel select, .draft-lines-panel textarea',
      ),
    )
    const target = controls.find((control) => {
      if (control.getAttribute('aria-label') === firstIncompleteField) {
        return true
      }
      if (control.getAttribute('placeholder') === firstIncompleteField) {
        return true
      }

      const fieldLabel = control.closest('label')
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
    const visibleLineItems = recognitionMode === 'single' ? draft.lineItems.slice(0, 1) : draft.lineItems

    return (
      <section
        aria-label="产品和运输信息"
        className={hasLineMissing ? 'panel draft-lines-panel panel--needs-attention' : 'panel draft-lines-panel'}
      >
        <div className="panel-heading">
          <h2>产品和运输信息</h2>
        </div>
        <div className="line-items__global-controls">
          <SelectField disabled={isReadOnly} label="产品" value={draft.productId} onChange={(value) => updateDraft('productId', value)} highlight={hasMissingField('产品')}>
            <option value="">请选择</option>
            {bootstrap.masterData.products.map((product) => (
              <option key={product.id} value={product.id}>
                {getProductInternalName(product)}
              </option>
            ))}
          </SelectField>
        </div>
        <div className="line-items">
          {visibleLineItems.map((item, index) => {
            const vehicleIndex = index + 1
            const isExpanded = expandedLineItems.has(index)
            const productLabel = productNameById.get(item.productId || draft.productId) || '未选产品'
            const vehicleLabel = item.vehicleNumber || '未填车号'
            const destinationLabel = item.receiverWarehouseName || item.destinationName || '未填送达仓'
            const driverLabel = item.driverName || '未填司机'
            const quantityLabel =
              item.pickupQuantity || item.deliveryQuantity
                ? `提 ${item.pickupQuantity || '/'} / 送 ${item.deliveryQuantity || '/'}`
                : '件数未填'

            return (
              <div className={isExpanded ? 'line-item line-item--expanded' : 'line-item'} key={index}>
                <div className={recognitionMode === 'multi' ? 'line-item__summary line-item__summary--multi' : 'line-item__summary'}>
                  <strong>第{vehicleIndex}车</strong>
                  <span className="line-item__summary-main">{productLabel}</span>
                  {recognitionMode === 'multi' ? <span>{destinationLabel}</span> : null}
                  <span>{vehicleLabel}</span>
                  <span>{driverLabel}</span>
                  <span>{quantityLabel}</span>
                  <button
                    aria-expanded={isExpanded}
                    aria-label={isExpanded ? `收起第${vehicleIndex}车明细` : `展开第${vehicleIndex}车明细`}
                    className="line-item__toggle"
                    onClick={() => toggleLineItemExpanded(index)}
                    type="button"
                  >
                    <ChevronDown aria-hidden="true" className="line-item__toggle-icon" size={16} />
                  </button>
                </div>
                {isExpanded ? (
                  <div className="line-item__body">
                    <fieldset className="line-item__section line-item__section--transport">
                      <legend>每车信息</legend>
                      <input placeholder="车号" readOnly={isReadOnly} value={item.vehicleNumber} onChange={(event) => updateLineItem(index, 'vehicleNumber', event.target.value)} />
                      <input placeholder="车型" readOnly={isReadOnly} value={item.vehicleType} onChange={(event) => updateLineItem(index, 'vehicleType', event.target.value)} />
                      <input placeholder="司机" readOnly={isReadOnly} value={item.driverName} onChange={(event) => updateLineItem(index, 'driverName', event.target.value)} />
                      <input placeholder="电话" readOnly={isReadOnly} value={item.driverPhone} onChange={(event) => updateLineItem(index, 'driverPhone', event.target.value)} />
                      <input placeholder="身份证" readOnly={isReadOnly} value={item.driverIdCard} onChange={(event) => updateLineItem(index, 'driverIdCard', event.target.value)} />
                      <input placeholder="铅封号" readOnly={isReadOnly} value={item.sealNumber} onChange={(event) => updateLineItem(index, 'sealNumber', event.target.value)} />
                      <input placeholder="备注" readOnly={isReadOnly} value={item.pickupNotes} onChange={(event) => updateLineItem(index, 'pickupNotes', event.target.value)} />
                    </fieldset>
                    <div className="line-item__document-sections">
                      <fieldset className="line-item__section line-item__section--pickup">
                        <legend>提货单</legend>
                        <input placeholder="提货吨数" readOnly={isReadOnly} value={item.pickupTonnage} onChange={(event) => updateLineItem(index, 'pickupTonnage', event.target.value)} />
                        <input placeholder="提货件数" readOnly={isReadOnly} value={item.pickupQuantity} onChange={(event) => updateLineItem(index, 'pickupQuantity', event.target.value)} />
                      </fieldset>
                      <fieldset className="line-item__section line-item__section--delivery">
                        <legend>送货单</legend>
                        {recognitionMode === 'multi' ? (
                          <>
                            <input placeholder="送达仓" readOnly={isReadOnly} value={item.receiverWarehouseName || item.destinationName || ''} onChange={(event) => updateLineItem(index, 'receiverWarehouseName', event.target.value)} />
                            <input placeholder="接收人" readOnly={isReadOnly} value={item.receiverName ?? ''} onChange={(event) => updateLineItem(index, 'receiverName', event.target.value)} />
                            <input placeholder="收货电话" readOnly={isReadOnly} value={item.receiverPhone ?? ''} onChange={(event) => updateLineItem(index, 'receiverPhone', event.target.value)} />
                            <input placeholder="客户收货时间" readOnly={isReadOnly} value={item.customerReceivingTime ?? ''} onChange={(event) => updateLineItem(index, 'customerReceivingTime', event.target.value)} />
                            <input placeholder="收货地址" readOnly={isReadOnly} value={item.receiverAddress ?? ''} onChange={(event) => updateLineItem(index, 'receiverAddress', event.target.value)} />
                          </>
                        ) : null}
                        <input placeholder="送货吨数" readOnly={isReadOnly} value={item.deliveryTonnage} onBlur={() => commitLineItem(index, 'deliveryTonnage')} onChange={(event) => updateLineItem(index, 'deliveryTonnage', event.target.value)} />
                        <input placeholder="送货件数" readOnly={isReadOnly} value={item.deliveryQuantity} onBlur={() => commitLineItem(index, 'deliveryQuantity')} onChange={(event) => updateLineItem(index, 'deliveryQuantity', event.target.value)} />
                        <input placeholder="送货备注" readOnly={isReadOnly} value={item.deliveryNotes ?? ''} onChange={(event) => updateLineItem(index, 'deliveryNotes', event.target.value)} />
                      </fieldset>
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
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
      <div className="draft-completion" role="status" aria-label="制单完成度">
        <div className="draft-completion__summary">
          <strong>{canExport ? '可导出' : '不可导出'}</strong>
          <span>待补全 {missingFields.length} 项</span>
          <span>建议补充 {attentionMissingFields.length} 项</span>
        </div>
        <div className="draft-completion__meter" aria-hidden="true">
          <span style={{ width: `${draftCompletionPercent}%` }} />
        </div>
        <Button
          disabled={!firstIncompleteField}
          onClick={focusFirstIncompleteField}
        >
          定位第一个缺失字段
        </Button>
      </div>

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
                  <div className="recognition-action-stack">
                    <Button
                      icon={<Copy aria-hidden="true" size={14} />}
                      onClick={() => void handleCopyRawInputTemplate(RAW_INPUT_TEMPLATES[recognitionMode])}
                    >
                      复制模板
                    </Button>
                    <Button icon={<FileText aria-hidden="true" size={14} />} onClick={handleRecognize}>
                      识别填入
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
            {recognitionMode === 'multi' ? (
              <div className="multi-recognition-list">
                {draft.lineItems.map((_, index) => {
                  const vehicleIndex = index + 1
                  const inputStatus = multiRawInputs[index]?.trim() ? '已粘贴' : '待粘贴'

                  return (
                    <article className="multi-recognition-card" key={index}>
                      <div className="multi-recognition-card__header">
                        <strong>第{vehicleIndex}车</strong>
                        <span>{inputStatus}</span>
                      </div>
                      <textarea
                        aria-label={`第${vehicleIndex}车原文识别`}
                        className="raw-input multi-recognition-card__input"
                        placeholder={MULTI_VEHICLE_RAW_INPUT_TEMPLATE}
                        readOnly={isReadOnly}
                        value={multiRawInputs[index] ?? ''}
                        onChange={(event) => updateMultiRawInput(index, event.target.value)}
                      />
                    </article>
                  )
                })}
              </div>
            ) : (
              <textarea
                aria-label="原文识别"
                className="raw-input"
                placeholder="单车模式：不填写模式时默认只有一车。"
                readOnly={isReadOnly}
                value={rawInput}
                onChange={(event) => setRawInput(event.target.value)}
              />
            )}
          </section>

          <div className="draft-top__right">
            <section className={draftInfoPanelClassName}>
              <div className="panel-heading">
                <h2>提货单信息</h2>
                {!canExport ? (
                  <span className="muted">待补全 {missingFields.length} 项</span>
                ) : highlightMissing ? (
                  <span className="muted">建议补充 {attentionMissingFields.length} 项</span>
                ) : null}
              </div>
              <div className="form-grid form-grid--dense form-grid--document">
                <SelectField disabled={isReadOnly} label="提货抬头" value={draft.pickupServiceCompanyId || draft.serviceCompanyId} onChange={(value) => updateDraft('pickupServiceCompanyId', value)} highlight={hasMissingField('提货抬头')}>
                  <option value="">请选择</option>
                  {bootstrap.masterData.serviceCompanies.map((company) => (
                    <option key={company.id} value={company.id}>
                      {company.shortName || company.name}
                    </option>
                  ))}
                </SelectField>
                <SelectField disabled={isReadOnly} label="上游公司" value={upstreamCompanySelectValue} onChange={applyUpstreamCompany} highlight={hasMissingField('上游公司')}>
                  {renderUpstreamCompanyOptions()}
                </SelectField>
                <SelectField disabled={isReadOnly} label={contractRequired ? '合同编号' : '合同编号（选填）'} value={draft.upstreamContractNumber} onChange={(value) => updateDraft('upstreamContractNumber', value)} highlight={hasMissingField('合同编号')}>
                  {renderContractOptions(upstreamContracts, draft.upstreamContractNumber)}
                </SelectField>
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
                <SelectField disabled={isReadOnly} label="送货抬头" value={draft.deliveryServiceCompanyId || draft.serviceCompanyId} onChange={(value) => updateDraft('deliveryServiceCompanyId', value)} highlight={hasMissingField('送货抬头')}>
                  <option value="">请选择</option>
                  {bootstrap.masterData.serviceCompanies.map((company) => (
                    <option key={company.id} value={company.id}>
                      {company.shortName || company.name}
                    </option>
                  ))}
                </SelectField>
                <SelectField disabled={isReadOnly} label="客户" value={draft.customerId} onChange={(value) => updateDraft('customerId', value)} highlight={hasMissingField('客户')}>
                  <option value="">请选择</option>
                  {bootstrap.masterData.customers.map((customer) => (
                    <option key={customer.id} value={customer.id}>
                      {formatCustomerName(customer)}
                    </option>
                  ))}
                </SelectField>
                <SelectField disabled={isReadOnly} label="下游销售合同编号" value={draft.downstreamContractNumber} onChange={(value) => updateDraft('downstreamContractNumber', value)}>
                  {renderContractOptions(downstreamContracts, draft.downstreamContractNumber)}
                </SelectField>
                <TextField label="发货日期" type="date" value={draft.shippingDate} onChange={(value) => updateDraft('shippingDate', value)} highlight={hasMissingField('提货日期')} readOnly={isReadOnly} />
                <TextField label="收货仓" value={draft.destinationName} onChange={(value) => updateDraft('destinationName', value)} highlight={hasMissingField('收货仓')} readOnly={isReadOnly} />
                <TextField label="接收人" value={draft.receiverName} onChange={(value) => updateDraft('receiverName', value)} highlight={hasMissingField('接收人')} readOnly={isReadOnly} />
                <TextField label="接收电话" value={draft.receiverPhone} onChange={(value) => updateDraft('receiverPhone', value)} highlight={hasMissingField('接收电话')} readOnly={isReadOnly} />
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
                <TextField label="接收地址" value={draft.receiverAddress} onChange={(value) => updateDraft('receiverAddress', value)} highlight={hasMissingField('接收地址')} readOnly={isReadOnly} />
              </div>
            </section>

            {renderLineItemsPanel()}
          </div>
        </div>

        <section className="panel draft-signing-panel">
          <div className="panel-heading">
            <h2>签章</h2>
            <span className="muted">导出时随当前草稿临时生成</span>
          </div>
          {!isReadOnly ? (
            <div className="signing-composer">
              <SelectField
                label="目标单据"
                value={signingTargetSide}
                onChange={(value) => setSigningTargetSide(value as DocumentSide)}
              >
                <option value="pickup">提货单</option>
                <option value="delivery">送货单</option>
              </SelectField>
              <div className="signing-add-group">
                <SelectField
                  label="签名素材"
                  value={selectedSignaturePresetId}
                  onChange={setSelectedSignaturePresetId}
                >
                  <option value="">{signaturePresets.length ? '请选择' : '暂无签名'}</option>
                  {signaturePresets.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.isDefault ? `${preset.name}（默认）` : preset.name}
                    </option>
                  ))}
                </SelectField>
                <Button onClick={() => addSignatureLayer('signature')}>
                  加入签名
                </Button>
              </div>
              <div className="signing-add-group">
                <SelectField label="图章素材" value={selectedStampPresetId} onChange={setSelectedStampPresetId}>
                  <option value="">{stampPresets.length ? '请选择' : '当前主体未绑定图章'}</option>
                  {stampPresets.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.isDefault ? `${preset.name}（默认）` : preset.name}
                    </option>
                  ))}
                </SelectField>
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
        </section>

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
      {!isReadOnly ? (
        <div className="draft-floating-export">
          <Button icon={<Download aria-hidden="true" size={16} />} variant="primary" disabled={!canExport} onClick={() => void handleExport()}>
            制单导出
          </Button>
        </div>
      ) : null}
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
  const [warehouseCustomerFilter, setWarehouseCustomerFilter] = useState(() => defaultWarehouseCustomerFilter(bootstrap))
  const [signingFileName, setSigningFileName] = useState('')
  const [serviceStampFileName, setServiceStampFileName] = useState('')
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

  const resetForms = useCallback(() => {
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
    setSigningFileName('')
    setServiceStampFileName('')
    setSigningPreviewSelection({ side: 'pickup', id: 'signing-default-preview-pickup' })
    setEditingRecord(null)
  }, [bootstrap.currentUser, bootstrap.masterData.customers])

  useEffect(() => {
    resetForms()

    if (activePanel === 'warehouses') {
      setWarehouseCustomerFilter(defaultWarehouseCustomerFilter(bootstrap))
    }
  }, [activePanel, bootstrap, resetForms])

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
      return serviceForm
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
      setServiceStampFileName('')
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
            label="默认提货抬头"
            value={customerForm.pickupServiceCompanyId ?? ''}
            onChange={(value) => setCustomerForm((current) => ({ ...current, pickupServiceCompanyId: value }))}
          >
            <option value="">不指定</option>
            {bootstrap.masterData.serviceCompanies.map((company) => (
              <option key={company.id} value={company.id}>
                {company.shortName || company.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            label="默认送货抬头"
            value={customerForm.deliveryServiceCompanyId ?? ''}
            onChange={(value) => setCustomerForm((current) => ({ ...current, deliveryServiceCompanyId: value }))}
          >
            <option value="">不指定</option>
            {bootstrap.masterData.serviceCompanies.map((company) => (
              <option key={company.id} value={company.id}>
                {company.shortName || company.name}
              </option>
            ))}
          </SelectField>
        </div>
      )
    }

    if (resource === 'serviceCompanies') {
      const stamp = serviceForm.stamp ?? createEmptyServiceCompanyForm().stamp!
      const toggleStampSide = (side: DocumentSide, enabled: boolean) => {
        setServiceForm((current) => {
          const currentStamp = current.stamp ?? createEmptyServiceCompanyForm().stamp!
          const documentSides = enabled
            ? [...new Set([...currentStamp.documentSides, side])]
            : currentStamp.documentSides.filter((currentSide) => currentSide !== side)

          return { ...current, stamp: { ...currentStamp, documentSides } }
        })
      }

      return (
        <div className="form-grid settings-inline-grid">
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
          <label className="field">
            <span>用章图片</span>
            <input
              aria-label="主体用章图片文件"
              accept="image/*"
              type="file"
              onChange={(event) => void readServiceStampFile(event.target.files?.[0])}
            />
          </label>
          <label className="checkbox-field">
            <input
              checked={stamp.documentSides.includes('pickup')}
              type="checkbox"
              onChange={(event) => toggleStampSide('pickup', event.target.checked)}
            />
            <span>提货单默认用章</span>
          </label>
          <label className="checkbox-field">
            <input
              checked={stamp.documentSides.includes('delivery')}
              type="checkbox"
              onChange={(event) => toggleStampSide('delivery', event.target.checked)}
            />
            <span>送货单默认用章</span>
          </label>
          {stamp.imageData ? (
            <div className="signing-preset-preview">
              <img alt="主体用章预览" src={stamp.imageData} />
              <span className="muted">{serviceStampFileName || '已配置用章'}</span>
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
          <label className="checkbox-field">
            <input
              checked={productForm.requiresContract}
              type="checkbox"
              onChange={(event) => setProductForm((current) => ({ ...current, requiresContract: event.target.checked }))}
            />
            <span>该产品有合同，制单时必须填写</span>
          </label>
        </div>
      )
    }

    if (resource === 'warehouses') {
      return (
        <div className="form-grid form-grid--warehouse settings-inline-grid">
          <SelectField
            label="绑定客户"
            value={warehouseForm.customerId}
            onChange={(value) => setWarehouseForm((current) => ({ ...current, customerId: value }))}
          >
            <option value="">请选择</option>
            {bootstrap.masterData.customers.map((customer) => (
              <option key={customer.id} value={customer.id}>
                {formatCustomerName(customer)}
              </option>
            ))}
          </SelectField>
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
            label="接收人"
            value={warehouseForm.receiverName}
            onChange={(value) => setWarehouseForm((current) => ({ ...current, receiverName: value }))}
          />
          <TextField
            label="接收电话"
            value={warehouseForm.receiverPhone}
            onChange={(value) => setWarehouseForm((current) => ({ ...current, receiverPhone: value }))}
          />
          <TextField
            label="接收地址"
            value={warehouseForm.receiverAddress}
            onChange={(value) => setWarehouseForm((current) => ({ ...current, receiverAddress: value }))}
          />
        </div>
      )
    }

    return (
      <div className="form-grid settings-inline-grid">
        <SelectField
          label="绑定客户"
          value={contractForm.customerId}
          onChange={(value) => setContractForm((current) => ({ ...current, customerId: value }))}
        >
          <option value="">请选择</option>
          {bootstrap.masterData.customers.map((customer) => (
            <option key={customer.id} value={customer.id}>
              {formatCustomerName(customer)}
            </option>
          ))}
        </SelectField>
        <TextField label="合同编号" value={contractForm.contractNumber} onChange={(value) => setContractForm((current) => ({ ...current, contractNumber: value }))} />
        <SelectField
          label="合同类型"
          value={contractForm.contractType}
          onChange={(value) =>
            setContractForm((current) => ({
              ...current,
              contractType: value as CreateRecordInputMap['contracts']['contractType'],
            }))
          }
        >
          <option value="upstream">上游采购</option>
          <option value="downstream">下游销售</option>
          <option value="general">通用</option>
        </SelectField>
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

  function recordActionLabel(resource: MasterDataSettingsPanel): string {
    if (resource === 'customers') return '客户'
    if (resource === 'serviceCompanies') return '抬头'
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
          <label className="customer-assignment-option" key={user.id}>
            <input
              checked={assignedUserIds.has(user.id)}
              disabled={disabled}
              type="checkbox"
              onChange={(event) => void updateCustomerAssignment(customerId, user.id, event.target.checked)}
            />
            <span>{user.name || user.username}</span>
          </label>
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
          <label className="customer-assignment-option" key={user.id}>
            <input
              checked={assignedUserIds.has(user.id)}
              disabled={disabled}
              type="checkbox"
              onChange={(event) => void updateMasterDataVisibility(resource, recordId, user.id, event.target.checked)}
            />
            <span>{user.name || user.username}</span>
          </label>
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
    const actionsColumn = settingsTableColumns[resource][settingsTableColumns[resource].length - 1]

    if (!canWriteMasterDataPanel(bootstrap.currentUser, resource)) {
      return <td className={tableCellClassName(actionsColumn, 'settings-actions-cell')} data-label="操作" />
    }

    return (
      <td className={tableCellClassName(actionsColumn, 'settings-actions-cell')} data-label="操作">
        <div className="data-table__actions">
          <button
            aria-label={`编辑${actionLabel} ${label}`}
            className="table-action"
            onClick={() => editRecord(resource, record)}
            type="button"
          >
            <Pencil aria-hidden="true" size={14} />
            编辑
          </button>
          <button
            aria-label={`删除${actionLabel} ${label}`}
            className="table-action table-action--danger"
            onClick={() => void deleteRecord(resource, record.id, label)}
            type="button"
          >
            <Trash2 aria-hidden="true" size={14} />
            删除
          </button>
        </div>
      </td>
    )
  }

  function renderInlineEditRow(resource: MasterDataSettingsPanel, id: string, label: string) {
    if (!canWriteMasterDataPanel(bootstrap.currentUser, resource)) {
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
              <Button onClick={resetForms}>
                取消编辑
              </Button>
            </div>
          </section>
        </td>
      </tr>
    )
  }

  async function readSigningFile(file: File | undefined) {
    if (!file) {
      return
    }

    setSigningFileName(file.name)

    try {
      const imageData = await readOptimizedSigningImage(file, signingPresetForm.kind)
      setSigningPresetForm((current) => ({
        ...current,
        imageData,
      }))
    } catch (error) {
      onToast(error instanceof Error ? error.message : '图片读取失败', 'error')
    }
  }

  async function readServiceStampFile(file: File | undefined) {
    if (!file) {
      return
    }

    setServiceStampFileName(file.name)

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
      onToast(error instanceof Error ? error.message : '用章图片读取失败', 'error')
    }
  }

  function editSigningPreset(record: SigningPresetRecord) {
    if (!canManageSigningPreset(record, bootstrap.currentUser)) {
      return
    }

    setEditingRecord({ resource: 'signingPresets', id: record.id })
    setSigningPresetForm(signingPresetToForm(record))
    setSigningFileName('')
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

      return bootstrap.masterData.customers.map((record) => {
        const pickupServiceCompany = bootstrap.masterData.serviceCompanies.find(
          (company) => company.id === record.pickupServiceCompanyId,
        )
        const deliveryServiceCompany = bootstrap.masterData.serviceCompanies.find(
          (company) => company.id === record.deliveryServiceCompanyId,
        )

        return (
          <Fragment key={record.id}>
            <tr>
              <td className={tableCellClassName(columns[0])} data-label="客户全称">{record.name}</td>
              <td className={tableCellClassName(columns[1])} data-label="客户简称">{record.shortName || '/'}</td>
              <td className={tableCellClassName(columns[2])} data-label="默认提货抬头">{pickupServiceCompany?.name ?? '/'}</td>
              <td className={tableCellClassName(columns[3])} data-label="默认送货抬头">{deliveryServiceCompany?.name ?? '/'}</td>
              <td className={tableCellClassName(columns[4])} data-label="负责用户">{renderCustomerAssignmentCell(record.id)}</td>
              {renderRecordActions('customers', record, record.name)}
            </tr>
            {renderInlineEditRow('customers', record.id, record.name)}
          </Fragment>
        )
      })
    }

    if (activePanel === 'serviceCompanies') {
      const columns = settingsTableColumns.serviceCompanies

      return bootstrap.masterData.serviceCompanies.map((record) => (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="公司名称">{record.name}</td>
            <td className={tableCellClassName(columns[1])} data-label="简称">{record.shortName || '/'}</td>
            <td className={tableCellClassName(columns[2])} data-label="可见用户">{renderMasterDataVisibilityCell('serviceCompanies', record.id)}</td>
            {renderRecordActions('serviceCompanies', record, record.name)}
          </tr>
          {renderInlineEditRow('serviceCompanies', record.id, record.name)}
        </Fragment>
      ))
    }

    if (activePanel === 'upstreamCompanies') {
      const columns = settingsTableColumns.upstreamCompanies

      return bootstrap.masterData.upstreamCompanies.map((record) => (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="上游公司全称">{record.name}</td>
            <td className={tableCellClassName(columns[1])} data-label="上游公司简称">{record.shortName || '/'}</td>
            {renderRecordActions('upstreamCompanies', record, record.name)}
          </tr>
          {renderInlineEditRow('upstreamCompanies', record.id, record.name)}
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
              <td className={tableCellClassName(columns[0])} data-label="正式名称">{record.officialName || '/'}</td>
              <td className={tableCellClassName(columns[1])} data-label="内部别称">{record.aliasName || '/'}</td>
              <td className={tableCellClassName(columns[2])} data-label="规格">{record.specification || '/'}</td>
              <td className={tableCellClassName(columns[3])} data-label="单位">{record.unit || '/'}</td>
              <td className={tableCellClassName(columns[4])} data-label="是否有合同">{record.requiresContract ? '有合同' : '无合同'}</td>
              <td className={tableCellClassName(columns[5])} data-label="可见用户">{renderMasterDataVisibilityCell('products', record.id)}</td>
              {renderRecordActions('products', record, label)}
            </tr>
            {renderInlineEditRow('products', record.id, label)}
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
              <td className={tableCellClassName(columns[2])} data-label="接收人">{record.receiverName || '/'}</td>
              <td className={tableCellClassName(columns[3])} data-label="接收电话">{record.receiverPhone || '/'}</td>
              <td className={tableCellClassName(columns[4])} data-label="接收地址">{record.receiverAddress || '/'}</td>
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
    <Page title={settingsPanelLabels[activePanel]}>
      <div className={activePanel === 'signingPresets' ? 'settings-layout settings-layout--signing' : 'settings-layout settings-layout--single'}>
        {activePanel !== 'signingPresets' && !isEditingCurrentPanel && canWriteActivePanel ? (
          <section className="panel settings-create-panel">
            <div className="panel-heading">
              <h2>新增</h2>
            </div>
            {renderMasterDataFields(activePanel)}
            <div className="form-actions">
              <Button variant="primary" onClick={() => void saveRecord(activePanel)}>
                保存资料
              </Button>
            </div>
          </section>
        ) : null}
        <section className="panel settings-table-panel">
          {activePanel === 'warehouses' ? (
            <div className="form-grid form-grid--dense form-grid--filter">
              <SelectField label="筛选客户" value={warehouseCustomerFilter} onChange={setWarehouseCustomerFilter}>
                <option value="">全部客户</option>
                {bootstrap.masterData.customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {formatCustomerName(customer)}
                  </option>
                ))}
              </SelectField>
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
                <tbody>{renderRecords()}</tbody>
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
                label="素材类型"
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
              >
                <option value="signature">签名</option>
                <option disabled={!isAdminUser(bootstrap.currentUser)} value="stamp">图章</option>
              </SelectField>
              <TextField
                label="素材名称"
                value={signingPresetForm.name}
                onChange={(value) => setSigningPresetForm((current) => ({ ...current, name: value }))}
              />
              {signingPresetForm.kind === 'signature' ? (
                <SelectField
                  disabled
                  label="关联用户"
                  value={signingPresetForm.userId || bootstrap.currentUser.id}
                  onChange={(value) => setSigningPresetForm((current) => ({ ...current, userId: value }))}
                >
                  {signingOwnerOptions.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.name || user.username}
                    </option>
                  ))}
                </SelectField>
              ) : (
                <SelectField
                  label="关联抬头"
                  value={signingPresetForm.serviceCompanyId ?? ''}
                  onChange={(value) => setSigningPresetForm((current) => ({ ...current, serviceCompanyId: value }))}
                >
                  <option value="">不联动</option>
                  {bootstrap.masterData.serviceCompanies.map((company) => (
                    <option key={company.id} value={company.id}>
                      {company.shortName || company.name}
                    </option>
                  ))}
                </SelectField>
              )}
              <label className="field">
                <span>图片文件</span>
                <input
                  aria-label="签章图片文件"
                  accept="image/*"
                  type="file"
                  onChange={(event) => void readSigningFile(event.target.files?.[0])}
                />
              </label>
              <label className="checkbox-field">
                <input
                  checked={Boolean(signingPresetForm.isDefault)}
                  type="checkbox"
                  onChange={(event) =>
                    setSigningPresetForm((current) => ({ ...current, isDefault: event.target.checked }))
                  }
                />
                <span>设为默认</span>
              </label>
              {signingPresetForm.kind === 'stamp' ? (['pickup', 'delivery'] as DocumentSide[]).map((side) => (
                <label className="checkbox-field" key={side}>
                  <input
                    checked={(signingPresetForm.documentSides ?? ['pickup', 'delivery']).includes(side)}
                    type="checkbox"
                    onChange={(event) => setSigningPresetForm((current) => ({
                      ...current,
                      documentSides: event.target.checked
                        ? [...new Set([...(current.documentSides ?? []), side])]
                        : (current.documentSides ?? ['pickup', 'delivery']).filter((currentSide) => currentSide !== side),
                    }))}
                  />
                  <span>{sideLabel(side)}启用用章</span>
                </label>
              )) : null}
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
              {signingFileName ? <p className="muted">已选择：{signingFileName}</p> : null}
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
              <Button onClick={resetForms}>
                取消编辑
              </Button>
            ) : null}
          </div>
        </section>
        ) : null}
      </div>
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
              <div>
                <h2>数据导出</h2>
                <p className="muted">导出当前账号可见的已保存基础资料和签章素材，不包含历史单据导出记录。</p>
              </div>
              <Button
                variant="primary"
                className="settings-export-button"
                icon={<Download aria-hidden="true" size={16} />}
                onClick={handleExport}
              >
                导出全部数据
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
  const [isSaving, setIsSaving] = useState(false)

  useEffect(() => {
    setSignatureImage(account.signatureImage ?? '')
  }, [account.id, account.signatureImage])

  function readAccountSignatureFile(file: File | undefined) {
    if (!file) {
      return
    }

    const reader = new FileReader()
    reader.onload = () => {
      setSignatureImage(typeof reader.result === 'string' ? reader.result : '')
    }
    reader.readAsDataURL(file)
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
      onToast(error instanceof Error ? error.message : '签名保存失败。', 'error')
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
          <label className="field">
            <span>签名图片</span>
            <input
              aria-label="账号签名图片文件"
              accept="image/*"
              type="file"
              onChange={(event) => readAccountSignatureFile(event.target.files?.[0])}
            />
          </label>
          {signatureImage ? (
            <div className="account-signature-preview">
              <img alt="当前账号签名" src={signatureImage} />
              <Button onClick={() => setSignatureImage('')}>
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
  const [toast, setToast] = useState<ToastState | null>(null)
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
    setToast({ text, tone })
    window.setTimeout(() => setToast(null), tone === 'error' ? 5200 : 3200)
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
        setAccessDeniedMessage(status === 401 ? '' : requestErrorMessage(error, 'FormDesk access denied'))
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
      pushToast(error instanceof Error ? error.message : '退出模拟失败。', 'error')
    } finally {
      setPermissionDebugExiting(false)
    }
  }

  if (loading) {
    return <main className="loading-screen"><LoadingState message="正在准备制单台。" /></main>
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
      brand={{ title: APP_NAME, subtitle: 'Document Desk' }}
      brandHiddenWhenCollapsed
      collapseLabel="折叠菜单"
      expandLabel="展开菜单"
      mainClassName="main-area"
      appSwitchOptions={APP_SWITCH_OPTIONS}
      nav={<FormDeskSidebarNav activeView={activeView} user={bootstrap.currentUser} onNavigate={handleNavigate} />}
      footer={
        <>
          <div>
            <strong>{(bootstrap.authenticatedUser ?? bootstrap.currentUser).name}</strong>
            <span>
              {(bootstrap.authenticatedUser ?? bootstrap.currentUser).modulePermissions?.locked
                ? '管理员'
                : (bootstrap.authenticatedUser ?? bootstrap.currentUser).roleLabel?.trim() ||
                  (bootstrap.authenticatedUser ?? bootstrap.currentUser).username}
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
          {toast ? (
            <div className={`toast toast--${toast.tone}`} role={toast.tone === 'error' ? 'alert' : 'status'}>
              {toast.text}
            </div>
          ) : null}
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
