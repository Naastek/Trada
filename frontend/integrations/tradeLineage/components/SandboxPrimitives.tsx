import type { ReactNode } from 'react'
import { ArrowRight, Lock } from 'lucide-react'
import { resolveWorkspaceActions } from '../sandboxLinks'
import type {
  LineageWorkspaceAction,
  SandboxModuleKey,
  SandboxSourceApp,
} from '../types'

export interface WorkspaceActionListProps {
  actions: readonly LineageWorkspaceAction[]
  authorizedApps?: ReadonlySet<SandboxModuleKey> | null
  currentApp?: SandboxSourceApp | null
  compact?: boolean
}

export function WorkspaceActionList({
  actions,
  authorizedApps,
  currentApp = null,
  compact = false,
}: WorkspaceActionListProps) {
  const resolved = resolveWorkspaceActions(actions, authorizedApps, currentApp)
  const linkItems = resolved.filter((item) => item.kind === 'link')
  const readonlyItems = resolved.filter((item) => item.kind === 'readonly')
  const dedupedReadonlyNotes = Array.from(new Set(readonlyItems.map((item) => item.ownerNote)))

  return (
    <div className={`wf-workspace-actions${compact ? ' is-compact' : ''}`}>
      {linkItems.length > 0 ? (
        <div className="wf-workspace-actions__links">
          {linkItems.map((item) => (
            <a key={item.href} className="wf-workspace-link" href={item.href}>
              <span>{item.label}</span>
              <ArrowRight size={12} aria-hidden="true" />
            </a>
          ))}
        </div>
      ) : null}

      {dedupedReadonlyNotes.length > 0 ? (
        <div className="wf-workspace-actions__readonly">
          {dedupedReadonlyNotes.map((note) => (
            <span key={note} className="wf-readonly-owner-pill">
              <Lock size={11} aria-hidden="true" />
              <span>{note}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export interface DeltaPillProps {
  before: number | null | undefined
  after: number | null | undefined
  formatValue: (value: number | null) => string
  formatDelta?: (diff: number) => string
  changeTick: number
}

export function DeltaPill({
  before,
  after,
  formatValue,
  formatDelta,
  changeTick,
}: DeltaPillProps) {
  if (before === undefined || after === undefined) return null
  if (before === after) return null

  const numericDiff =
    before !== null && after !== null ? Math.round((after - before) * 1000) / 1000 : null
  const deltaText =
    numericDiff !== null
      ? formatDelta
        ? formatDelta(numericDiff)
        : `${numericDiff > 0 ? '+' : ''}${numericDiff}`
      : after === null
        ? '已触发缺值保护'
        : '已恢复计算'
  const toneClass =
    after === null
      ? 'wf-delta-pill--danger'
      : numericDiff !== null && numericDiff < 0
        ? 'wf-delta-pill--warning'
        : 'wf-delta-pill--ok'

  return (
    <span
      key={`${changeTick}-${String(before)}-${String(after)}`}
      className={`wf-delta-pill ${toneClass}`}
      data-testid="workflow-delta-pill"
    >
      <span className="wf-delta-pill__before">{formatValue(before)}</span>
      <span aria-hidden="true">→</span>
      <span className="wf-delta-pill__after">{formatValue(after)}</span>
      <span className="wf-delta-pill__diff">({deltaText})</span>
    </span>
  )
}

export interface EquationSlipItem {
  id: string
  operator?: string
  label: string
  value: string
  delta?: ReactNode
  tone?: 'default' | 'ok' | 'warning' | 'danger' | 'muted'
  isResult?: boolean
  note?: string
}

export interface EquationSlipProps {
  title: string
  items: readonly EquationSlipItem[]
  inlineSummary?: string
}

export function EquationSlip({ title, items, inlineSummary }: EquationSlipProps) {
  return (
    <div className="wf-equation-slip">
      <div className="wf-equation-slip__head">
        <strong>{title}</strong>
        {inlineSummary ? <span className="wf-equation-slip__summary wf-num">{inlineSummary}</span> : null}
      </div>
      <div className="wf-equation-slip__rows">
        {items.map((item) => (
          <div key={item.id} className={`wf-equation-row${item.isResult ? ' is-result' : ''}`}>
            <div className="wf-equation-row__left">
              <span className="wf-equation-row__op" aria-hidden="true">
                {item.operator ?? (item.isResult ? '=' : '·')}
              </span>
              <span className="wf-equation-row__label">
                {item.label}
                {item.note ? <small>{item.note}</small> : null}
              </span>
            </div>
            <div className="wf-equation-row__right">
              {item.delta}
              <span
                className={[
                  'wf-equation-row__val',
                  'wf-num',
                  item.tone ? `wf-tone-${item.tone}` : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {item.value}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
