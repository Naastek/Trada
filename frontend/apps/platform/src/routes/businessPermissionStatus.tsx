import { HelpTip } from "@trada/ui/surfaces"
import { EmptyState, ErrorState } from "@trada/ui/states"
import { DERIVED_APP_CAPABILITIES, FIXED_CAPABILITY_CONDITIONS, type DerivedAppKey } from "./appCapabilityPresentation"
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
  moduleKey,
  isPlatformAdmin,
  mustChangePassword,
}: {
  accessStatus: ModuleAccessStatus | null | undefined
  moduleLabel: string
  roleLabel: string
  moduleKey: DerivedAppKey
  isPlatformAdmin: boolean
  mustChangePassword: boolean
}) {
  const capabilities: ReadonlyArray<{ label: string; scope: string; admin?: boolean }> = DERIVED_APP_CAPABILITIES[moduleKey]
  const blocked = accessStatus && (!accessStatus.canOpen || mustChangePassword)
  const state = (admin?: boolean) => !accessStatus ? '状态待读取'
    : blocked ? '当前不可使用'
      : admin && !isPlatformAdmin ? '仅平台管理员' : '已具备权限'
  return (
    <section className="permission-module-card" aria-label={`${moduleLabel} 模块`}>
      <div className="permission-module-card-header">
        <div className="panel-title-row">
          <h4>{moduleLabel} 模块</h4>
          <HelpTip
            content="以下为已保存账号的权限，随 App 开通和账号类型生效，不单独勾选。权限不代表服务已就绪；运行模式、连接配置和具体数据范围仍须满足。"
            label={`${moduleLabel} 权限说明`}
          />
        </div>
        <span className={blocked ? "status-pill status-disabled" : moduleAccessPillClass(accessStatus)}>
          {mustChangePassword && accessStatus?.canOpen ? "需先修改密码" : moduleAccessPillLabel(accessStatus)}
        </span>
      </div>
      <dl className="permission-module-meta">
        <div>
          <dt>进入</dt>
          <dd>{mustChangePassword && accessStatus?.canOpen ? "需先修改密码" : moduleAccessReason(accessStatus)}</dd>
        </div>
        <div>
          <dt>角色</dt>
          <dd>{roleLabel}</dd>
        </div>
      </dl>
      <dl className="permission-capability-list" aria-label={`${moduleLabel} 具体能力与已保存权限`}>
        {capabilities.map(capability => <div key={capability.label}>
          <dt>{capability.label}<small>{capability.scope}</small></dt>
          <dd>{state(capability.admin)}</dd>
        </div>)}
      </dl>
    </section>
  )
}

export function FixedCapabilityConditions({ selectedModule }: { selectedModule?: string }) {
  return Object.entries(FIXED_CAPABILITY_CONDITIONS).map(([key, conditions]) => <section key={key} hidden={Boolean(selectedModule && selectedModule !== key)} aria-label={`${key} 组合能力条件`}>
    <h4>组合能力与固定限制</h4>
    <dl className="permission-capability-list">{conditions.map(([label, condition]) => <div key={label}><dt>{label}</dt><dd>{condition}</dd></div>)}</dl>
  </section>)
}
