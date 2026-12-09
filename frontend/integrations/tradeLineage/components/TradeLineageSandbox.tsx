import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ArrowLeft, Lock, RotateCcw } from 'lucide-react'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { ScrollArea } from '@trada/ui/scrollArea'
import type { LineageNodeRect } from '../edgeGeometry'
import {
  computeReachableSubgraph,
  computeSandboxChain,
  createDefaultSandboxState,
  isSandboxStateModified,
  type SandboxChainResult,
} from '../sandboxEngine'
import {
  isNodeInWorkflow,
  normalizeFlowNodeId,
  resolveSandboxReturnTarget,
} from '../sandboxLinks'
import {
  WORKFLOW_APP_LABELS,
  buildWorkflowNodesForFlow,
  getWorkflowDefinition,
} from '../workflowCatalog'
import type {
  EngineNodeKey,
  FlowNodeId,
  NodeScenarioPreset,
  SandboxModuleKey,
  SandboxSourceApp,
  SandboxState,
  WorkflowId,
  WorkflowRoleLens,
  WorkflowTrackRow,
} from '../types'
import { FlowNodeCard } from './FlowNodeCard'
import { FlowNodeDrawer } from './FlowNodeDrawer'
import { LineageEdgeLayer } from './LineageEdgeLayer'
import '../styles.css'

export interface WorkflowDataflowPageProps {
  flowId?: WorkflowId
  initialRoleLens?: WorkflowRoleLens
  initialNodeId?: FlowNodeId | null
  fromSource?: SandboxSourceApp | null
  authorizedApps?: ReadonlySet<SandboxModuleKey> | null
  onStateSync?: (next: {
    flow: WorkflowId
    lens: WorkflowRoleLens
    node: FlowNodeId | null
  }) => void
  onReturn?: () => void
}

export type TradeLineageSandboxProps = WorkflowDataflowPageProps

const ROLE_LENS_OPTIONS: ReadonlyArray<{ value: WorkflowRoleLens; label: string }> = [
  { value: 'all', label: '全部岗位' },
  { value: 'sales', label: '业务员' },
  { value: 'supply', label: '计划与供应链' },
  { value: 'logistics', label: '制单与物流' },
  { value: 'finance', label: '财务' },
]

const TRACK_ROW_ORDER: readonly WorkflowTrackRow[] = ['upper', 'main', 'lower']

const BASELINE_CHAIN = computeSandboxChain(createDefaultSandboxState())

