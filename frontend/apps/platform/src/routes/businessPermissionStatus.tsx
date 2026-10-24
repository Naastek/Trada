import { HelpTip } from "@trada/ui/surfaces"
import { EmptyState, ErrorState } from "@trada/ui/states"
import type { ModuleAccessStatus } from "../api"
import { moduleAccessPillClass, moduleAccessPillLabel, moduleAccessReason } from './businessPermissionAccess'

export function ModuleUnavailableState({ error, message }: { error?: string; message: string }) {
  return error
    ? <ErrorState message={error} />
    : <EmptyState title={null} message={message} />
}

export function DerivedRoleModuleCard({
  accessStatus,
  moduleLabel,
  roleLabel,
}: {
  accessStatus: ModuleAccessStatus | null | undefined
  moduleLabel: string
  roleLabel: string
}) {
  return (
    <section className="permission-module-card" aria-label={`${moduleLabel} 模块`}>
      <div className="permission-module-card-header">
        <div className="panel-title-row">
          <h4>{moduleLabel} 模块</h4>
          <HelpTip
            content="此 App 不设置模块本地角色或用户级权限；角色由 PassAuth 账号类型派生，访问权在账号详情的 App 开通中管理。"
            label={`${moduleLabel} 权限说明`}
          />
        </div>
        <span className={moduleAccessPillClass(accessStatus)}>
          {moduleAccessPillLabel(accessStatus)}
        </span>
      </div>
      <dl className="permission-module-meta">
        <div>
          <dt>进入</dt>
          <dd>{moduleAccessReason(accessStatus)}</dd>
        </div>
        <div>
          <dt>角色</dt>
          <dd>{roleLabel}</dd>
        </div>
      </dl>
    </section>
  )
}
