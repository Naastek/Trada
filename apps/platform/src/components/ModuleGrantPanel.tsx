import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { ModuleGrant, ModuleKey } from '@trada/shared/moduleAccess'

import type { AccountWithGrants } from '../api'

interface ModuleGrantPanelProps {
  account: AccountWithGrants
  onChange: (moduleKey: ModuleKey, enabled: boolean, confirmation?: string) => Promise<ModuleGrant>
}

const MODULE_LABELS: Record<ModuleKey, string> = {
  formdesk: 'FormDesk',
  stoka: 'Stoka',
}

function isGranted(account: AccountWithGrants, moduleKey: ModuleKey) {
  return account.grants.find((grant) => grant.moduleKey === moduleKey)?.enabled ?? false
}

export function ModuleGrantPanel({ account, onChange }: ModuleGrantPanelProps) {
  const [syncMessage, setSyncMessage] = useState('')
  const [pendingModule, setPendingModule] = useState<ModuleKey | null>(null)
  const [revokingModule, setRevokingModule] = useState<ModuleKey | null>(null)
  const [revokeConfirmation, setRevokeConfirmation] = useState('')

  async function updateGrant(moduleKey: ModuleKey, enabled: boolean, confirmation?: string) {
    setPendingModule(moduleKey)
    setSyncMessage('')

    try {
      const grant = await onChange(moduleKey, enabled, confirmation)
      setSyncMessage(`${MODULE_LABELS[moduleKey]} access synced: ${grant.enabled ? 'enabled' : 'disabled'}`)
      setRevokingModule(null)
      setRevokeConfirmation('')
    } catch (error) {
      setSyncMessage(error instanceof Error ? error.message : 'Module access sync failed')
    } finally {
      setPendingModule(null)
    }
  }

  function requestGrantChange(moduleKey: ModuleKey, enabled: boolean) {
    if (!enabled) {
      setRevokingModule(moduleKey)
      setRevokeConfirmation('')
      setSyncMessage(`Type ${account.username} to revoke ${MODULE_LABELS[moduleKey]} access.`)
      return
    }

    void updateGrant(moduleKey, enabled)
  }

  return (
    <section className="detail-section" aria-labelledby="module-grants-title">
      <div className="section-title-row">
        <RefreshCw aria-hidden="true" size={16} />
        <h3 id="module-grants-title">Module access</h3>
      </div>

      <div className="grant-list">
        {(['formdesk', 'stoka'] as const).map((moduleKey) => {
          const label = MODULE_LABELS[moduleKey]
          const enabled = isGranted(account, moduleKey)

          return (
            <div className="grant-item" key={moduleKey}>
              <label className="grant-row">
                <span>
                  <strong>{label}</strong>
                  <span>{enabled ? 'Enabled for shared access' : 'No shared access'}</span>
                </span>
                <input
                  aria-label={`${label} module access`}
                  checked={enabled}
                  disabled={pendingModule === moduleKey}
                  role="switch"
                  type="checkbox"
                  onChange={(event) => requestGrantChange(moduleKey, event.currentTarget.checked)}
                />
              </label>

              {revokingModule === moduleKey ? (
                <div className="grant-confirm">
                  <label>
                    Type {account.username} to revoke {label} access
                    <input value={revokeConfirmation} onChange={(event) => setRevokeConfirmation(event.target.value)} />
                  </label>
                  <div className="confirm-actions">
                    <button
                      className="danger-button"
                      disabled={pendingModule === moduleKey || revokeConfirmation !== account.username}
                      type="button"
                      onClick={() => void updateGrant(moduleKey, false, revokeConfirmation)}
                    >
                      Confirm revoke {label} access
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => {
                        setRevokingModule(null)
                        setRevokeConfirmation('')
                        setSyncMessage('')
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          )
        })}
      </div>

      <p className="sync-message" aria-live="polite">
        {syncMessage || 'Module grants are stored in PassAuth; business permissions remain in each app.'}
      </p>
    </section>
  )
}
