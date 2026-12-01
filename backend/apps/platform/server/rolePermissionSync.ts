import type { ModuleKey } from '@trada/shared/moduleAccess'
import { isCapabilityApp, type CapabilityAdminClient } from './capabilityAdminClient.js'
import type { PlatformRepository, PlatformRoleTemplate } from './db/repository.js'
import type { ModuleAdminClient, ProfilePermissionModuleKey } from './moduleAdminClient.js'
import { ensureModuleProfile, moduleErrorMessage, moduleMutationActorInput } from './profileSupport.js'
import { HttpError } from './routeSupport.js'

export interface ModuleGrantPermissionSyncResult {
  source: 'role_template_permissions' | 'role_template_role' | 'minimal_default' | 'skipped'
  roleTemplateName?: string | null
  role?: string
  permissionKeys?: string[]
  warning?: string
}

export interface SyncModulePermissionsInput {
  moduleKey: ModuleKey
  account: NonNullable<ReturnType<PlatformRepository['getAccountById']>>
  actor: NonNullable<ReturnType<PlatformRepository['getAccountById']>>
  repository: PlatformRepository
  moduleAdminClient: ModuleAdminClient | null
  capabilityAdminClient?: CapabilityAdminClient
  template?: PlatformRoleTemplate | null
  fallbackToMinimal?: boolean
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const rightSet = new Set(right)
  return left.every((item) => rightSet.has(item))
}

/**
 * Sync target module permissions for a non-admin account according to its bound role template.
 * When the account has no bound role template or the template does not configure `moduleKey`,
 * capability apps are initialized to their minimal root (non-dependent, non-admin) capabilities
 * instead of granting full functionality by default.
 */
