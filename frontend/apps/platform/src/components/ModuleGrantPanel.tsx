import { useState } from 'react'
import { MODULE_KEYS, type ModuleGrant, type ModuleKey } from '@trada/shared/moduleAccess'
import { Button } from '@trada/ui/controls'

import type { AccountWithGrants } from '../api'

interface ModuleGrantPanelProps {
  account: AccountWithGrants
  onChange: (moduleKey: ModuleKey, enabled: boolean, confirmation?: string) => Promise<ModuleGrant>
}

const MODULE_LABELS: Record<ModuleKey, string> = {
  formdesk: 'FormDesk',
  stoka: 'Stoka',
  seal: 'Seal',
  fapiaorule: 'Fapiao',
  expenses: 'Expenses',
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
      setSyncMessage(`${MODULE_LABELS[moduleKey]} 共享访问开关已保存：${grant.enabled ? '已打开' : '已关闭'}`)
      setRevokingModule(null)
      setRevokeConfirmation('')
    } catch (error) {
      setSyncMessage(error instanceof Error ? error.message : '模块访问同步失败')
    } finally {
      setPendingModule(null)
    }
  }

  function requestGrantChange(moduleKey: ModuleKey, enabled: boolean) {
    if (!enabled) {
      setRevokingModule(moduleKey)
      setRevokeConfirmation('')
      setSyncMessage(`输入 ${account.username} 以收回 ${MODULE_LABELS[moduleKey]} 访问权限。`)
      return
    }

    void updateGrant(moduleKey, enabled)
  }

  return (
    <section className="detail-section" aria-labelledby="module-grants-title">
      <div className="panel-heading">
        <div className="panel-title-row">
          <h3 id="module-grants-title">模块访问</h3>
        </div>
      </div>

      <div className="grant-list">
        {MODULE_KEYS.map((moduleKey) => {
          const label = MODULE_LABELS[moduleKey]
          const enabled = isGranted(account, moduleKey)

          return (
            <div className="grant-item" key={moduleKey}>
              <label className="grant-row">
                <span>
                  <strong>{label}</strong>
                  <span>{enabled ? '已开通共享访问' : '未开通共享访问'}</span>
                </span>
                <input
                  aria-label={`${label} 模块访问`}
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
                    输入 {account.username} 以收回 {label} 访问权限
                    <input value={revokeConfirmation} onChange={(event) => setRevokeConfirmation(event.target.value)} />
                  </label>
                  <div className="confirm-actions">
                    <Button
                      disabled={pendingModule === moduleKey || revokeConfirmation !== account.username}
                      variant="danger"
                      onClick={() => void updateGrant(moduleKey, false, revokeConfirmation)}
                    >
                      确认收回 {label} 访问权限
                    </Button>
                    <Button
                      onClick={() => {
                        setRevokingModule(null)
                        setRevokeConfirmation('')
                        setSyncMessage('')
                      }}
                    >
                      取消
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          )
        })}
      </div>

      <p className="sync-message" aria-live="polite">
        {syncMessage || 'App 开通开关保存在 PassAuth；需要本地资料的模块会在打开后自动初始化。'}
      </p>
    </section>
  )
}
