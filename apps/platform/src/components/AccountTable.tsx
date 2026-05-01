import { ArrowRight } from 'lucide-react'

import type { AccountWithGrants } from '../api'

interface AccountTableProps {
  accounts: AccountWithGrants[]
  selectedAccountId: string | null
  onSelect: (account: AccountWithGrants) => void
}

function grantLabel(account: AccountWithGrants, moduleKey: 'formdesk' | 'stoka') {
  return account.grants.find((grant) => grant.moduleKey === moduleKey)?.enabled ? 'enabled' : 'disabled'
}

export function AccountTable({ accounts, selectedAccountId, onSelect }: AccountTableProps) {
  return (
    <div className="table-wrap">
      <table className="account-table" aria-label="Shared accounts">
        <thead>
          <tr>
            <th scope="col">Username</th>
            <th scope="col">Status</th>
            <th scope="col">FormDesk</th>
            <th scope="col">Stoka</th>
            <th scope="col">Admin</th>
            <th scope="col">Updated</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((account) => (
            <tr key={account.id} className={selectedAccountId === account.id ? 'is-selected' : undefined}>
              <td>
                <button className="link-button account-name" type="button" onClick={() => onSelect(account)}>
                  {account.username}
                </button>
              </td>
              <td>
                <span className={`status-pill status-${account.status}`}>{account.status}</span>
              </td>
              <td>FormDesk {grantLabel(account, 'formdesk')}</td>
              <td>Stoka {grantLabel(account, 'stoka')}</td>
              <td>{account.isPlatformAdmin ? 'platform admin' : 'standard'}</td>
              <td>{new Date(account.updatedAt).toLocaleDateString()}</td>
              <td className="action-cell">
                <button className="icon-text-button" type="button" onClick={() => onSelect(account)}>
                  <ArrowRight aria-hidden="true" size={16} />
                  <span>Open {account.username}</span>
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {accounts.length === 0 ? <p className="empty-state">No accounts match the current filters.</p> : null}
    </div>
  )
}
