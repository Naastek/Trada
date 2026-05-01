import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowLeftRight,
  BookUser,
  Building2,
  ChevronDown,
  Copy,
  Database,
  Download,
  FileText,
  KeyRound,
  LogOut,
  Menu,
  Minus,
  Monitor,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  ScrollText,
  Settings,
  Signature,
  Trash2,
  UserRound,
  Warehouse,
  X,
} from 'lucide-react'

import { recognizeDraftFromRawInput } from '../shared/autoFill'
import {
  applyCustomerServiceCompanyDefaults,
  calculateArrivalDate,
  createBlankDraftValues,
  createEmptyLineItem,
  DEFAULT_ARRIVAL_OFFSET_DAYS,
  getDraftAttentionMissingFields,
  getDraftExportMissingFields,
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
import { optimizeSigningImageDataUrl, readOptimizedSigningImage } from './signingImage'
import type {
  BootstrapPayload,
  ContractRecord,
  CreateRecordInputMap,
  MasterDataSet,
  CreateUserInput,
  CustomerRecord,
  DraftFormValues,
  DraftLineItem,
  ResolvedDocumentDraft,
  ResolvedDocumentLineItem,
  SignatureLayer,
  SignatureLayerState,
  SigningLayerGeometry,
  SetUserPasswordInput,
  SigningPresetDefaultLayers,
  SigningPresetInput,
  SigningPresetKind,
  SigningPresetRecord,
  UpstreamCompanyRecord,
  UpdateUserInput,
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
type NavItem = { id: ViewKey; label: string; icon: typeof FileText }
type ThemeMode = 'sage' | 'blue' | 'clay'
type LocationHashMode = 'push' | 'replace'
type DataTableColumnKind =
  | 'customer'
  | 'name'
  | 'short-name'
  | 'company'
  | 'alias'
  | 'spec'
  | 'unit'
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
const themeModes: readonly ThemeMode[] = ['sage', 'blue', 'clay']
const DEFAULT_THEME_MODE: ThemeMode = 'sage'

interface ToastState {
  text: string
  tone: ToastTone
}

const RAW_INPUT_TEMPLATE = `产品：
提货日期：
起止地：
车号：
车型：
装运数量：
司机姓名：
电话：
身份证：
运价：
铅封号：？个`

const BLANK_PREVIEW_VALUE = '\u200b'
const APP_NAME = 'FormDesk'
const THEME_STORAGE_KEY = 'formdesk-theme'
const LEGACY_THEME_STORAGE_KEY = 'trada-theme'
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

const apiBasePath = (import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || '/api')
const BRIDGE_BOOTSTRAP_STORAGE_KEY = 'formdesk:bridge-bootstrap'
const BOOTSTRAP_CACHE_STORAGE_KEY = 'formdesk:bootstrap-cache'

interface BootstrapCacheRecord {
  etag: string
  currentUserId: string
  payload: BootstrapPayload
}

function apiUrl(url: string): string {
  return url.startsWith('/api') ? `${apiBasePath}${url.slice('/api'.length)}` : url
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(url), {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw new Error(body?.message ?? '请求失败')
  }

  if (response.status === 204) {
    return undefined as T
  }

  return (await response.json()) as T
}

function isBootstrapPayload(value: unknown): value is BootstrapPayload {
  if (!value || typeof value !== 'object') {
    return false
  }

  const payload = value as Partial<BootstrapPayload>
  return Boolean(
    payload.currentUser &&
      payload.masterData &&
      Array.isArray(payload.signingPresets),
  )
}

function isBootstrapCacheRecord(value: unknown): value is BootstrapCacheRecord {
  if (!value || typeof value !== 'object') {
    return false
  }

  const record = value as Partial<BootstrapCacheRecord>
  return Boolean(
    typeof record.etag === 'string' &&
      typeof record.currentUserId === 'string' &&
      isBootstrapPayload(record.payload) &&
      record.payload.currentUser.id === record.currentUserId,
  )
}

function readCachedBootstrap(): BootstrapCacheRecord | null {
  try {
    const raw = window.sessionStorage.getItem(BOOTSTRAP_CACHE_STORAGE_KEY)

    if (!raw) {
      return null
    }

    const parsed = JSON.parse(raw) as unknown
    return isBootstrapCacheRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function storeCachedBootstrap(etag: string | null, payload: BootstrapPayload) {
  if (!etag) {
    return
  }

  try {
    window.sessionStorage.setItem(
      BOOTSTRAP_CACHE_STORAGE_KEY,
      JSON.stringify({ etag, currentUserId: payload.currentUser.id, payload }),
    )
  } catch {
    // Storage can be unavailable in private browsing modes; boot still works without caching.
  }
}

function clearCachedBootstrap() {
  try {
    window.sessionStorage.removeItem(BOOTSTRAP_CACHE_STORAGE_KEY)
  } catch {
    // Storage can be unavailable in private browsing modes.
  }
}

async function fetchBootstrapWithCache(): Promise<BootstrapPayload> {
  const cached = readCachedBootstrap()
  const response = await fetch(apiUrl('/api/bootstrap'), {
    credentials: 'include',
    headers: cached ? { 'If-None-Match': cached.etag } : {},
  })

  if (response.status === 304 && cached) {
    return cached.payload
  }

  if (!response.ok) {
    if (response.status === 401) {
      clearCachedBootstrap()
    }
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw new Error(body?.message ?? '请求失败')
  }

  const payload = (await response.json()) as BootstrapPayload

  if (!isBootstrapPayload(payload)) {
    throw new Error('启动数据格式错误')
  }

  storeCachedBootstrap(response.headers.get('ETag'), payload)
  return payload
}

function consumeBridgeBootstrapHandoff(): BootstrapPayload | null {
  try {
    const raw = window.sessionStorage.getItem(BRIDGE_BOOTSTRAP_STORAGE_KEY)

    if (!raw) {
      return null
    }

    window.sessionStorage.removeItem(BRIDGE_BOOTSTRAP_STORAGE_KEY)
    const parsed = JSON.parse(raw) as unknown
    return isBootstrapPayload(parsed) ? parsed : null
  } catch {
    return null
  }
}

function storeBridgeBootstrapHandoff(payload: unknown) {
  if (!isBootstrapPayload(payload)) {
    return
  }

  try {
    window.sessionStorage.setItem(BRIDGE_BOOTSTRAP_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // Storage can be unavailable in private browsing modes; navigation still works.
  }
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

  return contract.addedDate ? `${label} - ${contract.addedDate}` : label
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

function isGuestUser(user: UserRecord): boolean {
  return user.role === 'guest'
}

function userRoleLabel(user: UserRecord): string {
  if (user.role === 'admin') return '管理员'
  if (user.role === 'guest') return '游客'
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
  return isAdminUser(user) || preset.kind !== 'signature' || preset.userId === user.id
}

function canManageSigningPreset(preset: SigningPresetRecord, user: UserRecord): boolean {
  if (isGuestUser(user)) {
    return false
  }

  return isAdminUser(user) || (preset.kind === 'signature' && preset.userId === user.id)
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
    defaultLayers: getSigningPresetDefaultLayers({ kind }),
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
    shipmentQuantity: BLANK_PREVIEW_VALUE,
    pickupNotes: BLANK_PREVIEW_VALUE,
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
    pickup: [createLayer('pickup')],
    delivery: [createLayer('delivery')],
  }
}

function createBlankSigningPreviewDraft(signatureLayers: SignatureLayerState): ResolvedDocumentDraft {
  const lineItems = Array.from({ length: 4 }, createBlankPreviewLineItem)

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
      shipmentQuantity: BLANK_PREVIEW_VALUE,
      driverName: BLANK_PREVIEW_VALUE,
      driverPhone: BLANK_PREVIEW_VALUE,
      driverIdCard: BLANK_PREVIEW_VALUE,
      pickupDate: BLANK_PREVIEW_VALUE,
      pickupWarehouseName: BLANK_PREVIEW_VALUE,
      pickupNotes: BLANK_PREVIEW_VALUE,
      contractNumber: BLANK_PREVIEW_VALUE,
      fillDate: BLANK_PREVIEW_VALUE,
      operatorName: BLANK_PREVIEW_VALUE,
      operatorPhone: BLANK_PREVIEW_VALUE,
      lineItems,
      signatureLayers,
    },
    deliveryDocument: {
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
    },
  }
}

function createDraftWithBootstrap(bootstrap: BootstrapPayload): DraftFormValues {
  if (isGuestUser(bootstrap.currentUser)) {
    return createGuestDemoDraft(bootstrap)
  }

  return createBlankDraftValues(bootstrap)
}

function createGuestDemoDraft(bootstrap: BootstrapPayload): DraftFormValues {
  const values = createBlankDraftValues(bootstrap)
  const product = bootstrap.masterData.products[0]
  const warehouse = bootstrap.masterData.warehouses[0]
  const customer = bootstrap.masterData.customers[0]
  const serviceCompany = bootstrap.masterData.serviceCompanies[0]
  const upstreamContract = filterContracts(bootstrap.masterData.contracts, 'upstream')[0]
  const downstreamContract = filterContracts(bootstrap.masterData.contracts, 'downstream')[0]
  const pickupWarehouseName = '示例发货仓'
  const productId = product?.id ?? ''
  const lineItem: DraftLineItem = {
    ...createEmptyLineItem(),
    productId,
    vehicleNumber: '沪A12345',
    vehicleType: '冷藏车',
    driverName: '示例司机',
    driverPhone: '13800000001',
    driverIdCard: '310101199001011234',
    pickupTonnage: '30吨',
    shipmentQuantity: '1875',
  }

  return syncDraftFromLineItems(
    {
      ...values,
      serviceCompanyId: serviceCompany?.id ?? values.serviceCompanyId,
      pickupServiceCompanyId: serviceCompany?.id ?? values.pickupServiceCompanyId,
      deliveryServiceCompanyId: serviceCompany?.id ?? values.deliveryServiceCompanyId,
      customerId: customer?.id ?? values.customerId,
      productId,
      upstreamCompanyName: bootstrap.masterData.upstreamCompanies[0]?.name ?? '',
      pickupWarehouseName,
      originName: pickupWarehouseName,
      destinationName: warehouse?.destinationName ?? '',
      receiverWarehouseName: warehouse?.warehouseName ?? warehouse?.destinationName ?? '',
      receiverName: warehouse?.receiverName ?? '',
      receiverPhone: warehouse?.receiverPhone ?? '',
      receiverAddress: warehouse?.receiverAddress ?? '',
      vehicleNumber: lineItem.vehicleNumber,
      vehicleType: lineItem.vehicleType,
      driverName: lineItem.driverName,
      driverPhone: lineItem.driverPhone,
      driverIdCard: lineItem.driverIdCard,
      pickupTonnage: lineItem.pickupTonnage,
      shipmentQuantity: lineItem.shipmentQuantity,
      sealNumber: '1个',
      upstreamContractNumber: upstreamContract?.contractNumber ?? '',
      downstreamContractNumber: downstreamContract?.contractNumber ?? '',
      customerReceivingTime: '示例时段',
      lineItems: [lineItem],
    },
    bootstrap,
  )
}

function serializeDraftState(draft: DraftFormValues | null): string {
  return draft ? JSON.stringify(draft) : ''
}

type InitialAppState = {
  bootstrap: BootstrapPayload | null
  cleanDraftSnapshot: string
  draft: DraftFormValues | null
  loading: boolean
  themeMode: ThemeMode
}

function createInitialAppState(): InitialAppState {
  const bootstrap = consumeBridgeBootstrapHandoff()
  const draft = bootstrap ? createDraftWithBootstrap(bootstrap) : null

  return {
    bootstrap,
    cleanDraftSnapshot: serializeDraftState(draft),
    draft,
    loading: !bootstrap,
    themeMode: bootstrap ? getStoredThemeModeForUser(bootstrap.currentUser) : getInitialThemeMode(),
  }
}

function hasManualSignatureLayers(layers: SignatureLayerState): boolean {
  return layers.pickup.length > 0 || layers.delivery.length > 0
}

function isThemeMode(value: string | null): value is ThemeMode {
  return themeModes.includes(value as ThemeMode)
}

function getThemeStorageKey(user: UserRecord): string {
  return `${THEME_STORAGE_KEY}:${user.id}`
}

function getLegacyThemeStorageKey(user: UserRecord): string {
  return `${LEGACY_THEME_STORAGE_KEY}:${user.id}`
}

function readStoredThemeMode(primaryKey: string, legacyKey?: string): ThemeMode {
  if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') {
    return DEFAULT_THEME_MODE
  }

  const stored = window.localStorage.getItem(primaryKey)

  if (isThemeMode(stored)) {
    return stored
  }

  const legacyStored = legacyKey ? window.localStorage.getItem(legacyKey) : null

  if (isThemeMode(legacyStored)) {
    if (typeof window.localStorage.setItem === 'function') {
      window.localStorage.setItem(primaryKey, legacyStored)
    }
    return legacyStored
  }

  return DEFAULT_THEME_MODE
}

function getInitialThemeMode(): ThemeMode {
  return readStoredThemeMode(THEME_STORAGE_KEY, LEGACY_THEME_STORAGE_KEY)
}

function getStoredThemeModeForUser(user: UserRecord): ThemeMode {
  return readStoredThemeMode(getThemeStorageKey(user), getLegacyThemeStorageKey(user))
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

function createEmptyAccountForm(): CreateUserInput {
  return { username: '', role: 'user', name: '', phone: '', signatureImage: '', customerIds: [] }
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
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  serviceCompanies: [
    { label: '公司名称', kind: 'name' },
    { label: '简称', kind: 'short-name' },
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

const accountTableColumns: DataTableColumn[] = [
  { label: '用户名', kind: 'username', nowrap: true },
  { label: '角色', kind: 'role', nowrap: true },
  { label: '姓名', kind: 'name' },
  { label: '电话', kind: 'phone', nowrap: true },
  { label: '签名', kind: 'signature' },
  { label: '客户权限', kind: 'permissions' },
  { label: '操作', kind: 'actions' },
]

const settingsNavItems: Array<{ id: SettingsPanel; label: string; icon: typeof FileText }> = [
  { id: 'customers', label: settingsPanelLabels.customers, icon: BookUser },
  { id: 'serviceCompanies', label: settingsPanelLabels.serviceCompanies, icon: Building2 },
  { id: 'upstreamCompanies', label: settingsPanelLabels.upstreamCompanies, icon: Database },
  { id: 'products', label: settingsPanelLabels.products, icon: Package },
  { id: 'contracts', label: settingsPanelLabels.contracts, icon: ScrollText },
  { id: 'warehouses', label: settingsPanelLabels.warehouses, icon: Warehouse },
  { id: 'signingPresets', label: settingsPanelLabels.signingPresets, icon: Signature },
]

function isSettingsPanel(view: ViewKey): view is SettingsPanel {
  return view !== 'draft' && view !== 'settings' && view !== 'accounts'
}

function createNavigationItems(currentUser: UserRecord): NavItem[] {
  const items: NavItem[] = [
    { id: 'draft', label: '制单台', icon: FileText },
    ...settingsNavItems,
    { id: 'settings', label: '设置', icon: Settings },
  ]

  if (isAdminUser(currentUser)) {
    items.push({ id: 'accounts', label: '账号', icon: UserRound })
  }

  return items
}

function viewLabel(view: ViewKey): string {
  if (view === 'draft') return '制单台'
  if (view === 'settings') return '设置'
  if (view === 'accounts') return '账号'
  return settingsPanelLabels[view]
}

async function syncPeerLogin(loginUrl: string, username: string, password: string): Promise<void> {
  try {
    await requestJson(loginUrl, {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : '请求失败'
    throw new Error(`Stoka 登录同步失败：${message}`)
  }
}

type PeerAppSwitchOptions = {
  handoffStorageKey?: string
  loginUrl: string
  targetUrl: string
  tokenUrl: string
}

async function switchToPeerApp(
  event: React.MouseEvent<HTMLAnchorElement>,
  options: PeerAppSwitchOptions,
): Promise<void> {
  event.preventDefault()

  try {
    const { token } = await requestJson<{ token: string }>(options.tokenUrl)
    const handoffPayload = await requestJson<unknown>(options.loginUrl, {
      method: 'POST',
      body: JSON.stringify({ token }),
    })
    if (options.handoffStorageKey === BRIDGE_BOOTSTRAP_STORAGE_KEY) {
      storeBridgeBootstrapHandoff(handoffPayload)
    }
    window.location.assign(options.targetUrl)
  } catch {
    window.alert('切换会话同步失败，请刷新后重试。')
  }
}

function LoginScreen({ onLogin }: { onLogin: (bootstrap: BootstrapPayload) => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setPending(true)
    setError(null)

    try {
      await requestJson('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      })
      try {
        await syncPeerLogin('/stoka/api/auth/login', username, password)
      } catch (syncError) {
        await requestJson('/api/auth/logout', { method: 'POST' }).catch(() => undefined)
        throw syncError
      }
      onLogin(await fetchBootstrapWithCache())
    } catch (loginError) {
      clearCachedBootstrap()
      setError(loginError instanceof Error ? loginError.message : '登录失败')
    } finally {
      setPending(false)
    }
  }

  return (
    <main className="login-shell">
      <form autoComplete="off" className="login-panel" onSubmit={(event) => void handleSubmit(event)}>
        <div>
          <p className="eyebrow">{APP_NAME} 1.0</p>
          <h1>制单台登录</h1>
        </div>
        <div className="login-system-switcher" aria-label="选择登录系统">
          <a className="login-system-option login-system-option--active" href="/?app=formdesk">
            FormDesk
          </a>
          <a className="login-system-option" href="/?app=stoka">
            Stoka
          </a>
        </div>
        <label className="field">
          <span>用户名</span>
          <input
            autoComplete="off"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        <label className="field">
          <span>密码</span>
          <input
            autoComplete="new-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {error ? <p className="inline-error">{error}</p> : null}
        <button className="primary-button" disabled={pending} type="submit">
          {pending ? '登录中' : '登录'}
        </button>
      </form>
    </main>
  )
}

function Sidebar({
  activeView,
  collapsed,
  currentUser,
  onLogout,
  onNavigate,
  onToggle,
}: {
  activeView: ViewKey
  collapsed: boolean
  currentUser: UserRecord
  onLogout: () => void
  onNavigate: (view: ViewKey) => void
  onToggle: () => void
}) {
  const navItems = createNavigationItems(currentUser)
  const mainNavItems = navItems.filter((item) => item.id !== 'accounts')
  const accountItem = navItems.find((item) => item.id === 'accounts')
  const renderItem = (item: NavItem) => {
    const Icon = item.icon

    return (
      <button
        key={item.id}
        aria-current={activeView === item.id ? 'page' : undefined}
        className={activeView === item.id ? 'nav-item nav-item--active' : 'nav-item'}
        onClick={() => onNavigate(item.id)}
        type="button"
      >
        <Icon aria-hidden="true" size={16} />
        <span className="nav-item__label">{item.label}</span>
      </button>
    )
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div aria-hidden={collapsed ? 'true' : undefined} className="brand-block">
          <strong>{APP_NAME}</strong>
          <span>Document Desk</span>
        </div>
        <button
          aria-label={collapsed ? '展开菜单' : '折叠菜单'}
          className="icon-button sidebar-toggle"
          onClick={onToggle}
          type="button"
        >
          {collapsed ? (
            <PanelLeftOpen aria-hidden="true" size={16} />
          ) : (
            <PanelLeftClose aria-hidden="true" size={16} />
          )}
        </button>
      </div>
      <nav aria-label="主导航" className="nav-list sidebar-main-nav">
        {renderItem(mainNavItems[0])}
        <div aria-hidden="true" className="nav-separator" />
        {mainNavItems.slice(1).map(renderItem)}
      </nav>
      {accountItem ? (
        <nav aria-label="账号导航" className="nav-list sidebar-account-nav">
          {renderItem(accountItem)}
        </nav>
      ) : null}
      <details aria-hidden={collapsed ? 'true' : undefined} className="sidebar-app-switch">
        <summary className="sidebar-app-switch__summary">
          <span aria-hidden="true" className="sidebar-app-switch__icon">
            <ArrowLeftRight size={15} />
          </span>
          <span className="sidebar-app-switch__label">切换软件</span>
          <ChevronDown aria-hidden="true" className="sidebar-app-switch__chevron" size={15} />
        </summary>
        <div className="sidebar-app-switch__menu">
          <a
            className="sidebar-app-switch__option"
            href="/formdesk/"
            aria-current="page"
            onClick={(event) => event.preventDefault()}
          >
            <span className="sidebar-app-switch__option-name">FormDesk</span>
            <span className="sidebar-app-switch__action">当前</span>
          </a>
          <a
            className="sidebar-app-switch__option"
            href="/stoka/"
            onClick={(event) =>
              void switchToPeerApp(event, {
                loginUrl: '/stoka/api/auth/bridge-login',
                targetUrl: '/stoka/',
                tokenUrl: '/api/auth/switch-token?target=stoka',
              })
            }
          >
            <span className="sidebar-app-switch__option-name">Stoka</span>
            <span className="sidebar-app-switch__action">进入</span>
          </a>
          <a className="sidebar-app-switch__option" href="/passauth/">
            <span className="sidebar-app-switch__option-name">PassAuth</span>
            <span className="sidebar-app-switch__action">管理</span>
          </a>
        </div>
      </details>
      <div className="sidebar-footer">
        <div>
          <strong>{currentUser.name}</strong>
          <span>{currentUser.username}</span>
        </div>
        <button aria-label="退出登录" className="icon-button" onClick={onLogout} type="button">
          <LogOut aria-hidden="true" size={16} />
        </button>
      </div>
    </aside>
  )
}

function MobileHeader({
  activeView,
  currentUser,
  menuOpen,
  onLogout,
  onNavigate,
  onToggleMenu,
}: {
  activeView: ViewKey
  currentUser: UserRecord
  menuOpen: boolean
  onLogout: () => void
  onNavigate: (view: ViewKey) => void
  onToggleMenu: () => void
}) {
  const navItems = createNavigationItems(currentUser)

  return (
    <header className="mobile-header">
      <a
        aria-label="切换到 Stoka"
        className="mobile-header__brand mobile-header__brand--link"
        href="/stoka/"
        onClick={(event) =>
          void switchToPeerApp(event, {
            loginUrl: '/stoka/api/auth/bridge-login',
            targetUrl: '/stoka/',
            tokenUrl: '/api/auth/switch-token?target=stoka',
          })
        }
      >
        <strong>{APP_NAME}</strong>
        <span>{viewLabel(activeView)}</span>
      </a>
      <button
        aria-expanded={menuOpen}
        aria-label={menuOpen ? '关闭手机菜单' : '打开手机菜单'}
        className="icon-button mobile-menu-toggle"
        onClick={onToggleMenu}
        type="button"
      >
        {menuOpen ? <X aria-hidden="true" size={18} /> : <Menu aria-hidden="true" size={18} />}
      </button>
      {menuOpen ? (
        <nav aria-label="手机导航" className="mobile-menu" role="menu">
          {navItems.map((item) => {
            const Icon = item.icon

            return (
              <button
                key={item.id}
                aria-current={activeView === item.id ? 'page' : undefined}
                className={activeView === item.id ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                onClick={() => onNavigate(item.id)}
                role="menuitem"
                type="button"
              >
                <Icon aria-hidden="true" size={16} />
                <span>{item.label}</span>
              </button>
            )
          })}
          <button className="mobile-menu__item mobile-menu__item--logout" onClick={onLogout} role="menuitem" type="button">
            <LogOut aria-hidden="true" size={16} />
            <span>退出登录</span>
          </button>
        </nav>
      ) : null}
    </header>
  )
}

function TextField({
  label,
  value,
  onChange,
  type = 'text',
  highlight = false,
  readOnly = false,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: string
  highlight?: boolean | FieldHighlight
  readOnly?: boolean
}) {
  const isRequiredHighlight = highlight === true || highlight === 'required'
  const className = [
    'field',
    isRequiredHighlight ? 'field--missing' : '',
    highlight === 'optional' ? 'field--optional' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <label className={className}>
      <span>{label}</span>
      <input
        aria-invalid={isRequiredHighlight || undefined}
        readOnly={readOnly}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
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

function SelectField({
  label,
  value,
  children,
  onChange,
  highlight = false,
  disabled = false,
}: {
  label: string
  value: string
  children: React.ReactNode
  onChange: (value: string) => void
  highlight?: boolean | FieldHighlight
  disabled?: boolean
}) {
  const isRequiredHighlight = highlight === true || highlight === 'required'
  const className = [
    'field',
    isRequiredHighlight ? 'field--missing' : '',
    highlight === 'optional' ? 'field--optional' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <label className={className}>
      <span>{label}</span>
      <select
        aria-invalid={isRequiredHighlight || undefined}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
    </label>
  )
}

function DraftWorkbench({
  bootstrap,
  draft,
  resolved,
  signatureLayers,
  onDraftChange,
  onBootstrapChange,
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
  onRawInputDirtyChange: (dirty: boolean) => void
  onSignatureLayersChange: (layers: SignatureLayerState) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const [rawInput, setRawInput] = useState('')
  const [activePreviewField, setActivePreviewField] = useState<string | null>(null)
  const [signingTargetSide, setSigningTargetSide] = useState<DocumentSide>('pickup')
  const [selectedSignaturePresetId, setSelectedSignaturePresetId] = useState('')
  const [selectedStampPresetId, setSelectedStampPresetId] = useState('')
  const [selectedSignatureLayer, setSelectedSignatureLayer] = useState<{ side: DocumentSide; id: string } | null>(null)
  const [arrivalOffsetInput, setArrivalOffsetInput] = useState(String(DEFAULT_ARRIVAL_OFFSET_DAYS))
  const isReadOnly = isGuestUser(bootstrap.currentUser)
  const arrivalOffsetDays = readArrivalOffsetDays(draft.pickupDate, draft.arrivalDate)
  const missingFields = getDraftExportMissingFields(draft)
  const attentionMissingFields = getDraftAttentionMissingFields(draft)
  const canExport = !isReadOnly && missingFields.length === 0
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
  const hasLineMissing = ['产品', '车牌号', '司机'].some((label) => hasMissingField(label))
  const lineControlClass = (label: string, index: number) =>
    index === 0 && hasMissingField(label) ? 'line-item__control--missing' : undefined
  const upstreamContracts = filterContracts(bootstrap.masterData.contracts, 'upstream')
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
  const stampPresets = useMemo(
    () => bootstrap.signingPresets.filter((preset) => preset.kind === 'stamp'),
    [bootstrap.signingPresets],
  )
  const selectedLayer = selectedSignatureLayer
    ? signatureLayers[selectedSignatureLayer.side].find((layer) => layer.id === selectedSignatureLayer.id) ?? null
    : null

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
    onRawInputDirtyChange(rawInput.trim().length > 0)
  }, [onRawInputDirtyChange, rawInput])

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

  function updateLineItem(index: number, field: keyof DraftLineItem, value: string) {
    if (isReadOnly) {
      return
    }

    const nextLineItems = [...draft.lineItems]
    nextLineItems[index] = {
      ...(nextLineItems[index] ?? createEmptyLineItem()),
      [field]: value,
    }
    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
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
        shipmentQuantity: 'shipmentQuantity',
        pickupNotes: 'pickupNotes',
      }
      const lineField = lineFields[field]

      if (lineField) {
        updateLineItem(index, lineField, value)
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

  function handleRecognize() {
    if (isReadOnly) {
      return
    }

    if (!rawInput.trim()) {
      onToast('请先粘贴原始信息。', 'error')
      return
    }

    const result = recognizeDraftFromRawInput(bootstrap, draft, rawInput)
    onDraftChange(result.draftValues)
    const totalCount = result.stats.recognizedCount
    const unmatchedCount = Math.max(totalCount - result.stats.matchedCount, 0)
    onToast(
      `识别填入 ${result.stats.matchedCount}/${totalCount} 项，还有 ${unmatchedCount} 项未填入。`,
      'success',
    )
  }

  async function handleCopyRawInputTemplate() {
    if (isReadOnly) {
      return
    }

    try {
      await copyTextToClipboard(RAW_INPUT_TEMPLATE)
      onToast('模板已复制。', 'success')
    } catch {
      onToast('复制失败，请手动复制模板。', 'error')
    }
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
      onToast(`请先在资料设置里添加${signingKindLabel(kind)}素材。`, 'error')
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
  }

  async function downloadPdf(side: 'pickup' | 'delivery') {
    const response = await fetch(apiUrl(`/api/document-export/pdf/${side}`), {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draft, signatureLayers }),
    })

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { message?: string } | null
      throw new Error(body?.message ?? 'PDF 导出失败')
    }

    const blob = await response.blob()
    const disposition = response.headers.get('Content-Disposition')
    const matched = disposition?.match(/filename\*=UTF-8''([^;]+)/i)
    const filename = matched
      ? decodeURIComponent(matched[1])
      : `${side === 'pickup' ? '提货单' : '送货单'}.pdf`
    const url = window.URL.createObjectURL(blob)
    const anchor = document.createElement('a')

    anchor.href = url
    anchor.download = filename
    anchor.click()
    window.URL.revokeObjectURL(url)
  }

  async function handleExport() {
    if (!canExport) {
      onToast(`请先补全：${missingFields.join('、')}`, 'error')
      return
    }

    try {
      await downloadPdf('pickup')
      await downloadPdf('delivery')
      onToast('双 PDF 已导出。', 'success')
    } catch (error) {
      onToast(error instanceof Error ? error.message : '导出失败', 'error')
    }
  }

  return (
    <section className="workspace workspace--draft">
      <div className="workspace-header">
        <div>
          <h1>制单台</h1>
        </div>
        {!isReadOnly ? (
          <button className="primary-button" disabled={!canExport} onClick={() => void handleExport()}>
            制单导出
          </button>
        ) : null}
      </div>

      <div className="draft-layout">
        <div className="draft-top">
          <section className="panel draft-raw-panel">
            <div className="panel-heading">
              <h2>原文识别</h2>
              {!isReadOnly ? (
                <div className="panel-heading__actions">
                  <button
                    className="secondary-button"
                    onClick={() => void handleCopyRawInputTemplate()}
                    type="button"
                  >
                    <Copy aria-hidden="true" size={14} />
                    复制模板
                  </button>
                  <button className="secondary-button" onClick={handleRecognize} type="button">
                    识别填入
                  </button>
                </div>
              ) : null}
            </div>
            <textarea
              aria-label="原文识别"
              className="raw-input"
              placeholder="粘贴客户、产品、路线、车牌、司机、电话等原始信息"
              readOnly={isReadOnly}
              value={rawInput}
              onChange={(event) => setRawInput(event.target.value)}
            />
          </section>

          <section className={draftInfoPanelClassName}>
            <div className="panel-heading">
              <h2>单据信息</h2>
              {!canExport ? (
                <span className="muted">待补全 {missingFields.length} 项</span>
              ) : highlightMissing ? (
                <span className="muted">建议补充 {attentionMissingFields.length} 项</span>
              ) : null}
            </div>
            <div className="document-info-sections">
              <section className="document-info-group">
                <h3>基本信息</h3>
                <div className="form-grid form-grid--dense form-grid--document">
                  <SelectField disabled={isReadOnly} label="提货抬头" value={draft.pickupServiceCompanyId || draft.serviceCompanyId} onChange={(value) => updateDraft('pickupServiceCompanyId', value)} highlight={hasMissingField('提货抬头')}>
                    <option value="">请选择</option>
                    {bootstrap.masterData.serviceCompanies.map((company) => (
                      <option key={company.id} value={company.id}>
                        {company.shortName || company.name}
                      </option>
                    ))}
                  </SelectField>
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
                  <SelectField disabled={isReadOnly} label="产品" value={draft.productId} onChange={(value) => updateDraft('productId', value)} highlight={hasMissingField('产品')}>
                    <option value="">请选择</option>
                    {bootstrap.masterData.products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {getProductInternalName(product)}
                      </option>
                    ))}
                  </SelectField>
                  <SelectField disabled={isReadOnly} label="上游公司" value={upstreamCompanySelectValue} onChange={applyUpstreamCompany} highlight={hasMissingField('上游公司')}>
                    {renderUpstreamCompanyOptions()}
                  </SelectField>
                  <SelectField disabled={isReadOnly} label="合同编号" value={draft.upstreamContractNumber} onChange={(value) => updateDraft('upstreamContractNumber', value)} highlight={hasMissingField('合同编号')}>
                    {renderContractOptions(upstreamContracts, draft.upstreamContractNumber)}
                  </SelectField>
                </div>
              </section>

              <section className="document-info-group">
                <h3>提货信息</h3>
                <div className="form-grid form-grid--dense form-grid--document">
                  <TextField label="提货仓" value={draft.pickupWarehouseName} onChange={(value) => updateDraft('pickupWarehouseName', value)} highlight={hasMissingField('提货仓')} readOnly={isReadOnly} />
                  <TextField label="提货日期" type="date" value={draft.pickupDate} onChange={(value) => updateDraft('pickupDate', value)} highlight={hasMissingField('提货日期')} readOnly={isReadOnly} />
                </div>
              </section>

              <section className="document-info-group">
                <h3>收货信息</h3>
                <div className="form-grid form-grid--dense form-grid--document">
                  <TextField label="收货仓" value={draft.destinationName} onChange={(value) => updateDraft('destinationName', value)} highlight={hasMissingField('收货仓')} readOnly={isReadOnly} />
                  <TextField label="接收人" value={draft.receiverName} onChange={(value) => updateDraft('receiverName', value)} highlight={hasMissingField('接收人')} readOnly={isReadOnly} />
                  <TextField label="接收电话" value={draft.receiverPhone} onChange={(value) => updateDraft('receiverPhone', value)} highlight={hasMissingField('接收电话')} readOnly={isReadOnly} />
                  <TextField label="接收地址" value={draft.receiverAddress} onChange={(value) => updateDraft('receiverAddress', value)} highlight={hasMissingField('接收地址')} readOnly={isReadOnly} />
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
                </div>
              </section>

              <section className="document-info-group">
                <h3>运输信息</h3>
                <div className="form-grid form-grid--dense form-grid--document">
                  <TextField label="司机" value={draft.driverName} onChange={(value) => updateDraft('driverName', value)} highlight={hasMissingField('司机')} readOnly={isReadOnly} />
                  <TextField label="司机电话" value={draft.driverPhone} onChange={(value) => updateDraft('driverPhone', value)} highlight={hasMissingField('司机电话')} readOnly={isReadOnly} />
                  <TextField label="司机身份证" value={draft.driverIdCard} onChange={(value) => updateDraft('driverIdCard', value)} highlight={hasMissingField('司机身份证')} readOnly={isReadOnly} />
                  <TextField label="车型" value={draft.vehicleType} onChange={(value) => updateDraft('vehicleType', value)} highlight={hasMissingField('车型')} readOnly={isReadOnly} />
                  <TextField label="车牌号" value={draft.vehicleNumber} onChange={(value) => updateDraft('vehicleNumber', value)} highlight={hasMissingField('车牌号')} readOnly={isReadOnly} />
                </div>
              </section>

              <section className="document-info-group">
                <h3>其他信息</h3>
                <div className="form-grid form-grid--dense form-grid--document">
                  <TextField label="铅封号" value={draft.sealNumber} onChange={(value) => updateDraft('sealNumber', value)} highlight={hasMissingField('铅封号')} readOnly={isReadOnly} />
                  <TextField label="填表日期" type="date" value={draft.fillDate} onChange={(value) => updateDraft('fillDate', value)} highlight={hasMissingField('填表日期')} readOnly={isReadOnly} />
                  <TextField label="负责人签字" value={bootstrap.documentDefaults.operatorName} onChange={() => undefined} readOnly />
                  <TextField label="联系电话" value={bootstrap.documentDefaults.operatorPhone} onChange={() => undefined} readOnly />
                </div>
              </section>
            </div>
          </section>
        </div>

        <section className={hasLineMissing ? 'panel draft-lines-panel panel--needs-attention' : 'panel draft-lines-panel'}>
          <div className="panel-heading">
            <h2>运输明细</h2>
          </div>
          <div className="line-items">
            {draft.lineItems.map((item, index) => (
              <div className="line-item" key={index}>
                <strong>{index + 1}</strong>
                <select className={lineControlClass('产品', index)} aria-invalid={index === 0 && hasMissingField('产品') ? true : undefined} disabled={isReadOnly} value={item.productId} onChange={(event) => updateLineItem(index, 'productId', event.target.value)}>
                  <option value="">产品</option>
                  {bootstrap.masterData.products.map((product) => (
                    <option key={product.id} value={product.id}>
                      {getProductInternalName(product)}
                    </option>
                  ))}
                </select>
                <input placeholder="提货吨数" readOnly={isReadOnly} value={item.pickupTonnage} onChange={(event) => updateLineItem(index, 'pickupTonnage', event.target.value)} />
                <input placeholder="装运数量" readOnly={isReadOnly} value={item.shipmentQuantity} onChange={(event) => updateLineItem(index, 'shipmentQuantity', event.target.value)} />
                <input className={lineControlClass('车牌号', index)} aria-invalid={index === 0 && hasMissingField('车牌号') ? true : undefined} placeholder="车号" readOnly={isReadOnly} value={item.vehicleNumber} onChange={(event) => updateLineItem(index, 'vehicleNumber', event.target.value)} />
                <input className={lineControlClass('司机', index)} aria-invalid={index === 0 && hasMissingField('司机') ? true : undefined} placeholder="司机" readOnly={isReadOnly} value={item.driverName} onChange={(event) => updateLineItem(index, 'driverName', event.target.value)} />
              </div>
            ))}
          </div>
        </section>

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
                <button className="secondary-button" onClick={() => addSignatureLayer('signature')} type="button">
                  加入签名
                </button>
              </div>
              <div className="signing-add-group">
                <SelectField label="图章素材" value={selectedStampPresetId} onChange={setSelectedStampPresetId}>
                  <option value="">{stampPresets.length ? '请选择' : '暂无图章'}</option>
                  {stampPresets.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.isDefault ? `${preset.name}（默认）` : preset.name}
                    </option>
                  ))}
                </SelectField>
                <button className="secondary-button" onClick={() => addSignatureLayer('stamp')} type="button">
                  加入图章
                </button>
              </div>
            </div>
          ) : null}
          {!isReadOnly ? (
            <div className="signing-workspace">
            <section className="signing-layer-panel">
              <div className="signing-section-heading">
                <strong>已添加</strong>
                <span>{signatureLayers.pickup.length + signatureLayers.delivery.length} 个图层</span>
              </div>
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
                  <p className="muted signing-empty-state">暂无签章图层。</p>
                ) : null}
              </div>
            </section>
            <section className="signing-adjustment-panel">
              <div className="signing-section-heading">
                <strong>位置与样式</strong>
                <span>{selectedLayer ? selectedLayer.name : '选择图层后调整'}</span>
              </div>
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
                  <button
                    className="secondary-button signature-default-save"
                    onClick={() => void saveSelectedSignatureLayerAsPresetDefault()}
                    type="button"
                  >
                    保存为默认参数
                  </button>
                </div>
              ) : (
                <p className="muted signing-empty-state">从左侧或预览图选择一个签名或图章后，可调整位置、大小和角度。</p>
              )}
            </section>
            </div>
          ) : null}
        </section>

        <section className="draft-preview" aria-label="单据预览">
          <div className="draft-preview__heading">
            <h2>单据预览</h2>
            <span className="muted">提货委托书 + 送货单</span>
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
    </section>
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
  const [warehouseCustomerFilter, setWarehouseCustomerFilter] = useState('')
  const [signingFileName, setSigningFileName] = useState('')
  const [signingPreviewSelection, setSigningPreviewSelection] =
    useState<{ side: DocumentSide; id: string } | null>({ side: 'pickup', id: 'signing-default-preview-pickup' })
  const [customerForm, setCustomerForm] = useState<CreateRecordInputMap['customers']>({
    name: '',
    shortName: '',
    pickupServiceCompanyId: '',
    deliveryServiceCompanyId: '',
  })
  const [upstreamCompanyForm, setUpstreamCompanyForm] = useState({ name: '', shortName: '' })
  const [serviceForm, setServiceForm] = useState({ name: '', shortName: '' })
  const [productForm, setProductForm] = useState({
    officialName: '',
    aliasName: '',
    specification: '',
    unit: '',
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
  const isReadOnly = isGuestUser(bootstrap.currentUser)
  const isEditingCurrentPanel = editingRecord?.resource === activePanel
  const visibleSigningPresets = useMemo(
    () => bootstrap.signingPresets.filter((preset) => isSigningPresetVisibleForUser(preset, bootstrap.currentUser)),
    [bootstrap.currentUser, bootstrap.signingPresets],
  )
  const signingOwnerOptions = isAdminUser(bootstrap.currentUser) ? signingUsers : [bootstrap.currentUser]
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
    setServiceForm({ name: '', shortName: '' })
    setProductForm({ officialName: '', aliasName: '', specification: '', unit: '' })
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
    setSigningPreviewSelection({ side: 'pickup', id: 'signing-default-preview-pickup' })
    setEditingRecord(null)
  }, [bootstrap.currentUser, bootstrap.masterData.customers])

  useEffect(() => {
    resetForms()
  }, [activePanel, resetForms])

  useEffect(() => {
    if (activePanel !== 'signingPresets') {
      return
    }

    if (!isAdminUser(bootstrap.currentUser)) {
      setSigningUsers([bootstrap.currentUser])
      return
    }

    let ignore = false

    void requestJson<UserRecord[]>('/api/users')
      .then((users) => {
        if (!ignore) {
          setSigningUsers(users)
        }
      })
      .catch(() => {
        if (!ignore) {
          setSigningUsers([bootstrap.currentUser])
        }
      })

    return () => {
      ignore = true
    }
  }, [activePanel, bootstrap.currentUser])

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
    if (isReadOnly) {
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
      setServiceForm({ name: body.name, shortName: body.shortName })
    } else if (resource === 'products') {
      const body = record as BootstrapPayload['masterData']['products'][number]
      setProductForm({
        officialName: body.officialName,
        aliasName: body.aliasName,
        specification: body.specification,
        unit: body.unit,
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
    if (isReadOnly) {
      return
    }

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

    onBootstrapChange({
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        [resource]: orderedRecords,
      },
    })
    resetForms()
    onToast(editing ? '资料已更新。' : '资料已保存。', 'success')
  }

  async function deleteRecord(resource: MasterDataSettingsPanel, id: string, label: string) {
    if (isReadOnly) {
      return
    }

    if (!window.confirm(`确定删除 ${label}？`)) {
      return
    }

    await requestJson<void>(`/api/master-data/${resource}/${id}`, { method: 'DELETE' })
    onBootstrapChange({
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        [resource]: bootstrap.masterData[resource].filter((record) => record.id !== id),
      },
    })
    onToast('资料已删除。', 'success')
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
      return (
        <div className="form-grid settings-inline-grid">
          <TextField label="公司名称" value={serviceForm.name} onChange={(value) => setServiceForm((current) => ({ ...current, name: value }))} />
          <TextField label="简称" value={serviceForm.shortName} onChange={(value) => setServiceForm((current) => ({ ...current, shortName: value }))} />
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

  function renderRecordActions(
    resource: MasterDataSettingsPanel,
    record: MasterDataSet[MasterDataSettingsPanel][number],
    label: string,
  ) {
    const actionLabel = recordActionLabel(resource)
    const actionsColumn = settingsTableColumns[resource][settingsTableColumns[resource].length - 1]

    if (isReadOnly) {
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
    if (isReadOnly) {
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
              <button className="primary-button" onClick={() => void saveRecord(resource)} type="button">
                保存修改
              </button>
              <button className="secondary-button" onClick={resetForms} type="button">
                取消编辑
              </button>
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

  function editSigningPreset(record: SigningPresetRecord) {
    if (isReadOnly) {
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
    if (isReadOnly) {
      return
    }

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
  }

  async function setDefaultSigningPreset(preset: SigningPresetRecord) {
    if (isReadOnly) {
      return
    }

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
  }

  async function deleteSigningPreset(id: string, name: string) {
    if (isReadOnly) {
      return
    }

    if (!window.confirm(`确定删除 ${name}？`)) {
      return
    }

    await requestJson<void>(`/api/signing-presets/${id}`, { method: 'DELETE' })
    const nextPresets = bootstrap.signingPresets.filter((preset) => preset.id !== id)

    onBootstrapChange({
      ...bootstrap,
      signingPresets: nextPresets,
    })
    onToast('签章素材已删除。', 'success')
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
                    <span className="muted signing-preset-item__readonly">仅管理员可调整</span>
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
            <td className={tableCellClassName(columns[3])} data-label="添加日期">{record.addedDate || '/'}</td>
            <td className={tableCellClassName(columns[4])} data-label="说明">{record.description || '/'}</td>
            {renderRecordActions('contracts', record, record.contractNumber)}
          </tr>
          {renderInlineEditRow('contracts', record.id, record.contractNumber)}
        </Fragment>
      )
    })
  }

  return (
    <section className="workspace">
      <div className="workspace-header">
        <div>
          <h1>{settingsPanelLabels[activePanel]}</h1>
        </div>
      </div>
      <div className={activePanel === 'signingPresets' ? 'settings-layout settings-layout--signing' : 'settings-layout settings-layout--single'}>
        {activePanel !== 'signingPresets' && !isEditingCurrentPanel && !isReadOnly ? (
          <section className="panel settings-create-panel">
            <div className="panel-heading">
              <h2>新增</h2>
            </div>
            {renderMasterDataFields(activePanel)}
            <div className="form-actions">
              <button className="primary-button" onClick={() => void saveRecord(activePanel)} type="button">
                保存资料
              </button>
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
          )}
        </section>
        {activePanel === 'signingPresets' && !isReadOnly ? (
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
                  disabled={!isAdminUser(bootstrap.currentUser)}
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
            <button
              className="primary-button"
              disabled={!signingPresetForm.imageData}
              onClick={() => void saveSigningPreset()}
              type="button"
            >
              保存签章
            </button>
            {isEditingCurrentPanel ? (
              <button className="secondary-button" onClick={resetForms} type="button">
                取消编辑
              </button>
            ) : null}
          </div>
        </section>
        ) : null}
      </div>
    </section>
  )
}

function AppSettingsWorkspace({
  bootstrap,
  themeMode,
  onThemeModeChange,
  onToast,
}: {
  bootstrap: BootstrapPayload
  themeMode: ThemeMode
  onThemeModeChange: (mode: ThemeMode) => void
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
  const themeOptions: Array<{ mode: ThemeMode; label: string }> = [
    { mode: 'sage', label: '松石绿' },
    { mode: 'blue', label: '海港蓝' },
    { mode: 'clay', label: '暖陶土' },
  ]
  const isReadOnly = isGuestUser(bootstrap.currentUser)

  function handleExport() {
    if (isReadOnly) {
      return
    }

    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)

    downloadJsonFile(`formdesk-saved-data-${bootstrap.currentUser.username}-${stamp}.json`, buildSavedDataExport(bootstrap))
    onToast('数据已导出。', 'success')
  }

  return (
    <section className="workspace">
      <header className="workspace-header">
        <div>
          <h1>设置</h1>
        </div>
      </header>

      <div className="app-settings-layout">
        {!isReadOnly ? (
          <section className="panel app-settings-panel">
            <div className="panel-heading">
              <div>
                <h2>数据导出</h2>
                <p className="muted">导出当前账号可见的已保存基础资料和签章素材，不包含历史单据导出记录。</p>
              </div>
              <button className="primary-button settings-export-button" onClick={handleExport} type="button">
                <Download aria-hidden="true" size={16} />
                导出全部数据
              </button>
            </div>
            <div className="export-summary" aria-label="导出范围">
              {exportCounts.map(([label, count]) => (
                <span key={label}>{`${label} ${count}`}</span>
              ))}
            </div>
          </section>
        ) : null}

        <section className="panel app-settings-panel">
          <div className="panel-heading">
            <div>
              <h2>主题</h2>
              <p className="muted">主题会按当前账号保存。</p>
            </div>
          </div>
          <div className="theme-choice-group" role="group" aria-label="主题">
            {themeOptions.map((option) => {
              return (
                <button
                  key={option.mode}
                  aria-pressed={themeMode === option.mode}
                  className={
                    themeMode === option.mode
                      ? 'theme-choice theme-choice--active'
                      : 'theme-choice'
                  }
                  onClick={() => onThemeModeChange(option.mode)}
                  type="button"
                >
                  <span
                    aria-hidden="true"
                    className={`theme-choice__swatch theme-choice__swatch--${option.mode}`}
                  />
                  <span>{option.label}</span>
                </button>
              )
            })}
          </div>
        </section>
      </div>
    </section>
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
  const [users, setUsers] = useState<UserRecord[]>([])
  const [form, setForm] = useState<CreateUserInput>(createEmptyAccountForm)
  const [editingUserId, setEditingUserId] = useState<string | null>(null)
  const isEditing = Boolean(editingUserId)

  useEffect(() => {
    void requestJson<UserRecord[]>('/api/users').then(setUsers)
  }, [])

  function resetAccountForm() {
    setForm(createEmptyAccountForm())
    setEditingUserId(null)
  }

  function editAccount(user: UserRecord) {
    setEditingUserId(user.id)
    setForm({
      username: user.username,
      role: user.role,
      name: user.name,
      phone: user.phone,
      signatureImage: user.signatureImage ?? '',
      customerIds: user.customerIds ?? [],
    })
  }

  function readAccountSignatureFile(file: File | undefined) {
    if (!file) {
      return
    }

    const reader = new FileReader()
    reader.onload = () => {
      setForm((current) => ({
        ...current,
        signatureImage: typeof reader.result === 'string' ? reader.result : '',
      }))
    }
    reader.readAsDataURL(file)
  }

  function toggleCustomerPermission(customerId: string, checked: boolean) {
    setForm((current) => {
      const currentIds = current.customerIds ?? []

      return {
        ...current,
        customerIds: checked
          ? Array.from(new Set([...currentIds, customerId]))
          : currentIds.filter((id) => id !== customerId),
      }
    })
  }

  function renderCustomerPermissions(user: UserRecord): string {
    const customerIds = user.customerIds ?? []

    if (customerIds.length === 0) {
      return '全部客户'
    }

    return customerIds
      .map((customerId) => bootstrap.masterData.customers.find((customer) => customer.id === customerId))
      .filter(Boolean)
      .map((customer) => formatCustomerName(customer))
      .join('、')
  }

  function renderAccountFields() {
    return (
      <>
        <div className="form-grid">
          <TextField label="用户名" value={form.username} onChange={(value) => setForm((current) => ({ ...current, username: value }))} />
          <label className="field">
            <span>角色</span>
            <select
              value={form.role ?? 'user'}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  role:
                    event.target.value === 'admin' || event.target.value === 'guest'
                      ? event.target.value
                      : 'user',
                }))
              }
            >
              <option value="user">普通用户</option>
              <option value="admin">管理员</option>
              <option value="guest">游客</option>
            </select>
          </label>
          <TextField label="姓名" value={form.name} onChange={(value) => setForm((current) => ({ ...current, name: value }))} />
          <TextField label="电话" value={form.phone ?? ''} onChange={(value) => setForm((current) => ({ ...current, phone: value }))} />
          <label className="field">
            <span>签名图片</span>
            <input
              aria-label="账号签名图片文件"
              accept="image/*"
              type="file"
              onChange={(event) => readAccountSignatureFile(event.target.files?.[0])}
            />
          </label>
        </div>
        {form.signatureImage ? (
          <div className="account-signature-preview">
            <img alt="当前账号签名" src={form.signatureImage} />
            <button
              className="secondary-button"
              onClick={() => setForm((current) => ({ ...current, signatureImage: '' }))}
              type="button"
            >
              移除签名
            </button>
          </div>
        ) : (
          <p className="muted account-signature-empty">未配置签名图片。</p>
        )}
        <div className="account-permissions">
          <strong>客户权限</strong>
          <p className="muted">不勾选时默认可访问全部客户。</p>
          <div className="account-permissions__grid">
            {bootstrap.masterData.customers.map((customer) => (
              <label className="checkbox-field" key={customer.id}>
                <input
                  checked={(form.customerIds ?? []).includes(customer.id)}
                  type="checkbox"
                  onChange={(event) => toggleCustomerPermission(customer.id, event.target.checked)}
                />
                <span>{customer.shortName || customer.name}</span>
              </label>
            ))}
          </div>
        </div>
      </>
    )
  }

  function renderAccountEditor(user: UserRecord) {
    if (editingUserId !== user.id) {
      return null
    }

    return (
      <tr className="settings-edit-row account-edit-row">
        <td colSpan={accountTableColumns.length} data-label="编辑">
          <section aria-label={`编辑账号 ${user.username}`} className="settings-inline-editor" role="region">
            {renderAccountFields()}
            <div className="form-actions">
              <button className="primary-button" onClick={() => void handleSave()} type="button">
                保存修改
              </button>
              <button className="secondary-button" onClick={resetAccountForm} type="button">
                取消编辑
              </button>
            </div>
          </section>
        </td>
      </tr>
    )
  }

  async function handleSave() {
    if (editingUserId) {
      const payload: UpdateUserInput = {
        username: form.username,
        role: form.role ?? 'user',
        name: form.name,
        phone: form.phone,
        signatureImage: form.signatureImage ?? '',
        customerIds: form.customerIds ?? [],
      }
      const updated = await requestJson<UserRecord>(`/api/users/${editingUserId}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      })

      setUsers((current) => current.map((user) => (user.id === updated.id ? updated : user)))
      resetAccountForm()
      onToast('账号信息已更新。', 'success')
      return
    }

    const created = await requestJson<UserRecord>('/api/users', {
      method: 'POST',
      body: JSON.stringify(form),
    })

    setUsers((current) => [...current, created])
    resetAccountForm()
    onToast('账号已创建。', 'success')
  }

  async function handleChangePassword(user: UserRecord) {
    const password = window.prompt(`请输入 ${user.username} 的新密码`, '')

    if (password === null) {
      return
    }

    if (!password.trim()) {
      onToast('密码不能为空。', 'error')
      return
    }

    const payload: SetUserPasswordInput = { password }
    const updated = await requestJson<UserRecord>(`/api/users/${user.id}/password`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    })

    setUsers((current) => current.map((item) => (item.id === updated.id ? updated : item)))
    onToast(`${updated.username} 的密码已修改。`, 'success')
  }

  async function handleResetInitialPassword(user: UserRecord) {
    if (!window.confirm(`确定将 ${user.username} 的密码重置为初始密码？`)) {
      return
    }

    const updated = await requestJson<UserRecord>(`/api/users/${user.id}/reset-initial-password`, {
      method: 'POST',
    })

    setUsers((current) => current.map((item) => (item.id === updated.id ? updated : item)))
    onToast(`${updated.username} 的密码已重置为初始密码。`, 'success')
  }

  async function handleStartSimulation(user: UserRecord) {
    const payload = await requestJson<BootstrapPayload>('/api/auth/impersonation', {
      method: 'POST',
      body: JSON.stringify({ userId: user.id }),
    })

    onBootstrapChange(payload)
    onToast(`已切换为 ${user.name || user.username} 的权限视图。`, 'success')
  }

  async function handleStopSimulation() {
    const payload = await requestJson<BootstrapPayload>('/api/auth/impersonation', {
      method: 'DELETE',
    })

    onBootstrapChange(payload)
    onToast('已退出模拟权限。', 'success')
  }

  return (
    <section className="workspace">
      <div className="workspace-header">
        <div>
          <p className="eyebrow">客户权限登录</p>
          <h1>账号</h1>
          <p className="muted">管理员可维护账号、分配客户权限，并模拟普通账号排查页面问题。</p>
        </div>
        {bootstrap.simulatedUser ? (
          <button className="secondary-button" onClick={() => void handleStopSimulation()} type="button">
            退出模拟：{bootstrap.simulatedUser.name || bootstrap.simulatedUser.username}
          </button>
        ) : null}
      </div>
      <div className="settings-layout settings-layout--single accounts-layout accounts-layout--single">
        {!isEditing ? (
          <section className="panel settings-create-panel account-create-panel">
            <div className="panel-heading">
              <h2>新增账号</h2>
            </div>
            {renderAccountFields()}
            <div className="form-actions">
              <button className="primary-button" onClick={() => void handleSave()} type="button">
                创建账号
              </button>
            </div>
          </section>
        ) : null}
        <section className="panel accounts-table-panel">
          <table className="data-table accounts-table">
            <colgroup>
              {accountTableColumns.map((column) => (
                <col className={tableColumnClassName('accounts-table', column)} key={column.label} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {accountTableColumns.map((column) => (
                  <th key={column.label}>{column.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <Fragment key={user.id}>
                  <tr>
                    <td className={tableCellClassName(accountTableColumns[0])} data-label="用户名">{user.username}</td>
                    <td className={tableCellClassName(accountTableColumns[1])} data-label="角色">{userRoleLabel(user)}</td>
                    <td className={tableCellClassName(accountTableColumns[2])} data-label="姓名">{user.name}</td>
                    <td className={tableCellClassName(accountTableColumns[3])} data-label="电话">{user.phone || '/'}</td>
                    <td className={tableCellClassName(accountTableColumns[4])} data-label="签名">
                      {user.signatureImage ? (
                        <img
                          alt={`${user.username} 签名`}
                          className="account-signature-thumb"
                          src={user.signatureImage}
                        />
                      ) : (
                        '/'
                      )}
                    </td>
                    <td className={tableCellClassName(accountTableColumns[5])} data-label="客户权限">{renderCustomerPermissions(user)}</td>
                    <td className={tableCellClassName(accountTableColumns[6])} data-label="操作">
                      <div className="data-table__actions">
                        <button
                          aria-label={`编辑账号 ${user.username}`}
                          className="table-action"
                          onClick={() => editAccount(user)}
                          type="button"
                        >
                          <Pencil aria-hidden="true" size={14} />
                          编辑
                        </button>
                        <button
                          aria-label={`修改密码 ${user.username}`}
                          className="table-action"
                          onClick={() => void handleChangePassword(user)}
                          type="button"
                        >
                          <KeyRound aria-hidden="true" size={14} />
                          修改密码
                        </button>
                        <button
                          aria-label={`重置初始密码 ${user.username}`}
                          className="table-action"
                          onClick={() => void handleResetInitialPassword(user)}
                          type="button"
                        >
                          <KeyRound aria-hidden="true" size={14} />
                          重置初始密码
                        </button>
                        <button
                          aria-label={`模拟账号 ${user.username}`}
                          className="table-action"
                          disabled={bootstrap.currentUser.id === user.id}
                          onClick={() => void handleStartSimulation(user)}
                          type="button"
                        >
                          <Monitor aria-hidden="true" size={14} />
                          模拟
                        </button>
                      </div>
                    </td>
                  </tr>
                  {renderAccountEditor(user)}
                </Fragment>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </section>
  )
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
  const [themeMode, setThemeMode] = useState<ThemeMode>(initialAppState.themeMode)
  const [loading, setLoading] = useState(initialAppState.loading)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [toast, setToast] = useState<ToastState | null>(null)

  function pushToast(text: string, tone: ToastTone = 'info') {
    setToast({ text, tone })
    window.setTimeout(() => setToast(null), tone === 'error' ? 5200 : 3200)
  }

  function replaceBootstrapForActiveUser(payload: BootstrapPayload) {
    const nextDraft = createDraftWithBootstrap(payload)

    setThemeMode(getStoredThemeModeForUser(payload.currentUser))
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
        setThemeMode(getStoredThemeModeForUser(payload.currentUser))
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
      } catch {
        setNeedsLogin(true)
      } finally {
        setLoading(false)
      }
    }

      void loadBootstrap()
  }, [loading])

  useEffect(() => {
    function handleHashChange() {
      setActiveView(parseViewHash(window.location.hash) ?? 'draft')
    }

    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [])

  useEffect(() => {
    if (bootstrap && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(getThemeStorageKey(bootstrap.currentUser), themeMode)
    }
    document.documentElement.dataset.theme = themeMode
  }, [bootstrap, themeMode])

  useEffect(() => {
    if (bootstrap && activeView === 'accounts' && !isAdminUser(bootstrap.authenticatedUser ?? bootstrap.currentUser)) {
      setActiveView('draft')
      writeActiveViewHash('draft', 'replace')
    }
  }, [activeView, bootstrap])

  const canManageAccounts = bootstrap ? isAdminUser(bootstrap.authenticatedUser ?? bootstrap.currentUser) : false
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

  function confirmDraftExit(): boolean {
    return !hasUnsavedDraftWork || window.confirm('你确认要离开吗？')
  }

  function handleNavigate(view: ViewKey): boolean {
    if (view === activeView) {
      return true
    }

    if (activeView === 'draft' && !confirmDraftExit()) {
      return false
    }

    setActiveView(view)
    writeActiveViewHash(view)
    return true
  }

  function handleMobileNavigate(view: ViewKey) {
    if (handleNavigate(view)) {
      setMobileMenuOpen(false)
    }
  }

  async function handleLogout() {
    if (!confirmDraftExit()) {
      return
    }

    clearCachedBootstrap()
    await requestJson('/api/auth/logout', { method: 'POST' }).catch(() => undefined)
    setBootstrap(null)
    setDraft(null)
    setCleanDraftSnapshot('')
    setRawInputDirty(false)
    setSignatureLayers(createEmptySignatureLayers())
    setNeedsLogin(true)
  }

  if (loading) {
    return <main className="loading-screen">正在准备制单台。</main>
  }

  if (needsLogin || !bootstrap || !draft || !resolved) {
    return (
          <LoginScreen
        onLogin={(payload) => {
          replaceBootstrapForActiveUser(payload)
          setNeedsLogin(false)
        }}
      />
    )
  }

  return (
    <div className={sidebarCollapsed ? 'app-shell app-shell--sidebar-collapsed' : 'app-shell'}>
      <MobileHeader
        activeView={activeView}
        currentUser={bootstrap.authenticatedUser ?? bootstrap.currentUser}
        menuOpen={mobileMenuOpen}
        onLogout={() => void handleLogout()}
        onNavigate={handleMobileNavigate}
        onToggleMenu={() => setMobileMenuOpen((current) => !current)}
      />
      <Sidebar
        activeView={activeView}
        collapsed={sidebarCollapsed}
        currentUser={bootstrap.authenticatedUser ?? bootstrap.currentUser}
        onLogout={() => void handleLogout()}
        onNavigate={handleNavigate}
        onToggle={() => setSidebarCollapsed((current) => !current)}
      />
      <main className="main-area">
        {bootstrap.simulatedUser ? (
          <div className="simulation-banner">
            <span>正在模拟：{bootstrap.simulatedUser.name || bootstrap.simulatedUser.username}</span>
            <button
              className="secondary-button"
              onClick={async () => {
                const payload = await requestJson<BootstrapPayload>('/api/auth/impersonation', { method: 'DELETE' })
                replaceBootstrapForActiveUser(payload)
                pushToast('已退出模拟权限。', 'success')
              }}
              type="button"
            >
              退出模拟
            </button>
          </div>
        ) : null}
        {activeView === 'draft' ? (
          <DraftWorkbench
            bootstrap={bootstrap}
            draft={draft}
            resolved={resolved}
            signatureLayers={effectiveSignatureLayers}
            onDraftChange={setDraft}
            onBootstrapChange={setBootstrap}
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
            themeMode={themeMode}
            onThemeModeChange={setThemeMode}
            onToast={pushToast}
          />
        ) : null}
        {activeView === 'accounts' && canManageAccounts ? (
          <AccountsWorkspace
            bootstrap={bootstrap}
            onBootstrapChange={replaceBootstrapForActiveUser}
            onToast={pushToast}
          />
        ) : null}
      </main>
      {toast ? <div className={`toast toast--${toast.tone}`}>{toast.text}</div> : null}
    </div>
  )
}
