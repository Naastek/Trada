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
  { key: 'calculate', label: '执行测算', group: '测算' },
  { key: 'records.view', label: '查看本人测算记录', group: '记录' },
  { key: 'records.create', label: '新增测算记录', group: '记录', requires: ['calculate', 'records.view'] },
  { key: 'records.edit', label: '修改测算记录', group: '记录', requires: ['calculate', 'records.view'] },
  { key: 'records.delete', label: '删除测算记录', group: '记录', requires: ['records.view'] },
]

export function effectiveCapabilityKeys(denied: readonly string[], admin = false): string[] {
  return computeEffectiveCapabilityKeys(CAPABILITY_CATALOG, denied, admin)
}

export function createCapabilityPermissions(db: DatabaseSync): CapabilityPermissions {
  return createSqliteCapabilityPermissions({
    db,
    tablePrefix: 'calculator',
    catalog: CAPABILITY_CATALOG,
  })
}
