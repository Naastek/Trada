import { useEffect, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Field, SelectField } from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import type { ToastTone } from '@trada/ui/toast'
import type { BootstrapPayload, CustomerAssignmentsPayload, ProductRecord, UserRecord } from '../../../shared/types'
import { getProductInternalName } from '../../../shared/productDisplay'
import { requestErrorMessage, requestJson } from '../../api/client'
import { AdminPreferencePanel } from '../../components/AdminPreferencePanel'
import { preferenceResources, useMasterDataPreferences, type PreferenceResource } from '../../components/masterDataPreferences'
import { canAccessFormDeskPermission, formatCustomerName, settingsPanelLabels } from '../../workspaceModel'
import { AppSettingsWorkspace } from './AppSettingsWorkspace'

export type FormDeskSettingsTab = 'customerPermissions' | 'userVisibility' | 'productSettings' | 'export'

const SETTINGS_TABS: readonly FormDeskSettingsTab[] = ['customerPermissions', 'userVisibility', 'productSettings', 'export']

export function getFormDeskSettingsCapabilities(user: UserRecord) {
  const canManageCustomerAssignments = user.modulePermissions
    ? canAccessFormDeskPermission(user, 'formdesk.customerAssignments.manage')
    : user.role === 'admin'
  const canWriteProductSettings = user.modulePermissions
    ? canAccessFormDeskPermission(user, 'formdesk.productSettings.write')
    : user.role === 'admin'
  const effectiveKeys = user.modulePermissions?.effectivePermissionKeys
  const canExport = Array.isArray(effectiveKeys)
    ? effectiveKeys.includes('formdesk.page.settings') && effectiveKeys.includes('formdesk.settings.exportData')
    : user.role === 'admin'

  return { canManageCustomerAssignments, canWriteProductSettings, canExport }
}

export function canAccessFormDeskSettings(user: UserRecord): boolean {
  const { canManageCustomerAssignments, canWriteProductSettings, canExport } = getFormDeskSettingsCapabilities(user)
  return canManageCustomerAssignments || canWriteProductSettings || canExport
}

function readUrlSettingsTab(): FormDeskSettingsTab | null {
  if (typeof window === 'undefined') return null
  const value = new URLSearchParams(window.location.search).get('tab')
  return value && SETTINGS_TABS.includes(value as FormDeskSettingsTab) ? (value as FormDeskSettingsTab) : null
}

