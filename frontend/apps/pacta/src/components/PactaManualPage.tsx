import { useMemo } from 'react'
import {
  BarChart3,
  ClipboardList,
  Coins,
  Database,
  FileCheck2,
  FilePenLine,
  FileSpreadsheet,
  FileText,
  GitBranch,
  LayoutGrid,
  ShieldAlert,
} from 'lucide-react'
import { ButtonLink } from '@trada/ui/controls'
import {
  ManualFlowDiagram,
  ManualRuleContrast,
  ManualStepStrip,
  ManualUiAnatomy,
  VisualManualPage,
  type ManualAnatomyAnnotation,
  type ManualDefaultTabKey,
  type ManualFlowColumn,
  type ManualFlowEdge,
  type ManualRuleContrastItem,
  type ManualStepItem,
  type VisualManualTab,
} from '@trada/ui/visualManual'

export type PactaManualTargetView =
  | 'contract-entry'
  | 'contracts'
  | 'business-lineage'
  | 'allocation-matrix'
  | 'draft'
  | 'orders'
  | 'costs'
  | 'invoices'

export interface PactaManualPageProps {
  activeTab: ManualDefaultTabKey
  onTabChange: (tab: ManualDefaultTabKey) => void
  accessibleViews: ReadonlySet<PactaManualTargetView>
  onNavigate: (view: PactaManualTargetView) => void
}

const FLOW_EDGES: readonly ManualFlowEdge[] = [
  { id: 'folio-to-entry', from: 'folio-base', to: 'contract-entry', tone: 'primary' },
  { id: 'entry-to-contracts', from: 'contract-entry', to: 'contracts', tone: 'primary' },
  { id: 'entry-to-allocation', from: 'contract-entry', to: 'allocation-matrix', tone: 'branch', label: '配货核对' },
  { id: 'contracts-to-draft', from: 'contracts', to: 'draft', tone: 'primary' },
  { id: 'allocation-to-draft', from: 'allocation-matrix', to: 'draft', tone: 'branch' },
  { id: 'draft-to-orders', from: 'draft', to: 'orders', tone: 'primary' },
  { id: 'orders-to-costs', from: 'orders', to: 'costs', tone: 'primary' },
  { id: 'orders-to-invoices', from: 'orders', to: 'invoices', tone: 'branch', label: '按组交票' },
]

const FLOW_STEP_STRIP: readonly ManualStepItem[] = [
  {
    id: 'step-archive',
    step: '01',
    title: '建档归组',
    detail: '先核对 Folio 主体与地点，再通过「合同录入」或「合同管理」建档并归入对应客户子业务。',
  },
  {
    id: 'step-dispatch',
    step: '02',
    title: '排车出单',
    detail: '从合同发起排车进「制单台」，核验车船与收发货主体后输出横版 A4 盖章 PDF。',
  },
  {
    id: 'step-settle',
    step: '03',
    title: '签收交费票',
    detail: '在「订单管理」更新提货与实收吨数，随后并行完成「费用管理」与「发票提交」。',
  },
]

const CONTRACTS_WORKBENCH_ANNOTATIONS: readonly ManualAnatomyAnnotation[] = [
  {
    id: 'contracts-tabs',
    zone: 1,
    title: '顶部多合同保活标签',
    badge: '防串页',
    summary: '同时展开多份采销合同并排对照，切去制单台或操作指南再返回不丢草稿与筛选状态。',
  },
  {
    id: 'contracts-tree',
    zone: 2,
    title: '左侧客户名录与子业务占比带',
    badge: '全景透视',
    summary: '按往来集团聚合客户名录与兜底池，顶部 100% 占比色带一目了然呈现子业务销售吨数或分币种含税额构成。',
  },
  {
    id: 'contracts-table',
    zone: 3,
    title: '采销双区主表与宽幅订单/费用抽屉',
    badge: '高频台账',
    summary: '清晰区分销售合同与配套采购合同；点击合同或子业务胶囊滑出 960px 满宽单表抽屉看履约订单与全量费用，右键或 Shift+F10 直达编辑、移组与排车。',
  },
  {
    id: 'contracts-lineage',
    zone: 4,
    title: '零金额履约进度链路抽屉',
    badge: '前 5 笔直出',
    summary: '右滑透视上下游发运、费用与交票微状态，默认直出前 5 笔、超量自动折叠，全程零金额泄露。',
  },
]

