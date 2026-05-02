import type { KeyboardEvent } from 'react'

import type { AccountWithGrants } from '../api'

interface AccountTableProps {
  accounts: AccountWithGrants[]
  selectedAccountId: string | null
  onSelect: (account: AccountWithGrants) => void
}

function statusLabel(status: AccountWithGrants['status']) {
  return status === 'active' ? '启用' : '停用'
}

function isGranted(account: AccountWithGrants, moduleKey: 'formdesk' | 'stoka') {
  return account.grants.find((grant) => grant.moduleKey === moduleKey)?.enabled ?? false
}

function accountDisplayName(account: AccountWithGrants) {
  return account.displayName?.trim() || account.username
}

function ModuleGrantCell({ account, moduleKey }: { account: AccountWithGrants; moduleKey: 'formdesk' | 'stoka' }) {
  const enabled = isGranted(account, moduleKey)

  return (
    <span
      aria-label={enabled ? '已开通' : '未开通'}
      className={`module-check ${enabled ? 'module-check-on' : 'module-check-off'}`}
    >
      {enabled ? '✓' : ''}
    </span>
  )
}

export function AccountTable({ accounts, selectedAccountId, onSelect }: AccountTableProps) {
  function handleRowKeyDown(event: KeyboardEvent<HTMLTableRowElement>, account: AccountWithGrants) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onSelect(account)
    }
  }

  return (
    <div className="table-wrap">
      <table className="account-table" aria-label="共享账号">
        <thead>
          <tr>
            <th scope="col">显示名</th>
            <th scope="col">用户名</th>
            <th scope="col">状态</th>
            <th scope="col">FormDesk</th>
            <th scope="col">Stoka</th>
            <th scope="col">账号类型</th>
            <th scope="col">更新时间</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((account) => (
            <tr
              key={account.id}
              aria-selected={selectedAccountId === account.id}
              className={`account-table-row ${selectedAccountId === account.id ? 'is-selected' : ''}`}
              tabIndex={0}
              onClick={() => onSelect(account)}
              onKeyDown={(event) => handleRowKeyDown(event, account)}
            >
              <td>
                <span className="account-display-name">{accountDisplayName(account)}</span>
              </td>
              <td>
                <span className="account-name">{account.username}</span>
              </td>
              <td>
                <span className={`status-pill status-${account.status}`}>{statusLabel(account.status)}</span>
              </td>
              <td>
                <ModuleGrantCell account={account} moduleKey="formdesk" />
              </td>
              <td>
                <ModuleGrantCell account={account} moduleKey="stoka" />
              </td>
              <td>{account.isPlatformAdmin ? '平台管理员' : '普通账号'}</td>
              <td>{new Date(account.updatedAt).toLocaleDateString('zh-CN')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {accounts.length === 0 ? <p className="empty-state">没有符合当前筛选条件的账号。</p> : null}
    </div>
  )
}
