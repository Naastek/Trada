import { backupExpensesSqliteDatabase, backupStableExpensesSnapshotPair } from './delete-auth-user.expenses-3.mjs'
import { eraseAccountCapabilities, validateCapabilityTables } from './account-capability-erasure.mjs'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  writeSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  pathEntryExistsNoFollow,
  readPrivateRegularFileStable,
  securePrivateDirectory,
  verifyStokaPostgresPlainDump,
  verifyStokaPostgresPlainDumpFile,
} from './backup-integrity.mjs'
import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'
import { normalizeAuthUserId, pgLiteral, stokaAuthSqlExpression, stokaPseudonymSqlExpression, pseudonymizedAuthUserId, buildStokaTargetSnapshotSql, buildStokaSummarySql, buildStokaOperationLogScrubSql, buildStokaRetiredModelAuditScrubSql, buildStokaApplySql } from './delete-auth-user.stoka-sql.mjs'
import { STOKA_USER_REFERENCE_CONTRACT, stokaUserReferenceDiscoveryFromSql, stokaUserReferenceContractExpression, buildStokaUserReferenceContractSql, stokaUserReferenceContract, assertStokaUserReferenceContract, assertStokaErasureSummary } from './delete-auth-user.stoka-contract.mjs'


import { EXPENSES_QUARANTINE_JOURNAL_NAME, EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION, EXPENSES_QUARANTINE_ROOT_NAME, ExpensesRecoveryRequiredError, ExpensesRollbackConfirmedError, likePattern, nowStamp, runExpensesDeletionTransaction, runTransaction, sqliteTableExists } from './delete-auth-user-core.mjs'
import { assertCurrentExpensesBatchFilesBackedUp, ensureExpensesPrivateDirectoryAnchored, expensesTargetFingerprint, inspectExpensesManagedOriginalLinks, openExpensesSqlite } from './delete-auth-user.expenses-1.mjs'
import { assertExpensesOperationManagedLinks, emitExpensesQuarantinePhase, expensesQuarantineRoot, expensesRelativePath, journalEntryPaths, noReplaceLinkMove, scanExpensesQuarantineOperations } from './delete-auth-user.expenses-2.mjs'
import { assertExpensesMetadataMatchesBackup, inspectExpensesDeletion, persistExpensesQuarantineJournal } from './delete-auth-user.expenses-3.mjs'
import { cleanupCommittedExpensesJournalOperation, preserveExpensesRecoveryRequiredJournal, recoverPendingExpensesQuarantine, restoreExpensesJournalOperation } from './delete-auth-user.expenses-4.mjs'

