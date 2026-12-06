import { useEffect, useMemo, useRef, type ComponentType } from 'react'
import {
  ArrowDown,
  Calculator,
  FileSignature,
  FileText,
  FolderOpen,
  LayoutGrid,
  LogOut,
  ReceiptText,
  ShieldCheck,
  Stamp,
  Tag,
  TrendingUp,
  UserCircle2,
} from 'lucide-react'
import type { RuntimeEnabledAppKey } from '@trada/shared/appManifest'
import { Button } from '@trada/ui/controls'
import { CharWaveCanvas, useRimTrace } from '@trada/ui/motion'
import { ScrollArea } from '@trada/ui/scrollArea'
import {
  extractAppEntryAssetHints,
  prefetchTradaAppAssets,
  resetTradaAppAssetPrefetchForTest,
  shouldSkipAppAssetPrefetch,
} from '@trada/shared/appPrefetch'
import { TradeLineageSandbox, type SandboxTopicId } from '../../../../integrations/tradeLineage'
import type { CurrentAccount } from '../api'
import { useDocumentThemeScheme } from '../components/useDocumentThemeScheme'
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
  selectedFlow: WorkflowChainId | null
  sandboxTopic?: SandboxTopicId
  loggingOut: boolean
  onSelectFlow: (flowId: WorkflowChainId | null) => void
  onSelectSandboxTopic?: (topic: SandboxTopicId) => void
  onOpenSandboxFullscreen?: (topic: SandboxTopicId) => void
  onOpenAccountCenter: () => void
  onLogout: () => void
}

const OVERVIEW_HOVER_PREFETCH_DELAY_MS = 60
const OVERVIEW_IDLE_PREFETCH_FALLBACK_MS = 600

export {
  extractAppEntryAssetHints,
  prefetchTradaAppAssets,
  resetTradaAppAssetPrefetchForTest,
}

function accountDisplayName(account: CurrentAccount) {
  return account.displayName?.trim() || account.username
}

const APP_ICON_BY_KEY: Record<RuntimeEnabledAppKey, ComponentType<{ size?: number; strokeWidth?: number }>> = {
  formdesk: FileText,
  calculator: Calculator,
  label: Tag,
  expenses: ReceiptText,
  seal: Stamp,
  stoka: LayoutGrid,
  pacta: FileSignature,
  richer: TrendingUp,
  folio: FolderOpen,
  passauth: ShieldCheck,
}

