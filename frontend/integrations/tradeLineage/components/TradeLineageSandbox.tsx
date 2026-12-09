import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Lock, RotateCcw, Workflow } from 'lucide-react'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { ScrollArea } from '@trada/ui/scrollArea'
import type { LineageNodeRect } from '../edgeGeometry'
import {
  WORKFLOW_EDGES,
  buildWorkflowNodes,
  computeReachableSubgraph,
  computeSandboxChain,
  createDefaultSandboxState,
  isSandboxStateModified,
  type SandboxChainResult,
} from '../sandboxEngine'
import {
  WORKFLOW_DATAFLOW_DISPLAY_NAME,
  WORKFLOW_DATAFLOW_ENGLISH_NAME,
  resolveSandboxReturnTarget,
} from '../sandboxLinks'
import type {
  FlowNodeId,
  NodeScenarioPreset,
  SandboxModuleKey,
  SandboxSourceApp,
  SandboxState,
  WorkflowLaneId,
  WorkflowRoleLens,
  WorkflowStreamFilter,
} from '../types'
import { FlowNodeCard } from './FlowNodeCard'
import { FlowNodeDrawer } from './FlowNodeDrawer'
import { LineageEdgeLayer } from './LineageEdgeLayer'
import '../styles.css'

export interface WorkflowDataflowPageProps {
  initialRoleLens?: WorkflowRoleLens
  initialStream?: WorkflowStreamFilter
  initialNodeId?: FlowNodeId | null
  fromSource?: SandboxSourceApp | null
  authorizedApps?: ReadonlySet<SandboxModuleKey> | null
  onStateSync?: (next: {
    lens: WorkflowRoleLens
    stream: WorkflowStreamFilter
    node: FlowNodeId | null
  }) => void
  onReturn?: () => void
}

export type TradeLineageSandboxProps = WorkflowDataflowPageProps

const ROLE_LENS_OPTIONS: ReadonlyArray<{ value: WorkflowRoleLens; label: string }> = [
  { value: 'all', label: '全局全景' },
  { value: 'sales', label: '业务员' },
  { value: 'supply', label: '计划与供应链' },
  { value: 'logistics', label: '制单与物流' },
  { value: 'finance', label: '财务' },
]

const STREAM_FILTER_OPTIONS: ReadonlyArray<{ value: WorkflowStreamFilter; label: string }> = [
  { value: 'all', label: '全部流向' },
  { value: 'goods_quota', label: '拆单与额度' },
  { value: 'docs_invoice', label: '交票与拆挂' },
  { value: 'cost_alloc', label: '费用与分摊' },
  { value: 'settlement_lock', label: '对账与锁单' },
  { value: 'margin', label: '三级毛利' },
]

const STAGE_COLUMNS: ReadonlyArray<{ col: 1 | 2 | 3 | 4 | 5; label: string }> = [
  { col: 1, label: '01 合同与归组' },
  { col: 2, label: '02 配货拆订单' },
  { col: 3, label: '03 订单与实收' },
  { col: 4, label: '04 费用与发票' },
  { col: 5, label: '05 对账与毛利' },
]

const WORKFLOW_LANES: ReadonlyArray<{
  id: WorkflowLaneId
  title: string
  apps: string
}> = [
  { id: 'laneA', title: '合同与费用', apps: 'Pacta' },
  { id: 'laneB', title: '订单与交票', apps: 'Pacta' },
  { id: 'laneC', title: '财务与归拢', apps: 'Richer' },
  { id: 'laneD', title: '资料与库存', apps: 'Folio · Stoka' },
]

const BASELINE_CHAIN = computeSandboxChain(createDefaultSandboxState())

