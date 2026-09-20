import crypto from 'node:crypto'
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { env } from '../../env.js'
import { HttpError } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import {
  deleteVerifiedPrivateBackupFile,
  isMissingBackupArtifactError,
  readVerifiedPrivateBackupFile,
  validatePrivateBackupFileLocation,
  writePrivateBackupFileAtomic,
  type VerifiedPrivateBackupFileInput,
} from './privateBackupFile.js'
import {
  CommittedReleaseEvidenceUncertainError,
  runStagedBackupTransaction,
} from './transactionProtocol.js'

export const backupTables = [
  'product_units',
  'pending_product_specifications',
  'folio_source_bindings',
  'folio_source_availability',
  'folio_business_snapshots',
  'products',
  'customers',
  'product_customer_bindings',
  'product_customer_substitutions',
  'warehouses',
  'parameters',
  'customer_plan_split_templates',
  'customer_plan_split_template_lines',
  'customer_plans',
  'customer_plan_splits',
  'plan_analysis_month_baselines',
  'plan_amplification_publications',
  'actual_pickups',
  'feishu_inventory_settings',
  'feishu_bitable_settings',
  'feishu_bitable_sync_runs',
  'business_calendar_days',
  'inventories',
  'inventory_snapshots',
  'shipments',
  'shipment_schedule_snapshots',
  'shipment_schedule_lines',
  'shipment_import_mapping_revisions',
  'shipment_import_mappings',
  'calculation_runs',
  'coverage_period_cells',
  'allocations',
  'shortages',
  'alerts',
  'warehouse_replenishment_requirements',
] as const

export type BackupPayload = {
  schemaVersion: 3
  createdAt: string
  tables: Record<string, Record<string, unknown>[]>
}

export type BackupType = 'manual' | 'pre_restore' | 'automatic'
export const AUTOMATIC_BACKUP_LOCK_KEY = 821074001
// A backup normally only holds a short repeatable-read snapshot and writes one
// JSON artifact. One hour leaves ample room for a large deployment backup while
// ensuring a process crash cannot leave the deployment gate blocked forever.
export const STALE_RUNNING_BACKUP_MAX_AGE_MS = 60 * 60 * 1000
export const STALE_RUNNING_BACKUP_FAILURE_MESSAGE = '备份进程中断，已自动结束'

export type BackupFileIo = {
  mkdir: typeof mkdir
  writeFile: typeof writeFile
  stat: typeof stat
  unlink: typeof unlink
  deleteVerifiedFile?: typeof deleteVerifiedPrivateBackupFile
  readVerifiedFile?: typeof readVerifiedPrivateBackupFile
  writePrivateFileAtomic?: typeof writePrivateBackupFileAtomic
}

export type BackupCreationOptions = {
  directory?: string
  io?: BackupFileIo
  now?: () => Date
}

export type AutomaticBackupLockLease = {
  release: () => Promise<void>
}

export type AutomaticBackupLock = {
  tryAcquire: () => Promise<AutomaticBackupLockLease | null>
}

type AutomaticBackupCycleOptions = BackupCreationOptions & {
  retentionDays: number
  lock?: AutomaticBackupLock
}

const defaultBackupFileIo: BackupFileIo = {
  mkdir,
  writeFile,
  stat,
  unlink,
  deleteVerifiedFile: deleteVerifiedPrivateBackupFile,
  readVerifiedFile: readVerifiedPrivateBackupFile,
  writePrivateFileAtomic: writePrivateBackupFileAtomic,
}

function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
  return isTransactionCapablePool(pool)
}

/**
 * Close backup rows that could only have been left by an interrupted process.
 *
 * The status predicate makes this safe to run repeatedly: once a row has been
 * reconciled it cannot produce another audit row. Callers provide `now` in
 * tests so the staleness decision remains deterministic.
 */
export async function recoverStaleRunningBackups(
  pool: Queryable,
  options: { now?: Date } = {},
): Promise<number> {
  const staleBefore = new Date((options.now ?? new Date()).getTime() - STALE_RUNNING_BACKUP_MAX_AGE_MS)
  return withBackupTransaction(pool, async (client) => {
    const staleBackups = await client.query<{
      backup_type: BackupType
      created_by: string | null
      id: string
    }>(
      `select id, created_by, backup_type
       from backup_files
       where status = 'running' and created_at <= $1
       order by created_at, id
       for update`,
      [staleBefore],
    )
    let recovered = 0
    for (const backup of staleBackups.rows) {
      const updated = await client.query(
        `update backup_files
         set status = 'failed', completed_at = now(), message = $2
         where id = $1 and status = 'running'`,
        [backup.id, STALE_RUNNING_BACKUP_FAILURE_MESSAGE],
      )
      if ((updated.rowCount ?? 0) !== 1) continue
      await logOperation(client, {
        userId: backup.created_by ?? undefined,
        actionType: 'backup_interrupted',
        objectType: 'backup',
        objectId: backup.id,
        newValue: {
          backupType: backup.backup_type,
          status: 'failed',
        },
      })
      recovered += 1
    }
    return recovered
  }, { context: 'Stoka stale backup recovery transaction' })
}

