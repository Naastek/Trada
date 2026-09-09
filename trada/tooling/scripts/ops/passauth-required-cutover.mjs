#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

import { createRequiredCutoverPlan } from '../../../../backend/apps/platform/dist-server/server/migration/requiredCutover.js'
import {
  assertDistinctStableRegularFiles,
  pathEntryExistsNoFollow,
  readPrivateRegularFileStable,
  securePrivateDirectory,
  securePrivateRegularFile,
  verifyStokaPostgresPlainDumpFile,
  withStablePrivateRegularFile,
  writePrivateFileAtomic,
} from './backup-integrity.mjs'

const CONFIRMATION_TEXT = '确认迁移'
const CHECKPOINT_FILE = 'passauth-required-cutover-checkpoints.json'
const CHECKPOINT_SCHEMA_VERSION = 2
const BACKUP_MANIFEST_FILE = 'backup-manifest.json'
const BACKUP_MANIFEST_SCHEMA_VERSION = 2
const BACKUP_ARTIFACT_SPECS = {
  passauth: {
    databaseIdentity: 'passauth',
    filename: 'passauth.sqlite',
    requiredTable: 'shared_accounts',
    source: 'passauth-sqlite',
  },
  formdesk: {
    databaseIdentity: 'formdesk',
    filename: 'formdesk.sqlite',
    requiredTable: 'users',
    source: 'formdesk-sqlite',
  },
  stoka: {
    databaseIdentity: 'stoka',
    filename: 'stoka.sql',
    source: 'stoka-postgres',
  },
}

function usage() {
  console.error(`Usage:
  node trada/tooling/scripts/ops/passauth-required-cutover.mjs dry-run
  node trada/tooling/scripts/ops/passauth-required-cutover.mjs manifest --backup-dir <backup-dir>
  node trada/tooling/scripts/ops/passauth-required-cutover.mjs apply --confirmation 确认迁移 --backup-dir <backup-dir>

Environment:
  PLATFORM_SQLITE_PATH     required; read from the shared server information directory
  FORMDESK_SQLITE_PATH     required; read from the shared server information directory
  STOKA_COMPOSE_DIR        required; read from the shared server information directory
  PRIMARY_ADMIN_USERNAME   default junyu
  LEGACY_ADMIN_USERNAME    default admin`)
}

function requiredEnv(name) {
  const value = process.env[name]?.trim()

  if (!value) {
    throw new Error(`${name} is required; read it from /Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md or related Trada env files`)
  }

  return value
}

function parseArgs(argv) {
  const [mode, ...rest] = argv
  const options = {}

  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index]
    const value = rest[index + 1]

    if (!key?.startsWith('--') || value == null) {
      usage()
      process.exit(2)
    }

    options[key.slice(2)] = value
  }

  if (!['dry-run', 'manifest', 'apply'].includes(mode)) {
    usage()
    process.exit(2)
  }

  return { mode, options }
}

function nowIso() {
  return new Date().toISOString()
}

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function readSqliteRows(sqlitePath, sql) {
  const db = new DatabaseSync(sqlitePath, { readOnly: true })
  try {
    return db.prepare(sql).all()
  } finally {
    db.close()
  }
}

function stokaPsql(composeDir, sql) {
  return execFileSync(
    'bash',
    [
      '-lc',
      'sudo docker compose --env-file .env exec -T postgres psql -v ON_ERROR_STOP=1 -U stoka -d stoka -t -A',
    ],
    {
      cwd: composeDir,
      input: sql,
      encoding: 'utf8',
    },
  )
}

function readStokaUsers(composeDir) {
  const sql = `
select coalesce(json_agg(row_to_json(source_rows)), '[]'::json)
from (
  select id, username, password_hash as "passwordHash", status, auth_user_id as "authUserId"
  from users
  order by username
) source_rows;
`
  const output = stokaPsql(composeDir, sql).trim()

  return JSON.parse(output || '[]')
}

