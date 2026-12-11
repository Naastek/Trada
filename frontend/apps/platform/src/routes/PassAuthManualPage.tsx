import { useMemo } from 'react'
import {
  Activity,
  ArrowUpRight,
  Briefcase,
  Home,
  KeyRound,
  LayoutPanelLeft,
  Link2,
  Network,
  ShieldAlert,
  ShieldCheck,
  Users,
  Workflow,
} from 'lucide-react'
import { Button } from '@trada/ui/controls'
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

export type PassAuthManualNavTarget =
  | 'account'
  | 'feishu-account'
  | 'users'
  | 'roles'
  | 'apps'
  | 'org'
  | 'audit'
  | 'feishu'

export interface PassAuthManualPageProps {
  activeTab: ManualDefaultTabKey
  isPlatformAdmin: boolean
  onTabChange: (tab: ManualDefaultTabKey) => void
  onNavigateView: (target: PassAuthManualNavTarget) => void
  onOpenWorkflow: () => void
}

const THREE_KEYS_STEPS: readonly ManualStepItem[] = [
  {
    id: 'key-1',
    step: '钥匙 1',
    icon: <KeyRound aria-hidden="true" size={14} />,
    title: '软件开通开关',
    detail: '决定能否进门打开 8 款业务软件；未开通或账号停用时系统直接拦截访问。',
  },
  {
    id: 'key-2',
    step: '钥匙 2',
    icon: <Briefcase aria-hidden="true" size={14} />,
    title: '岗位角色与细分能力',
    detail: '决定进门后能看哪些模块、能否编辑审批，以及是否可见商业条款与金额。',
  },
  {
    id: 'key-3',
    step: '钥匙 3',
    icon: <Network aria-hidden="true" size={14} />,
    title: '组织汇报树',
    detail: '决定业务单据的数据范围：仅看本人单据，还是同时查看本人及直属与多级下属团队单据。',
  },
]

const ANATOMY_ANNOTATIONS: readonly ManualAnatomyAnnotation[] = [
  {
    id: 'directory-toolbar',
    zone: 1,
    title: '顶部搜索、筛选与新建成员',
    badge: '快速定位',
    summary: '按姓名或用户名即时搜索，按系统身份与账号状态筛选成员；右侧点击「新建成员」即可创建账号并生成一次性临时密码。',
  },
  {
    id: 'directory-table',
    zone: 2,
    title: '成员目录台账',
    badge: '全局状态',
    summary: '集中展示每位成员的系统身份、跨软件岗位角色、汇报上级、已开通软件数及「待改密」安全状态，支持行内快速发起只读模拟。',
  },
  {
    id: 'member-modal',
    zone: 3,
    title: '一站式成员权限配置面板',
    badge: '三页签集中',
    summary: '点击成员打开居中大弹窗，在「软件权限」「账号与归属」「生效核查」三页签内一站式开关 8 款业务软件、原地重置临时密码并核验生效状态。',
  },
  {
    id: 'sidebar-nav',
    zone: 4,
    title: '个人中心与权限治理导航',
    badge: '双档隔离',
    summary: '全员可见「我的账号」「飞书账号」与「操作指南」；系统管理员额外解锁成员、角色、授权、汇报、诊断与飞书集成。',
  },
]

const ADMIN_FLOW_EDGES: readonly ManualFlowEdge[] = [
  { id: 'members-roles', from: 'admin-members', to: 'admin-roles', tone: 'primary' },
  { id: 'roles-org', from: 'admin-roles', to: 'admin-org', tone: 'primary' },
  { id: 'org-audit', from: 'admin-org', to: 'admin-audit', tone: 'primary' },
  { id: 'org-feishu', from: 'admin-org', to: 'admin-feishu', tone: 'branch', label: '飞书' },
]

const FLOW_TIPS: readonly ManualStepItem[] = [
  {
    id: 'tip-personal',
    step: '01',
    title: '个人安全与外观自助管理',
    detail: '员工在「我的账号」查看已开通软件、改密与管理受信设备，在侧栏左下角随时切换深浅外观与 4 套主题色。',
  },
  {
    id: 'tip-impersonation',
    step: '02',
    title: '安全排查优先用只读模拟',
    detail: '系统管理员在「成员目录」点击「只读模拟」即可按目标成员视角核验 8 款业务软件权限，全站自动拒写。',
  },
  {
    id: 'tip-coverage',
    step: '03',
    title: '统一通行证覆盖 8 款业务软件',
    detail: 'PassAuth 与 8 款业务软件共同构成全站 9 款运行应用，开通开关、岗位模板与汇报树调整后即时生效。',
  },
]

