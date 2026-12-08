import { TRADA_DEPLOY_BASE_PATHS, TRADA_PUBLIC_ROOT_WITH_SLASH } from '@trada/shared/runtimeTopology'
import type {
  DataStreamId,
  FlowNodeId,
  LineageWorkspaceAction,
  SandboxModuleKey,
  SandboxSourceApp,
  SandboxTopicId,
  WorkflowRoleLens,
  WorkflowStreamFilter,
} from './types'

export const WORKFLOW_DATAFLOW_DISPLAY_NAME = '工作流与数据流'
/** 兼容内部引用别名，统一指向正式名称「工作流与数据流」 */
export const SANDBOX_DISPLAY_NAME = WORKFLOW_DATAFLOW_DISPLAY_NAME

export const VALID_FLOW_NODE_IDS: readonly FlowNodeId[] = [
  'N1',
  'N2',
  'N3',
  'N4',
  'N5',
  'N6',
  'N7',
  'N8',
  'N9',
  'N10',
  'N11',
  'N12',
] as const

export const VALID_ROLE_LENSES: readonly WorkflowRoleLens[] = [
  'all',
  'sales',
  'supply',
  'logistics',
  'finance',
] as const

export const VALID_DATA_STREAMS: readonly DataStreamId[] = [
  'goods_quota',
  'docs_invoice',
  'cost_alloc',
  'settlement_lock',
  'margin',
] as const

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
  'formdesk',
  'calculator',
  'seal',
] as const

export const ALL_SANDBOX_MODULES: readonly SandboxModuleKey[] = [
  'folio',
  'stoka',
  'calculator',
  'seal',
  'pacta',
  'formdesk',
  'richer',
] as const

export function isFlowNodeId(value: string | null | undefined): value is FlowNodeId {
  return Boolean(value && VALID_FLOW_NODE_IDS.includes(value as FlowNodeId))
}

export function normalizeFlowNodeId(value: string | null | undefined): FlowNodeId | null {
  return isFlowNodeId(value) ? value : null
}

export function isWorkflowRoleLens(value: string | null | undefined): value is WorkflowRoleLens {
  return Boolean(value && VALID_ROLE_LENSES.includes(value as WorkflowRoleLens))
}

export function normalizeWorkflowRoleLens(value: string | null | undefined): WorkflowRoleLens {
  return isWorkflowRoleLens(value) ? value : 'all'
}

export function isWorkflowStreamFilter(value: string | null | undefined): value is WorkflowStreamFilter {
  return value === 'all' || Boolean(value && VALID_DATA_STREAMS.includes(value as DataStreamId))
}

export function normalizeWorkflowStreamFilter(value: string | null | undefined): WorkflowStreamFilter {
  return isWorkflowStreamFilter(value) ? value : 'all'
}

export function isSandboxTopicId(value: string | null | undefined): value is SandboxTopicId {
  return Boolean(value && VALID_SANDBOX_TOPICS.includes(value as SandboxTopicId))
}

export function normalizeSandboxTopicId(value: string | null | undefined): SandboxTopicId {
  return isSandboxTopicId(value) ? value : 'overview'
}

export function legacyTopicToNodeId(topic: string | null | undefined): FlowNodeId | null {
  switch (topic) {
    case '1':
      return 'N4'
    case '2':
      return 'N7'
    case '3':
      return 'N8'
    case '4':
      return 'N10'
    case '5':
      return 'N11'
    case '6':
      return 'N12'
    default:
      return null
  }
}

export function isSandboxSourceApp(value: string | null | undefined): value is SandboxSourceApp {
  return Boolean(value && VALID_SANDBOX_SOURCES.includes(value as SandboxSourceApp))
}

export function normalizeSandboxSourceApp(value: string | null | undefined): SandboxSourceApp | null {
  return isSandboxSourceApp(value) ? value : null
}

export function isWorkflowDataflowSearch(search: string): boolean {
  const params = new URLSearchParams(search)
  return params.get('view') === 'workflow' || params.get('mode') === 'sandbox'
}

export function buildWorkflowDataflowHref(options?: {
  lens?: WorkflowRoleLens | null
  stream?: WorkflowStreamFilter | null
  node?: FlowNodeId | null
  from?: SandboxSourceApp | null
}): string {
  const params = new URLSearchParams()
  params.set('view', 'workflow')
  const safeLens = normalizeWorkflowRoleLens(options?.lens)
  if (safeLens !== 'all') params.set('lens', safeLens)
  const safeStream = normalizeWorkflowStreamFilter(options?.stream)
  if (safeStream !== 'all') params.set('stream', safeStream)
  const safeNode = normalizeFlowNodeId(options?.node)
  if (safeNode) params.set('node', safeNode)
  const safeFrom = normalizeSandboxSourceApp(options?.from)
  if (safeFrom && safeFrom !== 'overview') {
    params.set('from', safeFrom)
  }
  return `${TRADA_PUBLIC_ROOT_WITH_SLASH}?${params.toString()}`
}

/** 兼容旧调用，直接构建正式 `/trada/?view=workflow` 路由 */
export function buildSandboxHref(
  topic: SandboxTopicId = 'overview',
  options?: { from?: SandboxSourceApp | null },
): string {
  return buildWorkflowDataflowHref({
    node: legacyTopicToNodeId(topic),
    from: options?.from ?? null,
  })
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
    case 'formdesk':
      return {
        label: '返回 FormDesk',
        href: TRADA_DEPLOY_BASE_PATHS.formdesk,
        source: 'formdesk',
        isExternalApp: true,
      }
    case 'calculator':
      return {
        label: '返回 Calculator',
        href: TRADA_DEPLOY_BASE_PATHS.calculator,
        source: 'calculator',
        isExternalApp: true,
      }
    case 'seal':
      return {
        label: '返回 Seal',
        href: TRADA_DEPLOY_BASE_PATHS.seal,
        source: 'seal',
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
  stoka: '由计划与供应链团队在 Stoka 维护',
  calculator: '由业务员在 Calculator 报价测算',
  seal: '由业务员在 Seal 发起审批用印',
  pacta: '由业务/供应链团队在 Pacta 合同履约处理',
  formdesk: '由制单人员在 FormDesk 排版导出',
  richer: '由财务团队在 Richer 财务台处理',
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
