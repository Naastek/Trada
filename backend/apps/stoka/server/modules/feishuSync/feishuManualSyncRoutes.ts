import { HttpError, badRequest } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { requireAuth } from '../auth/permissions.js'
import { runCalculation } from '../calculation/calculationService.js'
import { withTransaction } from '../calculation/autoCalculation.js'
import { publishStokaDataChange } from '../dataEvents/dataEvents.js'
import {
  credentialsConfigured,
  loadSettingsRow,
  recordSyncResult,
  runtimeWithStoredCredentials,
  type FeishuBitableRuntime,
} from '../feishuBitable/feishuBitableSettings.js'
import { syncFeishuBitable } from '../feishuBitable/feishuBitableSyncService.js'
import {
  confirmScheduledFeishuInventorySync,
  prepareScheduledFeishuInventorySync,
} from '../feishuSheets/feishuInventoryService.js'
import {
  loadFeishuInventorySettingsRow,
  recordFeishuInventorySyncResult,
  type FeishuInventoryRuntime,
} from '../feishuSheets/feishuInventorySettings.js'
import { logOperation } from '../operationLog/operationLogService.js'

type SourceStatus = 'success' | 'failed' | 'skipped' | 'unknown'

type SourceResult = {
  status: SourceStatus
  message: string
  calculationRunId?: string
}

function commitOutcomeUnknown(error: unknown): boolean {
  return error instanceof HttpError && error.details?.code === 'STOKA_COMMIT_OUTCOME_UNKNOWN'
}

function isBitableConfigured(pool: Queryable, runtime: FeishuBitableRuntime) {
  return loadSettingsRow(pool).then((settings) => {
    const resolved = runtimeWithStoredCredentials(runtime, settings)
    return Boolean(
      credentialsConfigured(resolved)
      && settings?.bitable_app_token?.trim()
      && (settings.plan_table_id?.trim() || settings.order_table_id?.trim()),
    )
  })
}

async function logManualResult(
  pool: Queryable,
  user: CurrentUser,
  source: 'bitable' | 'inventory',
  result: SourceStatus,
  details: Record<string, unknown> = {},
) {
  await logOperation(pool, {
    userId: user.id,
    actionType: 'feishu_manual_sync',
    objectType: source === 'bitable' ? 'feishu_bitable' : 'feishu_inventory',
    objectId: createId('FEISHU-MANUAL-SYNC'),
    newValue: { trigger: 'manual', result, ...details },
  })
}

async function syncBitableManually(
  pool: Queryable,
  runtime: FeishuBitableRuntime,
  user: CurrentUser,
): Promise<SourceResult> {
  try {
    if (!await isBitableConfigured(pool, runtime)) {
      await logManualResult(pool, user, 'bitable', 'skipped', { reason: 'not_configured' }).catch(() => undefined)
      return { status: 'skipped', message: '计划与订单飞书来源尚未配置' }
    }
    const result = await withTransaction(pool, async (client) => {
      const summary = await syncFeishuBitable(client, runtime, user, {
        scope: 'system',
        trigger: 'manual',
      })
      if (summary.writebackFailure || summary.mappingIssues.length > 0) return { summary, calculationRunId: null }
      const calculation = await runCalculation(client, { actorId: user.id, trigger: 'automatic' })
      await logManualResult(client, user, 'bitable', 'success', {
        plansRead: summary.plansRead,
        plansUpserted: summary.plansUpserted,
        plansRemoved: summary.plansRemoved,
        ordersRead: summary.ordersRead,
        ordersUpserted: summary.ordersUpserted,
        ordersRemoved: summary.ordersRemoved,
        calculationRunId: calculation.calculationRunId,
      })
      return { summary, calculationRunId: calculation.calculationRunId }
    })
    if (!result.calculationRunId) {
      await logManualResult(pool, user, 'bitable', 'failed', {
        plansRead: result.summary.plansRead,
        ordersRead: result.summary.ordersRead,
        issueCount: result.summary.mappingIssues.length,
        writebackFailure: result.summary.writebackFailure,
      }).catch(() => undefined)
      return { status: 'failed', message: result.summary.writebackFailure?.message ?? '计划与订单飞书数据校验未通过，请检查映射后重试' }
    }
    publishStokaDataChange(pool, 'feishu-sync', result.calculationRunId)
    return {
      status: 'success',
      message: '计划与订单飞书数据已同步',
      calculationRunId: result.calculationRunId,
    }
  } catch (error) {
    if (commitOutcomeUnknown(error)) {
      await logManualResult(pool, user, 'bitable', 'unknown', { commitOutcome: 'unknown' }).catch(() => undefined)
      return { status: 'unknown', message: '计划与订单同步提交结果不确定，请刷新后核对' }
    }
    await recordSyncResult(pool, {
      status: 'failed',
      error: '本次手动同步未完成，请核对飞书连接、映射和本地资料后重试',
      userId: user.id,
    }).catch(() => undefined)
    await logManualResult(pool, user, 'bitable', 'failed').catch(() => undefined)
    return { status: 'failed', message: '计划与订单飞书同步未完成，请检查后重试' }
  }
}

