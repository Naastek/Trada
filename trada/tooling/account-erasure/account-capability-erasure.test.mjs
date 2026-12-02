import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { eraseAccountCapabilities } from './account-capability-erasure.mjs'
test('backs up grants and audit before deleting only the disabled target, anonymizes audit-only users, and safely reruns', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'capability-erasure-'))
  const options = { authUserId: 'member', platformSqlite: path.join(root, 'platform.sqlite'), backupDir: path.join(root, 'backups') }
  const platform = new DatabaseSync(options.platformSqlite)
  platform.exec("create table shared_accounts(id text primary key,status text); insert into shared_accounts values('member','active')")
  const dbs = []
  try {
    for (const app of ['folio', 'expenses', 'calculator', 'label', 'buttercheck']) {
      options[`${app}Sqlite`] = path.join(root, `${app}.sqlite`)
      const db = new DatabaseSync(options[`${app}Sqlite`]); dbs.push(db)
      db.exec(`create table ${app}_capability_overrides(auth_user_id text primary key,denied_keys_json text,version integer,updated_at text); create table ${app}_capability_audit(id text primary key,actor_auth_user_id text,target_auth_user_id text,action text,version integer,created_at text); insert into ${app}_capability_overrides values('other','[]',1,'now'); insert into ${app}_capability_audit values('event','member','member','update_capabilities',1,'now')`)
      if (app !== 'buttercheck') db.exec(`insert into ${app}_capability_overrides values('member','["view"]',1,'now')`)
    }
    assert.equal(eraseAccountCapabilities(options).folio.overrides, 1)
    assert.throws(() => eraseAccountCapabilities(options, true), /disabled first/)
    platform.exec("update shared_accounts set status='disabled'")
    eraseAccountCapabilities(options, true)
    for (const [index, app] of ['folio', 'expenses', 'calculator', 'label', 'buttercheck'].entries()) {
      const db = dbs[index]
      assert.equal(db.prepare(`select count(*) as n from ${app}_capability_overrides`).get().n, 1)
      const audit = db.prepare(`select * from ${app}_capability_audit`).get()
      assert.match(audit.actor_auth_user_id, /^auth-user-deleted-/)
      assert.equal(audit.actor_auth_user_id, audit.target_auth_user_id)
      const backup = new DatabaseSync(path.join(options.backupDir, 'capability-permissions', `${app}.sqlite`), { readOnly: true })
      assert.equal(backup.prepare(`select actor_auth_user_id from ${app}_capability_audit`).get().actor_auth_user_id, 'member')
      backup.close()
    }
    assert.equal(eraseAccountCapabilities(options, true).buttercheck.auditAnonymized, 0)
  } finally { for (const db of dbs) db.close(); platform.close(); rmSync(root, { recursive: true, force: true }) }
})
