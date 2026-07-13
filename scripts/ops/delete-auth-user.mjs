#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { writeBackupIntegrityManifest, writeVerifiedStokaPostgresBackup } from './backup-integrity.mjs'

const APPLY_CONFIRMATION = '完全删除'
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function nowStamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
}

function normalizeAuthUserId(authUserId) {
  const normalized = String(authUserId ?? '').trim()
  if (!normalized) {
    throw new Error('--auth-user-id is required')
  }
  if (!normalized.startsWith('auth-user-')) {
    throw new Error('--auth-user-id must start with auth-user-')
  }
  return normalized
}

function defaultSqlitePath(envName, localPath) {
  if (process.env[envName]) return process.env[envName]
  return path.join(repoRoot, localPath)
}

function openSqlite(sqlitePath) {
  const db = new DatabaseSync(sqlitePath)
  db.exec('pragma foreign_keys = on')
  return db
}

function scalar(db, sql, params = []) {
  const row = db.prepare(sql).get(...params)
  return Number(row?.value ?? 0)
}

function runTransaction(db, work) {
  db.exec('begin immediate')
  try {
    const result = work()
    db.exec('commit')
    return result
  } catch (error) {
    db.exec('rollback')
    throw error
  }
}

function likePattern(value) {
  return `%${value}%`
}

function pgLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function sqliteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function stokaAuthSqlExpression(authUserId) {
  return authUserId ? pgLiteral(normalizeAuthUserId(authUserId)) : ":'auth_user_id'"
}

export function pseudonymizedAuthUserId(authUserId) {
  const normalized = normalizeAuthUserId(authUserId)
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 16)
  return `auth-user-deleted-${digest}`
}

function tombstoneUserId(authUserId) {
  const normalized = normalizeAuthUserId(authUserId)
  const digest = createHash('sha256').update(`formdesk:${normalized}`).digest('hex').slice(0, 16)
  return `deleted-user-${digest}`
}

function stokaPseudonymSqlExpression(authUserId) {
  return authUserId ? pgLiteral(pseudonymizedAuthUserId(authUserId)) : ":'pseudonym_auth_user_id'"
}

export function purgePlatformSqlite({ sqlitePath, authUserId, apply = false }) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const db = openSqlite(sqlitePath)

  try {
    const summary = {
      sharedAccounts: scalar(db, 'select count(*) as value from shared_accounts where id = ?', [normalized]),
      sharedSessions: scalar(db, 'select count(*) as value from shared_sessions where account_id = ?', [normalized]),
      moduleGrants: scalar(db, 'select count(*) as value from module_grants where account_id = ?', [normalized]),
      permissionDebugSessions: scalar(
        db,
        `select count(*) as value
         from permission_debug_sessions
         where actor_account_id = ? or target_account_id = ?`,
        [normalized, normalized],
      ),
      platformAuditLogs: scalar(
        db,
        `select count(*) as value
         from platform_audit_logs
         where actor_account_id = ?
            or target_account_id = ?
            or detail_json like ?`,
        [normalized, normalized, likePattern(normalized)],
      ),
    }

    if (!apply) return summary

    runTransaction(db, () => {
      db.prepare(
        `update platform_audit_logs
         set actor_account_id = case when actor_account_id = ? then ? else actor_account_id end,
             target_account_id = case when target_account_id = ? then ? else target_account_id end,
             detail_json = replace(detail_json, ?, ?)
         where actor_account_id = ?
            or target_account_id = ?
            or detail_json like ?`,
      ).run(normalized, pseudonym, normalized, pseudonym, normalized, pseudonym, normalized, normalized, likePattern(normalized))
      db.prepare(
        `delete from permission_debug_sessions
         where actor_account_id = ? or target_account_id = ?`,
      ).run(normalized, normalized)
      db.prepare('delete from shared_sessions where account_id = ?').run(normalized)
      db.prepare('delete from module_grants where account_id = ?').run(normalized)
      db.prepare('delete from shared_accounts where id = ?').run(normalized)
    })

    return summary
  } finally {
    db.close()
  }
}