const RULE_ITEMS: readonly ManualRuleContrastItem[] = [
  {
    id: 'feishu-and-isolation',
    doTitle: '个人飞书自助绑定，企业连接由管理员维护',
    doDetail: '员工本人在「飞书账号」绑定个人广荟飞书；系统管理员在「飞书集成」维护企业飞书连接（仅服务用印 Seal 与报销 Expenses）。',
    dontTitle: '在 PassAuth 存储或越权修改子软件业务台账',
    dontDetail: 'PassAuth 仅管理通行证、8 款软件开关、岗位模板与汇报树，绝不存储或改写子软件业务单据。',
  },
  {
    id: 'readonly-preview',
    doTitle: '管理员排查员工权限统一使用「只读模拟」',
    doDetail: '开启后全站顶部常亮只读横幅，后端硬性拦截一切写操作并屏蔽飞书与密码等账号机密接口。',
    dontTitle: '索要员工个人密码代登录操作业务单据',
    dontDetail: '严禁向员工索要密码或共享账号代办业务，确保所有审批记录与操作日志精确追溯至真实本人。',
  },
  {
    id: 'temp-password-gate',
    doTitle: '发放一次性临时密码由本人首次登录立即改密',
    doDetail: '新建账号或重置密码后交付一次性临时密码，员工首次登录强制修改为个人密码后方可激活通行证。',
    dontTitle: '让「待改密」或「已停用」账号进入业务软件',
    dontDetail: '处于「待改密」或「已停用」状态的账号会被系统自动阻断，无法打开任何已开通的业务软件。',
  },
]

