import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import {
  backupSqliteDatabase,
  buildStokaApplySql,
  buildStokaSummarySql,
  pseudonymizedAuthUserId,
  purgeFormdeskSqlite,
  purgePlatformSqlite,
  purgeSealSqlite,
} from './delete-auth-user.mjs'
import { applyRequiredCutoverPlan } from './passauth-required-cutover.mjs'

const targetAuthUserId = 'auth-user-416d3938-bf17-4491-9ba1-5f57e1736823'

async function withTempSqlite(name, setup, assertions) {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-user-'))
  const sqlitePath = path.join(tmpdir, name)
  const db = new DatabaseSync(sqlitePath)

  try {
    db.exec('pragma foreign_keys = on')
    setup(db)
    db.close()
    await assertions(sqlitePath)
  } finally {
    try {
      db.close()
    } catch {
      // Already closed.
    }
    await rm(tmpdir, { recursive: true, force: true })
  }
}

function scalar(db, sql, params = []) {
  return db.prepare(sql).get(...params).value
}

function shellSingleQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

test('purges PassAuth account records while retaining pseudonymized audit rows', async () => {
  await withTempSqlite('platform.sqlite', (db) => {
    db.exec(`
      create table shared_accounts (
        id text primary key,
        username text not null unique,
        display_name text not null default '',
        password_hash text not null,
        status text not null,
        is_platform_admin integer not null default 0,
        must_change_password integer not null default 0,
        created_at text not null,
        updated_at text not null
      );
      create table shared_sessions (
        id text primary key,
        account_id text not null references shared_accounts(id) on delete cascade,
        token_hash text not null unique,
        created_at text not null,
        last_activity_at text not null,
        expires_at text not null,
        revoked_at text
      );
      create table module_grants (
        account_id text not null references shared_accounts(id) on delete cascade,
        module_key text not null,
        enabled integer not null default 0,
        created_at text not null,
        updated_at text not null,
        primary key (account_id, module_key)
      );
      create table platform_audit_logs (
        id text primary key,
        actor_account_id text not null,
        target_account_id text,
        action text not null,
        module_key text,
        detail_json text not null default '{}',
        created_at text not null
      );
      create table permission_debug_sessions (
        id text primary key,
        actor_account_id text not null references shared_accounts(id) on delete cascade,
        target_account_id text not null references shared_accounts(id) on delete cascade,
        module_key text not null,
        token_hash text not null unique,
        created_at text not null,
        expires_at text not null,
        revoked_at text
      );
    `)
    db.prepare(
      `insert into shared_accounts (
        id, username, display_name, password_hash, status, is_platform_admin,
        must_change_password, created_at, updated_at
      ) values (?, ?, ?, ?, 'active', 0, 0, '2026-06-11T00:00:00.000Z', '2026-06-11T00:00:00.000Z')`,
    ).run(targetAuthUserId, 'target', 'Target', 'hash')
    db.prepare(
      `insert into shared_accounts (
        id, username, display_name, password_hash, status, is_platform_admin,
        must_change_password, created_at, updated_at
      ) values (?, ?, ?, ?, 'active', 0, 0, '2026-06-11T00:00:00.000Z', '2026-06-11T00:00:00.000Z')`,
    ).run('auth-user-keep', 'keep', 'Keep', 'hash')
    db.prepare(
      `insert into shared_sessions (
        id, account_id, token_hash, created_at, last_activity_at, expires_at
      ) values ('session-target', ?, 'token-target', 'now', 'now', 'later')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into module_grants (account_id, module_key, enabled, created_at, updated_at)
       values (?, 'formdesk', 1, 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into permission_debug_sessions (
        id, actor_account_id, target_account_id, module_key, token_hash, created_at, expires_at
      ) values ('debug-target', 'auth-user-keep', ?, 'formdesk', 'debug-token', 'now', 'later')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into platform_audit_logs (
        id, actor_account_id, target_account_id, action, detail_json, created_at
      ) values ('audit-target', 'auth-user-keep', ?, 'status_update', '{}', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into platform_audit_logs (
        id, actor_account_id, target_account_id, action, detail_json, created_at
      ) values ('audit-detail', 'auth-user-keep', null, 'login_success', ?, 'now')`,
    ).run(JSON.stringify({ authUserId: targetAuthUserId }))
    db.prepare(
      `insert into platform_audit_logs (
        id, actor_account_id, target_account_id, action, detail_json, created_at
      ) values ('audit-keep', 'auth-user-keep', null, 'login_success', '{}', 'now')`,
    ).run()
  }, async (sqlitePath) => {
    const summary = purgePlatformSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true })
    const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)

    assert.equal(summary.sharedAccounts, 1)
    assert.equal(summary.platformAuditLogs, 2)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from shared_accounts where id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from shared_sessions where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from module_grants where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from permission_debug_sessions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from platform_audit_logs'), 3)
      assert.equal(scalar(db, 'select count(*) as value from platform_audit_logs where target_account_id = ?', [pseudonym]), 1)
      assert.equal(
        scalar(db, 'select count(*) as value from platform_audit_logs where detail_json like ?', [`%${pseudonym}%`]),
        1,
      )
      assert.equal(
        scalar(db, 'select count(*) as value from platform_audit_logs where detail_json like ?', [`%${targetAuthUserId}%`]),
        0,
      )
      assert.equal(scalar(db, 'select count(*) as value from shared_accounts where id = ?', ['auth-user-keep']), 1)
    } finally {
      db.close()
    }
  })
})