function prepareExpensesQuarantineOperation({
  allowTestPathFallback,
  authUserId,
  backupHashes,
  beforeStorageMutation,
  db,
  deletion,
  onQuarantinePhase,
  storageDir,
}) {
  const uniquePaths = [...new Set(deletion.batchStoredPaths.map((storedPath) => path.resolve(storedPath)))]
  const fileRows = [...deletion.batchItemRows, ...deletion.batchAttachmentRows]
  if (!uniquePaths.length) return null
  const storageRoot = path.resolve(storageDir)
  const root = expensesQuarantineRoot(storageDir)
  const operationId = `${nowStamp()}-${process.pid}-${randomUUID()}`
  const directory = path.join(root, operationId)
  const managedOriginalFiles = inspectExpensesManagedOriginalLinks(
    storageDir,
    uniquePaths,
    allowTestPathFallback,
  )
  const entries = uniquePaths.map((originalPath, index) => {
    const storedAliases = deletion.batchStoredPaths.filter(
      (storedPath) => path.resolve(storedPath) === originalPath,
    )
    const managedFile = managedOriginalFiles.get(originalPath)
    const sha256 = backupHashes.get(storedAliases[0])
    if (
      !sha256 ||
      !managedFile ||
      storedAliases.some((storedPath) => backupHashes.get(storedPath) !== sha256) ||
      managedFile.sha256 !== sha256
    ) {
      throw new Error('Expenses file no longer matches the verified deletion backup')
    }
    const quarantinePath = path.join(
      directory,
      `${String(index).padStart(4, '0')}-${createHash('sha256').update(originalPath).digest('hex').slice(0, 24)}`,
    )
    return {
      inodeGroupId: managedFile.inodeGroupId,
      managedLinkCount: managedFile.managedLinkCount,
      originalRelativePath: expensesRelativePath(storageRoot, originalPath, 'Expenses original file'),
      phase: 'pending',
      quarantineRelativePath: expensesRelativePath(storageRoot, quarantinePath, 'Expenses quarantine file'),
      rowIds: fileRows
        .filter((row) => path.resolve(row.stored_path) === originalPath)
        .map((row) => row.id)
        .sort(),
      sha256,
    }
  })
  const targetFingerprint = expensesTargetFingerprint(db, authUserId)
  const rootIdentity = ensureExpensesPrivateDirectoryAnchored(
    storageDir,
    storageRoot,
    EXPENSES_QUARANTINE_ROOT_NAME,
    {
    allowTestPathFallback,
    label: 'Expenses account-erasure quarantine root',
    },
  )
  const directoryIdentity = ensureExpensesPrivateDirectoryAnchored(storageDir, root, operationId, {
    allowTestPathFallback,
    label: 'Expenses account-erasure quarantine directory',
  })
  const journal = {
    schemaVersion: EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION,
    operationId,
    targetPseudonym: pseudonymizedAuthUserId(authUserId),
    targetFingerprint,
    phase: 'prepared',
    rowRefs: deletion.journalRows,
    summary: deletion.summary,
    entries,
    terminalEntries: [],
  }
  const operation = {
    allowTestPathFallback,
    beforeStorageMutation,
    directory,
    directoryIdentity,
    journal,
    journalPath: path.join(directory, EXPENSES_QUARANTINE_JOURNAL_NAME),
    orphaned: false,
    root,
    rootIdentity,
    storageDir,
    terminalFilePaths: [],
  }
  persistExpensesQuarantineJournal(operation, { initial: true })
  assertExpensesOperationManagedLinks(operation)
  emitExpensesQuarantinePhase(onQuarantinePhase, 'journal-prepared')
  return operation
}

function quarantineExpensesOperationFiles(
  operation,
  { onQuarantinePhase } = {},
) {
  for (let index = 0; index < operation.journal.entries.length; index += 1) {
    const entry = operation.journal.entries[index]
    const { originalPath, quarantinePath } = journalEntryPaths(operation, entry)
    noReplaceLinkMove({
      beforeStorageMutation: operation.beforeStorageMutation,
      destinationPath: quarantinePath,
      expectedHash: entry.sha256,
      onLinked: () => {
        emitExpensesQuarantinePhase(onQuarantinePhase, 'file-linked', index)
        entry.phase = 'linked'
        persistExpensesQuarantineJournal(operation)
      },
      onMoved: () => {
        entry.phase = 'quarantined'
        persistExpensesQuarantineJournal(operation)
      },
      operation,
      sourcePath: originalPath,
    })
  }
  operation.journal.phase = 'files-quarantined'
  persistExpensesQuarantineJournal(operation)
  emitExpensesQuarantinePhase(onQuarantinePhase, 'files-quarantined')
}

