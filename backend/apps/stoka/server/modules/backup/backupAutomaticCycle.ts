import { createId } from '../../shared/ids.js'
import type { Queryable,TransactionCapable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import {
CommittedReleaseEvidenceUncertainError
} from './transactionProtocol.js'
import {
  createBackup,
  sanitizedBackupErrorMetadata,
  withBackupTransaction,
  type AutomaticBackupCycleOptions,
  AutomaticBackupFailureRecordedError,
  recordBackupSafetyWarning,
  type AutomaticBackupLock,
  canConnect,
  AUTOMATIC_BACKUP_LOCK_KEY,
} from './backupService.js'
import { cleanupExpiredAutomaticBackups } from './backupRetention.js'


type AutomaticBackupCycleResult = {
  backup: Awaited<ReturnType<typeof createBackup>> | null
  cleanup: Awaited<ReturnType<typeof cleanupExpiredAutomaticBackups>>
  skipped: boolean
}


async function recordUnexpectedAutomaticBackupFailure(
  pool: Queryable,
  error: unknown,
  phase: 'creation' | 'retention_cleanup',
) {
  console.error(
    'Automatic backup cycle aborted before complete failure evidence was confirmed',
    sanitizedBackupErrorMetadata(error),
  )
  await withBackupTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '自动备份流程异常中止',
        '检查数据库、备份目录和最近的备份记录状态后再决定是否重试',
      ],
    )
    await logOperation(client, {
      actionType: 'automatic_backup_cycle_aborted',
      objectType: 'backup',
      objectId: 'automatic-backup-cycle',
      newValue: { backupType: 'automatic', phase, status: 'unknown' },
    })
  }, { context: 'Automatic backup unexpected-failure evidence' })
}


async function runAutomaticBackupCycleUnlocked(
  pool: Queryable,
  input: AutomaticBackupCycleOptions,
): Promise<AutomaticBackupCycleResult> {
  let backup: Awaited<ReturnType<typeof createBackup>> | null = null
  try {
    backup = await createBackup(pool, undefined, 'automatic', input)
  } catch (error) {
    if (!(error instanceof AutomaticBackupFailureRecordedError)) {
      try {
        await recordUnexpectedAutomaticBackupFailure(pool, error, 'creation')
      } catch (evidenceError) {
        throw new AggregateError(
          [error, evidenceError],
          'Automatic backup creation aborted and cycle-level failure evidence is incomplete',
        )
      }
      throw error
    }
  }
  let cleanup: Awaited<ReturnType<typeof cleanupExpiredAutomaticBackups>>
  try {
    cleanup = await cleanupExpiredAutomaticBackups(pool, input)
  } catch (error) {
    try {
      await recordUnexpectedAutomaticBackupFailure(pool, error, 'retention_cleanup')
    } catch (evidenceError) {
      throw new AggregateError(
        [error, evidenceError],
        'Automatic backup retention cleanup aborted and cycle-level failure evidence is incomplete',
      )
    }
    throw error
  }
  return { backup, cleanup, skipped: false }
}


function skippedAutomaticBackupCycle(): AutomaticBackupCycleResult {
  return {
    backup: null,
    cleanup: { deletedCount: 0, failedCount: 0, skippedReferencedCount: 0 },
    skipped: true,
  }
}


async function recordAutomaticOuterLeaseReleaseFailure(
  pool: Queryable,
  result: AutomaticBackupCycleResult,
) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'automatic_backup_outer_lease_release_failed',
    backupId: result.backup?.id ?? 'automatic-backup-cycle',
    backupType: 'automatic',
    phase: 'post_completion_outer_lease_release',
    reason: '自动备份已完成但外层调度锁释放失败',
    suggestedAction: '检查调度锁与数据库连接状态；备份周期已完成，请勿重复执行',
    status: 'warning',
    details: { cycleCompleted: true },
  })
}