function errorWithCause(message: string, cause: unknown) {
  const error = new Error(message)
  Object.defineProperty(error, 'cause', { configurable: true, value: cause })
  return error
}

class BackupCommitOutcomeUnknownError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '备份提交结果状态不确定，请勿重复创建备份，请刷新页面确认',
      { code: 'STOKA_BACKUP_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

class AutomaticBackupFailureRecordedError extends Error {
  constructor(cause: unknown) {
    super('Automatic backup failed with complete persisted failure evidence')
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

class BackupSnapshotReleaseEvidenceIncompleteError extends Error {
  constructor(cause: unknown) {
    super('Backup snapshot completed but its client release evidence is incomplete')
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

class BackupArtifactCleanupIdentityUncertainError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '备份原文件已删除，但原路径身份状态不确定，请勿重试',
      {
        code: 'STOKA_BACKUP_ARTIFACT_CLEANUP_IDENTITY_UNCERTAIN',
        committed: false,
        retryable: false,
      },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

type RetentionPostDeleteEvidencePhase = 'durability_warning' | 'success_audit'

class RetentionPostDeleteEvidenceUncertainError extends HttpError {
  readonly evidencePhase: RetentionPostDeleteEvidencePhase

  constructor(cause: unknown, evidencePhase: RetentionPostDeleteEvidencePhase) {
    super(
      500,
      '自动备份文件和元数据已删除，但后续证据状态不确定，请勿重试',
      {
        code: 'STOKA_RETENTION_POST_DELETE_EVIDENCE_UNCERTAIN',
        committed: true,
        retryable: false,
      },
    )
    this.evidencePhase = evidencePhase
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

class RetentionMetadataCommitOutcomeUnknownError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '自动备份保留元数据提交结果状态不确定，请勿重试，请检查告警和备份文件',
      { code: 'STOKA_RETENTION_METADATA_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

class RetentionCleanupCommitOutcomeUnknownError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '自动备份保留清理已完成，但成功审计提交结果状态不确定，请勿重试',
      {
        code: 'STOKA_RETENTION_CLEANUP_COMMIT_OUTCOME_UNKNOWN',
        committed: true,
        retryable: false,
      },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

class RetentionPostDeleteIdentityUncertainError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '自动备份原文件已删除，但原路径身份状态不确定，请勿重试',
      {
        code: 'STOKA_RETENTION_POST_DELETE_IDENTITY_UNCERTAIN',
        committed: true,
        retryable: false,
      },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

class RetentionMetadataRestoreCommitOutcomeUnknownError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '自动备份保留元数据补偿提交结果状态不确定，请勿重试，请人工核对记录与文件',
      { code: 'STOKA_RETENTION_METADATA_RESTORE_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}

function genericBackupCommitOutcomeError(context: string, cause: unknown) {
  return errorWithCause(`${context} commit outcome is unknown`, cause)
}

async function withBackupTransaction<T>(
  pool: Queryable,
  work: (client: Queryable) => Promise<T>,
  options: {
    context?: string
    commitOutcomeError?: (cause: unknown) => unknown
    onCommittedReleaseFailure?: (result: T, error: unknown) => Promise<void>
  } = {},
): Promise<T> {
  const context = options.context ?? 'Stoka backup metadata transaction'
  return runStagedBackupTransaction(pool, work, {
    context,
    commitOutcomeError: options.commitOutcomeError ?? ((cause) => genericBackupCommitOutcomeError(context, cause)),
    ...(options.onCommittedReleaseFailure
      ? { onCommittedReleaseFailure: options.onCommittedReleaseFailure }
      : {}),
  })
}

function backupDirectory(options: BackupCreationOptions) {
  return path.resolve(options.directory ?? env.BACKUP_DIR)
}

function numericBackupFileSize(value: unknown) {
  const numeric = typeof value === 'bigint' ? Number(value) : Number(value)
  if (!Number.isSafeInteger(numeric) || numeric < 0) {
    throw new Error('Backup artifact recorded size is invalid')
  }
  return numeric
}

function retentionArtifactInput(
  row: AutomaticBackupRow,
  options: BackupCreationOptions,
): VerifiedPrivateBackupFileInput {
  if (!row.checksum) throw new Error('Backup artifact recorded checksum is missing')
  const input = {
    directory: backupDirectory(options),
    fileName: row.file_name,
    filePath: row.file_path,
    expectedChecksum: row.checksum,
    expectedSize: numericBackupFileSize(row.file_size_bytes),
  }
  validatePrivateBackupFileLocation(input)
  return input
}

async function readAllBackupTables(executor: Queryable): Promise<BackupPayload['tables']> {
  const tables: BackupPayload['tables'] = {}
  for (const table of backupTables) {
    const result = await executor.query(table === 'alerts'
      ? "select * from alerts where alert_type <> 'backup_failure'"
      : table === 'plan_analysis_month_baselines'
        // Preserve SQL DATE values through JSON in every Node process timezone.
        ? `select to_char(month, 'YYYY-MM-DD') as month, state, source_key,
                  to_char(captured_business_date, 'YYYY-MM-DD') as captured_business_date,
                  captured_at, frozen_at, row_count, rows_json, created_at, updated_at
           from plan_analysis_month_baselines`
        : `select * from ${table}`)
    tables[table] = result.rows as Record<string, unknown>[]
  }
  return tables
}

async function snapshotBackupTables(
  pool: Queryable,
  input: { backupId: string; backupType: BackupType; userId?: string },
): Promise<BackupPayload['tables']> {
  try {
    return await runStagedBackupTransaction(pool, readAllBackupTables, {
      beginSql: 'begin isolation level repeatable read read only',
      context: 'Stoka backup snapshot transaction',
      commitOutcomeError: (cause) => genericBackupCommitOutcomeError(
        'Stoka backup snapshot transaction',
        cause,
      ),
      onCommittedReleaseFailure: async () => recordBackupSnapshotReleaseWarning(pool, input),
    })
  } catch (error) {
    if (!(error instanceof CommittedReleaseEvidenceUncertainError)) throw error
    throw new BackupSnapshotReleaseEvidenceIncompleteError(
      (error as Error & { cause?: unknown }).cause ?? error,
    )
  }
}

function sanitizedBackupErrorMetadata(error: unknown) {
  return {
    name: error instanceof Error ? error.name : 'UnknownError',
    code: error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined,
  }
}

async function recordBackupSafetyWarning(
  pool: Queryable,
  input: {
    actionType: string
    backupId: string
    backupType: BackupType
    phase: string
    reason: string
    suggestedAction: string
    status: 'unknown' | 'warning'
    userId?: string
    details?: Record<string, unknown>
  },
) {
  await withBackupTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [createId('ALERT'), input.reason, input.suggestedAction],
    )
    await logOperation(client, {
      userId: input.userId,
      actionType: input.actionType,
      objectType: 'backup',
      objectId: input.backupId,
      newValue: {
        backupType: input.backupType,
        phase: input.phase,
        status: input.status,
        ...(input.details ?? {}),
      },
    })
  }, { context: `Stoka backup ${input.phase} warning evidence` })
}

async function recordBackupCommitOutcomeUnknown(
  pool: Queryable,
  input: { backupId: string; backupType: BackupType; userId?: string; error: unknown },
) {
  console.error(
    'Stoka backup completion commit outcome is unknown',
    sanitizedBackupErrorMetadata(input.error),
  )
  await recordBackupSafetyWarning(pool, {
    actionType: 'backup_commit_outcome_unknown',
    backupId: input.backupId,
    backupType: input.backupType,
    phase: 'completion_commit',
    reason: '备份提交结果状态不确定',
    suggestedAction: '请勿重复创建备份，立即刷新备份列表并核对文件和记录状态',
    status: 'unknown',
    userId: input.userId,
  })
}

async function recordBackupCompletionReleaseWarning(
  pool: Queryable,
  input: { backupId: string; backupType: BackupType; userId?: string },
) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'backup_completion_client_release_failed',
    backupId: input.backupId,
    backupType: input.backupType,
    phase: 'post_commit_client_release',
    reason: '备份完成但数据库连接释放失败',
    suggestedAction: '检查数据库连接池状态；备份已完成，请勿重复创建',
    status: 'warning',
    userId: input.userId,
  })
}

async function recordBackupSnapshotReleaseWarning(
  pool: Queryable,
  input: { backupId: string; backupType: BackupType; userId?: string },
) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'backup_snapshot_client_release_failed',
    backupId: input.backupId,
    backupType: input.backupType,
    phase: 'snapshot_post_commit_client_release',
    reason: '备份快照已完成但数据库连接释放失败',
    suggestedAction: '检查数据库连接池状态；请勿重复创建，先刷新备份列表确认当前任务',
    status: 'warning',
    userId: input.userId,
  })
}

