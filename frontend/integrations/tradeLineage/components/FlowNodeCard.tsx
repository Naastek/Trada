import { Lock } from 'lucide-react'
import type { FlowNodeId, NodeRoleState, WorkflowNodeData, WorkflowRoleLens } from '../types'

export interface FlowNodeCardProps {
  node: WorkflowNodeData
  roleLens: WorkflowRoleLens
  selected: boolean
  highlighted: boolean
  dimmed: boolean
  onSelect: (nodeId: FlowNodeId) => void
  onHoverChange: (nodeId: FlowNodeId | null) => void
}

export function FlowNodeCard({
  node,
  roleLens,
  selected,
  highlighted,
  dimmed,
  onSelect,
  onHoverChange,
}: FlowNodeCardProps) {
  const rolePerspective = roleLens === 'all' ? null : node.perspectives[roleLens]
  const roleState: NodeRoleState | 'all' = rolePerspective ? rolePerspective.state : 'all'
  const valueText = rolePerspective ? rolePerspective.valueText : node.liveValue
  const isMasked = roleState === 'masked'
  const maskBadgeLabel =
    rolePerspective?.maskBadge ?? (node.appKey === 'richer' ? '零金额隔离' : '无权限')

  const classNames = [
    'wf-node',
    `wf-node--app-${node.appKey}`,
    node.isSupport ? 'wf-node--support' : '',
    roleState !== 'all' ? `wf-node--role-${roleState}` : '',
    selected ? 'is-selected' : '',
    highlighted ? 'is-highlighted' : '',
    dimmed ? 'is-dimmed' : '',
    node.locked && !isMasked ? 'is-locked' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      type="button"
      className={classNames}
      data-node-id={node.id}
      data-engine-node={node.engineNodeKey}
      data-track-row={node.trackRow}
      data-app-key={node.appKey}
      data-support={node.isSupport ? 'true' : undefined}
      data-role-state={roleState}
      aria-pressed={selected}
      aria-expanded={selected}
      onClick={() => onSelect(node.id)}
      onMouseEnter={() => onHoverChange(node.id)}
      onMouseLeave={() => onHoverChange(null)}
      onFocus={() => onHoverChange(node.id)}
      onBlur={() => onHoverChange(null)}
    >
      {/* 第 1 行：应用彩色微标 + 紧凑微标组，紧接整宽模块路径（零孤字换行、全卡基线统一） */}
      <div className="wf-node__head">
        <div className="wf-node__top">
          <span className={`wf-app-pill wf-app-pill--${node.appKey}`}>{node.appBadge}</span>
          <span className="wf-node__badges">
            {!isMasked && node.deltaTag ? (
              <span className={`wf-node__delta wf-node__delta--${node.deltaTone ?? 'ok'}`}>
                {node.deltaTag}
              </span>
            ) : null}
            {node.scaleBadge ? (
              <span
                className={`wf-node__scale wf-node__scale--${node.scaleBadge === '1→N' ? 'split' : 'rollup'}`}
                data-testid="workflow-node-scale-badge"
                title={node.scaleBadge === '1→N' ? '一拆多分发节点' : '多归拢汇总节点'}
              >
                {node.scaleBadge}
              </span>
            ) : null}
            {node.hasFormula ? (
              <span className="wf-node__formula" title="含可试算规则公式" aria-label="含公式">
                ƒ
              </span>
            ) : null}
            {!isMasked && node.locked ? (
              <span
                className="wf-node__lock"
                title={node.lockReason ?? '受财务锁保护'}
                aria-hidden="true"
              >
                <Lock size={11} />
              </span>
            ) : null}
          </span>
        </div>
        <strong className="wf-node__module" data-testid="workflow-node-module">
          {node.modulePath}
        </strong>
      </div>

      {/* 第 2 行：谁来做 + 岗位视角实时联动状态 */}
      <div className="wf-node__actor-row">
        <span className="wf-node__actor" data-testid="workflow-node-actor">
          {node.actorRole}
        </span>
        {roleState === 'operate' ? (
          <span className="wf-node__role-tag wf-node__role-tag--operate">● 本岗操作</span>
        ) : roleState === 'readonly' ? (
          <span className="wf-node__role-tag wf-node__role-tag--readonly">◐ 协同只读</span>
        ) : roleState === 'masked' ? (
          <span className="wf-node__role-tag wf-node__role-tag--masked">
            <Lock size={10} aria-hidden="true" />
            <span>{maskBadgeLabel}</span>
          </span>
        ) : null}
      </div>

      {/* 第 3 行：干什么具体工作 */}
      <p className="wf-node__action" data-testid="workflow-node-action">
        {node.workAction}
      </p>

      {/* 第 4 行：发丝分隔线下方的实时流转结果 */}
      <div className={`wf-node__value wf-num${isMasked ? ' is-masked' : ''}`}>
        {valueText}
      </div>
    </button>
  )
}
