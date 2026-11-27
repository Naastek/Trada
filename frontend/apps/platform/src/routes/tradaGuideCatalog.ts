import { RUNTIME_ENABLED_APPS, type RuntimeEnabledAppKey } from '@trada/shared/appManifest'
import { TRADA_APP_CATEGORIES, TRADA_APP_SWITCH_OPTIONS, groupAppSwitchOptions } from '@trada/ui/appSwitch'

export type GuideCategoryKey = (typeof TRADA_APP_CATEGORIES)[number]['key']

export interface TradaAppEntry {
  key: RuntimeEnabledAppKey
  label: string
  chineseName: string
  href: string
  category: GuideCategoryKey
  categoryLabel: string
}

export type WorkflowChainId =
  | 'master-contract'
  | 'plan-order-seal'
  | 'ship-profit-settle'
  | 'expense-access'

export interface WorkflowFlowNode {
  id: string
  appKey: RuntimeEnabledAppKey
  module: string
  action: string
  col: number
  row: number
  lane: number
}

export interface WorkflowFlowEdge {
  id: string
  from: string
  to: string
  label?: string
}

export interface WorkflowFlowLane {
  index: number
  title?: string
}

export interface WorkflowChain {
  id: WorkflowChainId
  title: string
  cols: number
  rows: number
  lanes: readonly WorkflowFlowLane[]
  nodes: readonly WorkflowFlowNode[]
  edges: readonly WorkflowFlowEdge[]
}

const CATEGORY_BY_APP_KEY = new Map<RuntimeEnabledAppKey, { key: GuideCategoryKey; label: string }>()
for (const group of groupAppSwitchOptions(TRADA_APP_SWITCH_OPTIONS)) {
  for (const option of group.options) {
    CATEGORY_BY_APP_KEY.set(option.key, { key: group.key, label: group.label })
  }
}

export const TRADA_APP_ENTRIES: readonly TradaAppEntry[] = RUNTIME_ENABLED_APPS.map((app) => {
  const key = app.key as RuntimeEnabledAppKey
  const category = CATEGORY_BY_APP_KEY.get(key)
  if (!category) {
    throw new Error(`Trada app catalog is missing category for runtime-enabled app: ${app.key}`)
  }
  return {
    key,
    label: app.label,
    chineseName: app.chineseName,
    href: app.publicBasePath,
    category: category.key,
    categoryLabel: category.label,
  }
})

export const TRADA_APP_ENTRY_BY_KEY = new Map<RuntimeEnabledAppKey, TradaAppEntry>(
  TRADA_APP_ENTRIES.map((entry) => [entry.key, entry]),
)

export const TRADA_APP_GROUPS = TRADA_APP_CATEGORIES.map((category) => ({
  ...category,
  apps: TRADA_APP_ENTRIES.filter((entry) => entry.category === category.key),
})).filter((group) => group.apps.length > 0)

