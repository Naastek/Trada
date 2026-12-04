import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'

import { securePrivateDirectory } from './backup-integrity.mjs'
import { normalizeAuthUserId } from './delete-auth-user.stoka-sql.mjs'


import { EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE, EXPENSES_QUARANTINE_JOURNAL_LEGACY_SCHEMA_VERSION, EXPENSES_QUARANTINE_JOURNAL_NAME, EXPENSES_SNAPSHOT_MAX_ATTEMPTS, assertExpensesCoreSchema, expensesFeishuEventSelector, expensesStorageFileStatus, likePattern, openSqlite, sameStoredPathSet, scalar, snapshotAttemptPath, sqliteLiteral, sqliteTableExists, waitBeforeExpensesSnapshotRetry, withPrivateCreationUmask } from './delete-auth-user-core.mjs'
import { assertCreatedPrivateSingleLinkFile, assertExpensesStoragePathsSafe, backedUpExpensesFileHashes, createPrivateFileAt, ensureGenericTerminalRoot, expensesAnchoredEntryPath, expensesFeishuEventV2Selector, expensesTargetFingerprint, expensesTargetSnapshot, expensesTerminalIdentityRecord, expensesTerminalMarkerHash, expensesTerminalRecordMatchesFile, finalEntryExpectation, inspectExpensesRegularFileNoFollow, lstatIfExistsNoFollow, openBoundDirectoryChain, openExpensesSqlite, pathIsWithin, runFinalEntryMutation, sameFileIdentity, terminalEntryName, withExpensesDirectoryChain } from './delete-auth-user.expenses-1.mjs'
import { countExpensesJournalIds, decodeExpensesJournalEnvelope, encodeExpensesJournalSlot, encodeInitialExpensesJournalEnvelope, readDescriptorBytes, serializableExpensesJournal, writeDescriptorBytes } from './delete-auth-user.expenses-2.mjs'

function expensesJournalRowState(db, operation, normalized) {
  const refs = operation.journal.rowRefs
  const batchAttachments = refs.batchAttachments ?? []
  const submissionFiles = refs.submissionFiles ?? []
  const connectionDraftsV2 = refs.connectionDraftsV2 ?? []
  const eventsV2 = refs.eventsV2 ?? []
  const userDefault = refs.userDefault ?? false
  const expected = (
    refs.batches.length +
    refs.batchItems.length +
    batchAttachments.length +
    submissionFiles.length +
    refs.exceptions.length +
    refs.identityConnections.length +
    (refs.connectionDraft ? 1 : 0) +
    connectionDraftsV2.length +
    (userDefault ? 1 : 0) +
    (refs.receiptAccount ? 1 : 0) +
    refs.submissions.length +
    refs.events.length +
    eventsV2.length
  )
  if (!expected) throw new Error('Expenses quarantine journal has no recoverable target rows')

  const present = (
    countExpensesJournalIds(db, 'expenses_batches', 'id', refs.batches) +
    countExpensesJournalIds(db, 'expenses_batch_items', 'id', refs.batchItems) +
    countExpensesJournalIds(db, 'expenses_batch_attachments', 'id', batchAttachments) +
    countExpensesJournalIds(db, 'expenses_submission_files', 'id', submissionFiles) +
    countExpensesJournalIds(db, 'expenses_exceptions', 'id', refs.exceptions) +
    (refs.identityConnections.length
      ? scalar(
        db,
        `select count(*) as value from expenses_feishu_identity_links
         where auth_user_id = ? and connection_id in (${refs.identityConnections.map(() => '?').join(', ')})`,
        [normalized, ...refs.identityConnections],
      )
      : 0) +
    (refs.connectionDraft
      ? scalar(
        db,
        'select count(*) as value from expenses_feishu_connection_drafts where auth_user_id = ?',
        [normalized],
      )
      : 0) +
    (connectionDraftsV2.length
      ? scalar(
        db,
        `select count(*) as value from expenses_feishu_connection_drafts_v2
         where auth_user_id = ? and connection_id in (${connectionDraftsV2.map(() => '?').join(', ')})`,
        [normalized, ...connectionDraftsV2],
      )
      : 0) +
    (userDefault
      ? scalar(
        db,
        'select count(*) as value from expenses_feishu_user_defaults where auth_user_id = ?',
        [normalized],
      )
      : 0) +
    (refs.receiptAccount
      ? scalar(
        db,
        'select count(*) as value from expenses_feishu_receipt_accounts where auth_user_id = ?',
        [normalized],
      )
      : 0) +
    countExpensesJournalIds(db, 'expenses_feishu_submissions', 'id', refs.submissions) +
    countExpensesJournalIds(db, 'expenses_feishu_events', 'id', refs.events) +
    countExpensesJournalIds(db, 'expenses_feishu_events_v2', 'id', eventsV2)
  )
  return { expected, present }
}

