import { normalizeAuthUserId } from './delete-auth-user.stoka-sql.mjs'
import { lstatSync } from 'node:fs'
import { openSqlite, LABEL_ERASURE_SCHEMA, targetSnapshotFingerprint, runTransaction, sqliteTableExists } from './delete-auth-user-core.mjs'
import { validateCapabilityTables } from './account-capability-erasure.mjs'
import { pathEntryExistsNoFollow } from './backup-integrity.mjs'
import { backupSqliteDatabase } from './delete-auth-user.expenses-3.mjs'
import path from 'node:path'
import { backupExpensesErasureAdapter, purgeExpensesSqlite } from './delete-auth-user.expenses-5.mjs'

function calculatorTargetRows(db, authUserId) {
  return db.prepare(
    'select * from calculator_saved_calculations where owner_auth_user_id = ? order by id',
  ).all(normalizeAuthUserId(authUserId))
}

function openLabelErasureSqlite(sqlitePath, { readOnly = false, databaseIdentity = 'Label account erasure' } = {}) {
  const source = lstatSync(sqlitePath)
  if (!source.isFile() || source.isSymbolicLink() || source.nlink !== 1) {
    throw new Error(`${databaseIdentity} database must be a single-link regular file`)
  }
  const db = openSqlite(sqlitePath, { databaseIdentity, readOnly, schema: LABEL_ERASURE_SCHEMA })
  try {
    const tables = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name")
      .all().map((row) => row.name)
    const hasCapabilities = validateCapabilityTables(db, 'label')
    const expected = hasCapabilities ? ['label_capability_audit', 'label_capability_overrides', 'label_user_templates'] : ['label_user_templates']
    if (JSON.stringify(tables) !== JSON.stringify(expected)) {
      throw new Error(`${databaseIdentity} has an unknown table layout`)
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function labelTargetRows(db, authUserId) {
  return db.prepare('select * from label_user_templates where owner_auth_user_id = ?')
    .all(normalizeAuthUserId(authUserId))
}

function labelTargetFingerprint(db, authUserId) {
  return targetSnapshotFingerprint('label-target-v1', labelTargetRows(db, authUserId))
}

function inspectLabelDeletion(sqlitePath, authUserId, { required = false } = {}) {
  if (typeof sqlitePath !== 'string' || sqlitePath.length === 0 || !pathEntryExistsNoFollow(sqlitePath)) {
    if (required) throw new Error(`Label database does not exist: ${sqlitePath || '<unset>'}`)
    return { skipped: true, templates: 0 }
  }
  const db = openLabelErasureSqlite(sqlitePath, { readOnly: true })
  try {
    return { skipped: false, templates: labelTargetRows(db, authUserId).length }
  } finally {
    db.close()
  }
}

function backupLabelErasureAdapter({ options, paths }) {
  if (inspectLabelDeletion(options.labelSqlite, options.authUserId, {
    required: options.labelRequired,
  }).skipped) return { label: null }
  const sourceBefore = lstatSync(options.labelSqlite, { bigint: true })
  if (!sourceBefore.isFile() || sourceBefore.isSymbolicLink() || sourceBefore.nlink !== 1n) {
    throw new Error('Label database source must be a single-link regular file before backup')
  }
  const backup = backupSqliteDatabase(options.labelSqlite, paths.label, {
    databaseIdentity: 'label', requiredTable: 'label_user_templates',
  })
  const sourceAfter = lstatSync(options.labelSqlite, { bigint: true })
  if (sourceBefore.dev !== sourceAfter.dev || sourceBefore.ino !== sourceAfter.ino ||
      !sourceAfter.isFile() || sourceAfter.isSymbolicLink() || sourceAfter.nlink !== 1n) {
    throw new Error('Label database source changed while its deletion backup was captured')
  }
  const verified = openLabelErasureSqlite(backup.path, { readOnly: true, databaseIdentity: 'Label account erasure backup' })
  verified.close()
  return {
    label: {
      ...backup,
      databaseIdentity: 'label', format: 'sqlite3',
      schemaIdentity: 'label_user_templates', source: 'label-sqlite',
      sourcePath: path.resolve(options.labelSqlite),
      sourceDevice: String(sourceAfter.dev),
      sourceInode: String(sourceAfter.ino),
    },
  }
}

export function purgeLabelSqlite({ sqlitePath, authUserId, apply, metadataBackupPath, sourceIdentity }) {
  const inspection = inspectLabelDeletion(sqlitePath, authUserId, { required: true })
  if (!apply) return inspection
  if (!metadataBackupPath) throw new Error('Label deletion requires its verified SQLite backup')
  const currentSource = lstatSync(sqlitePath, { bigint: true })
  if (sourceIdentity && (
    path.resolve(sqlitePath) !== sourceIdentity.sourcePath ||
    String(currentSource.dev) !== sourceIdentity.sourceDevice ||
    String(currentSource.ino) !== sourceIdentity.sourceInode
  )) throw new Error('Label database source identity changed after its deletion backup')
  const backup = openLabelErasureSqlite(metadataBackupPath, {
    readOnly: true, databaseIdentity: 'Label account erasure backup',
  })
  const db = openLabelErasureSqlite(sqlitePath)
  try {
    const expectedFingerprint = labelTargetFingerprint(backup, authUserId)
    return runTransaction(db, () => {
      const currentRows = labelTargetRows(db, authUserId)
      if (currentRows.length === 0) return { skipped: false, templates: 0 }
      if (targetSnapshotFingerprint('label-target-v1', currentRows) !== expectedFingerprint) {
        throw new Error('Label target changed after its deletion backup was captured')
      }
      db.prepare('delete from label_user_templates where owner_auth_user_id = ?')
        .run(normalizeAuthUserId(authUserId))
      if (labelTargetRows(db, authUserId).length !== 0) {
        throw new Error('Label account erasure postcondition failed')
      }
      return inspection
    })
  } finally {
    db.close()
    backup.close()
  }
}

function calculatorTargetFingerprint(db, authUserId) {
  return targetSnapshotFingerprint('calculator-target-v1', calculatorTargetRows(db, authUserId))
}

function inspectCalculatorDeletion(sqlitePath, authUserId, { required = false } = {}) {
  if (typeof sqlitePath !== 'string' || sqlitePath.length === 0 || !pathEntryExistsNoFollow(sqlitePath)) {
    if (required) throw new Error(`Calculator database does not exist: ${sqlitePath || '<unset>'}`)
    return { skipped: true, savedCalculations: 0 }
  }
  const db = openSqlite(sqlitePath, {
    databaseIdentity: 'Calculator account erasure',
    readOnly: true,
  })
  try {
    if (!sqliteTableExists(db, 'calculator_saved_calculations')) {
      throw new Error('Calculator account erasure schema identity is missing calculator_saved_calculations')
    }
    return { skipped: false, savedCalculations: calculatorTargetRows(db, authUserId).length }
  } finally {
    db.close()
  }
}

function backupCalculatorErasureAdapter({ options, paths }) {
  if (
    typeof options.calculatorSqlite !== 'string'
    || options.calculatorSqlite.length === 0
    || !pathEntryExistsNoFollow(options.calculatorSqlite)
  ) return { calculator: null }
  return {
    calculator: {
      ...backupSqliteDatabase(options.calculatorSqlite, paths.calculator, {
        databaseIdentity: 'calculator',
        requiredTable: 'calculator_saved_calculations',
      }),
      databaseIdentity: 'calculator',
      format: 'sqlite3',
      schemaIdentity: 'calculator_saved_calculations',
      source: 'calculator-sqlite',
    },
  }
}

export function purgeCalculatorSqlite({ sqlitePath, authUserId, apply, metadataBackupPath }) {
  const inspection = inspectCalculatorDeletion(sqlitePath, authUserId)
  if (inspection.skipped || !apply) return inspection
  if (!metadataBackupPath) throw new Error('Calculator deletion requires its verified SQLite backup')
  const backup = openSqlite(metadataBackupPath, {
    databaseIdentity: 'Calculator account erasure backup',
    readOnly: true,
  })
  const db = openSqlite(sqlitePath, { databaseIdentity: 'Calculator account erasure' })
  try {
    const expectedFingerprint = calculatorTargetFingerprint(backup, authUserId)
    return runTransaction(db, () => {
      const currentRows = calculatorTargetRows(db, authUserId)
      if (currentRows.length === 0) {
        return { skipped: false, savedCalculations: 0 }
      }
      if (targetSnapshotFingerprint('calculator-target-v1', currentRows) !== expectedFingerprint) {
        throw new Error('Calculator target changed after its deletion backup was captured')
      }
      db.prepare('delete from calculator_saved_calculations where owner_auth_user_id = ?')
        .run(normalizeAuthUserId(authUserId))
      if (calculatorTargetRows(db, authUserId).length !== 0) {
        throw new Error('Calculator account erasure postcondition failed')
      }
      return inspection
    })
  } finally {
    db.close()
    backup.close()
  }
}

export function inspectFapiaoRetirementState(options) {
  // The original installation stays protected after its env entries are removed.
  const sqlitePaths = ['/var/lib/fapiaorule/fapiaorule.sqlite', options.fapiaoruleSqlite]
    .filter((value) => typeof value === 'string' && value.length > 0)
  const retiredPaths = [
    ...sqlitePaths.flatMap((sqlitePath) => ['', '-wal', '-shm', '-journal'].map((suffix) => `${sqlitePath}${suffix}`)),
    '/var/lib/fapiaorule/uploads', options.fapiaoruleStorageDir,
  ].filter((value) => typeof value === 'string' && value.length > 0)
  if (retiredPaths.some((retiredPath) => pathEntryExistsNoFollow(retiredPath))) {
    throw new Error(
      'Retired Fapiao artifacts remain: refuse account deletion until separate offline reconciliation',
    )
  }
  return {
    retired: true,
    skipped: true,
  }
}

// The orchestrator owns only deletion invariants. Each App adapter owns its local
// tables, files, and retention semantics; no App business code is shared here.
const ACCOUNT_ERASURE_ADAPTERS = Object.freeze([
  {
    key: 'label',
    backup: backupLabelErasureAdapter,
  },
  {
    key: 'calculator',
    backup: backupCalculatorErasureAdapter,
  },
  {
    key: 'expenses',
    backup: backupExpensesErasureAdapter,
    purge: ({ options, apply, backups, checkpoint }) => purgeExpensesSqlite({
      allowTestPathFallback: options.allowExpensesTestPathFallback ?? false,
      beforeStorageMutation: options.beforeExpensesStorageMutation,
      sqlitePath: options.expensesSqlite,
      storageDir: options.expensesStorageDir,
      authUserId: options.authUserId,
      apply,
      fileBackupPath: backups?.artifacts.expensesFiles?.path ?? null,
      initialSummary: checkpoint?.initialSummaries?.expenses ?? null,
      metadataBackupPath: backups?.artifacts.expenses?.path ?? null,
    }),
  },
])


export { openLabelErasureSqlite, labelTargetRows, labelTargetFingerprint, inspectLabelDeletion, inspectCalculatorDeletion, ACCOUNT_ERASURE_ADAPTERS }
