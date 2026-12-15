import { useMemo } from 'react'
import {
  ArrowDownToLine,
  BarChart3,
  Calculator,
  CalendarClock,
  FileText,
  FolderKanban,
  Gauge,
  GitBranch,
  LayoutGrid,
  ShieldAlert,
} from 'lucide-react'
import { ButtonLink } from '@trada/ui/controls'
import {
  ManualFlowDiagram,
  ManualFormulaBar,
  ManualRuleContrast,
  ManualStepStrip,
  ManualUiAnatomy,
  VisualManualPage,
  type ManualAnatomyAnnotation,
  type ManualDefaultTabKey,
  type ManualFlowColumn,
  type ManualFlowEdge,
  type ManualFormulaToken,
  type ManualRuleContrastItem,
  type ManualStepItem,
  type VisualManualTab,
} from '@trada/ui/visualManual'
import type { View } from '../workspaceModel'

export type RicherManualTargetView =
  | 'business'
  | 'globalLedger'
  | 'fulfillmentCosting'
  | 'finance'
  | 'analysis'
  | 'allocationMatrix'

export interface RicherManualViewProps {
  activeTab: ManualDefaultTabKey
  onTabChange: (tab: ManualDefaultTabKey) => void
  accessibleViews: ReadonlySet<View>
  onNavigate: (view: View) => void
}

const FLOW_EDGES: readonly ManualFlowEdge[] = [
  { id: 'pacta-to-business', from: 'pacta-sync', to: 'business', tone: 'primary' },
  { id: 'pacta-to-contracts', from: 'pacta-sync', to: 'globalLedger', tone: 'branch' },
  { id: 'business-to-costing', from: 'business', to: 'fulfillmentCosting', tone: 'primary' },
  { id: 'contracts-to-costing', from: 'globalLedger', to: 'fulfillmentCosting', tone: 'branch' },
  { id: 'costing-to-finance', from: 'fulfillmentCosting', to: 'finance', tone: 'primary' },
  { id: 'finance-to-analysis', from: 'finance', to: 'analysis', tone: 'primary' },
  { id: 'finance-to-allocation', from: 'finance', to: 'allocationMatrix', tone: 'branch', label: '归组毛利' },
]

const FLOW_STEP_STRIP: readonly ManualStepItem[] = [
  {
    id: 'step-group',
    step: '01',
    title: '核合同与归组',
    detail: '核对 Pacta 汇入的采销归组与补充协议有效区间，确认主子条款与采销关联完整。',
  },
  {
    id: 'step-cost',
    step: '02',
    title: '清运费与费用',
    detail: '在「履约核算」核实订单执行、跨单运费分摊、追加式业务费用与特殊损失赔付。',
  },
  {
    id: 'step-settle',
    step: '03',
    title: '对账核销看毛利',
    detail: '在「应收应付」完成五页签提醒与核销锁账，于「经营透视」查经营毛利并完成月度核实利润申报。',
  },
]

const AR_AP_ANATOMY_ANNOTATIONS: readonly ManualAnatomyAnnotation[] = [
  {
    id: 'arap-tabs',
    zone: 1,
    title: '五页签切换与到期提醒联动',
    badge: '单行筛选',
    summary: '在总览、账期对账单、发票管理、收付款核销与到期提醒五页签间切换，提醒行支持一键去建对账单或登记收付款。',
  },
  {
    id: 'arap-table',
    zone: 2,
    title: '多币种拆卡与分列精确台账',
    badge: '原币精度',
    summary: '同屏按 ISO 币种拆卡和分列精确展示金额，严禁混币相加；缺失或未覆盖值统一显示「—」。',
  },
  {
    id: 'arap-drawer',
    zone: 3,
    title: '右滑宽幅全链路透视抽屉',
    badge: '有界查账',
    summary: '点击任意单据展开上下游全链路，超 5 条自动折叠，跨汇报树拼车他组单据自动局部脱敏。',
  },
  {
    id: 'arap-rail',
    zone: 4,
    title: '经营分析与业财分区导航',
    badge: '权责隔离',
    summary: '只读看板、业财核算、受控财务核销与只读 Folio 共同资料清晰分层，防止越权误改。',
  },
]

const GROSS_MARGIN_FORMULA: readonly ManualFormulaToken[] = [
  { id: 'rev', kind: 'operand', label: '销售确认收入' },
  { id: 'op1', kind: 'operator', label: '−' },
  { id: 'buy', kind: 'operand', label: '采购成本' },
  { id: 'op2', kind: 'operator', label: '−' },
  { id: 'freight', kind: 'operand', label: '我方承担运费', tone: 'warning' },
  { id: 'op3', kind: 'operator', label: '−' },
  { id: 'bc', kind: 'operand', label: '仅归属合同未结业务费用', tone: 'warning' },
  { id: 'op4', kind: 'operator', label: '−' },
  { id: 'loss', kind: 'operand', label: '未获补偿特殊损失', tone: 'danger' },
  { id: 'op5', kind: 'operator', label: '=' },
  { id: 'res', kind: 'result', label: '经营毛利', sublabel: '按原币独立列示' },
]