const DRAFT_WORKBENCH_ANNOTATIONS: readonly ManualAnatomyAnnotation[] = [
  {
    id: 'draft-tabs',
    zone: 1,
    title: '多草稿标签栏',
    badge: '切页保活',
    summary: '支持并行起草多批排车单据，未保存草稿自动标记状态，切换模块不丢失编辑内容。',
  },
  {
    id: 'draft-paper',
    zone: 2,
    title: '横版 A4 真实纸面预览',
    badge: '自动签章',
    summary: '按横版 A4 真实版式实时渲染《提货委托书》与《送货单》，自动落位签章与抬头。',
  },
  {
    id: 'draft-editor',
    zone: 3,
    title: '收发货主体与车船明细编辑',
    badge: '结构化录入',
    summary: '右侧选择物理库存仓与客户收货地点，录入车船、件数与吨数，超发即时标红提醒。',
  },
  {
    id: 'draft-dock',
    zone: 4,
    title: '底部校验与 PDF 交付坞',
    badge: '一键交付',
    summary: '底部粘性交付坞集中核验必填项与签章配置，确认无误后发布批次并导出盖章 PDF。',
  },
]

const VISIBILITY_LAYERS: readonly ManualStepItem[] = [
  {
    id: 'layer-fulfillment',
    step: '01',
    title: '日常履约与交票协同',
    detail: '全程零单价、零总额、零税额、零毛利，仅回显已开票、已对账、逾期等离散状态；发票原件仅提交人本人可见。',
  },
  {
    id: 'layer-commercial',
    step: '02',
    title: '授权商业条款',
    detail: '合同单价、计价模式与商业条款仅对具备独立商业条款权限的账号开放查阅。',
  },
  {
    id: 'layer-costs',
    step: '03',
    title: '费用原始输入',
    detail: '运费、统一业务费用与货损差额按费用细分权限开放录入，触及财务锁账后拒绝改写历史。',
  },
]

const PACTA_RULES: readonly ManualRuleContrastItem[] = [
  {
    id: 'rule-entity-location',
    doTitle: '签约选具体主体，提送货区分库存仓与客户地点',
    doDetail: '签约与制单只选具体「往来主体 / 我方主体」；提货选物理「库存仓」，送货选「客户地点」。',
    dontTitle: '拿集团直接签约或混用库存仓与收货点',
    dontDetail: '严禁拿「往来集团」直接签约，严禁把客户收货点当物理库存仓用于提货发运。',
  },
  {
    id: 'rule-recycle-lock',
    doTitle: '未锁账误建单据移入 30 天回收站',
    doDetail: '误建单据可先软删保留 30 天随时恢复；彻底删除与清空回收站均须长按确认防误触。',
    dontTitle: '修改或删除已触及财务锁账的单据',
    dontDetail: '已进入财务对账、核销或利润锁定的单据系统自动拦截改删，并原位提示锁账原因。',
  },
  {
    id: 'rule-invoice-null',
    doTitle: '退回发票按角标原位修订重提，未填保留空值',
    doDetail: '根据「发票提交」角标在原记录补充资料重提；未填写的数量或金额保持留空「—」。',
    dontTitle: '将未填写的数量或费用静默填 0 蒙混过关',
    dontDetail: '严禁把未知吨数、件数或未发生费用填成 0，避免污染实收台账与上游财务核算。',
  },
]

