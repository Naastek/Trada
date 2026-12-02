#!/usr/bin/env node
/**
 * Self-contained Trada daily backup helper installed under
 * /usr/local/libexec/shared-maintenance/trada-daily-backup-helper.mjs.
 *
 * Uses only Node.js built-ins (Node 22.16+) and never reads source files from
 * /opt/trada/.trada-deploy/current.
 */
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import * as sqlite from 'node:sqlite'
import { pathToFileURL } from 'node:url'

const FEISHU_IDENTITY_FILENAME = 'feishu-identity.sqlite'
const FEISHU_IDENTITY_MARKER = '.feishu-identity-initialized.json'
const FEISHU_IDENTITY_REQUIRED_TABLE = 'integration_identity_schema'
const FEISHU_LOCK_NAME = '.feishu-identity-lifecycle.lock'
const FEISHU_LOCK_OWNER = 'owner.json'

const FEISHU_OWNED_TABLES = new Set([
  'integration_identity_schema',
  'feishu_person_identities',
  'feishu_identity_connections',
  'feishu_identity_evidence',
  'feishu_identity_audit',
  'feishu_identity_conflicts',
  'feishu_identity_binding_intents',
])

const FEISHU_EXPECTED_COLUMNS = Object.freeze({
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

const RICHER_BACKUP_FILES = Object.freeze({
  database: 'database.dump',
  attachmentsArchive: 'attachments.tar',
  attachmentsManifest: 'attachments-manifest.json',
})

function sha256(contents) {
  return createHash('sha256').update(contents).digest('hex')
}

function sameEntry(left, right) {
  return left.dev === right.dev && left.ino === right.ino
}

function assertRealDirectory(directory, label) {
  const info = lstatSync(directory, { bigint: true })
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory`)
  }
  return info
}

function fsyncDirectory(directory) {
  const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function writePrivateAtomic(filePath, content) {
  const directory = path.dirname(filePath)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  assertRealDirectory(directory, 'Target parent directory')
  const tmpPath = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`)
  let fd
  try {
    fd = openSync(tmpPath, 'wx', 0o600)
    fchmodSync(fd, 0o600)
    writeFileSync(fd, content)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(tmpPath, filePath)
    fsyncDirectory(directory)
  } finally {
    if (fd !== undefined) closeSync(fd)
    rmSync(tmpPath, { force: true })
  }
}

function readStableRegularFile(filePath, label) {
  const before = lstatSync(filePath, { bigint: true })
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n) {
    throw new Error(`${label} must be one private regular file`)
  }
  const fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1n) {
      throw new Error(`${label} changed identity while opening`)
    }
    const contents = readFileSync(fd)
    const after = fstatSync(fd, { bigint: true })
    const finalPath = lstatSync(filePath, { bigint: true })
    for (const identity of [after, finalPath]) {
      if (
        !identity.isFile() || identity.isSymbolicLink() || identity.nlink !== 1n ||
        identity.dev !== opened.dev || identity.ino !== opened.ino ||
        identity.size !== opened.size || identity.mtimeNs !== opened.mtimeNs
      ) {
        throw new Error(`${label} changed while reading`)
      }
    }
    return { contents, sizeBytes: Number(opened.size), sha256: sha256(contents) }
  } finally {
    closeSync(fd)
  }
}

function inspectComponents(targetPath, allowMissingLeaf = false) {
  const root = path.parse(targetPath).root
  let current = root
  const parts = targetPath.slice(root.length).split(path.sep).filter(Boolean)
  if (parts.length === 0) return lstatSync(root)
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index])
    let info
    try {
      info = lstatSync(current)
    } catch (error) {
      if (error?.code === 'ENOENT' && allowMissingLeaf && index === parts.length - 1) return null
      throw new Error('Feishu identity storage preflight: path component is missing or inaccessible')
    }
    if (info.isSymbolicLink()) throw new Error('Feishu identity storage preflight: path component must not be a symlink')
    if (index < parts.length - 1 && !info.isDirectory()) {
      throw new Error('Feishu identity storage preflight: parent path component must be a directory')
    }
    if (index === parts.length - 1) return info
  }
  throw new Error('Feishu identity storage preflight: storage path is invalid')
}

