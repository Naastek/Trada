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
  { key: 'tasks.view', label: '查看当前会话核对结果及证据', group: '核对' },
  { key: 'tasks.create', label: '开始核对并创建任务', group: '核对', requires: ['tasks.view'] },
  { key: 'materials.upload', label: '上传识别材料', group: '材料', requires: ['tasks.view'] },
  { key: 'materials.retry', label: '重试识别', group: '材料', requires: ['tasks.view'] },
  { key: 'tasks.edit', label: '关联纠错及忽略问题', group: '核对', requires: ['tasks.view'] },
  { key: 'tasks.confirm', label: '确认问题及完成核对', group: '核对', requires: ['tasks.view'] },
]

export function effectiveCapabilityKeys(denied: readonly string[], admin = false): string[] {
  return computeEffectiveCapabilityKeys(CAPABILITY_CATALOG, denied, admin)
}

export function createCapabilityPermissions(db: DatabaseSync): CapabilityPermissions {
  return createSqliteCapabilityPermissions({
    db,
    tablePrefix: 'buttercheck',
    catalog: CAPABILITY_CATALOG,
  })
}