export function PactaManualPage({
  activeTab,
  onTabChange,
  accessibleViews,
  onNavigate,
}: PactaManualPageProps) {
  const columns = useMemo<readonly ManualFlowColumn[]>(() => {
    const navNode = (
      target: PactaManualTargetView,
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
        id: 'col-entry',
        title: '01 · 资料与建档',
        nodes: [
          {
            id: 'folio-base',
            step: '01',
            title: 'Folio 资料核备',
            icon: <Database size={14} />,
            role: '基础底座',
            summary: '核对签约主体、产品规格与物理库存仓 / 客户地点。',
            artifact: '共同主数据',
            kind: 'readonly',
            actionLabel: '基础底座',
          },
          navNode(
            'contract-entry',
            '02',
            '合同录入',
            '建档入口',
            '识图建草稿或手填主合同与子合同条款。',
            '合同档案',
            <FilePenLine size={14} />,
          ),
        ],
      },
      {
        id: 'col-manage',
        title: '02 · 归组配货',
        nodes: [
          navNode(
            'contracts',
            '03a',
            '合同管理',
            '客户业务全景',
            '按客户、子业务占比与采销双区表管理合同，一键穿透订单与全量费用。',
            '客户业务',
            <FileCheck2 size={14} />,
          ),
          navNode(
            'allocation-matrix',
            '03b',
            '配货看板',
            '配货视图',
            '透视采销配货余量与多对多供需匹配状态。',
            '配货余量',
            <BarChart3 size={14} />,
          ),
        ],
      },
      {
        id: 'col-draft',
        title: '03 · 排车出单',
        nodes: [
          navNode(
            'draft',
            '04',
            '制单台',
            '同源制单',
            '发起排车批次，生成横版 A4《提货委托书》/《送货单》盖章 PDF。',
            '发运批次',
            <FileText size={14} />,
          ),
        ],
      },
      {
        id: 'col-orders',
        title: '04 · 签收跟踪',
        nodes: [
          navNode(
            'orders',
            '05',
            '订单管理',
            '发运实收',
            '跟踪提货与实收吨数，未定仓显式标「待定仓库」。',
            '签收台账',
            <ClipboardList size={14} />,
          ),
        ],
      },
      {
        id: 'col-settle',
        title: '05 · 费用与交票',
        nodes: [
          navNode(
            'costs',
            '06a',
            '费用管理',
            '费用录入',
            '录入运费、统一业务费用与货损差额处置。',
            '业务费用',
            <Coins size={14} />,
          ),
          navNode(
            'invoices',
            '06b',
            '发票提交',
            '交票协同',
            '按合同归组批量交票，退回票原位修订重提。',
            '交票记录',
            <FileSpreadsheet size={14} />,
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
              title="合同履约全链路"
              ariaLabel="Pacta 合同履约核心业务流程图"
              columns={columns}
              edges={FLOW_EDGES}
            />
            <ManualStepStrip
              title="高频实操三步闭环"
              ariaLabel="Pacta 三步高频实操口诀"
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
              preset="tabs-queue-workbench"
              stageIds={['col-manage']}
              title="合同管理多标签工作台"
              ariaLabel="Pacta 合同管理多标签工作台界面结构解剖图"
              annotations={CONTRACTS_WORKBENCH_ANNOTATIONS}
            />
            <ManualUiAnatomy
              preset="split-canvas"
              canvasDecoration="seal"
              stageIds={['col-draft']}
              title="制单台纸面工作台"
              ariaLabel="Pacta 制单台纸面工作台界面结构解剖图"
              annotations={DRAFT_WORKBENCH_ANNOTATIONS}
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
              title="三层财务可见性隔离"
              ariaLabel="Pacta 三层财务可见性隔离机制"
              steps={VISIBILITY_LAYERS}
            />
            <ManualRuleContrast
              title="履约红线与防错标准"
              ariaLabel="Pacta 履约操作标准与系统拦截红线"
              items={PACTA_RULES}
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
      label="Pacta 操作指南视图"
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={onTabChange}
      headerActions={
        <ButtonLink href="/trada/?view=workflow&from=pacta" variant="secondary">
          全景工作流 (Flow) ↗
        </ButtonLink>
      }
    />
  )
}