export function purgeFormdeskSqlite({ sqlitePath, authUserId, apply = false }) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const deletedUserId = tombstoneUserId(normalized)
  const db = openSqlite(sqlitePath)

  try {
    const summary = {
      users: scalar(db, 'select count(*) as value from users where auth_user_id = ?', [normalized]),
      userSessions: scalar(
        db,
        `select count(*) as value
         from user_sessions
         where user_id in (select id from users where auth_user_id = ?)`,
        [normalized],
      ),
      userCustomerPermissions: scalar(
        db,
        `select count(*) as value
         from user_customer_permissions
         where user_id in (select id from users where auth_user_id = ?)`,
        [normalized],
      ),
      signingPresets: scalar(
        db,
        `select count(*) as value
         from signing_presets
         where user_id in (select id from users where auth_user_id = ?)`,
        [normalized],
      ),
      customersWithCreator: scalar(
        db,
        `select count(*) as value
         from customers
         where created_by_user_id in (select id from users where auth_user_id = ?)`,
        [normalized],
      ),
      customerPermissionAuditLogs: scalar(
        db,
        `select count(*) as value
         from customer_permission_audit_logs
         where actor_auth_user_id = ?
            or target_auth_user_id = ?
            or target_user_id in (select id from users where auth_user_id = ?)`,
        [normalized, normalized, normalized],
      ),
    }

    if (!apply) return summary

    runTransaction(db, () => {
      if (summary.customerPermissionAuditLogs > 0) {
        db.prepare(
          `insert into users (
            id, username, role, name, auth_user_id, password_hash, created_at, updated_at
          ) values (?, ?, 'guest', '已删除账号', null, '', datetime('now'), datetime('now'))
          on conflict(id) do nothing`,
        ).run(deletedUserId, deletedUserId)
      }
      db.prepare(
        `update customer_permission_audit_logs
         set actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
             target_auth_user_id = case when target_auth_user_id = ? then ? else target_auth_user_id end,
             target_user_id = case
               when target_user_id in (select id from users where auth_user_id = ?) then ?
               else target_user_id
             end
         where actor_auth_user_id = ?
            or target_auth_user_id = ?
            or target_user_id in (select id from users where auth_user_id = ?)`,
      ).run(
        normalized,
        pseudonym,
        normalized,
        pseudonym,
        normalized,
        deletedUserId,
        normalized,
        normalized,
        normalized,
      )
      db.prepare(
        `delete from signing_presets
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `update customers
         set created_by_user_id = ''
         where created_by_user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `delete from user_sessions
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `delete from user_customer_permissions
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare('delete from users where auth_user_id = ?').run(normalized)
    })

    return summary
  } finally {
    db.close()
  }
}

export function purgeSealSqlite({ sqlitePath, authUserId, apply = false }) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const db = openSqlite(sqlitePath)

  try {
    const summary = {
      profiles: scalar(db, 'select count(*) as value from seal_profiles where auth_user_id = ?', [normalized]),
      cases: scalar(db, 'select count(*) as value from seal_cases where operator_auth_user_id = ?', [normalized]),
      caseGrants: scalar(db, 'select count(*) as value from seal_case_grants where grantee_auth_user_id = ?', [normalized]),
      assetVersions: scalar(db, 'select count(*) as value from seal_asset_versions where owner_auth_user_id = ?', [normalized]),
      auditLogs: scalar(
        db,
        `select count(*) as value
         from seal_audit_logs
         where actor_auth_user_id = ?
            or detail_json like ?`,
        [normalized, likePattern(normalized)],
      ),
    }

    if (!apply) return summary

    runTransaction(db, () => {
      db.prepare(
        `update seal_cases
         set operator_auth_user_id = ?,
             operator_username = '',
             operator_display_name = '已删除账号',
             updated_at = datetime('now')
         where operator_auth_user_id = ?`,
      ).run(pseudonym, normalized)
      db.prepare(
        `delete from seal_case_grants
         where grantee_auth_user_id = ?`,
      ).run(normalized)
      db.prepare(
        `update seal_asset_versions
         set owner_auth_user_id = ?
         where owner_auth_user_id = ?`,
      ).run(pseudonym, normalized)
      db.prepare(
        `update seal_audit_logs
         set actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
             detail_json = replace(detail_json, ?, ?)
         where actor_auth_user_id = ?
            or detail_json like ?`,
      ).run(normalized, pseudonym, normalized, pseudonym, normalized, likePattern(normalized))
      db.prepare('delete from seal_profiles where auth_user_id = ?').run(normalized)
    })

    return summary
  } finally {
    db.close()
  }
}