function expensesTargetSnapshotIsEmpty(db, normalized) {
  return Object.values(expensesTargetSnapshot(db, normalized)).every((rows) => rows.length === 0)
}

function isLegacyExpensesReceiptAccountJournal(journal) {
  return (
    journal.schemaVersion === EXPENSES_QUARANTINE_JOURNAL_LEGACY_SCHEMA_VERSION &&
    journal.rowRefs.receiptAccount === undefined
  )
}

export function backupExpensesBatchFiles({ sqlitePath, storageDir = path.join(path.dirname(sqlitePath), 'uploads'), authUserId, backupPath }) {
  const normalized = normalizeAuthUserId(authUserId)
  const source = openExpensesSqlite(sqlitePath, { readOnly: true })
  let storedPaths
  try {
    const hasSubmissionFiles = sqliteTableExists(source, 'expenses_submission_files')
    const submissionFileUnion = hasSubmissionFiles
      ? `union
        select stored_path from expenses_submission_files where owner_auth_user_id = ? or batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        )`
      : ''
    storedPaths = source.prepare(
      `select distinct stored_path from (
        select stored_path from expenses_batch_items where batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        )
        union
        select stored_path from expenses_batch_attachments where batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        )
        ${submissionFileUnion}
      )`,
    ).all(...(hasSubmissionFiles ? [normalized, normalized, normalized, normalized] : [normalized, normalized])).map((row) => row.stored_path)
  } finally {
    source.close()
  }

  const statuses = storedPaths.map((storedPath) => expensesStorageFileStatus(storageDir, storedPath))
  assertExpensesStoragePathsSafe(storageDir, storedPaths, statuses)
  const files = storedPaths.filter((_storedPath, index) => statuses[index] === 'removable')
  if (!files.length) return null

  withPrivateCreationUmask(() => {
    const backup = new DatabaseSync(backupPath)
    try {
      backup.exec(`
        pragma journal_mode = delete;
        create table expenses_deleted_batch_files (stored_path text primary key, sha256 text not null);
      `)
      const insert = backup.prepare('insert into expenses_deleted_batch_files (stored_path, sha256) values (?, ?)')
      for (const storedPath of files) {
        if (expensesStorageFileStatus(storageDir, storedPath) !== 'removable') {
          throw new Error(`Expenses storage file changed while backing up: ${storedPath}`)
        }
        insert.run(storedPath, createHash('sha256').update(readFileSync(storedPath)).digest('hex'))
      }
    } finally {
      backup.close()
    }
  })

  assertCreatedPrivateSingleLinkFile(backupPath, 'Expenses file backup')
  const verified = new DatabaseSync(backupPath, { readOnly: true })
  let quickCheck
  try {
    quickCheck = String(Object.values(verified.prepare('pragma quick_check').get() ?? {})[0] ?? '')
    const table = verified.prepare(
      "select name from sqlite_master where type = 'table' and name = 'expenses_deleted_batch_files'",
    ).get()
    const backedUpFiles = scalar(verified, 'select count(*) as value from expenses_deleted_batch_files')
    if (quickCheck !== 'ok' || !table || backedUpFiles !== files.length) {
      throw new Error(`Expenses file backup verification failed for ${backupPath}`)
    }
  } finally {
    verified.close()
  }

  return {
    path: backupPath,
    sizeBytes: statSync(backupPath).size,
    sha256: createHash('sha256').update(readFileSync(backupPath)).digest('hex'),
    quickCheck,
  }
}

function expensesOwnedStoredPaths(sqlitePath, authUserId) {
  const normalized = normalizeAuthUserId(authUserId)
  const db = openExpensesSqlite(sqlitePath, { readOnly: true })
  try {
    const hasSubmissionFiles = sqliteTableExists(db, 'expenses_submission_files')
    const submissionFileUnion = hasSubmissionFiles
      ? `union
        select stored_path from expenses_submission_files where owner_auth_user_id = ? or batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        )`
      : ''
    return [...new Set(db.prepare(
      `select stored_path from (
        select stored_path from expenses_batch_items where batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        )
        union
        select stored_path from expenses_batch_attachments where batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        )
        ${submissionFileUnion}
      )`,
    ).all(...(hasSubmissionFiles ? [normalized, normalized, normalized, normalized] : [normalized, normalized])).map((row) => row.stored_path))].sort()
  } finally {
    db.close()
  }
}

function expensesTableCount(db, tableName, sql, params) {
  return sqliteTableExists(db, tableName) ? scalar(db, sql, params) : 0
}

