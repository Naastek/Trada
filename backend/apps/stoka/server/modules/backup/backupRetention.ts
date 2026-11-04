import { createId } from '../../shared/ids.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import {
isMissingBackupArtifactError
} from './privateBackupFile.js'
import {
CommittedReleaseEvidenceUncertainError
} from './transactionProtocol.js'
import {
  withBackupTransaction,
  RetentionMetadataCommitOutcomeUnknownError,
  recordBackupSafetyWarning,
  RetentionCleanupCommitOutcomeUnknownError,
  RetentionMetadataRestoreCommitOutcomeUnknownError,
  type RetentionPostDeleteEvidencePhase,
  type BackupCreationOptions,
  retentionArtifactInput,
  defaultBackupFileIo,
  RetentionPostDeleteIdentityUncertainError,
  RetentionPostDeleteEvidenceUncertainError,
} from './backupService.js'


export function isMissingFileError(error: unknown) {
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


export type AutomaticBackupRow = {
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