function assertAbsoluteNormalized(value, label) {
  if (typeof value !== 'string' || !value || !path.isAbsolute(value) || value !== path.normalize(value)) {
    throw new Error(`${label} must be a normalized absolute path`)
  }
  return value
}

function openSqliteReadOnlyImmutable(filePath) {
  const uri = `${pathToFileURL(path.resolve(filePath)).href}?immutable=1`
  return new sqlite.DatabaseSync(uri, { readOnly: true })
}

export function verifySqliteBackupFile(filePath, databaseIdentity, requiredTable) {
  const artifact = readStableRegularFile(filePath, `${databaseIdentity} SQLite backup`)
  chmodSync(filePath, 0o600)
  const db = openSqliteReadOnlyImmutable(filePath)
  try {
    const check = db.prepare('PRAGMA quick_check').all()
    if (check.length !== 1 || Object.values(check[0])[0] !== 'ok') {
      throw new Error(`${databaseIdentity} SQLite PRAGMA quick_check failed`)
    }
    if (requiredTable) {
      const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(requiredTable)
      if (!table) {
        throw new Error(`${databaseIdentity} SQLite backup is missing required table: ${requiredTable}`)
      }
    }
  } finally {
    db.close()
  }
  return {
    databaseIdentity,
    filename: path.basename(filePath),
    format: 'sqlite3',
    quickCheck: 'ok',
    sizeBytes: artifact.sizeBytes,
    sha256: artifact.sha256,
  }
}

export async function backupSqliteOnline({ source, destination, databaseIdentity, requiredTable }) {
  if (typeof sqlite.backup !== 'function') {
    throw new Error('Node.js SQLite online backup API is unavailable; Node 22.16+ is required')
  }
  if (!source || !destination || !databaseIdentity || !requiredTable) {
    throw new Error('SQLite online backup requires source, destination, databaseIdentity and requiredTable')
  }
  const sourceBefore = lstatSync(source, { bigint: true })
  if (!sourceBefore.isFile() || sourceBefore.isSymbolicLink() || sourceBefore.nlink !== 1n) {
    throw new Error(`${databaseIdentity} SQLite source must be a single-link regular file`)
  }
  const sourceFd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW)
  const directory = path.dirname(destination)
  let temporaryPath = ''
  let previousUmask
  let sourceDb

  const assertSourceStable = () => {
    const current = lstatSync(source, { bigint: true })
    const opened = fstatSync(sourceFd, { bigint: true })
    if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1n ||
        current.dev !== opened.dev || current.ino !== opened.ino) {
      throw new Error(`${databaseIdentity} SQLite source changed identity during backup`)
    }
  }

  try {
    assertSourceStable()
    try {
      lstatSync(destination)
      throw new Error(`Refusing to overwrite existing backup: ${destination}`)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    assertRealDirectory(directory, 'Backup destination directory')
    previousUmask = process.umask(0o077)
    sourceDb = new sqlite.DatabaseSync(source, { readOnly: true })
    assertSourceStable()
    temporaryPath = path.join(directory, `.${path.basename(destination)}.${process.pid}.${randomUUID()}.tmp`)
    await sqlite.backup(sourceDb, temporaryPath)
    chmodSync(temporaryPath, 0o600)
    assertSourceStable()
    verifySqliteBackupFile(temporaryPath, databaseIdentity, requiredTable)
    renameSync(temporaryPath, destination)
    temporaryPath = ''
    const verified = verifySqliteBackupFile(destination, databaseIdentity, requiredTable)
    fsyncDirectory(directory)
    assertSourceStable()
    return verified
  } finally {
    try {
      sourceDb?.close()
    } finally {
      if (previousUmask !== undefined) process.umask(previousUmask)
      if (temporaryPath) rmSync(temporaryPath, { force: true })
      closeSync(sourceFd)
    }
  }
}