function inspectExpensesDeletion(db, storageDir, normalized) {
  const hasBatches = sqliteTableExists(db, 'expenses_batches')
  const hasBatchItems = sqliteTableExists(db, 'expenses_batch_items')
  const hasBatchAttachments = sqliteTableExists(db, 'expenses_batch_attachments')
  const hasSubmissionFiles = sqliteTableExists(db, 'expenses_submission_files')
  const hasExceptions = sqliteTableExists(db, 'expenses_exceptions')
  const identityRows = db.prepare(
    `select connection_id, feishu_user_id, native_account_source_instance_code
     from expenses_feishu_identity_links where auth_user_id = ?`,
  ).all(normalized)
  const submissionRows = db.prepare(
    'select id, connection_id, instance_code from expenses_feishu_submissions where owner_auth_user_id = ? order by id',
  ).all(normalized)
  const feishuUserIds = [...new Set(identityRows.map((row) => row.feishu_user_id).filter(Boolean))].sort()
  const eventInstanceCodes = [...new Set([
    ...identityRows.map((row) => row.native_account_source_instance_code),
    ...submissionRows.map((row) => row.instance_code),
  ].filter(Boolean))].sort()
  const eventSelector = expensesFeishuEventSelector(feishuUserIds, eventInstanceCodes)
  const feishuEventIds = eventSelector
    ? db.prepare(`select id from expenses_feishu_events where ${eventSelector.sql} order by id`)
      .all(...eventSelector.params).map((row) => row.id)
    : []
  const eventV2Selector = expensesFeishuEventV2Selector(identityRows, submissionRows)
  const feishuEventV2Ids = eventV2Selector
    ? db.prepare(`select id from expenses_feishu_events_v2 where ${eventV2Selector.sql} order by id`)
      .all(...eventV2Selector.params).map((row) => row.id)
    : []
  const batchRows = hasBatches
    ? db.prepare('select id from expenses_batches where owner_auth_user_id = ? order by id').all(normalized)
    : []
  const batchItemRows = hasBatches && hasBatchItems
    ? db.prepare(`select id, batch_id, stored_path from expenses_batch_items where batch_id in (
      select id from expenses_batches where owner_auth_user_id = ?
    ) order by id`).all(normalized)
    : []
  const batchAttachmentRows = hasBatches && hasBatchAttachments
    ? db.prepare(`select id, batch_id, stored_path from expenses_batch_attachments where batch_id in (
      select id from expenses_batches where owner_auth_user_id = ?
    ) order by id`).all(normalized)
    : []
  const submissionFileRows = hasSubmissionFiles
    ? (hasBatches
      ? db.prepare(`select id, batch_id, stored_path from expenses_submission_files where owner_auth_user_id = ? or batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        ) order by id`).all(normalized, normalized)
      : db.prepare('select id, batch_id, stored_path from expenses_submission_files where owner_auth_user_id = ? order by id').all(normalized))
    : []
  const exceptionRows = hasExceptions
    ? (hasBatches
      ? db.prepare(`select id from expenses_exceptions where resolved_by = ? or batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        ) order by id`).all(normalized, normalized)
      : db.prepare('select id from expenses_exceptions where resolved_by = ? order by id').all(normalized))
    : []
  const deletedExceptionRows = hasBatches && hasExceptions
    ? db.prepare(`select id from expenses_exceptions where batch_id in (
        select id from expenses_batches where owner_auth_user_id = ?
      ) order by id`).all(normalized)
    : []
  const batchStoredPaths = [...batchItemRows, ...batchAttachmentRows, ...submissionFileRows].map((row) => row.stored_path)
  const statuses = batchStoredPaths.map((storedPath) => expensesStorageFileStatus(storageDir, storedPath))
  const hasConnectionDraft = Boolean(db.prepare(
    'select auth_user_id from expenses_feishu_connection_drafts where auth_user_id = ?',
  ).get(normalized))
  const hasReceiptAccount = Boolean(db.prepare(
    'select auth_user_id from expenses_feishu_receipt_accounts where auth_user_id = ?',
  ).get(normalized))
  const connectionDraftsV2 = db.prepare(
    'select connection_id from expenses_feishu_connection_drafts_v2 where auth_user_id = ? order by connection_id',
  ).all(normalized).map((row) => row.connection_id)
  const hasUserDefault = Boolean(db.prepare(
    'select auth_user_id from expenses_feishu_user_defaults where auth_user_id = ?',
  ).get(normalized))
  return {
    batchItemRows,
    batchAttachmentRows,
    submissionFileRows,
    batchStoredPaths,
    feishuEventIds,
    feishuEventV2Ids,
    hasBatches,
    hasBatchItems,
    hasBatchAttachments,
    hasSubmissionFiles,
    hasExceptions,
    journalRows: {
      batches: batchRows.map((row) => row.id).sort(),
      batchItems: batchItemRows.map((row) => row.id).sort(),
      batchAttachments: batchAttachmentRows.map((row) => row.id).sort(),
      ...(submissionFileRows.length ? { submissionFiles: submissionFileRows.map((row) => row.id).sort() } : {}),
      exceptions: deletedExceptionRows.map((row) => row.id).sort(),
      identityConnections: identityRows.map((row) => row.connection_id).sort(),
      connectionDraft: hasConnectionDraft,
      connectionDraftsV2,
      userDefault: hasUserDefault,
      receiptAccount: hasReceiptAccount,
      submissions: submissionRows.map((row) => row.id).sort(),
      events: [...feishuEventIds].sort(),
      eventsV2: [...feishuEventV2Ids].sort(),
    },
    summary: {
      auditLogs: expensesTableCount(db, 'expenses_audit_logs', 'select count(*) as value from expenses_audit_logs where actor_auth_user_id = ? or category_name = ? or summary like ?', [normalized, normalized, likePattern(normalized)]),
      ruleBackups: expensesTableCount(db, 'expenses_rule_backups', 'select count(*) as value from expenses_rule_backups where actor_auth_user_id = ?', [normalized]),
      settings: expensesTableCount(db, 'expenses_settings', 'select count(*) as value from expenses_settings where updated_by_auth_user_id = ?', [normalized]),
      batches: batchRows.length,
      batchItems: batchItemRows.length,
      batchAttachments: batchAttachmentRows.length,
      ...(submissionFileRows.length ? { submissionFiles: submissionFileRows.length } : {}),
      batchFiles: new Set(batchStoredPaths).size,
      removableBatchFiles: new Set(batchStoredPaths.filter((_path, index) => statuses[index] === 'removable')).size,
      skippedBatchFiles: new Set(batchStoredPaths.filter((_path, index) => statuses[index] !== 'removable')).size,
      unsafeBatchFiles: new Set(batchStoredPaths.filter((_path, index) => statuses[index] === 'unsafe')).size,
      exceptions: exceptionRows.length,
      feishuIdentityLinks: identityRows.length,
      feishuConnectionDrafts: hasConnectionDraft ? 1 : 0,
      feishuConnectionDraftsV2: connectionDraftsV2.length,
      feishuUserDefaults: hasUserDefault ? 1 : 0,
      feishuReceiptAccounts: hasReceiptAccount ? 1 : 0,
      feishuSubmissions: submissionRows.length,
      feishuEvents: feishuEventIds.length,
      feishuEventsV2: feishuEventV2Ids.length,
    },
  }
}