test('purges FormDesk local profile records while preserving business customers and audit trail', async () => {
  await withTempSqlite('formdesk.sqlite', (db) => {
    db.exec(`
      create table users (
        id text primary key,
        username text not null unique,
        role text not null default 'user',
        name text not null,
        phone text not null default '',
        signature_image text not null default '',
        auth_user_id text unique,
        password_hash text not null,
        initial_password_hash text,
        created_at text not null,
        updated_at text not null
      );
      create table user_sessions (
        id text primary key,
        user_id text not null references users(id) on delete cascade,
        session_token_hash text not null unique,
        created_at text not null,
        expires_at text not null,
        revoked_at text
      );
      create table customers (
        id text primary key,
        name text not null,
        created_by_user_id text not null default ''
      );
      create table user_customer_permissions (
        user_id text not null references users(id) on delete cascade,
        customer_id text not null references customers(id) on delete cascade,
        primary key (user_id, customer_id)
      );
      create table customer_permission_audit_logs (
        id text primary key,
        actor_auth_user_id text not null,
        actor_username text not null default '',
        actor_display_name text not null default '',
        target_auth_user_id text not null,
        target_user_id text not null references users(id) on delete cascade,
        old_customer_ids text not null,
        new_customer_ids text not null,
        created_at text not null
      );
      create table signing_presets (
        id text primary key,
        kind text not null,
        name text not null,
        image_data text not null,
        user_id text not null default '',
        created_at text not null,
        updated_at text not null
      );
    `)
    db.prepare(
      `insert into users (
        id, username, role, name, auth_user_id, password_hash, created_at, updated_at
      ) values ('form-user-target', 'target', 'user', 'Target', ?, 'hash', 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into users (
        id, username, role, name, auth_user_id, password_hash, created_at, updated_at
      ) values ('form-user-keep', 'keep', 'user', 'Keep', 'auth-user-keep', 'hash', 'now', 'now')`,
    ).run()
    db.prepare("insert into customers (id, name, created_by_user_id) values ('customer-1', 'Customer', 'form-user-target')").run()
    db.prepare("insert into user_customer_permissions (user_id, customer_id) values ('form-user-target', 'customer-1')").run()
    db.prepare(
      `insert into user_sessions (id, user_id, session_token_hash, created_at, expires_at)
       values ('session-1', 'form-user-target', 'token', 'now', 'later')`,
    ).run()
    db.prepare(
      `insert into customer_permission_audit_logs (
        id, actor_auth_user_id, target_auth_user_id, target_user_id,
        old_customer_ids, new_customer_ids, created_at
      ) values ('audit-1', ?, ?, 'form-user-target', '[]', '["customer-1"]', 'now')`,
    ).run(targetAuthUserId, targetAuthUserId)
    db.prepare(
      `insert into signing_presets (id, kind, name, image_data, user_id, created_at, updated_at)
       values ('signature-1', 'signature', 'Target Sign', 'data', 'form-user-target', 'now', 'now')`,
    ).run()
  }, async (sqlitePath) => {
    const summary = purgeFormdeskSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true })
    const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)

    assert.equal(summary.users, 1)
    assert.equal(summary.customerPermissionAuditLogs, 1)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from user_sessions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from user_customer_permissions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from customer_permission_audit_logs'), 1)
      assert.equal(
        scalar(db, 'select count(*) as value from customer_permission_audit_logs where actor_auth_user_id = ?', [pseudonym]),
        1,
      )
      assert.equal(
        scalar(db, 'select count(*) as value from customer_permission_audit_logs where target_auth_user_id = ?', [pseudonym]),
        1,
      )
      assert.equal(scalar(db, 'select count(*) as value from signing_presets'), 0)
      assert.equal(scalar(db, "select count(*) as value from customers where id = 'customer-1' and created_by_user_id = ''"), 1)
      assert.equal(scalar(db, "select count(*) as value from users where id = 'form-user-keep'"), 1)
      assert.equal(scalar(db, "select count(*) as value from users where id like 'deleted-user-%'"), 1)
    } finally {
      db.close()
    }
  })
})

