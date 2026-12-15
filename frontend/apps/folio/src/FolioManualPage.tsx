import { useMemo } from 'react'
import {
  ArrowUpRight,
  Building2,
  FileCheck2,
  GitBranch,
  History,
  LayoutDashboard,
  Package,
  ShieldAlert,
  Stamp,
  UsersRound,
  Warehouse,
} from 'lucide-react'
import { TRADA_PUBLIC_ROOT_WITH_SLASH } from '@trada/shared/runtimeTopology'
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

export interface FolioManualPageProps {
  activeTab: ManualDefaultTabKey
  onTabChange: (tab: ManualDefaultTabKey) => void
  availableCatalogKeys: readonly string[]
  canViewHistory: boolean
  canViewTasks: boolean
  onNavigateView: (view: string) => void
}

const FLOW_EDGES: readonly ManualFlowEdge[] = [
  { id: 'groups-entities', from: 'groups', to: 'entities', tone: 'primary' },
  { id: 'groups-locations', from: 'groups', to: 'locations', tone: 'branch', label: '归属集团' },
  { id: 'entities-signing', from: 'entities', to: 'signing-assets', tone: 'primary' },
  { id: 'entities-contracts', from: 'entities', to: 'contracts', tone: 'primary' },
  { id: 'products-contracts', from: 'products', to: 'contracts', tone: 'primary' },
  { id: 'locations-governance', from: 'locations', to: 'governance', tone: 'branch' },
  { id: 'contracts-governance', from: 'contracts', to: 'governance', tone: 'branch' },
]

const FLOW_STEPS: readonly ManualStepItem[] = [
  {
    id: 'step-group',
    step: '01',
    title: '建立往来集团',
    detail: '按商业集团建立汇总归总层，方便跨主体聚合看板与资金统计。',
  },
  {
    id: 'step-entity',
    step: '02',
    title: '完善主体与角色',
    detail: '录入真实工商法人、税号及我方/客户/供应商角色，供应商必选细分类型。',
  },
  {
    id: 'step-product-location',
    step: '03',
    title: '核准产品与地点',
    detail: '产品填清标准全名与包装净含量；物理库存仓与客户收货地点分账录入。',
  },
  {
    id: 'step-assets-audit',
    step: '04',
    title: '托管印章并查留痕',
    detail: '在印章与签名统一托管电子章，并通过变更记录与待处理事项闭环核对。',
  },
]

const ANATOMY_ANNOTATIONS: readonly ManualAnatomyAnnotation[] = [
  {
    id: 'toolbar',
    zone: 1,
    title: '单行筛选与新建操作区',
    badge: '顶部工具栏',
    summary: '顶部单行搜索叠加资料状态「启用 / 归档 / 已删除」筛选，右侧保留唯一新建主按钮，状态筛选不下沉多级页签。',
  },
  {
    id: 'table',
    zone: 2,
    title: '高密度主数据台账表',
    badge: '核心列表',
    summary: '支持跨列排序与冻结首列；产品净含量按「数值 + 空格 + 单位」原样呈现，未填项一律显示「—」绝不补零。',
  },
  {
    id: 'drawer',
    zone: 3,
    title: '四页签关联详情弹窗',
    badge: '一站式收口',
    summary: '点开主体或合同即可在「资料详情 / 联系人 / 印章 / 变更记录」四页签内集中维护关联资产并防未保存误离。',
  },
  {
    id: 'nav',
    zone: 4,
    title: '资料目录与治理托盘',
    badge: '左侧导航',
    summary: '集中切换往来集团、主体、产品、地点、合同及印章与签名、变更记录、待处理事项，底部同步坞实时反馈同步状态。',
  },
]

