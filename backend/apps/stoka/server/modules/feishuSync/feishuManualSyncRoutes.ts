import { HttpError, badRequest } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { requireAuth } from '../auth/permissions.js'
import { runCalculation } from '../calculation/calculationService.js'
import { withTransaction } from '../calculation/autoCalculation.js'
import { publishStokaDataChange } from '../dataEvents/dataEvents.js'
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

async function logManualResult(
  pool: Queryable,
  user: CurrentUser,
  result: SourceStatus,
  details: Record<string, unknown> = {},
) {
  await logOperation(pool, {
    userId: user.id,
    actionType: 'feishu_manual_sync',
    objectType: 'feishu_inventory',
    objectId: createId('FEISHU-MANUAL-SYNC'),
    newValue: { trigger: 'manual', result, ...details },
  })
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
      await logManualResult(pool, user, 'skipped', { reason: 'not_configured' }).catch(() => undefined)
      return { status: 'skipped', message: '库存与在途飞书来源尚未配置' }
    }
    prepared = await prepareScheduledFeishuInventorySync(pool, runtime)
    const result = await withTransaction(pool, async (client) => {
      const confirmed = await confirmScheduledFeishuInventorySync(client, prepared!, user.id)
      const calculation = await runCalculation(client, { actorId: user.id, trigger: 'automatic' })
      await logManualResult(client, user, 'success', {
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
      await logManualResult(pool, user, 'unknown', { commitOutcome: 'unknown' }).catch(() => undefined)
      return { status: 'unknown', message: '库存与在途同步提交结果不确定，请刷新后核对' }
    }
    if (prepared) {
      await recordFeishuInventorySyncResult(pool, {
        settingsRevision: prepared.context.settings.revision,
        status: 'failed',
        error: '同步未完成，请核对飞书数据、配置和当前库存后重新读取',
      }).catch(() => undefined)
    }
    await logManualResult(pool, user, 'failed').catch(() => undefined)
    return { status: 'failed', message: '库存与在途飞书同步未完成，请检查后重试' }
  }
}

export function createFeishuManualSyncRoutes(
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
      const inventory = await syncInventoryManually(request.pool, feishuInventoryRuntime, user)
      response.json({
        sources: { inventory },
        mode: feishuInventoryRuntime.credentialsRuntime.mode === 'mock' ? 'mock' : 'live',
      })
    } catch (error) {
      next(error)
    }
  })
  return router
}
