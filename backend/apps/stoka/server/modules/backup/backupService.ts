import crypto from 'node:crypto'
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { env } from '../../env.js'
import { HttpError } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable,TransactionCapable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import {
deleteVerifiedPrivateBackupFile,readVerifiedPrivateBackupFile,
validatePrivateBackupFileLocation,
writePrivateBackupFileAtomic,
type VerifiedPrivateBackupFileInput
} from './privateBackupFile.js'
import {
CommittedReleaseEvidenceUncertainError,
runStagedBackupTransaction,
} from './transactionProtocol.js'
import { type AutomaticBackupRow, isMissingFileError } from './backupRetention.js'
export { cleanupExpiredAutomaticBackups } from './backupRetention.js'
export { createPostgresAutomaticBackupLock, runAutomaticBackupCycle } from './backupAutomaticCycle.js'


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


export type AutomaticBackupCycleOptions = BackupCreationOptions & {
  retentionDays: number
  lock?: AutomaticBackupLock
}


export const defaultBackupFileIo: BackupFileIo = {
  mkdir,
  writeFile,
  stat,
  unlink,
  deleteVerifiedFile: deleteVerifiedPrivateBackupFile,
  readVerifiedFile: readVerifiedPrivateBackupFile,
  writePrivateFileAtomic: writePrivateBackupFileAtomic,
}


export function canConnect(pool: Queryable): pool is Queryable & TransactionCapable {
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


export class AutomaticBackupFailureRecordedError extends Error {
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


export type RetentionPostDeleteEvidencePhase = 'durability_warning' | 'success_audit'


export class RetentionPostDeleteEvidenceUncertainError extends HttpError {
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


export class RetentionMetadataCommitOutcomeUnknownError extends HttpError {
  constructor(cause: unknown) {
    super(
      500,
      '自动备份保留元数据提交结果状态不确定，请勿重试，请检查告警和备份文件',
      { code: 'STOKA_RETENTION_METADATA_COMMIT_OUTCOME_UNKNOWN', retryable: false },
    )
    Object.defineProperty(this, 'cause', { configurable: true, value: cause })
  }
}


export class RetentionCleanupCommitOutcomeUnknownError extends HttpError {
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


export class RetentionPostDeleteIdentityUncertainError extends HttpError {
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


export class RetentionMetadataRestoreCommitOutcomeUnknownError extends HttpError {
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


export async function withBackupTransaction<T>(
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


export function retentionArtifactInput(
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


export function sanitizedBackupErrorMetadata(error: unknown) {
  return {
    name: error instanceof Error ? error.name : 'UnknownError',
    code: error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined,
  }
}


export async function recordBackupSafetyWarning(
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
