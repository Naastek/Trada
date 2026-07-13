import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { renameSync } from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import {
  backupBeforeApply,
  backupSqliteDatabase,
  buildStokaApplySql,
  buildStokaSummarySql,
  parseArgs,
  pseudonymizedAuthUserId,
  purgeFormdeskSqlite,
  purgeFapiaoRuleSqlite,
  purgePlatformSqlite,
  purgeSealSqlite,
} from './delete-auth-user.mjs'
import {
  applyRequiredCutoverPlan,
  createCutoverBackupManifest,
  writeCutoverCheckpointAtomic,
} from './passauth-required-cutover.mjs'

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

function deployTestEnv({ binDir, keyPath, nginxPath, tmpdir, overrides = {} }) {
  return {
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
    TRADA_FAPIAORULE_WEB_ROOT: '/var/www/fapiaorule',
    TRADA_PASSAUTH_ENV_FILE: '/etc/passauth/passauth.env',
    TRADA_PASSAUTH_DATA_DIR: '/var/lib/passauth',
    TRADA_FORMDESK_SQLITE_PATH: '/var/lib/formdesk/formdesk.sqlite',
    TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: '/etc/formdesk/auth-bridge.env',
    TRADA_FORMDESK_DATA_DIR: '/var/lib/formdesk',
    TRADA_SEAL_SQLITE_PATH: '/var/lib/seal/seal.sqlite',
    TRADA_SEAL_STORAGE_DIR: '/var/lib/seal/uploads',
    TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: '/etc/seal/auth-bridge.env',
    TRADA_FAPIAORULE_SQLITE_PATH: '/var/lib/fapiaorule/fapiaorule.sqlite',
    TRADA_NGINX_SITE: '/etc/nginx/sites-available/trada',
    TRADA_PUBLIC_ORIGIN: 'https://public.example.invalid',
    TRADA_HEALTH_ATTEMPTS: '1',
    TRADA_TEST_REAL_GIT: execFileSync('bash', ['-lc', 'command -v git'], { encoding: 'utf8' }).trim(),
    TRADA_TEST_REPO_ROOT: process.cwd(),
    ...overrides,
  }
}

async function writeCommittedDeployGitFixture(binDir) {
  await writeFile(path.join(binDir, 'git'), `#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" != archive ]]; then
  exec "$TRADA_TEST_REAL_GIT" "$@"
fi
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
"$TRADA_TEST_REAL_GIT" archive --format=tar HEAD | tar -xf - -C "$stage"
# The production script requires this controller to be committed. The fixture
# models that post-commit HEAD while the surrounding test suite is still pre-commit.
install -d "$stage/scripts/ops"
cp "$TRADA_TEST_REPO_ROOT/scripts/ops/deploy-production-remote.sh" \
  "$stage/scripts/ops/deploy-production-remote.sh"
tar -cf - -C "$stage" .
`)
  await chmod(path.join(binDir, 'git'), 0o755)
}

async function writeValidCutoverArtifacts(tmpdir) {
  const passauthPath = path.join(tmpdir, 'passauth.sqlite')
  const formdeskPath = path.join(tmpdir, 'formdesk.sqlite')
  const stokaPath = path.join(tmpdir, 'stoka.sql')
  const passauth = new DatabaseSync(passauthPath)
  const formdesk = new DatabaseSync(formdeskPath)

  try {
    passauth.exec('create table shared_accounts (id text primary key, username text not null)')
    formdesk.exec('create table users (id text primary key, username text not null)')
  } finally {
    passauth.close()
    formdesk.close()
  }

  const stokaTables = ['users', 'customers', 'products', 'warehouses', 'inventories', 'shipments', 'actual_pickups']
  const stokaTableBlocks = stokaTables.map((table) => `CREATE TABLE public.${table} (
    id text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    status text NOT NULL
);
COPY public.${table} (id, created_at, status) FROM stdin;
${table.toUpperCase()}-1\t2026-07-10 00:00:00+00\tactive
\\.
`).join('\n')
  await writeFile(
    stokaPath,
    `-- PostgreSQL database dump
-- Dumped from database version 16.4
-- Dumped by pg_dump version 16.4
SET statement_timeout = 0;
${stokaTableBlocks}
-- PostgreSQL database dump complete
`,
  )

  return { formdeskPath, passauthPath, stokaPath }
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

test('pseudonymizes FapiaoRule audit identity fields and reports them in dry runs', async () => {
  await withTempSqlite('fapiaorule.sqlite', (db) => {
    db.exec(`
      create table fapiaorule_audit_logs (
        id text primary key,
        actor_auth_user_id text not null,
        actor_display_name text not null,
        action text not null,
        category_name text,
        summary text not null,
        created_at text not null
      );
    `)
    db.prepare(
      `insert into fapiaorule_audit_logs (
        id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at
      ) values ('audit-target', ?, 'Target User', 'category_saved', '费用', '保存规则分类：费用', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into fapiaorule_audit_logs (
        id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at
      ) values ('audit-keep', 'auth-user-keep', 'Keep User', 'category_saved', '交通', '保存规则分类：交通', 'now')`,
    ).run()
  }, async (sqlitePath) => {
    const dryRun = purgeFapiaoRuleSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: false })
    assert.deepEqual(dryRun, { auditLogs: 1 })
    assert.deepEqual(
      purgeFapiaoRuleSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true }),
      dryRun,
    )

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.deepEqual(
        { ...db.prepare('select actor_auth_user_id, actor_display_name from fapiaorule_audit_logs where id = ?').get('audit-target') },
        { actor_auth_user_id: pseudonymizedAuthUserId(targetAuthUserId), actor_display_name: '已删除账号' },
      )
      assert.equal(scalar(db, 'select count(*) as value from fapiaorule_audit_logs where actor_auth_user_id = ?', [targetAuthUserId]), 0)
      assert.deepEqual(
        { ...db.prepare('select actor_auth_user_id, actor_display_name from fapiaorule_audit_logs where id = ?').get('audit-keep') },
        { actor_auth_user_id: 'auth-user-keep', actor_display_name: 'Keep User' },
      )
    } finally {
      db.close()
    }
  })
})

test('accepts a dedicated FapiaoRule SQLite path for account-deletion dry runs', () => {
  const options = parseArgs([
    'dry-run',
    '--auth-user-id', targetAuthUserId,
    '--fapiaorule-sqlite', '/private/fapiaorule.sqlite',
    '--skip-stoka',
  ])
  assert.equal(options.fapiaoruleSqlite, '/private/fapiaorule.sqlite')
  assert.equal(options.stokaMode, 'none')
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
  assert.match(summarySql, /platform_session_reauth_blocks/)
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
  assert.match(
    applySql,
    /delete from platform_session_reauth_blocks\s+where stoka_user_id in \(select id from target\)/,
  )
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

    const verification = backupSqliteDatabase(sqlitePath, backupPath)

    assert.equal(verification.path, backupPath)
    assert.ok(verification.sizeBytes > 0)
    assert.match(verification.sha256, /^[a-f0-9]{64}$/)
    assert.equal(verification.quickCheck, 'ok')
    assert.equal((await stat(backupPath)).mode & 0o777, 0o600)

    const backup = new DatabaseSync(backupPath)
    try {
      assert.equal(scalar(backup, 'select count(*) as value from records'), 1)
    } finally {
      backup.close()
    }
  })
})