async function syncInventoryManually(
  pool: Queryable,
  runtime: FeishuInventoryRuntime,
  user: CurrentUser,
): Promise<SourceResult> {
  let prepared: Awaited<ReturnType<typeof prepareScheduledFeishuInventorySync>> | null = null
  try {
    const settings = await loadFeishuInventorySettingsRow(pool)
    if (!settings?.source_url?.trim()) {
      await logManualResult(pool, user, 'inventory', 'skipped', { reason: 'not_configured' }).catch(() => undefined)
      return { status: 'skipped', message: '库存与在途飞书来源尚未配置' }
    }
    prepared = await prepareScheduledFeishuInventorySync(pool, runtime)
    const result = await withTransaction(pool, async (client) => {
      const confirmed = await confirmScheduledFeishuInventorySync(client, prepared!, user.id)
      const calculation = await runCalculation(client, { actorId: user.id, trigger: 'automatic' })
      await logManualResult(client, user, 'inventory', 'success', {
        snapshotId: confirmed.snapshotId,
        inventoryRows: confirmed.summary.inventoryRows,
        transitRows: confirmed.summary.transitRows,
        calculationRunId: calculation.calculationRunId,
      })
      return { snapshotId: confirmed.snapshotId, summary: confirmed.summary, calculationRunId: calculation.calculationRunId }
    })
    publishStokaDataChange(pool, 'feishu-sync', result.calculationRunId)
    return {
      status: 'success',
      message: '库存与在途飞书数据已同步',
      calculationRunId: result.calculationRunId,
    }
  } catch (error) {
    if (commitOutcomeUnknown(error)) {
      await logManualResult(pool, user, 'inventory', 'unknown', { commitOutcome: 'unknown' }).catch(() => undefined)
      return { status: 'unknown', message: '库存与在途同步提交结果不确定，请刷新后核对' }
    }
    if (prepared) {
      await recordFeishuInventorySyncResult(pool, {
        settingsRevision: prepared.context.settings.revision,
        status: 'failed',
        error: '同步未完成，请核对飞书数据、配置和当前库存后重新读取',
      }).catch(() => undefined)
    }
    await logManualResult(pool, user, 'inventory', 'failed').catch(() => undefined)
    return { status: 'failed', message: '库存与在途飞书同步未完成，请检查后重试' }
  }
}

export function createFeishuManualSyncRoutes(
  feishuBitableRuntime: FeishuBitableRuntime,
  feishuInventoryRuntime: FeishuInventoryRuntime,
) {
  const router = createMutationAwareRouter()
  router.post('/feishu-sync/manual', requireAuth, async (request, response, next) => {
    try {
      const user = request.currentUser
      if (!user) throw new HttpError(401, '请先登录')
      const hasUnsupportedBody = request.body !== undefined && (
        request.body === null
        || typeof request.body !== 'object'
        || Array.isArray(request.body)
        || Object.keys(request.body).length > 0
      )
      if (Object.keys(request.query).length > 0 || hasUnsupportedBody) {
        badRequest('手动同步不接受来源或筛选参数')
      }
      const plansOrders = await syncBitableManually(request.pool, feishuBitableRuntime, user)
      const inventory = await syncInventoryManually(request.pool, feishuInventoryRuntime, user)
      response.json({
        sources: { plansOrders, inventory },
        mode: feishuBitableRuntime.mode === 'mock' || feishuInventoryRuntime.credentialsRuntime.mode === 'mock'
          ? 'mock'
          : 'live',
      })
    } catch (error) {
      next(error)
    }
  })
  return router
}