function AppGlyph({ appKey, size = 16 }: { appKey: RuntimeEnabledAppKey; size?: number }) {
  const Icon = APP_ICON_BY_KEY[appKey] ?? FileText
  return <Icon size={size} strokeWidth={1.6} />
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

function WorkflowCanvas({
  chain,
  account,
  onHoverPrefetch,
  onCancelHoverPrefetch,
  onImmediatePrefetch,
}: {
  chain: WorkflowChain
  account: CurrentAccount
  onHoverPrefetch: (href: string) => void
  onCancelHoverPrefetch: () => void
  onImmediatePrefetch: (href: string) => void
}) {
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
      <ScrollArea
        className="trada-flow-desktop-scroll"
        viewportClassName="trada-flow-desktop"
        viewportProps={{ role: 'region', 'aria-label': `${chain.title} 跨软件流程` }}
      >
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
            const canPrefetch = canAccessApp(account, node.appKey)
            return (
              <div
                className={`trada-flow-node trada-specular-card trada-flow-node--${app.category}`}
                data-bg-shield="true"
                key={node.id}
                style={{
                  left: `${rect.x}px`,
                  top: `${rect.y}px`,
                  width: `${rect.width}px`,
                  height: `${rect.height}px`,
                }}
                onMouseEnter={canPrefetch ? () => onHoverPrefetch(app.href) : undefined}
                onMouseLeave={canPrefetch ? onCancelHoverPrefetch : undefined}
                onPointerDown={canPrefetch ? () => onImmediatePrefetch(app.href) : undefined}
              >
                <div className="trada-flow-node__app">
                  <span aria-hidden="true" className="trada-flow-node__icon">
                    <AppGlyph appKey={node.appKey} size={13} />
                  </span>
                  <span className="trada-flow-node__app-en">{app.label}</span>
                  <span className="trada-flow-node__app-cn">{app.chineseName}</span>
                </div>
                <strong className="trada-flow-node__module">{node.module}</strong>
                <span className="trada-flow-node__action">{node.action}</span>
              </div>
            )
          })}
        </div>
      </ScrollArea>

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
                    <div
                      className={`trada-flow-node trada-flow-node--mobile trada-flow-node--${app.category}`}
                      onPointerDown={canAccessApp(account, node.appKey) ? () => onImmediatePrefetch(app.href) : undefined}
                    >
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
  sandboxTopic = 'overview',
  loggingOut,
  onSelectFlow,
  onSelectSandboxTopic,
  onOpenSandboxFullscreen,
  onOpenAccountCenter,
  onLogout,
}: TradaOverviewPageProps) {
  const scheme = useDocumentThemeScheme()
  const overviewRef = useRef<HTMLDivElement | null>(null)
  useRimTrace(overviewRef)

  const showingSandbox = selectedFlow === null
  const activeChain = TRADA_WORKFLOW_CHAIN_BY_ID.get(selectedFlow ?? DEFAULT_WORKFLOW_CHAIN_ID)
    ?? TRADA_WORKFLOW_CHAIN_BY_ID.get(DEFAULT_WORKFLOW_CHAIN_ID)!
  const hoverPrefetchTimerRef = useRef<number | null>(null)

  const cancelHoverPrefetch = () => {
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current)
      hoverPrefetchTimerRef.current = null
    }
  }

  const scheduleHoverPrefetch = (href: string) => {
    cancelHoverPrefetch()
    hoverPrefetchTimerRef.current = window.setTimeout(() => {
      hoverPrefetchTimerRef.current = null
      prefetchTradaAppAssets(href)
    }, OVERVIEW_HOVER_PREFETCH_DELAY_MS)
  }

  const idlePrefetchHrefs = useMemo(() => {
    const ordered: string[] = []
    const seen = new Set<string>()
    const addKey = (appKey: RuntimeEnabledAppKey) => {
      if (appKey === 'passauth' || !canAccessApp(account, appKey)) return
      const entry = TRADA_APP_ENTRY_BY_KEY.get(appKey)
      if (!entry || seen.has(entry.href)) return
      seen.add(entry.href)
      ordered.push(entry.href)
    }
    for (const node of activeChain.nodes) {
      addKey(node.appKey)
    }
    for (const group of TRADA_APP_GROUPS) {
      for (const entry of group.apps) {
        addKey(entry.key)
      }
    }
    return ordered
  }, [account, activeChain])

  useEffect(() => {
    return () => cancelHoverPrefetch()
  }, [])

  useEffect(() => {
    if (idlePrefetchHrefs.length === 0 || shouldSkipAppAssetPrefetch()) return undefined
    let cancelled = false
    const startWarmup = () => {
      if (cancelled || shouldSkipAppAssetPrefetch()) return
      for (const href of idlePrefetchHrefs) {
        prefetchTradaAppAssets(href)
      }
    }
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(startWarmup, { timeout: 2000 })
      return () => {
        cancelled = true
        win.cancelIdleCallback?.(idleId)
      }
    }
    const timer = window.setTimeout(startWarmup, OVERVIEW_IDLE_PREFETCH_FALLBACK_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [idlePrefetchHrefs])

  const totalAppsCount = useMemo(
    () => TRADA_APP_GROUPS.reduce((sum, group) => sum + group.apps.length, 0),
    [],
  )
  const accessibleAppsCount = useMemo(
    () =>
      TRADA_APP_GROUPS.reduce(
        (sum, group) => sum + group.apps.filter((entry) => canAccessApp(account, entry.key)).length,
        0,
      ),
    [account],
  )

  return (
    <div className="trada-overview-shell" ref={overviewRef}>
      <CharWaveCanvas className="trada-overview-shell__wave" mode="flow" scheme={scheme} />
      <header className="trada-overview-header" data-bg-shield="true">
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
              账号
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
            <span className="trada-overview-section__meta">
              {accessibleAppsCount} / {totalAppsCount} 已授权
            </span>
          </div>
          <div className="trada-overview-groups">
            {TRADA_APP_GROUPS.map((group) => (
              <section aria-label={group.label} className="trada-overview-group" key={group.key}>
                <h2>{group.label}</h2>
                <div className="trada-overview-grid">
                  {group.apps.map((entry) => {
                    const accessible = canAccessApp(account, entry.key)
                    return accessible ? (
                      <a
                        className="trada-overview-card trada-specular-card"
                        data-bg-shield="true"
                        href={entry.href}
                        key={entry.key}
                        onMouseEnter={() => scheduleHoverPrefetch(entry.href)}
                        onMouseLeave={cancelHoverPrefetch}
                        onFocus={() => prefetchTradaAppAssets(entry.href)}
                        onPointerDown={() => prefetchTradaAppAssets(entry.href)}
                      >
                        <span aria-hidden="true" className="trada-overview-card__icon">
                          <AppGlyph appKey={entry.key} />
                        </span>
                        <span className="trada-overview-card__copy">
                          <strong className="trada-overview-card__en">{entry.label}</strong>
                          <span className="trada-overview-card__cn">{entry.chineseName}</span>
                        </span>
                      </a>
                    ) : (
                      <div className="trada-overview-card trada-specular-card is-locked" data-bg-shield="true" key={entry.key}>
                        <span aria-hidden="true" className="trada-overview-card__icon">
                          <AppGlyph appKey={entry.key} />
                        </span>
                        <span className="trada-overview-card__copy">
                          <strong className="trada-overview-card__en">{entry.label}</strong>
                          <span className="trada-overview-card__cn">{entry.chineseName} · 未开通</span>
                        </span>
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
            <h2>业财流程与扣减沙盘</h2>
            <ScrollArea
              className="trada-overview-scope-scroll"
              viewportClassName="trada-overview-scope-bar"
              viewportProps={{ role: 'tablist', 'aria-label': '切换业务链路' }}
            >
              <button
                aria-selected={showingSandbox}
                className={`trada-overview-scope-tab${showingSandbox ? ' is-active' : ''}`}
                role="tab"
                type="button"
                onClick={() => onSelectFlow(null)}
              >
                业财扣减沙盘
              </button>
              {TRADA_WORKFLOW_CHAINS.map((chain) => {
                const isActive = !showingSandbox && chain.id === activeChain.id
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
            </ScrollArea>
          </div>

          {showingSandbox ? (
            <TradeLineageSandbox
              mode="embedded"
              topic={sandboxTopic}
              onTopicChange={(nextTopic) => onSelectSandboxTopic?.(nextTopic)}
              onExpandFullscreen={(nextTopic) => onOpenSandboxFullscreen?.(nextTopic)}
            />
          ) : (
            <WorkflowCanvas
              account={account}
              chain={activeChain}
              onCancelHoverPrefetch={cancelHoverPrefetch}
              onHoverPrefetch={scheduleHoverPrefetch}
              onImmediatePrefetch={prefetchTradaAppAssets}
            />
          )}
        </section>
      </main>
    </div>
  )
}