test('delete-auth backups use a private directory and private artifact modes', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-private-backups-'))
  const backupDir = path.join(tmpdir, 'backups')
  const sourcePaths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
  }

  try {
    for (const [kind, sqlitePath] of Object.entries(sourcePaths)) {
      const db = new DatabaseSync(sqlitePath)
      try {
        const requiredTable = kind === 'platform'
          ? 'shared_accounts'
          : kind === 'formdesk'
            ? 'users'
            : kind === 'seal'
              ? 'seal_profiles'
              : 'fapiaorule_audit_logs'
        db.exec(`create table ${requiredTable} (id text primary key)`)
      } finally {
        db.close()
      }
    }
    await mkdir(backupDir, { mode: 0o777 })
    await chmod(backupDir, 0o777)

    const result = backupBeforeApply({
      backupDir,
      formdeskSqlite: sourcePaths.formdesk,
      platformSqlite: sourcePaths.platform,
      sealSqlite: sourcePaths.seal,
      fapiaoruleSqlite: sourcePaths.fapiaorule,
      stokaMode: 'none',
    })

    assert.equal((await stat(backupDir)).mode & 0o777, 0o700)
    for (const artifact of Object.values(result.artifacts).filter(Boolean)) {
      assert.equal((await stat(artifact.path)).mode & 0o777, 0o600)
    }
    assert.equal((await stat(result.manifestPath)).mode & 0o777, 0o600)
    assert.equal(result.artifacts.fapiaorule.databaseIdentity, 'fapiaorule')
    assert.equal(result.artifacts.fapiaorule.schemaIdentity, 'fapiaorule_audit_logs')
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('SQLite backup identity validation rejects a swapped database schema', async () => {
  await withTempSqlite('swapped.sqlite', (db) => {
    db.exec('create table users (id text primary key)')
  }, async (sqlitePath) => {
    const backupPath = path.join(path.dirname(sqlitePath), 'passauth-backup.sqlite')
    assert.throws(
      () => backupSqliteDatabase(sqlitePath, backupPath, {
        databaseIdentity: 'passauth',
        requiredTable: 'shared_accounts',
      }),
      /passauth.*shared_accounts|schema identity/i,
    )
  })
})

test('shared Stoka backup writer rejects a SET-only pg_dump stub before writing an artifact', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-stoka-stub-'))
  const backupPath = path.join(tmpdir, 'stoka.sql')

  try {
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.writeVerifiedStokaPostgresBackup, 'function')
    assert.throws(
      () => integrity.writeVerifiedStokaPostgresBackup('SET statement_timeout = 0;\n', backupPath),
      /PostgreSQL dump header|database version|critical Stoka|COPY/i,
    )
    await assert.rejects(readFile(backupPath), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('private atomic writer refuses a dangling target entry without replacing it', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-private-atomic-dangling-'))
  const targetPath = path.join(tmpdir, 'backup-manifest.json')

  try {
    await symlink('missing-manifest.json', targetPath)
    const integrity = await import('./backup-integrity.mjs')

    assert.throws(
      () => integrity.writePrivateFileAtomic(targetPath, 'replacement\n'),
      /overwrite|exist|symbolic link/i,
    )
    assert.equal((await lstat(targetPath)).isSymbolicLink(), true)
    assert.deepEqual(
      (await readdir(tmpdir)).filter((entry) => entry.endsWith('.tmp')),
      [],
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('private atomic writer publishes exactly one winner under concurrent no-overwrite calls', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-private-atomic-concurrent-'))
  const targetPath = path.join(tmpdir, 'backup-manifest.json')
  const startPath = path.join(tmpdir, 'start')
  const workerCount = 8
  const workerSource = `
    import { existsSync, writeFileSync } from 'node:fs'
    import { writePrivateFileAtomic } from './scripts/ops/backup-integrity.mjs'
    const [targetPath, startPath, readyPath, marker] = process.argv.slice(1)
    writeFileSync(readyPath, '')
    const waitArray = new Int32Array(new SharedArrayBuffer(4))
    while (!existsSync(startPath)) Atomics.wait(waitArray, 0, 0, 5)
    try {
      writePrivateFileAtomic(targetPath, Buffer.alloc(8 * 1024 * 1024, Number(marker)))
      process.exit(0)
    } catch {
      process.exit(3)
    }
  `

  try {
    const workers = Array.from({ length: workerCount }, (_, index) => {
      const readyPath = path.join(tmpdir, `ready-${index}`)
      const child = spawn(process.execPath, [
        '--input-type=module',
        '-e',
        workerSource,
        targetPath,
        startPath,
        readyPath,
        String(index + 1),
      ], { cwd: process.cwd(), stdio: 'ignore' })
      return {
        child,
        readyPath,
        completion: new Promise((resolve, reject) => {
          child.once('error', reject)
          child.once('exit', (code, signal) => resolve({ code, signal }))
        }),
      }
    })

    const readyDeadline = Date.now() + 5_000
    while (Date.now() < readyDeadline) {
      const ready = await Promise.all(workers.map(async ({ readyPath }) => {
        try {
          return (await stat(readyPath)).isFile()
        } catch {
          return false
        }
      }))
      if (ready.every(Boolean)) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(
      (await Promise.all(workers.map(async ({ readyPath }) => {
        try {
          return (await stat(readyPath)).isFile()
        } catch {
          return false
        }
      }))).every(Boolean),
      true,
      'all atomic writer workers must reach the start barrier',
    )

    await writeFile(startPath, 'go\n')
    const results = await Promise.all(workers.map(({ completion }) => completion))
    assert.equal(results.filter(({ code }) => code === 0).length, 1)
    assert.equal(results.filter(({ code }) => code === 3).length, workerCount - 1)
    assert.equal((await readFile(targetPath)).length, 8 * 1024 * 1024)
    assert.equal((await stat(targetPath)).nlink, 1)
    assert.deepEqual(
      (await readdir(tmpdir)).filter((entry) => entry.endsWith('.tmp')),
      [],
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('private atomic writer rejects a published artifact with an unexpected extra hard link', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-private-atomic-hardlink-'))
  const targetPath = path.join(tmpdir, 'backup-manifest.json')
  const extraPath = path.join(tmpdir, 'unexpected-hardlink.json')

  try {
    const integrity = await import('./backup-integrity.mjs')
    assert.throws(
      () => integrity.writePrivateFileAtomic(targetPath, 'verified\n', {
        linkSyncFn: (temporaryPath, destinationPath) => {
          execFileSync('ln', [temporaryPath, destinationPath])
          execFileSync('ln', [temporaryPath, extraPath])
        },
      }),
      /hard link|link count|nlink|private file/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('stable private file validation rejects an inode replacement during inspection', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-stable-private-file-'))
  const filePath = path.join(tmpdir, 'artifact.sqlite')
  const replacementPath = path.join(tmpdir, 'replacement.sqlite')
  const displacedPath = path.join(tmpdir, 'displaced.sqlite')

  try {
    await writeFile(filePath, 'original')
    await writeFile(replacementPath, 'replacement')
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.withStablePrivateRegularFile, 'function')

    assert.throws(
      () => integrity.withStablePrivateRegularFile(filePath, () => {
        renameSync(filePath, displacedPath)
        renameSync(replacementPath, filePath)
      }),
      /changed|identity|stable|replaced/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('delete-auth backup workflow writes a versioned identity and hash manifest through the shared gate', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-manifest-'))

  try {
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.writeBackupIntegrityManifest, 'function')
    const artifactPath = path.join(tmpdir, 'passauth.sqlite')
    await writeFile(artifactPath, 'verified-fixture')
    const result = integrity.writeBackupIntegrityManifest({
      artifacts: {
        passauth: {
          databaseIdentity: 'passauth',
          format: 'sqlite3',
          path: artifactPath,
          schemaIdentity: 'shared_accounts',
          sha256: integrity.sha256Buffer(Buffer.from('verified-fixture')),
          sizeBytes: 16,
          source: 'passauth-sqlite',
        },
      },
      directory: tmpdir,
      operation: 'delete-auth-user',
    })
    assert.equal(result.manifest.schemaVersion, 2)
    assert.equal(result.manifest.artifacts.passauth.filename, 'passauth.sqlite')
    assert.equal(result.manifest.artifacts.passauth.schemaIdentity, 'shared_accounts')
    const deleteScript = await readFile(new URL('./delete-auth-user.mjs', import.meta.url), 'utf8')
    assert.match(deleteScript, /writeBackupIntegrityManifest/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy production units force production env and secure FormDesk cookies', async () => {
  const script = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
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

test('deploy waits for every backend and the HTTPS edge before reporting success', async () => {
  const script = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
  const launcher = await readFile(new URL('./deploy-production.sh', import.meta.url), 'utf8')

  assert.match(script, /wait_for_http_status\(\)/)
  assert.match(script, /systemctl is-active --quiet passauth/)
  assert.match(script, /systemctl is-active --quiet formdesk/)
  assert.match(script, /systemctl is-active --quiet seal/)
  assert.match(script, /systemctl is-active --quiet fapiaorule/)
  assert.match(script, /127\.0\.0\.1:5176\/api\/auth\/me/)
  assert.match(script, /127\.0\.0\.1:8791\/api\/bootstrap/)
  assert.match(script, /127\.0\.0\.1:3000\/api\/health/)
  assert.match(script, /127\.0\.0\.1:8792\/api\/bootstrap/)
  assert.match(script, /127\.0\.0\.1:8793\/internal\/platform\/health/)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/passauth\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/formdesk\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/stoka\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/seal\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/fapiaorule\//)
  assert.match(launcher, /require_value TRADA_PUBLIC_ORIGIN/)
  assert.match(launcher, /wait_for_public_status public-passauth/)
  assert.doesNotMatch(launcher.match(/wait_for_public_status\(\)[\s\S]*?^\}/m)?.[0] ?? '', /-k/)
})

test('deploy fails when the configured public-origin certificate or HTTP smoke fails', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-public-smoke-'))
  const binDir = path.join(tmpdir, 'bin')
  const keyPath = path.join(tmpdir, 'deploy.pem')
  const nginxPath = path.join(tmpdir, 'nginx.conf')

  try {
    await mkdir(binDir)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    await writeFile(path.join(binDir, 'rsync'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(path.join(binDir, 'ssh'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\necho 000\nexit 60\n')
    await writeCommittedDeployGitFixture(binDir)
    await Promise.all(['rsync', 'ssh', 'curl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const certificateFailure = spawnSync('bash', ['scripts/ops/deploy-production.sh'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({ binDir, keyPath, nginxPath, tmpdir }),
    })

    assert.notEqual(certificateFailure.status, 0)
    assert.match(certificateFailure.stderr, /public.*trada-selector|trada-selector.*public/i)

    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nprintf "503"\nexit 0\n')
    const httpFailure = spawnSync('bash', ['scripts/ops/deploy-production.sh'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({ binDir, keyPath, nginxPath, tmpdir }),
    })
    assert.notEqual(httpFailure.status, 0)
    assert.match(httpFailure.stderr, /expected \[200\], got 503/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy rejects an SSH option-like remote before invoking rsync or ssh', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-remote-injection-'))
  const binDir = path.join(tmpdir, 'bin')
  const keyPath = path.join(tmpdir, 'deploy.pem')
  const nginxPath = path.join(tmpdir, 'nginx.conf')
  const invokedPath = path.join(tmpdir, 'transport-invoked')

  try {
    await mkdir(binDir)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    for (const name of ['rsync', 'ssh']) {
      await writeFile(
        path.join(binDir, name),
        `#!/usr/bin/env bash\nprintf invoked > ${shellSingleQuote(invokedPath)}\nexit 0\n`,
      )
      await chmod(path.join(binDir, name), 0o755)
    }
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nprintf "200"\n')
    await chmod(path.join(binDir, 'curl'), 0o755)

    const result = spawnSync('bash', ['scripts/ops/deploy-production.sh'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({
        binDir,
        keyPath,
        nginxPath,
        tmpdir,
        overrides: { TRADA_DEPLOY_REMOTE: '-oProxyCommand=touch /tmp/injected' },
      }),
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /TRADA_DEPLOY_REMOTE.*user@host|invalid deploy remote/i)
    await assert.rejects(readFile(invokedPath), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx config install refuses to overwrite when the live-config backup fails', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-backup-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const missingBackupPath = path.join(tmpdir, 'missing', 'live.conf.bak')

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, 'new config\n')
    await writeFile(sitePath, 'old config\n')
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await chmod(path.join(binDir, 'sudo'), 0o755)

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, missingBackupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), 'old config\n')
    assert.match(result.stderr, /backup.*failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx candidate copy failure cannot partially overwrite the live config', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-candidate-copy-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const cpCountPath = path.join(tmpdir, 'cp-count')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(
      path.join(binDir, 'sudo'),
      `#!/usr/bin/env bash
if [[ "$1" == "cp" ]]; then
  count=0
  [[ -f ${shellSingleQuote(cpCountPath)} ]] && count=$(<${shellSingleQuote(cpCountPath)})
  count=$((count + 1))
  printf '%s' "$count" > ${shellSingleQuote(cpCountPath)}
  if [[ "$count" == "2" ]]; then
    destination="\${!#}"
    printf 'partial candidate' > "$destination"
    exit 74
  fi
fi
"$@"
`,
    )
    await chmod(path.join(binDir, 'sudo'), 0o755)

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` } },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
    assert.match(result.stderr, /candidate.*copy|install failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy delegates Nginx replacement to the fail-closed transaction script', async () => {
  const script = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')

  assert.match(script, /bash scripts\/ops\/install-nginx-config\.sh/)
  assert.doesNotMatch(script, /cp -f .*nginx_site.*\|\| true/)
})

test('Nginx config install reports and propagates a restore failure', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-restore-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const cpCountPath = path.join(tmpdir, 'cp-count')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(
      path.join(binDir, 'sudo'),
      `#!/usr/bin/env bash
if [[ "$1" == "cp" ]]; then
  count=0
  [[ -f ${shellSingleQuote(cpCountPath)} ]] && count=$(<${shellSingleQuote(cpCountPath)})
  count=$((count + 1))
  printf '%s' "$count" > ${shellSingleQuote(cpCountPath)}
  if [[ "$count" == "3" ]]; then exit 73; fi
fi
"$@"
`,
    )
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 1\n')
    await Promise.all(['sudo', 'nginx'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), newConfig)
    assert.match(result.stderr, /restore failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx config install restores the previous file when validation fails', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-restore-success-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 1\n')
    await Promise.all(['sudo', 'nginx'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx reload failure atomically restores and reloads the previous config', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-reload-rollback-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const reloadCountPath = path.join(tmpdir, 'reload-count')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(
      path.join(binDir, 'systemctl'),
      `#!/usr/bin/env bash
count=0
[[ -f ${shellSingleQuote(reloadCountPath)} ]] && count=$(<${shellSingleQuote(reloadCountPath)})
count=$((count + 1))
printf '%s' "$count" > ${shellSingleQuote(reloadCountPath)}
[[ "$count" == "1" ]] && exit 75
exit 0
`,
    )
    await Promise.all(['sudo', 'nginx', 'systemctl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
    assert.equal(await readFile(reloadCountPath, 'utf8'), '2')
    assert.match(result.stderr, /reload failed.*restor/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx replacement rejects a candidate that drops live non-Trada locations', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-preserve-locations-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const oldConfig = `server {
  location /trada/ { proxy_pass http://trada; }
  location   /hwsc/   { proxy_pass http://hwsc; }
  location ~ ^/cogentia/(api|assets)/ { proxy_pass http://cogentia; }
}
`
  const candidateConfig = `server {
  location /trada/ { proxy_pass http://new-trada; }
}
`

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, candidateConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(path.join(binDir, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n')
    await Promise.all(['sudo', 'nginx', 'systemctl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
    assert.match(result.stderr, /non-Trada location.*(?:hwsc|cogentia)|preserv.*location/i)

    const preservingCandidate = `server {
  location /trada/ { proxy_pass http://new-trada; }
  location /hwsc/ { proxy_pass http://hwsc; }
  location   ~   ^/cogentia/(api|assets)/   { proxy_pass http://cogentia; }
}
`
    await writeFile(sourcePath, preservingCandidate)
    const preservingResult = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )
    assert.equal(preservingResult.status, 0, preservingResult.stderr)
    assert.equal(await readFile(sitePath, 'utf8'), preservingCandidate)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx installer fails closed when live-config existence cannot be determined', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-existence-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const mutationMarker = path.join(tmpdir, 'mutation-attempted')

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, 'new config\n')
    await writeFile(sitePath, 'old config\n')
    await writeFile(
      path.join(binDir, 'sudo'),
      `#!/usr/bin/env bash
if [[ "$1" == "test" ]]; then exit 76; fi
printf mutation > ${shellSingleQuote(mutationMarker)}
"$@"
`,
    )
    await chmod(path.join(binDir, 'sudo'), 0o755)

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), 'old config\n')
    await assert.rejects(readFile(backupPath), /ENOENT/)
    await assert.rejects(readFile(mutationMarker), /ENOENT/)
    assert.match(result.stderr, /existence check failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects empty backup artifacts before applying changes', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-backups-'))

  try {
    await writeFile(path.join(tmpdir, 'passauth.sqlite'), '')
    await writeFile(path.join(tmpdir, 'formdesk.sqlite'), '')
    await writeFile(path.join(tmpdir, 'stoka.sql'), '')
    await writeFile(
      path.join(tmpdir, 'backup-manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        artifacts: {
          passauth: { databaseIdentity: 'passauth', filename: 'passauth.sqlite', sha256: '0'.repeat(64), sizeBytes: 0, source: 'passauth-sqlite' },
          formdesk: { databaseIdentity: 'formdesk', filename: 'formdesk.sqlite', sha256: '0'.repeat(64), sizeBytes: 0, source: 'formdesk-sqlite' },
          stoka: { databaseIdentity: 'stoka', filename: 'stoka.sql', sha256: '0'.repeat(64), sizeBytes: 0, source: 'stoka-postgres' },
        },
      }),
    )
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.equal(typeof cutover.validateCutoverBackups, 'function')
    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /passauth\.sqlite.*empty|invalid/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects otherwise valid artifacts when the versioned manifest is missing', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-missing-manifest-'))

  try {
    await writeValidCutoverArtifacts(tmpdir)
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /manifest/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover accepts verified SQLite and PostgreSQL backup artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-valid-backups-'))

  try {
    await writeValidCutoverArtifacts(tmpdir)
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.equal(typeof cutover.createCutoverBackupManifest, 'function')
    const manifest = cutover.createCutoverBackupManifest(tmpdir)
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.artifacts.passauth.format, 'sqlite3')
    assert.equal(manifest.artifacts.passauth.schemaIdentity, 'shared_accounts')
    assert.equal(manifest.artifacts.formdesk.schemaIdentity, 'users')
    assert.equal(manifest.artifacts.stoka.format, 'postgresql-plain')
    assert.equal(manifest.artifacts.stoka.dumpedFromVersion, '16.4')
    assert.equal(manifest.artifacts.stoka.pgDumpVersion, '16.4')
    assert.deepEqual(manifest.artifacts.stoka.criticalTables, [
      'users', 'customers', 'products', 'warehouses', 'inventories', 'shipments', 'actual_pickups',
    ])
    assert.equal(typeof cutover.validateCutoverBackups, 'function')
    const verification = cutover.validateCutoverBackups(tmpdir)
    assert.equal(verification.passauth.quickCheck, 'ok')
    assert.equal(verification.formdesk.quickCheck, 'ok')
    assert.match(verification.passauth.sha256, /^[a-f0-9]{64}$/)
    assert.equal(verification.passauth.databaseIdentity, 'passauth')
    assert.equal(verification.formdesk.databaseIdentity, 'formdesk')
    assert.equal(verification.stoka.databaseIdentity, 'stoka')
    assert.ok(verification.stoka.sizeBytes > 0)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects swapped PassAuth and FormDesk SQLite artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-swapped-backups-'))

  try {
    const { formdeskPath, passauthPath } = await writeValidCutoverArtifacts(tmpdir)
    const cutover = await import('./passauth-required-cutover.mjs')
    cutover.createCutoverBackupManifest(tmpdir)
    const passauthContents = await readFile(passauthPath)
    const formdeskContents = await readFile(formdeskPath)
    await writeFile(passauthPath, formdeskContents)
    await writeFile(formdeskPath, passauthContents)

    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /passauth.*schema|shared_accounts/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects stub and truncated PostgreSQL dumps', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-truncated-stoka-'))

  try {
    const { stokaPath } = await writeValidCutoverArtifacts(tmpdir)
    const cutover = await import('./passauth-required-cutover.mjs')
    cutover.createCutoverBackupManifest(tmpdir)

    await writeFile(stokaPath, '-- PostgreSQL database dump\n-- Dumped from database version 16.4\n-- Dumped by pg_dump version 16.4\nSET statement_timeout = 0;\n-- PostgreSQL database dump complete\n')
    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /schema marker/i)

    await writeFile(stokaPath, '-- PostgreSQL database dump\n-- Dumped from database version 16.4\n-- Dumped by pg_dump version 16.4\nCREATE TABLE public.users (id text);\n')
    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /truncated|completion footer/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects a tiny PostgreSQL stub even when all three legacy markers are present', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-tiny-stoka-stub-'))

  try {
    const { stokaPath } = await writeValidCutoverArtifacts(tmpdir)
    await writeFile(
      stokaPath,
      '-- PostgreSQL database dump\n-- Dumped from database version 16.4\n-- Dumped by pg_dump version 16.4\nCREATE TABLE public.users (\n);\n-- PostgreSQL database dump complete\n',
    )
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.throws(() => cutover.createCutoverBackupManifest(tmpdir), /COPY|substantive|stub/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects PostgreSQL dumps without source and pg_dump version identity', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-unversioned-stoka-'))

  try {
    const { stokaPath } = await writeValidCutoverArtifacts(tmpdir)
    await writeFile(
      stokaPath,
      '-- PostgreSQL database dump\nCREATE TABLE public.users (id text);\nCOPY public.users (id) FROM stdin;\nUSER-1\n\\.\n-- PostgreSQL database dump complete\n',
    )
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.throws(() => cutover.createCutoverBackupManifest(tmpdir), /database version|pg_dump version/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects a users-only dump that lacks the critical Stoka schema and content', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-users-only-stoka-'))

  try {
    const { stokaPath } = await writeValidCutoverArtifacts(tmpdir)
    await writeFile(
      stokaPath,
      `-- PostgreSQL database dump
-- Dumped from database version 16.4
-- Dumped by pg_dump version 16.4
CREATE TABLE public.users (id text, username text);
COPY public.users (id, username) FROM stdin;
USER-1\tadmin
\\.
-- PostgreSQL database dump complete
`,
    )
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.throws(() => cutover.createCutoverBackupManifest(tmpdir), /critical Stoka table|customers|substantive/i)
    assert.ok((await readFile(stokaPath)).length > 0)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects a manifest hash mismatch', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-hash-mismatch-'))

  try {
    await writeValidCutoverArtifacts(tmpdir)
    const cutover = await import('./passauth-required-cutover.mjs')
    const manifest = cutover.createCutoverBackupManifest(tmpdir)
    manifest.artifacts.passauth.sha256 = '0'.repeat(64)
    await writeFile(path.join(tmpdir, 'backup-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /SHA-256 mismatch for passauth/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover manifest mode writes the versioned artifact manifest without production env', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-manifest-cli-'))

  try {
    await writeValidCutoverArtifacts(tmpdir)
    const result = spawnSync(
      process.execPath,
      ['scripts/ops/passauth-required-cutover.mjs', 'manifest', '--backup-dir', tmpdir],
      { cwd: process.cwd(), encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } },
    )

    assert.equal(result.status, 0, result.stderr)
    const manifest = JSON.parse(await readFile(path.join(tmpdir, 'backup-manifest.json'), 'utf8'))
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.artifacts.passauth.databaseIdentity, 'passauth')
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects a symlinked backup directory', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-symlink-dir-'))
  const backupDir = path.join(tmpdir, 'backups')
  const aliasDir = path.join(tmpdir, 'backup-alias')

  try {
    await mkdir(backupDir)
    await writeValidCutoverArtifacts(backupDir)
    await symlink(backupDir, aliasDir, 'dir')

    assert.throws(
      () => createCutoverBackupManifest(aliasDir),
      /symbolic link|symlink|directory/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects symlinked backup artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-symlink-artifact-'))
  const backupDir = path.join(tmpdir, 'backups')
  const externalPath = path.join(tmpdir, 'external-passauth.sqlite')

  try {
    await mkdir(backupDir)
    const { passauthPath } = await writeValidCutoverArtifacts(backupDir)
    await rename(passauthPath, externalPath)
    await symlink(externalPath, passauthPath)

    assert.throws(
      () => createCutoverBackupManifest(backupDir),
      /symbolic link|symlink|regular file/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects hard-linked backup and control artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-hardlink-artifacts-'))
  const backupDir = path.join(tmpdir, 'backups')

  try {
    await mkdir(backupDir)
    const { passauthPath } = await writeValidCutoverArtifacts(backupDir)
    await link(passauthPath, path.join(tmpdir, 'passauth-alias.sqlite'))
    assert.throws(
      () => createCutoverBackupManifest(backupDir),
      /hard link|link count|nlink|regular file/i,
    )

    await rm(path.join(tmpdir, 'passauth-alias.sqlite'))
    createCutoverBackupManifest(backupDir)
    const manifestPath = path.join(backupDir, 'backup-manifest.json')
    await link(manifestPath, path.join(tmpdir, 'manifest-alias.json'))
    const cutover = await import('./passauth-required-cutover.mjs')
    assert.throws(
      () => cutover.validateCutoverBackups(backupDir),
      /hard link|link count|nlink|regular file/i,
    )

    await rm(path.join(tmpdir, 'manifest-alias.json'))
    const checkpointPath = path.join(backupDir, 'passauth-required-cutover-checkpoints.json')
    await writeFile(checkpointPath, '{}\n')
    await link(checkpointPath, path.join(tmpdir, 'checkpoint-alias.json'))
    assert.throws(
      () => cutover.validateCutoverBackups(backupDir),
      /hard link|link count|nlink|regular file/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('cutover live SQLite databases must be distinct from their backup artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-live-backup-hardlink-'))
  const livePath = path.join(tmpdir, 'platform.sqlite')
  const backupPath = path.join(tmpdir, 'passauth.sqlite')

  try {
    await writeFile(livePath, 'sqlite fixture')
    await link(livePath, backupPath)
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.assertDistinctStableRegularFiles, 'function')
    assert.throws(
      () => integrity.assertDistinctStableRegularFiles(livePath, backupPath, {
        firstLabel: 'PassAuth live SQLite',
        secondLabel: 'PassAuth backup',
      }),
      /same file|same inode|hard link|distinct/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects symlinked manifest and checkpoint files', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-symlink-control-files-'))

  try {
    const manifestBackupDir = path.join(tmpdir, 'manifest-backups')
    await mkdir(manifestBackupDir)
    await writeValidCutoverArtifacts(manifestBackupDir)
    const externalManifestPath = path.join(tmpdir, 'external-manifest.json')
    await writeFile(externalManifestPath, '{}\n')
    await symlink(externalManifestPath, path.join(manifestBackupDir, 'backup-manifest.json'))
    assert.throws(
      () => createCutoverBackupManifest(manifestBackupDir),
      /symbolic link|symlink|regular file/i,
    )

    const checkpointBackupDir = path.join(tmpdir, 'checkpoint-backups')
    await mkdir(checkpointBackupDir)
    await writeValidCutoverArtifacts(checkpointBackupDir)
    createCutoverBackupManifest(checkpointBackupDir)
    const externalCheckpointPath = path.join(tmpdir, 'external-checkpoint.json')
    await writeFile(externalCheckpointPath, '{}\n')
    await symlink(
      externalCheckpointPath,
      path.join(checkpointBackupDir, 'passauth-required-cutover-checkpoints.json'),
    )
    const cutover = await import('./passauth-required-cutover.mjs')
    assert.throws(
      () => cutover.validateCutoverBackups(checkpointBackupDir),
      /symbolic link|symlink|regular file/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects a non-regular artifact before changing its mode', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-non-regular-artifact-'))
  const backupDir = path.join(tmpdir, 'backups')

  try {
    await mkdir(backupDir)
    const { passauthPath } = await writeValidCutoverArtifacts(backupDir)
    await rename(passauthPath, `${passauthPath}.displaced`)
    await mkdir(passauthPath, { mode: 0o755 })
    await chmod(passauthPath, 0o755)

    assert.throws(() => createCutoverBackupManifest(backupDir))
    assert.equal((await stat(passauthPath)).mode & 0o777, 0o755)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover secures backup artifacts and manifest under umask 022', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-private-backups-'))
  const originalUmask = process.umask(0o022)

  try {
    const artifacts = await writeValidCutoverArtifacts(tmpdir)
    await chmod(tmpdir, 0o755)
    await Promise.all(Object.values(artifacts).map((artifactPath) => chmod(artifactPath, 0o644)))

    createCutoverBackupManifest(tmpdir)

    const manifestPath = path.join(tmpdir, 'backup-manifest.json')
    assert.equal((await stat(tmpdir)).mode & 0o777, 0o700)
    for (const artifactPath of Object.values(artifacts)) {
      assert.equal((await stat(artifactPath)).mode & 0o777, 0o600)
    }
    assert.equal((await stat(manifestPath)).mode & 0o777, 0o600)
    assert.deepEqual(
      (await readdir(tmpdir)).filter((entry) => entry.endsWith('.tmp')),
      [],
    )

    const checkpointPath = path.join(tmpdir, 'passauth-required-cutover-checkpoints.json')
    await writeFile(checkpointPath, '{}\n')
    await chmod(tmpdir, 0o755)
    await chmod(manifestPath, 0o644)
    await chmod(checkpointPath, 0o644)
    await Promise.all(Object.values(artifacts).map((artifactPath) => chmod(artifactPath, 0o644)))

    const cutover = await import('./passauth-required-cutover.mjs')
    cutover.validateCutoverBackups(tmpdir)

    assert.equal((await stat(tmpdir)).mode & 0o777, 0o700)
    for (const artifactPath of Object.values(artifacts)) {
      assert.equal((await stat(artifactPath)).mode & 0o777, 0o600)
    }
    assert.equal((await stat(manifestPath)).mode & 0o777, 0o600)
    assert.equal((await stat(checkpointPath)).mode & 0o777, 0o600)
  } finally {
    process.umask(originalUmask)
    await rm(tmpdir, { recursive: true, force: true })
  }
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
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nprintf "200"\n')
    await writeFile(
      path.join(binDir, 'ssh'),
      `#!/usr/bin/env bash\nfor arg in "$@"; do printf '%s\\0' "$arg"; done > ${shellSingleQuote(capturePath)}\n`,
    )
    await writeCommittedDeployGitFixture(binDir)
    await chmod(path.join(binDir, 'rsync'), 0o755)
    await chmod(path.join(binDir, 'ssh'), 0o755)
    await chmod(path.join(binDir, 'curl'), 0o755)

    execFileSync('bash', ['scripts/ops/deploy-production.sh'], {
      cwd: process.cwd(),
      env: deployTestEnv({ binDir, keyPath, nginxPath, tmpdir }),
      stdio: 'pipe',
    })

    const sshArgs = (await readFile(capturePath)).toString('utf8').split('\0').filter(Boolean)
    assert.equal(sshArgs.length, 6)
    const sshCommand = sshArgs.at(-1) ?? ''
    assert.match(sshCommand, /^bash -s -- (?:[A-Za-z0-9+/=]+ ?)+$/)
    const remoteScript = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
    assert.doesNotMatch(remoteScript, /from \.\/backend\/apps\/platform\/dist-server\/server\/env\.js/)
    assert.doesNotMatch(remoteScript, /node --input-type=module <<NODE/)
    assert.match(remoteScript, /node scripts\/ops\/passauth-production-preflight\.mjs/)

    execFileSync(process.execPath, ['--check', 'scripts/ops/passauth-production-preflight.mjs'], {
      cwd: process.cwd(),
      stdio: 'pipe',
    })
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy uses real rsync for a remote root with spaces, apostrophes, and a leading hyphen', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-quoting-'))
  const binDir = path.join(tmpdir, 'bin')
  const keyDir = path.join(tmpdir, "keys O'Hare")
  const keyPath = path.join(keyDir, 'deploy key.pem')
  const nginxPath = path.join(tmpdir, "Nginx O'Hare.conf")
  const sshCapturePath = path.join(tmpdir, 'ssh-args.bin')
  const rsyncSshCapturePath = path.join(tmpdir, 'rsync-ssh-args.bin')
  const remoteRsyncCommandCapturePath = path.join(tmpdir, 'remote-rsync-command.txt')
  const remoteRsyncProtocolCapturePath = path.join(tmpdir, 'remote-rsync-protocol.bin')
  const remoteScriptCapturePath = path.join(tmpdir, 'remote-script.sh')
  const rsyncRelayPath = path.join(tmpdir, 'rsync-relay.mjs')
  const remoteRoot = path.join(tmpdir, "-Trada O'Hare;exit 91")
  const remoteValues = [
    remoteRoot,
    "/var/www/-PassAuth O'Hare",
    "/var/www/selector O'Hare",
    "/var/www/FormDesk O'Hare",
    "/var/www/Seal O'Hare",
    "/var/www/FapiaoRule O'Hare",
    "/etc/PassAuth O'Hare/passauth.env",
    "/var/lib/PassAuth O'Hare",
    "/var/lib/FormDesk O'Hare/formdesk.sqlite",
    "/etc/FormDesk O'Hare/auth-bridge.env",
    "/var/lib/FormDesk O'Hare",
    "/var/lib/Seal O'Hare/seal.sqlite",
    "/var/lib/Seal O'Hare/uploads",
    "/etc/Seal O'Hare/auth-bridge.env",
    "/var/lib/FapiaoRule O'Hare/fapiaorule.sqlite",
    "/etc/nginx/sites-available/Trada O'Hare",
    "/etc/nginx/sites-available/Trada O'Hare.bak",
    '1',
  ]

  try {
    await mkdir(binDir)
    await mkdir(keyDir)
    await mkdir(remoteRoot)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    await writeFile(
      rsyncRelayPath,
      `import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { PassThrough } from 'node:stream'

const [capturePath, remoteCommand] = process.argv.slice(2)
const child = spawn('bash', ['-c', remoteCommand], { stdio: ['pipe', 'pipe', 'inherit'] })
const capture = createWriteStream(capturePath)
const tee = new PassThrough()

process.stdin.pipe(tee)
tee.pipe(child.stdin)
tee.pipe(capture)
child.stdout.pipe(process.stdout)

const childDone = new Promise((resolve, reject) => {
  child.once('error', reject)
  child.once('close', (code) => resolve(code))
})
const captureDone = new Promise((resolve, reject) => {
  capture.once('error', reject)
  capture.once('finish', resolve)
})
const code = await childDone
tee.unpipe(capture)
capture.end()
await captureDone
await new Promise((resolve) => process.stdout.write('', resolve))
process.exit(code ?? 1)
`,
    )
    await writeFile(
      path.join(binDir, 'ssh'),
      `#!/usr/bin/env bash
set -euo pipefail
args=("$@")
index=0
while (( index < \${#args[@]} )); do
  case "\${args[$index]}" in
    -i|-p) index=$((index + 2)) ;;
    *) break ;;
  esac
done
host="\${args[$index]}"
index=$((index + 1))
command_parts=("\${args[@]:$index}")
remote_command="\${command_parts[*]}"

if [[ "\${remote_command:0:10}" == "bash -s --" ]]; then
  for arg in "$@"; do printf '%s\\0' "$arg"; done > ${shellSingleQuote(sshCapturePath)}
  tee ${shellSingleQuote(remoteScriptCapturePath)} >/dev/null
  exit 0
fi

for arg in "$@"; do printf '%s\\0' "$arg"; done > ${shellSingleQuote(rsyncSshCapturePath)}
printf '%s' "$remote_command" > ${shellSingleQuote(remoteRsyncCommandCapturePath)}
exec ${shellSingleQuote(process.execPath)} ${shellSingleQuote(rsyncRelayPath)} ${shellSingleQuote(remoteRsyncProtocolCapturePath)} "$remote_command"
`,
    )
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nprintf "200"\n')
    await writeCommittedDeployGitFixture(binDir)
    await Promise.all(['ssh', 'curl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const realRsync = execFileSync('bash', ['-lc', 'command -v rsync'], { encoding: 'utf8' }).trim()
    assert.match(realRsync, /\/rsync$/)

    const result = spawnSync('bash', ['scripts/ops/deploy-production.sh'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({
        binDir,
        keyPath,
        nginxPath,
        tmpdir,
        overrides: {
          TRADA_DEPLOY_REMOTE_ROOT: remoteValues[0],
          TRADA_DEPLOY_SSH_PORT: '2222',
          TRADA_PASSAUTH_WEB_ROOT: remoteValues[1],
          TRADA_SELECTOR_WEB_ROOT: remoteValues[2],
          TRADA_FORMDESK_WEB_ROOT: remoteValues[3],
          TRADA_SEAL_WEB_ROOT: remoteValues[4],
          TRADA_FAPIAORULE_WEB_ROOT: remoteValues[5],
          TRADA_PASSAUTH_ENV_FILE: remoteValues[6],
          TRADA_PASSAUTH_DATA_DIR: remoteValues[7],
          TRADA_FORMDESK_SQLITE_PATH: remoteValues[8],
          TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: remoteValues[9],
          TRADA_FORMDESK_DATA_DIR: remoteValues[10],
          TRADA_SEAL_SQLITE_PATH: remoteValues[11],
          TRADA_SEAL_STORAGE_DIR: remoteValues[12],
          TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: remoteValues[13],
          TRADA_FAPIAORULE_SQLITE_PATH: remoteValues[14],
          TRADA_NGINX_SITE: remoteValues[15],
        },
      }),
    })

    const remoteRsyncCommand = await readFile(remoteRsyncCommandCapturePath, 'utf8').catch(() => '<not captured>')
    assert.equal(result.status, 0, `${result.stderr}\nremote rsync command: ${remoteRsyncCommand}`)
    const sshArgs = (await readFile(sshCapturePath)).toString('utf8').split('\0').filter(Boolean)
    const remoteCommand = sshArgs.at(-1) ?? ''
    const encodedArgs = remoteCommand.match(/^bash -s -- ([A-Za-z0-9+/= ]+)$/)?.[1].split(' ') ?? []
    const decodedArgs = encodedArgs.map((value) => Buffer.from(value, 'base64').toString('utf8'))
    assert.deepEqual(decodedArgs.slice(0, 18), remoteValues)
    assert.match(decodedArgs[18], /^[a-f0-9]+-[0-9]{8}T[0-9]{6}Z-[0-9]+$/)
    assert.equal(decodedArgs[19], 'https://public.example.invalid')

    const remoteScript = await readFile(remoteScriptCapturePath, 'utf8')
    const syntax = spawnSync('bash', ['-n'], { encoding: 'utf8', input: remoteScript })
    assert.equal(syntax.status, 0, syntax.stderr)

    const rsyncSshArgs = (await readFile(rsyncSshCapturePath)).toString('utf8').split('\0').filter(Boolean)
    assert.deepEqual(rsyncSshArgs.slice(0, 5), ['-i', keyPath, '-p', '2222', 'deploy@example.invalid'])
    const incomingRoot = path.join(remoteRoot, '.trada-deploy', `incoming-${decodedArgs[18]}`)
    const encodedRemoteRoot = Buffer.from(incomingRoot, 'utf8').toString('base64')
    assert.match(remoteRsyncCommand, /cd --/)
    assert.match(remoteRsyncCommand, /base64 -d/)
    assert.ok(remoteRsyncCommand.includes(encodedRemoteRoot))
    assert.ok(!remoteRsyncCommand.includes(remoteRoot))

    const rsyncProtocol = await readFile(remoteRsyncProtocolCapturePath)
    assert.ok(rsyncProtocol.length > 0)
    assert.equal(
      await readFile(path.join(incomingRoot, 'package.json'), 'utf8'),
      execFileSync('git', ['show', 'HEAD:package.json'], { cwd: process.cwd(), encoding: 'utf8' }),
    )

    const launcher = await readFile(new URL('./deploy-production.sh', import.meta.url), 'utf8')
    assert.match(launcher, /--secluded-args/)
    assert.match(launcher, /--protect-args/)
    assert.match(launcher, /--rsync-path/)
    assert.match(launcher, /"\$remote:\.\/"/)
    assert.doesNotMatch(launcher, /quote_remote_shell_arg/)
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

    await mkdir(backupDir)
    await writeValidCutoverArtifacts(backupDir)
    createCutoverBackupManifest(backupDir)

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

function cutoverPlan(overrides = {}) {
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
    ...overrides,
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
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const checkpointPath = path.join(backupDir, 'passauth-required-cutover-checkpoints.json')
    const partialCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(partialCheckpoint.schemaVersion, 2)
    assert.equal(partialCheckpoint.backupManifestSchemaVersion, 2)
    assert.match(partialCheckpoint.planDigest, /^[a-f0-9]{64}$/)
    assert.match(partialCheckpoint.backupManifestDigest, /^[a-f0-9]{64}$/)
    assert.equal(partialCheckpoint.phases.platform, true)
    assert.equal(partialCheckpoint.phases.formdesk, true)
    assert.equal(partialCheckpoint.phases.stoka, false)

    let stokaApplyCount = 0
    const stokaState = [{
      id: 'stoka-user-1',
      username: 'target',
      status: 'active',
      authUserId: null,
    }]
    const result = applyRequiredCutoverPlan({
      plan: cutoverPlan(),
      platformSqlitePath,
      formdeskSqlitePath,
      stokaComposeDir: '/unused',
      backupDir,
      stokaUsers: stokaState,
      applyStokaLinksFn: (_plan, usernameToAccountId) => {
        stokaApplyCount += 1
        assert.match(usernameToAccountId.get('target'), /^auth-user-/)
        stokaState[0].authUserId = usernameToAccountId.get('target')
      },
    })

    const finalCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(result.resumedFromCheckpoint, true)
    assert.equal(stokaApplyCount, 1)
    assert.deepEqual(finalCheckpoint.phases, { platform: true, formdesk: true, stoka: true })
  })
})

test('PassAuth required cutover rejects a different plan before resuming any mutation', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    let stokaApplyCount = 0
    const changedPlan = cutoverPlan({
      moduleGrants: [{ username: 'target', moduleKey: 'formdesk', enabled: false }],
    })
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: changedPlan,
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          stokaApplyCount += 1
        },
      }),
      /checkpoint.*plan|plan.*checkpoint/i,
    )

    assert.equal(stokaApplyCount, 0)
    const platform = new DatabaseSync(platformSqlitePath, { readOnly: true })
    try {
      assert.equal(
        scalar(platform, "select enabled as value from module_grants where module_key = 'formdesk'"),
        1,
      )
    } finally {
      platform.close()
    }
  })
})

test('PassAuth required cutover rejects a changed valid backup manifest before resuming', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const passauthBackup = new DatabaseSync(path.join(backupDir, 'passauth.sqlite'))
    try {
      passauthBackup.exec('create table checkpoint_manifest_revision (id text primary key)')
    } finally {
      passauthBackup.close()
    }
    createCutoverBackupManifest(backupDir)

    let stokaApplyCount = 0
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          stokaApplyCount += 1
        },
      }),
      /checkpoint.*backup manifest|backup manifest.*checkpoint/i,
    )
    assert.equal(stokaApplyCount, 0)
  })
})

test('PassAuth required cutover rejects Platform revocation drift before resuming', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    const platform = new DatabaseSync(platformSqlitePath)
    try {
      platform.prepare(
        `insert into shared_accounts (
          id, username, password_hash, status, is_platform_admin, created_at, updated_at
        ) values ('legacy-admin', 'admin', 'legacy-hash', 'active', 1, ?, ?)`,
      ).run('2026-07-10T00:00:00.000Z', '2026-07-10T00:00:00.000Z')
      platform.prepare(
        "insert into shared_sessions (id, account_id, revoked_at) values ('legacy-session', 'legacy-admin', null)",
      ).run()
    } finally {
      platform.close()
    }

    const plan = cutoverPlan({ platformAccountsToDisable: ['admin'] })
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan,
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const driftedPlatform = new DatabaseSync(platformSqlitePath)
    try {
      driftedPlatform.prepare("update shared_sessions set revoked_at = null where id = 'legacy-session'").run()
    } finally {
      driftedPlatform.close()
    }

    let stokaApplyCount = 0
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan,
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          stokaApplyCount += 1
        },
      }),
      /Platform checkpoint drift.*session|unrevoked session/i,
    )
    assert.equal(stokaApplyCount, 0)
  })
})

test('PassAuth required cutover rejects loss of the last active platform admin before resuming', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    const platform = new DatabaseSync(platformSqlitePath)
    try {
      platform.prepare(
        `insert into shared_accounts (
          id, username, password_hash, status, is_platform_admin, created_at, updated_at
        ) values ('existing-admin', 'existing-admin', 'existing-hash', 'active', 1, ?, ?)`,
      ).run('2026-07-10T00:00:00.000Z', '2026-07-10T00:00:00.000Z')
    } finally {
      platform.close()
    }

    const plan = cutoverPlan({
      accountsToUpsert: [
        {
          username: 'target',
          passwordHash: 'hash',
          status: 'active',
          isPlatformAdmin: false,
          sources: ['formdesk', 'stoka'],
        },
      ],
    })

    assert.throws(
      () => applyRequiredCutoverPlan({
        plan,
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const driftedPlatform = new DatabaseSync(platformSqlitePath)
    try {
      driftedPlatform.prepare(
        "update shared_accounts set status = 'disabled', is_platform_admin = 0 where id = 'existing-admin'",
      ).run()
    } finally {
      driftedPlatform.close()
    }

    let stokaApplyCount = 0
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan,
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          stokaApplyCount += 1
        },
      }),
      /Platform checkpoint drift.*active platform admin|active platform admin.*checkpoint drift/i,
    )
    assert.equal(stokaApplyCount, 0)
  })
})