export function purgeFapiaoRuleSqlite({ sqlitePath, authUserId, apply = false }) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const db = openSqlite(sqlitePath)

  try {
    const summary = {
      auditLogs: scalar(
        db,
        `select count(*) as value
         from fapiaorule_audit_logs
         where actor_auth_user_id = ?`,
        [normalized],
      ),
    }

    if (!apply) return summary

    runTransaction(db, () => {
      db.prepare(
        `update fapiaorule_audit_logs
         set actor_auth_user_id = ?,
             actor_display_name = '已删除账号'
         where actor_auth_user_id = ?`,
      ).run(pseudonym, normalized)
    })

    return summary
  } finally {
    db.close()
  }
}

export function buildStokaSummarySql(authUserId) {
  const authExpr = stokaAuthSqlExpression(authUserId)
  return `
with target as (
  select id
  from users
  where auth_user_id = ${authExpr}
)
select 'users', count(*)::bigint from target
union all select 'user_customer_scopes', count(*)::bigint from user_customer_scopes where user_id in (select id from target)
union all select 'user_preferences', count(*)::bigint from user_preferences where user_id in (select id from target)
union all select 'user_default_managed_customers', count(*)::bigint from user_default_managed_customers where user_id in (select id from target)
union all select 'customer_plans_created_by', count(*)::bigint from customer_plans where created_by in (select id from target)
union all select 'customer_plan_split_templates_created_by', count(*)::bigint from customer_plan_split_templates where created_by in (select id from target)
union all select 'actual_pickups_created_by', count(*)::bigint from actual_pickups where created_by in (select id from target)
union all select 'actual_pickups_cancelled_by', count(*)::bigint from actual_pickups where cancelled_by in (select id from target)
union all select 'shipments_inventory_reminder_notified_by', count(*)::bigint from shipments where inventory_reminder_notified_by in (select id from target)
union all select 'calculation_runs_triggered_by', count(*)::bigint from calculation_runs where triggered_by in (select id from target)
union all select 'allocations_adjusted_by', count(*)::bigint from allocations where adjusted_by in (select id from target)
union all select 'operation_logs_user_id', count(*)::bigint from operation_logs where user_id in (select id from target)
union all select 'operation_logs_json', count(*)::bigint from operation_logs where old_value::text like '%' || ${authExpr} || '%' or new_value::text like '%' || ${authExpr} || '%' or coalesce(reason, '') like '%' || ${authExpr} || '%'
union all select 'backup_files_created_by', count(*)::bigint from backup_files where created_by in (select id from target)
union all select 'restore_jobs_requested_by', count(*)::bigint from restore_jobs where requested_by in (select id from target)
union all select 'platform_session_reauth_blocks', count(*)::bigint from platform_session_reauth_blocks where stoka_user_id in (select id from target)
order by 1;
`
}

