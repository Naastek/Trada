import { defaultSqlitePath, repoRoot, nowStamp, APPLY_CONFIRMATION, expensesStorageFileStatus, ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION, ACCOUNT_ERASURE_PHASES, ExpensesPostCommitCleanupRequiredError } from './delete-auth-user-core.mjs'
import path from 'node:path'
import { normalizeAuthUserId, buildStokaSummarySql, buildStokaTargetSnapshotSql, buildStokaApplySql } from './delete-auth-user.stoka-sql.mjs'
import { runStokaPsql } from './delete-auth-user.stoka-runtime.mjs'
import { purgePlatformSqlite, freezePlatformAccountForDeletion } from './delete-auth-user.platform.mjs'
import { purgeFormdeskSqlite } from './delete-auth-user.formdesk.mjs'
import { purgeSealSqlite } from './delete-auth-user.seal.mjs'
import { inspectFapiaoRetirementState, inspectCalculatorDeletion, inspectLabelDeletion, purgeLabelSqlite, ACCOUNT_ERASURE_ADAPTERS, purgeCalculatorSqlite } from './delete-auth-user.label-calculator.mjs'
import { purgeExpensesSqlite, recoverExpensesQuarantineBeforeBackup } from './delete-auth-user.expenses-5.mjs'
import { buildStokaUserReferenceContractSql, assertStokaUserReferenceContract, assertStokaErasureSummary } from './delete-auth-user.stoka-contract.mjs'
import { openExpensesSqlite, assertExpensesStoragePathsSafe } from './delete-auth-user.expenses-1.mjs'
import { inspectExpensesDeletion } from './delete-auth-user.expenses-3.mjs'
import { sqliteBackupTargetIdentity, digestBuffer, writeAccountErasureCheckpoint, assertAccountErasureIdentityCoverage, readAccountErasureCheckpoint, emptyPhaseMap, emptyResultMap, validateAccountErasureBackupSet, recoverAccountErasureCheckpointGenerations } from './delete-auth-user.checkpoint.mjs'
import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'
import { eraseAccountCapabilities } from './account-capability-erasure.mjs'
import { pathEntryExistsNoFollow } from './backup-integrity.mjs'
import { backupBeforeApply } from './delete-auth-user.backups.mjs'