test('PassAuth required cutover rejects FormDesk link drift before resuming', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const formdesk = new DatabaseSync(formdeskSqlitePath)
    try {
      formdesk.prepare("update users set auth_user_id = null where username = 'target'").run()
    } finally {
      formdesk.close()
    }

    let stokaApplyCount = 0
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          stokaApplyCount += 1
        },
      }),
      /FormDesk checkpoint drift/i,
    )
    assert.equal(stokaApplyCount, 0)
  })
})

test('PassAuth required cutover rejects Stoka link drift when all phases are checkpointed', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    const stokaState = [{
      id: 'stoka-user-1',
      username: 'target',
      status: 'active',
      authUserId: null,
    }]
    applyRequiredCutoverPlan({
      plan: cutoverPlan(),
      platformSqlitePath,
      formdeskSqlitePath,
      stokaComposeDir: '/unused',
      backupDir,
      stokaUsers: stokaState,
      applyStokaLinksFn: (_plan, usernameToAccountId) => {
        stokaState[0].authUserId = usernameToAccountId.get('target')
      },
    })

    stokaState[0].authUserId = 'auth-user-drifted'

    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: stokaState,
        applyStokaLinksFn: () => {
          assert.fail('completed Stoka phase must not be applied again')
        },
      }),
      /Stoka checkpoint drift/i,
    )
  })
})

