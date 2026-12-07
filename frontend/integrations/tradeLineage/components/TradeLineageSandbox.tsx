import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Compass,
  Info,
  Lock,
  Maximize2,
  RotateCcw,
} from 'lucide-react'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { formatMoney, formatQuantity } from '@trada/ui/format'
import { StatusBadge } from '@trada/ui/states'
import type { LineageNodeRect } from '../edgeGeometry'
import {
  OVERVIEW_EDGES,
  buildOverviewNodes,
  computeSandboxChain,
  createDefaultSandboxState,
  type SandboxChainResult,
} from '../sandboxEngine'
import {
  SANDBOX_DISPLAY_NAME,
  SANDBOX_TOPIC_META,
  resolveSandboxReturnTarget,
} from '../sandboxLinks'
import type {
  LineageNodeData,
  SandboxModuleKey,
  SandboxQuestionPreset,
  SandboxRoleFilter,
  SandboxSourceApp,
  SandboxState,
  SandboxTopicId,
} from '../types'
import { LineageEdgeLayer } from './LineageEdgeLayer'
import { LineageNodeCard } from './LineageNodeCard'
import { WorkspaceActionList } from './SandboxPrimitives'
import { Topic1ContractsView, Topic2FulfillmentView, Topic3CostsView } from './TopicViewsCore'
import { Topic4InvoiceDualView, Topic5SettlementDualView, Topic6MarginView } from './TopicViewsFinance'
import '../styles.css'

export interface TradeLineageSandboxProps {
  mode: 'fullscreen' | 'drawer'
  topic: SandboxTopicId
  onTopicChange: (topic: SandboxTopicId) => void
  fromSource?: SandboxSourceApp | null
  currentApp?: SandboxSourceApp | null
  authorizedApps?: ReadonlySet<SandboxModuleKey> | null
  onReturn?: () => void
  onOpenFullscreen?: (topic: SandboxTopicId) => void
  onRequestClose?: () => void
}

const ROLE_OPTIONS: ReadonlyArray<{ value: SandboxRoleFilter; label: string }> = [
  { value: 'all', label: '全部岗位' },
  { value: 'sales', label: '业务员' },
  { value: 'assistant', label: '业务助理' },
  { value: 'supply_chain', label: '供应链' },
  { value: 'finance', label: '财务' },
]

