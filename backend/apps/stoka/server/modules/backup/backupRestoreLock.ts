import path from 'node:path'
import type { Request } from 'express'
import multer from 'multer'
import { env } from '../../env.js'
import { HttpError } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable,TransactionCapable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { RETIRED_PARAMETER_KEYS } from '../parameters/parameterService.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import {
backupTables,type BackupCreationOptions
} from './backupService.js'
import {
CommittedReleaseEvidenceUncertainError
} from './transactionProtocol.js'
import { sanitizedErrorMetadata, withTransaction } from './backupRestoreSupport.js'


export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } })

export const restoreConfirmationText = '确认恢复'

export const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])


export const backupTableSet = new Set<string>(backupTables)

export const retiredBackupTableSet = new Set<string>(['inventory_import_templates'])

export const retiredBackupColumnsByTable: Partial<Record<(typeof backupTables)[number], readonly string[]>> = {
  customer_plans: ['planning_buffer_pct', 'total_buffered_qty_ton', 'total_buffer_extra_qty_ton'],
  customer_plan_splits: ['buffered_qty_ton', 'buffered_box_qty', 'buffer_extra_qty_ton'],
  feishu_inventory_settings: ['template_id'],
  inventories: [
    'available_qty_ton',
    'allocated_qty_ton',
    'frozen_qty_ton',
    'safety_stock_qty_ton',
    'expiry_date',
  ],
  inventory_snapshots: ['allocated_qty_ton', 'frozen_qty_ton', 'safety_stock_qty_ton'],
}

export const optionalBackupTableSet = new Set<string>([
  'plan_amplification_publications',
  'customer_plans',
  'customer_plan_splits',
  'plan_analysis_month_baselines',
  'customer_plan_split_templates',
  'customer_plan_split_template_lines',
  'actual_pickups',
  'feishu_inventory_settings',
  'feishu_bitable_settings',
  'feishu_bitable_sync_runs',
  'business_calendar_days',
  'coverage_period_cells',
  'shipment_import_mapping_revisions',
  'shipment_import_mappings',
])

// schemaVersion 3 predates these catalog tables. Missing rows preserve the
// current catalog because older backups never owned their lifecycle.
export const preserveExistingRowsWhenMissingBackupTableSet = new Set<string>([
  'product_units',
  'pending_product_specifications',
  // Backups created before Folio consumer bindings did not own these records.
  // Preserve current rows when restoring such a snapshot rather than deleting
  // identity mappings or archive state.
  'folio_source_bindings',
  'folio_source_availability',
  'folio_business_snapshots',
])

export const retiredParameterKeys = new Set<string>(RETIRED_PARAMETER_KEYS)


export function backupDir(options: BackupCreationOptions = {}) {
  return path.resolve(options.directory ?? env.BACKUP_DIR)
}


export function safeFileName(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'backup.json'
}


function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return isTransactionCapablePool(pool)
}


export function restoreErrorWithCause(message: string, cause: unknown) {
  const error = new Error(message)
  Object.defineProperty(error, 'cause', { configurable: true, value: cause })
  return error
}


export class RestoreCommitOutcomeUnknownError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '恢复提交结果状态不确定，请勿重复恢复，请刷新页面确认',
      { code: 'STOKA_RESTORE_COMMIT_OUTCOME_UNKNOWN', committed: true, retryable: false },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}


export class RestoreBusinessReleaseEvidenceUncertainError extends CommittedReleaseEvidenceUncertainError {
  constructor(cause: unknown) {
    super(cause)
  }
}


export class RestorePreparationEvidenceUncertainError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '恢复准备阶段异常证据状态不确定，业务数据尚未恢复，请联系管理员核对',
      {
        code: 'STOKA_RESTORE_PREPARATION_EVIDENCE_UNCERTAIN',
        committed: false,
        retryable: false,
      },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}