function assertExpensesMetadataMatchesBackup(liveDb, metadataBackupPath, storageDir, normalized) {
  if (!metadataBackupPath) {
    throw new Error('Refusing Expenses deletion without a verified metadata backup')
  }
  const backup = openExpensesSqlite(metadataBackupPath, { readOnly: true })
  try {
    const quickCheck = String(Object.values(backup.prepare('pragma quick_check').get() ?? {})[0] ?? '')
    if (quickCheck !== 'ok') throw new Error(`Expenses metadata backup verification failed: ${metadataBackupPath}`)
    const backupSnapshot = expensesTargetSnapshot(backup, normalized)
    const targetMatchesBackup = (
      expensesTargetFingerprint(liveDb, normalized) === expensesTargetFingerprint(backup, normalized)
    )
    if (targetMatchesBackup) return { alreadyCommitted: false, summary: null }
    if (!expensesTargetSnapshotIsEmpty(liveDb, normalized)) {
      throw new Error('Refusing Expenses deletion: live target rows drifted from the verified metadata backup')
    }
    const ownedStoredPaths = [...new Set([
      ...backupSnapshot.batchItems.map((row) => row.stored_path),
      ...backupSnapshot.batchAttachments.map((row) => row.stored_path),
      ...(backupSnapshot.submissionFiles ?? []).map((row) => row.stored_path),
    ])]
    const remainingOwnedUploads = ownedStoredPaths.filter(
      (storedPath) => expensesStorageFileStatus(storageDir, storedPath) !== 'missing',
    )
    if (remainingOwnedUploads.length) {
      throw new Error(
        `Refusing Expenses deletion recovery: ${remainingOwnedUploads.length} orphaned owned upload(s) ` +
        'still exists after the live target metadata disappeared',
      )
    }
    return {
      alreadyCommitted: true,
      summary: inspectExpensesDeletion(backup, storageDir, normalized).summary,
    }
  } finally {
    backup.close()
  }
}