export function parseArgs(argv) {
  const [mode, ...rest] = argv
  if (!['dry-run', 'apply'].includes(mode)) {
    throw new Error('Usage: node trada/tooling/scripts/ops/delete-auth-user.mjs <dry-run|apply> --auth-user-id <auth-user-id> --label-sqlite path [--platform-sqlite path] [--formdesk-sqlite path] [--seal-sqlite path] [--fapiaorule-sqlite path] [--fapiaorule-storage-dir path] [--expenses-sqlite path] [--expenses-storage-dir path] [--calculator-sqlite path]')
  }

  // Legacy CLI/env paths are read-only absence checks, never mutation targets.
  const defaultFapiaoruleSqlite = defaultSqlitePath(
    'FAPIAORULE_SQLITE_PATH',
    'backend/apps/fapiaorule/data/fapiaorule.sqlite',
  )
  const defaultExpensesSqlite = defaultSqlitePath(
    'EXPENSES_SQLITE_PATH',
    'backend/apps/expenses/data/expenses.sqlite',
  )
  const options = {
    mode,
    authUserId: '',
    platformSqlite: defaultSqlitePath(
      'PLATFORM_SQLITE_PATH',
      'backend/apps/platform/data/platform.sqlite',
    ),
    formdeskSqlite: defaultSqlitePath(
      'FORMDESK_SQLITE_PATH',
      'backend/apps/formdesk/data/formdesk.sqlite',
    ),
    sealSqlite: defaultSqlitePath(
      'SEAL_SQLITE_PATH',
      'backend/apps/seal/data/seal.sqlite',
    ),
    fapiaoruleSqlite: defaultFapiaoruleSqlite,
    fapiaoruleStorageDir: process.env.FAPIAORULE_STORAGE_DIR || path.join(
      path.dirname(defaultFapiaoruleSqlite),
      'uploads',
    ),
    expensesSqlite: defaultExpensesSqlite,
    calculatorSqlite: process.env.CALCULATOR_SQLITE_PATH
      || process.env.TRADA_CALCULATOR_SQLITE_PATH
      || path.join(repoRoot, 'backend/apps/calculator/data/calculator.sqlite'),
    calculatorRequired: Boolean(process.env.CALCULATOR_SQLITE_PATH || process.env.TRADA_CALCULATOR_SQLITE_PATH),
    labelSqlite: process.env.TRADA_LABEL_SQLITE_PATH || process.env.LABEL_SQLITE_PATH || '',
    labelRequired: true,
    folioSqlite: process.env.TRADA_FOLIO_SQLITE_PATH || '',
    folioRequired: true,
    buttercheckSqlite: process.env.TRADA_BUTTERCHECK_SQLITE_PATH || '',
    buttercheckRequired: true,
    expensesStorageDir: process.env.EXPENSES_STORAGE_DIR || path.join(
      path.dirname(defaultExpensesSqlite),
      'uploads',
    ),
    backupDir: process.env.TRADA_BACKUP_DIR || path.join(repoRoot, '.codex-local/backups', `auth-user-delete-${nowStamp()}`),
    stokaMode: 'docker',
    stokaComposeDir: path.join(repoRoot, 'backend/apps/stoka'),
    stokaEnvFile: '.env',
    stokaDbUser: 'stoka',
    stokaDbName: 'stoka',
    stokaSudo: true,
    confirmation: '',
  }
  let fapiaoruleSqliteFlag = false
  let fapiaoruleStorageDirFlag = false
  let expensesSqliteFlag = false
  let expensesStorageDirFlag = false

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    const next = () => {
      index += 1
      if (index >= rest.length) throw new Error(`${arg} requires a value`)
      return rest[index]
    }

    if (arg === '--auth-user-id') options.authUserId = next()
    else if (arg === '--platform-sqlite') options.platformSqlite = next()
    else if (arg === '--formdesk-sqlite') options.formdeskSqlite = next()
    else if (arg === '--seal-sqlite') options.sealSqlite = next()
    else if (arg === '--fapiaorule-sqlite') {
      options.fapiaoruleSqlite = next()
      fapiaoruleSqliteFlag = true
    } else if (arg === '--fapiaorule-storage-dir') {
      options.fapiaoruleStorageDir = next()
      fapiaoruleStorageDirFlag = true
    } else if (arg === '--expenses-sqlite') {
      options.expensesSqlite = next()
      expensesSqliteFlag = true
    } else if (arg === '--expenses-storage-dir') {
      options.expensesStorageDir = next()
      expensesStorageDirFlag = true
    } else if (arg === '--calculator-sqlite') {
      options.calculatorSqlite = next()
      options.calculatorRequired = true
    } else if (arg === '--label-sqlite') {
      options.labelSqlite = next()
      options.labelRequired = true
    } else if (arg === '--folio-sqlite') {
      options.folioSqlite = next(); options.folioRequired = true
    } else if (arg === '--buttercheck-sqlite') {
      options.buttercheckSqlite = next(); options.buttercheckRequired = true
    } else if (arg === '--backup-dir') options.backupDir = next()
    else if (arg === '--skip-stoka') options.stokaMode = 'none'
    else if (arg === '--stoka-compose-dir') options.stokaComposeDir = next()
    else if (arg === '--stoka-env-file') options.stokaEnvFile = next()
    else if (arg === '--stoka-db-user') options.stokaDbUser = next()
    else if (arg === '--stoka-db-name') options.stokaDbName = next()
    else if (arg === '--no-stoka-sudo') options.stokaSudo = false
    else if (arg === '--confirmation') options.confirmation = next()
    else throw new Error(`Unknown argument: ${arg}`)
  }

  if (fapiaoruleSqliteFlag && !fapiaoruleStorageDirFlag) {
    options.fapiaoruleStorageDir = path.join(path.dirname(options.fapiaoruleSqlite), 'uploads')
  }
  if (expensesSqliteFlag && !expensesStorageDirFlag) {
    options.expensesStorageDir = path.join(path.dirname(options.expensesSqlite), 'uploads')
  }
  options.authUserId = normalizeAuthUserId(options.authUserId)
  for (const app of ['folio', 'buttercheck']) {
    if (!options[`${app}Sqlite`] || !path.isAbsolute(options[`${app}Sqlite`])) throw new Error(`${app} requires an explicit absolute --${app}-sqlite path`)
  }
  if (!options.labelSqlite || !path.isAbsolute(options.labelSqlite)) {
    throw new Error('Label account erasure requires an absolute --label-sqlite path or private TRADA_LABEL_SQLITE_PATH')
  }
  if (options.mode === 'apply' && options.confirmation !== APPLY_CONFIRMATION) {
    throw new Error(`apply requires --confirmation ${APPLY_CONFIRMATION}`)
  }

  return options
}