function postgresBooleanResult(value: unknown): boolean | null {
  if (value === true || value === 'true' || value === 't') return true
  if (value === false || value === 'false' || value === 'f') return false
  return null
}


function poisonAdvisoryLockClient(
  client: Awaited<ReturnType<TransactionCapable['connect']>>,
  error: unknown,
) {
  const primary = error instanceof Error
    ? error
    : new Error('Automatic backup PostgreSQL advisory lock state is uncertain')
  const releasePoisonedClient = client.release as (releaseError?: Error) => void
  try {
    releasePoisonedClient(primary)
    return primary
  } catch (releaseError) {
    return new AggregateError(
      [primary, releaseError],
      'Automatic backup advisory lock failed and its client could not be poisoned',
    )
  }
}


function releaseHealthyAdvisoryLockClient(
  client: Awaited<ReturnType<TransactionCapable['connect']>>,
) {
  try {
    client.release()
  } catch (releaseError) {
    throw poisonAdvisoryLockClient(client, releaseError)
  }
}


export function createPostgresAutomaticBackupLock(pool: Queryable): AutomaticBackupLock {
  return {
    async tryAcquire() {
      if (!canConnect(pool)) {
        throw new Error('Automatic backup PostgreSQL advisory lock requires a transaction-capable pool')
      }

      const client = await pool.connect()
      let lock: { rows: Array<{ acquired: unknown }> }
      try {
        lock = await client.query<{ acquired: unknown }>(
          `select pg_try_advisory_lock(${AUTOMATIC_BACKUP_LOCK_KEY}) as acquired`,
        )
      } catch (error) {
        throw poisonAdvisoryLockClient(client, error)
      }

      const acquired = postgresBooleanResult(lock.rows[0]?.acquired)
      if (acquired === false) {
        releaseHealthyAdvisoryLockClient(client)
        return null
      }
      if (acquired === null) {
        const error = new Error('Automatic backup PostgreSQL advisory lock acquisition result is indeterminate')
        throw poisonAdvisoryLockClient(client, error)
      }

      let released = false
      return {
        async release() {
          if (released) return
          let result: { rows: Array<{ released: unknown }> }
          try {
            result = await client.query<{ released: unknown }>(
              `select pg_advisory_unlock(${AUTOMATIC_BACKUP_LOCK_KEY}) as released`,
            )
            released = true
          } catch (error) {
            released = true
            throw poisonAdvisoryLockClient(client, error)
          }

          if (postgresBooleanResult(result.rows[0]?.released) !== true) {
            const error = new Error('Automatic backup PostgreSQL advisory lock was not released')
            throw poisonAdvisoryLockClient(client, error)
          }
          releaseHealthyAdvisoryLockClient(client)
        },
      }
    },
  }
}


export async function runAutomaticBackupCycle(
  pool: Queryable,
  input: AutomaticBackupCycleOptions,
) {
  const lease = await (input.lock ?? createPostgresAutomaticBackupLock(pool)).tryAcquire()
  if (!lease) return skippedAutomaticBackupCycle()
  let result: AutomaticBackupCycleResult | null = null
  let workError: unknown = null
  try {
    result = await runAutomaticBackupCycleUnlocked(pool, input)
  } catch (error) {
    workError = error
  }
  try {
    await lease.release()
  } catch (releaseError) {
    if (workError !== null) {
      throw new AggregateError(
        [workError, releaseError],
        'Automatic backup cycle and advisory-lock release both failed',
      )
    }
    if (!result) throw releaseError
    try {
      await recordAutomaticOuterLeaseReleaseFailure(pool, result)
    } catch (evidenceError) {
      throw new CommittedReleaseEvidenceUncertainError(new AggregateError(
        [releaseError, evidenceError],
        'Automatic backup cycle completed but outer-lease release evidence is uncertain',
      ))
    }
    throw releaseError
  }
  if (workError !== null) throw workError
  if (!result) throw new Error('Automatic backup cycle completed without a result')
  return result
}
