import {
  computeEffectiveCapabilityKeys,
  type CapabilityActor,
  type CapabilityItem,
  type CapabilityState,
} from '@trada/backend-kit/capabilityPermissions'

export type { CapabilityActor, CapabilityItem, CapabilityState }

export const CAPABILITY_CATALOG: CapabilityItem[] = [
  { key: 'records.view', label: '查看资料', group: '资料目录' },
  { key: 'records.create', label: '新建资料', group: '资料目录', requires: ['records.view'] },
  { key: 'records.edit', label: '编辑资料', group: '资料目录', requires: ['records.view'] },
  { key: 'history.view', label: '查看变更记录', group: '资料目录', requires: ['records.view'] },
  { key: 'contacts.view', label: '查看联系人', group: '联系人', requires: ['records.view'] },
  { key: 'contacts.create', label: '新建联系人', group: '联系人', requires: ['contacts.view'] },
  { key: 'contacts.edit', label: '编辑联系人', group: '联系人', requires: ['contacts.view'] },
  { key: 'tasks.view', label: '查看待处理事项', group: '待处理事项', requires: ['records.view'] },
  { key: 'tasks.manage', label: '分派、转交及处理待处理事项', group: '待处理事项', requires: ['tasks.view'] },
  { key: 'attachments.upload', label: '上传资料附件', group: '资料目录', requires: ['records.view'] },
  { key: 'sync.run', label: '刷新资料及处理同步问题', group: '同步', requires: ['records.view', 'records.edit'] },
  { key: 'projection.manage', label: '处理来源投影异常（已停用）', group: '管理', adminOnly: true },
  { key: 'system.manage', label: '补齐编号、重试资料事件及恢复资料', group: '管理', adminOnly: true },
]

export function effectiveCapabilityKeys(denied: readonly string[], admin = false): string[] {
  return computeEffectiveCapabilityKeys(CAPABILITY_CATALOG, denied, admin)
}