function summarizePlan(plan) {
  return {
    accountsToUpsert: plan.accountsToUpsert.map((account) => ({
      username: account.username,
      status: account.status,
      isPlatformAdmin: account.isPlatformAdmin,
      sources: account.sources,
    })),
    platformAccountsToDisable: plan.platformAccountsToDisable,
    profileLinks: plan.profileLinks,
    moduleGrants: plan.moduleGrants,
    passwordConflicts: plan.passwordConflicts,
  }
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value)
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Cannot digest non-finite JSON numbers')
    }
    return JSON.stringify(value)
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }

  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort((left, right) => left.localeCompare(right))
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`
  }

  throw new Error('Cannot digest a non-JSON cutover value')
}

function digestJson(context, value) {
  return sha256Buffer(Buffer.from(`${context}\0${canonicalJson(value)}`, 'utf8'))
}

function verifySqliteBackup(filePath, label, databaseIdentity, requiredTable) {
  return withStablePrivateRegularFile(filePath, ({ descriptor, identity }) => {
    const contents = readFileSync(descriptor)
    const sizeBytes = Number(identity.size)
    if (sizeBytes <= 0 || contents.length !== sizeBytes) {
      throw new Error(`${label} backup is empty or invalid`)
    }

    let db
    let quickCheck
    try {
      db = new DatabaseSync(filePath, { readOnly: true })
      const result = db.prepare('pragma quick_check').get()
      quickCheck = String(Object.values(result ?? {})[0] ?? '')
      const identityTable = db
        .prepare("select name from sqlite_master where type = 'table' and name = ?")
        .get(requiredTable)
      if (identityTable?.name !== requiredTable) {
        throw new Error(`expected ${databaseIdentity} schema table ${requiredTable}`)
      }
    } catch (error) {
      throw new Error(`${label} backup is invalid: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      db?.close()
    }

    if (quickCheck !== 'ok') {
      throw new Error(`${label} backup failed SQLite quick_check: ${quickCheck || 'unknown'}`)
    }

    return {
      databaseIdentity,
      format: 'sqlite3',
      path: filePath,
      schemaIdentity: requiredTable,
      sizeBytes,
      sha256: sha256Buffer(contents),
      quickCheck,
    }
  }, { label: `${label} backup` })
}

function verifyStokaBackup(filePath) {
  return verifyStokaPostgresPlainDumpFile(filePath)
}

function normalizeBackupDir(backupDirInput, { secureFiles = true } = {}) {
  const backupDir = backupDirInput?.trim()
  if (!backupDir || !pathEntryExistsNoFollow(backupDir)) {
    throw new Error('--backup-dir must point to an existing backup directory')
  }
  securePrivateDirectory(backupDir, { label: 'Backup directory' })
  if (secureFiles) {
    for (const filename of [
      ...Object.values(BACKUP_ARTIFACT_SPECS).map((spec) => spec.filename),
      BACKUP_MANIFEST_FILE,
      CHECKPOINT_FILE,
    ]) {
      const filePath = path.join(backupDir, filename)
      if (pathEntryExistsNoFollow(filePath)) {
        securePrivateRegularFile(filePath, { label: `Backup file ${filename}` })
      }
    }
  }
  return backupDir
}

function inspectCutoverBackups(backupDir) {
  const paths = Object.fromEntries(
    Object.entries(BACKUP_ARTIFACT_SPECS).map(([key, spec]) => [key, path.join(backupDir, spec.filename)]),
  )
  const missing = Object.values(paths)
    .filter((file) => !pathEntryExistsNoFollow(file))
    .map((file) => path.basename(file))
  if (missing.length > 0) {
    throw new Error(`Backup directory is missing: ${missing.join(', ')}`)
  }

  return {
    passauth: verifySqliteBackup(
      paths.passauth,
      BACKUP_ARTIFACT_SPECS.passauth.filename,
      BACKUP_ARTIFACT_SPECS.passauth.databaseIdentity,
      BACKUP_ARTIFACT_SPECS.passauth.requiredTable,
    ),
    formdesk: verifySqliteBackup(
      paths.formdesk,
      BACKUP_ARTIFACT_SPECS.formdesk.filename,
      BACKUP_ARTIFACT_SPECS.formdesk.databaseIdentity,
      BACKUP_ARTIFACT_SPECS.formdesk.requiredTable,
    ),
    stoka: verifyStokaBackup(paths.stoka),
  }
}

