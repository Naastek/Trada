import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button as PopoverButton, Dialog, DialogTrigger, Popover, Tab, TabList, TabPanel, Tabs } from 'react-aria-components'
import { ExternalLink, Paperclip, Plus, Save } from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { TRADA_DEPLOY_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { ChoiceSelectControl, ChoiceSelectField } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { formatDateTime } from '@trada/ui/format'
import { DisplayField, Field, FileInput, FormGrid, SelectField } from '@trada/ui/form'
import { Chip, ChipList, Stack } from '@trada/ui/layout'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import { Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { createToastDispatcher } from '@trada/ui/toast'
import {
  ApiError,
  FOLIO_SESSION_EXPIRED_EVENT,
  folioApi,
  folioBootstrapCache,
  type Attachment,
  type Bootstrap,
  type Catalog,
  type CatalogField,
  type FolioRecord,
} from './api'
import { ContractFulfillmentPanel } from './ContractFulfillmentPanel'
import { EntityContacts } from './EntityContacts'
import { CatalogEditorFields } from './EntityEditorFields'
import {
  FOLIO_ROLE_FIELD,
  FOLIO_SUPPLIER_SUBTYPE_FIELD,
  applyEntityRoleLinkage,
  entityFieldDescription,
  isEntityRoleRequired,
  isOwnEntityFields,
  readEntityRoles,
  readEntitySupplierSubtypes,
  shouldClearEntityRoleError,
  shouldShowSupplierSubtypeField,
  validateEntityUsageAndRoles,
} from './entityRoleRules'
import { EntityStampsPanel, isOwnEntityRecord } from './EntityStampsPanel'
import { SupplierSubtypeCreateModal } from './SupplierSubtypeCreateModal'
import { FolioCatalogTable, FolioLocationTable, FolioCellText, folioCellWraps, type FolioCatalogTableProps } from './FolioCatalogTable'
import { FolioGroupComboBox } from './FolioGroupComboBox'
import { FolioHistory } from './FolioHistory'
import {
  canonicalFolioStatus,
  catalogColumnField,
  folioRecordStatus,
  matchesSearchQuery,
  matchesStatusScope,
  nextFolioSort,
  sameFillValue,
  sortFolioRows,
  usesDerivedNetWeight,
  type FolioSort,
  type FolioStatusScope,
} from './folioTable'
import './styles.css'

export type FolioCatalogKey = 'groups' | 'entities' | 'products' | 'locations' | 'contracts'
export type FolioEntityPresetFilter =
  | 'counterparty'
  | 'own'
  | 'customer'
  | 'supplier'
  | { usage?: string; role?: string; subRole?: string }

export interface FolioContractModalContext {
  open: boolean
  contractId: string | null
  readOnly: boolean
  extraTabs: Array<{
    id: string
    label: string
    render: (contract: { id: string }) => ReactNode
  }>
  extraActions: (contract: { code: string; contractKind: string }) => ReactNode
  onClose: () => void
  onOpenDuplicateContract: (duplicate: { id: string; code: string; title: string }) => void
  onSaved: (saved: { id: string }) => void
}

export interface FolioCatalogWorkspaceProps {
  catalogKey: FolioCatalogKey
  presetFilter?: FolioEntityPresetFilter
  title?: string
  headerActions?: ReactNode
  toastEventName?: string
  /** Force strictly read-only mode (e.g. Richer read-only cockpit). */
  readOnly?: boolean
  onDirtyChange?: (dirty: boolean) => void
  onRecordMutated?: (record: FolioRecord) => void
  /** Host-supplied full contract editor modal (e.g. shared ContractEditorModal). */
  renderContractModal?: (context: FolioContractModalContext) => ReactNode
}

type Draft = Record<string, unknown>
type RowDraft = {
  record: FolioRecord
  fields: Draft
  errors: Record<string, string>
  error?: string
  conflict?: FolioRecord | null
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/
const SKU_PACKAGING_FIELDS = new Set(['每包装净含量', '计量单位', '包装单位', '每包装净重', '净重单位'])

const emptyFor = (field: CatalogField): unknown =>
  field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect' ? [] : null

const isUnifiedProduct = (catalog: Catalog) => catalog.key === 'products' && catalog.nameField === '产品全名'
const isGeneratedSkuName = (catalog: Catalog, field: CatalogField) => catalog.key === 'skus' && field.name === '规格名称'

function fieldLabel(catalog: Catalog | undefined, name: string) {
  return catalog?.key === 'locations' && name === '仓库名称' ? '地点名称' : name
}

function editorFieldLabel(catalog: Catalog, name: string) {
  return isUnifiedProduct(catalog) && name === '计量单位' ? '净含量单位' : fieldLabel(catalog, name)
}

function recordName(record: FolioRecord, catalog?: Catalog) {
  const value = record.fields[catalog?.nameField ?? '']
  return typeof value === 'string' && value.trim() ? value : '未命名资料'
}

function recordOptionLabel(record: FolioRecord, catalog: Catalog | undefined, catalogs: Catalog[], records: FolioRecord[]) {
  const name = recordName(record, catalog)
  if (record.kind === 'locations') {
    const groupCatalog = catalogs.find((item) => item.key === 'groups')
    const groupIds = record.fields['所属集团']
    const groupNames = Array.isArray(groupIds)
      ? groupIds.flatMap((id) => {
          const group = records.find((item) => item.kind === 'groups' && item.id === id)
          return group ? [recordName(group, groupCatalog)] : []
        })
      : []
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

function fieldText(value: unknown) {
  return Array.isArray(value)
    ? value.length
      ? value.map(String).slice(0, 2).join('；') + (value.length > 2 ? ` 等 ${value.length} 项` : '')
      : '—'
    : value == null || value === ''
      ? '—'
      : String(value)
}

function quantityWithUnit(quantity: unknown, unit: unknown) {
  return quantity == null || quantity === '' ? '—' : `${fieldText(quantity)}${unit == null || unit === '' ? '' : ` ${fieldText(unit)}`}`
}

function catalogFieldText(kind: string | undefined, field: string, value: unknown) {
  return fieldText(kind === 'locations' && field === '资料状态' ? canonicalFolioStatus(value) : value)
}

function isInactive(fields: Draft) {
  return canonicalFolioStatus(fields['资料状态']) === '归档'
}

function editableFields(record: FolioRecord): Draft {
  const fields = structuredClone(record.fields)
  fields['资料状态'] = folioRecordStatus(record)
  return fields
}

function draftChanged(record: FolioRecord, draft: Draft) {
  const original = editableFields(record)
  return [...new Set([...Object.keys(original), ...Object.keys(draft)])].some(
    (key) => JSON.stringify(original[key]) !== JSON.stringify(draft[key]),
  )
}

function changeDraftField(catalog: Catalog | undefined, current: Draft, name: string, value: unknown): Draft {
  const next = applyEntityRoleLinkage(catalog?.key, current, name, value)
  const contentChanged = name === '计量单位' || name === '每包装净含量'
  const deriveWeight =
    catalog &&
    contentChanged &&
    (usesDerivedNetWeight(catalog, current['计量单位']) || (name === '计量单位' && usesDerivedNetWeight(catalog, value)))
  return deriveWeight ? { ...next, 每包装净重: null, 净重单位: null } : next
}

function normalizedFields(catalog: Catalog, draft: Draft) {
  const errors: Record<string, string> = {}
  const fields = Object.fromEntries(
    catalog.fields
      .filter((field) => !field.derived && !isGeneratedSkuName(catalog, field))
      .map((field) => {
        const value = draft[field.name]
        if (
          field.required &&
          (value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length))
        ) {
          errors[field.name] = `${field.type === 'attachment' ? '请上传' : ['link', 'multiSelect', 'select'].includes(field.type) ? '请选择' : '请填写'}${fieldLabel(catalog, field.name)}。`
        }
        if (field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect') {
          return [field.name, Array.isArray(value) ? value : []]
        }
        if (field.type === 'number') {
          const raw = String(value ?? '').trim()
          if (!raw) return [field.name, null]
          if (!DECIMAL.test(raw) || !Number.isFinite(Number(raw))) {
            errors[field.name] = '请输入有效数字。'
            return [field.name, null]
          }
          return [field.name, Number(raw)]
        }
        if (typeof value === 'string') return [field.name, value.trim() || null]
        return [field.name, value ?? null]
      }),
  )
  Object.assign(errors, validateEntityUsageAndRoles(catalog.key, fields))
  return { fields, errors }
}

function matchesEntityPresetFilter(record: FolioRecord, presetFilter?: FolioEntityPresetFilter): boolean {
  if (!presetFilter || record.kind !== 'entities') return true
  const roles = readEntityRoles(record.fields)
  const subtypes = readEntitySupplierSubtypes(record.fields)
  if (typeof presetFilter === 'object') {
    const mappedUsageRole = presetFilter.usage === '我方主体' || presetFilter.usage === '我方' ? '我方' : null
    const mappedRole = presetFilter.role === '我方主体' ? '我方' : presetFilter.role === '物流商' ? '供应商' : presetFilter.role
    const mappedSubRole = presetFilter.subRole ?? (presetFilter.role === '物流商' ? '物流' : undefined)
    const usageOk = !mappedUsageRole || roles.includes(mappedUsageRole)
    const roleOk = !mappedRole || roles.includes(mappedRole)
    const subRoleOk = !mappedSubRole || subtypes.includes(mappedSubRole)
    return usageOk && roleOk && subRoleOk
  }
  if (presetFilter === 'own') return roles.includes('我方')
  if (presetFilter === 'customer') return roles.includes('客户')
  if (presetFilter === 'supplier') return roles.includes('供应商')
  return roles.includes('客户') || roles.includes('供应商')
}

let catalogCacheListenerBound = false

export function clearFolioCatalogWorkspaceCache() {
  folioBootstrapCache.clear()
}

function readCachedFolioBootstrap(readonlyMode: boolean): Bootstrap | null {
  if (isReadOnlyPreviewActive()) {
    folioBootstrapCache.clear()
    return null
  }
  const cached = folioBootstrapCache.read()
  if (!cached) return null
  return readonlyMode ? { ...cached, actor: { ...cached.actor, canEdit: false } } : cached
}

function writeCachedFolioBootstrap(data: Bootstrap | null, readonlyMode: boolean) {
  if (isReadOnlyPreviewActive()) {
    folioBootstrapCache.clear()
    return
  }
  if (!data || readonlyMode) {
    return
  }
  folioBootstrapCache.write(data, data.actor.authUserId)
}

function bindFolioCatalogCacheInvalidation() {
  if (catalogCacheListenerBound || typeof window === 'undefined') return
  catalogCacheListenerBound = true
  window.addEventListener(FOLIO_SESSION_EXPIRED_EVENT, clearFolioCatalogWorkspaceCache)
}

export function FolioCatalogWorkspace({
  catalogKey,
  presetFilter,
  title,
  headerActions,
  toastEventName = 'folio:toast',
  readOnly = false,
  onDirtyChange,
  onRecordMutated,
  renderContractModal,
}: FolioCatalogWorkspaceProps) {
  const toast = useMemo(() => createToastDispatcher(toastEventName), [toastEventName])
  const focusInvalidOnSave = useRef(false)
  const editorFormId = useId()
  const readonlyPreview = isReadOnlyPreviewActive() || Boolean(readOnly)
  const { confirm, confirmDialog } = useConfirmDialog()

  const [boot, setBootState] = useState<Bootstrap | null>(() => readCachedFolioBootstrap(readonlyPreview))
  const [loading, setLoading] = useState(() => !readCachedFolioBootstrap(readonlyPreview))
  const [error, setError] = useState('')
  const [accessError, setAccessError] = useState('')

  const setBoot = useCallback(
    (updater: Bootstrap | null | ((current: Bootstrap | null) => Bootstrap | null)) => {
      setBootState((current) => {
        const next = typeof updater === 'function' ? updater(current) : updater
        writeCachedFolioBootstrap(next, readonlyPreview)
        return next
      })
    },
    [readonlyPreview],
  )

  const [selected, setSelected] = useState<FolioRecord | null>(null)
  const [contractEditorModal, setContractEditorModal] = useState<{ open: boolean; contractId: string | null }>({ open: false, contractId: null })
  const [subtypeModalOpen, setSubtypeModalOpen] = useState(false)
  const [draft, setDraft] = useState<Draft>({})
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [dirty, setDirty] = useState(false)
  const [contactsDirty, setContactsDirty] = useState(false)
  const [contactBusy, setContactBusy] = useState(false)
  const [detailTab, setDetailTab] = useState('details')
  const [conflictRecord, setConflictRecord] = useState<FolioRecord | null>(null)

  const [query, setQuery] = useState('')
  const [statusScope, setStatusScope] = useState<FolioStatusScope>('active')
  const [sort, setSort] = useState<FolioSort | null>(null)
  const [warehouseGroup, setWarehouseGroup] = useState('')

  const [editingRow, setEditingRow] = useState(false)
  const [focusedField, setFocusedField] = useState('')
  const [parkedDrafts, setParkedDrafts] = useState<Record<string, RowDraft>>({})
  const fillPreviousBatch = useRef<string[]>([])
  const [fillBaseline, setFillBaseline] = useState<Record<string, RowDraft | null>>({})
  const [batchIds, setBatchIds] = useState<string[]>([])
  const [batchSummary, setBatchSummary] = useState<{ kind: string; message: string } | null>(null)

  const [mobileEditor, setMobileEditor] = useState(() => window.matchMedia?.('(max-width: 1023px)').matches ?? false)
  useEffect(() => {
    const media = window.matchMedia?.('(max-width: 1023px)')
    if (!media) return
    const update = () => setMobileEditor(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const loadBootstrap = useCallback(async (options?: { background?: boolean }) => {
    const background = Boolean(options?.background && readCachedFolioBootstrap(readonlyPreview))
    if (!background) {
      setLoading(true)
      setError('')
      setAccessError('')
    }
    try {
      const data = await folioApi.bootstrap()
      if (!data?.actor || !Array.isArray(data.catalogs) || !Array.isArray(data.records)) {
        if (!background) {
          setBoot(null)
          setError('Folio 共同资料加载失败，请重试。')
        }
        return
      }
      if (!isReadOnlyPreviewActive()) {
        folioBootstrapCache.write(data, data.actor.authUserId)
      }
      const effective = readonlyPreview ? { ...data, actor: { ...data.actor, canEdit: false } } : data
      setAccessError('')
      setError('')
      setBootState(effective)
      return effective
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
        clearFolioCatalogWorkspaceCache()
        setBoot(null)
        setAccessError(cause.status === 403 ? '当前账号暂无 Folio 资料访问权限，请联系管理员开通。' : '登录状态已失效，请重新登录。')
      } else if (!background) {
        setError('Folio 共同资料加载失败，请重试。')
      }
      return null
    } finally {
      if (!background) setLoading(false)
    }
  }, [readonlyPreview, setBoot])

  useEffect(() => {
    bindFolioCatalogCacheInvalidation()
    void loadBootstrap({ background: Boolean(readCachedFolioBootstrap(readonlyPreview)) })
  }, [loadBootstrap, readonlyPreview])

  // Reset transient table filters and selection synchronously during render when switching catalog or preset filter
  // to prevent a single-frame flash of stale filters applied to the newly selected catalog.
  const scopeKey = `${catalogKey}:${typeof presetFilter === 'string' ? presetFilter : presetFilter ? JSON.stringify(presetFilter) : ''}`
  const [activeScopeKey, setActiveScopeKey] = useState(scopeKey)
  if (activeScopeKey !== scopeKey) {
    setActiveScopeKey(scopeKey)
    setSelected(null)
    setContractEditorModal({ open: false, contractId: null })
    setDraft({})
    setEditingRow(false)
    setFieldErrors({})
    setError('')
    setDirty(false)
    setContactsDirty(false)
    setConflictRecord(null)
    setDetailTab('details')
    setQuery('')
    setStatusScope('active')
    setSort(null)
    setWarehouseGroup('')
    setParkedDrafts({})
    setBatchIds([])
    setFillBaseline({})
    setBatchSummary(null)
  }

  const hasUnsavedChanges = dirty || contactsDirty || Object.keys(parkedDrafts).length > 0

  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges)
    return () => {
      onDirtyChange?.(false)
    }
  }, [hasUnsavedChanges, onDirtyChange])

  useUnsavedChangesGuard(hasUnsavedChanges)

  const readModelMode = boot?.masterDataMode === 'read-model' || boot?.masterDataMode === 'read-model-preview'
  const hasCapability = (key: string) => boot?.actor?.permissionKeys?.includes(key) ?? true
  const masterDataWritable = Boolean(boot?.actor?.canEdit && !readModelMode && !readonlyPreview)
  const canCreateMasterData = masterDataWritable && hasCapability('records.create')
  const canEditMasterData = masterDataWritable && hasCapability(selected ? 'records.edit' : 'records.create')

  const displayCatalogs = useMemo(
    () => boot?.catalogs?.map((item) => (item.key === 'locations' ? { ...item, label: '地点' } : item)) ?? [],
    [boot?.catalogs],
  )
  const catalog = useMemo(
    () => displayCatalogs.find((item) => item.key === (selected?.kind ?? catalogKey)) ?? displayCatalogs.find((item) => item.key === catalogKey),
    [displayCatalogs, selected?.kind, catalogKey],
  )
  const availableRecords = useMemo(() => boot?.records?.filter((record) => record.availability !== 'archived' && record.availability !== 'deleted') ?? [], [boot])

  const warehouseTabs = useMemo(() => {
    if (catalogKey !== 'locations' || !boot) return []
    const groupCatalog = boot.catalogs.find((item) => item.key === 'groups')
    const groups = boot.records
      .filter((record) => record.kind === 'groups')
      .map((record) => ({ value: record.id, label: recordName(record, groupCatalog) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
    return [{ value: '', label: '全部地点' }, ...groups]
  }, [boot, catalogKey])
  const activeWarehouseGroup = warehouseTabs.some((tab) => tab.value === warehouseGroup) ? warehouseGroup : ''

  const records = useMemo(
    () =>
      (boot?.records ?? []).filter((record) => {
        if (record.kind !== catalogKey) return false
        if (catalogKey === 'entities' && !matchesEntityPresetFilter(record, presetFilter)) return false
        if (catalogKey === 'locations' && activeWarehouseGroup) {
          const groupIds = record.fields['所属集团']
          return Array.isArray(groupIds) && groupIds.includes(activeWarehouseGroup)
        }
        return true
      }),
    [boot, catalogKey, presetFilter, activeWarehouseGroup],
  )

  const catalogSortValue = useCallback(
    (record: FolioRecord, field: string) => {
      if (field === 'code') return record.code ?? '待编号'
      if (field === 'product') return record.fields['所属产品']
      if (field === 'name' || field === catalog?.nameField) return recordOptionLabel(record, catalog, boot?.catalogs ?? [], boot?.records ?? [])
      if (field === 'net') return quantityWithUnit(record.fields['每包装净含量'], record.fields['计量单位'])
      if (field === 'pack') return record.fields['包装单位']
      if (field === 'weight') return quantityWithUnit(record.fields['每包装净重'], record.fields['净重单位'])
      if (field === 'status' || field === '资料状态') return folioRecordStatus(record)
      if (field === 'createdAt') return formatDateTime(record.createdAt, { timeZone: 'Asia/Shanghai', empty: '' })
      if (field === 'createdBy') return record.createdByDisplayName?.trim() || ''
      return record.fields[field]
    },
    [boot, catalog],
  )

  const visibleRecords = useMemo(() => {
    if (catalog?.key === 'locations') return records
    const filtered = records.filter(
      (record) =>
        matchesStatusScope(record.fields, statusScope, record.availability) &&
        matchesSearchQuery(
          query,
          record.code,
          recordOptionLabel(record, catalog, boot?.catalogs ?? [], boot?.records ?? []),
          record.fields['简称'],
        ),
    )
    return sortFolioRows(filtered, sort, catalogSortValue)
  }, [boot, catalog, catalogSortValue, query, records, sort, statusScope])

  useEffect(() => {
    if (!focusInvalidOnSave.current) return
    focusInvalidOnSave.current = false
    document
      .querySelector<HTMLElement>(
        '.folio-editor [aria-invalid="true"]:not(:disabled), :is(.folio-row-edit, .folio-mobile-editor) [aria-invalid="true"]:not(:disabled)',
      )
      ?.focus({ preventScroll: true })
  }, [fieldErrors])

  useLayoutEffect(() => {
    if (!editingRow || focusedField === '所属集团') return
    if (!focusedField) {
      document.querySelector<HTMLElement>(':is(.folio-row-edit, .folio-mobile-editor) .folio-row-actions button')?.focus({ preventScroll: true })
      return
    }
    document
      .querySelector<HTMLElement>(
        ':is(.folio-row-edit, .folio-mobile-editor) [data-focus-cell] :is(input:not(:disabled), button:not(:disabled), [role="button"][tabindex="0"])',
      )
      ?.focus({ preventScroll: true })
  }, [editingRow, focusedField, selected?.id, mobileEditor])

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

  async function abandon() {
    if (saving || uploading || contactBusy) return false
    if (
      (dirty || contactsDirty) &&
      !(await confirmCatalogChange({
        title: '放弃未保存修改',
        message: '当前修改尚未保存。',
        impact: ['放弃后，本次修改不会保留。'],
        confirmLabel: '放弃修改',
      }))
    ) {
      return false
    }
    if (editingRow && selected) setBatchIds((current) => current.filter((id) => id !== selected.id))
    setEditingRow(false)
    setSelected(null)
    setDraft({})
    setFieldErrors({})
    setError('')
    setDirty(false)
    setContactsDirty(false)
    setConflictRecord(null)
    return true
  }

  function openRecord(record: FolioRecord) {
    if (editingRow || saving || uploading || contactsDirty || contactBusy) return
    if (record.kind === 'contracts' && renderContractModal) {
      setError('')
      setConflictRecord(null)
      setSelected(null)
      setDraft({})
      setFieldErrors({})
      setDirty(false)
      setContractEditorModal({ open: true, contractId: record.id })
      return
    }
    setContractEditorModal({ open: false, contractId: null })
    setDetailTab('details')
    setError('')
    setConflictRecord(null)
    setSelected(record)
    setDraft(editableFields(record))
    setFieldErrors({})
    setDirty(false)
  }

  function beginCreate(target: Catalog, { inline = false } = {}) {
    if (!canCreateMasterData) return
    if (target.key === 'contracts' && renderContractModal) {
      setError('')
      setConflictRecord(null)
      setEditingRow(false)
      setSelected(null)
      setDraft({})
      setFieldErrors({})
      setDirty(false)
      setContractEditorModal({ open: true, contractId: null })
      return
    }
    setContractEditorModal({ open: false, contractId: null })
    setDetailTab('details')
    setEditingRow(inline)
    setFocusedField(isUnifiedProduct(target) ? '产品名称' : target.nameField)
    setError('')
    const fields = Object.fromEntries(target.fields.map((field) => [field.name, emptyFor(field)]))
    if (Object.hasOwn(fields, '资料状态')) fields['资料状态'] = '正常'
    if (target.key === 'locations' && availableRecords.some((row) => row.kind === 'groups' && row.id === activeWarehouseGroup)) {
      fields['所属集团'] = [activeWarehouseGroup]
    }
    if (target.key === 'entities' && presetFilter) {
      if (typeof presetFilter === 'object') {
        const nextRoles: string[] = []
        if (presetFilter.usage === '我方主体' || presetFilter.usage === '我方') nextRoles.push('我方')
        if (presetFilter.role) {
          const r = presetFilter.role === '我方主体' ? '我方' : presetFilter.role === '物流商' ? '供应商' : presetFilter.role
          if (!nextRoles.includes(r)) nextRoles.push(r)
        }
        if (nextRoles.length > 0) fields[FOLIO_ROLE_FIELD] = nextRoles
        if (presetFilter.subRole) {
          fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = [presetFilter.subRole]
        } else if (presetFilter.role === '物流商') {
          fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = ['物流']
        } else if (nextRoles.includes('供应商')) {
          fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = ['货品']
        }
      } else if (presetFilter === 'own') {
        fields[FOLIO_ROLE_FIELD] = ['我方']
      } else if (presetFilter === 'customer') {
        fields[FOLIO_ROLE_FIELD] = ['客户']
      } else if (presetFilter === 'supplier') {
        fields[FOLIO_ROLE_FIELD] = ['供应商']
        fields[FOLIO_SUPPLIER_SUBTYPE_FIELD] = ['货品']
      }
    }
    setConflictRecord(null)
    setSelected(null)
    setDraft(fields)
    setFieldErrors({})
    setDirty(false)
  }

  function createRecord() {
    if (!catalog || editingRow || saving || uploading) return
    beginCreate(catalog, { inline: false })
  }

  function editCatalogCell(record: FolioRecord, field: string) {
    if (saving || uploading || contactsDirty || contactBusy || !masterDataWritable || !hasCapability('records.edit')) return
    if (editingRow && !selected) return
    if (editingRow && selected?.id === record.id) {
      setFocusedField(field)
      return
    }
    const parked = parkedDrafts[record.id]
    setParkedDrafts((current) => {
      const next = { ...current }
      delete next[record.id]
      if (editingRow && selected && draftChanged(selected, draft)) {
        next[selected.id] = { record: selected, fields: draft, errors: fieldErrors, error, conflict: conflictRecord }
      }
      return next
    })
    setEditingRow(true)
    setFocusedField(field)
    setSelected(parked?.record ?? record)
    setDraft(parked?.fields ?? editableFields(record))
    setDirty(Boolean(parked))
    setError(parked?.error ?? '')
    setFieldErrors(parked?.errors ?? {})
    setConflictRecord(parked?.conflict ?? null)
  }

  function stageFieldDrafts(targetRecords: readonly FolioRecord[], field: CatalogField, value: unknown, range = false) {
    if (!catalog || !masterDataWritable || !hasCapability('records.edit') || saving || uploading || (editingRow && !selected) || field.derived) {
      return
    }
    const eligible = targetRecords.filter(
      (record) =>
        record.kind === catalog.key &&
        !record.readonlyFields.includes(field.name) &&
        !(
          (field.name === '净重单位' || field.name === '每包装净重') &&
          usesDerivedNetWeight(
            catalog,
            (record.id === selected?.id && editingRow ? draft : parkedDrafts[record.id]?.fields ?? record.fields)['计量单位'],
          )
        ),
    )
    if (!eligible.length) return
    if (range) {
      fillPreviousBatch.current = batchIds
      setFillBaseline(Object.fromEntries(eligible.map((record) => [record.id, parkedDrafts[record.id] ?? null])))
    }
    const active = editingRow && selected && eligible.some((record) => record.id === selected.id) ? selected : null
    const activeDraft = active ? { record: active, fields: draft, errors: fieldErrors, error, conflict: conflictRecord } : null
    setParkedDrafts((current) => {
      const next = { ...current }
      for (const record of eligible) {
        const previous =
          activeDraft?.record.id === record.id ? activeDraft : current[record.id] ?? { record, fields: editableFields(record), errors: {} }
        if (sameFillValue(field, previous.fields[field.name], value)) continue
        const fields = changeDraftField(catalog, previous.fields, field.name, value)
        const errors = { ...previous.errors }
        delete errors[field.name]
        if (range || draftChanged(previous.record, fields)) next[record.id] = { ...previous, fields, errors }
        else delete next[record.id]
      }
      return next
    })
    setBatchIds((current) => [...new Set([...current, ...eligible.map((record) => record.id)])])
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

  function stageSelectDrafts(targetRecords: readonly FolioRecord[], field: CatalogField, value: string) {
    if (field.type !== 'select' || !field.options?.includes(value)) return
    stageFieldDrafts(targetRecords, field, value)
  }

  function stageRangeFill(targetRecords: readonly FolioRecord[], field: CatalogField, value: unknown) {
    if (Object.keys(fillBaseline).length) return
    stageFieldDrafts(targetRecords, field, value, true)
  }

  function cancelRangeFill() {
    if (saving) return
    setParkedDrafts((current) => {
      const next = { ...current }
      for (const [id, previous] of Object.entries(fillBaseline)) {
        if (previous) next[id] = previous
        else delete next[id]
      }
      return next
    })
    setBatchIds((current) => current.filter((id) => !Object.hasOwn(fillBaseline, id) || fillPreviousBatch.current.includes(id)))
    setFillBaseline({})
    setBatchSummary(null)
  }

  function updateDraft(name: string, value: unknown) {
    if (!canEditMasterData) return
    setDraft((current) => changeDraftField(catalog, current, name, value))
    setFieldErrors((current) => {
      const clearRole = shouldClearEntityRoleError(catalog?.key, name, value)
      if (!current[name] && (!clearRole || !current[FOLIO_SUPPLIER_SUBTYPE_FIELD])) return current
      const remaining = { ...current }
      delete remaining[name]
      if (clearRole) delete remaining[FOLIO_SUPPLIER_SUBTYPE_FIELD]
      return remaining
    })
    setDirty(true)
  }

  async function addFiles(field: CatalogField, files: File[]) {
    if (!canEditMasterData || !hasCapability('attachments.upload') || uploading) return
    const uploaded: Attachment[] = []
    setUploading(true)
    const id = toast('正在上传附件', 'loading', { durationMs: null })
    try {
      for (const file of files) uploaded.push((await folioApi.upload(file)).attachment)
      setDraft((current) => ({ ...current, [field.name]: [...((current[field.name] as Attachment[]) ?? []), ...uploaded] }))
      setFieldErrors((current) => Object.fromEntries(Object.entries(current).filter(([name]) => name !== field.name)))
      setDirty(true)
      if (id) toast.update(id, '附件已上传', 'success')
    } catch {
      if (id) toast.update(id, '附件上传失败，请重试。', 'error')
    } finally {
      setUploading(false)
    }
  }

  async function updateExisting(record: FolioRecord, fields: Draft) {
    const confirmDeactivate = isInactive(fields) && !isInactive(record.fields)
    if (confirmDeactivate) {
      const { references } = await folioApi.impact(record.kind, record.id)
      if (
        references.length &&
        !(await confirmCatalogChange({
          title: record.kind === 'locations' ? '确认归档地点' : '确认归档资料',
          message: `${record.code ?? '该资料'}仍被 ${references.length} 条记录引用。`,
          impact: references.slice(0, 5).map((row) => `${row.code ? `${row.code} ` : ''}${row.label}`),
          confirmLabel: '确认归档',
        }))
      ) {
        return null
      }
    }
    return folioApi.update(record.kind, record.id, fields, record.version, confirmDeactivate)
  }

  async function saveBatch(ids: readonly string[]) {
    if (!catalog || !masterDataWritable || !hasCapability('records.edit') || saving || uploading || contactBusy || contactsDirty) return
    const entries = ids.flatMap((id) => (batchIds.includes(id) && parkedDrafts[id]?.record.kind === catalog.key ? [parkedDrafts[id]] : []))
    if (!entries.length) return
    setSaving(true)
    const saved = new Map<string, FolioRecord>()
    const reverted = new Set<string>()
    const retained = new Map<string, RowDraft>()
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
        } catch (cause) {
          const message = cause instanceof ApiError && [400, 409].includes(cause.status) ? cause.message : '保存未完成，请重试。'
          retained.set(record.id, { ...entry, error: message })
        }
      }
      const completed = new Set([...saved.keys(), ...reverted])
      setParkedDrafts((current) => {
        const next = { ...current, ...Object.fromEntries(retained) }
        for (const id of completed) delete next[id]
        return next
      })
      setBatchIds((current) => current.filter((id) => !completed.has(id)))
      setFillBaseline((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !completed.has(id))))
      setBoot((current) => (current ? { ...current, records: current.records.map((record) => saved.get(record.id) ?? record) } : current))
      const message = `已保存 ${saved.size} 条${reverted.size ? `，${reverted.size} 条已恢复原值` : ''}${retained.size ? `，${retained.size} 条草稿待重试` : ''}。`
      setBatchSummary({ kind: catalog.key, message })
      const lastSaved = [...saved.values()].at(-1)
      if (lastSaved) onRecordMutated?.(lastSaved)
    } finally {
      setSaving(false)
    }
  }

  async function save() {
    if (!canEditMasterData || !catalog || saving || uploading || contactsDirty || contactBusy) return
    const { fields, errors } = normalizedFields(catalog, draft)
    focusInvalidOnSave.current = Object.keys(errors).length > 0
    setFieldErrors(errors)
    if (focusInvalidOnSave.current) {
      if (editingRow && selected) setFocusedField(Object.keys(errors)[0])
      return
    }
    setSaving(true)
    setError('')
    try {
      const result = selected ? await updateExisting(selected, fields) : await folioApi.create(catalog.key, fields)
      if (!result) return
      const saved = result.record
      setBoot((current) => (current ? { ...current, records: [saved, ...current.records.filter((item) => item.id !== saved.id)] } : current))
      if ('recovered' in result && result.recovered) {
        setSelected(saved)
        setDirty(true)
        setError('上次新增已保存。当前填写内容已保留，请再次保存以更新这条资料。')
        return
      }
      setBatchIds((current) => current.filter((id) => id !== saved.id))
      setEditingRow(false)
      setSelected(editingRow ? null : saved)
      setDraft(editingRow ? {} : editableFields(saved))
      setFieldErrors({})
      setDirty(false)
      toast('资料已保存', 'success')
      onRecordMutated?.(saved)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409 && selected) {
        const { id, kind, version } = selected
        void folioApi
          .record(kind, id)
          .then(({ record: latest }) => {
            if (latest.id !== id || latest.kind !== kind || latest.version <= version) return
            setConflictRecord(latest)
            if (editingRow) setError('资料已被其他操作更新。请核对当前填写内容，取消后重新打开该行。')
            setBoot((current) =>
              current ? { ...current, records: current.records.map((row) => (row.id === id && row.version <= latest.version ? latest : row)) } : current,
            )
          })
          .catch(() => {})
      }
      setError(
        cause instanceof ApiError
          ? cause.status === 400 || cause.status === 409
            ? cause.message
            : '保存失败，请检查输入后重试。'
          : '无法确认保存结果，请保留填写内容并重试；同一次新增不会重复创建。',
      )
    } finally {
      setSaving(false)
    }
  }

  function referenceValue(field: CatalogField, value: unknown) {
    if (field.type === 'attachment') return Array.isArray(value) && value.length > 0 ? `${value.length} 个附件` : '—'
    if (field.type !== 'link' || !Array.isArray(value)) return fieldText(value)
    const catalogs = boot?.catalogs ?? []
    const allRecords = boot?.records ?? []
    const target = catalogs.find((item) => item.key === field.target)
    const labels = value.map((id) => {
      const record = allRecords.find((item) => item.id === id && item.kind === field.target)
      return record ? linkOptionLabel(record, target, catalogs, allRecords) : '关联资料已失效'
    })
    return fieldText(labels)
  }

  const pageTitle = title ?? catalog?.label ?? '共同资料'

  if (loading && !boot) {
    return (
      <Page title={pageTitle}>
        <LoadingState variant="page" message="正在加载 Folio 共同资料…" />
      </Page>
    )
  }

  if (accessError) {
    return (
      <Page title={pageTitle}>
        <ErrorState message={accessError} />
      </Page>
    )
  }

  if (!boot || !catalog) {
    return (
      <Page title={pageTitle}>
        <ErrorState message={error || '资料目录暂不可用。'} action={<Button onClick={() => void loadBootstrap()}>重试</Button>} />
      </Page>
    )
  }

  const editorLabel = catalog.label
  const editorOpen = selected !== null || Object.keys(draft).length > 0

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
    if (columnKey === 'product') {
      return referenceValue(
        catalog.fields.find((field) => field.name === '所属产品') ?? { name: '所属产品', type: 'link', target: 'products' },
        record.fields['所属产品'],
      )
    }
    if (columnKey === 'name') return recordOptionLabel(record, catalog, boot.catalogs, boot.records)
    if (columnKey === 'net') return quantityWithUnit(record.fields['每包装净含量'], record.fields['计量单位'])
    if (columnKey === 'pack') return fieldText(record.fields['包装单位'])
    if (columnKey === 'weight') return quantityWithUnit(record.fields['每包装净重'], record.fields['净重单位'])
    if (columnKey === 'status' || columnKey === '资料状态') return folioRecordStatus(record)
    const field = catalog.fields.find((item) => item.name === columnKey)
    if (!field) return '—'
    if (record.kind === 'locations' && field.name === catalog.nameField) return recordName(record, catalog)
    return field.name === catalog.nameField ? recordOptionLabel(record, catalog, boot.catalogs, boot.records) : referenceValue(field, record.fields[field.name])
  }

  const tableProps: Omit<FolioCatalogTableProps, 'rows' | 'emptyKind'> = {
    catalog,
    query,
    sort,
    statusScope,
    readGroupingDefault: hasCapability('records.view') && !readonlyPreview,
    canSaveGroupingDefault: masterDataWritable && hasCapability('records.edit'),
    onEditCell: catalog.key !== 'contracts' && masterDataWritable && hasCapability('records.edit') ? editCatalogCell : undefined,
    openActionLabel: catalog.key === 'contracts' ? (masterDataWritable && hasCapability('records.edit') ? '编辑' : '查看') : undefined,
    disabled: saving || uploading,
    ...(catalog.key !== 'contracts' && masterDataWritable && hasCapability('records.edit')
      ? {
          onStageSelect: stageSelectDrafts,
          onStageRange: stageRangeFill,
          onCancelRange: cancelRangeFill,
          rangeDraftIds: Object.keys(fillBaseline),
          pendingDraftIds: Object.keys(parkedDrafts),
          batchDraftIds: batchIds.filter((id) => Object.hasOwn(parkedDrafts, id)),
          failedDraftIds: Object.entries(parkedDrafts)
            .filter(([, entry]) => entry.error)
            .map(([id]) => id),
          onSaveBatch: saveBatch,
          batchSummary: batchSummary?.kind === catalog.key ? batchSummary.message : undefined,
          parkedFields: Object.fromEntries(Object.entries(parkedDrafts).map(([id, entry]) => [id, entry.fields])),
          parkedUnits: Object.fromEntries(Object.entries(parkedDrafts).map(([id, entry]) => [id, entry.fields['计量单位']])),
        }
      : {}),
    onOpen: openRecord,
    onQueryChange: setQuery,
    onSort: (field) => setSort((current) => nextFolioSort(current, field)),
    onStatusScopeChange: setStatusScope,
    scoped: Boolean(activeWarehouseGroup),
    filterSource: records,
    renderLinks: (record, field, disabled) => {
      const ids = record.fields[field.name]
      if (!Array.isArray(ids) || ids.length === 0) return null
      const target = boot.catalogs.find((item) => item.key === field.target)
      return [...new Set(ids)].map((id) => {
        const linked = target && boot.records.find((item) => item.kind === target.key && item.id === id)
        if (!linked) return <FolioCellText key={String(id)} value="关联资料已失效" />
        const label = linkOptionLabel(linked, target, boot.catalogs, boot.records)
        return (
          <button
            key={linked.id}
            type="button"
            className="folio-cell-action folio-code-action folio-reference-link"
            disabled={disabled}
            aria-label={`查看关联资料 · ${label}`}
            title={label}
            onClick={() => openRecord(linked)}
          >
            {label}
          </button>
        )
      })
    },
    linkedLabel: (kind, id) => {
      const linked = boot.records.find((record) => record.kind === kind && record.id === id)
      return linked ? recordName(linked, boot.catalogs.find((item) => item.key === kind)) : '关联资料已失效'
    },
    onResetFilters: () => {
      setWarehouseGroup('')
      setQuery('')
      setStatusScope('active')
    },
    toolbarFilters: catalog.key === 'locations' ? (
      <ChoiceSelectControl
        label="地点集团"
        ariaLabel="按集团筛选地点"
        allLabel="全部地点"
        selectedValues={activeWarehouseGroup ? [activeWarehouseGroup] : []}
        options={warehouseTabs.filter((tab) => tab.value !== '')}
        onSelectedValuesChange={(values) => setWarehouseGroup(values[0] ?? '')}
      />
    ) : null,
    extraActiveFilters:
      catalog.key === 'locations' && activeWarehouseGroup
        ? [
            {
              key: 'warehouseGroup',
              label: '地点集团',
              value: warehouseTabs.find((tab) => tab.value === activeWarehouseGroup)?.label ?? '',
              onRemove: () => setWarehouseGroup(''),
            },
          ]
        : undefined,
    toolbarActions: canCreateMasterData ? (
      <Button icon={<Plus size={16} />} variant="primary" disabled={editingRow || saving || uploading} onClick={createRecord}>
        新建{catalog.label}
      </Button>
    ) : null,
    renderCell: (record, columnKey) =>
      (columnKey === FOLIO_ROLE_FIELD || columnKey === FOLIO_SUPPLIER_SUBTYPE_FIELD) &&
      Array.isArray(record.fields[columnKey]) &&
      (record.fields[columnKey] as unknown[]).length > 0 ? (
        <ChipList>
          {(record.fields[columnKey] as unknown[]).map((role) => (
            <Chip key={String(role)}>{String(role)}</Chip>
          ))}
        </ChipList>
      ) : (
        <FolioCellText value={catalogCell(record, columnKey)} wrap={folioCellWraps(catalog, columnKey)} />
      ),
  }

  const rowValidationMessage = editingRow ? Object.values(fieldErrors).join(' ') : ''
  const mobileRowEditing = mobileEditor && editingRow && Boolean(selected)
  const rowEditor = editingRow
    ? {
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
          return (
            <div className="folio-cell-editor" title={fieldErrors[name]} data-focus-cell={focusedField === name ? '' : undefined}>
              <DynamicField
                field={field}
                label={editorFieldLabel(catalog, name)}
                value={draft[name]}
                catalogs={boot.catalogs}
                records={availableRecords}
                disabled={!canEditMasterData || saving || uploading}
                inline={!mobileEditor || !selected}
                groupCombo
                openGroup={name === '所属集团' && focusedField === name}
                error={fieldErrors[name]}
                onCreateSupplierSubtype={
                  catalog.key === 'entities' && name === FOLIO_SUPPLIER_SUBTYPE_FIELD && canEditMasterData
                    ? () => setSubtypeModalOpen(true)
                    : undefined
                }
                onChange={(value) => updateDraft(name, value)}
                onFiles={(files) => void addFiles(field, files)}
                onDownloadError={() => toast('附件下载失败，请重试。', 'error')}
              />
            </div>
          )
        },
        actions: (
          <div
            className="folio-row-actions"
            onMouseDown={(event) => {
              if (event.target instanceof Element) {
                const button = event.target.closest('button:not(:disabled)')
                if (button instanceof HTMLButtonElement) {
                  event.preventDefault()
                  button.focus({ preventScroll: true })
                }
              }
            }}
          >
            <Button variant="primary" loading={saving} disabled={!canEditMasterData || uploading || Boolean(conflictRecord)} onClick={() => void save()}>
              保存
            </Button>
            <Button disabled={saving || uploading} onClick={() => void abandon()}>
              取消
            </Button>
          </div>
        ),
      }
    : undefined

  const renderEditorField = (field: CatalogField) => {
    const fieldRecords =
      catalog.key === 'contracts' && field.name === '我方主体'
        ? (() => {
            const own = availableRecords.filter(
              (r) => r.kind === 'entities' && isOwnEntityFields(r.fields),
            )
            return own.length ? own : availableRecords
          })()
        : catalog.key === 'contracts' && field.name === '前序合同' && selected
          ? availableRecords.filter((r) => r.id !== selected.id)
          : availableRecords
    return (
      <DynamicField
        catalogs={boot.catalogs}
        description={entityFieldDescription(catalog.key, field.name)}
        disabled={!canEditMasterData || saving || uploading || Boolean(selected?.readonlyFields.includes(field.name))}
        error={fieldErrors[field.name]}
        field={field}
        label={fieldLabel(catalog, field.name)}
        key={field.name}
        records={fieldRecords}
        requiredOverride={isEntityRoleRequired(catalog.key, field.name, draft)}
        groupCombo={catalog.key === 'locations'}
        value={draft[field.name]}
        onCreateSupplierSubtype={
          catalog.key === 'entities' && field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD && canEditMasterData
            ? () => setSubtypeModalOpen(true)
            : undefined
        }
        onChange={(value) => {
          updateDraft(field.name, value)
          if (catalog.key === 'contracts' && field.name === '签约相对方' && draft['合同类型'] !== '采购合同' && Array.isArray(value) && value.length > 0) {
            const currentGroup = draft['客户集团']
            if (!Array.isArray(currentGroup) || currentGroup.length === 0) {
              const matched = boot.records.find((r) => r.kind === 'entities' && r.id === value[0])
              const groupIds = matched?.fields['所属集团']
              if (Array.isArray(groupIds) && groupIds.length > 0) updateDraft('客户集团', [groupIds[0]])
            }
          }
        }}
        onFiles={(files) => void addFiles(field, files)}
        onDownloadError={() => toast('附件下载失败，请重试。', 'error')}
      />
    )
  }

  const showHistory = Boolean(selected) && hasCapability('history.view')
  const showContacts = selected?.kind === 'entities' && hasCapability('contacts.view')
  const showStamps = isOwnEntityRecord(selected)
  const showContractFulfillment = selected?.kind === 'contracts'
  const creatingEntity = catalog.key === 'entities' && !selected

  const editor =
    editingRow || (!selected && Object.keys(draft).length === 0) ? null : (
      <Modal
        className={selected ? 'folio-editor folio-editor--detail' : creatingEntity ? 'folio-editor folio-editor--entity-create' : 'folio-editor'}
        mobilePresentation="sheet"
        open
        title={selected ? `${canEditMasterData ? '编辑' : '查看'}${editorLabel}` : `新建${editorLabel}`}
        onClose={() => void abandon()}
      >
        {selected ? (
          <p className="folio-editor__identity">
            <span>
              编号：<span>{selected.code?.trim() || '待编号'}</span>
            </span>
            <span>{recordName(selected, catalog)}</span>
          </p>
        ) : null}
        <Tabs selectedKey={selected ? detailTab : 'details'} onSelectionChange={(key) => setDetailTab(String(key))} keyboardActivation="manual" isDisabled={saving || uploading || contactBusy}>
          <TabList className="folio-detail-tabs" aria-label="资料详情" hidden={!selected}>
            <Tab id="details">资料详情</Tab>
            {showContractFulfillment ? <Tab id="fulfillment">履约进度</Tab> : null}
            {showContacts ? <Tab id="contacts">联系人</Tab> : null}
            {showStamps ? <Tab id="stamps">印章</Tab> : null}
            {showHistory ? <Tab id="history">变更记录</Tab> : null}
          </TabList>
          <TabPanel id="details" className="folio-detail-panel" shouldForceMount>
            <Stack>
              {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
              <FormGrid
                id={editorFormId}
                noValidate
                onSubmit={(event) => {
                  event.preventDefault()
                  void save()
                }}
              >
                {catalog.key === 'skus' || isUnifiedProduct(catalog) ? (
                  <SkuEditorFields
                    catalog={catalog}
                    catalogs={boot.catalogs}
                    disabled={!canEditMasterData || saving || uploading}
                    draft={draft}
                    errors={fieldErrors}
                    records={availableRecords}
                    readonlyFields={selected?.readonlyFields ?? []}
                    onChange={updateDraft}
                    onFiles={addFiles}
                    onDownloadError={() => toast('附件下载失败，请重试。', 'error')}
                  />
                ) : creatingEntity ? (
                  <div className="folio-entity-create">
                    <div className="folio-entity-create__fields">
                      {catalog.fields
                        .filter((field) => {
                          if (field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD) {
                            return shouldShowSupplierSubtypeField('entities', draft)
                          }
                          return ['全名', '简称', FOLIO_ROLE_FIELD].includes(field.name)
                        })
                        .map(renderEditorField)}
                    </div>
                    <details open={catalog.fields.some((field) => !['全名', '简称', FOLIO_ROLE_FIELD, FOLIO_SUPPLIER_SUBTYPE_FIELD].includes(field.name) && Boolean(fieldErrors[field.name])) || undefined}>
                      <summary>补充资料</summary>
                      <div className="folio-entity-create__fields">
                        {catalog.fields.filter((field) => !['全名', '简称', FOLIO_ROLE_FIELD, FOLIO_SUPPLIER_SUBTYPE_FIELD].includes(field.name)).map(renderEditorField)}
                      </div>
                    </details>
                  </div>
                ) : catalog.key === 'entities' || catalog.key === 'locations' || catalog.key === 'contracts' ? (
                  <CatalogEditorFields catalog={catalog} draft={draft} renderField={renderEditorField} />
                ) : (
                  catalog.fields.map(renderEditorField)
                )}
                {selected?.kind === 'contracts' ? (
                  <>
                    <DisplayField label="添加时间" value={formatDateTime(selected.createdAt, { timeZone: 'Asia/Shanghai' })} />
                    <DisplayField label="添加用户" value={selected.createdByDisplayName?.trim() || '—'} />
                  </>
                ) : null}
              </FormGrid>
              {conflictRecord && selected && conflictRecord.id === selected.id && conflictRecord.kind === selected.kind ? (
                <Stack>
                  <p className="inline-error">资料已被其他操作更新，当前填写内容已保留。</p>
                  {catalog.fields
                    .filter((field) => JSON.stringify(conflictRecord.fields[field.name]) !== JSON.stringify(draft[field.name]))
                    .map((field) => (
                      <DisplayField key={field.name} label={`最新${field.name}`} value={catalogFieldText(selected.kind, field.name, conflictRecord.fields[field.name])} />
                    ))}
                  <Button
                    onClick={() => {
                      if (conflictRecord.id !== selected.id || conflictRecord.kind !== selected.kind) return
                      setSelected(conflictRecord)
                      setConflictRecord(null)
                      setError('')
                      setDirty(true)
                    }}
                  >
                    以最新版本为基础保存当前填写
                  </Button>
                </Stack>
              ) : null}
              {selected?.readonlyFields.length ? (
                <p>
                  {selected.readonlyFields.includes('所属产品') ? '该规格已被应用使用，调整所属产品请新增规格。' : ''}
                  {selected.readonlyFields.some((field) => SKU_PACKAGING_FIELDS.has(field))
                    ? isUnifiedProduct(catalog)
                      ? '该产品已用于 Stoka，调整包装请新增产品。'
                      : '该规格已用于 Stoka，调整包装请新增规格。'
                    : ''}
                </p>
              ) : null}
            </Stack>
          </TabPanel>
          {selected && showContractFulfillment ? (
            <TabPanel id="fulfillment" className="folio-detail-panel" shouldForceMount>
              <ContractFulfillmentPanel key={`${selected.id}:${selected.version}`} contractId={selected.id} active={detailTab === 'fulfillment'} />
            </TabPanel>
          ) : null}
          {selected && showContacts ? (
            <TabPanel id="contacts" className="folio-detail-panel" shouldForceMount>
              <EntityContacts
                key={selected.id}
                entity={selected}
                initialContactId=""
                actor={boot.actor}
                onDirtyChange={setContactsDirty}
                onBusyChange={setContactBusy}
                onSaved={() => toast('联系人已保存', 'success')}
              />
            </TabPanel>
          ) : null}
          {selected && showStamps ? (
            <TabPanel id="stamps" className="folio-detail-panel" shouldForceMount>
              <EntityStampsPanel key={selected.id} entity={selected} onSaved={(msg) => toast(msg, 'success')} />
            </TabPanel>
          ) : null}
          {selected && showHistory ? (
            <TabPanel id="history" className="folio-detail-panel" shouldForceMount>
              <FolioHistory key={`${selected.id}:${selected.version}`} active={detailTab === 'history'} record={selected} catalog={catalog} catalogs={boot.catalogs} records={boot.records} actor={boot.actor} />
            </TabPanel>
          ) : null}
        </Tabs>
        <ModalActions align="end">
          {selected && detailTab !== 'details' ? (
            <Button disabled={saving || uploading || contactBusy} onClick={() => void abandon()}>
              关闭
            </Button>
          ) : (
            <>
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
              {!canEditMasterData ? (
                <Button disabled={saving || uploading} onClick={() => void abandon()}>
                  关闭
                </Button>
              ) : (
                <>
                  <Button
                    type="submit"
                    form={editorFormId}
                    disabled={uploading || contactsDirty || contactBusy || Boolean(conflictRecord)}
                    loading={saving}
                    loadingLabel="正在保存…"
                    icon={<Save size={15} />}
                    variant="primary"
                  >
                    保存资料
                  </Button>
                  <Button disabled={saving || uploading} onClick={() => void abandon()}>
                    取消
                  </Button>
                </>
              )}
            </>
          )}
        </ModalActions>
      </Modal>
    )

  const contractModalRecord = contractEditorModal.contractId
    ? boot.records.find((record) => record.kind === 'contracts' && record.id === contractEditorModal.contractId) ?? null
    : null
  const contractCatalog = displayCatalogs.find((item) => item.key === 'contracts')
  const contractModal =
    contractEditorModal.open && renderContractModal
      ? renderContractModal({
          open: contractEditorModal.open,
          contractId: contractEditorModal.contractId,
          readOnly: readModelMode || readonlyPreview,
          onClose: () => setContractEditorModal({ open: false, contractId: null }),
          onOpenDuplicateContract: (dup) => setContractEditorModal({ open: true, contractId: dup.id }),
          onSaved: (saved) => {
            toast(contractEditorModal.contractId ? '合同已更新' : '合同已保存', 'success')
            void (async () => {
              try {
                const { record } = await folioApi.record('contracts', saved.id)
                setBoot((current) =>
                  current ? { ...current, records: [record, ...current.records.filter((item) => item.id !== record.id)] } : current,
                )
                onRecordMutated?.(record)
              } catch {
                const refreshed = await loadBootstrap({ background: true })
                const matched = refreshed?.records.find((item) => item.kind === 'contracts' && item.id === saved.id)
                if (matched) onRecordMutated?.(matched)
              }
            })()
          },
          extraTabs: contractEditorModal.contractId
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
            : [],
          extraActions: (item) =>
            item.code && ['purchase', 'sale', 'tripartite'].includes(item.contractKind) ? (
              <a
                className="button button--secondary"
                href={`${TRADA_DEPLOY_BASE_PATHS.richer.replace(/\/$/, '')}/?view=globalLedger&q=${encodeURIComponent(item.code)}`}
                target="_blank"
                rel="noreferrer"
              >
                <ExternalLink aria-hidden="true" size={14} /> 在 Richer 查看商业条款与利润
              </a>
            ) : null,
        })
      : null

  const workspaceBody = (
    <>
      <div className="stack">
        {headerActions}
        {rowValidationMessage && !mobileRowEditing ? (
          <p className="inline-error" role="alert">
            {rowValidationMessage}
          </p>
        ) : null}
        {error && (!editorOpen || editingRow) && !mobileRowEditing ? (
          <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} />
        ) : null}
        {readModelMode ? (
          <p className="folio-readonly" role="status">
            共同资料仅供查看。
          </p>
        ) : !boot.actor.canEdit ? (
          <p className="folio-readonly" role="status">
            当前账号仅可查看 Folio 资料。
          </p>
        ) : null}
        {catalog.key === 'locations' ? (
          <FolioLocationTable {...tableProps} rows={records} sortValue={catalogSortValue} rowEditor={rowEditor} />
        ) : (
          <FolioCatalogTable
            {...tableProps}
            rows={visibleRecords}
            rowEditor={rowEditor}
            emptyKind={!records.length ? 'none' : !visibleRecords.length ? 'filtered' : null}
          />
        )}
      </div>
      {editor}
      {contractModal}
      {confirmDialog}
    </>
  )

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

  return (
    <Page title={pageTitle}>
      {workspaceBody}
      {subtypeModal}
    </Page>
  )
}

