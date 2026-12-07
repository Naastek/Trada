import { AlertTriangle, ArrowDown, CheckCircle2, Minus, Plus } from 'lucide-react'
import { Switch } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { formatMoney, formatPercent, formatQuantity, MISSING_VALUE } from '@trada/ui/format'
import { StatusBadge } from '@trada/ui/states'
import {
  BUSINESS_COST_TYPE_LABELS,
  CASE_MASTER_DATA,
  type SandboxChainResult,
} from '../sandboxEngine'
import { SANDBOX_QUESTION_PRESETS } from '../sandboxPresets'
import type {
  AddendumMode,
  BatchLifecycleState,
  BusinessCostType,
  CostAllocationScope,
  CostBorneBy,
  FulfillmentStage,
  LineageNodeData,
  ReturnDisposition,
  SandboxQuestionPreset,
  SandboxState,
  SupplyMode,
  VarianceDisposition,
} from '../types'
import { LineageNodeCard } from './LineageNodeCard'
import { DeltaPill, EquationSlip, TopicQuestionBar } from './SandboxPrimitives'

const formatTonsValue = (v: number | null) =>
  v === null ? MISSING_VALUE : formatQuantity(v, { scale: 3, trimZeros: true, unit: '吨' })
const formatTonsDelta = (d: number) => `${d > 0 ? '+' : ''}${formatQuantity(d, { scale: 3, trimZeros: true, unit: '吨' })}`
const formatCartonsValue = (v: number | null) => (v === null ? MISSING_VALUE : `${v} 箱`)
const formatCartonsDelta = (d: number) => `${d > 0 ? '+' : ''}${d} 箱`
const formatCnyValue = (v: number | null) => (v === null ? MISSING_VALUE : formatMoney(v, { currency: 'CNY' }))
const formatCnyDelta = (d: number) => `${d > 0 ? '+' : ''}${formatMoney(d, { currency: 'CNY' })}`

