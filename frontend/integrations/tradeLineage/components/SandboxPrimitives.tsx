import type { ReactNode } from 'react'
import { ArrowRight, HelpCircle, Lock, Sparkles } from 'lucide-react'
import { resolveWorkspaceActions } from '../sandboxLinks'
import type {
  LineageWorkspaceAction,
  SandboxModuleKey,
  SandboxQuestionPreset,
  SandboxSourceApp,
} from '../types'

export interface WorkspaceActionListProps {
  actions: readonly LineageWorkspaceAction[]
  authorizedApps?: ReadonlySet<SandboxModuleKey> | null
  currentApp?: SandboxSourceApp | null
  onCloseDrawer?: () => void
  compact?: boolean
}

function isSameCurrentLocation(href: string): boolean {
  if (typeof window === 'undefined') return false
  try {
    const target = new URL(href, window.location.origin)
    return target.pathname === window.location.pathname && target.search === window.location.search
  } catch {
    return false
  }
}

export function WorkspaceActionList({
  actions,
  authorizedApps,
  currentApp = null,
  onCloseDrawer,
  compact = false,
}: WorkspaceActionListProps) {
  const resolved = resolveWorkspaceActions(actions, authorizedApps, currentApp)
  const linkItems = resolved.filter((item) => item.kind === 'link')
  const readonlyItems = resolved.filter((item) => item.kind === 'readonly')
  const dedupedReadonlyNotes = Array.from(new Set(readonlyItems.map((item) => item.ownerNote)))

  return (
    <div className={`tl-workspace-actions${compact ? ' is-compact' : ''}`}>
      {linkItems.length > 0 ? (
        <div className="tl-workspace-actions__links">
          {linkItems.map((item) => {
            const samePage = item.isCurrentApp && isSameCurrentLocation(item.href)
            if (samePage && onCloseDrawer) {
              return (
                <button
                  key={item.href}
                  type="button"
                  className="tl-workspace-link"
                  onClick={onCloseDrawer}
                >
                  <span>{item.label}（已在当前页）</span>
                  <ArrowRight size={12} aria-hidden="true" />
                </button>
              )
            }
            return (
              <a
                key={item.href}
                className="tl-workspace-link"
                href={item.href}
                onClick={() => {
                  if (onCloseDrawer) onCloseDrawer()
                }}
              >
                <span>{item.label}</span>
                <ArrowRight size={12} aria-hidden="true" />
              </a>
            )
          })}
        </div>
      ) : null}

      {dedupedReadonlyNotes.length > 0 ? (
        <div className="tl-workspace-actions__readonly">
          {dedupedReadonlyNotes.map((note) => (
            <span key={note} className="tl-readonly-owner-pill">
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
      ? 'tl-delta-pill--danger'
      : numericDiff !== null && numericDiff < 0
        ? 'tl-delta-pill--warning'
        : 'tl-delta-pill--ok'

  return (
    <span
      key={`${changeTick}-${String(before)}-${String(after)}`}
      className={`tl-delta-pill ${toneClass}`}
      data-testid="sandbox-delta-pill"
    >
      <span className="tl-delta-pill__before">{formatValue(before)}</span>
      <span aria-hidden="true">→</span>
      <span className="tl-delta-pill__after">{formatValue(after)}</span>
      <span className="tl-delta-pill__diff">（{deltaText}）</span>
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
    <div className="tl-equation-slip">
      <div className="tl-equation-slip__head">
        <strong>{title}</strong>
        {inlineSummary ? <span className="tl-equation-slip__summary tl-num">{inlineSummary}</span> : null}
      </div>
      <div className="tl-equation-slip__rows">
        {items.map((item) => (
          <div
            key={item.id}
            className={`tl-equation-row${item.isResult ? ' is-result' : ''}`}
          >
            <div className="tl-equation-row__left">
              <span className="tl-equation-row__op" aria-hidden="true">
                {item.operator ?? (item.isResult ? '=' : '·')}
              </span>
              <span className="tl-equation-row__label">
                {item.label}
                {item.note ? <small>{item.note}</small> : null}
              </span>
            </div>
            <div className="tl-equation-row__right">
              {item.delta}
              <span
                className={[
                  'tl-equation-row__val',
                  'tl-num',
                  item.tone ? `tl-tone-${item.tone}` : '',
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

export interface TopicQuestionBarProps {
  presets: readonly SandboxQuestionPreset[]
  activePresetId: string | null
  headline: string
  headlineTone?: 'info' | 'ok' | 'warning' | 'danger'
  onSelectPreset: (preset: SandboxQuestionPreset) => void
}

export function TopicQuestionBar({
  presets,
  activePresetId,
  headline,
  headlineTone = 'info',
  onSelectPreset,
}: TopicQuestionBarProps) {
  return (
    <div className="tl-qa-strip">
      <div className="tl-qa-questions" role="group" aria-label="常见业务问题一键推演">
        <span className="tl-qa-questions__eyebrow">
          <HelpCircle size={13} aria-hidden="true" />
          <span>点一个业务问题，直接看怎么算：</span>
        </span>
        <div className="tl-qa-questions__list">
          {presets.map((preset) => {
            const active = activePresetId === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                className={`tl-qa-btn${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => onSelectPreset(preset)}
              >
                {preset.tag ? <span className="tl-qa-btn__tag">{preset.tag}</span> : null}
                <span>{preset.question}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className={`tl-headline-box tl-headline-box--${headlineTone}`} data-testid="sandbox-headline">
        <span className="tl-headline-box__badge">
          <Sparkles size={13} aria-hidden="true" />
          <span>一句话结论</span>
        </span>
        <p className="tl-headline-box__text">{headline}</p>
      </div>
    </div>
  )
}