export function PassAuthManualPage({
  activeTab,
  isPlatformAdmin,
  onTabChange,
  onNavigateView,
  onOpenWorkflow,
}: PassAuthManualPageProps) {
  const personalColumns = useMemo<readonly ManualFlowColumn[]>(
    () => [
      {
        id: 'personal-step-1',
        title: '第一步：激活',
        nodes: [
          {
            id: 'personal-login',
            step: '01',
            title: '登录与首次改密',
            icon: <ShieldCheck aria-hidden="true" size={14} />,
            role: '安全准入',
            summary: '首次使用管理员发放的一次性临时密码登录后，须强制修改个人密码方可进入业务软件。',
            artifact: '一次性临时密码',
            kind: 'readonly',
            actionLabel: '首次登录触发',
          },
        ],
      },
      {
        id: 'personal-step-2',
        title: '第二步：账号',
        nodes: [
          {
            id: 'personal-account',
            step: '02',
            title: '我的账号',
            icon: <Home aria-hidden="true" size={14} />,
            role: '全员自助',
            summary: '查看已开通软件清单、修改登录密码、管理受信登录设备，并在左下角切换深浅外观与 4 套主题色。',
            artifact: '软件清单 / 设备',
            kind: 'interactive',
            actionLabel: '前往我的账号',
            onSelect: () => onNavigateView('account'),
          },
        ],
      },
      {
        id: 'personal-step-3',
        title: '第三步：飞书',
        nodes: [
          {
            id: 'personal-feishu',
            step: '03',
            title: '飞书账号',
            icon: <Link2 aria-hidden="true" size={14} />,
            role: '全员自助',
            summary: '自助绑定本人广荟飞书账号，打通用印（Seal）与报销（Expenses）的飞书审批联动。',
            artifact: '广荟飞书绑定',
            kind: 'interactive',
            actionLabel: '前往飞书账号',
            onSelect: () => onNavigateView('feishu-account'),
          },
        ],
      },
    ],
    [onNavigateView],
  )

  const adminColumns = useMemo<readonly ManualFlowColumn[]>(
    () => {
      const nodeKind = isPlatformAdmin ? 'interactive' : 'readonly'
      const action = (label: string) => (isPlatformAdmin ? label : '系统管理员')
      return [
        {
          id: 'admin-step-4',
          title: '建号与开闸',
          nodes: [
            {
              id: 'admin-members',
              step: '04',
              title: '成员目录',
              icon: <Users aria-hidden="true" size={14} />,
              role: '系统管理员',
              summary: '居中大弹窗一站式创建账号、发放一次性临时密码，并按人开关 8 款业务软件访问权。',
              artifact: '8 款软件开关',
              kind: nodeKind,
              actionLabel: action('前往成员目录'),
              onSelect: isPlatformAdmin ? () => onNavigateView('users') : undefined,
            },
          ],
        },
        {
          id: 'admin-step-5',
          title: '岗位模板',
          nodes: [
            {
              id: 'admin-roles',
              step: '05',
              title: '人员角色',
              icon: <Briefcase aria-hidden="true" size={14} />,
              role: '系统管理员',
              summary: '配置跨软件岗位权限模板，批量同步标准岗位能力，避免逐人零散勾选。',
              artifact: '跨软件岗位模板',
              kind: nodeKind,
              actionLabel: action('前往人员角色'),
              onSelect: isPlatformAdmin ? () => onNavigateView('roles') : undefined,
            },
          ],
        },
        {
          id: 'admin-step-6',
          title: '团队范围',
          nodes: [
            {
              id: 'admin-org',
              step: '06',
              title: '组织汇报',
              icon: <Network aria-hidden="true" size={14} />,
              role: '系统管理员',
              summary: '维护上下级汇报树，决定业务软件中主管可见的本人及直属与多级下属团队单据范围。',
              artifact: '上下级汇报树',
              kind: nodeKind,
              actionLabel: action('前往组织汇报'),
              onSelect: isPlatformAdmin ? () => onNavigateView('org') : undefined,
            },
          ],
        },
        {
          id: 'admin-step-7',
          title: '排查与集成',
          nodes: [
            {
              id: 'admin-audit',
              step: '07',
              title: '登录与诊断 / 只读模拟',
              icon: <Activity aria-hidden="true" size={14} />,
              role: '系统管理员',
              summary: '查看成员登录记录与模块连通状态，配合「成员目录」只读模拟安全排查成员视角。',
              artifact: '登录审计 / 连通检查',
              kind: nodeKind,
              actionLabel: action('前往登录与诊断'),
              onSelect: isPlatformAdmin ? () => onNavigateView('audit') : undefined,
            },
            {
              id: 'admin-feishu',
              step: '08',
              title: '飞书集成',
              icon: <Link2 aria-hidden="true" size={14} />,
              role: '系统管理员',
              summary: '维护企业广荟飞书应用连接与审批回调状态，仅服务用印 Seal 与报销 Expenses。',
              artifact: '企业飞书连接',
              kind: nodeKind,
              actionLabel: action('前往飞书集成'),
              onSelect: isPlatformAdmin ? () => onNavigateView('feishu') : undefined,
            },
          ],
        },
      ]
    },
    [isPlatformAdmin, onNavigateView],
  )

  const tabs = useMemo<readonly VisualManualTab<ManualDefaultTabKey>[]>(
    () => [
      {
        value: 'flow',
        label: '核心流程',
        icon: <Workflow aria-hidden="true" size={14} />,
        content: (
          <>
            <ManualFlowDiagram
              title="全员个人轨：登录、我的账号与飞书绑定"
              ariaLabel="PassAuth 全员个人使用流程图"
              columns={personalColumns}
            />
            <ManualFlowDiagram
              title={isPlatformAdmin
                ? '系统管理员治理轨：建号、授权、汇报树与排查'
                : '系统管理员治理轨（仅系统管理员可操作）'}
              ariaLabel="PassAuth 系统管理员治理流程图"
              columns={adminColumns}
              edges={ADMIN_FLOW_EDGES}
              showLegend={false}
            />
            <ManualStepStrip
              title="高频实操口诀"
              ariaLabel="PassAuth 实操口诀"
              steps={FLOW_TIPS}
            />
          </>
        ),
      },
      {
        value: 'anatomy',
        label: '界面图解',
        icon: <LayoutPanelLeft aria-hidden="true" size={14} />,
        content: (
          <>
            <ManualStepStrip
              title="全站三把权限钥匙生效机制"
              ariaLabel="全站三把权限钥匙生效机制"
              steps={THREE_KEYS_STEPS}
            />
            <ManualUiAnatomy
              preset="table-drawer"
              title="成员目录与一站式权限配置"
              ariaLabel="PassAuth 成员目录与权限配置解剖图"
              annotations={ANATOMY_ANNOTATIONS}
            />
          </>
        ),
      },
      {
        value: 'rules',
        label: '规则与红线',
        icon: <ShieldAlert aria-hidden="true" size={14} />,
        content: (
          <ManualRuleContrast
            title="账号安全、飞书边界与只读模拟红线"
            ariaLabel="PassAuth 规则与红线对比"
            items={RULE_ITEMS}
          />
        ),
      },
    ],
    [adminColumns, isPlatformAdmin, personalColumns],
  )

  return (
    <VisualManualPage<ManualDefaultTabKey>
      title="操作指南"
      label="PassAuth 操作指南视图"
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={onTabChange}
      headerActions={
        <Button
          variant="secondary"
          icon={<Workflow aria-hidden="true" size={14} />}
          onClick={onOpenWorkflow}
        >
          <span>全景工作流 (Flow)</span>
          <ArrowUpRight aria-hidden="true" size={14} />
        </Button>
      }
    />
  )
}
