import type { ModuleKey } from '@trada/shared/moduleAccess'
import { Button } from '@trada/ui/controls'
import { EmptyState } from '@trada/ui/states'

import type { AccountWithGrants, TemporaryPasswordCredential } from '../api'
import { FAPIAO_SHARED_TOOL, getFapiaoAccessState } from '../sharedToolAccess'

export interface TemporaryPasswordRowState {
  credential: TemporaryPasswordCredential
  copied: boolean
}

interface AccountTableProps {
  accounts: AccountWithGrants[]
  currentAccountId: string
  resettingAccountId: string | null
  selectedAccountId: string | null
  onSelect: (account: AccountWithGrants) => void
  onGenerateTemporaryPassword: (account: AccountWithGrants) => void
  onCopyTemporaryPassword: (account: AccountWithGrants) => void
  temporaryPasswords: Record<string, TemporaryPasswordRowState>
}

function statusLabel(status: AccountWithGrants['status']) {
  return status === 'active' ? '启用' : '停用'
}

function isGranted(account: AccountWithGrants, moduleKey: ModuleKey) {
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

function ModuleGrantCell({ account, moduleKey }: { account: AccountWithGrants; moduleKey: ModuleKey }) {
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

function FapiaoAccessCell({ account }: { account: AccountWithGrants }) {
  const access = getFapiaoAccessState(account)

  return (
    <span
      aria-label={access.accessibleLabel}
      className={`module-check ${access.available ? 'module-check-on' : 'module-check-off'}`}
      title={FAPIAO_SHARED_TOOL.accessDescription}
    >
      {access.available ? '✓' : ''}
    </span>
  )
}

export function AccountTable({
  accounts,
  currentAccountId,
  resettingAccountId,
  selectedAccountId,
  temporaryPasswords,
  onCopyTemporaryPassword,
  onGenerateTemporaryPassword,
  onSelect,
}: AccountTableProps) {
  return (
    <div className="table-wrap">
      <table className="account-table" aria-label="账号">
        <thead>
          <tr>
            <th scope="col">显示名</th>
            <th scope="col">用户名</th>
            <th scope="col">状态</th>
            <th scope="col">FormDesk</th>
            <th scope="col">Stoka</th>
            <th scope="col">Seal</th>
            <th scope="col">{FAPIAO_SHARED_TOOL.label}</th>
            <th scope="col">账户类型</th>
            <th scope="col">更新时间</th>
            <th scope="col">账号设置</th>
            <th scope="col">密码</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((account) => {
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
                  <span className={`status-pill status-${account.status}`}>{statusLabel(account.status)}</span>
                </td>
                <td>
                  <ModuleGrantCell account={account} moduleKey="formdesk" />
                </td>
                <td>
                  <ModuleGrantCell account={account} moduleKey="stoka" />
                </td>
                <td>
                  <ModuleGrantCell account={account} moduleKey="seal" />
                </td>
                <td>
                  <FapiaoAccessCell account={account} />
                </td>
                <td>{account.isPlatformAdmin ? '平台管理员' : '普通账号'}</td>
                <td>{formatDate(account.updatedAt)}</td>
                <td className="account-settings-cell">
                  <Button
                    aria-label={`编辑账号设置：${accountDisplayName(account)}（${account.username}）`}
                    className="table-action-button"
                    onClick={() => onSelect(account)}
                  >
                    编辑设置
                  </Button>
                </td>
                <td className="password-reset-cell">
                  {isCurrentAccount ? (
                    <span className="summary-copy">当前账号</span>
                  ) : (
                    <Button
                      aria-label={`重置 ${account.username} 密码`}
                      className="table-action-button"
                      disabled={isResetting}
                      onClick={() => onGenerateTemporaryPassword(account)}
                    >
                      {isResetting ? '重置中' : '重置密码'}
                    </Button>
                  )}
                  {temporaryPassword ? (
                    <div className="temporary-password-result">
                      <pre>{formatCredential(temporaryPassword.credential)}</pre>
                      <Button
                        aria-label={`复制 ${account.username} 临时密码`}
                        className="table-action-button"
                        onClick={() => onCopyTemporaryPassword(account)}
                      >
                        一键复制
                      </Button>
                      {temporaryPassword.copied ? <span className="copy-state">已复制</span> : null}
                    </div>
                  ) : null}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {accounts.length === 0 ? (
        <EmptyState title={null} message="没有符合当前筛选条件的账号。" />
      ) : null}
    </div>
  )
}
