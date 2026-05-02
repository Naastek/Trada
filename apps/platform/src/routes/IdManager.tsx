import { useEffect, useMemo, useState } from 'react'
import { KeyRound, Search, ShieldCheck, X } from 'lucide-react'
import type { ModuleGrant, ModuleKey } from '@trada/shared/moduleAccess'

import {
  getBusinessPermissions,
  listAccounts,
  resetAccountPassword,
  setFormDeskCustomerPermissions,
  setAccountStatus,
  setModuleGrant,
  setStokaBusinessRole,
  type AccountStatus,
  type AccountWithGrants,
  type BusinessPermissions,
  type FormDeskPermissionProfile,
  type PublicAccount,
  type StokaLocalStatus,
  type StokaPermissionProfile,
  type StokaRole,
} from '../api'
import { AccountTable } from '../components/AccountTable'
import { ChangeOwnPasswordPanel } from '../components/ChangeOwnPasswordPanel'
import { ModuleGrantPanel } from '../components/ModuleGrantPanel'

interface IdManagerProps {
  currentAccount: PublicAccount
}

type ModuleFilter = 'all' | ModuleKey
type StatusFilter = 'all' | AccountStatus

const STOKA_ROLE_OPTIONS: Array<{ value: StokaRole; label: string }> = [
  { value: 'admin', label: '管理员' },
  { value: 'planner', label: '计划员' },
  { value: 'upstream_china', label: '上游中国库存' },
  { value: 'upstream_singapore', label: '上游新加坡船期' },
  { value: 'dashboard_viewer', label: '总览看板' },
]

function accountStatusLabel(status: AccountStatus) {
  return status === 'active' ? '启用' : '停用'
}

function stokaLocalStatusLabel(status: StokaLocalStatus) {
  return status === 'active' ? '启用' : '停用'
}

function accountMatchesModule(account: AccountWithGrants, moduleFilter: ModuleFilter) {
  if (moduleFilter === 'all') {
    return true
  }

  return account.grants.some((grant) => grant.moduleKey === moduleFilter && grant.enabled)
}

function mergeGrant(account: AccountWithGrants, grant: ModuleGrant): AccountWithGrants {
  return {
    ...account,
    grants: account.grants.map((currentGrant) => (currentGrant.moduleKey === grant.moduleKey ? grant : currentGrant)),
  }
}

