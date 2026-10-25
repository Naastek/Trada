import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { bootstrapFeishuIdentity } from './bootstrap-feishu-identity.mjs'
import { inspectFeishuIdentityStorage } from './feishu-identity-storage.mjs'
import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'trada-identity-bootstrap-test-')))
  chmodSync(root, 0o700)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const passauthSqlitePath = join(root, 'passauth.sqlite')
  const db = new DatabaseSync(passauthSqlitePath)
  db.exec("create table shared_accounts(id text primary key); insert into shared_accounts values('synthetic-account')")
  db.close()
  return { root, passauthSqlitePath, identity: join(root, 'feishu-identity.sqlite'), marker: join(root, '.feishu-identity-initialized.json') }
}

test('explicit bootstrap creates private validated independent storage without changing accounts', async (t) => {
  const input = fixture(t)
  const before = readFileSync(input.passauthSqlitePath)
  await assert.rejects(bootstrapFeishuIdentity(input), /explicit|confirm/i)
  assert.equal(existsSync(input.identity), false)
  const result = await bootstrapFeishuIdentity({ ...input, confirm: true })
  assert.equal(result.state, 'disabled-existing')
  assert.equal(inspectFeishuIdentityStorage({ enabled: false, passauthSqlitePath: input.passauthSqlitePath }).state, 'disabled-existing')
  assert.deepEqual(readFileSync(input.passauthSqlitePath), before)
  const db = new DatabaseSync(input.identity, { readOnly: true })
  assert.equal(db.prepare('select count(*) as count from feishu_person_identities').get().count, 0)
  db.close()
  assert.equal(JSON.parse(readFileSync(input.marker)).operation, 'first-initialization')
})

test('repeated or concurrent bootstrap cannot overwrite existing identities', async (t) => {
  const input = fixture(t)
  const results = await Promise.allSettled([bootstrapFeishuIdentity({ ...input, confirm: true }), bootstrapFeishuIdentity({ ...input, confirm: true })])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  const db = new DatabaseSync(input.identity)
  db.exec("insert into feishu_person_identities values('synthetic-tenant','synthetic-account','synthetic-user','测试','revoked',2)")
  db.close()
  const before = readFileSync(input.identity)
  await assert.rejects(bootstrapFeishuIdentity({ ...input, confirm: true }), /already exists|never overwrites/i)
  assert.deepEqual(readFileSync(input.identity), before)
})

test('lost storage with an initialization intent requires recovery instead of a new empty database', async (t) => {
  const input = fixture(t)
  await bootstrapFeishuIdentity({ ...input, confirm: true })
  rmSync(input.identity)
  await assert.rejects(bootstrapFeishuIdentity({ ...input, confirm: true }), /recover|marker/i)
  assert.equal(existsSync(input.identity), false)
})

test('bootstrap cannot overlap an account erasure lifecycle lock', async (t) => {
  const input = fixture(t)
  const lock = acquireFeishuIdentityLifecycleLock(input.passauthSqlitePath)
  try {
    await assert.rejects(bootstrapFeishuIdentity({ ...input, confirm: true }), /lock|busy|lifecycle/i)
    assert.equal(existsSync(input.identity), false)
    assert.equal(existsSync(input.marker), false)
  } finally { lock.release() }
  await bootstrapFeishuIdentity({ ...input, confirm: true })
  assert.equal(existsSync(input.identity), true)
})

test('refuses non-account sources and preexisting corrupt identity files', async (t) => {
  const input = fixture(t)
  const db = new DatabaseSync(input.passauthSqlitePath)
  db.exec('drop table shared_accounts'); db.close()
  await assert.rejects(bootstrapFeishuIdentity({ ...input, confirm: true }), /identity mismatch/i)
  assert.equal(existsSync(input.marker), false)
  writeFileSync(input.identity, 'unrelated-user-file', { mode: 0o600 })
  await assert.rejects(bootstrapFeishuIdentity({ ...input, confirm: true }), /sqlite|database|invalid/i)
  assert.equal(readFileSync(input.identity, 'utf8'), 'unrelated-user-file')
})