const GROUP_ENTITY_TIERS: readonly ManualStepItem[] = [
  {
    id: 'tier-group',
    step: '1',
    title: '往来集团',
    detail: '仅作业务汇总与看板归拢层，无税号、不可直接作为签约方。',
  },
  {
    id: 'tier-entity',
    step: '2',
    title: '往来主体 / 我方主体',
    detail: '真实工商法人，具备税号、银行账户、联系人与印章，是唯一合法签约方。',
  },
  {
    id: 'tier-role',
    step: '3',
    title: '角色与供应商细分',
    detail: '可多选我方、客户或供应商；勾选供应商时必选货品、物流或仓储细分。',
  },
]

const RULE_CONTRASTS: readonly ManualRuleContrastItem[] = [
  {
    id: 'location-isolation',
    doTitle: '物理存货仓建为「库存仓」，客户收货地址建为「客户地点」',
    doDetail: '我方及三方存货仓库独立建档进入仓储矩阵，客户收货点专供发运单据引用。',
    dontTitle: '严禁把客户收货地点与物理库存仓混建混用',
    dontDetail: '客户地点绝不进入库存矩阵，避免在途发运地址污染真实仓库库存台账。',
  },
  {
    id: 'archive-vs-delete',
    doTitle: '已被业务引用的旧资料停用时设为「归档」；未引用误删合同 30 天内可恢复',
    doDetail: '归档可保留完整历史快照；误删未引用合同可在「已删除」筛选视图中 30 天内一键恢复。',
    dontTitle: '已有子合同、活跃订单或财务锁定的记录严禁删除',
    dontDetail: '系统会联动下游合同、履约与财务红线硬性拦截删除，保护全站历史账实一致。',
  },
  {
    id: 'sku-packaging-lock',
    doTitle: '产品已被计划引用后如需新规格，请新建一条产品规格记录',
    doDetail: '保留旧规格历史换算口径不动，用新规格承接后续采购、发运与库存核算。',
    dontTitle: '严禁直接覆盖改写已被引用的包装净含量与换算基准',
    dontDetail: '已被 Stoka 计划引用的包装规格字段自动锁定，避免历史吨数与件数换算漂移。',
  },
]

