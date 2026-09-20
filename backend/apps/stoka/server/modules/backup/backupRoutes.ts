import crypto from 'node:crypto'
import path from 'node:path'
import type { NextFunction, Request, Response } from 'express'
import multer from 'multer'
import { env } from '../../env.js'
import { HttpError } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import {
  createMutationAwareRouter,
  markMutationRequestAborted,
  registerMutationHandlerCompletion,
} from '../../shared/mutationHandlerCompletion.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import { requireAuth, requirePermission, requireRole } from '../auth/permissions.js'
import {
  blockPlatformSessionAfterRestore,
  type RestoreSessionReauthBlock,
} from '../auth/platformSessionReauth.js'
import { runCalculation } from '../calculation/calculationService.js'
import { assertProductCatalogIntegrity } from '../masterData/masterDataService.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { RETIRED_PARAMETER_KEYS } from '../parameters/parameterService.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'
import { planAmplificationPercent } from '../shared/inputValidation.js'
import {
  backupTables,
  createBackup,
  type BackupCreationOptions,
  type BackupPayload,
} from './backupService.js'
import {
  type RestoreMaintenanceBarrier,
} from './restoreMaintenanceBarrier.js'
import {
  BackupArtifactValidationError,
  deleteVerifiedPrivateBackupFile,
  readVerifiedPrivateBackupFile,
  writePrivateBackupFileAtomic,
} from './privateBackupFile.js'
import {
  CommittedReleaseEvidenceUncertainError,
  runStagedBackupTransaction,
} from './transactionProtocol.js'

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } })
const restoreConfirmationText = '确认恢复'
const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

