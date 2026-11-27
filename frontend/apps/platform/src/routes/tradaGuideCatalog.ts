import { RUNTIME_ENABLED_APPS, type RuntimeEnabledAppKey } from '@trada/shared/appManifest'
import { TRADA_APP_CATEGORIES, TRADA_APP_SWITCH_OPTIONS, groupAppSwitchOptions } from '@trada/ui/appSwitch'

export type GuideDiagramKind = 'tree' | 'flow'

export type GuideCategoryKey = (typeof TRADA_APP_CATEGORIES)[number]['key']

export interface GuideTreeNode {
  id: string
  title: string
  summary: string
  children?: readonly GuideTreeNode[]
}

export interface GuideFlowStep {
  id: string
  title: string
  summary: string
  output?: string
}

export interface GuideRelationEdge {
  id: string
  from: RuntimeEnabledAppKey
  to: RuntimeEnabledAppKey
  label: string
  kind: 'identity' | 'master-data' | 'workflow' | 'finance'
}

interface AppGuideSpec {
  diagramKind: GuideDiagramKind
  tagline: string
  dataBoundary: string
  treeRoot?: GuideTreeNode
  flowSteps?: readonly GuideFlowStep[]
}

export interface TradaAppGuideEntry {
  key: RuntimeEnabledAppKey
  label: string
  chineseName: string
  href: string
  category: GuideCategoryKey
  categoryLabel: string
  diagramKind: GuideDiagramKind
  tagline: string
  dataBoundary: string
  treeRoot?: GuideTreeNode
  flowSteps?: readonly GuideFlowStep[]
}

