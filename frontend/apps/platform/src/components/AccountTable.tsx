import { ScrollArea } from '@trada/ui/scrollArea'
import type { CSSProperties } from 'react'
import { CopyButton, TextAction } from '@trada/ui/controls'
import { TableActions } from '@trada/ui/layout'
import { StatusBadge } from '@trada/ui/states'
import { DataTableColumnGroup, TableEmptyState, TableFilterHeader, TableFilterOptions, type DataTableColumnSpec } from '@trada/ui/table'

import type { AccountStatus, AccountType, AccountWithGrants, TemporaryPasswordCredential } from '../api'

export interface TemporaryPasswordRowState {
  credential: TemporaryPasswordCredential
  copied: boolean
}

interface AccountTableProps {
  accounts: AccountWithGrants[]
  currentAccountId: string
  resettingAccountId: string | null
  selectedAccountId: string | null
  statusFilter?: 'all' | AccountStatus
  onStatusFilterChange?: (status: 'all' | AccountStatus) => void
  accountTypeFilter?: 'all' | AccountType
  onAccountTypeFilterChange?: (accountType: 'all' | AccountType) => void
  onSelect: (account: AccountWithGrants) => void
  onGenerateTemporaryPassword: (account: AccountWithGrants) => void
  onCopyTemporaryPassword: (account: AccountWithGrants) => void
  temporaryPasswords: Record<string, TemporaryPasswordRowState>
}

function statusLabel(status: AccountWithGrants['status']) {
  return status === 'active' ? '启用' : '停用'
}

function accountDisplayName(account: AccountWithGrants) {
  return account.displayName?.trim() || account.username
}

function formatCredential(credential: TemporaryPasswordCredential) {
  return `username: ${credential.username}\npassword: ${credential.password}`
}

function formatDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}/${month}/${day}`
}

const ACCOUNT_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'display-name', width: 'identity' },
  { key: 'username', width: 'identity' },
  { key: 'status', width: 'status' },
  { key: 'account-type', width: 'content' },
  { key: 'updated-at', width: 'date' },
  { key: 'actions', width: 'wide-actions' },
]

const ACCOUNT_TABLE_STYLE = {
  '--trada-data-table-min-width': '44rem',
} as CSSProperties

export function AccountTable({
  accounts,
  currentAccountId,
  resettingAccountId,
  selectedAccountId,
  statusFilter = 'all',
  onStatusFilterChange,
  accountTypeFilter = 'all',
  onAccountTypeFilterChange,
  temporaryPasswords,
  onCopyTemporaryPassword,
  onGenerateTemporaryPassword,
  onSelect,
}: AccountTableProps) {
  return (
    <ScrollArea className="trada-table-scroll-area" viewportClassName="table-wrap table-viewport" >
      <table className="trada-data-table account-table" aria-label="账号" style={ACCOUNT_TABLE_STYLE}>
        <DataTableColumnGroup columns={ACCOUNT_TABLE_COLUMNS} />
        <thead>
          <tr>
            <th scope="col">显示名</th>
            <th scope="col">用户名</th>
            <th scope="col">
              {onStatusFilterChange ? (
                <TableFilterHeader
                  active={statusFilter !== 'all'}
                  filter={
                    <TableFilterOptions
                      allLabel="全部状态"
                      label="状态"
                      options={[{ value: 'active', label: '启用' }, { value: 'disabled', label: '停用' }]}
                      sortOptions={false}
                      value={statusFilter === 'all' ? '' : statusFilter}
                      onChange={(value) => onStatusFilterChange((value || 'all') as 'all' | AccountStatus)}
                    />
                  }
                  label="状态"
                />
              ) : '状态'}
            </th>
            <th scope="col">
              {onAccountTypeFilterChange ? (
                <TableFilterHeader
                  active={accountTypeFilter !== 'all'}
                  filter={
                    <TableFilterOptions
                      allLabel="全部账号类型"
                      label="账号类型"
                      options={[{ value: 'standard', label: '普通账号' }, { value: 'platform_admin', label: '平台管理员' }]}
                      sortOptions={false}
                      value={accountTypeFilter === 'all' ? '' : accountTypeFilter}
                      onChange={(value) => onAccountTypeFilterChange((value || 'all') as 'all' | AccountType)}
                    />
                  }
                  label="账号类型"
                />
              ) : '账号类型'}
            </th>
            <th scope="col">更新时间</th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          {accounts.length === 0 ? (
            <TableEmptyState
              colSpan={ACCOUNT_TABLE_COLUMNS.length}
              message="没有符合当前筛选条件的账号。"
              title="暂无匹配账号"
            />
          ) : accounts.map((account) => {
            const temporaryPassword = temporaryPasswords[account.id]
            const isCurrentAccount = account.id === currentAccountId
            const isResetting = resettingAccountId === account.id
            return (
              <tr
                key={account.id}
                className={`account-table-row ${selectedAccountId === account.id ? 'is-selected' : ''}`}
              >
                <td>
                  <span className="account-display-name">{accountDisplayName(account)}</span>
                </td>
                <td>
                  <span className="account-name">{account.username}</span>
                </td>
                <td>
                  <StatusBadge tone={account.status === 'active' ? 'ok' : 'neutral'} indicator="dot">{statusLabel(account.status)}</StatusBadge>
                  {account.mustChangePassword ? <small className="account-password-gate">待修改密码</small> : null}
                </td>
                <td>{account.isPlatformAdmin ? '平台管理员' : '普通账号'}</td>
                <td>{formatDate(account.updatedAt)}</td>
                <td className="account-settings-cell">
                  <TableActions>
                    <TextAction
                      aria-label={`配置角色与权限：${accountDisplayName(account)}（${account.username}）`}
                      onClick={() => onSelect(account)}
                    >
                      配置权限
                    </TextAction>
                    {isCurrentAccount ? null : (
                      <TextAction
                        aria-label={`重置 ${account.username} 密码`}
                        danger
                        disabled={isResetting}
                        onClick={() => onGenerateTemporaryPassword(account)}
                      >
                        {isResetting ? '重置中' : '重置密码'}
                      </TextAction>
                    )}
                  </TableActions>
                  {temporaryPassword ? (
                    <div className="temporary-password-result">
                      <ScrollArea viewportClassName="trada-pre-viewport"><pre>{formatCredential(temporaryPassword.credential)}</pre></ScrollArea>
                      <TableActions>
                        <CopyButton
                          aria-label={`复制 ${account.username} 临时密码`}
                          copiedLabel="已复制"
                          label="一键复制"
                          onCopied={() => onCopyTemporaryPassword(account)}
                          value={formatCredential(temporaryPassword.credential)}
                        />
                      </TableActions>
                    </div>
                  ) : null}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </ScrollArea>
  )
}