const backupTableSet = new Set<string>(backupTables)
const retiredBackupTableSet = new Set<string>(['inventory_import_templates'])
const retiredBackupColumnsByTable: Partial<Record<(typeof backupTables)[number], readonly string[]>> = {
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
const optionalBackupTableSet = new Set<string>([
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
const preserveExistingRowsWhenMissingBackupTableSet = new Set<string>([
  'product_units',
  'pending_product_specifications',
  // Backups created before Folio consumer bindings did not own these records.
  // Preserve current rows when restoring such a snapshot rather than deleting
  // identity mappings or archive state.
  'folio_source_bindings',
  'folio_source_availability',
  'folio_business_snapshots',
])
const retiredParameterKeys = new Set<string>(RETIRED_PARAMETER_KEYS)

function backupDir(options: BackupCreationOptions = {}) {
  return path.resolve(options.directory ?? env.BACKUP_DIR)
}

function safeFileName(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'backup.json'
}

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return isTransactionCapablePool(pool)
}

function restoreErrorWithCause(message: string, cause: unknown) {
  const error = new Error(message)
  Object.defineProperty(error, 'cause', { configurable: true, value: cause })
  return error
}

class RestoreCommitOutcomeUnknownError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '恢复提交结果状态不确定，请勿重复恢复，请刷新页面确认',
      { code: 'STOKA_RESTORE_COMMIT_OUTCOME_UNKNOWN', committed: true, retryable: false },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

class RestoreBusinessReleaseEvidenceUncertainError extends CommittedReleaseEvidenceUncertainError {
  constructor(cause: unknown) {
    super(cause)
  }
}

class RestorePreparationEvidenceUncertainError extends HttpError {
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

class WriterAdmissionReleaseFailedError extends HttpError {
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

function isStableCommittedRestoreError(error: unknown): error is StableCommittedRestoreError {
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

class ImportCommitOutcomeUnknownError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '导入备份提交结果状态不确定，请勿重复导入，请刷新页面确认',
      { code: 'STOKA_BACKUP_IMPORT_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

class ImportArtifactCleanupIdentityUncertainError extends HttpError {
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

class RestoreVerificationInfrastructureError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '备份文件读取失败，请联系管理员检查备份存储',
      { code: 'STOKA_RESTORE_VERIFICATION_INFRASTRUCTURE_FAILURE', retryable: false },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

function isRestoreRoute(request: Request) {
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

async function withRestoreRunLock<T>(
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

async function recoverInterruptedRestoreJobs(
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

async function recordOrdinaryWriterLeaseReleaseFailure(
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

async function recordWriterAdmissionReleaseFailure(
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

export function rejectMutatingRoutesDuringRestore(barrier: RestoreMaintenanceBarrier) {
  return async (request: Request, _response: Response, next: NextFunction) => {
    try {
      if (!mutatingMethods.has(request.method) || isRestoreRoute(request)) {
        next()
        return
      }
      const lease = await barrier.tryEnterWriter()
      if (!lease) {
        throw new HttpError(503, '系统正在恢复备份，请稍后再试')
      }
      try {
        // Holding the shared writer lease proves that no live restore owns the
        // exclusive maintenance lock. Any persisted running row is therefore
        // residue from an interrupted process and can be closed atomically.
        await recoverInterruptedRestoreJobs(request.pool, lease.provesNoLiveRestore)
      } catch (error) {
        try {
          await lease.release()
        } catch (releaseError) {
          let cause: unknown = new AggregateError(
            [error, releaseError],
            'Stoka restore recovery and writer admission lease release both failed',
          )
          console.error(
            'Stoka writer admission failed and its restore barrier lease could not be released',
            {
              recovery: sanitizedErrorMetadata(error),
              release: sanitizedErrorMetadata(releaseError),
            },
          )
          try {
            await recordWriterAdmissionReleaseFailure(request.pool, request.currentUser?.id)
          } catch (evidenceError) {
            console.error(
              'Failed to persist Stoka writer admission lease-release evidence',
              sanitizedErrorMetadata(evidenceError),
            )
            cause = new AggregateError(
              [error, releaseError, evidenceError],
              'Stoka writer admission lease state and failure evidence are uncertain',
            )
          }
          throw new WriterAdmissionReleaseFailedError(cause)
        }
        throw error
      }
      const lifecycle = {
        aborted: Boolean(request.aborted),
        released: false,
      }
      const markAborted = () => {
        lifecycle.aborted = true
        markMutationRequestAborted(request)
      }
      request.once?.('aborted', markAborted)
      registerMutationHandlerCompletion(request, {
        markAborted: () => {
          lifecycle.aborted = true
        },
        complete: async () => {
          if (lifecycle.released) return
          lifecycle.released = true
          request.off?.('aborted', markAborted)
          try {
            await lease.release()
          } catch (error) {
            try {
              await recordOrdinaryWriterLeaseReleaseFailure(
                request.pool,
                request.currentUser?.id,
                lifecycle.aborted,
              )
              console.error(
                'Failed to release the Stoka restore writer barrier after the mutation handler completed',
                sanitizedErrorMetadata(error),
              )
            } catch (evidenceError) {
              console.error(
                'Failed to persist post-handler Stoka writer lease-release evidence',
                {
                  evidence: sanitizedErrorMetadata(evidenceError),
                  release: sanitizedErrorMetadata(error),
                },
              )
            }
          }
        },
      })
      next()
    } catch (error) {
      next(error)
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isSafeIdentifier(value: string) {
  return /^[a-z_][a-z0-9_]*$/i.test(value)
}

function quoteIdentifier(value: string) {
  if (!isSafeIdentifier(value)) {
    throw new HttpError(400, '备份文件格式不正确')
  }
  return `"${value}"`
}

function materializeRetiredTemplateSourceRules(tables: Record<string, unknown>) {
  const templates = tables.inventory_import_templates
  const settings = tables.feishu_inventory_settings
  if (!Array.isArray(templates) || !Array.isArray(settings)) return
  const templatesById = new Map(
    templates
      .filter(isRecord)
      .map((template) => [String(template.id ?? ''), template]),
  )
  for (const setting of settings) {
    if (
      !isRecord(setting)
      || (setting.source_rules !== null && setting.source_rules !== undefined)
      || typeof setting.template_id !== 'string'
    ) continue
    const template = templatesById.get(setting.template_id)
    if (
      !template
      || template.warehouse_column !== 'B'
      || template.quantity_column !== 'C'
      || Number(template.data_start_row) !== 3
      || template.quantity_unit !== 'ton'
    ) continue
    setting.source_rules = {
      totalRowPolicy: template.total_row_policy,
      sheetProductMappings: template.sheet_product_mappings,
      ignoredSheetNames: template.ignored_sheet_names ?? [],
      warehouseMappings: template.warehouse_mappings,
    }
  }
}

function parseBackupPayload(raw: string): BackupPayload {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new HttpError(400, '备份文件格式不正确')
  }

  if (!isRecord(parsed) || parsed.schemaVersion !== 3 || typeof parsed.createdAt !== 'string' || !isRecord(parsed.tables)) {
    throw new HttpError(400, '备份文件格式不正确')
  }

  const tableNames = Object.keys(parsed.tables)
  if (tableNames.some((table) => !backupTableSet.has(table) && !retiredBackupTableSet.has(table))) {
    throw new HttpError(400, '备份文件格式不正确')
  }
  for (const table of retiredBackupTableSet) {
    const rows = parsed.tables[table]
    if (rows !== undefined && (
      !Array.isArray(rows)
      || rows.some((row) => !isRecord(row) || Object.keys(row).some((column) => !isSafeIdentifier(column)))
    )) {
      throw new HttpError(400, '备份文件格式不正确')
    }
  }
  materializeRetiredTemplateSourceRules(parsed.tables)
  for (const table of retiredBackupTableSet) delete parsed.tables[table]

  for (const table of backupTables) {
    const rows = parsed.tables[table]
    if (rows === undefined) {
      if (table === 'shipment_schedule_snapshots' || table === 'shipment_schedule_lines') {
        throw new HttpError(400, '备份不包含周度到货快照，请使用更新后的完整 Stoka 备份')
      }
      if (preserveExistingRowsWhenMissingBackupTableSet.has(table)) {
        continue
      }
      if (optionalBackupTableSet.has(table)) {
        parsed.tables[table] = []
        continue
      }
      throw new HttpError(400, '备份文件格式不正确')
    }
    if (!Array.isArray(rows)) {
      throw new HttpError(400, '备份文件格式不正确')
    }
    const safeRows: Record<string, unknown>[] = []
    for (const row of rows) {
      if (!isRecord(row) || Object.keys(row).some((column) => !isSafeIdentifier(column))) {
        throw new HttpError(400, '备份文件格式不正确')
      }
      if (table === 'alerts' && row.alert_type === 'backup_failure') continue
      if (table === 'plan_amplification_publications') {
        if (rows.length > 1 || row.id !== 1 || typeof row.version !== 'number' || !Number.isInteger(row.version)
          || row.version < 0 || row.version >= 2_147_483_647 || typeof row.revision !== 'string'
          || !/^[0-9a-f-]{36}$/i.test(row.revision) || typeof row.source_key !== 'string'
          || row.source_key.length > 1000 || typeof row.published_by !== 'string' || typeof row.publisher_name !== 'string'
          || !isRecord(row.settings_json)) throw new HttpError(400, '备份中的全员计划放大设置不正确')
        for (const [planId, pct] of Object.entries(row.settings_json)) {
          if (!planId || planId.length > 128) throw new HttpError(400, '备份中的计划标识不正确')
          planAmplificationPercent(pct, '备份中的全员计划放大比例')
        }
      }
      if (table === 'customer_plans') {
        if (row.amplification_pct !== undefined) planAmplificationPercent(row.amplification_pct, '备份中的计划放大比例')
        if (row.amplification_revision !== undefined && (
          typeof row.amplification_revision !== 'number' || !Number.isInteger(row.amplification_revision)
          || row.amplification_revision < 0 || row.amplification_revision >= 2_147_483_647
        )) throw new HttpError(400, '备份中的计划放大版本不正确')
      }
      safeRows.push(row)
    }
    parsed.tables[table] = safeRows
  }

  return parsed as BackupPayload
}

async function readBackupTableColumns(pool: Queryable): Promise<Map<string, Set<string>>> {
  const columnsByTable = new Map<string, Set<string>>()
  for (const table of backupTables) {
    const result = await pool.query<{ column_name: string }>(
      `select column_name
       from information_schema.columns
       where table_schema = 'public' and table_name = $1`,
      [table],
    )
    columnsByTable.set(table, new Set(result.rows.map((row) => row.column_name)))
  }
  return columnsByTable
}

function normalizeBackupRow(table: (typeof backupTables)[number], row: Record<string, unknown>) {
  const retiredColumns = new Set(retiredBackupColumnsByTable[table] ?? [])
  const currentRow = Object.fromEntries(
    Object.entries(row).filter(([column]) => !retiredColumns.has(column)),
  )
  if (table === 'alerts' && currentRow.alert_type === 'backup_failure') {
    return null
  }
  if (
    table === 'product_customer_bindings'
    && currentRow.status !== undefined
    && currentRow.status !== 'active'
  ) {
    return null
  }
  if (table === 'parameters' && retiredParameterKeys.has(String(currentRow.key ?? ''))) {
    return null
  }
  return currentRow
}

function restoreColumnValue(table: (typeof backupTables)[number], column: string, value: unknown) {
  if (table === 'parameters' && column === 'value_json') {
    return JSON.stringify(value)
  }
  if (
    (table === 'shipment_schedule_snapshots' && (
      column === 'sheet_sources'
      || column === 'source_document'
    ))
    || (table === 'feishu_inventory_settings' && column === 'source_rules')
    || (table === 'feishu_bitable_settings' && (
      column === 'field_mapping_json'
      || column === 'last_probe_tables_json'
      || column === 'last_sync_summary_json'
    ))
    || (table === 'feishu_bitable_sync_runs' && column === 'summary_json')
    || (table === 'plan_analysis_month_baselines' && column === 'rows_json')
    || (table === 'folio_business_snapshots' && (column === 'references' || column === 'fields'))
  ) {
    return value == null ? value : JSON.stringify(value)
  }
  return value
}

async function withTransaction<T>(
  pool: Queryable,
  work: (client: Queryable) => Promise<T>,
  options: {
    context?: string
    commitOutcomeError?: (cause: unknown) => unknown
    onCommittedReleaseFailure?: (result: T, error: unknown) => Promise<void>
  } = {},
) {
  const context = options.context ?? 'Stoka restore support transaction'
  return runStagedBackupTransaction(pool, work, {
    context,
    commitOutcomeError: options.commitOutcomeError ?? ((cause) => restoreErrorWithCause(
      `${context} commit outcome is unknown`,
      cause,
    )),
    ...(options.onCommittedReleaseFailure
      ? { onCommittedReleaseFailure: options.onCommittedReleaseFailure }
      : {}),
  })
}

async function withRestoreBusinessTransaction<T>(
  pool: Queryable,
  work: (client: Queryable) => Promise<T>,
  options: {
    context: string
    commitOutcomeError: (cause: unknown) => unknown
    onCommittedReleaseFailure: (result: T, error: unknown) => Promise<void>
  },
) {
  try {
    return await withTransaction(pool, work, options)
  } catch (error) {
    if (error instanceof CommittedReleaseEvidenceUncertainError) {
      throw new RestoreBusinessReleaseEvidenceUncertainError(
        (error as Error & { cause?: unknown }).cause ?? error,
      )
    }
    throw error
  }
}

function sanitizedErrorMetadata(error: unknown) {
  return {
    name: error instanceof Error ? error.name : 'UnknownError',
    code: error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined,
  }
}

async function recordRestoreMaintenanceReleaseFailure(
  pool: Queryable,
  input: {
    backupId: string
    jobId: string
    userId: string | undefined
    error: unknown
    phase?: 'post_commit_maintenance_release' | 'post_commit_restore_run_lock_release'
  },
) {
  console.error(
    'Failed to release the Stoka restore maintenance barrier after a committed restore',
    sanitizedErrorMetadata(input.error),
  )
  await withTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '备份恢复维护锁释放失败',
        '立即检查恢复维护锁和数据库连接状态，确认后续写入是否可用',
      ],
    )
    await logOperation(client, {
      userId: input.userId,
      actionType: 'restore_maintenance_release_failed',
      objectType: 'backup',
      objectId: input.backupId,
      newValue: {
        restoreJobId: input.jobId,
        phase: input.phase ?? 'post_commit_maintenance_release',
        status: 'warning',
      },
    })
  })
}

async function recordRestoreCommitOutcomeUnknown(
  pool: Queryable,
  input: {
    backupId: string
    error: unknown
    jobId: string
    preRestoreBackupId: string | null
    userId: string | undefined
  },
) {
  console.error(
    'Stoka restore business commit outcome is unknown',
    sanitizedErrorMetadata(input.error),
  )
  await withTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '备份恢复提交结果状态不确定',
        '请勿重复恢复；立即刷新并核对恢复任务、业务数据和计算结果',
      ],
    )
    await logOperation(client, {
      userId: input.userId,
      actionType: 'restore_commit_outcome_unknown',
      objectType: 'backup',
      objectId: input.backupId,
      newValue: {
        restoreJobId: input.jobId,
        preRestoreBackupFileId: input.preRestoreBackupId,
        phase: 'business_commit',
        status: 'unknown',
      },
    })
  }, { context: 'Stoka restore commit-outcome warning evidence' })
}

async function recordRestoreBusinessReleaseFailure(
  pool: Queryable,
  input: { backupId: string; jobId: string; userId: string | undefined },
) {
  await withTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '备份恢复已提交但数据库连接释放失败',
        '恢复已提交，请勿重复恢复；检查数据库连接池和后续写入状态',
      ],
    )
    await logOperation(client, {
      userId: input.userId,
      actionType: 'restore_business_client_release_failed',
      objectType: 'backup',
      objectId: input.backupId,
      newValue: {
        restoreJobId: input.jobId,
        phase: 'post_commit_client_release',
        status: 'warning',
      },
    })
  }, { context: 'Stoka restore committed-client release warning evidence' })
}

async function recordImportedBackupDurabilityWarning(
  pool: Queryable,
  input: { backupId: string; userId: string | undefined },
) {
  await withTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '导入备份文件删除持久化确认失败',
        '检查备份目录文件系统状态并确认失败导入文件未在重启后重新出现',
      ],
    )
    await logOperation(client, {
      userId: input.userId,
      actionType: 'import_backup_artifact_durability_warning',
      objectType: 'backup',
      objectId: input.backupId,
      newValue: {
        phase: 'artifact_delete_directory_fsync',
        status: 'warning',
      },
    })
  }, { context: 'Imported backup durability-warning evidence' })
}