const MAX_CASH_FORMULA: readonly ManualFormulaToken[] = [
  { id: 'daily', kind: 'operand', label: '同日收付合并后', sublabel: '上海时区' },
  { id: 'arrow', kind: 'operator', label: '→' },
  { id: 'peak', kind: 'operand', label: '累计预计净流出历史峰值', tone: 'warning', sublabel: '下限为 0' },
  { id: 'eq', kind: 'operator', label: '=' },
  { id: 'cash', kind: 'result', label: '最大现金占用', sublabel: '资金占用峰值' },
]

const FINANCE_LOCK_GATES: readonly ManualStepItem[] = [
  {
    id: 'lock-statement',
    step: '01',
    title: '已确认对账单 / 结算期',
    detail: '账期对账单确认后，自动冻结上游关联订单与单价变更。',
  },
  {
    id: 'lock-payment',
    step: '02',
    title: '已核销收付款',
    detail: '收付款核销入账后，禁止回改已结清的往来事实。',
  },
  {
    id: 'lock-profit',
    step: '03',
    title: '已提交月度利润申报',
    detail: '月度已核实利润申报提交后，锁死当期损益核算口径。',
  },
  {
    id: 'lock-special',
    step: '04',
    title: '已财务确认特殊单',
    detail: '特殊损失或赔付单经财务确认后独立留痕，禁止覆写原单价。',
  },
  {
    id: 'lock-cost',
    step: '05',
    title: '实绩锁定费用',
    detail: '已实绩对账的业务费用锁定原记录，跨月差额走追加冲抵。',
  },
]

const RICHER_RULES: readonly ManualRuleContrastItem[] = [
  {
    id: 'rule-currency-null',
    doTitle: '多币种按原币独立汇总，缺失值显「—」',
    doDetail: '金额显式标注 ISO 币种并独立小计；缺失、未覆盖与人工核实为零严格区分。',
    dontTitle: '跨币种直接相加或将缺失值静默补 0',
    dontDetail: '严禁跨币种直接相加、排序或静默折算人民币，严禁把缺失值当作 0 展示或汇总。',
  },
  {
    id: 'rule-lock-adjustment',
    doTitle: '锁账后跨期差额走追加费用或补充冲抵单',
    doDetail: '发现跨月运费或价格差额时，通过新增追加记录或冲抵单据留痕调整。',
    dontTitle: '直接篡改已锁账期的历史结算单据',
    dontDetail: '严禁改删已触发 5 道锁账防线的历史事实，系统将直接拦截并提示冲突原因。',
  },
  {
    id: 'rule-addendum-source',
    doTitle: '补充协议区分「增量追加」与「覆盖变更」',
    doDetail: '明确协议生效区间避免重叠；日常发运与签收事实统一由 Pacta 履约汇入。',
    dontTitle: '在 Richer 绕开 Pacta 手工伪造发运单',
    dontDetail: 'Richer 不作日常业务员录单台，严禁绕开履约源头伪造无依据的发运记录。',
  },
]

