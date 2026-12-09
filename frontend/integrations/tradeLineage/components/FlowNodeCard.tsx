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

  const classNames = [
    'wf-node',
    `wf-node--app-${node.appKey}`,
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
      data-role-state={roleState}
      aria-pressed={selected}
      aria-expanded={selected}
      onClick={() => onSelect(node.id)}
      onMouseEnter={() => onHoverChange(node.id)}
      onMouseLeave={() => onHoverChange(null)}
      onFocus={() => onHoverChange(node.id)}
      onBlur={() => onHoverChange(null)}
    >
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
          {isMasked || node.locked ? (
            <span
              className={`wf-node__lock${isMasked ? ' is-masked' : ''}`}
              title={isMasked ? '当前视角隔离遮罩' : node.lockReason ?? '受财务锁保护'}
              aria-hidden="true"
            >
              <Lock size={11} />
            </span>
          ) : null}
        </span>
      </div>
      <div className="wf-node__title-row">
        {roleState === 'operate' ? (
          <span className="wf-role-glyph wf-role-glyph--operate" aria-hidden="true">●</span>
        ) : roleState === 'readonly' ? (
          <span className="wf-role-glyph wf-role-glyph--readonly" aria-hidden="true">◐</span>
        ) : null}
        <strong className="wf-node__title">{node.title}</strong>
      </div>
      <div className={`wf-node__value wf-num${isMasked ? ' is-masked' : ''}`}>
        {valueText}
      </div>
    </button>
  )
}
