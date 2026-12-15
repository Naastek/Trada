import { Lock } from 'lucide-react'
import { resolveNodeRoleView } from '../nodePresentation'
import type { FlowNodeId, WorkflowNodeData, WorkflowRoleLens } from '../types'

export interface FlowNodeCardProps {
  node: WorkflowNodeData
  roleLens: WorkflowRoleLens
  highlighted: boolean
  dimmed: boolean
  onSelect: (nodeId: FlowNodeId) => void
  onHoverChange: (nodeId: FlowNodeId | null) => void
}

export function FlowNodeCard({
  node,
  roleLens,
  highlighted,
  dimmed,
  onSelect,
  onHoverChange,
}: FlowNodeCardProps) {
  const view = resolveNodeRoleView(node, roleLens)
  const isLockedVisible = Boolean(node.locked && !view.isMasked)

  const classNames = [
    'wf-node',
    `wf-node--app-${node.appKey}`,
    node.isSupport ? 'wf-node--support' : '',
    view.roleState !== 'all' ? `wf-node--role-${view.roleState}` : '',
    highlighted ? 'is-highlighted' : '',
    dimmed ? 'is-dimmed' : '',
    isLockedVisible ? 'is-locked' : '',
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
      data-role-state={view.roleState}
      data-locked={isLockedVisible ? 'true' : undefined}
      aria-expanded={false}
      onClick={() => onSelect(node.id)}
      onMouseEnter={() => onHoverChange(node.id)}
      onMouseLeave={() => onHoverChange(null)}
      onFocus={() => onHoverChange(node.id)}
      onBlur={() => onHoverChange(null)}
    >
      {/* 第 1 行：应用微标 + 紧凑微标组 + 模块路径 */}
      <div className="wf-node__head">
        <div className="wf-node__top">
          <span className={`wf-app-pill wf-app-pill--${node.appKey}`}>{node.appBadge}</span>
          <span className="wf-node__badges">
            {!view.isMasked && node.deltaTag ? (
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
            {isLockedVisible ? (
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

      {/* 第 2 行：接棒岗位 + 岗位视角状态 */}
      <div className="wf-node__actor-row">
        <span className="wf-node__actor" data-testid="workflow-node-actor">
          {node.actorRole}
        </span>
        {view.roleState === 'operate' ? (
          <span className="wf-node__role-tag wf-node__role-tag--operate">● 本岗操作</span>
        ) : view.roleState === 'readonly' ? (
          <span className="wf-node__role-tag wf-node__role-tag--readonly">◐ 协同只读</span>
        ) : view.roleState === 'masked' ? (
          <span className="wf-node__role-tag wf-node__role-tag--masked">
            <Lock size={10} aria-hidden="true" />
            <span>{view.maskBadgeLabel}</span>
          </span>
        ) : node.isSupport ? (
          <span className="wf-node__role-tag wf-node__role-tag--base">资料底座</span>
        ) : null}
      </div>

      {/* 第 3 行：直白动词短语 */}
      <p className="wf-node__action" data-testid="workflow-node-action">
        {node.workAction}
      </p>

      {/* 第 4 行：发丝分隔线下方的实时流转结果 + 展开/反锁提示 */}
      <div className={`wf-node__value wf-num${view.isMasked ? ' is-masked' : ''}`}>
        <span className="wf-node__value-text">{view.displayValue}</span>
        {isLockedVisible ? (
          <span className="wf-node__lock-pill">已反锁</span>
        ) : (
          <span className="wf-node__expand-hint" aria-hidden="true">
            展开 ↗
          </span>
        )}
      </div>
    </button>
  )
}

export interface FlowNodeRailCardProps {
  node: WorkflowNodeData
  roleLens: WorkflowRoleLens
  connected: boolean
  onSelect: (nodeId: FlowNodeId) => void
}

/** 11%–13% 浓缩信号轨内的微缩节点卡：单行省略零折字，实时跳动数值与反锁态 */
export function FlowNodeRailCard({
  node,
  roleLens,
  connected,
  onSelect,
}: FlowNodeRailCardProps) {
  const view = resolveNodeRoleView(node, roleLens)
  const isLockedVisible = Boolean(node.locked && !view.isMasked)

  const classNames = [
    'wf-rail-card',
    node.isSupport ? 'wf-rail-card--support' : '',
    view.roleState !== 'all' ? `wf-rail-card--role-${view.roleState}` : '',
    connected ? 'is-connected' : '',
    isLockedVisible ? 'is-locked' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      type="button"
      className={classNames}
      data-testid="workflow-rail-card"
      data-node-id={node.id}
      data-engine-node={node.engineNodeKey}
      data-app-key={node.appKey}
      data-support={node.isSupport ? 'true' : undefined}
      data-role-state={view.roleState}
      data-locked={isLockedVisible ? 'true' : undefined}
      title={`${node.title} · ${view.displayValue}`}
      onClick={(e) => {
        e.stopPropagation()
        onSelect(node.id)
      }}
    >
      <div className="wf-rail-card__top">
        <span className="wf-rail-card__tags">
          <span className={`wf-app-pill wf-app-pill--${node.appKey}`}>{node.appBadge}</span>
          {node.hasFormula ? (
            <span className="wf-node__formula wf-node__formula--sm" aria-hidden="true">
              ƒ
            </span>
          ) : null}
          {isLockedVisible ? (
            <span className="wf-node__lock" aria-hidden="true">
              <Lock size={10} />
            </span>
          ) : null}
        </span>
        <span
          className={`wf-rail-card__sym wf-rail-card__sym--${view.roleState === 'all' && node.isSupport ? 'base' : view.roleState}`}
          aria-label={
            view.roleState === 'operate'
              ? '本岗操作'
              : view.roleState === 'readonly'
                ? '协同只读'
                : view.roleState === 'masked'
                  ? view.maskBadgeLabel
                  : '协同'
          }
        >
          {view.compactSymbol}
        </span>
      </div>
      <span className="wf-rail-card__name" data-testid="workflow-node-module">
        {node.title}
      </span>
      <span className={`wf-rail-card__val wf-num${view.isMasked ? ' is-masked' : ''}`}>
        {view.displayValue}
      </span>
      {isLockedVisible ? <span className="wf-rail-card__lock-pill">已反锁禁改</span> : null}
    </button>
  )
}

export interface FlowNodeSiblingStripProps {
  node: WorkflowNodeData
  roleLens: WorkflowRoleLens
  onSelect: (nodeId: FlowNodeId) => void
}

/** 聚焦阶段列内的兄弟节点紧凑横条：单点即在同列内丝滑切换展开节点 */
export function FlowNodeSiblingStrip({
  node,
  roleLens,
  onSelect,
}: FlowNodeSiblingStripProps) {
  const view = resolveNodeRoleView(node, roleLens)
  const isLockedVisible = Boolean(node.locked && !view.isMasked)

  const classNames = [
    'wf-sib-strip',
    node.isSupport ? 'wf-sib-strip--support' : '',
    view.roleState === 'masked' ? 'is-masked' : '',
    isLockedVisible ? 'is-locked' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      type="button"
      className={classNames}
      data-testid="workflow-sibling-strip"
      data-node-id={node.id}
      data-engine-node={node.engineNodeKey}
      data-app-key={node.appKey}
      data-support={node.isSupport ? 'true' : undefined}
      data-role-state={view.roleState}
      data-locked={isLockedVisible ? 'true' : undefined}
      onClick={() => onSelect(node.id)}
    >
      <span className="wf-sib-strip__left">
        <span className={`wf-app-pill wf-app-pill--${node.appKey}`}>{node.appBadge}</span>
        {node.scaleBadge ? (
          <span
            className={`wf-node__scale wf-node__scale--${node.scaleBadge === '1→N' ? 'split' : 'rollup'}`}
          >
            {node.scaleBadge}
          </span>
        ) : null}
        {node.hasFormula ? (
          <span className="wf-node__formula wf-node__formula--sm" aria-hidden="true">
            ƒ
          </span>
        ) : null}
        <strong className="wf-sib-strip__title" data-testid="workflow-node-module">
          {node.title}
        </strong>
        {view.roleState === 'operate' ? (
          <span className="wf-node__role-tag wf-node__role-tag--operate">● 本岗操作</span>
        ) : view.roleState === 'readonly' ? (
          <span className="wf-node__role-tag wf-node__role-tag--readonly">◐ 协同只读</span>
        ) : view.roleState === 'masked' ? (
          <span className="wf-node__role-tag wf-node__role-tag--masked">
            <Lock size={10} aria-hidden="true" />
            <span>{view.maskBadgeLabel}</span>
          </span>
        ) : null}
        {isLockedVisible ? <span className="wf-node__lock-pill">已反锁</span> : null}
      </span>
      <span className={`wf-sib-strip__right wf-num${view.isMasked ? ' is-masked' : ''}`}>
        <span>{view.displayValue}</span>
        <span className="wf-sib-strip__action">· 展开</span>
      </span>
    </button>
  )
}