function runStokaQuery(options, sql) {
  return runStokaPsql({
    sql,
    authUserId: options.authUserId,
    composeDir: options.stokaComposeDir,
    envFile: options.stokaEnvFile,
    dbUser: options.stokaDbUser,
    dbName: options.stokaDbName,
    useSudo: options.stokaSudo,
    spawnCommand: options.spawnCommand,
  })
}

function inspectAccountErasureTargets(options) {
  const result = {
    platform: purgePlatformSqlite({
      sqlitePath: options.platformSqlite, authUserId: options.authUserId, apply: false,
    }),
    formdesk: purgeFormdeskSqlite({
      sqlitePath: options.formdeskSqlite, authUserId: options.authUserId, apply: false,
    }),
    seal: purgeSealSqlite({
      sqlitePath: options.sealSqlite, authUserId: options.authUserId, apply: false,
    }),
    fapiaorule: inspectFapiaoRetirementState(options),
    expenses: purgeExpensesSqlite({
      allowTestPathFallback: options.allowExpensesTestPathFallback ?? false,
      beforeStorageMutation: options.beforeExpensesStorageMutation,
      sqlitePath: options.expensesSqlite,
      storageDir: options.expensesStorageDir,
      authUserId: options.authUserId,
      apply: false,
    }),
    calculator: inspectCalculatorDeletion(options.calculatorSqlite, options.authUserId, {
      required: options.calculatorRequired,
    }),
    label: inspectLabelDeletion(options.labelSqlite, options.authUserId, {
      required: options.labelRequired,
    }),
    stoka: null,
    stokaTargetSnapshot: null,
  }
  if (options.stokaMode === 'docker') {
    const userReferenceContract = runStokaQuery(options, buildStokaUserReferenceContractSql())
      .users_fk_contract
    assertStokaUserReferenceContract(userReferenceContract)
    result.stoka = runStokaQuery(options, buildStokaSummarySql(options.authUserId))
    assertStokaErasureSummary(result.stoka)
    result.stokaTargetSnapshot = runStokaQuery(
      options,
      buildStokaTargetSnapshotSql(options.authUserId),
    ).target_snapshot
    if (typeof result.stokaTargetSnapshot !== 'string' || !result.stokaTargetSnapshot) {
      throw new Error('Stoka target snapshot preflight did not return a valid value')
    }
  }
  if (options.mode === 'apply') {
    if (result.expenses.pendingQuarantines === 0) {
      const expenses = openExpensesSqlite(options.expensesSqlite, { readOnly: true })
      try {
        const deletion = inspectExpensesDeletion(expenses, options.expensesStorageDir, options.authUserId)
        const statuses = deletion.batchStoredPaths.map((storedPath) => (
          expensesStorageFileStatus(options.expensesStorageDir, storedPath)
        ))
        assertExpensesStoragePathsSafe(
          options.expensesStorageDir,
          deletion.batchStoredPaths,
          statuses,
        )
      } finally {
        expenses.close()
      }
    }
  }
  return result
}