async function recordBackupArtifactDurabilityWarning(
  pool: Queryable,
  input: { backupId: string; backupType: BackupType; userId?: string },
) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'backup_artifact_delete_durability_warning',
    backupId: input.backupId,
    backupType: input.backupType,
    phase: 'artifact_delete_directory_fsync',
    reason: '备份文件删除持久化确认失败',
    suggestedAction: '检查备份目录文件系统状态并确认失败备份文件未在重启后重新出现',
    status: 'warning',
    userId: input.userId,
  })
}

async function recordBackupArtifactIdentityUncertain(
  pool: Queryable,
  input: { backupId: string; backupType: BackupType; userId?: string },
) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'backup_artifact_cleanup_identity_uncertain',
    backupId: input.backupId,
    backupType: input.backupType,
    phase: 'artifact_post_delete_path_identity',
    reason: '备份原文件已删除但原路径身份状态不确定',
    suggestedAction: '请勿重试创建；检查备份目录中占用原路径的替换文件并人工核对',
    status: 'unknown',
    userId: input.userId,
    details: {
      originalArtifactDeleted: true,
      pathIdentityUncertain: true,
    },
  })
}

export async function createBackup(
  pool: Queryable,
  userId: string | undefined,
  backupType: BackupType,
  options: BackupCreationOptions = {},
) {
  const io = options.io ?? defaultBackupFileIo
  const now = options.now ?? (() => new Date())
  const directory = backupDirectory(options)
  const createdAt = now()
  const stamp = createdAt.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')
  const id = createId('BACKUP')
  const fileName = `${backupType}-stoka-${stamp}-${id.slice('BACKUP-'.length)}.json`
  const filePath = path.join(directory, fileName)
  await pool.query(
    `insert into backup_files
      (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_by, message)
     values ($1, $2, $3, 0, null, $4, 'running', $5, '备份中')`,
    [id, fileName, filePath, backupType, userId ?? null],
  )
  let fileCreated = false
  let artifactInput: VerifiedPrivateBackupFileInput | null = null
  try {
    const tables = await snapshotBackupTables(pool, {
      backupId: id,
      backupType,
      userId,
    })
    const payload: BackupPayload = {
      schemaVersion: 3,
      createdAt: createdAt.toISOString(),
      tables,
    }
    const body = JSON.stringify(payload, null, 2)
    let fileSizeBytes = Buffer.byteLength(body)
    const checksum = crypto.createHash('sha256').update(body).digest('hex')
    artifactInput = {
      directory,
      fileName,
      filePath,
      expectedChecksum: checksum,
      expectedSize: fileSizeBytes,
    }
    if (io.writePrivateFileAtomic) {
      await io.writePrivateFileAtomic(filePath, body)
    } else {
      // Test adapters can supply the smaller legacy interface. Keep even this
      // fallback private and no-replace; production uses the atomic writer.
      await io.mkdir(directory, { recursive: true, mode: 0o700 })
      await io.writeFile(filePath, body, { flag: 'wx', mode: 0o600 })
    }
    fileCreated = true
    if (io.readVerifiedFile) {
      await io.readVerifiedFile(artifactInput)
    } else {
      // Preserve the lightweight legacy test-adapter contract. Production's
      // default adapter always takes the descriptor-verified branch and never
      // path-stats the published artifact.
      const fileStats = await io.stat(filePath)
      if (!Number.isSafeInteger(fileStats.size) || fileStats.size < 0) {
        throw new Error('Backup artifact size is invalid')
      }
      fileSizeBytes = fileStats.size
      artifactInput.expectedSize = fileSizeBytes
    }
    await withBackupTransaction(pool, async (client) => {
      await client.query(
        `update backup_files
         set file_size_bytes = $2,
             checksum = $3,
             status = 'completed',
             completed_at = now(),
             message = '备份完成'
         where id = $1`,
        [id, fileSizeBytes, checksum],
      )
      await logOperation(client, {
        userId,
        actionType: 'create',
        objectType: 'backup',
        objectId: id,
        newValue: { fileName, backupType, checksum },
      })
    }, {
      context: 'Stoka backup completion transaction',
      commitOutcomeError: (cause) => new BackupCommitOutcomeUnknownError(cause),
      onCommittedReleaseFailure: async () => recordBackupCompletionReleaseWarning(pool, {
        backupId: id,
        backupType,
        userId,
      }),
    })
    return { id, fileName, filePath, fileSizeBytes, checksum, backupType, status: 'completed' }
  } catch (error) {
    if (error instanceof CommittedReleaseEvidenceUncertainError) {
      throw error
    }
    if (error instanceof BackupCommitOutcomeUnknownError) {
      try {
        await recordBackupCommitOutcomeUnknown(pool, {
          backupId: id,
          backupType,
          error,
          userId,
        })
      } catch (evidenceError) {
        console.error(
          'Failed to persist Stoka backup commit-outcome evidence',
          sanitizedBackupErrorMetadata(evidenceError),
        )
        const cause = new AggregateError(
          [(error as Error & { cause?: unknown }).cause ?? error, evidenceError],
          'Backup commit outcome is unknown and warning evidence is incomplete',
        )
        throw new BackupCommitOutcomeUnknownError(cause)
      }
      throw error
    }

    const cleanupErrors: unknown[] = []
    let identityUncertainCause: unknown | null = null
    if (fileCreated) {
      try {
        if (io.deleteVerifiedFile && artifactInput) {
          const deletion = await io.deleteVerifiedFile(artifactInput)
          if (deletion === 'post_delete_identity_uncertain') {
            identityUncertainCause = error
            try {
              await recordBackupArtifactIdentityUncertain(pool, {
                backupId: id,
                backupType,
                userId,
              })
            } catch (evidenceError) {
              console.error(
                'Failed to persist failed-backup post-delete identity evidence',
                sanitizedBackupErrorMetadata(evidenceError),
              )
              identityUncertainCause = new AggregateError(
                [error, evidenceError],
                'Failed-backup path identity and warning evidence are uncertain',
              )
            }
          } else if (deletion === 'deleted_with_durability_warning') {
            await recordBackupArtifactDurabilityWarning(pool, {
              backupId: id,
              backupType,
              userId,
            })
          }
        } else {
          await io.unlink(filePath)
        }
      } catch (cleanupError) {
        if (!isMissingFileError(cleanupError)) cleanupErrors.push(cleanupError)
      }
    }
    const message = backupType === 'automatic' ? '自动备份失败' : '备份失败'
    try {
      await withBackupTransaction(pool, async (client) => {
        await client.query(
          `update backup_files
           set status = 'failed', completed_at = now(), message = $2
           where id = $1`,
          [id, message],
        )
        if (backupType !== 'automatic') return
        await client.query(
          `insert into alerts
            (id, alert_type, risk_level, reason, suggested_action)
           values ($1, 'backup_failure', 'P1', $2, $3)`,
          [createId('ALERT'), message, '检查备份目录和数据库状态后重试'],
        )
        await logOperation(client, {
          actionType: 'automatic_backup_failed',
          objectType: 'backup',
          objectId: id,
          newValue: { backupType, status: 'failed' },
        })
      })
    } catch (evidenceError) {
      cleanupErrors.push(evidenceError)
    }
    if (identityUncertainCause !== null) {
      const cause = cleanupErrors.length === 0
        ? identityUncertainCause
        : new AggregateError(
            [identityUncertainCause, ...cleanupErrors],
            'Failed-backup path identity and failure evidence are uncertain',
          )
      throw new BackupArtifactCleanupIdentityUncertainError(cause)
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        'Stoka backup creation failed and cleanup or failure evidence was incomplete',
      )
    }
    if (backupType === 'automatic') {
      throw new AutomaticBackupFailureRecordedError(error)
    }
    throw error
  }
}