export class WriterAdmissionReleaseFailedError extends HttpError {
  constructor(cause: unknown) {
    super(
      503,
      '普通写请求准入失败且共享锁状态不确定，请联系管理员检查后再试',
      {
        code: 'STOKA_WRITER_ADMISSION_RELEASE_FAILED',
        committed: false,
        retryable: false,
      },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}


type StableCommittedRestoreError =
  | RestoreCommitOutcomeUnknownError
  | RestoreBusinessReleaseEvidenceUncertainError


export function isStableCommittedRestoreError(error: unknown): error is StableCommittedRestoreError {
  return error instanceof RestoreCommitOutcomeUnknownError ||
    error instanceof RestoreBusinessReleaseEvidenceUncertainError
}


function appendStableCommittedRestoreCause(
  error: StableCommittedRestoreError,
  additional: unknown[],
  message: string,
): StableCommittedRestoreError {
  const cause = new AggregateError(
    [(error as Error & { cause?: unknown }).cause ?? error, ...additional],
    message,
  )
  return error instanceof RestoreCommitOutcomeUnknownError
    ? new RestoreCommitOutcomeUnknownError(cause)
    : new RestoreBusinessReleaseEvidenceUncertainError(cause)
}


export class ImportCommitOutcomeUnknownError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '导入备份提交结果状态不确定，请勿重复导入，请刷新页面确认',
      { code: 'STOKA_BACKUP_IMPORT_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}


export class ImportArtifactCleanupIdentityUncertainError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '导入备份原文件已删除，但原路径身份状态不确定，请勿重试',
      {
        code: 'STOKA_BACKUP_IMPORT_ARTIFACT_CLEANUP_IDENTITY_UNCERTAIN',
        committed: false,
        retryable: false,
      },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}


export class RestoreVerificationInfrastructureError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '备份文件读取失败，请联系管理员检查备份存储',
      { code: 'STOKA_RESTORE_VERIFICATION_INFRASTRUCTURE_FAILURE', retryable: false },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}


export function isRestoreRoute(request: Request) {
  return request.method === 'POST' && /^\/api\/backups\/[^/]+\/restore$/.test(request.path)
}


let inProcessRestoreLockHeld = false


function restoreLockAcquired(value: unknown) {
  return value === true || value === 'true' || value === 't'
}


async function withInProcessRestoreLock<T>(work: () => Promise<T>) {
  if (inProcessRestoreLockHeld) {
    throw new HttpError(503, '系统正在恢复备份，请稍后再试')
  }
  inProcessRestoreLockHeld = true
  try {
    return await work()
  } finally {
    inProcessRestoreLockHeld = false
  }
}


function releaseRestoreLockClient(
  client: Awaited<ReturnType<TransactionCapable['connect']>>,
  error?: unknown,
): unknown | null {
  try {
    const release = client.release as (releaseError?: Error) => void
    release(error instanceof Error
      ? error
      : error === undefined
        ? undefined
        : new Error('Restore advisory lock client state is uncertain'))
    return null
  } catch (releaseError) {
    return releaseError
  }
}


function appendRestoreLockFailure(primary: unknown, additional: unknown, message: string) {
  return new AggregateError([primary, additional], message)
}


async function releaseRestoreLockClientAfterFailure(
  client: Awaited<ReturnType<TransactionCapable['connect']>>,
  primary: unknown,
) {
  const releaseError = releaseRestoreLockClient(client)
  if (releaseError === null) return primary
  let failure = appendRestoreLockFailure(
    primary,
    releaseError,
    'Restore advisory lock operation and client release both failed',
  )
  const poisonError = releaseRestoreLockClient(client, failure)
  if (poisonError !== null) {
    failure = appendRestoreLockFailure(
      failure,
      poisonError,
      'Restore advisory lock client release and poisoning both failed',
    )
  }
  return failure
}


export async function withRestoreRunLock<T>(
  pool: Queryable,
  work: () => Promise<T>,
  onCommittedLockReleaseFailure: (result: T | null, error: unknown) => Promise<void>,
) {
  if (!canConnect(pool)) {
    return withInProcessRestoreLock(work)
  }

  const client = await pool.connect()
  let transactionStarted = false
  let clientReleased = false
  const reportCommittedLockFailure = async (result: T | null, error: unknown) => {
    try {
      await onCommittedLockReleaseFailure(result, error)
      return null
    } catch (evidenceError) {
      console.error(
        'Failed to persist committed restore advisory lock release evidence',
        sanitizedErrorMetadata(evidenceError),
      )
      return evidenceError
    }
  }
  try {
    try {
      await client.query('begin')
      transactionStarted = true
    } catch (beginError) {
      clientReleased = true
      const poisonError = releaseRestoreLockClient(client, beginError)
      if (poisonError === null) throw beginError
      throw appendRestoreLockFailure(
        beginError,
        poisonError,
        'Restore advisory lock begin and client poisoning both failed',
      )
    }
    try {
      const lock = await client.query<{ acquired: unknown }>(
        "select pg_try_advisory_xact_lock(hashtext('stoka_restore'), hashtext('run')) as acquired",
      )
      if (!restoreLockAcquired(lock.rows[0]?.acquired)) {
        throw new HttpError(503, '系统正在恢复备份，请稍后再试')
      }
    } catch (error) {
      if (!isExplicitUnsupportedAdvisoryLockError(error)) {
        throw error
      }
      try {
        await client.query('rollback')
        transactionStarted = false
      } catch (rollbackError) {
        let combined: unknown = new AggregateError(
          [error, rollbackError],
          'Unsupported restore advisory lock rollback failed closed',
        )
        transactionStarted = false
        const releaseError = releaseRestoreLockClient(client, combined)
        clientReleased = true
        if (releaseError !== null) {
          combined = appendRestoreLockFailure(
            combined,
            releaseError,
            'Unsupported restore advisory lock rollback and client poisoning both failed',
          )
        }
        throw combined
      }
      const releaseError = releaseRestoreLockClient(client)
      clientReleased = true
      if (releaseError !== null) {
        let failure: unknown = appendRestoreLockFailure(
          error,
          releaseError,
          'Unsupported restore advisory lock fallback client release failed',
        )
        const poisonError = releaseRestoreLockClient(client, failure)
        if (poisonError !== null) {
          failure = appendRestoreLockFailure(
            failure,
            poisonError,
            'Unsupported restore advisory lock fallback client poisoning failed',
          )
        }
        throw failure
      }
      return await withInProcessRestoreLock(work)
    }

    const result = await work()
    try {
      await client.query('commit')
      transactionStarted = false
    } catch (commitError) {
      // The outer transaction owns only the advisory lock. By this point the
      // restore transaction has committed, so returning 500 would invite a
      // destructive retry. Poison the uncertain connection, persist P1
      // evidence, and return the already-committed result.
      transactionStarted = false
      let failure: unknown = commitError
      const releaseError = releaseRestoreLockClient(client, commitError)
      clientReleased = true
      if (releaseError !== null) {
        failure = appendRestoreLockFailure(
          commitError,
          releaseError,
          'Committed restore advisory lock commit and client poisoning both failed',
        )
      }
      const evidenceError = await reportCommittedLockFailure(result, failure)
      if (evidenceError !== null) {
        throw new RestoreBusinessReleaseEvidenceUncertainError(new AggregateError(
          [failure, evidenceError],
          'Committed restore advisory lock release evidence is uncertain',
        ))
      }
      return result
    }

    const releaseError = releaseRestoreLockClient(client)
    clientReleased = true
    if (releaseError !== null) {
      let failure: unknown = releaseError
      const poisonError = releaseRestoreLockClient(client, releaseError)
      if (poisonError !== null) {
        failure = appendRestoreLockFailure(
          releaseError,
          poisonError,
          'Committed restore advisory lock client release and poisoning both failed',
        )
      }
      const evidenceError = await reportCommittedLockFailure(result, failure)
      if (evidenceError !== null) {
        throw new RestoreBusinessReleaseEvidenceUncertainError(new AggregateError(
          [failure, evidenceError],
          'Committed restore advisory lock release evidence is uncertain',
        ))
      }
    }
    return result
  } catch (error) {
    let failure = error
    const stableCommittedFailure = isStableCommittedRestoreError(error) ? error : null
    if (transactionStarted) {
      try {
        await client.query('rollback')
        transactionStarted = false
      } catch (rollbackError) {
        failure = new AggregateError(
          [error, rollbackError],
          'Restore advisory lock transaction rollback failed closed',
        )
        transactionStarted = false
        const releaseError = releaseRestoreLockClient(client, failure)
        clientReleased = true
        if (releaseError !== null) {
          failure = appendRestoreLockFailure(
            failure,
            releaseError,
            'Restore advisory lock rollback and client poisoning both failed',
          )
        }
        if (stableCommittedFailure) {
          const evidenceError = await reportCommittedLockFailure(null, failure)
          throw appendStableCommittedRestoreCause(
            stableCommittedFailure,
            [failure, ...(evidenceError === null ? [] : [evidenceError])],
            'Committed restore outcome was preserved after restore advisory lock rollback failed',
          )
        }
        throw failure
      }
    }
    if (clientReleased) throw failure
    if (stableCommittedFailure) {
      clientReleased = true
      const releaseError = releaseRestoreLockClient(client)
      if (releaseError === null) throw stableCommittedFailure
      let teardownFailure: unknown = releaseError
      const poisonError = releaseRestoreLockClient(client, releaseError)
      if (poisonError !== null) {
        teardownFailure = appendRestoreLockFailure(
          releaseError,
          poisonError,
          'Committed restore advisory lock client release and poisoning both failed',
        )
      }
      const evidenceError = await reportCommittedLockFailure(null, teardownFailure)
      throw appendStableCommittedRestoreCause(
        stableCommittedFailure,
        [teardownFailure, ...(evidenceError === null ? [] : [evidenceError])],
        'Committed restore outcome was preserved after restore advisory lock client release failed',
      )
    }
    clientReleased = true
    throw await releaseRestoreLockClientAfterFailure(client, failure)
  }
}


export async function recoverInterruptedRestoreJobs(
  pool: Queryable,
  provesNoLiveRestore: boolean,
): Promise<number> {
  const pending = await pool.query("select 1 from restore_jobs where status = 'running' limit 1")
  if ((pending.rowCount ?? pending.rows.length) === 0) return 0
  if (!provesNoLiveRestore) {
    throw new HttpError(503, '系统正在恢复备份，请稍后再试')
  }

  return withTransaction(pool, async (client) => {
    const staleJobs = await client.query<{
      backup_file_id: string
      id: string
      requested_by: string | null
    }>(
      `select id, backup_file_id, requested_by
       from restore_jobs
       where status = 'running'
       order by created_at, id
       for update`,
    )
    let recovered = 0
    for (const job of staleJobs.rows) {
      const updated = await client.query(
        `update restore_jobs
         set status = 'failed',
             completed_at = now(),
             message = '恢复进程中断，已自动结束'
         where id = $1 and status = 'running'`,
        [job.id],
      )
      if ((updated.rowCount ?? 0) !== 1) continue
      await logOperation(client, {
        userId: job.requested_by ?? undefined,
        actionType: 'restore_interrupted',
        objectType: 'backup',
        objectId: job.backup_file_id,
        newValue: {
          restoreJobId: job.id,
          status: 'failed',
        },
      })
      recovered += 1
    }
    return recovered
  })
}


export async function recordOrdinaryWriterLeaseReleaseFailure(
  pool: Queryable,
  userId: string | undefined,
  requestAborted: boolean,
) {
  await withTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '普通写请求已完成但恢复共享锁释放失败',
        '检查恢复维护锁和数据库连接状态；请求已完成，请勿重复提交',
      ],
    )
    await logOperation(client, {
      userId,
      actionType: 'ordinary_writer_outer_lease_release_failed',
      objectType: 'backup',
      objectId: 'restore-writer-barrier',
      newValue: {
        phase: 'post_handler_writer_lease_release',
        requestAborted,
        status: 'warning',
      },
    })
  }, { context: 'Ordinary writer lease-release failure evidence' })
}


export async function recordWriterAdmissionReleaseFailure(
  pool: Queryable,
  userId: string | undefined,
) {
  await withTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '普通写请求准入失败且恢复共享锁释放失败',
        '暂停重试写请求；检查恢复维护锁和数据库连接状态后再继续操作',
      ],
    )
    await logOperation(client, {
      userId,
      actionType: 'ordinary_writer_admission_release_failed',
      objectType: 'backup',
      objectId: 'restore-writer-barrier',
      newValue: {
        phase: 'pre_handler_restore_recovery',
        status: 'unknown',
      },
    })
  }, { context: 'Ordinary writer admission lease-release failure evidence' })
}