function activateAccountErasureCheckpoint({
  backups,
  checkpoint,
  options,
  stokaSummary,
}) {
  const identity = sqliteBackupTargetIdentity(backups, options)
  identity.targetFingerprints.stoka = checkpoint.stokaEnabled
    ? digestBuffer(Buffer.from(checkpoint.stokaTargetSnapshot, 'base64'))
    : null
  identity.initialSummaries.stoka = checkpoint.stokaEnabled ? stokaSummary : null
  return writeAccountErasureCheckpoint(options.backupDir, {
    ...checkpoint,
    state: 'active',
    backupManifestDigest: backups.manifestDigest,
    artifactKeys: backups.artifactKeys,
    targetFingerprints: identity.targetFingerprints,
    initialSummaries: identity.initialSummaries,
  }, { beforeStorageMutation: options.beforeCheckpointStorageMutation })
}

function assertActiveBackupBinding(checkpoint, backups, options) {
  if (checkpoint.backupManifestDigest !== backups.manifestDigest) {
    throw new Error('Account erasure checkpoint does not match the original backup manifest')
  }
  if (JSON.stringify(checkpoint.artifactKeys) !== JSON.stringify(backups.artifactKeys)) {
    throw new Error('Account erasure checkpoint artifact set does not match the original backup set')
  }
  const identity = sqliteBackupTargetIdentity(backups, options)
  for (const key of ['platform', 'formdesk', 'seal', 'fapiaorule', 'expenses', 'label']) {
    if (identity.targetFingerprints[key] !== checkpoint.targetFingerprints[key]) {
      throw new Error(`Account erasure initial target fingerprint mismatch for ${key}`)
    }
  }
  const stokaFingerprint = checkpoint.stokaEnabled
    ? digestBuffer(Buffer.from(checkpoint.stokaTargetSnapshot, 'base64'))
    : null
  if (stokaFingerprint !== checkpoint.targetFingerprints.stoka) {
    throw new Error('Account erasure initial target fingerprint mismatch for Stoka')
  }
}

function markAccountErasurePhase(options, checkpoint, phase, result) {
  return writeAccountErasureCheckpoint(options.backupDir, {
    ...checkpoint,
    phases: { ...checkpoint.phases, [phase]: true },
    results: { ...checkpoint.results, [phase]: result },
  }, { beforeStorageMutation: options.beforeCheckpointStorageMutation })
}

function assertCompletedLabelPhase(checkpoint, backups, options) {
  if (!checkpoint.phases.label || !backups.artifacts.label) return
  const residual = inspectLabelDeletion(options.labelSqlite, options.authUserId, { required: true })
  if (residual.templates !== 0) {
    throw new Error('Label account erasure has residual target templates after its completed checkpoint phase')
  }
}