export function WorkflowDataflowPage({
  flowId = 'global',
  initialRoleLens = 'all',
  initialNodeId = null,
  fromSource = null,
  authorizedApps = null,
  onStateSync,
  onReturn,
}: WorkflowDataflowPageProps) {
  const workflow = useMemo(() => getWorkflowDefinition(flowId), [flowId])
  const [roleLens, setRoleLens] = useState<WorkflowRoleLens>(initialRoleLens)
  const [selectedNodeId, setSelectedNodeId] = useState<FlowNodeId | null>(() =>
    normalizeFlowNodeId(initialNodeId, flowId),
  )
  const [hoveredNodeId, setHoveredNodeId] = useState<FlowNodeId | null>(null)
  const [sandboxState, setSandboxState] = useState<SandboxState>(createDefaultSandboxState)
  const [previousChain, setPreviousChain] = useState<SandboxChainResult | null>(null)
  const [changeTick, setChangeTick] = useState(0)
  const [activePresetByEngineNode, setActivePresetByEngineNode] = useState<
    Partial<Record<EngineNodeKey, string>>
  >({})

  const canvasRef = useRef<HTMLDivElement | null>(null)
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 })
  const [nodeRects, setNodeRects] = useState<Map<string, LineageNodeRect>>(() => new Map())

  // 同步外部受控路由变化（popstate / 左侧托盘切换工作流）
  useEffect(() => {
    setRoleLens(initialRoleLens)
  }, [initialRoleLens])

  useEffect(() => {
    const validForFlow = normalizeFlowNodeId(initialNodeId, flowId)
    setSelectedNodeId((prev) => {
      if (validForFlow) return validForFlow
      if (prev && !isNodeInWorkflow(flowId, prev)) return null
      return initialNodeId === null ? null : prev
    })
    setHoveredNodeId(null)
  }, [flowId, initialNodeId])

  const chain = useMemo(() => computeSandboxChain(sandboxState), [sandboxState])
  const nodes = useMemo(
    () => buildWorkflowNodesForFlow(flowId, sandboxState, chain, BASELINE_CHAIN),
    [flowId, sandboxState, chain],
  )
  const isModified = useMemo(() => isSandboxStateModified(sandboxState), [sandboxState])

  // 动态按需轨道：仅生成当前工作流实际用到的行轨，绝不渲染空行
  const activeTrackRows = useMemo(
    () => TRACK_ROW_ORDER.filter((row) => nodes.some((node) => node.trackRow === row)),
    [nodes],
  )

  const hasSupportNodes = useMemo(() => nodes.some((node) => node.isSupport), [nodes])

  const syncUrlState = useCallback(
    (nextLens: WorkflowRoleLens, nextNode: FlowNodeId | null) => {
      onStateSync?.({ flow: flowId, lens: nextLens, node: nextNode })
    },
    [flowId, onStateSync],
  )

  const handleRoleLensChange = useCallback(
    (nextLens: WorkflowRoleLens) => {
      setRoleLens(nextLens)
      syncUrlState(nextLens, selectedNodeId)
    },
    [selectedNodeId, syncUrlState],
  )

  const handleSelectNode = useCallback(
    (nodeId: FlowNodeId) => {
      setSelectedNodeId(nodeId)
      syncUrlState(roleLens, nodeId)
    },
    [roleLens, syncUrlState],
  )

  const handleCloseDrawer = useCallback(() => {
    setSelectedNodeId(null)
    syncUrlState(roleLens, null)
  }, [roleLens, syncUrlState])

  const selectedNode = useMemo(
    () => (selectedNodeId ? nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [nodes, selectedNodeId],
  )

  const commitStateUpdate = useCallback(
    (updater: (prev: SandboxState) => SandboxState, presetId?: string | null) => {
      setSandboxState((prev) => {
        const next = updater(prev)
        setPreviousChain(computeSandboxChain(prev))
        setChangeTick((tick) => tick + 1)
        return next
      })
      if (selectedNode && presetId !== undefined) {
        setActivePresetByEngineNode((prev) => ({
          ...prev,
          [selectedNode.engineNodeKey]: presetId ?? undefined,
        }))
      }
    },
    [selectedNode],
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
    setActivePresetByEngineNode({})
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
      const trackRow = el.dataset.trackRow as WorkflowTrackRow | undefined
      nextRects.set(id, {
        x: rect.left - containerRect.left,
        y: rect.top - containerRect.top,
        width: rect.width,
        height: rect.height,
        trackRow,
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
  }, [measureCanvas, flowId, roleLens, chain, nodes])

  const focusNodeId = hoveredNodeId ?? selectedNodeId
  const subgraph = useMemo(
    () => computeReachableSubgraph(focusNodeId, workflow.edges),
    [focusNodeId, workflow.edges],
  )
  const selectedSubgraph = useMemo(
    () => computeReachableSubgraph(selectedNodeId, workflow.edges),
    [selectedNodeId, workflow.edges],
  )

  const hasSpotlight = Boolean(focusNodeId)
  const returnTarget = resolveSandboxReturnTarget(fromSource)
  const effectiveCurrentApp = fromSource && fromSource !== 'overview' ? fromSource : null

  const colCount = workflow.stages.length
  const gridStyle = { '--wf-cols': String(colCount) } as CSSProperties

  return (
    <div
      className="wf-page"
      data-testid="workflow-dataflow-page"
      data-flow-id={workflow.id}
    >
      <main className="wf-main">
        {/* 精简单行画布顶栏：左侧工作流名 + 仅该流涉及的 App 徽章组 | 右侧岗位视角 + 按需重置 */}
        <header className="wf-canvas-header" aria-label="工作流控制栏">
          <div className="wf-canvas-header__left">
            <h1 className="wf-canvas-header__title">{workflow.title}</h1>
            <div
              className="wf-header-apps"
              data-testid="workflow-active-apps"
              aria-label="涉及应用"
            >
              {workflow.apps.map((appKey) => (
                <span
                  key={appKey}
                  className={`wf-app-pill wf-app-pill--${appKey}`}
                  data-app-badge={appKey}
                >
                  {WORKFLOW_APP_LABELS[appKey]}
                </span>
              ))}
            </div>
          </div>

          <div className="wf-canvas-header__right">
            <SegmentedControl<WorkflowRoleLens>
              ariaLabel="岗位视角切换"
              value={roleLens}
              onChange={handleRoleLensChange}
              options={ROLE_LENS_OPTIONS}
            />
            {isModified ? (
              <Button
                icon={<RotateCcw size={13} aria-hidden="true" />}
                variant="secondary"
                onClick={handleResetBaseline}
              >
                重置试算基准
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
        </header>

        {/* 100% 无泳道自由有向画布（Clean DAG）：<= 1023px 走 ScrollArea 横滑保持 SVG 不断裂 */}
        <ScrollArea
          className="wf-canvas-scroll"
          viewportClassName="wf-canvas-viewport"
          viewportProps={{ role: 'region', 'aria-label': `${workflow.title}拓扑画布` }}
        >
          <div
            className={`wf-stage wf-stage--cols-${colCount}${workflow.hasTopRail ? ' wf-stage--has-top-rail' : ''}`}
            ref={canvasRef}
            style={gridStyle}
          >
            <LineageEdgeLayer
              width={canvasSize.width}
              height={canvasSize.height}
              edges={workflow.edges}
              rects={nodeRects}
              activeNodeId={focusNodeId}
              highlightedEdgeIds={subgraph.edgeIds}
              lockActive={chain.topic5.isAnyLockActive}
              idPrefix={`wf-edge-${workflow.id}`}
            />

            {/* 轻量阶段列头（与下方透明轨道严格同列对齐） */}
            <div className="wf-stage-cols" aria-hidden="true">
              {workflow.stages.map((stage) => (
                <div className="wf-stage-col-label" key={stage.col}>
                  {stage.label}
                </div>
              ))}
            </div>

            {/* 透明自适应 DAG 轨道网格（零横向泳道框，按需折叠未用行轨） */}
            <div
              className="wf-dag-grid"
              data-testid="workflow-dag-grid"
              data-track-rows={activeTrackRows.join(',')}
            >
              {activeTrackRows.map((trackRow) =>
                workflow.stages.map((stage) => {
                  const node = nodes.find(
                    (item) => item.trackRow === trackRow && item.col === stage.col,
                  )
                  if (!node) {
                    return (
                      <div
                        className="wf-dag-slot wf-dag-slot--empty"
                        key={`${trackRow}-${stage.col}`}
                        aria-hidden="true"
                      />
                    )
                  }

                  const highlighted = Boolean(focusNodeId && subgraph.nodeIds.has(node.id))
                  const dimmed = hasSpotlight && !highlighted

                  return (
                    <div className="wf-dag-slot" key={`${trackRow}-${stage.col}`}>
                      <FlowNodeCard
                        node={node}
                        roleLens={roleLens}
                        selected={selectedNodeId === node.id}
                        highlighted={highlighted}
                        dimmed={dimmed}
                        onSelect={handleSelectNode}
                        onHoverChange={setHoveredNodeId}
                      />
                    </div>
                  )
                }),
              )}
            </div>

            {/* 角落单行轻量图例 */}
            <div className="wf-canvas-legend" aria-label="图例说明">
              {hasSupportNodes ? (
                <span className="wf-legend-item wf-legend-item--support">
                  <span className="wf-legend-dash" aria-hidden="true" />
                  <span>资料底座 / 只读投影</span>
                </span>
              ) : null}
              <span className="wf-legend-item wf-legend-item--operate">● 本岗操作</span>
              <span className="wf-legend-item wf-legend-item--readonly">◐ 协同只读</span>
              <span className="wf-legend-item wf-legend-item--masked">
                <Lock size={11} aria-hidden="true" />
                <span>零金额隔离 / 无权限</span>
              </span>
            </div>
          </div>
        </ScrollArea>
      </main>

      {/* 右侧按需滑出：岗位视野边界、规则算式与折叠试算器 */}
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
        activePresetId={
          selectedNode ? activePresetByEngineNode[selectedNode.engineNodeKey] ?? null : null
        }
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
