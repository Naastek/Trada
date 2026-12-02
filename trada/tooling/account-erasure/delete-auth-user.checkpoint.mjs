import path from 'node:path'
import { ACCOUNT_ERASURE_CHECKPOINT_NAME, ACCOUNT_ERASURE_PHASES, accountErasureCheckpointExpectations, ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION, ACCOUNT_ERASURE_CHECKPOINT_LEGACY_SCHEMA_VERSION, sqliteTableExists, PLATFORM_ERASURE_SCHEMA, FORMDESK_ERASURE_SCHEMA, SEAL_ERASURE_SCHEMA, openSqlite, targetSnapshotFingerprint } from './delete-auth-user-core.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { expensesTerminalMarkerHash, inspectExpensesRegularFileNoFollow, ensureGenericTerminalRoot, openBoundDirectoryChain, terminalEntryName, runFinalEntryMutation, finalEntryExpectation, createPrivateFileAt, lstatIfExistsNoFollow, openExpensesSqlite, expensesTargetFingerprint } from './delete-auth-user.expenses-1.mjs'
import { pathEntryExistsNoFollow, securePrivateDirectory, readPrivateRegularFileStable, verifyStokaPostgresPlainDumpFile } from '../scripts/ops/backup-integrity.mjs'
import { terminallyEraseVerifiedFile, finalEntryExpectationMatchesFile, sanitizeSourceThenCapture, inspectExpensesDeletion } from './delete-auth-user.expenses-3.mjs'
import { readdirSync, closeSync, lstatSync } from 'node:fs'
import { openLabelErasureSqlite, labelTargetFingerprint, labelTargetRows } from './delete-auth-user.label-calculator.mjs'
import { DatabaseSync } from 'node:sqlite'
import { platformTargetSnapshot, platformSummaryFromSnapshot } from './delete-auth-user.platform.mjs'
import { formdeskTargetSnapshot, formdeskSummaryFromSnapshot } from './delete-auth-user.formdesk.mjs'
import { sealTargetSnapshot, sealSummaryFromSnapshot } from './delete-auth-user.seal.mjs'

const ACCOUNT_ERASURE_ARTIFACT_IDENTITIES = Object.freeze({
  platform: ['passauth', 'sqlite3', 'shared_accounts', 'passauth-sqlite'],
  formdesk: ['formdesk', 'sqlite3', 'users', 'formdesk-sqlite'],
  seal: ['seal', 'sqlite3', 'seal_profiles', 'seal-sqlite'],
  expenses: ['expenses', 'sqlite3', 'expenses_audit_logs', 'expenses-sqlite'],
  expensesFiles: ['expenses-files', 'sqlite3', 'expenses_deleted_batch_files', 'expenses-storage'],
  calculator: ['calculator', 'sqlite3', 'calculator_saved_calculations', 'calculator-sqlite'],
  label: ['label', 'sqlite3', 'label_user_templates', 'label-sqlite'],
  stoka: ['stoka', 'postgresql-plain', 'stoka-critical-v1', 'stoka-postgres'],
})

function accountErasureCheckpointPath(backupDir) {
  return path.join(backupDir, ACCOUNT_ERASURE_CHECKPOINT_NAME)
}

function digestBuffer(contents) {
  return createHash('sha256').update(contents).digest('hex')
}