export function IdManager({ currentAccount }: IdManagerProps) {
  const [accounts, setAccounts] = useState<AccountWithGrants[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null)
  const [usernameFilter, setUsernameFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [moduleFilter, setModuleFilter] = useState<ModuleFilter>('all')
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    async function load() {
      setIsLoading(true)
      setError('')

      try {
        const response = await listAccounts()
        setAccounts(response.accounts)
        setSelectedAccountId((currentSelectedAccountId) => currentSelectedAccountId ?? response.accounts[0]?.id ?? null)
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : '无法加载账号')
      } finally {
        setIsLoading(false)
      }
    }

    void load()
  }, [])

  const filteredAccounts = useMemo(() => {
    const normalizedUsername = usernameFilter.trim().toLowerCase()

    return accounts.filter((account) => {
      const matchesUsername = normalizedUsername ? account.username.toLowerCase().includes(normalizedUsername) : true
      const matchesStatus = statusFilter === 'all' || account.status === statusFilter

      return matchesUsername && matchesStatus && accountMatchesModule(account, moduleFilter)
    })
  }, [accounts, moduleFilter, statusFilter, usernameFilter])

  const selectedAccount = accounts.find((account) => account.id === selectedAccountId) ?? null

  async function updateGrant(moduleKey: ModuleKey, enabled: boolean, confirmation?: string) {
    if (!selectedAccount) {
      throw new Error('请先选择账号')
    }

    const response = await setModuleGrant(selectedAccount.id, moduleKey, enabled, confirmation)
    setAccounts((currentAccounts) =>
      currentAccounts.map((account) => (account.id === selectedAccount.id ? mergeGrant(account, response.grant) : account)),
    )

    return response.grant
  }

  function updateAccountStatusInState(account: PublicAccount) {
    setAccounts((currentAccounts) =>
      currentAccounts.map((currentAccount) =>
        currentAccount.id === account.id ? { ...currentAccount, ...account } : currentAccount,
      ),
    )
  }

  return (
    <main className="admin-shell">
      <header className="admin-header">
        <div>
          <p className="eyebrow">PassAuth</p>
          <h1>PassAuth 账号管理</h1>
          <p className="header-copy">当前登录：{currentAccount.username}。统一管理账号状态、模块访问和业务权限入口。</p>
        </div>
        <span className="admin-badge">
          <ShieldCheck aria-hidden="true" size={16} />
          平台管理员
        </span>
      </header>

      <ChangeOwnPasswordPanel />

      <section className="filters-bar" aria-label="账号筛选">
        <label className="search-field">
          <Search aria-hidden="true" size={16} />
          <span className="sr-only">按用户名筛选</span>
          <input
            aria-label="按用户名筛选"
            placeholder="筛选用户名"
            value={usernameFilter}
            onChange={(event) => setUsernameFilter(event.target.value)}
          />
        </label>
        <label>
          状态
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}>
            <option value="all">全部状态</option>
            <option value="active">启用</option>
            <option value="disabled">停用</option>
          </select>
        </label>
        <label>
          模块访问
          <select value={moduleFilter} onChange={(event) => setModuleFilter(event.target.value as ModuleFilter)}>
            <option value="all">全部模块</option>
            <option value="formdesk">已开通 FormDesk</option>
            <option value="stoka">已开通 Stoka</option>
          </select>
        </label>
      </section>

      {error ? <p className="error-message">{error}</p> : null}
      {isLoading ? <p className="loading-state">正在加载共享账号...</p> : null}

      <div className="manager-layout">
        <section className="table-panel" aria-label="账号表格">
          <AccountTable
            accounts={filteredAccounts}
            selectedAccountId={selectedAccountId}
            onSelect={(account) => setSelectedAccountId(account.id)}
          />
        </section>

        <AccountDetailPanel
          account={selectedAccount}
          isCurrentAccount={selectedAccount?.id === currentAccount.id}
          onClose={() => setSelectedAccountId(null)}
          onGrantChange={updateGrant}
          onPasswordReset={resetAccountPassword}
          onStatusChange={async (account, status, confirmation) => {
            const response = await setAccountStatus(account.id, status, confirmation)
            updateAccountStatusInState(response.account)
          }}
        />
      </div>
    </main>
  )
}

interface AccountDetailPanelProps {
  account: AccountWithGrants | null
  isCurrentAccount: boolean
  onClose: () => void
  onGrantChange: (moduleKey: ModuleKey, enabled: boolean, confirmation?: string) => Promise<ModuleGrant>
  onPasswordReset: (accountId: string, newPassword: string, confirmation: string) => Promise<{ ok: true }>
  onStatusChange: (account: AccountWithGrants, status: AccountStatus, confirmation: string) => Promise<void>
}

