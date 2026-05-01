import { useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'

import {
  getModulePermissionSummaries,
  updateFormDeskCustomerPermissions,
  updateStokaRole,
  type AccountWithGrants,
  type FormDeskModuleProfile,
  type ModuleAdapterResult,
  type ModulePermissionSummaries,
  type StokaModuleProfile,
} from '../api'

interface ModulePermissionPanelProps {
  account: AccountWithGrants
}

const stokaRoles = ['admin', 'planner', 'upstream_china', 'upstream_singapore', 'dashboard_viewer'] as const
const stokaStatuses = ['active', 'inactive'] as const

function splitCustomerIds(value: string) {
  return value.split(',').map((item) => item.trim()).filter(Boolean)
}

function joinCustomerIds(customerIds: string[] | undefined) {
  return (customerIds ?? []).join(', ')
}

function summaryState<TProfile>(result: ModuleAdapterResult<TProfile> | null, label: string) {
  if (!result) {
    return `${label} loading`
  }

  if (!result.available) {
    return `${label} unavailable: ${result.message}`
  }

  return `${label} connected`
}

export function ModulePermissionPanel({ account }: ModulePermissionPanelProps) {
  const [summaries, setSummaries] = useState<ModulePermissionSummaries | null>(null)
  const [message, setMessage] = useState('')
  const [formdeskCustomers, setFormdeskCustomers] = useState('')
  const [formdeskConfirmation, setFormdeskConfirmation] = useState('')
  const [stokaRole, setStokaRole] = useState('')
  const [stokaStatus, setStokaStatus] = useState('active')
  const [stokaDisplayName, setStokaDisplayName] = useState('')
  const [stokaConfirmation, setStokaConfirmation] = useState('')
  const [isSavingFormDesk, setIsSavingFormDesk] = useState(false)
  const [isSavingStoka, setIsSavingStoka] = useState(false)

  useEffect(() => {
    let cancelled = false

    async function loadSummaries() {
      setSummaries(null)
      setMessage('')
      setFormdeskConfirmation('')
      setStokaConfirmation('')

      try {
        const response = await getModulePermissionSummaries(account.id)

        if (cancelled) {
          return
        }

        setSummaries(response.modules)

        if (response.modules.formdesk.available) {
          setFormdeskCustomers(joinCustomerIds(response.modules.formdesk.profile.customerIds))
        } else {
          setFormdeskCustomers('')
        }

        if (response.modules.stoka.available) {
          const profile = response.modules.stoka.profile
          setStokaRole(profile.role ?? '')
          setStokaStatus(profile.status ?? 'active')
          setStokaDisplayName(profile.displayName ?? '')
        } else {
          setStokaRole('')
          setStokaStatus('active')
          setStokaDisplayName('')
        }
      } catch (error) {
        if (!cancelled) {
          setMessage(error instanceof Error ? error.message : 'Module permission summaries unavailable')
        }
      }
    }

    void loadSummaries()

    return () => {
      cancelled = true
    }
  }, [account.id])

  const formdeskSummary = summaries?.formdesk ?? null
  const stokaSummary = summaries?.stoka ?? null

  async function submitFormDeskCustomers() {
    setIsSavingFormDesk(true)
    setMessage('')

    try {
      const response = await updateFormDeskCustomerPermissions(
        account.id,
        splitCustomerIds(formdeskCustomers),
        formdeskConfirmation,
      )

      setSummaries((current) => ({
        formdesk: response.result,
        stoka: current?.stoka ?? { available: false, status: 503, message: 'Stoka adapter is not configured' },
      }))
      setFormdeskConfirmation('')
      setMessage(response.result.available ? 'FormDesk customer permissions synced' : response.result.message)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'FormDesk customer permission update failed')
    } finally {
      setIsSavingFormDesk(false)
    }
  }

  async function submitStokaRole() {
    setIsSavingStoka(true)
    setMessage('')

    try {
      const response = await updateStokaRole(account.id, {
        role: stokaRole,
        displayName: stokaDisplayName,
        status: stokaStatus,
        confirmation: stokaConfirmation,
      })

      setSummaries((current) => ({
        formdesk: current?.formdesk ?? { available: false, status: 503, message: 'FormDesk adapter is not configured' },
        stoka: response.result,
      }))
      setStokaConfirmation('')
      setMessage(response.result.available ? 'Stoka role synced' : response.result.message)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Stoka role update failed')
    } finally {
      setIsSavingStoka(false)
    }
  }

  return (
    <div className="permission-grid">
      <FormDeskSection
        account={account}
        customerIds={formdeskCustomers}
        confirmation={formdeskConfirmation}
        isSaving={isSavingFormDesk}
        onChangeCustomerIds={setFormdeskCustomers}
        onChangeConfirmation={setFormdeskConfirmation}
        onSubmit={() => void submitFormDeskCustomers()}
        summary={formdeskSummary}
      />

      <StokaSection
        account={account}
        confirmation={stokaConfirmation}
        displayName={stokaDisplayName}
        isSaving={isSavingStoka}
        onChangeConfirmation={setStokaConfirmation}
        onChangeDisplayName={setStokaDisplayName}
        onChangeRole={setStokaRole}
        onChangeStatus={setStokaStatus}
        onSubmit={() => void submitStokaRole()}
        role={stokaRole}
        status={stokaStatus}
        summary={stokaSummary}
      />

      {message ? <p className="sync-message">{message}</p> : null}
    </div>
  )
}

