import { ArrowRight } from 'lucide-react'

import type { AccountWithGrants } from '../api'

interface AccountTableProps {
  accounts: AccountWithGrants[]
  selectedAccountId: string | null
  onSelect: (account: AccountWithGrants) => void
}

function grantLabel(account: AccountWithGrants, moduleKey: 'formdesk' | 'stoka') {
  return account.grants.find((grant) => grant.moduleKey === moduleKey)?.enabled ? '已开通' : '未开通'
}

function statusLabel(status: AccountWithGrants['status']) {
  return status === 'active' ? '启用' : '停用'
}

export function AccountTable({ accounts, selectedAccountId, onSelect }: AccountTableProps) {
  return (
    <div className="table-wrap">
      <table className="account-table" aria-label="共享账号">
        <thead>
          <tr>
            <th scope="col">用户名</th>
            <th scope="col">状态</th>
            <th scope="col">FormDesk</th>
            <th scope="col">Stoka</th>
            <th scope="col">平台管理员</th>
            <th scope="col">更新时间</th>
            <th scope="col">
              <span className="sr-only">操作</span>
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
                <span className={`status-pill status-${account.status}`}>{statusLabel(account.status)}</span>
              </td>
              <td>FormDesk {grantLabel(account, 'formdesk')}</td>
              <td>Stoka {grantLabel(account, 'stoka')}</td>
              <td>{account.isPlatformAdmin ? '平台管理员' : '普通账号'}</td>
              <td>{new Date(account.updatedAt).toLocaleDateString('zh-CN')}</td>
              <td className="action-cell">
                <button className="icon-text-button" type="button" onClick={() => onSelect(account)}>
                  <ArrowRight aria-hidden="true" size={16} />
                  <span>查看 {account.username}</span>
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {accounts.length === 0 ? <p className="empty-state">没有符合当前筛选条件的账号。</p> : null}
    </div>
  )
}