export function backupSqliteDatabase(sqlitePath, backupPath, identity = undefined) {
  const db = openSqlite(sqlitePath)
  try {
    withPrivateCreationUmask(() => {
      db.exec(`vacuum into ${sqliteLiteral(backupPath)}`)
    })
  } finally {
    db.close()
  }
  assertCreatedPrivateSingleLinkFile(backupPath, 'SQLite backup')

  const backup = new DatabaseSync(backupPath, { readOnly: true })
  let quickCheck
  try {
    const result = backup.prepare('pragma quick_check').get()
    quickCheck = String(Object.values(result ?? {})[0] ?? '')
    if (identity) {
      const table = backup
        .prepare("select name from sqlite_master where type = 'table' and name = ?")
        .get(identity.requiredTable)
      if (table?.name !== identity.requiredTable) {
        throw new Error(
          `SQLite backup schema identity failed for ${identity.databaseIdentity}: expected ${identity.requiredTable}`,
        )
      }
    }
  } finally {
    backup.close()
  }

  const sizeBytes = statSync(backupPath).size
  if (sizeBytes <= 0 || quickCheck !== 'ok') {
    throw new Error(`SQLite backup verification failed for ${backupPath}`)
  }

  return {
    path: backupPath,
    sizeBytes,
    sha256: createHash('sha256').update(readFileSync(backupPath)).digest('hex'),
    quickCheck,
  }
}

function backupExpensesSqliteDatabase(sqlitePath, backupPath) {
  const source = openExpensesSqlite(sqlitePath, { readOnly: true })
  source.close()
  const result = backupSqliteDatabase(sqlitePath, backupPath, {
    databaseIdentity: 'expenses',
    requiredTable: 'expenses_audit_logs',
  })
  const backup = new DatabaseSync(backupPath, { readOnly: true })
  try {
    assertExpensesCoreSchema(backup)
  } finally {
    backup.close()
  }
  return result
}

function backupStableExpensesSnapshotPair({
  sqlitePath,
  storageDir,
  authUserId,
  sqliteBackupPath,
  fileBackupPath,
}) {
  for (let attempt = 1; attempt <= EXPENSES_SNAPSHOT_MAX_ATTEMPTS; attempt += 1) {
    const attemptSqliteBackupPath = snapshotAttemptPath(sqliteBackupPath, attempt)
    const attemptFileBackupPath = snapshotAttemptPath(fileBackupPath, attempt)
    const sqliteBackup = backupExpensesSqliteDatabase(sqlitePath, attemptSqliteBackupPath)
    const fileBackup = backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId,
      backupPath: attemptFileBackupPath,
    })
    const metadataPaths = expensesOwnedStoredPaths(sqliteBackup.path, authUserId)
      .filter((storedPath) => expensesStorageFileStatus(storageDir, storedPath) === 'removable')
    const backedUpPaths = fileBackup ? [...backedUpExpensesFileHashes(fileBackup.path).keys()].sort() : []
    if (sameStoredPathSet(metadataPaths, backedUpPaths)) return { sqliteBackup, fileBackup }
    // Keep unstable UUID attempts untouched. They are sensitive backup evidence and may
    // only be removed later during offline exclusive maintenance.
    if (attempt < EXPENSES_SNAPSHOT_MAX_ATTEMPTS) waitBeforeExpensesSnapshotRetry()
  }
  throw new Error(
    `Unable to capture a mutually consistent Expenses metadata and file backup after ${EXPENSES_SNAPSHOT_MAX_ATTEMPTS} attempts; no deletion was started.`,
  )
}

function finalEntryExpectationMatchesFile(expected, file) {
  const actual = finalEntryExpectation(file)
  return (
    actual.dev === expected.dev &&
    actual.ino === expected.ino &&
    actual.digest === expected.digest &&
    actual.nlink === expected.nlink
  )
}

function writeDeleteAuthPrivateFileNoReplace(
  filePath,
  contents,
  { beforeStorageMutation, label, phase } = {},
) {
  const absolutePath = path.resolve(filePath)
  const directory = path.dirname(absolutePath)
  securePrivateDirectory(directory, { label: `${label ?? 'Delete-auth file'} directory` })
  const targetName = path.basename(absolutePath)
  const temporaryName = `.trada-delete-auth-${randomUUID()}.tmp`
  const temporaryPath = path.join(directory, temporaryName)
  const directoryChain = openBoundDirectoryChain(directory, `${label ?? 'Delete-auth file'} directory`)
  let expected
  try {
    expected = createPrivateFileAt(directoryChain, temporaryName, contents)
    beforeStorageMutation?.({
      filePath: absolutePath,
      phase: phase ?? 'before-delete-auth-file-publish',
      temporaryPath,
    })
    runFinalEntryMutation({
      destinationChain: directoryChain,
      destinationName: targetName,
      expected,
      operation: 'rename-verified',
      sourceChain: directoryChain,
      sourceName: temporaryName,
    })
  } finally {
    closeSync(directoryChain.target.fd)
  }
  const published = inspectExpensesRegularFileNoFollow(
    absolutePath,
    label ?? 'Published delete-auth file',
  )
  if (
    published.identity.nlink !== 1n ||
    (published.identity.mode & 0o077n) !== 0n ||
    !finalEntryExpectationMatchesFile(expected, published)
  ) {
    throw new Error(`${label ?? 'Published delete-auth file'} changed after no-replace publication`)
  }
  return published
}

