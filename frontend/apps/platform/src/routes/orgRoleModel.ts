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

export const ORG_NODE_WIDTH = 228
export const ORG_NODE_HEIGHT = 104
export const ORG_H_GAP = 28
export const ORG_V_GAP = 56
export const ORG_TREE_GAP = 64
export const ORG_CANVAS_PADDING = 48

export interface OrgLayoutNode {
  account: OrgTreeAccount
  x: number
  y: number
  width: number
  height: number
  depth: number
}

export interface OrgLayoutEdge {
  id: string
  parentId: string
  childId: string
  fromX: number
  fromY: number
  toX: number
  toY: number
  path: string
}

export interface OrgCanvasLayout {
  nodes: OrgLayoutNode[]
  edges: OrgLayoutEdge[]
  width: number
  height: number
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
  pacta: [
    { value: 'dispatcher', label: '履约制单员' },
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
  if (moduleKey === 'pacta') return moduleRoles.pacta
  return undefined
}

function compareAccountsByName(left: OrgTreeAccount, right: OrgTreeAccount) {
  const leftName = left.displayName.trim() || left.username
  const rightName = right.displayName.trim() || right.username
  return leftName.localeCompare(rightName, 'zh-CN') || left.username.localeCompare(right.username, 'zh-CN')
}

function compareTreeAccounts(left: OrgTreeAccount, right: OrgTreeAccount) {
  if (left.totalSubordinateCount !== right.totalSubordinateCount) {
    return right.totalSubordinateCount - left.totalSubordinateCount
  }
  if (left.directSubordinateCount !== right.directSubordinateCount) {
    return right.directSubordinateCount - left.directSubordinateCount
  }
  return compareAccountsByName(left, right)
}

function compareStandaloneAccounts(left: OrgTreeAccount, right: OrgTreeAccount) {
  if (left.isPlatformAdmin !== right.isPlatformAdmin) {
    return left.isPlatformAdmin ? -1 : 1
  }
  return compareAccountsByName(left, right)
}

export function isAccountPlacedInOrgTree(
  account: OrgTreeAccount,
  accounts?: readonly OrgTreeAccount[],
): boolean {
  if (account.inOrgTree) return true
  if (account.managerAccountId) return true
  if (account.directSubordinateCount > 0) return true
  if (accounts) {
    return accounts.some((candidate) => candidate.managerAccountId === account.id)
  }
  return false
}

export function partitionOrgAccounts(accounts: readonly OrgTreeAccount[]): {
  treeAccounts: OrgTreeAccount[]
  standaloneAccounts: OrgTreeAccount[]
} {
  const managerIds = new Set<string>()
  for (const account of accounts) {
    if (account.managerAccountId) {
      managerIds.add(account.managerAccountId)
    }
  }

  const treeAccounts: OrgTreeAccount[] = []
  const standaloneAccounts: OrgTreeAccount[] = []

  for (const account of accounts) {
    const placed =
      Boolean(account.inOrgTree) ||
      Boolean(account.managerAccountId) ||
      account.directSubordinateCount > 0 ||
      managerIds.has(account.id)
    if (placed) {
      treeAccounts.push(account)
    } else {
      standaloneAccounts.push(account)
    }
  }

  standaloneAccounts.sort(compareStandaloneAccounts)
  return { treeAccounts, standaloneAccounts }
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
      .sort(compareTreeAccounts)
    return {
      account,
      children: directChildren.map(buildNode),
    }
  }

  const forest = [...roots].sort(compareTreeAccounts).map(buildNode)

  // Defensive fallback if persisted data ever contained an unexpected cycle.
  for (const account of [...accounts].sort(compareTreeAccounts)) {
    if (!visited.has(account.id)) {
      forest.push(buildNode(account))
    }
  }

  return forest
}

function buildElbowPath(fromX: number, fromY: number, toX: number, toY: number): string {
  const midY = Math.round(fromY + (toY - fromY) / 2)
  const dx = toX - fromX
  if (Math.abs(dx) < 2) {
    return `M ${fromX} ${fromY} V ${toY}`
  }
  const radius = Math.min(10, Math.abs(dx) / 2, Math.abs(midY - fromY) / 2, Math.abs(toY - midY) / 2)
  const dirX = dx > 0 ? 1 : -1
  return [
    `M ${fromX} ${fromY}`,
    `V ${midY - radius}`,
    `Q ${fromX} ${midY} ${fromX + dirX * radius} ${midY}`,
    `H ${toX - dirX * radius}`,
    `Q ${toX} ${midY} ${toX} ${midY + radius}`,
    `V ${toY}`,
  ].join(' ')
}

