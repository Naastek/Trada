import type { DatabaseSync } from 'node:sqlite'
import {
  computeEffectiveCapabilityKeys,
  createSqliteCapabilityPermissions,
  registerCapabilityRoutes,
  type CapabilityActor,
  type CapabilityItem,
  type CapabilityPermissions,
  type CapabilityState,
} from '@trada/backend-kit/capabilityPermissions'

export {
  registerCapabilityRoutes,
  type CapabilityActor,
  type CapabilityItem,
  type CapabilityPermissions,
  type CapabilityState,
}

export const CAPABILITY_CATALOG: CapabilityItem[] = [
  { key: 'catalog.view', label: '读取主体与联系人', group: '资料' },
  { key: 'template.view', label: '查看本人标签模板', group: '模板' },
  { key: 'template.edit', label: '编辑、保存本人标签模板', group: '模板', requires: ['template.view'] },
  { key: 'labels.print', label: '打印标签、另存 PDF', group: '打印', requires: ['catalog.view', 'template.view'] },
]

export function effectiveCapabilityKeys(denied: readonly string[], admin = false): string[] {
  return computeEffectiveCapabilityKeys(CAPABILITY_CATALOG, denied, admin)
}

export function createCapabilityPermissions(db: DatabaseSync): CapabilityPermissions {
  return createSqliteCapabilityPermissions({
    db,
    tablePrefix: 'label',
    catalog: CAPABILITY_CATALOG,
  })
}
