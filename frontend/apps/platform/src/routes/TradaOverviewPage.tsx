import { useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitBranch,
  LayoutGrid,
  LogOut,
  Minus,
  Plus,
  RotateCcw,
  UserCircle2,
  Workflow,
} from 'lucide-react'
import type { RuntimeEnabledAppKey } from '@trada/shared/appManifest'
import { Button, IconButton } from '@trada/ui/controls'
import { StatusBadge } from '@trada/ui/states'
import type { CurrentAccount } from '../api'
import {
  TRADA_APP_GUIDES,
  TRADA_APP_GUIDE_BY_KEY,
  TRADA_GUIDE_GROUPS,
  TRADA_PANORAMA_EDGES,
  getAppRelations,
  type TradaAppGuideEntry,
} from './tradaGuideCatalog'

interface TradaOverviewPageProps {
  account: CurrentAccount
  selectedApp: RuntimeEnabledAppKey | null
  loggingOut: boolean
  onSelectApp: (appKey: RuntimeEnabledAppKey | null) => void
  onOpenAccountCenter: () => void
  onLogout: () => void
}

function accountDisplayName(account: CurrentAccount) {
  return account.displayName?.trim() || account.username
}

function canAccessApp(account: CurrentAccount, appKey: RuntimeEnabledAppKey): boolean {
  if (appKey === 'passauth') return account.status === 'active'
  if (account.isPlatformAdmin) return account.status === 'active'
  return account.grants.some((grant) => grant.moduleKey === appKey && grant.enabled)
}

interface PanoramaNodePosition {
  x: number
  y: number
  width: number
  height: number
}

const PANORAMA_WIDTH = 1080
const PANORAMA_HEIGHT = 480
const NODE_WIDTH = 204
const NODE_HEIGHT = 72

const PANORAMA_COLUMNS: readonly {
  categoryKey: string
  label: string
  x: number
  keys: readonly RuntimeEnabledAppKey[]
}[] = [
  { categoryKey: 'foundation', label: '基础服务', x: 24, keys: ['passauth', 'folio'] },
  { categoryKey: 'tools', label: '效率工具', x: 298, keys: ['formdesk', 'buttercheck', 'calculator', 'label'] },
  { categoryKey: 'workflows', label: '流程办理', x: 572, keys: ['seal', 'expenses'] },
  { categoryKey: 'management', label: '业务管理', x: 846, keys: ['stoka', 'pacta', 'richer'] },
]

function buildPanoramaPositions(): Map<RuntimeEnabledAppKey, PanoramaNodePosition> {
  const positions = new Map<RuntimeEnabledAppKey, PanoramaNodePosition>()
  const topOffset = 58
  const usableHeight = PANORAMA_HEIGHT - topOffset - 24

  for (const column of PANORAMA_COLUMNS) {
    const count = column.keys.length
    const gap = 22
    const totalHeight = count * NODE_HEIGHT + Math.max(0, count - 1) * gap
    const startY = topOffset + Math.max(0, Math.round((usableHeight - totalHeight) / 2))
    column.keys.forEach((key, index) => {
      positions.set(key, {
        x: column.x,
        y: startY + index * (NODE_HEIGHT + gap),
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      })
    })
  }
  return positions
}

const PANORAMA_POSITIONS = buildPanoramaPositions()

function edgePath(from: PanoramaNodePosition, to: PanoramaNodePosition): { d: string; labelX: number; labelY: number } {
  const sameColumn = Math.abs(from.x - to.x) < 10
  if (sameColumn) {
    const startX = from.x + from.width / 2
    const startY = from.y < to.y ? from.y + from.height : from.y
    const endX = to.x + to.width / 2
    const endY = from.y < to.y ? to.y : to.y + to.height
    return {
      d: `M ${startX} ${startY} L ${endX} ${endY}`,
      labelX: startX + 8,
      labelY: (startY + endY) / 2,
    }
  }

  const goingRight = from.x < to.x
  const startX = goingRight ? from.x + from.width : from.x
  const startY = from.y + from.height / 2
  const endX = goingRight ? to.x : to.x + to.width
  const endY = to.y + to.height / 2
  const dx = Math.abs(endX - startX)
  const curve = Math.max(48, dx * 0.42)
  const c1x = goingRight ? startX + curve : startX - curve
  const c2x = goingRight ? endX - curve : endX + curve

  return {
    d: `M ${startX} ${startY} C ${c1x} ${startY}, ${c2x} ${endY}, ${endX} ${endY}`,
    labelX: (startX + endX) / 2,
    labelY: (startY + endY) / 2 - 6,
  }
}

