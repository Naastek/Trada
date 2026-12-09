import { TRADA_DEPLOY_BASE_PATHS, TRADA_PUBLIC_ROOT_WITH_SLASH } from '@trada/shared/runtimeTopology'
import type {
  EngineNodeKey,
  FlowNodeId,
  LineageWorkspaceAction,
  SandboxModuleKey,
  SandboxSourceApp,
  SandboxTopicId,
  WorkflowId,
  WorkflowRoleLens,
} from './types'

export const WORKFLOW_DATAFLOW_DISPLAY_NAME = '工作流'
export const WORKFLOW_DATAFLOW_ENGLISH_NAME = 'Flow'
/** 兼容内部引用别名，统一指向正式名称「工作流（Flow）」 */
export const SANDBOX_DISPLAY_NAME = WORKFLOW_DATAFLOW_DISPLAY_NAME

export const VALID_WORKFLOW_IDS: readonly WorkflowId[] = [
  'global',
  'plan_supply',
  'contract_alloc',
  'dispatch_receipt',
  'cost_alloc',
  'invoice_settle_margin',
] as const

export const WORKFLOW_NODE_IDS_BY_FLOW: Record<WorkflowId, readonly FlowNodeId[]> = {
  global: ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11'],
  plan_supply: ['P1', 'P2', 'P3', 'P4', 'P5'],
  contract_alloc: ['C0', 'C1', 'C2', 'C3', 'C4'],
  dispatch_receipt: ['D0', 'D1', 'D2', 'D3', 'D4'],
  cost_alloc: ['E1', 'E2', 'E3', 'E4', 'E5'],
  invoice_settle_margin: ['F0', 'F1', 'F2', 'F3', 'F4', 'F5'],
}

export const VALID_FLOW_NODE_IDS: readonly FlowNodeId[] = [
  ...WORKFLOW_NODE_IDS_BY_FLOW.global,
  ...WORKFLOW_NODE_IDS_BY_FLOW.plan_supply,
  ...WORKFLOW_NODE_IDS_BY_FLOW.contract_alloc,
  ...WORKFLOW_NODE_IDS_BY_FLOW.dispatch_receipt,
  ...WORKFLOW_NODE_IDS_BY_FLOW.cost_alloc,
  ...WORKFLOW_NODE_IDS_BY_FLOW.invoice_settle_margin,
] as const

export const LEGACY_ENGINE_NODE_TO_GLOBAL: Record<EngineNodeKey, FlowNodeId> = {
  N1: 'G1',
  N2: 'G5',
  N4: 'G2',
  N5: 'G3',
  N6: 'G4',
  N7: 'G6',
  N8: 'G7',
  N9: 'G8',
  N10: 'G9',
  N11: 'G10',
  N12: 'G11',
}

export const LEGACY_STREAM_TO_WORKFLOW: Record<string, WorkflowId> = {
  goods_quota: 'contract_alloc',
  docs_invoice: 'invoice_settle_margin',
  cost_alloc: 'cost_alloc',
  settlement_lock: 'invoice_settle_margin',
  margin: 'invoice_settle_margin',
}

export const VALID_ROLE_LENSES: readonly WorkflowRoleLens[] = [
  'all',
  'sales',
  'supply',
  'logistics',
  'finance',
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
] as const

export const ALL_SANDBOX_MODULES: readonly SandboxModuleKey[] = [
  'folio',
  'stoka',
  'pacta',
  'richer',
] as const

export function isWorkflowId(value: string | null | undefined): value is WorkflowId {
  return Boolean(value && VALID_WORKFLOW_IDS.includes(value as WorkflowId))
}

export function normalizeWorkflowId(
  value: string | null | undefined,
  legacyStream?: string | null,
): WorkflowId {
  if (isWorkflowId(value)) return value
  if (legacyStream && legacyStream in LEGACY_STREAM_TO_WORKFLOW) {
    return LEGACY_STREAM_TO_WORKFLOW[legacyStream]!
  }
  return 'global'
}

export function isFlowNodeId(value: string | null | undefined): value is FlowNodeId {
  return Boolean(value && VALID_FLOW_NODE_IDS.includes(value as FlowNodeId))
}

export function isNodeInWorkflow(flowId: WorkflowId, nodeId: FlowNodeId | null | undefined): boolean {
  return Boolean(nodeId && WORKFLOW_NODE_IDS_BY_FLOW[flowId].includes(nodeId))
}

export function normalizeFlowNodeId(
  value: string | null | undefined,
  flowId?: WorkflowId,
): FlowNodeId | null {
  if (!value) return null
  let resolved: FlowNodeId | null = null
  if (isFlowNodeId(value)) {
    resolved = value
  } else if (value in LEGACY_ENGINE_NODE_TO_GLOBAL) {
    resolved = LEGACY_ENGINE_NODE_TO_GLOBAL[value as EngineNodeKey]
  }
  if (!resolved) return null
  if (flowId && !isNodeInWorkflow(flowId, resolved)) {
    return null
  }
  return resolved
}

export function isWorkflowRoleLens(value: string | null | undefined): value is WorkflowRoleLens {
  return Boolean(value && VALID_ROLE_LENSES.includes(value as WorkflowRoleLens))
}

export function normalizeWorkflowRoleLens(value: string | null | undefined): WorkflowRoleLens {
  return isWorkflowRoleLens(value) ? value : 'all'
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
      return 'G2'
    case '2':
      return 'G6'
    case '3':
      return 'G7'
    case '4':
      return 'G9'
    case '5':
      return 'G10'
    case '6':
      return 'G11'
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
  flow?: WorkflowId | null
  lens?: WorkflowRoleLens | null
  node?: FlowNodeId | EngineNodeKey | null
  from?: SandboxSourceApp | null
}): string {
  const params = new URLSearchParams()
  params.set('view', 'workflow')
  const safeFlow = normalizeWorkflowId(options?.flow)
  if (safeFlow !== 'global') params.set('flow', safeFlow)
  const safeLens = normalizeWorkflowRoleLens(options?.lens)
  if (safeLens !== 'all') params.set('lens', safeLens)
  const safeNode = normalizeFlowNodeId(options?.node, safeFlow)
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
    flow: 'global',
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
  pacta: '由业务与供应链团队在 Pacta 合同履约处理',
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
