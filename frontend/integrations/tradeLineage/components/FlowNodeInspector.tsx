import { useEffect, useState } from 'react'
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, CheckCircle2, Lock } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { NumericField } from '@trada/ui/form'
import { formatMoney, formatPercent, formatQuantity, MISSING_VALUE } from '@trada/ui/format'
import { CollapsiblePanel } from '@trada/ui/surfaces'
import {
  BASE_CONTRACT_ONLY_COST_CNY,
  CASE_MASTER_DATA,
  INVOICE_RETURN_REASON_LABELS,
  type SandboxChainResult,
} from '../sandboxEngine'
import { NODE_SCENARIO_PRESETS } from '../sandboxPresets'
import type {
  FlowNodeId,
  NodeScenarioPreset,
  SandboxModuleKey,
  SandboxSourceApp,
  SandboxState,
  WorkflowNodeData,
  WorkflowRoleLens,
} from '../types'
import { resolveNodeRoleView } from '../nodePresentation'
import { DeltaPill, EquationSlip, WorkspaceActionList, type EquationSlipItem } from './SandboxPrimitives'

export interface FlowNodeInspectorProps {
  node: WorkflowNodeData
  allNodes: readonly WorkflowNodeData[]
  directUpstream: readonly FlowNodeId[]
  directDownstream: readonly FlowNodeId[]
  roleLens: WorkflowRoleLens
  state: SandboxState
  chain: SandboxChainResult
  previousChain: SandboxChainResult | null
  changeTick: number
  activePresetId: string | null
  isPrimaryFocused?: boolean
  showBackOverview?: boolean
  authorizedApps?: ReadonlySet<SandboxModuleKey> | null
  currentApp?: SandboxSourceApp | null
  onBackOverview: () => void
  onSelectNode: (nodeId: FlowNodeId) => void
  onApplyPreset: (preset: NodeScenarioPreset) => void
  onUpdateState: (updater: (prev: SandboxState) => SandboxState) => void
}

const INSPECTOR_ROLE_OPTIONS: ReadonlyArray<{ value: WorkflowRoleLens; label: string }> = [
  { value: 'all', label: '全部岗位' },
  { value: 'sales', label: '业务员' },
  { value: 'supply', label: '计划供应链' },
  { value: 'logistics', label: '制单物流' },
  { value: 'finance', label: '财务' },
]

