import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { ModuleGrant, ModuleKey } from '@trada/shared/moduleAccess'

import type { AccountWithGrants } from '../api'

interface ModuleGrantPanelProps {
  account: AccountWithGrants
  onChange: (moduleKey: ModuleKey, enabled: boolean) => Promise<ModuleGrant>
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

  async function updateGrant(moduleKey: ModuleKey, enabled: boolean) {
    setPendingModule(moduleKey)
    setSyncMessage('')

    try {
      const grant = await onChange(moduleKey, enabled)
      setSyncMessage(`${MODULE_LABELS[moduleKey]} access synced: ${grant.enabled ? 'enabled' : 'disabled'}`)
    } catch (error) {
      setSyncMessage(error instanceof Error ? error.message : 'Module access sync failed')
    } finally {
      setPendingModule(null)
    }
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
            <label className="grant-row" key={moduleKey}>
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
                onChange={(event) => void updateGrant(moduleKey, event.currentTarget.checked)}
              />
            </label>
          )
        })}
      </div>

      <p className="sync-message" aria-live="polite">
        {syncMessage || 'Module grants are stored in PassAuth; business permissions remain in each app.'}
      </p>
    </section>
  )
}
