import type { CurrentUser, Queryable } from '../../shared/types.js'
import { HttpError, badRequest, forbidden } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import {
  getEffectivePermissionKeys,
  requireAuth,
  requireAnyPermission,
  requirePermission,
  requireRole,
} from '../auth/permissions.js'
import { runCalculation } from '../calculation/calculationService.js'
import { withTransaction } from '../calculation/autoCalculation.js'
import { type FeishuBitableRuntime, getPublicStatus, loadSettingsRow, recordSyncResult, saveBitableSettings } from './feishuBitableSettings.js'
import { probeFeishuBitable, syncFeishuBitable } from './feishuBitableSyncService.js'
import { detectFeishuProductMappings } from './feishuBitableDetection.js'
import { previewFeishuBitable } from './feishuBitablePreview.js'
import { logOperation } from '../operationLog/operationLogService.js'

// Source values are mapping configuration for administrators, not ordinary readers.
async function publicStatusForUser(pool: Queryable, runtime: FeishuBitableRuntime, user: CurrentUser | undefined) {
  const status = await getPublicStatus(pool, runtime)
  if (user?.role === 'admin') return status
  return {
    ...status,
    discoveredTables: status.discoveredTables.map(table => ({ tableId: table.tableId, tableName: table.tableName, fieldNames: table.fieldNames })),
  }
}

function commitOutcomeUnknown(error: unknown): boolean {
  return error instanceof HttpError && error.details?.code === 'STOKA_COMMIT_OUTCOME_UNKNOWN'
}

async function recordManualBitableSyncFailure(
  pool: Queryable,
  userId: string,
  error: unknown,
) {
  const unknown = commitOutcomeUnknown(error)
  await Promise.allSettled([
    unknown
      ? Promise.resolve()
      : recordSyncResult(pool, {
        status: 'failed',
        error: '本次手动同步未完成，请核对飞书连接、映射和本地资料后重试',
        userId,
      }),
    logOperation(pool, {
      userId,
      actionType: 'feishu_bitable_sync',
      objectType: 'feishu_bitable',
      objectId: createId('FEISHU-SYNC'),
      newValue: unknown
        ? { status: 'unknown', trigger: 'manual', commitOutcome: 'unknown' }
        : { status: 'failed', trigger: 'manual' },
    }),
  ])
}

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
    let syncAttempted = false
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
      response.json(await withTransaction(request.pool, async (client) => {
        syncAttempted = true
        const summary = await syncFeishuBitable(client, runtime, request.currentUser, {
          syncPlans,
          syncOrders,
        })
        const result = { summary, status: await publicStatusForUser(client, runtime, request.currentUser) }
        if (summary.writebackFailure || summary.mappingIssues.length > 0) return result
        const calculation = await runCalculation(client, { actorId: request.currentUser?.id ?? null, trigger: 'automatic' })
        return { ...result, calculation: { calculationRunId: calculation.calculationRunId } }
      }))
    } catch (error) {
      if (syncAttempted && request.currentUser) {
        await recordManualBitableSyncFailure(request.pool, request.currentUser.id, error)
      }
      next(error)
    }
  })

  // Login-driven synchronization is retired.  Scheduled and explicitly manual
  // runs keep the source refresh cadence predictable and auditable.
  router.post('/feishu-bitable/login-sync', requireAuth, (_request, response) => {
    response.status(410).json({ message: '登录自动同步已停用，请等待每日同步或手动同步飞书数据' })
  })

  return router
}
