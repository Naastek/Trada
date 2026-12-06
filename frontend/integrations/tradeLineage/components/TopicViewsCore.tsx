import { AlertTriangle, ArrowDown, CheckCircle2, Minus, Plus } from 'lucide-react'
import { Switch } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { formatMoney, formatPercent, formatQuantity, MISSING_VALUE } from '@trada/ui/format'
import { StatusBadge } from '@trada/ui/states'
import {
  BUSINESS_COST_TYPE_LABELS,
  CASE_MASTER_DATA,
  computeTopic1,
  computeTopic2,
  computeTopic3,
} from '../sandboxEngine'
import type {
  AddendumMode,
  BatchLifecycleState,
  BusinessCostType,
  CostAllocationScope,
  CostBorneBy,
  FulfillmentStage,
  LineageNodeData,
  ReturnDisposition,
  SandboxState,
  SupplyMode,
  VarianceDisposition,
} from '../types'
import { LineageNodeCard } from './LineageNodeCard'

export interface Topic1ViewProps {
  state: SandboxState['topic1']
  onChange: (patch: Partial<SandboxState['topic1']>) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

export function Topic1ContractsView({
  state,
  onChange,
  onSelectNode,
  selectedNodeId,
}: Topic1ViewProps) {
  const res = computeTopic1(state)

  const frameworkNode: LineageNodeData = {
    id: 't1-framework',
    app: 'folio',
    domain: 'contract',
    code: 'FW-1000',
    title: '年度采购/框架总协议（禁直提）',
    subtitle: res.overrideExcludedFromFramework
      ? '框架池自动排除 override 修订协议，严防父子双计'
      : '框架池 = 约定总量 − 可执行子合同（含增量协议）',
    statusLabel: '框架合同',
    statusTone: 'info',
    waterline: {
      summary: `已拆子合同 ${formatQuantity(res.frameworkAllocatedTons, { scale: 3, trimZeros: true, unit: '吨' })} / ${res.frameworkAgreedTons} 吨`,
      segments: [
        { id: 'fw-used', label: '已拆可执行子合同', ratio: res.frameworkAllocatedTons / res.frameworkAgreedTons, tone: 'brand' },
      ],
    },
    fullMetrics: [
      { label: '框架剩余可拆池', value: formatQuantity(res.frameworkRemainingTons, { scale: 3, unit: '吨' }), isNumeric: true },
      { label: '直挂订单权限', value: '100% 禁止直提', tone: 'danger' },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'folio',
      appLabel: 'Folio / Pacta',
      pagePath: 'Folio > 合同  |  Pacta > 合同管理',
      physicalTables: 'folio.contracts（document_nature = framework）',
      href: '/trada/pacta/?view=contracts',
    },
  }

  const purchaseNode: LineageNodeData = {
    id: 't1-purchase',
    app: 'folio',
    domain: 'contract',
    code: 'FC-1001',
    title: `采购主合同 · ${CASE_MASTER_DATA.goodsSupplier.name}`,
    subtitle: '一采两销配货锁货 90t + 机动敞口 10t',
    statusLabel: state.supplyMode === 'inventory_cost_trace' ? '备库不扣额度' : '可执行采购',
    statusTone: state.supplyMode === 'inventory_cost_trace' ? 'ok' : 'info',
    waterline: {
      summary: `已发 ${formatQuantity(res.purchaseDispatchedTons, { scale: 3, trimZeros: true, unit: '吨' })} · 剩余 ${formatQuantity(res.purchaseRemainingTons, { scale: 3, trimZeros: true, unit: '吨' })}`,
      segments: [
        { id: 'p-disp', label: '已发运', ratio: Math.min(1, res.purchaseDispatchedTons / res.purchaseAgreedTons), tone: 'brand' },
        { id: 'p-pre', label: '配货预占', ratio: Math.max(0, (res.purchasePreAllocatedTons - res.purchaseDispatchedTons) / res.purchaseAgreedTons), tone: 'info' },
      ],
    },
    fullMetrics: [
      { label: '签约单价', value: '40,000.00 CNY/吨', isNumeric: true },
      {
        label: state.supplyMode === 'warehouse_pool_mwac' ? 'MWAC 均价池' : '机动敞口',
        value:
          state.supplyMode === 'warehouse_pool_mwac'
            ? res.mwacUnitCostCny === null
              ? MISSING_VALUE
              : formatMoney(res.mwacUnitCostCny, { currency: 'CNY' })
            : formatQuantity(res.purchaseFlexOpenTons, { scale: 3, unit: '吨' }),
        tone: state.supplyMode === 'warehouse_pool_mwac' && res.mwacUnitCostCny === null ? 'danger' : 'default',
        isNumeric: true,
      },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta（合同履约）',
      pagePath: 'Pacta > 配货看板  |  Richer > 配货与毛利看板',
      physicalTables: 'folio.contract_supply_links / warehouse_pool_cost_buckets',
      href: '/trada/pacta/?view=allocation-matrix',
    },
  }

  const saleAlphaNode: LineageNodeData = {
    id: 't1-sale-alpha',
    app: 'pacta',
    domain: 'contract',
    code: 'FC-2001 + FC-2003',
    title: `销售归组 Alpha · ${CASE_MASTER_DATA.customerAlpha.name}`,
    subtitle:
      state.addendumMode === 'incremental'
        ? '主合同 60t + 增量补充协议 FC-2003（+20t 可直挂）'
        : '主合同 60t + 修订补充协议 FC-2003（调价至 50,000 禁直挂）',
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
      { label: '有效总量 / 有效价', value: `${formatQuantity(res.saleAlphaEffectiveTons, { scale: 1, unit: '吨' })} · ${formatMoney(res.saleAlphaEffectivePriceCny, { currency: 'CNY' })}`, isNumeric: true },
      { label: '整箱尾差固化', value: `25.012 吨 → 1,000 箱 + 尾差 ${res.splitPreview.residualTailKg} kg`, isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'richer',
      appLabel: 'Richer / Pacta',
      pagePath: 'Richer > 合同归组  |  Pacta > 合同管理',
      physicalTables: 'public.trade_deals / public.legal_contracts / folio.override_retroactive_grants',
      href: '/trada/richer/?view=business',
    },
  }

  return (
    <div className="tl-split-layout">
      <div className="tl-canvas-tray">
        <div className="tl-canvas-tray__head">
          <strong>合同层级、配货预占与整箱扣减关系图</strong>
          <span>点击任一卡片查看现网表结构与页面落点</span>
        </div>

        <LineageNodeCard
          node={frameworkNode}
          selected={selectedNodeId === frameworkNode.id}
          onSelect={onSelectNode}
        />

        <div className="tl-connector-row">
          <ArrowDown size={14} aria-hidden="true" />
          <span>一采多销配货预占（folio.contract_supply_links）· 跨归组拆单强制归销售归组</span>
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
        <div className="tl-ledger-block">
          <h3 className="tl-ledger-block__title">
            <span>1. 交互拨盘（即时重算左侧水位与下表）</span>
            <StatusBadge tone="info">纯前端 1:1 算式</StatusBadge>
          </h3>

          <div className="tl-controls-grid">
            <div className="tl-control-row">
              <span className="tl-control-label">补充协议 FC-2003 模式</span>
              <SegmentedControl<AddendumMode>
                ariaLabel="补充协议模式"
                value={state.addendumMode}
                onChange={(value) => onChange({ addendumMode: value })}
                options={[
                  { value: 'incremental', label: '增量 incremental (+20t)' },
                  { value: 'override', label: '修订 override (调价 5万)' },
                ]}
              />
            </div>

            {state.addendumMode === 'override' ? (
              <div className="tl-control-row">
                <span className="tl-control-label">回溯重算在途未锁账批次（override_retroactive_grants）</span>
                <Switch
                  ariaLabel="回溯重算在途未锁账批次"
                  checked={state.retroactiveInTransit}
                  onCheckedChange={(checked) => onChange({ retroactiveInTransit: checked })}
                />
              </div>
            ) : null}

            <div className="tl-control-row">
              <span className="tl-control-label">尝试挂单目标合同</span>
              <SegmentedControl<SandboxState['topic1']['attemptTarget']>
                ariaLabel="尝试挂单目标合同"
                value={state.attemptTarget}
                onChange={(value) => onChange({ attemptTarget: value })}
                options={[
                  { value: 'executable_sale', label: '正式销售 FC-2001' },
                  { value: 'framework_parent', label: '框架合同 FW-1000' },
                  { value: 'override_addendum', label: '修订协议 FC-2003' },
                ]}
              />
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">
                本次下单箱数（{state.orderCartons} 箱 = {formatQuantity(state.orderCartons / 40, { scale: 3, unit: '吨' })}）
              </span>
              <div className="tl-control-buttons">
                <Button
                  icon={<Minus size={14} aria-hidden="true" />}
                  variant="secondary"
                  onClick={() => onChange({ orderCartons: Math.max(200, state.orderCartons - 200) })}
                >
                  -200 箱
                </Button>
                <Button
                  icon={<Plus size={14} aria-hidden="true" />}
                  variant="secondary"
                  onClick={() => onChange({ orderCartons: Math.min(2200, state.orderCartons + 200) })}
                >
                  +200 箱
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => onChange({ orderCartons: 1200 })}
                >
                  试超主合同 1,200 箱
                </Button>
              </div>
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">跨合同整箱顺延拆分（previewCrossContractSplit）</span>
              <Switch
                ariaLabel="开启跨合同自动拆分"
                checked={state.enableCrossContractSplit}
                onCheckedChange={(checked) => onChange({ enableCrossContractSplit: checked })}
              />
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">供货与备库模式</span>
              <SegmentedControl<SupplyMode>
                ariaLabel="供货与备库模式"
                value={state.supplyMode}
                onChange={(value) => onChange({ supplyMode: value })}
                options={[
                  { value: 'direct', label: '直发扣采购' },
                  { value: 'inventory_cost_trace', label: '港口备库溯源' },
                  { value: 'warehouse_pool_mwac', label: '混放池 MWAC' },
                ]}
              />
            </div>

            {state.supplyMode === 'warehouse_pool_mwac' ? (
              <div className="tl-control-row">
                <span className="tl-control-label">模拟池内混入未定价入库行（触发熔断置 —）</span>
                <Switch
                  ariaLabel="模拟备库池混入未定价入库"
                  checked={state.mwacHasUnpricedInbound}
                  onCheckedChange={(checked) => onChange({ mwacHasUnpricedInbound: checked })}
                />
              </div>
            ) : null}
          </div>
        </div>

        <div className="tl-ledger-block">
          <h3 className="tl-ledger-block__title">
            <span>2. override 三段覆盖 & 整箱顺延实时算式</span>
          </h3>
          <table className="tl-mini-table">
            <thead>
              <tr>
                <th>批次 / 分段</th>
                <th className="tl-num">吨位</th>
                <th className="tl-num">执行单价 (CNY/吨)</th>
                <th>生效规则</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>① 已锁账批次 PD-000099</td>
                <td className="tl-num">10.000</td>
                <td className="tl-num">{formatMoney(res.saleAlphaLockedBatchPriceCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                <td>永不回溯 · 新总量 ≥ max(已锁, 已履约)</td>
              </tr>
              <tr className={state.addendumMode === 'override' ? 'is-highlight' : undefined}>
                <td>② 在途未锁账 PD-000101</td>
                <td className="tl-num">25.000</td>
                <td className="tl-num">{formatMoney(res.saleAlphaInTransitPriceCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                <td>{state.addendumMode === 'override' && state.retroactiveInTransit ? '已授权回溯重算' : 'Execution Freeze 冻结原价'}</td>
              </tr>
              <tr>
                <td>③ 未发运余量</td>
                <td className="tl-num">{formatQuantity(res.saleAlphaUnshippedRemainingTons, { scale: 3 })}</td>
                <td className="tl-num">{formatMoney(res.saleAlphaEffectivePriceCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                <td>{state.addendumMode === 'override' ? '直接合并回写父合同' : '按主合同 + 增量分别履约'}</td>
              </tr>
            </tbody>
          </table>

          <div className="tl-formula-strip">
            整箱顺延拆分：主合同余 25.012t → floor(25012 ÷ 25) = <strong>1,000 箱</strong>（尾差 12kg 固化）
            ｜ 主合同承接 <strong>{res.splitPreview.allocatedOnBaseCartons} 箱</strong>
            ｜ 顺延 FC-2003 <strong>{res.splitPreview.spilledToAddendumCartons} 箱</strong>
            ｜ 超发预警 <strong className={res.splitPreview.overflowCartons > 0 ? 'tl-tone-danger' : ''}>{res.splitPreview.overflowCartons} 箱</strong>
          </div>
        </div>
      </div>
    </div>
  )
}

export interface Topic2ViewProps {
  state: SandboxState['topic2']
  onChange: (patch: Partial<SandboxState['topic2']>) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

export function Topic2FulfillmentView({
  state,
  onChange,
  onSelectNode,
  selectedNodeId,
}: Topic2ViewProps) {
  const res = computeTopic2(state)

  const batchNode: LineageNodeData = {
    id: 't2-batch',
    app: 'pacta',
    domain: 'fulfillment',
    code: 'PD-000101 · PV-000088',
    title: '发运批次与同源 PDF 制单快照',
    subtitle: res.pdfGenerated
      ? `已生成《提货委托书》与《送货单》（司机身份证脱敏为 ${res.deliverySheetDriverIdDisplay}）`
      : '尚未排车导出 PDF 单据',
    statusLabel: state.lifecycle === 'active' ? (state.stage === 'received' ? '已签收' : state.stage === 'dispatched_pdf' ? '在途冻结' : '待提货') : '已作废隔离',
    statusTone: state.lifecycle === 'active' ? (res.shortageCartons > 0 ? 'warning' : 'ok') : 'danger',
    waterline: {
      summary: `实收 ${res.receivedCartons} 箱 · 少收 ${res.shortageCartons} 箱 / 实提 ${res.dispatchedCartons} 箱`,
      segments: [
        { id: 't2-recv', label: '实收', ratio: res.receivedCartons / res.dispatchedCartons, tone: 'ok' },
        { id: 't2-short', label: '少收差额', ratio: res.shortageCartons / res.dispatchedCartons, tone: 'warning' },
      ],
    },
    fullMetrics: [
      { label: '单据冻结购方', value: `${res.frozenBuyerName}（现网主档：${res.liveFolioBuyerName}）` },
      { label: '冻结销售单价', value: `${formatMoney(res.frozenSaleUnitPriceCny, { currency: 'CNY' })}（父合同：${formatMoney(res.liveParentSaleUnitPriceCny, { currency: 'CNY' })}）`, isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta / FormDesk',
      pagePath: 'Pacta > 订单管理 / 制单台  |  FormDesk',
      physicalTables: 'pacta.dispatch_batches / pacta.dispatch_documents / public.executions',
      href: '/trada/pacta/?view=orders',
    },
  }

  const saleQuotaNode: LineageNodeData = {
    id: 't2-sale-quota',
    app: 'pacta',
    domain: 'contract',
    code: '销售侧 FC-2001',
    title: '销售合同额度与应收回补',
    subtitle: state.varianceDisposition === 'keep_open' ? 'variance_disposition = keep_open（差额回补待补发）' : 'variance_disposition = close_as_fulfilled（视同履约完结）',
    statusLabel: res.saleContractRestoredCartons > 0 ? `回补 ${res.saleContractRestoredCartons} 箱` : '不回补',
    statusTone: res.saleContractRestoredCartons > 0 ? 'ok' : 'neutral',
    fullMetrics: [
      { label: '销售扣减箱数', value: `${res.saleContractDeductedCartons} 箱`, isNumeric: true },
      { label: '履约收入 (CNY)', value: formatMoney(res.saleRevenueCny, { currency: 'CNY' }), isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'richer',
      appLabel: 'Richer（管理会计）',
      pagePath: 'Richer > 履约核算 > 履约核算台账',
      physicalTables: 'public.executions（frozen_sale_unit_price）',
      href: '/trada/richer/?view=fulfillmentCosting',
    },
  }

  const purchaseQuotaNode: LineageNodeData = {
    id: 't2-purchase-quota',
    app: 'richer',
    domain: 'cost',
    code: '采购侧 FC-1001',
    title: '采购额度、应付成本与货损赔付',
    subtitle: state.returnDisposition === 'reusable' ? 'return_disposition = reusable（好货退回同步回补）' : 'return_disposition = damaged_loss（锁死按实提 1,000 箱付货款）',
    statusLabel: state.returnDisposition === 'damaged_loss' && res.shortageCartons > 0 ? '途损锁死实提' : `回补 ${res.purchaseContractRestoredCartons} 箱`,
    statusTone: state.returnDisposition === 'damaged_loss' && res.shortageCartons > 0 ? 'danger' : 'ok',
    fullMetrics: [
      { label: '采购扣减箱数', value: `${res.purchaseContractDeductedCartons} 箱`, isNumeric: true },
      { label: '采购应付成本', value: formatMoney(res.purchaseCostCny, { currency: 'CNY' }), isNumeric: true },
      {
        label: '未获赔净途损',
        value: formatMoney(res.unrecoveredDamageLossCny, { currency: 'CNY' }),
        tone: res.unrecoveredDamageLossCny > 0 ? 'danger' : 'muted',
        isNumeric: true,
      },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta（合同履约）',
      pagePath: 'Pacta > 费用管理 > 差额与赔付',
      physicalTables: 'public.contract_amount_items（赔付冲回）',
      href: '/trada/pacta/?view=costs&tab=claims',
    },
  }

  return (
    <div className="tl-split-layout">
      <div className="tl-canvas-tray">
        <div className="tl-canvas-tray__head">
          <strong>履约单据冻结快照与 2×2 退货/途损采销解耦图</strong>
          <span>历史已出单严格免疫主档改名与父合同调价</span>
        </div>

        <LineageNodeCard
          node={batchNode}
          selected={selectedNodeId === batchNode.id}
          onSelect={onSelectNode}
        />

        <div className="tl-connector-row">
          <ArrowDown size={14} aria-hidden="true" />
          <span>采销双侧解耦回补矩阵：销售看 variance_disposition，采购看 return_disposition</span>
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

        <div className={`tl-alert-strip ${res.financialRowsActive ? 'tl-alert-strip--info' : 'tl-alert-strip--warning'}`}>
          {res.financialRowsActive ? <CheckCircle2 size={15} aria-hidden="true" /> : <AlertTriangle size={15} aria-hidden="true" />}
          <span>{res.lifecycleNote}</span>
        </div>
      </div>

      <div className="tl-ledger-column">
        <div className="tl-ledger-block">
          <h3 className="tl-ledger-block__title">
            <span>1. 推演动作与快照免疫实验</span>
          </h3>
          <div className="tl-controls-grid">
            <div className="tl-control-row">
              <span className="tl-control-label">物流状态推进</span>
              <SegmentedControl<FulfillmentStage>
                ariaLabel="物流状态推进"
                value={state.stage}
                onChange={(value) => onChange({ stage: value })}
                options={[
                  { value: 'ordered', label: '① 下单待提' },
                  { value: 'dispatched_pdf', label: '② 排车导出 PDF' },
                  { value: 'received', label: '③ 登记签收' },
                ]}
              />
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">模拟主档改名（验证历史快照不变）</span>
              <Switch
                ariaLabel="模拟修改 Folio 主体名称"
                checked={state.folioEntityRenamed}
                onCheckedChange={(checked) => onChange({ folioEntityRenamed: checked })}
              />
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">模拟父合同调价至 50,000（验证 frozen 单价不变）</span>
              <Switch
                ariaLabel="模拟父合同调价"
                checked={state.parentPriceRevised}
                onCheckedChange={(checked) => onChange({ parentPriceRevised: checked })}
              />
            </div>

            <div className="tl-ledger-divider" />

            <div className="tl-control-row">
              <span className="tl-control-label">签收少收箱数（当前 {res.shortageCartons} 箱 = {formatQuantity(res.shortageTons, { scale: 3, unit: '吨' })}）</span>
              <div className="tl-control-buttons">
                <Button variant="secondary" onClick={() => onChange({ stage: 'received', shortageCartons: 0 })}>无少收 0 箱</Button>
                <Button variant="secondary" onClick={() => onChange({ stage: 'received', shortageCartons: 40 })}>少收 40 箱</Button>
                <Button variant="secondary" onClick={() => onChange({ stage: 'received', shortageCartons: 80 })}>少收 80 箱</Button>
              </div>
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">销售敞口处置（variance_disposition）</span>
              <SegmentedControl<VarianceDisposition>
                ariaLabel="销售敞口处置"
                value={state.varianceDisposition}
                onChange={(value) => onChange({ varianceDisposition: value })}
                options={[
                  { value: 'keep_open', label: '保留待补发（回补销售）' },
                  { value: 'close_as_fulfilled', label: '差额完结（不回补）' },
                ]}
              />
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">采购货物去向（return_disposition）</span>
              <SegmentedControl<ReturnDisposition>
                ariaLabel="采购货物去向"
                value={state.returnDisposition}
                onChange={(value) => onChange({ returnDisposition: value })}
                options={[
                  { value: 'reusable', label: '好货退回（回补采购）' },
                  { value: 'damaged_loss', label: '在途货损（不回补）' },
                ]}
              />
            </div>

            {state.returnDisposition === 'damaged_loss' && res.shortageCartons > 0 ? (
              <div className="tl-control-row">
                <span className="tl-control-label">物流赔付冲回（contract_amount_items）</span>
                <div className="tl-control-buttons">
                  <Button variant="secondary" onClick={() => onChange({ damageClaimAmountCny: 0 })}>未获赔 0</Button>
                  <Button variant="secondary" onClick={() => onChange({ damageClaimAmountCny: 25000 })}>获赔 25,000 CNY</Button>
                </div>
              </div>
            ) : null}

            <div className="tl-ledger-divider" />

            <div className="tl-control-row">
              <span className="tl-control-label">撤单与回收站恢复保护</span>
              <SegmentedControl<BatchLifecycleState>
                ariaLabel="批次生命周期状态"
                value={state.lifecycle}
                onChange={(value) => onChange({ lifecycle: value })}
                options={[
                  { value: 'active', label: '正常履约' },
                  { value: 'cancelled', label: '作废撤单' },
                  { value: 'recycle_bin', label: '回收站' },
                  { value: 'restored', label: '回收站恢复' },
                ]}
              />
            </div>
          </div>
        </div>

        <div className="tl-ledger-block">
          <h3 className="tl-ledger-block__title">
            <span>2. 同源 PDF 脱敏 & 采销扣减对比表</span>
          </h3>
          <dl className="tl-kv-grid">
            <div className="tl-kv-item">
              <dt>提货委托书司机身份证</dt>
              <dd>{res.pickupSheetDriverIdDisplay}</dd>
            </div>
            <div className="tl-kv-item">
              <dt>送货单司机身份证</dt>
              <dd>{res.deliverySheetDriverIdDisplay}（自动脱敏）</dd>
            </div>
            <div className="tl-kv-item">
              <dt>deleted_reason 保护标记</dt>
              <dd>{res.deletedReason ?? MISSING_VALUE}</dd>
            </div>
            <div className="tl-kv-item">
              <dt>财务衍生行状态</dt>
              <dd>{res.financialRowsActive ? '活跃生效' : '已永久停用（恢复不复活）'}</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  )
}

export interface Topic3ViewProps {
  state: SandboxState['topic3']
  onChange: (patch: Partial<SandboxState['topic3']>) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

const COST_TYPE_OPTIONS = (Object.keys(BUSINESS_COST_TYPE_LABELS) as BusinessCostType[]).map((key) => ({
  value: key,
  label: BUSINESS_COST_TYPE_LABELS[key],
}))

export function Topic3CostsView({
  state,
  onChange,
  onSelectNode,
  selectedNodeId,
}: Topic3ViewProps) {
  const res = computeTopic3(state)

  const costHeaderNode: LineageNodeData = {
    id: 't3-cost-header',
    app: 'pacta',
    domain: 'cost',
    code: 'BC-000051',
    title: `统一业务费用 · ${res.costTypeLabel}`,
    subtitle: res.includedInCompanyCost
      ? `整车 ${formatQuantity(res.vehicleTotalTons, { scale: 3, unit: '吨' })} → 切表外 ${formatMoney(res.externalSharedCny, { currency: 'CNY' })} → 费用头 deal_id: ${res.headerDealIdDisplay}`
      : '客户/供应商承担：代垫往来，不入我方毛利成本',
    statusLabel: !res.includedInCompanyCost ? '不入我方成本' : state.mayReconciled && !state.equalThreeWayTest ? '已核平 reconciled' : '预估态',
    statusTone: !res.includedInCompanyCost ? 'neutral' : state.mayReconciled && !state.equalThreeWayTest ? 'ok' : 'warning',
    waterline: {
      summary: `表外切分 ${formatMoney(res.externalSharedCny, { currency: 'CNY' })} ｜ 本司有效 ${formatMoney(res.companyEffectiveCny, { currency: 'CNY' })}`,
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
      pagePath: 'Pacta > 费用管理 > 业务费用  |  Richer > 履约核算',
      physicalTables: 'public.other_cost_items / other_cost_entries / other_cost_allocation_ledger',
      href: '/trada/pacta/?view=costs',
    },
  }

  return (
    <div className="tl-split-layout">
      <div className="tl-canvas-tray">
        <div className="tl-canvas-tray__head">
          <strong>派车组 PV-000088 表外切分与按吨位分摊流向图</strong>
          <span>整数分 + 0.1kg 精度 · Hamilton 最大余数法</span>
        </div>

        <LineageNodeCard
          node={costHeaderNode}
          selected={selectedNodeId === costHeaderNode.id}
          onSelect={onSelectNode}
        />

        {state.allocationScope === 'order_allocated' ? (
          <>
            <div className="tl-connector-row">
              <ArrowDown size={14} aria-hidden="true" />
              <span>
                {state.equalThreeWayTest
                  ? '100.00 CNY 均分同吨位 3 单：尾差 +0.01 CNY 按 lineKey 字典序精准归首单 line:FL-001'
                  : '跨 Alpha / Beta 两归组按实收吨位权重分摊（费用头 deal_id 自动留空 —）'}
              </span>
            </div>

            <div className="tl-node-grid-2">
              {res.ledgerRows.map((row) => {
                const allocNode: LineageNodeData = {
                  id: `t3-alloc-${row.lineKey}`,
                  app: 'richer',
                  domain: 'cost',
                  code: row.orderCode,
                  title: `${row.dealLabel} 订单分摊`,
                  subtitle: `实收 ${formatQuantity(row.weightTons, { scale: 3, unit: '吨' })} · 权重 ${formatPercent(row.weightRatio, { scale: 2, input: 'ratio' })}${row.gotRemainderCent ? ' · 尾差 +0.01 归此单' : ''}`,
                  statusLabel: row.gotRemainderCent ? '尾差 +0.01' : row.mayDeltaCny !== 0 ? `5月差 ${formatMoney(row.mayDeltaCny, { currency: 'CNY', currencyDisplay: 'none' })}` : '已分摊',
                  statusTone: row.gotRemainderCent ? 'info' : row.mayDeltaCny !== 0 ? 'warning' : 'ok',
                  fullMetrics: [
                    { label: '4月冻结快照', value: formatMoney(row.aprilSnapshotCny, { currency: 'CNY' }), isNumeric: true },
                    { label: '5月跨月调整', value: formatMoney(row.mayDeltaCny, { currency: 'CNY' }), isNumeric: true },
                    { label: '全周期累计', value: formatMoney(row.fullCycleTotalCny, { currency: 'CNY' }), tone: 'ok', isNumeric: true },
                  ],
                  zeroAmountMetrics: [],
                  liveLocation: {
                    app: 'richer',
                    appLabel: 'Richer（管理会计）',
                    pagePath: 'Richer > 履约核算 > 同车运费分摊',
                    physicalTables: 'public.other_cost_order_allocations / other_cost_allocation_ledger',
                    href: '/trada/richer/?view=fulfillmentCosting',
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
              当前为 <strong>仅挂合同（contract_only）</strong>：不写入单笔订单分摊表，归组毛利层通过 <code>isCompanyContractOnlyBusinessCost</code> 统一扣减，杜绝与单笔快照重复计算。
            </span>
          </div>
        )}
      </div>

      <div className="tl-ledger-column">
        <div className="tl-ledger-block">
          <h3 className="tl-ledger-block__title">
            <span>1. 费用参数与跨月核平控制</span>
            <Button
              variant="secondary"
              onClick={() => onChange({ equalThreeWayTest: !state.equalThreeWayTest })}
            >
              {state.equalThreeWayTest ? '切回黄油主线案' : '一键测 100 元 3 单尾差'}
            </Button>
          </h3>

          <div className="tl-controls-grid">
            <div className="tl-control-row">
              <span className="tl-control-label">9 类费用类型</span>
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
              <span className="tl-control-label">承担方（borne_by）</span>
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
              <span className="tl-control-label">挂靠范围</span>
              <SegmentedControl<CostAllocationScope>
                ariaLabel="费用挂靠范围"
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
                    表外拼车吨位（{formatQuantity(state.externalTons, { scale: 1, unit: '吨' })}）
                  </span>
                  <div className="tl-control-buttons">
                    <Button variant="secondary" onClick={() => onChange({ externalTons: 0 })}>无拼车 0t</Button>
                    <Button variant="secondary" onClick={() => onChange({ externalTons: 10 })}>拼表外 10t</Button>
                    <Button variant="secondary" onClick={() => onChange({ externalTons: 20 })}>拼表外 20t</Button>
                  </div>
                </div>

                <div className="tl-control-row">
                  <span className="tl-control-label">4 月已锁账（禁止回改 4 月历史快照）</span>
                  <Switch
                    ariaLabel="4 月是否已锁账"
                    checked={state.aprilLocked}
                    onCheckedChange={(checked) => onChange({ aprilLocked: checked })}
                  />
                </div>

                <div className="tl-control-row">
                  <span className="tl-control-label">5 月实绩核平（确认 7,500 CNY，原子追加 actual + offset）</span>
                  <Switch
                    ariaLabel="5 月实绩核平"
                    checked={state.mayReconciled}
                    onCheckedChange={(checked) => onChange({ mayReconciled: checked })}
                  />
                </div>
              </>
            ) : null}
          </div>
        </div>

        <div className="tl-ledger-block">
          <h3 className="tl-ledger-block__title">
            <span>2. 追加式非负分录账本（other_cost_entries）</span>
          </h3>
          <table className="tl-mini-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>分录类型</th>
                <th className="tl-num">库内正数 (CNY)</th>
                <th className="tl-num">净额效果</th>
              </tr>
            </thead>
            <tbody>
              {res.entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="tl-num">{entry.date}</td>
                  <td>{entry.entryType}</td>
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
            库内全存非负正数；算式：<strong>effective = Σ estimate + Σ actual − Σ offset = {formatMoney(res.companyEffectiveCny, { currency: 'CNY' })}</strong>
          </div>
        </div>
      </div>
    </div>
  )
}
