import { AlertTriangle, ArrowLeftRight, Lock, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Checkbox, Switch } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { formatMoney, formatPercent, MISSING_VALUE } from '@trada/ui/format'
import { StatusBadge } from '@trada/ui/states'
import {
  INVOICE_RETURN_REASON_LABELS,
  type SandboxChainResult,
} from '../sandboxEngine'
import { SANDBOX_QUESTION_PRESETS } from '../sandboxPresets'
import type {
  InvoiceAllocMode,
  InvoiceReturnReasonCode,
  LineageNodeData,
  MarginLayer,
  PaymentScenario,
  SandboxQuestionPreset,
  SandboxState,
} from '../types'
import { LineageNodeCard } from './LineageNodeCard'
import { DeltaPill, EquationSlip, TopicQuestionBar } from './SandboxPrimitives'

const RETURN_REASON_OPTIONS = (Object.keys(INVOICE_RETURN_REASON_LABELS) as InvoiceReturnReasonCode[]).map((key) => ({
  value: key,
  label: INVOICE_RETURN_REASON_LABELS[key],
}))

const formatCnyValue = (v: number | null) => (v === null ? MISSING_VALUE : formatMoney(v, { currency: 'CNY' }))
const formatCnyDelta = (d: number) => `${d > 0 ? '+' : ''}${formatMoney(d, { currency: 'CNY' })}`

export interface Topic4ViewProps {
  state: SandboxState['topic4']
  chain: SandboxChainResult
  previousChain: SandboxChainResult | null
  changeTick: number
  activePresetId: string | null
  onChange: (patch: Partial<SandboxState['topic4']>) => void
  onSelectPreset: (preset: SandboxQuestionPreset) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

export function Topic4InvoiceDualView({
  state,
  chain,
  previousChain,
  changeTick,
  activePresetId,
  onChange,
  onSelectPreset,
  onSelectNode,
  selectedNodeId,
}: Topic4ViewProps) {
  const res = chain.topic4
  const prev = previousChain?.topic4 ?? null

  const pactaCardNode: LineageNodeData = {
    id: 't4-pacta-pi',
    app: 'pacta',
    domain: 'invoice',
    code: '示例交票记录',
    title: '业务端按单交票（零金额视图）',
    subtitle: '自动识别 8 项票头信息；原件仅提交本人可见，直属主管亦不可看下属原件',
    statusLabel: !state.submittedBySales ? '待提交' : state.financeAction === 'returned' ? '已退回' : state.financeAction === 'booked' ? '已入账' : '待财务核验',
    statusTone: state.financeAction === 'returned' ? 'danger' : state.financeAction === 'booked' ? 'ok' : 'info',
    fullMetrics: [],
    zeroAmountMetrics: [
      { label: '单价 / 总额 / 税额', value: '业务侧不展示', tone: 'muted' },
      { label: '演示单-A 开票状态', value: res.pactaZeroAmountStatus.alphaInvoiceStatus },
      { label: '演示单-B 开票状态', value: res.pactaZeroAmountStatus.betaInvoiceStatus },
    ],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta 合同履约',
      roleSummary: '由业务员在 Pacta 发票提交页上传发票原件并跟踪进度',
      pagePath: 'Pacta 发票提交',
      note: '发票提交列表按提交人本人严格隔离，仅显示您本人提交的真实记录。',
      actions: [
        { label: '前往真实工作区：Pacta 发票提交', app: 'pacta', href: '/trada/pacta/?view=invoices' },
      ],
    },
  }