function writeUrlSettingsTab(tab: FormDeskSettingsTab, defaultTab: FormDeskSettingsTab) {
  if (typeof window === 'undefined') return
  const params = new URLSearchParams(window.location.search)
  if (tab === defaultTab) params.delete('tab')
  else params.set('tab', tab)
  const search = params.toString()
  window.history.replaceState(null, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`)
}

function CustomerPermissionsPanel({
  bootstrap,
  readOnly,
  onToast,
}: {
  bootstrap: BootstrapPayload
  readOnly: boolean
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const [data, setData] = useState<CustomerAssignmentsPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [savingId, setSavingId] = useState('')

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    void requestJson<CustomerAssignmentsPayload>('/api/customer-assignments')
      .then((payload) => {
        if (active) setData(payload)
      })
      .catch((cause) => {
        if (active) setError(requestErrorMessage(cause, '客户权限加载失败，请重试。'))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [bootstrap.currentUser.id])

  async function saveAssignment(customerId: string, userIds: string[]) {
    if (readOnly) return
    setSavingId(customerId)
    try {
      const updated = await requestJson<CustomerAssignmentsPayload>(`/api/customer-assignments/${encodeURIComponent(customerId)}`, {
        method: 'PUT',
        body: JSON.stringify({ userIds }),
      })
      setData(updated)
      onToast('客户操作权限已更新。', 'success')
    } catch (cause) {
      onToast(requestErrorMessage(cause, '客户权限更新失败。'), 'error')
    } finally {
      setSavingId('')
    }
  }

  return (
    <Panel title="账号客户权限">
      <Stack>
        <p>控制各成员在制单台可见与可选用的 Folio 往来主体（客户）范围；系统管理员默认可见全部客户。</p>
        {loading ? <LoadingState motif="sync" message="正在加载客户权限…" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && data ? (
          <>
            <DataTable<BootstrapPayload['masterData']['customers'][number]>
              ariaLabel="往来主体可操作成员"
              rows={bootstrap.masterData.customers}
              rowKey={(customer) => customer.id}
              stickyFirstColumn
              tableId="formdesk.customer_assignments"
              viewMode="compact"
              viewProtection={{ inlineEditing: !readOnly }}
              viewportClassName="settings-table-viewport"
              emptyTitle="暂无客户"
              emptyMessage="请先在往来主体中维护客户资料。"
              columns={[
                {
                  key: 'customer',
                  title: '往来主体（客户）',
                  width: 'wide-content',
                  required: true,
                  getValue: (customer) => formatCustomerName(customer),
                  render: (customer) => formatCustomerName(customer),
                },
                {
                  key: 'users',
                  title: '可操作成员',
                  width: 'wide-actions',
                  allowOverflow: true,
                  render: (customer) => {
                    const assigned = data.assignments[customer.id] ?? []
                    return (
                      <ChoiceSelectControl
                        allowMultiSelect
                        ariaLabel={`${customer.shortName || customer.name} 可操作成员`}
                        label="可操作成员"
                        allLabel="未分配"
                        disabled={readOnly || savingId === customer.id}
                        options={data.users.map((user) => ({ value: user.id, label: user.name || user.username }))}
                        selectedValues={assigned}
                        onSelectedValuesChange={(next) => void saveAssignment(customer.id, next)}
                      />
                    )
                  },
                },
              ] satisfies DataTableColumn<BootstrapPayload['masterData']['customers'][number]>[]}
            />
          </>
        ) : null}
      </Stack>
    </Panel>
  )
}

function UserVisibilitySettingsPanel({ onSaved }: { onSaved: () => void }) {
  const [resource, setResource] = useState<PreferenceResource>('customers')

  return (
    <Panel title="全员资料可见性">
      <Stack>
        <SelectField
          showEmptyOption={false}
          label="资料类型"
          ariaLabel="资料类型"
          value={resource}
          options={preferenceResources.map((key) => ({ value: key, label: settingsPanelLabels[key] }))}
          sortOptions={false}
          onChange={(value) => setResource(value as PreferenceResource)}
        />
        <AdminPreferencePanel key={resource} resource={resource} onSaved={onSaved} />
      </Stack>
    </Panel>
  )
}

function ProductSettingsAdminPanel({
  bootstrap,
  readOnly,
  onBootstrapChange,
  onToast,
}: {
  bootstrap: BootstrapPayload
  readOnly: boolean
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const [editingId, setEditingId] = useState('')
  const [aliasName, setAliasName] = useState('')
  const [unit, setUnit] = useState('')
  const [requiresContract, setRequiresContract] = useState(false)
  const [savingId, setSavingId] = useState('')
  const products = bootstrap.masterData.products

  function beginEdit(product: ProductRecord) {
    setEditingId(product.id)
    setAliasName(product.aliasName)
    setUnit(product.unit)
    setRequiresContract(product.requiresContract)
  }

  async function saveSettings(product: ProductRecord) {
    if (readOnly) return
    setSavingId(product.id)
    try {
      const updated = await requestJson<ProductRecord>(`/api/product-settings/${encodeURIComponent(product.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ aliasName, unit, requiresContract }),
      })
      onBootstrapChange({
        ...bootstrap,
        masterData: {
          ...bootstrap.masterData,
          products: bootstrap.masterData.products.map((item) => (item.id === updated.id ? updated : item)),
        },
      })
      setEditingId('')
      onToast('制单产品配置已保存。', 'success')
    } catch (cause) {
      onToast(requestErrorMessage(cause, '制单产品配置保存失败。'), 'error')
    } finally {
      setSavingId('')
    }
  }

  return (
    <Panel title="制单产品配置">
      <Stack>
        <p>产品全名与规格归属 Folio；此处维护 FormDesk 全局单据简称、单位与合同校验开关。</p>
        <DataTable<ProductRecord>
          ariaLabel="制单产品配置"
          rows={products}
          rowKey={(product) => product.id}
          stickyFirstColumn
          tableId="formdesk.product_settings"
          viewMode="compact"
          viewProtection={{ inlineEditing: Boolean(editingId) }}
          viewportClassName="settings-table-viewport"
          emptyTitle="没有匹配的产品"
          emptyMessage="请调整搜索关键词后重试。"
          columns={[
            {
              key: 'product',
              title: 'Folio 产品',
              width: 'wide-content',
              required: true,
              getValue: (product) => getProductInternalName(product),
              render: (product) => getProductInternalName(product),
            },
            {
              key: 'alias',
              title: '单据简称',
              width: 'content',
              allowOverflow: true,
              getValue: (product) => product.aliasName || '',
              render: (product) =>
                editingId === product.id ? (
                  <Field aria-label="单据简称" label="单据简称" value={aliasName} onChange={setAliasName} />
                ) : (
                  product.aliasName || '—'
                ),
            },
            {
              key: 'unit',
              title: '单据单位',
              width: 'status',
              allowOverflow: true,
              filterType: 'enum',
              getValue: (product) => product.unit || '箱',
              render: (product) =>
                editingId === product.id ? (
                  <Field aria-label="单据单位" label="单据单位" value={unit} onChange={setUnit} />
                ) : (
                  product.unit || '箱'
                ),
            },
            {
              key: 'contract',
              title: '必选合同',
              width: 'status',
              filterType: 'enum',
              getValue: (product) => (product.requiresContract ? '是' : '否'),
              render: (product) =>
                editingId === product.id ? (
                  <Checkbox ariaLabel="必选合同" checked={requiresContract} onCheckedChange={setRequiresContract} />
                ) : product.requiresContract ? (
                  '是'
                ) : (
                  '否'
                ),
            },
            {
              key: 'actions',
              title: '操作',
              width: 'actions',
              align: 'right',
              resizable: false,
              render: (product) =>
                editingId === product.id ? (
                  <div className="data-table__actions">
                    <Button variant="primary" disabled={readOnly || savingId === product.id} onClick={() => void saveSettings(product)}>
                      保存
                    </Button>
                    <Button disabled={savingId === product.id} onClick={() => setEditingId('')}>
                      取消
                    </Button>
                  </div>
                ) : (
                  <Button disabled={readOnly} onClick={() => beginEdit(product)}>
                    配置
                  </Button>
                ),
            },
          ] satisfies DataTableColumn<ProductRecord>[]}
        />
      </Stack>
    </Panel>
  )
}