export async function syncModulePermissionsForAccount({
  moduleKey,
  account,
  actor,
  repository,
  moduleAdminClient,
  capabilityAdminClient,
  template: explicitTemplate,
  fallbackToMinimal = true,
}: SyncModulePermissionsInput): Promise<ModuleGrantPermissionSyncResult> {
  if (account.isPlatformAdmin) {
    return { source: 'skipped' }
  }

  const template =
    explicitTemplate !== undefined
      ? explicitTemplate
      : account.roleTemplateId
        ? repository.getRoleTemplateById(account.roleTemplateId)
        : null

  const actorInput = moduleMutationActorInput(actor, account)

  try {
    const templatePermissions = template?.modulePermissions?.[moduleKey]
    if (template && templatePermissions !== undefined) {
      if (isCapabilityApp(moduleKey)) {
        if (!capabilityAdminClient) {
          return {
            source: 'skipped',
            roleTemplateName: template.name,
            warning: `${moduleKey} 权限接口未配置`,
          }
        }
        const current = await capabilityAdminClient.get(moduleKey, account.id, false)
        const desiredSet = new Set(templatePermissions)
        const deniedKeys = current.catalog
          .filter((item) => !item.adminOnly && !desiredSet.has(item.key))
          .map((item) => item.key)
        const updated = await capabilityAdminClient.set(moduleKey, account.id, {
          deniedKeys,
          version: current.version,
          actorAuthUserId: actor.id,
          targetIsPlatformAdmin: false,
        })
        return {
          source: 'role_template_permissions',
          roleTemplateName: template.name,
          permissionKeys: updated.effectivePermissionKeys,
        }
      }

      if (!moduleAdminClient?.setModuleEffectivePermissions) {
        return {
          source: 'skipped',
          roleTemplateName: template.name,
          warning: `${moduleKey} 细分权限接口未配置`,
        }
      }
      await ensureModuleProfile(moduleKey, moduleAdminClient, account, actor)
      const updated = await moduleAdminClient.setModuleEffectivePermissions(
        moduleKey as ProfilePermissionModuleKey,
        account.id,
        {
          ...actorInput,
          permissionKeys: templatePermissions,
        },
      )
      return {
        source: 'role_template_permissions',
        roleTemplateName: template.name,
        permissionKeys: updated.pagePermissions?.effectivePermissionKeys ?? templatePermissions,
      }
    }

    if (template) {
      if (moduleKey === 'formdesk' && template.moduleRoles.formdesk) {
        if (!moduleAdminClient?.setFormDeskRole) {
          return { source: 'skipped', roleTemplateName: template.name, warning: 'FormDesk 角色权限接口未配置' }
        }
        await moduleAdminClient.setFormDeskRole(account.id, {
          ...actorInput,
          role: template.moduleRoles.formdesk,
        })
        return {
          source: 'role_template_role',
          roleTemplateName: template.name,
          role: template.moduleRoles.formdesk,
        }
      }
      if (moduleKey === 'stoka' && template.moduleRoles.stoka) {
        if (!moduleAdminClient?.setStokaRole) {
          return { source: 'skipped', roleTemplateName: template.name, warning: 'Stoka 角色权限接口未配置' }
        }
        await moduleAdminClient.setStokaRole(account.id, {
          ...actorInput,
          role: template.moduleRoles.stoka,
          status: 'active',
        })
        return {
          source: 'role_template_role',
          roleTemplateName: template.name,
          role: template.moduleRoles.stoka,
        }
      }
      if (moduleKey === 'seal' && template.moduleRoles.seal) {
        if (!moduleAdminClient?.setSealRole) {
          return { source: 'skipped', roleTemplateName: template.name, warning: 'Seal 角色权限接口未配置' }
        }
        await moduleAdminClient.setSealRole(account.id, {
          ...actorInput,
          role: template.moduleRoles.seal,
        })
        return {
          source: 'role_template_role',
          roleTemplateName: template.name,
          role: template.moduleRoles.seal,
        }
      }
      if (moduleKey === 'richer' && template.moduleRoles.richer) {
        if (!moduleAdminClient?.setRicherRole) {
          return { source: 'skipped', roleTemplateName: template.name, warning: 'Richer 角色权限接口未配置' }
        }
        await moduleAdminClient.setRicherRole(account.id, {
          ...actorInput,
          role: template.moduleRoles.richer,
          status: 'active',
          reason: `PassAuth 岗位模板「${template.name}」同步管理会计角色`,
        })
        return {
          source: 'role_template_role',
          roleTemplateName: template.name,
          role: template.moduleRoles.richer,
        }
      }
      if (moduleKey === 'pacta' && template.moduleRoles.pacta) {
        if (!moduleAdminClient?.setPactaRole) {
          return { source: 'skipped', roleTemplateName: template.name, warning: 'Pacta 角色权限接口未配置' }
        }
        await moduleAdminClient.setPactaRole(account.id, {
          ...actorInput,
          role: template.moduleRoles.pacta,
        })
        return {
          source: 'role_template_role',
          roleTemplateName: template.name,
          role: template.moduleRoles.pacta,
        }
      }
    }

    if (!fallbackToMinimal) {
      return { source: 'skipped', roleTemplateName: template?.name ?? null }
    }

    if (isCapabilityApp(moduleKey)) {
      if (!capabilityAdminClient) {
        return { source: 'skipped', roleTemplateName: template?.name ?? null }
      }
      const current = await capabilityAdminClient.get(moduleKey, account.id, false)
      const minimalKeys = current.catalog
        .filter((item) => !item.adminOnly && (!item.requires || item.requires.length === 0))
        .map((item) => item.key)
      const minimalSet = new Set(minimalKeys)
      const deniedKeys = current.catalog
        .filter((item) => !item.adminOnly && !minimalSet.has(item.key))
        .map((item) => item.key)

      if (deniedKeys.length > 0 && !sameStringSet(current.deniedKeys, deniedKeys)) {
        const updated = await capabilityAdminClient.set(moduleKey, account.id, {
          deniedKeys,
          version: current.version,
          actorAuthUserId: actor.id,
          targetIsPlatformAdmin: false,
        })
        return {
          source: 'minimal_default',
          roleTemplateName: template?.name ?? null,
          permissionKeys: updated.effectivePermissionKeys,
        }
      }
      return {
        source: 'minimal_default',
        roleTemplateName: template?.name ?? null,
        permissionKeys: current.effectivePermissionKeys,
      }
    }

    return {
      source: 'minimal_default',
      roleTemplateName: template?.name ?? null,
    }
  } catch (error) {
    const message = error instanceof HttpError ? error.message : moduleErrorMessage(error)
    return {
      source: 'skipped',
      roleTemplateName: template?.name ?? null,
      warning: message,
    }
  }
}
