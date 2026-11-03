import type express from 'express'
import type { PlatformRepository } from './db/repository.js'
import type { ModuleAccessStatus } from './moduleAccessStatus.js'
import { isCapabilityApp, type CapabilityAdminClient, type CapabilityApp } from './capabilityAdminClient.js'
import { ModuleAdminHttpError } from './moduleAdminClient.js'

type Account = NonNullable<ReturnType<PlatformRepository['getAccountById']>>
export interface CapabilityRouteOptions {
  client?: CapabilityAdminClient
  withAccount<T>(request: express.Request, operation: (account: Account, actor: Account) => Promise<T>): Promise<T>
  access(app: CapabilityApp, account: Account, actor: Account): Promise<ModuleAccessStatus>
}
export function registerCapabilityAdminRoutes(app: express.Express, options: CapabilityRouteOptions) {
  const moduleKey = (value: unknown) => {
    if (!isCapabilityApp(value)) throw new ModuleAdminHttpError(400, 'App 不支持此权限接口')
    return value
  }
  const client = () => {
    if (!options.client) throw new ModuleAdminHttpError(503, '模块权限管理未配置')
    return options.client
  }
  app.get('/api/passauth/accounts/:id/capabilities/:moduleKey', async (request, response) => {
    const key = moduleKey(request.params.moduleKey)
    response.json(await options.withAccount(request, async (account, actor) => ({
      permissions: await client().get(key, account.id, account.isPlatformAdmin),
      accessStatus: await options.access(key, account, actor),
    })))
  })
  app.put('/api/passauth/accounts/:id/capabilities/:moduleKey', async (request, response) => {
    const key = moduleKey(request.params.moduleKey)
    const input = request.body as Record<string, unknown> | undefined
    response.json(await options.withAccount(request, async (account, actor) => {
      if (account.isPlatformAdmin) throw new ModuleAdminHttpError(409, '平台管理员权限不能单独取消')
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(field => !['deniedKeys', 'version'].includes(field)) || !Array.isArray(input.deniedKeys) || input.deniedKeys.length > 100 || input.deniedKeys.some(key => typeof key !== 'string' || key.length > 100) || new Set(input.deniedKeys).size !== input.deniedKeys.length || !Number.isSafeInteger(input.version) || Number(input.version) < 0) throw new ModuleAdminHttpError(400, '权限设置格式无效')
      // Business keys, defaults, CAS and audit remain authoritative in the App.
      const permissions = await client().set(key, account.id, { deniedKeys: input.deniedKeys as string[], version: Number(input.version), actorAuthUserId: actor.id, targetIsPlatformAdmin: account.isPlatformAdmin })
      return { permissions, accessStatus: await options.access(key, account, actor) }
    }))
  })
}
