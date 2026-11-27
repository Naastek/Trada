#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto'
import {
  constants,
  closeSync,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs'
import * as sqlite from 'node:sqlite'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyFeishuIdentityInitializationMarker } from './feishu-identity-storage.mjs'

import {
  pathEntryExistsNoFollow,
  readPrivateRegularFileStable,
  securePrivateDirectory,
  verifyFolioPostgresPlainDumpFile,
  verifyPactaPostgresPlainDumpFile,
  verifyStokaPostgresPlainDumpFile,
  withStablePrivateRegularFile,
  writeBackupIntegrityManifest,
  writePrivateFileAtomic,
} from './backup-integrity.mjs'

const BUSINESS_APPS = new Set(['formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label', 'pacta'])
const RICHER_MANIFEST_FILENAME = 'richer-backup-manifest.json'

const SQLITE_SPECS = Object.freeze({
  passauth: Object.freeze({ filename: 'passauth.sqlite', requiredTable: 'shared_accounts', source: 'passauth-sqlite' }),
  formdesk: Object.freeze({ filename: 'formdesk.sqlite', requiredTable: 'users', source: 'formdesk-sqlite' }),
  seal: Object.freeze({ filename: 'seal.sqlite', requiredTable: 'seal_cases', source: 'seal-sqlite' }),
  expenses: Object.freeze({ filename: 'expenses.sqlite', requiredTable: 'custom_rule_categories', source: 'expenses-sqlite' }),
  calculator: Object.freeze({ filename: 'calculator.sqlite', requiredTable: 'calculator_saved_calculations', source: 'calculator-sqlite' }),
  folio: Object.freeze({ filename: 'folio.sqlite', requiredTable: 'folio_records', source: 'folio-sqlite' }),
  buttercheck: Object.freeze({ filename: 'buttercheck.sqlite', requiredTable: 'buttercheck_capability_overrides', source: 'buttercheck-sqlite' }),
  label: Object.freeze({ filename: 'label.sqlite', requiredTable: 'label_user_templates', source: 'label-sqlite' }),
})

// PassAuth hosts this independent database, but it is not a runtime App and
// must not enter the App backup capability enumeration.
const FEISHU_IDENTITY_SPEC = Object.freeze({
  filename: 'feishu-identity.sqlite',
  markerFilename: '.feishu-identity-initialized.json',
  requiredTable: 'integration_identity_schema',
  source: 'feishu-identity-sqlite',
})
const FEISHU_IDENTITY_STATES = new Set([
  'disabled-uninitialized',
  'disabled-existing',
  'enabled-existing',
])
const FEISHU_IDENTITY_TABLES = new Set([
  'integration_identity_schema', 'feishu_person_identities', 'feishu_identity_connections',
  'feishu_identity_evidence', 'feishu_identity_audit', 'feishu_identity_conflicts',
  'feishu_identity_binding_intents',
])
const FEISHU_IDENTITY_COLUMNS = Object.freeze({
  integration_identity_schema: [['version', 'INTEGER', 0, 1]],
  feishu_person_identities: [
    ['tenant_key', 'TEXT', 1, 1], ['auth_user_id', 'TEXT', 1, 2], ['user_id', 'TEXT', 1, 0],
    ['display_name', 'TEXT', 1, 0], ['status', 'TEXT', 1, 0], ['version', 'INTEGER', 1, 0],
  ],
  feishu_identity_connections: [
    ['module', 'TEXT', 1, 1], ['connection_id', 'TEXT', 1, 2], ['app_id', 'TEXT', 1, 0],
    ['tenant_key', 'TEXT', 1, 0], ['name', 'TEXT', 1, 0], ['enabled', 'INTEGER', 1, 0],
  ],
  feishu_identity_evidence: [
    ['tenant_key', 'TEXT', 1, 1], ['auth_user_id', 'TEXT', 1, 2], ['source_module', 'TEXT', 1, 3],
    ['connection_id', 'TEXT', 1, 4], ['app_id', 'TEXT', 1, 0], ['id_type', 'TEXT', 1, 0],
    ['verified_at', 'TEXT', 1, 0],
  ],
  feishu_identity_audit: [
    ['id', 'TEXT', 0, 1], ['auth_user_id', 'TEXT', 1, 0], ['tenant_key', 'TEXT', 1, 0],
    ['action', 'TEXT', 1, 0], ['version', 'INTEGER', 1, 0], ['created_at', 'TEXT', 1, 0],
  ],
  feishu_identity_conflicts: [
    ['id', 'TEXT', 0, 1], ['auth_user_id', 'TEXT', 1, 0], ['tenant_key', 'TEXT', 1, 0],
    ['source_module', 'TEXT', 1, 0], ['connection_id', 'TEXT', 1, 0], ['created_at', 'TEXT', 1, 0],
  ],
  feishu_identity_binding_intents: [
    ['tenant_key', 'TEXT', 1, 1], ['auth_user_id', 'TEXT', 1, 2],
    ['version', 'INTEGER', 1, 0], ['expires_at', 'INTEGER', 1, 0],
  ],
})