export function FormDeskSettingsWorkspace({
  bootstrap,
  onBootstrapChange,
  onToast,
}: {
  bootstrap: BootstrapPayload
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const preferences = useMasterDataPreferences()
  const { canManageCustomerAssignments, canWriteProductSettings, canExport } = getFormDeskSettingsCapabilities(bootstrap.currentUser)

  const options: Array<{ value: FormDeskSettingsTab; label: string }> = [
    ...(canManageCustomerAssignments ? [
      { value: 'customerPermissions' as const, label: '客户权限' },
      { value: 'userVisibility' as const, label: '资料可见性' },
    ] : []),
    ...(canWriteProductSettings ? [{ value: 'productSettings' as const, label: '产品配置' }] : []),
    ...(canExport ? [{ value: 'export' as const, label: '数据导出' }] : []),
  ]

  const defaultTab = options[0]?.value ?? 'customerPermissions'
  const [tab, setTab] = useState<FormDeskSettingsTab>(() => {
    const requested = readUrlSettingsTab()
    return requested && options.some((item) => item.value === requested) ? requested : defaultTab
  })

  const activeTab = options.some((item) => item.value === tab) ? tab : defaultTab

  function handleTabChange(next: string) {
    const resolved = next as FormDeskSettingsTab
    setTab(resolved)
    writeUrlSettingsTab(resolved, defaultTab)
  }

  return (
    <WorkspaceTabsPage
      title="FormDesk 设置"
      label="FormDesk 设置分区"
      options={options}
      value={activeTab}
      onChange={handleTabChange}
    >
      {activeTab === 'customerPermissions' && canManageCustomerAssignments ? (
        <CustomerPermissionsPanel bootstrap={bootstrap} readOnly={Boolean(preferences.readOnly)} onToast={onToast} />
      ) : null}
      {activeTab === 'userVisibility' && canManageCustomerAssignments ? (
        <UserVisibilitySettingsPanel onSaved={preferences.reload} />
      ) : null}
      {activeTab === 'productSettings' && canWriteProductSettings ? (
        <ProductSettingsAdminPanel
          bootstrap={bootstrap}
          readOnly={Boolean(preferences.readOnly)}
          onBootstrapChange={onBootstrapChange}
          onToast={onToast}
        />
      ) : null}
      {activeTab === 'export' && canExport ? (
        <AppSettingsWorkspace embedded bootstrap={bootstrap} onToast={onToast} />
      ) : null}
    </WorkspaceTabsPage>
  )
}
