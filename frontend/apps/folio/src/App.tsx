import { createEmbedCreateHandoff } from './embedCreateHandoff'
import { receiveFormDeskEntityDraft } from './formDeskEntityDraft'
import { PrimaryDeliveryStatus } from './PrimaryDeliveryStatus'
import { ScrollArea } from '@trada/ui/scrollArea'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import { FolioTableViewSyncProvider } from './lib/tableViewSync'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { MobileConnectionStatus, SidebarUserMenu, SidebarUserMenuAction } from '@trada/ui/shell'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isBackgroundPreloadAllowed, useIdleChunkPreload, type ChunkPreloadItem } from '@trada/ui/chunkPreload'
import { Button as PopoverButton, Dialog, DialogTrigger, Popover, Tab, TabList, TabPanel, Tabs } from 'react-aria-components'
import { BookOpen, Boxes, Building2, ExternalLink, FileCheck2, Files, History, ListTodo, LogOut, Package, Paperclip, Plus, RefreshCw, RotateCcw, Save, Server, Stamp, Trash2, UsersRound, Warehouse } from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_API_BASE_PATHS, TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { AccessDeniedScreen, PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { ChoiceSelectControl, ChoiceSelectField } from '@trada/ui/choiceSelect'
import { Button, CopyButton, TextAction } from '@trada/ui/controls'
import { PendingCountBadge } from '@trada/ui/pendingCount'
import { DisplayField, Field, FileInput, FormGrid, SelectField } from '@trada/ui/form'
import { FeishuMark, SyncStatusBar, SyncStatusReadout } from '@trada/ui/syncStatus'
import { DeletionNoticeCenter, type DeletionNoticeAdapter } from '@trada/ui/deletionNotices'
import { Chip, ChipList, Stack } from '@trada/ui/layout'
import { AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { notifySessionRevoked, useIdleSessionGuard, useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import { createToastDispatcher } from '@trada/ui/toast'
import { formatDate, formatDateTime } from '@trada/ui/format'
import type { ManualDefaultTabKey } from '@trada/ui/visualManual'
import { ApiError, FOLIO_SESSION_EXPIRED_EVENT, folioApi, folioBootstrapCache, type Attachment, type Bootstrap, type Catalog, type CatalogField, type ContractDeleteBlocker, type FolioRecord, type ProjectionStatus, type SyncConflict, type UncertainRecord } from './api'
import { FolioCatalogTable, FolioCellText, FolioLocationTable, folioCellWraps, type FolioCatalogTableProps } from './FolioCatalogTable'
import { FolioGroupComboBox } from './FolioGroupComboBox'
import {
  FOLIO_ROLE_FIELD,
  FOLIO_SUPPLIER_SUBTYPE_FIELD,
  applyEntityRoleLinkage,
  entityFieldDescription,
  isEntityRoleRequired,
  isOwnEntityFields,
  shouldClearEntityRoleError,
  shouldShowSupplierSubtypeField,
  validateEntityUsageAndRoles,
} from '../../../integrations/folioCatalog/entityRoleRules'
import { SupplierSubtypeCreateModal } from '../../../integrations/folioCatalog/SupplierSubtypeCreateModal'
import { canonicalFolioStatus, catalogColumnField, folioRecordStatus, folioTableColumns, matchesSearchQuery, matchesStatusScope, nextFolioSort, sortFolioRows, sameFillValue, usesDerivedNetWeight, type FolioSort, type FolioStatusScope } from './folioTable'
import { clearAllSwrCaches, readActiveShellAuthUserId } from '../../../integrations/folioCatalog/sessionDataCache'
import { folioHistoryDefaultCache, folioTasksDefaultCache } from './pageCaches'
import { clearShellSessionSnapshot, readShellSessionSnapshot, writeShellSessionSnapshot } from './shellSessionSnapshot'
import * as taskApi from './taskApi'

const loadCatalogEditorFields = () => import('./EntityEditorFields').then((m) => ({ default: m.CatalogEditorFields }))
const loadFolioHistory = () => import('./FolioHistory').then((m) => ({ default: m.FolioHistory }))
const loadFolioHistoryPage = () => import('./FolioHistoryPage').then((m) => ({ default: m.FolioHistoryPage }))
const loadFolioTasksPage = () => import('./FolioTasksPage').then((m) => ({ default: m.FolioTasksPage }))
const loadContractEditorModal = () => import('../../../integrations/contractEntry').then((m) => ({ default: m.ContractEditorModal }))
const loadContractFulfillmentPanel = () => import('../../../integrations/folioCatalog').then((m) => ({ default: m.ContractFulfillmentPanel }))
const loadEntityStampsPanel = () => import('../../../integrations/folioCatalog').then((m) => ({ default: m.EntityStampsPanel }))
const loadFolioSigningAssetsWorkspace = () => import('../../../integrations/folioCatalog').then((m) => ({ default: m.FolioSigningAssetsWorkspace }))
const loadEntityContacts = () => import('./EntityContacts').then((m) => ({ default: m.EntityContacts }))
const loadFolioManualPage = () => import('./FolioManualPage').then((m) => ({ default: m.FolioManualPage }))

const CatalogEditorFields = lazy(loadCatalogEditorFields)
const FolioHistory = lazy(loadFolioHistory)
const FolioHistoryPage = lazy(loadFolioHistoryPage)
const FolioTasksPage = lazy(loadFolioTasksPage)
const ContractEditorModal = lazy(loadContractEditorModal)
const ContractFulfillmentPanel = lazy(loadContractFulfillmentPanel)
const EntityStampsPanel = lazy(loadEntityStampsPanel)
const FolioSigningAssetsWorkspace = lazy(loadFolioSigningAssetsWorkspace)
const EntityContacts = lazy(loadEntityContacts)
const FolioManualPage = lazy(loadFolioManualPage)

function isOwnEntityRecord(record: FolioRecord | null | undefined): boolean {
  return Boolean(record && record.kind === 'entities' && isOwnEntityFields(record.fields))
}

const APP_SWITCH_OPTIONS = appSwitchOptionsFor('folio')
const TOAST_EVENT = 'folio:toast'
const toast = createToastDispatcher(TOAST_EVENT)
const CATALOG_ICONS = { groups: UsersRound, entities: Building2, products: Package, skus: Boxes, locations: Warehouse, contracts: FileCheck2 } as const
const ACTIVITY_VIEWS = new Set(['history', 'tasks', 'signing-assets', 'manual'])
function urlManualTab(): ManualDefaultTabKey {
  const requested = new URLSearchParams(window.location.search).get('manualTab')
  return requested === 'anatomy' || requested === 'rules' ? requested : 'flow'
}
type View = string
type Draft = Record<string, unknown>
type RowDraft = {
  record: FolioRecord
  fields: Draft
  errors: Record<string, string>
  error?: string
  conflict?: FolioRecord | null
}
const emptyFor = (field: CatalogField): unknown => field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect' ? [] : null
const DECIMAL = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/
const isUnifiedProduct = (catalog: Catalog) => catalog.key === 'products' && catalog.nameField === '产品全名'
const isGeneratedSkuName = (catalog: Catalog, field: CatalogField) => catalog.key === 'skus' && field.name === '规格名称'
const SKU_PACKAGING_FIELDS = new Set(['每包装净含量', '计量单位', '包装单位', '每包装净重', '净重单位'])
function fieldLabel(catalog: Catalog | undefined, name: string) {
  return catalog?.key === 'locations' && name === '仓库名称' ? '地点名称' : name
}

function editorFieldLabel(catalog: Catalog, name: string) {
  return isUnifiedProduct(catalog) && name === '计量单位' ? '净含量单位' : fieldLabel(catalog, name)
}

function locationDeliveryLabel(record: FolioRecord, sync: Bootstrap['sync']) {
  if (!sync.primary?.backupConfigured) return '已保存 · 飞书备份未配置'
  const receipt = sync.primary.deliveries.find(job => job.target === 'backup' && job.recordId === record.id && job.version === record.version)
  const state = receipt ? { pending: '待备份', succeeded: '备份成功', failed: '备份失败' }[receipt.state] : '备份待确认'
  return `已保存 · 飞书${state}`
}

function normalizedFields(catalog: Catalog, draft: Draft) {
  const errors: Record<string, string> = {}
  const fields = Object.fromEntries(catalog.fields.filter(field => !field.derived && !isGeneratedSkuName(catalog, field)).map(field => {
    const value = draft[field.name]
    if (field.required && (value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length))) {
      errors[field.name] = `${field.type === 'attachment' ? '请上传' : ['link', 'multiSelect', 'select'].includes(field.type) ? '请选择' : '请填写'}${fieldLabel(catalog, field.name)}。`
    }
    if (field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect') return [field.name, Array.isArray(value) ? value : []]
    if (field.type === 'number') {
      const raw = String(value ?? '').trim()
      if (!raw) return [field.name, null]
      if (!DECIMAL.test(raw) || !Number.isFinite(Number(raw))) { errors[field.name] = '请输入有效数字。'; return [field.name, null] }
      return [field.name, Number(raw)]
    }
    if (typeof value === 'string') return [field.name, value.trim() || null]
    return [field.name, value ?? null]
  }))
  Object.assign(errors, validateEntityUsageAndRoles(catalog.key, fields))
  return { fields, errors }
}

function urlView(catalogs: Catalog[]): View {
  const requested = new URLSearchParams(window.location.search).get('view') ?? new URLSearchParams(window.location.search).get('kind')
  if (requested === 'contacts' && catalogs.some(item => item.key === 'entities')) return 'entities'
  if (requested === 'skus' && catalogs.some(isUnifiedProduct)) return 'products'
  return requested && (ACTIVITY_VIEWS.has(requested) || catalogs.some((item) => item.key === requested)) ? requested : catalogs[0]?.key ?? 'groups'
}
type CatalogLocation = { query: string; statusScope: FolioStatusScope; sort: FolioSort | null; warehouseGroup?: string }
function catalogLocation(catalog: Catalog | undefined, records: FolioRecord[]): CatalogLocation {
  const params = new URLSearchParams(window.location.search)
  const status = params.get('status'); const field = params.get('sort'); const direction = params.get('order')
  const sortable = catalog ? folioTableColumns(catalog).some(column => column.key === field && column.key !== 'actions') : false
  const group = catalog?.key === 'locations' ? params.get('group') : null
  const warehouseGroup = group && records.some(record => record.kind === 'groups' && record.id === group) ? group : ''
  return { warehouseGroup, query: params.get('q') ?? '', statusScope: status === 'all' || status === 'inactive' ? status : 'active', sort: sortable && (direction === 'asc' || direction === 'desc') ? { field: field!, direction } : null }
}
function updateLocation(view: string, record?: string | null, mode: 'replace' | 'push' = 'replace', filters?: CatalogLocation, manualTab?: ManualDefaultTabKey) {
  const params = new URLSearchParams(window.location.search)
  params.set('view', view); params.delete('kind'); params.delete('action')
  for (const key of ['sourceApp', 'sourceTable', 'sourceId', 'sourceKind', 'formdeskTicket', 'formdeskOrigin', 'hostOrigin', 'hostTicket']) params.delete(key)
  if (view === 'manual') {
    params.set('manualTab', manualTab ?? urlManualTab())
    params.delete('record')
    params.delete('group')
    for (const key of ['q', 'status', 'sort', 'order']) params.delete(key)
  } else {
    params.delete('manualTab')
    if (record) params.set('record', record); else params.delete('record')
    if (view !== 'locations' || filters?.warehouseGroup === '') params.delete('group')
    else if (filters?.warehouseGroup) params.set('group', filters.warehouseGroup)
    if (filters) {
      for (const [key, value] of Object.entries({ q: filters.query, status: filters.statusScope === 'active' ? '' : filters.statusScope, sort: filters.sort?.field ?? '', order: filters.sort?.direction ?? '' })) { if (value) params.set(key, value); else params.delete(key) }
    }
  }
  const target = `${window.location.pathname}?${params}${window.location.hash}`
  if (target !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
    if (mode === 'push') window.history.pushState(window.history.state, '', target)
    else window.history.replaceState(window.history.state, '', target)
  }
}
function recordName(record: FolioRecord, catalog?: Catalog) {
  const value = record.fields[catalog?.nameField ?? '']
  return typeof value === 'string' && value.trim() ? value : '未命名资料'
}
function recordOptionLabel(record: FolioRecord, catalog: Catalog | undefined, catalogs: Catalog[], records: FolioRecord[]) {
  const name = recordName(record, catalog)
  if (record.kind === 'locations') {
    const groupCatalog = catalogs.find(item => item.key === 'groups')
    const groupIds = record.fields['所属集团']
    const groupNames = Array.isArray(groupIds) ? groupIds.flatMap(id => {
      const group = records.find(item => item.kind === 'groups' && item.id === id)
      return group ? [recordName(group, groupCatalog)] : []
    }) : []
    return [groupNames.join('、'), name, record.code ?? '待编号'].filter(Boolean).join(' · ')
  }
  if (catalog?.key !== 'skus') return name
  const productField = catalog.fields.find((field) => field.type === 'link' && field.target === 'products')
  const linkedProducts = productField ? record.fields[productField.name] : null
  const productId = Array.isArray(linkedProducts) && typeof linkedProducts[0] === 'string' ? linkedProducts[0] : null
  const product = productId ? records.find((item) => item.id === productId) : undefined
  const productCatalog = catalogs.find((item) => item.key === 'products')
  const productName = product ? recordName(product, productCatalog) : null
  return productName ? `${productName}，${name}` : name
}
function linkOptionLabel(record: FolioRecord, catalog: Catalog | undefined, catalogs: Catalog[], records: FolioRecord[]) {
  const label = recordOptionLabel(record, catalog, catalogs, records)
  return (record.kind === 'groups' || record.kind === 'entities') && record.code ? `${label} · ${record.code}` : label
}
function fieldText(value: unknown) { return Array.isArray(value) ? value.length ? value.map(String).slice(0, 2).join('；') + (value.length > 2 ? ` 等 ${value.length} 项` : '') : '—' : value == null || value === '' ? '—' : String(value) }
function quantityWithUnit(quantity: unknown, unit: unknown) { return quantity == null || quantity === '' ? '—' : `${fieldText(quantity)}${unit == null || unit === '' ? '' : ` ${fieldText(unit)}`}` }
function catalogFieldText(kind: string | undefined, field: string, value: unknown) {
  return fieldText(kind === 'locations' && field === '资料状态' ? canonicalFolioStatus(value) : value)
}
function isInactive(fields: Draft) { return canonicalFolioStatus(fields['资料状态']) === '归档' }
function editableFields(record: FolioRecord): Draft {
  const fields = structuredClone(record.fields)
  fields['资料状态'] = folioRecordStatus(record)
  return fields
}
function draftChanged(record: FolioRecord, draft: Draft) {
  const original = editableFields(record)
  return [...new Set([...Object.keys(original), ...Object.keys(draft)])]
    .some(key => JSON.stringify(original[key]) !== JSON.stringify(draft[key]))
}
function changeDraftField(catalog: Catalog | undefined, current: Draft, name: string, value: unknown): Draft {
  const next = applyEntityRoleLinkage(catalog?.key, current, name, value)
  const contentChanged = name === '计量单位' || name === '每包装净含量'
  const deriveWeight = catalog && contentChanged
    && (usesDerivedNetWeight(catalog, current['计量单位']) || (name === '计量单位' && usesDerivedNetWeight(catalog, value)))
  return deriveWeight ? { ...next, 每包装净重: null, 净重单位: null } : next
}
function syncStatusLabel(status: FolioRecord['syncStatus']) { return ({ pending: '待同步', synced: '已同步', conflict: '冲突', error: '异常', missing: '来源缺失', uncertain: '待确认' })[status] }
function sourceAppLabel(app: string) { return ({ formdesk: '制单', stoka: '计划', richer: '管理会计' })[app] ?? '业务应用' }
function sourceTableLabel(table: string) { return ({ customers: '客户', service_companies: '服务主体', upstream_companies: '上游主体', products: '产品', warehouses: '仓库', customer_groups: '往来集团', own_entities: '自有主体', parties: '往来主体' })[table] ?? '资料' }
function sourceFieldLabel(field: string) { return ({ name: '名称', shortName: '简称', officialName: '正式名称', aliasName: '别名', specification: '规格', customerName: '客户名称', productName: '产品名称', productFamily: '产品系列', warehouseName: '仓库名称', receiverAddress: '收货地址', region: '区域', taxId: '税号' })[field] ?? '资料字段' }
function syncTime(value: string | null | undefined) {
  const timeZone = 'Asia/Shanghai'
  const full = formatDateTime(value, { timeZone })
  const today = `${formatDate(new Date(), { timeZone })} `
  return full.startsWith(today) ? full.slice(today.length) : full
}

type SyncReadout = { label: string; value: string; detail: string; failed: boolean }
function successfulRun(status: string | null | undefined) { return status === 'completed' || status === 'success' || status === 'succeeded' }
function countSummary(counts: Bootstrap['sync']['counts']) {
  return `待同步 ${counts.pending ?? 0}，已同步 ${counts.synced ?? 0}，冲突 ${counts.conflict ?? 0}，异常 ${counts.error ?? 0}，来源缺失 ${counts.missing ?? 0}，待确认 ${counts.uncertain ?? 0}`
}
function sourceReadout(sync: Bootstrap['sync']): SyncReadout {
  if (!sync.configured) return { label: '飞书资料同步尚未配置', value: '未配置', detail: '飞书资料同步尚未配置。', failed: false }
  if (sync.running) return { label: '飞书资料同步正在运行', value: '运行中', detail: '飞书资料同步正在运行。', failed: false }
  if (sync.lastRun?.status === 'failed') return { label: '飞书资料同步失败', value: '失败', detail: '最近一次飞书资料同步失败，请重试。', failed: true }
  if (sync.lastRun && successfulRun(sync.lastRun.status)) {
    const time = syncTime(sync.lastRun.finishedAt)
    return { label: `飞书资料最近成功 ${time}`, value: time, detail: `飞书资料同步最近成功：${time}。`, failed: false }
  }
  return { label: '飞书资料同步尚无成功记录', value: '无记录', detail: sync.lastRun ? '飞书资料同步状态待确认。' : '飞书资料同步尚无成功记录。', failed: false }
}
function projectionReadout(projection: ProjectionStatus | null): SyncReadout {
  if (!projection) return { label: '应用资料更新状态未加载', value: '待确认', detail: '应用资料更新状态正在加载。', failed: false }
  if (!projection.configured) return { label: '应用资料更新尚未配置', value: '未配置', detail: '应用资料更新尚未配置。', failed: false }
  if (projection.running) return { label: '应用资料正在更新', value: '运行中', detail: '应用资料正在更新。', failed: false }
  if (projection.lastRun?.status === 'failed') return { label: '应用资料更新失败', value: '失败', detail: '最近一次应用资料更新失败，请核对同步状态。', failed: true }
  if (projection.lastRun && successfulRun(projection.lastRun.status)) {
    const time = syncTime(projection.lastRun.finishedAt)
    return { label: `应用资料更新最近成功 ${time}`, value: time, detail: `应用资料更新最近成功：${time}。`, failed: false }
  }
  return { label: '应用资料更新尚无成功记录', value: '无记录', detail: projection.lastRun ? '应用资料更新状态待确认。' : '应用资料更新尚无成功记录。', failed: false }
}

function FeishuSyncReadout({ sync, projection, detailsSuspended = false }: { sync: Bootstrap['sync']; projection: ProjectionStatus | null; detailsSuspended?: boolean }) {
  const source = sourceReadout(sync)
  const projectionState = projectionReadout(projection)
  const sourceDetail = `${source.detail} ${countSummary(sync.counts)}`
  const conflictCount = projection?.conflictCount ?? projection?.conflicts?.length ?? 0
  const projectionDetail = conflictCount ? `${projectionState.detail} 待处理冲突 ${conflictCount}。` : projectionState.detail
  return <SyncStatusBar label="同步状态读数">
    <span role="status"><SyncStatusReadout detailsSuspended={detailsSuspended} icon={<Server size={16} aria-hidden="true" />} label={projectionState.label} value={projectionState.value} detail={projectionDetail} tone={projectionState.failed ? 'danger' : 'default'} /></span>
    <span role="status"><SyncStatusReadout detailsSuspended={detailsSuspended} icon={<FeishuMark />} label={source.label} value={source.value} detail={sourceDetail} tone={source.failed ? 'danger' : 'default'} /></span>
  </SyncStatusBar>
}

export default function App() {
  const focusInvalidOnSave = useRef(false)
  const editorFormId = useId()
  const readonlyPreview = isReadOnlyPreviewActive()
  const [shellSnapshot] = useState(() => readShellSessionSnapshot())
  const [initialCachedBoot] = useState<Bootstrap | null>(() => {
    if (readonlyPreview) {
      folioBootstrapCache.clear()
      return null
    }
    const authUserId = shellSnapshot?.authUserId ?? readActiveShellAuthUserId()
    return authUserId ? folioBootstrapCache.read(authUserId) : null
  })
  const [boot, setBootState] = useState<Bootstrap | null>(initialCachedBoot); const [error, setError] = useState(''); const [authStatus, setAuthStatus] = useState<number | null>(null)
  const setBoot = useCallback((updater: Bootstrap | null | ((current: Bootstrap | null) => Bootstrap | null)) => {
    setBootState((current) => {
      const next = typeof updater === 'function' ? updater(current) : updater
      if (next && !readonlyPreview) {
        folioBootstrapCache.write(next, next.actor.authUserId)
      }
      return next
    })
  }, [readonlyPreview])
  const [conflictRecord, setConflictRecord] = useState<FolioRecord | null>(null)
  const corePgMode = boot?.masterDataMode === 'core-pg'
  const primaryMode = boot?.masterDataMode === 'primary'
  const readModelMode = boot?.masterDataMode === 'read-model' || boot?.masterDataMode === 'read-model-preview'
  const [legacyContactId, setLegacyContactId] = useState('')
  const [detailTab, setDetailTab] = useState('details')
  const [contactBusy, setContactBusy] = useState(false)
  const [view, setView] = useState<View>(() => (initialCachedBoot ? urlView(initialCachedBoot.catalogs) : 'groups'))
  const [manualTab, setManualTab] = useState<ManualDefaultTabKey>(urlManualTab)
  const [visitedViews, setVisitedViews] = useState<Set<View>>(() => new Set([initialCachedBoot ? urlView(initialCachedBoot.catalogs) : 'groups']))
  const effectiveVisitedViews = visitedViews.has(view) ? visitedViews : new Set([...visitedViews, view])
  if (!visitedViews.has(view)) {
    setVisitedViews(effectiveVisitedViews)
  }
  const [selected, setSelected] = useState<FolioRecord | null>(null); const [contractEditorModal, setContractEditorModal] = useState<{ open: boolean; contractId: string | null }>({ open: false, contractId: null }); const [contractDeleteDialog, setContractDeleteDialog] = useState<{ kind: 'blocked'; contract: { id: string; code: string; title: string }; blockers: ContractDeleteBlocker[] } | { kind: 'confirm'; contract: { id: string; code: string; title: string; version: number }; retentionDays: number } | null>(null); const [contractDeleteBusy, setContractDeleteBusy] = useState(false); const [subtypeModalOpen, setSubtypeModalOpen] = useState(false); const [draft, setDraft] = useState<Draft>({}); const [saving, setSaving] = useState(false); const [uploading, setUploading] = useState(false); const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({}); const [dirty, setDirty] = useState(false); const [contactsDirty, setContactsDirty] = useState(false); const [query, setQuery] = useState(''); const [statusScope, setStatusScope] = useState<FolioStatusScope>('active'); const [sort, setSort] = useState<FolioSort | null>(null)
  const [editingRow, setEditingRow] = useState(false)
  const [parkedDrafts, setParkedDrafts] = useState<Record<string, RowDraft>>({})
  const fillPreviousBatch = useRef<string[]>([])
  const [fillBaseline, setFillBaseline] = useState<Record<string, RowDraft | null>>({})
  const [batchIds, setBatchIds] = useState<string[]>([])
  const [batchSummary, setBatchSummary] = useState<{ kind: string; message: string } | null>(null)
  const hasParkedDrafts = Object.keys(parkedDrafts).length > 0
  const [focusedField, setFocusedField] = useState('')
  const [warehouseGroup, setWarehouseGroup] = useState('')
  const [previewTargetCanEdit, setPreviewTargetCanEdit] = useState(false)
  const hasCapability = (key: string) => boot?.actor.permissionKeys?.includes(key) ?? true
  const masterDataWritable = Boolean(boot?.actor.canEdit && !readModelMode && !readonlyPreview)
  const canCreateMasterData = masterDataWritable && hasCapability('records.create')
  const previewEntryAllowed = readonlyPreview && previewTargetCanEdit && !readModelMode
  const previewCanCreate = previewEntryAllowed && hasCapability('records.create')
  const previewCanSync = previewEntryAllowed && hasCapability('sync.run')
  const previewEntryTitle = '只读模拟中不可操作；该账号登录后可使用'
  const canEditMasterData = masterDataWritable && hasCapability(selected ? 'records.edit' : 'records.create')
  const [collapsed, setCollapsed] = useState(false); const [menuOpen, setMenuOpen] = useState(false); const [logoutError, setLogoutError] = useState(''); const [loggingOut, setLoggingOut] = useState(false); const [conflicts, setConflicts] = useState<SyncConflict[]>([]); const [uncertain, setUncertain] = useState<UncertainRecord | null>(null); const [projection, setProjection] = useState<ProjectionStatus | null>(null); const [projectionError, setProjectionError] = useState('')
  const [refreshingMasterData, setRefreshingMasterData] = useState(false)
  const [retryingProjection, setRetryingProjection] = useState(false)
  const taskBoot = useMemo(() => boot ? { ...boot, actor: { ...boot.actor, canEdit: masterDataWritable && (boot.actor.permissionKeys?.includes('tasks.manage') ?? true) && (boot.actor.permissionKeys?.includes('records.edit') ?? true) } } : null, [boot, masterDataWritable])
  const deletionNoticeAdapter = useMemo<DeletionNoticeAdapter>(() => ({ load: async (signal) => { const feed = await folioApi.deletionNotices(signal); return readModelMode ? { ...feed, canRestore: false } : feed }, markRead: (id) => folioApi.acknowledgeDeletionNotice(id), restore: async (id, version) => { if (!canEditMasterData) return; await folioApi.restoreDeletion(id, version) }, bindRestore: async (id, version, externalId) => { if (!canEditMasterData) return; await folioApi.restoreDeletionBinding(id, version, externalId) } }), [readModelMode, canEditMasterData])
  const [taskCounts, setTaskCounts] = useState<{ pending: number; unread: number } | null>(null)
  const [taskCountsError, setTaskCountsError] = useState(false)
  const taskCountRequest = useRef(0)
  const [handoffActive, setHandoffActive] = useState(false)
  const [returnToFormDeskId, setReturnToFormDeskId] = useState('')
  const formDeskDraft = useRef<ReturnType<typeof receiveFormDeskEntityDraft>>(null)
  useEffect(() => () => formDeskDraft.current?.dispose(), [])
  const initialLocationHandled = useRef(false)
  const sourceLookupRequest = useRef(0)
  const invalidateSourceLookup = useCallback(() => { sourceLookupRequest.current++ }, [])
  useEffect(() => invalidateSourceLookup, [invalidateSourceLookup])
  const { confirm, confirmDialog } = useConfirmDialog()
  const sessionExpired = useIdleSessionGuard({ checkSession: checkPassAuthSession, enabled: Boolean(boot?.actor.authUserId) && !loggingOut, passAuthKeepAlive: folioApi.refreshPassAuthSession, sessionExpiredEventName: FOLIO_SESSION_EXPIRED_EVENT })
  const [embedded] = useState(() => new URLSearchParams(window.location.search).get('embed') === '1')
  const [embedCreateMode] = useState(() => {
    const params = new URLSearchParams(window.location.search)
    return params.get('embed') === '1' && params.get('action') === 'create'
  })
  const embedCreateHandoff = useRef<ReturnType<typeof createEmbedCreateHandoff>>(null)
  const embedBodyRef = useRef<HTMLDivElement>(null)
  const embedFooterRef = useRef<HTMLDivElement>(null)
  const displayCatalogs = useMemo(() => boot?.catalogs.map(item =>
    item.key === 'locations' ? { ...item, label: '地点' } : item) ?? [], [boot?.catalogs])
  const folioPreloadItems = useMemo<ChunkPreloadItem[]>(() => {
    if (!boot) return []
    return [
      { key: 'tasks', load: loadFolioTasksPage, priority: 0 },
      { key: 'history', load: loadFolioHistoryPage, priority: 1 },
      { key: 'signing-assets', load: loadFolioSigningAssetsWorkspace, priority: 2 },
      { key: 'manual', load: loadFolioManualPage, priority: 2 },
      { key: '__catalog-editor__', load: loadCatalogEditorFields, priority: 2 },
      { key: '__contract-editor__', load: loadContractEditorModal, priority: 2 },
      { key: '__entity-contacts__', load: loadEntityContacts, priority: 2 },
      { key: '__folio-history-drawer__', load: loadFolioHistory, priority: 2 },
      { key: '__entity-stamps__', load: loadEntityStampsPanel, priority: 2 },
      { key: '__contract-fulfillment__', load: loadContractFulfillmentPanel, priority: 2 },
    ]
  }, [boot])
  const { getPreloadProps } = useIdleChunkPreload({
    enabled: Boolean(boot),
    activeKey: view,
    items: folioPreloadItems,
  })
  const catalog = displayCatalogs.find(item => item.key === (selected?.kind ?? view)) ?? (ACTIVITY_VIEWS.has(view) ? undefined : displayCatalogs[0])
  const [mobileEditor, setMobileEditor] = useState(() => window.matchMedia?.('(max-width: 1023px)').matches ?? false)
  useEffect(() => {
    const media = window.matchMedia?.('(max-width: 1023px)')
    if (!media) return
    const update = () => setMobileEditor(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const currentRecords = boot?.records
  useEffect(() => {
    if (!embedCreateMode) return
    const handoff = embedCreateHandoff.current
    if (!handoff) return
    const measure = () => {
      const bodyHeight = embedBodyRef.current?.getBoundingClientRect().height ?? 0
      const footerHeight = embedFooterRef.current?.getBoundingClientRect().height ?? 0
      const total = Math.ceil(bodyHeight + footerHeight)
      if (total > 0) handoff.notifyResize(total)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    if (embedBodyRef.current) observer.observe(embedBodyRef.current)
    if (embedFooterRef.current) observer.observe(embedFooterRef.current)
    return () => observer.disconnect()
  }, [embedCreateMode, boot, catalog, canCreateMasterData, error, draft, fieldErrors])
  useEffect(() => {
    if (!focusInvalidOnSave.current) return
    focusInvalidOnSave.current = false
    document.querySelector<HTMLElement>('.folio-editor [aria-invalid="true"]:not(:disabled), :is(.folio-row-edit, .folio-mobile-editor) [aria-invalid="true"]:not(:disabled)')?.focus({ preventScroll: true })
  }, [fieldErrors])
  useLayoutEffect(() => {
    if (!editingRow || focusedField === '所属集团') return
    if (!focusedField) {
      document.querySelector<HTMLElement>(':is(.folio-row-edit, .folio-mobile-editor) .folio-row-actions button')?.focus({ preventScroll: true })
      return
    }
    document.querySelector<HTMLElement>(':is(.folio-row-edit, .folio-mobile-editor) [data-focus-cell] :is(input:not(:disabled), button:not(:disabled), [role="button"][tabindex="0"])')?.focus({ preventScroll: true })
  }, [editingRow, focusedField, selected?.id, mobileEditor])
  useEffect(() => {
    if (!primaryMode) return
    let stopped = false
    let pending = false
    const refresh = async () => {
      if (pending || document.visibilityState === 'hidden') return
      pending = true
      try {
        const sync = await folioApi.sync()
        if (stopped) return
        setBoot(current => current ? { ...current, sync } : current)
        const receipts = new Map(sync.primary?.deliveries.filter(job => job.kind === 'locations' && job.target === 'backup' && job.state === 'succeeded')
          .map(job => [job.recordId, job.version]))
        const waiting = currentRecords?.filter(row => row.kind === 'locations' && !row.code && receipts.get(row.id) === row.version) ?? []
        const results = await Promise.allSettled(waiting.map(async row => {
          const { record } = await folioApi.record('locations', row.id)
          return record.kind === 'locations' && record.id === row.id && record.version >= row.version && record.code ? record : null
        }))
        if (stopped) return
        const numbered = new Map(results.flatMap(result =>
          result.status === 'fulfilled' && result.value ? [[result.value.id, result.value] as const] : []))
        if (!numbered.size) return
        setBoot(current => current ? { ...current, records: current.records.map(row =>
          !row.code && receipts.get(row.id) === row.version ? numbered.get(row.id) ?? row : row) } : current)
        // Number adoption is independent of the draft's optimistic editing version.
        setSelected(current => {
          const code = current && numbered.get(current.id)?.code
          return current && !current.code && code ? { ...current, code } : current
        })
      }
      catch { /* Keep last confirmed delivery evidence; manual send exposes request errors. */ }
      finally { pending = false }
    }
    const timer = window.setInterval(() => void refresh(), 5000)
    const resume = () => void refresh()
    window.addEventListener('focus', resume)
    return () => { stopped = true; window.clearInterval(timer); window.removeEventListener('focus', resume) }
  }, [primaryMode, currentRecords])
  const availableRecords = useMemo(() => boot?.records.filter((record) => record.availability !== 'archived' && record.availability !== 'deleted') ?? [], [boot])
  const warehouseTabs = useMemo(() => {
    if (view !== 'locations' || !boot) return []
    const groupCatalog = boot.catalogs.find(item => item.key === 'groups')
    const groups = boot.records.filter(record => record.kind === 'groups')
      .map(record => ({ value: record.id, label: recordName(record, groupCatalog) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
    return [{ value: '', label: '全部地点' }, ...groups]
  }, [boot, view])
  const activeWarehouseGroup = warehouseTabs.some(tab => tab.value === warehouseGroup) ? warehouseGroup : ''
  const records = useMemo(() => (boot?.records ?? []).filter(record => {
    if (record.kind !== view) return false
    const groupIds = record.fields['所属集团']
    return !activeWarehouseGroup || (Array.isArray(groupIds) && groupIds.includes(activeWarehouseGroup))
  }), [boot, view, activeWarehouseGroup])
  const catalogSortValue = useCallback((record: FolioRecord, field: string) => {
    if (field === 'code') return record.code ?? '待编号'
    if (field === 'sync') return primaryMode && record.kind === 'locations' && boot ? locationDeliveryLabel(record, boot.sync) : syncStatusLabel(record.syncStatus)
    if (field === 'product') return record.fields['所属产品']
    if (field === 'name' || field === catalog?.nameField) return recordOptionLabel(record, catalog, boot?.catalogs ?? [], boot?.records ?? [])
    if (field === 'net') return quantityWithUnit(record.fields['每包装净含量'], record.fields['计量单位'])
    if (field === 'pack') return record.fields['包装单位']
    if (field === 'weight') return quantityWithUnit(record.fields['每包装净重'], record.fields['净重单位'])
    if (field === 'status' || field === '资料状态') return folioRecordStatus(record)
    if (field === 'createdAt') return formatDateTime(record.createdAt, { timeZone: 'Asia/Shanghai', empty: '' })
    if (field === 'createdBy') return record.createdByDisplayName?.trim() || ''
    return record.fields[field]
  }, [boot, catalog, primaryMode])
  const visibleRecords = useMemo(() => {
    if (catalog?.key === 'locations') return records
    const filtered = records.filter(record => matchesStatusScope(record.fields, statusScope, record.availability)
      && matchesSearchQuery(query, record.code, recordOptionLabel(record, catalog, boot?.catalogs ?? [], boot?.records ?? []), record.fields['简称']))
    return sortFolioRows(filtered, sort, catalogSortValue)
  }, [boot, catalog, catalogSortValue, query, records, sort, statusScope])
  const loadTaskCounts = useCallback(async () => {
    if (isReadOnlyPreviewActive()) return
    const request = ++taskCountRequest.current
    try {
      const result = await folioApi.taskCounts()
      if (!result.counts || !Number.isSafeInteger(result.counts.pending) || result.counts.pending < 0 || !Number.isSafeInteger(result.counts.unread) || result.counts.unread < 0) throw new Error('Invalid task counts')
      if (request === taskCountRequest.current) { setTaskCounts(result.counts); setTaskCountsError(false) }
    } catch { if (request === taskCountRequest.current) setTaskCountsError(true) }
  }, [])
  useEffect(() => {
    if (!boot?.actor.authUserId || sessionExpired || readonlyPreview) return
    const refresh = () => { if (document.visibilityState !== 'hidden') void loadTaskCounts() }
    refresh()
    const timer = window.setInterval(refresh, 30_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    const sequence = taskCountRequest
    return () => { sequence.current++; window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [boot?.actor.authUserId, sessionExpired, loadTaskCounts, readonlyPreview])
  useEffect(() => {
    if (!boot) return
    const restore = () => {
      invalidateSourceLookup()
      if (dirty || contactsDirty || contactBusy || saving || uploading) { updateLocation(view, editingRow ? null : selected?.id, 'replace', { query, statusScope, sort, warehouseGroup: activeWarehouseGroup }); return }
      const next = urlView(boot.catalogs)
      const nextManualTab = urlManualTab()
      const id = new URLSearchParams(window.location.search).get('record')
      const record = id ? boot.records.find(item => item.id === id && boot.catalogs.some(catalog => catalog.key === item.kind)) : undefined
      const filters = catalogLocation(boot.catalogs.find(item => item.key === next), boot.records)
      setWarehouseGroup(filters.warehouseGroup ?? ''); setQuery(filters.query); setStatusScope(filters.statusScope); setSort(filters.sort); setManualTab(nextManualTab)
      updateLocation(next, record?.id, 'replace', filters, next === 'manual' ? nextManualTab : undefined)
      if (record?.kind === 'contracts') {
        setEditingRow(false); setView(next); setSelected(null); setDraft({}); setFieldErrors({}); setMenuOpen(false)
        setContractEditorModal({ open: true, contractId: record.id })
      } else {
        setContractEditorModal({ open: false, contractId: null })
        setEditingRow(false); setView(next); setSelected(record ?? null); setLegacyContactId(''); setDetailTab('details'); setDraft(record ? editableFields(record) : {}); setFieldErrors({}); setMenuOpen(false)
      }
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [boot, dirty, contactsDirty, contactBusy, saving, uploading, editingRow, selected?.id, view, query, statusScope, sort, activeWarehouseGroup, invalidateSourceLookup])
  async function load(options?: { background?: boolean }) {
    const background = Boolean(options?.background && initialCachedBoot)
    invalidateSourceLookup()
    if (!background) setError('')
    try {
      const data = await folioApi.bootstrap()
      setPreviewTargetCanEdit(data.actor.canEdit)
      setBoot(readonlyPreview ? { ...data, actor: { ...data.actor, canEdit: false } } : data)
      writeShellSessionSnapshot({ authUserId: data.actor.authUserId, displayName: data.actor.displayName, isPlatformAdmin: data.actor.isPlatformAdmin === true }, readonlyPreview)
      const isCorePg = data.masterDataMode === 'core-pg'
      setProjection(isCorePg ? null : (data.sync.projection ?? null))
      if (!background) setView(urlView(data.catalogs))
      setConflicts(isCorePg ? [] : (data.sync.conflicts ?? []))
      if (!isCorePg && !readonlyPreview && data.actor.isPlatformAdmin && data.sync.projection) void loadProjection()
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
        clearShellSessionSnapshot()
        clearAllSwrCaches()
        setBootState(null)
        setAuthStatus(cause.status)
      } else if (!background) {
        setError('资料加载失败，请重试。')
      }
    }
  }
  // The bootstrap request is intentionally made once when this application mounts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load({ background: Boolean(initialCachedBoot) }) }, [])
  useEffect(() => {
    const clear = () => {
      clearShellSessionSnapshot()
      clearAllSwrCaches()
    }
    window.addEventListener(FOLIO_SESSION_EXPIRED_EVENT, clear)
    return () => window.removeEventListener(FOLIO_SESSION_EXPIRED_EVENT, clear)
  }, [])
  useEffect(() => {
    if (!boot?.actor.authUserId || readonlyPreview || embedded || !isBackgroundPreloadAllowed()) return
    let cancelled = false
    const authUserId = boot.actor.authUserId
    const timer = window.setTimeout(() => {
      if (cancelled || !isBackgroundPreloadAllowed()) return
      if (view !== 'history' && !folioHistoryDefaultCache.isFresh(60_000, authUserId)) {
        void folioApi.allHistory({})
          .then((res) => {
            if (!cancelled && Array.isArray(res.changes)) {
              folioHistoryDefaultCache.write({ changes: res.changes, nextCursor: res.nextCursor }, authUserId)
            }
          })
          .catch(() => undefined)
      }
      if (view !== 'tasks' && !folioTasksDefaultCache.isFresh(60_000, authUserId)) {
        void taskApi.list({})
          .then((res) => {
            if (!cancelled && Array.isArray(res.tasks)) {
              folioTasksDefaultCache.write({ tasks: res.tasks, counts: res.counts, nextCursor: res.nextCursor }, authUserId)
            }
          })
          .catch(() => undefined)
      }
    }, 800)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [boot?.actor.authUserId, embedded, readonlyPreview, view])
  useUnsavedChangesGuard(dirty || contactsDirty || hasParkedDrafts)
  useEffect(() => {
    if (!returnToFormDeskId || dirty || saving) return
    const handoff = formDeskDraft.current
    formDeskDraft.current = null
    setHandoffActive(false)
    setReturnToFormDeskId('')
    handoff?.complete(returnToFormDeskId)
  }, [dirty, saving, returnToFormDeskId])
  useEffect(() => { if (!boot || initialLocationHandled.current) return; initialLocationHandled.current = true; const params = new URLSearchParams(window.location.search); const requestedView = params.get('view') ?? params.get('kind'); const resolvedView = urlView(boot.catalogs); const resolvedManualTab = urlManualTab(); const requested = params.get('record'); const filters = catalogLocation(boot.catalogs.find(item => item.key === resolvedView), boot.records); setWarehouseGroup(filters.warehouseGroup ?? ''); setQuery(filters.query); setStatusScope(filters.statusScope); setSort(filters.sort); setManualTab(resolvedManualTab); const sourceApp = params.get('sourceApp'); const sourceTable = params.get('sourceTable'); const sourceId = params.get('sourceId'); const sourceKind = params.get('sourceKind'); const action = params.get('action'); updateLocation(resolvedView, requested, 'replace', filters, resolvedView === 'manual' ? resolvedManualTab : undefined); if (requested && requestedView === 'contacts') {
      if (!hasCapability('contacts.view')) { updateLocation(resolvedView); return }
      const request = ++sourceLookupRequest.current
      void folioApi.contacts().then(({ contacts }) => {
        if (request !== sourceLookupRequest.current) return
        const contact = contacts.find(item => item.id === requested)
        const entity = boot.records.find(item => item.kind === 'entities' && item.id === contact?.entityId)
        if (entity && contact) { openRecord(entity, 'replace'); setLegacyContactId(contact.id); setDetailTab('contacts') }
        else { updateLocation(resolvedView); setError('未找到联系人所属主体。') }
      }).catch(() => {
        if (request === sourceLookupRequest.current) { updateLocation(resolvedView); setError('联系人定位失败，请重试。') }
      })
    } else if (requested) { const record = boot.records.find((item) => (item.id === requested || item.legacySkuRecordIds?.includes(requested)) && boot.catalogs.some((catalog) => catalog.key === item.kind)); if (record) openRecord(record, 'replace'); else updateLocation(resolvedView, null) } else if (sourceApp && sourceTable && sourceId) { const request = ++sourceLookupRequest.current; void folioApi.source(sourceApp, sourceTable, sourceId, sourceKind).then(({ record }) => { if (request !== sourceLookupRequest.current) return; setView(record.kind); updateLocation(record.kind, record.id); openRecord(record, 'replace') }).catch((cause: unknown) => { if (request === sourceLookupRequest.current) setError(cause instanceof ApiError && cause.status === 404 ? '未找到对应的资料记录。' : '资料定位失败，请重试。') }) } else if (action === 'create') {
      if (embedCreateMode) embedCreateHandoff.current = createEmbedCreateHandoff(params)
      if (canCreateMasterData) {
        const target = boot.catalogs.find((item) => item.key === resolvedView)
        if (target) {
          beginCreate(target, { params, group: filters.warehouseGroup ?? '', inline: embedCreateMode ? false : target.key === 'locations' })
          if (target.key === 'entities' && !embedCreateMode) {
            formDeskDraft.current = receiveFormDeskEntityDraft(params, (name, shortName) => setDraft(current => ({ ...current, 全名: current.全名 || name, 简称: current.简称 || shortName })))
            setHandoffActive(Boolean(formDeskDraft.current))
          }
        }
      }
    } else if (requestedView !== resolvedView) updateLocation(resolvedView) // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boot, invalidateSourceLookup])
  function openRecord(record: FolioRecord, mode: 'replace' | 'push' = 'push') {
    if (editingRow || saving || uploading || contactsDirty || contactBusy) return
    if (record.kind === 'contracts') {
      setError('')
      setConflictRecord(null)
      invalidateSourceLookup()
      setSelected(null)
      setDraft({})
      setFieldErrors({})
      setDirty(false)
      const nextView = ACTIVITY_VIEWS.has(view) ? view : record.kind
      const filters = mode === 'push' && nextView !== view
        ? { query: '', statusScope: 'active' as const, sort: null, warehouseGroup: '' }
        : undefined
      if (filters) {
        setQuery(filters.query)
        setStatusScope(filters.statusScope)
        setSort(filters.sort)
        setWarehouseGroup(filters.warehouseGroup)
      }
      setView(nextView)
      setContractEditorModal({ open: true, contractId: record.id })
      updateLocation(nextView, record.id, mode, filters)
      return
    }
    setContractEditorModal({ open: false, contractId: null })
    setLegacyContactId('')
    setDetailTab('details')
    setError('')
    setConflictRecord(null)
    invalidateSourceLookup()
    setSelected(record)
    setDraft(editableFields(record))
    setFieldErrors({})
    setDirty(false)
    const nextView = ACTIVITY_VIEWS.has(view) ? view : record.kind
    const filters = mode === 'push' && nextView !== view
      ? { query: '', statusScope: 'active' as const, sort: null, warehouseGroup: '' }
      : undefined
    if (filters) {
      setQuery(filters.query)
      setStatusScope(filters.statusScope)
      setSort(filters.sort)
      setWarehouseGroup(filters.warehouseGroup)
    }
    setView(nextView)
    updateLocation(nextView, record.id, mode, filters)
    if (record.kind !== 'locations') return
    const request = sourceLookupRequest.current
    void folioApi.record('locations', record.id).then(({ record: latest }) => {
      if (request !== sourceLookupRequest.current || latest.id !== record.id || latest.kind !== 'locations' || latest.version < record.version) return
      setBoot(current => current ? { ...current, records: current.records.map(row =>
        row.id === latest.id && row.version <= latest.version ? { ...latest, code: latest.code ?? row.code } : row) } : current)
      setSelected(current => current?.id === latest.id ? { ...latest, code: latest.code ?? current.code } : current)
      setDraft(editableFields(latest))
    }).catch(() => {
      if (request === sourceLookupRequest.current) setError('地点详情刷新失败，可重新打开查看最新资料。')
    })
  }
  function beginCreate(target: Catalog, { params = new URLSearchParams(), group = activeWarehouseGroup, inline = target.key === 'locations' } = {}) {
    if (!canCreateMasterData) return
    if (target.key === 'contracts') {
      setError('')
      setConflictRecord(null)
      invalidateSourceLookup()
      setEditingRow(false)
      setSelected(null)
      setDraft({})
      setFieldErrors({})
      setDirty(false)
      setView('contracts')
      setContractEditorModal({ open: true, contractId: null })
      updateLocation('contracts')
      return
    }
    setContractEditorModal({ open: false, contractId: null })
    setDetailTab('details')
    setEditingRow(inline)
    setFocusedField(isUnifiedProduct(target) ? '产品名称'
      : target.key === 'skus' ? '所属产品' : target.nameField)
    setError('')
    const fields = Object.fromEntries(target.fields.map(field => [field.name, emptyFor(field)]))
    if (Object.hasOwn(fields, '资料状态')) fields['资料状态'] = '正常'
    if (target.key === 'locations' && availableRecords.some(row => row.kind === 'groups' && row.id === group)) fields['所属集团'] = [group]
    const role = params.get('role')
    const usage = params.get('usage')
    const subRole = params.get('subRole')
    if (target.key === 'groups') {
      const mapped = role === '我方主体' ? '我方' : role
      if (mapped === '我方' || mapped === '客户' || mapped === '供应商') fields[FOLIO_ROLE_FIELD] = [mapped]
    }
    if (target.key === 'entities') {
      const nextRoles: string[] = []
      if (usage === '我方主体' || usage === '我方') nextRoles.push('我方')
      if (role) {
        const mapped = role === '我方主体' ? '我方' : role === '物流商' ? '供应商' : role
        if ((mapped === '我方' || mapped === '客户' || mapped === '供应商') && !nextRoles.includes(mapped)) {
          nextRoles.push(mapped)
        }
      }
      if (nextRoles.length > 0) fields[FOLIO_ROLE_FIELD] = nextRoles
      if (subRole) {
        fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = [subRole]
      } else if (role === '物流商') {
        fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = ['物流']
      } else if (nextRoles.includes('供应商')) {
        fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = ['货品']
      }
    }
    formDeskDraft.current?.dispose()
    formDeskDraft.current = null
    setHandoffActive(false)
    setConflictRecord(null)
    invalidateSourceLookup()
    setView(target.key)
    setSelected(null)
    setDraft(fields)
    setFieldErrors({})
    setDirty(false)
    updateLocation(target.key)
  }
  function createRecord() { if (!catalog || editingRow || saving || uploading) return; beginCreate(catalog, { inline: !mobileEditor }) }
  function editCatalogCell(record: FolioRecord, field: string) {
    if (saving || uploading || contactsDirty || contactBusy || !masterDataWritable || !hasCapability('records.edit')) return
    if (editingRow && !selected) return
    if (editingRow && selected?.id === record.id) {
      setFocusedField(field)
      return
    }
    const parked = parkedDrafts[record.id]
    setParkedDrafts(current => {
      const next = { ...current }
      delete next[record.id]
      if (editingRow && selected && draftChanged(selected, draft)) {
        next[selected.id] = { record: selected, fields: draft, errors: fieldErrors, error, conflict: conflictRecord }
      }
      return next
    })
    invalidateSourceLookup()
    setEditingRow(true)
    setFocusedField(field)
    setSelected(parked?.record ?? record)
    setDraft(parked?.fields ?? editableFields(record))
    setDirty(Boolean(parked))
    setError(parked?.error ?? '')
    setFieldErrors(parked?.errors ?? {})
    setConflictRecord(parked?.conflict ?? null)
  }
  function stageSelectDrafts(records: readonly FolioRecord[], field: CatalogField, value: string) {
    if (field.type !== 'select' || !field.options?.includes(value)) return
    stageFieldDrafts(records, field, value)
  }
  function stageFieldDrafts(records: readonly FolioRecord[], field: CatalogField, value: unknown, range = false) {
    if (!catalog || !masterDataWritable || !hasCapability('records.edit') || saving || uploading
      || (editingRow && !selected) || field.derived) return
    const eligible = records.filter(record => record.kind === catalog.key && !record.readonlyFields.includes(field.name)
      && !((field.name === '净重单位' || field.name === '每包装净重') && usesDerivedNetWeight(catalog,
        (record.id === selected?.id && editingRow ? draft : parkedDrafts[record.id]?.fields ?? record.fields)['计量单位'])))
    if (!eligible.length) return
    if (range) {
      fillPreviousBatch.current = batchIds
      setFillBaseline(Object.fromEntries(eligible.map(record => [record.id, parkedDrafts[record.id] ?? null])))
    }
    const active = editingRow && selected && eligible.some(record => record.id === selected.id) ? selected : null
    const activeDraft = active ? { record: active, fields: draft, errors: fieldErrors, error, conflict: conflictRecord } : null
    setParkedDrafts(current => {
      const next = { ...current }
      for (const record of eligible) {
        const previous = activeDraft?.record.id === record.id ? activeDraft : current[record.id] ?? { record, fields: editableFields(record), errors: {} }
        if (sameFillValue(field, previous.fields[field.name], value)) continue
        const fields = changeDraftField(catalog, previous.fields, field.name, value)
        const errors = { ...previous.errors }
        delete errors[field.name]
        if (range || draftChanged(previous.record, fields)) next[record.id] = { ...previous, fields, errors }
        else delete next[record.id]
      }
      return next
    })
    setBatchIds(current => [...new Set([...current, ...eligible.map(record => record.id)])])
    setBatchSummary(null)
    if (active && !sameFillValue(field, draft[field.name], value)) {
      setEditingRow(false)
      setSelected(null)
      setDraft({})
      setDirty(false)
      setError('')
      setFieldErrors({})
      setConflictRecord(null)
    }
  }
  function stageRangeFill(records: readonly FolioRecord[], field: CatalogField, value: unknown) {
    if (Object.keys(fillBaseline).length) return
    stageFieldDrafts(records, field, value, true)
  }
  function cancelRangeFill() {
    if (saving) return
    setParkedDrafts(current => {
      const next = { ...current }
      for (const [id, previous] of Object.entries(fillBaseline)) {
        if (previous) next[id] = previous
        else delete next[id]
      }
      return next
    })
    setBatchIds(current => current.filter(id => !Object.hasOwn(fillBaseline, id) || fillPreviousBatch.current.includes(id)))
    setFillBaseline({})
    setBatchSummary(null)
  }
  async function confirmCatalogChange(options: Parameters<typeof confirm>[0]) {
    const opener = document.activeElement
    const tableViewport = editingRow && opener instanceof HTMLElement ? opener.closest<HTMLElement>('.folio-table-wrap') : null
    tableViewport?.focus({ preventScroll: true })
    const confirmed = await confirm(options)
    if (!confirmed && tableViewport && opener instanceof HTMLElement && opener.isConnected && !opener.matches(':disabled')) {
      opener.focus({ preventScroll: true })
    }
    return confirmed
  }
  async function abandon() { if (saving || uploading || contactBusy) return false; if ((dirty || contactsDirty) && !(await confirmCatalogChange({ title: '放弃未保存修改', message: '当前修改尚未保存。', impact: ['放弃后，本次修改不会保留。'], confirmLabel: '放弃修改' }))) return false; formDeskDraft.current?.dispose(); formDeskDraft.current = null; setHandoffActive(false); invalidateSourceLookup(); if (editingRow && selected) setBatchIds(current => current.filter(id => id !== selected.id)); setEditingRow(false); setSelected(null); setDraft({}); setFieldErrors({}); setError(''); setDirty(false); setContactsDirty(false); updateLocation(view); if (embedCreateMode) embedCreateHandoff.current?.notifyClosed(); return true }
  async function chooseView(next: View) { if (!(await abandon())) return; setContactsDirty(false); setView(next); setWarehouseGroup(''); setQuery(''); setStatusScope('active'); setSort(null); setMenuOpen(false); updateLocation(next, null, 'push', { query: '', statusScope: 'active', sort: null, warehouseGroup: '' }, next === 'manual' ? manualTab : undefined) }
  function changeManualTab(nextTab: ManualDefaultTabKey) { setManualTab(nextTab); updateLocation('manual', null, 'replace', undefined, nextTab) }
  async function chooseWarehouseGroup(group: string) {
    if (group === activeWarehouseGroup || !(await abandon())) return
    setWarehouseGroup(group)
    updateLocation('locations', null, 'push', { query, statusScope, sort, warehouseGroup: group })
  }
  function changeCatalogLocation(filters: CatalogLocation) { invalidateSourceLookup(); setQuery(filters.query); setStatusScope(filters.statusScope); setSort(filters.sort); updateLocation(view, editingRow ? null : selected?.id, 'replace', { ...filters, warehouseGroup: filters.warehouseGroup ?? activeWarehouseGroup }) }
  function updateDraft(name: string, value: unknown) {
    if (!canEditMasterData) return
    if (selected?.kind === 'locations') invalidateSourceLookup()
    setDraft(current => changeDraftField(catalog, current, name, value))
    setFieldErrors(current => {
      const clearRole = shouldClearEntityRoleError(catalog?.key, name, value)
      if (!current[name] && (!clearRole || !current[FOLIO_SUPPLIER_SUBTYPE_FIELD])) return current
      const remaining = { ...current }
      delete remaining[name]
      if (clearRole) delete remaining[FOLIO_SUPPLIER_SUBTYPE_FIELD]
      return remaining
    })
    setDirty(true)
  }
  async function addFiles(field: CatalogField, files: File[]) { if (!canEditMasterData || !hasCapability('attachments.upload') || uploading) return; const uploaded: Attachment[] = []; setUploading(true); const id = toast('正在上传附件', 'loading', { durationMs: null }); try { for (const file of files) uploaded.push((await folioApi.upload(file)).attachment); setDraft((current) => ({ ...current, [field.name]: [...(current[field.name] as Attachment[] ?? []), ...uploaded] })); setFieldErrors(current => Object.fromEntries(Object.entries(current).filter(([name]) => name !== field.name))); setDirty(true); if (id) toast.update(id, '附件已上传', 'success') } catch { if (id) toast.update(id, '附件上传失败，请重试。', 'error') } finally { setUploading(false) } }
  async function assignCode() {
    if (!selected || !primaryMode || saving) return
    setSaving(true); setError('')
    try {
      const result = await folioApi.assignCode(selected.kind, selected.id, selected.version)
      setSelected(result.record)
      setBoot(current => current ? { ...current, records: current.records.map(row => row.id === result.record.id ? result.record : row) } : current)
      toast('资料编号已补齐', 'success')
    } catch { setError('补号未完成，请刷新资料后重试；已有编号不会被覆盖。') }
    finally { setSaving(false) }
  }
  async function updateExisting(record: FolioRecord, fields: Draft) {
    const confirmDeactivate = isInactive(fields) && !isInactive(record.fields)
    if (confirmDeactivate) {
      const { references } = await folioApi.impact(record.kind, record.id)
      if (references.length && !(await confirmCatalogChange({
        title: record.kind === 'locations' ? '确认归档地点' : '确认归档资料',
        message: `${record.code ?? '该资料'}仍被 ${references.length} 条记录引用。`,
        impact: references.slice(0, 5).map(row => `${row.code ? `${row.code} ` : ''}${row.label}`),
        confirmLabel: '确认归档',
        confirmMode: 'hold',
      }))) return null
    }
    return folioApi.update(record.kind, record.id, fields, record.version, confirmDeactivate)
  }
  async function saveBatch(ids: readonly string[]) {
    if (!catalog || !masterDataWritable || !hasCapability('records.edit') || saving || uploading || contactBusy || contactsDirty) return
    const entries = ids.flatMap(id => batchIds.includes(id) && parkedDrafts[id]?.record.kind === catalog.key ? [parkedDrafts[id]] : [])
    if (!entries.length) return
    setSaving(true)
    const saved = new Map<string, FolioRecord>()
    const reverted = new Set<string>()
    const retained = new Map<string, RowDraft>()
    let syncIncomplete = false
    try {
      for (const entry of entries) {
        const { record } = entry
        if (!draftChanged(record, entry.fields)) {
          reverted.add(record.id)
          continue
        }
        const { fields, errors } = normalizedFields(catalog, entry.fields)
        if (Object.keys(errors).length) {
          retained.set(record.id, { ...entry, errors, error: '请打开该行核对必填字段。' })
          continue
        }
        try {
          const result = await updateExisting(record, fields)
          if (!result) {
            retained.set(record.id, { ...entry, error: '归档未确认。' })
            continue
          }
          saved.set(record.id, result.record)
          syncIncomplete ||= !corePgMode && Boolean(result.projection && result.projection.status !== 'unconfigured' && (result.projection.status !== 'succeeded' || result.projection.conflicts))
        } catch (cause) {
          const error = cause instanceof ApiError && [400, 409].includes(cause.status) ? cause.message : '保存未完成，请重试。'
          retained.set(record.id, { ...entry, error })
        }
      }
      const completed = new Set([...saved.keys(), ...reverted])
      setParkedDrafts(current => {
        const next = { ...current, ...Object.fromEntries(retained) }
        for (const id of completed) delete next[id]
        return next
      })
      setBatchIds(current => current.filter(id => !completed.has(id)))
      setFillBaseline(current => Object.fromEntries(Object.entries(current).filter(([id]) => !completed.has(id))))
      setBoot(current => current ? { ...current, records: current.records.map(record => saved.get(record.id) ?? record) } : current)
      const message = `已保存 ${saved.size} 条${reverted.size ? `，${reverted.size} 条已恢复原值` : ''}${retained.size ? `，${retained.size} 条草稿待重试` : ''}。${syncIncomplete ? '部分资料的应用同步尚未完成。' : ''}`
      setBatchSummary({ kind: catalog.key, message })
      if (saved.size) {
        invalidateSourceLookup()
        void loadTaskCounts()
        if (primaryMode) void folioApi.sync().then(sync => setBoot(current => current ? { ...current, sync } : current)).catch(() => {})
      }
    } finally {
      setSaving(false)
    }
  }
  async function save() {
    if (!canEditMasterData || !catalog || saving || uploading || contactsDirty || contactBusy || duplicateEntity) return
    const { fields, errors } = normalizedFields(catalog, draft)
    focusInvalidOnSave.current = Object.keys(errors).length > 0
    setFieldErrors(errors)
    if (focusInvalidOnSave.current) {
      if (editingRow && selected) setFocusedField(Object.keys(errors)[0])
      return
    }
    if (selected?.kind === 'locations') invalidateSourceLookup()
    setSaving(true)
    setError('')
    try {
      const result = selected
        ? await updateExisting(selected, fields)
        : await folioApi.create(catalog.key, fields)
      if (!result) return
      const saved = result.record
      setBoot(current => current ? { ...current, records: [saved, ...current.records.filter(item => item.id !== saved.id)] } : current)
      invalidateSourceLookup()
      if ('recovered' in result && result.recovered) {
        setSelected(saved)
        setDirty(true)
        setError('上次新增已保存。当前填写内容已保留，请再次保存以更新这条资料。')
        return
      }
      setBatchIds(current => current.filter(id => id !== saved.id))
      setEditingRow(false)
      setSelected(editingRow ? null : saved)
      setDraft(editingRow ? {} : editableFields(saved))
      setFieldErrors({})
      setDirty(false)
      if (embedCreateMode && embedCreateHandoff.current) {
        embedCreateHandoff.current.notifyCreated(saved)
        return
      }
      if (saved.kind === 'entities' && formDeskDraft.current) {
        if (formDeskDraft.current.canReturn(saved)) setReturnToFormDeskId(saved.id)
        else { setError('主体已保存，但暂不可选用。请核对角色、供应商细分和资料状态。'); return }
      }
      updateLocation(ACTIVITY_VIEWS.has(view) ? view : catalog.key, editingRow ? null : saved.id)
      void loadTaskCounts()
      if (primaryMode) void folioApi.sync().then(sync => setBoot(current => current ? { ...current, sync } : current)).catch(() => {})
      const projectionIncomplete = !corePgMode && Boolean(result.projection && result.projection.status !== 'unconfigured' && (result.projection.status !== 'succeeded' || result.projection.conflicts))
      toast(projectionIncomplete ? '资料已保存，应用同步未完成，请查看同步状态。' : '资料已保存', projectionIncomplete ? 'error' : 'success')
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409 && selected) {
        const editorEpoch = sourceLookupRequest.current
        const { id, kind, version } = selected
        void folioApi.record(kind, id).then(({ record: latest }) => {
          if (editorEpoch !== sourceLookupRequest.current || latest.id !== id || latest.kind !== kind || latest.version <= version) return
          setConflictRecord(latest)
          if (editingRow) setError('资料已被其他操作更新。请核对当前填写内容，取消后重新打开该行。')
          setBoot(current => current ? { ...current, records: current.records.map(row =>
            row.id === id && row.version <= latest.version ? latest : row) } : current)
        }).catch(() => {})
      }
      setError(cause instanceof ApiError
        ? cause.status === 400 || cause.status === 409 ? cause.message : '保存失败，请检查输入后重试。'
        : '无法确认保存结果，请保留填写内容并重试；同一次新增不会重复创建。')
    } finally { setSaving(false) }
  }
  async function loadProjection() { if (readonlyPreview) return; try { setProjectionError(''); const [status, conflicts] = await Promise.all([folioApi.projection(), folioApi.projectionConflicts()]); setProjection({ ...status, conflicts: conflicts.conflicts }) } catch (cause) { setProjection(null); if (!(cause instanceof ApiError && cause.status === 503)) setProjectionError('应用同步状态加载失败。') } }
  async function runSync() { if (readonlyPreview || refreshingMasterData) return; setRefreshingMasterData(true); const id = toast(readModelMode ? '正在刷新主档' : '正在同步资料', 'loading', { durationMs: null }); let received = false; try { const result = readModelMode ? await folioApi.runReadModel() : await folioApi.runSync(); received = true; const reported = result.running ? await folioApi.sync() : result; const refreshed = await folioApi.bootstrap(); const status = refreshed.sync; setConflicts(status.conflicts); setBoot(refreshed); void loadTaskCounts(); setProjection(status.projection ?? null); if (refreshed.actor.isPlatformAdmin && status.projection) void loadProjection(); if (id) toast.update(id, primaryMode && status.primary?.deliveries.some(job => job.state === 'failed') ? '发送未完成，请查看资料发送状态。' : status.lastRun?.status === 'failed' ? '同步失败，请重试。' : reported.running || status.running ? '同步仍在进行，请稍后刷新。' : status.counts.conflict || status.counts.missing || status.counts.uncertain ? '同步完成，仍有待处理资料。' : primaryMode ? '资料更新已发送' : readModelMode ? '主档已刷新' : '同步完成', status.lastRun?.status === 'failed' || primaryMode && status.primary?.deliveries.some(job => job.state === 'failed') ? 'error' : 'success') } catch { if (id) toast.update(id, received ? '同步结果已返回，但资料刷新失败，请刷新后查看。' : readModelMode ? '主档刷新失败，请重试。' : '同步未完成，请重试。', 'error') } finally { setRefreshingMasterData(false) } }
  async function resolve(conflict: SyncConflict, choice: 'local' | 'external') { if (!canEditMasterData) return; try { const result = await folioApi.resolveConflict(conflict.id, conflict.version, choice); setConflicts(result.sync?.conflicts ?? conflicts.filter((item) => item.id !== conflict.id)); toast('冲突已处理', 'success'); void loadTaskCounts(); void load() } catch (cause) { setError(cause instanceof ApiError && cause.status === 409 ? '该冲突已发生变化，请刷新后重试。' : '冲突处理失败，请重试。') } }
  async function resolveUncertain(externalId: string) { if (!canEditMasterData || !uncertain) return; try { await folioApi.resolveUncertain(uncertain.record.id, uncertain.record.version, externalId); setUncertain(null); void load() } catch { setError('核对结果保存失败，请重试。') } }
  async function resolveProjection(conflict: NonNullable<ProjectionStatus>['conflicts'][number], choice: 'folio' | 'source') { if (!canEditMasterData) return; try { await folioApi.resolveProjectionConflict(conflict, choice); toast(choice === 'folio' ? '已采用 Folio 当前值' : '已采用来源当前值', 'success'); await Promise.all([loadProjection(), load()]) } catch (cause) { setProjectionError(cause instanceof ApiError && cause.status === 409 ? '该冲突已发生变化，请刷新后重试。' : '应用同步冲突处理失败，请重试。') } }
  async function retryProjection() { if (readonlyPreview || !readModelMode || !boot?.actor.isPlatformAdmin || retryingProjection) return; setRetryingProjection(true); try { await folioApi.retryReadModelProjection(); await load(); await loadProjection() } catch { setProjectionError('应用同步重试失败，请重试。') } finally { setRetryingProjection(false) } }
  function referenceValue(field: CatalogField, value: unknown) {
    if (field.type === 'attachment') return Array.isArray(value) && value.length > 0 ? `${value.length} 个附件` : '—'
    if (field.type !== 'link' || !Array.isArray(value)) return fieldText(value)
    const catalogs = boot?.catalogs ?? []
    const records = boot?.records ?? []
    const target = catalogs.find(item => item.key === field.target)
    const labels = value.map(id => {
      const record = records.find(item => item.id === id && item.kind === field.target)
      return record ? linkOptionLabel(record, target, catalogs, records) : '关联资料已失效'
    })
    return fieldText(labels)
  }
  async function logout() { setLoggingOut(true); setLogoutError(''); try { await folioApi.logout(); clearShellSessionSnapshot(); clearAllSwrCaches(); notifySessionRevoked(); window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.folio}`) } catch { setLogoutError('退出失败，请重试。') } finally { setLoggingOut(false) } }
  const renderShellHost = (authUserId: string | null, disabled: boolean, children: import('react').ReactNode) => (
    <AccountThemeProvider toastEventName="folio:toast" authUserId={authUserId}>
      <FolioTableViewSyncProvider
        authUserId={authUserId}
        userLabel={boot?.actor.displayName || shellSnapshot?.displayName || undefined}
        toastEventName={TOAST_EVENT}
      >
        <FeishuSettingsProvider key={authUserId ?? 'anonymous'} disabled={disabled}>
          {children}
        </FeishuSettingsProvider>
      </FolioTableViewSyncProvider>
    </AccountThemeProvider>
  )
  if (!boot && !error && !authStatus && (!shellSnapshot || embedded || embedCreateMode)) return <FullscreenState loading><LoadingState message="资料正在加载" /></FullscreenState>
  if (!boot && !error && !authStatus && shellSnapshot) {
    return renderShellHost(
      shellSnapshot.authUserId,
      true,
      <AppShell
        appSwitchOptions={APP_SWITCH_OPTIONS}
        brand={appBrandFor('folio')}
        collapsed={collapsed}
        footer={
          <SidebarUserMenu
            userIdentity={{ displayName: shellSnapshot.displayName, role: shellSnapshot.isPlatformAdmin ? '管理员' : '普通用户' }}
          >
            <SidebarUserMenuAction disabled icon={<LogOut size={15} />} label="退出登录" onClick={() => undefined} />
          </SidebarUserMenu>
        }
        mobile={{ menuOpen: false, onToggleMenu: () => undefined, menu: null }}
        nav={<nav aria-label="资料类别" className="folio-nav nav-list" />}
        onToggleCollapsed={() => setCollapsed((value) => !value)}
        version={getAppReleaseVersion('folio')}
      >
        <LoadingState variant="page" message="资料正在加载" />
      </AppShell>,
    )
  }
  if (authStatus === 401) return <PassAuthRedirectScreen eyebrow={appBrandFor('folio').subtitle} module="folio" />
  if (authStatus === 403) return <AccessDeniedScreen eyebrow={appBrandFor('folio').subtitle} heading="尚未开通 Folio 访问权限" message="请联系系统管理员在 PassAuth（账号）开通 Folio（资料）访问权限。" />
  if (!boot) return <FullscreenState><ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /></FullscreenState>
  const navigation = (mobile: boolean) => <nav aria-label="资料类别" className="folio-nav nav-list">{displayCatalogs.map((item) => {
    const Icon = CATALOG_ICONS[item.key as keyof typeof CATALOG_ICONS] ?? Files
    const active = view === item.key
    const className = mobile ? `mobile-menu__item${active ? ' mobile-menu__item--active' : ''}` : `nav-item${active ? ' nav-item--active' : ''}`
    return <button aria-current={active ? 'page' : undefined} className={className} disabled={saving || uploading} key={item.key} title={item.label} type="button" {...(!mobile ? getPreloadProps(item.key) : undefined)} onClick={() => void chooseView(item.key)}><Icon aria-hidden="true" size={16} /><span className="nav-item__label">{item.label}</span></button>
  })}{[{ key: 'signing-assets', label: '印章与签名', Icon: Stamp }, { key: 'history', label: '变更记录', Icon: History }, { key: 'tasks', label: '待处理事项', Icon: ListTodo }].map(({ key, label, Icon }) => {
    const active = view === key
    const className = mobile ? `mobile-menu__item${active ? ' mobile-menu__item--active' : ''}` : `nav-item${active ? ' nav-item--active' : ''}`
    return <button aria-current={active ? 'page' : undefined} className={className} disabled={saving || uploading} key={key} title={key === 'tasks' && taskCountsError ? '待处理事项，数量暂未更新' : label} type="button" {...(!mobile ? getPreloadProps(key) : undefined)} onClick={() => void chooseView(key)}><Icon aria-hidden="true" size={16} /><span className="nav-item__label">{label}</span>{key === 'tasks' && taskCounts ? <PendingCountBadge count={taskCounts.pending} label="事项" /> : null}</button>
  })}{!mobile ? <div aria-hidden="true" className="folio-nav__manual-divider" /> : null}<button aria-current={view === 'manual' ? 'page' : undefined} className={mobile ? `mobile-menu__item${view === 'manual' ? ' mobile-menu__item--active' : ''}` : `nav-item${view === 'manual' ? ' nav-item--active' : ''}`} disabled={saving || uploading} key="manual" title="操作指南" type="button" {...(!mobile ? getPreloadProps('manual') : undefined)} onClick={() => void chooseView('manual')}><BookOpen aria-hidden="true" size={16} /><span className="nav-item__label">操作指南</span></button></nav>

  const editorLabel = catalog?.label
  const editorOpen = contractEditorModal.open || (Boolean(catalog) && (selected !== null || Object.keys(draft).length > 0))
  const catalogCell = (record: FolioRecord, columnKey: string) => {
    if (columnKey === 'code') return record.code ?? '待编号'
    if (record.kind === 'contracts') {
      if (columnKey === '合同名称') {
        return recordName(record, catalog)
      }
      if (columnKey === '合同到期日') {
        const eff = typeof record.fields['约定生效日'] === 'string' ? record.fields['约定生效日'] : ''
        const exp = typeof record.fields['合同到期日'] === 'string' ? record.fields['合同到期日'] : ''
        if (eff && exp) return `${eff} ~ ${exp}`
        return exp || eff || '—'
      }
      if (columnKey === '合同原件') {
        const files = record.fields['合同原件']
        return Array.isArray(files) && files.length > 0 ? `${files.length} 份` : '待补件'
      }
      if (columnKey === 'createdAt') return formatDateTime(record.createdAt, { timeZone: 'Asia/Shanghai' })
      if (columnKey === 'createdBy') return record.createdByDisplayName?.trim() || '—'
    }
    if (columnKey === 'sync') {
      if (primaryMode && record.kind === 'locations') return locationDeliveryLabel(record, boot.sync)
      return primaryMode ? '已保存' : syncStatusLabel(record.syncStatus)
    }
    if (columnKey === 'product') return referenceValue(catalog?.fields.find((field) => field.name === '所属产品') ?? { name: '所属产品', type: 'link', target: 'products' }, record.fields['所属产品'])
    if (columnKey === 'name') return recordOptionLabel(record, catalog, boot.catalogs, boot.records)
    if (columnKey === 'net') return quantityWithUnit(record.fields['每包装净含量'], record.fields['计量单位'])
    if (columnKey === 'pack') return fieldText(record.fields['包装单位'])
    if (columnKey === 'weight') return quantityWithUnit(record.fields['每包装净重'], record.fields['净重单位'])
    if (columnKey === 'status' || columnKey === '资料状态') return folioRecordStatus(record)
    const field = catalog?.fields.find((item) => item.name === columnKey)
    if (!field || !catalog) return '—'
    if (record.kind === 'locations' && field.name === catalog.nameField) return recordName(record, catalog)
    return field.name === catalog.nameField ? recordOptionLabel(record, catalog, boot.catalogs, boot.records) : referenceValue(field, record.fields[field.name])
  }
  const canEditContracts = masterDataWritable && hasCapability('records.edit')

  async function requestContractDelete(target: { id: string; code: string; title: string; version: number }) {
    if (!canEditContracts || contractDeleteBusy) return
    setContractDeleteBusy(true)
    try {
      const check = await folioApi.checkContractDelete(target.id)
      if (!check.deletable) {
        setContractDeleteDialog({
          kind: 'blocked',
          contract: { id: check.contract.id, code: check.contract.code, title: check.contract.title },
          blockers: check.blockers,
        })
      } else {
        setContractDeleteDialog({
          kind: 'confirm',
          contract: { id: check.contract.id, code: check.contract.code, title: check.contract.title, version: target.version },
          retentionDays: check.retentionDays,
        })
      }
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : '检查合同引用失败，请稍后重试', 'error')
    } finally {
      setContractDeleteBusy(false)
    }
  }

  async function confirmContractDelete() {
    if (!contractDeleteDialog || contractDeleteDialog.kind !== 'confirm' || contractDeleteBusy) return
    setContractDeleteBusy(true)
    try {
      const target = contractDeleteDialog.contract
      await folioApi.deleteContract(target.id, target.version)
      setContractDeleteDialog(null)
      if (contractEditorModal.open && contractEditorModal.contractId === target.id) {
        setContractEditorModal({ open: false, contractId: null })
      }
      toast(`已将合同 ${target.code} 移入「已删除」回收站（30 天内可恢复）`, 'success')
      void load()
      void loadTaskCounts()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : '删除合同失败，请稍后重试', 'error')
    } finally {
      setContractDeleteBusy(false)
    }
  }

  async function requestContractRestore(target: { id: string; code: string; title: string }) {
    if (!canEditContracts || contractDeleteBusy) return
    setContractDeleteBusy(true)
    try {
      await folioApi.restoreContract(target.id)
      if (contractEditorModal.open && contractEditorModal.contractId === target.id) {
        setContractEditorModal({ open: false, contractId: null })
      }
      toast(`已恢复合同 ${target.code}`, 'success')
      void load()
      void loadTaskCounts()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : '恢复合同失败，请稍后重试', 'error')
    } finally {
      setContractDeleteBusy(false)
    }
  }

  async function requestContractPurge(target: { id: string; code: string; title: string }) {
    if (!canEditContracts || contractDeleteBusy) return
    const ok = await confirm({
      title: '确认立即彻底删除合同',
      message: `确定立即彻底删除合同「${target.code} · ${target.title}」吗？`,
      impact: ['删除后将立即从数据库与附件中物理移除，无法通过回收站恢复。'],
      confirmLabel: '确认彻底删除',
      confirmVariant: 'danger',
      confirmMode: 'hold',
    })
    if (!ok) return
    setContractDeleteBusy(true)
    try {
      await folioApi.purgeContract(target.id)
      if (contractEditorModal.open && contractEditorModal.contractId === target.id) {
        setContractEditorModal({ open: false, contractId: null })
      }
      toast(`已彻底删除合同 ${target.code}`, 'success')
      void load()
      void loadTaskCounts()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : '彻底删除合同失败，请稍后重试', 'error')
    } finally {
      setContractDeleteBusy(false)
    }
  }

  async function requestEmptyContractRecycleBin() {
    if (!canEditContracts || contractDeleteBusy) return
    const deletedRows = visibleRecords.filter((r) => r.availability === 'deleted')
    if (deletedRows.length === 0) return
    const previewCodes = deletedRows.slice(0, 3).map((r) => r.code ?? r.id).join('、')
    const ok = await confirm({
      title: '确认清空合同回收站',
      message: `确定立即彻底清空回收站内的 ${deletedRows.length} 份已删除合同（含 ${previewCodes}${deletedRows.length > 3 ? ' 等' : ''}）吗？`,
      impact: ['清空后将立即从数据库与附件中物理移除，无法恢复。'],
      confirmLabel: `确认清空 ${deletedRows.length} 份`,
      confirmVariant: 'danger',
      confirmMode: 'hold',
    })
    if (!ok) return
    setContractDeleteBusy(true)
    try {
      const res = await folioApi.purgeContractRecycleBin()
      toast(
        res.skippedBlocked > 0
          ? `已彻底清理 ${res.purged} 份合同，另有 ${res.skippedBlocked} 份仍有关联未删除单据已跳过`
          : `已彻底清空 ${res.purged} 份已删除合同`,
        'success',
      )
      void load()
      void loadTaskCounts()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : '清空回收站失败，请稍后重试', 'error')
    } finally {
      setContractDeleteBusy(false)
    }
  }

  const tableProps = catalog && ({
    catalog, query, sort, statusScope,
    readGroupingDefault: hasCapability('records.view') && !readonlyPreview,
    canSaveGroupingDefault: masterDataWritable && hasCapability('records.edit'),
    onEditCell: catalog.key !== 'contracts' && masterDataWritable && hasCapability('records.edit') ? editCatalogCell : undefined,
    openActionLabel: catalog.key === 'contracts' ? (canEditContracts ? '编辑' : '查看') : undefined,
    onRestoreRecord: catalog.key === 'contracts' && canEditContracts
      ? (record: FolioRecord) => {
          void requestContractRestore({
            id: record.id,
            code: record.code ?? record.id,
            title: String(record.fields['合同名称'] ?? record.code ?? ''),
          })
        }
      : undefined,
    onPurgeRecord: catalog.key === 'contracts' && canEditContracts
      ? (record: FolioRecord) => {
          void requestContractPurge({
            id: record.id,
            code: record.code ?? record.id,
            title: String(record.fields['合同名称'] ?? record.code ?? ''),
          })
        }
      : undefined,
    rowContextMenu: catalog.key === 'contracts'
      ? {
          label: (record: FolioRecord) => `合同操作 · ${record.code ?? record.id}`,
          items: (record: FolioRecord) => {
            const title = String(record.fields['合同名称'] ?? record.code ?? '')
            const code = record.code ?? record.id
            if (record.availability === 'deleted') {
              return [
                {
                  key: 'view',
                  label: '查看详情',
                  onSelect: () => openRecord(record),
                },
                ...(canEditContracts
                  ? [
                      {
                        key: 'restore',
                        label: '恢复合同',
                        icon: <RotateCcw size={14} aria-hidden="true" />,
                        onSelect: () => { void requestContractRestore({ id: record.id, code, title }) },
                      },
                      {
                        key: 'purge',
                        label: '立即彻底删除',
                        variant: 'danger' as const,
                        icon: <Trash2 size={14} aria-hidden="true" />,
                        onSelect: () => { void requestContractPurge({ id: record.id, code, title }) },
                      },
                    ]
                  : []),
              ]
            }
            return [
              {
                key: 'open',
                label: canEditContracts ? '编辑合同' : '查看合同',
                onSelect: () => openRecord(record),
              },
              ...(canEditContracts
                ? [{
                    key: 'delete',
                    label: '删除合同',
                    variant: 'danger' as const,
                    icon: <Trash2 size={14} aria-hidden="true" />,
                    onSelect: () => { void requestContractDelete({ id: record.id, code, title, version: record.version }) },
                  }]
                : []),
            ]
          },
        }
      : undefined,
    disabled: saving || uploading || contractDeleteBusy,
    ...(catalog.key !== 'skus' && catalog.key !== 'contracts' && masterDataWritable && hasCapability('records.edit') ? {
      onStageSelect: stageSelectDrafts,
      onStageRange: stageRangeFill,
      onCancelRange: cancelRangeFill,
      rangeDraftIds: Object.keys(fillBaseline),
      pendingDraftIds: Object.keys(parkedDrafts),
      batchDraftIds: batchIds.filter(id => Object.hasOwn(parkedDrafts, id)),
      failedDraftIds: Object.entries(parkedDrafts).filter(([, entry]) => entry.error).map(([id]) => id),
      onSaveBatch: saveBatch,
      batchSummary: batchSummary?.kind === catalog.key ? batchSummary.message : undefined,
      parkedFields: Object.fromEntries(Object.entries(parkedDrafts).map(([id, entry]) => [id, entry.fields])),
      parkedUnits: Object.fromEntries(Object.entries(parkedDrafts).map(([id, entry]) => [id, entry.fields['计量单位']])),
    } : {}),
    onOpen: openRecord,
    onQueryChange: query => changeCatalogLocation({ query, statusScope, sort }),
    onSort: field => changeCatalogLocation({ query, statusScope, sort: nextFolioSort(sort, field) }),
    onStatusScopeChange: statusScope => changeCatalogLocation({ query, statusScope, sort }),
    scoped: Boolean(activeWarehouseGroup),
    filterSource: records,
    renderLinks: (record, field, disabled) => {
      const ids = record.fields[field.name]
      if (!Array.isArray(ids) || ids.length === 0) return null
      const target = boot.catalogs.find(item => item.key === field.target)
      return [...new Set(ids)].map(id => {
        const linked = target && boot.records.find(item => item.kind === target.key && item.id === id)
        if (!linked) return <FolioCellText key={String(id)} value="关联资料已失效" />
        const label = linkOptionLabel(linked, target, boot.catalogs, boot.records)
        return <button key={linked.id} type="button" className="folio-cell-action folio-code-action folio-reference-link"
          disabled={disabled} aria-label={`查看关联资料 · ${label}`} title={label} onClick={() => openRecord(linked)}>{label}</button>
      })
    },
    linkedLabel: (kind, id) => {
      const linked = boot.records.find(record => record.kind === kind && record.id === id)
      return linked ? recordName(linked, boot.catalogs.find(item => item.key === kind)) : '关联资料已失效'
    },
    onResetFilters: () => {
      setWarehouseGroup('')
      changeCatalogLocation({ query: '', statusScope: 'active', sort, warehouseGroup: '' })
    },
    toolbarFilters: catalog.key === 'locations' ? (
      <ChoiceSelectControl
        label="地点集团"
        ariaLabel="按集团筛选地点"
        allLabel="全部地点"
        selectedValues={activeWarehouseGroup ? [activeWarehouseGroup] : []}
        options={warehouseTabs.filter(tab => tab.value !== '')}
        onSelectedValuesChange={values => void chooseWarehouseGroup(values[0] ?? '')}
      />
    ) : null,
    extraActiveFilters: catalog.key === 'locations' && activeWarehouseGroup ? [{
      key: 'warehouseGroup',
      label: '地点集团',
      value: warehouseTabs.find(tab => tab.value === activeWarehouseGroup)?.label ?? '',
      onRemove: () => void chooseWarehouseGroup(''),
    }] : undefined,
    toolbarActions: (
      <>
        {catalog.key === 'contracts' && statusScope === 'deleted' && canEditContracts && visibleRecords.some((r) => r.availability === 'deleted') ? (
          <Button
            icon={<Trash2 size={15} />}
            variant="danger"
            disabled={saving || uploading || contractDeleteBusy}
            onClick={() => void requestEmptyContractRecycleBin()}
          >
            清空回收站
          </Button>
        ) : null}
        {canCreateMasterData || previewCanCreate ? (
          <Button
            icon={<Plus size={16} />}
            variant="primary"
            disabled={previewCanCreate || editingRow || saving || uploading}
            title={previewCanCreate ? previewEntryTitle : undefined}
            onClick={createRecord}
          >
            新建{catalog.label}
          </Button>
        ) : null}
      </>
    ),
    renderCell: (record, columnKey) => (columnKey === FOLIO_ROLE_FIELD || columnKey === FOLIO_SUPPLIER_SUBTYPE_FIELD) && Array.isArray(record.fields[columnKey]) && (record.fields[columnKey] as unknown[]).length > 0
      ? <ChipList>{(record.fields[columnKey] as unknown[]).map(role => <Chip key={String(role)}>{String(role)}</Chip>)}</ChipList>
      : <FolioCellText value={catalogCell(record, columnKey)} wrap={folioCellWraps(catalog, columnKey)} />,
  } satisfies Omit<FolioCatalogTableProps, 'rows' | 'emptyKind'>)
  const rowValidationMessage = editingRow ? Object.values(fieldErrors).join(' ') : ''
  const mobileRowEditing = mobileEditor && editingRow && Boolean(selected)
  const rowEditor = editingRow && catalog ? {
    record: selected,
    mobile: mobileRowEditing,
    feedback: mobileRowEditing ? rowValidationMessage || error : undefined,
    activeField: focusedField,
    activeValue: draft[focusedField],
    draftFields: draft,
    draftUnit: draft['计量单位'],
    renderCell: (key: string) => {
      const field = catalogColumnField(catalog, key)
      if (!field || field.derived || selected?.readonlyFields.includes(field.name)) {
        const value = key === 'code' ? selected?.code ?? '待编号' : selected ? catalogCell(selected, key) : '—'
        return <FolioCellText value={value} wrap={folioCellWraps(catalog, key)} />
      }
      const name = field.name
      if (usesDerivedNetWeight(catalog, draft['计量单位']) && (name === '每包装净重' || name === '净重单位')) {
        const derivedValue = name === '每包装净重' ? draft['每包装净含量'] : draft['计量单位']
        return <FolioCellText value={fieldText(draft[name] ?? derivedValue)} wrap={folioCellWraps(catalog, name)} />
      }
      return <div className="folio-cell-editor" title={fieldErrors[name]} data-focus-cell={focusedField === name ? '' : undefined}>
        <DynamicField field={field} label={editorFieldLabel(catalog, name)} value={draft[name]}
          catalogs={boot.catalogs} records={availableRecords} disabled={!canEditMasterData || saving || uploading}
          inline={!mobileEditor || !selected} groupCombo openGroup={name === '所属集团' && focusedField === name}
          error={fieldErrors[name]} onCreateSupplierSubtype={catalog.key === 'entities' && name === FOLIO_SUPPLIER_SUBTYPE_FIELD && canEditMasterData ? () => setSubtypeModalOpen(true) : undefined} onChange={value => updateDraft(name, value)}
          onFiles={files => void addFiles(field, files)} />
      </div>
    },
    actions: <div className="folio-row-actions" onMouseDown={event => {
      if (event.target instanceof Element) {
        const button = event.target.closest('button:not(:disabled)')
        if (button instanceof HTMLButtonElement) {
          event.preventDefault()
          button.focus({ preventScroll: true })
        }
      }
    }}>
      <Button variant="primary" loading={saving} disabled={!canEditMasterData || uploading || Boolean(conflictRecord)} onClick={() => void save()}>保存</Button>
      <Button disabled={saving || uploading} onClick={() => void abandon()}>取消</Button>
    </div>,
  } : undefined
  const workspaceContent = <>
    {rowValidationMessage && !mobileRowEditing ? <p className="inline-error" role="alert">{rowValidationMessage}</p> : null}
    {logoutError ? <ErrorState message={logoutError} action={<Button onClick={() => void logout()}>重试退出</Button>} /> : null}{error && (!editorOpen || editingRow) && !mobileRowEditing ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}{readModelMode ? <p className="folio-readonly" role="status">共同资料仅供查看。</p> : !boot.actor.canEdit ? <p className="folio-readonly" role="status">当前账号仅可查看资料。</p> : null}
    {boot.actor.isPlatformAdmin && boot.sync.deletionEvents?.error ? <ErrorState message="飞书删除通知连接异常，请联系管理员检查配置。" /> : null}
    {tableProps && (tableProps.catalog.key === 'locations'
      ? <FolioLocationTable {...tableProps} rows={records} sortValue={catalogSortValue} rowEditor={rowEditor} />
      : <FolioCatalogTable {...tableProps} rows={visibleRecords} rowEditor={rowEditor} emptyKind={!records.length ? 'none' : !visibleRecords.length ? 'filtered' : null} />)}
    {!corePgMode && boot.actor.isPlatformAdmin && (projectionError || (projection?.conflicts?.length ?? 0) > 0) ? <section className="folio-projection" aria-label="应用同步"><div className="folio-projection__heading"><h2>应用同步</h2><TextAction onClick={() => void loadProjection()}>刷新</TextAction></div>{projectionError ? <p className="inline-error">{projectionError}</p> : null}{projection?.conflicts?.length ? <div className="folio-projection__conflicts">{projection.conflicts.map((conflict) => <div className="folio-conflict" key={`${conflict.sourceSystem}:${conflict.sourceTable}:${conflict.sourceRecordId}:${conflict.fieldName}`}><span><strong>{sourceAppLabel(conflict.sourceSystem)} / {sourceTableLabel(conflict.sourceTable)}</strong>，{sourceFieldLabel(conflict.fieldName)}<br />来源当前：{fieldText(conflict.current)}，原始基线：{fieldText(conflict.expected)}，Folio 当前：{fieldText(conflict.desired)}<br />{conflict.reason}</span>{canEditMasterData ? <span><Button onClick={() => void resolveProjection(conflict, 'folio')}>采用 Folio</Button>{!primaryMode ? <Button onClick={() => void resolveProjection(conflict, 'source')}>采用来源</Button> : null}</span> : null}</div>)}</div> : null}</section> : null}
    {conflicts.length ? <section className="folio-conflicts" id="folio-conflict-list"><h2>同步冲突</h2>{conflicts.map((conflict) => { const item = boot.records.find((record) => record.id === conflict.recordId); const packagingConflict = item?.kind === 'skus' && SKU_PACKAGING_FIELDS.has(conflict.fieldName); return <div className="folio-conflict" key={conflict.id}><span>{item ? `${item.code ?? '待编号'} ${recordName(item, boot.catalogs.find((entry) => entry.key === item.kind))}` : '资料已不存在'}，{conflict.fieldName}，Folio：{catalogFieldText(item?.kind, conflict.fieldName, conflict.localValue)}，飞书：{catalogFieldText(item?.kind, conflict.fieldName, conflict.externalValue)}{packagingConflict ? '，关联的包装字段会一并处理。' : ''}</span>{canEditMasterData ? <span><Button onClick={() => void resolve(conflict, 'local')}>{packagingConflict ? '保留 Folio 包装' : '保留 Folio'}</Button><Button onClick={() => void resolve(conflict, 'external')}>{packagingConflict ? '采用飞书包装' : '采用飞书'}</Button></span> : null}</div> })}</section> : null}
    {boot.sync.uncertainRecords?.length ? <section className="folio-conflicts"><h2>待核对新增</h2>{boot.sync.uncertainRecords.map((item) => <div className="folio-conflict" key={item.record.id}><span>{item.record.code ?? '待编号'} {recordName(item.record, boot.catalogs.find((entry) => entry.key === item.record.kind))}{item.candidates.length ? '' : '，暂未找到可关联的飞书记录，请稍后同步后核对'}</span>{canEditMasterData && item.candidates.length ? <Button onClick={() => setUncertain(item)}>核对新增结果</Button> : null}</div>)}</section> : null}</>
  const creatingEntity = catalog?.key === 'entities' && !selected
  const entityName = typeof draft.全名 === 'string' ? draft.全名.trim() : ''
  const duplicateEntity = creatingEntity && handoffActive && entityName
    ? boot.records.find(record => record.kind === 'entities' && typeof record.fields.全名 === 'string' && record.fields.全名.trim() === entityName)
    : undefined
  const renderEditorField = (field: CatalogField) => {
    const fieldRecords =
      catalog?.key === 'contracts' && field.name === '我方主体'
        ? (() => {
            const own = availableRecords.filter(
              (r) => r.kind === 'entities' && isOwnEntityFields(r.fields),
            )
            return own.length ? own : availableRecords
          })()
        : catalog?.key === 'contracts' && field.name === '前序合同' && selected
          ? availableRecords.filter((r) => r.id !== selected.id)
          : availableRecords
    return <DynamicField catalogs={boot.catalogs} description={entityFieldDescription(catalog?.key, field.name)} disabled={!canEditMasterData || saving || uploading || Boolean(selected?.readonlyFields.includes(field.name))} error={fieldErrors[field.name]} field={field} label={fieldLabel(catalog, field.name)} key={field.name} records={fieldRecords} requiredOverride={isEntityRoleRequired(catalog?.key, field.name, draft)} groupCombo={catalog?.key === 'locations'} value={draft[field.name]} onCreateSupplierSubtype={catalog?.key === 'entities' && field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD && canEditMasterData ? () => setSubtypeModalOpen(true) : undefined} onChange={(value) => {
      updateDraft(field.name, value)
      if (catalog?.key === 'contracts' && field.name === '签约相对方' && Array.isArray(value) && value.length > 0) {
        const currentGroup = draft['客户集团']
        if (!Array.isArray(currentGroup) || currentGroup.length === 0) {
          const matched = boot.records.find((r) => r.kind === 'entities' && r.id === value[0])
          const groupIds = matched?.fields['所属集团']
          if (Array.isArray(groupIds) && groupIds.length > 0) updateDraft('客户集团', [groupIds[0]])
        }
      }
    }} onFiles={(files) => void addFiles(field, files)} />
  }
  const showHistory = Boolean(selected) && hasCapability('history.view')
  const showContacts = selected?.kind === 'entities' && hasCapability('contacts.view')
  const showStamps = isOwnEntityRecord(selected)
  const editor = editingRow || !catalog || (!selected && Object.keys(draft).length === 0) ? null : <Modal className={selected ? "folio-editor folio-editor--detail" : creatingEntity ? "folio-editor folio-editor--entity-create" : "folio-editor"} mobilePresentation="sheet" open title={selected ? `${canEditMasterData ? '编辑' : '查看'}${editorLabel}` : `新建${editorLabel}`} onClose={() => void abandon()}>
    {selected ? <p className="folio-editor__identity">
      <span className="folio-editor__code-group">编号：<span>{selected.code?.trim() || '待编号'}</span>{selected.code?.trim() ? <CopyButton iconOnly label={`复制编号 ${selected.code.trim()}`} value={selected.code.trim()} /> : null}</span>
      <span>{recordName(selected, catalog)}</span>
    </p> : null}
    <Tabs selectedKey={selected ? detailTab : 'details'} onSelectionChange={key => setDetailTab(String(key))} keyboardActivation="manual"
      isDisabled={saving || uploading || contactBusy}>
      <TabList className="folio-detail-tabs" aria-label="资料详情" hidden={!selected}>
        <Tab id="details">资料详情</Tab>
        {showContacts ? <Tab id="contacts">联系人</Tab> : null}
        {showStamps ? <Tab id="stamps">印章</Tab> : null}
        {showHistory ? <Tab id="history">变更记录</Tab> : null}
      </TabList>
      <TabPanel id="details" className="folio-detail-panel" shouldForceMount>
        <Stack>
          {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
          <FormGrid id={editorFormId} noValidate onSubmit={(event) => { event.preventDefault(); void save() }}>{(catalog.key === 'skus' || isUnifiedProduct(catalog)) ? <SkuEditorFields catalog={catalog} catalogs={boot.catalogs} disabled={!canEditMasterData || saving || uploading} draft={draft} errors={fieldErrors} records={availableRecords} readonlyFields={selected?.readonlyFields ?? []} onChange={updateDraft} onFiles={addFiles} /> : creatingEntity ? <div className="folio-entity-create">
    <div className="folio-entity-create__fields">{catalog.fields.filter(field => field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD ? shouldShowSupplierSubtypeField('entities', draft) : ['全名', '简称', FOLIO_ROLE_FIELD].includes(field.name)).map(renderEditorField)}</div>
    {duplicateEntity ? <ErrorState message="Folio 已有同名主体，请先核对档案，必要时补充角色。" action={<Button onClick={() => openRecord(duplicateEntity)}>查看已有主体</Button>} /> : null}
    <details open={catalog.fields.some(field => !['全名', '简称', FOLIO_ROLE_FIELD, FOLIO_SUPPLIER_SUBTYPE_FIELD].includes(field.name) && Boolean(fieldErrors[field.name])) || undefined}>
      <summary>补充资料</summary>
      <div className="folio-entity-create__fields">{catalog.fields.filter(field => !['全名', '简称', FOLIO_ROLE_FIELD, FOLIO_SUPPLIER_SUBTYPE_FIELD].includes(field.name)).map(renderEditorField)}</div>
    </details>
  </div> : catalog.key === 'entities' || catalog.key === 'locations' || catalog.key === 'contracts' ? <CatalogEditorFields catalog={catalog} draft={draft} renderField={renderEditorField} /> : catalog.fields.map(renderEditorField)}
            {selected?.kind === 'contracts' ? (
              <>
                <DisplayField label="添加时间" value={formatDateTime(selected.createdAt, { timeZone: 'Asia/Shanghai' })} />
                <DisplayField label="添加用户" value={selected.createdByDisplayName?.trim() || '—'} />
              </>
            ) : null}
          </FormGrid>
          {conflictRecord && selected && conflictRecord.id === selected.id && conflictRecord.kind === selected.kind ? <Stack><p className="inline-error">资料已被其他操作更新，当前填写内容已保留。</p>{catalog.fields.filter(field => JSON.stringify(conflictRecord.fields[field.name]) !== JSON.stringify(draft[field.name])).map(field => <DisplayField key={field.name} label={`最新${field.name}`} value={catalogFieldText(selected.kind, field.name, conflictRecord.fields[field.name])} />)}<Button onClick={() => { if (conflictRecord.id !== selected.id || conflictRecord.kind !== selected.kind) return; setSelected(conflictRecord); setConflictRecord(null); setError(''); setDirty(true) }}>以最新版本为基础保存当前填写</Button></Stack> : null}
          {selected?.readonlyFields.length ? <p>{selected.readonlyFields.includes('所属产品') ? '该规格已被应用使用，调整所属产品请新增规格。' : ''}{selected.readonlyFields.some((field) => SKU_PACKAGING_FIELDS.has(field)) ? isUnifiedProduct(catalog) ? '该产品已用于 Stoka，调整包装请新增产品。' : '该规格已用于 Stoka，调整包装请新增规格。' : ''}</p> : null}
        </Stack>
      </TabPanel>
      {selected && showContacts ? <TabPanel id="contacts" className="folio-detail-panel" shouldForceMount>
        <EntityContacts key={selected.id} entity={selected} initialContactId={legacyContactId} actor={boot.actor} onDirtyChange={setContactsDirty} onBusyChange={setContactBusy} onSaved={() => toast('联系人已保存', 'success')} />
      </TabPanel> : null}
      {selected && showStamps ? <TabPanel id="stamps" className="folio-detail-panel" shouldForceMount>
        <EntityStampsPanel key={selected.id} entity={selected} onSaved={(msg) => toast(msg, 'success')} />
      </TabPanel> : null}
      {selected && showHistory ? <TabPanel id="history" className="folio-detail-panel" shouldForceMount>
        <FolioHistory key={`${selected.id}:${selected.version}`} active={detailTab === 'history'} record={selected}
          catalog={catalog} catalogs={boot.catalogs} records={boot.records} actor={boot.actor} />
      </TabPanel> : null}
    </Tabs>
    <ModalActions align="end">
      {selected && detailTab !== 'details' ? <Button disabled={saving || uploading || contactBusy} onClick={() => void abandon()}>关闭</Button> : <>
      {selected?.kind === 'contracts' && selected.code && ['采购合同', '销售合同', '三方协议'].includes(String(selected.fields['合同类型'] ?? '')) ? (
        <a
          className="button button--secondary"
          href={`${TRADA_DEPLOY_BASE_PATHS.richer.replace(/\/$/, '')}/?view=globalLedger&q=${encodeURIComponent(selected.code)}`}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink aria-hidden="true" size={14} /> 在 Richer 查看商业条款与利润
        </a>
      ) : null}
      {hasCapability('system.manage') && boot.actor.isPlatformAdmin && primaryMode && selected && !selected.code?.trim() && !boot.autoNumberKinds?.includes(selected.kind) ? <Button disabled={saving || uploading} onClick={() => void assignCode()}>补齐资料编号</Button> : null}
        {canCreateMasterData && selected?.kind === 'products' && !isUnifiedProduct(catalog) ? <Button disabled={saving || uploading} onClick={() => { const target = boot.catalogs.find(item => item.key === 'skus'); if (target) { const parentId = selected.id; beginCreate(target); setDraft(current => ({ ...current, 所属产品: [parentId] })) } }}>新增产品规格</Button> : null}
        {canCreateMasterData && selected?.kind === 'skus' ? <Button disabled={saving || uploading} onClick={() => { setSelected(null); setDirty(true); updateLocation('skus') }}>以此新建规格</Button> : null}
        {!canEditMasterData ? <Button disabled={saving || uploading} onClick={() => void abandon()}>关闭</Button> : <><Button type="submit" form={editorFormId} disabled={uploading || contactsDirty || contactBusy || Boolean(conflictRecord || duplicateEntity)} loading={saving} loadingLabel="正在保存…" icon={<Save size={15} />} variant="primary">保存资料</Button><Button disabled={saving || uploading} onClick={() => void abandon()}>取消</Button></>}</>}
    </ModalActions>
  </Modal>
  const uncertainModal = canEditMasterData && uncertain ? <Modal mobilePresentation="sheet" open title="核对新增结果" onClose={() => setUncertain(null)}><p>确认所选飞书记录就是这条资料，并采用其当前内容。</p>{uncertain.candidates.map((candidate) => { const targetCatalog = boot.catalogs.find((entry) => entry.key === uncertain.record.kind); const differences = targetCatalog?.fields.filter((field) => JSON.stringify(uncertain.record.fields[field.name]) !== JSON.stringify(candidate.fields[field.name])).map((field) => `${field.name}：${catalogFieldText(uncertain.record.kind, field.name, uncertain.record.fields[field.name])} → ${catalogFieldText(uncertain.record.kind, field.name, candidate.fields[field.name])}`) ?? []; return <section className="folio-uncertain-candidate" key={candidate.externalId}><strong>{candidate.code ?? '待编号'} {String(candidate.fields[targetCatalog?.nameField ?? ''] ?? '未命名资料')}</strong><p>{differences.length ? differences.join('；') : '未发现字段差异。'}</p><Button onClick={() => void resolveUncertain(candidate.externalId)}>确认关联此记录</Button></section> })}</Modal> : null
  const showSyncDock = !corePgMode
  const showPendingTasksAction = Boolean(taskCounts?.pending && view !== 'tasks')
  const showRetryProjectionAction = !readonlyPreview && readModelMode && boot.actor.isPlatformAdmin && projection?.lastRun?.status === 'failed'
  const hasSecondaryActions = readonlyPreview || showPendingTasksAction || showRetryProjectionAction
  const hasDockLeft = showSyncDock || readonlyPreview
  const showSyncButton = showSyncDock && boot.actor.canEdit && hasCapability('sync.run')
  const showPreviewSyncButton = showSyncDock && previewCanSync
  const showDeletionNotices = showSyncDock && !readonlyPreview
  const hasDockActions = showDeletionNotices || showPendingTasksAction || showRetryProjectionAction || showPreviewSyncButton || showSyncButton
  const deliveryDock = view !== 'signing-assets' && view !== 'manual' && (showSyncDock || hasSecondaryActions) ? (
    <div role="group" aria-label="同步和资料操作" className="folio-delivery-dock">
      {hasDockLeft ? (
        <div className="folio-delivery-dock__left">
          {showSyncDock ? (primaryMode ? <PrimaryDeliveryStatus jobs={boot.sync.primary?.deliveries ?? []} detailsSuspended={editorOpen || Boolean(uncertain)} /> : <FeishuSyncReadout detailsSuspended={editorOpen || Boolean(uncertain)} projection={projection} sync={boot.sync} />) : null}
          {readonlyPreview ? <span className="folio-delivery-dock__note" role="status">个人通知和附件不可模拟</span> : null}
        </div>
      ) : null}
      {hasDockActions ? (
        <div className="folio-delivery-dock__actions">
          {showDeletionNotices ? <DeletionNoticeCenter identityKey={boot.actor.authUserId} adapter={deletionNoticeAdapter} /> : null}
          {showPendingTasksAction ? <Button onClick={() => void chooseView('tasks')}>待处理事项<PendingCountBadge count={taskCounts!.pending} label="事项" /></Button> : null}
          {showRetryProjectionAction ? <Button disabled={retryingProjection || refreshingMasterData || boot.sync.running || saving || uploading} onClick={() => void retryProjection()} loading={retryingProjection}>重试应用同步</Button> : null}
          {showPreviewSyncButton ? <Button disabled title={previewEntryTitle} icon={<RefreshCw size={15} />}>{primaryMode ? '发送更新' : '同步'}</Button> : null}
          {showSyncButton ? <Button disabled={refreshingMasterData || retryingProjection || (!primaryMode && !boot.sync.configured) || boot.sync.running || saving || uploading} icon={<RefreshCw size={15} />} onClick={() => void runSync()} loading={refreshingMasterData}>{primaryMode ? '发送更新' : readModelMode ? '刷新主档' : '同步'}</Button> : null}
        </div>
      ) : null}
    </div>
  ) : null
  const workspace = <Page className={embedded ? 'folio-embedded__page' : undefined} title="资料">{workspaceContent}</Page>
  const openActivityRecord = (id: string) => {
    const record = boot.records.find(item => item.id === id)
    const resolved = record ?? (view === 'history' ? boot.records.find(item => item.legacySkuRecordIds?.includes(id)) : undefined)
    if (resolved) openRecord(resolved)
    else setError('未找到对应资料，请刷新后重试。')
  }
  const activityErrors = ACTIVITY_VIEWS.has(view) ? <>{logoutError ? <ErrorState message={logoutError} action={<Button onClick={() => void logout()}>重试退出</Button>} /> : null}{error && !editorOpen ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}</> : null
  const activityHeader = activityErrors
  const content = (
    <>
      {effectiveVisitedViews.has('signing-assets') ? (
        <div hidden={view !== 'signing-assets'} style={view === 'signing-assets' ? undefined : { display: 'none' }}>
          <Suspense fallback={<LoadingState variant="page" message="正在加载视图…" />}>
            <FolioSigningAssetsWorkspace title="印章与签名" sourceApp="folio" toastEventName={TOAST_EVENT} />
          </Suspense>
        </div>
      ) : null}
      {effectiveVisitedViews.has('history') ? (
        <div hidden={view !== 'history'} style={view === 'history' ? undefined : { display: 'none' }}>
          <Suspense fallback={<LoadingState variant="page" message="正在加载视图…" />}>
            <FolioHistoryPage active={view === 'history'} header={activityHeader} boot={boot} onOpenRecord={openActivityRecord} />
          </Suspense>
        </div>
      ) : null}
      {effectiveVisitedViews.has('tasks') ? (
        <div hidden={view !== 'tasks'} style={view === 'tasks' ? undefined : { display: 'none' }}>
          <Suspense fallback={<LoadingState variant="page" message="正在加载视图…" />}>
            {readonlyPreview ? <Page title="待处理事项">{activityHeader}<p role="status">个人事项不可在模拟中查看</p></Page> : <FolioTasksPage header={activityHeader} boot={taskBoot!} onOpenRecord={openActivityRecord} onCountsChange={setTaskCounts} onChanged={() => { void load({ background: true }); void loadTaskCounts() }} />}
          </Suspense>
        </div>
      ) : null}
      {effectiveVisitedViews.has('manual') ? (
        <div hidden={view !== 'manual'} style={view === 'manual' ? undefined : { display: 'none' }}>
          <Suspense fallback={<LoadingState variant="page" message="正在加载操作指南…" />}>
            <FolioManualPage
              activeTab={manualTab}
              onTabChange={changeManualTab}
              availableCatalogKeys={displayCatalogs.map((item) => item.key)}
              canViewHistory={hasCapability('history.view')}
              canViewTasks={!readonlyPreview}
              onNavigateView={(target) => void chooseView(target)}
            />
          </Suspense>
        </div>
      ) : null}
      <div hidden={ACTIVITY_VIEWS.has(view) || view === 'signing-assets'} style={!ACTIVITY_VIEWS.has(view) && view !== 'signing-assets' ? undefined : { display: 'none' }}>
        {workspace}
      </div>
    </>
  )
  if (embedCreateMode) {
    return <main className="folio-embedded folio-embed-create">
      {!canCreateMasterData || !catalog ? (
        <div className="folio-embed-create__body" ref={embedBodyRef}>
          <Stack>
            <ErrorState
              title="暂无资料新增权限"
              message={readModelMode ? '当前 Folio 为只读模式，无法新增资料。' : '当前账号在 Folio 资料没有新增权限，请联系管理员开通。'}
              action={<Button onClick={() => embedCreateHandoff.current?.notifyClosed()}>关闭</Button>}
            />
          </Stack>
        </div>
      ) : (
        <>
          <ScrollArea className="folio-embed-create__scroll" viewportClassName="folio-embed-create__viewport">
            <div className="folio-embed-create__body" ref={embedBodyRef}>
              <Stack>
                {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
                <FormGrid id={editorFormId} noValidate onSubmit={(event) => { event.preventDefault(); void save() }}>
                  {(catalog.key === 'skus' || isUnifiedProduct(catalog))
                    ? <SkuEditorFields catalog={catalog} catalogs={boot.catalogs} disabled={!canEditMasterData || saving || uploading} draft={draft} errors={fieldErrors} records={availableRecords} readonlyFields={selected?.readonlyFields ?? []} onChange={updateDraft} onFiles={addFiles} />
                    : catalog.key === 'entities'
                      ? <Suspense fallback={<LoadingState message="正在加载表单…" />}><CatalogEditorFields catalog={catalog} renderField={renderEditorField} /></Suspense>
                      : catalog.fields.map(renderEditorField)}
                </FormGrid>
              </Stack>
            </div>
          </ScrollArea>
          <div className="folio-embed-create__footer" ref={embedFooterRef}>
            <ModalActions align="end">
              <Button type="submit" form={editorFormId} disabled={uploading || contactsDirty || contactBusy || Boolean(conflictRecord || duplicateEntity)} loading={saving} loadingLabel="正在保存…" icon={<Save size={15} />} variant="primary">保存到 Folio</Button>
              <Button disabled={saving || uploading} onClick={() => void abandon()}>取消</Button>
            </ModalActions>
          </div>
        </>
      )}
      <SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.folio}`} />
      {confirmDialog}
    </main>
  }
  const contractModalRecord = contractEditorModal.contractId
    ? boot.records.find((record) => record.kind === 'contracts' && record.id === contractEditorModal.contractId) ?? null
    : null
  const contractCatalog = displayCatalogs.find((item) => item.key === 'contracts')
  const contractModal = contractEditorModal.open ? (
    <ContractEditorModal
      open={contractEditorModal.open}
      apiBasePath={TRADA_API_BASE_PATHS.folio}
      sessionExpiredEventName={FOLIO_SESSION_EXPIRED_EVENT}
      contractId={contractEditorModal.contractId}
      onClose={() => {
        setContractEditorModal({ open: false, contractId: null })
        updateLocation(ACTIVITY_VIEWS.has(view) ? view : 'contracts')
        if (embedCreateMode) embedCreateHandoff.current?.notifyClosed()
      }}
      onOpenDuplicateContract={(dup) => {
        setContractEditorModal({ open: true, contractId: dup.id })
        updateLocation(ACTIVITY_VIEWS.has(view) ? view : 'contracts', dup.id, 'replace')
      }}
      onSaved={() => {
        toast(contractEditorModal.contractId ? '合同已更新' : '合同已保存', 'success')
        void load()
        void loadTaskCounts()
      }}
      deletedInfo={
        contractModalRecord?.availability === 'deleted' && contractModalRecord.deletedAt && contractModalRecord.purgeAt
          ? {
              deletedAt: contractModalRecord.deletedAt,
              purgeAt: contractModalRecord.purgeAt,
              deletedBy: contractModalRecord.deletedByDisplayName,
            }
          : null
      }
      onRequestDelete={
        canEditContracts
          ? (item) =>
              void requestContractDelete({
                id: item.id,
                code: item.code,
                title: item.title,
                version: item.version,
              })
          : undefined
      }
      onRequestRestore={
        canEditContracts
          ? (item) =>
              void requestContractRestore({
                id: item.id,
                code: item.code,
                title: item.title,
              })
          : undefined
      }
      onRequestPurge={
        canEditContracts
          ? (item) =>
              void requestContractPurge({
                id: item.id,
                code: item.code,
                title: item.title,
              })
          : undefined
      }
      extraTabs={
        contractEditorModal.contractId
          ? [
              {
                id: 'fulfillment',
                label: '履约进度',
                render: (item) => <ContractFulfillmentPanel contractId={item.id} active />,
              },
              ...(contractModalRecord && contractCatalog && hasCapability('history.view')
                ? [
                    {
                      id: 'history',
                      label: '变更记录',
                      render: () => (
                        <FolioHistory
                          key={`${contractModalRecord.id}:${contractModalRecord.version}`}
                          active
                          record={contractModalRecord}
                          catalog={contractCatalog}
                          catalogs={boot.catalogs}
                          records={boot.records}
                          actor={boot.actor}
                        />
                      ),
                    },
                  ]
                : []),
            ]
          : []
      }
      extraActions={(item) =>
        item.code && ['purchase', 'sale', 'tripartite'].includes(item.contractKind) ? (
          <a
            className="button button--secondary"
            href={`${TRADA_DEPLOY_BASE_PATHS.richer.replace(/\/$/, '')}/?view=globalLedger&q=${encodeURIComponent(item.code)}`}
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLink aria-hidden="true" size={14} /> 在 Richer 查看商业条款与利润
          </a>
        ) : null
      }
    />
  ) : null
  const subtypeModal = (
    <SupplierSubtypeCreateModal
      open={subtypeModalOpen}
      onClose={() => setSubtypeModalOpen(false)}
      onCreated={({ option, options }) => {
        setBoot((current) =>
          current
            ? {
                ...current,
                catalogs: current.catalogs.map((cat) =>
                  cat.key !== 'entities'
                    ? cat
                    : {
                        ...cat,
                        fields: cat.fields.map((f) =>
                          f.name === FOLIO_SUPPLIER_SUBTYPE_FIELD ? { ...f, options } : f,
                        ),
                      },
                ),
              }
            : current,
        )
        const existing = Array.isArray(draft[FOLIO_SUPPLIER_SUBTYPE_FIELD])
          ? draft[FOLIO_SUPPLIER_SUBTYPE_FIELD].map(String)
          : []
        const nextSubtypes = existing.includes(option) ? existing : [...existing, option]
        updateDraft(FOLIO_SUPPLIER_SUBTYPE_FIELD, nextSubtypes)
        toast(`已新增供应商细分「${option}」`, 'success')
      }}
    />
  )
  const contractDeleteModal = contractDeleteDialog ? (
    contractDeleteDialog.kind === 'blocked' ? (
      <Modal
        open
        title={`无法删除合同 · ${contractDeleteDialog.contract.code}`}
        mobilePresentation="sheet"
        onClose={() => setContractDeleteDialog(null)}
      >
        <Stack>
          <p>
            合同 <strong>{contractDeleteDialog.contract.title}</strong>（{contractDeleteDialog.contract.code}）已被以下业务使用，禁止删除：
          </p>
          <Stack compact>
            {contractDeleteDialog.blockers.map((blocker) => (
              <div
                key={blocker.category}
                style={{
                  border: '1px solid var(--border-subtle, #e2e8f0)',
                  borderRadius: 8,
                  padding: '10px 12px',
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 4 }}>
                  {blocker.label}（{blocker.count}）
                </div>
                <div style={{ fontSize: 13 }}>{blocker.summary}</div>
                {blocker.references.length > 0 ? (
                  <ul style={{ margin: '6px 0 0 18px', padding: 0, fontSize: 13 }}>
                    {blocker.references.map((ref, idx) => (
                      <li key={`${blocker.category}-${ref.code ?? idx}`}>
                        {ref.code ? <strong>{ref.code}</strong> : null}
                        {ref.title ? ` ${ref.title}` : ''}
                        {ref.status ? `（${ref.status}）` : ''}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}
          </Stack>
          <p style={{ fontSize: 13, opacity: 0.85 }}>
            {contractDeleteDialog.blockers.length === 1 && contractDeleteDialog.blockers[0]?.category === 'child_contracts'
              ? '若子合同在回收站内，可先恢复子合同并清空其「前序合同」后再删除本合同；不再继续执行的合同请将资料状态改为「归档」。'
              : '已被业务使用的合同请将资料状态改为「归档」以保留历史记录。'}
          </p>
        </Stack>
        <ModalActions align="end">
          <Button variant="primary" onClick={() => setContractDeleteDialog(null)}>
            知道了
          </Button>
        </ModalActions>
      </Modal>
    ) : (
      <Modal
        open
        title={`删除合同 · ${contractDeleteDialog.contract.code}`}
        mobilePresentation="sheet"
        onClose={() => !contractDeleteBusy && setContractDeleteDialog(null)}
      >
        <Stack compact>
          <p>
            确定删除合同 <strong>{contractDeleteDialog.contract.title}</strong>（{contractDeleteDialog.contract.code}）吗？
          </p>
          <p style={{ fontSize: 13, opacity: 0.85 }}>
            删除后将在全站隐藏，{contractDeleteDialog.retentionDays} 天内可在 Folio「合同 → 资料状态 → 已删除」中恢复；满{' '}
            {contractDeleteDialog.retentionDays} 天即不可恢复，并将自动从数据库与附件目录彻底清理（仅保留在最近 60 天的历史数据库备份中）。
          </p>
        </Stack>
        <ModalActions align="end">
          <Button disabled={contractDeleteBusy} onClick={() => setContractDeleteDialog(null)}>
            取消
          </Button>
          <Button
            variant="danger"
            icon={<Trash2 size={15} />}
            loading={contractDeleteBusy}
            loadingLabel="正在删除…"
            onClick={() => void confirmContractDelete()}
          >
            确认删除
          </Button>
        </ModalActions>
      </Modal>
    )
  ) : null
  const orderedFolioViews: View[] = [...displayCatalogs.map((item) => item.key), 'signing-assets', 'history', 'tasks', 'manual']
  const animatedContent = <ContentRefreshTransition preserveScroll={false} transitionIndex={Math.max(0, orderedFolioViews.indexOf(view))} transitionKey={view}>{content}</ContentRefreshTransition>
  return embedded ? <ScrollArea as="main" className="folio-embedded" viewportClassName="folio-embedded__viewport"><MobileConnectionStatus />{animatedContent}{deliveryDock}<Suspense fallback={null}>{editor}{contractModal}</Suspense>{subtypeModal}{contractDeleteModal}<SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.folio}`} />{uncertainModal}{confirmDialog}</ScrollArea> : renderShellHost(boot.actor.authUserId, sessionExpired, <AppShell appSwitchOptions={APP_SWITCH_OPTIONS} brand={appBrandFor('folio')} collapsed={collapsed} footer={<SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{ displayName: boot.actor.displayName, role: boot.actor.isPlatformAdmin ? '管理员' : '普通用户' }}>
<SidebarUserMenuAction disabled={loggingOut} icon={<LogOut size={15} />} label="退出登录" onClick={() => void logout()} />
</SidebarUserMenu>} mobile={{ productActions: <FeishuSettingsMobileAction />, menuOpen, onToggleMenu: () => setMenuOpen((value) => !value), menu: <>{navigation(true)}<MobileMenuLogoutAction disabled={loggingOut} onLogout={() => void logout()} /></> }} nav={navigation(false)} onToggleCollapsed={() => setCollapsed((value) => !value)} version={getAppReleaseVersion('folio')} overlay={<><SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.folio}`} />{uncertainModal}{confirmDialog}{subtypeModal}{contractDeleteModal}</>}>{animatedContent}{deliveryDock}<Suspense fallback={null}>{editor}{contractModal}</Suspense></AppShell>)
}

async function downloadAttachment(attachment: Attachment) {
  let url: string | undefined
  try {
    const blob = await folioApi.download(attachment.fileToken)
    url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = attachment.name
    link.click()
  } catch {
    toast('附件下载失败，请重试。', 'error')
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}

function SkuEditorFields({ catalog, draft, records, catalogs, disabled, readonlyFields, errors, onChange, onFiles }: { catalog: Catalog; draft: Draft; records: FolioRecord[]; catalogs: Catalog[]; disabled: boolean; readonlyFields: string[]; errors: Record<string, string>; onChange: (name: string, value: unknown) => void; onFiles: (field: CatalogField, files: File[]) => void }) {
  const fields = new Map(catalog.fields.map((field) => [field.name, field]))
  const rendered = new Set<string>()
  const field = (name: string) => fields.get(name)
  const input = (name: string) => {
    const current = field(name)
    if (!current) return null
    rendered.add(name)
    if (isGeneratedSkuName(catalog, current) || current.derived) { const generatedName = draft[current.name]; return <DisplayField key={name} label={isUnifiedProduct(catalog) && name === '规格名称' ? '原规格描述' : current.name} value={typeof generatedName === 'string' ? generatedName : ''} emptyText="保存后自动生成" /> }
    return <DynamicField catalogs={catalogs} disabled={disabled || readonlyFields.includes(current.name)} error={errors[current.name]} field={current} label={editorFieldLabel(catalog, name)} key={current.name} records={records} value={draft[current.name]} onChange={value => onChange(name, value)} onFiles={(files) => onFiles(current, files)} />
  }
  const basicFields = [input('产品名称'), input('品牌'), input('所属产品'), input('产品全名')].filter(Boolean)
  const netContentPair = (field('每包装净含量') || field('计量单位'))
    ? <div key="net-content" className="folio-sku-field-pair">{input('每包装净含量')}{input('计量单位')}</div>
    : null
  const netWeightPair = (!usesDerivedNetWeight(catalog, draft['计量单位']) && (field('每包装净重') || field('净重单位')))
    ? <div key="net-weight" className="folio-sku-field-pair">{input('每包装净重')}{input('净重单位')}</div>
    : null
  const specFields = [netContentPair, netWeightPair, input('规格名称')].filter(Boolean)
  const packagingStatusFields = [input('包装单位'), input('资料状态')].filter(Boolean)
  const extraFields = catalog.fields
    .filter((item) => !rendered.has(item.name) && !(isUnifiedProduct(catalog) && ['规格名称', '每包装净重', '净重单位'].includes(item.name)))
    .map((item) => input(item.name))
    .filter(Boolean)
  const sections = [
    { title: '基本信息', items: basicFields },
    { title: '重量规格', items: specFields },
    { title: '包装与状态', items: packagingStatusFields },
    { title: '其他资料', items: extraFields },
  ].filter((section) => section.items.length > 0)

  return <div className="folio-entity-editor">
    {sections.map((section) => <section key={section.title} aria-label={section.title}>
      <h3>{section.title}</h3>
      <div className="folio-entity-editor__fields">{section.items}</div>
    </section>)}
  </div>
}

function DynamicField({ field, label = field.name, value, records, catalogs, disabled, description, error, inline, groupCombo, openGroup, requiredOverride, onCreateSupplierSubtype, onChange, onFiles }: { field: CatalogField; label?: string; value: unknown; records: FolioRecord[]; catalogs: Catalog[]; disabled: boolean; description?: string; error?: string; inline?: boolean; groupCombo?: boolean; openGroup?: boolean; requiredOverride?: boolean; onCreateSupplierSubtype?: () => void; onChange: (value: unknown) => void; onFiles: (files: File[]) => void }) {
  const string = typeof value === 'string' ? value : ''
  if (field.type === 'select') {
    const isStatus = field.name === '资料状态'
    const values = isStatus
      ? [...new Set((field.options ?? []).map(option => String(canonicalFolioStatus(option))))]
      : field.options ?? []
    return <SelectField error={error} disabled={disabled}
      emptyLabel={field.required ? '请选择' : '未选择'}
      label={label} options={values.map(item => ({ value: item, label: item }))}
      required={field.required || isStatus} sortOptions={false} value={string} onChange={onChange} />
  }
  if (field.type === 'multiSelect' || field.type === 'link') {
    const selectedValues = Array.isArray(value) ? value.map(String) : []
    const target = catalogs.find((item) => item.key === field.target)
    const choices = field.type === 'link'
      ? (() => {
          const active = records.filter((item) => item.kind === field.target).map((item) => ({ value: item.id, label: linkOptionLabel(item, target, catalogs, records) }))
          const activeIds = new Set(active.map((item) => item.value))
          return [...active, ...selectedValues.filter((id) => !activeIds.has(id)).map((id) => ({ value: id, label: '关联资料已失效', disabled: true }))]
        })()
      : (field.options ?? []).map((item) => ({ value: item, label: item }))
    if (groupCombo && field.type === 'link' && field.single && field.target === 'groups') {
      return <FolioGroupComboBox options={choices.map(choice => ({ id: choice.value, label: choice.label, disabled: 'disabled' in choice && choice.disabled === true }))}
        value={value} disabled={disabled} error={error} openOnMount={openGroup} onChange={onChange} />
    }
    const isRoleMultiField = field.name === FOLIO_ROLE_FIELD || field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD
    const control = <ChoiceSelectField description={!inline ? description : undefined} error={error} allLabel={field.type === 'link' && !field.required ? '不关联' : '未选择'} allowMultiSelect={field.type === 'multiSelect' || !field.single} defaultMultiSelect={isRoleMultiField} disabled={disabled} label={field.name} options={choices} required={field.required || Boolean(requiredOverride)} selectedValues={selectedValues} sortOptions={false} createAction={onCreateSupplierSubtype && !disabled ? { label: '新增供应商细分', onSelect: onCreateSupplierSubtype } : undefined} onSelectedValuesChange={onChange} />
    return control
  }
  if (field.type === 'attachment' && isReadOnlyPreviewActive()) return <DisplayField label={field.name} value="附件不可在模拟中查看" />
  if (field.type === 'attachment') {
    const attachments = Array.isArray(value)
      ? value.filter((item): item is Attachment => Boolean(item && typeof item === 'object' && 'fileToken' in item))
      : []
    const attachmentEditor = <div className="folio-attachments">
      <FileInput
        accept="image/*,.pdf" disabled={disabled} error={error} formats={['图片', 'PDF']}
        label={field.name} multiple placeholder="未选择文件" onFilesSelect={onFiles}
      />
      {attachments.map(item => <div key={item.fileToken}>
        <TextAction className="folio-attachment-name" title={item.name} onClick={() => void downloadAttachment(item)}><span>{item.name}</span></TextAction>
        {!disabled ? <TextAction danger aria-label={`移除 ${item.name}`} onClick={() => onChange(attachments.filter(current => current.fileToken !== item.fileToken))}>移除</TextAction> : null}
      </div>)}
    </div>
    return inline ? <DialogTrigger>
      <PopoverButton className="folio-attachment-trigger text-action" aria-label={`${field.name}附件，${attachments.length} 个`} aria-invalid={Boolean(error) || undefined}>
        <Paperclip size={14} />{attachments.length ? `${attachments.length} 个附件` : '添加附件'}
      </PopoverButton>
      <Popover className="folio-table-popover folio-attachment-popover" placement="bottom start">
        <Dialog aria-label={field.name} className="folio-attachment-dialog">
          {attachmentEditor}
          <PopoverButton className="text-action" slot="close">关闭</PopoverButton>
        </Dialog>
      </Popover>
    </DialogTrigger> : attachmentEditor
  }
  if (field.type === 'number') return <>{<Field disabled={disabled} error={error} inputMode="decimal" label={field.name} required={field.required} value={value == null ? '' : String(value)} onChange={onChange} />}</>
  return <Field error={error} disabled={disabled} label={label} required={field.required} type={field.type === 'date' ? 'date' : 'text'} value={string} onChange={onChange} />
}