const APP_GUIDE_SPECS: Record<RuntimeEnabledAppKey, AppGuideSpec> = {
  passauth: {
    diagramKind: 'tree',
    tagline: '全站统一登录入口、账号授权、跨软件岗位角色与组织汇报中心',
    dataBoundary: '独立 SQLite 仅保存共享账号、会话、软件开通与组织关系；不存各业务软件业务数据',
    treeRoot: {
      id: 'passauth-root',
      title: 'PassAuth 账号中心',
      summary: 'Trada 统一身份底座，负责全员登录、会话管理与跨应用授权分发',
      children: [
        {
          id: 'passauth-account',
          title: '个人账号与安全',
          summary: '查看开通状态、修改密码、管理信任设备与飞书个人绑定',
        },
        {
          id: 'passauth-access',
          title: '用户与软件授权',
          summary: '维护全员账号启停、各应用开关与细分业务权限配置',
        },
        {
          id: 'passauth-org',
          title: '角色模板与组织画板',
          summary: '跨软件岗位模板一键授权，通过汇报树同步上下级数据可见范围',
        },
        {
          id: 'passauth-debug',
          title: '权限核查与只读模拟',
          summary: '按人核对实际生效权限，支持管理员限时只读视角排查问题',
        },
      ],
    },
  },
  folio: {
    diagramKind: 'tree',
    tagline: '跨应用共享的企业主体、商品、联系人与签章资产主数据中心',
    dataBoundary: 'Core PostgreSQL（folio schema）统一托管主档，通过只读或显式契约供给下游应用',
    treeRoot: {
      id: 'folio-root',
      title: 'Folio 资料中心',
      summary: '消除多处重复录入，为制单、计划、履约、管理会计和标签提供权威主档',
      children: [
        {
          id: 'folio-entities',
          title: '主体与客商主档',
          summary: '统一维护公司主体、客户、供应商、承运方与集团归属',
        },
        {
          id: 'folio-products',
          title: '商品与联系人资料',
          summary: '标准化货品规格、编码与业务联系人信息',
        },
        {
          id: 'folio-signing',
          title: '签章与附件资产',
          summary: '集中保管电子印章、签名素材及主档关联附件与审计轨迹',
        },
        {
          id: 'folio-supply',
          title: '下游共享供给',
          summary: '向 FormDesk、Stoka、Pacta、Richer 和 Label 实时提供主档目录',
        },
      ],
    },
  },
  stoka: {
    diagramKind: 'tree',
    tagline: '供应链需求计划、采购、库存、发运与全矩阵运营工作台',
    dataBoundary: 'Core PostgreSQL（stoka schema）独立存储业务计划与库存，只读引用 Folio 主档',
    treeRoot: {
      id: 'stoka-root',
      title: 'Stoka 计划',
      summary: '围绕采购、库存与发运节奏的供应链协同与全矩阵计划管理',
      children: [
        {
          id: 'stoka-plan',
          title: '需求与采购计划',
          summary: '按周期编排采购需求、排产节奏与到货预期',
        },
        {
          id: 'stoka-inventory',
          title: '库存与发运跟踪',
          summary: '实时核算在库与在途库存，跟踪批次发运与交付状态',
        },
        {
          id: 'stoka-matrix',
          title: '全矩阵工作台',
          summary: '跨维度总览供需缺口、库存周转与异常预警',
        },
        {
          id: 'stoka-admin',
          title: '权限、日志与备份',
          summary: '应用内角色控制、完整操作日志留痕与数据备份恢复',
        },
      ],
    },
  },
  pacta: {
    diagramKind: 'flow',
    tagline: '合同分组建档、订单履约跟踪、费用差异核对与结算联动',
    dataBoundary: 'Core PostgreSQL 托管合同与履约数据，复用 Folio 主档与签章资产',
    flowSteps: [
      {
        id: 'pacta-step-1',
        title: '合同分组与建档',
        summary: '按业务分组录入主合同与子订单条款，引用 Folio 主体与货品',
        output: '标准化合同台账',
      },
      {
        id: 'pacta-step-2',
        title: '订单与履约执行',
        summary: '跟踪发货、到货与节点履约进度，记录关键履约单证',
        output: '履约状态流',
      },
      {
        id: 'pacta-step-3',
        title: '费用与差异核对',
        summary: '归集履约关联费用，自动比对预算与实际差异并标记异常',
        output: '差异核验清单',
      },
      {
        id: 'pacta-step-4',
        title: '结算与财务联动',
        summary: '沉淀可核对的履约结果，为管理会计核算提供口径一致的依据',
        output: '可结算履约数据',
      },
    ],
  },
  richer: {
    diagramKind: 'flow',
    tagline: '面向交易全周期的管理会计、运杂分摊、结算修订与毛利核算',
    dataBoundary: 'Core PostgreSQL（public schema）存储交易与核算数据，与 Folio 同库事务联动',
    flowSteps: [
      {
        id: 'richer-step-1',
        title: '交易建档与版本条款',
        summary: '建立 Trade Deal 并保留条款修订版本，按汇报树控制团队可见范围',
        output: '受控交易主记录',
      },
      {
        id: 'richer-step-2',
        title: '执行记录与运杂分摊',
        summary: '登记发运执行明细，将海运、仓储与杂费按口径分摊至具体交易',
        output: '分摊成本明细',
      },
      {
        id: 'richer-step-3',
        title: '结算修订与凭证归档',
        summary: '处理对账调整与结算修订版本，绑定单证附件留存审计线索',
        output: '定稿结算单',
      },
      {
        id: 'richer-step-4',
        title: '毛利核算与经营报表',
        summary: '后端统一计算净利、毛利率与预估偏差，输出管理层经营报表',
        output: '经营盈利报表',
      },
    ],
  },
  expenses: {
    diagramKind: 'flow',
    tagline: '发票识别校验、规则预审、报销批次组单与飞书审批导出',
    dataBoundary: '独立 SQLite 与本地票据存储，有效角色继承自 PassAuth，财务数据独立留存',
    flowSteps: [
      {
        id: 'expenses-step-1',
        title: '票据上传与识别',
        summary: '上传发票与电子凭证，自动抽取金额、税额、抬头与日期字段',
        output: '结构化票据池',
      },
      {
        id: 'expenses-step-2',
        title: '规则预审与防重',
        summary: '按费用制度自动校验抬头、超标与重复报销风险',
        output: '预审通过票据',
      },
      {
        id: 'expenses-step-3',
        title: '组单与飞书审批',
        summary: '打包报销批次并同步发起飞书审批，实时回传审批进度',
        output: '审批通过批次',
      },
      {
        id: 'expenses-step-4',
        title: '财务导出与审计',
        summary: '按固定模板导出入账明细与附件包，完整记录操作审计日志',
        output: '入账导出文件',
      },
    ],
  },
  seal: {
    diagramKind: 'flow',
    tagline: '飞书用印审批接入、PDF 盖章签字工作台与用印归档检索',
    dataBoundary: '独立 SQLite 与加密文件存储，严格保持独立权限边界，不受汇报树越权影响',
    flowSteps: [
      {
        id: 'seal-step-1',
        title: '审批接入与待办收件',
        summary: '自动同步飞书用印审批单或手工发起待用印文件，进入待办箱',
        output: '待用印文件',
      },
      {
        id: 'seal-step-2',
        title: 'PDF 用印工作台',
        summary: '在画布中精准放置受控版本印章与签名，支持骑缝章与多页定位',
        output: '已用印 PDF',
      },
      {
        id: 'seal-step-3',
        title: '归档入库与留痕',
        summary: '自动固化终版文件、印章版本与操作人时间戳，防止事后篡改',
        output: '归档正式件',
      },
      {
        id: 'seal-step-4',
        title: '全文检索与审计',
        summary: '按主体、审批号与日期快速检索历史用印档案与完整审计链',
        output: '可追溯用印档案',
      },
    ],
  },
  formdesk: {
    diagramKind: 'flow',
    tagline: '外贸单证智能解析、标准化制单排版与 PDF 导出工具',
    dataBoundary: '独立 SQLite 与本地导出目录，只读引用 Folio 主档，支持个人签名维护',
    flowSteps: [
      {
        id: 'formdesk-step-1',
        title: '主档引用与原始录入',
        summary: '选取 Folio 客户、抬头与货品主档，或粘贴原始单据文本自动解析',
        output: '结构化草稿',
      },
      {
        id: 'formdesk-step-2',
        title: '单证校对与排版',
        summary: '实时校验数量、金额、箱规与条款，自动适配标准化外贸单证版式',
        output: '可预览单证',
      },
      {
        id: 'formdesk-step-3',
        title: '签章叠加与预览',
        summary: '按需叠加受控印章与经办人签名图层，所见即所得核对版面',
        output: '定稿预览版',
      },
      {
        id: 'formdesk-step-4',
        title: 'PDF 导出与流转',
        summary: '一键生成高清 PDF 单证，用于对外发送或转入 Seal 用印归档',
        output: '正式 PDF 单证',
      },
    ],
  },
  calculator: {
    diagramKind: 'tree',
    tagline: '基于后端权威公式的贸易盈利测算与个人测算方案库',
    dataBoundary: '独立 SQLite 按登录账号隔离保存测算记录，核心计算全部在服务端完成',
    treeRoot: {
      id: 'calculator-root',
      title: 'Calculator 盈利测算',
      summary: '在报价和签约前快速评估成本、税费、汇兑与目标毛利',
      children: [
        {
          id: 'calculator-input',
          title: '多维参数录入',
          summary: '输入采购价、汇率、海运费、关税、资金占用与销售报价',
        },
        {
          id: 'calculator-engine',
          title: '服务端权威核算',
          summary: '统一后端口径计算保本价、预估毛利与利润率，避免手工表偏差',
        },
        {
          id: 'calculator-history',
          title: '个人测算档案',
          summary: '按账号独立保存多套测算方案，随时复用对比与复盘调整',
        },
      ],
    },
  },
  buttercheck: {
    diagramKind: 'flow',
    tagline: '临时交货单证快速比对与异常核验工具，会话结束即清空',
    dataBoundary: '业务单证与比对结果仅存当前登录会话内存，登出或过期即销毁，不做持久化归档',
    flowSteps: [
      {
        id: 'buttercheck-step-1',
        title: '上传临时单证',
        summary: '拖入本批次待核对的箱单、发票、质检或交货证明原件',
        output: '会话内待检单证',
      },
      {
        id: 'buttercheck-step-2',
        title: '自动抽取与交叉比对',
        summary: '自动提取关键字段并逐项核对批号、重量、件数与日期一致性',
        output: '差异比对结果',
      },
      {
        id: 'buttercheck-step-3',
        title: '原件定位人工复核',
        summary: '点击异常项直接定位回原件位置，快速确认是否需要退回修改',
        output: '核验结论',
      },
      {
        id: 'buttercheck-step-4',
        title: '会话结束自动清理',
        summary: '核验完成关闭或退出登录即释放内存，不留存敏感单证副本',
        output: '零留存清理',
      },
    ],
  },
  label: {
    diagramKind: 'tree',
    tagline: '联动资料中心的食品样品标签模板编辑与 A4 排版打印工具',
    dataBoundary: '独立 SQLite 按账号隔离保存模板版本，服务端安全拉取 Folio 商品目录',
    treeRoot: {
      id: 'label-root',
      title: 'Label 样品标签',
      summary: '面向寄样与展会场景的标准化食品样品标签制作与打印',
      children: [
        {
          id: 'label-catalog',
          title: 'Folio 商品目录引用',
          summary: '后端安全读取 Folio 商品信息，减少品名、配料与规格手输错误',
        },
        {
          id: 'label-editor',
          title: '可视化标签编辑',
          summary: '维护品名、净重、保质期、储存条件与批次信息字段',
        },
        {
          id: 'label-versions',
          title: '个人与共享模板库',
          summary: '按账号保存常用模板并支持版本回溯，复用管理员标准模板',
        },
        {
          id: 'label-print',
          title: 'A4 规范排版打印',
          summary: '一键生成精确尺寸的 A4 拼版打印视图，直接输出贴标',
        },
      ],
    },
  },
}