export function FolioManualPage({
  activeTab,
  onTabChange,
  availableCatalogKeys,
  canViewHistory,
  canViewTasks,
  onNavigateView,
}: FolioManualPageProps) {
  const catalogSet = useMemo(() => new Set(availableCatalogKeys), [availableCatalogKeys])

  const columns = useMemo<readonly ManualFlowColumn[]>(() => {
    const canOpenCatalog = (key: string) => catalogSet.has(key)
    const governanceTarget = canViewHistory ? 'history' : canViewTasks ? 'tasks' : null
    const governanceAction = canViewHistory ? '前往变更记录' : canViewTasks ? '前往待处理事项' : '只读说明'

    return [
      {
        id: 'col-group',
        title: '01 · 归总层级',
        nodes: [
          {
            id: 'groups',
            step: '01',
            title: '往来集团',
            icon: <UsersRound size={15} />,
            role: '归总层',
            summary: '建立客户与供应商集团管理归总层，供跨主体看板汇总分析。',
            artifact: '集团汇总口径',
            kind: canOpenCatalog('groups') ? 'interactive' : 'readonly',
            actionLabel: canOpenCatalog('groups') ? '进入往来集团' : '当前未开放',
            onSelect: canOpenCatalog('groups') ? () => onNavigateView('groups') : undefined,
          },
        ],
      },
      {
        id: 'col-master',
        title: '02 · 三大核心主档',
        nodes: [
          {
            id: 'entities',
            step: '02',
            title: '主体',
            icon: <Building2 size={15} />,
            role: '签约法人',
            summary: '维护我方/客户/供应商法人及货品/物流/仓储细分，内嵌联系人与印章。',
            artifact: '唯一签约主体',
            kind: canOpenCatalog('entities') ? 'interactive' : 'readonly',
            actionLabel: canOpenCatalog('entities') ? '进入主体' : '当前未开放',
            onSelect: canOpenCatalog('entities') ? () => onNavigateView('entities') : undefined,
          },
          {
            id: 'products',
            step: '03',
            title: '产品',
            icon: <Package size={15} />,
            role: '商品规格',
            summary: '维护标准全名、净含量与包装单位，统一全站计量换算。',
            artifact: '标准包装规格',
            kind: canOpenCatalog('products') ? 'interactive' : 'readonly',
            actionLabel: canOpenCatalog('products') ? '进入产品' : '当前未开放',
            onSelect: canOpenCatalog('products') ? () => onNavigateView('products') : undefined,
          },
          {
            id: 'locations',
            step: '04',
            title: '地点',
            icon: <Warehouse size={15} />,
            role: '仓点隔离',
            summary: '严格区分物理「库存仓」与「客户地点」，供库存矩阵与发运分账引用。',
            artifact: '库存仓 / 客户点',
            kind: canOpenCatalog('locations') ? 'interactive' : 'readonly',
            actionLabel: canOpenCatalog('locations') ? '进入地点' : '当前未开放',
            onSelect: canOpenCatalog('locations') ? () => onNavigateView('locations') : undefined,
          },
        ],
      },
      {
        id: 'col-downstream',
        title: '03 · 资产沉淀与治理',
        nodes: [
          {
            id: 'signing-assets',
            step: '05',
            title: '印章与签名',
            icon: <Stamp size={15} />,
            role: '跨站复用',
            summary: '统一托管企业电子章与个人签名，供 Seal 用印与 Pacta 履约安全复用。',
            artifact: '受控签章资产',
            kind: 'interactive',
            actionLabel: '进入印章与签名',
            onSelect: () => onNavigateView('signing-assets'),
          },
          {
            id: 'contracts',
            step: '06',
            title: '合同',
            icon: <FileCheck2 size={15} />,
            role: '底层档案',
            summary: '维护全站底层合同主档、原件归档与 30 天回收站恢复。',
            artifact: '全站合同主档',
            kind: canOpenCatalog('contracts') ? 'interactive' : 'readonly',
            actionLabel: canOpenCatalog('contracts') ? '进入合同' : '当前未开放',
            onSelect: canOpenCatalog('contracts') ? () => onNavigateView('contracts') : undefined,
          },
          {
            id: 'governance',
            step: '07',
            title: '变更记录 / 待处理事项',
            icon: <History size={15} />,
            role: '审计治理',
            summary: '核查全站主数据每次修改留痕，及时清理待同步、待确认与待补齐事项。',
            artifact: '变更留痕闭环',
            kind: governanceTarget ? 'interactive' : 'readonly',
            actionLabel: governanceAction,
            onSelect: governanceTarget ? () => onNavigateView(governanceTarget) : undefined,
          },
        ],
      },
    ]
  }, [catalogSet, canViewHistory, canViewTasks, onNavigateView])

  const tabs = useMemo<readonly VisualManualTab<ManualDefaultTabKey>[]>(() => [
    {
      value: 'flow',
      label: '核心流程',
      icon: <GitBranch aria-hidden="true" size={15} />,
      content: (
        <>
          <ManualFlowDiagram
            title="主数据建档与下游复用流向"
            columns={columns}
            edges={FLOW_EDGES}
          />
          <ManualStepStrip
            title="主数据维护 4 步口诀"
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
          title="主数据台账与四页签详情弹窗"
          preset="table-drawer"
          stageIds={['col-group', 'col-master', 'col-downstream']}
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
            title="「集团 vs 主体」两层分工"
            steps={GROUP_ENTITY_TIERS}
          />
          <ManualRuleContrast
            title="主数据口径与安全红线"
            items={RULE_CONTRASTS}
          />
        </>
      ),
    },
  ], [columns])

  return (
    <VisualManualPage
      title="操作指南"
      label="Folio 操作指南视图"
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={onTabChange}
      headerActions={(
        <ButtonLink
          variant="secondary"
          href={`${TRADA_PUBLIC_ROOT_WITH_SLASH}?view=workflow&from=folio`}
        >
          <span>全景工作流 (Flow)</span>
          <ArrowUpRight aria-hidden="true" size={14} />
        </ButtonLink>
      )}
    />
  )
}
