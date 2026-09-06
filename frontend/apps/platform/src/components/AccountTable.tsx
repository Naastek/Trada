import type { CSSProperties } from 'react'
import { getTradaApp } from '@trada/shared/appManifest'
import { MODULE_KEYS, type ModuleKey } from '@trada/shared/moduleAccess'
import { TextAction } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { TableActions } from '@trada/ui/layout'
import { DataTableColumnGroup, TableEmptyState, type DataTableColumnSpec } from '@trada/ui/table'

import type { AccountWithGrants, TemporaryPasswordCredential } from '../api'

export interface TemporaryPasswordRowState {
  credential: TemporaryPasswordCredential
  copied: boolean
}

interface AccountTableProps {
  accounts: AccountWithGrants[]
  currentAccountId: string
  resettingAccountId: string | null
  selectedAccountId: string | null
  updatingGrantKeys: ReadonlySet<string>
  onSelect: (account: AccountWithGrants) => void
  onModuleGrantChange: (account: AccountWithGrants, moduleKey: ModuleKey, enabled: boolean) => void
  onGenerateTemporaryPassword: (account: AccountWithGrants) => void
  onCopyTemporaryPassword: (account: AccountWithGrants) => void
  temporaryPasswords: Record<string, TemporaryPasswordRowState>
}

function statusLabel(status: AccountWithGrants['status']) {
  return status === 'active' ? '启用' : '停用'
}

function isGranted(account: AccountWithGrants, moduleKey: ModuleKey) {
  if (account.isPlatformAdmin) return true
  return account.grants.find((grant) => grant.moduleKey === moduleKey)?.enabled ?? false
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

const MODULE_OPTIONS = MODULE_KEYS.map((key) => ({ key, label: getTradaApp(key).label }))

const ACCOUNT_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'display-name', width: 'identity' },
  { key: 'username', width: 'identity' },
  { key: 'status', width: 'status' },
  ...MODULE_OPTIONS.map((module) => ({ key: `${module.key}-grant`, width: 'compact-control' as const })),
  { key: 'account-type', width: 'content' },
  { key: 'updated-at', width: 'date' },
  { key: 'account-settings', width: 'wide-actions' },
  { key: 'password', width: 'wide-actions' },
]

const ACCOUNT_TABLE_STYLE = {
  '--trada-data-table-min-width': '84rem',
} as CSSProperties

function ModuleGrantCell({
  account,
  disabled,
  moduleKey,
  onChange,
}: {
  account: AccountWithGrants
  disabled: boolean
  moduleKey: ModuleKey
  onChange: (enabled: boolean) => void
}) {
  const enabled = isGranted(account, moduleKey)
  const label = getTradaApp(moduleKey).label
  const adminExplanationId = `${account.id}-${moduleKey}-grant-explanation`

  return (
    <>
      <Checkbox
        ariaDescribedBy={account.isPlatformAdmin ? adminExplanationId : undefined}
        ariaLabel={account.isPlatformAdmin
          ? `${account.username} 的 ${label} 平台权限`
          : `为 ${account.username} ${enabled ? '收回' : '开通'} ${label}`}
        checked={enabled}
        disabled={disabled || account.isPlatformAdmin}
        size="compact"
        title={account.isPlatformAdmin ? '平台管理员始终开通全部 App' : `${enabled ? '收回' : '开通'} ${label}`}
        onCheckedChange={onChange}
      />
      {account.isPlatformAdmin ? (
        <span className="sr-only" id={adminExplanationId}>平台管理员始终开通全部 App</span>
      ) : null}
    </>
  )
}

export function AccountTable({
  accounts,
  currentAccountId,
  resettingAccountId,
  selectedAccountId,
  updatingGrantKeys,
  temporaryPasswords,
  onCopyTemporaryPassword,
  onGenerateTemporaryPassword,
  onModuleGrantChange,
  onSelect,
}: AccountTableProps) {
  return (
    <div className="table-wrap table-viewport">
      <table className="trada-data-table account-table" aria-label="账号" style={ACCOUNT_TABLE_STYLE}>
        <DataTableColumnGroup columns={ACCOUNT_TABLE_COLUMNS} />
        <thead>
          <tr>
            <th scope="col">显示名</th>
            <th scope="col">用户名</th>
            <th scope="col">状态</th>
            {MODULE_OPTIONS.map((module) => <th key={module.key} scope="col">{module.label}</th>)}
            <th scope="col">账户类型</th>
            <th scope="col">更新时间</th>
            <th scope="col">角色与权限</th>
            <th scope="col">密码</th>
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
            const grantCell = (moduleKey: ModuleKey) => (
              <ModuleGrantCell
                account={account}
                disabled={updatingGrantKeys.has(`${account.id}:${moduleKey}`)}
                moduleKey={moduleKey}
                onChange={(enabled) => onModuleGrantChange(account, moduleKey, enabled)}
              />
            )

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
                  <span className={`status-pill status-${account.status}`}>{statusLabel(account.status)}</span>
                  {account.mustChangePassword ? <small className="account-password-gate">待修改密码</small> : null}
                </td>
                {MODULE_OPTIONS.map((module) => (
                  <td className="module-grant-cell" key={module.key}>{grantCell(module.key)}</td>
                ))}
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
                  </TableActions>
                </td>
                <td className="password-reset-cell">
                  {isCurrentAccount ? (
                    <span className="summary-copy">当前账号</span>
                  ) : (
                    <TableActions>
                      <TextAction
                        aria-label={`重置 ${account.username} 密码`}
                        danger
                        disabled={isResetting}
                        onClick={() => onGenerateTemporaryPassword(account)}
                      >
                        {isResetting ? '重置中' : '重置密码'}
                      </TextAction>
                    </TableActions>
                  )}
                  {temporaryPassword ? (
                    <div className="temporary-password-result">
                      <pre>{formatCredential(temporaryPassword.credential)}</pre>
                      <TableActions>
                        <TextAction
                          aria-label={`复制 ${account.username} 临时密码`}
                          onClick={() => onCopyTemporaryPassword(account)}
                        >
                          一键复制
                        </TextAction>
                      </TableActions>
                      {temporaryPassword.copied ? <span className="copy-state">已复制</span> : null}
                    </div>
                  ) : null}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
