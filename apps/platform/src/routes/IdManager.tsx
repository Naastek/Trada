import { useEffect, useMemo, useState } from 'react'
import { KeyRound, Search, ShieldCheck, X } from 'lucide-react'
import type { ModuleGrant, ModuleKey } from '@trada/shared/moduleAccess'

import {
  listAccounts,
  resetAccountPassword,
  setAccountStatus,
  setModuleGrant,
  type AccountStatus,
  type AccountWithGrants,
  type PublicAccount,
} from '../api'
import { AccountTable } from '../components/AccountTable'
import { ModuleGrantPanel } from '../components/ModuleGrantPanel'
import { ModulePermissionPanel } from '../components/ModulePermissionPanel'

interface IdManagerProps {
  currentAccount: PublicAccount
}

type ModuleFilter = 'all' | ModuleKey
type StatusFilter = 'all' | AccountStatus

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
        <p>Select an account to review shared fields, module grants, and adapter summaries.</p>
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
      <ModulePermissionPanel account={activeAccount} />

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
