import { useEffect, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Field, SearchField } from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { TableEmptyState, TableToolbar } from '@trada/ui/table'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import type { ToastTone } from '@trada/ui/toast'
import type { BootstrapPayload, CustomerAssignmentsPayload, ProductRecord } from '../../../shared/types'
import { getProductInternalName } from '../../../shared/productDisplay'
import { requestErrorMessage, requestJson } from '../../api/client'
import { useMasterDataPreferences } from '../../components/masterDataPreferences'
import { PersonalPreferences } from '../../components/PersonalPreferences'
import { AccountsWorkspace } from '../accounts/AccountsWorkspace'
import { AppSettingsWorkspace } from '../settings/AppSettingsWorkspace'
import { canAccessFormDeskPermission, formatCustomerName } from '../../workspaceModel'

export type PreferencesHubTab = 'personal' | 'permissions' | 'account' | 'export'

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
  const [customerQuery, setCustomerQuery] = useState('')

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

  const filteredCustomers = bootstrap.masterData.customers.filter((customer) => {
    const q = customerQuery.trim().toLowerCase()
    if (!q) return true
    return formatCustomerName(customer).toLowerCase().includes(q)
      || (customer.shortName || '').toLowerCase().includes(q)
      || (customer.name || '').toLowerCase().includes(q)
  })

  return (
    <Panel title="账号客户权限">
      <Stack>
        <p>控制各制单员在制单台可见与可选用的 Folio 客户范围；管理员默认可见全部客户。</p>
        {loading ? <LoadingState message="正在加载客户权限…" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && data ? (
          <>
            <TableToolbar
              label="筛选往来主体"
              summary={`当前 ${filteredCustomers.length} 家`}
              onReset={customerQuery.trim() ? () => setCustomerQuery('') : undefined}
            >
              <SearchField
                ariaLabel="搜索往来主体"
                clearable
                placeholder="搜索客户名称或简称"
                size="compact"
                value={customerQuery}
                onValueChange={setCustomerQuery}
              />
            </TableToolbar>
            <ScrollArea className="trada-table-scroll-area" viewportClassName="table-viewport settings-table-viewport">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>往来主体（客户）</th>
                    <th>可操作制单员</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCustomers.length === 0 ? (
                    <TableEmptyState colSpan={2} title={customerQuery.trim() ? '没有匹配的客户' : '暂无客户'} message={customerQuery.trim() ? '请调整搜索关键词后重试。' : '请先在往来主体中维护客户资料。'} />
                  ) : filteredCustomers.map((customer) => {
                    const assigned = data.assignments[customer.id] ?? []
                    return (
                      <tr key={customer.id}>
                        <td>{formatCustomerName(customer)}</td>
                        <td>
                          <ChoiceSelectControl
                            allowMultiSelect
                            ariaLabel={`${customer.shortName || customer.name} 可操作制单员`}
                            label="可操作制单员"
                            allLabel="未分配"
                            disabled={readOnly || savingId === customer.id}
                            options={data.users.map((user) => ({ value: user.id, label: user.name || user.username }))}
                            selectedValues={assigned}
                            onSelectedValuesChange={(next) => void saveAssignment(customer.id, next)}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </ScrollArea>
          </>
        ) : null}
      </Stack>
    </Panel>
  )
}

function ProductSettingsPanel({
  bootstrap,
  readOnly,
  canWriteProductSettings,
  onBootstrapChange,
  onToast,
}: {
  bootstrap: BootstrapPayload
  readOnly: boolean
  canWriteProductSettings: boolean
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const [editingId, setEditingId] = useState('')
  const [aliasName, setAliasName] = useState('')
  const [unit, setUnit] = useState('')
  const [requiresContract, setRequiresContract] = useState(false)
  const [savingId, setSavingId] = useState('')
  const [productQuery, setProductQuery] = useState('')

  const favoriteIds = new Set(bootstrap.currentUser.favoriteProductIds ?? [])
  const filteredProducts = bootstrap.masterData.products.filter((product) => {
    const q = productQuery.trim().toLowerCase()
    if (!q) return true
    return getProductInternalName(product).toLowerCase().includes(q)
      || (product.aliasName || '').toLowerCase().includes(q)
      || (product.unit || '').toLowerCase().includes(q)
  })

  function beginEdit(product: ProductRecord) {
    setEditingId(product.id)
    setAliasName(product.aliasName)
    setUnit(product.unit)
    setRequiresContract(product.requiresContract)
  }

  async function toggleFavorite(product: ProductRecord, favorite: boolean) {
    if (readOnly) return
    setSavingId(product.id)
    try {
      const result = await requestJson<{ favoriteProductIds: string[] }>(`/api/product-preferences/${encodeURIComponent(product.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ favorite }),
      })
      onBootstrapChange({
        ...bootstrap,
        currentUser: { ...bootstrap.currentUser, favoriteProductIds: result.favoriteProductIds },
      })
    } catch (cause) {
      onToast(requestErrorMessage(cause, '常用产品更新失败。'), 'error')
    } finally {
      setSavingId('')
    }
  }

  async function saveSettings(product: ProductRecord) {
    if (readOnly || !canWriteProductSettings) return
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
    <Panel title="制单产品配置与常用收藏">
      <Stack>
        <p>产品全名与规格归属 Folio；此处仅维护 FormDesk 单据简称、单位、合同校验开关与个人常用收藏。</p>
        <TableToolbar
          label="筛选制单产品"
          summary={`当前 ${filteredProducts.length} 个`}
          onReset={productQuery.trim() ? () => setProductQuery('') : undefined}
        >
          <SearchField
            ariaLabel="搜索制单产品"
            clearable
            placeholder="搜索产品名称、单据简称或单位"
            size="compact"
            value={productQuery}
            onValueChange={setProductQuery}
          />
        </TableToolbar>
        <ScrollArea className="trada-table-scroll-area" viewportClassName="table-viewport settings-table-viewport">
          <table className="data-table">
            <thead>
              <tr>
                <th>Folio 产品</th>
                <th>单据简称</th>
                <th>单据单位</th>
                <th>必选合同</th>
                <th>我的常用</th>
                {canWriteProductSettings ? <th>操作</th> : null}
              </tr>
            </thead>
            <tbody>
              {filteredProducts.length === 0 ? (
                <TableEmptyState colSpan={canWriteProductSettings ? 6 : 5} title="没有匹配的产品" message="请调整搜索关键词后重试。" />
              ) : filteredProducts.map((product) => {
                const isEditing = editingId === product.id
                return (
                  <tr key={product.id}>
                    <td>{getProductInternalName(product)}</td>
                    <td>
                      {isEditing ? (
                        <Field aria-label="单据简称" label="单据简称" value={aliasName} onChange={setAliasName} />
                      ) : (
                        product.aliasName || '—'
                      )}
                    </td>
                    <td>
                      {isEditing ? (
                        <Field aria-label="单据单位" label="单据单位" value={unit} onChange={setUnit} />
                      ) : (
                        product.unit || '箱'
                      )}
                    </td>
                    <td>
                      {isEditing ? (
                        <Checkbox ariaLabel="必选合同" checked={requiresContract} onCheckedChange={setRequiresContract} />
                      ) : product.requiresContract ? (
                        '是'
                      ) : (
                        '否'
                      )}
                    </td>
                    <td>
                      <Checkbox
                        ariaLabel={`收藏 ${product.officialName}`}
                        checked={favoriteIds.has(product.id)}
                        disabled={readOnly || savingId === product.id}
                        onCheckedChange={(checked) => void toggleFavorite(product, checked)}
                      />
                    </td>
                    {canWriteProductSettings ? (
                      <td>
                        {isEditing ? (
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
                        )}
                      </td>
                    ) : null}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </ScrollArea>
      </Stack>
    </Panel>
  )
}

export function PreferencesHubWorkspace({
  bootstrap,
  initialTab = 'personal',
  onBootstrapChange,
  onToast,
}: {
  bootstrap: BootstrapPayload
  initialTab?: PreferencesHubTab
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const { readOnly } = useMasterDataPreferences()
  const canManageCustomerAssignments = canAccessFormDeskPermission(bootstrap.currentUser, 'formdesk.customerAssignments.manage')
  const canWriteProductSettings = canAccessFormDeskPermission(bootstrap.currentUser, 'formdesk.productSettings.write')
  const canExport =
    !Array.isArray(bootstrap.currentUser.modulePermissions?.effectivePermissionKeys) ||
    (bootstrap.currentUser.modulePermissions.effectivePermissionKeys.includes('formdesk.page.settings') &&
      bootstrap.currentUser.modulePermissions.effectivePermissionKeys.includes('formdesk.settings.exportData'))

  const options: Array<{ value: PreferencesHubTab; label: string }> = [
    { value: 'personal', label: '默认抬头与显示' },
    { value: 'permissions', label: '客户与产品配置' },
    { value: 'account', label: '账号与签名' },
    ...(canExport ? [{ value: 'export' as const, label: '数据导出' }] : []),
  ]

  const [tab, setTab] = useState<PreferencesHubTab>(() => (options.some((item) => item.value === initialTab) ? initialTab : 'personal'))

  useEffect(() => {
    if (options.some((item) => item.value === initialTab)) {
      setTab(initialTab)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab])

  const activeTab = options.some((item) => item.value === tab) ? tab : 'personal'

  return (
    <WorkspaceTabsPage
      title="权限与偏好"
      label="权限与偏好分区"
      options={options}
      value={activeTab}
      onChange={(next) => setTab(next as PreferencesHubTab)}
    >
      {activeTab === 'personal' ? (
        <PersonalPreferences embedded key={bootstrap.currentUser.id} bootstrap={bootstrap} onBootstrapChange={onBootstrapChange} />
      ) : null}
      {activeTab === 'permissions' ? (
        <Stack>
          {canManageCustomerAssignments ? (
            <CustomerPermissionsPanel bootstrap={bootstrap} readOnly={Boolean(readOnly)} onToast={onToast} />
          ) : null}
          <ProductSettingsPanel
            bootstrap={bootstrap}
            readOnly={Boolean(readOnly)}
            canWriteProductSettings={canWriteProductSettings}
            onBootstrapChange={onBootstrapChange}
            onToast={onToast}
          />
        </Stack>
      ) : null}
      {activeTab === 'account' ? (
        <AccountsWorkspace embedded bootstrap={bootstrap} onBootstrapChange={onBootstrapChange} onToast={onToast} />
      ) : null}
      {activeTab === 'export' && canExport ? (
        <AppSettingsWorkspace embedded bootstrap={bootstrap} onToast={onToast} />
      ) : null}
    </WorkspaceTabsPage>
  )
}
