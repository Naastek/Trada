import nodeCron from 'node-cron'
import type { Queryable } from '../../shared/types.js'
import { createId } from '../../shared/ids.js'
import { HttpError } from '../../shared/errors.js'
import type { RestoreMaintenanceBarrier } from '../backup/restoreMaintenanceBarrier.js'
import { withTransaction } from '../calculation/autoCalculation.js'
import { runCalculation } from '../calculation/calculationService.js'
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

export const FEISHU_DAILY_SYNC_CRON = '0 9 * * *'
export const FEISHU_DAILY_SYNC_TIMEZONE = 'Asia/Shanghai'

export type FeishuDailyScheduledTask = { stop?: () => void | Promise<void> }
export type FeishuDailySyncScheduler = {
  schedule: (
    expression: string,
    task: () => void | Promise<void>,
    options: { noOverlap: true; timezone: typeof FEISHU_DAILY_SYNC_TIMEZONE },
  ) => FeishuDailyScheduledTask
}

export const nodeCronFeishuDailySyncScheduler: FeishuDailySyncScheduler = {
  schedule(expression, task, options) {
    return nodeCron.schedule(expression, () => task(), options)
  },
}

type Result = 'success' | 'failed' | 'skipped' | 'unknown'

async function logScheduledResult(pool: Queryable, result: Result, details: Record<string, unknown> = {}) {
  await logOperation(pool, {
    actionType: 'feishu_scheduled_sync',
    objectType: 'feishu_inventory',
    objectId: createId('FEISHU-DAILY-SYNC'),
    newValue: { source: 'inventory', result, trigger: 'scheduled', ...details },
  })
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message.slice(0, 2_000) : '飞书定时同步失败'
}

function commitOutcomeUnknown(error: unknown): boolean {
  return error instanceof HttpError && error.details?.code === 'STOKA_COMMIT_OUTCOME_UNKNOWN'
}

async function runInventoryDailySync(pool: Queryable, runtime: FeishuInventoryRuntime): Promise<Result> {
  const settings = await loadFeishuInventorySettingsRow(pool)
  if (!settings?.source_url?.trim()) {
    await logScheduledResult(pool, 'skipped', { reason: 'not_configured' }).catch(() => undefined)
    return 'skipped'
  }

  let prepared: Awaited<ReturnType<typeof prepareScheduledFeishuInventorySync>> | null = null
  try {
    prepared = await prepareScheduledFeishuInventorySync(pool, runtime)
    const result = await withTransaction(pool, async (client) => {
      const confirmed = await confirmScheduledFeishuInventorySync(client, prepared!)
      const calculation = await runCalculation(client, { actorId: null, trigger: 'automatic' })
      return { snapshotId: confirmed.snapshotId, calculationRunId: calculation.calculationRunId }
    })
    // The confirmation path keeps all full-batch, source version and local
    // consistency checks; publish only after its transaction has committed.
    publishStokaDataChange(pool, 'feishu-sync', result.calculationRunId)
    await logScheduledResult(pool, 'success', {
      snapshotId: result.snapshotId,
      calculationRunId: result.calculationRunId,
    }).catch(() => undefined)
    return 'success'
  } catch (error) {
    if (commitOutcomeUnknown(error)) {
      await logScheduledResult(pool, 'unknown', { reason: 'commit_outcome_unknown' }).catch(() => undefined)
      return 'unknown'
    }
    if (prepared) {
      await recordFeishuInventorySyncResult(pool, {
        settingsRevision: prepared.context.settings.revision,
        status: 'failed',
        error: '定时同步未完成，请核对飞书数据、配置和当前库存后重试',
      }).catch(() => false)
    }
    await logScheduledResult(pool, 'failed', { reason: errorMessage(error) }).catch(() => undefined)
    return 'failed'
  }
}

export async function runFeishuDailySyncCycle(input: {
  pool: Queryable
  feishuInventoryRuntime: FeishuInventoryRuntime
}) {
  const inventory = await runInventoryDailySync(input.pool, input.feishuInventoryRuntime)
  return { inventory }
}

export function startFeishuDailySyncScheduler(input: {
  scheduler: FeishuDailySyncScheduler
  restoreMaintenanceBarrier: RestoreMaintenanceBarrier
  run: () => Promise<unknown>
}) {
  let inFlight = false
  return input.scheduler.schedule(FEISHU_DAILY_SYNC_CRON, async () => {
    if (inFlight) return
    inFlight = true
    let lease: Awaited<ReturnType<RestoreMaintenanceBarrier['tryEnterWriter']>> = null
    let runError: unknown
    let releaseError: unknown
    try {
      lease = await input.restoreMaintenanceBarrier.tryEnterWriter()
      if (!lease) {
        // The maintenance owner has exclusive database access. Recording this
        // skip in operation_logs would itself violate that boundary, so emit a
        // structured system event without touching Feishu or PostgreSQL.
        console.info('Stoka Feishu scheduled sync skipped during restore maintenance', {
          actionType: 'feishu_scheduled_sync',
          actor: 'system',
          trigger: 'scheduled',
          result: 'skipped',
          reason: 'restore_maintenance',
        })
        return
      }
      await input.run()
    } catch (error) {
      runError = error
    } finally {
      if (lease) {
        try {
          await lease.release()
        } catch (error) {
          releaseError = error
        }
      }
      inFlight = false
    }
    if (runError && releaseError) {
      throw new AggregateError(
        [runError, releaseError],
        'Stoka Feishu scheduled sync failed and its restore writer lease could not be released',
      )
    }
    if (releaseError) throw releaseError
    if (runError) throw runError
  }, { noOverlap: true, timezone: FEISHU_DAILY_SYNC_TIMEZONE })
}
