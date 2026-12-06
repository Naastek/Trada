import { useMemo, useState } from 'react'
import {
  ArrowLeft,
  Building2,
  ClipboardCheck,
  Coins,
  ExternalLink,
  FileSpreadsheet,
  GitBranch,
  Globe,
  Lock,
  Maximize2,
  RotateCcw,
  Truck,
} from 'lucide-react'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { StatusBadge } from '@trada/ui/states'
import {
  buildOverviewNodes,
  createDefaultSandboxState,
} from '../sandboxEngine'
import { SANDBOX_TOPIC_META } from '../sandboxLinks'
import type {
  LineageNodeData,
  SandboxRoleFilter,
  SandboxState,
  SandboxTopicId,
} from '../types'
import { LineageNodeCard } from './LineageNodeCard'
import { Topic1ContractsView, Topic2FulfillmentView, Topic3CostsView } from './TopicViewsCore'
import { Topic4InvoiceDualView, Topic5SettlementDualView, Topic6MarginView } from './TopicViewsFinance'
import '../styles.css'

export interface TradeLineageSandboxProps {
  mode: 'embedded' | 'fullscreen'
  topic: SandboxTopicId
  onTopicChange: (topic: SandboxTopicId) => void
  onExpandFullscreen?: (topic: SandboxTopicId) => void
  onReturnToOverview?: () => void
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
  onExpandFullscreen,
  onReturnToOverview,
}: TradeLineageSandboxProps) {
  const [roleFilter, setRoleFilter] = useState<SandboxRoleFilter>('all')
  const [sandboxState, setSandboxState] = useState<SandboxState>(createDefaultSandboxState)
  const overviewNodes = useMemo(() => buildOverviewNodes(sandboxState), [sandboxState])
  const [selectedNodeByTopic, setSelectedNodeByTopic] = useState<Partial<Record<SandboxTopicId, LineageNodeData>>>({})

  const defaultNodeForTopic = useMemo(() => {
    if (topic === 'overview') return overviewNodes[2] ?? overviewNodes[0]!
    return overviewNodes.find((n) => n.topicId === topic) ?? overviewNodes[0]!
  }, [overviewNodes, topic])

  const activeSelectedNode = selectedNodeByTopic[topic] ?? defaultNodeForTopic
  const setSelectedNode = (node: LineageNodeData) => {
    setSelectedNodeByTopic((prev) => ({ ...prev, [topic]: node }))
  }
  const activeTopicMeta = SANDBOX_TOPIC_META.find((item) => item.id === topic) ?? SANDBOX_TOPIC_META[0]!

  const handleReset = () => {
    const fresh = createDefaultSandboxState()
    setSandboxState(fresh)
    setRoleFilter('all')
    setSelectedNodeByTopic({})
  }

  const folioNodes = overviewNodes.filter((n) => n.app === 'folio')
  const pactaNodes = overviewNodes.filter((n) => n.app === 'pacta')
  const richerNodes = overviewNodes.filter((n) => n.app === 'richer')

  const isNodeDimmed = (node: LineageNodeData): boolean => {
    if (roleFilter === 'all') return false
    return !node.roles?.includes(roleFilter)
  }

  const overviewDisplayMode = roleFilter === 'sales' || roleFilter === 'assistant' ? 'zero-amount' : 'full'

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
                <GitBranch size={16} />
              </span>
              <div className="tl-sandbox-brand__copy">
                <strong>Trada · 业财流程与扣减沙盘</strong>
                <span>Folio × Pacta × Richer · 纯前端 1:1 现网算式推演</span>
              </div>
            </div>
            <div className="tl-sandbox-topbar__actions">
              <span className="tl-case-pill">贯通主线：安佳黄油一采两销跨月案</span>
              <Button
                icon={<RotateCcw size={14} aria-hidden="true" />}
                variant="secondary"
                onClick={handleReset}
              >
                重置推演数据
              </Button>
              {onReturnToOverview ? (
                <Button
                  icon={<ArrowLeft size={14} aria-hidden="true" />}
                  variant="secondary"
                  onClick={onReturnToOverview}
                >
                  返回所有应用
                </Button>
              ) : null}
            </div>
          </div>
        </header>
      ) : null}

      <div className="tl-sandbox-body">
        <div className="tl-topic-bar">
          <div className="tl-topic-tabs" role="tablist" aria-label="业财扣减沙盘专题导航">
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

          <div className="tl-sandbox-topbar__actions">
            {mode === 'embedded' ? (
              <>
                <Button
                  icon={<RotateCcw size={14} aria-hidden="true" />}
                  variant="secondary"
                  onClick={handleReset}
                >
                  重置
                </Button>
                {onExpandFullscreen ? (
                  <Button
                    icon={<Maximize2 size={14} aria-hidden="true" />}
                    variant="primary"
                    onClick={() => onExpandFullscreen(topic)}
                  >
                    全屏展开沙盘
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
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
          ) : (
            <div className="tl-seven-legend" aria-label="七维语义图例">
              <span className="tl-seven-legend__item"><Building2 size={12} aria-hidden="true" /> 约</span>
              <span className="tl-seven-legend__item"><Truck size={12} aria-hidden="true" /> 货/单</span>
              <span className="tl-seven-legend__item"><Coins size={12} aria-hidden="true" /> 费</span>
              <span className="tl-seven-legend__item"><FileSpreadsheet size={12} aria-hidden="true" /> 票</span>
              <span className="tl-seven-legend__item"><ClipboardCheck size={12} aria-hidden="true" /> 账</span>
              <span className="tl-seven-legend__item"><Lock size={12} aria-hidden="true" /> 锁</span>
              <span className="tl-seven-legend__item"><Globe size={12} aria-hidden="true" /> 异币/空</span>
            </div>
          )}
        </div>

        {topic === 'overview' ? (
          <div className="tl-lanes" role="region" aria-label="Folio Pacta Richer 三泳道业财总览">
            <section className="tl-lane" aria-label="泳道 1 Folio 资料底座">
              <div className="tl-lane__head">
                <div className="tl-lane__label">
                  <span className="tl-app-tag tl-app-tag--folio">Folio</span>
                  <strong>泳道 1 · 资料底座（唯一主数据与底层合同源）</strong>
                  <span>首次引用即留版本快照 · 库存仓与客户地点物理隔离</span>
                </div>
                <StatusBadge tone="neutral">Core PG: folio.*</StatusBadge>
              </div>
              <div className="tl-lane__cards">
                {folioNodes.map((node) => (
                  <LineageNodeCard
                    key={node.id}
                    node={node}
                    mode={overviewDisplayMode}
                    selected={activeSelectedNode.id === node.id}
                    dimmed={isNodeDimmed(node)}
                    onSelect={setSelectedNode}
                    onOpenTopic={(t) => onTopicChange(t)}
                  />
                ))}
              </div>
            </section>

            <section className="tl-lane" aria-label="泳道 2 Pacta 合同履约">
              <div className="tl-lane__head">
                <div className="tl-lane__label">
                  <span className="tl-app-tag tl-app-tag--pacta">Pacta</span>
                  <strong>泳道 2 · 合同履约工作台（业务员 100% 闭环）</strong>
                  <span>零单价 / 零总额 / 零毛利泄露 · 仅回显零金额财务微状态</span>
                </div>
                <StatusBadge tone="info">Core PG: pacta.*</StatusBadge>
              </div>
              <div className="tl-lane__cards">
                {pactaNodes.map((node) => (
                  <LineageNodeCard
                    key={node.id}
                    node={node}
                    mode={overviewDisplayMode}
                    selected={activeSelectedNode.id === node.id}
                    dimmed={isNodeDimmed(node)}
                    onSelect={setSelectedNode}
                    onOpenTopic={(t) => onTopicChange(t)}
                  />
                ))}
              </div>
            </section>

            <section className="tl-lane" aria-label="泳道 3 Richer 管理会计">
              <div className="tl-lane__head">
                <div className="tl-lane__label">
                  <span className="tl-app-tag tl-app-tag--richer">Richer</span>
                  <strong>泳道 3 · 管理会计与贸易 BI（含税账本与 5 类锁账护栏）</strong>
                  <span>多对多拆票 · 跨合同打包对账 · 分币种三层毛利</span>
                </div>
                <StatusBadge tone="warning">Core PG: public.*</StatusBadge>
              </div>
              <div className="tl-lane__cards">
                {richerNodes.map((node) => (
                  <LineageNodeCard
                    key={node.id}
                    node={node}
                    mode={overviewDisplayMode}
                    selected={activeSelectedNode.id === node.id}
                    dimmed={isNodeDimmed(node)}
                    onSelect={setSelectedNode}
                    onOpenTopic={(t) => onTopicChange(t)}
                  />
                ))}
              </div>
            </section>
          </div>
        ) : null}

        {topic === '1' ? (
          <Topic1ContractsView
            state={sandboxState.topic1}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onChange={(patch) =>
              setSandboxState((prev) => ({ ...prev, topic1: { ...prev.topic1, ...patch } }))
            }
          />
        ) : null}

        {topic === '2' ? (
          <Topic2FulfillmentView
            state={sandboxState.topic2}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onChange={(patch) =>
              setSandboxState((prev) => ({ ...prev, topic2: { ...prev.topic2, ...patch } }))
            }
          />
        ) : null}

        {topic === '3' ? (
          <Topic3CostsView
            state={sandboxState.topic3}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onChange={(patch) =>
              setSandboxState((prev) => ({ ...prev, topic3: { ...prev.topic3, ...patch } }))
            }
          />
        ) : null}

        {topic === '4' ? (
          <Topic4InvoiceDualView
            state={sandboxState.topic4}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onChange={(patch) =>
              setSandboxState((prev) => ({ ...prev, topic4: { ...prev.topic4, ...patch } }))
            }
          />
        ) : null}

        {topic === '5' ? (
          <Topic5SettlementDualView
            state={sandboxState.topic5}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onChange={(patch) =>
              setSandboxState((prev) => ({ ...prev, topic5: { ...prev.topic5, ...patch } }))
            }
          />
        ) : null}

        {topic === '6' ? (
          <Topic6MarginView
            state={sandboxState.topic6}
            selectedNodeId={activeSelectedNode.id}
            onSelectNode={setSelectedNode}
            onChange={(patch) =>
              setSandboxState((prev) => ({ ...prev, topic6: { ...prev.topic6, ...patch } }))
            }
          />
        ) : null}

        {/* Persistent bottom live-location bar */}
        <footer className="tl-live-bar" aria-label="当前节点现网落点指引">
          <div className="tl-live-bar__meta">
            <span className={`tl-app-tag tl-app-tag--${activeSelectedNode.liveLocation.app}`}>
              {activeSelectedNode.liveLocation.appLabel}
            </span>
            <strong>{activeSelectedNode.title}（{activeSelectedNode.code}）</strong>
            <span>现网落点：{activeSelectedNode.liveLocation.pagePath}</span>
            <code className="tl-live-bar__tables">{activeSelectedNode.liveLocation.physicalTables}</code>
          </div>
          <a
            className="tl-live-bar__link"
            href={activeSelectedNode.liveLocation.href}
            rel="noopener noreferrer"
            target="_blank"
          >
            <span>前往对应页面</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        </footer>
      </div>
    </div>
  )
}
