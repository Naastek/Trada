import { createHash, randomUUID } from 'node:crypto'
import {
  constants,
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

function fsyncDirectory(directory) {
  const descriptor = openSync(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  )
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

function lstatIfExists(filePath) {
  try {
    return lstatSync(filePath, { bigint: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

function assertSameObject(expected, actual, label) {
  if (!actual || expected.dev !== actual.dev || expected.ino !== actual.ino) {
    throw new Error(`${label} changed identity during validation`)
  }
}

function assertStableFile(expected, actual, label) {
  assertSameObject(expected, actual, label)
  if (expected.size !== actual.size || expected.mtimeNs !== actual.mtimeNs) {
    throw new Error(`${label} changed contents during validation`)
  }
}

function assertSingleLink(identity, label) {
  if (identity.nlink !== 1n) {
    throw new Error(`${label} must have exactly one hard link; found link count ${identity.nlink}`)
  }
}

function withStableRegularFileIdentityNoFollow(filePath, operation, label) {
  const before = lstatIfExists(filePath)
  if (!before) throw new Error(`${label} does not exist: ${filePath}`)
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error(`${label} must be a regular file, not a symbolic link or non-regular file: ${filePath}`)
  }

  const descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(descriptor, { bigint: true })
    if (!opened.isFile()) throw new Error(`${label} is not a regular file: ${filePath}`)
    assertSameObject(before, opened, label)
    const result = operation(opened)
    assertStableFile(opened, fstatSync(descriptor, { bigint: true }), label)
    const finalPathIdentity = lstatIfExists(filePath)
    if (!finalPathIdentity?.isFile() || finalPathIdentity.isSymbolicLink()) {
      throw new Error(`${label} was replaced during validation`)
    }
    assertStableFile(opened, finalPathIdentity, label)
    return result
  } finally {
    closeSync(descriptor)
  }
}

export function assertDistinctStableRegularFiles(
  firstPath,
  secondPath,
  { firstLabel = path.basename(firstPath), secondLabel = path.basename(secondPath) } = {},
) {
  return withStableRegularFileIdentityNoFollow(firstPath, (firstIdentity) => (
    withStableRegularFileIdentityNoFollow(secondPath, (secondIdentity) => {
      if (firstIdentity.dev === secondIdentity.dev && firstIdentity.ino === secondIdentity.ino) {
        throw new Error(`${firstLabel} and ${secondLabel} must be distinct files, not the same inode or hard link`)
      }
    }, secondLabel)
  ), firstLabel)
}

export function pathEntryExistsNoFollow(filePath) {
  return lstatIfExists(filePath) !== null
}

export function securePrivateDirectory(
  directory,
  { create = false, label = 'Private directory' } = {},
) {
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 })
  const before = lstatIfExists(directory)
  if (!before) throw new Error(`${label} does not exist: ${directory}`)
  if (!before.isDirectory() || before.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory, not a symbolic link or non-directory: ${directory}`)
  }

  const descriptor = openSync(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  )
  try {
    const opened = fstatSync(descriptor, { bigint: true })
    if (!opened.isDirectory()) throw new Error(`${label} is not a directory: ${directory}`)
    assertSameObject(before, opened, label)
    fchmodSync(descriptor, 0o700)
    const after = lstatIfExists(directory)
    assertSameObject(opened, after, label)
  } finally {
    closeSync(descriptor)
  }
  return directory
}

export function withStablePrivateRegularFile(
  filePath,
  operation,
  { label = path.basename(filePath) } = {},
) {
  if (typeof operation !== 'function') throw new TypeError('Stable file operation must be a function')
  const before = lstatIfExists(filePath)
  if (!before) throw new Error(`${label} does not exist: ${filePath}`)
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error(`${label} must be a regular file, not a symbolic link or non-regular file: ${filePath}`)
  }
  assertSingleLink(before, label)

  const descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(descriptor, { bigint: true })
    if (!opened.isFile()) throw new Error(`${label} is not a regular file: ${filePath}`)
    assertSameObject(before, opened, label)
    assertSingleLink(opened, label)
    fchmodSync(descriptor, 0o600)
    const stableIdentity = fstatSync(descriptor, { bigint: true })
    assertSingleLink(stableIdentity, label)
    const result = operation({ descriptor, identity: stableIdentity })
    assertStableFile(stableIdentity, fstatSync(descriptor, { bigint: true }), label)
    const finalPathIdentity = lstatIfExists(filePath)
    if (!finalPathIdentity?.isFile() || finalPathIdentity.isSymbolicLink()) {
      throw new Error(`${label} was replaced during validation`)
    }
    assertStableFile(stableIdentity, finalPathIdentity, label)
    assertSingleLink(finalPathIdentity, label)
    return result
  } finally {
    closeSync(descriptor)
  }
}

export function securePrivateRegularFile(filePath, options) {
  return withStablePrivateRegularFile(filePath, () => undefined, options)
}

export function readPrivateRegularFileStable(filePath, options) {
  return withStablePrivateRegularFile(
    filePath,
    ({ descriptor }) => readFileSync(descriptor),
    options,
  )
}

export function writePrivateFileAtomic(
  filePath,
  contents,
  {
    overwrite = false,
    renameSyncFn = renameSync,
    linkSyncFn = linkSync,
    fsyncDirectoryFn = fsyncDirectory,
  } = {},
) {
  const directory = path.dirname(filePath)
  securePrivateDirectory(directory, { create: true })
  const existing = lstatIfExists(filePath)
  if (existing && !overwrite) {
    throw new Error(`Refusing to overwrite an existing private file: ${filePath}`)
  }
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
    throw new Error(`Private file target must be a regular file, not a symbolic link: ${filePath}`)
  }
  if (existing) assertSingleLink(existing, `Private file target ${filePath}`)

  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  )
  let descriptor
  try {
    descriptor = openSync(temporaryPath, 'wx', 0o600)
    fchmodSync(descriptor, 0o600)
    writeFileSync(descriptor, contents)
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    if (overwrite) {
      renameSyncFn(temporaryPath, filePath)
    } else {
      try {
        linkSyncFn(temporaryPath, filePath)
      } catch (error) {
        if (error?.code === 'EEXIST') {
          throw new Error(`Refusing to overwrite an existing private file: ${filePath}`, { cause: error })
        }
        throw error
      }
      rmSync(temporaryPath, { force: true })
    }
    fsyncDirectoryFn(directory)
    const published = lstatIfExists(filePath)
    if (!published?.isFile() || published.isSymbolicLink()) {
      throw new Error(`Published private file must be a regular file: ${filePath}`)
    }
    assertSingleLink(published, `Published private file ${filePath}`)
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
    rmSync(temporaryPath, { force: true })
  }

  return filePath
}

export const STOKA_POSTGRES_BACKUP_IDENTITY = Object.freeze({
  databaseIdentity: 'stoka',
  format: 'postgresql-plain',
  schemaIdentity: 'stoka-critical-v1',
  source: 'stoka-postgres',
})

export const FOLIO_POSTGRES_BACKUP_IDENTITY = Object.freeze({
  databaseIdentity: 'folio',
  format: 'postgresql-plain',
  schemaIdentity: 'folio-core-pg-v1',
  source: 'folio-postgres',
})

export const PACTA_POSTGRES_BACKUP_IDENTITY = Object.freeze({
  databaseIdentity: 'pacta',
  format: 'postgresql-plain',
  schemaIdentity: 'pacta-core-pg-v1',
  source: 'pacta-postgres',
})

export const STOKA_CRITICAL_TABLES = Object.freeze([
  'users',
  'customers',
  'products',
  'warehouses',
  'inventories',
  'shipments',
  'actual_pickups',
])

const MINIMUM_STOKA_DUMP_BYTES = 1024

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function inspectCopyBlocks(sql) {
  const lines = sql.replaceAll('\r\n', '\n').split('\n')
  const copyBlocks = new Map()
  let current = null

  for (const line of lines) {
    const copyMatch = /^COPY (?:public|stoka)\.([a-z_][a-z0-9_]*)\s+\([^)]*\)\s+FROM stdin;$/.exec(line)
    if (copyMatch) {
      if (current) throw new Error(`PostgreSQL dump COPY block for ${current.table} is not closed`)
      current = { dataRows: 0, table: copyMatch[1] }
      continue
    }
    if (line === '\\.') {
      if (!current) throw new Error('PostgreSQL dump contains an orphan COPY terminator')
      copyBlocks.set(current.table, current.dataRows)
      current = null
      continue
    }
    if (current && line.length > 0) current.dataRows += 1
  }

  if (current) throw new Error(`PostgreSQL dump COPY block for ${current.table} is not closed`)
  return copyBlocks
}

export function verifyStokaPostgresPlainDump(contentsInput) {
  const contents = Buffer.isBuffer(contentsInput) ? contentsInput : Buffer.from(String(contentsInput))
  const sql = contents.toString('utf8')

  if (!/^-- PostgreSQL database dump\s*$/m.test(sql)) {
    throw new Error('stoka.sql backup is missing the PostgreSQL dump header')
  }
  const dumpedFromVersion = /^-- Dumped from database version\s+([^\n]+)$/m.exec(sql)?.[1]?.trim()
  if (!dumpedFromVersion) {
    throw new Error('stoka.sql backup is missing the source database version identity')
  }
  const pgDumpVersion = /^-- Dumped by pg_dump version\s+([^\n]+)$/m.exec(sql)?.[1]?.trim()
  if (!pgDumpVersion) {
    throw new Error('stoka.sql backup is missing the pg_dump version identity')
  }
  if (!/^CREATE TABLE (?:public|stoka)\.users\s*\(/m.test(sql)) {
    throw new Error('stoka.sql backup is missing the Stoka users schema marker')
  }
  if (!/^-- PostgreSQL database dump complete\s*$/m.test(sql)) {
    throw new Error('stoka.sql backup is truncated or missing the completion footer')
  }

  const copyBlocks = inspectCopyBlocks(sql)
  for (const table of STOKA_CRITICAL_TABLES) {
    const escapedTable = table.replaceAll('_', '\\_')
    if (!new RegExp(`^CREATE TABLE (?:public|stoka)\\.${escapedTable}\\s*\\(`, 'm').test(sql)) {
      throw new Error(`stoka.sql backup is missing critical Stoka table schema: ${table}`)
    }
    if (!copyBlocks.has(table)) {
      throw new Error(`stoka.sql backup is missing the required ${table} COPY block`)
    }
  }
  if ((copyBlocks.get('users') ?? 0) < 1) {
    throw new Error('stoka.sql backup does not contain substantive users data')
  }
  if (contents.length < MINIMUM_STOKA_DUMP_BYTES) {
    throw new Error(`stoka.sql backup lacks substantive content (${contents.length} bytes)`)
  }

  return {
    ...STOKA_POSTGRES_BACKUP_IDENTITY,
    copyBlockCount: copyBlocks.size,
    criticalTables: [...STOKA_CRITICAL_TABLES],
    dumpedFromVersion,
    pgDumpVersion,
    sha256: sha256Buffer(contents),
    sizeBytes: contents.length,
  }
}

export function verifyStokaPostgresPlainDumpFile(filePath) {
  return {
    ...verifyStokaPostgresPlainDump(
      readPrivateRegularFileStable(filePath, { label: 'stoka.sql backup' }),
    ),
    path: filePath,
  }
}

export function verifyFolioPostgresPlainDump(contentsInput) {
  const contents = Buffer.isBuffer(contentsInput) ? contentsInput : Buffer.from(String(contentsInput))
  const sql = contents.toString('utf8')

  if (!/^-- PostgreSQL database dump\s*$/m.test(sql)) {
    throw new Error('folio.sql backup is missing the PostgreSQL dump header')
  }
  const dumpedFromVersion = /^-- Dumped from database version\s+([^\n]+)$/m.exec(sql)?.[1]?.trim()
  if (!dumpedFromVersion) {
    throw new Error('folio.sql backup is missing the source database version identity')
  }
  const pgDumpVersion = /^-- Dumped by pg_dump version\s+([^\n]+)$/m.exec(sql)?.[1]?.trim()
  if (!pgDumpVersion) {
    throw new Error('folio.sql backup is missing the pg_dump version identity')
  }
  if (!/^CREATE TABLE folio\.records\s*\(/m.test(sql)) {
    throw new Error('folio.sql backup is missing the folio.records schema marker')
  }
  if (!/^-- PostgreSQL database dump complete\s*$/m.test(sql)) {
    throw new Error('folio.sql backup is truncated or missing the completion footer')
  }
  return {
    ...FOLIO_POSTGRES_BACKUP_IDENTITY,
    dumpedFromVersion,
    pgDumpVersion,
    sha256: sha256Buffer(contents),
    sizeBytes: contents.length,
  }
}

export function verifyFolioPostgresPlainDumpFile(filePath) {
  return {
    ...verifyFolioPostgresPlainDump(
      readPrivateRegularFileStable(filePath, { label: 'folio.sql backup' }),
    ),
    path: filePath,
  }
}

export function verifyPactaPostgresPlainDump(contentsInput) {
  const contents = Buffer.isBuffer(contentsInput) ? contentsInput : Buffer.from(String(contentsInput))
  const sql = contents.toString('utf8')

  if (!/^-- PostgreSQL database dump\s*$/m.test(sql)) {
    throw new Error('pacta.sql backup is missing the PostgreSQL dump header')
  }
  const dumpedFromVersion = /^-- Dumped from database version\s+([^\n]+)$/m.exec(sql)?.[1]?.trim()
  if (!dumpedFromVersion) {
    throw new Error('pacta.sql backup is missing the source database version identity')
  }
  const pgDumpVersion = /^-- Dumped by pg_dump version\s+([^\n]+)$/m.exec(sql)?.[1]?.trim()
  if (!pgDumpVersion) {
    throw new Error('pacta.sql backup is missing the pg_dump version identity')
  }
  if (!/^CREATE TABLE pacta\.dispatch_batches\s*\(/m.test(sql)) {
    throw new Error('pacta.sql backup is missing the pacta.dispatch_batches schema marker')
  }
  if (!/^-- PostgreSQL database dump complete\s*$/m.test(sql)) {
    throw new Error('pacta.sql backup is truncated or missing the completion footer')
  }
  return {
    ...PACTA_POSTGRES_BACKUP_IDENTITY,
    dumpedFromVersion,
    pgDumpVersion,
    sha256: sha256Buffer(contents),
    sizeBytes: contents.length,
  }
}

export function verifyPactaPostgresPlainDumpFile(filePath) {
  return {
    ...verifyPactaPostgresPlainDump(
      readPrivateRegularFileStable(filePath, { label: 'pacta.sql backup' }),
    ),
    path: filePath,
  }
}

export function writeVerifiedStokaPostgresBackup(contents, filePath) {
  verifyStokaPostgresPlainDump(contents)
  if (pathEntryExistsNoFollow(filePath)) {
    throw new Error(`Refusing to overwrite an existing PostgreSQL backup artifact: ${filePath}`)
  }
  writePrivateFileAtomic(filePath, contents)
  return verifyStokaPostgresPlainDumpFile(filePath)
}

export function writeBackupIntegrityManifest({ artifacts, directory, operation }) {
  securePrivateDirectory(directory, { create: true })
  const resolvedDirectory = path.resolve(directory)
  const manifestArtifacts = {}
  for (const [key, artifact] of Object.entries(artifacts)) {
    if (!artifact?.path || !artifact.databaseIdentity || !artifact.format || !artifact.schemaIdentity || !artifact.source) {
      throw new Error(`Backup artifact metadata is incomplete for ${key}`)
    }
    const resolvedArtifactPath = path.resolve(artifact.path)
    if (path.dirname(resolvedArtifactPath) !== resolvedDirectory) {
      throw new Error(`Backup artifact must be contained directly in its backup directory for ${key}`)
    }
    const contents = readPrivateRegularFileStable(artifact.path, {
      label: `${key} backup artifact`,
    })
    if (contents.length !== artifact.sizeBytes || sha256Buffer(contents) !== artifact.sha256) {
      throw new Error(`Backup artifact size or SHA-256 mismatch for ${key}`)
    }
    const { path: artifactPath, ...metadata } = artifact
    manifestArtifacts[key] = {
      ...metadata,
      filename: path.basename(artifactPath),
    }
  }

  const manifest = {
    schemaVersion: 2,
    operation,
    artifacts: manifestArtifacts,
  }
  const manifestPath = path.join(directory, 'backup-manifest.json')
  if (pathEntryExistsNoFollow(manifestPath)) {
    throw new Error(`Refusing to overwrite an existing backup manifest: ${manifestPath}`)
  }
  writePrivateFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  return { manifest, manifestPath }
}