export function TradeLineageSandbox({
  mode,
  topic,
  onTopicChange,
  fromSource = null,
  currentApp = null,
  authorizedApps = null,
  onReturn,
  onOpenFullscreen,
  onRequestClose,
}: TradeLineageSandboxProps) {
  const [roleFilter, setRoleFilter] = useState<SandboxRoleFilter>('all')
  const [sandboxState, setSandboxState] = useState<SandboxState>(createDefaultSandboxState)
  const [previousChain, setPreviousChain] = useState<SandboxChainResult | null>(null)
  const [changeTick, setChangeTick] = useState(0)
  const [activePresetByTopic, setActivePresetByTopic] = useState<Partial<Record<SandboxTopicId, string>>>({})
  const [selectedNodeByTopic, setSelectedNodeByTopic] = useState<Partial<Record<SandboxTopicId, LineageNodeData>>>({})
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)

  // Overview SVG edge measurement
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 })
  const [nodeRects, setNodeRects] = useState<Map<string, LineageNodeRect>>(() => new Map())

  const chain = useMemo(() => computeSandboxChain(sandboxState), [sandboxState])
  const overviewNodes = useMemo(() => buildOverviewNodes(sandboxState, chain), [sandboxState, chain])

  const defaultNodeForTopic = useMemo(() => {
    if (topic === 'overview') return overviewNodes[3] ?? overviewNodes[0]!
    return overviewNodes.find((n) => n.topicId === topic) ?? overviewNodes[0]!
  }, [overviewNodes, topic])

  const activeSelectedNode = useMemo(() => {
    const picked = selectedNodeByTopic[topic]
    if (!picked) return defaultNodeForTopic
    if (topic === 'overview') {
      return overviewNodes.find((n) => n.id === picked.id) ?? defaultNodeForTopic
    }
    return picked
  }, [defaultNodeForTopic, overviewNodes, selectedNodeByTopic, topic])

  const setSelectedNode = useCallback(
    (node: LineageNodeData) => {
      setSelectedNodeByTopic((prev) => ({ ...prev, [topic]: node }))
    },
    [topic],
  )

  const commitStateUpdate = useCallback(
    (updater: (prev: SandboxState) => SandboxState, presetId?: string | null) => {
      setSandboxState((prev) => {
        const next = updater(prev)
        setPreviousChain(computeSandboxChain(prev))
        setChangeTick((tick) => tick + 1)
        return next
      })
      if (presetId !== undefined) {
        setActivePresetByTopic((prev) => ({
          ...prev,
          [topic]: presetId ?? undefined,
        }))
      }
    },
    [topic],
  )

  const handleApplyPreset = useCallback(
    (preset: SandboxQuestionPreset) => {
      commitStateUpdate((prev) => preset.apply(prev), preset.id)
    },
    [commitStateUpdate],
  )

  const handleReset = useCallback(() => {
    commitStateUpdate(() => createDefaultSandboxState(), null)
    setRoleFilter('all')
    setActivePresetByTopic({})
    setSelectedNodeByTopic({})
  }, [commitStateUpdate])

  const measureOverviewCanvas = useCallback(() => {
    const container = canvasRef.current
    if (!container) return
    const containerRect = container.getBoundingClientRect()
    const nextRects = new Map<string, LineageNodeRect>()
    const cards = container.querySelectorAll<HTMLElement>('[data-node-id]')
    cards.forEach((el) => {
      const id = el.dataset.nodeId
      if (!id) return
      const rect = el.getBoundingClientRect()
      nextRects.set(id, {
        x: rect.left - containerRect.left,
        y: rect.top - containerRect.top,
        width: rect.width,
        height: rect.height,
      })
    })
    setCanvasSize({
      width: Math.round(containerRect.width),
      height: Math.round(containerRect.height),
    })
    setNodeRects(nextRects)
  }, [])

  useLayoutEffect(() => {
    if (topic !== 'overview') return undefined
    measureOverviewCanvas()
    const container = canvasRef.current
    if (!container) return undefined

    let rafId = 0
    const scheduleMeasure = () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      rafId = window.requestAnimationFrame(measureOverviewCanvas)
    }

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleMeasure) : null
    observer?.observe(container)
    window.addEventListener('resize', scheduleMeasure)
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      observer?.disconnect()
      window.removeEventListener('resize', scheduleMeasure)
    }
  }, [topic, roleFilter, measureOverviewCanvas, chain])

  const activeTopicMeta = SANDBOX_TOPIC_META.find((item) => item.id === topic) ?? SANDBOX_TOPIC_META[0]!
  const returnTarget = resolveSandboxReturnTarget(fromSource)

  const folioNodes = overviewNodes.filter((n) => n.app === 'folio')
  const pactaNodes = overviewNodes.filter((n) => n.app === 'pacta')
  const richerNodes = overviewNodes.filter((n) => n.app === 'richer')

  const focusNodeId = hoveredNodeId ?? (topic === 'overview' ? activeSelectedNode.id : null)
  const relatedNodeIds = useMemo(() => {
    const related = new Set<string>()
    if (!focusNodeId) return related
    for (const edge of OVERVIEW_EDGES) {
      if (edge.from === focusNodeId) related.add(edge.to)
      if (edge.to === focusNodeId) related.add(edge.from)
    }
    return related
  }, [focusNodeId])

  const upstreamAndDownstream = useMemo(() => {
    if (topic !== 'overview') return { upstream: [] as LineageNodeData[], downstream: [] as LineageNodeData[] }
    const byId = new Map(overviewNodes.map((n) => [n.id, n]))
    const upstream: LineageNodeData[] = []
    const downstream: LineageNodeData[] = []
    for (const edge of OVERVIEW_EDGES) {
      if (edge.to === activeSelectedNode.id) {
        const node = byId.get(edge.from)
        if (node) upstream.push(node)
      }
      if (edge.from === activeSelectedNode.id) {
        const node = byId.get(edge.to)
        if (node) downstream.push(node)
      }
    }
    return { upstream, downstream }
  }, [activeSelectedNode.id, overviewNodes, topic])

  const isNodeDimmed = (node: LineageNodeData): boolean => {
    if (roleFilter === 'all') return false
    return !node.roles?.includes(roleFilter)
  }

  const overviewDisplayMode = roleFilter === 'sales' || roleFilter === 'assistant' ? 'zero-amount' : 'full'
  const effectiveCurrentApp = currentApp ?? (fromSource && fromSource !== 'overview' ? fromSource : null)

  return (
    <div
      className={`tl-sandbox-root tl-sandbox-root--${mode}`}
      data-testid="trade-lineage-sandbox"
    >
      {mode === 'fullscreen' ? (
        <header className="tl-sandbox-topbar">
          <div className="tl-sandbox-topbar__inner">
            <div className="tl-sandbox-brand">
              <span aria-hidden="true" className="tl-sandbox-brand__mark">
                <Compass size={16} />
              </span>
              <div className="tl-sandbox-brand__copy">
                <strong>Trada · {SANDBOX_DISPLAY_NAME}</strong>
                <span className="tl-demo-banner" data-testid="sandbox-demo-banner">
                  <Info size={12} aria-hidden="true" />
                  <span>虚构教学演示数据 · 仅用于理解规则，非公司真实账目</span>
                </span>
              </div>
            </div>
            <div className="tl-sandbox-topbar__actions">
              <Button
                icon={<RotateCcw size={14} aria-hidden="true" />}
                variant="secondary"
                onClick={handleReset}
              >
                重置为标准一单
              </Button>
              {onReturn ? (
                <Button
                  icon={<ArrowLeft size={14} aria-hidden="true" />}
                  variant="secondary"
                  onClick={onReturn}
                >
                  {returnTarget.label}
                </Button>
              ) : null}
            </div>
          </div>
        </header>
      ) : (
        <div className="tl-drawer-header-bar">
          <span className="tl-demo-banner" data-testid="sandbox-demo-banner">
            <Info size={12} aria-hidden="true" />
            <span>虚构教学演示数据 · 仅用于理解规则，非公司真实账目</span>
          </span>
          <div className="tl-drawer-header-bar__actions">
            <Button
              icon={<RotateCcw size={13} aria-hidden="true" />}
              variant="secondary"
              onClick={handleReset}
            >
              重置标准一单
            </Button>
            {onOpenFullscreen ? (
              <Button
                icon={<Maximize2 size={13} aria-hidden="true" />}
                variant="secondary"
                onClick={() => onOpenFullscreen(topic)}
              >
                全屏打开完整沙盘
              </Button>
            ) : null}
          </div>
        </div>
      )}

      <div className="tl-sandbox-body">
        <div className="tl-topic-bar">
          <div className="tl-topic-tabs" role="tablist" aria-label="业财规则沙盘专题导航">
            {SANDBOX_TOPIC_META.map((item) => {
              const active = item.id === topic
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`tl-topic-tab${active ? ' is-active' : ''}`}
                  onClick={() => onTopicChange(item.id)}
                >
                  {item.shortLabel}
                </button>
              )
            })}
          </div>
        </div>

        {/* 全专题贯通主线实时摘要条 */}
        <div className="tl-thread-strip" aria-label="当前演示主线贯通数据" data-testid="sandbox-thread-strip">
          <span className="tl-thread-strip__label">演示主线（安佳黄油一采两销）：</span>
          <span className="tl-thread-strip__item">
            发运 <strong>{chain.topic2.dispatchedCartons} 箱</strong>
            （{formatQuantity(chain.topic2.dispatchedTons, { scale: 3, trimZeros: true, unit: '吨' })}）
          </span>
          <span className="tl-thread-strip__sep" aria-hidden="true">→</span>
          <span className="tl-thread-strip__item">
            实收 <strong>{chain.topic2.receivedCartons} 箱</strong>
            （{formatQuantity(chain.topic2.receivedTons, { scale: 3, trimZeros: true, unit: '吨' })}）
          </span>
          <span className="tl-thread-strip__sep" aria-hidden="true">→</span>
          <span className="tl-thread-strip__item">
            本单分摊费 <strong>{formatMoney(chain.topic3.alphaOrderFullCycleCostCny, { currency: 'CNY' })}</strong>
          </span>
          <span className="tl-thread-strip__sep" aria-hidden="true">→</span>
          <span className="tl-thread-strip__item">
            锁账：
            <strong className={chain.topic5.isAnyLockActive ? 'tl-tone-warning' : 'tl-tone-ok'}>
              {chain.topic5.isAnyLockActive ? `已锁（${chain.topic5.activeLockSources.length} 项）` : '未锁账'}
            </strong>
          </span>
        </div>

        <div className="tl-subbar">
          <div className="tl-subbar__title">
            <h3>{activeTopicMeta.title}</h3>
            <p>{activeTopicMeta.subtitle}</p>
          </div>
          {topic === 'overview' ? (
            <SegmentedControl<SandboxRoleFilter>
              ariaLabel="按岗位视角过滤"
              value={roleFilter}
              onChange={setRoleFilter}
              options={ROLE_OPTIONS}
            />
          ) : null}
        </div>

        {topic === 'overview' ? (
          <div className="tl-overview-layout">
            <div
              className="tl-lanes-canvas"
              ref={canvasRef}
              role="region"
              aria-label="Folio Pacta Richer 三泳道业财总览"
            >
              <LineageEdgeLayer
                width={canvasSize.width}
                height={canvasSize.height}
                edges={OVERVIEW_EDGES}
                rects={nodeRects}
                activeNodeId={focusNodeId}
                lockActive={chain.topic5.isAnyLockActive}
              />

              <section className="tl-lane" aria-label="泳道 1 资料建档">
                <div className="tl-lane__head">
                  <div className="tl-lane__label">
                    <span className="tl-app-tag tl-app-tag--folio">Folio</span>
                    <strong>资料建档 · 主体、产品与合同源头</strong>
                    <span>建档一次全站复用 · 库存仓与客户收货地点分开管理</span>
                  </div>
                  <StatusBadge tone="neutral">共同资料</StatusBadge>
                </div>
                <div className="tl-lane__cards">
                  {folioNodes.map((node) => (
                    <LineageNodeCard
                      key={node.id}
                      node={node}
                      mode={overviewDisplayMode}
                      selected={activeSelectedNode.id === node.id}
                      related={relatedNodeIds.has(node.id)}
                      dimmed={isNodeDimmed(node)}
                      onSelect={setSelectedNode}
                      onHoverChange={setHoveredNodeId}
                      onOpenTopic={(t) => onTopicChange(t)}
                    />
                  ))}
                </div>
              </section>

              <section className="tl-lane" aria-label="泳道 2 业务履约">
                <div className="tl-lane__head">
                  <div className="tl-lane__label">
                    <span className="tl-app-tag tl-app-tag--pacta">Pacta</span>
                    <strong>业务履约 · 发运制单、费用与交票</strong>
                    <span>业务视图不暴露采购价、销售额与毛利，仅回显进度状态</span>
                  </div>
                  <StatusBadge tone="info">业务零金额视图</StatusBadge>
                </div>
                <div className="tl-lane__cards">
                  {pactaNodes.map((node) => (
                    <LineageNodeCard
                      key={node.id}
                      node={node}
                      mode={overviewDisplayMode}
                      selected={activeSelectedNode.id === node.id}
                      related={relatedNodeIds.has(node.id)}
                      dimmed={isNodeDimmed(node)}
                      onSelect={setSelectedNode}
                      onHoverChange={setHoveredNodeId}
                      onOpenTopic={(t) => onTopicChange(t)}
                    />
                  ))}
                </div>
              </section>

              <section className="tl-lane" aria-label="泳道 3 财务核算">
                <div className="tl-lane__head">
                  <div className="tl-lane__label">
                    <span className="tl-app-tag tl-app-tag--richer">Richer</span>
                    <strong>财务核算 · 记账、对账锁账与三层毛利</strong>
                    <span>多对多拆票 · 跨合同对账并反向锁死改单 · 分币种算毛利</span>
                  </div>
                  <StatusBadge tone="warning">含税账本与核算</StatusBadge>
                </div>
                <div className="tl-lane__cards">
                  {richerNodes.map((node) => (
                    <LineageNodeCard
                      key={node.id}
                      node={node}
                      mode={overviewDisplayMode}
                      selected={activeSelectedNode.id === node.id}
                      related={relatedNodeIds.has(node.id)}
                      dimmed={isNodeDimmed(node)}
                      onSelect={setSelectedNode}
                      onHoverChange={setHoveredNodeId}
                      onOpenTopic={(t) => onTopicChange(t)}
                    />
                  ))}
                </div>
              </section>
            </div>

            {/* 点击任一总览卡片后即时响应的人话详情面板 */}
            <aside
              className="tl-inspector-panel"
              aria-label="环节规则详情面板"
              data-testid="sandbox-overview-inspector"
            >
              <div className="tl-inspector-panel__head">
                <div className="tl-inspector-panel__tags">
                  <span className={`tl-app-tag tl-app-tag--${activeSelectedNode.app}`}>
                    {activeSelectedNode.liveLocation.appLabel}
                  </span>
                  {activeSelectedNode.locked ? (
                    <span className="tl-lock-chip">
                      <Lock size={11} aria-hidden="true" />
                      <span>受财务锁保护</span>
                    </span>
                  ) : null}
                </div>
                <h4 className="tl-inspector-panel__title">{activeSelectedNode.title}</h4>
                <p className="tl-inspector-panel__role">{activeSelectedNode.liveLocation.roleSummary}</p>
              </div>

              {activeSelectedNode.topicId ? (
                <Button
                  icon={<ArrowRight size={14} aria-hidden="true" />}
                  variant="primary"
                  onClick={() => onTopicChange(activeSelectedNode.topicId!)}
                >
                  进入专题推演
                </Button>
              ) : null}

              {activeSelectedNode.rules && activeSelectedNode.rules.length > 0 ? (
                <div className="tl-inspector-section">
                  <h5>核心业务规则</h5>
                  <ul className="tl-inspector-rules">
                    {activeSelectedNode.rules.map((rule) => (
                      <li key={rule}>{rule}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {upstreamAndDownstream.upstream.length > 0 || upstreamAndDownstream.downstream.length > 0 ? (
                <div className="tl-inspector-section">
                  <h5>上下游联动</h5>
                  <div className="tl-inspector-links">
                    {upstreamAndDownstream.upstream.map((up) => (
                      <button
                        key={`up-${up.id}`}
                        type="button"
                        className="tl-relation-chip"
                        onClick={() => setSelectedNode(up)}
                      >
                        <span className="tl-relation-chip__dir">上游</span>
                        <span>{up.title}</span>
                      </button>
                    ))}
                    {upstreamAndDownstream.downstream.map((down) => (
                      <button
                        key={`down-${down.id}`}
                        type="button"
                        className="tl-relation-chip"
                        onClick={() => setSelectedNode(down)}
                      >
                        <span className="tl-relation-chip__dir">下游</span>
                        <span>{down.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="tl-inspector-section">
                <h5>真实工作区入口</h5>
                {activeSelectedNode.liveLocation.note ? (
                  <p className="tl-inspector-note">{activeSelectedNode.liveLocation.note}</p>
                ) : null}
                <WorkspaceActionList
                  actions={activeSelectedNode.liveLocation.actions}
                  authorizedApps={authorizedApps}
                  currentApp={effectiveCurrentApp}
                  onCloseDrawer={mode === 'drawer' ? onRequestClose : undefined}
                />
              </div>
            </aside>
          </div>
        ) : null}

        {topic === '1' ? (
          <Topic1ContractsView
            state={sandboxState.topic1}
            chain={chain}
            previousChain={previousChain}
            changeTick={changeTick}
            activePresetId={activePresetByTopic['1'] ?? null}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onSelectPreset={handleApplyPreset}
            onChange={(patch) =>
              commitStateUpdate((prev) => ({ ...prev, topic1: { ...prev.topic1, ...patch } }), null)
            }
          />
        ) : null}

        {topic === '2' ? (
          <Topic2FulfillmentView
            state={sandboxState.topic2}
            chain={chain}
            previousChain={previousChain}
            changeTick={changeTick}
            activePresetId={activePresetByTopic['2'] ?? null}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onSelectPreset={handleApplyPreset}
            onChange={(patch) =>
              commitStateUpdate((prev) => ({ ...prev, topic2: { ...prev.topic2, ...patch } }), null)
            }
          />
        ) : null}

        {topic === '3' ? (
          <Topic3CostsView
            state={sandboxState.topic3}
            chain={chain}
            previousChain={previousChain}
            changeTick={changeTick}
            activePresetId={activePresetByTopic['3'] ?? null}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onSelectPreset={handleApplyPreset}
            onChange={(patch) =>
              commitStateUpdate((prev) => ({ ...prev, topic3: { ...prev.topic3, ...patch } }), null)
            }
          />
        ) : null}

        {topic === '4' ? (
          <Topic4InvoiceDualView
            state={sandboxState.topic4}
            chain={chain}
            previousChain={previousChain}
            changeTick={changeTick}
            activePresetId={activePresetByTopic['4'] ?? null}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onSelectPreset={handleApplyPreset}
            onChange={(patch) =>
              commitStateUpdate((prev) => ({ ...prev, topic4: { ...prev.topic4, ...patch } }), null)
            }
          />
        ) : null}

        {topic === '5' ? (
          <Topic5SettlementDualView
            state={sandboxState.topic5}
            chain={chain}
            previousChain={previousChain}
            changeTick={changeTick}
            activePresetId={activePresetByTopic['5'] ?? null}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onSelectPreset={handleApplyPreset}
            onChange={(patch) =>
              commitStateUpdate((prev) => ({ ...prev, topic5: { ...prev.topic5, ...patch } }), null)
            }
          />
        ) : null}

        {topic === '6' ? (
          <Topic6MarginView
            state={sandboxState.topic6}
            chain={chain}
            previousChain={previousChain}
            changeTick={changeTick}
            activePresetId={activePresetByTopic['6'] ?? null}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onSelectPreset={handleApplyPreset}
            onChange={(patch) =>
              commitStateUpdate((prev) => ({ ...prev, topic6: { ...prev.topic6, ...patch } }), null)
            }
          />
        ) : null}

        {/* 专题页底部：权限感知的真实工作区导航条（无技术表名） */}
        {topic !== 'overview' ? (
          <footer className="tl-live-bar" aria-label="真实工作区入口">
            <div className="tl-live-bar__meta">
              <span className={`tl-app-tag tl-app-tag--${activeSelectedNode.liveLocation.app}`}>
                {activeSelectedNode.liveLocation.appLabel}
              </span>
              <strong>{activeSelectedNode.title}</strong>
              <span className="tl-live-bar__role">{activeSelectedNode.liveLocation.roleSummary}</span>
            </div>
            <WorkspaceActionList
              actions={activeSelectedNode.liveLocation.actions}
              authorizedApps={authorizedApps}
              currentApp={effectiveCurrentApp}
              onCloseDrawer={mode === 'drawer' ? onRequestClose : undefined}
              compact
            />
          </footer>
        ) : null}
      </div>
    </div>
  )
}