async function downloadAttachment(attachment: Attachment, onError: () => void) {
  let url: string | undefined
  try {
    const blob = await folioApi.download(attachment.fileToken)
    url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = attachment.name
    link.click()
  } catch {
    onError()
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}

function SkuEditorFields({
  catalog,
  draft,
  records,
  catalogs,
  disabled,
  readonlyFields,
  errors,
  onChange,
  onFiles,
  onDownloadError,
}: {
  catalog: Catalog
  draft: Draft
  records: FolioRecord[]
  catalogs: Catalog[]
  disabled: boolean
  readonlyFields: string[]
  errors: Record<string, string>
  onChange: (name: string, value: unknown) => void
  onFiles: (field: CatalogField, files: File[]) => void
  onDownloadError: () => void
}) {
  const fields = new Map(catalog.fields.map((field) => [field.name, field]))
  const rendered = new Set<string>()
  const field = (name: string) => fields.get(name)
  const input = (name: string) => {
    const current = field(name)
    if (!current) return null
    rendered.add(name)
    if (isGeneratedSkuName(catalog, current) || current.derived) {
      const generatedName = draft[current.name]
      return (
        <DisplayField
          key={name}
          label={isUnifiedProduct(catalog) && name === '规格名称' ? '原规格描述' : current.name}
          value={typeof generatedName === 'string' ? generatedName : ''}
          emptyText="保存后自动生成"
        />
      )
    }
    return (
      <DynamicField
        catalogs={catalogs}
        disabled={disabled || readonlyFields.includes(current.name)}
        error={errors[current.name]}
        field={current}
        label={editorFieldLabel(catalog, name)}
        key={current.name}
        records={records}
        value={draft[current.name]}
        onChange={(value) => onChange(name, value)}
        onFiles={(files) => onFiles(current, files)}
        onDownloadError={onDownloadError}
      />
    )
  }
  const basicFields = [input('产品名称'), input('品牌'), input('所属产品'), input('产品全名')].filter(Boolean)
  const netContentPair =
    field('每包装净含量') || field('计量单位') ? (
      <div key="net-content" className="folio-sku-field-pair">
        {input('每包装净含量')}
        {input('计量单位')}
      </div>
    ) : null
  const netWeightPair =
    !usesDerivedNetWeight(catalog, draft['计量单位']) && (field('每包装净重') || field('净重单位')) ? (
      <div key="net-weight" className="folio-sku-field-pair">
        {input('每包装净重')}
        {input('净重单位')}
      </div>
    ) : null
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

  return (
    <div className="folio-entity-editor">
      {sections.map((section) => (
        <section key={section.title} aria-label={section.title}>
          <h3>{section.title}</h3>
          <div className="folio-entity-editor__fields">{section.items}</div>
        </section>
      ))}
    </div>
  )
}

function DynamicField({
  field,
  label = field.name,
  value,
  records,
  catalogs,
  disabled,
  description,
  error,
  inline,
  groupCombo,
  openGroup,
  requiredOverride,
  onCreateSupplierSubtype,
  onChange,
  onFiles,
  onDownloadError,
}: {
  field: CatalogField
  label?: string
  value: unknown
  records: FolioRecord[]
  catalogs: Catalog[]
  disabled: boolean
  description?: string
  error?: string
  inline?: boolean
  groupCombo?: boolean
  openGroup?: boolean
  requiredOverride?: boolean
  onCreateSupplierSubtype?: () => void
  onChange: (value: unknown) => void
  onFiles: (files: File[]) => void
  onDownloadError: () => void
}) {
  const string = typeof value === 'string' ? value : ''
  if (field.type === 'select') {
    const isStatus = field.name === '资料状态'
    const values = isStatus ? [...new Set((field.options ?? []).map((option) => String(canonicalFolioStatus(option))))] : field.options ?? []
    return (
      <SelectField
        error={error}
        disabled={disabled}
        emptyLabel={field.required ? '请选择' : '未选择'}
        label={label}
        options={values.map((item) => ({ value: item, label: item }))}
        required={field.required || isStatus}
        sortOptions={false}
        value={string}
        onChange={onChange}
      />
    )
  }
  if (field.type === 'multiSelect' || field.type === 'link') {
    const selectedValues = Array.isArray(value) ? value.map(String) : []
    const target = catalogs.find((item) => item.key === field.target)
    const choices =
      field.type === 'link'
        ? (() => {
            const active = records
              .filter((item) => item.kind === field.target)
              .map((item) => ({ value: item.id, label: linkOptionLabel(item, target, catalogs, records) }))
            const activeIds = new Set(active.map((item) => item.value))
            return [...active, ...selectedValues.filter((id) => !activeIds.has(id)).map((id) => ({ value: id, label: '关联资料已失效', disabled: true }))]
          })()
        : (field.options ?? []).map((item) => ({ value: item, label: item }))
    if (groupCombo && field.type === 'link' && field.single && field.target === 'groups') {
      return (
        <FolioGroupComboBox
          options={choices.map((choice) => ({ id: choice.value, label: choice.label, disabled: 'disabled' in choice && choice.disabled === true }))}
          value={value}
          disabled={disabled}
          error={error}
          openOnMount={openGroup}
          onChange={onChange}
        />
      )
    }
    const isRoleMultiField = field.name === FOLIO_ROLE_FIELD || field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD
    return (
      <ChoiceSelectField
        description={!inline ? description : undefined}
        error={error}
        allLabel={field.type === 'link' && !field.required ? '不关联' : '未选择'}
        allowMultiSelect={field.type === 'multiSelect' || !field.single}
        defaultMultiSelect={isRoleMultiField}
        disabled={disabled}
        label={field.name}
        options={choices}
        required={field.required || Boolean(requiredOverride)}
        selectedValues={selectedValues}
        sortOptions={false}
        createAction={
          onCreateSupplierSubtype && !disabled
            ? { label: '新增供应商细分', onSelect: onCreateSupplierSubtype }
            : undefined
        }
        onSelectedValuesChange={onChange}
      />
    )
  }
  if (field.type === 'attachment' && isReadOnlyPreviewActive()) return <DisplayField label={field.name} value="附件不可在模拟中查看" />
  if (field.type === 'attachment') {
    const attachments = Array.isArray(value)
      ? value.filter((item): item is Attachment => Boolean(item && typeof item === 'object' && 'fileToken' in item))
      : []
    const attachmentEditor = (
      <div className="folio-attachments">
        <FileInput
          accept="image/*,.pdf"
          disabled={disabled}
          error={error}
          formats={['图片', 'PDF']}
          label={field.name}
          multiple
          placeholder="未选择文件"
          onFilesSelect={onFiles}
        />
        {attachments.map((item) => (
          <div key={item.fileToken}>
            <TextAction className="folio-attachment-name" title={item.name} onClick={() => void downloadAttachment(item, onDownloadError)}>
              <span>{item.name}</span>
            </TextAction>
            {!disabled ? (
              <TextAction danger aria-label={`移除 ${item.name}`} onClick={() => onChange(attachments.filter((current) => current.fileToken !== item.fileToken))}>
                移除
              </TextAction>
            ) : null}
          </div>
        ))}
      </div>
    )
    return inline ? (
      <DialogTrigger>
        <PopoverButton className="folio-attachment-trigger text-action" aria-label={`${field.name}附件，${attachments.length} 个`} aria-invalid={Boolean(error) || undefined}>
          <Paperclip size={14} />
          {attachments.length ? `${attachments.length} 个附件` : '添加附件'}
        </PopoverButton>
        <Popover className="folio-table-popover folio-attachment-popover" placement="bottom start">
          <Dialog aria-label={field.name} className="folio-attachment-dialog">
            {attachmentEditor}
            <PopoverButton className="text-action" slot="close">
              关闭
            </PopoverButton>
          </Dialog>
        </Popover>
      </DialogTrigger>
    ) : (
      attachmentEditor
    )
  }
  if (field.type === 'number') {
    return (
      <Field disabled={disabled} error={error} inputMode="decimal" label={field.name} required={field.required} value={value == null ? '' : String(value)} onChange={onChange} />
    )
  }
  return <Field error={error} disabled={disabled} label={label} required={field.required} type={field.type === 'date' ? 'date' : 'text'} value={string} onChange={onChange} />
}