function isMissingFileError(error: unknown) {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
}

async function hasRestoreReference(pool: Queryable, backupId: string) {
  const result = await pool.query(
    `select 1
     from restore_jobs
     where backup_file_id = $1
        or pre_restore_backup_file_id = $1
     limit 1`,
    [backupId],
  )
  return (result.rowCount ?? result.rows.length) > 0
}

async function logRetentionCleanup(pool: Queryable, backupId: string) {
  await logOperation(pool, {
    actionType: 'retention_cleanup',
    objectType: 'backup',
    objectId: backupId,
    newValue: { deleted: true, backupType: 'automatic' },
  })
}

type AutomaticBackupRow = {
  id: string
  file_name: string
  file_path: string
  file_size_bytes: unknown
  checksum: string | null
  backup_type: string
  status: string
  created_by: string | null
  created_at: unknown
  completed_at: unknown
  message: string | null
}

async function removeAutomaticBackupMetadata(
  pool: Queryable,
  row: AutomaticBackupRow,
): Promise<'deleted' | 'referenced' | 'missing'> {
  return withBackupTransaction(pool, async (client) => {
    if (await hasRestoreReference(client, row.id)) {
      return 'referenced'
    }
    const deleted = await client.query('delete from backup_files where id = $1 returning id', [row.id])
    if ((deleted.rowCount ?? deleted.rows.length) === 0) {
      return 'missing'
    }
    return 'deleted'
  }, {
    context: 'Automatic backup retention metadata transaction',
    commitOutcomeError: (cause) => new RetentionMetadataCommitOutcomeUnknownError(cause),
    onCommittedReleaseFailure: async () => recordRetentionMetadataReleaseWarning(pool, row.id),
  })
}

