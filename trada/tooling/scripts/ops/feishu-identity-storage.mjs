import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { basename, dirname, isAbsolute, join, normalize, parse, sep } from 'node:path'

const filename = 'feishu-identity.sqlite'
const markerFilename = '.feishu-identity-initialized.json'
const ownedTables = new Set([
  'integration_identity_schema', 'feishu_person_identities', 'feishu_identity_connections',
  'feishu_identity_evidence', 'feishu_identity_audit', 'feishu_identity_conflicts',
  'feishu_identity_binding_intents',
])
const expectedColumns = Object.freeze({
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

function fail(message) { throw new Error(`Feishu identity storage preflight: ${message}`) }

function absolutePath(value, label) {
  if (typeof value !== 'string' || !value || !isAbsolute(value) || value !== normalize(value)) fail(`${label} must be a normalized absolute path`)
  return value
}

// lstat each component so a symlink in a parent cannot redirect the check.
function inspectComponents(path, allowMissingLeaf = false) {
  const root = parse(path).root
  let current = root
  const parts = path.slice(root.length).split(sep).filter(Boolean)
  if (parts.length === 0) return lstatSync(root)
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index])
    let info
    try { info = lstatSync(current) } catch (error) {
      if (error?.code === 'ENOENT' && allowMissingLeaf && index === parts.length - 1) return null
      fail('path component is missing or inaccessible')
    }
    if (info.isSymbolicLink()) fail('path component must not be a symlink')
    if (index < parts.length - 1 && !info.isDirectory()) fail('parent path component must be a directory')
    if (index === parts.length - 1) return info
  }
  fail('storage path is invalid')
}

