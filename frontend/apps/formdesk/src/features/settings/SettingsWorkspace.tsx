import { SettingsWorkspacePage } from './SettingsWorkspacePage'
import { FolioLegacyCustomerReview } from '../../components/FolioCustomerIdentityStatus'
import { ButtonLink, TextActionLink } from '@trada/ui/controls'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState } from '@trada/ui/states'
import { observeFolioCatalog } from '../../components/observeFolioCatalog'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Pencil, Plus, Trash2 } from "lucide-react"
import { Button } from "@trada/ui/controls"
import { Modal, ModalActions, useConfirmDialog } from "@trada/ui/surfaces"
import { Checkbox, CheckboxField } from "@trada/ui/checkbox"
import { Field as TextField, FileInput, FilterGrid, SearchField, SelectField } from "@trada/ui/form"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { TableEmptyState } from "@trada/ui/table"
import type { ToastTone } from "@trada/ui/toast"
import { todayInputValue } from "../../../shared/draftModel"
import { getProductInternalName } from "../../../shared/productDisplay"
import { getSigningPresetDefaultLayers } from "../../../shared/signingLayers"
import { SigningPresetDocumentPreview } from './SigningPresetDocumentPreview'
import { SigningPresetDefaultsEditor } from './SigningPresetDefaultsEditor'
import { optimizeSigningImageDataUrl, readOptimizedSigningImage } from "../../signingImage"
import { requestErrorMessage, requestErrorStatus, requestJson } from "../../api/client"
import { MasterDataPreferenceControls } from "../../components/MasterDataPreferenceControls"
import { isPreferenceVisible, localPreferenceKeys, useMasterDataPreferences } from "../../components/masterDataPreferences"
import { preferenceOptions } from "../../components/preferenceOptions"
import { FolioSourceLink } from "../../components/FolioSourceLink"
import { FolioMasterDataActions } from "../../components/FolioMasterDataActions"
import { FolioExistingBinding } from "../../components/FolioExistingBinding"
import { type DataTableColumn, contractTypeLabel, recordActionLabel, settingsTableColumns, settingsTableEmptyCopy, tableCellClassName, tableColumnClassName } from './settingsTablePresentation'
import { createBlankSigningPreviewDraft, createEmptySigningPresetForm, createSigningPresetPreviewLayers, signingPresetOwnerLabel, signingPresetToForm } from './signingPresetPreviewModel'
import { filterAndSortSettingsRecords, type SettingsTableSort } from "./settingsTableControls"
import {
  folioCodeLabel,
  folioCreateKind,
  folioWorkspaceHref,
  folioDisplay,
  folioGroupName,
  folioRecordForLocalId,
  type FolioCatalogPayload,
  type FolioCatalogRecord,
  type FolioViewResource,
} from "../../components/folioCatalog"
import type { BootstrapPayload, ContractRecord, CustomerAssignmentsPayload, CustomerRecord, CreateRecordInputMap, MasterDataSet, MasterDataVisibilityPayload, MasterDataVisibilityResource, ProductRecord, ServiceCompanyRecord, SignatureLayer, SigningPresetInput, SigningPresetKind, SigningPresetRecord, UpstreamCompanyRecord, UserRecord, WarehouseRecord } from "../../../shared/types"
import { type DocumentSide, signingKindLabel, type MasterDataSettingsPanel, formDeskEffectivePermissionKeys, canAccessFormDeskView, canAccessFormDeskPermission, type SettingsPanel, isSigningPresetVisibleForUser, sortContractsByAddedDateDesc, formatCustomerName, sideLabel, displayDate, settingsPanelLabels } from "../../workspaceModel"
function defaultWarehouseCustomerFilter(bootstrap: BootstrapPayload): string {
  if (isAdminUser(bootstrap.currentUser)) {
    return ''
  }

  const visibleCustomerIds = new Set(bootstrap.masterData.customers.map((customer) => customer.id))

  return (bootstrap.currentUser.customerIds ?? []).find((customerId) => visibleCustomerIds.has(customerId)) ?? ''
}
function isAdminUser(user: UserRecord): boolean {
  return user.role === 'admin'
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

const masterDataWritePermissionKeys: Record<MasterDataSettingsPanel, string> = {
  customers: 'formdesk.masterData.customers.write',
  serviceCompanies: 'formdesk.masterData.serviceCompanies.write',
  upstreamCompanies: 'formdesk.masterData.upstreamCompanies.write',
  products: 'formdesk.masterData.products.write',
  contracts: 'formdesk.masterData.contracts.write',
  warehouses: 'formdesk.masterData.warehouses.write',
}

function canWriteMasterDataPanel(user: UserRecord, resource: MasterDataSettingsPanel): boolean {
  if (!formDeskEffectivePermissionKeys(user)) {
    return true
  }

  return canAccessFormDeskView(user, resource) &&
    canAccessFormDeskPermission(user, masterDataWritePermissionKeys[resource])
}

function canWriteLocalMasterDataSettings(user: UserRecord, resource: Exclude<MasterDataSettingsPanel, 'contracts' | 'serviceCompanies' | 'upstreamCompanies'>): boolean {
  if (!formDeskEffectivePermissionKeys(user)) {
    return true
  }

  const permission = resource === 'customers'
    ? 'formdesk.customerSettings.write'
    : resource === 'products'
      ? 'formdesk.productSettings.write'
      : 'formdesk.warehouseSettings.write'
  return canAccessFormDeskView(user, resource) && canAccessFormDeskPermission(user, permission)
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

export function SettingsWorkspace({
  activePanel, onNavigate,
  bootstrap,
  onBootstrapChange,
  onToast,
}: {
  onNavigate?: (panel: SettingsPanel) => void
  activePanel: SettingsPanel
  bootstrap: BootstrapPayload
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const preferences = useMasterDataPreferences()
  const [editingRecord, setEditingRecord] = useState<{ resource: SettingsPanel; id: string } | null>(null)
  const [warehouseCustomerFilter, setWarehouseCustomerFilter] = useState(() => defaultWarehouseCustomerFilter(bootstrap))
  const [signingFile, setSigningFile] = useState<File | null>(null)
  const [signingEditorOpen, setSigningEditorOpen] = useState(false)
  const signingEditorRef = useRef<HTMLElement>(null)
  const [signingPreviewSelection, setSigningPreviewSelection] =
    useState<{ side: DocumentSide; id: string } | null>({ side: 'pickup', id: 'signing-default-preview-pickup' })
  const [customerForm, setCustomerForm] = useState({ pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
  const [productForm, setProductForm] = useState({ aliasName: '', unit: '', requiresContract: true })
  const [contractForm, setContractForm] = useState<CreateRecordInputMap['contracts']>({
    customerId: bootstrap.masterData.customers[0]?.id ?? '',
    contractNumber: '',
    contractType: 'upstream',
    addedDate: todayInputValue(),
    description: '',
  })
  const [warehouseForm, setWarehouseForm] = useState({ customerId: bootstrap.masterData.customers[0]?.id ?? '' })
  const [signingPresetForm, setSigningPresetForm] = useState<SigningPresetInput>(() =>
    createEmptySigningPresetForm('signature', bootstrap.currentUser),
  )
  const [signingUsers, setSigningUsers] = useState<UserRecord[]>(() => [bootstrap.currentUser])
  const [customerAssignments, setCustomerAssignments] = useState<CustomerAssignmentsPayload | null>(null)
  const [folioCatalogError, setFolioCatalogError] = useState('')
  const [folioCatalog, setFolioCatalog] = useState<FolioCatalogPayload | null>(null)
  const [savingCustomerAssignmentId, setSavingCustomerAssignmentId] = useState<string | null>(null)
  const [masterDataVisibility, setMasterDataVisibility] = useState<MasterDataVisibilityPayload | null>(null)
  const [savingMasterDataVisibilityId, setSavingMasterDataVisibilityId] = useState<string | null>(null)
  const [savingFavoriteProductId, setSavingFavoriteProductId] = useState<string | null>(null)
  const [tableQuery, setTableQuery] = useState('')
  const [tableSort, setTableSort] = useState<SettingsTableSort | null>(null)
  const [signingQuery, setSigningQuery] = useState('')
  const [signingSort, setSigningSort] = useState<SettingsTableSort | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const previewReadOnly = preferences.readOnly === true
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
  function visibleRecords<K extends MasterDataSettingsPanel>(resource: K): MasterDataSet[K] {
    if (preferences.showAll) return bootstrap.masterData[resource]
    return bootstrap.masterData[resource].filter(record =>
      isPreferenceVisible(preferences.hiddenKeys, resource, localPreferenceKeys(record.id, resource === activePanel ? folioCatalog : null)),
    ) as MasterDataSet[K]
  }
  const filteredWarehouses =
    activePanel === 'warehouses' && warehouseCustomerFilter
      ? visibleRecords('warehouses').filter((record) => record.customerId === warehouseCustomerFilter)
      : visibleRecords('warehouses')
  const activeRecordCount = activePanel === 'signingPresets' ? 0 : recordsForTable(activePanel).length
  const activeTableEmptyCopy =
    activePanel === 'signingPresets'
      ? null
      : tableQuery.trim()
        ? { title: `未找到${recordActionLabel(activePanel)}`, message: '调整搜索或筛选条件后重试。' }
      : activePanel === 'warehouses' && warehouseCustomerFilter && bootstrap.masterData.warehouses.length > 0
        ? { title: '该客户暂无仓库', message: '切换其他客户或新增仓库。' }
        : settingsTableEmptyCopy[activePanel]

  useEffect(() => {
    setTableQuery('')
    setTableSort(null)
  }, [activePanel])

  useEffect(() => {
    if (activePanel === 'signingPresets' || activePanel === 'contracts') {
      setFolioCatalog(null)
      return
    }
    return observeFolioCatalog(activePanel, (catalog) => {
      setFolioCatalog(catalog)
      setFolioCatalogError('')
    }, (error) => {
      if ([401, 403].includes(requestErrorStatus(error) ?? 0)) setFolioCatalog(null)
      setFolioCatalogError(requestErrorMessage(error, 'Folio 资料更新失败，正在重试。'))
    })
  }, [activePanel, bootstrap, onToast])

  function displayFolioCode(record: FolioCatalogRecord | undefined, unmapped = false) {
    if (record?.code?.trim()) return record.code.trim()
    if (folioCatalogError) return '编号读取失败'
    if (!folioCatalog) return '读取中…'
    if (!record && !unmapped) return '关联待核对'
    return folioCodeLabel(record, unmapped)
  }

  function folioOverlay(resource: FolioViewResource, localId: string) {
    return folioRecordForLocalId(folioCatalog, localId, folioCreateKind[resource])
  }

  function isFolioSourceUnmapped(localId: string) {
    return folioCatalog?.unmappedSourceIds?.includes(localId) === true
  }

  const resetForms = useCallback(() => {
    setCustomerForm({ pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
    setProductForm({ aliasName: '', unit: '', requiresContract: true })
    setContractForm({
      customerId: bootstrap.masterData.customers[0]?.id ?? '',
      contractNumber: '',
      contractType: 'upstream',
      addedDate: todayInputValue(),
      description: '',
    })
    setWarehouseForm({ customerId: bootstrap.masterData.customers[0]?.id ?? '' })
    setSigningPresetForm(createEmptySigningPresetForm('signature', bootstrap.currentUser))
    setSigningFile(null)
    setSigningEditorOpen(false)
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
    if (signingEditorOpen) signingEditorRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }, [signingEditorOpen])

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
    if (activePanel !== 'serviceCompanies' || !canManageActiveVisibility) {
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

  function getFormPayload(): CreateRecordInputMap['contracts'] {
    return contractForm
  }

  function editRecord(resource: MasterDataSettingsPanel, record: MasterDataSet[MasterDataSettingsPanel][number]) {
    const canEdit = resource === 'contracts'
      ? canWriteMasterDataPanel(bootstrap.currentUser, resource)
      : resource === 'customers' || resource === 'products' || resource === 'warehouses'
        ? canWriteLocalMasterDataSettings(bootstrap.currentUser, resource)
        : false
    if (previewReadOnly || !canEdit) {
      return
    }

    setEditingRecord({ resource, id: record.id })

    if (resource === 'customers') {
      const body = record as BootstrapPayload['masterData']['customers'][number]
      setCustomerForm({
        pickupServiceCompanyId: body.pickupServiceCompanyId ?? '',
        deliveryServiceCompanyId: body.deliveryServiceCompanyId ?? '',
      })
    } else if (resource === 'products') {
      const body = record as BootstrapPayload['masterData']['products'][number]
      setProductForm({ aliasName: body.aliasName, unit: body.unit, requiresContract: body.requiresContract })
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
      setWarehouseForm({ customerId: body.customerId })
    }
  }

  async function saveRecord(resource: MasterDataSettingsPanel) {
    const canSave = resource === 'contracts'
      ? canWriteMasterDataPanel(bootstrap.currentUser, resource)
      : resource === 'customers' || resource === 'products' || resource === 'warehouses'
        ? canWriteLocalMasterDataSettings(bootstrap.currentUser, resource)
        : false
    if (previewReadOnly || !canSave) {
      return
    }

    try {
      if (resource !== 'contracts') {
        const editing = editingRecord?.resource === resource ? editingRecord : null
        if (!editing) return
        const endpoint = resource === 'customers'
          ? `/api/customer-settings/${editing.id}`
          : resource === 'products'
            ? `/api/product-settings/${editing.id}`
            : `/api/warehouse-settings/${editing.id}`
        const payload = resource === 'customers'
          ? {
              pickupServiceCompanyId: customerForm.pickupServiceCompanyId ?? '',
              deliveryServiceCompanyId: customerForm.deliveryServiceCompanyId ?? '',
            }
          : resource === 'products'
            ? {
                aliasName: productForm.aliasName,
                unit: productForm.unit,
                requiresContract: productForm.requiresContract,
              }
            : { customerId: warehouseForm.customerId }
        const saved = await requestJson<MasterDataSet[MasterDataSettingsPanel][number]>(endpoint, {
          method: 'PUT',
          body: JSON.stringify(payload),
        })
        onBootstrapChange({
          ...bootstrap,
          masterData: {
            ...bootstrap.masterData,
            [resource]: bootstrap.masterData[resource].map((record) => record.id === editing.id ? saved : record),
          },
        })
        resetForms()
        onToast('自定义已更新。', 'success')
        return
      }
      const payload = getFormPayload()
      const editing = editingRecord?.resource === resource ? editingRecord : null
      const saved = await requestJson<MasterDataSet[MasterDataSettingsPanel][number]>(
        editing ? `/api/master-data/${resource}/${editing.id}` : `/api/master-data/${resource}`,
        { method: editing ? 'PUT' : 'POST', body: JSON.stringify(payload) },
      )
      const nextRecords = editing
        ? bootstrap.masterData.contracts.map((record) => (record.id === editing.id ? saved as ContractRecord : record))
        : [...bootstrap.masterData.contracts, saved as ContractRecord]
      onBootstrapChange({
        ...bootstrap,
        masterData: {
          ...bootstrap.masterData,
          contracts: sortContractsByAddedDateDesc(nextRecords),
        },
      })
      resetForms()
      onToast(editing ? '资料已更新。' : '资料已保存。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '资料保存失败。'), 'error')
    }
  }

  async function deleteRecord(resource: MasterDataSettingsPanel, id: string, label: string) {
    if (previewReadOnly || !canWriteMasterDataPanel(bootstrap.currentUser, resource)) {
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

  function renderMasterDataFields(disabled = previewReadOnly) {
    return (
      <div className="settings-inline-grid"><FilterGrid>
        <SelectField
          ariaLabel="绑定客户"
          emptyLabel="请选择"
          label="绑定客户"
          options={bootstrap.masterData.customers.map((customer) => ({ value: customer.id, label: formatCustomerName(customer) }))}
          sortOptions={false}
          value={contractForm.customerId}
          disabled={disabled}
          onChange={(value) => setContractForm((current) => ({ ...current, customerId: value }))}
        />
        <TextField disabled={disabled} label="合同编号" value={contractForm.contractNumber} onChange={(value) => setContractForm((current) => ({ ...current, contractNumber: value }))} />
        <SelectField ariaLabel="合同类型" disabled={disabled} label="合同类型" options={[{ value: 'upstream', label: '上游采购' }, { value: 'downstream', label: '下游销售' }, { value: 'general', label: '通用' }]} sortOptions={false} value={contractForm.contractType} onChange={(value) => setContractForm((current) => ({ ...current, contractType: value as CreateRecordInputMap['contracts']['contractType'] }))} />
        <TextField disabled={disabled} label="添加日期" type="date" value={contractForm.addedDate} onChange={(value) => setContractForm((current) => ({ ...current, addedDate: value }))} />
        <TextField disabled={disabled} label="说明" value={contractForm.description} onChange={(value) => setContractForm((current) => ({ ...current, description: value }))} />
      </FilterGrid></div>
    )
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
    if (previewReadOnly || !customerAssignments) {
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
    const disabled = previewReadOnly || savingCustomerAssignmentId === customerId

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
    if (previewReadOnly || !masterDataVisibility || masterDataVisibility.resource !== resource) return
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
    const disabled = previewReadOnly || savingMasterDataVisibilityId === recordId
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

  async function updateFavoriteProduct(recordId: string, favorite: boolean) {
    if (previewReadOnly) return
    setSavingFavoriteProductId(recordId)
    try {
      const payload = await requestJson<{ favoriteProductIds: string[] }>(`/api/product-preferences/${recordId}`, {
        method: 'PUT',
        body: JSON.stringify({ favorite }),
      })
      onBootstrapChange({
        ...bootstrap,
        currentUser: { ...bootstrap.currentUser, favoriteProductIds: payload.favoriteProductIds },
      })
    } catch (error) {
      onToast(requestErrorMessage(error, '常用产品更新失败。'), 'error')
    } finally {
      setSavingFavoriteProductId(null)
    }
  }

  function renderFavoriteProductCell(recordId: string) {
    const favoriteProductIds = new Set(bootstrap.currentUser.favoriteProductIds ?? [])
    return (
      <Checkbox
        ariaLabel="设为常用产品"
        checked={favoriteProductIds.has(recordId)}
        disabled={previewReadOnly || savingFavoriteProductId === recordId}
        onCheckedChange={(favorite) => void updateFavoriteProduct(recordId, favorite)}
      >
        常用
      </Checkbox>
    )
  }
  function tableColumnValue(
    resource: MasterDataSettingsPanel,
    record: MasterDataSet[MasterDataSettingsPanel][number],
    column: DataTableColumn,
  ): string {
    if (resource === 'customers') {
      const customer = record as CustomerRecord
      const folio = folioOverlay('customers', customer.id)
      const pickup = bootstrap.masterData.serviceCompanies.find((company) => company.id === customer.pickupServiceCompanyId)
      const delivery = bootstrap.masterData.serviceCompanies.find((company) => company.id === customer.deliveryServiceCompanyId)
      const values: Record<string, string> = {
        'Folio 资料编号': displayFolioCode(folio, isFolioSourceUnmapped(customer.id)),
        '主体名称': folioDisplay(folio?.fields['全名'], customer.name),
        '主体用途': folioDisplay(folio?.kind === 'entities' ? folio.fields['主体用途'] : undefined),
        '简称': folioDisplay(folio?.fields['简称'], customer.shortName),
        '往来角色': folioDisplay(folio?.kind === 'entities' ? folio.fields['往来角色'] : undefined),
        '资料状态': folioDisplay(folio?.fields['资料状态']),
        '默认提货抬头': pickup?.name ?? '/',
        '默认送货抬头': delivery?.name ?? '/',
        '负责用户': customerAssignmentLabel(customer.id),
      }
      return values[column.label] ?? ''
    }

    if (resource === 'serviceCompanies' || resource === 'upstreamCompanies') {
      const company = record as ServiceCompanyRecord | UpstreamCompanyRecord
      const folio = folioOverlay(resource, company.id)
      const values: Record<string, string> = {
        'Folio 资料编号': displayFolioCode(folio, isFolioSourceUnmapped(company.id)),
        '全名': folioDisplay(folio?.fields['全名'], company.name),
        '简称': folioDisplay(folio?.fields['简称'], company.shortName),
        '主体用途': folioDisplay(folio?.fields['主体用途']), '往来角色': folioDisplay(folio?.fields['往来角色']),
        '所属集团': folioDisplay(folioGroupName(folioCatalog?.records ?? [], folio?.fields['所属集团'])),
        '税号': folioDisplay(folio?.fields['税号']),
        '登记地址': folioDisplay(folio?.fields['登记地址']),
        '资料状态': folioDisplay(folio?.fields['资料状态']),
        '可见用户': resource === 'serviceCompanies'
          ? (masterDataVisibility?.assignments[company.id] ?? [])
            .map((userId) => masterDataVisibility?.users.find((user) => user.id === userId)?.name || masterDataVisibility?.users.find((user) => user.id === userId)?.username || '')
            .filter(Boolean)
            .join('、')
          : '',
      }
      return values[column.label] ?? ''
    }

    if (resource === 'products') {
      const productRecord = record as ProductRecord
      const folio = folioOverlay('products', productRecord.id)
      const sku = folio?.kind === 'skus' ? folio : undefined
      const parentIds = sku?.fields['所属产品']
      const parentId = Array.isArray(parentIds) ? parentIds[0] : undefined
      const product = sku ? folioCatalog?.records.find((item) => item.id === parentId) : folio
      const favoriteProductIds = new Set(bootstrap.currentUser.favoriteProductIds ?? [])
      const values: Record<string, string> = {
        'Folio 资料编号': displayFolioCode(sku ?? product, isFolioSourceUnmapped(productRecord.id)),
        '产品名称': folioDisplay(product?.fields['产品名称'], productRecord.officialName),
        '品牌': folioDisplay(product?.fields['品牌']),
        '规格名称': folioDisplay((sku ?? product)?.fields['规格名称'], productRecord.specification),
        '资料状态': folioDisplay((sku ?? product)?.fields['资料状态']),
        '我的常用': favoriteProductIds.has(productRecord.id) ? '常用' : '',
      }
      return values[column.label] ?? ''
    }

    if (resource === 'warehouses') {
      const warehouse = record as WarehouseRecord
      const customer = bootstrap.masterData.customers.find((item) => item.id === warehouse.customerId)
      const folio = folioOverlay('warehouses', warehouse.id)
      const values: Record<string, string> = {
        'Folio 资料编号': displayFolioCode(folio, isFolioSourceUnmapped(warehouse.id)),
        '仓库名称': folioDisplay(folio?.fields['仓库名称'], warehouse.warehouseName || warehouse.destinationName),
        '所属集团': folioDisplay(folioGroupName(folioCatalog?.records ?? [], folio?.fields['所属集团'])),
        '所在地区': folioDisplay(folio?.fields['所在地区']),
        '详细地址': folioDisplay(folio?.fields['详细地址'], warehouse.receiverAddress),
        '联系人': folioDisplay(folio?.fields['联系人'], warehouse.receiverName),
        '联系电话': folioDisplay(folio?.fields['联系电话'], warehouse.receiverPhone),
        '资料状态': folioDisplay(folio?.fields['资料状态']),
        '服务客户': formatCustomerName(customer),
      }
      return values[column.label] ?? ''
    }

    const contract = record as ContractRecord
    const customer = bootstrap.masterData.customers.find((item) => item.id === contract.customerId)
    const values: Record<string, string> = {
      '绑定客户': formatCustomerName(customer),
      '合同编号': contract.contractNumber,
      '合同类型': contractTypeLabel(contract.contractType),
      '添加日期': displayDate(contract.addedDate),
      '说明': contract.description,
    }
    return values[column.label] ?? ''
  }

  function recordsForTable<K extends MasterDataSettingsPanel>(resource: K): MasterDataSet[K] {
    const records = (resource === 'warehouses' ? filteredWarehouses : visibleRecords(resource)) as readonly MasterDataSet[MasterDataSettingsPanel][number][]
    const columns = settingsTableColumns[resource].filter((column) => column.kind !== 'actions')
    return filterAndSortSettingsRecords({
      records: resource === 'customers' ? records.filter(record => folioOverlay('customers', record.id)?.kind !== 'groups') : records,
      query: tableQuery,
      sort: tableSort,
      searchText: (record) => columns.map((column) => tableColumnValue(resource, record, column)).join(' '),
      sortValue: (record, column) => tableColumnValue(
        resource,
        record,
        settingsTableColumns[resource].find((candidate) => candidate.label === column) ?? settingsTableColumns[resource][0],
      ),
    }) as MasterDataSet[K]
  }

  function toggleTableSort(column: DataTableColumn) {
    if (column.kind === 'actions') return
    setTableSort((current) => ({
      column: column.label,
      direction: current?.column === column.label && current.direction === 'ascending' ? 'descending' : 'ascending',
    }))
  }

  function signingPresetSearchText(record: SigningPresetRecord): string {
    const owner = signingPresetOwnerLabel(record, signingUsers, bootstrap.currentUser)
    const company = bootstrap.masterData.serviceCompanies.find((item) => item.id === record.serviceCompanyId)
    return [record.name, signingKindLabel(record.kind), owner, company?.name, company?.shortName].filter(Boolean).join(' ')
  }

  function signingPresetSortValue(record: SigningPresetRecord, column: string): string {
    if (column === '归属') return signingPresetOwnerLabel(record, signingUsers, bootstrap.currentUser)
    if (column === '类别') return signingKindLabel(record.kind)
    return record.name
  }

  function toggleSigningSort(column: string) {
    setSigningSort((current) => ({
      column,
      direction: current?.column === column && current.direction === 'ascending' ? 'descending' : 'ascending',
    }))
  }
  function renderRecordActions(
    resource: MasterDataSettingsPanel,
    record: MasterDataSet[MasterDataSettingsPanel][number],
    label: string,
  ) {
    const actionLabel = recordActionLabel(resource)
    const actionsColumn = settingsTableColumns[resource][settingsTableColumns[resource].length - 1]

    if (resource !== 'contracts') {
      const canEditSettings = (resource === 'customers' || resource === 'products' || resource === 'warehouses') && canWriteLocalMasterDataSettings(bootstrap.currentUser, resource)
      const subject = resource === 'customers' ? folioOverlay(resource, record.id) : undefined
      return (
        <td className={tableCellClassName(actionsColumn, 'settings-actions-cell')} data-label="操作">
          <div className={resource === 'customers' ? 'data-table__actions customer-row-actions' : 'data-table__actions'}>{resource !== 'customers' ? <>{folioCatalog?.pendingBindings?.some(row => row.sourceRecordId === record.id) ? <span>关联待完成</span> : isFolioSourceUnmapped(record.id) ? <span>未关联 Folio</span> : null}
            {(() => { const master = folioOverlay(resource, record.id); return master && !master.code?.trim() && !isFolioSourceUnmapped(record.id) ? <TextActionLink href={folioWorkspaceHref(new URLSearchParams({ view: master.kind, record: master.id }))} target="_blank" rel="noopener noreferrer">查看 Folio 编号异常</TextActionLink> : null })()}
            <FolioSourceLink table={resource === 'serviceCompanies' ? 'service_companies' : resource === 'upstreamCompanies' ? 'upstream_companies' : resource} sourceId={record.id} kind={resource === 'products' ? 'products' : undefined} /></> : subject?.kind === 'entities' ? previewReadOnly ? <Button disabled>Folio</Button> : <ButtonLink href={folioWorkspaceHref(new URLSearchParams({ view: 'entities', record: subject.id }))} target="_blank" rel="noopener noreferrer">Folio</ButtonLink> : null}
            {isAdminUser(bootstrap.currentUser) && canWriteMasterDataPanel(bootstrap.currentUser, resource) && (isFolioSourceUnmapped(record.id) || folioCatalog?.pendingBindings?.some(row => row.sourceRecordId === record.id)) && folioCatalog ? <FolioExistingBinding resource={resource} record={record as unknown as { id: string } & Record<string, unknown>} bootstrap={bootstrap} disabled={previewReadOnly} onSaved={onBootstrapChange} /> : null}
            {canEditSettings && resource === 'customers' ? <Button aria-label={`编辑设置 ${label}`} disabled={previewReadOnly} onClick={() => editRecord(resource, record)}>编辑设置</Button> : canEditSettings ? (
              <button
                aria-label={`编辑${actionLabel}自定义 ${label}`}
                className="table-action"
                disabled={previewReadOnly}
                onClick={() => editRecord(resource, record)}
                type="button"
              >
                <Pencil aria-hidden="true" size={14} />
                自定义
              </button>
            ) : null}
          </div>
        </td>
      )
    }

    if (!canWriteMasterDataPanel(bootstrap.currentUser, resource)) {
      return <td className={tableCellClassName(actionsColumn, 'settings-actions-cell')} data-label="操作" />
    }

    return (
      <td className={tableCellClassName(actionsColumn, 'settings-actions-cell')} data-label="操作">
        <div className="data-table__actions">
          {resource !== 'contracts' ? <FolioSourceLink table={resource === 'serviceCompanies' ? 'service_companies' : resource === 'upstreamCompanies' ? 'upstream_companies' : resource} sourceId={record.id} kind={resource === 'products' ? 'products' : undefined} /> : null}
          <button
            aria-label={`编辑${actionLabel} ${label}`}
            className="table-action"
            disabled={previewReadOnly}
            onClick={() => editRecord(resource, record)}
            type="button"
          >
            <Pencil aria-hidden="true" size={14} />
            编辑
          </button>
          <button
            aria-label={`删除${actionLabel} ${label}`}
            className="table-action table-action--danger"
            disabled={previewReadOnly}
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
    const supportsLocalSettings = resource === 'customers' || resource === 'products' || resource === 'warehouses'
    if (resource !== 'contracts' && !supportsLocalSettings) {
      return null
    }
    const canEdit = resource === 'contracts'
      ? canWriteMasterDataPanel(bootstrap.currentUser, resource)
      : canWriteLocalMasterDataSettings(bootstrap.currentUser, resource)
    if (!canEdit) {
      return null
    }

    if (editingRecord?.resource !== resource || editingRecord.id !== id) {
      return null
    }

    if (resource === 'customers') return <Modal open title={`编辑设置：${label}`} className="customer-settings-modal" onClose={resetForms}>
      <FilterGrid>
        <SelectField ariaLabel="默认提货抬头" emptyLabel="不指定" label="默认提货抬头" options={bootstrap.masterData.serviceCompanies.map((company) => ({ value: company.id, label: company.shortName || company.name }))} sortOptions={false} value={customerForm.pickupServiceCompanyId ?? ''} onChange={(value) => setCustomerForm((current) => ({ ...current, pickupServiceCompanyId: value }))} />
                <SelectField ariaLabel="默认送货抬头" emptyLabel="不指定" label="默认送货抬头" options={bootstrap.masterData.serviceCompanies.map((company) => ({ value: company.id, label: company.shortName || company.name }))} sortOptions={false} value={customerForm.deliveryServiceCompanyId ?? ''} onChange={(value) => setCustomerForm((current) => ({ ...current, deliveryServiceCompanyId: value }))} /></FilterGrid>
      <ModalActions align="end"><Button onClick={resetForms}>取消</Button><Button variant="primary" disabled={previewReadOnly} onClick={() => void saveRecord(resource)}>保存修改</Button></ModalActions>
    </Modal>
    return (
      <tr className="settings-edit-row">
        <td colSpan={settingsTableColumns[resource].length} data-label="编辑">
          <section aria-label={`编辑${recordActionLabel(resource)} ${label}`} className="settings-inline-editor" role="region">
            <fieldset className="settings-readonly-fieldset" disabled={previewReadOnly}>
            {resource === 'products' ? (
              <div className="settings-inline-grid"><FilterGrid>
                <TextField label="内部别称" value={productForm.aliasName} onChange={(value) => setProductForm((current) => ({ ...current, aliasName: value }))} />
                <TextField label="制单单位" value={productForm.unit} onChange={(value) => setProductForm((current) => ({ ...current, unit: value }))} />
                <CheckboxField checked={productForm.requiresContract} label="该产品有合同，制单时必须填写" onCheckedChange={(requiresContract) => setProductForm((current) => ({ ...current, requiresContract }))} />
              </FilterGrid></div>
            ) : resource === 'warehouses' ? (
              <SelectField ariaLabel="服务客户" emptyLabel="请选择" label="服务客户" options={bootstrap.masterData.customers.map((customer) => ({ value: customer.id, label: formatCustomerName(customer) }))} sortOptions={false} value={warehouseForm.customerId} onChange={(value) => setWarehouseForm((current) => ({ ...current, customerId: value }))} />
            ) : renderMasterDataFields()}
            <div className="form-actions">
              <Button variant="primary" onClick={() => void saveRecord(resource)}>
                保存修改
              </Button>
              <Button onClick={resetForms}>
                取消编辑
              </Button>
            </div>
            </fieldset>
          </section>
        </td>
      </tr>
    )
  }

  async function readSigningFile(file: File | null) {
    if (previewReadOnly) return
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

  function editSigningPreset(record: SigningPresetRecord) {
    if (previewReadOnly || !canManageSigningPreset(record, bootstrap.currentUser)) {
      return
    }

    setEditingRecord({ resource: 'signingPresets', id: record.id })
    setSigningEditorOpen(true)
    setSigningPresetForm(signingPresetToForm(record))
    setSigningFile(null)
    setSigningPreviewSelection({ side: 'pickup', id: 'signing-default-preview-pickup' })
  }

  function updateSigningPresetDefaultFromPreview(
    side: DocumentSide,
    _id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) {
    if (previewReadOnly) return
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
    if (previewReadOnly || !canWriteSigningPresets) {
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
    if (previewReadOnly || !canManageSigningPreset(preset, bootstrap.currentUser)) {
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
    if (previewReadOnly || !preset || !canManageSigningPreset(preset, bootstrap.currentUser)) {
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
    const presets = filterAndSortSettingsRecords({
      records: visibleSigningPresets,
      query: signingQuery,
      sort: signingSort,
      searchText: signingPresetSearchText,
      sortValue: signingPresetSortValue,
    })

    return (
      <div aria-label="签章素材列表" className="signing-preset-list" role="list">
        {presets.map((record) => {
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
                        disabled={previewReadOnly}
                        onClick={() => editSigningPreset(record)}
                        type="button"
                      >
                        <Pencil aria-hidden="true" size={14} />
                        编辑
                      </button>
                      <button
                        className="table-action"
                        disabled={previewReadOnly || record.isDefault}
                        onClick={() => void setDefaultSigningPreset(record)}
                        type="button"
                      >
                        设为默认
                      </button>
                      <button
                        aria-label={`删除签章素材 ${record.name}`}
                        className="table-action table-action--danger"
                        disabled={previewReadOnly}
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

      return recordsForTable('customers').map((record) => {
        const pickupServiceCompany = bootstrap.masterData.serviceCompanies.find(
          (company) => company.id === record.pickupServiceCompanyId,
        )
        const deliveryServiceCompany = bootstrap.masterData.serviceCompanies.find(
          (company) => company.id === record.deliveryServiceCompanyId,
        )
        const folio = folioOverlay('customers', record.id)

        return (
          <Fragment key={record.id}>
            <tr>
              <td className={tableCellClassName(columns[0])} data-label="Folio 资料编号">{folioCatalog?.pendingBindings?.some(row => row.sourceRecordId === record.id) ? '关联待完成' : displayFolioCode(folio, isFolioSourceUnmapped(record.id))}</td>
              <td className={tableCellClassName(columns[1])} data-label="主体名称">{folioDisplay(folio?.fields['全名'], record.name)}</td>
              <td className={tableCellClassName(columns[2])} data-label="主体用途">{folio?.kind === 'entities' && (!Array.isArray(folio.fields['主体用途']) || !folio.fields['主体用途'].includes('往来主体')) ? '用途待核对' : folioDisplay(folio?.fields['主体用途'])}</td>
              <td className={tableCellClassName(columns[3])} data-label="简称">{folioDisplay(folio?.fields['简称'], record.shortName)}</td>
              <td className={tableCellClassName(columns[4])} data-label="往来角色">{folio?.kind === 'entities' && (!Array.isArray(folio.fields['往来角色']) || !folio.fields['往来角色'].includes('客户')) ? '缺客户标签' : folioDisplay(folio?.fields['往来角色'])}</td>
              <td className={tableCellClassName(columns[5])} data-label="资料状态">{folioDisplay(folio?.fields['资料状态'])}</td>
              <td className={tableCellClassName(columns[6])} data-label="默认提货抬头">{pickupServiceCompany?.name ?? '/'}</td>
              <td className={tableCellClassName(columns[7])} data-label="默认送货抬头">{deliveryServiceCompany?.name ?? '/'}</td>
              <td className={tableCellClassName(columns[8])} data-label="负责用户">{renderCustomerAssignmentCell(record.id)}</td>
              {renderRecordActions('customers', record, record.name)}
            </tr>
          </Fragment>
        )
      })
    }

    if (activePanel === 'serviceCompanies') {
      const columns = settingsTableColumns.serviceCompanies

      return recordsForTable('serviceCompanies').map((record) => {
        const folio = folioOverlay('serviceCompanies', record.id)
        return (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="Folio 资料编号">{displayFolioCode(folio, isFolioSourceUnmapped(record.id))}</td>
            <td className={tableCellClassName(columns[1])} data-label="全名">{folioDisplay(folio?.fields['全名'], record.name)}</td>
            <td className={tableCellClassName(columns[2])} data-label="简称">{folioDisplay(folio?.fields['简称'], record.shortName)}</td>
            <td className={tableCellClassName(columns[3])} data-label="主体用途">{folioDisplay(folio?.fields['主体用途'])}</td>
            <td className={tableCellClassName(columns[4])} data-label="所属集团">{folioDisplay(folioGroupName(folioCatalog?.records ?? [], folio?.fields['所属集团']))}</td>
            <td className={tableCellClassName(columns[5])} data-label="税号">{folioDisplay(folio?.fields['税号'])}</td>
            <td className={tableCellClassName(columns[6])} data-label="登记地址">{folioDisplay(folio?.fields['登记地址'])}</td>
            <td className={tableCellClassName(columns[7])} data-label="资料状态">{folioDisplay(folio?.fields['资料状态'])}</td>
            <td className={tableCellClassName(columns[8])} data-label="可见用户">{renderMasterDataVisibilityCell('serviceCompanies', record.id)}</td>
            {renderRecordActions('serviceCompanies', record, record.name)}
          </tr>
          {renderInlineEditRow('serviceCompanies', record.id, record.name)}
        </Fragment>
        )
      })
    }

    if (activePanel === 'upstreamCompanies') {
      const columns = settingsTableColumns.upstreamCompanies

      return recordsForTable('upstreamCompanies').map((record) => {
        const folio = folioOverlay('upstreamCompanies', record.id)
        return (
        <Fragment key={record.id}>
          <tr>
            <td className={tableCellClassName(columns[0])} data-label="Folio 资料编号">{displayFolioCode(folio, isFolioSourceUnmapped(record.id))}</td>
            <td className={tableCellClassName(columns[1])} data-label="全名">{folioDisplay(folio?.fields['全名'], record.name)}</td>
            <td className={tableCellClassName(columns[2])} data-label="简称">{folioDisplay(folio?.fields['简称'], record.shortName)}</td>
            <td className={tableCellClassName(columns[3])} data-label="主体用途">{folioDisplay(folio?.fields['主体用途'])}</td>
            <td className={tableCellClassName(columns[4])} data-label="所属集团">{folioDisplay(folioGroupName(folioCatalog?.records ?? [], folio?.fields['所属集团']))}</td>
            <td className={tableCellClassName(columns[5])} data-label="税号">{folioDisplay(folio?.fields['税号'])}</td>
            <td className={tableCellClassName(columns[6])} data-label="登记地址">{folioDisplay(folio?.fields['登记地址'])}</td>
            <td className={tableCellClassName(columns[7])} data-label="资料状态">{folioDisplay(folio?.fields['资料状态'])}</td>
            <td className={tableCellClassName(columns[8])} data-label="往来角色">{folioDisplay(folio?.fields['往来角色'])}</td>{renderRecordActions('upstreamCompanies', record, record.name)}
          </tr>
          {renderInlineEditRow('upstreamCompanies', record.id, record.name)}
        </Fragment>
        )
      })
    }

    if (activePanel === 'products') {
      const columns = settingsTableColumns.products

      return recordsForTable('products').map((record) => {
        const label = getProductInternalName(record)
        const folio = folioOverlay('products', record.id)
        const sku = folio?.kind === 'skus' ? folio : undefined
        const parentIds = sku?.fields['所属产品']
        const parentId = Array.isArray(parentIds) ? parentIds[0] : undefined
        const product = sku
          ? folioCatalog?.records.find((item) => item.id === parentId)
          : folio
        const productName = folioDisplay(product?.fields['产品名称'], record.officialName)
        const brand = folioDisplay(product?.fields['品牌'])
        const specification = folioDisplay((sku ?? product)?.fields['规格名称'], record.specification)
        const status = folioDisplay((sku ?? product)?.fields['资料状态'])

        return (
          <Fragment key={record.id}>
            <tr>
              <td className={tableCellClassName(columns[0])} data-label="Folio 资料编号">{displayFolioCode(sku ?? product, isFolioSourceUnmapped(record.id))}</td>
              <td className={tableCellClassName(columns[1])} data-label="产品名称">{productName}</td>
              <td className={tableCellClassName(columns[2])} data-label="品牌">{brand}</td>
              <td className={tableCellClassName(columns[3])} data-label="规格名称">{specification}</td>
              <td className={tableCellClassName(columns[4])} data-label="资料状态">{status}</td>
              <td className={tableCellClassName(columns[5])} data-label="我的常用">{renderFavoriteProductCell(record.id)}</td>
              {renderRecordActions('products', record, label)}
            </tr>
            {renderInlineEditRow('products', record.id, label)}
          </Fragment>
        )
      })
    }

    if (activePanel === 'warehouses') {
      const columns = settingsTableColumns.warehouses

      return recordsForTable('warehouses').map((record) => {
        const customer = bootstrap.masterData.customers.find((item) => item.id === record.customerId)
        const folio = folioOverlay('warehouses', record.id)
        const warehouseName = folioDisplay(folio?.fields['仓库名称'], record.warehouseName || record.destinationName)

        return (
          <Fragment key={record.id}>
            <tr>
              <td className={tableCellClassName(columns[0])} data-label="Folio 资料编号">{displayFolioCode(folio, isFolioSourceUnmapped(record.id))}</td>
              <td className={tableCellClassName(columns[1])} data-label="仓库名称">{warehouseName}</td>
              <td className={tableCellClassName(columns[2])} data-label="所属集团">{folioDisplay(folioGroupName(folioCatalog?.records ?? [], folio?.fields['所属集团']))}</td>
              <td className={tableCellClassName(columns[3])} data-label="所在地区">{folioDisplay(folio?.fields['所在地区'])}</td>
              <td className={tableCellClassName(columns[4])} data-label="详细地址">{folioDisplay(folio?.fields['详细地址'], record.receiverAddress)}</td>
              <td className={tableCellClassName(columns[5])} data-label="联系人">{folioDisplay(folio?.fields['联系人'], record.receiverName)}</td>
              <td className={tableCellClassName(columns[6])} data-label="联系电话">{folioDisplay(folio?.fields['联系电话'], record.receiverPhone)}</td>
              <td className={tableCellClassName(columns[7])} data-label="资料状态">{folioDisplay(folio?.fields['资料状态'])}</td>
              <td className={tableCellClassName(columns[8])} data-label="服务客户">{formatCustomerName(customer) || '/'}</td>
              {renderRecordActions('warehouses', record, record.destinationName)}
            </tr>
            {renderInlineEditRow('warehouses', record.id, record.destinationName)}
          </Fragment>
        )
      })
    }

    const columns = settingsTableColumns.contracts

    return recordsForTable('contracts').map((record) => {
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
    <SettingsWorkspacePage title={settingsPanelLabels[activePanel]} panel={activePanel} user={bootstrap.currentUser} onNavigate={onNavigate}>
      {folioCatalogError ? <ErrorState message={folioCatalogError} /> : null}
      {activePanel === 'customers' ? <FolioLegacyCustomerReview customers={visibleRecords('customers')} catalog={folioCatalog} disabled={previewReadOnly} onReviewed={isAdminUser(bootstrap.currentUser) && canWriteActivePanel ? record => { setFolioCatalog(null); onBootstrapChange({ ...bootstrap, masterData: { ...bootstrap.masterData, customers: bootstrap.masterData.customers.map(item => item.id === record.id ? record : item) } }); onToast('公司主体已确认，后续制单使用所选公司。', 'success') } : undefined} /> : null}
      <div className={activePanel === 'signingPresets' ? 'settings-layout settings-layout--signing' : 'settings-layout settings-layout--single'}>
        {activePanel === 'contracts' && !isEditingCurrentPanel && canWriteActivePanel ? (
          <section className="panel settings-create-panel">
            <div className="panel-heading">
              <h2>新增</h2>
            </div>
            <div className="settings-create-form">
              {renderMasterDataFields()}
              <div className="form-actions">
                <Button disabled={previewReadOnly} variant="primary" onClick={() => void saveRecord(activePanel)}>
                  保存资料
                </Button>
              </div>
            </div>
          </section>
        ) : null}
        <section className="panel settings-table-panel">
          {activePanel === 'signingPresets' ? (
            <div className="settings-table-toolbar">
              <div className="settings-table-toolbar__filters">
                <SearchField ariaLabel="搜索签章素材" placeholder="搜索签章素材" value={signingQuery} onValueChange={setSigningQuery} />
                <ChoiceSelectControl
                  ariaLabel="签章排序字段"
                  label="排序字段"
                  options={[{ value: '名称', label: '名称' }, { value: '归属', label: '归属' }, { value: '类别', label: '类别' }]}
                  selectedValues={signingSort ? [signingSort.column] : []}
                  sortOptions={false}
                  onSelectedValuesChange={(values) => setSigningSort((current) => ({ column: values[0] ?? '名称', direction: current?.column === (values[0] ?? '名称') ? current.direction : 'ascending' }))}
                />
                <Button disabled={!signingSort} onClick={() => signingSort && toggleSigningSort(signingSort.column)}>
                  {signingSort?.direction === 'descending' ? '降序' : '升序'}
                </Button>
              </div>
              {canWriteSigningPresets ? <Button disabled={previewReadOnly || signingEditorOpen} icon={<Plus size={16} />} variant="primary" onClick={() => { resetForms(); setSigningEditorOpen(true) }}>新增签章</Button> : null}
            </div>
          ) : (
            <div className="settings-table-toolbar">
              <div className="settings-table-toolbar__filters">
                <SearchField ariaLabel={`搜索${recordActionLabel(activePanel)}`} placeholder={`搜索${recordActionLabel(activePanel)}`} value={tableQuery} onValueChange={setTableQuery} />
                {activePanel === 'warehouses' ? (
                  <ChoiceSelectControl
                    ariaLabel="筛选客户"
                    label="客户"
                    options={bootstrap.masterData.customers.map((customer) => ({ value: customer.id, label: formatCustomerName(customer) }))}
                    selectedValues={warehouseCustomerFilter ? [warehouseCustomerFilter] : []}
                    sortOptions={false}
                    onSelectedValuesChange={(values) => setWarehouseCustomerFilter(values[0] ?? '')}
                  />
                ) : null}
              </div>
              <div className="settings-table-toolbar__actions">
                {activePanel !== 'contracts' ? (
                  <FolioMasterDataActions disabled={previewReadOnly} resource={activePanel} selection={!previewReadOnly && canWriteActivePanel && (!(['customers', 'serviceCompanies'].includes(activePanel)) || isAdminUser(bootstrap.currentUser)) ? { bootstrap, onSaved: onBootstrapChange } : undefined} />
                ) : null}
                <MasterDataPreferenceControls resource={activePanel} options={preferenceOptions(activePanel, bootstrap.masterData, folioCatalog)} />
              </div>
            </div>
          )}
          {activePanel === 'signingPresets' ? (
            renderSigningPresetCards()
          ) : (
            <ScrollArea className="trada-table-scroll-area" viewportClassName="table-viewport settings-table-viewport" >
              <table className={`data-table settings-data-table settings-data-table--${activePanel}`}>
                <colgroup>
                  {settingsTableColumns[activePanel].map((column) => (
                    <col className={tableColumnClassName('settings-data-table', column)} key={column.label} />
                  ))}
                </colgroup>
                <thead>
                  <tr>
                    {settingsTableColumns[activePanel].map((column) => {
                      const sorted = tableSort?.column === column.label
                      const direction = sorted ? tableSort.direction : undefined
                      return (
                        <th aria-sort={direction} key={column.label}>
                          {column.kind === 'actions' ? column.label : (
                            <button
                              aria-label={`按${column.label}${direction === 'ascending' ? '降序' : '升序'}排列`}
                              className="settings-table-sort-button"
                              type="button"
                              onClick={() => toggleTableSort(column)}
                            >
                              <span>{column.label}</span>
                              <span aria-hidden="true" className="settings-table-sort-button__indicator">
                                {direction === 'ascending' ? '↑' : direction === 'descending' ? '↓' : '↕'}
                              </span>
                            </button>
                          )}
                        </th>
                      )
                    })}
                  </tr>
                </thead>
                <tbody>
                  {activeRecordCount === 0 && activeTableEmptyCopy ? (
                    <TableEmptyState colSpan={settingsTableColumns[activePanel].length} {...activeTableEmptyCopy} />
                  ) : renderRecords()}
                </tbody>
              </table>
            </ScrollArea>
          )}
        </section>
        {activePanel === 'signingPresets' && canWriteSigningPresets && signingEditorOpen ? (
        <section ref={signingEditorRef} className="panel settings-form-panel settings-form-panel--signing">
          <div className="panel-heading">
            <h2>{isEditingCurrentPanel ? '编辑签章' : '新增签章'}</h2>
          </div>
          <fieldset className="settings-readonly-fieldset" disabled={previewReadOnly}>
          <div className="signing-preset-form"><FilterGrid>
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
                <SigningPresetDocumentPreview
                  draft={signingPresetPreviewDraft}
                  selectedSignatureLayer={signingPreviewSelection}
                  onChangeSignatureLayer={updateSigningPresetDefaultFromPreview}
                  onSelectSignatureLayer={setSigningPreviewSelection}
                />
              <SigningPresetDefaultsEditor kind={signingPresetForm.kind} value={signingPresetDefaultLayers}
                onChange={(defaultLayers) => setSigningPresetForm((current) => ({ ...current, defaultLayers }))} />
              {signingFile ? <p className="muted">已选择：{signingFile.name}</p> : null}
          </FilterGrid></div>
          </fieldset>
          <div className="form-actions form-actions--sticky">
            <Button
              variant="primary"
              disabled={previewReadOnly || !signingPresetForm.imageData}
              onClick={() => void saveSigningPreset()}
            >
              保存签章
            </Button>
              <Button onClick={resetForms}>
                {isEditingCurrentPanel ? '取消编辑' : '取消新增'}
              </Button>
          </div>
        </section>
        ) : null}
      </div>
      {activePanel === 'customers' && editingRecord?.resource === 'customers' ? (() => { const record = bootstrap.masterData.customers.find(row => row.id === editingRecord.id); return record ? renderInlineEditRow('customers', record.id, record.name) : null })() : null}
      {confirmDialog}
    </SettingsWorkspacePage>
  )
}