export function purgeExpensesSqlite({
  allowTestPathFallback = false,
  sqlitePath,
  storageDir = path.join(path.dirname(sqlitePath), 'uploads'),
  authUserId,
  apply = false,
  beforeStorageMutation,
  commitTransaction,
  fileBackupPath = null,
  initialSummary = null,
  metadataBackupPath = null,
  onQuarantinePhase,
  rollbackTransaction,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const db = openExpensesSqlite(sqlitePath, { readOnly: !apply })
  try {
    const pendingOperations = scanExpensesQuarantineOperations(storageDir, {
      allowTestPathFallback,
      beforeStorageMutation,
    })
    if (!apply) {
      return {
        ...inspectExpensesDeletion(db, storageDir, normalized).summary,
        pendingQuarantines: pendingOperations.length,
      }
    }
    let deletion
    let quarantine = null
    let committedRecoverySummary = null
    try {
      runExpensesDeletionTransaction(db, () => {
        const recovery = recoverPendingExpensesQuarantine({
          db,
          normalized,
          onQuarantinePhase,
          operations: pendingOperations,
        })
        if (recovery.committedSummary) {
          committedRecoverySummary = recovery.committedSummary
          return
        }
        const metadataState = assertExpensesMetadataMatchesBackup(
          db,
          metadataBackupPath,
          storageDir,
          normalized,
        )
        if (metadataState.alreadyCommitted) {
          committedRecoverySummary = initialSummary ?? metadataState.summary
          return
        }
        deletion = inspectExpensesDeletion(db, storageDir, normalized)
        const {
          batchStoredPaths,
          feishuEventIds,
          feishuEventV2Ids,
          hasBatches,
          hasBatchItems,
          hasBatchAttachments,
          hasExceptions,
        } = deletion
        const backupHashes = assertCurrentExpensesBatchFilesBackedUp(storageDir, batchStoredPaths, fileBackupPath)
        quarantine = prepareExpensesQuarantineOperation({
          allowTestPathFallback,
          authUserId: normalized,
          backupHashes,
          beforeStorageMutation,
          db,
          deletion,
          onQuarantinePhase,
          storageDir,
        })
        if (quarantine) {
          quarantineExpensesOperationFiles(quarantine, {
            onQuarantinePhase,
          })
        }
        if (sqliteTableExists(db, 'expenses_audit_logs')) {
          db.prepare(`update expenses_audit_logs set
            actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
            actor_display_name = case when actor_auth_user_id = ? then '已删除账号' else actor_display_name end,
            category_name = replace(category_name, ?, ?),
            summary = replace(summary, ?, ?)
            where actor_auth_user_id = ? or category_name = ? or summary like ?`).run(
            normalized, pseudonym, normalized, normalized, pseudonym, normalized, pseudonym,
            normalized, normalized, likePattern(normalized),
          )
        }
        if (sqliteTableExists(db, 'expenses_rule_backups')) {
          db.prepare(`update expenses_rule_backups set actor_auth_user_id = ?, actor_display_name = '已删除账号'
            where actor_auth_user_id = ?`).run(pseudonym, normalized)
        }
        if (sqliteTableExists(db, 'expenses_settings')) {
          db.prepare('update expenses_settings set updated_by_auth_user_id = ? where updated_by_auth_user_id = ?').run(pseudonym, normalized)
        }
        if (feishuEventIds.length) {
          db.prepare(
            `delete from expenses_feishu_events
             where id in (${feishuEventIds.map(() => '?').join(', ')})`,
          ).run(...feishuEventIds)
        }
        if (feishuEventV2Ids.length) {
          db.prepare(
            `delete from expenses_feishu_events_v2
             where id in (${feishuEventV2Ids.map(() => '?').join(', ')})`,
          ).run(...feishuEventV2Ids)
        }
        if (sqliteTableExists(db, 'expenses_feishu_identity_links')) {
          db.prepare('delete from expenses_feishu_identity_links where auth_user_id = ?').run(normalized)
        }
        if (sqliteTableExists(db, 'expenses_feishu_connection_drafts')) {
          db.prepare('delete from expenses_feishu_connection_drafts where auth_user_id = ?').run(normalized)
        }
        if (sqliteTableExists(db, 'expenses_feishu_connection_drafts_v2')) {
          db.prepare('delete from expenses_feishu_connection_drafts_v2 where auth_user_id = ?').run(normalized)
        }
        if (sqliteTableExists(db, 'expenses_feishu_user_defaults')) {
          db.prepare('delete from expenses_feishu_user_defaults where auth_user_id = ?').run(normalized)
        }
        if (sqliteTableExists(db, 'expenses_feishu_receipt_accounts')) {
          db.prepare('delete from expenses_feishu_receipt_accounts where auth_user_id = ?').run(normalized)
        }
        if (sqliteTableExists(db, 'expenses_feishu_submissions')) {
          db.prepare('delete from expenses_feishu_submissions where owner_auth_user_id = ?').run(normalized)
        }
        if (hasBatches && hasExceptions) {
          db.prepare(`update expenses_exceptions set resolved_by = ? where resolved_by = ?
            and batch_id not in (select id from expenses_batches where owner_auth_user_id = ?)`).run(pseudonym, normalized, normalized)
          db.prepare('delete from expenses_exceptions where batch_id in (select id from expenses_batches where owner_auth_user_id = ?)').run(normalized)
        } else if (hasExceptions) {
          db.prepare('update expenses_exceptions set resolved_by = ? where resolved_by = ?').run(pseudonym, normalized)
        }
        if (hasBatches && hasBatchItems) {
          db.prepare('delete from expenses_batch_items where batch_id in (select id from expenses_batches where owner_auth_user_id = ?)').run(normalized)
        }
        if (hasBatches && hasBatchAttachments) {
          db.prepare('delete from expenses_batch_attachments where batch_id in (select id from expenses_batches where owner_auth_user_id = ?)').run(normalized)
        }
        if (hasBatches) db.prepare('delete from expenses_batches where owner_auth_user_id = ?').run(normalized)
      }, { commitTransaction, rollbackTransaction })
    } catch (error) {
      if (error instanceof ExpensesRecoveryRequiredError) {
        try {
          preserveExpensesRecoveryRequiredJournal(quarantine)
        } catch (journalError) {
          throw new ExpensesRecoveryRequiredError(
            `${error.message}; journal persistence`,
            journalError,
          )
        }
        throw error
      }
      const originalError = error instanceof ExpensesRollbackConfirmedError ? error.cause : error
      if (quarantine) {
        try {
          restoreExpensesJournalOperation(quarantine)
        } catch (restorationError) {
          throw new Error(
            `${originalError instanceof Error ? originalError.message : String(originalError)}; ` +
            `Expenses quarantine restoration failed: ${restorationError instanceof Error ? restorationError.message : String(restorationError)}`,
            { cause: originalError },
          )
        }
      }
      throw originalError
    }
    if (committedRecoverySummary) return { ...committedRecoverySummary, warnings: [] }

    const warnings = []
    if (quarantine) {
      emitExpensesQuarantinePhase(onQuarantinePhase, 'db-committed')
      quarantine.journal.phase = 'db-committed'
      try {
        persistExpensesQuarantineJournal(quarantine)
      } catch (error) {
        const code = typeof error?.code === 'string' ? ` (${error.code})` : ''
        warnings.push(`Expenses database committed but quarantine journal phase persistence failed${code}.`)
      }
      try {
        cleanupCommittedExpensesJournalOperation(quarantine, { onQuarantinePhase })
      } catch (error) {
        const code = typeof error?.code === 'string' ? ` (${error.code})` : ''
        warnings.push(
          `Expenses database committed but retained recoverable quarantine file state for the next apply${code}.`,
        )
      }
    }
    return {
      ...deletion.summary,
      warnings,
      ...(warnings.length ? { recoveryRequired: true } : {}),
    }
  } finally {
    db.close()
  }
}

function recoverExpensesQuarantineBeforeBackup({
  allowTestPathFallback,
  authUserId,
  beforeStorageMutation,
  sqlitePath,
  storageDir,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const operations = scanExpensesQuarantineOperations(storageDir, {
    allowTestPathFallback,
    beforeStorageMutation,
  })
  if (!operations.length) return null
  const db = openExpensesSqlite(sqlitePath)
  try {
    return runTransaction(db, () => recoverPendingExpensesQuarantine({
      db,
      normalized,
      operations,
    }).committedSummary)
  } finally {
    db.close()
  }
}

export { prepareExpensesQuarantineOperation, quarantineExpensesOperationFiles, recoverExpensesQuarantineBeforeBackup }

function backupExpensesErasureAdapter({ options, paths }) {
  if (!options.authUserId) {
    return {
      expenses: {
        ...backupExpensesSqliteDatabase(options.expensesSqlite, paths.expenses),
        databaseIdentity: 'expenses', format: 'sqlite3', schemaIdentity: 'expenses_audit_logs', source: 'expenses-sqlite',
      },
      expensesFiles: null,
    }
  }
  const snapshot = backupStableExpensesSnapshotPair({
    sqlitePath: options.expensesSqlite,
    storageDir: options.expensesStorageDir,
    authUserId: options.authUserId,
    sqliteBackupPath: paths.expenses,
    fileBackupPath: paths.expensesFiles,
  })
  return {
    expenses: {
      ...snapshot.sqliteBackup,
      databaseIdentity: 'expenses', format: 'sqlite3', schemaIdentity: 'expenses_audit_logs', source: 'expenses-sqlite',
    },
    expensesFiles: snapshot.fileBackup && {
      ...snapshot.fileBackup,
      databaseIdentity: 'expenses-files', format: 'sqlite3', schemaIdentity: 'expenses_deleted_batch_files', source: 'expenses-storage',
    },
  }
}

export { backupExpensesErasureAdapter }