export function buildStokaApplySql(authUserId) {
  const authExpr = stokaAuthSqlExpression(authUserId)
  const pseudonymExpr = stokaPseudonymSqlExpression(authUserId)
  return `
begin;
select set_config('trada.auth_user_id', ${authExpr}, true);
select set_config('trada.pseudonym_auth_user_id', ${pseudonymExpr}, true);

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update operation_logs
  set user_id = null,
      old_value = case
        when old_value is null then null
        else replace(old_value::text, current_setting('trada.auth_user_id'), current_setting('trada.pseudonym_auth_user_id'))::jsonb
      end,
      new_value = case
        when new_value is null then null
        else replace(new_value::text, current_setting('trada.auth_user_id'), current_setting('trada.pseudonym_auth_user_id'))::jsonb
      end,
      reason = case
        when reason is null then null
        else replace(reason, current_setting('trada.auth_user_id'), current_setting('trada.pseudonym_auth_user_id'))
      end
  where user_id in (select id from target)
     or old_value::text like '%' || current_setting('trada.auth_user_id') || '%'
     or new_value::text like '%' || current_setting('trada.auth_user_id') || '%'
     or coalesce(reason, '') like '%' || current_setting('trada.auth_user_id') || '%'
  returning 1
)
select 'operation_logs', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update customer_plans
  set created_by = null,
      updated_at = now()
  where created_by in (select id from target)
  returning 1
)
select 'customer_plans_created_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update customer_plan_split_templates
  set created_by = null,
      updated_at = now()
  where created_by in (select id from target)
  returning 1
)
select 'customer_plan_split_templates_created_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update actual_pickups
  set created_by = null,
      cancelled_by = null
  where created_by in (select id from target)
     or cancelled_by in (select id from target)
  returning 1
)
select 'actual_pickups_user_refs', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update shipments
  set inventory_reminder_notified_by = null,
      updated_at = now()
  where inventory_reminder_notified_by in (select id from target)
  returning 1
)
select 'shipments_inventory_reminder_notified_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update calculation_runs
  set triggered_by = null
  where triggered_by in (select id from target)
  returning 1
)
select 'calculation_runs_triggered_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update allocations
  set adjusted_by = null
  where adjusted_by in (select id from target)
  returning 1
)
select 'allocations_adjusted_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update backup_files
  set created_by = null
  where created_by in (select id from target)
  returning 1
)
select 'backup_files_created_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update restore_jobs
  set requested_by = null
  where requested_by in (select id from target)
  returning 1
)
select 'restore_jobs_requested_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from platform_session_reauth_blocks
  where stoka_user_id in (select id from target)
  returning 1
)
select 'platform_session_reauth_blocks', count(*)::bigint from deleted;

do $purge_user_refs$
declare
  ref record;
  target_auth_user_id text := current_setting('trada.auth_user_id');
begin
  for ref in
    select
      tc.table_schema,
      tc.table_name,
      kcu.column_name
    from information_schema.table_constraints tc
    join information_schema.key_column_usage kcu
      on tc.constraint_name = kcu.constraint_name
     and tc.table_schema = kcu.table_schema
    join information_schema.constraint_column_usage ccu
      on ccu.constraint_name = tc.constraint_name
     and ccu.table_schema = tc.table_schema
    join information_schema.columns cols
      on cols.table_schema = tc.table_schema
     and cols.table_name = tc.table_name
     and cols.column_name = kcu.column_name
    where tc.constraint_type = 'FOREIGN KEY'
      and ccu.table_schema = 'public'
      and ccu.table_name = 'users'
      and ccu.column_name = 'id'
      and cols.is_nullable = 'YES'
      and not (
        tc.table_name in (
          'customer_plans',
          'customer_plan_split_templates',
          'actual_pickups',
          'shipments',
          'calculation_runs',
          'allocations',
          'operation_logs',
          'backup_files',
          'restore_jobs'
        )
      )
  loop
    execute format(
      'update %I.%I set %I = null where %I in (select id from users where auth_user_id = %L)',
      ref.table_schema,
      ref.table_name,
      ref.column_name,
      ref.column_name,
      target_auth_user_id
    );
  end loop;
end
$purge_user_refs$;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_customer_scopes
  where user_id in (select id from target)
  returning 1
)
select 'user_customer_scopes', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_preferences
  where user_id in (select id from target)
  returning 1
)
select 'user_preferences', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_default_managed_customers
  where user_id in (select id from target)
  returning 1
)
select 'user_default_managed_customers', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from users
  where id in (select id from target)
  returning 1
)
select 'users', count(*)::bigint from deleted;

commit;
`
}

function parseKeyValueRows(output) {
  const result = {}
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes('\t')) continue
    const [key, value] = line.split('\t')
    if (!key) continue
    result[key] = Number(value)
  }
  return result
}

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 20,
    stdio: options.stdio ?? 'pipe',
  })

  if (result.status !== 0) {
    const stderr = result.stderr ? `\n${result.stderr}` : ''
    const stdout = result.stdout ? `\n${result.stdout}` : ''
    throw new Error(`Command failed: ${command} ${args.join(' ')}${stdout}${stderr}`)
  }

  return result
}

