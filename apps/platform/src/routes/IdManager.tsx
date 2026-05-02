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
  { value: 'admin', label: 'Admin' },
  { value: 'planner', label: 'Planner' },
  { value: 'upstream_china', label: 'Upstream China' },
  { value: 'upstream_singapore', label: 'Upstream Singapore' },
  { value: 'dashboard_viewer', label: 'Dashboard viewer' },
]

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
        setError(requestError instanceof Error ? requestError.message : 'Unable to load accounts')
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
      throw new Error('Select an account first')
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
          <h1>PassAuth Accounts</h1>
          <p className="header-copy">Signed in as {currentAccount.username}. Shared account state and module grants only.</p>
        </div>
        <span className="admin-badge">
          <ShieldCheck aria-hidden="true" size={16} />
          Platform admin
        </span>
      </header>

      <ChangeOwnPasswordPanel />

      <section className="filters-bar" aria-label="Account filters">
        <label className="search-field">
          <Search aria-hidden="true" size={16} />
          <span className="sr-only">Filter by username</span>
          <input
            aria-label="Filter by username"
            placeholder="Filter username"
            value={usernameFilter}
            onChange={(event) => setUsernameFilter(event.target.value)}
          />
        </label>
        <label>
          Status
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}>
            <option value="all">All status</option>
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
          </select>
        </label>
        <label>
          Module access
          <select value={moduleFilter} onChange={(event) => setModuleFilter(event.target.value as ModuleFilter)}>
            <option value="all">All modules</option>
            <option value="formdesk">FormDesk enabled</option>
            <option value="stoka">Stoka enabled</option>
          </select>
        </label>
      </section>

      {error ? <p className="error-message">{error}</p> : null}
      {isLoading ? <p className="loading-state">Loading shared accounts...</p> : null}

      <div className="manager-layout">
        <section className="table-panel" aria-label="Account table">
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
      <aside className="detail-panel detail-panel-empty" aria-label="Account detail">
        <p>Select an account to review shared fields and module grants.</p>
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
      setResetMessage('Password reset completed')
      setTemporaryPassword('')
      setResetConfirmation('')
    } catch (error) {
      setResetMessage(error instanceof Error ? error.message : 'Password reset failed')
    } finally {
      setIsResetting(false)
    }
  }

  async function submitStatusChange() {
    setIsChangingStatus(true)
    setStatusMessage('')

    try {
      await onStatusChange(activeAccount, nextStatus, statusConfirmation)
      setStatusMessage(`Account ${nextStatus}`)
      setStatusConfirmation('')
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : 'Account status update failed')
    } finally {
      setIsChangingStatus(false)
    }
  }

  return (
    <aside className="detail-panel" aria-label="Account detail">
      <div className="detail-header">
        <div>
          <p className="eyebrow">Shared account</p>
          <h2>{activeAccount.username}</h2>
        </div>
        <button className="icon-button" type="button" aria-label="Close account detail" onClick={onClose}>
          <X aria-hidden="true" size={16} />
        </button>
      </div>

      <dl className="field-list">
        <div>
          <dt>Auth user ID</dt>
          <dd>{activeAccount.id}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            <span className={`status-pill status-${activeAccount.status}`}>{activeAccount.status}</span>
          </dd>
        </div>
        <div>
          <dt>Admin</dt>
          <dd>{activeAccount.isPlatformAdmin ? 'Yes' : 'No'}</dd>
        </div>
      </dl>

      <ModuleGrantPanel account={activeAccount} onChange={onGrantChange} />
      <BusinessPermissionPanel account={activeAccount} />

      {isCurrentAccount ? (
        <section className="detail-section" aria-labelledby="self-admin-title">
          <div className="section-title-row">
            <KeyRound aria-hidden="true" size={16} />
            <h3 id="self-admin-title">Self-admin guard</h3>
          </div>
          <p className="summary-copy">
            Current admin self-management is restricted. Use the normal password change flow or another platform admin
            for account status changes.
          </p>
        </section>
      ) : (
        <>
          <section className="detail-section" aria-labelledby="password-reset-title">
            <div className="section-title-row">
              <KeyRound aria-hidden="true" size={16} />
              <h3 id="password-reset-title">Password reset</h3>
            </div>
            {!resetOpen ? (
              <button className="secondary-button" type="button" onClick={() => setResetOpen(true)}>
                Reset password
              </button>
            ) : (
              <div className="confirm-stack">
                <label>
                  Temporary password
                  <input
                    type="password"
                    value={temporaryPassword}
                    onChange={(event) => setTemporaryPassword(event.target.value)}
                  />
                </label>
                <label>
                  Type {activeAccount.username} to confirm
                  <input value={resetConfirmation} onChange={(event) => setResetConfirmation(event.target.value)} />
                </label>
                <button
                  className="danger-button"
                  disabled={!canReset}
                  type="button"
                  onClick={() => void submitPasswordReset()}
                >
                  Confirm reset
                </button>
              </div>
            )}
            {resetMessage ? <p className="sync-message">{resetMessage}</p> : null}
          </section>

          <section className="detail-section" aria-labelledby="status-change-title">
            <h3 id="status-change-title">Account status</h3>
            <div className="confirm-stack">
              <label>
                Confirm status change by typing {activeAccount.username}
                <input value={statusConfirmation} onChange={(event) => setStatusConfirmation(event.target.value)} />
              </label>
              <button
                className="secondary-button"
                disabled={!canChangeStatus}
                type="button"
                onClick={() => void submitStatusChange()}
              >
                {nextStatus === 'disabled' ? 'Disable account' : 'Enable account'}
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
        const message = error instanceof Error ? error.message : 'Business permissions unavailable'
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
      setFormDeskMessage('FormDesk customer access saved')
    } catch (error) {
      setFormDeskMessage(error instanceof Error ? error.message : 'FormDesk customer access update failed')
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
      setStokaMessage('Stoka role saved')
    } catch (error) {
      setStokaMessage(error instanceof Error ? error.message : 'Stoka role update failed')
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
        <h3 id="business-permissions-title">Business permissions</h3>
      </div>

      {isLoading ? <p className="summary-copy">Loading business permissions...</p> : null}

      <section className="permission-section" aria-labelledby="formdesk-customer-access-title">
        <h3 id="formdesk-customer-access-title">FormDesk customer access</h3>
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
                Confirm FormDesk customer changes by typing {account.username}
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
                Save FormDesk customer access
              </button>
            </div>
          </>
        ) : (
          <p className="summary-copy">No linked FormDesk profile for this shared account.</p>
        )}
        {formDeskMessage ? <p className="sync-message">{formDeskMessage}</p> : null}
      </section>

      <section className="permission-section" aria-labelledby="stoka-role-title">
        <h3 id="stoka-role-title">Stoka role permissions</h3>
        {stokaProfile ? (
          <div className="confirm-stack">
            <label>
              Stoka role
              <select value={stokaRole} onChange={(event) => setStokaRole(event.target.value as StokaRole)}>
                {STOKA_ROLE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Stoka local status
              <select value={stokaStatus} onChange={(event) => setStokaStatus(event.target.value as StokaLocalStatus)}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </label>
            <label>
              Confirm Stoka role changes by typing {account.username}
              <input value={stokaConfirmation} onChange={(event) => setStokaConfirmation(event.target.value)} />
            </label>
            <button
              className="secondary-button"
              disabled={stokaConfirmation !== account.username || isSavingStoka}
              type="button"
              onClick={() => void saveStokaRole()}
            >
              Save Stoka role
            </button>
            <p className="summary-copy">Current Stoka business permissions are role-only and remain stored in Stoka.</p>
          </div>
        ) : (
          <p className="summary-copy">No linked Stoka profile for this shared account.</p>
        )}
        {stokaMessage ? <p className="sync-message">{stokaMessage}</p> : null}
      </section>
    </section>
  )
}