export const TRADA_WORKFLOW_CHAINS: readonly WorkflowChain[] = [
  {
    id: 'master-contract',
    title: '资料建档与合同录入',
    cols: 4,
    rows: 1,
    lanes: [{ index: 0 }],
    nodes: [
      {
        id: 'mc-folio-entities',
        appKey: 'folio',
        module: '往来集团与主体',
        action: '录入往来主体与我方主体',
        col: 0,
        row: 0,
        lane: 0,
      },
      {
        id: 'mc-folio-assets',
        appKey: 'folio',
        module: '产品、地点与印章与签名',
        action: '维护产品与印章与签名',
        col: 1,
        row: 0,
        lane: 0,
      },
      {
        id: 'mc-pacta-contract',
        appKey: 'pacta',
        module: '合同录入',
        action: '引用主档录入购销合同',
        col: 2,
        row: 0,
        lane: 0,
      },
      {
        id: 'mc-pacta-group',
        appKey: 'pacta',
        module: '合同归组',
        action: '关联对应采销合同成组',
        col: 3,
        row: 0,
        lane: 0,
      },
    ],
    edges: [
      { id: 'e-mc-1', from: 'mc-folio-entities', to: 'mc-folio-assets', label: '补齐主档' },
      { id: 'e-mc-2', from: 'mc-folio-assets', to: 'mc-pacta-contract', label: '引用主档' },
      { id: 'e-mc-3', from: 'mc-pacta-contract', to: 'mc-pacta-group', label: '归组成组' },
    ],
  },
  {
    id: 'plan-order-seal',
    title: '计划测算与订单制单盖章',
    cols: 4,
    rows: 2,
    lanes: [
      { index: 0, title: '计划、制单与用印' },
      { index: 1, title: '样品标签寄送' },
    ],
    nodes: [
      {
        id: 'pos-calc',
        appKey: 'calculator',
        module: '签约报价测算',
        action: '报价前测算成本与毛利',
        col: 0,
        row: 0,
        lane: 0,
      },
      {
        id: 'pos-stoka',
        appKey: 'stoka',
        module: '采购计划与船期矩阵',
        action: '排需求计划、看库存船期',
        col: 1,
        row: 0,
        lane: 0,
      },
      {
        id: 'pos-pacta-order',
        appKey: 'pacta',
        module: '订单与制单台',
        action: '生成订单、发起单据制作',
        col: 2,
        row: 0,
        lane: 0,
      },
      {
        id: 'pos-formdesk',
        appKey: 'formdesk',
        module: '单据排版与签章导出',
        action: '解析排版、叠章导出 PDF',
        col: 3,
        row: 0,
        lane: 0,
      },
      {
        id: 'pos-folio-product',
        appKey: 'folio',
        module: '产品主档',
        action: '提供品名、规格与配料',
        col: 0,
        row: 1,
        lane: 1,
      },
      {
        id: 'pos-label',
        appKey: 'label',
        module: '样品标签打印',
        action: '套用模板、打印寄样标签',
        col: 1,
        row: 1,
        lane: 1,
      },
      {
        id: 'pos-buttercheck',
        appKey: 'buttercheck',
        module: '交货单证核验',
        action: '比对交货单证核查异常',
        col: 2,
        row: 1,
        lane: 0,
      },
      {
        id: 'pos-seal',
        appKey: 'seal',
        module: '审批盖章与归档',
        action: '飞书用印审批、盖章检索',
        col: 3,
        row: 1,
        lane: 0,
      },
    ],
    edges: [
      { id: 'e-pos-1', from: 'pos-calc', to: 'pos-stoka', label: '测算排产' },
      { id: 'e-pos-2', from: 'pos-stoka', to: 'pos-pacta-order', label: '衔接下单' },
      { id: 'e-pos-3', from: 'pos-pacta-order', to: 'pos-formdesk', label: '进入制单' },
      { id: 'e-pos-4', from: 'pos-formdesk', to: 'pos-buttercheck', label: '单证核验' },
      { id: 'e-pos-5', from: 'pos-buttercheck', to: 'pos-seal', label: '核验用印' },
      { id: 'e-pos-6', from: 'pos-formdesk', to: 'pos-seal', label: '直接用印' },
      { id: 'e-pos-7', from: 'pos-folio-product', to: 'pos-label', label: '拉取商品' },
    ],
  },
  {
    id: 'ship-profit-settle',
    title: '发运费用与利润核销',
    cols: 3,
    rows: 2,
    lanes: [{ index: 0 }],
    nodes: [
      {
        id: 'sps-ship',
        appKey: 'pacta',
        module: '排车发运',
        action: '安排发运、登记实发数据',
        col: 0,
        row: 0,
        lane: 0,
      },
      {
        id: 'sps-cost',
        appKey: 'pacta',
        module: '运费与其他费用',
        action: '录入海陆运杂与杂费成本',
        col: 1,
        row: 0,
        lane: 0,
      },
      {
        id: 'sps-diff',
        appKey: 'pacta',
        module: '差额归因',
        action: '核对实发与合同差异原因',
        col: 2,
        row: 0,
        lane: 0,
      },
      {
        id: 'sps-profit',
        appKey: 'richer',
        module: '经营毛利看数',
        action: '只读汇总毛利、逐层下钻',
        col: 1,
        row: 1,
        lane: 0,
      },
      {
        id: 'sps-settle',
        appKey: 'richer',
        module: '收付款提醒与核销',
        action: '跟踪应收应付、登记已收付',
        col: 2,
        row: 1,
        lane: 0,
      },
    ],
    edges: [
      { id: 'e-sps-1', from: 'sps-ship', to: 'sps-cost', label: '登记运杂' },
      { id: 'e-sps-2', from: 'sps-cost', to: 'sps-diff', label: '核对差异' },
      { id: 'e-sps-3', from: 'sps-diff', to: 'sps-profit', label: '汇总毛利' },
      { id: 'e-sps-4', from: 'sps-profit', to: 'sps-settle', label: '跟进核销' },
    ],
  },
  {
    id: 'expense-access',
    title: '日常报销与账号权限',
    cols: 3,
    rows: 2,
    lanes: [
      { index: 0, title: '日常报销' },
      { index: 1, title: '账号与权限' },
    ],
    nodes: [
      {
        id: 'ea-exp-ocr',
        appKey: 'expenses',
        module: '报销工作台',
        action: '上传发票自动校验防重',
        col: 0,
        row: 0,
        lane: 0,
      },
      {
        id: 'ea-exp-feishu',
        appKey: 'expenses',
        module: '审批进展',
        action: '组单发起并跟踪飞书审批',
        col: 1,
        row: 0,
        lane: 0,
      },
      {
        id: 'ea-exp-export',
        appKey: 'expenses',
        module: '财务导出',
        action: '导出入账明细与附件包',
        col: 2,
        row: 0,
        lane: 0,
      },
      {
        id: 'ea-pa-auth',
        appKey: 'passauth',
        module: '成员目录与软件授权',
        action: '开通账号与各软件权限',
        col: 0,
        row: 1,
        lane: 1,
      },
      {
        id: 'ea-pa-org',
        appKey: 'passauth',
        module: '人员角色与组织汇报',
        action: '按人员角色授权与管辖范围',
        col: 1,
        row: 1,
        lane: 1,
      },
      {
        id: 'ea-pa-debug',
        appKey: 'passauth',
        module: '只读模拟',
        action: '模拟成员视角核查权限',
        col: 2,
        row: 1,
        lane: 1,
      },
    ],
    edges: [
      { id: 'e-ea-1', from: 'ea-exp-ocr', to: 'ea-exp-feishu', label: '发起审批' },
      { id: 'e-ea-2', from: 'ea-exp-feishu', to: 'ea-exp-export', label: '财务入账' },
      { id: 'e-ea-3', from: 'ea-pa-auth', to: 'ea-pa-org', label: '分配角色' },
      { id: 'e-ea-4', from: 'ea-pa-org', to: 'ea-pa-debug', label: '核查生效' },
    ],
  },
]

export const DEFAULT_WORKFLOW_CHAIN_ID: WorkflowChainId = TRADA_WORKFLOW_CHAINS[0].id

export const TRADA_WORKFLOW_CHAIN_BY_ID = new Map<WorkflowChainId, WorkflowChain>(
  TRADA_WORKFLOW_CHAINS.map((chain) => [chain.id, chain]),
)

export function isWorkflowChainId(value: string | null): value is WorkflowChainId {
  return Boolean(value && TRADA_WORKFLOW_CHAIN_BY_ID.has(value as WorkflowChainId))
}