test('handles Seal local references by backing up, deleting profile access, and pseudonymizing retained records', async () => {
  await withTempSqlite('seal.sqlite', (db) => {
    db.exec(`
      create table seal_profiles (
        auth_user_id text primary key,
        username text not null,
        display_name text not null,
        status text not null default 'active',
        created_at text not null,
        updated_at text not null
      );
      create table seal_cases (
        id text primary key,
        title text not null,
        seal_reason text not null,
        status text not null,
        operator_auth_user_id text not null,
        operator_username text not null,
        operator_display_name text not null,
        created_at text not null,
        updated_at text not null
      );
      create table seal_case_grants (
        id text primary key,
        case_id text not null,
        grantee_auth_user_id text not null,
        can_read integer not null default 1,
        can_write integer not null default 0,
        created_at text not null
      );
      create table seal_asset_versions (
        id text primary key,
        asset_id text not null,
        kind text not null,
        name text not null,
        owner_auth_user_id text not null,
        image_path text not null,
        image_hash text not null,
        width_px integer not null,
        height_px integer not null,
        enabled integer not null default 1,
        created_at text not null
      );
      create table seal_audit_logs (
        id text primary key,
        case_id text not null default '',
        actor_auth_user_id text not null,
        actor_username text not null,
        actor_display_name text not null,
        action text not null,
        detail_json text not null default '{}',
        created_at text not null
      );
    `)
    db.prepare(
      `insert into seal_profiles(auth_user_id, username, display_name, status, created_at, updated_at)
       values (?, 'target', 'Target', 'active', 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_profiles(auth_user_id, username, display_name, status, created_at, updated_at)
       values ('auth-user-keep', 'keep', 'Keep', 'active', 'now', 'now')`,
    ).run()
    db.prepare(
      `insert into seal_cases(
        id, title, seal_reason, status, operator_auth_user_id, operator_username,
        operator_display_name, created_at, updated_at
      ) values ('case-target', '合同', '审批', 'archived', ?, 'target', 'Target', 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_case_grants(id, case_id, grantee_auth_user_id, created_at)
       values ('grant-target', 'case-target', ?, 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_asset_versions(
        id, asset_id, kind, name, owner_auth_user_id, image_path, image_hash,
        width_px, height_px, created_at
      ) values ('asset-target-v1', 'asset-target', 'signature', 'Target Sign', ?, 'assets/sign.png', 'hash', 20, 20, 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_audit_logs(
        id, case_id, actor_auth_user_id, actor_username, actor_display_name,
        action, detail_json, created_at
      ) values ('audit-target', 'case-target', ?, 'target', 'Target', 'case_created', ?, 'now')`,
    ).run(targetAuthUserId, JSON.stringify({ authUserId: targetAuthUserId }))
  }, async (sqlitePath) => {
    const dryRun = purgeSealSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: false })

    assert.equal(dryRun.profiles, 1)
    assert.equal(dryRun.cases, 1)
    assert.equal(dryRun.caseGrants, 1)
    assert.equal(dryRun.assetVersions, 1)
    assert.equal(dryRun.auditLogs, 1)

    const summary = purgeSealSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true })
    const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)

    assert.deepEqual(summary, dryRun)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from seal_profiles where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_profiles where auth_user_id = ?', ['auth-user-keep']), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_cases where operator_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_asset_versions where owner_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_case_grants where grantee_auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_audit_logs where actor_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_audit_logs where detail_json like ?', [`%${pseudonym}%`]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_audit_logs where detail_json like ?', [`%${targetAuthUserId}%`]), 0)
    } finally {
      db.close()
    }
  })
})