export const TRADA_PANORAMA_EDGES: readonly GuideRelationEdge[] = [
  { id: 'edge-passauth-folio', from: 'passauth', to: 'folio', label: '统一认证与账号授权', kind: 'identity' },
  { id: 'edge-folio-formdesk', from: 'folio', to: 'formdesk', label: '主档与签章引用', kind: 'master-data' },
  { id: 'edge-folio-stoka', from: 'folio', to: 'stoka', label: '共享客商与商品主档', kind: 'master-data' },
  { id: 'edge-folio-pacta', from: 'folio', to: 'pacta', label: '主体、货品与签章', kind: 'master-data' },
  { id: 'edge-folio-richer', from: 'folio', to: 'richer', label: '同库主档读写联动', kind: 'master-data' },
  { id: 'edge-folio-label', from: 'folio', to: 'label', label: '商品目录拉取', kind: 'master-data' },
  { id: 'edge-formdesk-seal', from: 'formdesk', to: 'seal', label: '单证导出转用印归档', kind: 'workflow' },
  { id: 'edge-buttercheck-formdesk', from: 'buttercheck', to: 'formdesk', label: '交货单证核验复核', kind: 'workflow' },
  { id: 'edge-stoka-pacta', from: 'stoka', to: 'pacta', label: '供需计划衔接履约', kind: 'workflow' },
  { id: 'edge-pacta-richer', from: 'pacta', to: 'richer', label: '履约与费用进入核算', kind: 'finance' },
  { id: 'edge-calculator-richer', from: 'calculator', to: 'richer', label: '前置测算与毛利对照', kind: 'finance' },
  { id: 'edge-expenses-richer', from: 'expenses', to: 'richer', label: '费用口径汇总核算', kind: 'finance' },
]