async function recordImportedBackupIdentityUncertain(
  pool: Queryable,
  input: { backupId: string; userId: string | undefined },
) {
  await withTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '导入备份原文件已删除但原路径身份状态不确定',
        '请勿重试导入；检查备份目录中占用原路径的替换文件并人工核对',
      ],
    )
    await logOperation(client, {
      userId: input.userId,
      actionType: 'import_backup_artifact_cleanup_identity_uncertain',
      objectType: 'backup',
      objectId: input.backupId,
      newValue: {
        originalArtifactDeleted: true,
        pathIdentityUncertain: true,
        phase: 'artifact_post_delete_path_identity',
        status: 'unknown',
      },
    })
  }, { context: 'Imported backup post-delete identity evidence' })
}

async function recordImportedBackupCommitOutcomeUnknown(
  pool: Queryable,
  input: { backupId: string; error: unknown; userId: string | undefined },
) {
  console.error(
    'Imported backup metadata commit outcome is unknown',
    sanitizedErrorMetadata(input.error),
  )
  await withTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '导入备份提交结果状态不确定',
        '请勿重复导入；刷新备份列表并核对导入记录与文件',
      ],
    )
    await logOperation(client, {
      userId: input.userId,
      actionType: 'import_backup_commit_outcome_unknown',
      objectType: 'backup',
      objectId: input.backupId,
      newValue: { phase: 'metadata_commit', status: 'unknown' },
    })
  }, { context: 'Imported backup commit-outcome warning evidence' })
}

