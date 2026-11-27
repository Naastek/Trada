import type { DatabaseSync } from 'node:sqlite'
import { MODULE_KEYS, parseModuleKey, type ModuleKey } from '@trada/shared/moduleAccess'
import { createId, nowIso } from './repositoryMapping.js'
import type {
  AuditLogInput,
  PlatformAccount,
  PlatformRoleTemplate,
  RoleTemplateModulePermissionsMap,
  RoleTemplateModuleRoleMap,
  SaveRoleTemplateInput,
} from './repositoryModels.js'

export class DuplicateRoleTemplateNameError extends Error {
  constructor() {
    super('岗位模板名称已存在')
    this.name = 'DuplicateRoleTemplateNameError'
  }
}

export class RoleTemplateNotFoundError extends Error {
  constructor() {
    super('岗位模板不存在')
    this.name = 'RoleTemplateNotFoundError'
  }
}

export class InvalidReportingHierarchyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidReportingHierarchyError'
  }
}

interface RoleTemplateRow {
  id: string
  name: string
  description: string
  module_grants_json: string
  module_roles_json: string
  module_permissions_json?: string
  created_at: string
  updated_at: string
}

const VALID_FORMDESK_ROLES = new Set(['admin', 'user'])
const VALID_STOKA_ROLES = new Set([
  'admin',
  'planner',
  'sales_assistant',
  'key_account',
  'upstream_china',
  'upstream_singapore',
  'dashboard_viewer',
])
const VALID_SEAL_ROLES = new Set(['admin', 'operator'])
const VALID_RICHER_ROLES = new Set(['admin', 'finance', 'sales'])
const VALID_PACTA_ROLES = new Set(['admin', 'dispatcher'])

function normalizeModuleKeys(values: readonly ModuleKey[]): ModuleKey[] {
  const seen = new Set<ModuleKey>()
  for (const key of values) {
    if (MODULE_KEYS.includes(key)) {
      seen.add(key)
    }
  }
  return MODULE_KEYS.filter((key) => seen.has(key))
}

function normalizeModuleRoles(
  roles: RoleTemplateModuleRoleMap,
  enabledModules: ReadonlySet<ModuleKey>,
): RoleTemplateModuleRoleMap {
  const normalized: RoleTemplateModuleRoleMap = {}
  if (enabledModules.has('formdesk') && roles.formdesk && VALID_FORMDESK_ROLES.has(roles.formdesk)) {
    normalized.formdesk = roles.formdesk
  }
  if (enabledModules.has('stoka') && roles.stoka && VALID_STOKA_ROLES.has(roles.stoka)) {
    normalized.stoka = roles.stoka
  }
  if (enabledModules.has('seal') && roles.seal && VALID_SEAL_ROLES.has(roles.seal)) {
    normalized.seal = roles.seal
  }
  if (enabledModules.has('richer') && roles.richer && VALID_RICHER_ROLES.has(roles.richer)) {
    normalized.richer = roles.richer
  }
  if (enabledModules.has('pacta') && roles.pacta && VALID_PACTA_ROLES.has(roles.pacta)) {
    normalized.pacta = roles.pacta
  }
  return normalized
}

function normalizeModulePermissions(
  permissions: RoleTemplateModulePermissionsMap | undefined,
  enabledModules: ReadonlySet<ModuleKey>,
): RoleTemplateModulePermissionsMap {
  if (!permissions) return {}
  const normalized: RoleTemplateModulePermissionsMap = {}
  for (const moduleKey of MODULE_KEYS) {
    if (!enabledModules.has(moduleKey)) continue
    const rawList = permissions[moduleKey]
    if (!Array.isArray(rawList)) continue
    const seen = new Set<string>()
    const keys: string[] = []
    for (const item of rawList) {
      if (typeof item !== 'string') continue
      const trimmed = item.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      keys.push(trimmed)
    }
    normalized[moduleKey] = keys
  }
  return normalized
}

