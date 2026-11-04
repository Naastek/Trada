import crypto from 'node:crypto'
import path from 'node:path'
import { HttpError } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import {
createMutationAwareRouter
} from '../../shared/mutationHandlerCompletion.js'
import type { Queryable } from '../../shared/types.js'
import { requireAuth, requirePermission, requireRole } from '../auth/permissions.js'
import {
blockPlatformSessionAfterRestore,
type RestoreSessionReauthBlock,
} from '../auth/platformSessionReauth.js'
import { runCalculation } from '../calculation/calculationService.js'
import { assertProductCatalogIntegrity } from '../masterData/masterDataService.js'
import { logOperation } from '../operationLog/operationLogService.js'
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
CommittedReleaseEvidenceUncertainError
} from './transactionProtocol.js'
import {
  backupDir,
  RestoreVerificationInfrastructureError,
  withRestoreRunLock,
  recoverInterruptedRestoreJobs,
  preserveExistingRowsWhenMissingBackupTableSet,
  RestoreCommitOutcomeUnknownError,
  RestoreBusinessReleaseEvidenceUncertainError,
  RestorePreparationEvidenceUncertainError,
  isStableCommittedRestoreError,
  upload,
  safeFileName,
  ImportCommitOutcomeUnknownError,
  ImportArtifactCleanupIdentityUncertainError,
  restoreConfirmationText,
} from './backupRestoreLock.js'
import {
  parseBackupPayload,
  sanitizedErrorMetadata,
  recordRestoreVerificationInfrastructureFailure,
  withRestoreBusinessTransaction,
  readBackupTableColumns,
  normalizeBackupRow,
  quoteIdentifier,
  restoreColumnValue,
  recordRestoreBusinessReleaseFailure,
  recordRestoreCommitOutcomeUnknown,
  withTransaction,
  recordRestoreMaintenanceReleaseFailure,
  recordImportedBackupReleaseFailure,
  recordImportedBackupCommitOutcomeUnknown,
  recordImportedBackupIdentityUncertain,
  recordImportedBackupDurabilityWarning,
  isRecord,
} from './backupRestoreSupport.js'
export { rejectMutatingRoutesDuringRestore } from './backupRestoreSupport.js'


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