test('Stoka SQL clears all user references before deleting the profile', () => {
  const summarySql = buildStokaSummarySql()
  const applySql = buildStokaApplySql()

  assert.match(summarySql, /from users\s+where auth_user_id = :'auth_user_id'/)
  assert.match(summarySql, /operation_logs_json/)
  assert.match(applySql, /update customer_plans\s+set created_by = null/)
  assert.match(applySql, /update customer_plan_split_templates\s+set created_by = null/)
  assert.match(applySql, /update actual_pickups\s+set created_by = null,\s+cancelled_by = null/)
  assert.match(applySql, /update shipments\s+set inventory_reminder_notified_by = null/)
  assert.match(applySql, /update calculation_runs\s+set triggered_by = null/)
  assert.match(applySql, /update allocations\s+set adjusted_by = null/)
  assert.match(applySql, /update backup_files\s+set created_by = null/)
  assert.match(applySql, /update restore_jobs\s+set requested_by = null/)
  assert.match(applySql, /update operation_logs\s+set user_id = null/)
  assert.match(applySql, /replace\(old_value::text, current_setting\('trada.auth_user_id'\), current_setting\('trada.pseudonym_auth_user_id'\)\)::jsonb/)
  assert.doesNotMatch(applySql, /delete from operation_logs/)
  assert.match(applySql, /delete from users/)
})

test('Stoka SQL can render a quoted auth id literal for psql command execution', () => {
  const authUserId = "auth-user-o'hare"
  const summarySql = buildStokaSummarySql(authUserId)
  const applySql = buildStokaApplySql(authUserId)

  assert.match(summarySql, /where auth_user_id = 'auth-user-o''hare'/)
  assert.doesNotMatch(summarySql, /:'auth_user_id'/)
  assert.match(applySql, /set_config\('trada.auth_user_id', 'auth-user-o''hare', true\)/)
  assert.match(applySql, /set_config\('trada.pseudonym_auth_user_id', 'auth-user-deleted-[a-f0-9]{16}', true\)/)
  assert.doesNotMatch(applySql, /:'auth_user_id'/)
})

test('backs up SQLite databases without requiring the sqlite3 CLI', async () => {
  await withTempSqlite('source.sqlite', (db) => {
    db.exec('create table records (id text primary key, name text not null)')
    db.prepare("insert into records (id, name) values ('record-1', 'Target')").run()
  }, async (sqlitePath) => {
    const backupPath = path.join(path.dirname(sqlitePath), 'backup.sqlite')

    backupSqliteDatabase(sqlitePath, backupPath)

    const backup = new DatabaseSync(backupPath)
    try {
      assert.equal(scalar(backup, 'select count(*) as value from records'), 1)
    } finally {
      backup.close()
    }
  })
})