function AccountDetailPanel({
  account,
  isCurrentAccount,
  onClose,
  onGrantChange,
  onPasswordReset,
  onStatusChange,
}: AccountDetailPanelProps) {
  const [resetOpen, setResetOpen] = useState(false)
  const [temporaryPassword, setTemporaryPassword] = useState('')
  const [resetConfirmation, setResetConfirmation] = useState('')
  const [resetMessage, setResetMessage] = useState('')
  const [statusConfirmation, setStatusConfirmation] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [isResetting, setIsResetting] = useState(false)
  const [isChangingStatus, setIsChangingStatus] = useState(false)

  useEffect(() => {
    setResetOpen(false)
    setTemporaryPassword('')
    setResetConfirmation('')
    setResetMessage('')
    setStatusConfirmation('')
    setStatusMessage('')
  }, [account?.id])

  if (!account) {
    return (
      <aside className="detail-panel detail-panel-empty" aria-label="账号详情">
        <p>请选择一个账号，查看共享字段和模块授权。</p>
      </aside>
    )
  }

  const activeAccount = account
  const nextStatus: AccountStatus = activeAccount.status === 'active' ? 'disabled' : 'active'
  const canReset = temporaryPassword.trim().length >= 8 && resetConfirmation === activeAccount.username && !isResetting
  const canChangeStatus = statusConfirmation === activeAccount.username && !isChangingStatus

  async function submitPasswordReset() {
    setIsResetting(true)
    setResetMessage('')

    try {
      await onPasswordReset(activeAccount.id, temporaryPassword.trim(), resetConfirmation)
      setResetMessage('密码重置完成')
      setTemporaryPassword('')
      setResetConfirmation('')
    } catch (error) {
      setResetMessage(error instanceof Error ? error.message : '密码重置失败')
    } finally {
      setIsResetting(false)
    }
  }

  async function submitStatusChange() {
    setIsChangingStatus(true)
    setStatusMessage('')

    try {
      await onStatusChange(activeAccount, nextStatus, statusConfirmation)
      setStatusMessage(`账号已${accountStatusLabel(nextStatus)}`)
      setStatusConfirmation('')
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : '账号状态更新失败')
    } finally {
      setIsChangingStatus(false)
    }
  }

  return (
    <aside className="detail-panel" aria-label="账号详情">
      <div className="detail-header">
        <div>
          <p className="eyebrow">共享账号</p>
          <h2>{activeAccount.username}</h2>
        </div>
        <button className="icon-button" type="button" aria-label="关闭账号详情" onClick={onClose}>
          <X aria-hidden="true" size={16} />
        </button>
      </div>

      <dl className="field-list">
        <div>
          <dt>认证用户 ID</dt>
          <dd>{activeAccount.id}</dd>
        </div>
        <div>
          <dt>状态</dt>
          <dd>
            <span className={`status-pill status-${activeAccount.status}`}>{accountStatusLabel(activeAccount.status)}</span>
          </dd>
        </div>
        <div>
          <dt>平台管理员</dt>
          <dd>{activeAccount.isPlatformAdmin ? '是' : '否'}</dd>
        </div>
      </dl>

      <ModuleGrantPanel account={activeAccount} onChange={onGrantChange} />
      <BusinessPermissionPanel account={activeAccount} />

      {isCurrentAccount ? (
        <section className="detail-section" aria-labelledby="self-admin-title">
          <div className="section-title-row">
            <KeyRound aria-hidden="true" size={16} />
            <h3 id="self-admin-title">当前管理员保护</h3>
          </div>
          <p className="summary-copy">
            当前登录管理员不能在这里修改自己的账号状态。请使用普通密码修改流程，或由另一位平台管理员处理账号状态变更。
          </p>
        </section>
      ) : (
        <>
          <section className="detail-section" aria-labelledby="password-reset-title">
            <div className="section-title-row">
              <KeyRound aria-hidden="true" size={16} />
              <h3 id="password-reset-title">重置密码</h3>
            </div>
            {!resetOpen ? (
              <button className="secondary-button" type="button" onClick={() => setResetOpen(true)}>
                重置密码
              </button>
            ) : (
              <div className="confirm-stack">
                <label>
                  临时密码
                  <input
                    type="password"
                    value={temporaryPassword}
                    onChange={(event) => setTemporaryPassword(event.target.value)}
                  />
                </label>
                <label>
                  输入 {activeAccount.username} 确认
                  <input value={resetConfirmation} onChange={(event) => setResetConfirmation(event.target.value)} />
                </label>
                <button
                  className="danger-button"
                  disabled={!canReset}
                  type="button"
                  onClick={() => void submitPasswordReset()}
                >
                  确认重置
                </button>
              </div>
            )}
            {resetMessage ? <p className="sync-message">{resetMessage}</p> : null}
          </section>

          <section className="detail-section" aria-labelledby="status-change-title">
            <h3 id="status-change-title">账号状态</h3>
            <div className="confirm-stack">
              <label>
                输入 {activeAccount.username} 确认状态变更
                <input value={statusConfirmation} onChange={(event) => setStatusConfirmation(event.target.value)} />
              </label>
              <button
                className="secondary-button"
                disabled={!canChangeStatus}
                type="button"
                onClick={() => void submitStatusChange()}
              >
                {nextStatus === 'disabled' ? '停用账号' : '启用账号'}
              </button>
            </div>
            {statusMessage ? <p className="sync-message">{statusMessage}</p> : null}
          </section>
        </>
      )}
    </aside>
  )
}