export function createCutoverBackupManifest(backupDirInput) {
  const backupDir = normalizeBackupDir(backupDirInput)
  const verification = inspectCutoverBackups(backupDir)
  const manifest = {
    schemaVersion: BACKUP_MANIFEST_SCHEMA_VERSION,
    artifacts: Object.fromEntries(
      Object.entries(BACKUP_ARTIFACT_SPECS).map(([key, spec]) => [
        key,
        {
          databaseIdentity: spec.databaseIdentity,
          filename: spec.filename,
          format: verification[key].format,
          sha256: verification[key].sha256,
          schemaIdentity: verification[key].schemaIdentity,
          sizeBytes: verification[key].sizeBytes,
          source: spec.source,
          ...(key === 'stoka'
            ? {
                copyBlockCount: verification[key].copyBlockCount,
                criticalTables: verification[key].criticalTables,
                dumpedFromVersion: verification[key].dumpedFromVersion,
                pgDumpVersion: verification[key].pgDumpVersion,
              }
            : {}),
        },
      ]),
    ),
  }

  writePrivateFileAtomic(
    path.join(backupDir, BACKUP_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    { overwrite: true },
  )
  return manifest
}

function readBackupManifest(manifestPath) {
  try {
    return JSON.parse(readPrivateRegularFileStable(
      manifestPath,
      { label: 'Backup manifest' },
    ).toString('utf8'))
  } catch (error) {
    throw new Error(`Backup manifest is invalid: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function assertManifestMatchesVerification(manifest, verification) {
  if (manifest?.schemaVersion !== BACKUP_MANIFEST_SCHEMA_VERSION) {
    throw new Error(`Backup manifest schemaVersion must be ${BACKUP_MANIFEST_SCHEMA_VERSION}`)
  }

  for (const [key, spec] of Object.entries(BACKUP_ARTIFACT_SPECS)) {
    const entry = manifest?.artifacts?.[key]
    if (!entry || typeof entry !== 'object') {
      throw new Error(`Backup manifest is missing the ${key} artifact entry`)
    }
    if (entry.filename !== spec.filename) {
      throw new Error(`Backup manifest filename mismatch for ${key}`)
    }
    if (entry.source !== spec.source || entry.databaseIdentity !== spec.databaseIdentity) {
      throw new Error(`Backup manifest database identity mismatch for ${key}`)
    }
    if (entry.format !== verification[key].format || entry.schemaIdentity !== verification[key].schemaIdentity) {
      throw new Error(`Backup manifest format or schema identity mismatch for ${key}`)
    }
    if (entry.sizeBytes !== verification[key].sizeBytes) {
      throw new Error(`Backup manifest size mismatch for ${key}`)
    }
    if (entry.sha256 !== verification[key].sha256) {
      throw new Error(`Backup manifest SHA-256 mismatch for ${key}`)
    }
    if (key === 'stoka') {
      if (
        entry.dumpedFromVersion !== verification[key].dumpedFromVersion
        || entry.pgDumpVersion !== verification[key].pgDumpVersion
        || entry.copyBlockCount !== verification[key].copyBlockCount
        || JSON.stringify(entry.criticalTables) !== JSON.stringify(verification[key].criticalTables)
      ) {
        throw new Error('Backup manifest Stoka schema metadata mismatch')
      }
    }
  }
}

export function validateCutoverBackups(backupDirInput) {
  const backupDir = normalizeBackupDir(backupDirInput)

  const manifestPath = path.join(backupDir, BACKUP_MANIFEST_FILE)
  if (!pathEntryExistsNoFollow(manifestPath)) {
    throw new Error(`Backup directory is missing ${BACKUP_MANIFEST_FILE}`)
  }
  const manifest = readBackupManifest(manifestPath)
  const verification = inspectCutoverBackups(backupDir)
  assertManifestMatchesVerification(manifest, verification)
  return verification
}

function readValidatedBackupManifest(backupDirInput) {
  const backupDir = normalizeBackupDir(backupDirInput)
  const manifestPath = path.join(backupDir, BACKUP_MANIFEST_FILE)

  if (!pathEntryExistsNoFollow(manifestPath)) {
    throw new Error(`Backup directory is missing ${BACKUP_MANIFEST_FILE}`)
  }

  const manifest = readBackupManifest(manifestPath)
  const verification = inspectCutoverBackups(backupDir)
  assertManifestMatchesVerification(manifest, verification)
  return manifest
}

function cutoverCheckpointPath(backupDir) {
  return path.join(backupDir, CHECKPOINT_FILE)
}

function checkpointIdentity(plan, backupManifest) {
  return {
    planDigest: digestJson('trada-passauth-required-cutover-plan-v1', plan),
    backupManifestSchemaVersion: backupManifest.schemaVersion,
    backupManifestDigest: digestJson('trada-passauth-required-cutover-backup-manifest-v1', backupManifest),
  }
}

function emptyCheckpoint(identity) {
  return {
    schemaVersion: CHECKPOINT_SCHEMA_VERSION,
    ...identity,
    phases: {
      platform: false,
      formdesk: false,
      stoka: false,
    },
  }
}

function assertExactObjectKeys(value, expectedKeys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }

  const actualKeys = Object.keys(value).sort()
  const sortedExpectedKeys = [...expectedKeys].sort()
  if (JSON.stringify(actualKeys) !== JSON.stringify(sortedExpectedKeys)) {
    throw new Error(`${label} has an incompatible shape`)
  }
}

function readCutoverCheckpoint(backupDir, identity) {
  const checkpointPath = cutoverCheckpointPath(backupDir)

  if (!pathEntryExistsNoFollow(checkpointPath)) {
    return emptyCheckpoint(identity)
  }

  let parsed
  try {
    parsed = JSON.parse(readPrivateRegularFileStable(
      checkpointPath,
      { label: 'Cutover checkpoint' },
    ).toString('utf8'))
  } catch (error) {
    throw new Error(`Cutover checkpoint is invalid: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (parsed?.schemaVersion !== CHECKPOINT_SCHEMA_VERSION) {
    throw new Error(
      `Cutover checkpoint is legacy or incompatible; schemaVersion must be ${CHECKPOINT_SCHEMA_VERSION}`,
    )
  }

  assertExactObjectKeys(
    parsed,
    ['schemaVersion', 'planDigest', 'backupManifestSchemaVersion', 'backupManifestDigest', 'phases'],
    'Cutover checkpoint',
  )
  assertExactObjectKeys(parsed.phases, ['platform', 'formdesk', 'stoka'], 'Cutover checkpoint phases')

  const digestPattern = /^[a-f0-9]{64}$/
  if (!digestPattern.test(parsed.planDigest) || !digestPattern.test(parsed.backupManifestDigest)) {
    throw new Error('Cutover checkpoint digests are invalid')
  }
  if (
    typeof parsed.phases.platform !== 'boolean'
    || typeof parsed.phases.formdesk !== 'boolean'
    || typeof parsed.phases.stoka !== 'boolean'
  ) {
    throw new Error('Cutover checkpoint phase values must be booleans')
  }
  if (parsed.phases.formdesk && !parsed.phases.platform) {
    throw new Error('Cutover checkpoint phases are incompatible: FormDesk requires Platform')
  }
  if (parsed.phases.stoka && (!parsed.phases.platform || !parsed.phases.formdesk)) {
    throw new Error('Cutover checkpoint phases are incompatible: Stoka requires Platform and FormDesk')
  }
  if (parsed.planDigest !== identity.planDigest) {
    throw new Error('Cutover checkpoint does not match the validated cutover plan')
  }
  if (
    parsed.backupManifestSchemaVersion !== identity.backupManifestSchemaVersion
    || parsed.backupManifestDigest !== identity.backupManifestDigest
  ) {
    throw new Error('Cutover checkpoint does not match the validated backup manifest')
  }

  return parsed
}

export function writeCutoverCheckpointAtomic(
  backupDir,
  checkpoint,
  { renameSyncFn, fsyncDirectoryFn } = {},
) {
  return writePrivateFileAtomic(
    cutoverCheckpointPath(backupDir),
    `${JSON.stringify(checkpoint, null, 2)}\n`,
    { overwrite: true, renameSyncFn, fsyncDirectoryFn },
  )
}

function markCutoverPhase(backupDir, checkpoint, phase) {
  const next = {
    ...checkpoint,
    phases: {
      ...checkpoint.phases,
      [phase]: true,
    },
  }
  writeCutoverCheckpointAtomic(backupDir, next)
  return next
}

function assertPlanPreconditions(plan) {
  if (plan.passwordConflicts.length > 0) {
    const usernames = plan.passwordConflicts.map((conflict) => conflict.username).join(', ')
    throw new Error(`Password conflicts must be resolved before apply: ${usernames}`)
  }

  const invalidAccount = plan.accountsToUpsert.find((account) => !account.username || !account.passwordHash)
  if (invalidAccount) {
    throw new Error(`Cutover account plan is incomplete: ${invalidAccount.username || '<missing username>'}`)
  }
}

function readFormdeskUserRefs(formdeskSqlitePath) {
  return readSqliteRows(formdeskSqlitePath, 'select id, username from users order by username')
}

function assertLinkedProfilesExist(plan, formdeskUsers, stokaUsers) {
  const formdeskById = new Map(formdeskUsers.map((user) => [user.id, user]))
  const stokaById = new Map(stokaUsers.map((user) => [user.id, user]))

  for (const link of plan.profileLinks) {
    if (link.module === 'formdesk') {
      const user = formdeskById.get(link.profileId)
      if (!user || user.username !== link.username) {
        throw new Error(`FormDesk profile missing before cutover apply: ${link.username}`)
      }
    }

    if (link.module === 'stoka') {
      const user = stokaById.get(link.profileId)
      if (!user || user.username !== link.username) {
        throw new Error(`Stoka profile missing before cutover apply: ${link.username}`)
      }
      if (user.status != null && user.status !== 'active') {
        throw new Error(`Stoka profile is not active before cutover apply: ${link.username}`)
      }
    }
  }
}

function assertActivePlatformAdmin(db, message) {
  const activeAdmins = db
    .prepare("select count(*) as count from shared_accounts where status = 'active' and is_platform_admin = 1")
    .get().count

  if (Number(activeAdmins) < 1) {
    throw new Error(message)
  }
}

function assertPlatformPhasePostconditions(plan, platformSqlitePath) {
  const db = new DatabaseSync(platformSqlitePath, { readOnly: true })
  const usernameToAccountId = new Map()

  try {
    for (const account of plan.accountsToUpsert) {
      const row = db.prepare(
        `select id,
                password_hash as passwordHash,
                status,
                is_platform_admin as isPlatformAdmin
         from shared_accounts
         where username = ?`,
      ).get(account.username)

      if (!row?.id) {
        throw new Error(`Platform checkpoint drift: intended account is missing for ${account.username}`)
      }
      if (row.passwordHash !== account.passwordHash) {
        throw new Error(`Platform checkpoint drift: password hash changed for ${account.username}`)
      }
      if (row.status !== account.status) {
        throw new Error(`Platform checkpoint drift: status changed for ${account.username}`)
      }
      if (Number(row.isPlatformAdmin) !== (account.isPlatformAdmin ? 1 : 0)) {
        throw new Error(`Platform checkpoint drift: administrator flag changed for ${account.username}`)
      }

      usernameToAccountId.set(account.username, row.id)
    }

    for (const username of plan.platformAccountsToDisable) {
      const row = db.prepare(
        `select id, status, is_platform_admin as isPlatformAdmin
         from shared_accounts
         where username = ?`,
      ).get(username)

      if (!row?.id) {
        throw new Error(`Platform checkpoint drift: disabled account is missing for ${username}`)
      }
      if (row.status !== 'disabled' || Number(row.isPlatformAdmin) !== 0) {
        throw new Error(`Platform checkpoint drift: disabled account state changed for ${username}`)
      }

      const unrevokedSessions = db
        .prepare('select count(*) as count from shared_sessions where account_id = ? and revoked_at is null')
        .get(row.id).count
      if (Number(unrevokedSessions) !== 0) {
        throw new Error(`Platform checkpoint drift: disabled account has unrevoked sessions for ${username}`)
      }
    }

    for (const grant of plan.moduleGrants) {
      const accountId = usernameToAccountId.get(grant.username)
      if (!accountId) {
        throw new Error(`Platform checkpoint drift: grant account is missing for ${grant.username}`)
      }

      const row = db.prepare(
        'select enabled from module_grants where account_id = ? and module_key = ?',
      ).get(accountId, grant.moduleKey)
      if (!row || Number(row.enabled) !== (grant.enabled ? 1 : 0)) {
        throw new Error(
          `Platform checkpoint drift: ${grant.moduleKey} grant changed for ${grant.username}`,
        )
      }
    }

    assertActivePlatformAdmin(
      db,
      'Platform checkpoint drift: PassAuth has no active platform admin',
    )
  } finally {
    db.close()
  }

  return usernameToAccountId
}

function assertFormDeskPhasePostconditions(plan, usernameToAccountId, formdeskSqlitePath) {
  const db = new DatabaseSync(formdeskSqlitePath, { readOnly: true })
  const links = plan.profileLinks.filter((link) => link.module === 'formdesk')
  const expectedProfileIdsByAccountId = new Map()

  try {
    for (const link of links) {
      const accountId = usernameToAccountId.get(link.username)
      if (!accountId) {
        throw new Error(`FormDesk checkpoint drift: Platform account is missing for ${link.username}`)
      }

      const row = db.prepare(
        'select id, username, auth_user_id as authUserId from users where id = ?',
      ).get(link.profileId)
      if (row?.username !== link.username || row?.authUserId !== accountId) {
        throw new Error(`FormDesk checkpoint drift: profile link changed for ${link.username}`)
      }

      const expectedIds = expectedProfileIdsByAccountId.get(accountId) ?? []
      expectedIds.push(link.profileId)
      expectedProfileIdsByAccountId.set(accountId, expectedIds)
    }

    for (const [accountId, expectedIds] of expectedProfileIdsByAccountId) {
      const actualIds = db
        .prepare('select id from users where auth_user_id = ? order by id')
        .all(accountId)
        .map((row) => row.id)
      const sortedExpectedIds = [...expectedIds].sort((left, right) => left.localeCompare(right))
      if (JSON.stringify(actualIds) !== JSON.stringify(sortedExpectedIds)) {
        throw new Error('FormDesk checkpoint drift: an auth account is linked to unexpected profiles')
      }
    }
  } finally {
    db.close()
  }
}

function assertStokaPhasePostconditions(plan, usernameToAccountId, stokaUsers) {
  const usersById = new Map(stokaUsers.map((user) => [user.id, user]))
  const links = plan.profileLinks.filter((link) => link.module === 'stoka')
  const expectedProfileIdsByAccountId = new Map()

  for (const link of links) {
    const accountId = usernameToAccountId.get(link.username)
    if (!accountId) {
      throw new Error(`Stoka checkpoint drift: Platform account is missing for ${link.username}`)
    }

    const user = usersById.get(link.profileId)
    if (
      user?.username !== link.username
      || user?.status !== 'active'
      || user?.authUserId !== accountId
    ) {
      throw new Error(`Stoka checkpoint drift: profile link or status changed for ${link.username}`)
    }

    const expectedIds = expectedProfileIdsByAccountId.get(accountId) ?? []
    expectedIds.push(link.profileId)
    expectedProfileIdsByAccountId.set(accountId, expectedIds)
  }

  for (const [accountId, expectedIds] of expectedProfileIdsByAccountId) {
    const actualIds = stokaUsers
      .filter((user) => user.authUserId === accountId)
      .map((user) => user.id)
      .sort((left, right) => left.localeCompare(right))
    const sortedExpectedIds = [...expectedIds].sort((left, right) => left.localeCompare(right))
    if (JSON.stringify(actualIds) !== JSON.stringify(sortedExpectedIds)) {
      throw new Error('Stoka checkpoint drift: an auth account is linked to unexpected profiles')
    }
  }
}

function applyPlatform(plan, platformSqlitePath) {
  const db = new DatabaseSync(platformSqlitePath)
  const usernameToAccountId = new Map()
  const timestamp = nowIso()

  try {
    db.exec('begin immediate')

    for (const account of plan.accountsToUpsert) {
      const existing = db.prepare('select id from shared_accounts where username = ?').get(account.username)
      const accountId = existing?.id ?? `auth-user-${randomUUID()}`

      if (existing) {
        db.prepare(
          `update shared_accounts
           set password_hash = ?,
               status = ?,
               is_platform_admin = ?,
               updated_at = ?
           where id = ?`,
        ).run(account.passwordHash, account.status, account.isPlatformAdmin ? 1 : 0, timestamp, accountId)
      } else {
        db.prepare(
          `insert into shared_accounts (
            id, username, password_hash, status, is_platform_admin, created_at, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          accountId,
          account.username,
          account.passwordHash,
          account.status,
          account.isPlatformAdmin ? 1 : 0,
          timestamp,
          timestamp,
        )
      }

      usernameToAccountId.set(account.username, accountId)
    }

    for (const username of plan.platformAccountsToDisable) {
      const existing = db.prepare('select id from shared_accounts where username = ?').get(username)

      if (!existing) continue

      db.prepare(
        `update shared_accounts
         set status = 'disabled',
             is_platform_admin = 0,
             updated_at = ?
         where id = ?`,
      ).run(timestamp, existing.id)
      db.prepare(
        `update shared_sessions
         set revoked_at = ?
         where account_id = ? and revoked_at is null`,
      ).run(timestamp, existing.id)
    }

    for (const grant of plan.moduleGrants) {
      const accountId = usernameToAccountId.get(grant.username)

      if (!accountId) continue

      db.prepare(
        `insert into module_grants (
          account_id, module_key, enabled, created_at, updated_at
        ) values (?, ?, ?, ?, ?)
        on conflict(account_id, module_key) do update set
          enabled = excluded.enabled,
          updated_at = excluded.updated_at`,
      ).run(accountId, grant.moduleKey, grant.enabled ? 1 : 0, timestamp, timestamp)
    }

    assertActivePlatformAdmin(db, 'Cutover would leave PassAuth without an active platform admin')

    db.exec('commit')
    return usernameToAccountId
  } catch (error) {
    db.exec('rollback')
    throw error
  } finally {
    db.close()
  }
}

function applyFormDeskLinks(plan, usernameToAccountId, formdeskSqlitePath) {
  const db = new DatabaseSync(formdeskSqlitePath)
  const formdeskLinks = plan.profileLinks.filter((link) => link.module === 'formdesk')
  const accountIds = [...new Set(formdeskLinks.map((link) => usernameToAccountId.get(link.username)).filter(Boolean))]
  const usernames = [...new Set(formdeskLinks.map((link) => link.username))]

  try {
    db.exec('begin immediate')

    for (const accountId of accountIds) {
      db.prepare('update users set auth_user_id = null where auth_user_id = ?').run(accountId)
    }

    for (const username of usernames) {
      db.prepare('update users set auth_user_id = null where username = ?').run(username)
    }

    for (const link of formdeskLinks) {
      db.prepare('update users set auth_user_id = ? where id = ? and username = ?').run(
        usernameToAccountId.get(link.username),
        link.profileId,
        link.username,
      )
    }

    db.exec('commit')
  } catch (error) {
    db.exec('rollback')
    throw error
  } finally {
    db.close()
  }
}

function applyStokaLinks(plan, usernameToAccountId, composeDir) {
  const stokaLinks = plan.profileLinks.filter((link) => link.module === 'stoka')

  if (stokaLinks.length === 0) return

  const accountIds = [...new Set(stokaLinks.map((link) => usernameToAccountId.get(link.username)).filter(Boolean))]
  const usernames = [...new Set(stokaLinks.map((link) => link.username))]
  const values = stokaLinks
    .map((link) => `(${sqlString(link.username)}, ${sqlString(usernameToAccountId.get(link.username))})`)
    .join(',\n')
  const sql = `
begin;
update users
set auth_user_id = null
where auth_user_id in (${accountIds.map(sqlString).join(', ')})
   or username in (${usernames.map(sqlString).join(', ')});

with mapped(username, auth_user_id) as (
  values
  ${values}
)
update users
set auth_user_id = mapped.auth_user_id
from mapped
where users.username = mapped.username;
commit;
`

  stokaPsql(composeDir, sql)
}

export function applyRequiredCutoverPlan({
  plan,
  platformSqlitePath,
  formdeskSqlitePath,
  stokaComposeDir,
  backupDir,
  stokaUsers,
  applyStokaLinksFn = applyStokaLinks,
  readStokaUsersFn,
}) {
  assertPlanPreconditions(plan)
  const stableBackupDir = normalizeBackupDir(backupDir, { secureFiles: false })
  assertDistinctStableRegularFiles(
    platformSqlitePath,
    path.join(stableBackupDir, BACKUP_ARTIFACT_SPECS.passauth.filename),
    { firstLabel: 'PassAuth live SQLite', secondLabel: 'PassAuth backup SQLite' },
  )
  assertDistinctStableRegularFiles(
    formdeskSqlitePath,
    path.join(stableBackupDir, BACKUP_ARTIFACT_SPECS.formdesk.filename),
    { firstLabel: 'FormDesk live SQLite', secondLabel: 'FormDesk backup SQLite' },
  )
  const backupManifest = readValidatedBackupManifest(backupDir)
  const identity = checkpointIdentity(plan, backupManifest)
  const loadCurrentStokaUsers = readStokaUsersFn
    ?? (applyStokaLinksFn === applyStokaLinks
      ? () => readStokaUsers(stokaComposeDir)
      : () => stokaUsers ?? readStokaUsers(stokaComposeDir))
  const formdeskUsers = readFormdeskUserRefs(formdeskSqlitePath)
  const resolvedStokaUsers = stokaUsers ?? loadCurrentStokaUsers()
  assertLinkedProfilesExist(plan, formdeskUsers, resolvedStokaUsers)

  let checkpoint = readCutoverCheckpoint(backupDir, identity)
  const resumedFromCheckpoint = Object.values(checkpoint.phases).some(Boolean)
  let usernameToAccountId

  if (checkpoint.phases.platform) {
    usernameToAccountId = assertPlatformPhasePostconditions(plan, platformSqlitePath)
  } else {
    applyPlatform(plan, platformSqlitePath)
    usernameToAccountId = assertPlatformPhasePostconditions(plan, platformSqlitePath)
    checkpoint = markCutoverPhase(backupDir, checkpoint, 'platform')
  }

  if (checkpoint.phases.formdesk) {
    assertFormDeskPhasePostconditions(plan, usernameToAccountId, formdeskSqlitePath)
  } else {
    applyFormDeskLinks(plan, usernameToAccountId, formdeskSqlitePath)
    assertFormDeskPhasePostconditions(plan, usernameToAccountId, formdeskSqlitePath)
    checkpoint = markCutoverPhase(backupDir, checkpoint, 'formdesk')
  }

  if (checkpoint.phases.stoka) {
    assertStokaPhasePostconditions(plan, usernameToAccountId, loadCurrentStokaUsers())
  } else {
    applyStokaLinksFn(plan, usernameToAccountId, stokaComposeDir)
    assertStokaPhasePostconditions(plan, usernameToAccountId, loadCurrentStokaUsers())
    checkpoint = markCutoverPhase(backupDir, checkpoint, 'stoka')
  }

  return {
    applied: true,
    resumedFromCheckpoint,
    checkpointPath: cutoverCheckpointPath(backupDir),
    phases: checkpoint.phases,
  }
}

function main() {
  const { mode, options } = parseArgs(process.argv.slice(2))

  if (mode === 'manifest') {
    const manifest = createCutoverBackupManifest(options['backup-dir'])
    console.log(JSON.stringify({ mode, manifest }, null, 2))
    return
  }

  const platformSqlitePath = requiredEnv('PLATFORM_SQLITE_PATH')
  const formdeskSqlitePath = requiredEnv('FORMDESK_SQLITE_PATH')
  const stokaComposeDir = requiredEnv('STOKA_COMPOSE_DIR')
  const primaryAdminUsername = process.env.PRIMARY_ADMIN_USERNAME || 'junyu'
  const legacyAdminUsername = process.env.LEGACY_ADMIN_USERNAME || 'admin'

  const existingPlatformAccounts = readSqliteRows(
    platformSqlitePath,
    'select id, username, password_hash as passwordHash from shared_accounts order by username',
  )
  const formdeskUsers = readSqliteRows(
    formdeskSqlitePath,
    'select id, username, password_hash as passwordHash from users order by username',
  )
  const stokaUsers = readStokaUsers(stokaComposeDir)
  const plan = createRequiredCutoverPlan({
    primaryAdminUsername,
    legacyAdminUsername,
    existingPlatformAccounts,
    formdeskUsers,
    stokaUsers,
  })

  if (mode === 'dry-run') {
    console.log(JSON.stringify({ mode, ...summarizePlan(plan) }, null, 2))
    return
  }

  if (options.confirmation !== CONFIRMATION_TEXT) {
    throw new Error(`--confirmation must be exactly ${CONFIRMATION_TEXT}`)
  }

  const applyResult = applyRequiredCutoverPlan({
    plan,
    platformSqlitePath,
    formdeskSqlitePath,
    stokaComposeDir,
    backupDir: options['backup-dir'],
    stokaUsers,
  })

  console.log(JSON.stringify({ mode, ...applyResult, ...summarizePlan(plan) }, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