function runStokaPsql({ sql, authUserId, composeDir, envFile, dbUser, dbName, useSudo }) {
  const dockerArgs = [
    'docker',
    'compose',
    '--env-file',
    envFile,
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    dbUser,
    '-d',
    dbName,
    '-v',
    'ON_ERROR_STOP=1',
    '-v',
    `auth_user_id=${authUserId}`,
    '-v',
    `pseudonym_auth_user_id=${pseudonymizedAuthUserId(authUserId)}`,
    '-qAt',
    '-F',
    '\t',
    '-c',
    sql,
  ]
  const command = useSudo ? 'sudo' : dockerArgs.shift()
  const args = useSudo ? dockerArgs : dockerArgs
  const result = runCommand(command, args, { cwd: composeDir })
  return parseKeyValueRows(result.stdout)
}

export function backupSqliteDatabase(sqlitePath, backupPath, identity = undefined) {
  const db = openSqlite(sqlitePath)
  try {
    db.exec(`vacuum into ${sqliteLiteral(backupPath)}`)
  } finally {
    db.close()
  }
  chmodSync(backupPath, 0o600)

  const backup = new DatabaseSync(backupPath, { readOnly: true })
  let quickCheck
  try {
    const result = backup.prepare('pragma quick_check').get()
    quickCheck = String(Object.values(result ?? {})[0] ?? '')
    if (identity) {
      const table = backup
        .prepare("select name from sqlite_master where type = 'table' and name = ?")
        .get(identity.requiredTable)
      if (table?.name !== identity.requiredTable) {
        throw new Error(
          `SQLite backup schema identity failed for ${identity.databaseIdentity}: expected ${identity.requiredTable}`,
        )
      }
    }
  } finally {
    backup.close()
  }

  const sizeBytes = statSync(backupPath).size
  if (sizeBytes <= 0 || quickCheck !== 'ok') {
    throw new Error(`SQLite backup verification failed for ${backupPath}`)
  }

  return {
    path: backupPath,
    sizeBytes,
    sha256: createHash('sha256').update(readFileSync(backupPath)).digest('hex'),
    quickCheck,
  }
}

export function parseArgs(argv) {
  const [mode, ...rest] = argv
  if (!['dry-run', 'apply'].includes(mode)) {
    throw new Error('Usage: node scripts/ops/delete-auth-user.mjs <dry-run|apply> --auth-user-id <auth-user-id> [--platform-sqlite path] [--formdesk-sqlite path] [--seal-sqlite path] [--fapiaorule-sqlite path]')
  }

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
    fapiaoruleSqlite: defaultSqlitePath(
      'FAPIAORULE_SQLITE_PATH',
      'backend/apps/fapiaorule/data/fapiaorule.sqlite',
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
    else if (arg === '--fapiaorule-sqlite') options.fapiaoruleSqlite = next()
    else if (arg === '--backup-dir') options.backupDir = next()
    else if (arg === '--skip-stoka') options.stokaMode = 'none'
    else if (arg === '--stoka-compose-dir') options.stokaComposeDir = next()
    else if (arg === '--stoka-env-file') options.stokaEnvFile = next()
    else if (arg === '--stoka-db-user') options.stokaDbUser = next()
    else if (arg === '--stoka-db-name') options.stokaDbName = next()
    else if (arg === '--no-stoka-sudo') options.stokaSudo = false
    else if (arg === '--confirmation') options.confirmation = next()
    else throw new Error(`Unknown argument: ${arg}`)
  }

  options.authUserId = normalizeAuthUserId(options.authUserId)
  if (options.mode === 'apply' && options.confirmation !== APPLY_CONFIRMATION) {
    throw new Error(`apply requires --confirmation ${APPLY_CONFIRMATION}`)
  }

  return options
}

