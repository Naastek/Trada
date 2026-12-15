import { MISSING_VALUE } from '@trada/ui/format'
import type { NodeRoleState, WorkflowNodeData, WorkflowRoleLens } from './types'

export interface ResolvedNodeRoleView {
  roleState: NodeRoleState | 'all'
  isMasked: boolean
  maskBadgeLabel: string
  /** 卡片 / 信号轨 / 展开态展示的实时流转值（隔离态显式带 —） */
  displayValue: string
  /** 浓缩信号轨右上角极简状态符号 */
  compactSymbol: string
}

export function resolveNodeRoleView(
  node: WorkflowNodeData,
  roleLens: WorkflowRoleLens,
): ResolvedNodeRoleView {
  const rolePerspective = roleLens === 'all' ? null : node.perspectives[roleLens]
  const roleState: NodeRoleState | 'all' = rolePerspective ? rolePerspective.state : 'all'
  const rawValue = rolePerspective ? rolePerspective.valueText : node.liveValue
  const isMasked = roleState === 'masked'
  const maskBadgeLabel =
    rolePerspective?.maskBadge ?? (node.appKey === 'richer' ? '零金额隔离' : '无权限')
  const displayValue =
    isMasked && !rawValue.includes(MISSING_VALUE)
      ? `${rawValue} ${MISSING_VALUE}`
      : rawValue

  const compactSymbol =
    roleState === 'operate'
      ? '●'
      : roleState === 'readonly'
        ? '◐'
        : roleState === 'masked'
          ? MISSING_VALUE
          : node.isSupport
            ? '底座'
            : '●'

  return {
    roleState,
    isMasked,
    maskBadgeLabel,
    displayValue,
    compactSymbol,
  }
}
