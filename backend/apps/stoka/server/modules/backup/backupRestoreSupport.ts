import type { NextFunction,Request,Response } from 'express'
import { HttpError } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import {
markMutationRequestAborted,
registerMutationHandlerCompletion
} from '../../shared/mutationHandlerCompletion.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { planAmplificationPercent } from '../shared/inputValidation.js'
import {
backupTables,type BackupPayload
} from './backupService.js'
import {
type RestoreMaintenanceBarrier,
} from './restoreMaintenanceBarrier.js'
import {
CommittedReleaseEvidenceUncertainError,
runStagedBackupTransaction,
} from './transactionProtocol.js'
import {
  mutatingMethods,
  isRestoreRoute,
  recoverInterruptedRestoreJobs,
  recordWriterAdmissionReleaseFailure,
  WriterAdmissionReleaseFailedError,
  recordOrdinaryWriterLeaseReleaseFailure,
  backupTableSet,
  retiredBackupTableSet,
  preserveExistingRowsWhenMissingBackupTableSet,
  optionalBackupTableSet,
  retiredBackupColumnsByTable,
  retiredParameterKeys,
  restoreErrorWithCause,
  RestoreBusinessReleaseEvidenceUncertainError,
} from './backupRestoreLock.js'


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


export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}


function isSafeIdentifier(value: string) {
  return /^[a-z_][a-z0-9_]*$/i.test(value)
}


export function quoteIdentifier(value: string) {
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


export function parseBackupPayload(raw: string): BackupPayload {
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


export async function readBackupTableColumns(pool: Queryable): Promise<Map<string, Set<string>>> {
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


export function normalizeBackupRow(table: (typeof backupTables)[number], row: Record<string, unknown>) {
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


export function restoreColumnValue(table: (typeof backupTables)[number], column: string, value: unknown) {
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
      || column === 'plan_source_state_json'
    ))
    || (table === 'feishu_bitable_sync_runs' && column === 'summary_json')
    || (table === 'plan_analysis_month_baselines' && column === 'rows_json')
    || (table === 'folio_business_snapshots' && (column === 'references' || column === 'fields'))
  ) {
    return value == null ? value : JSON.stringify(value)
  }
  return value
}


export async function withTransaction<T>(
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


export async function withRestoreBusinessTransaction<T>(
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


export function sanitizedErrorMetadata(error: unknown) {
  return {
    name: error instanceof Error ? error.name : 'UnknownError',
    code: error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined,
  }
}


export async function recordRestoreMaintenanceReleaseFailure(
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


export async function recordRestoreCommitOutcomeUnknown(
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


export async function recordRestoreBusinessReleaseFailure(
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


export async function recordImportedBackupDurabilityWarning(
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


export async function recordImportedBackupIdentityUncertain(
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


export async function recordImportedBackupCommitOutcomeUnknown(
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


export async function recordImportedBackupReleaseFailure(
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


export async function recordRestoreVerificationInfrastructureFailure(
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