export function RicherManualView({
  activeTab,
  onTabChange,
  accessibleViews,
  onNavigate,
}: RicherManualViewProps) {
  const columns = useMemo<readonly ManualFlowColumn[]>(() => {
    const navNode = (
      target: RicherManualTargetView,
      step: string,
      title: string,
      role: string,
      summary: string,
      artifact: string,
      icon: React.ReactNode,
    ) => {
      const canOpen = accessibleViews.has(target)
      return {
        id: target,
        step,
        title,
        role,
        summary,
        artifact,
        icon,
        kind: canOpen ? ('interactive' as const) : ('readonly' as const),
        actionLabel: canOpen ? '前往模块' : '按岗位开放',
        onSelect: canOpen ? () => onNavigate(target) : undefined,
      }
    }

    return [
      {
        id: 'col-upstream',
        title: '01 · 上游汇入',
        nodes: [
          {
            id: 'pacta-sync',
            step: '01',
            title: 'Pacta 履约与交票汇入',
            icon: <ArrowDownToLine size={14} />,
            role: '上游同步',
            summary: '自动汇入业务订单、发运签收、运杂费与提交发票，Richer 不作日常录单台。',
            artifact: '履约事实',
            kind: 'readonly',
            actionLabel: '上游同步',
          },
        ],
      },
      {
        id: 'col-contracts',
        title: '02 · 客户业务与合同',
        nodes: [
          navNode(
            'business',
            '02a',
            '客户业务',
            '全景透视',
            '按客户、子业务占比与采销合同透视订单与全量费用，并支持下钻归组财务与业财链路。',
            '客户业务全景',
            <FolderKanban size={14} />,
          ),
          navNode(
            'globalLedger',
            '02b',
            '合同管理',
            '条款核验',
            '核对主合同与补充协议增量追加或覆盖变更条款。',
            '生效条款',
            <FileText size={14} />,
          ),
        ],
      },
      {
        id: 'col-costing',
        title: '03 · 履约核算',
        nodes: [
          navNode(
            'fulfillmentCosting',
            '03',
            '履约核算',
            '业财核对',
            '核实订单执行、跨单运费分摊、追加式业务费用与特殊损失赔付。',
            '核算实绩',
            <Calculator size={14} />,
          ),
        ],
      },
      {
        id: 'col-finance',
        title: '04 · 对账核销',
        nodes: [
          navNode(
            'finance',
            '04',
            '应收应付',
            '五页签结算',
            '总览 / 对账单 / 发票 / 收付款 / 到期提醒一体贯通，零金额状态自动回写 Pacta。',
            '锁账凭证',
            <CalendarClock size={14} />,
          ),
        ],
      },
      {
        id: 'col-analytics',
        title: '05 · 经营输出',
        nodes: [
          navNode(
            'analysis',
            '05a',
            '经营透视',
            '毛利与核实',
            '支持「经营毛利分析」与「月度核实利润」双模式切换，完成预估对比与五项成本费用核实留证。',
            '经营报表',
            <Gauge size={14} />,
          ),
          navNode(
            'allocationMatrix',
            '05b',
            '配货与毛利看板',
            '三级毛利',
            '按合同归组透视采销配货进度与三级毛利分布。',
            '毛利看板',
            <BarChart3 size={14} />,
          ),
        ],
      },
    ]
  }, [accessibleViews, onNavigate])

  const tabs = useMemo<readonly VisualManualTab<ManualDefaultTabKey>[]>(
    () => [
      {
        value: 'flow',
        label: '核心流程',
        icon: <GitBranch aria-hidden="true" size={14} />,
        content: (
          <>
            <ManualFlowDiagram
              title="管理会计业财核算主链路"
              ariaLabel="Richer 管理会计核心业务流程图"
              columns={columns}
              edges={FLOW_EDGES}
            />
            <ManualStepStrip
              title="业财核算三步口诀"
              ariaLabel="Richer 三步高频实操口诀"
              steps={FLOW_STEP_STRIP}
            />
          </>
        ),
      },
      {
        value: 'anatomy',
        label: '界面图解',
        icon: <LayoutGrid aria-hidden="true" size={14} />,
        content: (
          <>
            <ManualUiAnatomy
              preset="table-drawer"
              stageIds={['col-finance']}
              title="应收应付五页签与全链路查账工作台"
              ariaLabel="Richer 应收应付五页签与全链路查账工作台界面结构解剖图"
              annotations={AR_AP_ANATOMY_ANNOTATIONS}
            />
            <ManualFormulaBar
              title="经营毛利核心算式"
              ariaLabel="Richer 经营毛利核心计算公式"
              tokens={GROSS_MARGIN_FORMULA}
              note="已按订单分摊的业务费用不重复双计；不计人力、办公与租金等期间费用，单份合同不称「合同利润」。"
            />
            <ManualFormulaBar
              title="最大现金占用算式"
              ariaLabel="Richer 最大现金占用计算公式"
              tokens={MAX_CASH_FORMULA}
              note="不把应收减应付静态余额冒充资金峰值；缺少结算锚点日期的单据单列缺口，不编造日期。"
            />
          </>
        ),
      },
      {
        value: 'rules',
        label: '规则与红线',
        icon: <ShieldAlert aria-hidden="true" size={14} />,
        content: (
          <>
            <ManualStepStrip
              title="5 道财务锁账防线（锁定后冻结上游改删，跨期差额走追加冲抵）"
              ariaLabel="Richer 5 道财务锁账防线"
              steps={FINANCE_LOCK_GATES}
            />
            <ManualRuleContrast
              title="财务核算标准与系统红线"
              ariaLabel="Richer 财务核算标准与系统拦截红线"
              items={RICHER_RULES}
            />
          </>
        ),
      },
    ],
    [columns],
  )

  return (
    <VisualManualPage
      title="操作指南"
      label="Richer 操作指南视图"
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={onTabChange}
      headerActions={
        <ButtonLink href="/trada/?view=workflow&from=richer" variant="secondary">
          全景工作流 (Flow) ↗
        </ButtonLink>
      }
    />
  )
}