// Describe the actual backup implementations; activating an App alone does not
// create a backup adapter. The release coverage gate rejects missing adapters.
export const deploymentBackupCapabilities = Object.freeze({
  ...Object.fromEntries(Object.entries(SQLITE_SPECS).map(([app, spec]) => [app, Object.freeze({ kind: 'sqlite', requiredTable: spec.requiredTable })])),
  folio: Object.freeze({ kind: 'postgresql' }),
  stoka: Object.freeze({ kind: 'postgresql' }),
  richer: Object.freeze({ kind: 'postgresql' }),
  pacta: Object.freeze({ kind: 'postgresql' }),
})

function secureDirectory(directory) {
  return securePrivateDirectory(directory, {
    create: true,
    label: 'Deployment backup directory',
  })
}

function assertSingleLinkRegularFile(identity, label) {
  if (!identity.isFile() || identity.isSymbolicLink()) {
    throw new Error(`${label} must be a regular file and not a symbolic link`)
  }
  if (identity.nlink !== 1n) {
    throw new Error(`${label} must have exactly one hard link; found ${identity.nlink}`)
  }
}

function assertSameFileIdentity(expected, actual, label, { contents = false } = {}) {
  assertSingleLinkRegularFile(actual, label)
  if (expected.dev !== actual.dev || expected.ino !== actual.ino) {
    throw new Error(`${label} changed inode during deployment backup validation`)
  }
  if (contents && (expected.size !== actual.size || expected.mtimeNs !== actual.mtimeNs)) {
    throw new Error(`${label} changed contents during deployment backup validation`)
  }
}

function openRegularFileNoFollow(filePath, label) {
  let before
  try {
    before = lstatSync(filePath, { bigint: true })
  } catch (error) {
    throw new Error(`${label} is not accessible: ${filePath}`, { cause: error })
  }
  assertSingleLinkRegularFile(before, label)
  const descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(descriptor, { bigint: true })
    assertSameFileIdentity(before, opened, label)
    assertSameFileIdentity(opened, lstatSync(filePath, { bigint: true }), label)
    return { descriptor, identity: opened, label, path: filePath }
  } catch (error) {
    closeSync(descriptor)
    throw error
  }
}

function assertOpenFileStillStable(guard, { contents = false } = {}) {
  assertSameFileIdentity(
    guard.identity,
    fstatSync(guard.descriptor, { bigint: true }),
    guard.label,
    { contents },
  )
  assertSameFileIdentity(
    guard.identity,
    lstatSync(guard.path, { bigint: true }),
    guard.label,
    { contents },
  )
}

function fsyncPath(directory) {
  const before = lstatSync(directory, { bigint: true })
  if (!before.isDirectory() || before.isSymbolicLink()) {
    throw new Error(`Deployment fsync target must be a real directory, not a symbolic link: ${directory}`)
  }
  const descriptor = openSync(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  )
  try {
    const opened = fstatSync(descriptor, { bigint: true })
    if (!opened.isDirectory() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error(`Deployment fsync directory changed identity before sync: ${directory}`)
    }
    fsyncSync(descriptor)
    const afterDescriptor = fstatSync(descriptor, { bigint: true })
    const afterPath = lstatSync(directory, { bigint: true })
    if (
      afterDescriptor.dev !== opened.dev || afterDescriptor.ino !== opened.ino ||
      !afterPath.isDirectory() || afterPath.isSymbolicLink() ||
      afterPath.dev !== opened.dev || afterPath.ino !== opened.ino
    ) {
      throw new Error(`Deployment fsync directory changed identity during sync: ${directory}`)
    }
  } finally {
    closeSync(descriptor)
  }
}

