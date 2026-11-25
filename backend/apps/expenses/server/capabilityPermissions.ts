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
  { key: 'batches.view', label: '查看本人报销及发票', group: '报销' },
  { key: 'batches.create', label: '创建本人报销', group: '报销', requires: ['batches.view'] },
  { key: 'batches.edit', label: '编辑、复核及纠错', group: '报销', requires: ['batches.view'] },
  { key: 'batches.delete', label: '删除本人报销及发票', group: '报销', requires: ['batches.view'] },
  { key: 'invoices.upload', label: '上传发票及附件', group: '发票', requires: ['batches.view'] },
  { key: 'invoices.recognize', label: '识别发票', group: '发票', requires: ['batches.view'] },
  { key: 'batches.export', label: '导出报销 Excel / PDF', group: '报销', requires: ['batches.view'] },
  { key: 'approvals.submit', label: '提交飞书审批', group: '审批', requires: ['batches.view'] },
  { key: 'approvals.view', label: '查看本人审批收件箱', group: '审批' },
  { key: 'rules.manage', label: '维护共享规则、备份与审计', group: '管理', adminOnly: true },
  { key: 'settings.manage', label: '维护 PDF 与飞书集成设置', group: '管理', adminOnly: true },
]

export function effectiveCapabilityKeys(denied: readonly string[], admin = false): string[] {
  return computeEffectiveCapabilityKeys(CAPABILITY_CATALOG, denied, admin)
}

export function createCapabilityPermissions(db: DatabaseSync): CapabilityPermissions {
  return createSqliteCapabilityPermissions({
    db,
    tablePrefix: 'expenses',
    catalog: CAPABILITY_CATALOG,
  })
}
