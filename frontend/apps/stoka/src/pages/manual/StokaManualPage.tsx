import { useMemo } from 'react'
import {
  ChartNoAxesCombined,
  ClipboardList,
  Database,
  GitBranch,
  LayoutGrid,
  ReceiptText,
  ShieldAlert,
  Table2,
  Warehouse,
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

export type StokaManualTargetView =
  | 'inventory'
  | 'demands'
  | 'customer_orders'
  | 'full_matrix'
  | 'plan_analysis'
  | 'inventory_forecast'

export interface StokaManualPageProps {
  activeTab: ManualDefaultTabKey
  onTabChange: (tab: ManualDefaultTabKey) => void
  canAccessView: (viewId: StokaManualTargetView) => boolean
  onNavigate: (viewId: StokaManualTargetView) => void
}

const FLOW_EDGES: readonly ManualFlowEdge[] = [
  { id: 'folio-to-inv', from: 'folio-base', to: 'inventory', tone: 'primary' },
  { id: 'folio-to-demands', from: 'folio-base', to: 'demands', tone: 'primary' },
  { id: 'folio-to-orders', from: 'folio-base', to: 'customer_orders', tone: 'branch', label: '只读同步' },
  { id: 'inv-to-matrix', from: 'inventory', to: 'full_matrix', tone: 'primary' },
  { id: 'demands-to-matrix', from: 'demands', to: 'full_matrix', tone: 'primary' },
  { id: 'orders-to-matrix', from: 'customer_orders', to: 'full_matrix', tone: 'branch', label: '自动扣减' },
  { id: 'matrix-to-analysis', from: 'full_matrix', to: 'plan_analysis', tone: 'primary' },
  { id: 'matrix-to-forecast', from: 'full_matrix', to: 'inventory_forecast', tone: 'branch', label: '时间线下钻' },
]

const FLOW_STEP_STRIP: readonly ManualStepItem[] = [
  {
    id: 'step-supply',
    step: '01',
    title: '维护库存与船期',
    detail: '在「库存与在途」录入各物理库存仓现货、按周到港船期与非负延迟天数。',
  },
  {
    id: 'step-demand',
    step: '02',
    title: '录入计划看扣减',
    detail: '在「客户计划」维护原始需求，系统自动投影 Pacta「客户订单」并扣减当期余量。',
  },
  {
    id: 'step-balance',
    step: '03',
    title: '试算放大排缺口',
    detail: '在「全盘透视」先做个人试算排查预警缺口，确认后再按权限推送全员并下钻「库存预测」。',
  },
]

const MATRIX_ANATOMY_ANNOTATIONS: readonly ManualAnatomyAnnotation[] = [
  {
    id: 'matrix-header',
    zone: 1,
    title: '产品切换与更新日期状态条',
    badge: '数据鲜度',
    summary: '切换总览、矩阵与供需明细表三视角，顶部集中展示计划产品筛选及库存与船期更新日期。',
  },
  {
    id: 'matrix-grid',
    zone: 2,
    title: '高密度跨年周供需矩阵',
    badge: '列线清晰',
    summary: '带列分隔竖线与首列冻结；吨保留最多 3 位小数、包装取整、未录入空值统一显示「—」。',
  },
  {
    id: 'matrix-dock',
    zone: 3,
    title: '底部计划模型与放大试算浮坞',
    badge: '试算 / 推送',
    summary: '随时切换计划模型与放大比例，清晰区分「仅自己试算」与「推送给全员」，不误改他人视图。',
  },
  {
    id: 'matrix-shortage',
    zone: 4,
    title: '预警缺口格下钻入口',
    badge: '异常直达',
    summary: '缺口周次以高亮预警格标出，点击即可直达缺货处理或单品库存时间线推演补货方案。',
  },
]

const AMPLIFICATION_FORMULA: readonly ManualFormulaToken[] = [
  { id: 'base', kind: 'operand', label: '100% 原始计划包装数', sublabel: '按客户+规格+大仓+周期' },
  { id: 'op1', kind: 'operator', label: '×' },
  { id: 'amp', kind: 'operand', label: '放大比例', tone: 'warning', sublabel: '单次向上取整' },
  { id: 'op2', kind: 'operator', label: '−' },
  { id: 'ord', kind: 'operand', label: '同范围已发布订单', tone: 'brand', sublabel: 'Pacta 自动投影' },
  { id: 'op3', kind: 'operator', label: '=' },
  { id: 'net', kind: 'result', label: '当期净剩余计划', sublabel: '最低扣至 0，不跨月滚存' },
]

const STOKA_RULES: readonly ManualRuleContrastItem[] = [
  {
    id: 'rule-web-matrix',
    doTitle: '库存、船期与计划网页矩阵维护，订单自动同步',
    doDetail: '库存、在途船期与客户计划直接在网页矩阵维护，客户订单由 Pacta 发运后自动只读同步。',
    dontTitle: '使用已停用的 Excel 导入或手工补录客户订单',
    dontDetail: '历史 Excel 导入与飞书表格同步已停用，绝不在 Stoka 手工补录客户订单。',
  },
  {
    id: 'rule-warehouse-deduct',
    doTitle: '仅物理「库存仓」纳入矩阵，每单仅扣减一次',
    doDetail: '供需平衡矩阵仅统计物理库存仓现货与在途船期，每笔订单只在对应周期扣减一次。',
    dontTitle: '把客户收货地点混入库存仓或重复扣减订单',
    dontDetail: '严禁把「客户收货地点」混入物理库存仓，严禁同一笔订单跨周期重复扣减。',
  },
  {
    id: 'rule-trial-null',
    doTitle: '先用「个人试算」看缺口再推送全员，空值留「—」',
    doDetail: '调整放大比例先个人试算确认影响，再按权限推送全员；未录入单元格保持留空「—」。',
    dontTitle: '未试算直接推送全员或把空白格填 0',
    dontDetail: '严禁把未排期的空白单元格无故填 0，避免混淆「未排期」与「零到港」。',
  },
]

export function StokaManualPage({
  activeTab,
  onTabChange,
  canAccessView,
  onNavigate,
}: StokaManualPageProps) {
  const columns = useMemo<readonly ManualFlowColumn[]>(() => {
    const navNode = (
      target: StokaManualTargetView,
      step: string,
      title: string,
      role: string,
      summary: string,
      artifact: string,
      icon: React.ReactNode,
    ) => {
      const canOpen = canAccessView(target)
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
        id: 'col-folio',
        title: '01 · 基础底座',
        nodes: [
          {
            id: 'folio-base',
            step: '01',
            title: 'Folio 基础资料',
            icon: <Database size={14} />,
            role: '基础底座',
            summary: '同步往来集团、计划产品包装规格与物理库存仓。',
            artifact: '共同主数据',
            kind: 'readonly',
            actionLabel: '基础底座',
          },
        ],
      },
      {
        id: 'col-inputs',
        title: '02 · 三路供需输入',
        nodes: [
          navNode(
            'inventory',
            '02a',
            '库存与在途',
            '供给输入',
            '网页矩阵录入各物理仓当前库存、按周到港船期与延迟天数。',
            '现货与在途',
            <Warehouse size={14} />,
          ),
          navNode(
            'demands',
            '02b',
            '客户计划',
            '需求输入',
            '按集团与周期录入原始需求计划，支持单次计划放大。',
            '原始计划',
            <ClipboardList size={14} />,
          ),
          navNode(
            'customer_orders',
            '02c',
            '客户订单',
            '只读同步',
            '只读查看 Pacta 已发布发运批次自动投影并扣减当期计划。',
            'Pacta 投影',
            <ReceiptText size={14} />,
          ),
        ],
      },
      {
        id: 'col-matrix',
        title: '03 · 供需汇聚',
        nodes: [
          navNode(
            'full_matrix',
            '03',
            '全盘透视',
            '平衡工作台',
            '总览 / 矩阵 / 供需明细表三视角联动与缺货处理。',
            '供需平衡',
            <Table2 size={14} />,
          ),
        ],
      },
      {
        id: 'col-analytics',
        title: '04 · 分析与预测',
        nodes: [
          navNode(
            'plan_analysis',
            '04a',
            '计划分析',
            '多维透视',
            '按客户、规格与大仓多维对比计划执行偏差。',
            '偏差分析',
            <ClipboardList size={14} />,
          ),
          navNode(
            'inventory_forecast',
            '04b',
            '库存预测',
            '水位推演',
            '下钻单品时间线，逐周推演未来周库存水位。',
            '周度预测',
            <ChartNoAxesCombined size={14} />,
          ),
        ],
      },
    ]
  }, [canAccessView, onNavigate])

  const tabs = useMemo<readonly VisualManualTab<ManualDefaultTabKey>[]>(
    () => [
      {
        value: 'flow',
        label: '核心流程',
        icon: <GitBranch aria-hidden="true" size={14} />,
        content: (
          <>
            <ManualFlowDiagram
              title="供需计划与库存预测主链路"
              ariaLabel="Stoka 供需计划核心业务流程图"
              columns={columns}
              edges={FLOW_EDGES}
            />
            <ManualStepStrip
              title="计划排产三步口诀"
              ariaLabel="Stoka 三步高频实操口诀"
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
          <ManualUiAnatomy
            preset="matrix-dock"
            stageIds={['col-matrix']}
            title="供需矩阵与计划放大工作台"
            ariaLabel="Stoka 供需矩阵与计划放大工作台界面结构解剖图"
            annotations={MATRIX_ANATOMY_ANNOTATIONS}
          />
        ),
      },
      {
        value: 'rules',
        label: '规则与红线',
        icon: <ShieldAlert aria-hidden="true" size={14} />,
        content: (
          <>
            <ManualFormulaBar
              title="单次放大再扣订单算式"
              ariaLabel="Stoka 单次放大再扣订单核心算式"
              tokens={AMPLIFICATION_FORMULA}
              note="先对 100% 原始计划按放大比例单次向上取整（严禁二次相乘），再扣减同客户同规格同大仓同周期已发布订单。"
            />
            <ManualRuleContrast
              title="计划维护标准与系统红线"
              ariaLabel="Stoka 计划维护标准与系统拦截红线"
              items={STOKA_RULES}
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
      label="Stoka 操作指南视图"
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={onTabChange}
      headerActions={
        <ButtonLink href="/trada/?view=workflow&from=stoka" variant="secondary">
          全景工作流 (Flow) ↗
        </ButtonLink>
      }
    />
  )
}