function sanitizeSourceThenCapture({
  beforeStorageMutation,
  destinationChain,
  destinationName,
  expected,
  label,
  sourceChain,
  sourceName,
  sourcePath,
  terminalPath,
}) {
  runFinalEntryMutation({
    destinationChain: sourceChain,
    destinationName: sourceName,
    expected,
    operation: 'sanitize-verified',
    sourceChain,
    sourceName,
  })
  beforeStorageMutation?.({
    filePath: sourcePath,
    phase: 'after-source-sanitize-before-capture',
    terminalPath,
  })
  const sanitized = inspectExpensesRegularFileNoFollow(
    sourcePath,
    `${label} sanitized source`,
  )
  const markerExpected = {
    ...expected,
    digest: expensesTerminalMarkerHash(),
  }
  if (
    !finalEntryExpectationMatchesFile(markerExpected, sanitized) ||
    sanitized.sha256 !== expensesTerminalMarkerHash() ||
    (sanitized.identity.mode & 0o077n) !== 0n
  ) {
    throw new Error(`${label} source basename changed after held-inode sanitization`)
  }
  runFinalEntryMutation({
    destinationChain,
    destinationName,
    expected: markerExpected,
    operation: 'rename-verified',
    sourceChain,
    sourceName,
  })
  return markerExpected
}

function terminallyEraseVerifiedFile({
  beforeStorageMutation,
  expectedFile: pinnedExpectedFile = null,
  expectedHash,
  filePath,
  label,
  storageDir,
}) {
  const absolutePath = path.resolve(filePath)
  const storageRoot = path.resolve(storageDir)
  if (!pathIsWithin(storageRoot, absolutePath)) {
    throw new Error(`${label} is outside its storage root`)
  }
  const liveFile = inspectExpensesRegularFileNoFollow(absolutePath, label)
  const alreadySanitized = (
    liveFile.sha256 === expensesTerminalMarkerHash() &&
    liveFile.identity.nlink === 1n &&
    (liveFile.identity.mode & 0o077n) === 0n
  )
  if (
    pinnedExpectedFile && (
      !sameFileIdentity(pinnedExpectedFile.identity, liveFile.identity) ||
      (
        !alreadySanitized && (
          pinnedExpectedFile.identity.size !== liveFile.identity.size ||
          pinnedExpectedFile.identity.mtimeNs !== liveFile.identity.mtimeNs ||
          pinnedExpectedFile.sha256 !== liveFile.sha256
        )
      )
    )
  ) {
    throw new Error(`${label} no longer matches its creation-time verified identity`)
  }
  const expectedFile = liveFile
  if (!alreadySanitized && expectedFile.sha256 !== expectedHash) {
    throw new Error(`${label} no longer matches its verified content`)
  }
  if (expectedFile.identity.nlink !== 1n) {
    throw new Error(`${label} has an unexplained hard link`)
  }
  const terminalRoot = ensureGenericTerminalRoot(storageRoot, label)
  const sourceChain = openBoundDirectoryChain(path.dirname(absolutePath), `${label} parent`)
  const terminalChain = openBoundDirectoryChain(terminalRoot, `${label} terminal root`)
  const terminalName = terminalEntryName()
  const terminalPath = path.join(terminalRoot, terminalName)
  try {
    beforeStorageMutation?.({
      filePath: absolutePath,
      phase: 'before-final-entry-capture',
      terminalPath,
    })
    sanitizeSourceThenCapture({
      beforeStorageMutation,
      destinationChain: terminalChain,
      destinationName: terminalName,
      expected: finalEntryExpectation(expectedFile),
      label,
      sourceChain,
      sourceName: path.basename(absolutePath),
      sourcePath: absolutePath,
      terminalPath,
    })
    beforeStorageMutation?.({
      filePath: terminalPath,
      phase: 'after-terminal-capture',
    })
  } finally {
    closeSync(terminalChain.target.fd)
    closeSync(sourceChain.target.fd)
  }
  return terminalPath
}