const CATEGORY_BY_APP_KEY = new Map<RuntimeEnabledAppKey, { key: GuideCategoryKey; label: string }>()
for (const group of groupAppSwitchOptions(TRADA_APP_SWITCH_OPTIONS)) {
  for (const option of group.options) {
    CATEGORY_BY_APP_KEY.set(option.key, { key: group.key, label: group.label })
  }
}

export const TRADA_APP_GUIDES: readonly TradaAppGuideEntry[] = RUNTIME_ENABLED_APPS.map((app) => {
  const key = app.key as RuntimeEnabledAppKey
  const spec = APP_GUIDE_SPECS[key]
  const category = CATEGORY_BY_APP_KEY.get(key)
  if (!spec || !category) {
    throw new Error(`Trada guide catalog is missing entry for runtime-enabled app: ${app.key}`)
  }
  return {
    key,
    label: app.label,
    chineseName: app.chineseName,
    href: app.publicBasePath,
    category: category.key,
    categoryLabel: category.label,
    ...spec,
  }
})

export const TRADA_APP_GUIDE_BY_KEY = new Map<RuntimeEnabledAppKey, TradaAppGuideEntry>(
  TRADA_APP_GUIDES.map((entry) => [entry.key, entry]),
)

export const TRADA_GUIDE_GROUPS = TRADA_APP_CATEGORIES.map((category) => ({
  ...category,
  apps: TRADA_APP_GUIDES.filter((entry) => entry.category === category.key),
})).filter((group) => group.apps.length > 0)

export function isGuideAppKey(value: string | null): value is RuntimeEnabledAppKey {
  return Boolean(value && TRADA_APP_GUIDE_BY_KEY.has(value as RuntimeEnabledAppKey))
}

export function getAppRelations(appKey: RuntimeEnabledAppKey) {
  return {
    upstream: TRADA_PANORAMA_EDGES.filter((edge) => edge.to === appKey),
    downstream: TRADA_PANORAMA_EDGES.filter((edge) => edge.from === appKey),
  }
}