function exactObjectKeys(value, expectedKeys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  const actual = Object.keys(value).sort()
  const expected = [...expectedKeys].sort()
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label} has an incompatible shape`)
  }
}

function emptyPhaseMap(stokaEnabled) {
  return Object.fromEntries(ACCOUNT_ERASURE_PHASES.map((phase) => [
    phase,
    phase === 'stoka' && !stokaEnabled,
  ]))
}

function emptyResultMap(stokaEnabled) {
  return Object.fromEntries(ACCOUNT_ERASURE_PHASES.map((phase) => [
    phase,
    phase === 'stoka' && !stokaEnabled ? { skipped: true } : null,
  ]))
}

function accountErasureCheckpointTemporaryPattern(checkpointName) {
  return new RegExp(
    `^\\.${checkpointName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.` +
    '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.tmp$',
  )
}

function validateCheckpointDisplacedGeneration(record, checkpointName) {
  if (record === null) return
  exactObjectKeys(
    record,
    ['temporaryName', 'dev', 'ino', 'mode', 'nlink', 'digest'],
    'Account erasure displaced checkpoint generation',
  )
  if (
    typeof record.temporaryName !== 'string' ||
    !accountErasureCheckpointTemporaryPattern(checkpointName).test(record.temporaryName) ||
    path.basename(record.temporaryName) !== record.temporaryName ||
    !/^\d+$/.test(record.dev ?? '') ||
    !/^\d+$/.test(record.ino ?? '') ||
    !/^\d+$/.test(record.mode ?? '') ||
    !/^[1-9]\d*$/.test(record.nlink ?? '') ||
    !/^[a-f0-9]{64}$/.test(record.digest ?? '')
  ) {
    throw new Error('Account erasure displaced checkpoint generation is invalid')
  }
}

function displacedCheckpointGenerationMatchesFile(record, file, { allowMarker = false } = {}) {
  return (
    record.dev === file.identity.dev.toString() &&
    record.ino === file.identity.ino.toString() &&
    record.mode === file.identity.mode.toString() &&
    record.nlink === file.identity.nlink.toString() &&
    (
      record.digest === file.sha256 ||
      (allowMarker && file.sha256 === expensesTerminalMarkerHash())
    )
  )
}

function recoverDisplacedCheckpointGeneration(backupRoot, checkpoint, beforeStorageMutation) {
  const record = checkpoint?.displacedGeneration
  if (!record) return
  const checkpointName = path.basename(accountErasureCheckpointPath(backupRoot))
  validateCheckpointDisplacedGeneration(record, checkpointName)
  const temporaryPath = path.join(backupRoot, record.temporaryName)
  if (!pathEntryExistsNoFollow(temporaryPath)) return
  const displaced = inspectExpensesRegularFileNoFollow(
    temporaryPath,
    'Displaced account erasure checkpoint generation',
  )
  if (
    !displacedCheckpointGenerationMatchesFile(record, displaced, { allowMarker: true }) ||
    displaced.identity.nlink !== 1n ||
    (displaced.identity.mode & 0o077n) !== 0n
  ) {
    throw new Error(
      'Displaced account erasure checkpoint generation does not match its authenticated current-checkpoint record; FOREIGN retained',
    )
  }
  beforeStorageMutation?.({
    checkpointPath: accountErasureCheckpointPath(backupRoot),
    phase: 'before-recovered-old-checkpoint-capture',
    temporaryPath,
  })
  terminallyEraseVerifiedFile({
    beforeStorageMutation,
    expectedFile: displaced,
    expectedHash: record.digest,
    filePath: temporaryPath,
    label: 'Displaced account erasure checkpoint generation',
    storageDir: backupRoot,
  })
}

function recoverSanitizedCheckpointGenerations(backupRoot, beforeStorageMutation) {
  const checkpointName = path.basename(accountErasureCheckpointPath(backupRoot))
  const temporaryPattern = accountErasureCheckpointTemporaryPattern(checkpointName)
  const candidates = readdirSync(backupRoot)
    .filter((name) => temporaryPattern.test(name))
    .sort()
  if (!candidates.length) return
  const terminalRoot = ensureGenericTerminalRoot(backupRoot, 'Account erasure checkpoint')
  const sourceChain = openBoundDirectoryChain(backupRoot, 'Account erasure backup directory')
  const terminalChain = openBoundDirectoryChain(
    terminalRoot,
    'Account erasure checkpoint terminal root',
  )
  try {
    for (const sourceName of candidates) {
      const sourcePath = path.join(backupRoot, sourceName)
      const marker = inspectExpensesRegularFileNoFollow(
        sourcePath,
        'Interrupted account erasure checkpoint marker',
      )
      if (
        marker.sha256 !== expensesTerminalMarkerHash() ||
        marker.identity.nlink !== 1n ||
        (marker.identity.mode & 0o077n) !== 0n
      ) {
        throw new Error(
          'Account erasure checkpoint temporary generation is not an authenticated terminal marker; ' +
          'offline recovery required',
        )
      }
      const terminalName = terminalEntryName()
      const terminalPath = path.join(terminalRoot, terminalName)
      beforeStorageMutation?.({
        checkpointPath: accountErasureCheckpointPath(backupRoot),
        phase: 'before-interrupted-checkpoint-marker-capture',
        temporaryPath: sourcePath,
        terminalPath,
      })
      runFinalEntryMutation({
        destinationChain: terminalChain,
        destinationName: terminalName,
        expected: finalEntryExpectation(marker),
        operation: 'rename-verified',
        sourceChain,
        sourceName,
      })
    }
  } finally {
    closeSync(terminalChain.target.fd)
    closeSync(sourceChain.target.fd)
  }
}

function recoverAccountErasureCheckpointGenerations(
  backupRoot,
  checkpoint,
  beforeStorageMutation,
) {
  recoverDisplacedCheckpointGeneration(backupRoot, checkpoint, beforeStorageMutation)
  recoverSanitizedCheckpointGenerations(backupRoot, beforeStorageMutation)
}

export function writeAccountErasureCheckpoint(
  backupDir,
  checkpoint,
  { beforeStorageMutation } = {},
) {
  const backupRoot = path.resolve(backupDir)
  securePrivateDirectory(backupRoot, {
    create: true,
    label: 'Account erasure backup directory',
  })
  recoverAccountErasureCheckpointGenerations(backupRoot, checkpoint, beforeStorageMutation)
  const checkpointPath = accountErasureCheckpointPath(backupRoot)
  const checkpointName = path.basename(checkpointPath)
  const temporaryName = `.${checkpointName}.${randomUUID()}.tmp`
  const temporaryPath = path.join(backupRoot, temporaryName)
  const pinnedCurrent = accountErasureCheckpointExpectations.get(checkpointPath) ?? null
  const currentExists = pathEntryExistsNoFollow(checkpointPath)
  if (pinnedCurrent && !currentExists) {
    throw new Error('Account erasure checkpoint disappeared after its identity was pinned')
  }
  if (!pinnedCurrent && currentExists) {
    throw new Error('Account erasure checkpoint exists without a validated pinned identity')
  }

  const backupChain = openBoundDirectoryChain(backupRoot, 'Account erasure backup directory')
  let publishedCheckpoint
  let temporaryExpected
  let publicationError = null
  try {
    let liveCurrent = null
    if (pinnedCurrent) {
      liveCurrent = inspectExpensesRegularFileNoFollow(
        checkpointPath,
        'Account erasure checkpoint',
      )
      if (
        liveCurrent.identity.nlink !== 1n ||
        (liveCurrent.identity.mode & 0o077n) !== 0n ||
        !finalEntryExpectationMatchesFile(pinnedCurrent, liveCurrent)
      ) {
        throw new Error('Account erasure checkpoint no longer matches its pinned identity')
      }
    }
    publishedCheckpoint = {
      ...checkpoint,
      ...(Object.hasOwn(checkpoint, 'schemaVersion')
        ? { schemaVersion: ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION }
        : {}),
      displacedGeneration: pinnedCurrent
        ? {
            temporaryName,
            dev: pinnedCurrent.dev,
            ino: pinnedCurrent.ino,
            mode: liveCurrent.identity.mode.toString(),
            nlink: pinnedCurrent.nlink,
            digest: pinnedCurrent.digest,
          }
        : null,
    }
    const contents = Buffer.from(`${JSON.stringify(publishedCheckpoint, null, 2)}\n`)
    temporaryExpected = createPrivateFileAt(backupChain, temporaryName, contents)
    beforeStorageMutation?.({
      checkpointPath,
      phase: pinnedCurrent ? 'before-checkpoint-exchange' : 'before-checkpoint-publish',
      temporaryPath,
    })
    if (!pinnedCurrent) {
      runFinalEntryMutation({
        destinationChain: backupChain,
        destinationName: checkpointName,
        expected: temporaryExpected,
        operation: 'rename-verified',
        sourceChain: backupChain,
        sourceName: temporaryName,
      })
    } else {
      runFinalEntryMutation({
        destinationChain: backupChain,
        destinationName: checkpointName,
        expected: temporaryExpected,
        expectedDestination: pinnedCurrent,
        operation: 'exchange-verified',
        sourceChain: backupChain,
        sourceName: temporaryName,
      })
    }
    accountErasureCheckpointExpectations.set(checkpointPath, temporaryExpected)
  } catch (error) {
    publicationError = error
  } finally {
    closeSync(backupChain.target.fd)
  }
  if (publicationError) {
    if (temporaryExpected && lstatIfExistsNoFollow(temporaryPath)) {
      const failedGeneration = inspectExpensesRegularFileNoFollow(
        temporaryPath,
        'Unpublished account erasure checkpoint generation',
      )
      if (!finalEntryExpectationMatchesFile(temporaryExpected, failedGeneration)) {
        throw new Error(
          'Unpublished account erasure checkpoint generation changed identity; FOREIGN retained',
          { cause: publicationError },
        )
      }
      terminallyEraseVerifiedFile({
        beforeStorageMutation,
        expectedFile: failedGeneration,
        expectedHash: failedGeneration.sha256,
        filePath: temporaryPath,
        label: 'Unpublished account erasure checkpoint generation',
        storageDir: backupRoot,
      })
    }
    throw publicationError
  }

  const published = inspectExpensesRegularFileNoFollow(
    checkpointPath,
    'Published account erasure checkpoint',
  )
  if (
    published.identity.nlink !== 1n ||
    (published.identity.mode & 0o077n) !== 0n ||
    !finalEntryExpectationMatchesFile(temporaryExpected, published)
  ) {
    throw new Error('Published account erasure checkpoint changed identity')
  }

  if (pinnedCurrent) {
    const terminalRoot = ensureGenericTerminalRoot(backupRoot, 'Account erasure checkpoint')
    const sourceChain = openBoundDirectoryChain(backupRoot, 'Account erasure backup directory')
    const terminalChain = openBoundDirectoryChain(
      terminalRoot,
      'Account erasure checkpoint terminal root',
    )
    const terminalName = terminalEntryName()
    const terminalPath = path.join(terminalRoot, terminalName)
    try {
      beforeStorageMutation?.({
        checkpointPath,
        phase: 'before-old-checkpoint-capture',
        temporaryPath,
        terminalPath,
      })
      sanitizeSourceThenCapture({
        beforeStorageMutation,
        destinationChain: terminalChain,
        destinationName: terminalName,
        expected: pinnedCurrent,
        label: 'Account erasure old checkpoint generation',
        sourceChain,
        sourceName: temporaryName,
        sourcePath: temporaryPath,
        terminalPath,
      })
    } finally {
      closeSync(terminalChain.target.fd)
      closeSync(sourceChain.target.fd)
    }
  }
  return publishedCheckpoint
}

function assertAccountErasureCheckpoint(checkpoint, options) {
  if (![
    ACCOUNT_ERASURE_CHECKPOINT_LEGACY_SCHEMA_VERSION,
    ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION,
  ].includes(checkpoint?.schemaVersion)) {
    throw new Error(
      'Account erasure checkpoint schemaVersion must be ' +
      `${ACCOUNT_ERASURE_CHECKPOINT_LEGACY_SCHEMA_VERSION} or ${ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION}`,
    )
  }
  const expectedKeys = [
    'schemaVersion',
    'authUserId',
    'state',
    'stokaEnabled',
    'freeze',
    'backupManifestDigest',
    'artifactKeys',
    'targetFingerprints',
    'stokaTargetSnapshot',
    'initialSummaries',
    'phases',
    'results',
  ]
  if (checkpoint.schemaVersion === ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION) {
    expectedKeys.push('displacedGeneration')
  }
  exactObjectKeys(checkpoint, expectedKeys, 'Account erasure checkpoint')
  if (checkpoint.schemaVersion === ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION) {
    validateCheckpointDisplacedGeneration(
      checkpoint.displacedGeneration,
      ACCOUNT_ERASURE_CHECKPOINT_NAME,
    )
  }
  if ((Array.isArray(checkpoint.artifactKeys) &&
    checkpoint.artifactKeys.some((key) => key === 'fapiaorule' || key === 'fapiaoruleFiles')) ||
    checkpoint.targetFingerprints?.fapiaorule != null) {
    throw new Error('Legacy Fapiao account-erasure checkpoint requires offline reconciliation; no App phase was resumed')
  }
  // Old checkpoints with only a retired no-op slot can resume current Apps.
  // Validate the complete legacy slot before dropping it from the in-memory view.
  if (Object.hasOwn(checkpoint.phases ?? {}, 'fapiaorule')) {
    const summary = checkpoint.initialSummaries?.fapiaorule
    const result = checkpoint.results?.fapiaorule
    const retired = (value) => value && Object.keys(value).length === 2 &&
      value.retired === true && value.skipped === true
    if (checkpoint.targetFingerprints?.fapiaorule !== null || !retired(summary) ||
      typeof checkpoint.phases.fapiaorule !== 'boolean' ||
      (checkpoint.phases.fapiaorule ? !retired(result) : result !== null)) {
      throw new Error('Legacy Fapiao account-erasure checkpoint has ambiguous retirement evidence')
    }
    for (const map of [checkpoint.phases, checkpoint.results, checkpoint.targetFingerprints, checkpoint.initialSummaries]) {
      delete map.fapiaorule
    }
  }
  if (checkpoint.authUserId !== options.authUserId) {
    throw new Error('Account erasure checkpoint belongs to a different auth user')
  }
  if (!['preparing', 'active'].includes(checkpoint.state)) {
    throw new Error('Account erasure checkpoint state is invalid')
  }
  if (checkpoint.stokaEnabled !== (options.stokaMode === 'docker')) {
    throw new Error('Account erasure checkpoint Stoka mode does not match this invocation')
  }
  exactObjectKeys(checkpoint.phases, ACCOUNT_ERASURE_PHASES, 'Account erasure checkpoint phases')
  exactObjectKeys(checkpoint.results, ACCOUNT_ERASURE_PHASES, 'Account erasure checkpoint results')
  for (const phase of ACCOUNT_ERASURE_PHASES) {
    if (typeof checkpoint.phases[phase] !== 'boolean') {
      throw new Error(`Account erasure checkpoint phase ${phase} must be boolean`)
    }
    if (checkpoint.phases[phase] && checkpoint.results[phase] === null) {
      throw new Error(`Account erasure checkpoint phase ${phase} is missing its durable result`)
    }
  }
  if (!checkpoint.stokaEnabled && !checkpoint.phases.stoka) {
    throw new Error('Account erasure checkpoint must mark disabled Stoka as skipped')
  }
  const orderedPhases = ACCOUNT_ERASURE_PHASES.filter((phase) => phase !== 'stoka' || checkpoint.stokaEnabled)
  let foundIncomplete = false
  for (const phase of orderedPhases) {
    if (!checkpoint.phases[phase]) foundIncomplete = true
    else if (foundIncomplete) {
      throw new Error('Account erasure checkpoint phases are out of order')
    }
  }
  if (checkpoint.state === 'active') {
    if (!/^[a-f0-9]{64}$/.test(checkpoint.backupManifestDigest ?? '')) {
      throw new Error('Account erasure checkpoint backup manifest digest is invalid')
    }
    if (!Array.isArray(checkpoint.artifactKeys) || checkpoint.artifactKeys.length < 4) {
      throw new Error('Account erasure checkpoint artifact keys are invalid')
    }
    exactObjectKeys(
      checkpoint.targetFingerprints,
      ['platform', 'formdesk', 'seal', 'expenses', 'label', 'stoka'],
      'Account erasure target fingerprints',
    )
    exactObjectKeys(
      checkpoint.initialSummaries,
      ['platform', 'formdesk', 'seal', 'expenses', 'label', 'stoka'],
      'Account erasure initial summaries',
    )
    for (const key of ['platform', 'formdesk', 'seal', 'expenses', 'label']) {
      if (key === 'label' && checkpoint.targetFingerprints[key] === null) continue
      if (!/^[a-f0-9]{64}$/.test(checkpoint.targetFingerprints[key] ?? '')) {
        throw new Error(`Account erasure checkpoint target fingerprint is invalid for ${key}`)
      }
    }
  }
  if (checkpoint.stokaEnabled && typeof checkpoint.stokaTargetSnapshot !== 'string') {
    throw new Error('Account erasure checkpoint is missing the Stoka target snapshot')
  }
}

function readAccountErasureCheckpoint(options) {
  const checkpointPath = path.resolve(accountErasureCheckpointPath(options.backupDir))
  if (!pathEntryExistsNoFollow(checkpointPath)) {
    accountErasureCheckpointExpectations.delete(checkpointPath)
    return null
  }
  let checkpointContents
  let checkpoint
  try {
    checkpointContents = readPrivateRegularFileStable(
      checkpointPath,
      { label: 'Account erasure checkpoint' },
    )
    checkpoint = JSON.parse(checkpointContents.toString('utf8'))
  } catch (error) {
    throw new Error(
      `Account erasure checkpoint is invalid: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  assertAccountErasureCheckpoint(checkpoint, options)
  const inspected = inspectExpensesRegularFileNoFollow(
    checkpointPath,
    'Account erasure checkpoint',
  )
  if (
    inspected.identity.nlink !== 1n ||
    (inspected.identity.mode & 0o077n) !== 0n ||
    inspected.sha256 !== digestBuffer(checkpointContents)
  ) {
    throw new Error('Account erasure checkpoint changed after its validated read')
  }
  accountErasureCheckpointExpectations.set(
    checkpointPath,
    finalEntryExpectation(inspected),
  )
  return checkpoint
}

