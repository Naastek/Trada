import { useMemo } from 'react'
import { ScrollArea } from '@trada/ui/scrollArea'
import { CopyButton, TextAction } from '@trada/ui/controls'
import { formatDate } from '@trada/ui/format'
import { TableActions } from '@trada/ui/layout'
import { StatusBadge } from '@trada/ui/states'
import { DataTable, TableFilterOptions, type DataTableColumn } from '@trada/ui/table'

import type { AccountStatus, AccountType, AccountWithGrants, TemporaryPasswordCredential } from '../api'
import { PASSAUTH_TIME_ZONE } from '../routes/passAuthModel'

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
  const columns = useMemo<DataTableColumn<AccountWithGrants>[]>(() => [
    {
      key: 'display-name',
      title: '显示名',
      width: 'identity',
      required: true,
      getValue: (account) => accountDisplayName(account),
      render: (account) => <span className="account-display-name">{accountDisplayName(account)}</span>,
    },
    {
      key: 'username',
      title: '用户名',
      width: 'identity',
      required: true,
      render: (account) => <span className="account-name">{account.username}</span>,
    },
    {
      key: 'status',
      title: '状态',
      width: 'status',
      filterType: 'enum',
      getValue: (account) => statusLabel(account.status),
      filterActive: Boolean(onStatusFilterChange && statusFilter !== 'all'),
      filterControl: onStatusFilterChange ? (
        <TableFilterOptions
          allLabel="全部状态"
          label="状态"
          options={[{ value: 'active', label: '启用' }, { value: 'disabled', label: '停用' }]}
          sortOptions={false}
          value={statusFilter === 'all' ? '' : statusFilter}
          onChange={(value) => onStatusFilterChange((value || 'all') as 'all' | AccountStatus)}
        />
      ) : undefined,
      render: (account) => (
        <>
          <StatusBadge tone={account.status === 'active' ? 'ok' : 'neutral'}>{statusLabel(account.status)}</StatusBadge>
          {account.mustChangePassword ? <small className="account-password-gate">待修改密码</small> : null}
        </>
      ),
    },
    {
      key: 'account-type',
      title: '账号类型',
      width: 'content',
      filterType: 'enum',
      getValue: (account) => (account.isPlatformAdmin ? '平台管理员' : '普通账号'),
      filterActive: Boolean(onAccountTypeFilterChange && accountTypeFilter !== 'all'),
      filterControl: onAccountTypeFilterChange ? (
        <TableFilterOptions
          allLabel="全部账号类型"
          label="账号类型"
          options={[{ value: 'standard', label: '普通账号' }, { value: 'platform_admin', label: '平台管理员' }]}
          sortOptions={false}
          value={accountTypeFilter === 'all' ? '' : accountTypeFilter}
          onChange={(value) => onAccountTypeFilterChange((value || 'all') as 'all' | AccountType)}
        />
      ) : undefined,
      render: (account) => account.isPlatformAdmin ? '平台管理员' : '普通账号',
    },
    {
      key: 'updated-at',
      title: '更新时间',
      width: 'date',
      filterType: 'date',
      getValue: (account) => formatDate(account.updatedAt, { timeZone: PASSAUTH_TIME_ZONE }),
      render: (account) => formatDate(account.updatedAt, { timeZone: PASSAUTH_TIME_ZONE }),
    },
    {
      key: 'actions',
      title: '操作',
      width: 'wide-actions',
      getCellProps: () => ({ className: 'account-settings-cell' }),
      render: (account) => {
        const temporaryPassword = temporaryPasswords[account.id]
        const isCurrentAccount = account.id === currentAccountId
        const isResetting = resettingAccountId === account.id
        return (
          <>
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
          </>
        )
      },
    },
  ], [
    accountTypeFilter,
    currentAccountId,
    onAccountTypeFilterChange,
    onCopyTemporaryPassword,
    onGenerateTemporaryPassword,
    onSelect,
    onStatusFilterChange,
    resettingAccountId,
    statusFilter,
    temporaryPasswords,
  ])

  return (
    <DataTable
      ariaLabel="账号"
      columns={columns}
      emptyMessage="没有符合当前筛选条件的账号。"
      emptyTitle="暂无匹配账号"
      rowClassName={(account) => `account-table-row ${selectedAccountId === account.id ? 'is-selected' : ''}`}
      rowKey={(account) => account.id}
      rows={accounts}
      stickyFirstColumn
      tableClassName="account-table"
      tableId="platform.accounts"
      viewMode="full"
      viewportClassName="table-wrap"
    />
  )
}
