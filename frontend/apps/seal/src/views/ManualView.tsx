import { useMemo } from 'react'
import {
  Archive,
  FileSignature,
  GitBranch,
  Inbox,
  LayoutDashboard,
  Link2,
  ShieldAlert,
  Stamp,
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
import type { ViewKey } from '../hooks/useWorkbenchNavigation'

export interface SealManualViewProps {
  activeTab: ManualDefaultTabKey
  onTabChange: (tab: ManualDefaultTabKey) => void
  feishuOnly: boolean
  hasActiveWorkbenchCase: boolean
  canOpenDrafts: boolean
  canOpenWorkbench: boolean
  canOpenArchive: boolean
  canOpenAssets: boolean
  onNavigateView: (view: ViewKey) => void
}

const FLOW_EDGES: readonly ManualFlowEdge[] = [
  { id: 'feishu-inbox', from: 'feishu-intake', to: 'inbox', tone: 'primary' },
  { id: 'inbox-workbench', from: 'inbox', to: 'workbench', tone: 'primary' },
  { id: 'admin-workbench', from: 'admin-assets', to: 'workbench', tone: 'branch', label: '授权印章' },
  { id: 'workbench-archive', from: 'workbench', to: 'archive', tone: 'primary' },
  { id: 'archive-workbench', from: 'archive', to: 'workbench', tone: 'return', label: '近期微调重导' },
]

const FLOW_STEPS: readonly ManualStepItem[] = [
  {
    id: 'seal-step-1',
    step: '01',
    title: '绑定广荟飞书',
    detail: '首次登录从左下角个人菜单绑定本人飞书账号，审批通过后自动推入收件箱。',
  },
  {
    id: 'seal-step-2',
    step: '02',
    title: '收件箱认领任务',
    detail: '在收件箱点开待用印批次；支持转交同事处理，或对线下已盖实体章单据填原因关闭。',
  },
  {
    id: 'seal-step-3',
    step: '03',
    title: '画布核验并盖章',
    detail: '核对飞书审批指定印章，按需拖放企业印章、多页骑缝章、个人签名与日期。',
  },
  {
    id: 'seal-step-4',
    step: '04',
    title: '逐份归档并下载',
    detail: '批次多附件全部确认盖齐后正式归档，下载正式 PDF；本人近期件支持微调重导。',
  },
]

const ANATOMY_ANNOTATIONS: readonly ManualAnatomyAnnotation[] = [
  {
    id: 'batch-bar',
    zone: 1,
    title: '批次多文件切换与归档条',
    badge: '顶部操作条',
    summary: '在同一审批单的多份 PDF 附件之间切换，调节画布缩放比例，并触发正式提交与归档导出主动作。',
  },
  {
    id: 'pdf-canvas',
    zone: 2,
    title: '矢量缩放 PDF 签章画布',
    badge: '50%–200% 缩放',
    summary: '内置 40mm 真实物理印章尺寸参考框、自由角度旋转与多页骑缝章自动等分联动预览，所见即所得。',
  },
  {
    id: 'approval-tools',
    zone: 3,
    title: '飞书审批核对与签章工具栏',
    badge: '右侧面板',
    summary: '只读核对审批事由、公司主体与审批指定印章，按授权拖放企业印章、个人签名与签章日期图层。',
  },
  {
    id: 'status-dock',
    zone: 4,
    title: '漏章拦截与草稿保存坞',
    badge: '底部状态区',
    summary: '实时校验审批指定印章是否已盖齐，支持先保存当前画布草稿或完成本份附件用印后再切页。',
  },
]

const SAFETY_STEPS: readonly ManualStepItem[] = [
  {
    id: 'safety-1',
    step: '1',
    title: '核对飞书审批事由与指定章名',
    detail: '确认待盖文件与审批通过事由、印章名称完全一致，避免错盖。',
  },
  {
    id: 'safety-2',
    step: '2',
    title: '摆放主章 / 多页骑缝章 / 日期',
    detail: '参照 40mm 物理框微调位置与旋转角度，多页合同可一键布置骑缝章。',
  },
  {
    id: 'safety-3',
    step: '3',
    title: '逐份附件确认无误后归档导出',
    detail: '核验系统无漏章提示后提交归档，生成不可篡改留痕的正式盖章 PDF。',
  },
]

const RULE_CONTRASTS: readonly ManualRuleContrastItem[] = [
  {
    id: 'approval-gate',
    doTitle: '飞书用印审批通过、完成指定印章核验且盖齐要求印章后，归档导出正式 PDF',
    doDetail: '系统自动核验每份附件是否覆盖审批指定印章，确认合规后放行归档下载。',
    dontTitle: '审批未通过或漏盖审批单要求的指定印章时，系统硬性阻断导出',
    dontDetail: '缺少指定印章或印章要求待核验前，归档导出按钮保持阻断状态。',
  },
  {
    id: 'managed-stamps',
    doTitle: '企业印章与个人签名统一在 Folio「印章与签名」托管复用；线下已盖实体章可「关闭任务」销账',
    doDetail: '由管理员在 Folio 统一托管与授权复用；实体章已盖件注明原因关闭，保留审批附件记录。',
    dontTitle: '严禁私自上传未经托管的截图假章',
    dontDetail: '非受控印章无法通过审批指定章校验，也不允许绕开 Folio 资产库直接落章。',
  },
  {
    id: 'save-and-audit',
    doTitle: '切换页面前保存画布草稿，所有盖章、转交、关闭与归档操作全程不可篡改留痕',
    doDetail: '未保存离开工作台时系统会先弹出确认提示，防止摆放好的印章图层静默丢失。',
    dontTitle: '严禁绕开审批记录对无关文件夹带加盖公章',
    dontDetail: '每次用印行为均绑定审批实例与操作人留痕，严格专事专章、全程可追溯。',
  },
]

export function ManualView({
  activeTab,
  onTabChange,
  feishuOnly,
  hasActiveWorkbenchCase,
  canOpenDrafts,
  canOpenWorkbench,
  canOpenArchive,
  canOpenAssets,
  onNavigateView,
}: SealManualViewProps) {
  const columns = useMemo<readonly ManualFlowColumn[]>(() => {
    const canJumpWorkbenchDirectly = canOpenWorkbench && (!feishuOnly || hasActiveWorkbenchCase)
    const workbenchFallbackToInbox = feishuOnly && !hasActiveWorkbenchCase && canOpenDrafts
    const workbenchInteractive = canJumpWorkbenchDirectly || workbenchFallbackToInbox
    const workbenchActionLabel = canJumpWorkbenchDirectly
      ? (feishuOnly ? '回到当前任务' : '进入工作台')
      : workbenchFallbackToInbox
        ? '从收件箱点开任务'
        : '只读说明'

    return [
      {
        id: 'col-intake',
        title: '01 · 审批流入',
        nodes: [
          {
            id: 'feishu-intake',
            step: '01',
            title: '飞书审批流入',
            icon: <Link2 size={15} />,
            role: '审批前置',
            summary: '绑定本人广荟飞书账号，飞书用印审批通过后任务与附件自动推入本人收件箱。',
            artifact: '审批单与待盖文件',
            kind: 'readonly',
            actionLabel: '审批前置',
          },
        ],
      },
      {
        id: 'col-inbox',
        title: '02 · 认领与托管',
        nodes: [
          {
            id: 'inbox',
            step: '02',
            title: feishuOnly ? '收件箱' : '草稿箱 / 收件箱',
            icon: <Inbox size={15} />,
            role: '待办认领',
            summary: '认领待盖章用印批次；支持转交同事，线下已盖实体章件可填原因关闭。',
            artifact: '认领待盖批次',
            kind: canOpenDrafts ? 'interactive' : 'readonly',
            actionLabel: canOpenDrafts ? (feishuOnly ? '进入收件箱' : '进入草稿箱') : '当前无进入权限',
            onSelect: canOpenDrafts ? () => onNavigateView('drafts') : undefined,
          },
          {
            id: 'admin-assets',
            step: '05',
            title: '印章托管 & 飞书集成',
            icon: <Stamp size={15} />,
            role: '管理员配置',
            summary: '企业印章与个人签名在 Folio 统一托管授权，管理员维护广荟飞书连接与印章映射。',
            artifact: '受控电子印章库',
            kind: canOpenAssets ? 'interactive' : 'readonly',
            actionLabel: canOpenAssets ? '进入印章与签名' : '管理员配置',
            onSelect: canOpenAssets ? () => onNavigateView('assets') : undefined,
          },
        ],
      },
      {
        id: 'col-workbench',
        title: '03 · 画布签章',
        nodes: [
          {
            id: 'workbench',
            step: '03',
            title: '工作台',
            icon: <FileSignature size={15} />,
            role: '签章画布',
            summary: feishuOnly
              ? '从收件箱点开任务进入画布：核验指定印章，拖放企业印章、多页骑缝章、签名与日期后逐份归档。'
              : '核验审批指定印章，在 PDF 画布拖放企业印章、多页骑缝章、签名与日期，批次多附件逐份盖完提交归档。',
            artifact: '已盖章文件批次',
            kind: workbenchInteractive ? 'interactive' : 'readonly',
            actionLabel: workbenchActionLabel,
            onSelect: canJumpWorkbenchDirectly
              ? () => onNavigateView('workbench')
              : workbenchFallbackToInbox
                ? () => onNavigateView('drafts')
                : undefined,
          },
        ],
      },
      {
        id: 'col-archive',
        title: '04 · 正式归档',
        nodes: [
          {
            id: 'archive',
            step: '04',
            title: '用印归档',
            icon: <Archive size={15} />,
            role: '留痕导出',
            summary: '下载正式盖章 PDF 并查验用印留痕；本人近期归档件支持微调位置后重新导出。',
            artifact: '正式盖章 PDF',
            kind: canOpenArchive ? 'interactive' : 'readonly',
            actionLabel: canOpenArchive ? '进入用印归档' : '当前无进入权限',
            onSelect: canOpenArchive ? () => onNavigateView('archive') : undefined,
          },
        ],
      },
    ]
  }, [canOpenArchive, canOpenAssets, canOpenDrafts, canOpenWorkbench, feishuOnly, hasActiveWorkbenchCase, onNavigateView])

  const tabs = useMemo<readonly VisualManualTab<ManualDefaultTabKey>[]>(() => [
    {
      value: 'flow',
      label: '核心流程',
      icon: <GitBranch aria-hidden="true" size={15} />,
      content: (
        <>
          <ManualFlowDiagram
            title="广荟飞书用印审批与电子签章流程"
            columns={columns}
            edges={FLOW_EDGES}
          />
          <ManualStepStrip
            title="电子用印 4 步口诀"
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
          title="PDF 电子签章画布工作台"
          preset="split-canvas"
          canvasDecoration="seal"
          stageIds={['col-workbench']}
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
            title="安全盖章 3 步核验"
            steps={SAFETY_STEPS}
          />
          <ManualRuleContrast
            title="电子用印安全红线"
            items={RULE_CONTRASTS}
          />
        </>
      ),
    },
  ], [columns])

  return (
    <VisualManualPage
      title="操作指南"
      label="Seal 操作指南视图"
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={onTabChange}
    />
  )
}
