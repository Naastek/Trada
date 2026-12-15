import { useMemo } from 'react'
import {
  FileCheck2,
  FileSearch,
  FolderArchive,
  GitBranch,
  Inbox,
  LayoutDashboard,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react'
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

export type ExpensesManualTargetView = 'workbench' | 'history' | 'preferences' | 'rules' | 'test'

export interface ExpensesManualPageProps {
  activeTab: ManualDefaultTabKey
  onTabChange: (tab: ManualDefaultTabKey) => void
  isPlatformAdmin: boolean
  onNavigateView: (view: ExpensesManualTargetView) => void
}

const FLOW_EDGES: readonly ManualFlowEdge[] = [
  { id: 'pref-workbench', from: 'preferences', to: 'workbench', tone: 'primary' },
  { id: 'rules-workbench', from: 'admin-rules', to: 'workbench', tone: 'branch', label: '识别规则' },
  { id: 'workbench-submit', from: 'workbench', to: 'submit-print', tone: 'primary' },
  { id: 'submit-history', from: 'submit-print', to: 'history', tone: 'primary' },
  { id: 'history-workbench', from: 'history', to: 'workbench', tone: 'return', label: '退回修订' },
]

const FLOW_STEPS: readonly ManualStepItem[] = [
  {
    id: 'exp-step-1',
    step: '01',
    title: '配好收款与飞书',
    detail: '首次使用先在偏好设置维护本人收款账户，并在左下角菜单绑定广荟飞书。',
  },
  {
    id: 'exp-step-2',
    step: '02',
    title: '拖入票据自动归类',
    detail: '新建报销批次，拖入或粘贴 PDF 与图片发票、行程单，系统自动识别并查重。',
  },
  {
    id: 'exp-step-3',
    step: '03',
    title: '人工核实并提审',
    detail: '逐张确认含税金额、税额与同行附件，核对无误后一键发起广荟飞书审批。',
  },
  {
    id: 'exp-step-4',
    step: '04',
    title: '打 A4 件并追进度',
    detail: '使用系统新标签页合并 PDF 打印贴票；若审批退回，在报销历史一键修订重提。',
  },
]

const ANATOMY_ANNOTATIONS: readonly ManualAnatomyAnnotation[] = [
  {
    id: 'batch-tabs',
    zone: 1,
    title: '报销批次多标签栏',
    badge: '多单并行',
    summary: '支持同时整理多笔报销草稿，个人保留最近 6 笔完整归档随时调阅，切换页面时草稿状态原地保活。',
  },
  {
    id: 'category-queue',
    zone: 2,
    title: '费用类目与审批单队列',
    badge: '左侧分组',
    summary: '按费用类目与单据类型自动分组展示发票，支持拖拽调整类目分组与补充行程单、同行人凭据。',
  },
  {
    id: 'preview-verify',
    zone: 3,
    title: '高清票据预览与核验区',
    badge: '右侧核对',
    summary: '对照原票逐项核对金额、税额与重票提醒，界面清晰区分「自动识别待确认值」与「人工核实已保存值」。',
  },
  {
    id: 'delivery-actions',
    zone: 4,
    title: '飞书提审与 A4 合并交付栏',
    badge: '底部操作',
    summary: '一键提交广荟飞书报销审批，并在新标签页生成标准 A4 明细表、发票与附件合并 PDF 打印件。',
  },
]

const VERIFY_STEPS: readonly ManualStepItem[] = [
  {
    id: 'verify-1',
    step: '1',
    title: '拖入电子票 / 拍照件',
    detail: '支持 PDF 电子票与图片票据混合上传，系统自动拆分识别。',
  },
  {
    id: 'verify-2',
    step: '2',
    title: '核对含税额与重票提示',
    detail: '人工确认识别结果，排查空白字段与跨批次重复发票拦截提示。',
  },
  {
    id: 'verify-3',
    step: '3',
    title: '补齐同行人 / 行程附件',
    detail: '按类目要求补齐行程单、接待事由等支撑凭据，确保审批一次过审。',
  },
  {
    id: 'verify-4',
    step: '4',
    title: '提飞书审批并打 A4 合并件',
    detail: '线上发起广荟飞书审批，线下按标准 A4 合并 PDF 打印交财务。',
  },
]

const RULE_CONTRASTS: readonly ManualRuleContrastItem[] = [
  {
    id: 'privacy-and-null',
    doTitle: '报销批次按登录账号严格本人私有隔离，自动识别草稿须人工核实金额后提交',
    doDetail: '未识别出的空白字段统一显示「—」，需对照原票人工确认填写后再提交审批。',
    dontTitle: '严禁把未识别出的空白金额静默当 0 提交',
    dontDetail: '自动识别仅生成待确认草稿，不自动落账，避免漏报或错报金额。',
  },
  {
    id: 'a4-merge-print',
    doTitle: '纸质贴票交财务统一使用系统新标签页生成的标准 A4 合并 PDF 打印或下载',
    doDetail: '合并 PDF 已按标准 A4 留白排版，完整包含审批明细表、发票原件与支撑附件。',
    dontTitle: '严禁用浏览器网页直接截屏或打印网页代替标准合并打印件',
    dontDetail: '网页直接打印易发生比例缩放裁切与信息丢失，不符合财务归档贴票规范。',
  },
  {
    id: 'return-and-duplicate',
    doTitle: '飞书审批被退回时，在「报销历史」点「生成修订草稿」原位修改重提',
    doDetail: '修订草稿自动继承原批次票据与附件，无需重新上传即可修正后二次发起审批。',
    dontTitle: '同一张发票严禁跨批次重复报销',
    dontDetail: '系统按发票号码自动查重拦截，重复入账票据会被标红阻断提交。',
  },
]

export function ExpensesManualPage({
  activeTab,
  onTabChange,
  isPlatformAdmin,
  onNavigateView,
}: ExpensesManualPageProps) {
  const columns = useMemo<readonly ManualFlowColumn[]>(() => [
    {
      id: 'col-prepare',
      title: '01 · 准备与规则',
      nodes: [
        {
          id: 'preferences',
          step: '01',
          title: '偏好设置',
          icon: <SlidersHorizontal size={15} />,
          role: '全员前置',
          summary: '维护本人收款银行账户，并在左下角菜单完成广荟飞书账号绑定。',
          artifact: '收款与飞书就绪',
          kind: 'interactive',
          actionLabel: '前往偏好设置',
          onSelect: () => onNavigateView('preferences'),
        },
        {
          id: 'admin-rules',
          step: '05',
          title: '规则维护 & 规则测试',
          icon: <FileSearch size={15} />,
          role: '管理员配置',
          summary: '调整报销分类规则前先用真实票据验证效果，保存时自动生成可回滚备份。',
          artifact: '分类规则与备份',
          kind: isPlatformAdmin ? 'interactive' : 'readonly',
          actionLabel: isPlatformAdmin ? '进入规则测试' : '管理员配置',
          onSelect: isPlatformAdmin ? () => onNavigateView('test') : undefined,
        },
      ],
    },
    {
      id: 'col-workbench',
      title: '02 · 制单核验',
      nodes: [
        {
          id: 'workbench',
          step: '02',
          title: '报销工作台',
          icon: <Inbox size={15} />,
          role: '核心工作区',
          summary: '新建批次拖入或粘贴 PDF 与图片票据，自动归类后核对金额与重票。',
          artifact: '已核实票据批次',
          kind: 'interactive',
          actionLabel: '进入报销工作台',
          onSelect: () => onNavigateView('workbench'),
        },
      ],
    },
    {
      id: 'col-submit',
      title: '03 · 审批与打印',
      nodes: [
        {
          id: 'submit-print',
          step: '03',
          title: '提交飞书审批 & A4 合并打印',
          icon: <FileCheck2 size={15} />,
          role: '工作台交付区',
          summary: '一键发起广荟飞书审批，新标签页生成标准 A4 合并打印 PDF。',
          artifact: '审批单 + A4 PDF',
          kind: 'interactive',
          actionLabel: '前往工作台交付',
          onSelect: () => onNavigateView('workbench'),
        },
      ],
    },
    {
      id: 'col-history',
      title: '04 · 进度跟踪',
      nodes: [
        {
          id: 'history',
          step: '04',
          title: '报销历史',
          icon: <FolderArchive size={15} />,
          role: '个人归档',
          summary: '跟踪审批进度与近期 6 笔完整归档；审批退回可一键「生成修订草稿」原位改好重提。',
          artifact: '审批结果 / 修订草稿',
          kind: 'interactive',
          actionLabel: '查看报销历史',
          onSelect: () => onNavigateView('history'),
        },
      ],
    },
  ], [isPlatformAdmin, onNavigateView])

  const tabs = useMemo<readonly VisualManualTab<ManualDefaultTabKey>[]>(() => [
    {
      value: 'flow',
      label: '核心流程',
      icon: <GitBranch aria-hidden="true" size={15} />,
      content: (
        <>
          <ManualFlowDiagram
            title="个人报销提审与退回修订流程"
            columns={columns}
            edges={FLOW_EDGES}
          />
          <ManualStepStrip
            title="报销实操 4 步口诀"
            steps={FLOW_STEPS}
          />
        </>
      ),
    },
    {
      value: 'anatomy',
      label: '界面图解',
      icon: <LayoutDashboard aria-hidden="true" size={15} />,
      content: (
        <ManualUiAnatomy
          title="多批次报销核验工作台"
          preset="tabs-queue-workbench"
          stageIds={['col-workbench', 'col-submit']}
          annotations={ANATOMY_ANNOTATIONS}
        />
      ),
    },
    {
      value: 'rules',
      label: '规则与红线',
      icon: <ShieldAlert aria-hidden="true" size={15} />,
      content: (
        <>
          <ManualStepStrip
            title="票据核验提审 4 步曲"
            steps={VERIFY_STEPS}
          />
          <ManualRuleContrast
            title="报销合规与打印红线"
            items={RULE_CONTRASTS}
          />
        </>
      ),
    },
  ], [columns])

  return (
    <VisualManualPage
      title="操作指南"
      label="Expenses 操作指南视图"
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={onTabChange}
    />
  )
}
