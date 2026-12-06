import { AlertTriangle, ArrowLeftRight, Lock, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Checkbox, Switch } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { formatMoney, formatPercent, MISSING_VALUE } from '@trada/ui/format'
import { StatusBadge } from '@trada/ui/states'
import {
  computeTopic4,
  computeTopic5,
  computeTopic6,
  INVOICE_RETURN_REASON_LABELS,
} from '../sandboxEngine'
import type {
  InvoiceAllocMode,
  InvoiceReturnReasonCode,
  LineageNodeData,
  MarginLayer,
  PaymentScenario,
  SandboxState,
} from '../types'
import { LineageNodeCard } from './LineageNodeCard'

const RETURN_REASON_OPTIONS = (Object.keys(INVOICE_RETURN_REASON_LABELS) as InvoiceReturnReasonCode[]).map((key) => ({
  value: key,
  label: INVOICE_RETURN_REASON_LABELS[key],
}))

export interface Topic4ViewProps {
  state: SandboxState['topic4']
  onChange: (patch: Partial<SandboxState['topic4']>) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

export function Topic4InvoiceDualView({
  state,
  onChange,
  onSelectNode,
  selectedNodeId,
}: Topic4ViewProps) {
  const res = computeTopic4(state)

  const pactaCardNode: LineageNodeData = {
    id: 't4-pacta-pi',
    app: 'pacta',
    domain: 'invoice',
    code: 'PI-000019',
    title: '按卡批量交票协同（零金额视图）',
    subtitle: '1B 识票仅回显 8 个票头字段 · 原件仅提交本人可读（主管亦不可看下属）',
    statusLabel: !state.submittedBySales ? '待提交' : state.financeAction === 'returned' ? '已退回' : state.financeAction === 'booked' ? '已入账' : '待核验',
    statusTone: state.financeAction === 'returned' ? 'danger' : state.financeAction === 'booked' ? 'ok' : 'info',
    fullMetrics: [],
    zeroAmountMetrics: [
      { label: '单价 / 总额 / 税额', value: '物理无此列', tone: 'muted' },
      { label: 'PD-000101 微状态', value: res.pactaZeroAmountStatus.alphaInvoiceStatus },
      { label: 'PD-000102 微状态', value: res.pactaZeroAmountStatus.betaInvoiceStatus },
    ],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta（合同履约）',
      pagePath: 'Pacta > 发票提交',
      physicalTables: 'pacta.invoice_submissions / pacta.order_finance_status_projections',
      href: '/trada/pacta/?view=invoices',
    },
  }