function FormDeskSection({
  account,
  customerIds,
  confirmation,
  isSaving,
  onChangeCustomerIds,
  onChangeConfirmation,
  onSubmit,
  summary,
}: {
  account: AccountWithGrants
  customerIds: string
  confirmation: string
  isSaving: boolean
  onChangeCustomerIds: (value: string) => void
  onChangeConfirmation: (value: string) => void
  onSubmit: () => void
  summary: ModuleAdapterResult<FormDeskModuleProfile> | null
}) {
  const canSubmit = Boolean(summary?.available) && confirmation === account.username && !isSaving
  const profile = summary?.available ? summary.profile : null

  return (
    <section className="permission-section" aria-label="FormDesk permission summary">
      <div className="section-title-row">
        <ShieldCheck aria-hidden="true" size={16} />
        <h3>FormDesk permission summary</h3>
      </div>
      <p className="summary-state">{summaryState(summary, 'FormDesk')}</p>
      {profile ? (
        <>
          <dl className="module-summary-list">
            <div>
              <dt>Display name</dt>
              <dd>{profile.displayName ?? profile.name ?? profile.username}</dd>
            </div>
            <div>
              <dt>Phone</dt>
              <dd>{profile.phone || 'Unset'}</dd>
            </div>
            <div>
              <dt>Customers</dt>
              <dd>{joinCustomerIds(profile.customerIds) || 'None'}</dd>
            </div>
          </dl>
          <div className="confirm-stack module-permission-form">
            <label>
              FormDesk customer IDs
              <input value={customerIds} onChange={(event) => onChangeCustomerIds(event.target.value)} />
            </label>
            <label>
              Confirm FormDesk customer update
              <input value={confirmation} onChange={(event) => onChangeConfirmation(event.target.value)} />
            </label>
            <button className="secondary-button" disabled={!canSubmit} type="button" onClick={onSubmit}>
              Save FormDesk customers
            </button>
          </div>
        </>
      ) : null}
    </section>
  )
}

function StokaSection({
  account,
  confirmation,
  displayName,
  isSaving,
  onChangeConfirmation,
  onChangeDisplayName,
  onChangeRole,
  onChangeStatus,
  onSubmit,
  role,
  status,
  summary,
}: {
  account: AccountWithGrants
  confirmation: string
  displayName: string
  isSaving: boolean
  onChangeConfirmation: (value: string) => void
  onChangeDisplayName: (value: string) => void
  onChangeRole: (value: string) => void
  onChangeStatus: (value: string) => void
  onSubmit: () => void
  role: string
  status: string
  summary: ModuleAdapterResult<StokaModuleProfile> | null
}) {
  const canSubmit = Boolean(summary?.available && role) && confirmation === account.username && !isSaving
  const profile = summary?.available ? summary.profile : null

  return (
    <section className="permission-section" aria-label="Stoka permission summary">
      <div className="section-title-row">
        <ShieldCheck aria-hidden="true" size={16} />
        <h3>Stoka permission summary</h3>
      </div>
      <p className="summary-state">{summaryState(summary, 'Stoka')}</p>
      {profile ? (
        <>
          <dl className="module-summary-list">
            <div>
              <dt>Display name</dt>
              <dd>{profile.displayName ?? profile.username}</dd>
            </div>
            <div>
              <dt>Role</dt>
              <dd>{profile.role ?? 'Unset'}</dd>
            </div>
            <div>
              <dt>Mode</dt>
              <dd>{profile.modulePermissions?.mode ?? 'role-only'}</dd>
            </div>
          </dl>
          <div className="confirm-stack module-permission-form">
            <label>
              Stoka display name
              <input value={displayName} onChange={(event) => onChangeDisplayName(event.target.value)} />
            </label>
            <label>
              Stoka role
              <select value={role} onChange={(event) => onChangeRole(event.target.value)}>
                {stokaRoles.map((roleOption) => (
                  <option key={roleOption} value={roleOption}>
                    {roleOption}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Stoka status
              <select value={status} onChange={(event) => onChangeStatus(event.target.value)}>
                {stokaStatuses.map((statusOption) => (
                  <option key={statusOption} value={statusOption}>
                    {statusOption}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Confirm Stoka role update
              <input value={confirmation} onChange={(event) => onChangeConfirmation(event.target.value)} />
            </label>
            <button className="secondary-button" disabled={!canSubmit} type="button" onClick={onSubmit}>
              Save Stoka role
            </button>
          </div>
        </>
      ) : null}
    </section>
  )
}