test('PassAuth required cutover rejects legacy checkpoints before mutating Platform', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    await writeFile(
      path.join(backupDir, 'passauth-required-cutover-checkpoints.json'),
      `${JSON.stringify({ schemaVersion: 1, phases: { platform: true, formdesk: false, stoka: false } })}\n`,
    )

    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {},
      }),
      /legacy|incompatible|schemaVersion/i,
    )

    const platform = new DatabaseSync(platformSqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(platform, 'select count(*) as value from shared_accounts'), 0)
    } finally {
      platform.close()
    }
  })
})

test('PassAuth cutover checkpoint atomic replacement preserves the previous valid file on rename failure', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-checkpoint-atomic-'))
  const first = {
    schemaVersion: 2,
    planDigest: 'a'.repeat(64),
    backupManifestSchemaVersion: 2,
    backupManifestDigest: 'b'.repeat(64),
    phases: { platform: true, formdesk: false, stoka: false },
  }
  const second = {
    ...first,
    phases: { platform: true, formdesk: true, stoka: false },
  }

  try {
    writeCutoverCheckpointAtomic(tmpdir, first)
    const checkpointPath = path.join(tmpdir, 'passauth-required-cutover-checkpoints.json')
    const previousBytes = await readFile(checkpointPath)

    assert.throws(
      () => writeCutoverCheckpointAtomic(tmpdir, second, {
        renameSyncFn: () => {
          throw new Error('simulated atomic rename failure')
        },
      }),
      /simulated atomic rename failure/,
    )

    assert.deepEqual(await readFile(checkpointPath), previousBytes)
    assert.equal((await stat(checkpointPath)).mode & 0o777, 0o600)
    assert.deepEqual(
      (await readdir(tmpdir)).sort(),
      ['passauth-required-cutover-checkpoints.json'],
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('PassAuth cutover checkpoint fsyncs its parent directory after atomic publication', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-checkpoint-fsync-'))
  const checkpoint = {
    schemaVersion: 2,
    planDigest: 'a'.repeat(64),
    backupManifestSchemaVersion: 2,
    backupManifestDigest: 'b'.repeat(64),
    phases: { platform: true, formdesk: false, stoka: false },
  }
  const fsyncedDirectories = []

  try {
    writeCutoverCheckpointAtomic(tmpdir, checkpoint, {
      fsyncDirectoryFn: (directory) => fsyncedDirectories.push(directory),
    })

    assert.deepEqual(fsyncedDirectories, [tmpdir])
    assert.equal(
      (await stat(path.join(tmpdir, 'passauth-required-cutover-checkpoints.json'))).mode & 0o777,
      0o600,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})