function persistExpensesQuarantineJournal(operation, { initial = false } = {}) {
  return withExpensesDirectoryChain(
    operation.storageDir,
    operation.directory,
    {
      allowTestPathFallback: operation.allowTestPathFallback,
      expectedTargetIdentity: operation.directoryIdentity,
      label: 'Expenses quarantine operation directory',
    },
    (directoryChain) => {
      const journalPath = expensesAnchoredEntryPath(
        directoryChain,
        EXPENSES_QUARANTINE_JOURNAL_NAME,
        'Expenses quarantine journal',
      )
      const payload = `${JSON.stringify(serializableExpensesJournal(operation), null, 2)}\n`
      operation.beforeStorageMutation?.({
        directory: operation.directory,
        filePath: operation.journalPath,
        phase: initial ? 'before-journal-publish' : 'before-journal-replace',
      })
      directoryChain.verify()
      if (initial) {
        const envelope = encodeInitialExpensesJournalEnvelope(payload)
        const createdExpectation = createPrivateFileAt(
          directoryChain,
          EXPENSES_QUARANTINE_JOURNAL_NAME,
          envelope.contents,
        )
        const published = inspectExpensesRegularFileNoFollow(
          journalPath,
          'Expenses quarantine journal',
        )
        if (!finalEntryExpectationMatchesFile(createdExpectation, published)) {
          throw new Error('Published Expenses quarantine journal changed after creation')
        }
        operation.journalGeneration = envelope.generation
        operation.journalSlotSize = envelope.slotSize
        operation.journalFileExpectation = published
        return operation.journalPath
      }

      const liveExisting = inspectExpensesRegularFileNoFollow(
        journalPath,
        'Expenses quarantine journal',
      )
      const existingExpected = operation.journalFileExpectation ?? liveExisting
      if (
        !sameFileIdentity(liveExisting.identity, existingExpected.identity) ||
        liveExisting.sha256 !== existingExpected.sha256
      ) {
        throw new Error('Expenses quarantine journal changed from its captured generation')
      }
      const descriptor = openSync(
        journalPath,
        constants.O_RDWR | constants.O_NOFOLLOW,
      )
      try {
        const opened = fstatSync(descriptor, { bigint: true })
        if (!sameFileIdentity(opened, liveExisting.identity)) {
          throw new Error('Expenses quarantine journal changed while opening its durable descriptor')
        }
        const currentContents = readDescriptorBytes(descriptor, opened.size)
        const current = decodeExpensesJournalEnvelope(currentContents)
        const nextGeneration = current.generation + 1
        const nextSlotIndex = current.slotIndex === 0 ? 1 : 0
        const nextSlot = encodeExpensesJournalSlot(payload, nextGeneration, current.slotSize)
        const nextPosition = (
          EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE + (nextSlotIndex * current.slotSize)
        )
        writeDescriptorBytes(descriptor, nextSlot, nextPosition)
        fsyncSync(descriptor)
        operation.beforeStorageMutation?.({
          directory: operation.directory,
          filePath: operation.journalPath,
          generation: nextGeneration,
          phase: 'after-journal-slot-write',
        })
        const afterWrite = fstatSync(descriptor, { bigint: true })
        const finalPath = lstatIfExistsNoFollow(journalPath)
        if (
          !sameFileIdentity(opened, afterWrite) ||
          !sameFileIdentity(afterWrite, finalPath) ||
          afterWrite.size !== opened.size ||
          (afterWrite.mode & 0o077n) !== 0n ||
          afterWrite.nlink !== 1n
        ) {
          throw new Error('Expenses quarantine journal changed during durable slot publication')
        }
        const verifiedContents = readDescriptorBytes(descriptor, afterWrite.size)
        const verified = decodeExpensesJournalEnvelope(verifiedContents)
        if (verified.generation !== nextGeneration || verified.payload !== payload) {
          throw new Error('Expenses quarantine journal durable slot verification failed')
        }
        operation.journalGeneration = verified.generation
        operation.journalSlotSize = verified.slotSize
      } finally {
        closeSync(descriptor)
      }
      directoryChain.verify()
      const published = inspectExpensesRegularFileNoFollow(
        journalPath,
        'Expenses quarantine journal',
      )
      if (
        !sameFileIdentity(published.identity, liveExisting.identity) ||
        (published.identity.mode & 0o077n) !== 0n ||
        published.identity.nlink !== 1n
      ) {
        throw new Error('Published Expenses quarantine journal is not a private single-link file')
      }
      operation.journalFileExpectation = published
      return operation.journalPath
    },
  )
}

function prepareExpensesTerminalNlinkTransition(operation, identity, nextNlink) {
  let changed = false
  for (const record of operation.journal.terminalEntries) {
    if (
      record.dev === identity.dev.toString() &&
      record.ino === identity.ino.toString()
    ) {
      record.pendingNlink = nextNlink.toString()
      changed = true
    }
  }
  if (changed) persistExpensesQuarantineJournal(operation)
}