async function recordRetentionMetadataReleaseWarning(pool: Queryable, backupId: string) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'automatic_backup_retention_metadata_client_release_failed',
    backupId,
    backupType: 'automatic',
    phase: 'retention_metadata_post_commit_client_release',
    reason: '自动备份保留元数据已提交但数据库连接释放失败',
    suggestedAction: '检查数据库连接池；请勿重试清理，先核对备份记录和文件状态',
    status: 'warning',
  })
}

async function recordRetentionMetadataCommitOutcomeUnknown(pool: Queryable, backupId: string) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'automatic_backup_retention_commit_outcome_unknown',
    backupId,
    backupType: 'automatic',
    phase: 'retention_metadata_commit',
    reason: '自动备份保留元数据提交结果状态不确定',
    suggestedAction: '请勿重试；核对备份记录与保留的文件，确认后人工处理孤立文件',
    status: 'unknown',
    details: { fileRetained: true },
  })
}

async function recordRetentionSuccessAuditReleaseWarning(pool: Queryable, backupId: string) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'automatic_backup_retention_success_audit_client_release_failed',
    backupId,
    backupType: 'automatic',
    phase: 'retention_success_audit_post_commit_client_release',
    reason: '自动备份保留清理成功审计已提交但数据库连接释放失败',
    suggestedAction: '检查数据库连接池；文件和元数据已清理，请勿重复执行',
    status: 'warning',
  })
}

