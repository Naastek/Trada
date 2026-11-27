import { useMemo } from 'react'
import { ArrowDown, LayoutGrid, LogOut, UserCircle2 } from 'lucide-react'
import type { RuntimeEnabledAppKey } from '@trada/shared/appManifest'
import { Button } from '@trada/ui/controls'
import type { CurrentAccount } from '../api'
import {
  DEFAULT_WORKFLOW_CHAIN_ID,
  TRADA_APP_ENTRY_BY_KEY,
  TRADA_APP_GROUPS,
  TRADA_WORKFLOW_CHAINS,
  TRADA_WORKFLOW_CHAIN_BY_ID,
  type WorkflowChain,
  type WorkflowChainId,
  type WorkflowFlowEdge,
  type WorkflowFlowNode,
} from './tradaGuideCatalog'

interface TradaOverviewPageProps {
  account: CurrentAccount
  selectedFlow: WorkflowChainId
  loggingOut: boolean
  onSelectFlow: (flowId: WorkflowChainId) => void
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

interface NodeRect {
  x: number
  y: number
  width: number
  height: number
}

const NODE_HEIGHT = 92
const COL_GAP = 64
const ROW_GAP = 64
const STAGE_PAD_X = 20
const STAGE_PAD_Y = 20

function nodeWidthForCols(cols: number): number {
  return cols >= 4 ? 228 : 264
}

function buildNodeLayout(chain: WorkflowChain): {
  width: number
  height: number
  rects: Map<string, NodeRect>
} {
  const nodeWidth = nodeWidthForCols(chain.cols)
  const rects = new Map<string, NodeRect>()
  for (const node of chain.nodes) {
    rects.set(node.id, {
      x: STAGE_PAD_X + node.col * (nodeWidth + COL_GAP),
      y: STAGE_PAD_Y + node.row * (NODE_HEIGHT + ROW_GAP),
      width: nodeWidth,
      height: NODE_HEIGHT,
    })
  }
  const width = STAGE_PAD_X * 2 + chain.cols * nodeWidth + Math.max(0, chain.cols - 1) * COL_GAP
  const height = STAGE_PAD_Y * 2 + chain.rows * NODE_HEIGHT + Math.max(0, chain.rows - 1) * ROW_GAP
  return { width, height, rects }
}

function computeEdgeGeometry(from: NodeRect, to: NodeRect): { d: string; labelX: number; labelY: number } {
  const sameRow = Math.abs(from.y - to.y) < 10
  if (sameRow) {
    const goingRight = from.x < to.x
    const startX = goingRight ? from.x + from.width : from.x
    const endX = goingRight ? to.x : to.x + to.width
    const y = from.y + from.height / 2
    return {
      d: `M ${startX} ${y} L ${endX} ${y}`,
      labelX: (startX + endX) / 2,
      labelY: y - 9,
    }
  }

  const sameCol = Math.abs(from.x - to.x) < 10
  if (sameCol) {
    const x = from.x + from.width / 2
    const startY = from.y < to.y ? from.y + from.height : from.y
    const endY = from.y < to.y ? to.y : to.y + to.height
    return {
      d: `M ${x} ${startY} L ${x} ${endY}`,
      labelX: x + 30,
      labelY: (startY + endY) / 2 + 4,
    }
  }

  // Diagonal step down to another column: smooth cubic curve from bottom edge to top edge.
  const startX = from.x + from.width * 0.42
  const startY = from.y + from.height
  const endX = to.x + to.width * 0.58
  const endY = to.y
  const midY = (startY + endY) / 2
  return {
    d: `M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${endY}`,
    labelX: (startX + endX) / 2,
    labelY: midY - 6,
  }
}

function WorkflowCanvas({ chain }: { chain: WorkflowChain }) {
  const layout = useMemo(() => buildNodeLayout(chain), [chain])
  const edgeByFrom = useMemo(() => {
    const map = new Map<string, WorkflowFlowEdge[]>()
    for (const edge of chain.edges) {
      const list = map.get(edge.from) ?? []
      list.push(edge)
      map.set(edge.from, list)
    }
    return map
  }, [chain.edges])

  const laneGroups = useMemo(() => {
    return chain.lanes.map((lane) => ({
      ...lane,
      nodes: chain.nodes
        .filter((node) => node.lane === lane.index)
        .sort((a, b) => (a.row !== b.row ? a.row - b.row : a.col - b.col)),
    }))
  }, [chain])

  return (
    <div className="trada-flow-view">
      {/* Desktop arrow flowchart canvas */}
      <div className="trada-flow-desktop" role="region" aria-label={`${chain.title} 跨软件流程`}>
        <div
          className="trada-flow-stage"
          style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
        >
          <svg
            aria-hidden="true"
            className="trada-flow-edges-svg"
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width={layout.width}
          >
            <defs>
              <marker
                id={`trada-flow-arrow-${chain.id}`}
                markerHeight="7"
                markerWidth="7"
                orient="auto"
                refX="6"
                refY="3.5"
              >
                <path className="trada-flow-arrow-head" d="M 0 0 L 7 3.5 L 0 7 z" />
              </marker>
            </defs>
            {chain.edges.map((edge) => {
              const fromRect = layout.rects.get(edge.from)
              const toRect = layout.rects.get(edge.to)
              if (!fromRect || !toRect) return null
              const { d, labelX, labelY } = computeEdgeGeometry(fromRect, toRect)
              return (
                <g className="trada-flow-edge" key={edge.id}>
                  <path
                    d={d}
                    fill="none"
                    markerEnd={`url(#trada-flow-arrow-${chain.id})`}
                  />
                  {edge.label ? (
                    <text className="trada-flow-edge-label" textAnchor="middle" x={labelX} y={labelY}>
                      {edge.label}
                    </text>
                  ) : null}
                </g>
              )
            })}
          </svg>

          {chain.nodes.map((node: WorkflowFlowNode) => {
            const rect = layout.rects.get(node.id)
            const app = TRADA_APP_ENTRY_BY_KEY.get(node.appKey)
            if (!rect || !app) return null
            return (
              <div
                className={`trada-flow-node trada-flow-node--${app.category}`}
                key={node.id}
                style={{
                  left: `${rect.x}px`,
                  top: `${rect.y}px`,
                  width: `${rect.width}px`,
                  height: `${rect.height}px`,
                }}
              >
                <div className="trada-flow-node__app">
                  <span className="trada-flow-node__app-cn">{app.chineseName}</span>
                  <span className="trada-flow-node__app-en">{app.label}</span>
                </div>
                <strong className="trada-flow-node__module">{node.module}</strong>
                <span className="trada-flow-node__action">{node.action}</span>
              </div>
            )
          })}
        </div>
      </div>

      {/* Mobile vertical arrow flow */}
      <div className="trada-flow-mobile" role="region" aria-label={`${chain.title} 移动端步骤流`}>
        {laneGroups.map((lane) => (
          <div className="trada-flow-mobile-lane" key={lane.index}>
            {lane.title ? <h3 className="trada-flow-mobile-lane__title">{lane.title}</h3> : null}
            <ol className="trada-flow-mobile-steps">
              {lane.nodes.map((node, index) => {
                const app = TRADA_APP_ENTRY_BY_KEY.get(node.appKey)
                if (!app) return null
                const nextNode = lane.nodes[index + 1]
                const edgeLabel = nextNode
                  ? edgeByFrom.get(node.id)?.find((edge) => edge.to === nextNode.id)?.label
                  : undefined
                return (
                  <li className="trada-flow-mobile-step" key={node.id}>
                    <div className={`trada-flow-node trada-flow-node--mobile trada-flow-node--${app.category}`}>
                      <div className="trada-flow-node__app">
                        <span className="trada-flow-node__app-cn">{app.chineseName}</span>
                        <span className="trada-flow-node__app-en">{app.label}</span>
                      </div>
                      <strong className="trada-flow-node__module">{node.module}</strong>
                      <span className="trada-flow-node__action">{node.action}</span>
                    </div>
                    {nextNode ? (
                      <div aria-hidden="true" className="trada-flow-mobile-connector">
                        <ArrowDown size={16} />
                        {edgeLabel ? <span>{edgeLabel}</span> : null}
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ol>
          </div>
        ))}
      </div>
    </div>
  )
}

export function TradaOverviewPage({
  account,
  selectedFlow,
  loggingOut,
  onSelectFlow,
  onOpenAccountCenter,
  onLogout,
}: TradaOverviewPageProps) {
  const activeChain = TRADA_WORKFLOW_CHAIN_BY_ID.get(selectedFlow)
    ?? TRADA_WORKFLOW_CHAIN_BY_ID.get(DEFAULT_WORKFLOW_CHAIN_ID)!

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
              <span>所有应用</span>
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
        <section aria-label="所有应用入口" className="trada-overview-section">
          <div className="trada-overview-section__head">
            <h1>所有应用</h1>
          </div>
          <div className="trada-overview-groups">
            {TRADA_APP_GROUPS.map((group) => (
              <section aria-label={group.label} className="trada-overview-group" key={group.key}>
                <h2>{group.label}</h2>
                <div className="trada-overview-grid">
                  {group.apps.map((entry) => {
                    const accessible = canAccessApp(account, entry.key)
                    return accessible ? (
                      <a className="trada-overview-card" href={entry.href} key={entry.key}>
                        <strong>{entry.chineseName}</strong>
                        <span>{entry.label}</span>
                      </a>
                    ) : (
                      <div className="trada-overview-card is-locked" key={entry.key}>
                        <strong>{entry.chineseName}</strong>
                        <span>{entry.label} · 未开通</span>
                      </div>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        </section>

        <section aria-label="跨软件业务流程" className="trada-overview-section trada-overview-guide-section">
          <div className="trada-overview-section__head trada-overview-guide-head">
            <h2>业务流程</h2>
            <div className="trada-overview-scope-bar" role="tablist" aria-label="切换业务链路">
              {TRADA_WORKFLOW_CHAINS.map((chain) => {
                const isActive = chain.id === activeChain.id
                return (
                  <button
                    aria-selected={isActive}
                    className={`trada-overview-scope-tab${isActive ? ' is-active' : ''}`}
                    key={chain.id}
                    role="tab"
                    type="button"
                    onClick={() => onSelectFlow(chain.id)}
                  >
                    {chain.title}
                  </button>
                )
              })}
            </div>
          </div>

          <WorkflowCanvas chain={activeChain} />
        </section>
      </main>
    </div>
  )
}