function runAccountErasurePhase(phase, { backups, checkpoint, options }) {
  if (phase === 'label') {
    if (!backups.artifacts.label) return inspectLabelDeletion(options.labelSqlite, options.authUserId)
    const result = purgeLabelSqlite({
      sqlitePath: options.labelSqlite,
      authUserId: options.authUserId,
      apply: true,
      metadataBackupPath: backups.artifacts.label.path,
      sourceIdentity: backups.artifacts.label,
    })
    return result.templates === 0 ? checkpoint.initialSummaries.label : result
  }
  if (phase === 'expenses') {
    return ACCOUNT_ERASURE_ADAPTERS.find((adapter) => adapter.key === phase).purge({
      options, apply: true, backups, checkpoint,
    })
  }
  // Keep the historical checkpoint slot; never reinterpret it as an active App.
  if (phase === 'fapiaorule') return inspectFapiaoRetirementState(options)
  if (phase === 'seal') {
    return purgeSealSqlite({
      sqlitePath: options.sealSqlite,
      authUserId: options.authUserId,
      apply: true,
      metadataBackupPath: backups.artifacts.seal.path,
    })
  }
  if (phase === 'formdesk') {
    return purgeFormdeskSqlite({
      sqlitePath: options.formdeskSqlite,
      authUserId: options.authUserId,
      apply: true,
      metadataBackupPath: backups.artifacts.formdesk.path,
    })
  }
  if (phase === 'stoka') {
    const currentSummary = runStokaQuery(options, buildStokaSummarySql(options.authUserId))
    if (assertStokaErasureSummary(currentSummary).erased) return checkpoint.initialSummaries.stoka
    const result = runStokaQuery(
      options,
      buildStokaApplySql(options.authUserId, checkpoint.stokaTargetSnapshot),
    )
    const residualSummary = runStokaQuery(options, buildStokaSummarySql(options.authUserId))
    assertStokaErasureSummary(residualSummary, { requireErased: true })
    return result
  }
  if (phase === 'platform') {
    purgeCalculatorSqlite({
      sqlitePath: options.calculatorSqlite,
      authUserId: options.authUserId,
      apply: true,
      metadataBackupPath: backups.artifacts.calculator?.path ?? null,
    })
    return purgePlatformSqlite({
      sqlitePath: options.platformSqlite,
      authUserId: options.authUserId,
      apply: true,
      metadataBackupPath: backups.artifacts.platform.path,
    })
  }
  throw new Error(`Unknown account erasure phase: ${phase}`)
}

export function runCli(options) {
  // This tool must not leave an identity claim behind or erase revocation
  // evidence. Check before claiming the shared lifecycle lock, then repeat
  // under the lock to close the bootstrap-versus-erasure inspection race.
  assertAccountErasureIdentityCoverage(options)
  const lifecycleLock = acquireFeishuIdentityLifecycleLock(options.platformSqlite)
  try {
    assertAccountErasureIdentityCoverage(options)
    return runCliUnlocked(options)
  } finally {
    lifecycleLock.release()
  }
}