async function recordImportedBackupReleaseFailure(
  pool: Queryable,
  input: { backupId: string; userId: string | undefined },
) {
  await withTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '导入备份已完成但数据库连接释放失败',
        '检查数据库连接池；导入记录已提交，请勿重复导入，先刷新备份列表确认',
      ],
    )
    await logOperation(client, {
      userId: input.userId,
      actionType: 'import_backup_client_release_failed',
      objectType: 'backup',
      objectId: input.backupId,
      newValue: { phase: 'metadata_post_commit_client_release', status: 'warning' },
    })
  }, { context: 'Imported backup committed-client release warning evidence' })
}

async function recordRestoreVerificationInfrastructureFailure(
  pool: Queryable,
  input: { backupId: string; userId: string | undefined },
) {
  await withTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '备份恢复文件读取或校验基础设施失败',
        '检查备份目录、文件类型、权限和文件系统健康状态后再决定是否重试',
      ],
    )
    await logOperation(client, {
      userId: input.userId,
      actionType: 'restore_verification_infrastructure_failed',
      objectType: 'backup',
      objectId: input.backupId,
      newValue: { phase: 'artifact_verification', status: 'failed' },
    })
  }, { context: 'Restore verification infrastructure-failure evidence' })
}

async function readBackup(
  pool: Queryable,
  id: string,
  backupOptions: BackupCreationOptions,
): Promise<BackupPayload> {
  const result = await pool.query<{
    file_name: string
    file_path: string
    file_size_bytes: unknown
    checksum: string | null
  }>(
    'select file_name, file_path, file_size_bytes, checksum from backup_files where id = $1',
    [id],
  )
  const row = result.rows[0]
  if (!row) {
    throw new HttpError(404, '备份文件不存在')
  }
  const expectedSize = Number(row.file_size_bytes)
  if (!row.checksum || !Number.isSafeInteger(expectedSize) || expectedSize < 0) {
    throw new HttpError(400, '备份文件校验失败，请重新导入或选择其他备份')
  }
  let body: string
  try {
    const readFile = backupOptions.io?.readVerifiedFile ?? readVerifiedPrivateBackupFile
    body = await readFile({
      directory: backupDir(backupOptions),
      fileName: row.file_name,
      filePath: row.file_path,
      expectedChecksum: row.checksum,
      expectedSize,
    })
  } catch (error) {
    if (!(error instanceof BackupArtifactValidationError)) {
      throw new RestoreVerificationInfrastructureError(error)
    }
    throw new HttpError(400, '备份文件校验失败，请重新导入或选择其他备份')
  }
  return parseBackupPayload(body)
}