function settleExpensesTerminalNlinkTransition(operation, identity) {
  let changed = false
  const actualNlink = identity.nlink.toString()
  for (const record of operation.journal.terminalEntries) {
    if (
      record.dev === identity.dev.toString() &&
      record.ino === identity.ino.toString() &&
      record.pendingNlink
    ) {
      if (![record.nlink, record.pendingNlink].includes(actualNlink)) {
        throw new Error('Expenses terminal inode left its durable link-count transition')
      }
      record.nlink = actualNlink
      delete record.pendingNlink
      changed = true
    }
  }
  if (changed) persistExpensesQuarantineJournal(operation)
}

function reserveExpensesTerminalEntry(operation, terminalName, expectedFile, intent) {
  operation.journal.terminalEntries ??= []
  const existing = operation.journal.terminalEntries.find(({ name }) => name === terminalName)
  const record = {
    name: terminalName,
    intent,
    phase: 'reserved',
    ...expensesTerminalIdentityRecord(expectedFile),
  }
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(record)) {
      throw new Error('Expenses terminal entry reservation conflicts with its durable identity')
    }
  } else {
    operation.journal.terminalEntries.push(record)
    operation.journal.terminalEntries.sort((left, right) => left.name.localeCompare(right.name))
    persistExpensesQuarantineJournal(operation)
  }
}

function markExpensesTerminalEntryCaptured(operation, terminalName, expectedPhase) {
  const record = operation.journal.terminalEntries.find(({ name }) => name === terminalName)
  if (!record || record.phase !== 'reserved') {
    throw new Error('Expenses terminal entry has no matching durable reservation')
  }
  const terminalPath = path.join(operation.directory, terminalName)
  const file = inspectExpensesRegularFileNoFollow(
    terminalPath,
    'Expenses captured terminal entry',
  )
  const allowMarker = expectedPhase === 'marker'
  if (
    !expensesTerminalRecordMatchesFile(record, file, { allowMarker }) ||
    (expectedPhase === 'marker' && file.sha256 !== expensesTerminalMarkerHash()) ||
    (expectedPhase === 'retained' && file.sha256 !== record.originalSha256)
  ) {
    throw new Error('Expenses captured terminal entry no longer matches its durable identity')
  }
  record.phase = expectedPhase
  persistExpensesQuarantineJournal(operation)
}

function transitionExpensesTerminalGroup(operation, expectedFile, phase) {
  const matchingRecords = operation.journal.terminalEntries.filter((record) => (
    record.dev === expectedFile.identity.dev.toString() &&
    record.ino === expectedFile.identity.ino.toString()
  ))
  if (!matchingRecords.length) {
    throw new Error('Expenses terminal inode has no authenticated journal records')
  }
  for (const record of matchingRecords) record.phase = phase
  persistExpensesQuarantineJournal(operation)
}

function sanitizeVerifiedTerminalFile({ beforeStorageMutation, expected, location, operation }) {
  const before = inspectExpensesRegularFileNoFollow(
    location.path,
    'Expenses terminal entry before sanitization',
  )
  transitionExpensesTerminalGroup(operation, before, 'sanitizing')
  runFinalEntryMutation({
    destinationChain: location.chain,
    destinationName: location.name,
    expected,
    operation: 'sanitize-verified',
    sourceChain: location.chain,
    sourceName: location.name,
  })
  beforeStorageMutation?.({ filePath: location.path, phase: 'after-terminal-sanitize' })
  const after = inspectExpensesRegularFileNoFollow(
    location.path,
    'Expenses terminal entry after sanitization',
  )
  if (
    !sameFileIdentity(before.identity, after.identity) ||
    after.sha256 !== expensesTerminalMarkerHash()
  ) {
    throw new Error('Expenses terminal entry did not reach its authenticated marker state')
  }
  transitionExpensesTerminalGroup(operation, after, 'marker')
}

export { expensesJournalRowState, expensesTargetSnapshotIsEmpty, isLegacyExpensesReceiptAccountJournal, expensesOwnedStoredPaths, expensesTableCount, inspectExpensesDeletion, assertExpensesMetadataMatchesBackup, backupExpensesSqliteDatabase, backupStableExpensesSnapshotPair, finalEntryExpectationMatchesFile, writeDeleteAuthPrivateFileNoReplace, sanitizeSourceThenCapture, terminallyEraseVerifiedFile, persistExpensesQuarantineJournal, prepareExpensesTerminalNlinkTransition, settleExpensesTerminalNlinkTransition, reserveExpensesTerminalEntry, markExpensesTerminalEntryCaptured, transitionExpensesTerminalGroup, sanitizeVerifiedTerminalFile }
