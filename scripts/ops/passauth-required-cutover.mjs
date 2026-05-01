#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

import { createRequiredCutoverPlan } from '../../apps/platform/dist-server/server/migration/requiredCutover.js'

const CONFIRMATION_TEXT = '确认迁移'

function usage() {
  console.error(`Usage:
  node scripts/ops/passauth-required-cutover.mjs dry-run
  node scripts/ops/passauth-required-cutover.mjs apply --confirmation 确认迁移 --backup-dir /var/backups/trada/<stamp>

Environment:
  PLATFORM_SQLITE_PATH     default /var/lib/passauth/passauth.sqlite
  FORMDESK_SQLITE_PATH     default /var/lib/formdesk/formdesk.sqlite
  STOKA_COMPOSE_DIR        default /opt/trada/apps/stoka
  PRIMARY_ADMIN_USERNAME   default junyu
  LEGACY_ADMIN_USERNAME    default admin`)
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
      passwordAliasSources: account.passwordAliases.map((alias) => alias.source),
    })),
    platformAccountsToDisable: plan.platformAccountsToDisable,
    profileLinks: plan.profileLinks,
    moduleGrants: plan.moduleGrants,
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

function ensurePasswordAliasTable(db) {
  db.exec(`
create table if not exists shared_password_aliases (
  account_id text not null references shared_accounts(id) on delete cascade,
  source_module text not null,
  password_hash text not null,
  created_at text not null,
  primary key (account_id, source_module, password_hash)
);

create index if not exists idx_shared_password_aliases_account_id
  on shared_password_aliases(account_id);
`)
}

function applyPlatform(plan, platformSqlitePath) {
  const db = new DatabaseSync(platformSqlitePath)
  const usernameToAccountId = new Map()
  const timestamp = nowIso()

  try {
    ensurePasswordAliasTable(db)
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
      db.prepare('delete from shared_password_aliases where account_id = ?').run(accountId)

      for (const alias of account.passwordAliases) {
        db.prepare(
          `insert into shared_password_aliases (
            account_id, source_module, password_hash, created_at
          ) values (?, ?, ?, ?)`,
        ).run(accountId, alias.source, alias.passwordHash, timestamp)
      }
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

const { mode, options } = parseArgs(process.argv.slice(2))
const platformSqlitePath = process.env.PLATFORM_SQLITE_PATH || '/var/lib/passauth/passauth.sqlite'
const formdeskSqlitePath = process.env.FORMDESK_SQLITE_PATH || '/var/lib/formdesk/formdesk.sqlite'
const stokaComposeDir = process.env.STOKA_COMPOSE_DIR || '/opt/trada/apps/stoka'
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
  process.exit(0)
}

if (options.confirmation !== CONFIRMATION_TEXT) {
  throw new Error(`--confirmation must be exactly ${CONFIRMATION_TEXT}`)
}

assertBackupInputs(options)

const usernameToAccountId = applyPlatform(plan, platformSqlitePath)
applyFormDeskLinks(plan, usernameToAccountId, formdeskSqlitePath)
applyStokaLinks(plan, usernameToAccountId, stokaComposeDir)

console.log(JSON.stringify({ mode, applied: true, ...summarizePlan(plan) }, null, 2))