async function recordRetentionCleanupCommitOutcomeUnknown(pool: Queryable, backupId: string) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'automatic_backup_retention_success_audit_commit_outcome_unknown',
    backupId,
    backupType: 'automatic',
    phase: 'retention_success_audit_commit',
    reason: '自动备份保留清理已完成但成功审计提交结果状态不确定',
    suggestedAction: '文件和元数据已清理，请勿重试；核对成功审计是否已写入',
    status: 'unknown',
    details: { fileDeleted: true, metadataDeleted: true },
  })
}

async function recordRetentionCleanupSuccess(pool: Queryable, backupId: string) {
  await withBackupTransaction(pool, async (client) => {
    await logRetentionCleanup(client, backupId)
  }, {
    context: 'Automatic backup retention success-audit transaction',
    commitOutcomeError: (cause) => new RetentionCleanupCommitOutcomeUnknownError(cause),
    onCommittedReleaseFailure: async () => recordRetentionSuccessAuditReleaseWarning(pool, backupId),
  })
}

async function restoreAutomaticBackupMetadata(pool: Queryable, row: AutomaticBackupRow) {
  await withBackupTransaction(pool, async (client) => {
    await client.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status,
         created_by, created_at, completed_at, message)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (id) do nothing`,
      [
        row.id,
        row.file_name,
        row.file_path,
        row.file_size_bytes,
        row.checksum,
        row.backup_type,
        row.status,
        row.created_by,
        row.created_at,
        row.completed_at,
        row.message,
      ],
    )
  }, {
    context: 'Automatic backup retention metadata-restoration transaction',
    commitOutcomeError: (cause) => new RetentionMetadataRestoreCommitOutcomeUnknownError(cause),
    onCommittedReleaseFailure: async () => recordBackupSafetyWarning(pool, {
      actionType: 'automatic_backup_retention_metadata_restore_client_release_failed',
      backupId: row.id,
      backupType: 'automatic',
      phase: 'retention_metadata_restore_post_commit_client_release',
      reason: '自动备份保留元数据补偿已提交但数据库连接释放失败',
      suggestedAction: '检查数据库连接池；请勿重试，先核对记录与文件状态',
      status: 'warning',
    }),
  })
}

async function recordRetentionMetadataRestoreCommitOutcomeUnknown(pool: Queryable, backupId: string) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'automatic_backup_retention_metadata_restore_commit_outcome_unknown',
    backupId,
    backupType: 'automatic',
    phase: 'retention_metadata_restore_commit',
    reason: '自动备份保留元数据补偿提交结果状态不确定',
    suggestedAction: '请勿重试；人工核对备份记录是否存在以及文件是否仍保留',
    status: 'unknown',
    details: { fileRetained: true },
  })
}

async function recordRetentionCleanupFailure(pool: Queryable, backupId: string) {
  await withBackupTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [createId('ALERT'), '自动备份保留清理失败', '检查备份目录权限和备份引用后重试'],
    )
    await logOperation(client, {
      actionType: 'automatic_backup_retention_failed',
      objectType: 'backup',
      objectId: backupId,
      newValue: { backupType: 'automatic', phase: 'retention_cleanup', status: 'failed' },
    })
  }, { context: 'Automatic backup retention failure-evidence transaction' })
}

async function recordRetentionDurabilityWarning(pool: Queryable, backupId: string) {
  await withBackupTransaction(pool, async (client) => {
    await client.query(
      `insert into alerts
        (id, alert_type, risk_level, reason, suggested_action)
       values ($1, 'backup_failure', 'P1', $2, $3)`,
      [
        createId('ALERT'),
        '自动备份保留清理持久化确认失败',
        '检查备份目录文件系统状态，确认删除结果在重启后仍保持一致',
      ],
    )
    await logOperation(client, {
      actionType: 'automatic_backup_retention_durability_warning',
      objectType: 'backup',
      objectId: backupId,
      newValue: { backupType: 'automatic', phase: 'directory_fsync', status: 'warning' },
    })
  }, { context: 'Automatic backup retention durability-evidence transaction' })
}

async function recordRetentionPostDeleteIdentityUncertain(pool: Queryable, backupId: string) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'automatic_backup_retention_post_delete_identity_uncertain',
    backupId,
    backupType: 'automatic',
    phase: 'retention_post_delete_path_identity',
    reason: '自动备份原文件已删除但原路径身份状态不确定',
    suggestedAction: '文件和元数据已删除，请勿重试；检查备份目录中占用原路径的替换文件',
    status: 'unknown',
    details: {
      fileDeleted: true,
      metadataDeleted: true,
      pathIdentityUncertain: true,
    },
  })
}

async function recordRetentionPostDeleteEvidenceUncertain(
  pool: Queryable,
  backupId: string,
  evidencePhase: RetentionPostDeleteEvidencePhase,
) {
  await recordBackupSafetyWarning(pool, {
    actionType: 'automatic_backup_retention_post_delete_evidence_uncertain',
    backupId,
    backupType: 'automatic',
    phase: 'retention_post_delete_evidence',
    reason: '自动备份文件和元数据已删除但后续证据状态不确定',
    suggestedAction: '文件和元数据已删除，请勿重试；检查保留清理的持久化告警和成功审计',
    status: 'unknown',
    details: {
      evidencePhase,
      fileDeleted: true,
      metadataDeleted: true,
    },
  })
}

async function verifyRetentionArtifact(
  row: AutomaticBackupRow,
  options: BackupCreationOptions,
): Promise<'present' | 'missing'> {
  const input = retentionArtifactInput(row, options)
  const io = options.io ?? defaultBackupFileIo
  try {
    if (io.readVerifiedFile) {
      await io.readVerifiedFile(input)
    } else {
      // Custom I/O adapters are used by deterministic tests. Production always
      // supplies the descriptor-based verified reader above; adapters still
      // receive strict path/basename and recorded-size validation.
      const fileStats = await io.stat(input.filePath)
      if (fileStats.size !== input.expectedSize) {
        throw new Error('Backup artifact size integrity check failed')
      }
    }
    return 'present'
  } catch (error) {
    if (isMissingBackupArtifactError(error)) return 'missing'
    throw error
  }
}

async function deleteRetentionArtifact(
  row: AutomaticBackupRow,
  options: BackupCreationOptions,
): Promise<
  | 'deleted'
  | 'missing'
  | 'deleted_with_durability_warning'
  | 'post_delete_identity_uncertain'
> {
  const input = retentionArtifactInput(row, options)
  const io = options.io ?? defaultBackupFileIo
  if (io.deleteVerifiedFile) return io.deleteVerifiedFile(input)
  try {
    await io.unlink(input.filePath)
    return 'deleted'
  } catch (error) {
    if (isMissingBackupArtifactError(error)) return 'missing'
    throw error
  }
}

export async function cleanupExpiredAutomaticBackups(
  pool: Queryable,
  input: BackupCreationOptions & { retentionDays: number },
) {
  const now = input.now ?? (() => new Date())
  const cutoff = new Date(now().getTime() - input.retentionDays * 86_400_000).toISOString()
  const expired = await pool.query<AutomaticBackupRow>(
    `select id, file_name, file_path, file_size_bytes, checksum, backup_type, status,
            created_by, created_at, completed_at, message
     from backup_files
     where backup_type = 'automatic'
       and status = 'completed'
       and created_at < $1
     order by created_at, id`,
    [cutoff],
  )

  let deletedCount = 0
  let failedCount = 0
  let skippedReferencedCount = 0
  for (const row of expired.rows) {
    try {
      if (await hasRestoreReference(pool, row.id)) {
        skippedReferencedCount += 1
        continue
      }
      const artifactState = await verifyRetentionArtifact(row, input)
      const outcome = await removeAutomaticBackupMetadata(pool, row)
      if (outcome === 'deleted') {
        let deletion: Awaited<ReturnType<typeof deleteRetentionArtifact>>
        try {
          deletion = artifactState === 'present'
            ? await deleteRetentionArtifact(row, input)
            : 'missing'
        } catch (error) {
          try {
            await restoreAutomaticBackupMetadata(pool, row)
          } catch (metadataError) {
            if (metadataError instanceof RetentionMetadataRestoreCommitOutcomeUnknownError) {
              throw new RetentionMetadataRestoreCommitOutcomeUnknownError(new AggregateError(
                [error, (metadataError as Error & { cause?: unknown }).cause ?? metadataError],
                'Automatic backup file deletion failed and metadata restoration commit is unknown',
              ))
            }
            throw new AggregateError(
              [error, metadataError],
              'Automatic backup cleanup and metadata restoration failed',
            )
          }
          throw error
        }
        if (deletion === 'post_delete_identity_uncertain') {
          throw new RetentionPostDeleteIdentityUncertainError(
            new Error('Automatic backup artifact original path identity is uncertain after deletion'),
          )
        }
        if (deletion === 'deleted_with_durability_warning') {
          try {
            await recordRetentionDurabilityWarning(pool, row.id)
          } catch (warningError) {
            throw new RetentionPostDeleteEvidenceUncertainError(
              warningError,
              'durability_warning',
            )
          }
        } else {
          try {
            await recordRetentionCleanupSuccess(pool, row.id)
          } catch (successAuditError) {
            throw new RetentionPostDeleteEvidenceUncertainError(
              successAuditError,
              'success_audit',
            )
          }
        }
        deletedCount += 1
      }
      if (outcome === 'referenced') skippedReferencedCount += 1
    } catch (error) {
      if (error instanceof RetentionMetadataCommitOutcomeUnknownError) {
        let outcomeUnknown: RetentionMetadataCommitOutcomeUnknownError = error
        try {
          await recordRetentionMetadataCommitOutcomeUnknown(pool, row.id)
        } catch (evidenceError) {
          outcomeUnknown = new RetentionMetadataCommitOutcomeUnknownError(new AggregateError(
            [(error as Error & { cause?: unknown }).cause ?? error, evidenceError],
            'Retention metadata commit outcome is unknown and warning evidence is incomplete',
          ))
        }
        throw outcomeUnknown
      }
      if (error instanceof RetentionCleanupCommitOutcomeUnknownError) {
        let outcomeUnknown: RetentionCleanupCommitOutcomeUnknownError = error
        try {
          await recordRetentionCleanupCommitOutcomeUnknown(pool, row.id)
        } catch (evidenceError) {
          outcomeUnknown = new RetentionCleanupCommitOutcomeUnknownError(new AggregateError(
            [(error as Error & { cause?: unknown }).cause ?? error, evidenceError],
            'Retention cleanup is committed and success-audit warning evidence is incomplete',
          ))
        }
        throw outcomeUnknown
      }
      if (error instanceof RetentionPostDeleteIdentityUncertainError) {
        let identityUncertain: RetentionPostDeleteIdentityUncertainError = error
        try {
          await recordRetentionPostDeleteIdentityUncertain(pool, row.id)
        } catch (evidenceError) {
          identityUncertain = new RetentionPostDeleteIdentityUncertainError(new AggregateError(
            [(error as Error & { cause?: unknown }).cause ?? error, evidenceError],
            'Retention post-delete path identity is uncertain and warning evidence is incomplete',
          ))
        }
        throw identityUncertain
      }
      if (error instanceof RetentionPostDeleteEvidenceUncertainError) {
        let evidenceUncertain: RetentionPostDeleteEvidenceUncertainError = error
        try {
          await recordRetentionPostDeleteEvidenceUncertain(
            pool,
            row.id,
            error.evidencePhase,
          )
        } catch (evidenceError) {
          evidenceUncertain = new RetentionPostDeleteEvidenceUncertainError(
            new AggregateError(
              [(error as Error & { cause?: unknown }).cause ?? error, evidenceError],
              'Retention post-delete evidence is uncertain and its P1 evidence is incomplete',
            ),
            error.evidencePhase,
          )
        }
        throw evidenceUncertain
      }
      if (error instanceof RetentionMetadataRestoreCommitOutcomeUnknownError) {
        let outcomeUnknown: RetentionMetadataRestoreCommitOutcomeUnknownError = error
        try {
          await recordRetentionMetadataRestoreCommitOutcomeUnknown(pool, row.id)
        } catch (evidenceError) {
          outcomeUnknown = new RetentionMetadataRestoreCommitOutcomeUnknownError(new AggregateError(
            [(error as Error & { cause?: unknown }).cause ?? error, evidenceError],
            'Retention metadata restoration is unknown and warning evidence is incomplete',
          ))
        }
        throw outcomeUnknown
      }
      if (error instanceof CommittedReleaseEvidenceUncertainError) {
        throw error
      }
      failedCount += 1
      try {
        await recordRetentionCleanupFailure(pool, row.id)
      } catch (evidenceError) {
        throw new AggregateError(
          [error, evidenceError],
          'Automatic backup retention cleanup failed and failure evidence could not be persisted',
        )
      }
    }
  }
  return { deletedCount, failedCount, skippedReferencedCount }
}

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