/** Schema-only check for a freshly staged database; callers must secure its path. */
export function verifyFeishuIdentityDatabase(path) {
  let db
  try {
    db = new DatabaseSync(path, { readOnly: true })
    const integrity = db.prepare('pragma quick_check').all()
    if (integrity.length !== 1 || integrity[0].quick_check !== 'ok') fail('SQLite integrity check failed')
    const schema = db.prepare("select type,name,tbl_name,sql from sqlite_schema where name not like 'sqlite_autoindex_%'").all()
    const actualTables = new Set(schema.filter((row) => row.type === 'table').map((row) => row.name))
    if (schema.some((row) => row.type === 'view' || row.type === 'trigger' || (row.type === 'index' && !ownedTables.has(row.tbl_name))) ||
        actualTables.size !== ownedTables.size || [...actualTables].some((name) => !ownedTables.has(name))) {
      fail('database has foreign or missing module-owned schema')
    }
    for (const [name, columns] of Object.entries(expectedColumns)) {
      const actual = db.prepare(`pragma table_info(${name})`).all()
        .map((column) => [column.name, column.type.toUpperCase(), column.notnull, column.pk])
      if (JSON.stringify(actual) !== JSON.stringify(columns)) fail(`module-owned schema columns differ: ${name}`)
    }
    const tableSql = Object.fromEntries(schema.filter((row) => row.type === 'table')
      .map((row) => [row.name, row.sql.toLowerCase().replace(/\s+/g, '').replace(/["`\[\]]/g, '')]))
    if (!tableSql.integration_identity_schema.includes('check(version=1)') ||
        !tableSql.feishu_person_identities.includes("check(statusin('active','revoked'))") ||
        !tableSql.feishu_identity_evidence.includes("check(id_type='user_id')")) {
      fail('module-owned schema constraints differ')
    }
    const hasIdentityUnique = db.prepare('pragma index_list(feishu_person_identities)').all().some((index) => {
      const quotedName = `"${index.name.replaceAll('"', '""')}"`
      return index.unique === 1 && JSON.stringify(db.prepare(`pragma index_info(${quotedName})`).all().map((part) => part.name)) ===
        JSON.stringify(['tenant_key', 'user_id'])
    })
    if (!hasIdentityUnique) fail('module-owned identity uniqueness constraint is missing')
    const versions = db.prepare('select version from integration_identity_schema').all()
    if (versions.length !== 1 || versions[0].version !== 1) fail('integration identity schema version must be 1')
  } catch (error) {
    if (error?.message?.startsWith('Feishu identity storage preflight:')) throw error
    fail('SQLite database or schema is invalid')
  } finally {
    db?.close()
  }
}

/** Verify the durable first-initialization intent without creating or changing it. */
export function verifyFeishuIdentityInitializationMarker({ path, expectedUid = process.getuid?.() } = {}) {
  const markerPath = absolutePath(path, 'identity initialization marker path')
  if (basename(markerPath) !== markerFilename) fail('identity initialization marker filename is invalid')
  if (!Number.isSafeInteger(expectedUid) || expectedUid < 0) fail('expected owner UID is invalid')
  const parent = inspectComponents(dirname(markerPath))
  if (!parent.isDirectory() || (parent.uid !== expectedUid && parent.uid !== 0) || (parent.mode & 0o022) !== 0) {
    fail('identity initialization marker parent directory has unsafe owner or permissions')
  }
  const before = inspectComponents(markerPath)
  if (!before.isFile() || before.nlink !== 1 || before.uid !== expectedUid ||
      (before.mode & 0o7777) !== 0o600 || before.size < 1 || before.size > 1024) {
    fail('identity initialization marker must be a private regular single-link file owned by the service UID')
  }
  const fd = openSync(markerPath, constants.O_RDONLY | constants.O_NOFOLLOW)
  let contents
  try {
    const opened = fstatSync(fd)
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size || opened.mtimeMs !== before.mtimeMs ||
        opened.uid !== before.uid || opened.nlink !== before.nlink || opened.mode !== before.mode) {
      fail('identity initialization marker changed during validation')
    }
    contents = readFileSync(fd, 'utf8')
    const after = fstatSync(fd)
    const atPath = lstatSync(markerPath)
    if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        after.uid !== before.uid || after.nlink !== before.nlink || after.mode !== before.mode ||
        atPath.dev !== before.dev || atPath.ino !== before.ino || atPath.size !== before.size || atPath.mtimeMs !== before.mtimeMs ||
        atPath.uid !== before.uid || atPath.nlink !== before.nlink || atPath.mode !== before.mode) {
      fail('identity initialization marker changed during validation')
    }
  } finally { closeSync(fd) }
  let marker
  try { marker = JSON.parse(contents) } catch { fail('identity initialization marker JSON is invalid') }
  if (marker === null || typeof marker !== 'object' || Array.isArray(marker) ||
      Object.keys(marker).sort().join(',') !== 'createdAt,operation,schemaVersion' ||
      marker.schemaVersion !== 1 || marker.operation !== 'first-initialization' ||
      typeof marker.createdAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(marker.createdAt) ||
      !Number.isFinite(Date.parse(marker.createdAt)) || new Date(marker.createdAt).toISOString() !== marker.createdAt) {
    fail('identity initialization marker metadata is invalid')
  }
  if (contents !== `${JSON.stringify({ schemaVersion: 1, operation: 'first-initialization', createdAt: marker.createdAt })}\n`) {
    fail('identity initialization marker encoding is invalid')
  }
  return { path: markerPath, ...marker }
}

/** Read-only production check. Bootstrap is separate; this function never creates a database. */
export function inspectFeishuIdentityStorage({ enabled, passauthSqlitePath, sqlitePath, expectedUid = process.getuid?.() } = {}) {
  if (typeof enabled !== 'boolean') fail('enabled must be a boolean')
  const passauthPath = absolutePath(passauthSqlitePath, 'PassAuth SQLite path')
  const expectedPath = join(dirname(passauthPath), filename)
  const markerPath = join(dirname(passauthPath), markerFilename)
  if (passauthPath === expectedPath) fail('PassAuth and identity databases must have distinct paths')
  if (sqlitePath !== undefined && absolutePath(sqlitePath, 'identity SQLite path') !== expectedPath) fail('identity SQLite path must match the fixed sidecar path')
  if (enabled && sqlitePath === undefined) fail('enabled identity storage requires an explicit SQLite path')
  if (!Number.isSafeInteger(expectedUid) || expectedUid < 0) fail('expected owner UID is invalid')

  const parent = inspectComponents(dirname(expectedPath))
  if (!parent.isDirectory() || (parent.uid !== expectedUid && parent.uid !== 0) || (parent.mode & 0o022) !== 0) {
    fail('identity SQLite parent directory has unsafe owner or permissions')
  }
  inspectComponents(passauthPath, true)
  const markerInfo = inspectComponents(markerPath, true)
  if (markerInfo) verifyFeishuIdentityInitializationMarker({ path: markerPath, expectedUid })
  const info = inspectComponents(expectedPath, true)
  if (!info) {
    if (markerInfo) fail('identity initialization marker exists but SQLite is missing; recover the original store')
    if (enabled) fail('identity SQLite is missing; use the separate bootstrap procedure')
    return { path: expectedPath, state: 'disabled-uninitialized' }
  }
  if (!markerInfo) fail('identity SQLite exists without its first-initialization marker')
  if (!info.isFile()) fail('identity SQLite must be a regular file')
  if (info.nlink !== 1) fail('identity SQLite must have exactly one hard link')
  if (info.uid !== expectedUid) fail('identity SQLite owner UID does not match the service UID')
  if ((info.mode & 0o7777) !== 0o600) fail('identity SQLite permissions must be exactly 0600')
  if (info.size === 0) fail('identity SQLite database is empty')
  verifyFeishuIdentityDatabase(expectedPath)
  return { path: expectedPath, state: enabled ? 'enabled-existing' : 'disabled-existing' }
}