function BusinessPermissionPanel({ account }: { account: AccountWithGrants }) {
  const [permissions, setPermissions] = useState<BusinessPermissions | null>(null)
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<string[]>([])
  const [formDeskConfirmation, setFormDeskConfirmation] = useState('')
  const [formDeskMessage, setFormDeskMessage] = useState('')
  const [stokaRole, setStokaRole] = useState<StokaRole>('planner')
  const [stokaStatus, setStokaStatus] = useState<StokaLocalStatus>('active')
  const [stokaConfirmation, setStokaConfirmation] = useState('')
  const [stokaMessage, setStokaMessage] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isSavingFormDesk, setIsSavingFormDesk] = useState(false)
  const [isSavingStoka, setIsSavingStoka] = useState(false)

  useEffect(() => {
    let isCurrent = true

    async function loadPermissions() {
      setIsLoading(true)
      setPermissions(null)
      setSelectedCustomerIds([])
      setFormDeskConfirmation('')
      setFormDeskMessage('')
      setStokaConfirmation('')
      setStokaMessage('')

      try {
        const response = await getBusinessPermissions(account.id)

        if (!isCurrent) return

        setPermissions(response)
        setSelectedCustomerIds(response.formdesk.profile?.customerIds ?? [])
        setStokaRole(response.stoka.profile?.role ?? 'planner')
        setStokaStatus(response.stoka.profile?.status === 'inactive' ? 'inactive' : 'active')
      } catch (error) {
        if (!isCurrent) return
        const message = error instanceof Error ? error.message : '业务权限暂不可用'
        setFormDeskMessage(message)
        setStokaMessage(message)
      } finally {
        if (isCurrent) {
          setIsLoading(false)
        }
      }
    }

    void loadPermissions()

    return () => {
      isCurrent = false
    }
  }, [account.id])

  function toggleCustomer(customerId: string, enabled: boolean) {
    setSelectedCustomerIds((currentIds) => {
      if (enabled) {
        return currentIds.includes(customerId) ? currentIds : [...currentIds, customerId]
      }

      return currentIds.filter((currentId) => currentId !== customerId)
    })
  }

  function mergeFormDeskProfile(profile: FormDeskPermissionProfile) {
    setPermissions((currentPermissions) =>
      currentPermissions
        ? {
            ...currentPermissions,
            formdesk: {
              ...currentPermissions.formdesk,
              profile,
            },
          }
        : currentPermissions,
    )
  }

  function mergeStokaProfile(profile: StokaPermissionProfile) {
    setPermissions((currentPermissions) =>
      currentPermissions
        ? {
            ...currentPermissions,
            stoka: {
              profile,
            },
          }
        : currentPermissions,
    )
  }

  async function saveFormDeskCustomerAccess() {
    setIsSavingFormDesk(true)
    setFormDeskMessage('')

    try {
      const response = await setFormDeskCustomerPermissions(account.id, selectedCustomerIds, formDeskConfirmation)
      mergeFormDeskProfile(response.profile)
      setSelectedCustomerIds(response.profile.customerIds)
      setFormDeskConfirmation('')
      setFormDeskMessage('FormDesk 客户权限已保存')
    } catch (error) {
      setFormDeskMessage(error instanceof Error ? error.message : 'FormDesk 客户权限更新失败')
    } finally {
      setIsSavingFormDesk(false)
    }
  }

  async function saveStokaRole() {
    setIsSavingStoka(true)
    setStokaMessage('')

    try {
      const response = await setStokaBusinessRole(account.id, stokaRole, stokaStatus, stokaConfirmation)
      mergeStokaProfile(response.profile)
      setStokaRole(response.profile.role)
      setStokaStatus(response.profile.status === 'inactive' ? 'inactive' : 'active')
      setStokaConfirmation('')
      setStokaMessage('Stoka 角色权限已保存')
    } catch (error) {
      setStokaMessage(error instanceof Error ? error.message : 'Stoka 角色权限更新失败')
    } finally {
      setIsSavingStoka(false)
    }
  }

  const formDeskProfile = permissions?.formdesk.profile ?? null
  const stokaProfile = permissions?.stoka.profile ?? null

  return (
    <section className="detail-section business-permission-section" aria-labelledby="business-permissions-title">
      <div className="section-title-row">
        <ShieldCheck aria-hidden="true" size={16} />
        <h3 id="business-permissions-title">业务权限</h3>
      </div>

      {isLoading ? <p className="summary-copy">正在加载业务权限...</p> : null}

      <section className="permission-section" aria-labelledby="formdesk-customer-access-title">
        <h3 id="formdesk-customer-access-title">FormDesk 客户权限</h3>
        {formDeskProfile ? (
          <>
            <div className="checkbox-grid">
              {(permissions?.formdesk.customers ?? []).map((customer) => (
                <label className="checkbox-row" key={customer.id}>
                  <input
                    checked={selectedCustomerIds.includes(customer.id)}
                    type="checkbox"
                    onChange={(event) => toggleCustomer(customer.id, event.currentTarget.checked)}
                  />
                  <span>
                    {customer.name}
                    {customer.shortName && customer.shortName !== customer.name ? ` (${customer.shortName})` : ''}
                  </span>
                </label>
              ))}
            </div>
            <div className="confirm-stack">
              <label>
                输入 {account.username} 确认 FormDesk 客户权限变更
                <input
                  value={formDeskConfirmation}
                  onChange={(event) => setFormDeskConfirmation(event.target.value)}
                />
              </label>
              <button
                className="secondary-button"
                disabled={formDeskConfirmation !== account.username || isSavingFormDesk}
                type="button"
                onClick={() => void saveFormDeskCustomerAccess()}
              >
                保存 FormDesk 客户权限
              </button>
            </div>
          </>
        ) : (
          <p className="summary-copy">这个共享账号还没有关联 FormDesk 本地账号。</p>
        )}
        {formDeskMessage ? <p className="sync-message">{formDeskMessage}</p> : null}
      </section>

      <section className="permission-section" aria-labelledby="stoka-role-title">
        <h3 id="stoka-role-title">Stoka 角色权限</h3>
        {stokaProfile ? (
          <div className="confirm-stack">
            <label>
              Stoka 角色
              <select value={stokaRole} onChange={(event) => setStokaRole(event.target.value as StokaRole)}>
                {STOKA_ROLE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Stoka 本地状态
              <select value={stokaStatus} onChange={(event) => setStokaStatus(event.target.value as StokaLocalStatus)}>
                <option value="active">{stokaLocalStatusLabel('active')}</option>
                <option value="inactive">{stokaLocalStatusLabel('inactive')}</option>
              </select>
            </label>
            <label>
              输入 {account.username} 确认 Stoka 角色变更
              <input value={stokaConfirmation} onChange={(event) => setStokaConfirmation(event.target.value)} />
            </label>
            <button
              className="secondary-button"
              disabled={stokaConfirmation !== account.username || isSavingStoka}
              type="button"
              onClick={() => void saveStokaRole()}
            >
              保存 Stoka 角色
            </button>
            <p className="summary-copy">当前 Stoka 业务权限按角色控制，并继续保存在 Stoka。</p>
          </div>
        ) : (
          <p className="summary-copy">这个共享账号还没有关联 Stoka 本地账号。</p>
        )}
        {stokaMessage ? <p className="sync-message">{stokaMessage}</p> : null}
      </section>
    </section>
  )
}
