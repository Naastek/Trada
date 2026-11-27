import { ScrollArea } from '@trada/ui/scrollArea'
import { useEffect, useMemo, useState } from 'react'
import { getTradaApp } from '@trada/shared/appManifest'
import { MODULE_KEYS, type ModuleKey } from '@trada/shared/moduleAccess'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Page } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { TableToolbar } from '@trada/ui/table'

import { requestErrorMessage,
  getBusinessPermissions,
  getModuleAccessStatus,
  listAccounts,
  type AccountStatus,
  type AppPagePermissionState,
  type BusinessPermissionCatalogItem,
  type AccountWithGrants,
  type BusinessPermissions,
  type CurrentAccount,
  type FormDeskBusinessPermissions,
  type ModuleAccessStatus,
  type ModuleAccessStatusResponse,
  type ModulePermissionResult,
  type SealBusinessPermissions,
  type StokaBusinessPermissions,
  type StokaRole,
  type StokaRolePermissionItem,
} from '../api'

const MODULE_OPTIONS: Array<{ key: ModuleKey; label: string }> = MODULE_KEYS.map((key) => ({
  key,
  label: getTradaApp(key).label,
}))

function accountDisplayName(account: AccountWithGrants | CurrentAccount) {
  return account.displayName?.trim() || account.username
}

function accountStatusLabel(status: AccountStatus) {
  return status === 'active' ? '启用' : '停用'
}

function accountTypeLabel(account: AccountWithGrants | CurrentAccount) {
  return account.isPlatformAdmin ? '平台管理员' : '普通账号'
}

function accountGrantEnabled(account: AccountWithGrants, moduleKey: ModuleKey) {
  if (account.isPlatformAdmin) return account.status === 'active'
  return account.grants.some((grant) => grant.moduleKey === moduleKey && grant.enabled)
}

function stokaLocalStatusLabel(status: 'active' | 'inactive' | null | undefined) {
  if (status === 'active') return '启用'
  if (status === 'inactive') return '停用'
  return '未返回'
}

function stokaRoleLabel(role: StokaRole) {
  const labels: Record<StokaRole, string> = {
    admin: '管理员',
    planner: '计划员',
    sales_assistant: '销售助理',
    key_account: 'KA',
    upstream_china: '库存更新员',
    upstream_singapore: '船期计划员',
    dashboard_viewer: '总览看板',
  }

  return labels[role] ?? role
}

function moduleData<T>(result: ModulePermissionResult<T> | undefined) {
  return result?.ok ? result.data : null
}

function moduleErrorMessage<T>(result: ModulePermissionResult<T> | undefined) {
  return result && !result.ok ? result.error.message : ''
}

function PermissionModuleUnavailableState({ error, message }: { error?: string; message: string }) {
  return error
    ? <ErrorState message={error} />
    : <EmptyState title={null} message={message} />
}

function moduleAccessStatusDescription(status: ModuleAccessStatus | undefined) {
  if (!status) return '模块未返回入口状态'
  if (status.canOpen) return status.moduleKey === 'expenses' || status.moduleKey === 'label' || status.moduleKey === 'pacta' ? 'App 开通状态已满足' : '共享访问和模块资料已满足'
  if (!status.grantEnabled) return '共享访问未开通'
  if (!status.profileLinked) return '模块资料未初始化'
  if (status.localStatus === 'inactive') return '模块本地状态停用'
  return '入口条件未满足'
}


function rolePermissionDetails(
  permissions: StokaBusinessPermissions | null | undefined,
  role: StokaRole | undefined,
): StokaRolePermissionItem[] {
  if (!role) return []
  const fromProfile = permissions?.profile?.modulePermissions.permissions
  if (fromProfile?.length) return fromProfile

  return permissions?.rolePermissions.find((permissionSet) => permissionSet.role === role)?.permissions ?? []
}

function groupedPermissionItems(catalog: BusinessPermissionCatalogItem[]) {
  const groups = new Map<string, BusinessPermissionCatalogItem[]>()

  for (const item of catalog) {
    const group = item.group || '未分组'
    groups.set(group, [...(groups.get(group) ?? []), item])
  }

  return [...groups.entries()]
}

