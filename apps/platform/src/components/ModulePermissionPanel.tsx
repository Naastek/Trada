import { ShieldCheck } from 'lucide-react'

import type { AccountWithGrants } from '../api'

interface ModulePermissionPanelProps {
  account: AccountWithGrants
}

export function ModulePermissionPanel({ account }: ModulePermissionPanelProps) {
  return (
    <div className="permission-grid">
      <section className="permission-section" aria-label="FormDesk permission summary">
        <div className="section-title-row">
          <ShieldCheck aria-hidden="true" size={16} />
          <h3>FormDesk permission summary</h3>
        </div>
        <p className="summary-state">FormDesk adapter pending</p>
        <p className="summary-copy">
          FormDesk customer permissions stay in FormDesk. PassAuth only controls whether {account.username} may open
          the module.
        </p>
      </section>

      <section className="permission-section" aria-label="Stoka permission summary">
        <div className="section-title-row">
          <ShieldCheck aria-hidden="true" size={16} />
          <h3>Stoka permission summary</h3>
        </div>
        <p className="summary-state">Stoka adapter pending</p>
        <p className="summary-copy">
          Stoka roles and business permissions stay in Stoka. PassAuth only controls whether {account.username} may
          open the module.
        </p>
      </section>
    </div>
  )
}