function toRoleTemplate(row: RoleTemplateRow): PlatformRoleTemplate {
  let moduleKeys: ModuleKey[] = []
  try {
    const parsed = JSON.parse(row.module_grants_json) as unknown
    if (Array.isArray(parsed)) {
      const valid = parsed
        .map((item) => (typeof item === 'string' ? parseModuleKey(item) : null))
        .filter((item): item is ModuleKey => item !== null)
      moduleKeys = normalizeModuleKeys(valid)
    }
  } catch {
    moduleKeys = []
  }

  let moduleRoles: RoleTemplateModuleRoleMap = {}
  try {
    const parsed = JSON.parse(row.module_roles_json) as unknown
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      moduleRoles = normalizeModuleRoles(parsed as RoleTemplateModuleRoleMap, new Set(moduleKeys))
    }
  } catch {
    moduleRoles = {}
  }

  let modulePermissions: RoleTemplateModulePermissionsMap = {}
  if (typeof row.module_permissions_json === 'string' && row.module_permissions_json.trim()) {
    try {
      const parsed = JSON.parse(row.module_permissions_json) as unknown
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        modulePermissions = normalizeModulePermissions(
          parsed as RoleTemplateModulePermissionsMap,
          new Set(moduleKeys),
        )
      }
    } catch {
      modulePermissions = {}
    }
  }

  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    moduleKeys,
    moduleRoles,
    modulePermissions,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function createRepositoryOrgRoles(deps: {
  db: DatabaseSync
  runImmediateTransaction: <T>(work: () => T) => T
  getAccountById: (accountId: string) => PlatformAccount | null
  insertAuditLog: (input: AuditLogInput) => unknown
}) {
  const { db, runImmediateTransaction, getAccountById, insertAuditLog } = deps

  function getRoleTemplateById(id: string): PlatformRoleTemplate | null {
    const row = db
      .prepare('select * from platform_role_templates where id = ?')
      .get(id) as RoleTemplateRow | undefined
    return row ? toRoleTemplate(row) : null
  }

  function listRoleTemplates(): PlatformRoleTemplate[] {
    const rows = db
      .prepare('select * from platform_role_templates order by created_at asc, name asc')
      .all() as unknown as RoleTemplateRow[]
    return rows.map(toRoleTemplate)
  }

  function createRoleTemplateWithAudit(
    input: SaveRoleTemplateInput,
    audit: Omit<AuditLogInput, 'targetAccountId'>,
  ): PlatformRoleTemplate {
    return runImmediateTransaction(() => {
      const timestamp = nowIso()
      const name = input.name.trim()
      const description = (input.description ?? '').trim()
      const moduleKeys = normalizeModuleKeys(input.moduleKeys)
      const enabledSet = new Set(moduleKeys)
      const moduleRoles = normalizeModuleRoles(input.moduleRoles, enabledSet)
      const modulePermissions = normalizeModulePermissions(input.modulePermissions, enabledSet)
      const template: PlatformRoleTemplate = {
        id: createId('role-tpl'),
        name,
        description,
        moduleKeys,
        moduleRoles,
        modulePermissions,
        createdAt: timestamp,
        updatedAt: timestamp,
      }

      try {
        db.prepare(
          `insert into platform_role_templates (
            id,
            name,
            description,
            module_grants_json,
            module_roles_json,
            module_permissions_json,
            created_at,
            updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          template.id,
          template.name,
          template.description,
          JSON.stringify(template.moduleKeys),
          JSON.stringify(template.moduleRoles),
          JSON.stringify(template.modulePermissions),
          template.createdAt,
          template.updatedAt,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE constraint failed: platform_role_templates.name')) {
          throw new DuplicateRoleTemplateNameError()
        }
        throw error
      }

      insertAuditLog({
        ...audit,
        targetAccountId: null,
        detail: {
          ...audit.detail,
          roleTemplateId: template.id,
          name: template.name,
          moduleKeys: template.moduleKeys,
          moduleRoles: template.moduleRoles,
          modulePermissions: template.modulePermissions,
        },
      })
      return template
    })
  }

  function updateRoleTemplateWithAudit(
    id: string,
    input: SaveRoleTemplateInput,
    audit: Omit<AuditLogInput, 'targetAccountId'>,
  ): PlatformRoleTemplate {
    return runImmediateTransaction(() => {
      const existing = getRoleTemplateById(id)
      if (!existing) {
        throw new RoleTemplateNotFoundError()
      }

      const updatedAt = nowIso()
      const name = input.name.trim()
      const description = (input.description ?? '').trim()
      const moduleKeys = normalizeModuleKeys(input.moduleKeys)
      const enabledSet = new Set(moduleKeys)
      const moduleRoles = normalizeModuleRoles(input.moduleRoles, enabledSet)
      const modulePermissions = normalizeModulePermissions(input.modulePermissions, enabledSet)

      try {
        db.prepare(
          `update platform_role_templates
           set name = ?,
               description = ?,
               module_grants_json = ?,
               module_roles_json = ?,
               module_permissions_json = ?,
               updated_at = ?
           where id = ?`,
        ).run(
          name,
          description,
          JSON.stringify(moduleKeys),
          JSON.stringify(moduleRoles),
          JSON.stringify(modulePermissions),
          updatedAt,
          id,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE constraint failed: platform_role_templates.name')) {
          throw new DuplicateRoleTemplateNameError()
        }
        throw error
      }

      const updated: PlatformRoleTemplate = {
        ...existing,
        name,
        description,
        moduleKeys,
        moduleRoles,
        modulePermissions,
        updatedAt,
      }
      insertAuditLog({
        ...audit,
        targetAccountId: null,
        detail: {
          ...audit.detail,
          roleTemplateId: updated.id,
          name: updated.name,
          moduleKeys: updated.moduleKeys,
          moduleRoles: updated.moduleRoles,
          modulePermissions: updated.modulePermissions,
        },
      })
      return updated
    })
  }

  function deleteRoleTemplateWithAudit(
    id: string,
    audit: Omit<AuditLogInput, 'targetAccountId'>,
  ): void {
    runImmediateTransaction(() => {
      const existing = getRoleTemplateById(id)
      if (!existing) {
        throw new RoleTemplateNotFoundError()
      }

      const updatedAt = nowIso()
      db.prepare(
        `update shared_accounts
         set role_template_id = null, updated_at = ?
         where role_template_id = ?`,
      ).run(updatedAt, id)

      db.prepare('delete from platform_role_templates where id = ?').run(id)

      insertAuditLog({
        ...audit,
        targetAccountId: null,
        detail: {
          ...audit.detail,
          roleTemplateId: existing.id,
          name: existing.name,
        },
      })
    })
  }

  function setAccountManagerWithAudit(
    accountId: string,
    managerAccountId: string | null,
    audit: AuditLogInput,
    options?: { inOrgTree?: boolean },
  ): PlatformAccount {
    return runImmediateTransaction(() => {
      const target = getAccountById(accountId)
      if (!target) {
        throw new Error('Platform account not found')
      }

      const normalizedManagerId = managerAccountId?.trim() || null
      if (normalizedManagerId === accountId) {
        throw new InvalidReportingHierarchyError('不能将账号设为自己的直属上级')
      }

      const nextInOrgTree = normalizedManagerId
        ? true
        : options?.inOrgTree !== false

      if (!nextInOrgTree) {
        const directSubordinate = db
          .prepare('select id from shared_accounts where manager_account_id = ? limit 1')
          .get(accountId) as { id: string } | undefined
        if (directSubordinate) {
          throw new InvalidReportingHierarchyError('该成员仍有直属下属，请先调整下属的直属上级后再移出架构树')
        }
      }

      if (normalizedManagerId) {
        const manager = getAccountById(normalizedManagerId)
        if (!manager) {
          throw new InvalidReportingHierarchyError('所选直属上级账号不存在')
        }

        // Walk up the ancestor chain of the proposed manager to prevent cycles.
        const visited = new Set<string>([accountId])
        let cursor: string | null = normalizedManagerId
        while (cursor) {
          if (visited.has(cursor)) {
            throw new InvalidReportingHierarchyError('上下级关系不能形成循环汇报')
          }
          visited.add(cursor)
          const row = db
            .prepare('select manager_account_id from shared_accounts where id = ?')
            .get(cursor) as { manager_account_id: string | null } | undefined
          cursor = row?.manager_account_id ?? null
        }
      }

      const updatedAt = nowIso()
      db.prepare(
        `update shared_accounts
         set manager_account_id = ?, in_org_tree = ?, updated_at = ?
         where id = ?`,
      ).run(normalizedManagerId, nextInOrgTree ? 1 : 0, updatedAt, accountId)

      if (normalizedManagerId) {
        db.prepare(
          `update shared_accounts
           set in_org_tree = 1, updated_at = ?
           where id = ? and in_org_tree = 0`,
        ).run(updatedAt, normalizedManagerId)
      }

      insertAuditLog(audit)

      const updated = getAccountById(accountId)
      if (!updated) throw new Error('Platform account not found')
      return updated
    })
  }

  function setAccountRoleTemplateWithAudit(
    accountId: string,
    roleTemplateId: string | null,
    audit: AuditLogInput,
  ): PlatformAccount {
    return runImmediateTransaction(() => {
      const target = getAccountById(accountId)
      if (!target) {
        throw new Error('Platform account not found')
      }

      const normalizedTemplateId = roleTemplateId?.trim() || null
      if (normalizedTemplateId && !getRoleTemplateById(normalizedTemplateId)) {
        throw new RoleTemplateNotFoundError()
      }

      const updatedAt = nowIso()
      db.prepare(
        `update shared_accounts
         set role_template_id = ?, updated_at = ?
         where id = ?`,
      ).run(normalizedTemplateId, updatedAt, accountId)

      insertAuditLog(audit)

      const updated = getAccountById(accountId)
      if (!updated) throw new Error('Platform account not found')
      return updated
    })
  }

  function listSubordinateAccountIds(managerAccountId: string): string[] {
    const rows = db
      .prepare('select id, manager_account_id from shared_accounts where manager_account_id is not null')
      .all() as unknown as Array<{ id: string; manager_account_id: string | null }>

    const childrenByManager = new Map<string, string[]>()
    for (const row of rows) {
      if (!row.manager_account_id) continue
      const list = childrenByManager.get(row.manager_account_id)
      if (list) {
        list.push(row.id)
      } else {
        childrenByManager.set(row.manager_account_id, [row.id])
      }
    }

    const result: string[] = []
    const visited = new Set<string>([managerAccountId])
    const queue: string[] = [managerAccountId]

    while (queue.length > 0) {
      const current = queue.shift()!
      const children = childrenByManager.get(current)
      if (!children) continue
      for (const childId of children) {
        if (visited.has(childId)) continue
        visited.add(childId)
        result.push(childId)
        queue.push(childId)
      }
    }

    return result
  }

  return {
    getRoleTemplateById,
    listRoleTemplates,
    createRoleTemplateWithAudit,
    updateRoleTemplateWithAudit,
    deleteRoleTemplateWithAudit,
    setAccountManagerWithAudit,
    setAccountRoleTemplateWithAudit,
    listSubordinateAccountIds,
  }
}