function parsePositiveNumber(raw: string, fallback: number): number {
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

function formatCnyOrMissing(value: number | null): string {
  return value === null ? MISSING_VALUE : formatMoney(value, { currency: 'CNY' })
}

function formatTons(value: number | null): string {
  return value === null ? MISSING_VALUE : formatQuantity(value, { scale: 3, trimZeros: true, unit: '吨' })
}

function formatCartons(value: number | null): string {
  return value === null ? MISSING_VALUE : `${Math.round(value)} 箱`
}

export function FlowNodeInspector({
  node,
  allNodes,
  directUpstream,
  directDownstream,
  roleLens,
  state,
  chain,
  previousChain,
  changeTick,
  activePresetId,
  isPrimaryFocused = true,
  showBackOverview = true,
  authorizedApps = null,
  currentApp = null,
  onBackOverview,
  onSelectNode,
  onApplyPreset,
  onUpdateState,
}: FlowNodeInspectorProps) {
  const [inspectLens, setInspectLens] = useState<WorkflowRoleLens>(roleLens)

  useEffect(() => {
    setInspectLens(roleLens)
  }, [roleLens, node.id])

  const nodeById = new Map(allNodes.map((n) => [n.id, n]))
  const presets = NODE_SCENARIO_PRESETS[node.engineNodeKey] ?? []
  const roleView = resolveNodeRoleView(node, roleLens)

  const activeVisibility =
    inspectLens === 'all' ? node.allPerspective : node.perspectives[inspectLens]

  const renderAlgorithmBody = (activeNode: WorkflowNodeData) => {
    const { planAmplify: pa, topic1: t1, topic2: t2, topic3: t3, topic4: t4, topic5: t5, topic6: t6 } = chain
    const prev = previousChain

    switch (activeNode.engineNodeKey) {
      case 'N1': {
        const presentApps = new Set(allNodes.map((item) => item.appKey))
        const downstreamTargets = [
          presentApps.has('pacta') ? 'Pacta 合同订单' : null,
          presentApps.has('stoka') ? 'Stoka 库存计划' : null,
          presentApps.has('richer') ? 'Richer 财务核算' : null,
        ].filter(Boolean)
        return (
          <EquationSlip
            title="基础资料写入与全站读取规则"
            inlineSummary="统一写入维护 · 下游只读引用"
            items={[
              {
                id: 'n1-write',
                operator: '写',
                label: '新增与维护基础资料',
                value: '客户/供应商、我方公司、产品规格、仓库与收货地址',
              },
              {
                id: 'n1-own',
                operator: '签',
                label: '签约与开票绑定具体公司（不绑集团统称）',
                value: `${CASE_MASTER_DATA.ownEntity.name} ⇄ ${CASE_MASTER_DATA.customerAlpha.name}`,
              },
              { id: 'n1-spec', operator: '×', label: '统一产品包装规格折算', value: '25 公斤/箱 · 40 箱 = 1 吨' },
              {
                id: 'n1-wh',
                operator: '仓',
                label: '库存仓库与客户收货地址隔离',
                value: `${CASE_MASTER_DATA.inventoryWarehouse} ≠ 客户收货地址`,
              },
              {
                id: 'n1-read',
                operator: '读',
                label: '向下游统一提供只读资料',
                value:
                  downstreamTargets.length > 0
                    ? downstreamTargets.join(' · ')
                    : '下游合同、计划与财务单据',
                isResult: true,
              },
            ]}
          />
        )
      }

      case 'N2':
        return (
          <EquationSlip
            title="读取订单自动扣计划与补采缺口（纯物理吨数）"
            inlineSummary="只读 Folio 与 Pacta · 不反向写入"
            items={[
              {
                id: 'n2-amp',
                operator: '×',
                label: `客户计划 ${pa.baseDemandTons} 吨 × 放大 ${pa.amplifyFactor} 倍`,
                value: formatTons(pa.amplifiedDemandTons),
                delta: (
                  <DeltaPill
                    before={prev?.planAmplify.amplifiedDemandTons}
                    after={pa.amplifiedDemandTons}
                    formatValue={formatTons}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'n2-proj',
                operator: '-',
                label: '读取 Pacta 已发运订单（自动扣减计划）',
                value: formatTons(pa.pactaProjectedOrderTons),
                delta: (
                  <DeltaPill
                    before={prev?.planAmplify.pactaProjectedOrderTons}
                    after={pa.pactaProjectedOrderTons}
                    formatValue={formatTons}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'n2-rem',
                operator: '余',
                label: '扣减后剩余待发客户计划（下限 0）',
                value: formatTons(pa.remainingPlanTons),
                delta: (
                  <DeltaPill
                    before={prev?.planAmplify.remainingPlanTons}
                    after={pa.remainingPlanTons}
                    formatValue={formatTons}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'n2-sup',
                operator: '-',
                label: `当前供给（物理库存 ${pa.warehouseStockTons} 吨 + 按周船期 ${pa.inTransitTons} 吨）`,
                value: formatTons(pa.availableSupplyTons),
              },
              {
                id: 'n2-gap',
                operator: '=',
                label: '建议补采缺口（纯物理吨数，无单价列）',
                value: formatTons(pa.netShortfallTons),
                tone: pa.netShortfallTons > 30 ? 'warning' : 'ok',
                isResult: true,
                delta: (
                  <DeltaPill
                    before={prev?.planAmplify.netShortfallTons}
                    after={pa.netShortfallTons}
                    formatValue={formatTons}
                    changeTick={changeTick}
                  />
                ),
              },
            ]}
          />
        )

      case 'N4':
        return (
          <>
            {t1.directOrderBlockedReason ? (
              <div className="wf-alert wf-alert--danger" role="alert">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{t1.directOrderBlockedReason}</span>
              </div>
            ) : null}
            <EquationSlip
              title="框架额度池与补充协议隔离算式"
              inlineSummary={state.topic1.addendumMode === 'incremental' ? '增量追加 +20 吨' : '调价不重复算量'}
              items={[
                { id: 'n4-fw', operator: '池', label: '年度框架总合同（禁直提）', value: formatTons(t1.frameworkAgreedTons) },
                {
                  id: 'n4-alloc',
                  operator: '-',
                  label: state.topic1.addendumMode === 'incremental' ? '已拆子合同 + 增量协议 20 吨' : '已拆子合同（排除调价协议）',
                  value: formatTons(t1.frameworkAllocatedTons),
                },
                {
                  id: 'n4-rem',
                  operator: '=',
                  label: '框架剩余可拆额度',
                  value: formatTons(t1.frameworkRemainingTons),
                  delta: (
                    <DeltaPill
                      before={prev?.topic1.frameworkRemainingTons}
                      after={t1.frameworkRemainingTons}
                      formatValue={formatTons}
                      changeTick={changeTick}
                    />
                  ),
                },
                {
                  id: 'n4-transit',
                  operator: '冻',
                  label: '在途批次单价 / 锁账批次单价',
                  value: `${formatMoney(t1.saleAlphaInTransitPriceCny, { currency: 'CNY', scale: 0 })} / ${formatMoney(t1.saleAlphaLockedBatchPriceCny, { currency: 'CNY', scale: 0 })}`,
                },
                {
                  id: 'n4-pur',
                  operator: '=',
                  label: '上游采购主合同剩余额度',
                  value: formatTons(t1.purchaseRemainingTons),
                  isResult: true,
                  delta: (
                    <DeltaPill
                      before={prev?.topic1.purchaseRemainingTons}
                      after={t1.purchaseRemainingTons}
                      formatValue={formatTons}
                      changeTick={changeTick}
                    />
                  ),
                },
              ]}
            />
          </>
        )

      case 'N5':
        return (
          <>
            {t1.mwacUnitCostCny === null && state.topic1.supplyMode === 'warehouse_pool_mwac' ? (
              <div className="wf-alert wf-alert--danger" role="alert">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>混放冷库含未定价入库：采购单价与下游毛利熔断显 {MISSING_VALUE}，绝不补 0。</span>
              </div>
            ) : null}
            <EquationSlip
              title="整箱顺延与三类供货成本溯源"
              inlineSummary="主合同剩 25.012 吨 → 向下取整 1,000 箱"
              items={[
                {
                  id: 'n5-base',
                  operator: '1',
                  label: `主合同承接（留 ${t1.splitPreview.residualTailKg} 公斤尾差）`,
                  value: formatCartons(t1.splitPreview.allocatedOnBaseCartons),
                },
                {
                  id: 'n5-spill',
                  operator: '+',
                  label: '超额自动顺延至增量协议',
                  value: formatCartons(t1.splitPreview.spilledToAddendumCartons),
                  tone: t1.splitPreview.spilledToAddendumCartons > 0 ? 'warning' : 'muted',
                  delta: (
                    <DeltaPill
                      before={prev?.topic1.splitPreview.spilledToAddendumCartons}
                      after={t1.splitPreview.spilledToAddendumCartons}
                      formatValue={formatCartons}
                      changeTick={changeTick}
                    />
                  ),
                },
                {
                  id: 'n5-deduct',
                  operator: '扣',
                  label: state.topic1.supplyMode === 'inventory_cost_trace' ? '备库出货（不重复扣采购额）' : '本单扣减采购合同量',
                  value: formatTons(t1.purchaseCurrentOrderTons),
                  delta: (
                    <DeltaPill
                      before={prev?.topic1.purchaseCurrentOrderTons}
                      after={t1.purchaseCurrentOrderTons}
                      formatValue={formatTons}
                      changeTick={changeTick}
                    />
                  ),
                },
                {
                  id: 'n5-cost',
                  operator: '=',
                  label: '溯源采购成本单价',
                  value: formatCnyOrMissing(t1.resolvedPurchaseUnitPriceCny),
                  tone: t1.resolvedPurchaseUnitPriceCny === null ? 'danger' : 'ok',
                  isResult: true,
                  delta: (
                    <DeltaPill
                      before={prev?.topic1.resolvedPurchaseUnitPriceCny}
                      after={t1.resolvedPurchaseUnitPriceCny}
                      formatValue={formatCnyOrMissing}
                      changeTick={changeTick}
                    />
                  ),
                },
              ]}
            />
          </>
        )

      case 'N6':
        return (
          <EquationSlip
            title="同源双单冻结快照与脱敏对照"
            inlineSummary={t2.financialRowsActive ? '已出单快照冻结' : '已作废/防复活保护'}
            items={[
              {
                id: 'n6-buyer',
                operator: '冻',
                label: `主档现名 ${t2.liveFolioBuyerName} → 单据冻结`,
                value: t2.frozenBuyerName,
              },
              {
                id: 'n6-price',
                operator: '冻',
                label: `父合同现价 ${formatMoney(t2.liveParentSaleUnitPriceCny, { currency: 'CNY', scale: 0 })} → 冻结`,
                value: formatMoney(t2.frozenSaleUnitPriceCny, { currency: 'CNY', scale: 0 }),
              },
              { id: 'n6-pick', operator: '提', label: '提货委托书司机证件', value: t2.pickupSheetDriverIdDisplay },
              { id: 'n6-deliv', operator: '送', label: '送货单司机证件（自动脱敏）', value: t2.deliverySheetDriverIdDisplay },
              {
                id: 'n6-life',
                operator: '态',
                label: '财务明细生效态',
                value: t2.financialRowsActive ? '正常生效' : '已停用（防回收站复活）',
                tone: t2.financialRowsActive ? 'ok' : 'danger',
                isResult: true,
              },
            ]}
          />
        )

      case 'N7':
        return (
          <EquationSlip
            title="实收与少收处置（好货退采销 vs 途损锁采）"
            inlineSummary={`实提 ${t2.dispatchedCartons} 箱 · 实收 ${t2.receivedCartons} 箱`}
            items={[
              {
                id: 'n7-sale',
                operator: '销',
                label: '销售合同扣减 / 退回',
                value: `${t2.saleContractDeductedCartons} 箱 / 退 ${t2.saleContractRestoredCartons} 箱`,
                delta: (
                  <DeltaPill
                    before={prev?.topic2.saleContractDeductedCartons}
                    after={t2.saleContractDeductedCartons}
                    formatValue={formatCartons}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'n7-pur',
                operator: '采',
                label: state.topic2.returnDisposition === 'damaged_loss' ? '采购扣减（在途货损锁实提）' : '采购扣减 / 退回',
                value: `${t2.purchaseContractDeductedCartons} 箱 / 退 ${t2.purchaseContractRestoredCartons} 箱`,
                tone: state.topic2.returnDisposition === 'damaged_loss' && t2.shortageCartons > 0 ? 'warning' : 'default',
                delta: (
                  <DeltaPill
                    before={prev?.topic2.purchaseContractDeductedCartons}
                    after={t2.purchaseContractDeductedCartons}
                    formatValue={formatCartons}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'n7-loss',
                operator: '损',
                label: `途损成本 - 赔付 ${formatMoney(t2.damageClaimOffsetCny, { currency: 'CNY', scale: 0 })}`,
                value: formatCnyOrMissing(t2.unrecoveredDamageLossCny),
                tone: t2.unrecoveredDamageLossCny === null || t2.unrecoveredDamageLossCny > 0 ? 'danger' : 'muted',
              },
              {
                id: 'n7-rev',
                operator: '=',
                label: '下游实收权重与营收',
                value: `${formatTons(t2.receivedTons)} · ${formatMoney(t2.saleRevenueCny, { currency: 'CNY' })}`,
                isResult: true,
                delta: (
                  <DeltaPill
                    before={prev?.topic2.saleRevenueCny}
                    after={t2.saleRevenueCny}
                    formatValue={formatCnyOrMissing}
                    formatDelta={(diff) => `${diff > 0 ? '+' : ''}${formatMoney(diff, { currency: 'CNY', scale: 0 })}`}
                    changeTick={changeTick}
                  />
                ),
              },
            ]}
          />
        )

      case 'N8': {
        const rows = t3.ledgerRows
        return (
          <>
            <EquationSlip
              title="表外切分 · 按实收吨位分摊到分与跨月追平"
              inlineSummary={t3.headerScopeSummary}
              items={[
                { id: 'n8-gross', operator: '整', label: `整车预估${t3.costTypeLabel}`, value: formatMoney(t3.grossEstimateCny, { currency: 'CNY' }) },
                { id: 'n8-ext', operator: '-', label: `切出表外拼车（${t3.externalTons} 吨）`, value: formatMoney(t3.externalSharedCny, { currency: 'CNY' }) },
                {
                  id: 'n8-apr',
                  operator: '4月',
                  label: state.topic3.aprilLocked ? '4 月快照（已锁月不倒改）' : '4 月本单分摊',
                  value: formatMoney(t3.alphaOrderAprilCostCny, { currency: 'CNY' }),
                },
                ...(t3.totalMayCrossMonthDeltaCny !== 0
                  ? [
                      {
                        id: 'n8-may',
                        operator: 'Δ',
                        label: '5 月跨月追平差额（本单 / 整车）',
                        value: `${formatMoney(t3.alphaOrderMayDeltaCny, { currency: 'CNY' })} / ${formatMoney(t3.totalMayCrossMonthDeltaCny, { currency: 'CNY' })}`,
                        tone: 'warning' as const,
                      },
                    ]
                  : []),
                {
                  id: 'n8-final',
                  operator: '=',
                  label: state.topic3.allocationScope === 'contract_only' ? '仅挂合同层（不拆进单笔）' : '全周期本单有效分摊',
                  value:
                    state.topic3.allocationScope === 'contract_only'
                      ? formatMoney(t3.companyEffectiveCny, { currency: 'CNY' })
                      : formatMoney(t3.alphaOrderFullCycleCostCny, { currency: 'CNY' }),
                  isResult: true,
                  delta: (
                    <DeltaPill
                      before={prev?.topic3.alphaOrderFullCycleCostCny}
                      after={t3.alphaOrderFullCycleCostCny}
                      formatValue={formatCnyOrMissing}
                      changeTick={changeTick}
                    />
                  ),
                },
              ]}
            />
            {rows.length > 0 ? (
              <table className="wf-mini-table" aria-label="同车订单整分分摊明细">
                <thead>
                  <tr>
                    <th scope="col">订单</th>
                    <th scope="col" className="wf-num">实收吨位</th>
                    <th scope="col" className="wf-num">全周期分摊</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.lineKey}>
                      <td>
                        {r.orderCode}
                        {r.gotRemainderCent ? <span className="wf-cent-badge">+0.01</span> : null}
                      </td>
                      <td className="wf-num">{formatQuantity(r.weightTons, { scale: 3, trimZeros: true, unit: '吨' })}</td>
                      <td className="wf-num">{formatMoney(r.fullCycleTotalCny, { currency: 'CNY' })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </>
        )
      }

      case 'N9':
        return (
          <>
            {t4.pactaZeroAmountStatus.returnCodeMessage ? (
              <div className="wf-alert wf-alert--warning" role="alert">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{t4.pactaZeroAmountStatus.returnCodeMessage}</span>
              </div>
            ) : null}
            <EquationSlip
              title="业务零金额交票 · 仅 8 项票头与进度"
              inlineSummary="原件仅提交人本人可见"
              items={[
                { id: 'n9-no', operator: '票', label: '发票代码 / 号码', value: '3100241130 / ...892145' },
                { id: 'n9-parties', operator: '方', label: '销方 → 购方（含税号）', value: '广荟食品 → 华东烘焙' },
                { id: 'n9-amt', operator: '锁', label: '金额 / 税额 / 单价列', value: '物理零金额隔离', tone: 'muted' },
                {
                  id: 'n9-st',
                  operator: '=',
                  label: '回显开票进度（本单 / 同车单）',
                  value: `${t4.pactaZeroAmountStatus.alphaInvoiceStatus} / ${t4.pactaZeroAmountStatus.betaInvoiceStatus}`,
                  isResult: true,
                },
              ]}
            />
          </>
        )

      case 'N10':
        return (
          <>
            {t4.redInvoiceBlockedReason ? (
              <div className="wf-alert wf-alert--danger" role="alert">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{t4.redInvoiceBlockedReason}</span>
              </div>
            ) : null}
            <EquationSlip
              title="蓝红票价税分离 · 多票多单交叉拆挂与红冲护底"
              inlineSummary={`已收款底线 ${formatMoney(t4.paidOnInvoiceCny, { currency: 'CNY', scale: 0 })}`}
              items={[
                { id: 'n10-gross', operator: '蓝', label: '含税蓝票总额（未税 + 税额）', value: formatMoney(t4.invoiceGrossCny, { currency: 'CNY' }) },
                { id: 'n10-red', operator: '-', label: '有效红冲金额（护底校验）', value: formatMoney(t4.redInvoiceAmountCny, { currency: 'CNY' }) },
                {
                  id: 'n10-a',
                  operator: 'A',
                  label: '拆挂演示单-A（未票余额权重）',
                  value: formatMoney(t4.allocations[0]!.allocatedInvoiceCny, { currency: 'CNY' }),
                  delta: (
                    <DeltaPill
                      before={prev?.topic4.allocations[0]?.allocatedInvoiceCny}
                      after={t4.allocations[0]!.allocatedInvoiceCny}
                      formatValue={formatCnyOrMissing}
                      changeTick={changeTick}
                    />
                  ),
                },
                { id: 'n10-b', operator: 'B', label: '拆挂演示单-B', value: formatMoney(t4.allocations[1]!.allocatedInvoiceCny, { currency: 'CNY' }) },
                {
                  id: 'n10-net',
                  operator: '=',
                  label: '有效净入账发票额',
                  value: formatMoney(t4.effectiveNetInvoiceCny, { currency: 'CNY' }),
                  isResult: true,
                  delta: (
                    <DeltaPill
                      before={prev?.topic4.effectiveNetInvoiceCny}
                      after={t4.effectiveNetInvoiceCny}
                      formatValue={formatCnyOrMissing}
                      changeTick={changeTick}
                    />
                  ),
                },
              ]}
            />
          </>
        )

      case 'N11':
        return (
          <>
            {t5.pactaActionFeedback ? (
              <div
                className={`wf-alert ${t5.pactaActionFeedback.allowed ? 'wf-alert--ok' : 'wf-alert--danger'}`}
                role="alert"
              >
                {t5.pactaActionFeedback.allowed ? (
                  <CheckCircle2 size={14} aria-hidden="true" />
                ) : (
                  <Lock size={14} aria-hidden="true" />
                )}
                <span>{t5.pactaActionFeedback.message}</span>
              </div>
            ) : null}
            <EquationSlip
              title="同币种打包对账 · 双路径封顶与 5 类反向锁"
              inlineSummary={t5.isAnyLockActive ? `已激活 ${t5.activeLockSources.length} 项财务锁` : '未锁账'}
              items={[
                { id: 'n11-stmt', operator: '账', label: `同主体同币种对账总额（${t5.includedItemsCount} 项）`, value: formatMoney(t5.statementTotalCny, { currency: 'CNY' }) },
                {
                  id: 'n11-cap',
                  operator: '顶',
                  label: state.topic5.paymentScenario === 'unbilled_then_invoiced' ? '双路径封顶（100万-已直收）' : '本次可核销上限',
                  value: formatMoney(t5.dualPathInvoiceAllocCapCny, { currency: 'CNY' }),
                },
                {
                  id: 'n11-paid',
                  operator: '-',
                  label: t5.paymentCapClamped ? '实际核销（已触发防超收截断）' : '实际核销收款',
                  value: formatMoney(t5.actualAppliedPaymentCny, { currency: 'CNY' }),
                  delta: (
                    <DeltaPill
                      before={prev?.topic5.actualAppliedPaymentCny}
                      after={t5.actualAppliedPaymentCny}
                      formatValue={formatCnyOrMissing}
                      changeTick={changeTick}
                    />
                  ),
                },
                {
                  id: 'n11-open',
                  operator: '=',
                  label: '剩余应收敞口',
                  value: formatMoney(t5.remainingReceivableCny, { currency: 'CNY' }),
                  isResult: true,
                  delta: (
                    <DeltaPill
                      before={prev?.topic5.remainingReceivableCny}
                      after={t5.remainingReceivableCny}
                      formatValue={formatCnyOrMissing}
                      changeTick={changeTick}
                    />
                  ),
                },
              ]}
            />
          </>
        )

      case 'N12': {
        const activeLayer = t6.layers.find((item) => item.layer === state.topic6.activeLayer) ?? t6.layers[1]!
        const prevActiveLayer = prev?.topic6.layers.find((item) => item.layer === activeLayer.layer)
        const items: EquationSlipItem[] = [
          { id: 'n12-rev', operator: '+', label: '含税销售营收（CNY）', value: formatMoney(activeLayer.revenueCny, { currency: 'CNY' }) },
          {
            id: 'n12-pur',
            operator: '-',
            label: '采购成本（缺价/未锁汇显 —）',
            value: formatCnyOrMissing(activeLayer.purchaseCostCny),
            tone: activeLayer.purchaseCostCny === null ? 'danger' : 'default',
          },
          { id: 'n12-ord', operator: '-', label: '按单分摊运费（仅计单笔层）', value: formatMoney(activeLayer.orderAllocatedCostCny, { currency: 'CNY' }) },
          {
            id: 'n12-con',
            operator: '-',
            label: `仅挂合同杂费（含基准 ${BASE_CONTRACT_ONLY_COST_CNY}，防双计）`,
            value: formatMoney(activeLayer.contractOnlyCostCny, { currency: 'CNY' }),
          },
          ...(activeLayer.foreignCurrencyCostUsd !== null
            ? [
                {
                  id: 'n12-usd',
                  operator: '异',
                  label: '外币费用单独分列（禁混加 CNY）',
                  value: formatMoney(activeLayer.foreignCurrencyCostUsd, { currency: 'USD' }),
                  tone: 'warning' as const,
                },
              ]
            : []),
          {
            id: 'n12-res',
            operator: '=',
            label: `${activeLayer.title}（毛利率 ${activeLayer.grossMarginRate === null ? MISSING_VALUE : formatPercent(activeLayer.grossMarginRate, { scale: 2, input: 'percent' })}）`,
            value: formatCnyOrMissing(activeLayer.grossMarginCny),
            tone: activeLayer.grossMarginCny === null ? 'danger' : 'ok',
            isResult: true,
            delta: (
              <DeltaPill
                before={prevActiveLayer?.grossMarginCny}
                after={activeLayer.grossMarginCny}
                formatValue={formatCnyOrMissing}
                changeTick={changeTick}
              />
            ),
          },
        ]

        return (
          <>
            {activeLayer.breakerReason ? (
              <div className="wf-alert wf-alert--danger" role="alert">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{activeLayer.breakerReason}</span>
              </div>
            ) : null}
            <div className="wf-layer-switch">
              <SegmentedControl<'L1' | 'L2' | 'L3'>
                ariaLabel="切换三级毛利口径"
                value={state.topic6.activeLayer}
                onChange={(layer) =>
                  onUpdateState((prevSt) => ({ ...prevSt, topic6: { ...prevSt.topic6, activeLayer: layer } }))
                }
                options={[
                  { value: 'L1', label: '签约预计（合同组）' },
                  { value: 'L2', label: '订单→归组毛利' },
                  { value: 'L3', label: '月度核实总毛利' },
                ]}
              />
            </div>
            <EquationSlip title={activeLayer.title} inlineSummary={t6.globalSummaryCurrencyMode === 'MIXED' ? '多币种分列' : '单一人民币'} items={items} />
          </>
        )
      }
    }
  }

  const renderTunerControls = (activeNode: WorkflowNodeData) => {
    switch (activeNode.engineNodeKey) {
      case 'N2':
        return (
          <div className="wf-tuner-grid">
            <NumericField
              label="基础客户需求（吨）"
              value={String(state.planAmplify.baseDemandTons)}
              min={0}
              max={500}
              step={5}
              showStepper
              onChange={(val) =>
                onUpdateState((prev) => ({
                  ...prev,
                  planAmplify: { ...prev.planAmplify, baseDemandTons: parsePositiveNumber(val, prev.planAmplify.baseDemandTons) },
                }))
              }
            />
            <NumericField
              label="计划放大系数"
              value={String(state.planAmplify.amplifyFactor)}
              min={0.5}
              max={2}
              step={0.05}
              showStepper
              onChange={(val) =>
                onUpdateState((prev) => ({
                  ...prev,
                  planAmplify: { ...prev.planAmplify, amplifyFactor: parsePositiveNumber(val, prev.planAmplify.amplifyFactor) },
                }))
              }
            />
            <NumericField
              label="船期在途（吨）"
              value={String(state.planAmplify.inTransitTons)}
              min={0}
              max={300}
              step={5}
              showStepper
              onChange={(val) =>
                onUpdateState((prev) => ({
                  ...prev,
                  planAmplify: { ...prev.planAmplify, inTransitTons: parsePositiveNumber(val, prev.planAmplify.inTransitTons) },
                }))
              }
            />
          </div>
        )

      case 'N4':
      case 'N5':
        return (
          <div className="wf-tuner-grid">
            <NumericField
              label="本单发货箱数（40箱=1吨）"
              value={String(state.topic1.orderCartons)}
              min={0}
              max={3000}
              step={40}
              integer
              showStepper
              onChange={(val) =>
                onUpdateState((prev) => ({
                  ...prev,
                  topic1: { ...prev.topic1, orderCartons: parsePositiveNumber(val, prev.topic1.orderCartons) },
                }))
              }
            />
            <div className="wf-tuner-row">
              <span className="wf-tuner-label">供货模式</span>
              <SegmentedControl<SandboxState['topic1']['supplyMode']>
                ariaLabel="供货模式"
                value={state.topic1.supplyMode}
                onChange={(supplyMode) =>
                  onUpdateState((prev) => ({ ...prev, topic1: { ...prev.topic1, supplyMode } }))
                }
                options={[
                  { value: 'direct', label: '直发扣采' },
                  { value: 'inventory_cost_trace', label: '备库出货' },
                  { value: 'warehouse_pool_mwac', label: '冷库加权均价' },
                ]}
              />
            </div>
            <div className="wf-tuner-checks">
              <Checkbox
                checked={state.topic1.enableCrossContractSplit}
                onCheckedChange={(checked) =>
                  onUpdateState((prev) => ({ ...prev, topic1: { ...prev.topic1, enableCrossContractSplit: checked } }))
                }
              >
                超额自动顺延增量协议
              </Checkbox>
              <Checkbox
                checked={state.topic1.mwacHasUnpricedInbound}
                onCheckedChange={(checked) =>
                  onUpdateState((prev) => ({ ...prev, topic1: { ...prev.topic1, mwacHasUnpricedInbound: checked } }))
                }
              >
                冷库混入未定价入库（熔断显 —）
              </Checkbox>
            </div>
          </div>
        )

      case 'N6':
      case 'N7':
        return (
          <div className="wf-tuner-grid">
            <NumericField
              label="客户少收箱数"
              value={String(state.topic2.shortageCartons)}
              min={0}
              max={state.topic1.orderCartons}
              step={10}
              integer
              showStepper
              onChange={(val) =>
                onUpdateState((prev) => ({
                  ...prev,
                  topic2: { ...prev.topic2, stage: 'received', shortageCartons: parsePositiveNumber(val, prev.topic2.shortageCartons) },
                }))
              }
            />
            <div className="wf-tuner-row">
              <span className="wf-tuner-label">退货处置</span>
              <SegmentedControl<SandboxState['topic2']['returnDisposition']>
                ariaLabel="退货处置"
                value={state.topic2.returnDisposition}
                onChange={(returnDisposition) =>
                  onUpdateState((prev) => ({ ...prev, topic2: { ...prev.topic2, returnDisposition } }))
                }
                options={[
                  { value: 'reusable', label: '好货退回' },
                  { value: 'damaged_loss', label: '在途货损' },
                ]}
              />
            </div>
            <NumericField
              label="物流赔付冲抵（CNY）"
              value={String(state.topic2.damageClaimAmountCny)}
              min={0}
              max={200000}
              step={5000}
              showStepper
              onChange={(val) =>
                onUpdateState((prev) => ({
                  ...prev,
                  topic2: { ...prev.topic2, damageClaimAmountCny: parsePositiveNumber(val, prev.topic2.damageClaimAmountCny) },
                }))
              }
            />
          </div>
        )

      case 'N8':
        return (
          <div className="wf-tuner-grid">
            <NumericField
              label="整车预估费用（CNY）"
              value={String(state.topic3.grossEstimateCny)}
              min={0}
              max={100000}
              step={500}
              showStepper
              onChange={(val) =>
                onUpdateState((prev) => ({
                  ...prev,
                  topic3: {
                    ...prev.topic3,
                    equalThreeWayTest: false,
                    grossEstimateCny: parsePositiveNumber(val, prev.topic3.grossEstimateCny),
                  },
                }))
              }
            />
            <NumericField
              label="同车表外拼车吨位（吨）"
              value={String(state.topic3.externalTons)}
              min={0}
              max={50}
              step={1}
              showStepper
              onChange={(val) =>
                onUpdateState((prev) => ({
                  ...prev,
                  topic3: {
                    ...prev.topic3,
                    equalThreeWayTest: false,
                    externalTons: parsePositiveNumber(val, prev.topic3.externalTons),
                  },
                }))
              }
            />
            <div className="wf-tuner-row">
              <span className="wf-tuner-label">挂靠层级</span>
              <SegmentedControl<SandboxState['topic3']['allocationScope']>
                ariaLabel="费用挂靠层级"
                value={state.topic3.allocationScope}
                onChange={(allocationScope) =>
                  onUpdateState((prev) => ({ ...prev, topic3: { ...prev.topic3, allocationScope } }))
                }
                options={[
                  { value: 'order_allocated', label: '按订单分摊' },
                  { value: 'contract_only', label: '仅挂合同' },
                ]}
              />
            </div>
            <div className="wf-tuner-checks">
              <Checkbox
                checked={state.topic3.aprilLocked && state.topic3.mayReconciled}
                onCheckedChange={(checked) =>
                  onUpdateState((prev) => ({
                    ...prev,
                    topic3: { ...prev.topic3, aprilLocked: checked, mayReconciled: checked },
                  }))
                }
              >
                开启 4 月锁账 + 5 月实绩跨月追平
              </Checkbox>
            </div>
          </div>
        )

      case 'N9':
      case 'N10':
        return (
          <div className="wf-tuner-grid">
            <NumericField
              label="拟红冲金额（CNY）"
              value={String(state.topic4.redInvoiceAmountCny)}
              min={0}
              max={1200000}
              step={100000}
              showStepper
              onChange={(val) =>
                onUpdateState((prev) => ({
                  ...prev,
                  topic4: {
                    ...prev.topic4,
                    submittedBySales: true,
                    financeAction: 'booked',
                    invoiceVoided: false,
                    redInvoiceAmountCny: parsePositiveNumber(val, prev.topic4.redInvoiceAmountCny),
                  },
                }))
              }
            />
            <div className="wf-tuner-row">
              <span className="wf-tuner-label">退回标准码</span>
              <SegmentedControl<'wrong_tax_id' | 'wrong_amount'>
                ariaLabel="标准退回原因"
                value={state.topic4.returnReason === 'wrong_amount' ? 'wrong_amount' : 'wrong_tax_id'}
                onChange={(returnReason) =>
                  onUpdateState((prev) => ({
                    ...prev,
                    topic4: { ...prev.topic4, submittedBySales: true, financeAction: 'returned', returnReason },
                  }))
                }
                options={[
                  { value: 'wrong_tax_id', label: INVOICE_RETURN_REASON_LABELS.wrong_tax_id },
                  { value: 'wrong_amount', label: '票面勾稽不符' },
                ]}
              />
            </div>
          </div>
        )

      case 'N11':
        return (
          <div className="wf-tuner-grid">
            <NumericField
              label="本次收款核销额（CNY）"
              value={String(state.topic5.paymentAmountCny)}
              min={0}
              max={2000000}
              step={100000}
              showStepper
              onChange={(val) =>
                onUpdateState((prev) => ({
                  ...prev,
                  topic5: {
                    ...prev.topic5,
                    paymentAmountCny: parsePositiveNumber(val, prev.topic5.paymentAmountCny),
                    locks: { ...prev.topic5.locks, paymentAllocated: parsePositiveNumber(val, 0) > 0 },
                  },
                }))
              }
            />
            <div className="wf-tuner-checks">
              <Checkbox
                checked={state.topic5.statementConfirmed}
                onCheckedChange={(checked) =>
                  onUpdateState((prev) => ({
                    ...prev,
                    topic5: {
                      ...prev.topic5,
                      statementConfirmed: checked,
                      locks: { ...prev.topic5.locks, statementConfirmed: checked },
                    },
                  }))
                }
              >
                对账单已确认（触发反向财务锁）
              </Checkbox>
              <Checkbox
                checked={state.topic5.locks.verifiedProfitDeclared}
                onCheckedChange={(checked) =>
                  onUpdateState((prev) => ({
                    ...prev,
                    topic5: {
                      ...prev.topic5,
                      locks: { ...prev.topic5.locks, verifiedProfitDeclared: checked },
                    },
                  }))
                }
              >
                月度已核实利润封账锁
              </Checkbox>
            </div>
          </div>
        )

      case 'N12':
        return (
          <div className="wf-tuner-checks">
            <Checkbox
              checked={state.topic6.purchaseUsdNoFxRate}
              onCheckedChange={(checked) =>
                onUpdateState((prev) => ({
                  ...prev,
                  topic6: { ...prev.topic6, purchaseUsdNoFxRate: checked },
                }))
              }
            >
              外币采购未锁汇率（熔断显 —）
            </Checkbox>
            <Checkbox
              checked={state.topic6.includeForeignUsdCost}
              onCheckedChange={(checked) =>
                onUpdateState((prev) => ({
                  ...prev,
                  topic6: { ...prev.topic6, includeForeignUsdCost: checked },
                }))
              }
            >
              叠入 500 USD 异币费用（单独分列）
            </Checkbox>
            <Checkbox
              checked={state.topic6.missingPurchaseUnitPrice}
              onCheckedChange={(checked) =>
                onUpdateState((prev) => ({
                  ...prev,
                  topic6: { ...prev.topic6, missingPurchaseUnitPrice: checked },
                }))
              }
            >
              缺失采购单价（熔断显 — 不补 0）
            </Checkbox>
          </div>
        )

      default:
        return null
    }
  }

  const tunerContent = renderTunerControls(node)
  const isLockedVisible = Boolean(node.locked && !roleView.isMasked)

  return (
    <article
      className={[
        'wf-exp-node',
        isPrimaryFocused ? 'is-primary' : '',
        node.isSupport ? 'wf-exp-node--support' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid="workflow-node-inspector"
      data-node-id={node.id}
      data-engine-node={node.engineNodeKey}
      data-app-key={node.appKey}
      data-support={node.isSupport ? 'true' : undefined}
      data-role-state={roleView.roleState}
      data-locked={isLockedVisible ? 'true' : undefined}
      data-primary-focus={isPrimaryFocused ? 'true' : undefined}
      aria-label={`${node.title} 原位展开面板`}
    >
      {/* 1. 节点头：归属微标、实时流转值、标题与职责 */}
      <div className="wf-exp-node__head">
        <div className="wf-exp-node__meta">
          <div className="wf-exp-node__badges">
            <span className={`wf-app-pill wf-app-pill--${node.appKey}`}>{node.appBadge}</span>
            {node.scaleBadge ? (
              <span
                className={`wf-node__scale wf-node__scale--${node.scaleBadge === '1→N' ? 'split' : 'rollup'}`}
                data-testid="workflow-node-scale-badge"
              >
                {node.scaleBadge}
              </span>
            ) : null}
            {node.hasFormula ? <span className="wf-exp-formula-pill">ƒ 含规则算式</span> : null}
            {roleView.roleState === 'operate' ? (
              <span className="wf-node__role-tag wf-node__role-tag--operate">● 本岗操作</span>
            ) : roleView.roleState === 'readonly' ? (
              <span className="wf-node__role-tag wf-node__role-tag--readonly">◐ 协同只读</span>
            ) : roleView.roleState === 'masked' ? (
              <span className="wf-node__role-tag wf-node__role-tag--masked">
                <Lock size={10} aria-hidden="true" />
                <span>{roleView.maskBadgeLabel}</span>
              </span>
            ) : null}
            {isLockedVisible ? (
              <span className="wf-exp-lock-pill">
                <Lock size={11} aria-hidden="true" />
                <span>已反锁 · {node.lockReason ?? '受财务锁保护'}</span>
              </span>
            ) : null}
          </div>
          <h3 className="wf-exp-node__title" data-testid="workflow-node-module">
            {node.title}
          </h3>
          <div className="wf-exp-node__sub">
            <span className="wf-exp-node__path">{node.modulePath}</span>
            <span className="wf-exp-node__sep" aria-hidden="true">·</span>
            <span data-testid="workflow-node-actor">{node.actorRole}</span>
            <span className="wf-exp-node__sep" aria-hidden="true">·</span>
            <span data-testid="workflow-node-action">{node.workAction}</span>
          </div>
        </div>
        <div className="wf-exp-node__val-box">
          <span className={`wf-exp-node__val wf-num${roleView.isMasked ? ' is-masked' : ''}`}>
            {roleView.displayValue}
          </span>
          {!roleView.isMasked && node.deltaTag ? (
            <span className={`wf-node__delta wf-node__delta--${node.deltaTone ?? 'ok'}`}>
              {node.deltaTag}
            </span>
          ) : null}
        </div>
      </div>

      {/* 2. 归拢路径 + 上下游一键跳转芯片 */}
      <div className="wf-rollup-bar" data-testid="workflow-rollup-path">
        <span className="wf-rollup-bar__label">归拢与拆分路径</span>
        <span className="wf-rollup-bar__text">{node.rollupPath}</span>
      </div>

      {(directUpstream.length > 0 || directDownstream.length > 0) ? (
        <div className="wf-exp-hops" aria-label="上下游跳转">
          {directUpstream.map((upId) => {
            const up = nodeById.get(upId)
            if (!up) return null
            return (
              <button
                key={`up-${upId}`}
                type="button"
                className="wf-hop-chip"
                onClick={() => onSelectNode(upId)}
              >
                <ArrowDownLeft size={12} aria-hidden="true" />
                <span>上游 · {up.title}</span>
              </button>
            )
          })}
          {directDownstream.map((downId) => {
            const down = nodeById.get(downId)
            if (!down) return null
            return (
              <button
                key={`down-${downId}`}
                type="button"
                className="wf-hop-chip"
                onClick={() => onSelectNode(downId)}
              >
                <span>下游 · {down.title}</span>
                <ArrowUpRight size={12} aria-hidden="true" />
              </button>
            )
          })}
        </div>
      ) : null}

      {/* 3. 角色视野两列对照清单 */}
      <section className="wf-exp-section" aria-label="角色视野对照">
        <div className="wf-exp-section__bar">
          <h4>角色视野边界</h4>
          <SegmentedControl<WorkflowRoleLens>
            ariaLabel="对照角色视野"
            value={inspectLens}
            onChange={setInspectLens}
            options={INSPECTOR_ROLE_OPTIONS}
          />
        </div>
        <div className="wf-visibility-cols">
          <div className="wf-visibility-col wf-visibility-col--ok">
            <div className="wf-visibility-col__head">✓ 可见 / 可操作</div>
            <ul>
              {activeVisibility.visibleItems.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <div className="wf-visibility-col wf-visibility-col--mask">
            <div className="wf-visibility-col__head">
              <Lock size={11} aria-hidden="true" />
              <span>遮罩隔离 / 锁死边界</span>
            </div>
            <ul>
              {activeVisibility.maskedItems.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* 4. 实时算式条 + 情景预设芯片 + 行内微调 */}
      <section className="wf-exp-section" aria-label="规则算式与情景试算">
        {renderAlgorithmBody(node)}

        {presets.length > 0 ? (
          <div className="wf-scen-box">
            <span className="wf-scen-box__label">情景试算开关（切换后左右收起信号轨实时联动）</span>
            <div className="wf-scenario-bar" role="group" aria-label="一键情景试算">
              {presets.map((preset) => {
                const active = activePresetId === preset.id
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`wf-scenario-chip${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => onApplyPreset(preset)}
                  >
                    {preset.label}
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}

        {tunerContent ? (
          <CollapsiblePanel
            key={node.id}
            title="动手微调参数 · 试算示例值"
            defaultOpen={false}
          >
            {tunerContent}
          </CollapsiblePanel>
        ) : null}
      </section>

      {/* 5. 底部：权限感知工作区直达 + 恢复全览 */}
      <footer className="wf-exp-foot">
        <div className="wf-exp-foot__actions">
          {node.workspaceNote ? <p className="wf-exp-foot__note">{node.workspaceNote}</p> : null}
          <WorkspaceActionList
            actions={node.actions}
            authorizedApps={authorizedApps}
            currentApp={currentApp}
            compact
          />
        </div>
        {showBackOverview ? (
          <Button variant="secondary" onClick={onBackOverview}>
            恢复全览
          </Button>
        ) : null}
      </footer>
    </article>
  )
}
