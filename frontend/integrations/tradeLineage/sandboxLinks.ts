import { TRADA_DEPLOY_BASE_PATHS, TRADA_PUBLIC_ROOT_WITH_SLASH } from '@trada/shared/runtimeTopology'
import type {
  LineageWorkspaceAction,
  SandboxModuleKey,
  SandboxSourceApp,
  SandboxTopicId,
} from './types'

export const SANDBOX_DISPLAY_NAME = '业财规则沙盘'

export const VALID_SANDBOX_TOPICS: readonly SandboxTopicId[] = [
  'overview',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
] as const

export const VALID_SANDBOX_SOURCES: readonly SandboxSourceApp[] = [
  'overview',
  'pacta',
  'richer',
  'folio',
  'stoka',
] as const

export const ALL_SANDBOX_MODULES: readonly SandboxModuleKey[] = [
  'folio',
  'pacta',
  'richer',
  'formdesk',
  'stoka',
] as const

export function isSandboxTopicId(value: string | null | undefined): value is SandboxTopicId {
  return Boolean(value && VALID_SANDBOX_TOPICS.includes(value as SandboxTopicId))
}

export function normalizeSandboxTopicId(value: string | null | undefined): SandboxTopicId {
  return isSandboxTopicId(value) ? value : 'overview'
}

export function isSandboxSourceApp(value: string | null | undefined): value is SandboxSourceApp {
  return Boolean(value && VALID_SANDBOX_SOURCES.includes(value as SandboxSourceApp))
}

export function normalizeSandboxSourceApp(value: string | null | undefined): SandboxSourceApp | null {
  return isSandboxSourceApp(value) ? value : null
}

export function buildSandboxHref(
  topic: SandboxTopicId = 'overview',
  options?: { from?: SandboxSourceApp | null },
): string {
  const params = new URLSearchParams()
  params.set('mode', 'sandbox')
  params.set('topic', normalizeSandboxTopicId(topic))
  const safeFrom = normalizeSandboxSourceApp(options?.from)
  if (safeFrom && safeFrom !== 'overview') {
    params.set('from', safeFrom)
  }
  return `${TRADA_PUBLIC_ROOT_WITH_SLASH}?${params.toString()}`
}

export interface SandboxReturnTarget {
  label: string
  href: string
  source: SandboxSourceApp
  isExternalApp: boolean
}

export function resolveSandboxReturnTarget(from?: SandboxSourceApp | null): SandboxReturnTarget {
  switch (normalizeSandboxSourceApp(from)) {
    case 'pacta':
      return {
        label: '返回 Pacta',
        href: TRADA_DEPLOY_BASE_PATHS.pacta,
        source: 'pacta',
        isExternalApp: true,
      }
    case 'richer':
      return {
        label: '返回 Richer',
        href: TRADA_DEPLOY_BASE_PATHS.richer,
        source: 'richer',
        isExternalApp: true,
      }
    case 'folio':
      return {
        label: '返回 Folio',
        href: TRADA_DEPLOY_BASE_PATHS.folio,
        source: 'folio',
        isExternalApp: true,
      }
    case 'stoka':
      return {
        label: '返回 Stoka',
        href: TRADA_DEPLOY_BASE_PATHS.stoka,
        source: 'stoka',
        isExternalApp: true,
      }
    default:
      return {
        label: '返回所有应用',
        href: TRADA_PUBLIC_ROOT_WITH_SLASH,
        source: 'overview',
        isExternalApp: false,
      }
  }
}

export type ResolvedWorkspaceAction =
  | {
      kind: 'link'
      label: string
      href: string
      app: SandboxModuleKey
      isCurrentApp: boolean
      isFallback: boolean
    }
  | {
      kind: 'readonly'
      label: string
      app: SandboxModuleKey
      ownerNote: string
    }

const MODULE_OWNER_NOTE: Record<SandboxModuleKey, string> = {
  folio: '由资料管理员在 Folio 共同资料维护',
  pacta: '由业务/供应链团队在 Pacta 合同履约处理',
  richer: '由财务团队在 Richer 财务台处理',
  formdesk: '由制单人员在 FormDesk 制单处理',
  stoka: '由计划团队在 Stoka 计划台处理',
}