  const richerCardNode: LineageNodeData = {
    id: 't4-richer-inv',
    app: 'richer',
    domain: 'invoice',
    code: '示例财务发票',
    title: '财务端发票账本与多对多拆挂',
    subtitle: state.invoiceVoided
      ? '发票已作废，关联订单未票余额全部退回'
      : `不含税 ${formatMoney(res.invoiceNetWithoutTaxCny, { currency: 'CNY' })} + 13% 税额 ${formatMoney(res.invoiceTaxCny, { currency: 'CNY' })}`,
    statusLabel: res.redInvoiceBlockedReason ? '红冲已拦截' : state.invoiceVoided ? '已作废' : state.financeAction === 'booked' ? '已拆挂入账' : '待财务核验',
    statusTone: res.redInvoiceBlockedReason ? 'danger' : state.invoiceVoided ? 'neutral' : state.financeAction === 'booked' ? 'ok' : 'warning',
    waterline: {
      summary: `有效净票 ${formatMoney(res.effectiveNetInvoiceCny, { currency: 'CNY' })} / 关联订单应结 ${formatMoney(res.totalRelatedSettledCny, { currency: 'CNY' })}`,
      segments: [
        {
          id: 'inv-net',
          label: '有效已票',
          ratio: res.totalRelatedSettledCny > 0 ? Math.min(1, res.effectiveNetInvoiceCny / res.totalRelatedSettledCny) : 0,
          tone: 'info',
        },
      ],
    },
    fullMetrics: [
      { label: '蓝票原价税合计', value: formatMoney(res.invoiceGrossCny, { currency: 'CNY' }), isNumeric: true },
      { label: '已收款核销（红冲底线）', value: formatMoney(res.paidOnInvoiceCny, { currency: 'CNY' }), tone: res.paidOnInvoiceCny > 0 ? 'warning' : 'muted', isNumeric: true },
      { label: '当前有效净票额', value: formatMoney(res.effectiveNetInvoiceCny, { currency: 'CNY' }), tone: 'ok', isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'richer',
      appLabel: 'Richer 管理会计',
      roleSummary: '由财务团队在 Richer 应收应付 > 发票管理审核、拆挂与红冲',
      pagePath: 'Richer 发票管理',
      actions: [
        { label: '前往真实工作区：Richer 发票管理', app: 'richer', href: '/trada/richer/?view=finance&subview=invoices' },
      ],
    },
  }

  return (
    <div className="tl-topic-shell">
      <TopicQuestionBar
        presets={SANDBOX_QUESTION_PRESETS['4']}
        activePresetId={activePresetId}
        headline={res.headline}
        headlineTone={
          res.redInvoiceBlockedReason ? 'danger' : state.financeAction === 'returned' || state.invoiceVoided ? 'warning' : 'info'
        }
        onSelectPreset={onSelectPreset}
      />

      {/* 横向安全同步条，替代中屏挤压的 204px 窄中栏 */}
      <div className="tl-sync-banner" aria-label="业务与财务双向安全同步规则">
        <span className="tl-sync-banner__badge">
          <ArrowLeftRight size={13} aria-hidden="true" />
          <span>业务 ↔ 财务双向安全同步</span>
        </span>
        <span className="tl-sync-banner__copy">
          <strong>业务交票 → 财务队列：</strong>零延迟直达待核验，原件仅提交人本人可见；
          <strong> 财务核验 → 业务状态：</strong>仅回写“未开票 / 部分开票 / 已开票”与 7 种标准退回原因，零金额泄露。
        </span>
      </div>

      <div className="tl-dual-grid">
        {/* 左端：Pacta 零金额业务视角 */}
        <div className="tl-dual-pane tl-dual-pane--pacta">
          <div className="tl-dual-pane__head">
            <strong>业务端视角（Pacta · 零金额区）</strong>
            <StatusBadge tone="info">仅看票头与状态</StatusBadge>
          </div>

          <LineageNodeCard
            node={pactaCardNode}
            mode="zero-amount"
            selected={selectedNodeId === pactaCardNode.id}
            onSelect={onSelectNode}
          />

          <section className="tl-ledger-section">
            <h3 className="tl-ledger-section__title">
              <span>业务端仅展示 8 项票头信息</span>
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
                {state.submittedBySales ? '撤回重新交票' : '上传发票并提交'}
              </Button>
            </div>
            {res.pactaZeroAmountStatus.returnCodeMessage ? (
              <div className="tl-alert-strip tl-alert-strip--warning">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>{res.pactaZeroAmountStatus.returnCodeMessage}</span>
              </div>
            ) : null}
          </section>
        </div>

        {/* 右端：Richer 财务含税账本视角 */}
        <div className="tl-dual-pane tl-dual-pane--richer">
          <div className="tl-dual-pane__head">
            <strong>财务端视角（Richer · 含税账本与拆挂）</strong>
            <StatusBadge tone="warning">含税全量核算</StatusBadge>
          </div>

          <LineageNodeCard
            node={richerCardNode}
            mode="full"
            selected={selectedNodeId === richerCardNode.id}
            onSelect={onSelectNode}
          />

          <EquationSlip
            title="蓝票净额与红冲防倒挂竖式"
            inlineSummary={`蓝票 ${formatMoney(res.invoiceGrossCny, { currency: 'CNY' })} − 红冲 ${formatMoney(res.redInvoiceAmountCny, { currency: 'CNY' })} = 净额 ${formatMoney(res.effectiveNetInvoiceCny, { currency: 'CNY' })}`}
            items={[
              { id: 'inv-gross', operator: '票', label: '蓝票原价税合计', value: formatCnyValue(res.invoiceGrossCny) },
              {
                id: 'inv-red',
                operator: '−',
                label: '已生效红字冲销金额',
                value: formatCnyValue(res.redInvoiceAmountCny),
                tone: res.redInvoiceAmountCny > 0 ? 'warning' : 'muted',
                delta: (
                  <DeltaPill
                    before={prev?.redInvoiceAmountCny}
                    after={res.redInvoiceAmountCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'inv-net',
                operator: '=',
                label: '当前有效可拆挂净票额',
                value: formatCnyValue(res.effectiveNetInvoiceCny),
                tone: 'ok',
                isResult: true,
                note: res.paidOnInvoiceCny > 0 ? `不得低于已收款 ${formatCnyValue(res.paidOnInvoiceCny)}` : undefined,
                delta: (
                  <DeltaPill
                    before={prev?.effectiveNetInvoiceCny}
                    after={res.effectiveNetInvoiceCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
            ]}
          />

          <section className="tl-ledger-section">
            <div className="tl-controls-grid">
              <div className="tl-control-row">
                <span className="tl-control-label">财务核验动作</span>
                <SegmentedControl<SandboxState['topic4']['financeAction']>
                  ariaLabel="财务核验动作"
                  value={state.financeAction}
                  onChange={(value) => onChange({ financeAction: value, invoiceVoided: false })}
                  options={[
                    { value: 'pending', label: '待核验' },
                    { value: 'returned', label: '退回业务重传' },
                    { value: 'booked', label: '核验入账' },
                  ]}
                />
              </div>

              {state.financeAction === 'returned' ? (
                <div className="tl-control-row">
                  <span className="tl-control-label">标准退回原因（7 选 1）</span>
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
                <span className="tl-control-label">多笔订单拆挂方式</span>
                <SegmentedControl<InvoiceAllocMode>
                  ariaLabel="多笔订单拆挂方式"
                  value={state.allocMode}
                  onChange={(value) => onChange({ allocMode: value })}
                  options={[
                    { value: 'auto_unbilled_weight', label: '按未票余额自动拆' },
                    { value: 'manual', label: '财务手填拆分' },
                    { value: 'contract_pre_invoice', label: '优先抵主合同' },
                  ]}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">
                  测试红字冲销或作废（当前已收款底线 {formatMoney(res.paidOnInvoiceCny, { currency: 'CNY' })}）
                </span>
                <div className="tl-control-buttons">
                  <Button variant="secondary" onClick={() => onChange({ redInvoiceAmountCny: 0, invoiceVoided: false })}>无红冲</Button>
                  <Button variant="secondary" onClick={() => onChange({ redInvoiceAmountCny: 400000, invoiceVoided: false })}>红冲 40 万</Button>
                  <Button variant="secondary" onClick={() => onChange({ redInvoiceAmountCny: 700000, invoiceVoided: false })}>试红冲 70 万</Button>
                  <Button variant="secondary" onClick={() => onChange({ invoiceVoided: !state.invoiceVoided })}>
                    {state.invoiceVoided ? '恢复发票有效' : '作废发票'}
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
                    <td>
                      <StatusBadge tone={row.statusLabel === '已开票' ? 'ok' : row.statusLabel === '部分开票' ? 'info' : 'neutral'}>
                        {row.statusLabel}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      </div>
    </div>
  )
}

export interface Topic5ViewProps {
  state: SandboxState['topic5']
  chain: SandboxChainResult
  previousChain: SandboxChainResult | null
  changeTick: number
  activePresetId: string | null
  onChange: (patch: Partial<SandboxState['topic5']>) => void
  onSelectPreset: (preset: SandboxQuestionPreset) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

export function Topic5SettlementDualView({
  state,
  chain,
  previousChain,
  changeTick,
  activePresetId,
  onChange,
  onSelectPreset,
  onSelectNode,
  selectedNodeId,
}: Topic5ViewProps) {
  const res = chain.topic5
  const prev = previousChain?.topic5 ?? null

  const pactaLockNode: LineageNodeData = {
    id: 't5-pacta-lock',
    app: 'pacta',
    domain: 'lock',
    code: '示例履约订单',
    title: '业务端订单状态与财务锁账保护',
    subtitle: res.isAnyLockActive
      ? `命中 ${res.activeLockSources.length} 项财务锁账保护：禁止改箱数与删单，但允许补传签收单`
      : '当前尚未锁账，业务端可正常调整订单与费用',
    statusLabel: res.isAnyLockActive ? '已锁账保护' : '可自由编辑',
    statusTone: res.isAnyLockActive ? 'warning' : 'ok',
    locked: res.isAnyLockActive,
    lockSource: res.activeLockSources.join('、'),
    fullMetrics: [],
    zeroAmountMetrics: [
      { label: '对账进度', value: res.pactaProjection.statementStatus },
      { label: '收款进度', value: res.pactaProjection.paymentStatus },
      { label: '生效保护锁', value: res.activeLockSources.length > 0 ? `${res.activeLockSources.length} 项（不暴露财务金额）` : '0 项（未锁账）' },
    ],
    liveLocation: {
      app: 'pacta',
      appLabel: 'Pacta 合同履约',
      roleSummary: '业务员在 Pacta 订单管理处理订单修改与签收单补传',
      pagePath: 'Pacta 订单管理',
      actions: [
        { label: '前往真实工作区：Pacta 订单管理', app: 'pacta', href: '/trada/pacta/?view=orders' },
      ],
    },
  }

  const richerStatementNode: LineageNodeData = {
    id: 't5-richer-st',
    app: 'richer',
    domain: 'settlement',
    code: '示例账期对账单',
    title: '跨合同账期对账单与收款核销',
    subtitle: res.estimatedFreightLockedOnConfirm
      ? '确认对账瞬间已自动锁定费用实绩并冲销原预估'
      : '支持同一主体、同一币种的多笔货款与费用一起打包对账',
    statusLabel: state.statementConfirmed ? '已确认锁账' : '草稿未确认',
    statusTone: state.statementConfirmed ? 'ok' : 'neutral',
    waterline: {
      summary: `已核销 ${formatMoney(res.actualAppliedPaymentCny, { currency: 'CNY' })} · 剩余应收 ${formatMoney(res.remainingReceivableCny, { currency: 'CNY' })}`,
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
      { label: '本次核销封顶', value: formatMoney(res.dualPathInvoiceAllocCapCny, { currency: 'CNY' }), isNumeric: true },
      { label: '剩余应收敞口', value: formatMoney(res.remainingReceivableCny, { currency: 'CNY' }), isNumeric: true },
    ],
    zeroAmountMetrics: [],
    liveLocation: {
      app: 'richer',
      appLabel: 'Richer 管理会计',
      roleSummary: '由财务团队在 Richer 应收应付完成账期对账单确认与收付款核销',
      pagePath: 'Richer 账期对账单 / 收付款核销',
      actions: [
        { label: '前往真实工作区：Richer 账期对账单', app: 'richer', href: '/trada/richer/?view=finance&subview=statements' },
        { label: '前往真实工作区：Richer 收付款核销', app: 'richer', href: '/trada/richer/?view=finance&subview=payments' },
      ],
    },
  }

  const updateLock = (key: keyof SandboxState['topic5']['locks'], checked: boolean) => {
    onChange({
      locks: { ...state.locks, [key]: checked },
      statementConfirmed: key === 'statementConfirmed' ? checked : state.statementConfirmed,
      paymentAmountCny: key === 'paymentAllocated' && checked && state.paymentAmountCny <= 0 ? 600000 : state.paymentAmountCny,
    })
  }

  return (
    <div className="tl-topic-shell">
      <TopicQuestionBar
        presets={SANDBOX_QUESTION_PRESETS['5']}
        activePresetId={activePresetId}
        headline={res.headline}
        headlineTone={
          res.pactaActionFeedback
            ? res.pactaActionFeedback.allowed
              ? 'ok'
              : 'danger'
            : res.isAnyLockActive
              ? 'warning'
              : 'info'
        }
        onSelectPreset={onSelectPreset}
      />

      <div className="tl-sync-banner" aria-label="财务锁账反向保护规则">
        <span className="tl-sync-banner__badge">
          <Lock size={13} aria-hidden="true" />
          <span>5 类财务锁实时保护上游订单</span>
        </span>
        <span className="tl-sync-banner__copy">
          对账单确认、收付款核销、月度核实封账、特殊单确认、费用实绩对账中<strong>任意一项生效</strong>，系统立即拦截业务删改，但<strong>始终放行补传签收单</strong>。
        </span>
      </div>

      <div className="tl-dual-grid">
        {/* 左端：Pacta 实测 */}
        <div className="tl-dual-pane tl-dual-pane--pacta">
          <div className="tl-dual-pane__head">
            <strong>业务端实测（Pacta · 点按钮试改单）</strong>
            <StatusBadge tone={res.isAnyLockActive ? 'warning' : 'ok'}>
              {res.isAnyLockActive ? '财务锁账保护中' : '当前未锁账'}
            </StatusBadge>
          </div>

          <LineageNodeCard
            node={pactaLockNode}
            mode="zero-amount"
            selected={selectedNodeId === pactaLockNode.id}
            onSelect={onSelectNode}
          />

          <section className="tl-ledger-section">
            <h3 className="tl-ledger-section__title">
              <span>动手点一下：锁账时哪些操作会被拦？</span>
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
                小提示：可以在右侧开启「确认对账单」后再点上方按钮，直观对比「改箱数被拦截」与「补传签收单照常放行」。
              </div>
            )}
          </section>
        </div>

        {/* 右端：Richer 对账、核销与 5 锁开关 */}
        <div className="tl-dual-pane tl-dual-pane--richer">
          <div className="tl-dual-pane__head">
            <strong>财务端操作（Richer · 对账、核销与锁账开关）</strong>
          </div>

          <LineageNodeCard
            node={richerStatementNode}
            mode="full"
            selected={selectedNodeId === richerStatementNode.id}
            onSelect={onSelectNode}
          />

          <EquationSlip
            title="对账总额与核销封顶竖式"
            inlineSummary={`对账 ${formatMoney(res.statementTotalCny, { currency: 'CNY' })} − 已核销 ${formatMoney(res.actualAppliedPaymentCny, { currency: 'CNY' })} = 剩余 ${formatMoney(res.remainingReceivableCny, { currency: 'CNY' })}`}
            items={[
              {
                id: 'st-total',
                operator: '账',
                label: '本次打包对账总额（随专题 ②③ 动态变化）',
                value: formatCnyValue(res.statementTotalCny),
                delta: (
                  <DeltaPill
                    before={prev?.statementTotalCny}
                    after={res.statementTotalCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'st-pay',
                operator: '−',
                label: '本次实际核销收款',
                value: formatCnyValue(res.actualAppliedPaymentCny),
                note: res.paymentCapClamped ? '输入金额超过封顶线，已自动截断防超收' : undefined,
                delta: (
                  <DeltaPill
                    before={prev?.actualAppliedPaymentCny}
                    after={res.actualAppliedPaymentCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'st-rem',
                operator: '=',
                label: '剩余待收货款敞口',
                value: formatCnyValue(res.remainingReceivableCny),
                tone: res.remainingReceivableCny === 0 ? 'ok' : 'default',
                isResult: true,
                delta: (
                  <DeltaPill
                    before={prev?.remainingReceivableCny}
                    after={res.remainingReceivableCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
            ]}
          />

          <section className="tl-ledger-section">
            <div className="tl-controls-grid">
              <div className="tl-control-row">
                <span className="tl-control-label">对账单包含哪些款项</span>
                <div className="tl-control-buttons">
                  <Checkbox
                    checked={state.includeAlphaOrder}
                    onCheckedChange={(checked) => onChange({ includeAlphaOrder: checked })}
                    size="compact"
                  >
                    本单货款 {formatMoney(res.alphaOrderAmtCny, { currency: 'CNY', scale: 0 })}
                  </Checkbox>
                  <Checkbox
                    checked={state.includeBetaOrder}
                    onCheckedChange={(checked) => onChange({ includeBetaOrder: checked })}
                    size="compact"
                  >
                    同车另一单 {formatMoney(res.betaOrderAmtCny, { currency: 'CNY', scale: 0 })}
                  </Checkbox>
                  <Checkbox
                    checked={state.includeEstimatedFreight}
                    onCheckedChange={(checked) => onChange({ includeEstimatedFreight: checked })}
                    size="compact"
                  >
                    业务费用 {formatMoney(res.estimatedFreightAmtCny, { currency: 'CNY', scale: 0 })}
                  </Checkbox>
                </div>
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">对账单确认动作</span>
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
                  {state.statementConfirmed ? '反确认解锁对账单' : '确认对账单并锁账'}
                </Button>
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">收款核销场景</span>
                <SegmentedControl<PaymentScenario>
                  ariaLabel="收款核销场景"
                  value={state.paymentScenario}
                  onChange={(value) =>
                    onChange({
                      paymentScenario: value,
                      paymentAmountCny: value === 'unbilled_then_invoiced' ? 800000 : 600000,
                      locks: { ...state.locks, paymentAllocated: true },
                    })
                  }
                  options={[
                    { value: 'regular_partial', label: '常规部分核销' },
                    { value: 'prepayment_offset', label: '预收款对冲' },
                    { value: 'unbilled_then_invoiced', label: '无票先收40万+开票100万' },
                  ]}
                />
              </div>

              {state.paymentScenario === 'unbilled_then_invoiced' ? (
                <div className="tl-formula-strip">
                  防超收封顶：100 万订单已无票先收 40 万（仅剩 60 万未结），补开 100 万发票时最多只能再核销 <strong>{formatMoney(res.dualPathInvoiceAllocCapCny, { currency: 'CNY' })}</strong>
                  {res.paymentCapClamped ? '（本次尝试收 80 万已被自动封顶到 60 万）' : ''}。
                </div>
              ) : null}

              <div className="tl-ledger-divider" />

              <div className="tl-control-row">
                <span className="tl-control-label">5 类财务锁开关（全关即彻底解锁）</span>
                <Button
                  variant="secondary"
                  onClick={() =>
                    onChange({
                      statementConfirmed: false,
                      paymentAmountCny: 0,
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
                  ② 收付款已核销
                </Checkbox>
                <Checkbox checked={state.locks.verifiedProfitDeclared} onCheckedChange={(c) => updateLock('verifiedProfitDeclared', c)} size="compact">
                  ③ 月度核实利润封账
                </Checkbox>
                <Checkbox checked={state.locks.specialDocConfirmed} onCheckedChange={(c) => updateLock('specialDocConfirmed', c)} size="compact">
                  ④ 特殊单据已确认
                </Checkbox>
                <Checkbox checked={state.locks.businessCostReconciled} onCheckedChange={(c) => updateLock('businessCostReconciled', c)} size="compact">
                  ⑤ 业务费用已实绩对账
                </Checkbox>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}

export interface Topic6ViewProps {
  state: SandboxState['topic6']
  chain: SandboxChainResult
  previousChain: SandboxChainResult | null
  changeTick: number
  activePresetId: string | null
  onChange: (patch: Partial<SandboxState['topic6']>) => void
  onSelectPreset: (preset: SandboxQuestionPreset) => void
  onSelectNode: (node: LineageNodeData) => void
  selectedNodeId: string | null
}

export function Topic6MarginView({
  state,
  chain,
  previousChain,
  changeTick,
  activePresetId,
  onChange,
  onSelectPreset,
  onSelectNode,
  selectedNodeId,
}: Topic6ViewProps) {
  const res = chain.topic6
  const prev = previousChain?.topic6 ?? null
  const activeRow = res.layers.find((layer) => layer.layer === state.activeLayer) ?? res.layers[1]!
  const prevActiveRow = prev?.layers.find((layer) => layer.layer === state.activeLayer) ?? null

  const layerNodes: LineageNodeData[] = res.layers.map((layer) => ({
    id: `t6-${layer.layer}`,
    app: 'richer',
    domain: layer.grossMarginCny === null || res.globalSummaryCurrencyMode === 'MIXED' ? 'currency' : 'settlement',
    code: layer.layer === 'L1' ? '第 1 层' : layer.layer === 'L2' ? '第 2 层' : '第 3 层',
    title: layer.title,
    subtitle: layer.basisNote,
    statusLabel: layer.grossMarginCny === null ? '缺价保护 —' : layer.layer === state.activeLayer ? '当前焦点' : '点击切换对比',
    statusTone: layer.grossMarginCny === null ? 'danger' : layer.layer === state.activeLayer ? 'ok' : 'neutral',
    currencyTag: layer.foreignCurrencyCostUsd ? 'CNY + USD' : state.purchaseUsdNoFxRate ? 'USD/CNY 未锁汇' : 'CNY',
    fullMetrics: [
      { label: '销售收入', value: formatMoney(layer.revenueCny, { currency: 'CNY' }), isNumeric: true },
      {
        label: '采购成本',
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
      appLabel: 'Richer 管理会计',
      roleSummary: '由财务与管理层在 Richer 经营透视与配货毛利看板查阅三层毛利',
      pagePath: 'Richer 经营透视 / 配货与毛利看板',
      actions: [
        { label: '前往真实工作区：Richer 经营透视', app: 'richer', href: '/trada/richer/?view=analysis' },
        { label: '前往真实工作区：Richer 配货与毛利看板', app: 'richer', href: '/trada/richer/?view=allocationMatrix' },
      ],
    },
  }))

  return (
    <div className="tl-topic-shell">
      <TopicQuestionBar
        presets={SANDBOX_QUESTION_PRESETS['6']}
        activePresetId={activePresetId}
        headline={res.headline}
        headlineTone={
          activeRow.breakerReason ? 'danger' : activeRow.foreignCurrencyCostUsd ? 'warning' : 'ok'
        }
        onSelectPreset={onSelectPreset}
      />

      <div className="tl-split-layout">
        <div className="tl-canvas-tray">
          <div className="tl-canvas-tray__head">
            <strong>从签约预计到月度核实的三层经营毛利</strong>
            <span>严格分币种，缺单价或未锁汇一律显示 — 不补 0</span>
          </div>

          {layerNodes.map((node, index) => {
            const layerCode = res.layers[index]!.layer
            return (
              <LineageNodeCard
                key={node.id}
                node={node}
                selected={selectedNodeId === node.id || layerCode === state.activeLayer}
                onSelect={(clicked) => {
                  onSelectNode(clicked)
                  onChange({ activeLayer: layerCode })
                }}
              />
            )
          })}

          {/* 当前焦点层的竖式算账水单 */}
          <EquationSlip
            title={`${activeRow.title} · 竖式算账水单`}
            items={[
              {
                id: 'm-rev',
                operator: '收',
                label: `销售收入（${activeRow.tons} 吨）`,
                value: formatCnyValue(activeRow.revenueCny),
                delta: (
                  <DeltaPill
                    before={prevActiveRow?.revenueCny}
                    after={activeRow.revenueCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'm-pur',
                operator: '−',
                label: '采购成本（含货损赔付冲回）',
                value: formatCnyValue(activeRow.purchaseCostCny),
                tone: activeRow.purchaseCostCny === null ? 'danger' : 'default',
                delta: (
                  <DeltaPill
                    before={prevActiveRow?.purchaseCostCny}
                    after={activeRow.purchaseCostCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'm-ord-cost',
                operator: '−',
                label: '按订单分摊的业务运费',
                value: formatCnyValue(activeRow.orderAllocatedCostCny),
                delta: (
                  <DeltaPill
                    before={prevActiveRow?.orderAllocatedCostCny}
                    after={activeRow.orderAllocatedCostCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
              {
                id: 'm-delta-cost',
                operator: '−',
                label: '跨月运费追平差额 + 仅挂合同杂费',
                value: formatCnyValue(activeRow.crossMonthDeltaCny + activeRow.contractOnlyCostCny),
                note: activeRow.crossMonthDeltaCny !== 0 ? `含跨月差 ${formatCnyValue(activeRow.crossMonthDeltaCny)}` : undefined,
              },
              {
                id: 'm-gm',
                operator: '=',
                label: '人民币经营毛利',
                value: formatCnyValue(activeRow.grossMarginCny),
                tone: activeRow.grossMarginCny === null ? 'danger' : 'ok',
                isResult: true,
                delta: (
                  <DeltaPill
                    before={prevActiveRow?.grossMarginCny}
                    after={activeRow.grossMarginCny}
                    formatValue={formatCnyValue}
                    formatDelta={formatCnyDelta}
                    changeTick={changeTick}
                  />
                ),
              },
            ]}
          />
        </div>

        <div className="tl-ledger-column">
          <section className="tl-ledger-section">
            <h3 className="tl-ledger-section__title">
              <span>三大财务算账底线实测</span>
              <StatusBadge tone={res.globalSummaryCurrencyMode === 'MIXED' ? 'warning' : 'ok'}>
                {res.globalSummaryCurrencyMode === 'MIXED' ? '多币种分列' : '单一币种人民币'}
              </StatusBadge>
            </h3>

            <div className="tl-controls-grid">
              <div className="tl-control-row">
                <span className="tl-control-label">当前查看毛利阶段</span>
                <SegmentedControl<MarginLayer>
                  ariaLabel="毛利阶段"
                  value={state.activeLayer}
                  onChange={(value) => onChange({ activeLayer: value })}
                  options={[
                    { value: 'L1', label: '签约预计' },
                    { value: 'L2', label: '履约快照' },
                    { value: 'L3', label: '核实申报' },
                  ]}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">① 混入 500 美元异币费用（验证人民币与美元分开列）</span>
                <Switch
                  ariaLabel="混入 500 USD 异币费用"
                  checked={state.includeForeignUsdCost}
                  onCheckedChange={(checked) => onChange({ includeForeignUsdCost: checked })}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">② 采购改美元且未锁汇率（触发缺值保护显示 —）</span>
                <Switch
                  ariaLabel="采购改美元且未锁汇率"
                  checked={state.purchaseUsdNoFxRate}
                  onCheckedChange={(checked) => onChange({ purchaseUsdNoFxRate: checked })}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">③ 模拟缺少采购单价 / 未定价入库（严禁补 0 算利润）</span>
                <Switch
                  ariaLabel="清空采购单价或备库未定价"
                  checked={state.missingPurchaseUnitPrice}
                  onCheckedChange={(checked) => onChange({ missingPurchaseUnitPrice: checked })}
                />
              </div>

              <div className="tl-control-row">
                <span className="tl-control-label">高亮单笔运费与合同杂费的防双计隔离</span>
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
                  人民币经营毛利保持纯净（{activeRow.grossMarginCny === null ? MISSING_VALUE : formatMoney(activeRow.grossMarginCny, { currency: 'CNY' })}），另单独列示异币费用 <strong>500.00 USD</strong>（绝不跨币种硬加，总汇总自动显示 <strong>{MISSING_VALUE}</strong>）。
                </span>
              </div>
            ) : null}
          </section>

          <section className="tl-ledger-section">
            <h3 className="tl-ledger-section__title">
              <span>三阶段毛利对比明细表</span>
            </h3>
            <table className="tl-mini-table">
              <thead>
                <tr>
                  <th>指标项</th>
                  <th className="tl-num">签约预计 ({res.layers[0]!.tons}t)</th>
                  <th className="tl-num">履约快照 ({res.layers[1]!.tons}t)</th>
                  <th className="tl-num">核实申报 ({res.layers[2]!.tons}t)</th>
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
                  <td>采购成本 (CNY)</td>
                  {res.layers.map((l) => (
                    <td className={`tl-num ${l.purchaseCostCny === null ? 'tl-tone-danger' : ''}`} key={l.layer}>
                      {l.purchaseCostCny === null ? MISSING_VALUE : formatMoney(l.purchaseCostCny, { currency: 'CNY', currencyDisplay: 'none' })}
                    </td>
                  ))}
                </tr>
                <tr className={state.highlightAntiDoubleCount ? 'is-highlight' : undefined}>
                  <td>按订单分摊运费</td>
                  {res.layers.map((l) => (
                    <td className="tl-num" key={l.layer}>{formatMoney(l.orderAllocatedCostCny, { currency: 'CNY', currencyDisplay: 'none' })}</td>
                  ))}
                </tr>
                <tr className={state.highlightAntiDoubleCount ? 'is-highlight' : undefined}>
                  <td>跨月费差 + 仅挂合同杂费</td>
                  {res.layers.map((l) => (
                    <td className="tl-num" key={l.layer}>
                      {formatMoney(l.crossMonthDeltaCny + l.contractOnlyCostCny, { currency: 'CNY', currencyDisplay: 'none' })}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td><strong>人民币经营毛利 (CNY)</strong></td>
                  {res.layers.map((l) => (
                    <td className={`tl-num ${l.grossMarginCny === null ? 'tl-tone-danger' : 'tl-tone-ok'}`} key={l.layer}>
                      <strong>{l.grossMarginCny === null ? MISSING_VALUE : formatMoney(l.grossMarginCny, { currency: 'CNY', currencyDisplay: 'none' })}</strong>
                    </td>
                  ))}
                </tr>
                <tr>
                  <td>单独列示异币费用 (USD)</td>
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
          </section>
        </div>
      </div>
    </div>
  )
}