async function restoreBackup(
  pool: Queryable,
  backupId: string,
  userId: string | undefined,
  backupOptions: BackupCreationOptions,
  barrier: RestoreMaintenanceBarrier,
  sessionReauthBlock?: Omit<RestoreSessionReauthBlock, 'restoreJobId'>,
) {
  let payload: BackupPayload
  try {
    payload = await readBackup(pool, backupId, backupOptions)
  } catch (error) {
    if (!(error instanceof RestoreVerificationInfrastructureError)) throw error
    console.error(
      'Stoka restore artifact verification failed because backup storage is unavailable or unsafe',
      sanitizedErrorMetadata((error as Error & { cause?: unknown }).cause),
    )
    try {
      await recordRestoreVerificationInfrastructureFailure(pool, { backupId, userId })
    } catch (evidenceError) {
      throw new RestoreVerificationInfrastructureError(new AggregateError(
        [(error as Error & { cause?: unknown }).cause ?? error, evidenceError],
        'Restore verification infrastructure failure evidence is incomplete',
      ))
    }
    throw error
  }
  const folioTables = ['folio_source_bindings', 'folio_source_availability'] as const
  let restoreRunJobId = ''
  return withRestoreRunLock(pool, async () => {
    let phase = 'maintenance'
    let jobId = ''
    let jobStarted = false
    let preRestore: Awaited<ReturnType<typeof createBackup>> | null = null
    let maintenance: Awaited<ReturnType<RestoreMaintenanceBarrier['enterMaintenance']>> | null = null
    let result: {
      id: string
      backupFileId: string
      preRestoreBackupFileId: string
      calculationRunId: string
      status: 'completed'
    } | null = null
    let failure: unknown = null
    try {
      // The exclusive advisory lock is the source of truth for a live restore.
      // Do not publish a running job until all admitted writers have drained
      // and this process owns that lock.
      maintenance = await barrier.enterMaintenance()
      phase = 'interrupted_restore_recovery'
      await recoverInterruptedRestoreJobs(pool, maintenance.provesNoLiveRestore)

      jobId = createId('RESTORE')
      restoreRunJobId = jobId
      phase = 'job_start'
      await pool.query(
        `insert into restore_jobs
          (id, backup_file_id, status, requested_by, started_at, message)
         values ($1, $2, 'running', $3, now(), '恢复中')`,
        [jobId, backupId, userId ?? null],
      )
      jobStarted = true

      phase = 'pre_restore_backup'
      preRestore = await createBackup(pool, userId, 'pre_restore', backupOptions)
      await pool.query(
        `update restore_jobs
         set pre_restore_backup_file_id = $2
         where id = $1`,
        [jobId, preRestore.id],
      )

      const calculation = await withRestoreBusinessTransaction(pool, async (client) => {
        phase = 'data_restore'
        if (payload.tables.folio_business_snapshots === undefined) {
          const currentEvidence = await client.query('select id from folio_business_snapshots limit 1')
          if (currentEvidence.rows.length) throw new HttpError(409, '此备份没有业务资料版本记录，不能覆盖已有历史引用')
        }
        const incomingBindings = payload.tables.folio_source_bindings
        const currentBindings = (await client.query<{ source_table: string; source_id: string; folio_record_id: string }>('select source_table,source_id,folio_record_id from folio_source_bindings order by source_table,source_id for update')).rows
        const incomingIdentity = Array.isArray(incomingBindings) ? incomingBindings.map(row => `${row.source_table}\u0000${row.source_id}\u0000${row.folio_record_id}`).sort() : []
        const currentIdentity = currentBindings.map(row => `${row.source_table}\u0000${row.source_id}\u0000${row.folio_record_id}`).sort()
        if (incomingIdentity.join('\n') !== currentIdentity.join('\n')) throw new HttpError(409, '备份中的 Folio 资料身份与当前资料不一致，请先在资料中心核对后再恢复')
        const retainedSources = (await client.query<{ source_table: string; source_id: string }>(
          'select source_table,source_id from folio_source_bindings union select source_table,source_id from folio_source_availability',
        )).rows
        for (const binding of retainedSources) {
          const sources = binding.source_table === 'products'
            ? [...(payload.tables.products ?? []), ...(payload.tables.pending_product_specifications ?? [])]
            : payload.tables[binding.source_table] ?? []
          if (!sources.some(row => row.id === binding.source_id)) throw new HttpError(409, '备份缺少当前 Folio 受管来源资料，请先在资料中心核对后再恢复')
        }
        const columnsByTable = await readBackupTableColumns(client)
        // Pending source confirmation receipts are tied to the state being
        // replaced and must not survive a restored business snapshot.
        await client.query('delete from feishu_inventory_source_previews')
        for (const table of [...backupTables].reverse()) {
          if (folioTables.includes(table as typeof folioTables[number])) continue
          if (preserveExistingRowsWhenMissingBackupTableSet.has(table) && payload.tables[table] === undefined) {
            continue
          }
          await client.query(table === 'alerts'
            ? "delete from alerts where alert_type <> 'backup_failure'"
            : `delete from ${table}`)
        }
        // Preview records authorize only a pending import. They are intentionally
        // not business backup data and must not survive a restored data state.
        for (const table of backupTables) {
          if (folioTables.includes(table as typeof folioTables[number])) continue
          const rows = payload.tables[table] ?? []
          for (const row of rows) {
            const normalizedRow = normalizeBackupRow(table, row)
            if (!normalizedRow) continue
            const tableColumns = columnsByTable.get(table) ?? new Set<string>()
            const columns = Object.keys(normalizedRow).filter((column) => tableColumns.has(column))
            if (columns.length === 0) continue
            const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ')
            await client.query(
              `insert into ${table} (${columns.map(quoteIdentifier).join(', ')}) values (${placeholders})`,
              columns.map((column) => restoreColumnValue(table, column, normalizedRow[column])),
            )
          }
        }
        await assertProductCatalogIntegrity(client)
        phase = 'calculation'
        const calculationResult = await runCalculation(client, { actorId: userId ?? null, trigger: 'automatic' })
        phase = 'success_audit'
        await logOperation(client, {
          userId,
          actionType: 'restore',
          objectType: 'backup',
          objectId: backupId,
          newValue: {
            restoreJobId: jobId,
            preRestoreBackupFileId: preRestore?.id,
            calculationRunId: calculationResult.calculationRunId,
          },
        })
        if (sessionReauthBlock) {
          phase = 'session_reauth_barrier'
          await blockPlatformSessionAfterRestore(client, {
            ...sessionReauthBlock,
            restoreJobId: jobId,
          })
        }
        phase = 'job_completion'
        await client.query(
          `update restore_jobs
           set status = 'completed', completed_at = now(), message = '恢复完成'
           where id = $1`,
          [jobId],
        )
        return calculationResult
      }, {
        context: 'Stoka restore business transaction',
        commitOutcomeError: (cause) => new RestoreCommitOutcomeUnknownError(cause),
        onCommittedReleaseFailure: async () => recordRestoreBusinessReleaseFailure(pool, {
          backupId,
          jobId,
          userId,
        }),
      })

      result = {
        id: jobId,
        backupFileId: backupId,
        preRestoreBackupFileId: preRestore.id,
        calculationRunId: calculation.calculationRunId,
        status: 'completed' as const,
      }
    } catch (error) {
      if (error instanceof RestoreCommitOutcomeUnknownError) {
        let outcomeUnknown: RestoreCommitOutcomeUnknownError = error
        try {
          await recordRestoreCommitOutcomeUnknown(pool, {
            backupId,
            error,
            jobId,
            preRestoreBackupId: preRestore?.id ?? null,
            userId,
          })
        } catch (evidenceError) {
          console.error(
            'Failed to persist Stoka restore commit-outcome evidence',
            sanitizedErrorMetadata(evidenceError),
          )
          outcomeUnknown = new RestoreCommitOutcomeUnknownError(new AggregateError(
            [(error as Error & { cause?: unknown }).cause ?? error, evidenceError],
            'Restore commit outcome is unknown and warning evidence is incomplete',
          ))
        }
        failure = outcomeUnknown
      } else if (
        error instanceof CommittedReleaseEvidenceUncertainError &&
        !(error instanceof RestoreBusinessReleaseEvidenceUncertainError)
      ) {
        failure = new RestorePreparationEvidenceUncertainError(
          (error as Error & { cause?: unknown }).cause ?? error,
        )
      } else {
        failure = error
      }
      if (
        jobStarted &&
        !isStableCommittedRestoreError(failure)
      ) {
        try {
          await withTransaction(pool, async (client) => {
            await client.query(
              `update restore_jobs
               set status = 'failed', completed_at = now(), message = '恢复失败'
               where id = $1`,
              [jobId],
            )
            await logOperation(client, {
              userId,
              actionType: 'restore_failed',
              objectType: 'backup',
              objectId: backupId,
              newValue: {
                restoreJobId: jobId,
                preRestoreBackupFileId: preRestore?.id ?? null,
                phase,
                status: 'failed',
              },
            })
          })
        } catch (evidenceError) {
          failure = new AggregateError(
            [failure, evidenceError],
            'Stoka restore failed and failure evidence could not be persisted',
          )
        }
      }
    }

    if (maintenance) {
      try {
        await maintenance.release()
      } catch (releaseError) {
        const committedFailure = isStableCommittedRestoreError(failure)
        if (committedFailure || result) {
          let evidenceError: unknown = null
          try {
            await recordRestoreMaintenanceReleaseFailure(pool, {
              backupId,
              error: releaseError,
              jobId: result?.id ?? jobId,
              userId,
            })
          } catch (error) {
            evidenceError = error
            console.error(
              'Failed to persist committed restore maintenance-release evidence',
              sanitizedErrorMetadata(error),
            )
          }
          const causes = [
            ...(failure === null
              ? []
              : [(failure as Error & { cause?: unknown }).cause ?? failure]),
            releaseError,
            ...(evidenceError === null ? [] : [evidenceError]),
          ]
          if (failure instanceof RestoreCommitOutcomeUnknownError) {
            failure = new RestoreCommitOutcomeUnknownError(new AggregateError(
              causes,
              'Restore commit outcome is unknown and maintenance release also failed',
            ))
          } else if (failure instanceof RestoreBusinessReleaseEvidenceUncertainError || evidenceError !== null) {
            failure = new RestoreBusinessReleaseEvidenceUncertainError(new AggregateError(
              causes,
              'Committed restore maintenance release evidence is uncertain',
            ))
          }
        } else if (failure !== null) {
          failure = new AggregateError(
            [failure, releaseError],
            'Stoka restore and maintenance release both failed',
          )
        }
      }
    }

    if (failure !== null) throw failure
    if (!result) throw new Error('Stoka restore completed without a result')
    return result
  }, async (committedResult, releaseError) => {
    await recordRestoreMaintenanceReleaseFailure(pool, {
      backupId,
      error: releaseError,
      jobId: committedResult?.id ?? restoreRunJobId,
      phase: 'post_commit_restore_run_lock_release',
      userId,
    })
  })
}

