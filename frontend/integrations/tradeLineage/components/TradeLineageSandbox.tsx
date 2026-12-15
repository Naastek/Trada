import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Lock, RotateCcw } from 'lucide-react'
import { Button, SegmentedControl } from '@trada/ui/controls'
import {
  computeReachableSubgraph,
  computeSandboxChain,
  createDefaultSandboxState,
  isSandboxStateModified,
  type SandboxChainResult,
} from '../sandboxEngine'
import {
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
  WorkflowNodeData,
  WorkflowRoleLens,
  WorkflowStageColumn,
  WorkflowTrackRow,
} from '../types'
import { FlowNodeCard, FlowNodeRailCard } from './FlowNodeCard'
import { FlowNodeInspector } from './FlowNodeInspector'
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

const ROLE_LENS_OPTIONS: ReadonlyArray<{ value: WorkflowRoleLens; label: string }> = [
  { value: 'all', label: '全部岗位' },
  { value: 'sales', label: '业务员' },
  { value: 'supply', label: '计划与供应链' },
  { value: 'logistics', label: '制单与物流' },
  { value: 'finance', label: '财务' },
]

const TRACK_ROW_RANK: Record<WorkflowTrackRow, number> = {
  upper: 0,
  main: 1,
  lower: 2,
}

const DEFAULT_SANDBOX_STATE = createDefaultSandboxState()
const BASELINE_CHAIN = computeSandboxChain(DEFAULT_SANDBOX_STATE)

function resolveDefaultStage1LeadNodeId(flowId: WorkflowId): FlowNodeId | null {
  const def = getWorkflowDefinition(flowId)
  const firstCol = def.stages[0]?.col
  if (firstCol === undefined) return null
  const flowNodes = buildWorkflowNodesForFlow(
    flowId,
    DEFAULT_SANDBOX_STATE,
    BASELINE_CHAIN,
    BASELINE_CHAIN,
  )
  const stageNodes = flowNodes
    .filter((item) => item.col === firstCol)
    .sort((a, b) => TRACK_ROW_RANK[a.trackRow] - TRACK_ROW_RANK[b.trackRow])
  const lead = stageNodes.find((item) => !item.isSupport) ?? stageNodes[0] ?? null
  return lead?.id ?? null
}

interface StageColumnGroup {
  stage: WorkflowStageColumn
  stageNo: string
  stageName: string
  nodes: readonly WorkflowNodeData[]
  leadNodeId: FlowNodeId | null
  hasLockedNode: boolean
}

