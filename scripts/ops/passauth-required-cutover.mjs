#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

import { createRequiredCutoverPlan } from '../../backend/apps/platform/dist-server/server/migration/requiredCutover.js'

const CONFIRMATION_TEXT = '确认迁移'
const CHECKPOINT_FILE = 'passauth-required-cutover-checkpoints.json'

function usage() {
  console.error(`Usage:
  node scripts/ops/passauth-required-cutover.mjs dry-run
  node scripts/ops/passauth-required-cutover.mjs apply --confirmation 确认迁移 --backup-dir <backup-dir>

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

  if (mode !== 'dry-run' && mode !== 'apply') {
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
  select id, username, password_hash as "passwordHash", status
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

function assertBackupInputs(options) {
  const backupDir = options['backup-dir']?.trim()

  if (!backupDir || !existsSync(backupDir)) {
    throw new Error('--backup-dir must point to an existing backup directory')
  }

  const requiredFiles = ['formdesk.sqlite', 'stoka.sql', 'passauth.sqlite']
  const missing = requiredFiles.filter((file) => !existsSync(`${backupDir}/${file}`))

  if (missing.length > 0) {
    throw new Error(`Backup directory is missing: ${missing.join(', ')}`)
  }
}

function cutoverCheckpointPath(backupDir) {
  return path.join(backupDir, CHECKPOINT_FILE)
}

function emptyCheckpoint() {
  return {
    schemaVersion: 1,
    phases: {
      platform: false,
      formdesk: false,
      stoka: false,
    },
  }
}

function readCutoverCheckpoint(backupDir) {
  const checkpointPath = cutoverCheckpointPath(backupDir)

  if (!existsSync(checkpointPath)) {
    return emptyCheckpoint()
  }

  const parsed = JSON.parse(readFileSync(checkpointPath, 'utf8'))
  return {
    schemaVersion: 1,
    phases: {
      platform: parsed?.phases?.platform === true,
      formdesk: parsed?.phases?.formdesk === true,
      stoka: parsed?.phases?.stoka === true,
    },
  }
}

function writeCutoverCheckpoint(backupDir, checkpoint) {
  mkdirSync(backupDir, { recursive: true })
  writeFileSync(cutoverCheckpointPath(backupDir), `${JSON.stringify(checkpoint, null, 2)}\n`)
}

function markCutoverPhase(backupDir, checkpoint, phase) {
  const next = {
    ...checkpoint,
    phases: {
      ...checkpoint.phases,
      [phase]: true,
    },
  }
  writeCutoverCheckpoint(backupDir, next)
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
    }
  }
}

function readPlatformAccountIds(plan, platformSqlitePath) {
  const usernames = [
    ...new Set([
      ...plan.accountsToUpsert.map((account) => account.username),
      ...plan.moduleGrants.map((grant) => grant.username),
      ...plan.profileLinks.map((link) => link.username),
    ]),
  ]
  const db = new DatabaseSync(platformSqlitePath, { readOnly: true })
  const usernameToAccountId = new Map()

  try {
    for (const username of usernames) {
      const row = db.prepare('select id from shared_accounts where username = ?').get(username)
      if (row?.id) {
        usernameToAccountId.set(username, row.id)
      }
    }
  } finally {
    db.close()
  }

  const missing = plan.accountsToUpsert
    .map((account) => account.username)
    .filter((username) => !usernameToAccountId.has(username))

  if (missing.length > 0) {
    throw new Error(`Checkpoint says Platform applied, but accounts are missing: ${missing.join(', ')}`)
  }

  return usernameToAccountId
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

    const activeAdmins = db
      .prepare("select count(*) as count from shared_accounts where status = 'active' and is_platform_admin = 1")
      .get().count

    if (activeAdmins < 1) {
      throw new Error('Cutover would leave PassAuth without an active platform admin')
    }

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
}) {
  assertPlanPreconditions(plan)
  const formdeskUsers = readFormdeskUserRefs(formdeskSqlitePath)
  const resolvedStokaUsers = stokaUsers ?? readStokaUsers(stokaComposeDir)
  assertLinkedProfilesExist(plan, formdeskUsers, resolvedStokaUsers)

  let checkpoint = readCutoverCheckpoint(backupDir)
  const resumedFromCheckpoint = Object.values(checkpoint.phases).some(Boolean)
  const usernameToAccountId = checkpoint.phases.platform
    ? readPlatformAccountIds(plan, platformSqlitePath)
    : applyPlatform(plan, platformSqlitePath)

  if (!checkpoint.phases.platform) {
    checkpoint = markCutoverPhase(backupDir, checkpoint, 'platform')
  }

  if (!checkpoint.phases.formdesk) {
    applyFormDeskLinks(plan, usernameToAccountId, formdeskSqlitePath)
    checkpoint = markCutoverPhase(backupDir, checkpoint, 'formdesk')
  }

  if (!checkpoint.phases.stoka) {
    applyStokaLinksFn(plan, usernameToAccountId, stokaComposeDir)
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

  assertBackupInputs(options)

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
