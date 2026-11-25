import type { ModuleKey } from '@trada/shared/moduleAccess'
import type { OrgTreeAccount, RoleTemplateModuleRoles } from '../api'

export interface OrgTreeNode {
  account: OrgTreeAccount
  children: OrgTreeNode[]
}

export interface ModuleRoleOption {
  value: string
  label: string
}

export const MODULE_ROLE_OPTIONS: Partial<Record<ModuleKey, ModuleRoleOption[]>> = {
  formdesk: [
    { value: 'user', label: '普通用户' },
    { value: 'admin', label: '管理员' },
  ],
  stoka: [
    { value: 'planner', label: '内部计划员' },
    { value: 'sales_assistant', label: '销售助理' },
    { value: 'key_account', label: 'KA' },
    { value: 'upstream_china', label: '库存更新员' },
    { value: 'upstream_singapore', label: '船期计划员' },
    { value: 'dashboard_viewer', label: '总览看板' },
    { value: 'admin', label: '管理员' },
  ],
  seal: [
    { value: 'operator', label: '用印员' },
    { value: 'admin', label: '管理员' },
  ],
  richer: [
    { value: 'sales', label: '业务员' },
    { value: 'finance', label: '财务' },
    { value: 'admin', label: '管理员' },
  ],
}

export function moduleRoleLabel(moduleKey: ModuleKey, role: string | undefined): string | null {
  if (!role) return null
  const options = MODULE_ROLE_OPTIONS[moduleKey]
  if (!options) return null
  return options.find((item) => item.value === role)?.label ?? role
}

export function defaultModuleRole(moduleKey: ModuleKey): string | undefined {
  return MODULE_ROLE_OPTIONS[moduleKey]?.[0]?.value
}

export function roleTemplateRoleForModule(
  moduleRoles: RoleTemplateModuleRoles,
  moduleKey: ModuleKey,
): string | undefined {
  if (moduleKey === 'formdesk') return moduleRoles.formdesk
  if (moduleKey === 'stoka') return moduleRoles.stoka
  if (moduleKey === 'seal') return moduleRoles.seal
  if (moduleKey === 'richer') return moduleRoles.richer
  return undefined
}

function compareAccounts(left: OrgTreeAccount, right: OrgTreeAccount) {
  if (left.isPlatformAdmin !== right.isPlatformAdmin) {
    return left.isPlatformAdmin ? -1 : 1
  }
  const leftName = left.displayName.trim() || left.username
  const rightName = right.displayName.trim() || right.username
  return leftName.localeCompare(rightName, 'zh-CN') || left.username.localeCompare(right.username, 'zh-CN')
}

export function buildOrgForest(accounts: readonly OrgTreeAccount[]): OrgTreeNode[] {
  const byId = new Map<string, OrgTreeAccount>(accounts.map((account) => [account.id, account]))
  const childrenMap = new Map<string, OrgTreeAccount[]>()
  const roots: OrgTreeAccount[] = []

  for (const account of accounts) {
    const managerId = account.managerAccountId
    if (!managerId || managerId === account.id || !byId.has(managerId)) {
      roots.push(account)
      continue
    }
    const list = childrenMap.get(managerId)
    if (list) {
      list.push(account)
    } else {
      childrenMap.set(managerId, [account])
    }
  }

  const visited = new Set<string>()

  function buildNode(account: OrgTreeAccount): OrgTreeNode {
    visited.add(account.id)
    const directChildren = [...(childrenMap.get(account.id) ?? [])]
      .filter((child) => !visited.has(child.id))
      .sort(compareAccounts)
    return {
      account,
      children: directChildren.map(buildNode),
    }
  }

  const forest = [...roots].sort(compareAccounts).map(buildNode)

  // Defensive fallback if persisted data ever contained an unexpected cycle.
  for (const account of [...accounts].sort(compareAccounts)) {
    if (!visited.has(account.id)) {
      forest.push(buildNode(account))
    }
  }

  return forest
}

export function collectDescendantIds(accounts: readonly OrgTreeAccount[], rootAccountId: string): Set<string> {
  const childrenByManager = new Map<string, string[]>()
  for (const account of accounts) {
    if (!account.managerAccountId) continue
    const list = childrenByManager.get(account.managerAccountId)
    if (list) {
      list.push(account.id)
    } else {
      childrenByManager.set(account.managerAccountId, [account.id])
    }
  }

  const descendants = new Set<string>()
  const queue = [rootAccountId]
  const seen = new Set<string>([rootAccountId])

  while (queue.length > 0) {
    const current = queue.shift()!
    const children = childrenByManager.get(current)
    if (!children) continue
    for (const childId of children) {
      if (seen.has(childId)) continue
      seen.add(childId)
      descendants.add(childId)
      queue.push(childId)
    }
  }

  return descendants
}

export function canAssignManager(
  accounts: readonly OrgTreeAccount[],
  targetAccountId: string,
  candidateManagerId: string | null,
): boolean {
  if (!candidateManagerId) return true
  if (candidateManagerId === targetAccountId) return false
  const descendants = collectDescendantIds(accounts, targetAccountId)
  return !descendants.has(candidateManagerId)
}