export function backupBeforeApply(options) {
  mkdirSync(options.backupDir, { recursive: true, mode: 0o700 })
  chmodSync(options.backupDir, 0o700)
  const stamp = nowStamp()
  const paths = {
    platform: path.join(options.backupDir, `passauth-${stamp}.sqlite`),
    formdesk: path.join(options.backupDir, `formdesk-${stamp}.sqlite`),
    seal: path.join(options.backupDir, `seal-${stamp}.sqlite`),
    fapiaorule: path.join(options.backupDir, `fapiaorule-${stamp}.sqlite`),
    stoka: options.stokaMode === 'docker' ? path.join(options.backupDir, `stoka-${stamp}.sql`) : null,
  }

  const artifacts = {
    platform: {
      ...backupSqliteDatabase(options.platformSqlite, paths.platform, {
        databaseIdentity: 'passauth',
        requiredTable: 'shared_accounts',
      }),
      databaseIdentity: 'passauth',
      format: 'sqlite3',
      schemaIdentity: 'shared_accounts',
      source: 'passauth-sqlite',
    },
    formdesk: {
      ...backupSqliteDatabase(options.formdeskSqlite, paths.formdesk, {
        databaseIdentity: 'formdesk',
        requiredTable: 'users',
      }),
      databaseIdentity: 'formdesk',
      format: 'sqlite3',
      schemaIdentity: 'users',
      source: 'formdesk-sqlite',
    },
    seal: {
      ...backupSqliteDatabase(options.sealSqlite, paths.seal, {
        databaseIdentity: 'seal',
        requiredTable: 'seal_profiles',
      }),
      databaseIdentity: 'seal',
      format: 'sqlite3',
      schemaIdentity: 'seal_profiles',
      source: 'seal-sqlite',
    },
    fapiaorule: {
      ...backupSqliteDatabase(options.fapiaoruleSqlite, paths.fapiaorule, {
        databaseIdentity: 'fapiaorule',
        requiredTable: 'fapiaorule_audit_logs',
      }),
      databaseIdentity: 'fapiaorule',
      format: 'sqlite3',
      schemaIdentity: 'fapiaorule_audit_logs',
      source: 'fapiaorule-sqlite',
    },
    stoka: null,
  }
  if (paths.stoka) {
    const dockerArgs = [
      'docker',
      'compose',
      '--env-file',
      options.stokaEnvFile,
      'exec',
      '-T',
      'postgres',
      'pg_dump',
      '-U',
      options.stokaDbUser,
      '-d',
      options.stokaDbName,
    ]
    const command = options.stokaSudo ? 'sudo' : dockerArgs.shift()
    const args = options.stokaSudo ? dockerArgs : dockerArgs
    const result = spawnSync(command, args, {
      cwd: options.stokaComposeDir,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 200,
    })
    if (result.status !== 0) {
      throw new Error(`Stoka pg_dump failed:\n${result.stderr}`)
    }
    artifacts.stoka = writeVerifiedStokaPostgresBackup(result.stdout, paths.stoka)
  }

  for (const artifact of Object.values(artifacts)) {
    if (artifact?.path) chmodSync(artifact.path, 0o600)
  }

  const manifest = writeBackupIntegrityManifest({
    artifacts: Object.fromEntries(Object.entries(artifacts).filter(([, artifact]) => artifact !== null)),
    directory: options.backupDir,
    operation: 'delete-auth-user',
  })
  chmodSync(manifest.manifestPath, 0o600)
  return { artifacts, manifestPath: manifest.manifestPath }
}

function runCli(options) {
  const apply = options.mode === 'apply'
  const result = {
    authUserId: options.authUserId,
    mode: options.mode,
    backups: apply ? backupBeforeApply(options) : null,
    platform: purgePlatformSqlite({
      sqlitePath: options.platformSqlite,
      authUserId: options.authUserId,
      apply,
    }),
    formdesk: purgeFormdeskSqlite({
      sqlitePath: options.formdeskSqlite,
      authUserId: options.authUserId,
      apply,
    }),
    seal: purgeSealSqlite({
      sqlitePath: options.sealSqlite,
      authUserId: options.authUserId,
      apply,
    }),
    fapiaorule: purgeFapiaoRuleSqlite({
      sqlitePath: options.fapiaoruleSqlite,
      authUserId: options.authUserId,
      apply,
    }),
    stoka: null,
  }

  if (options.stokaMode === 'docker') {
    result.stoka = runStokaPsql({
      sql: apply ? buildStokaApplySql(options.authUserId) : buildStokaSummarySql(options.authUserId),
      authUserId: options.authUserId,
      composeDir: options.stokaComposeDir,
      envFile: options.stokaEnvFile,
      dbUser: options.stokaDbUser,
      dbName: options.stokaDbName,
      useSudo: options.stokaSudo,
    })
  }

  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const result = runCli(options)
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
