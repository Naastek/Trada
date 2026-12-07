import {
  ArrowRight,
  Building2,
  ClipboardCheck,
  Coins,
  FileSignature,
  FileSpreadsheet,
  Globe,
  Lock,
  Truck,
} from 'lucide-react'
import { StatusBadge } from '@trada/ui/states'
import type {
  LineageAppSource,
  LineageDisplayMode,
  LineageDomainKind,
  LineageNodeData,
} from '../types'

const APP_LABEL: Record<LineageAppSource, string> = {
  folio: 'Folio',
  pacta: 'Pacta',
  richer: 'Richer',
}

function DomainIcon({ domain, app }: { domain: LineageDomainKind; app: LineageAppSource }) {
  switch (domain) {
    case 'contract':
      return app === 'folio' ? <Building2 size={14} aria-hidden="true" /> : <FileSignature size={14} aria-hidden="true" />
    case 'fulfillment':
      return <Truck size={14} aria-hidden="true" />
    case 'cost':
      return <Coins size={14} aria-hidden="true" />
    case 'invoice':
      return <FileSpreadsheet size={14} aria-hidden="true" />
    case 'settlement':
      return <ClipboardCheck size={14} aria-hidden="true" />
    case 'lock':
      return <Lock size={14} aria-hidden="true" />
    case 'currency':
      return <Globe size={14} aria-hidden="true" />
  }
}

export interface LineageNodeCardProps {
  node: LineageNodeData
  mode?: LineageDisplayMode
  selected?: boolean
  related?: boolean
  dimmed?: boolean
  compact?: boolean
  onSelect?: (node: LineageNodeData) => void
  onHoverChange?: (nodeId: string | null) => void
  onOpenTopic?: (topicId: NonNullable<LineageNodeData['topicId']>) => void
}

export function LineageNodeCard({
  node,
  mode = 'full',
  selected = false,
  related = false,
  dimmed = false,
  compact = false,
  onSelect,
  onHoverChange,
  onOpenTopic,
}: LineageNodeCardProps) {
  const metrics = mode === 'zero-amount' ? node.zeroAmountMetrics : node.fullMetrics

  return (
    <div
      className={[
        'tl-node-card',
        `tl-node-card--domain-${node.domain}`,
        `tl-node-card--app-${node.app}`,
        selected ? 'is-selected' : '',
        related ? 'is-related' : '',
        dimmed ? 'is-dimmed' : '',
        node.locked ? 'is-locked' : '',
        compact ? 'is-compact' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-node-id={node.id}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onMouseEnter={() => onHoverChange?.(node.id)}
      onMouseLeave={() => onHoverChange?.(null)}
      onClick={() => onSelect?.(node)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect?.(node)
        }
      }}
    >
      <div className="tl-node-card__head">
        <div className="tl-node-card__identity">
          <span className={`tl-app-tag tl-app-tag--${node.app}`}>{APP_LABEL[node.app]}</span>
          <span className="tl-node-card__icon">
            <DomainIcon domain={node.domain} app={node.app} />
          </span>
          <span className="tl-node-card__code">{node.code}</span>
        </div>
        <div className="tl-node-card__badges">
          {node.currencyTag ? <span className="tl-currency-pill">{node.currencyTag}</span> : null}
          {node.locked ? (
            <span className="tl-lock-chip" title={node.lockSource ?? '财务已锁账'}>
              <Lock size={11} aria-hidden="true" />
              <span>已锁</span>
            </span>
          ) : null}
          {node.statusLabel ? (
            <StatusBadge tone={node.statusTone ?? 'neutral'}>{node.statusLabel}</StatusBadge>
          ) : null}
        </div>
      </div>

      <div className="tl-node-card__body">
        <div className="tl-node-card__title-row">
          <strong className="tl-node-card__title">{node.title}</strong>
          {onOpenTopic && node.topicId ? (
            <button
              type="button"
              className="tl-node-card__drill"
              onClick={(event) => {
                event.stopPropagation()
                onOpenTopic(node.topicId!)
              }}
            >
              <span>去推演</span>
              <ArrowRight size={11} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        {node.subtitle ? <p className="tl-node-card__subtitle">{node.subtitle}</p> : null}
      </div>

      {node.waterline ? (
        <div className="tl-waterline">
          <div className="tl-waterline__meta">
            <span className="tl-waterline__summary">{node.waterline.summary}</span>
            {node.waterline.overflowLabel ? (
              <span className="tl-waterline__overflow">{node.waterline.overflowLabel}</span>
            ) : null}
          </div>
          <div className="tl-waterline__track" role="presentation">
            {node.waterline.segments.map((seg) => {
              const clampedPct = Math.max(0, Math.min(100, Math.round(seg.ratio * 100)))
              return (
                <span
                  key={seg.id}
                  className={`tl-waterline__seg tl-waterline__seg--${seg.tone}`}
                  style={{ width: `${clampedPct}%` }}
                  title={seg.label}
                />
              )
            })}
          </div>
        </div>
      ) : null}

      {metrics.length > 0 ? (
        <dl className="tl-node-card__metrics">
          {metrics.map((metric) => (
            <div className="tl-node-card__metric" key={metric.label}>
              <dt>{metric.label}</dt>
              <dd
                className={[
                  metric.isNumeric ? 'tl-num' : '',
                  metric.tone ? `tl-tone-${metric.tone}` : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {metric.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  )
}