function validateAccountErasureBackupSet(options) {
  const manifestPath = path.join(options.backupDir, 'backup-manifest.json')
  const manifestContents = readPrivateRegularFileStable(
    manifestPath,
    { label: 'Account erasure backup manifest' },
  )
  let manifest
  try {
    manifest = JSON.parse(manifestContents.toString('utf8'))
  } catch (error) {
    throw new Error(`Account erasure backup manifest is invalid: ${error.message}`, { cause: error })
  }
  if (manifest?.schemaVersion !== 2 || manifest?.operation !== 'delete-auth-user') {
    throw new Error('Account erasure backup manifest identity is invalid')
  }
  const requiredKeys = ['platform', 'formdesk', 'seal', 'expenses']
  if (
    typeof options.calculatorSqlite === 'string'
    && options.calculatorSqlite.length > 0
    && pathEntryExistsNoFollow(options.calculatorSqlite)
  ) requiredKeys.push('calculator')
  if (options.labelRequired || (typeof options.labelSqlite === 'string' &&
      options.labelSqlite.length > 0 && pathEntryExistsNoFollow(options.labelSqlite))) {
    requiredKeys.push('label')
  }
  if (options.stokaMode === 'docker') requiredKeys.push('stoka')
  for (const key of requiredKeys) {
    if (!manifest.artifacts?.[key]) throw new Error(`Account erasure backup manifest is missing ${key}`)
  }
  const allowedKeys = new Set([...requiredKeys, 'expensesFiles', 'calculator'])
  for (const key of Object.keys(manifest.artifacts ?? {})) {
    if (!allowedKeys.has(key)) throw new Error(`Account erasure backup manifest has an unknown artifact: ${key}`)
  }

  const artifacts = {}
  for (const [key, entry] of Object.entries(manifest.artifacts)) {
    const expectedIdentity = ACCOUNT_ERASURE_ARTIFACT_IDENTITIES[key]
    if (!expectedIdentity) throw new Error(`Account erasure backup artifact identity is unknown: ${key}`)
    const [databaseIdentity, format, schemaIdentity, source] = expectedIdentity
    if (
      entry.databaseIdentity !== databaseIdentity || entry.format !== format ||
      entry.schemaIdentity !== schemaIdentity || entry.source !== source
    ) {
      throw new Error(`Account erasure backup artifact identity mismatch for ${key}`)
    }
    if (typeof entry.filename !== 'string' || path.basename(entry.filename) !== entry.filename) {
      throw new Error(`Account erasure backup artifact filename is unsafe for ${key}`)
    }
    if (key === 'label') {
      const sourceStat = lstatSync(options.labelSqlite, { bigint: true })
      if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.nlink !== 1n ||
          entry.sourcePath !== path.resolve(options.labelSqlite) ||
          entry.sourceDevice !== String(sourceStat.dev) ||
          entry.sourceInode !== String(sourceStat.ino)) {
        throw new Error('Label account erasure backup source identity mismatch')
      }
    }
    const artifactPath = path.join(options.backupDir, entry.filename)
    const contents = readPrivateRegularFileStable(
      artifactPath,
      { label: `${key} account erasure backup` },
    )
    if (contents.length !== entry.sizeBytes || digestBuffer(contents) !== entry.sha256) {
      throw new Error(`Account erasure backup artifact size or SHA-256 mismatch for ${key}`)
    }
    if (key === 'stoka') {
      const verified = verifyStokaPostgresPlainDumpFile(artifactPath)
      if (verified.sha256 !== entry.sha256 || verified.sizeBytes !== entry.sizeBytes) {
        throw new Error('Stoka account erasure backup verification mismatch')
      }
    } else {
      const db = new DatabaseSync(artifactPath, { readOnly: true })
      try {
        const quickCheck = String(Object.values(db.prepare('pragma quick_check').get() ?? {})[0] ?? '')
        if (quickCheck !== 'ok' || !sqliteTableExists(db, schemaIdentity)) {
          throw new Error(`SQLite account erasure backup verification failed for ${key}`)
        }
      } finally {
        db.close()
      }
    }
    artifacts[key] = { ...entry, path: artifactPath }
  }
  for (const optionalKey of ['expensesFiles', 'calculator', 'label', 'stoka']) {
    if (!Object.hasOwn(artifacts, optionalKey)) artifacts[optionalKey] = null
  }
  return {
    artifacts,
    artifactKeys: Object.keys(manifest.artifacts).sort(),
    manifestPath,
    manifestDigest: digestBuffer(manifestContents),
  }
}