export function createBackupRoutes(
  backupOptions: BackupCreationOptions,
  barrier: RestoreMaintenanceBarrier,
) {
  const router = createMutationAwareRouter()
  const adminOnly = [requireAuth, requireRole('admin'), requirePermission('system.backups.manage')]

  router.get('/backups', ...adminOnly, async (request, response, next) => {
    try {
      const result = await request.pool.query('select * from backup_files order by created_at desc')
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.get('/backups/alerts', ...adminOnly, async (request, response, next) => {
    try {
      const result = await request.pool.query(
        `select *
         from alerts
         where calculation_run_id is null
           and alert_type = 'backup_failure'
           and status = 'open'
         order by created_at desc, id desc`,
      )
      response.json({ rows: result.rows })
    } catch (error) {
      next(error)
    }
  })

  router.post('/backups', ...adminOnly, async (request, response, next) => {
    try {
      response.status(201).json({
        row: await createBackup(request.pool, request.currentUser?.id, 'manual', backupOptions),
      })
    } catch (error) {
      next(error)
    }
  })

  router.post('/backups/import', ...adminOnly, upload.single('file'), async (request, response, next) => {
    try {
      if (!request.file) {
        response.status(400).json({ message: '请选择备份文件' })
        return
      }
      const payload = parseBackupPayload(request.file.buffer.toString('utf8'))
      const id = createId('BACKUP')
      const fileName = `imported-${Date.now()}-${id.slice('BACKUP-'.length)}-${safeFileName(request.file.originalname || 'backup.json')}`
      const directory = backupDir(backupOptions)
      const filePath = path.join(directory, fileName)
      const body = JSON.stringify(payload, null, 2)
      const writeImportedFile = backupOptions.io?.writePrivateFileAtomic ?? writePrivateBackupFileAtomic
      const readImportedFile = backupOptions.io?.readVerifiedFile ?? readVerifiedPrivateBackupFile
      const deleteImportedFile = backupOptions.io?.deleteVerifiedFile ?? deleteVerifiedPrivateBackupFile
      await writeImportedFile(filePath, body)
      const fileSizeBytes = Buffer.byteLength(body)
      const checksum = crypto.createHash('sha256').update(body).digest('hex')
      try {
        await readImportedFile({
          directory,
          fileName,
          filePath,
          expectedChecksum: checksum,
          expectedSize: fileSizeBytes,
        })
        await withTransaction(request.pool, async (client) => {
          await client.query(
            `insert into backup_files
              (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_by, completed_at, message)
             values ($1, $2, $3, $4, $5, 'imported', 'completed', $6, now(), '导入完成')`,
            [id, fileName, filePath, fileSizeBytes, checksum, request.currentUser?.id ?? null],
          )
          await logOperation(client, {
            userId: request.currentUser?.id,
            actionType: 'import',
            objectType: 'backup',
            objectId: id,
            newValue: { fileName, fileSizeBytes, checksum },
          })
        }, {
          context: 'Imported backup metadata transaction',
          commitOutcomeError: (cause) => new ImportCommitOutcomeUnknownError(cause),
          onCommittedReleaseFailure: async () => recordImportedBackupReleaseFailure(request.pool, {
            backupId: id,
            userId: request.currentUser?.id,
          }),
        })
      } catch (error) {
        if (error instanceof CommittedReleaseEvidenceUncertainError) {
          throw error
        }
        if (error instanceof ImportCommitOutcomeUnknownError) {
          try {
            await recordImportedBackupCommitOutcomeUnknown(request.pool, {
              backupId: id,
              error,
              userId: request.currentUser?.id,
            })
          } catch (evidenceError) {
            console.error(
              'Failed to persist imported backup commit-outcome evidence',
              sanitizedErrorMetadata(evidenceError),
            )
            throw new ImportCommitOutcomeUnknownError(new AggregateError(
              [(error as Error & { cause?: unknown }).cause ?? error, evidenceError],
              'Imported backup commit outcome is unknown and warning evidence is incomplete',
            ))
          }
          throw error
        }
        let deletion: Awaited<ReturnType<typeof deleteImportedFile>>
        try {
          deletion = await deleteImportedFile({
            directory,
            fileName,
            filePath,
            expectedChecksum: checksum,
            expectedSize: fileSizeBytes,
          })
        } catch (cleanupError) {
          throw new AggregateError(
            [error, cleanupError],
            'Imported backup persistence and artifact cleanup failed',
          )
        }
        if (deletion === 'post_delete_identity_uncertain') {
          let cause: unknown = error
          try {
            await recordImportedBackupIdentityUncertain(request.pool, {
              backupId: id,
              userId: request.currentUser?.id,
            })
          } catch (evidenceError) {
            console.error(
              'Failed to persist imported backup post-delete identity evidence',
              sanitizedErrorMetadata(evidenceError),
            )
            cause = new AggregateError(
              [error, evidenceError],
              'Imported backup path identity and warning evidence are uncertain',
            )
          }
          throw new ImportArtifactCleanupIdentityUncertainError(cause)
        }
        if (deletion === 'deleted_with_durability_warning') {
          try {
            await recordImportedBackupDurabilityWarning(request.pool, {
              backupId: id,
              userId: request.currentUser?.id,
            })
          } catch (evidenceError) {
            throw new AggregateError(
              [error, evidenceError],
              'Imported backup persistence and artifact cleanup evidence failed',
            )
          }
        }
        throw error
      }
      response.status(201).json({ row: { id, fileName, filePath, fileSizeBytes, checksum } })
    } catch (error) {
      next(error)
    }
  })

  router.post('/backups/:id/restore', ...adminOnly, async (request, response, next) => {
    try {
      if (!isRecord(request.body) || request.body.confirmation !== restoreConfirmationText) {
        throw new HttpError(400, `请输入${restoreConfirmationText}后再恢复备份`)
      }
      response.json({
        row: await restoreBackup(
          request.pool,
          String(request.params.id),
          request.currentUser?.id,
          backupOptions,
          barrier,
          request.platformAuth && request.currentUser
            ? {
                ...request.platformAuth,
                stokaUserId: request.currentUser.id,
              }
            : undefined,
        ),
      })
    } catch (error) {
      next(error)
    }
  })

  return router
}