export function WorkflowDataflowPage({
  initialRoleLens = 'all',
  initialStream = 'all',
  initialNodeId = null,
  fromSource = null,
  authorizedApps = null,
  onStateSync,
  onReturn,
}: WorkflowDataflowPageProps) {
  const [roleLens, setRoleLens] = useState<WorkflowRoleLens>(initialRoleLens)
  const [streamFilter, setStreamFilter] = useState<WorkflowStreamFilter>(initialStream)
  const [selectedNodeId, setSelectedNodeId] = useState<FlowNodeId | null>(initialNodeId)
  const [hoveredNodeId, setHoveredNodeId] = useState<FlowNodeId | null>(null)
  const [sandboxState, setSandboxState] = useState<SandboxState>(createDefaultSandboxState)
  const [previousChain, setPreviousChain] = useState<SandboxChainResult | null>(null)
  const [changeTick, setChangeTick] = useState(0)
  const [activePresetByNode, setActivePresetByNode] = useState<Partial<Record<FlowNodeId, string>>>({})

  const canvasRef = useRef<HTMLDivElement | null>(null)
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 })
  const [nodeRects, setNodeRects] = useState<Map<string, LineageNodeRect>>(() => new Map())

  const chain = useMemo(() => computeSandboxChain(sandboxState), [sandboxState])
  const nodes = useMemo(
    () => buildWorkflowNodes(sandboxState, chain, BASELINE_CHAIN),
    [sandboxState, chain],
  )
  const isModified = useMemo(() => isSandboxStateModified(sandboxState), [sandboxState])

  const syncUrlState = useCallback(
    (nextLens: WorkflowRoleLens, nextStream: WorkflowStreamFilter, nextNode: FlowNodeId | null) => {
      onStateSync?.({ lens: nextLens, stream: nextStream, node: nextNode })
    },
    [onStateSync],
  )

  const handleRoleLensChange = useCallback(
    (nextLens: WorkflowRoleLens) => {
      setRoleLens(nextLens)
      syncUrlState(nextLens, streamFilter, selectedNodeId)
    },
    [selectedNodeId, streamFilter, syncUrlState],
  )

  const handleStreamClick = useCallback(
    (target: WorkflowStreamFilter) => {
      const nextStream: WorkflowStreamFilter =
        target !== 'all' && streamFilter === target ? 'all' : target
      setStreamFilter(nextStream)
      syncUrlState(roleLens, nextStream, selectedNodeId)
    },
    [roleLens, selectedNodeId, streamFilter, syncUrlState],
  )

  const handleSelectNode = useCallback(
    (nodeId: FlowNodeId) => {
      setSelectedNodeId(nodeId)
      syncUrlState(roleLens, streamFilter, nodeId)
    },
    [roleLens, streamFilter, syncUrlState],
  )

  const handleCloseDrawer = useCallback(() => {
    setSelectedNodeId(null)
    syncUrlState(roleLens, streamFilter, null)
  }, [roleLens, streamFilter, syncUrlState])

  const commitStateUpdate = useCallback(
    (updater: (prev: SandboxState) => SandboxState, presetId?: string | null) => {
      setSandboxState((prev) => {
        const next = updater(prev)
        setPreviousChain(computeSandboxChain(prev))
        setChangeTick((tick) => tick + 1)
        return next
      })
      if (selectedNodeId && presetId !== undefined) {
        setActivePresetByNode((prev) => ({
          ...prev,
          [selectedNodeId]: presetId ?? undefined,
        }))
      }
    },
    [selectedNodeId],
  )

  const handleApplyPreset = useCallback(
    (preset: NodeScenarioPreset) => {
      commitStateUpdate((prev) => preset.apply(prev), preset.id)
    },
    [commitStateUpdate],
  )

  const handleResetBaseline = useCallback(() => {
    setSandboxState(createDefaultSandboxState())
    setPreviousChain(null)
    setChangeTick((tick) => tick + 1)
    setActivePresetByNode({})
  }, [])

  const measureCanvas = useCallback(() => {
    const container = canvasRef.current
    if (!container) return
    const containerRect = container.getBoundingClientRect()
    const nextRects = new Map<string, LineageNodeRect>()
    container.querySelectorAll<HTMLElement>('[data-node-id]').forEach((el) => {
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
    measureCanvas()
    const container = canvasRef.current
    if (!container) return undefined

    let rafId = 0
    const schedule = () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      rafId = window.requestAnimationFrame(measureCanvas)
    }

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    observer?.observe(container)
    window.addEventListener('resize', schedule)
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      observer?.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [measureCanvas, roleLens, streamFilter, chain])

  const focusNodeId = hoveredNodeId ?? selectedNodeId
  const subgraph = useMemo(
    () => computeReachableSubgraph(focusNodeId, WORKFLOW_EDGES),
    [focusNodeId],
  )
  const selectedSubgraph = useMemo(
    () => computeReachableSubgraph(selectedNodeId, WORKFLOW_EDGES),
    [selectedNodeId],
  )

  const streamNodeIds = useMemo(() => {
    if (streamFilter === 'all') return null
    const set = new Set<FlowNodeId>()
    for (const edge of WORKFLOW_EDGES) {
      if (edge.streams.includes(streamFilter)) {
        set.add(edge.from)
        set.add(edge.to)
      }
    }
    return set
  }, [streamFilter])

  const hasSpotlight = Boolean(focusNodeId) || streamFilter !== 'all'
  const selectedNode = useMemo(
    () => (selectedNodeId ? nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [nodes, selectedNodeId],
  )
  const returnTarget = resolveSandboxReturnTarget(fromSource)
  const effectiveCurrentApp = fromSource && fromSource !== 'overview' ? fromSource : null

  const renderNodeInCell = (laneId: WorkflowLaneId, col: 1 | 2 | 3 | 4 | 5) => {
    const cellNodes = nodes.filter((n) => n.lane === laneId && n.col === col)
    if (cellNodes.length === 0) {
      return <div className="wf-grid-cell wf-grid-cell--empty" key={`${laneId}-${col}`} aria-hidden="true" />
    }
    return (
      <div
        className={`wf-grid-cell${cellNodes.length > 1 ? ' wf-grid-cell--stacked' : ''}`}
        key={`${laneId}-${col}`}
      >
        {cellNodes.map((node) => {
          const inFocus = Boolean(focusNodeId && subgraph.nodeIds.has(node.id))
          const inStream = streamNodeIds ? streamNodeIds.has(node.id) : true
          const highlighted = focusNodeId
            ? streamFilter !== 'all'
              ? inFocus && inStream
              : inFocus
            : streamFilter !== 'all' && inStream
          const dimmed = hasSpotlight && !highlighted

          return (
            <FlowNodeCard
              key={node.id}
              node={node}
              roleLens={roleLens}
              selected={selectedNodeId === node.id}
              highlighted={highlighted}
              dimmed={dimmed}
              onSelect={handleSelectNode}
              onHoverChange={setHoveredNodeId}
            />
          )
        })}
      </div>
    )
  }

  return (
    <div className="wf-page" data-testid="workflow-dataflow-page">
      <header className="wf-topbar">
        <div className="wf-topbar__inner">
          <div className="wf-brand">
            <span className="wf-brand__mark" aria-hidden="true">
              <Workflow size={16} />
            </span>
            <h1 className="wf-brand__title">{WORKFLOW_DATAFLOW_DISPLAY_NAME}</h1>
            <span className="wf-brand__en">{WORKFLOW_DATAFLOW_ENGLISH_NAME}</span>
          </div>

          <div className="wf-topbar__actions">
            {isModified ? (
              <Button
                icon={<RotateCcw size={13} aria-hidden="true" />}
                variant="secondary"
                onClick={handleResetBaseline}
              >
                重置基准
              </Button>
            ) : null}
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

      <main className="wf-main">
        {/* 单行紧凑控制条：角色视角镜片 + 数据流聚焦胶囊 */}
        <div className="wf-controlbar" role="toolbar" aria-label="视角与数据流筛选">
          <div className="wf-controlbar__lens">
            <SegmentedControl<WorkflowRoleLens>
              ariaLabel="角色视角镜片"
              value={roleLens}
              onChange={handleRoleLensChange}
              options={ROLE_LENS_OPTIONS}
            />
          </div>

          <div className="wf-stream-pills" role="group" aria-label="数据流聚焦">
            {STREAM_FILTER_OPTIONS.map((item) => {
              const active = streamFilter === item.value
              return (
                <button
                  key={item.value}
                  type="button"
                  className={`wf-stream-pill wf-stream-pill--${item.value}${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => handleStreamClick(item.value)}
                >
                  {item.label}
                </button>
              )
            })}
          </div>
        </div>

        {/* 二维复合拓扑主画布：<= 1023px 走 ScrollArea 横滑保持 SVG 与二维关系不断裂 */}
        <ScrollArea
          className="wf-canvas-scroll"
          viewportClassName="wf-canvas-viewport"
          viewportProps={{ role: 'region', 'aria-label': '工作流复合拓扑画布' }}
        >
          <div className="wf-stage" ref={canvasRef}>
            <LineageEdgeLayer
              width={canvasSize.width}
              height={canvasSize.height}
              edges={WORKFLOW_EDGES}
              rects={nodeRects}
              activeNodeId={focusNodeId}
              highlightedEdgeIds={subgraph.edgeIds}
              streamFilter={streamFilter}
              lockActive={chain.topic5.isAnyLockActive}
            />

            {/* 顶部 5 阶段列标：与下方泳道 106px + 20px + repeat(5) 像素级中轴对齐 */}
            <div className="wf-stage-header" aria-hidden="true">
              <div className="wf-stage-corner" />
              <div className="wf-stage-cols">
                {STAGE_COLUMNS.map((stage) => (
                  <div className="wf-stage-col-label" key={stage.col}>
                    {stage.label}
                  </div>
                ))}
              </div>
            </div>

            {/* 纵向 4 角色泳道 */}
            <div className="wf-lanes">
              {WORKFLOW_LANES.map((lane) => (
                <section
                  key={lane.id}
                  className={`wf-lane wf-lane--${lane.id}`}
                  data-lane-id={lane.id}
                  aria-label={`${lane.title}泳道`}
                >
                  <div className="wf-lane-rail">
                    <strong className="wf-lane-rail__title">{lane.title}</strong>
                    <span className="wf-lane-rail__apps">{lane.apps}</span>
                  </div>
                  <div className="wf-lane-cols">
                    {STAGE_COLUMNS.map((stage) => renderNodeInCell(lane.id, stage.col))}
                  </div>
                </section>
              ))}
            </div>

            {/* 角落单行三态微图例 */}
            <div className="wf-canvas-legend" aria-label="视角三态图例">
              <span className="wf-legend-item wf-legend-item--operate">● 本岗操作</span>
              <span className="wf-legend-item wf-legend-item--readonly">◐ 协同只读</span>
              <span className="wf-legend-item wf-legend-item--masked">
                <Lock size={11} aria-hidden="true" />
                <span>遮罩隔离</span>
              </span>
            </div>
          </div>
        </ScrollArea>
      </main>

      {/* L3 右侧按需滑出：角色视野与数据流算法抽屉 */}
      <FlowNodeDrawer
        node={selectedNode}
        allNodes={nodes}
        directUpstream={selectedSubgraph.directUpstream}
        directDownstream={selectedSubgraph.directDownstream}
        roleLens={roleLens}
        state={sandboxState}
        chain={chain}
        previousChain={previousChain}
        changeTick={changeTick}
        activePresetId={selectedNodeId ? activePresetByNode[selectedNodeId] ?? null : null}
        authorizedApps={authorizedApps}
        currentApp={effectiveCurrentApp}
        onClose={handleCloseDrawer}
        onSelectNode={handleSelectNode}
        onApplyPreset={handleApplyPreset}
        onUpdateState={(updater) => commitStateUpdate(updater, null)}
      />
    </div>
  )
}

export const TradeLineageSandbox = WorkflowDataflowPage
