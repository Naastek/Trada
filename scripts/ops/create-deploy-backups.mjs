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
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import * as sqlite from 'node:sqlite'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  securePrivateDirectory,
  verifyStokaPostgresPlainDumpFile,
  withStablePrivateRegularFile,
  writeBackupIntegrityManifest,
} from './backup-integrity.mjs'

const SQLITE_SPECS = Object.freeze({
  passauth: Object.freeze({ filename: 'passauth.sqlite', requiredTable: 'shared_accounts', source: 'passauth-sqlite' }),
  formdesk: Object.freeze({ filename: 'formdesk.sqlite', requiredTable: 'users', source: 'formdesk-sqlite' }),
  seal: Object.freeze({ filename: 'seal.sqlite', requiredTable: 'seal_cases', source: 'seal-sqlite' }),
  expenses: Object.freeze({ filename: 'expenses.sqlite', requiredTable: 'custom_rule_categories', source: 'expenses-sqlite' }),
  calculator: Object.freeze({ filename: 'calculator.sqlite', requiredTable: 'calculator_saved_calculations', source: 'calculator-sqlite' }),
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

function assertRealDirectory(directory, label) {
  let identity
  try {
    identity = lstatSync(directory, { bigint: true })
  } catch (error) {
    throw new Error(`${label} is unavailable`, { cause: error })
  }
  if (!identity.isDirectory() || identity.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory, not a symbolic link`)
  }
  return identity
}

function hashStableUploadFile(filePath, expectedIdentity) {
  let descriptor
  try {
    descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
    const identity = fstatSync(descriptor, { bigint: true })
    if (!identity.isFile() || identity.isSymbolicLink()) {
      throw new Error('Fapiao upload inventory accepts only regular files')
    }
    if (identity.dev !== expectedIdentity.dev || identity.ino !== expectedIdentity.ino) {
      throw new Error('Fapiao upload file changed identity during retirement inventory')
    }
    const contents = readFileSync(descriptor)
    const after = fstatSync(descriptor, { bigint: true })
    const pathAfter = lstatSync(filePath, { bigint: true })
    if (
      after.dev !== identity.dev || after.ino !== identity.ino ||
      after.size !== identity.size || after.mtimeNs !== identity.mtimeNs ||
      !pathAfter.isFile() || pathAfter.isSymbolicLink() ||
      pathAfter.dev !== identity.dev || pathAfter.ino !== identity.ino ||
      pathAfter.size !== identity.size || pathAfter.mtimeNs !== identity.mtimeNs
    ) {
      throw new Error('Fapiao upload file changed during retirement inventory')
    }
    return {
      sha256: createHash('sha256').update(contents).digest('hex'),
      sizeBytes: Number(identity.size),
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Fapiao upload')) throw error
    throw new Error('Unable to read a Fapiao upload while creating retirement inventory', { cause: error })
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

export function createDeterministicUploadInventory({
  source,
  destination,
  onSourceIdentified,
  onDirectoryScanned,
}) {
  if (!source || !destination) {
    throw new Error('Upload inventory requires source and destination')
  }
  if (onSourceIdentified !== undefined && typeof onSourceIdentified !== 'function') {
    throw new TypeError('Upload inventory source hook must be a function')
  }
  if (onDirectoryScanned !== undefined && typeof onDirectoryScanned !== 'function') {
    throw new TypeError('Upload inventory directory hook must be a function')
  }
  const sourceIdentity = assertRealDirectory(source, 'Fapiao upload inventory source')
  const entries = []

  const visit = (directory, relativeDirectory = '', expectedIdentity) => {
    const directoryIdentity = assertRealDirectory(directory, 'Fapiao upload inventory directory')
    if (
      expectedIdentity &&
      (directoryIdentity.dev !== expectedIdentity.dev || directoryIdentity.ino !== expectedIdentity.ino)
    ) {
      throw new Error('Fapiao upload directory changed identity during retirement inventory')
    }
    let names
    try {
      names = readdirSync(directory).sort()
    } catch (error) {
      throw new Error('Unable to read a Fapiao upload directory during retirement inventory', { cause: error })
    }
    for (const name of names) {
      const absolutePath = path.join(directory, name)
      const relativePath = relativeDirectory ? `${relativeDirectory}/${name}` : name
      let identity
      try {
        identity = lstatSync(absolutePath, { bigint: true })
      } catch (error) {
        throw new Error('A Fapiao upload entry changed during retirement inventory', { cause: error })
      }
      if (identity.isSymbolicLink()) {
        throw new Error('Fapiao upload inventory rejects symbolic links')
      }
      if (identity.isDirectory()) {
        visit(absolutePath, relativePath, identity)
        continue
      }
      if (!identity.isFile()) {
        throw new Error('Fapiao upload inventory accepts only directories and regular files')
      }
      entries.push({ path: relativePath, ...hashStableUploadFile(absolutePath, identity) })
    }
    onDirectoryScanned?.(directory, relativeDirectory)
    let directoryAfter
    try {
      directoryAfter = lstatSync(directory, { bigint: true })
    } catch (error) {
      throw new Error('Fapiao upload directory changed during retirement inventory', { cause: error })
    }
    if (
      !directoryAfter.isDirectory() || directoryAfter.isSymbolicLink() ||
      directoryAfter.dev !== directoryIdentity.dev || directoryAfter.ino !== directoryIdentity.ino ||
      directoryAfter.size !== directoryIdentity.size ||
      directoryAfter.mtimeNs !== directoryIdentity.mtimeNs
    ) {
      throw new Error('Fapiao upload directory changed during retirement inventory')
    }
  }

  onSourceIdentified?.(source)
  visit(source, '', sourceIdentity)
  entries.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)

  const document = `${JSON.stringify({
    schemaVersion: 1,
    algorithm: 'sha256',
    entries,
  }, null, 2)}\n`
  const directory = path.dirname(destination)
  secureDirectory(directory)
  if (existsSync(destination)) {
    throw new Error('Refusing to overwrite an existing Fapiao retirement inventory')
  }
  const temporaryPath = path.join(directory, `.${path.basename(destination)}.${process.pid}.${randomUUID()}.tmp`)
  let descriptor
  try {
    descriptor = openSync(
      temporaryPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    )
    writeFileSync(descriptor, document)
    fchmodSync(descriptor, 0o600)
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    renameSync(temporaryPath, destination)
    fsyncPath(directory)
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
    rmSync(temporaryPath, { force: true })
  }
  return {
    entryCount: entries.length,
    sha256: createHash('sha256').update(document).digest('hex'),
    sizeBytes: Buffer.byteLength(document),
  }
}

export function createFapiaoRetirementManifest(directory, operation) {
  if (!operation?.trim()) {
    throw new Error('Fapiao retirement manifest requires an operation identity')
  }
  secureDirectory(directory)
  const database = verifySqliteBackupFile(
    path.join(directory, 'fapiaorule.sqlite'),
    'fapiaorule',
    'custom_rule_categories',
  )
  const inventoryPath = path.join(directory, 'uploads-inventory.json')
  let inventory
  withStablePrivateRegularFile(
    inventoryPath,
    ({ descriptor, identity }) => {
      const contents = readFileSync(descriptor)
      inventory = {
        databaseIdentity: 'fapiaorule-uploads',
        format: 'json',
        path: inventoryPath,
        schemaIdentity: 'relative-path-size-sha256-v1',
        sha256: createHash('sha256').update(contents).digest('hex'),
        sizeBytes: Number(identity.size),
      }
      const parsed = JSON.parse(contents.toString('utf8'))
      if (
        parsed?.schemaVersion !== 1 || parsed?.algorithm !== 'sha256' ||
        !Array.isArray(parsed?.entries)
      ) {
        throw new Error('Fapiao retirement upload inventory schema is invalid')
      }
      let previousPath = ''
      for (const entry of parsed.entries) {
        if (
          typeof entry?.path !== 'string' || !entry.path ||
          path.isAbsolute(entry.path) || entry.path.split('/').includes('..') ||
          !Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0 ||
          !/^[a-f0-9]{64}$/.test(entry.sha256) ||
          (previousPath && previousPath >= entry.path)
        ) {
          throw new Error('Fapiao retirement upload inventory entry is invalid')
        }
        previousPath = entry.path
      }
      inventory.entryCount = parsed.entries.length
      fsyncSync(descriptor)
    },
    { label: 'Fapiao retirement upload inventory' },
  )
  return writeBackupIntegrityManifest({
    artifacts: {
      fapiaorule: { ...database, source: 'fapiaorule-final-retirement-sqlite' },
      uploadsInventory: { ...inventory, source: 'fapiaorule-upload-inventory' },
    },
    directory,
    operation,
  })
}

export function createDeploymentBackupManifest(directory, operation, { optionalDatabaseIdentities = [] } = {}) {
  if (!operation?.trim()) {
    throw new Error('Deployment backup manifest requires an operation identity')
  }
  secureDirectory(directory)
  const optionalIdentities = new Set(optionalDatabaseIdentities)

  const artifacts = {}
  for (const [databaseIdentity, spec] of Object.entries(SQLITE_SPECS)) {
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
  }

  const stokaPath = path.join(directory, 'stoka.sql')
  withStablePrivateRegularFile(
    stokaPath,
    ({ descriptor }) => fsyncSync(descriptor),
    { label: 'stoka.sql deployment backup' },
  )
  const stoka = verifyStokaPostgresPlainDumpFile(stokaPath)
  artifacts.stoka = stoka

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

  if (mode === 'manifest') {
    const optionalDatabaseIdentities = (options['optional-database-identities'] ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
    const result = createDeploymentBackupManifest(options.directory, options.operation, { optionalDatabaseIdentities })
    console.log(JSON.stringify(result.manifest))
    return
  }

  if (mode === 'inventory') {
    const result = createDeterministicUploadInventory({
      source: options.source,
      destination: options.destination,
    })
    console.log(JSON.stringify(result))
    return
  }

  if (mode === 'retirement-manifest') {
    const result = createFapiaoRetirementManifest(options.directory, options.operation)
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

  throw new Error('Usage: create-deploy-backups.mjs <sqlite|manifest|inventory|retirement-manifest|fsync-directory> [--key value ...]')
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