function parseStageLabel(label: string, col: number): { stageNo: string; stageName: string } {
  const match = label.match(/^(\d+)\s+(.+)$/)
  if (match) {
    return { stageNo: match[1]!, stageName: match[2]! }
  }
  return { stageNo: String(col).padStart(2, '0'), stageName: label }
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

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
  const [selectedNodeId, setSelectedNodeId] = useState<FlowNodeId | null>(
    () => normalizeFlowNodeId(initialNodeId, flowId) ?? resolveDefaultStage1LeadNodeId(flowId),
  )
  const [hoveredNodeId, setHoveredNodeId] = useState<FlowNodeId | null>(null)
  const [sandboxState, setSandboxState] = useState<SandboxState>(createDefaultSandboxState)
  const [previousChain, setPreviousChain] = useState<SandboxChainResult | null>(null)
  const [changeTick, setChangeTick] = useState(0)
  const [activePresetByEngineNode, setActivePresetByEngineNode] = useState<
    Partial<Record<EngineNodeKey, string>>
  >({})

  const prevFlowIdRef = useRef<WorkflowId>(flowId)
  const prevInitialNodeIdRef = useRef<FlowNodeId | null>(initialNodeId)
  const skipNextNullInitialSyncRef = useRef(false)
  const lastNodeByColRef = useRef<Partial<Record<number, FlowNodeId>>>({})

  useEffect(() => {
    setRoleLens(initialRoleLens)
  }, [initialRoleLens])

  useEffect(() => {
    const flowChanged = prevFlowIdRef.current !== flowId
    const initialNodeChanged = prevInitialNodeIdRef.current !== initialNodeId
    prevFlowIdRef.current = flowId
    prevInitialNodeIdRef.current = initialNodeId
    if (!flowChanged && !initialNodeChanged) return

    const validForFlow = normalizeFlowNodeId(initialNodeId, flowId)
    if (flowChanged) {
      lastNodeByColRef.current = {}
      skipNextNullInitialSyncRef.current = false
      setSelectedNodeId(validForFlow ?? resolveDefaultStage1LeadNodeId(flowId))
      setHoveredNodeId(null)
      return
    }

    if (validForFlow) {
      skipNextNullInitialSyncRef.current = false
      setSelectedNodeId(validForFlow)
    } else if (initialNodeId === null) {
      if (skipNextNullInitialSyncRef.current) {
        skipNextNullInitialSyncRef.current = false
      } else {
        setSelectedNodeId(resolveDefaultStage1LeadNodeId(flowId))
      }
    }
    setHoveredNodeId(null)
  }, [flowId, initialNodeId])

  const chain = useMemo(() => computeSandboxChain(sandboxState), [sandboxState])
  const nodes = useMemo(
    () => buildWorkflowNodesForFlow(flowId, sandboxState, chain, BASELINE_CHAIN),
    [flowId, sandboxState, chain],
  )
  const isModified = useMemo(() => isSandboxStateModified(sandboxState), [sandboxState])
  const hasSupportNodes = useMemo(() => nodes.some((node) => node.isSupport), [nodes])

  const stageGroups = useMemo<readonly StageColumnGroup[]>(() => {
    return workflow.stages.map((stage) => {
      const stageNodes = nodes
        .filter((item) => item.col === stage.col)
        .sort((a, b) => TRACK_ROW_RANK[a.trackRow] - TRACK_ROW_RANK[b.trackRow])
      const leadNode = stageNodes.find((item) => !item.isSupport) ?? stageNodes[0] ?? null
      const { stageNo, stageName } = parseStageLabel(stage.label, stage.col)
      const hasLockedNode = stageNodes.some((item) => {
        if (!item.locked) return false
        if (roleLens === 'all') return true
        return item.perspectives[roleLens].state !== 'masked'
      })
      return {
        stage,
        stageNo,
        stageName,
        nodes: stageNodes,
        leadNodeId: leadNode?.id ?? null,
        hasLockedNode,
      }
    })
  }, [workflow.stages, nodes, roleLens])

  // 单一事实源：由 selectedNodeId 派生聚焦模式与当前聚焦阶段列，杜绝状态漂移
  const selectedNode = useMemo(
    () => (selectedNodeId ? nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [nodes, selectedNodeId],
  )
  const viewMode: 'overview' | 'focus' = selectedNode ? 'focus' : 'overview'
  const focusedCol = selectedNode ? selectedNode.col : null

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
      skipNextNullInitialSyncRef.current = false
      const targetNode = nodes.find((n) => n.id === nodeId)
      if (targetNode) {
        lastNodeByColRef.current[targetNode.col] = nodeId
      }
      setSelectedNodeId(nodeId)
      setHoveredNodeId(null)
      syncUrlState(roleLens, nodeId)
    },
    [nodes, roleLens, syncUrlState],
  )

  const handleExitFocus = useCallback(() => {
    skipNextNullInitialSyncRef.current = true
    setSelectedNodeId(null)
    setHoveredNodeId(null)
    syncUrlState(roleLens, null)
  }, [roleLens, syncUrlState])

  const handleFocusStage = useCallback(
    (col: number) => {
      const targetGroup = stageGroups.find((g) => g.stage.col === col)
      if (!targetGroup) return
      const remembered = lastNodeByColRef.current[col]
      const targetId =
        remembered && targetGroup.nodes.some((n) => n.id === remembered)
          ? remembered
          : targetGroup.leadNodeId
      if (!targetId) return
      handleSelectNode(targetId)
    },
    [stageGroups, handleSelectNode],
  )

  const handleToggleViewMode = useCallback(() => {
    if (viewMode === 'focus') {
      handleExitFocus()
      return
    }
    const firstStage = stageGroups.find((g) => g.leadNodeId)
    if (firstStage) handleFocusStage(firstStage.stage.col)
  }, [viewMode, handleExitFocus, stageGroups, handleFocusStage])

  // 键盘快捷键：1..N 聚焦对应阶段列，Esc 一键切平铺全览
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableKeyboardTarget(event.target)) return
      if (event.metaKey || event.ctrlKey || event.altKey) return

      if (event.key === 'Escape') {
        if (document.querySelector('[role="dialog"], [role="menu"]')) return
        if (selectedNodeId !== null) {
          event.preventDefault()
          handleExitFocus()
        }
        return
      }

      const stageIndex = Number(event.key)
      if (Number.isInteger(stageIndex) && stageIndex >= 1 && stageIndex <= stageGroups.length) {
        event.preventDefault()
        const targetGroup = stageGroups[stageIndex - 1]
        if (targetGroup) {
          handleFocusStage(targetGroup.stage.col)
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [selectedNodeId, stageGroups, handleExitFocus, handleFocusStage])

  const commitStateUpdate = useCallback(
    (
      updater: (prev: SandboxState) => SandboxState,
      engineNodeKey?: EngineNodeKey,
      presetId?: string | null,
    ) => {
      setSandboxState((prev) => {
        const next = updater(prev)
        setPreviousChain(computeSandboxChain(prev))
        setChangeTick((tick) => tick + 1)
        return next
      })
      const targetKey = engineNodeKey ?? selectedNode?.engineNodeKey
      if (targetKey && presetId !== undefined) {
        setActivePresetByEngineNode((prev) => ({
          ...prev,
          [targetKey]: presetId ?? undefined,
        }))
      }
    },
    [selectedNode],
  )

  const handleApplyPreset = useCallback(
    (engineNodeKey: EngineNodeKey, preset: NodeScenarioPreset) => {
      commitStateUpdate((prev) => preset.apply(prev), engineNodeKey, preset.id)
    },
    [commitStateUpdate],
  )

  const handleResetBaseline = useCallback(() => {
    setSandboxState(createDefaultSandboxState())
    setPreviousChain(null)
    setChangeTick((tick) => tick + 1)
    setActivePresetByEngineNode({})
  }, [])

  const hoverSubgraph = useMemo(
    () => computeReachableSubgraph(hoveredNodeId, workflow.edges),
    [hoveredNodeId, workflow.edges],
  )
  const focusedStageGroup = useMemo(
    () => (focusedCol !== null ? stageGroups.find((g) => g.stage.col === focusedCol) ?? null : null),
    [focusedCol, stageGroups],
  )
  const focusedStageConnectedIds = useMemo(() => {
    const connected = new Set<FlowNodeId>()
    if (!focusedStageGroup) return connected
    for (const stageNode of focusedStageGroup.nodes) {
      const sub = computeReachableSubgraph(stageNode.id, workflow.edges)
      for (const up of sub.directUpstream) connected.add(up)
      for (const down of sub.directDownstream) connected.add(down)
    }
    return connected
  }, [focusedStageGroup, workflow.edges])

  const hasHoverSpotlight = Boolean(viewMode === 'overview' && hoveredNodeId)
  const returnTarget = resolveSandboxReturnTarget(fromSource)
  const effectiveCurrentApp = fromSource && fromSource !== 'overview' ? fromSource : null
  const colCount = stageGroups.length

  return (
    <div
      className="wf-page"
      data-testid="workflow-dataflow-page"
      data-flow-id={workflow.id}
      data-view-mode={viewMode}
    >
      <main className="wf-main">
        {/* 顶栏：左侧工作流标题 + 涉及应用徽章 + 全览/聚焦切换 | 右侧 5 岗位切换 + 重置 + 返回 */}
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
            <Button variant="secondary" onClick={handleToggleViewMode}>
              {viewMode === 'focus' ? (colCount === 5 ? '五列平铺' : '全列平铺') : '单阶段聚焦'}
            </Button>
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

        {/* 次行图例与快捷键微条 */}
        <div className="wf-legend-bar" aria-label="权限与状态图例">
          <div className="wf-legend-items">
            {hasSupportNodes ? (
              <>
                <span className="wf-legend-item wf-legend-item--support">
                  <span className="wf-legend-dash" aria-hidden="true" />
                  <span>资料底座 / 只读投影</span>
                </span>
                <span className="wf-legend-sep" aria-hidden="true">·</span>
              </>
            ) : null}
            <span className="wf-legend-item wf-legend-item--operate">● 本岗操作</span>
            <span className="wf-legend-sep" aria-hidden="true">·</span>
            <span className="wf-legend-item wf-legend-item--readonly">◐ 协同只读</span>
            <span className="wf-legend-sep" aria-hidden="true">·</span>
            <span className="wf-legend-item wf-legend-item--masked">
              <Lock size={11} aria-hidden="true" />
              <span>零金额隔离 / 无权限</span>
            </span>
          </div>

          <div className="wf-legend-meta">
            {chain.topic5.isAnyLockActive ? (
              <span className="wf-legend-status wf-legend-status--danger" data-testid="workflow-lock-banner">
                财务反锁已激活（{chain.topic5.activeLockSources.length}锁）
              </span>
            ) : isModified ? (
              <span className="wf-legend-status wf-legend-status--brand">
                试算参数已联动
              </span>
            ) : null}
            <span className="wf-legend-kbd-hint">
              键 <kbd className="wf-kbd">1</kbd>–<kbd className="wf-kbd">{colCount}</kbd> 聚焦阶段 ·{' '}
              <kbd className="wf-kbd">Esc</kbd> 全览
            </span>
          </div>
        </div>

        {/* 阶段列全览 ⇄ 单阶段原位聚焦展开画板（零右抽屉遮挡） */}
        <section
          className="wf-board"
          data-testid="workflow-stage-board"
          data-mode={viewMode}
          data-cols={colCount}
          data-focused-col={focusedCol ?? undefined}
          aria-label={`${workflow.title}阶段列视图`}
        >
          {stageGroups.map((group) => {
            const isFocusedCol = viewMode === 'focus' && focusedCol === group.stage.col
            const isCondensedRail = viewMode === 'focus' && !isFocusedCol

            return (
              <section
                key={group.stage.col}
                className="wf-stage-col"
                data-testid="workflow-stage-col"
                data-stage-col={group.stage.col}
                data-active={isFocusedCol ? 'true' : 'false'}
                data-condensed={isCondensedRail ? 'true' : undefined}
                data-has-lock={group.hasLockedNode ? 'true' : undefined}
              >
                <button
                  type="button"
                  className="wf-stage-col__hdr"
                  aria-expanded={isFocusedCol}
                  title={isFocusedCol ? '点击切换全列平铺' : `点击聚焦 ${group.stage.label}`}
                  onClick={() => {
                    if (isFocusedCol) handleExitFocus()
                    else handleFocusStage(group.stage.col)
                  }}
                >
                  {isCondensedRail ? (
                    <span className="wf-stage-col__rail-hdr">
                      <span className="wf-stage-col__rail-top">
                        <span className="wf-stage-num">{group.stageNo}</span>
                        <span
                          className={`wf-stage-col__action${group.hasLockedNode ? ' wf-stage-col__action--danger' : ''}`}
                        >
                          {group.hasLockedNode ? '已反锁' : `${group.nodes.length} 模块`}
                        </span>
                      </span>
                      <span className="wf-stage-col__name">{group.stageName}</span>
                    </span>
                  ) : (
                    <>
                      <span className="wf-stage-col__title">
                        <span className="wf-stage-num">{group.stageNo}</span>
                        <span className="wf-stage-col__name">{group.stageName}</span>
                        {isFocusedCol ? (
                          <span className="wf-stage-focus-badge">
                            全阶段展开 · {group.nodes.length} 模块
                          </span>
                        ) : null}
                      </span>
                      {isFocusedCol ? (
                        <span className="wf-stage-col__action wf-stage-col__action--brand">
                          {colCount === 5 ? '五列平铺 (Esc)' : '全列平铺 (Esc)'}
                        </span>
                      ) : (
                        <span
                          className={`wf-stage-col__action${group.hasLockedNode ? ' wf-stage-col__action--danger' : ''}`}
                        >
                          {group.hasLockedNode ? '已反锁' : '聚焦 ↗'}
                        </span>
                      )}
                    </>
                  )}
                </button>

                <div
                  className="wf-stage-col__body"
                  onClick={
                    isCondensedRail
                      ? () => handleFocusStage(group.stage.col)
                      : undefined
                  }
                >
                  {viewMode === 'overview' ? (
                    group.nodes.map((node) => {
                      const highlighted = Boolean(
                        hasHoverSpotlight && hoverSubgraph.nodeIds.has(node.id),
                      )
                      const dimmed = hasHoverSpotlight && !highlighted
                      return (
                        <FlowNodeCard
                          key={node.id}
                          node={node}
                          roleLens={roleLens}
                          highlighted={highlighted}
                          dimmed={dimmed}
                          onSelect={handleSelectNode}
                          onHoverChange={setHoveredNodeId}
                        />
                      )
                    })
                  ) : isCondensedRail ? (
                    group.nodes.map((node) => {
                      const connected = focusedStageConnectedIds.has(node.id)
                      return (
                        <FlowNodeRailCard
                          key={node.id}
                          node={node}
                          roleLens={roleLens}
                          connected={connected}
                          onSelect={handleSelectNode}
                        />
                      )
                    })
                  ) : (
                    <div className="wf-focus-stage-wrap">
                      {group.nodes.map((node, nodeIdx) => {
                        const nodeSubgraph = computeReachableSubgraph(node.id, workflow.edges)
                        return (
                          <FlowNodeInspector
                            key={node.id}
                            node={node}
                            allNodes={nodes}
                            directUpstream={nodeSubgraph.directUpstream}
                            directDownstream={nodeSubgraph.directDownstream}
                            roleLens={roleLens}
                            state={sandboxState}
                            chain={chain}
                            previousChain={previousChain}
                            changeTick={changeTick}
                            activePresetId={
                              activePresetByEngineNode[node.engineNodeKey] ?? null
                            }
                            isPrimaryFocused={selectedNode?.id === node.id}
                            showBackOverview={nodeIdx === group.nodes.length - 1}
                            authorizedApps={authorizedApps}
                            currentApp={effectiveCurrentApp}
                            onBackOverview={handleExitFocus}
                            onSelectNode={handleSelectNode}
                            onApplyPreset={(preset) => handleApplyPreset(node.engineNodeKey, preset)}
                            onUpdateState={(updater) =>
                              commitStateUpdate(updater, node.engineNodeKey, null)
                            }
                          />
                        )
                      })}
                    </div>
                  )}
                </div>
              </section>
            )
          })}
        </section>
      </main>
    </div>
  )
}