export function resolveWorkspaceActions(
  actions: readonly LineageWorkspaceAction[],
  authorizedApps?: ReadonlySet<SandboxModuleKey> | null,
  currentApp?: SandboxSourceApp | null,
): ResolvedWorkspaceAction[] {
  const effectiveAuth = authorizedApps ?? new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)
  const seenHrefs = new Set<string>()
  const resolved: ResolvedWorkspaceAction[] = []

  for (const action of actions) {
    if (effectiveAuth.has(action.app)) {
      if (seenHrefs.has(action.href)) continue
      seenHrefs.add(action.href)
      resolved.push({
        kind: 'link',
        label: action.label,
        href: action.href,
        app: action.app,
        isCurrentApp: Boolean(currentApp && currentApp !== 'overview' && currentApp === action.app),
        isFallback: false,
      })
      continue
    }

    if (action.app === 'folio' && action.fallbackPactaHref && effectiveAuth.has('pacta')) {
      if (seenHrefs.has(action.fallbackPactaHref)) continue
      seenHrefs.add(action.fallbackPactaHref)
      resolved.push({
        kind: 'link',
        label: action.fallbackPactaLabel ?? action.label.replace('Folio', 'Pacta 共同资料'),
        href: action.fallbackPactaHref,
        app: 'pacta',
        isCurrentApp: currentApp === 'pacta',
        isFallback: true,
      })
      continue
    }

    if (action.app === 'folio' && action.fallbackRicherHref && effectiveAuth.has('richer')) {
      if (seenHrefs.has(action.fallbackRicherHref)) continue
      seenHrefs.add(action.fallbackRicherHref)
      resolved.push({
        kind: 'link',
        label: action.fallbackRicherLabel ?? action.label.replace('Folio', 'Richer 共同资料'),
        href: action.fallbackRicherHref,
        app: 'richer',
        isCurrentApp: currentApp === 'richer',
        isFallback: true,
      })
      continue
    }

    resolved.push({
      kind: 'readonly',
      label: action.label,
      app: action.app,
      ownerNote: MODULE_OWNER_NOTE[action.app],
    })
  }

  return resolved
}

export const SANDBOX_TOPIC_META: ReadonlyArray<{
  id: SandboxTopicId
  shortLabel: string
  title: string
  subtitle: string
}> = [
  {
    id: 'overview',
    shortLabel: '全局总览',
    title: '从建档、发运到对账算毛利的全链路规则图',
    subtitle: '点击任一环节卡片查看人话规则、上下游关系与工作区入口',
  },
  {
    id: '1',
    shortLabel: '① 合同与额度',
    title: '① 合同额度怎么扣？补充协议与跨合同顺延规则',
    subtitle: '框架合同禁直提、增量与调价协议区分、整箱顺延拆分与备库出货口径',
  },
  {
    id: '2',
    shortLabel: '② 履约与签收',
    title: '② 发运、少收退货与途损，采购和销售额度怎么变？',
    subtitle: '历史单据冻结保护、好货退回 vs 途损扣款解耦计算、作废撤单保护',
  },
  {
    id: '3',
    shortLabel: '③ 同车费用',
    title: '③ 同车混装运费怎么分摊？跨月调账怎么不改上月报表？',
    subtitle: '先切表外拼车、按实收吨位精确到分、跨月用差额追平不倒流',
  },
  {
    id: '4',
    shortLabel: '④ 交票协同',
    title: '④ 业务零金额交票，财务怎么拆挂与防红冲倒挂？',
    subtitle: '业务端只看票头状态、财务按未票余额多对多拆挂、已收款托底防红冲穿仓',
  },
  {
    id: '5',
    shortLabel: '⑤ 对账与锁账',
    title: '⑤ 对账确认与收款后，为什么业务不能改单但能补签收单？',
    subtitle: '跨合同打包对账、防超收封顶、5 类财务锁实时保护历史单据',
  },
  {
    id: '6',
    shortLabel: '⑥ 毛利核算',
    title: '⑥ 签约、履约、核实三层毛利怎么算？缺价与异币怎么处理？',
    subtitle: '单笔运费与合同杂费严格隔离防双计、异币单独分列、缺单价/未锁汇显示 —',
  },
] as const