function PagePermissionDebugResult({
  moduleLabel,
  pagePermissions,
}: {
  moduleLabel: string
  pagePermissions: AppPagePermissionState | null | undefined
}) {
  if (!pagePermissions) {
    return (
      <section className="permission-debug-page-permissions" aria-label={`${moduleLabel} 有效页面权限`}>
        <h3>{moduleLabel} 有效页面权限</h3>
        <EmptyState title={null} message="模块暂未返回页面权限结果。" />
      </section>
    )
  }

  const effectiveKeys = new Set(pagePermissions.effectivePermissionKeys)

  return (
    <section className="permission-debug-page-permissions" aria-label={`${moduleLabel} 有效页面权限`}>
      <h3>{moduleLabel} 有效页面权限</h3>
      <p className="summary-copy">
        {pagePermissions.locked ? '平台管理员全量命中' : `角色默认：${pagePermissions.roleLabel}`}
      </p>
      <div className="permission-debug-page-groups">
        {groupedPermissionItems(pagePermissions.catalog).map(([group, items]) => (
          <div className="permission-debug-page-group" key={group}>
            <strong>{group}</strong>
            {items.map((item) => {
              const hit = effectiveKeys.has(item.key)

              return (
                <div className="permission-debug-page-item" key={item.key}>
                  <span>{item.label}</span>
                  <em className={hit ? 'permission-result permission-result--hit' : 'permission-result'}>
                    {hit ? '命中' : '未命中'}
                  </em>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </section>
  )
}

interface PermissionDebugProps {
  currentAccount: CurrentAccount
}

export function PermissionDebug({ currentAccount }: PermissionDebugProps) {
  const [accounts, setAccounts] = useState<AccountWithGrants[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState('')
  const [permissions, setPermissions] = useState<BusinessPermissions | null>(null)
  const [moduleAccessStatus, setModuleAccessStatus] = useState<ModuleAccessStatusResponse | null>(null)
  const [isLoadingAccounts, setIsLoadingAccounts] = useState(true)
  const [isLoadingPermissions, setIsLoadingPermissions] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')

  useEffect(() => {
    let isCurrent = true

    async function loadAccounts() {
      setIsLoadingAccounts(true)
      setErrorMessage('')

      try {
        const response = await listAccounts()
        if (!isCurrent) return

        setAccounts(response.accounts)
        setSelectedAccountId((currentSelectedId) => {
          if (currentSelectedId && response.accounts.some((account) => account.id === currentSelectedId)) {
            return currentSelectedId
          }

          return response.accounts.find((account) => account.id !== currentAccount.id)?.id ?? response.accounts[0]?.id ?? ''
        })
      } catch (error) {
        if (!isCurrent) return
        setErrorMessage(requestErrorMessage(error, '无法加载账号列表'))
      } finally {
        if (isCurrent) {
          setIsLoadingAccounts(false)
        }
      }
    }

    void loadAccounts()

    return () => {
      isCurrent = false
    }
  }, [currentAccount.id])

  const selectedAccount = useMemo(
    () => accounts.find((account) => account.id === selectedAccountId) ?? null,
    [accounts, selectedAccountId],
  )

  useEffect(() => {
    if (!selectedAccount) {
      setPermissions(null)
      setModuleAccessStatus(null)
      return
    }

    let isCurrent = true
    const targetAccountId = selectedAccount.id

    async function loadPermissionSnapshot() {
      setIsLoadingPermissions(true)
      setErrorMessage('')
      setPermissions(null)
      setModuleAccessStatus(null)

      try {
        const [accessStatusResponse, permissionsResponse] = await Promise.all([
          getModuleAccessStatus(targetAccountId),
          getBusinessPermissions(targetAccountId),
        ])

        if (!isCurrent) return
        setModuleAccessStatus(accessStatusResponse)
        setPermissions(permissionsResponse)
      } catch (error) {
        if (!isCurrent) return
        setErrorMessage(requestErrorMessage(error, '无法加载权限检查视角'))
      } finally {
        if (isCurrent) {
          setIsLoadingPermissions(false)
        }
      }
    }

    void loadPermissionSnapshot()

    return () => {
      isCurrent = false
    }
  }, [selectedAccount])

  const formDeskPermissions = moduleData<FormDeskBusinessPermissions>(permissions?.formdesk)
  const stokaPermissions = moduleData<StokaBusinessPermissions>(permissions?.stoka)
  const sealPermissions = moduleData<SealBusinessPermissions>(permissions?.seal)
  const formDeskProfile = formDeskPermissions?.profile ?? null
  const stokaProfile = stokaPermissions?.profile ?? null
  const sealProfile = sealPermissions?.profile ?? null
  const allowedCustomers =
    formDeskPermissions?.customers.filter((customer) => formDeskProfile?.customerIds.includes(customer.id)) ?? []
  const stokaDefaultManagedCustomerIds = new Set(stokaProfile?.defaultManagedCustomerIds ?? [])
  const stokaPermissionDetails = rolePermissionDetails(stokaPermissions, stokaProfile?.role)

  return (
    <Page
      className="manager-screen permission-debug-screen"
      title="权限检查"
    >

      <TableToolbar className="permission-debug-picker" label="权限检查筛选">
        <ChoiceSelectControl
          ariaLabel="选择检查账号"
          disabled={isLoadingAccounts || accounts.length === 0}
          label="选择检查账号"
          options={accounts.map((account) => ({ value: account.id, label: `${accountDisplayName(account)}（${account.username}）` }))}
          selectedValues={selectedAccountId ? [selectedAccountId] : []}
          showEmptyOption={false}
          sortOptions={false}
          onSelectedValuesChange={(values) => {
            if (values[0]) setSelectedAccountId(values[0])
          }}
        />
      </TableToolbar>

      {errorMessage ? <ErrorState message={errorMessage} /> : null}
      {isLoadingAccounts ? <LoadingState message="正在加载账号..." /> : null}

      {selectedAccount ? (
        <div className="permission-debug-layout">
          <section className="panel permission-debug-target-card" aria-labelledby="permission-debug-target-title">
            <div className="panel-heading">
              <div className="panel-title-row">
                <h2 id="permission-debug-target-title">目标账号</h2>
              </div>
            </div>
            <p className="permission-debug-viewing">
              正在查看：{accountDisplayName(selectedAccount)}（{selectedAccount.username}）
            </p>
            <dl className="field-list compact-field-list">
              <div>
                <dt>认证用户 ID</dt>
                <dd>{selectedAccount.id}</dd>
              </div>
              <div>
                <dt>状态</dt>
                <dd>
                  <span className={`status-pill status-${selectedAccount.status}`}>
                    {accountStatusLabel(selectedAccount.status)}
                  </span>
                </dd>
              </div>
              <div>
                <dt>账号类型</dt>
                <dd>{accountTypeLabel(selectedAccount)}</dd>
              </div>
              {MODULE_OPTIONS.map((module) => (
                <div key={module.key}>
                  <dt>{module.label} 共享访问</dt>
                  <dd>{accountGrantEnabled(selectedAccount, module.key) ? '已开通' : '未开通'}</dd>
                </div>
              ))}
            </dl>
          </section>

          <div className="permission-debug-result">
            {isLoadingPermissions ? <LoadingState message="正在加载权限结果..." /> : null}

            <section className="module-entry-status" aria-labelledby="permission-debug-entry-title">
              <h2 id="permission-debug-entry-title">模块可进入状态</h2>
              {moduleAccessStatus ? (
                <div className="module-entry-status-list">
                  {MODULE_OPTIONS.map((module) => {
                    const status = moduleAccessStatus[module.key]

                    return (
                      <div className="module-entry-status-item" key={module.key}>
                        <div>
                          <strong>{module.label}</strong>
                          <span>{moduleAccessStatusDescription(status)}</span>
                          <span>{status?.blockingReason ?? '已满足进入条件'}</span>
                        </div>
                        <div className="module-entry-status-actions">
                          <span className={`status-pill ${status?.canOpen ? 'status-active' : 'status-disabled'}`}>
                            {status?.canOpen ? '可进入' : '不可进入'}
                          </span>

                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : !isLoadingPermissions ? (
                <EmptyState title={null} message="请选择账号后查看模块入口状态。" />
              ) : null}
            </section>

            <div className="permission-debug-grid">
              <section className="panel account-card" aria-labelledby="permission-debug-formdesk-title">
                <div className="panel-heading">
                  <div className="panel-title-row">
                    <h2 id="permission-debug-formdesk-title">FormDesk 客户权限</h2>
                  </div>
                </div>
                {formDeskProfile ? (
                  <>
                    <dl className="module-summary-list">
                      <div>
                        <dt>模块账号</dt>
                        <dd>{formDeskProfile.displayName || formDeskProfile.username}</dd>
                      </div>
                      <div>
                        <dt>客户数量</dt>
                        <dd>{allowedCustomers.length}</dd>
                      </div>
                    </dl>
                    <div className="debug-readonly-list">
                      {allowedCustomers.length > 0 ? (
                        allowedCustomers.map((customer) => (
                          <div className="debug-readonly-item" key={customer.id}>
                            <span>{customer.name}</span>
                            <strong>{customer.shortName || customer.status}</strong>
                          </div>
                        ))
                      ) : (
                        <EmptyState title={null} message="未分配客户权限。" />
                      )}
                    </div>
                    <PagePermissionDebugResult
                      moduleLabel="FormDesk"
                      pagePermissions={formDeskPermissions?.pagePermissions}
                    />
                  </>
                ) : (
                  <PermissionModuleUnavailableState
                    error={moduleErrorMessage(permissions?.formdesk)}
                    message="这个账号的 FormDesk 模块资料正在初始化或未返回。"
                  />
                )}
              </section>

              <section className="panel account-card" aria-labelledby="permission-debug-stoka-title">
                <div className="panel-heading">
                  <div className="panel-title-row">
                    <h2 id="permission-debug-stoka-title">Stoka 角色权限</h2>
                  </div>
                </div>
                {stokaProfile ? (
                  <>
                    <dl className="module-summary-list">
                      <div>
                        <dt>当前角色</dt>
                        <dd>{stokaRoleLabel(stokaProfile.role)}</dd>
                      </div>
                      <div>
                        <dt>本地状态</dt>
                        <dd>{stokaLocalStatusLabel(stokaProfile.status)}</dd>
                      </div>
                    </dl>
                    <div className="role-permission-list">
                      {stokaPermissionDetails.length > 0 ? (
                        stokaPermissionDetails.map((permission) => (
                          <div className="role-permission-item" key={`${permission.label}-${permission.access}`}>
                            <span>{permission.label}</span>
                            <strong>{permission.access}</strong>
                          </div>
                        ))
                      ) : (
                        <EmptyState title={null} message="Stoka 暂未返回这个角色的权限明细。" />
                      )}
                    </div>
                    <div className="module-permission-form">
                      <strong>默认管理客户</strong>
                      <ScrollArea className="checkbox-grid-scroll-area" viewportClassName="checkbox-grid" >
                        {stokaPermissions?.customers.length ? (
                          stokaPermissions.customers.map((customer) => (
                            <Checkbox
                                ariaLabel={customer.name}
                                checked={stokaDefaultManagedCustomerIds.has(customer.id)}
                                className="checkbox-row"
                                disabled
                                key={customer.id}
                                readOnly
                              >
                              <span>{customer.name}</span>
                            </Checkbox>
                          ))
                        ) : (
                          <EmptyState title={null} message="Stoka 暂未返回客户清单。" />
                        )}
                      </ScrollArea>
                    </div>
                    <PagePermissionDebugResult
                      moduleLabel="Stoka"
                      pagePermissions={stokaPermissions?.pagePermissions}
                    />
                  </>
                ) : (
                  <PermissionModuleUnavailableState
                    error={moduleErrorMessage(permissions?.stoka)}
                    message="这个账号的 Stoka 模块资料正在初始化或未返回。"
                  />
                )}
              </section>

              <section className="panel account-card" aria-labelledby="permission-debug-seal-title">
                <div className="panel-heading">
                  <div className="panel-title-row">
                    <h2 id="permission-debug-seal-title">Seal 用印边界</h2>
                  </div>
                </div>
                {sealProfile ? (
                  <>
                    <dl className="module-summary-list">
                      <div>
                        <dt>模块账号</dt>
                        <dd>{sealProfile.displayName || sealProfile.username}</dd>
                      </div>
                      <div>
                        <dt>本地状态</dt>
                        <dd>{sealProfile.status === 'inactive' ? '停用' : '启用'}</dd>
                      </div>
                    </dl>
                    <p className="summary-copy">
                      {sealPermissions?.note || 'Seal 的用印权限、印章库、签名库和归档审计由 Seal 模块独立管理。'}
                    </p>
                    <PagePermissionDebugResult
                      moduleLabel="Seal"
                      pagePermissions={sealPermissions?.pagePermissions}
                    />
                  </>
                ) : (
                  <PermissionModuleUnavailableState
                    error={moduleErrorMessage(permissions?.seal)}
                    message="这个账号的 Seal 模块资料正在初始化或未返回。"
                  />
                )}
              </section>
            </div>
          </div>
        </div>
      ) : !isLoadingAccounts ? (
        <EmptyState title={null} message="暂无可调试账号。" />
      ) : null}
    </Page>
  )
}