export function layoutOrgForest(forest: readonly OrgTreeNode[]): OrgCanvasLayout {
  if (forest.length === 0) {
    return { nodes: [], edges: [], width: 0, height: 0 }
  }

  const subtreeWidths = new Map<string, number>()

  function measure(node: OrgTreeNode): number {
    if (node.children.length === 0) {
      subtreeWidths.set(node.account.id, ORG_NODE_WIDTH)
      return ORG_NODE_WIDTH
    }
    const childrenTotal =
      node.children.reduce((sum, child) => sum + measure(child), 0) +
      (node.children.length - 1) * ORG_H_GAP
    const width = Math.max(ORG_NODE_WIDTH, childrenTotal)
    subtreeWidths.set(node.account.id, width)
    return width
  }

  for (const root of forest) {
    measure(root)
  }

  const nodes: OrgLayoutNode[] = []
  const edges: OrgLayoutEdge[] = []
  let maxX = 0
  let maxY = 0

  function place(node: OrgTreeNode, leftX: number, depth: number) {
    const subtreeWidth = subtreeWidths.get(node.account.id) ?? ORG_NODE_WIDTH
    const x = Math.round(leftX + (subtreeWidth - ORG_NODE_WIDTH) / 2)
    const y = ORG_CANVAS_PADDING + depth * (ORG_NODE_HEIGHT + ORG_V_GAP)

    nodes.push({
      account: node.account,
      x,
      y,
      width: ORG_NODE_WIDTH,
      height: ORG_NODE_HEIGHT,
      depth,
    })

    maxX = Math.max(maxX, x + ORG_NODE_WIDTH)
    maxY = Math.max(maxY, y + ORG_NODE_HEIGHT)

    if (node.children.length === 0) return

    const childrenTotalWidth =
      node.children.reduce((sum, child) => sum + (subtreeWidths.get(child.account.id) ?? ORG_NODE_WIDTH), 0) +
      (node.children.length - 1) * ORG_H_GAP
    let childCursorX = leftX + (subtreeWidth - childrenTotalWidth) / 2

    const parentBottomX = Math.round(x + ORG_NODE_WIDTH / 2)
    const parentBottomY = y + ORG_NODE_HEIGHT

    for (const child of node.children) {
      const childSubtreeWidth = subtreeWidths.get(child.account.id) ?? ORG_NODE_WIDTH
      const childX = Math.round(childCursorX + (childSubtreeWidth - ORG_NODE_WIDTH) / 2)
      const childTopX = Math.round(childX + ORG_NODE_WIDTH / 2)
      const childTopY = ORG_CANVAS_PADDING + (depth + 1) * (ORG_NODE_HEIGHT + ORG_V_GAP)

      edges.push({
        id: `${node.account.id}->${child.account.id}`,
        parentId: node.account.id,
        childId: child.account.id,
        fromX: parentBottomX,
        fromY: parentBottomY,
        toX: childTopX,
        toY: childTopY,
        path: buildElbowPath(parentBottomX, parentBottomY, childTopX, childTopY),
      })

      place(child, childCursorX, depth + 1)
      childCursorX += childSubtreeWidth + ORG_H_GAP
    }
  }

  let cursorX = ORG_CANVAS_PADDING
  for (const root of forest) {
    const rootSubtreeWidth = subtreeWidths.get(root.account.id) ?? ORG_NODE_WIDTH
    place(root, cursorX, 0)
    cursorX += rootSubtreeWidth + ORG_TREE_GAP
  }

  return {
    nodes,
    edges,
    width: maxX + ORG_CANVAS_PADDING,
    height: maxY + ORG_CANVAS_PADDING,
  }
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

export function recomputeOrgAccountCounts(accounts: readonly OrgTreeAccount[]): OrgTreeAccount[] {
  const directCount = new Map<string, number>()
  for (const account of accounts) {
    if (account.managerAccountId) {
      directCount.set(account.managerAccountId, (directCount.get(account.managerAccountId) ?? 0) + 1)
    }
  }
  return accounts.map((account) => {
    const directSubordinateCount = directCount.get(account.id) ?? 0
    const totalSubordinateCount = collectDescendantIds(accounts, account.id).size
    return {
      ...account,
      directSubordinateCount,
      totalSubordinateCount,
      inOrgTree: Boolean(account.inOrgTree) || Boolean(account.managerAccountId) || directSubordinateCount > 0,
    }
  })
}
