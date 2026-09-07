import type { Request } from 'express'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { badRequest, forbidden, HttpError } from '../../shared/errors.js'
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
  credentialsConfigured,
  type FeishuBitableRuntime,
  getPublicStatus,
  loadSettingsRow,
  runtimeWithStoredCredentials,
  saveBitableSettings,
} from './feishuBitableSettings.js'
import { probeFeishuBitable, syncFeishuBitable } from './feishuBitableSyncService.js'
import { detectFeishuProductMappings } from './feishuBitableDetection.js'
import { previewFeishuBitable } from './feishuBitablePreview.js'
import {
  parseFieldMapping,
  unmappedRequiredOrderFieldLabels,
  unmappedRequiredPlanFieldLabels,
} from './feishuBitableContract.js'

// Source values are mapping configuration for administrators, not ordinary readers.
async function publicStatusForUser(pool: Queryable, runtime: FeishuBitableRuntime, user: CurrentUser | undefined) {
  const status = await getPublicStatus(pool, runtime)
  if (user?.role === 'admin') return status
  return {
    ...status,
    discoveredTables: status.discoveredTables.map(table => ({ tableId: table.tableId, tableName: table.tableName, fieldNames: table.fieldNames })),
  }
}

function loginSyncTargets(
  runtime: FeishuBitableRuntime,
  settings: Awaited<ReturnType<typeof loadSettingsRow>>,
) {
  const resolved = runtimeWithStoredCredentials(runtime, settings)
  const mapping = parseFieldMapping(settings?.field_mapping_json)
  const ready = credentialsConfigured(resolved) && Boolean(settings?.bitable_app_token?.trim())
  const planConfigured = Boolean(settings?.plan_table_id?.trim())
  const orderConfigured = Boolean(settings?.order_table_id?.trim())
  const incompleteMapping = (planConfigured && unmappedRequiredPlanFieldLabels(mapping.plans, null).length > 0)
    || (orderConfigured && unmappedRequiredOrderFieldLabels(mapping.orders, null).length > 0)
  if (!ready || !planConfigured && !orderConfigured || incompleteMapping) {
    return { syncPlans: false, syncOrders: false }
  }
  return { syncPlans: planConfigured, syncOrders: orderConfigured }
}

type LoginSyncOutcome = 'skipped' | 'success' | 'partial' | 'failed'
type LoginSyncResponse = { performed: boolean; outcome: LoginSyncOutcome }

export function createFeishuBitableRoutes(runtime: FeishuBitableRuntime) {
  const router = createMutationAwareRouter()
  // A burst of users opening Stoka shares one in-process source refresh.  The
  // database settings-row lock in syncFeishuBitable remains the cross-process
  // protection and also serializes this run against manual synchronization.
  let loginSyncInFlight: Promise<LoginSyncResponse> | null = null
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
      response.json(await publicStatusForUser(request.pool, runtime, request.currentUser))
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
      response.json(await publicStatusForUser(request.pool, runtime, request.currentUser))
    } catch (error) {
      next(error)
    }
  })

  router.post('/feishu-bitable/probe', ...manageSettings, async (request, response, next) => {
    try {
      await probeFeishuBitable(request.pool, runtime, request.currentUser?.id)
      response.json(await publicStatusForUser(request.pool, runtime, request.currentUser))
    } catch (error) {
      next(error)
    }
  })

  router.post('/feishu-bitable/detect-mappings', ...manageSettings, async (request, response, next) => {
    try {
      response.json(await detectFeishuProductMappings(request.pool, runtime))
    } catch (error) {
      next(error)
    }
  })

  router.post('/feishu-bitable/preview', ...manageSettings, async (request, response, next) => {
    try {
      const table = request.body?.table
      if (table !== 'plans' && table !== 'orders') badRequest('请选择计划表或订单表进行预览')
      response.json(await previewFeishuBitable(request.pool, runtime, table))
    } catch (error) {
      next(error)
    }
  })

  router.post('/feishu-bitable/sync', requireAuth, async (request, response, next) => {
    try {
      if (!request.currentUser) forbidden()
      const keys = await getEffectivePermissionKeys(request.pool, request.currentUser)
      const table = request.body?.table
      if (table !== undefined && table !== 'plans' && table !== 'orders') badRequest('请选择计划表或订单表进行同步')
      if (table === 'plans' && !keys.includes('entry.demands.write')) forbidden('无权同步飞书计划')
      if (table === 'orders' && !keys.includes('entry.outbound_registration.write')) forbidden('无权同步飞书订单')
      if (table) {
        const settings = await loadSettingsRow(request.pool)
        if (!(table === 'plans' ? settings?.plan_table_id : settings?.order_table_id)) {
          badRequest('所选数据表尚未配置，请先在连接设置中保存数据表')
        }
      }
      const syncPlans = keys.includes('entry.demands.write') && table !== 'orders'
      const syncOrders = keys.includes('entry.outbound_registration.write') && table !== 'plans'
      if (!syncPlans && !syncOrders) forbidden('无权同步飞书计划或订单')
      response.json(await withAutomaticCalculation(request, async (client) => {
        const summary = await syncFeishuBitable(client, runtime, request.currentUser, {
          syncPlans,
          syncOrders,
        })
        return {
          summary,
          status: await publicStatusForUser(client, runtime, request.currentUser),
        }
      }))
    } catch (error) {
      next(error)
    }
  })

  // Entering Stoka refreshes the shared Feishu source once.  This is an
  // application-level trigger, not a grant: ordinary users still cannot save
  // connector settings or invoke the manual sync endpoint.
  router.post('/feishu-bitable/login-sync', requireAuth, async (request, response, next) => {
    try {
      if (!request.currentUser) forbidden()
      async function runLoginSync(sourceRequest: Request): Promise<LoginSyncResponse> {
        const targets = loginSyncTargets(runtime, await loadSettingsRow(sourceRequest.pool))
        if (!targets.syncPlans && !targets.syncOrders) return { performed: false, outcome: 'skipped' }
        return withAutomaticCalculation(sourceRequest, async (client) => {
          const summary = await syncFeishuBitable(client, runtime, sourceRequest.currentUser, {
            ...targets,
            scope: 'system',
            trigger: 'login',
          })
          return { performed: true, summary }
        }, async (_client, result) => {
          const outcome: LoginSyncOutcome = result.summary.mappingIssues.length === 0
            ? 'success'
            : result.summary.plansUpserted + result.summary.ordersUpserted > 0
              ? 'partial'
              : 'failed'
          return { performed: result.performed, outcome }
        })
      }

      if (!loginSyncInFlight) {
        const pending = runLoginSync(request)
        loginSyncInFlight = pending
        void pending.then(
          () => { if (loginSyncInFlight === pending) loginSyncInFlight = null },
          () => { if (loginSyncInFlight === pending) loginSyncInFlight = null },
        )
      }
      response.json(await loginSyncInFlight)
    } catch (error) {
      if (error instanceof HttpError && error.details?.code === 'STOKA_COMMIT_OUTCOME_UNKNOWN') {
        next(error)
        return
      }
      // Do not expose source records, mappings, or another customer's context
      // to a user who only triggered the application-level refresh.
      next(new HttpError(502, '飞书自动同步失败，请稍后重试或联系管理员。'))
    }
  })

  return router
}