function sqliteBackupTargetIdentity(backups, options) {
  const normalized = options.authUserId
  const readers = [
    ['platform', PLATFORM_ERASURE_SCHEMA, platformTargetSnapshot, 'passauth-target-v1', platformSummaryFromSnapshot],
    ['formdesk', FORMDESK_ERASURE_SCHEMA, formdeskTargetSnapshot, 'formdesk-target-v1', formdeskSummaryFromSnapshot],
    ['seal', SEAL_ERASURE_SCHEMA, sealTargetSnapshot, 'seal-target-v1', sealSummaryFromSnapshot],
  ]
  const targetFingerprints = {}
  const initialSummaries = {}
  for (const [key, schema, snapshotReader, namespace, summaryReader] of readers) {
    const db = openSqlite(backups.artifacts[key].path, {
      databaseIdentity: `${key} initial backup`,
      readOnly: true,
      schema,
    })
    try {
      const snapshot = snapshotReader(db, normalized)
      targetFingerprints[key] = targetSnapshotFingerprint(namespace, snapshot)
      initialSummaries[key] = summaryReader(snapshot)
    } finally {
      db.close()
    }
  }
  if (backups.artifacts.label) {
    const label = openLabelErasureSqlite(backups.artifacts.label.path, {
      readOnly: true, databaseIdentity: 'Label initial backup',
    })
    try {
      targetFingerprints.label = labelTargetFingerprint(label, normalized)
      initialSummaries.label = { skipped: false, templates: labelTargetRows(label, normalized).length }
    } finally {
      label.close()
    }
  } else {
    targetFingerprints.label = null
    initialSummaries.label = { skipped: true, templates: 0 }
  }
  const expenses = openExpensesSqlite(backups.artifacts.expenses.path, { readOnly: true })
  try {
    targetFingerprints.expenses = expensesTargetFingerprint(expenses, normalized)
    initialSummaries.expenses = inspectExpensesDeletion(
      expenses,
      options.expensesStorageDir,
      normalized,
    ).summary
  } finally {
    expenses.close()
  }
  return { initialSummaries, targetFingerprints }
}

export function assertAccountErasureIdentityCoverage(options) {
  const directory = path.dirname(path.resolve(options.platformSqlite))
  for (const filename of ['feishu-identity.sqlite', '.feishu-identity-initialized.json']) {
    if (pathEntryExistsNoFollow(path.join(directory, filename))) {
      throw new Error('Account erasure is blocked: the independent Feishu identity store is not covered by this erasure tool. Preserve the account and identity/revocation history until a reviewed erasure procedure covers both.')
    }
  }
}


export { digestBuffer, emptyPhaseMap, emptyResultMap, recoverAccountErasureCheckpointGenerations, readAccountErasureCheckpoint, validateAccountErasureBackupSet, sqliteBackupTargetIdentity }