export interface Topic1ViewProps {
  state: SandboxState['topic1']
  chain: SandboxChainResult
  previousChain: SandboxChainResult | null
  changeTick: number
  activePresetId: string | null
  onChange: (patch: Partial<SandboxState['topic1']>) => void
  onSelectPreset: (preset: SandboxQuestionPreset) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

export function Topic1ContractsView({
  state,
  chain,
  previousChain,
  changeTick,
  activePresetId,
  onChange,
  onSelectPreset,
  onSelectNode,
  selectedNodeId,
}: Topic1ViewProps) {
  const res = chain.topic1
  const prev = previousChain?.topic1 ?? null

  const frameworkNode: LineageNodeData = {
    id: 't1-framework',
    app: 'folio',
    domain: 'contract',
    code: '示例框架总约',
    title: '年度框架总协议（不能直接下单）',
    subtitle: res.overrideExcludedFromFramework
      ? '框架剩余池自动排除调价修订协议，避免同一批货重复扣减'
      : '框架剩余可拆池 = 年度总量 120 吨 − 已拆可执行子合同',
    statusLabel: '框架总约',
    statusTone: 'info',
    waterline: {
      summary: `已拆子合同 ${formatQuantity(res.frameworkAllocatedTons, { scale: 1, trimZeros: true, unit: '吨' })} / ${res.frameworkAgreedTons} 吨`,
      segments: [
        { id: 'fw-used', label: '已拆子合同', ratio: res.frameworkAllocatedTons / res.frameworkAgreedTons, tone: 'brand' },
      ],
    },
    fullMetrics: [
      { label: '框架剩余可拆', value: formatQuantity(res.frameworkRemainingTons, { scale: 3, trimZeros: true, unit: '吨' }), isNumeric: true },
      { label: '能否直接发运', value: '不允许（须先拆子合同）', tone: 'danger' },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'folio',
      appLabel: 'Folio / Pacta',
      roleSummary: '合同原件归档在 Folio，子合同拆分与履约在 Pacta 合同管理执行',
      pagePath: 'Folio 合同档案 / Pacta 合同管理',
      actions: [
        { label: '前往真实工作区：Pacta 合同管理', app: 'pacta', href: '/trada/pacta/?view=contracts' },
        {
          label: '前往真实工作区：Folio 合同档案',
          app: 'folio',
          href: '/trada/folio/?view=contracts',
          fallbackRicherHref: '/trada/richer/?view=folioContracts',
          fallbackRicherLabel: '前往真实工作区：Richer 合同档案',
        },
      ],
    },
  }

  const purchaseNode: LineageNodeData = {
    id: 't1-purchase',
    app: 'pacta',
    domain: 'contract',
    code: '示例采购主约',
    title: `采购主合同 · ${CASE_MASTER_DATA.goodsSupplier.name}`,
    subtitle: '配货预占 90 吨（华东 60t + 华南 30t）+ 机动敞口 10 吨',
    statusLabel: state.supplyMode === 'inventory_cost_trace' ? '备库不扣额度' : '直发扣额度',
    statusTone: state.supplyMode === 'inventory_cost_trace' ? 'ok' : 'info',
    waterline: {
      summary: `已发 ${formatQuantity(res.purchaseDispatchedTons, { scale: 3, trimZeros: true, unit: '吨' })} · 剩余 ${formatQuantity(res.purchaseRemainingTons, { scale: 3, trimZeros: true, unit: '吨' })}`,
      segments: [
        { id: 'p-disp', label: '已发运', ratio: Math.min(1, res.purchaseDispatchedTons / res.purchaseAgreedTons), tone: 'brand' },
        { id: 'p-pre', label: '已预占待发', ratio: Math.max(0, (res.purchasePreAllocatedTons - res.purchaseDispatchedTons) / res.purchaseAgreedTons), tone: 'info' },
      ],
    },
    fullMetrics: [
      {
        label: state.supplyMode === 'warehouse_pool_mwac' ? '混放池移动加权均价' : '采购执行单价',
        value:
          res.resolvedPurchaseUnitPriceCny === null
            ? MISSING_VALUE
            : formatMoney(res.resolvedPurchaseUnitPriceCny, { currency: 'CNY' }),
        tone: res.resolvedPurchaseUnitPriceCny === null ? 'danger' : 'default',
        isNumeric: true,
      },
      { label: '采购剩余额度', value: formatQuantity(res.purchaseRemainingTons, { scale: 3, trimZeros: true, unit: '吨' }), isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta 合同履约',
      roleSummary: '由业务与供应链在 Pacta 管理采购合同与配货余量',
      pagePath: 'Pacta 合同管理 / 配货看板',
      actions: [
        { label: '前往真实工作区：Pacta 合同管理', app: 'pacta', href: '/trada/pacta/?view=contracts' },
        { label: '前往真实工作区：Pacta 配货看板', app: 'pacta', href: '/trada/pacta/?view=allocation-matrix' },
        { label: '前往真实工作区：Richer 配货与毛利看板', app: 'richer', href: '/trada/richer/?view=allocationMatrix' },
      ],
    },
  }

  const saleAlphaNode: LineageNodeData = {
    id: 't1-sale-alpha',
    app: 'pacta',
    domain: 'contract',
    code: '示例销售归组',
    title: `销售主合同与补充协议 · ${CASE_MASTER_DATA.customerAlpha.name}`,
    subtitle:
      state.addendumMode === 'incremental'
        ? '主合同 60 吨 + 增量补充协议 20 吨（超量自动顺延）'
        : '主合同 60 吨 + 调价修订协议（新价 50,000 元/吨，不重复算量）',
    statusLabel: res.splitPreview.overflowCartons > 0 ? `超发 ${res.splitPreview.overflowCartons} 箱` : '额度充足',
    statusTone: res.splitPreview.overflowCartons > 0 ? 'danger' : 'ok',
    waterline: {
      summary: `本次下单 ${state.orderCartons} 箱 / 主合同整箱上限 ${res.splitPreview.baseWholeCartonsCap} 箱`,
      overflowLabel: res.splitPreview.overflowCartons > 0 ? `超发 ${res.splitPreview.overflowCartons} 箱` : undefined,
      segments: [
        {
          id: 's-base',
          label: '主合同承接',
          ratio: Math.min(1, res.splitPreview.allocatedOnBaseCartons / Math.max(1, res.splitPreview.baseWholeCartonsCap)),
          tone: res.splitPreview.overflowCartons > 0 ? 'danger' : 'brand',
        },
        {
          id: 's-spill',
          label: '顺延增量协议',
          ratio: Math.min(0.4, res.splitPreview.spilledToAddendumCartons / 800),
          tone: 'ok',
        },
      ],
    },
    fullMetrics: [
      {
        label: '有效总量与单价',
        value: `${formatQuantity(res.saleAlphaEffectiveTons, { scale: 1, unit: '吨' })} · ${formatMoney(res.saleAlphaEffectivePriceCny, { currency: 'CNY', scale: 0 })}`,
        isNumeric: true,
      },
      {
        label: '整箱取整尾差',
        value: `25.012 吨 → 1,000 箱 + 零头 ${res.splitPreview.residualTailKg} kg`,
        isNumeric: true,
      },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta / Richer',
      roleSummary: '业务在 Pacta 管理销售合同，财务在 Richer 归组核算收入与毛利',
      pagePath: 'Pacta 合同管理 / Richer 合同归组',
      actions: [
        { label: '前往真实工作区：Pacta 合同管理', app: 'pacta', href: '/trada/pacta/?view=contracts' },
        { label: '前往真实工作区：Richer 合同归组', app: 'richer', href: '/trada/richer/?view=business' },
      ],
    },
  }

  return (
    <div className="tl-topic-shell">
      <TopicQuestionBar
        presets={SANDBOX_QUESTION_PRESETS['1']}
        activePresetId={activePresetId}
        headline={res.headline}
        headlineTone={
          res.directOrderBlockedReason || res.splitPreview.overflowCartons > 0 || res.resolvedPurchaseUnitPriceCny === null
            ? 'danger'
            : res.splitPreview.spilledToAddendumCartons > 0
              ? 'ok'
              : 'info'
        }
        onSelectPreset={onSelectPreset}
      />

      <div className="tl-split-layout">
        <div className="tl-canvas-tray">
          <div className="tl-canvas-tray__head">
            <strong>合同层级、配货预占与整箱扣减示意</strong>
            <span>修改右侧条件，下方竖式算式与后续专题同步重算</span>
          </div>

          <LineageNodeCard
            node={frameworkNode}
            selected={selectedNodeId === frameworkNode.id}
            onSelect={onSelectNode}
          />

          <div className="tl-connector-row">
            <ArrowDown size={14} aria-hidden="true" />
            <span>一采两销配货关联：框架拆正式子合同，再承接实际发运</span>
          </div>

          <div className="tl-node-grid-2">
            <LineageNodeCard
              node={purchaseNode}
              selected={selectedNodeId === purchaseNode.id}
              onSelect={onSelectNode}
            />
            <LineageNodeCard
              node={saleAlphaNode}
              selected={selectedNodeId === saleAlphaNode.id}
              onSelect={onSelectNode}
            />
          </div>

          {/* 采购额度扣减竖式水单 */}
          <EquationSlip
            title="采购主合同额度扣减竖式"
            inlineSummary={`${res.purchaseAgreedTons} 吨 − ${res.purchaseOtherDispatchedTons} 吨 − ${res.purchaseCurrentOrderTons} 吨 = 剩余 ${res.purchaseRemainingTons} 吨`}
            items={[
              { id: 'p-total', operator: '起', label: '采购主合同签约总量', value: formatTonsValue(res.purchaseAgreedTons) },
              { id: 'p-beta', operator: '−', label: '另一客户（华南餐饮）已直发', value: formatTonsValue(res.purchaseOtherDispatchedTons) },
              {
                id: 'p-cur',
                operator: '−',
                label: state.supplyMode === 'inventory_cost_trace' ? '本单出货（港口备库不重复扣采购）' : '本单本次发运扣减',
                value: formatTonsValue(res.purchaseCurrentOrderTons),
                delta: (
                  <DeltaPill
                    before={prev?.purchaseCurrentOrderTons}
                    after={res.purchaseCurrentOrderTons}
                    formatValue={formatTonsValue}
                    formatDelta={formatTonsDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'p-rem',
                operator: '=',
                label: '采购主合同剩余可发额度',
                value: formatTonsValue(res.purchaseRemainingTons),
                tone: res.purchaseRemainingTons < 0 ? 'danger' : 'ok',
                isResult: true,
                delta: (
                  <DeltaPill
                    before={prev?.purchaseRemainingTons}
                    after={res.purchaseRemainingTons}
                    formatValue={formatTonsValue}
                    formatDelta={formatTonsDelta}
                    changeTick={changeTick}
                  />
                ),
              },
            ]}
          />

          {/* 销售整箱顺延拆分竖式 */}
          <EquationSlip
            title="本单整箱拆分与顺延结果"
            inlineSummary={`下单 ${res.orderCartons} 箱 = 主合同 ${res.splitPreview.allocatedOnBaseCartons} 箱 + 顺延 ${res.splitPreview.spilledToAddendumCartons} 箱`}
            items={[
              { id: 's-order', operator: '单', label: '本次下单整箱数', value: formatCartonsValue(res.orderCartons), note: '40 箱 = 1 吨' },
              { id: 's-base', operator: '→', label: '主合同承接（剩余 25.012 吨取整 1,000 箱）', value: formatCartonsValue(res.splitPreview.allocatedOnBaseCartons) },
              {
                id: 's-spill',
                operator: '+',
                label: '自动顺延到增量补充协议',
                value: formatCartonsValue(res.splitPreview.spilledToAddendumCartons),
                tone: res.splitPreview.spilledToAddendumCartons > 0 ? 'ok' : 'muted',
                delta: (
                  <DeltaPill
                    before={prev?.splitPreview.spilledToAddendumCartons}
                    after={res.splitPreview.spilledToAddendumCartons}
                    formatValue={formatCartonsValue}
                    formatDelta={formatCartonsDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 's-over',
                operator: '!',
                label: '超发预警箱数',
                value: formatCartonsValue(res.splitPreview.overflowCartons),
                tone: res.splitPreview.overflowCartons > 0 ? 'danger' : 'ok',
                isResult: true,
                delta: (
                  <DeltaPill
                    before={prev?.splitPreview.overflowCartons}
                    after={res.splitPreview.overflowCartons}
                    formatValue={formatCartonsValue}
                    formatDelta={formatCartonsDelta}
                    changeTick={changeTick}
                  />
                ),
              },
            ]}
          />

          {res.directOrderBlockedReason ? (
            <div className="tl-alert-strip tl-alert-strip--danger" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{res.directOrderBlockedReason}</span>
            </div>
          ) : (
            <div className="tl-alert-strip tl-alert-strip--info">
              <CheckCircle2 size={15} aria-hidden="true" />
              <span>{res.supplyImpactNote}</span>
            </div>
          )}
        </div>

        <div className="tl-ledger-column">
          <section className="tl-ledger-section">
            <h3 className="tl-ledger-section__title">
              <span>自由微调参数</span>
              <StatusBadge tone="info">联动下游专题</StatusBadge>
            </h3>

            <div className="tl-controls-grid">
              <div className="tl-control-row">
                <span className="tl-control-label">补充协议类型</span>
                <SegmentedControl<AddendumMode>
                  ariaLabel="补充协议类型"
                  value={state.addendumMode}
                  onChange={(value) => onChange({ addendumMode: value })}
                  options={[
                    { value: 'incremental', label: '增量追加 (+20 吨)' },
                    { value: 'override', label: '调价修订 (5 万/吨)' },
                  ]}
                />
              </div>

              {state.addendumMode === 'override' ? (
                <div className="tl-control-row">
                  <span className="tl-control-label">特别授权：对在途未锁账批次也按新价重算</span>
                  <Switch
                    ariaLabel="特别授权回溯在途未锁账批次"
                    checked={state.retroactiveInTransit}
                    onCheckedChange={(checked) => onChange({ retroactiveInTransit: checked })}
                  />
                </div>
              ) : null}

              <div className="tl-control-row">
                <span className="tl-control-label">模拟挂单到哪份合同</span>
                <SegmentedControl<SandboxState['topic1']['attemptTarget']>
                  ariaLabel="尝试挂单目标合同"
                  value={state.attemptTarget}
                  onChange={(value) => onChange({ attemptTarget: value })}
                  options={[
                    { value: 'executable_sale', label: '正式销售合同' },
                    { value: 'framework_parent', label: '框架总协议' },
                    { value: 'override_addendum', label: '调价修订协议' },
                  ]}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">
                  本单下单箱数（{state.orderCartons} 箱 = {formatQuantity(state.orderCartons / 40, { scale: 3, trimZeros: true, unit: '吨' })}）
                </span>
                <div className="tl-control-buttons">
                  <Button
                    icon={<Minus size={14} aria-hidden="true" />}
                    variant="secondary"
                    onClick={() => onChange({ orderCartons: Math.max(200, state.orderCartons - 200) })}
                  >
                    少发 200 箱
                  </Button>
                  <Button
                    icon={<Plus size={14} aria-hidden="true" />}
                    variant="secondary"
                    onClick={() => onChange({ orderCartons: Math.min(2200, state.orderCartons + 200) })}
                  >
                    多发 200 箱
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => onChange({ orderCartons: 1200 })}
                  >
                    试发 1,200 箱
                  </Button>
                </div>
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">超出主合同上限时自动顺延到增量协议</span>
                <Switch
                  ariaLabel="开启跨合同自动顺延"
                  checked={state.enableCrossContractSplit}
                  onCheckedChange={(checked) => onChange({ enableCrossContractSplit: checked })}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">供货与出库方式</span>
                <SegmentedControl<SupplyMode>
                  ariaLabel="供货与出库方式"
                  value={state.supplyMode}
                  onChange={(value) => onChange({ supplyMode: value })}
                  options={[
                    { value: 'direct', label: '直发扣采购' },
                    { value: 'inventory_cost_trace', label: '港口备库出货' },
                    { value: 'warehouse_pool_mwac', label: '混放冷库均价' },
                  ]}
                />
              </div>

              {state.supplyMode === 'warehouse_pool_mwac' ? (
                <div className="tl-control-row">
                  <span className="tl-control-label">模拟冷库混入未定价入库货（缺价显示 —）</span>
                  <Switch
                    ariaLabel="模拟备库池混入未定价入库"
                    checked={state.mwacHasUnpricedInbound}
                    onCheckedChange={(checked) => onChange({ mwacHasUnpricedInbound: checked })}
                  />
                </div>
              ) : null}
            </div>
          </section>

          <section className="tl-ledger-section">
            <h3 className="tl-ledger-section__title">
              <span>调价协议生效范围对照（三段隔离）</span>
            </h3>
            <table className="tl-mini-table">
              <thead>
                <tr>
                  <th>批次阶段</th>
                  <th className="tl-num">吨位</th>
                  <th className="tl-num">执行单价 (CNY/吨)</th>
                  <th>生效说明</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>① 已锁账老批次</td>
                  <td className="tl-num">{formatQuantity(res.saleAlphaLockedBatchTons, { scale: 3 })}</td>
                  <td className="tl-num">{formatMoney(res.saleAlphaLockedBatchPriceCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                  <td>永远锁定原价，绝不回溯改旧账</td>
                </tr>
                <tr className={state.addendumMode === 'override' ? 'is-highlight' : undefined}>
                  <td>② 本单在途未锁账</td>
                  <td className="tl-num">{formatQuantity(res.saleAlphaInTransitTons, { scale: 3 })}</td>
                  <td className="tl-num">
                    {formatMoney(res.saleAlphaInTransitPriceCny, { currency: 'CNY', currencyDisplay: 'none' })}
                    <DeltaPill
                      before={prev?.saleAlphaInTransitPriceCny}
                      after={res.saleAlphaInTransitPriceCny}
                      formatValue={formatCnyValue}
                      formatDelta={formatCnyDelta}
                      changeTick={changeTick}
                    />
                  </td>
                  <td>{state.addendumMode === 'override' && state.retroactiveInTransit ? '已特别授权按新价重算' : '默认冻结发运时原价'}</td>
                </tr>
                <tr>
                  <td>③ 后续未发余量</td>
                  <td className="tl-num">{formatQuantity(res.saleAlphaUnshippedRemainingTons, { scale: 3 })}</td>
                  <td className="tl-num">{formatMoney(res.saleAlphaEffectivePriceCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                  <td>{state.addendumMode === 'override' ? '后续发运全面执行新价' : '主合同与增量协议分别履约'}</td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>
      </div>
    </div>
  )
}

export interface Topic2ViewProps {
  state: SandboxState['topic2']
  chain: SandboxChainResult
  previousChain: SandboxChainResult | null
  changeTick: number
  activePresetId: string | null
  onChange: (patch: Partial<SandboxState['topic2']>) => void
  onSelectPreset: (preset: SandboxQuestionPreset) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

export function Topic2FulfillmentView({
  state,
  chain,
  previousChain,
  changeTick,
  activePresetId,
  onChange,
  onSelectPreset,
  onSelectNode,
  selectedNodeId,
}: Topic2ViewProps) {
  const res = chain.topic2
  const prev = previousChain?.topic2 ?? null

  const batchNode: LineageNodeData = {
    id: 't2-batch',
    app: 'pacta',
    domain: 'fulfillment',
    code: '示例发运单',
    title: '发运排车与同源提货/送货单',
    subtitle: res.pdfGenerated
      ? `已生成《提货委托书》与《送货单》，送货单自动隐藏司机身份证号（显示 ${res.deliverySheetDriverIdDisplay}）`
      : '尚未排车导出纸质/电子单据',
    statusLabel: state.lifecycle === 'active' ? (state.stage === 'received' ? '已签收' : state.stage === 'dispatched_pdf' ? '在途已冻结' : '待提货') : '已作废隔离',
    statusTone: state.lifecycle === 'active' ? (res.shortageCartons > 0 ? 'warning' : 'ok') : 'danger',
    waterline: {
      summary: `实收 ${res.receivedCartons} 箱 · 少收 ${res.shortageCartons} 箱 / 实提 ${res.dispatchedCartons} 箱`,
      segments: [
        { id: 't2-recv', label: '实收', ratio: res.dispatchedCartons > 0 ? res.receivedCartons / res.dispatchedCartons : 0, tone: 'ok' },
        { id: 't2-short', label: '少收差额', ratio: res.dispatchedCartons > 0 ? res.shortageCartons / res.dispatchedCartons : 0, tone: 'warning' },
      ],
    },
    fullMetrics: [
      { label: '单据冻结购方', value: `${res.frozenBuyerName}（当前主档：${res.liveFolioBuyerName}）` },
      { label: '冻结销售单价', value: `${formatMoney(res.frozenSaleUnitPriceCny, { currency: 'CNY', scale: 0 })}（父合同：${formatMoney(res.liveParentSaleUnitPriceCny, { currency: 'CNY', scale: 0 })}）`, isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta / FormDesk',
      roleSummary: '由业务与供应链在 Pacta 订单管理、制单台完成排车与签收',
      pagePath: 'Pacta 订单管理 / 制单台 / FormDesk',
      actions: [
        { label: '前往真实工作区：Pacta 订单管理', app: 'pacta', href: '/trada/pacta/?view=orders' },
        { label: '前往真实工作区：Pacta 制单台', app: 'pacta', href: '/trada/pacta/?view=draft' },
        { label: '前往真实工作区：FormDesk 制单', app: 'formdesk', href: '/trada/formdesk/' },
      ],
    },
  }

  const saleQuotaNode: LineageNodeData = {
    id: 't2-sale-quota',
    app: 'pacta',
    domain: 'contract',
    code: '销售侧结算',
    title: '销售合同额度与应收收入',
    subtitle: state.varianceDisposition === 'keep_open' ? '少收部分保留待补发：退回销售额度' : '少收部分按完结处理：不再补发，不退销售额度',
    statusLabel: res.saleContractRestoredCartons > 0 ? `退回 ${res.saleContractRestoredCartons} 箱` : '不退额度',
    statusTone: res.saleContractRestoredCartons > 0 ? 'ok' : 'neutral',
    fullMetrics: [
      { label: '销售最终扣减', value: `${res.saleContractDeductedCartons} 箱`, isNumeric: true },
      { label: '本单销售收入', value: formatMoney(res.saleRevenueCny, { currency: 'CNY' }), isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta / Richer',
      roleSummary: '业务在 Pacta 跟踪订单签收与差额，财务在 Richer 履约核算核定收入',
      pagePath: 'Pacta 订单管理 / Richer 履约核算',
      actions: [
        { label: '前往真实工作区：Pacta 订单管理', app: 'pacta', href: '/trada/pacta/?view=orders' },
        { label: '前往真实工作区：Richer 履约核算', app: 'richer', href: '/trada/richer/?view=fulfillmentCosting' },
      ],
    },
  }

  const purchaseQuotaNode: LineageNodeData = {
    id: 't2-purchase-quota',
    app: 'pacta',
    domain: 'cost',
    code: '采购侧与货损',
    title: '采购合同额度、应付成本与赔付',
    subtitle:
      state.returnDisposition === 'reusable'
        ? '好货退回可再销售：采购额度同步退回，只按实收付货款'
        : `在途货损无法退给供应商：采购按实提 ${res.dispatchedCartons} 箱锁死付货款`,
    statusLabel: state.returnDisposition === 'damaged_loss' && res.shortageCartons > 0 ? '途损锁死实提' : res.purchaseContractRestoredCartons > 0 ? `退回 ${res.purchaseContractRestoredCartons} 箱` : '按实提扣减',
    statusTone: state.returnDisposition === 'damaged_loss' && res.shortageCartons > 0 ? 'danger' : 'ok',
    fullMetrics: [
      { label: '采购最终扣减', value: `${res.purchaseContractDeductedCartons} 箱`, isNumeric: true },
      {
        label: '采购应付货款',
        value: res.purchaseCostCny === null ? MISSING_VALUE : formatMoney(res.purchaseCostCny, { currency: 'CNY' }),
        tone: res.purchaseCostCny === null ? 'danger' : 'default',
        isNumeric: true,
      },
      {
        label: '赔付后净货损',
        value: res.unrecoveredDamageLossCny === null ? MISSING_VALUE : formatMoney(res.unrecoveredDamageLossCny, { currency: 'CNY' }),
        tone: res.unrecoveredDamageLossCny && res.unrecoveredDamageLossCny > 0 ? 'danger' : 'muted',
        isNumeric: true,
      },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta / Richer',
      roleSummary: '货损与物流扣款在 Pacta 登记，财务在 Richer 履约核算冲减成本',
      pagePath: 'Pacta 货损与扣款 / Richer 履约核算',
      actions: [
        { label: '前往真实工作区：Pacta 货损与扣款', app: 'pacta', href: '/trada/pacta/?view=costs&tab=claims' },
        { label: '前往真实工作区：Richer 履约核算', app: 'richer', href: '/trada/richer/?view=fulfillmentCosting' },
      ],
    },
  }

  return (
    <div className="tl-topic-shell">
      <TopicQuestionBar
        presets={SANDBOX_QUESTION_PRESETS['2']}
        activePresetId={activePresetId}
        headline={res.headline}
        headlineTone={
          !res.financialRowsActive || (state.returnDisposition === 'damaged_loss' && res.shortageCartons > 0)
            ? 'warning'
            : 'info'
        }
        onSelectPreset={onSelectPreset}
      />

      <div className="tl-split-layout">
        <div className="tl-canvas-tray">
          <div className="tl-canvas-tray__head">
            <strong>单据冻结保护与少收退货/途损采销分开算账图</strong>
            <span>销售看“要不要补发”，采购看“货是不是还能退回”</span>
          </div>

          <LineageNodeCard
            node={batchNode}
            selected={selectedNodeId === batchNode.id}
            onSelect={onSelectNode}
          />

          <div className="tl-connector-row">
            <ArrowDown size={14} aria-hidden="true" />
            <span>采销两条线独立计算：绝不因为客户少收就盲目乱退采购额度</span>
          </div>

          <div className="tl-node-grid-2">
            <LineageNodeCard
              node={saleQuotaNode}
              selected={selectedNodeId === saleQuotaNode.id}
              onSelect={onSelectNode}
            />
            <LineageNodeCard
              node={purchaseQuotaNode}
              selected={selectedNodeId === purchaseQuotaNode.id}
              onSelect={onSelectNode}
            />
          </div>

          {/* 少收与额度回补竖式水单 */}
          <EquationSlip
            title="本单签收数量与采销售额度竖式"
            inlineSummary={`实提 ${res.dispatchedCartons} 箱 − 少收 ${res.shortageCartons} 箱 = 实收 ${res.receivedCartons} 箱`}
            items={[
              { id: 'q-disp', operator: '发', label: '本单实提箱数（来自专题 ① 下单量）', value: formatCartonsValue(res.dispatchedCartons) },
              {
                id: 'q-short',
                operator: '−',
                label: '客户签收少收箱数',
                value: formatCartonsValue(res.shortageCartons),
                tone: res.shortageCartons > 0 ? 'warning' : 'muted',
                delta: (
                  <DeltaPill
                    before={prev?.shortageCartons}
                    after={res.shortageCartons}
                    formatValue={formatCartonsValue}
                    formatDelta={formatCartonsDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'q-sale',
                operator: '销',
                label: '销售合同实际扣减额度',
                value: formatCartonsValue(res.saleContractDeductedCartons),
                note: res.saleContractRestoredCartons > 0 ? `已退回 ${res.saleContractRestoredCartons} 箱` : undefined,
                delta: (
                  <DeltaPill
                    before={prev?.saleContractDeductedCartons}
                    after={res.saleContractDeductedCartons}
                    formatValue={formatCartonsValue}
                    formatDelta={formatCartonsDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'q-pur',
                operator: '采',
                label: '采购合同实际扣减额度',
                value: formatCartonsValue(res.purchaseContractDeductedCartons),
                tone: state.returnDisposition === 'damaged_loss' && res.shortageCartons > 0 ? 'danger' : 'ok',
                isResult: true,
                note: res.purchaseContractRestoredCartons > 0 ? `已退回 ${res.purchaseContractRestoredCartons} 箱` : undefined,
                delta: (
                  <DeltaPill
                    before={prev?.purchaseContractDeductedCartons}
                    after={res.purchaseContractDeductedCartons}
                    formatValue={formatCartonsValue}
                    formatDelta={formatCartonsDelta}
                    changeTick={changeTick}
                  />
                ),
              },
            ]}
          />

          <div className={`tl-alert-strip ${res.financialRowsActive ? 'tl-alert-strip--info' : 'tl-alert-strip--warning'}`}>
            {res.financialRowsActive ? <CheckCircle2 size={15} aria-hidden="true" /> : <AlertTriangle size={15} aria-hidden="true" />}
            <span>{res.lifecycleNote}</span>
          </div>
        </div>

        <div className="tl-ledger-column">
          <section className="tl-ledger-section">
            <h3 className="tl-ledger-section__title">
              <span>自由微调参数</span>
              <StatusBadge tone="info">联动下游专题</StatusBadge>
            </h3>
            <div className="tl-controls-grid">
              <div className="tl-control-row">
                <span className="tl-control-label">物流单据阶段</span>
                <SegmentedControl<FulfillmentStage>
                  ariaLabel="物流单据阶段"
                  value={state.stage}
                  onChange={(value) => onChange({ stage: value })}
                  options={[
                    { value: 'ordered', label: '① 待提货' },
                    { value: 'dispatched_pdf', label: '② 已出单在途' },
                    { value: 'received', label: '③ 已签收' },
                  ]}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">模拟资料库修改客户名称（验证历史单据不变）</span>
                <Switch
                  ariaLabel="模拟修改客户主体名称"
                  checked={state.folioEntityRenamed}
                  onCheckedChange={(checked) => onChange({ folioEntityRenamed: checked })}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">模拟主合同调价到 5 万（验证已出单单价不变）</span>
                <Switch
                  ariaLabel="模拟父合同调价"
                  checked={state.parentPriceRevised}
                  onCheckedChange={(checked) => onChange({ parentPriceRevised: checked })}
                />
              </div>

              <div className="tl-ledger-divider" />

              <div className="tl-control-row">
                <span className="tl-control-label">
                  客户签收少收箱数（当前 {res.shortageCartons} 箱 = {formatQuantity(res.shortageTons, { scale: 3, trimZeros: true, unit: '吨' })}）
                </span>
                <div className="tl-control-buttons">
                  <Button variant="secondary" onClick={() => onChange({ stage: 'received', shortageCartons: 0 })}>无少收 0 箱</Button>
                  <Button variant="secondary" onClick={() => onChange({ stage: 'received', shortageCartons: 40 })}>少收 40 箱</Button>
                  <Button variant="secondary" onClick={() => onChange({ stage: 'received', shortageCartons: 80 })}>少收 80 箱</Button>
                </div>
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">销售差额怎么处理</span>
                <SegmentedControl<VarianceDisposition>
                  ariaLabel="销售差额处置"
                  value={state.varianceDisposition}
                  onChange={(value) => onChange({ varianceDisposition: value })}
                  options={[
                    { value: 'keep_open', label: '保留待补发（退销售额度）' },
                    { value: 'close_as_fulfilled', label: '按完结不补发（不退额度）' },
                  ]}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">少收货物实际去向</span>
                <SegmentedControl<ReturnDisposition>
                  ariaLabel="少收货物去向"
                  value={state.returnDisposition}
                  onChange={(value) => onChange({ returnDisposition: value })}
                  options={[
                    { value: 'reusable', label: '好货退回（退采购额度）' },
                    { value: 'damaged_loss', label: '在途货损（采购不退）' },
                  ]}
                />
              </div>

              {state.returnDisposition === 'damaged_loss' && res.shortageCartons > 0 ? (
                <div className="tl-control-row">
                  <span className="tl-control-label">物流公司货损赔付</span>
                  <div className="tl-control-buttons">
                    <Button variant="secondary" onClick={() => onChange({ damageClaimAmountCny: 0 })}>未获赔 0 元</Button>
                    <Button variant="secondary" onClick={() => onChange({ damageClaimAmountCny: 25000 })}>获赔 25,000 元</Button>
                  </div>
                </div>
              ) : null}

              <div className="tl-ledger-divider" />

              <div className="tl-control-row">
                <span className="tl-control-label">作废撤单与回收站恢复保护</span>
                <SegmentedControl<BatchLifecycleState>
                  ariaLabel="单据生命周期状态"
                  value={state.lifecycle}
                  onChange={(value) => onChange({ lifecycle: value })}
                  options={[
                    { value: 'active', label: '正常履约' },
                    { value: 'cancelled', label: '作废撤单' },
                    { value: 'recycle_bin', label: '回收站' },
                    { value: 'restored', label: '恢复档案' },
                  ]}
                />
              </div>
            </div>
          </section>

          <section className="tl-ledger-section">
            <h3 className="tl-ledger-section__title">
              <span>同源制单隐私保护与撤单防复活状态</span>
            </h3>
            <dl className="tl-kv-grid">
              <div className="tl-kv-item">
                <dt>提货委托书（给仓库）</dt>
                <dd>司机证件 {res.pickupSheetDriverIdDisplay}</dd>
              </div>
              <div className="tl-kv-item">
                <dt>送货单（给客户）</dt>
                <dd>司机证件自动隐藏为 {res.deliverySheetDriverIdDisplay}</dd>
              </div>
              <div className="tl-kv-item">
                <dt>作废恢复防复活保护</dt>
                <dd>{res.cancelledProtectionActive ? '已生效（恢复不自动入账）' : '正常单据'}</dd>
              </div>
              <div className="tl-kv-item">
                <dt>财务应收应付状态</dt>
                <dd>{res.financialRowsActive ? '正常生效' : '已停用隔离'}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </div>
  )
}

export interface Topic3ViewProps {
  state: SandboxState['topic3']
  chain: SandboxChainResult
  previousChain: SandboxChainResult | null
  changeTick: number
  activePresetId: string | null
  onChange: (patch: Partial<SandboxState['topic3']>) => void
  onSelectPreset: (preset: SandboxQuestionPreset) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

const COST_TYPE_OPTIONS = (Object.keys(BUSINESS_COST_TYPE_LABELS) as BusinessCostType[]).map((key) => ({
  value: key,
  label: BUSINESS_COST_TYPE_LABELS[key],
}))

export function Topic3CostsView({
  state,
  chain,
  previousChain,
  changeTick,
  activePresetId,
  onChange,
  onSelectPreset,
  onSelectNode,
  selectedNodeId,
}: Topic3ViewProps) {
  const res = chain.topic3
  const prev = previousChain?.topic3 ?? null

  const costHeaderNode: LineageNodeData = {
    id: 't3-cost-header',
    app: 'pacta',
    domain: 'cost',
    code: '示例业务费用单',
    title: `同车业务费用 · ${res.costTypeLabel}`,
    subtitle: res.includedInCompanyCost
      ? `整车 ${formatQuantity(res.vehicleTotalTons, { scale: 3, trimZeros: true, unit: '吨' })} → 切出外部 ${formatMoney(res.externalSharedCny, { currency: 'CNY' })} → ${res.headerScopeSummary}`
      : '由客户或供应商承担：属代垫往来，不计入本公司成本',
    statusLabel: !res.includedInCompanyCost ? '不计我方成本' : state.mayReconciled && !state.equalThreeWayTest ? '已跨月核平' : '预估分摊',
    statusTone: !res.includedInCompanyCost ? 'neutral' : state.mayReconciled && !state.equalThreeWayTest ? 'ok' : 'info',
    waterline: {
      summary: `表外切走 ${formatMoney(res.externalSharedCny, { currency: 'CNY' })} ｜ 本司有效 ${formatMoney(res.companyEffectiveCny, { currency: 'CNY' })}`,
      segments: [
        {
          id: 'c-own',
          label: '本司承担',
          ratio: res.vehicleTotalTons > 0 ? res.companyTotalTons / res.vehicleTotalTons : 1,
          tone: res.includedInCompanyCost ? 'ok' : 'neutral',
        },
        {
          id: 'c-ext',
          label: '表外拼车切走',
          ratio: res.vehicleTotalTons > 0 ? res.externalTons / res.vehicleTotalTons : 0,
          tone: 'warning',
        },
      ],
    },
    fullMetrics: [
      { label: '整车预估账单', value: formatMoney(res.grossEstimateCny, { currency: 'CNY' }), isNumeric: true },
      { label: '本司有效净额', value: formatMoney(res.companyEffectiveCny, { currency: 'CNY' }), tone: res.includedInCompanyCost ? 'ok' : 'muted', isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta / Richer',
      roleSummary: '业务在 Pacta 登记业务费用，财务在 Richer 履约核算确认分摊与对账',
      pagePath: 'Pacta 业务费用 / Richer 履约核算',
      actions: [
        { label: '前往真实工作区：Pacta 业务费用', app: 'pacta', href: '/trada/pacta/?view=costs' },
        { label: '前往真实工作区：Richer 履约核算', app: 'richer', href: '/trada/richer/?view=fulfillmentCosting' },
      ],
    },
  }

  return (
    <div className="tl-topic-shell">
      <TopicQuestionBar
        presets={SANDBOX_QUESTION_PRESETS['3']}
        activePresetId={activePresetId}
        headline={res.headline}
        headlineTone={!res.includedInCompanyCost ? 'warning' : state.mayReconciled ? 'ok' : 'info'}
        onSelectPreset={onSelectPreset}
      />

      <div className="tl-split-layout">
        <div className="tl-canvas-tray">
          <div className="tl-canvas-tray__head">
            <strong>同车表外切分与按实收吨位分摊示意</strong>
            <span>精确到分，总额严丝合缝不差 1 分钱</span>
          </div>

          <LineageNodeCard
            node={costHeaderNode}
            selected={selectedNodeId === costHeaderNode.id}
            onSelect={onSelectNode}
          />

          {/* 同车运费竖式算账条 */}
          <EquationSlip
            title="同车运费切分与实绩核平竖式"
            inlineSummary={`整车 ${formatMoney(res.grossEstimateCny, { currency: 'CNY' })} − 表外 ${formatMoney(res.externalSharedCny, { currency: 'CNY' })} = 本司预估 ${formatMoney(res.companyEstimateCny, { currency: 'CNY' })}`}
            items={[
              { id: 'c-gross', operator: '总', label: '物流整车预估账单', value: formatCnyValue(res.grossEstimateCny), note: `整车共 ${formatTonsValue(res.vehicleTotalTons)}` },
              {
                id: 'c-ext',
                operator: '−',
                label: '先切走表外拼车部分',
                value: formatCnyValue(res.externalSharedCny),
                note: res.externalTons > 0 ? `占 ${formatTonsValue(res.externalTons)}` : '无表外拼车',
                delta: (
                  <DeltaPill
                    before={prev?.externalSharedCny}
                    after={res.externalSharedCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              { id: 'c-est', operator: '=', label: '4 月本司预估运费', value: formatCnyValue(res.companyEstimateCny) },
              {
                id: 'c-eff',
                operator: '终',
                label: state.mayReconciled && !state.equalThreeWayTest ? '5 月实绩核平后本司有效费用' : '当前本司有效费用',
                value: formatCnyValue(res.companyEffectiveCny),
                tone: res.includedInCompanyCost ? 'ok' : 'muted',
                isResult: true,
                delta: (
                  <DeltaPill
                    before={prev?.companyEffectiveCny}
                    after={res.companyEffectiveCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
            ]}
          />

          {state.allocationScope === 'order_allocated' ? (
            <>
              <div className="tl-connector-row">
                <ArrowDown size={14} aria-hidden="true" />
                <span>
                  {state.equalThreeWayTest
                    ? '100.00 元均分 3 张等重订单：1 分钱尾差按稳定顺序归首单'
                    : '按每笔订单实收吨位占比分摊（随专题 ② 少收数量实时重算）'}
                </span>
              </div>

              <div className="tl-node-grid-2">
                {res.ledgerRows.map((row) => {
                  const allocNode: LineageNodeData = {
                    id: `t3-alloc-${row.lineKey}`,
                    app: 'richer',
                    domain: 'cost',
                    code: row.orderCode,
                    title: `${row.dealLabel} · 订单分摊`,
                    subtitle: `实收 ${formatQuantity(row.weightTons, { scale: 3, trimZeros: true, unit: '吨' })} · 占比 ${formatPercent(row.weightRatio, { scale: 2, input: 'ratio' })}${row.gotRemainderCent ? ' · 尾差 +0.01 归此单' : ''}`,
                    statusLabel: row.gotRemainderCent ? '尾差 +0.01' : row.mayDeltaCny !== 0 ? `5 月差 ${formatMoney(row.mayDeltaCny, { currency: 'CNY', currencyDisplay: 'none' })}` : '已分摊',
                    statusTone: row.gotRemainderCent ? 'info' : row.mayDeltaCny !== 0 ? 'warning' : 'ok',
                    fullMetrics: [
                      { label: '4 月报表快照', value: formatMoney(row.aprilSnapshotCny, { currency: 'CNY' }), isNumeric: true },
                      { label: '5 月跨月追平差', value: formatMoney(row.mayDeltaCny, { currency: 'CNY' }), isNumeric: true },
                      { label: '全周期累计分摊', value: formatMoney(row.fullCycleTotalCny, { currency: 'CNY' }), tone: 'ok', isNumeric: true },
                    ],
                    zeroAmountMetrics: [],
                    liveLocation: {
                      app: 'richer',
                      appLabel: 'Richer 管理会计',
                      roleSummary: '由财务团队在 Richer 履约核算核对同车分摊明细',
                      pagePath: 'Richer 履约核算',
                      actions: [
                        { label: '前往真实工作区：Richer 履约核算', app: 'richer', href: '/trada/richer/?view=fulfillmentCosting' },
                        { label: '前往真实工作区：Pacta 业务费用', app: 'pacta', href: '/trada/pacta/?view=costs' },
                      ],
                    },
                  }
                  return (
                    <LineageNodeCard
                      key={row.lineKey}
                      node={allocNode}
                      selected={selectedNodeId === allocNode.id}
                      onSelect={onSelectNode}
                    />
                  )
                })}
              </div>
            </>
          ) : (
            <div className="tl-alert-strip tl-alert-strip--info">
              <CheckCircle2 size={15} aria-hidden="true" />
              <span>
                当前设为<strong>仅挂合同杂费</strong>：不拆进单笔订单成本，只在合同汇总毛利层扣减一次，彻底避免和单笔分摊费重复计算。
              </span>
            </div>
          )}
        </div>

        <div className="tl-ledger-column">
          <section className="tl-ledger-section">
            <h3 className="tl-ledger-section__title">
              <span>自由微调参数</span>
              <Button
                variant="secondary"
                onClick={() => onChange({ equalThreeWayTest: !state.equalThreeWayTest })}
              >
                {state.equalThreeWayTest ? '切回黄油同车案' : '一键测 100 元 3 单尾差'}
              </Button>
            </h3>

            <div className="tl-controls-grid">
              <div className="tl-control-row">
                <span className="tl-control-label">费用类型（支持全部 9 类业务费用）</span>
                <ChoiceSelectControl
                  label="费用类型"
                  options={COST_TYPE_OPTIONS}
                  selectedValues={[state.costType]}
                  showEmptyOption={false}
                  onSelectedValuesChange={(values) => {
                    const next = values[0] as BusinessCostType | undefined
                    if (next) onChange({ costType: next })
                  }}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">这笔费用由谁承担</span>
                <SegmentedControl<CostBorneBy>
                  ariaLabel="费用承担方"
                  value={state.borneBy}
                  onChange={(value) => onChange({ borneBy: value })}
                  options={[
                    { value: 'company', label: '我方承担' },
                    { value: 'supplier', label: '供应商承担' },
                    { value: 'customer', label: '客户承担' },
                  ]}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">费用归属方式</span>
                <SegmentedControl<CostAllocationScope>
                  ariaLabel="费用归属方式"
                  value={state.allocationScope}
                  onChange={(value) => onChange({ allocationScope: value })}
                  options={[
                    { value: 'order_allocated', label: '按订单分摊' },
                    { value: 'contract_only', label: '仅挂合同' },
                  ]}
                />
              </div>

              {!state.equalThreeWayTest ? (
                <>
                  <div className="tl-control-row">
                    <span className="tl-control-label">
                      同车拼入的表外货吨位（当前 {formatQuantity(state.externalTons, { scale: 1, unit: '吨' })}）
                    </span>
                    <div className="tl-control-buttons">
                      <Button variant="secondary" onClick={() => onChange({ externalTons: 0 })}>无拼车 0 吨</Button>
                      <Button variant="secondary" onClick={() => onChange({ externalTons: 10 })}>拼表外 10 吨</Button>
                      <Button variant="secondary" onClick={() => onChange({ externalTons: 20 })}>拼表外 20 吨</Button>
                    </div>
                  </div>

                  <div className="tl-control-row">
                    <span className="tl-control-label">4 月已关账锁月（保护 4 月报表不被倒改）</span>
                    <Switch
                      ariaLabel="4 月是否已锁账"
                      checked={state.aprilLocked}
                      onCheckedChange={(checked) => onChange({ aprilLocked: checked })}
                    />
                  </div>

                  <div className="tl-control-row">
                    <span className="tl-control-label">5 月对账确认实际运费为 7,500 元</span>
                    <Switch
                      ariaLabel="5 月实绩核平"
                      checked={state.mayReconciled}
                      onCheckedChange={(checked) => onChange({ mayReconciled: checked })}
                    />
                  </div>
                </>
              ) : null}
            </div>
          </section>

          <section className="tl-ledger-section">
            <h3 className="tl-ledger-section__title">
              <span>只增不删的费用流水账本</span>
            </h3>
            <table className="tl-mini-table">
              <thead>
                <tr>
                  <th>日期</th>
                  <th>记账动作</th>
                  <th className="tl-num">记账金额 (CNY)</th>
                  <th className="tl-num">对有效成本影响</th>
                </tr>
              </thead>
              <tbody>
                {res.entries.map((entry) => (
                  <tr key={entry.id}>
                    <td className="tl-num">{entry.date}</td>
                    <td>{entry.entryLabel}</td>
                    <td className="tl-num">{formatMoney(entry.storedAmountCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                    <td className={`tl-num ${entry.signedEffectCny < 0 ? 'tl-tone-warning' : ''}`}>
                      {entry.signedEffectCny >= 0 ? '+' : ''}
                      {formatMoney(entry.signedEffectCny, { currency: 'CNY', currencyDisplay: 'none' })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="tl-formula-strip">
              账本算式：预估入账 + 实绩确认 − 冲销原预估 = <strong>{formatMoney(res.companyEffectiveCny, { currency: 'CNY' })}</strong>（全程保留留痕，绝不直接涂改原记录）
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