  const richerCardNode: LineageNodeData = {
    id: 't4-richer-inv',
    app: 'richer',
    domain: 'invoice',
    code: 'INV-000031',
    title: '财务发票账本与多对多拆挂',
    subtitle: state.invoiceVoided
      ? '发票已作废，关联单据未票余额全部回退'
      : `不含税 ${formatMoney(res.invoiceNetWithoutTaxCny, { currency: 'CNY' })} + 13% 税额 ${formatMoney(res.invoiceTaxCny, { currency: 'CNY' })}`,
    statusLabel: res.redInvoiceBlockedReason ? '红冲被拦截' : state.invoiceVoided ? '已作废' : state.financeAction === 'booked' ? '已拆挂入账' : '待财务核验',
    statusTone: res.redInvoiceBlockedReason ? 'danger' : state.invoiceVoided ? 'neutral' : state.financeAction === 'booked' ? 'ok' : 'warning',
    waterline: {
      summary: `净已票 ${formatMoney(res.effectiveNetInvoiceCny, { currency: 'CNY' })} / 关联单据总额 1,936,000.00 CNY`,
      segments: [
        { id: 'inv-net', label: '净已票', ratio: Math.min(1, res.effectiveNetInvoiceCny / 1936000), tone: 'info' },
      ],
    },
    fullMetrics: [
      { label: '蓝票原价税合计', value: formatMoney(res.invoiceGrossCny, { currency: 'CNY' }), isNumeric: true },
      { label: '已核销收款（红冲底线）', value: formatMoney(res.paidOnInvoiceCny, { currency: 'CNY' }), tone: 'warning', isNumeric: true },
      { label: '红冲后有效净额', value: formatMoney(res.effectiveNetInvoiceCny, { currency: 'CNY' }), tone: 'ok', isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'richer',
      appLabel: 'Richer（管理会计）',
      pagePath: 'Richer > 应收应付 > 发票管理',
      physicalTables: 'public.ar_ap_invoices / public.ar_ap_invoice_allocations',
      href: '/trada/richer/?view=finance&subview=invoices',
    },
  }

  return (
    <div className="tl-dual-grid">
      {/* Left: Pacta zero-amount */}
      <div className="tl-dual-pane tl-dual-pane--pacta">
        <div className="tl-dual-pane__head">
          <strong>左端：Pacta 业务端（物理零金额区）</strong>
          <StatusBadge tone="info">零金额脱敏</StatusBadge>
        </div>

        <LineageNodeCard
          node={pactaCardNode}
          mode="zero-amount"
          selected={selectedNodeId === pactaCardNode.id}
          onSelect={onSelectNode}
        />

        <div className="tl-ledger-block">
          <h3 className="tl-ledger-block__title">
            <span>1B 识票严格回显 8 项票头字段</span>
          </h3>
          <dl className="tl-kv-grid">
            {res.pactaEightHeaderFields.map((field) => (
              <div className="tl-kv-item" key={field.label}>
                <dt>{field.label}</dt>
                <dd>{field.value}</dd>
              </div>
            ))}
          </dl>
          <div className="tl-control-buttons">
            <Button
              variant={state.submittedBySales ? 'secondary' : 'primary'}
              onClick={() => onChange({ submittedBySales: !state.submittedBySales })}
            >
              {state.submittedBySales ? '撤回重新上传交票' : '上传发票识票并提交'}
            </Button>
          </div>
          {res.pactaZeroAmountStatus.returnCodeMessage ? (
            <div className="tl-alert-strip tl-alert-strip--warning">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{res.pactaZeroAmountStatus.returnCodeMessage}</span>
            </div>
          ) : null}
        </div>
      </div>

      {/* Center: Core PG security bridge */}
      <div className="tl-dual-bridge" aria-label="Core PG 跨端安全同步桥">
        <span className="tl-dual-bridge__badge">Core PG 安全同步桥</span>
        <ArrowLeftRight size={18} aria-hidden="true" />
        <div className="tl-dual-bridge__item">
          <strong>Pacta → Richer</strong>
          <span>同库零延迟进入待核验队列；原件附件 ID 严格本人隔离</span>
        </div>
        <div className="tl-dual-bridge__item">
          <strong>Richer → Pacta</strong>
          <span>事务内原子回写离散状态枚举（未/部分/已开票），退回仅传 7 种标准码</span>
        </div>
      </div>

      {/* Right: Richer finance */}
      <div className="tl-dual-pane tl-dual-pane--richer">
        <div className="tl-dual-pane__head">
          <strong>右端：Richer 财务端（含税账本与多对多拆挂）</strong>
          <StatusBadge tone="warning">含税金额全量</StatusBadge>
        </div>

        <LineageNodeCard
          node={richerCardNode}
          mode="full"
          selected={selectedNodeId === richerCardNode.id}
          onSelect={onSelectNode}
        />

        <div className="tl-ledger-block">
          <div className="tl-controls-grid">
            <div className="tl-control-row">
              <span className="tl-control-label">财务核验动作</span>
              <SegmentedControl<SandboxState['topic4']['financeAction']>
                ariaLabel="财务核验动作"
                value={state.financeAction}
                onChange={(value) => onChange({ financeAction: value, invoiceVoided: false })}
                options={[
                  { value: 'pending', label: '待核验' },
                  { value: 'returned', label: '标准码退回' },
                  { value: 'booked', label: '核验入账' },
                ]}
              />
            </div>

            {state.financeAction === 'returned' ? (
              <div className="tl-control-row">
                <span className="tl-control-label">7 种标准退回原因</span>
                <ChoiceSelectControl
                  label="退回原因"
                  options={RETURN_REASON_OPTIONS}
                  selectedValues={[state.returnReason]}
                  showEmptyOption={false}
                  onSelectedValuesChange={(values) => {
                    const next = values[0] as InvoiceReturnReasonCode | undefined
                    if (next) onChange({ returnReason: next })
                  }}
                />
              </div>
            ) : null}

            <div className="tl-control-row">
              <span className="tl-control-label">多对多拆挂模式</span>
              <SegmentedControl<InvoiceAllocMode>
                ariaLabel="多对多拆挂模式"
                value={state.allocMode}
                onChange={(value) => onChange({ allocMode: value })}
                options={[
                  { value: 'manual', label: '手填拆挂' },
                  { value: 'auto_unbilled_weight', label: '未票权重拆挂' },
                  { value: 'contract_pre_invoice', label: '合同预开下推' },
                ]}
              />
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">红字发票冲销（已收款 60 万，红冲超 60 万即触发 409）</span>
              <div className="tl-control-buttons">
                <Button variant="secondary" onClick={() => onChange({ redInvoiceAmountCny: 0, invoiceVoided: false })}>无红冲</Button>
                <Button variant="secondary" onClick={() => onChange({ redInvoiceAmountCny: 400000, invoiceVoided: false })}>红冲 40 万</Button>
                <Button variant="secondary" onClick={() => onChange({ redInvoiceAmountCny: 700000, invoiceVoided: false })}>试红冲 70 万 (409)</Button>
                <Button variant="secondary" onClick={() => onChange({ invoiceVoided: !state.invoiceVoided })}>
                  {state.invoiceVoided ? '恢复有效' : '作废发票'}
                </Button>
              </div>
            </div>
          </div>

          {res.redInvoiceBlockedReason ? (
            <div className="tl-alert-strip tl-alert-strip--danger" role="alert">
              <ShieldAlert size={15} aria-hidden="true" />
              <span>{res.redInvoiceBlockedReason}</span>
            </div>
          ) : null}

          <table className="tl-mini-table">
            <thead>
              <tr>
                <th>关联订单</th>
                <th className="tl-num">应结含税</th>
                <th className="tl-num">本次拆挂</th>
                <th className="tl-num">未票余额</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {res.allocations.map((row) => (
                <tr key={row.orderCode}>
                  <td>{row.orderCode}</td>
                  <td className="tl-num">{formatMoney(row.settledTaxIncludedCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                  <td className="tl-num">{formatMoney(row.allocatedInvoiceCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                  <td className="tl-num">{formatMoney(row.unbilledBalanceCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                  <td><StatusBadge tone={row.statusLabel === '已开票' ? 'ok' : row.statusLabel === '部分开票' ? 'info' : 'neutral'}>{row.statusLabel}</StatusBadge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

export interface Topic5ViewProps {
  state: SandboxState['topic5']
  onChange: (patch: Partial<SandboxState['topic5']>) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

export function Topic5SettlementDualView({
  state,
  onChange,
  onSelectNode,
  selectedNodeId,
}: Topic5ViewProps) {
  const res = computeTopic5(state)

  const pactaLockNode: LineageNodeData = {
    id: 't5-pacta-lock',
    app: 'pacta',
    domain: 'lock',
    code: 'PD-000101',
    title: '业务端订单微状态与反向锁账护栏',
    subtitle: res.isAnyLockActive
      ? `命中 ${res.activeLockSources.length} 项下游财务锁，删改受阻但补传签收单放行`
      : '当前无活跃财务锁，业务端可正常修订',
    statusLabel: res.isAnyLockActive ? '已锁账' : '可编辑',
    statusTone: res.isAnyLockActive ? 'warning' : 'ok',
    locked: res.isAnyLockActive,
    lockSource: res.activeLockSources.join(' / '),
    fullMetrics: [],
    zeroAmountMetrics: [
      { label: '对账状态', value: res.pactaProjection.statementStatus },
      { label: '收付状态', value: res.pactaProjection.paymentStatus },
      { label: '锁账拦截来源数', value: `${res.activeLockSources.length} 项（已脱敏）` },
    ],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta（合同履约）',
      pagePath: 'Pacta > 订单管理',
      physicalTables: 'pacta.order_finance_status_projections / acquireCanonicalSourceAndBatchLocks',
      href: '/trada/pacta/?view=orders',
    },
  }

  const richerStatementNode: LineageNodeData = {
    id: 't5-richer-st',
    app: 'richer',
    domain: 'settlement',
    code: 'ST-000009 · PAY-000015',
    title: '跨合同账期对账单与水单核销',
    subtitle: res.estimatedFreightLockedOnConfirm
      ? '确认瞬间已自动原子追加 actual + offset（锁实际冲预估）'
      : '支持同主体同币种跨合同/跨归组混包对账',
    statusLabel: state.statementConfirmed ? '已确认锁账' : '草稿待确认',
    statusTone: state.statementConfirmed ? 'ok' : 'neutral',
    waterline: {
      summary: `已核销 ${formatMoney(res.actualAppliedPaymentCny, { currency: 'CNY' })} · 剩余敞口 ${formatMoney(res.remainingReceivableCny, { currency: 'CNY' })}`,
      segments: [
        {
          id: 'st-paid',
          label: '已核销',
          ratio: res.statementTotalCny > 0 ? Math.min(1, res.actualAppliedPaymentCny / res.statementTotalCny) : 0,
          tone: 'ok',
        },
      ],
    },
    fullMetrics: [
      { label: '对账打包总额', value: formatMoney(res.statementTotalCny, { currency: 'CNY' }), isNumeric: true },
      { label: '本次可核销封顶', value: formatMoney(res.dualPathInvoiceAllocCapCny, { currency: 'CNY' }), tone: 'default', isNumeric: true },
      { label: '剩余应收敞口', value: formatMoney(res.remainingReceivableCny, { currency: 'CNY' }), isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'richer',
      appLabel: 'Richer（管理会计）',
      pagePath: 'Richer > 应收应付 > 账期对账单 / 收付款核销',
      physicalTables: 'public.ar_ap_statements / ar_ap_statement_lines / ar_ap_payments',
      href: '/trada/richer/?view=finance&subview=statements',
    },
  }

  const updateLock = (key: keyof SandboxState['topic5']['locks'], checked: boolean) => {
    onChange({
      locks: { ...state.locks, [key]: checked },
      statementConfirmed: key === 'statementConfirmed' ? checked : state.statementConfirmed,
    })
  }

  return (
    <div className="tl-dual-grid">
      {/* Left: Pacta live lock test */}
      <div className="tl-dual-pane tl-dual-pane--pacta">
        <div className="tl-dual-pane__head">
          <strong>左端：Pacta 业务端（亲手触发 5 类操作实测）</strong>
          <StatusBadge tone={res.isAnyLockActive ? 'warning' : 'ok'}>
            {res.isAnyLockActive ? '财务反向锁账中' : '已解锁'}
          </StatusBadge>
        </div>

        <LineageNodeCard
          node={pactaLockNode}
          mode="zero-amount"
          selected={selectedNodeId === pactaLockNode.id}
          onSelect={onSelectNode}
        />

        <div className="tl-ledger-block">
          <h3 className="tl-ledger-block__title">
            <span>点击下方按钮验证 409 拦阻 vs 补传签收单放行</span>
          </h3>
          <div className="tl-control-buttons">
            <Button variant="secondary" onClick={() => onChange({ lastPactaAction: 'edit_qty' })}>改实收箱数</Button>
            <Button variant="danger" onClick={() => onChange({ lastPactaAction: 'delete_order' })}>删除订单</Button>
            <Button variant="secondary" onClick={() => onChange({ lastPactaAction: 'edit_cost' })}>改业务费用</Button>
            <Button variant="danger" onClick={() => onChange({ lastPactaAction: 'delete_contract' })}>删除上游合同</Button>
            <Button variant="primary" onClick={() => onChange({ lastPactaAction: 'upload_pod' })}>补传签收单</Button>
          </div>

          {res.pactaActionFeedback ? (
            <div
              className={`tl-alert-strip ${res.pactaActionFeedback.allowed ? 'tl-alert-strip--ok' : 'tl-alert-strip--danger'}`}
              role="alert"
            >
              {res.pactaActionFeedback.allowed ? (
                <ShieldCheck size={15} aria-hidden="true" />
              ) : (
                <ShieldAlert size={15} aria-hidden="true" />
              )}
              <span>{res.pactaActionFeedback.message}</span>
            </div>
          ) : (
            <div className="tl-formula-strip">
              提示：点击左侧前 4 个删改按钮观察 409 脱敏拦截；点击「补传签收单」观察 200 绿灯放行；也可以在右端关闭所有财务锁后复测。
            </div>
          )}
        </div>
      </div>

      {/* Center: Lock bridge */}
      <div className="tl-dual-bridge" aria-label="反向锁账与微状态同步桥">
        <span className="tl-dual-bridge__badge">反向锁账护栏</span>
        <Lock size={18} aria-hidden="true" />
        <div className="tl-dual-bridge__item">
          <strong>5 类财务锁实时联动</strong>
          <span>任一开启即向下游 Pacta 投射锁态并拦截删改，但仅传脱敏计数</span>
        </div>
        <div className="tl-dual-bridge__item">
          <strong>并发死锁免疫</strong>
          <span>acquireCanonicalSourceAndBatchLocks 按字典序先锁债权源再锁批次</span>
        </div>
      </div>

      {/* Right: Richer statement & payment */}
      <div className="tl-dual-pane tl-dual-pane--richer">
        <div className="tl-dual-pane__head">
          <strong>右端：Richer 财务端（打包对账 · 核销封顶 · 5 锁拨盘）</strong>
        </div>

        <LineageNodeCard
          node={richerStatementNode}
          mode="full"
          selected={selectedNodeId === richerStatementNode.id}
          onSelect={onSelectNode}
        />

        <div className="tl-ledger-block">
          <div className="tl-controls-grid">
            <div className="tl-control-row">
              <span className="tl-control-label">对账单打包内容（同主体同币种跨合同）</span>
              <div className="tl-control-buttons">
                <Checkbox
                  checked={state.includeAlphaOrder}
                  onCheckedChange={(checked) => onChange({ includeAlphaOrder: checked })}
                  size="compact"
                >
                  Alpha 货款 115.2万
                </Checkbox>
                <Checkbox
                  checked={state.includeBetaOrder}
                  onCheckedChange={(checked) => onChange({ includeBetaOrder: checked })}
                  size="compact"
                >
                  Beta 货款 78.4万
                </Checkbox>
                <Checkbox
                  checked={state.includeEstimatedFreight}
                  onCheckedChange={(checked) => onChange({ includeEstimatedFreight: checked })}
                  size="compact"
                >
                  预估运费 7,500
                </Checkbox>
              </div>
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">对账单状态（确认即锁实际冲预估）</span>
              <Button
                variant={state.statementConfirmed ? 'secondary' : 'primary'}
                onClick={() =>
                  onChange({
                    statementConfirmed: !state.statementConfirmed,
                    locks: {
                      ...state.locks,
                      statementConfirmed: !state.statementConfirmed,
                      businessCostReconciled: !state.statementConfirmed ? state.includeEstimatedFreight : false,
                    },
                  })
                }
              >
                {state.statementConfirmed ? '反确认重开解锁' : '确认对账单 ST-000009'}
              </Button>
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">核销场景（含双路径防超收封顶公式）</span>
              <SegmentedControl<PaymentScenario>
                ariaLabel="核销场景"
                value={state.paymentScenario}
                onChange={(value) =>
                  onChange({
                    paymentScenario: value,
                    paymentAmountCny: value === 'unbilled_then_invoiced' ? 800000 : 600000,
                  })
                }
                options={[
                  { value: 'regular_partial', label: '常规部分核销' },
                  { value: 'prepayment_offset', label: '预收池对冲' },
                  { value: 'unbilled_then_invoiced', label: '无票直结40万+开票100万' },
                ]}
              />
            </div>

            {state.paymentScenario === 'unbilled_then_invoiced' ? (
              <div className="tl-formula-strip">
                双路径防超收封顶：单据 100 万已无票直结 40 万（剩余债权 60 万），后开票 100 万 →
                可核销上限 = min(100万, min(100万, 60万)) = <strong>{formatMoney(res.dualPathInvoiceAllocCapCny, { currency: 'CNY' })}</strong>
                {res.paymentCapClamped ? '（尝试输入 80 万已自动封顶截断至 60 万，严防超收）' : ''}
              </div>
            ) : null}

            <div className="tl-ledger-divider" />

            <div className="tl-control-row">
              <span className="tl-control-label">5 类财务锁拨盘（全关即可解锁左端 Pacta）</span>
              <Button
                variant="secondary"
                onClick={() =>
                  onChange({
                    statementConfirmed: false,
                    locks: {
                      statementConfirmed: false,
                      paymentAllocated: false,
                      verifiedProfitDeclared: false,
                      specialDocConfirmed: false,
                      businessCostReconciled: false,
                    },
                  })
                }
              >
                全部解锁
              </Button>
            </div>

            <div className="tl-control-buttons">
              <Checkbox checked={state.locks.statementConfirmed} onCheckedChange={(c) => updateLock('statementConfirmed', c)} size="compact">
                ① 对账单已确认
              </Checkbox>
              <Checkbox checked={state.locks.paymentAllocated} onCheckedChange={(c) => updateLock('paymentAllocated', c)} size="compact">
                ② 票款已核销
              </Checkbox>
              <Checkbox checked={state.locks.verifiedProfitDeclared} onCheckedChange={(c) => updateLock('verifiedProfitDeclared', c)} size="compact">
                ③ 月度核实利润封账
              </Checkbox>
              <Checkbox checked={state.locks.specialDocConfirmed} onCheckedChange={(c) => updateLock('specialDocConfirmed', c)} size="compact">
                ④ 特殊单已确认
              </Checkbox>
              <Checkbox checked={state.locks.businessCostReconciled} onCheckedChange={(c) => updateLock('businessCostReconciled', c)} size="compact">
                ⑤ 费用已实绩对账
              </Checkbox>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export interface Topic6ViewProps {
  state: SandboxState['topic6']
  onChange: (patch: Partial<SandboxState['topic6']>) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

export function Topic6MarginView({
  state,
  onChange,
  onSelectNode,
  selectedNodeId,
}: Topic6ViewProps) {
  const res = computeTopic6(state)
  const activeRow = res.layers.find((layer) => layer.layer === state.activeLayer) ?? res.layers[1]!

  const layerNodes: LineageNodeData[] = res.layers.map((layer) => ({
    id: `t6-${layer.layer}`,
    app: 'richer',
    domain: layer.grossMarginCny === null || res.globalSummaryCurrencyMode === 'MIXED' ? 'currency' : 'settlement',
    code: layer.layer,
    title: layer.title,
    subtitle: layer.basisNote,
    statusLabel: layer.grossMarginCny === null ? '已熔断 —' : layer.layer === state.activeLayer ? '当前焦点' : '可比对',
    statusTone: layer.grossMarginCny === null ? 'danger' : layer.layer === state.activeLayer ? 'ok' : 'neutral',
    currencyTag: layer.foreignCurrencyCostUsd ? 'CNY + USD' : state.purchaseUsdNoFxRate ? 'USD / CNY 未锁汇' : 'CNY',
    fullMetrics: [
      { label: '销售收入', value: formatMoney(layer.revenueCny, { currency: 'CNY' }), isNumeric: true },
      {
        label: '分段采购成本',
        value: layer.purchaseCostCny === null ? MISSING_VALUE : formatMoney(layer.purchaseCostCny, { currency: 'CNY' }),
        tone: layer.purchaseCostCny === null ? 'danger' : 'default',
        isNumeric: true,
      },
      {
        label: '经营毛利额',
        value: layer.grossMarginCny === null ? MISSING_VALUE : formatMoney(layer.grossMarginCny, { currency: 'CNY' }),
        tone: layer.grossMarginCny === null ? 'danger' : 'ok',
        isNumeric: true,
      },
      {
        label: '毛利率',
        value: layer.grossMarginRate === null ? MISSING_VALUE : formatPercent(layer.grossMarginRate, { scale: 2, input: 'percent' }),
        tone: layer.grossMarginRate === null ? 'danger' : 'default',
        isNumeric: true,
      },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'richer',
      appLabel: 'Richer（管理会计）',
      pagePath: 'Richer > 经营透视  |  Richer > 配货与毛利看板',
      physicalTables: 'public.profit_snapshots / verified_profit_declarations / other_cost_allocation_ledger',
      href: '/trada/richer/?view=analysis',
    },
  }))

  return (
    <div className="tl-split-layout">
      <div className="tl-canvas-tray">
        <div className="tl-canvas-tray__head">
          <strong>归组 Alpha 三层分币种毛利演进图（L1 → L2 → L3）</strong>
          <span>严格隔离异币种，缺失值一律置 — 不补 0</span>
        </div>

        {layerNodes.map((node) => (
          <LineageNodeCard
            key={node.id}
            node={node}
            selected={selectedNodeId === node.id || node.code === state.activeLayer}
            onSelect={(clicked) => {
              onSelectNode(clicked)
              if (clicked.code === 'L1' || clicked.code === 'L2' || clicked.code === 'L3') {
                onChange({ activeLayer: clicked.code })
              }
            }}
          />
        ))}
      </div>

      <div className="tl-ledger-column">
        <div className="tl-ledger-block">
          <h3 className="tl-ledger-block__title">
            <span>1. 三大财务红线实测开关</span>
            <StatusBadge tone={res.globalSummaryCurrencyMode === 'MIXED' ? 'warning' : 'ok'}>
              {res.globalSummaryCurrencyMode === 'MIXED' ? 'MIXED 分列' : '单一币种 CNY'}
            </StatusBadge>
          </h3>

          <div className="tl-controls-grid">
            <div className="tl-control-row">
              <span className="tl-control-label">焦点口径层</span>
              <SegmentedControl<MarginLayer>
                ariaLabel="毛利口径层"
                value={state.activeLayer}
                onChange={(value) => onChange({ activeLayer: value })}
                options={[
                  { value: 'L1', label: 'L1 合同预计' },
                  { value: 'L2', label: 'L2 履约快照' },
                  { value: 'L3', label: 'L3 核实申报' },
                ]}
              />
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">① 混入 500.00 USD 异币费用（验证 CNY 纯净分列）</span>
              <Switch
                ariaLabel="混入 500 USD 异币费用"
                checked={state.includeForeignUsdCost}
                onCheckedChange={(checked) => onChange({ includeForeignUsdCost: checked })}
              />
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">② 采购改 USD 且清空锁汇汇率（触发 — 熔断）</span>
              <Switch
                ariaLabel="采购改 USD 且清空锁汇汇率"
                checked={state.purchaseUsdNoFxRate}
                onCheckedChange={(checked) => onChange({ purchaseUsdNoFxRate: checked })}
              />
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">③ 清空采购单价 / 备库混入未定价入库（禁补 0）</span>
              <Switch
                ariaLabel="清空采购单价或备库未定价"
                checked={state.missingPurchaseUnitPrice}
                onCheckedChange={(checked) => onChange({ missingPurchaseUnitPrice: checked })}
              />
            </div>

            <div className="tl-control-row">
              <span className="tl-control-label">高亮费用防双计拆解</span>
              <Switch
                ariaLabel="高亮费用防双计拆解"
                checked={state.highlightAntiDoubleCount}
                onCheckedChange={(checked) => onChange({ highlightAntiDoubleCount: checked })}
              />
            </div>
          </div>

          {activeRow.breakerReason ? (
            <div className="tl-alert-strip tl-alert-strip--danger" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{activeRow.breakerReason}</span>
            </div>
          ) : null}

          {activeRow.foreignCurrencyCostUsd ? (
            <div className="tl-alert-strip tl-alert-strip--warning">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>
                主币 CNY 毛利保持纯净（{activeRow.grossMarginCny === null ? MISSING_VALUE : formatMoney(activeRow.grossMarginCny, { currency: 'CNY' })}），另含异币费用 <strong>500.00 USD</strong>（严禁跨币种直接相加；全局汇总显示 <strong>{MISSING_VALUE}</strong>）。
              </span>
            </div>
          ) : null}
        </div>

        <div className="tl-ledger-block">
          <h3 className="tl-ledger-block__title">
            <span>2. 三层口径阶梯拆解表（归组 Alpha）</span>
          </h3>
          <table className="tl-mini-table">
            <thead>
              <tr>
                <th>指标项</th>
                <th className="tl-num">L1 预计 (60t)</th>
                <th className="tl-num">L2 快照 (24t)</th>
                <th className="tl-num">L3 核实 (24t)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>销售收入 (CNY)</td>
                {res.layers.map((l) => (
                  <td className="tl-num" key={l.layer}>{formatMoney(l.revenueCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                ))}
              </tr>
              <tr>
                <td>分段采购成本</td>
                {res.layers.map((l) => (
                  <td className={`tl-num ${l.purchaseCostCny === null ? 'tl-tone-danger' : ''}`} key={l.layer}>
                    {l.purchaseCostCny === null ? MISSING_VALUE : formatMoney(l.purchaseCostCny, { currency: 'CNY', currencyDisplay: 'none' })}
                  </td>
                ))}
              </tr>
              <tr className={state.highlightAntiDoubleCount ? 'is-highlight' : undefined}>
                <td>单笔分摊费 (order_allocated)</td>
                {res.layers.map((l) => (
                  <td className="tl-num" key={l.layer}>{formatMoney(l.orderAllocatedCostCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                ))}
              </tr>
              <tr className={state.highlightAntiDoubleCount ? 'is-highlight' : undefined}>
                <td>跨月费差 + 合同杂费 (contract_only)</td>
                {res.layers.map((l) => (
                  <td className="tl-num" key={l.layer}>
                    {formatMoney(l.crossMonthDeltaCny + l.contractOnlyCostCny, { currency: 'CNY', currencyDisplay: 'none' })}
                  </td>
                ))}
              </tr>
              <tr>
                <td><strong>主币经营毛利 (CNY)</strong></td>
                {res.layers.map((l) => (
                  <td className={`tl-num ${l.grossMarginCny === null ? 'tl-tone-danger' : 'tl-tone-ok'}`} key={l.layer}>
                    <strong>{l.grossMarginCny === null ? MISSING_VALUE : formatMoney(l.grossMarginCny, { currency: 'CNY', currencyDisplay: 'none' })}</strong>
                  </td>
                ))}
              </tr>
              <tr>
                <td>另含异币费用 (USD)</td>
                {res.layers.map((l) => (
                  <td className="tl-num" key={l.layer}>
                    {l.foreignCurrencyCostUsd ? formatMoney(l.foreignCurrencyCostUsd, { currency: 'USD' }) : MISSING_VALUE}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>

          {state.highlightAntiDoubleCount ? (
            <div className="tl-formula-strip">{res.antiDoubleCountNote}</div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
