import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import {
  backupSqliteDatabase,
  buildStokaApplySql,
  buildStokaSummarySql,
  purgeFormdeskSqlite,
  purgePlatformSqlite,
} from './delete-auth-user.mjs'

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

test('purges PassAuth account records and keeps unrelated accounts', async () => {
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

    assert.equal(summary.sharedAccounts, 1)
    assert.equal(summary.platformAuditLogs, 2)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from shared_accounts where id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from shared_sessions where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from module_grants where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from permission_debug_sessions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from platform_audit_logs where id <> ?', ['audit-keep']), 0)
      assert.equal(scalar(db, 'select count(*) as value from shared_accounts where id = ?', ['auth-user-keep']), 1)
    } finally {
      db.close()
    }
  })
})

test('purges FormDesk local profile records while preserving business customers', async () => {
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

    assert.equal(summary.users, 1)
    assert.equal(summary.customerPermissionAuditLogs, 1)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from user_sessions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from user_customer_permissions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from customer_permission_audit_logs'), 0)
      assert.equal(scalar(db, 'select count(*) as value from signing_presets'), 0)
      assert.equal(scalar(db, "select count(*) as value from customers where id = 'customer-1' and created_by_user_id = ''"), 1)
      assert.equal(scalar(db, "select count(*) as value from users where id = 'form-user-keep'"), 1)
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
  assert.match(applySql, /delete from operation_logs/)
  assert.match(applySql, /delete from users/)
})

test('Stoka SQL can render a quoted auth id literal for psql command execution', () => {
  const authUserId = "auth-user-o'hare"
  const summarySql = buildStokaSummarySql(authUserId)
  const applySql = buildStokaApplySql(authUserId)

  assert.match(summarySql, /where auth_user_id = 'auth-user-o''hare'/)
  assert.doesNotMatch(summarySql, /:'auth_user_id'/)
  assert.match(applySql, /set_config\('trada.auth_user_id', 'auth-user-o''hare', true\)/)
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