function verifySqliteBackupFile(filePath, databaseIdentity, requiredTable) {
  const guard = openRegularFileNoFollow(filePath, `${databaseIdentity} SQLite backup`)
  let database
  try {
    if (guard.identity.size <= 0n) {
      throw new Error(`${databaseIdentity} SQLite backup is empty`)
    }
    assertOpenFileStillStable(guard, { contents: true })
    const immutableUrl = pathToFileURL(filePath)
    immutableUrl.searchParams.set('immutable', '1')
    immutableUrl.searchParams.set('mode', 'ro')
    database = new sqlite.DatabaseSync(immutableUrl, { readOnly: true })
    assertOpenFileStillStable(guard, { contents: true })
    const result = database.prepare('pragma quick_check').get()
    const quickCheck = String(Object.values(result ?? {})[0] ?? '')
    const identity = database
      .prepare("select name from sqlite_master where type = 'table' and name = ?")
      .get(requiredTable)
    if (identity?.name !== requiredTable) {
      throw new Error(
        `${databaseIdentity} SQLite backup schema identity failed: expected ${requiredTable}`,
      )
    }
    if (databaseIdentity === 'feishu-identity') {
      const schema = database.prepare("select type, name, tbl_name, sql from sqlite_schema where name not like 'sqlite_autoindex_%'").all()
      const tables = new Set(schema.filter((row) => row.type === 'table').map((row) => row.name))
      if (schema.some((row) => row.type === 'view' || row.type === 'trigger' ||
          (row.type === 'index' && !FEISHU_IDENTITY_TABLES.has(row.tbl_name))) ||
          tables.size !== FEISHU_IDENTITY_TABLES.size ||
          [...tables].some((name) => !FEISHU_IDENTITY_TABLES.has(name))) {
        throw new Error('feishu-identity SQLite backup has foreign or missing module-owned schema')
      }
      for (const [name, columns] of Object.entries(FEISHU_IDENTITY_COLUMNS)) {
        const actual = database.prepare(`pragma table_info(${name})`).all()
          .map((column) => [column.name, column.type.toUpperCase(), column.notnull, column.pk])
        if (JSON.stringify(actual) !== JSON.stringify(columns)) {
          throw new Error(`feishu-identity SQLite backup columns differ: ${name}`)
        }
      }
      const tableSql = Object.fromEntries(schema.filter((row) => row.type === 'table')
        .map((row) => [row.name, row.sql.toLowerCase().replace(/\s+/g, '').replace(/["`\[\]]/g, '')]))
      if (!tableSql.integration_identity_schema.includes('check(version=1)') ||
          !tableSql.feishu_person_identities.includes("check(statusin('active','revoked'))") ||
          !tableSql.feishu_identity_evidence.includes("check(id_type='user_id')")) {
        throw new Error('feishu-identity SQLite backup constraints differ')
      }
      const hasIdentityUnique = database.prepare('pragma index_list(feishu_person_identities)').all().some((index) => {
        const quotedName = `"${index.name.replaceAll('"', '""')}"`
        return index.unique === 1 && JSON.stringify(database.prepare(`pragma index_info(${quotedName})`).all().map((part) => part.name)) ===
          JSON.stringify(['tenant_key', 'user_id'])
      })
      if (!hasIdentityUnique) throw new Error('feishu-identity SQLite backup identity uniqueness constraint is missing')
      const versions = database.prepare('select version from integration_identity_schema').all()
      if (versions.length !== 1 || versions[0].version !== 1) {
        throw new Error('feishu-identity SQLite backup schema version must be 1')
      }
    }
    assertOpenFileStillStable(guard, { contents: true })
    fchmodSync(guard.descriptor, 0o600)
    fsyncSync(guard.descriptor)
    assertOpenFileStillStable(guard, { contents: true })
    if (quickCheck !== 'ok') {
      throw new Error(`${databaseIdentity} SQLite backup quick_check failed: ${quickCheck || 'unknown'}`)
    }
    database.close()
    database = undefined
    const contents = readFileSync(guard.descriptor)
    assertOpenFileStillStable(guard, { contents: true })
    return {
      databaseIdentity,
      format: 'sqlite3',
      path: filePath,
      quickCheck,
      schemaIdentity: requiredTable,
      sha256: createHash('sha256').update(contents).digest('hex'),
      sizeBytes: Number(guard.identity.size),
    }
  } finally {
    database?.close()
    closeSync(guard.descriptor)
  }
}

export async function backupSqliteDatabaseOnline({
  source,
  destination,
  databaseIdentity,
  requiredTable,
}) {
  if (typeof sqlite.backup !== 'function') {
    throw new Error('The Node.js SQLite online backup API is unavailable; Node 22.16+ is required')
  }
  if (!source || !destination || !databaseIdentity || !requiredTable) {
    throw new Error('SQLite online backup requires source, destination, database identity and required table')
  }
  const sourceGuard = openRegularFileNoFollow(source, `${databaseIdentity} SQLite source`)
  const directory = path.dirname(destination)
  let temporaryPath = ''
  let previousUmask
  let sourceDatabase

  try {
    assertOpenFileStillStable(sourceGuard)
    sourceDatabase = new sqlite.DatabaseSync(source, { readOnly: true })
    assertOpenFileStillStable(sourceGuard)
    try {
      lstatSync(destination)
      throw new Error(`Refusing to overwrite an existing deployment backup: ${destination}`)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }

    previousUmask = process.umask(0o077)
    secureDirectory(directory)
    temporaryPath = path.join(directory, `.${path.basename(destination)}.${process.pid}.${randomUUID()}.tmp`)
    await sqlite.backup(sourceDatabase, temporaryPath)
    assertOpenFileStillStable(sourceGuard)
    verifySqliteBackupFile(temporaryPath, databaseIdentity, requiredTable)
    renameSync(temporaryPath, destination)
    temporaryPath = ''
    const verification = verifySqliteBackupFile(destination, databaseIdentity, requiredTable)
    fsyncPath(directory)
    assertOpenFileStillStable(sourceGuard)
    return verification
  } finally {
    try {
      sourceDatabase?.close()
    } finally {
      if (previousUmask !== undefined) process.umask(previousUmask)
      if (temporaryPath) rmSync(temporaryPath, { force: true })
      closeSync(sourceGuard.descriptor)
    }
  }
}

function verifyFeishuIdentityMarkerFile(filePath, expectedUid) {
  const marker = verifyFeishuIdentityInitializationMarker({ path: filePath, expectedUid })
  const contents = readPrivateRegularFileStable(filePath, { label: 'Feishu identity initialization marker' })
  return {
    filename: FEISHU_IDENTITY_SPEC.markerFilename,
    format: 'json',
    schemaVersion: marker.schemaVersion,
    operation: marker.operation,
    createdAt: marker.createdAt,
    sha256: createHash('sha256').update(contents).digest('hex'),
    sizeBytes: contents.length,
  }
}

export async function backupFeishuIdentityDatabaseOnline({ source, destination }) {
  if (path.basename(destination ?? '') !== FEISHU_IDENTITY_SPEC.filename) {
    throw new Error(`Feishu identity backup destination must be named ${FEISHU_IDENTITY_SPEC.filename}`)
  }
  const sourceMarker = path.join(path.dirname(source), FEISHU_IDENTITY_SPEC.markerFilename)
  const destinationMarker = path.join(path.dirname(destination), FEISHU_IDENTITY_SPEC.markerFilename)
  const sourceUid = lstatSync(source).uid
  const sourceMarkerBefore = verifyFeishuIdentityMarkerFile(sourceMarker, sourceUid)
  if (pathEntryExistsNoFollow(destinationMarker)) {
    throw new Error('Refusing to overwrite an existing Feishu identity initialization marker backup')
  }
  const snapshot = await backupSqliteDatabaseOnline({
    source,
    destination,
    databaseIdentity: 'feishu-identity',
    requiredTable: FEISHU_IDENTITY_SPEC.requiredTable,
  })
  const markerContents = readPrivateRegularFileStable(sourceMarker, { label: 'Feishu identity source marker' })
  const sourceMarkerAfter = verifyFeishuIdentityMarkerFile(sourceMarker, sourceUid)
  const copiedMarkerSha = createHash('sha256').update(markerContents).digest('hex')
  if (sourceMarkerBefore.sha256 !== copiedMarkerSha || sourceMarkerAfter.sha256 !== copiedMarkerSha) {
    throw new Error('Feishu identity initialization marker changed during the online snapshot')
  }
  writePrivateFileAtomic(destinationMarker, markerContents)
  const marker = verifyFeishuIdentityMarkerFile(destinationMarker, lstatSync(destination).uid)
  return { ...snapshot, initializationMarker: marker }
}

function addFeishuIdentityArtifact(artifacts, directory, feishuIdentityState) {
  if (!FEISHU_IDENTITY_STATES.has(feishuIdentityState)) {
    throw new Error(`Feishu identity state is invalid: ${String(feishuIdentityState)}`)
  }
  const filePath = path.join(directory, FEISHU_IDENTITY_SPEC.filename)
  const markerPath = path.join(directory, FEISHU_IDENTITY_SPEC.markerFilename)
  const present = pathEntryExistsNoFollow(filePath)
  const markerPresent = pathEntryExistsNoFollow(markerPath)
  if (feishuIdentityState === 'disabled-uninitialized') {
    if (present || markerPresent) {
      throw new Error('Feishu identity backup or initialization marker is unexpected for disabled-uninitialized state')
    }
    return
  }
  if (!present || !markerPresent) {
    throw new Error(`Feishu identity backup or initialization marker is missing for ${feishuIdentityState} state`)
  }
  const marker = verifyFeishuIdentityMarkerFile(markerPath, lstatSync(filePath).uid)
  artifacts['feishu-identity'] = {
    ...verifySqliteBackupFile(filePath, 'feishu-identity', FEISHU_IDENTITY_SPEC.requiredTable),
    source: FEISHU_IDENTITY_SPEC.source,
    initializationMarker: marker,
  }
}

export function createDeploymentBackupManifest(directory, operation, {
  optionalDatabaseIdentities = [],
  feishuIdentityState,
  richerBackup,
} = {}) {
  if (!operation?.trim()) {
    throw new Error('Deployment backup manifest requires an operation identity')
  }
  if (!FEISHU_IDENTITY_STATES.has(feishuIdentityState)) {
    throw new Error('Full deployment backup manifest requires an explicit Feishu identity state')
  }
  secureDirectory(directory)
  const optionalIdentities = new Set(optionalDatabaseIdentities)
  if (optionalIdentities.has('feishu-identity')) {
    throw new Error('Feishu identity backup state must be declared separately from optional App databases')
  }
  if (optionalIdentities.has('passauth')) {
    throw new Error('Full deployment backup requires PassAuth and its identity state')
  }

  const artifacts = {}
  for (const [databaseIdentity, spec] of Object.entries(SQLITE_SPECS)) {
    if (databaseIdentity === 'folio') {
      const folioSqlPath = path.join(directory, 'folio.sql')
      if (existsSync(folioSqlPath)) {
        withStablePrivateRegularFile(
          folioSqlPath,
          ({ descriptor }) => fsyncSync(descriptor),
          { label: 'folio.sql deployment backup' },
        )
        artifacts.folio = verifyFolioPostgresPlainDumpFile(folioSqlPath)
        continue
      }
    }
    const filePath = path.join(directory, spec.filename)
    if (optionalIdentities.has(databaseIdentity) && !existsSync(filePath)) {
      continue
    }
    const artifact = verifySqliteBackupFile(
      filePath,
      databaseIdentity,
      spec.requiredTable,
    )
    artifacts[databaseIdentity] = {
      ...artifact,
      source: spec.source,
    }
    if (databaseIdentity === 'passauth') {
      artifacts.passauth.feishuIdentityState = feishuIdentityState
    }
  }
  addFeishuIdentityArtifact(artifacts, directory, feishuIdentityState)

  const stokaPath = path.join(directory, 'stoka.sql')
  withStablePrivateRegularFile(
    stokaPath,
    ({ descriptor }) => fsyncSync(descriptor),
    { label: 'stoka.sql deployment backup' },
  )
  const stoka = verifyStokaPostgresPlainDumpFile(stokaPath)
  artifacts.stoka = stoka
  if (richerBackup !== undefined) addRicherBackupManifestArtifact(artifacts, directory, richerBackup)

  return writeBackupIntegrityManifest({ artifacts, directory, operation })
}

function validateBusinessApps(apps) {
  if (!Array.isArray(apps) || apps.length === 0) {
    throw new Error('App deployment backup manifest requires a non-empty app collection')
  }
  const selected = new Set()
  for (const app of apps) {
    if (typeof app !== 'string' || !BUSINESS_APPS.has(app)) {
      throw new Error(`App deployment backup manifest has an unsupported app: ${String(app)}`)
    }
    if (selected.has(app)) {
      throw new Error(`App deployment backup manifest has a duplicate app: ${app}`)
    }
    selected.add(app)
  }
  return selected
}

function verifyRicherBackupManifest(richerBackup) {
  if (typeof richerBackup !== 'string' || !richerBackup.trim()) {
    throw new Error('Richer app deployment backup requires the verified Richer backup directory')
  }
  const directory = path.resolve(richerBackup)
  const identity = lstatSync(directory, { bigint: true })
  if (!identity.isDirectory() || identity.isSymbolicLink()) {
    throw new Error('Richer app deployment backup directory must be a real directory')
  }
  const manifestPath = path.join(directory, 'backup-manifest.json')
  const contents = readPrivateRegularFileStable(manifestPath, {
    label: 'Richer verified backup manifest',
  })
  let manifest
  try {
    manifest = JSON.parse(contents.toString('utf8'))
  } catch (error) {
    throw new Error(`Richer verified backup manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (
    manifest?.schemaVersion !== 1 || manifest?.application !== 'richer' ||
    manifest?.databaseIdentity !== 'richer' || manifest?.databaseFormat !== 'postgresql-custom' ||
    manifest?.databaseSnapshot !== 'pg-dump-consistent-snapshot' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(manifest?.backupId ?? '')
  ) {
    throw new Error('Richer verified backup manifest identity is invalid')
  }
  return {
    manifestPath,
    contents,
    sha256: createHash('sha256').update(contents).digest('hex'),
    sizeBytes: contents.length,
  }
}

function addRicherBackupManifestArtifact(artifacts, directory, richerBackup) {
  const richer = verifyRicherBackupManifest(richerBackup)
  const copiedManifest = path.join(directory, RICHER_MANIFEST_FILENAME)
  if (existsSync(copiedManifest)) {
    throw new Error(`Refusing to overwrite Richer backup manifest evidence: ${copiedManifest}`)
  }
  writePrivateFileAtomic(copiedManifest, richer.contents)
  artifacts.richer = {
    databaseIdentity: 'richer',
    format: 'richer-backup-manifest',
    path: copiedManifest,
    schemaIdentity: 'richer-backup-manifest-v1',
    source: 'richer-backup-production',
    sha256: richer.sha256,
    sizeBytes: richer.sizeBytes,
    verifiedBackupManifestPath: richer.manifestPath,
    verifiedBackupManifestSha256: richer.sha256,
  }
}

/**
 * Create the integrity manifest for a release that only restarts selected
 * business Apps. It verifies only those Apps, plus the independent Feishu
 * identity sidecar when its state is explicitly declared.
 */
export function createAppDeploymentBackupManifest(directory, operation, apps, {
  richerBackup,
  feishuIdentityState = 'disabled-uninitialized',
} = {}) {
  if (!operation?.trim()) {
    throw new Error('App deployment backup manifest requires an operation identity')
  }
  const selected = validateBusinessApps(apps)
  if (!selected.has('richer') && richerBackup !== undefined) {
    throw new Error('Richer backup input is only valid when Richer is selected')
  }
  secureDirectory(directory)
  if (existsSync(path.join(directory, 'backup-manifest.json'))) {
    throw new Error('Refusing to overwrite an existing app deployment backup manifest')
  }

  const artifacts = {}
  for (const [databaseIdentity, spec] of Object.entries(SQLITE_SPECS)) {
    if (!selected.has(databaseIdentity)) continue
    if (databaseIdentity === 'folio') {
      const folioSqlPath = path.join(directory, 'folio.sql')
      if (existsSync(folioSqlPath)) {
        withStablePrivateRegularFile(
          folioSqlPath,
          ({ descriptor }) => fsyncSync(descriptor),
          { label: 'folio.sql app deployment backup' },
        )
        artifacts.folio = verifyFolioPostgresPlainDumpFile(folioSqlPath)
        continue
      }
    }
    const filePath = path.join(directory, spec.filename)
    artifacts[databaseIdentity] = {
      ...verifySqliteBackupFile(filePath, databaseIdentity, spec.requiredTable),
      source: spec.source,
    }
  }
  addFeishuIdentityArtifact(artifacts, directory, feishuIdentityState)

  if (selected.has('stoka')) {
    const stokaPath = path.join(directory, 'stoka.sql')
    withStablePrivateRegularFile(
      stokaPath,
      ({ descriptor }) => fsyncSync(descriptor),
      { label: 'stoka.sql app deployment backup' },
    )
    artifacts.stoka = verifyStokaPostgresPlainDumpFile(stokaPath)
  }

  if (selected.has('pacta')) {
    const pactaPath = path.join(directory, 'pacta.sql')
    withStablePrivateRegularFile(
      pactaPath,
      ({ descriptor }) => fsyncSync(descriptor),
      { label: 'pacta.sql app deployment backup' },
    )
    artifacts.pacta = verifyPactaPostgresPlainDumpFile(pactaPath)
  }

  // Richer owns its PostgreSQL/custom-dump and attachment backup lifecycle.
  // The deploy controller has already stopped Richer and run its own verifier;
  // this manifest only preserves that verifier's signed-by-hash evidence.
  if (selected.has('richer')) {
    addRicherBackupManifestArtifact(artifacts, directory, richerBackup)
  }

  return writeBackupIntegrityManifest({ artifacts, directory, operation })
}

function parseOptions(values) {
  const options = {}
  for (let index = 0; index < values.length; index += 2) {
    const key = values[index]
    const value = values[index + 1]
    if (!key?.startsWith('--') || value == null) {
      throw new Error('Deployment backup options must be --key value pairs')
    }
    options[key.slice(2)] = value
  }
  return options
}

async function main() {
  const [mode, ...values] = process.argv.slice(2)
  const options = parseOptions(values)

  if (mode === 'sqlite') {
    const result = await backupSqliteDatabaseOnline({
      source: options.source,
      destination: options.destination,
      databaseIdentity: options['database-identity'],
      requiredTable: options['required-table'],
    })
    console.log(JSON.stringify(result))
    return
  }

  if (mode === 'feishu-identity-sqlite') {
    const result = await backupFeishuIdentityDatabaseOnline({
      source: options.source,
      destination: options.destination,
    })
    console.log(JSON.stringify(result))
    return
  }

  if (mode === 'app-manifest') {
    const apps = (options.apps ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
    const result = createAppDeploymentBackupManifest(options.directory, options.operation, apps, {
      richerBackup: options['richer-backup'],
      feishuIdentityState: options['feishu-identity-state'],
    })
    console.log(JSON.stringify(result.manifest))
    return
  }

  if (mode === 'manifest') {
    const optionalDatabaseIdentities = (options['optional-database-identities'] ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
    const result = createDeploymentBackupManifest(options.directory, options.operation, {
      optionalDatabaseIdentities,
      feishuIdentityState: options['feishu-identity-state'],
      richerBackup: options['richer-backup'],
    })
    console.log(JSON.stringify(result.manifest))
    return
  }

  if (mode === 'fsync-directory') {
    if (!options.directory || !existsSync(options.directory)) {
      throw new Error('fsync-directory requires an existing --directory')
    }
    fsyncPath(options.directory)
    console.log(JSON.stringify({ directorySynced: true }))
    return
  }

  throw new Error('Usage: create-deploy-backups.mjs <sqlite|feishu-identity-sqlite|manifest|app-manifest|fsync-directory> [--key value ...]')
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