test('deploy production units force production env and secure FormDesk cookies', async () => {
  const script = await readFile(new URL('./deploy-production.sh', import.meta.url), 'utf8')
  const passauthPreflight = await readFile(new URL('./passauth-production-preflight.mjs', import.meta.url), 'utf8')
  const passauthUnit = script.match(/sudo tee \/etc\/systemd\/system\/passauth\.service[\s\S]*?\nPASSAUTH_UNIT/)?.[0] ?? ''
  const formdeskUnit = script.match(/sudo tee \/etc\/systemd\/system\/formdesk\.service[\s\S]*?\nFORMDESK_UNIT/)?.[0] ?? ''

  assert.match(passauthUnit, /Environment=NODE_ENV=production/)
  assert.match(script, /preflight_passauth_production_env/)
  assert.match(script, /node scripts\/ops\/passauth-production-preflight\.mjs/)
  assert.match(passauthPreflight, /PLATFORM_SESSION_COOKIE_SECURE/)
  assert.match(formdeskUnit, /Environment=SESSION_COOKIE_SECURE=true/)
  assert.doesNotMatch(formdeskUnit, /Environment=SESSION_COOKIE_SECURE=false/)
  assert.match(script, /FormDesk login smoke test/)
})

test('deploy production PassAuth preflight keeps the ESM import out of fragile SSH inline quoting', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-preflight-'))
  const binDir = path.join(tmpdir, 'bin')
  const capturePath = path.join(tmpdir, 'ssh-command.txt')
  const keyPath = path.join(tmpdir, 'deploy.pem')
  const nginxPath = path.join(tmpdir, 'nginx.conf')

  try {
    await mkdir(binDir)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    await writeFile(path.join(binDir, 'rsync'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(
      path.join(binDir, 'ssh'),
      `#!/usr/bin/env bash\nfor arg in "$@"; do printf '%s\\0' "$arg"; done > ${shellSingleQuote(capturePath)}\n`,
    )
    await chmod(path.join(binDir, 'rsync'), 0o755)
    await chmod(path.join(binDir, 'ssh'), 0o755)

    execFileSync('bash', ['scripts/ops/deploy-production.sh'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        TRADA_SKIP_DEPLOY: '',
        TRADA_DEPLOY_ENV_FILE: path.join(tmpdir, 'missing.env'),
        TRADA_DEPLOY_SSH_KEY: keyPath,
        TRADA_DEPLOY_REMOTE: 'deploy@example.invalid',
        TRADA_DEPLOY_REMOTE_ROOT: '/opt/trada',
        TRADA_DEPLOY_SSH_PORT: '22',
        TRADA_DEPLOY_NGINX_CONFIG: nginxPath,
        TRADA_PASSAUTH_WEB_ROOT: '/var/www/passauth',
        TRADA_SELECTOR_WEB_ROOT: '/var/www/trada',
        TRADA_FORMDESK_WEB_ROOT: '/var/www/formdesk',
        TRADA_SEAL_WEB_ROOT: '/var/www/seal',
        TRADA_PASSAUTH_ENV_FILE: '/etc/passauth/passauth.env',
        TRADA_PASSAUTH_DATA_DIR: '/var/lib/passauth',
        TRADA_FORMDESK_SQLITE_PATH: '/var/lib/formdesk/formdesk.sqlite',
        TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: '/etc/formdesk/auth-bridge.env',
        TRADA_FORMDESK_DATA_DIR: '/var/lib/formdesk',
        TRADA_SEAL_SQLITE_PATH: '/var/lib/seal/seal.sqlite',
        TRADA_SEAL_STORAGE_DIR: '/var/lib/seal/uploads',
        TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: '/etc/seal/auth-bridge.env',
        TRADA_NGINX_SITE: '/etc/nginx/sites-available/trada',
      },
      stdio: 'pipe',
    })

    const sshArgs = (await readFile(capturePath)).toString('utf8').split('\0').filter(Boolean)
    assert.equal(sshArgs.length, 6)
    const sshCommand = sshArgs.at(-1) ?? ''
    assert.doesNotMatch(
      sshCommand,
      /from \.\/backend\/apps\/platform\/dist-server\/server\/env\.js/,
      'local shell parsing must not strip quotes around the PassAuth ESM import path',
    )
    assert.doesNotMatch(sshCommand, /node --input-type=module <<NODE/)
    assert.match(sshCommand, /node scripts\/ops\/passauth-production-preflight\.mjs/)

    execFileSync(process.execPath, ['--check', 'scripts/ops/passauth-production-preflight.mjs'], {
      cwd: process.cwd(),
      stdio: 'pipe',
    })
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

async function withCutoverDatabases(assertions) {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-'))
  const platformSqlitePath = path.join(tmpdir, 'platform.sqlite')
  const formdeskSqlitePath = path.join(tmpdir, 'formdesk.sqlite')
  const backupDir = path.join(tmpdir, 'backups')
  const platform = new DatabaseSync(platformSqlitePath)
  const formdesk = new DatabaseSync(formdeskSqlitePath)

  try {
    platform.exec(`
      create table shared_accounts (
        id text primary key,
        username text not null unique,
        password_hash text not null,
        status text not null,
        is_platform_admin integer not null default 0,
        created_at text not null,
        updated_at text not null
      );
      create table shared_sessions (
        id text primary key,
        account_id text not null,
        revoked_at text
      );
      create table module_grants (
        account_id text not null,
        module_key text not null,
        enabled integer not null default 0,
        created_at text not null,
        updated_at text not null,
        primary key (account_id, module_key)
      );
    `)
    formdesk.exec(`
      create table users (
        id text primary key,
        username text not null unique,
        password_hash text not null,
        auth_user_id text
      );
      insert into users(id, username, password_hash) values ('form-user-1', 'target', 'hash');
    `)
    platform.close()
    formdesk.close()

    await assertions({ platformSqlitePath, formdeskSqlitePath, backupDir })
  } finally {
    try {
      platform.close()
    } catch {
      // Already closed.
    }
    try {
      formdesk.close()
    } catch {
      // Already closed.
    }
    await rm(tmpdir, { recursive: true, force: true })
  }
}

function cutoverPlan() {
  return {
    accountsToUpsert: [
      {
        username: 'target',
        passwordHash: 'hash',
        status: 'active',
        isPlatformAdmin: true,
        sources: ['formdesk', 'stoka'],
      },
    ],
    platformAccountsToDisable: [],
    profileLinks: [
      { module: 'formdesk', username: 'target', profileId: 'form-user-1' },
      { module: 'stoka', username: 'target', profileId: 'stoka-user-1' },
    ],
    moduleGrants: [{ username: 'target', moduleKey: 'formdesk', enabled: true }],
    passwordConflicts: [],
  }
}

test('PassAuth required cutover preflights all module links before mutating Platform', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [],
        applyStokaLinksFn: () => {},
      }),
      /Stoka profile missing before cutover apply: target/,
    )

    const db = new DatabaseSync(platformSqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from shared_accounts'), 0)
    } finally {
      db.close()
    }
  })
})

test('PassAuth required cutover writes resumable checkpoints between phases', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const checkpointPath = path.join(backupDir, 'passauth-required-cutover-checkpoints.json')
    const partialCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(partialCheckpoint.phases.platform, true)
    assert.equal(partialCheckpoint.phases.formdesk, true)
    assert.equal(partialCheckpoint.phases.stoka, false)

    let stokaApplyCount = 0
    const result = applyRequiredCutoverPlan({
      plan: cutoverPlan(),
      platformSqlitePath,
      formdeskSqlitePath,
      stokaComposeDir: '/unused',
      backupDir,
      stokaUsers: [{ id: 'stoka-user-1', username: 'target' }],
      applyStokaLinksFn: (_plan, usernameToAccountId) => {
        stokaApplyCount += 1
        assert.match(usernameToAccountId.get('target'), /^auth-user-/)
      },
    })

    const finalCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(result.resumedFromCheckpoint, true)
    assert.equal(stokaApplyCount, 1)
    assert.deepEqual(finalCheckpoint.phases, { platform: true, formdesk: true, stoka: true })
  })
})