function runCliUnlocked(options) {
  const capabilityInspection = eraseAccountCapabilities(options)
  const inspection = inspectAccountErasureTargets(options)
  if (options.mode === 'dry-run') {
    const { stokaTargetSnapshot: _stokaTargetSnapshot, ...results } = inspection
    return {
      authUserId: options.authUserId,
      mode: options.mode,
      freeze: null,
      backups: null,
      ...results,
      capabilities: capabilityInspection,
    }
  }

  let checkpoint = readAccountErasureCheckpoint(options)
  let backups
  if (!checkpoint) {
    if (pathEntryExistsNoFollow(path.join(options.backupDir, 'backup-manifest.json'))) {
      throw new Error('Refusing account deletion: backup manifest exists without its durable checkpoint')
    }
    const freeze = freezePlatformAccountForDeletion({
      sqlitePath: options.platformSqlite,
      authUserId: options.authUserId,
    })
    let recoveredExpensesSummary = null
    try {
      recoveredExpensesSummary = recoverExpensesQuarantineBeforeBackup({
        allowTestPathFallback: options.allowExpensesTestPathFallback ?? false,
        beforeStorageMutation: options.beforeExpensesStorageMutation,
        sqlitePath: options.expensesSqlite,
        storageDir: options.expensesStorageDir,
        authUserId: options.authUserId,
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Expenses quarantine recovery failed after the target account was disabled; the account remains disabled. ${detail}`,
        { cause: error },
      )
    }
    const stokaTargetSnapshot = options.stokaMode === 'docker'
      ? runStokaQuery(options, buildStokaTargetSnapshotSql(options.authUserId)).target_snapshot
      : null
    const phases = emptyPhaseMap(options.stokaMode === 'docker')
    const results = emptyResultMap(options.stokaMode === 'docker')
    if (recoveredExpensesSummary) {
      phases.expenses = true
      results.expenses = { ...recoveredExpensesSummary, warnings: [] }
    }
    checkpoint = writeAccountErasureCheckpoint(options.backupDir, {
      schemaVersion: ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION,
      authUserId: options.authUserId,
      state: 'preparing',
      stokaEnabled: options.stokaMode === 'docker',
      freeze,
      backupManifestDigest: null,
      artifactKeys: [],
      targetFingerprints: null,
      stokaTargetSnapshot,
      initialSummaries: null,
      phases,
      results,
    }, { beforeStorageMutation: options.beforeCheckpointStorageMutation })
    try {
      backupBeforeApply(options, {
        beforeBackupControlMutation: options.beforeBackupControlMutation,
      })
      backups = validateAccountErasureBackupSet(options)
      if (checkpoint.stokaEnabled) {
        const afterBackup = runStokaQuery(
          options,
          buildStokaTargetSnapshotSql(options.authUserId),
        ).target_snapshot
        if (afterBackup !== checkpoint.stokaTargetSnapshot) {
          throw new Error('Stoka target changed while the initial backup set was being captured')
        }
      }
      checkpoint = activateAccountErasureCheckpoint({
        backups,
        checkpoint,
        options,
        stokaSummary: inspection.stoka,
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Deletion backup failed after the target account was disabled; the account remains disabled. ${detail}`,
        { cause: error },
      )
    }
  } else {
    backups = validateAccountErasureBackupSet(options)
    if (checkpoint.state === 'preparing') {
      if (checkpoint.stokaEnabled) {
        const currentSnapshot = runStokaQuery(
          options,
          buildStokaTargetSnapshotSql(options.authUserId),
        ).target_snapshot
        if (currentSnapshot !== checkpoint.stokaTargetSnapshot) {
          throw new Error('Stoka target changed after the original backup attempt; refusing recovery')
        }
      }
      checkpoint = activateAccountErasureCheckpoint({
        backups,
        checkpoint,
        options,
        stokaSummary: inspection.stoka,
      })
    } else {
      assertActiveBackupBinding(checkpoint, backups, options)
      recoverAccountErasureCheckpointGenerations(
        path.resolve(options.backupDir),
        checkpoint,
        options.beforeCheckpointStorageMutation,
      )
    }
  }

  // The main checkpoint has frozen the account and verified the backup set.
  // App-owned capability cleanup has independent verified, retryable backups; audit is retained.
  eraseAccountCapabilities(options, true)
  assertCompletedLabelPhase(checkpoint, backups, options)
  for (const phase of ACCOUNT_ERASURE_PHASES) {
    if (phase === 'platform') assertCompletedLabelPhase(checkpoint, backups, options)
    if (checkpoint.phases[phase]) continue
    options.beforeAccountErasurePhase?.({ phase, checkpoint, backups })
    const phaseResult = runAccountErasurePhase(phase, { backups, checkpoint, options })
    if (
      phase === 'expenses' &&
      (phaseResult?.recoveryRequired || (phaseResult?.warnings?.length ?? 0) > 0)
    ) {
      throw new ExpensesPostCommitCleanupRequiredError(phaseResult)
    }
    options.afterAccountErasurePhase?.({ phase, result: phaseResult, checkpoint, backups })
    checkpoint = markAccountErasurePhase(options, checkpoint, phase, phaseResult)
  }

  assertCompletedLabelPhase(checkpoint, backups, options)

  return {
    authUserId: options.authUserId,
    mode: options.mode,
    freeze: checkpoint.freeze,
    backups: { artifacts: backups.artifacts, manifestPath: backups.manifestPath },
    platform: checkpoint.results.platform,
    formdesk: checkpoint.results.formdesk,
    seal: checkpoint.results.seal,
    fapiaorule: checkpoint.results.fapiaorule,
    expenses: checkpoint.results.expenses,
    calculator: inspectCalculatorDeletion(options.calculatorSqlite, options.authUserId, {
      required: options.calculatorRequired,
    }),
    label: checkpoint.results.label,
    stoka: checkpoint.stokaEnabled ? checkpoint.results.stoka : null,
  }
}

