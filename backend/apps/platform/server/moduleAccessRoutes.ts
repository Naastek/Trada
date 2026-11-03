import type express from 'express'
import { MODULE_KEYS, parseModuleKey, type ModuleKey } from '@trada/shared/moduleAccess'
import type { ModuleAccessStatus } from './moduleAccessStatus.js'
import type { CapabilityRouteOptions } from './capabilityAdminRoutes.js'
import { ModuleAdminHttpError } from './moduleAdminClient.js'

export async function settleAllBeforeThrowing<T extends readonly unknown[] | []>(
  values: T,
): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> {
  const results = await Promise.allSettled(values)
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason
  }

  return results.map((result) => (result as PromiseFulfilledResult<unknown>).value) as unknown as {
    -readonly [P in keyof T]: Awaited<T[P]>
  }
}

export function registerModuleAccessStatusRoute(app: express.Express, options: {
  withAccount: CapabilityRouteOptions['withAccount']
  access(moduleKey: ModuleKey, account: Parameters<CapabilityRouteOptions['access']>[1], actor: Parameters<CapabilityRouteOptions['access']>[2]): Promise<ModuleAccessStatus>
}) {
  app.get('/api/passauth/accounts/:id/module-access-status', async (request, response) => {
    const selectedModule = request.query.moduleKey === undefined ? null : parseModuleKey(typeof request.query.moduleKey === 'string' ? request.query.moduleKey : '')
    if (request.query.moduleKey !== undefined && !selectedModule) throw new ModuleAdminHttpError(400, 'App 无效')
    response.json(await options.withAccount(request, async (account, actor) => {
      const statuses = await settleAllBeforeThrowing(MODULE_KEYS.filter(key => !selectedModule || key === selectedModule).map(async (moduleKey) => [
        moduleKey,
        await options.access(moduleKey, account, actor),
      ] as const))
      return Object.fromEntries(statuses) as Record<ModuleKey, ModuleAccessStatus>
    }))
  })

}