function PanoramaDiagram({
  account,
  onSelectApp,
}: {
  account: CurrentAccount
  onSelectApp: (appKey: RuntimeEnabledAppKey) => void
}) {
  const [scale, setScale] = useState(1)
  const [hoveredApp, setHoveredApp] = useState<RuntimeEnabledAppKey | null>(null)

  const highlightedEdges = useMemo(() => {
    if (!hoveredApp) return null
    return new Set(
      TRADA_PANORAMA_EDGES.filter((edge) => edge.from === hoveredApp || edge.to === hoveredApp).map((edge) => edge.id),
    )
  }, [hoveredApp])

  return (
    <div className="trada-guide-panorama">
      <div className="trada-guide-canvas-toolbar">
        <div className="trada-guide-legend" aria-label="关系图图例">
          <span className="trada-guide-legend__item trada-guide-legend__item--identity">身份授权</span>
          <span className="trada-guide-legend__item trada-guide-legend__item--master">主档供给</span>
          <span className="trada-guide-legend__item trada-guide-legend__item--workflow">业务流转</span>
          <span className="trada-guide-legend__item trada-guide-legend__item--finance">财务核算</span>
        </div>
        <div className="trada-guide-zoom-controls">
          <IconButton
            icon={<Minus aria-hidden="true" size={14} />}
            label="缩小全景图"
            light
            onClick={() => setScale((value) => Math.max(0.7, Number((value - 0.1).toFixed(2))))}
          />
          <span className="trada-guide-zoom-value">{Math.round(scale * 100)}%</span>
          <IconButton
            icon={<Plus aria-hidden="true" size={14} />}
            label="放大全景图"
            light
            onClick={() => setScale((value) => Math.min(1.25, Number((value + 0.1).toFixed(2))))}
          />
          <Button
            icon={<RotateCcw aria-hidden="true" size={14} />}
            variant="secondary"
            onClick={() => setScale(1)}
          >
            重置
          </Button>
        </div>
      </div>

      {/* Desktop interactive panorama canvas */}
      <div className="trada-guide-panorama-desktop">
        <div
          className="trada-guide-panorama-stage"
          style={{
            width: `${Math.round(PANORAMA_WIDTH * scale)}px`,
            height: `${Math.round(PANORAMA_HEIGHT * scale)}px`,
          }}
        >
          <div
            className="trada-guide-panorama-world"
            style={{
              width: `${PANORAMA_WIDTH}px`,
              height: `${PANORAMA_HEIGHT}px`,
              transform: `scale(${scale})`,
            }}
          >
            {PANORAMA_COLUMNS.map((column) => (
              <div
                className="trada-guide-column-header"
                key={column.categoryKey}
                style={{ left: `${column.x}px`, width: `${NODE_WIDTH}px` }}
              >
                {column.label}
              </div>
            ))}

            <svg
              aria-hidden="true"
              className="trada-guide-edges-svg"
              height={PANORAMA_HEIGHT}
              viewBox={`0 0 ${PANORAMA_WIDTH} ${PANORAMA_HEIGHT}`}
              width={PANORAMA_WIDTH}
            >
              <defs>
                <marker id="trada-arrow-default" markerHeight="7" markerWidth="7" orient="auto" refX="6" refY="3.5">
                  <path className="trada-guide-arrow-head" d="M 0 0 L 7 3.5 L 0 7 z" />
                </marker>
                <marker id="trada-arrow-active" markerHeight="7" markerWidth="7" orient="auto" refX="6" refY="3.5">
                  <path className="trada-guide-arrow-head trada-guide-arrow-head--active" d="M 0 0 L 7 3.5 L 0 7 z" />
                </marker>
              </defs>
              {TRADA_PANORAMA_EDGES.map((edge) => {
                const fromPos = PANORAMA_POSITIONS.get(edge.from)
                const toPos = PANORAMA_POSITIONS.get(edge.to)
                if (!fromPos || !toPos) return null
                const { d, labelX, labelY } = edgePath(fromPos, toPos)
                const isActive = highlightedEdges ? highlightedEdges.has(edge.id) : false
                const isDimmed = Boolean(highlightedEdges && !isActive)
                return (
                  <g
                    className={`trada-guide-edge trada-guide-edge--${edge.kind}${isActive ? ' is-active' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                    key={edge.id}
                  >
                    <path
                      d={d}
                      fill="none"
                      markerEnd={isActive ? 'url(#trada-arrow-active)' : 'url(#trada-arrow-default)'}
                    />
                    {isActive ? (
                      <text className="trada-guide-edge-label" textAnchor="middle" x={labelX} y={labelY}>
                        {edge.label}
                      </text>
                    ) : null}
                  </g>
                )
              })}
            </svg>

            {TRADA_APP_GUIDES.map((entry) => {
              const pos = PANORAMA_POSITIONS.get(entry.key)
              if (!pos) return null
              const accessible = canAccessApp(account, entry.key)
              const isRelated =
                !hoveredApp ||
                hoveredApp === entry.key ||
                TRADA_PANORAMA_EDGES.some(
                  (edge) =>
                    (edge.from === hoveredApp && edge.to === entry.key) ||
                    (edge.to === hoveredApp && edge.from === entry.key),
                )
              return (
                <button
                  className={`trada-guide-node${hoveredApp === entry.key ? ' is-hovered' : ''}${!isRelated ? ' is-dimmed' : ''}`}
                  key={entry.key}
                  style={{ left: `${pos.x}px`, top: `${pos.y}px`, width: `${pos.width}px`, height: `${pos.height}px` }}
                  type="button"
                  onClick={() => onSelectApp(entry.key)}
                  onFocus={() => setHoveredApp(entry.key)}
                  onBlur={() => setHoveredApp(null)}
                  onMouseEnter={() => setHoveredApp(entry.key)}
                  onMouseLeave={() => setHoveredApp(null)}
                >
                  <div className="trada-guide-node__top">
                    <strong>{entry.chineseName}</strong>
                    <span className="trada-guide-node__kind">
                      {entry.diagramKind === 'flow' ? '流程图' : '树状图'}
                    </span>
                  </div>
                  <div className="trada-guide-node__sub">
                    <span>{entry.label}</span>
                    {!accessible ? <span className="trada-guide-node__locked">未开通</span> : null}
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* Mobile vertical panorama reading mode */}
      <div className="trada-guide-panorama-mobile">
        {TRADA_GUIDE_GROUPS.map((group) => (
          <section className="trada-guide-mobile-group" key={group.key}>
            <h3>{group.label}</h3>
            <div className="trada-guide-mobile-list">
              {group.apps.map((entry) => {
                const relations = getAppRelations(entry.key)
                const accessible = canAccessApp(account, entry.key)
                return (
                  <button
                    className="trada-guide-mobile-card"
                    key={entry.key}
                    type="button"
                    onClick={() => onSelectApp(entry.key)}
                  >
                    <div className="trada-guide-mobile-card__head">
                      <div>
                        <strong>{entry.chineseName}</strong>
                        <span className="trada-guide-mobile-card__en">{entry.label}</span>
                      </div>
                      <span className="trada-guide-kind-tag">
                        {entry.diagramKind === 'flow' ? '流程图' : '树状图'}
                      </span>
                    </div>
                    <p className="trada-guide-mobile-card__desc">{entry.tagline}</p>
                    <div className="trada-guide-mobile-card__meta">
                      {!accessible ? <span className="trada-guide-node__locked">未开通</span> : null}
                      {relations.downstream.slice(0, 2).map((edge) => {
                        const target = TRADA_APP_GUIDE_BY_KEY.get(edge.to)
                        return target ? (
                          <span className="trada-guide-relation-chip" key={edge.id}>
                            → {target.chineseName}
                          </span>
                        ) : null
                      })}
                      {relations.upstream.slice(0, 1).map((edge) => {
                        const source = TRADA_APP_GUIDE_BY_KEY.get(edge.from)
                        return source ? (
                          <span className="trada-guide-relation-chip" key={edge.id}>
                            ← {source.chineseName}
                          </span>
                        ) : null
                      })}
                    </div>
                  </button>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

function FlowDiagram({ entry }: { entry: TradaAppGuideEntry }) {
  const steps = entry.flowSteps ?? []
  return (
    <div className="trada-guide-flow" role="list" aria-label={`${entry.chineseName} 流程图`}>
      {steps.map((step, index) => (
        <div className="trada-guide-flow__item" key={step.id} role="listitem">
          <div className="trada-guide-flow__card">
            <div className="trada-guide-flow__step-index">0{index + 1}</div>
            <h3 className="trada-guide-flow__title">{step.title}</h3>
            <p className="trada-guide-flow__summary">{step.summary}</p>
            {step.output ? <div className="trada-guide-flow__output">产出：{step.output}</div> : null}
          </div>
          {index < steps.length - 1 ? (
            <div aria-hidden="true" className="trada-guide-flow__connector">
              <ArrowRight className="trada-guide-flow__arrow-desktop" size={18} />
              <ArrowDown className="trada-guide-flow__arrow-mobile" size={18} />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  )
}

function TreeDiagram({ entry }: { entry: TradaAppGuideEntry }) {
  const root = entry.treeRoot
  const [expanded, setExpanded] = useState(true)
  if (!root) return null
  const branches = root.children ?? []

  return (
    <div className="trada-guide-tree" aria-label={`${entry.chineseName} 树状图`}>
      <div className="trada-guide-tree__root-row">
        <button
          aria-expanded={expanded}
          className="trada-guide-tree__root-node"
          type="button"
          onClick={() => setExpanded((value) => !value)}
        >
          <span aria-hidden="true" className="trada-guide-tree__toggle-icon">
            {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </span>
          <div className="trada-guide-tree__root-copy">
            <strong>{root.title}</strong>
            <span>{root.summary}</span>
          </div>
        </button>
      </div>
      {expanded ? (
        <div className="trada-guide-tree__branches" role="list">
          {branches.map((branch) => (
            <div className="trada-guide-tree__branch" key={branch.id} role="listitem">
              <h3 className="trada-guide-tree__branch-title">{branch.title}</h3>
              <p className="trada-guide-tree__branch-summary">{branch.summary}</p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function TradaOverviewPage({
  account,
  selectedApp,
  loggingOut,
  onSelectApp,
  onOpenAccountCenter,
  onLogout,
}: TradaOverviewPageProps) {
  const activeEntry = selectedApp ? TRADA_APP_GUIDE_BY_KEY.get(selectedApp) ?? null : null
  const activeRelations = activeEntry ? getAppRelations(activeEntry.key) : null

  return (
    <div className="trada-overview-shell">
      <header className="trada-overview-header">
        <div className="trada-overview-header__inner">
          <div className="trada-overview-brand">
            <span aria-hidden="true" className="trada-overview-brand__mark">
              <LayoutGrid size={16} />
            </span>
            <div className="trada-overview-brand__text">
              <strong>Trada</strong>
              <span>应用总览</span>
            </div>
          </div>
          <div className="trada-overview-header__actions">
            <span className="trada-overview-user">{accountDisplayName(account)}</span>
            <Button
              icon={<UserCircle2 aria-hidden="true" size={15} />}
              variant="secondary"
              onClick={onOpenAccountCenter}
            >
              账号中心
            </Button>
            <Button
              disabled={loggingOut}
              icon={<LogOut aria-hidden="true" size={15} />}
              variant="secondary"
              onClick={onLogout}
            >
              退出登录
            </Button>
          </div>
        </div>
      </header>

      <main className="trada-overview-main">
        <section aria-label="快捷进入应用" className="trada-overview-section">
          <div className="trada-overview-section__head">
            <h1>应用入口</h1>
          </div>
          <div className="trada-overview-groups">
            {TRADA_GUIDE_GROUPS.map((group) => (
              <section aria-label={group.label} className="trada-overview-group" key={group.key}>
                <h2>{group.label}</h2>
                <div className="trada-overview-grid">
                  {group.apps.map((entry) => {
                    const accessible = canAccessApp(account, entry.key)
                    const isSelected = selectedApp === entry.key
                    return (
                      <div
                        className={`trada-overview-card${isSelected ? ' is-selected' : ''}${!accessible ? ' is-locked' : ''}`}
                        key={entry.key}
                      >
                        {accessible ? (
                          <a className="trada-overview-card__launch" href={entry.href}>
                            <strong>{entry.chineseName}</strong>
                            <span>{entry.label}</span>
                          </a>
                        ) : (
                          <div className="trada-overview-card__launch trada-overview-card__launch--disabled">
                            <strong>{entry.chineseName}</strong>
                            <span>{entry.label} · 未开通</span>
                          </div>
                        )}
                        <button
                          aria-label={`查看 ${entry.chineseName} 图解`}
                          aria-pressed={isSelected}
                          className="trada-overview-card__guide-btn"
                          title={entry.diagramKind === 'flow' ? '查看流程图' : '查看树状图'}
                          type="button"
                          onClick={() => onSelectApp(entry.key)}
                        >
                          {entry.diagramKind === 'flow' ? (
                            <Workflow aria-hidden="true" size={14} />
                          ) : (
                            <GitBranch aria-hidden="true" size={14} />
                          )}
                          <span>{entry.diagramKind === 'flow' ? '流程图' : '树状图'}</span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        </section>

        <section aria-label="全景导览" className="trada-overview-section trada-overview-guide-section">
          <div className="trada-overview-section__head trada-overview-guide-head">
            <h2>全景导览</h2>
            <div className="trada-overview-scope-bar" role="tablist" aria-label="切换导览视图">
              <button
                aria-selected={selectedApp === null}
                className={`trada-overview-scope-tab${selectedApp === null ? ' is-active' : ''}`}
                role="tab"
                type="button"
                onClick={() => onSelectApp(null)}
              >
                全景关系图
              </button>
              {TRADA_APP_GUIDES.map((entry) => (
                <button
                  aria-selected={selectedApp === entry.key}
                  className={`trada-overview-scope-tab${selectedApp === entry.key ? ' is-active' : ''}`}
                  key={entry.key}
                  role="tab"
                  type="button"
                  onClick={() => onSelectApp(entry.key)}
                >
                  {entry.chineseName}
                </button>
              ))}
            </div>
          </div>

          {activeEntry ? (
            <div className="trada-guide-detail">
              <div className="trada-guide-detail__head">
                <div className="trada-guide-detail__identity">
                  <div className="trada-guide-detail__title-row">
                    <h3>{activeEntry.chineseName}</h3>
                    <span className="trada-guide-detail__en">{activeEntry.label}</span>
                    <StatusBadge tone="info">
                      {activeEntry.diagramKind === 'flow' ? '流程图' : '树状图'}
                    </StatusBadge>
                    <span className="trada-guide-detail__category">{activeEntry.categoryLabel}</span>
                  </div>
                  <p className="trada-guide-detail__tagline">{activeEntry.tagline}</p>
                  <p className="trada-guide-detail__boundary">数据边界：{activeEntry.dataBoundary}</p>
                </div>
                <div className="trada-guide-detail__actions">
                  <Button variant="secondary" onClick={() => onSelectApp(null)}>
                    返回全景
                  </Button>
                  {canAccessApp(account, activeEntry.key) ? (
                    <a className="trada-guide-open-link" href={activeEntry.href}>
                      <span>打开应用</span>
                      <ExternalLink aria-hidden="true" size={14} />
                    </a>
                  ) : (
                    <StatusBadge tone="neutral">未开通权限</StatusBadge>
                  )}
                </div>
              </div>

              {activeEntry.diagramKind === 'flow' ? (
                <FlowDiagram entry={activeEntry} />
              ) : (
                <TreeDiagram entry={activeEntry} />
              )}

              {activeRelations && (activeRelations.upstream.length > 0 || activeRelations.downstream.length > 0) ? (
                <div className="trada-guide-relations">
                  {activeRelations.upstream.length > 0 ? (
                    <div className="trada-guide-relations__group">
                      <span className="trada-guide-relations__label">上游依赖</span>
                      <div className="trada-guide-relations__chips">
                        {activeRelations.upstream.map((edge) => {
                          const source = TRADA_APP_GUIDE_BY_KEY.get(edge.from)
                          if (!source) return null
                          return (
                            <button
                              className="trada-guide-relation-btn"
                              key={edge.id}
                              type="button"
                              onClick={() => onSelectApp(source.key)}
                            >
                              <strong>{source.chineseName}</strong>
                              <span>{edge.label}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}
                  {activeRelations.downstream.length > 0 ? (
                    <div className="trada-guide-relations__group">
                      <span className="trada-guide-relations__label">下游协作</span>
                      <div className="trada-guide-relations__chips">
                        {activeRelations.downstream.map((edge) => {
                          const target = TRADA_APP_GUIDE_BY_KEY.get(edge.to)
                          if (!target) return null
                          return (
                            <button
                              className="trada-guide-relation-btn"
                              key={edge.id}
                              type="button"
                              onClick={() => onSelectApp(target.key)}
                            >
                              <strong>{target.chineseName}</strong>
                              <span>{edge.label}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <PanoramaDiagram account={account} onSelectApp={(appKey) => onSelectApp(appKey)} />
          )}
        </section>
      </main>
    </div>
  )
}