export function verifyFeishuIdentityDatabase(dbPath) {
  const db = openSqliteReadOnlyImmutable(dbPath)
  try {
    const integrity = db.prepare('PRAGMA quick_check').all()
    if (integrity.length !== 1 || integrity[0].quick_check !== 'ok') {
      throw new Error('Feishu identity storage preflight: SQLite integrity check failed')
    }
    const schema = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_autoindex_%'").all()
    const actualTables = new Set(schema.filter(row => row.type === 'table').map(row => row.name))
    if (
      schema.some(row => row.type === 'view' || row.type === 'trigger' || (row.type === 'index' && !FEISHU_OWNED_TABLES.has(row.tbl_name))) ||
      actualTables.size !== FEISHU_OWNED_TABLES.size ||
      [...actualTables].some(name => !FEISHU_OWNED_TABLES.has(name))
    ) {
      throw new Error('Feishu identity storage preflight: database has foreign or missing module-owned schema')
    }
    for (const [name, columns] of Object.entries(FEISHU_EXPECTED_COLUMNS)) {
      const actual = db.prepare(`PRAGMA table_info(${name})`).all()
        .map(col => [col.name, col.type.toUpperCase(), col.notnull, col.pk])
      if (JSON.stringify(actual) !== JSON.stringify(columns)) {
        throw new Error(`Feishu identity storage preflight: module-owned schema columns differ: ${name}`)
      }
    }
    const tableSql = Object.fromEntries(
      schema.filter(row => row.type === 'table')
        .map(row => [row.name, row.sql.toLowerCase().replace(/\s+/g, '').replace(/["`[\]]/g, '')]),
    )
    if (
      !tableSql.integration_identity_schema.includes('check(version=1)') ||
      !tableSql.feishu_person_identities.includes("check(statusin('active','revoked'))") ||
      !tableSql.feishu_identity_evidence.includes("check(id_type='user_id')")
    ) {
      throw new Error('Feishu identity storage preflight: module-owned schema constraints differ')
    }
    const hasUnique = db.prepare('PRAGMA index_list(feishu_person_identities)').all().some((index) => {
      const quoted = `"${index.name.replaceAll('"', '""')}"`
      return index.unique === 1 &&
        JSON.stringify(db.prepare(`PRAGMA index_info(${quoted})`).all().map(part => part.name)) ===
        JSON.stringify(['tenant_key', 'user_id'])
    })
    if (!hasUnique) {
      throw new Error('Feishu identity storage preflight: module-owned identity uniqueness constraint is missing')
    }
    const versions = db.prepare('SELECT version FROM integration_identity_schema').all()
    if (versions.length !== 1 || versions[0].version !== 1) {
      throw new Error('Feishu identity storage preflight: integration identity schema version must be 1')
    }
  } finally {
    db.close()
  }
}

export function verifyFeishuIdentityMarker({ markerPath, expectedUid = process.getuid?.() }) {
  assertAbsoluteNormalized(markerPath, 'identity initialization marker path')
  if (path.basename(markerPath) !== FEISHU_IDENTITY_MARKER) {
    throw new Error('Feishu identity storage preflight: identity initialization marker filename is invalid')
  }
  if (!Number.isSafeInteger(expectedUid) || expectedUid < 0) {
    throw new Error('Feishu identity storage preflight: expected owner UID is invalid')
  }
  const parent = inspectComponents(path.dirname(markerPath))
  if (!parent.isDirectory() || (parent.uid !== expectedUid && parent.uid !== 0) || (parent.mode & 0o022) !== 0) {
    throw new Error('Feishu identity storage preflight: marker parent directory has unsafe owner or permissions')
  }
  const before = inspectComponents(markerPath)
  if (!before.isFile() || before.nlink !== 1 || before.uid !== expectedUid ||
      (before.mode & 0o7777) !== 0o600 || before.size < 1 || before.size > 1024) {
    throw new Error('Feishu identity storage preflight: marker must be a private 0600 regular file owned by service UID')
  }
  const stable = readStableRegularFile(markerPath, 'Feishu identity initialization marker')
  const contents = stable.contents.toString('utf8')
  let marker
  try {
    marker = JSON.parse(contents)
  } catch {
    throw new Error('Feishu identity storage preflight: marker JSON is invalid')
  }
  if (
    marker === null || typeof marker !== 'object' || Array.isArray(marker) ||
    Object.keys(marker).sort().join(',') !== 'createdAt,operation,schemaVersion' ||
    marker.schemaVersion !== 1 || marker.operation !== 'first-initialization' ||
    typeof marker.createdAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(marker.createdAt) ||
    !Number.isFinite(Date.parse(marker.createdAt)) || new Date(marker.createdAt).toISOString() !== marker.createdAt ||
    contents !== `${JSON.stringify({ schemaVersion: 1, operation: 'first-initialization', createdAt: marker.createdAt })}\n`
  ) {
    throw new Error('Feishu identity storage preflight: marker metadata or encoding is invalid')
  }
  return { path: markerPath, contents: stable.contents, sha256: stable.sha256, sizeBytes: stable.sizeBytes, ...marker }
}

export function inspectFeishuIdentityStorage({ enabled, passauthSqlitePath, expectedUid = process.getuid?.() }) {
  if (typeof enabled !== 'boolean') throw new Error('Feishu identity storage preflight: enabled must be boolean')
  const passauthPath = assertAbsoluteNormalized(passauthSqlitePath, 'PassAuth SQLite path')
  const expectedPath = path.join(path.dirname(passauthPath), FEISHU_IDENTITY_FILENAME)
  const markerPath = path.join(path.dirname(passauthPath), FEISHU_IDENTITY_MARKER)
  if (!Number.isSafeInteger(expectedUid) || expectedUid < 0) {
    throw new Error('Feishu identity storage preflight: expected owner UID is invalid')
  }
  const parent = inspectComponents(path.dirname(expectedPath))
  if (!parent.isDirectory() || (parent.uid !== expectedUid && parent.uid !== 0) || (parent.mode & 0o022) !== 0) {
    throw new Error('Feishu identity storage preflight: identity SQLite parent directory has unsafe owner or permissions')
  }
  inspectComponents(passauthPath, true)
  const markerInfo = inspectComponents(markerPath, true)
  if (markerInfo) verifyFeishuIdentityMarker({ markerPath, expectedUid })
  const info = inspectComponents(expectedPath, true)
  if (!info) {
    if (markerInfo) throw new Error('Feishu identity storage preflight: marker exists but SQLite is missing')
    if (enabled) throw new Error('Feishu identity storage preflight: enabled but SQLite is missing')
    return { path: expectedPath, state: 'disabled-uninitialized' }
  }
  if (!markerInfo) throw new Error('Feishu identity storage preflight: SQLite exists without initialization marker')
  if (!info.isFile() || info.nlink !== 1 || info.uid !== expectedUid || (info.mode & 0o7777) !== 0o600 || info.size === 0) {
    throw new Error('Feishu identity storage preflight: SQLite file owner/mode/size is invalid')
  }
  verifyFeishuIdentityDatabase(expectedPath)
  return { path: expectedPath, state: enabled ? 'enabled-existing' : 'disabled-existing' }
}

export async function backupFeishuIdentityOnline({ source, destination }) {
  if (path.basename(destination ?? '') !== FEISHU_IDENTITY_FILENAME) {
    throw new Error(`Feishu identity backup destination must be named ${FEISHU_IDENTITY_FILENAME}`)
  }
  const sourceMarker = path.join(path.dirname(source), FEISHU_IDENTITY_MARKER)
  const destinationMarker = path.join(path.dirname(destination), FEISHU_IDENTITY_MARKER)
  const sourceUid = lstatSync(source).uid
  const markerBefore = verifyFeishuIdentityMarker({ markerPath: sourceMarker, expectedUid: sourceUid })
  try {
    lstatSync(destinationMarker)
    throw new Error('Refusing to overwrite existing Feishu identity initialization marker backup')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const snapshot = await backupSqliteOnline({
    source,
    destination,
    databaseIdentity: 'feishu-identity',
    requiredTable: FEISHU_IDENTITY_REQUIRED_TABLE,
  })
  const markerAfter = verifyFeishuIdentityMarker({ markerPath: sourceMarker, expectedUid: sourceUid })
  if (markerBefore.sha256 !== markerAfter.sha256) {
    throw new Error('Feishu identity initialization marker changed during online snapshot')
  }
  writePrivateAtomic(destinationMarker, markerBefore.contents)
  const verifiedMarker = verifyFeishuIdentityMarker({ markerPath: destinationMarker, expectedUid: lstatSync(destination).uid })
  return {
    ...snapshot,
    initializationMarker: {
      filename: FEISHU_IDENTITY_MARKER,
      format: 'json',
      schemaVersion: verifiedMarker.schemaVersion,
      operation: verifiedMarker.operation,
      createdAt: verifiedMarker.createdAt,
      sha256: verifiedMarker.sha256,
      sizeBytes: verifiedMarker.sizeBytes,
    },
  }
}

export function acquireFeishuIdentityLifecycleLock(passauthSqlitePath) {
  assertAbsoluteNormalized(passauthSqlitePath, 'PassAuth SQLite path')
  const parent = realpathSync(path.dirname(path.resolve(passauthSqlitePath)))
  const parentInfo = inspectComponents(parent)
  const uid = process.getuid?.()
  if ((uid !== undefined && uid !== 0 && parentInfo.uid !== uid && parentInfo.uid !== 0) || (parentInfo.mode & 0o022) !== 0) {
    throw new Error('Feishu identity lifecycle lock parent has unsafe owner or permissions')
  }
  const lockPath = path.join(parent, FEISHU_LOCK_NAME)
  try {
    mkdirSync(lockPath, { mode: 0o700 })
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new Error('Feishu identity lifecycle lock already exists; another operation or stale lock requires review', { cause: error })
    }
    throw error
  }
  const ownerPath = path.join(lockPath, FEISHU_LOCK_OWNER)
  const nonce = randomUUID()
  let lockInfo
  let ownerInfo
  let lockFd
  try {
    lockFd = openSync(lockPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    lockInfo = fstatSync(lockFd)
    const visibleLock = lstatSync(lockPath)
    if (!lockInfo.isDirectory() || !sameEntry(lockInfo, visibleLock) || (uid !== undefined && lockInfo.uid !== uid)) {
      throw new Error('Feishu identity lifecycle lock directory changed during claim')
    }
    const ownerFd = openSync(ownerPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      const payload = Buffer.from(`${JSON.stringify({ schemaVersion: 1, nonce, pid: process.pid, uid, createdAt: new Date().toISOString() })}\n`)
      let offset = 0
      while (offset < payload.length) offset += writeSync(ownerFd, payload, offset, payload.length - offset)
      fsyncSync(ownerFd)
      ownerInfo = fstatSync(ownerFd)
    } finally {
      closeSync(ownerFd)
    }
    if (!sameEntry(ownerInfo, lstatSync(ownerPath))) {
      throw new Error('Feishu identity lifecycle owner record changed during claim')
    }
    fsyncSync(lockFd)
    fsyncDirectory(parent)
  } finally {
    if (lockFd !== undefined) closeSync(lockFd)
  }
  let released = false
  return {
    lockPath,
    release() {
      if (released) return
      const currentLock = lstatSync(lockPath)
      const currentOwner = lstatSync(ownerPath)
      if (!currentLock.isDirectory() || !sameEntry(currentLock, lockInfo) ||
          !currentOwner.isFile() || currentOwner.nlink !== 1 || !sameEntry(currentOwner, ownerInfo)) {
        throw new Error('Feishu identity lifecycle lock changed before release; preserve it for review')
      }
      const contents = JSON.parse(readFileSync(ownerPath, 'utf8'))
      if (contents.nonce !== nonce) {
        throw new Error('Feishu identity lifecycle owner record changed; preserve it for review')
      }
      unlinkSync(ownerPath)
      rmdirSync(lockPath)
      released = true
    },
  }
}

function runFeishuIdentityHold(passauthSqlitePath) {
  const lock = acquireFeishuIdentityLifecycleLock(passauthSqlitePath)
  let input = ''
  let finished = false
  const failHold = (message) => {
    if (finished) return
    finished = true
    process.stderr.write(`Feishu identity lifecycle holder: ${message}\n`)
    process.exit(1)
  }
  process.once('SIGTERM', () => process.exit(143))
  process.once('SIGINT', () => process.exit(130))
  process.once('SIGHUP', () => process.exit(129))
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    if (finished) return
    input += chunk
    if (!'release\n'.startsWith(input)) return failHold('invalid release command; lock preserved')
    if (input !== 'release\n') return
    finished = true
    try {
      lock.release()
      process.stdout.write('released\n', () => process.exit(0))
    } catch (error) {
      process.stderr.write(`Feishu identity lifecycle holder: ${error instanceof Error ? error.message : String(error)}\n`)
      process.exit(1)
    }
  })
  process.stdin.once('end', () => failHold('stdin closed without release; lock preserved'))
  process.stdin.once('error', () => failHold('stdin failed without release; lock preserved'))
  process.stdout.write('ready\n')
  process.stdin.resume()
}

export function parseEnvFile(envFilePath) {
  const info = lstatSync(envFilePath)
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error(`Env file must be a readable regular file: ${envFilePath}`)
  }
  const result = {}
  for (const rawLine of readFileSync(envFilePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    result[key] = val
  }
  return result
}

export function buildAttachmentInventory(storageDirectory) {
  const sourceIdentity = assertRealDirectory(storageDirectory, 'Richer attachment storage')
  const entries = []
  const visit = (directory, relativeDirectory = '', expectedIdentity) => {
    const directoryIdentity = assertRealDirectory(directory, 'Richer attachment directory')
    if (expectedIdentity && (directoryIdentity.dev !== expectedIdentity.dev || directoryIdentity.ino !== expectedIdentity.ino)) {
      throw new Error('Richer attachment directory changed identity during inventory')
    }
    for (const name of readdirSync(directory).sort()) {
      const absolutePath = path.join(directory, name)
      const relativePath = relativeDirectory ? `${relativeDirectory}/${name}` : name
      const identity = lstatSync(absolutePath, { bigint: true })
      if (identity.isSymbolicLink()) throw new Error(`Richer attachment inventory rejects symbolic links: ${relativePath}`)
      if (identity.isDirectory()) {
        visit(absolutePath, relativePath, identity)
        continue
      }
      if (!identity.isFile()) throw new Error(`Richer attachment inventory rejects non-regular files: ${relativePath}`)
      const artifact = readStableRegularFile(absolutePath, `Richer attachment ${relativePath}`)
      entries.push({ path: relativePath, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256 })
    }
    const after = lstatSync(directory, { bigint: true })
    if (!after.isDirectory() || after.isSymbolicLink() ||
        after.dev !== directoryIdentity.dev || after.ino !== directoryIdentity.ino ||
        after.mtimeNs !== directoryIdentity.mtimeNs) {
      throw new Error('Richer attachment directory changed during inventory')
    }
  }
  visit(storageDirectory, '', sourceIdentity)
  return { schemaVersion: 1, algorithm: 'sha256', entries }
}

export function createRicherBackup({
  envFile,
  destination,
  container = process.env.TRADA_CORE_PG_CONTAINER || 'richer-postgres-1',
  pgDumpRunner = null,
  pgVerifyRunner = null,
}) {
  const env = parseEnvFile(envFile)
  const databaseName = env.RICHER_DATABASE_NAME || 'richer'
  const databaseUser = env.RICHER_DATABASE_USER || 'richer_app'
  const storageDir = env.RICHER_STORAGE_DIR || ''
  const backupRoot = env.RICHER_BACKUP_DIR || ''

  if (!databaseName.includes('richer') || !databaseUser.includes('richer')) {
    throw new Error('Richer backup refuses a database name or user that does not identify Richer')
  }
  for (const [label, value] of [['RICHER_STORAGE_DIR', storageDir], ['RICHER_BACKUP_DIR', backupRoot], ['destination', destination]]) {
    if (!value || !path.isAbsolute(value) || /[\r\n]/.test(value)) {
      throw new Error(`${label} must be an absolute path without control characters`)
    }
  }
  assertRealDirectory(storageDir, 'Richer attachment storage')
  const backupRootReal = realpathSync(backupRoot)
  const destinationParentReal = realpathSync(path.dirname(destination))
  if (destinationParentReal !== backupRootReal && !destinationParentReal.startsWith(`${backupRootReal}${path.sep}`)) {
    throw new Error('Richer backup destination must stay below RICHER_BACKUP_DIR')
  }
  try {
    lstatSync(destination)
    throw new Error(`Richer backup destination already exists: ${destination}`)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const backupId = path.basename(destination)
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(backupId)) {
    throw new Error(`Richer backup destination name is not a valid backup ID: ${backupId}`)
  }

  const stage = path.join(path.dirname(destination), `.${backupId}.stage.${process.pid}`)
  mkdirSync(stage, { mode: 0o700 })
  try {
    const dumpPath = path.join(stage, RICHER_BACKUP_FILES.database)
    if (pgDumpRunner) {
      pgDumpRunner({ container, databaseUser, databaseName, dumpPath })
    } else {
      const dumpFd = openSync(dumpPath, 'wx', 0o600)
      try {
        const dump = spawnSync(
          'docker',
          [
            'exec', container, 'pg_dump',
            '--format=custom', '--compress=6', '--no-owner', '--no-privileges',
            '--serializable-deferrable', '-U', databaseUser, '-d', databaseName,
          ],
          { stdio: ['ignore', dumpFd, 'pipe'], encoding: 'utf8' },
        )
        if (dump.error || dump.status !== 0) {
          throw new Error(`Core PG pg_dump failed: ${String(dump.stderr || dump.error?.message || '').trim()}`)
        }
      } finally {
        closeSync(dumpFd)
      }
    }
    chmodSync(dumpPath, 0o600)

    if (pgVerifyRunner) {
      pgVerifyRunner({ container, dumpPath })
    } else {
      const verifyFd = openSync(dumpPath, 'r')
      try {
        const verify = spawnSync('docker', ['exec', '-i', container, 'pg_restore', '--list'], {
          stdio: [verifyFd, 'ignore', 'pipe'],
          encoding: 'utf8',
        })
        if (verify.error || verify.status !== 0) {
          throw new Error(`Core PG pg_restore --list failed: ${String(verify.stderr || verify.error?.message || '').trim()}`)
        }
      } finally {
        closeSync(verifyFd)
      }
    }

    const beforeInventory = buildAttachmentInventory(storageDir)
    const tarPath = path.join(stage, RICHER_BACKUP_FILES.attachmentsArchive)
    const tar = spawnSync('tar', ['--create', '--file', tarPath, '--directory', storageDir, '.'], {
      stdio: ['ignore', 'ignore', 'pipe'],
      encoding: 'utf8',
    })
    if (tar.error || tar.status !== 0) {
      throw new Error(`Richer attachments tar failed: ${String(tar.stderr || tar.error?.message || '').trim()}`)
    }
    chmodSync(tarPath, 0o600)

    const afterInventory = buildAttachmentInventory(storageDir)
    if (JSON.stringify(beforeInventory) !== JSON.stringify(afterInventory)) {
      throw new Error('Richer attachments changed while the archive was being created; retry the backup')
    }
    writePrivateAtomic(
      path.join(stage, RICHER_BACKUP_FILES.attachmentsManifest),
      `${JSON.stringify(afterInventory, null, 2)}\n`,
    )

    const artifacts = Object.fromEntries(
      Object.entries(RICHER_BACKUP_FILES).map(([identity, filename]) => {
        const artifact = readStableRegularFile(path.join(stage, filename), `Richer ${identity}`)
        return [identity, { filename, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256 }]
      }),
    )
    const manifest = {
      schemaVersion: 1,
      application: 'richer',
      backupId,
      createdAt: new Date().toISOString(),
      databaseIdentity: 'richer',
      databaseFormat: 'postgresql-custom',
      databaseSnapshot: 'pg-dump-consistent-snapshot',
      attachments: { entryCount: afterInventory.entries.length },
      artifacts,
    }
    writePrivateAtomic(path.join(stage, 'backup-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    renameSync(stage, destination)
    fsyncDirectory(path.dirname(destination))
    return manifest
  } catch (error) {
    rmSync(stage, { recursive: true, force: true })
    throw error
  }
}

function parseOptions(values) {
  const options = {}
  for (let i = 0; i < values.length; i += 2) {
    const key = values[i]
    const value = values[i + 1]
    if (!key?.startsWith('--') || value === undefined) {
      throw new Error('Options must be --key value pairs')
    }
    options[key.slice(2)] = value
  }
  return options
}

async function main() {
  const [mode, ...rest] = process.argv.slice(2)
  const options = parseOptions(rest)
  if (mode === 'sqlite') {
    const result = await backupSqliteOnline({
      source: options.source,
      destination: options.destination,
      databaseIdentity: options['database-identity'],
      requiredTable: options['required-table'],
    })
    process.stdout.write(`${JSON.stringify(result)}\n`)
    return
  }
  if (mode === 'feishu-identity-sqlite') {
    const result = await backupFeishuIdentityOnline({
      source: options.source,
      destination: options.destination,
    })
    process.stdout.write(`${JSON.stringify(result)}\n`)
    return
  }
  if (mode === 'feishu-identity-state') {
    const enabled = options.enabled === 'enabled' || options.enabled === 'true'
    if (options.enabled !== 'enabled' && options.enabled !== 'disabled' && options.enabled !== 'true' && options.enabled !== 'false') {
      throw new Error('feishu-identity-state requires --enabled <enabled|disabled>')
    }
    const result = inspectFeishuIdentityStorage({
      enabled,
      passauthSqlitePath: options['passauth-sqlite'],
      expectedUid: Number(options['expected-uid']),
    })
    process.stdout.write(`${result.state}\n`)
    return
  }
  if (mode === 'feishu-identity-hold') {
    runFeishuIdentityHold(options['passauth-sqlite'])
    return
  }
  if (mode === 'richer-backup') {
    const manifest = createRicherBackup({
      envFile: options['env-file'],
      destination: options.destination,
      ...(options.container ? { container: options.container } : {}),
    })
    process.stdout.write(`${JSON.stringify(manifest)}\n`)
    return
  }
  throw new Error('Usage: trada-daily-backup-helper.mjs <sqlite|feishu-identity-sqlite|feishu-identity-state|feishu-identity-hold|richer-backup> [--key value ...]')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
