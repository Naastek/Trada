import { forbidden } from '../../shared/errors.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import {
  getEffectivePermissionKeys,
  requireAuth,
  requireAnyPermission,
  requirePermission,
  requireRole,
} from '../auth/permissions.js'
import { withAutomaticCalculation } from '../calculation/autoCalculation.js'
import {
  type FeishuBitableRuntime,
  getPublicStatus,
  saveBitableSettings,
} from './feishuBitableSettings.js'
import { probeFeishuBitable, syncFeishuBitable } from './feishuBitableSyncService.js'

export function createFeishuBitableRoutes(runtime: FeishuBitableRuntime) {
  const router = createMutationAwareRouter()
  const readStatus = requireAnyPermission(
    'entry.demands.read',
    'entry.outbound_registration.read',
    'system.parameters.manage',
  )
  const manageSettings = [
    requireAuth,
    requireRole('admin'),
    requirePermission('system.parameters.manage'),
  ]

  router.get('/feishu-bitable/status', requireAuth, readStatus, async (request, response, next) => {
    try {
      response.json(await getPublicStatus(request.pool, runtime))
    } catch (error) {
      next(error)
    }
  })

  router.put('/feishu-bitable/settings', ...manageSettings, async (request, response, next) => {
    try {
      await saveBitableSettings(request.pool, request.currentUser?.id, {
        appId: request.body?.appId,
        appSecret: request.body?.appSecret,
        bitableAppToken: request.body?.bitableAppToken,
        planTableId: request.body?.planTableId,
        orderTableId: request.body?.orderTableId,
        mapping: request.body?.mapping,
      })
      response.json(await getPublicStatus(request.pool, runtime))
    } catch (error) {
      next(error)
    }
  })

  router.post('/feishu-bitable/probe', ...manageSettings, async (request, response, next) => {
    try {
      await probeFeishuBitable(request.pool, runtime)
      response.json(await getPublicStatus(request.pool, runtime))
    } catch (error) {
      next(error)
    }
  })

  router.post('/feishu-bitable/sync', requireAuth, async (request, response, next) => {
    try {
      if (!request.currentUser) forbidden()
      const keys = await getEffectivePermissionKeys(request.pool, request.currentUser)
      const syncPlans = keys.includes('entry.demands.write')
      const syncOrders = keys.includes('entry.outbound_registration.write')
      if (!syncPlans && !syncOrders) forbidden('无权同步飞书计划或订单')
      response.json(await withAutomaticCalculation(request, async (client) => {
        const summary = await syncFeishuBitable(client, runtime, request.currentUser, {
          syncPlans,
          syncOrders,
        })
        return {
          summary,
          status: await getPublicStatus(client, runtime),
        }
      }))
    } catch (error) {
      next(error)
    }
  })

  return router
}
