import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { inspectFeishuIdentityStorage, verifyFeishuIdentityInitializationMarker } from './feishu-identity-storage.mjs'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'trada-feishu-preflight-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const data = join(root, 'data')
  mkdirSync(data, { mode: 0o700 })
  const passauthSqlitePath = join(data, 'platform.sqlite')
  const sqlitePath = join(data, 'feishu-identity.sqlite')
  return { root, data, passauthSqlitePath, sqlitePath, markerPath: join(data, '.feishu-identity-initialized.json') }
}

function makeMarker(path) {
  writeFileSync(path, `${JSON.stringify({ schemaVersion: 1, operation: 'first-initialization', createdAt: '2026-10-25T00:00:00.000Z' })}\n`, { mode: 0o600 })
  chmodSync(path, 0o600)
}

function makeIdentity(path, extraSql = '') {
  const db = new DatabaseSync(path)
  db.exec(`
    create table integration_identity_schema (version integer primary key check(version=1));
    insert into integration_identity_schema values(1);
    create table feishu_person_identities (
      tenant_key text not null, auth_user_id text not null, user_id text not null, display_name text not null,
      status text not null check(status in ('active','revoked')), version integer not null,
      primary key(tenant_key,auth_user_id), unique(tenant_key,user_id));
    create table feishu_identity_connections (
      module text not null, connection_id text not null, app_id text not null, tenant_key text not null,
      name text not null, enabled integer not null, primary key(module,connection_id));
    create table feishu_identity_evidence (
      tenant_key text not null, auth_user_id text not null, source_module text not null,
      connection_id text not null, app_id text not null, id_type text not null check(id_type='user_id'),
      verified_at text not null, primary key(tenant_key,auth_user_id,source_module,connection_id));
    create table feishu_identity_audit (
      id text primary key, auth_user_id text not null, tenant_key text not null,
      action text not null, version integer not null, created_at text not null);
    create table feishu_identity_conflicts (
      id text primary key, auth_user_id text not null, tenant_key text not null,
      source_module text not null, connection_id text not null, created_at text not null);
    create table feishu_identity_binding_intents (
      tenant_key text not null,auth_user_id text not null,version integer not null,expires_at integer not null,
      primary key(tenant_key,auth_user_id));
  `)
  if (extraSql) db.exec(extraSql)
  db.close()
  chmodSync(path, 0o600)
  makeMarker(join(dirname(path), '.feishu-identity-initialized.json'))
}

test('disabled missing, disabled existing, and enabled existing states', (t) => {
  const input = fixture(t)
  assert.equal(inspectFeishuIdentityStorage({ enabled: false, ...input }).state, 'disabled-uninitialized')
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: true, ...input }), /missing|bootstrap/i)
  makeIdentity(input.sqlitePath)
  const original = readFileSync(input.sqlitePath)
  const mtime = statSync(input.sqlitePath).mtimeMs
  const markerOriginal = readFileSync(input.markerPath)
  const markerMtime = statSync(input.markerPath).mtimeMs
  assert.equal(inspectFeishuIdentityStorage({ enabled: false, ...input }).state, 'disabled-existing')
  assert.equal(inspectFeishuIdentityStorage({ enabled: true, ...input }).state, 'enabled-existing')
  assert.deepEqual(readFileSync(input.sqlitePath), original)
  assert.equal(statSync(input.sqlitePath).mtimeMs, mtime)
  assert.deepEqual(readFileSync(input.markerPath), markerOriginal)
  assert.equal(statSync(input.markerPath).mtimeMs, markerMtime)
})

test('enabled requires the exact fixed absolute sidecar path', (t) => {
  const input = fixture(t)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: true, passauthSqlitePath: 'relative.sqlite', sqlitePath: input.sqlitePath }), /absolute/i)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: true, ...input, sqlitePath: join(input.root, 'elsewhere.sqlite') }), /fixed|expected|match/i)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: true, ...input, sqlitePath: 'feishu-identity.sqlite' }), /absolute/i)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: true, ...input, sqlitePath: `${input.data}/./feishu-identity.sqlite` }), /normalized|fixed|match/i)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input, sqlitePath: input.passauthSqlitePath }), /fixed|expected|match/i)
})

test('rejects symlink components and nonregular or linked sidecar', (t) => {
  const input = fixture(t)
  makeIdentity(input.sqlitePath)
  const alias = join(input.root, 'alias')
  symlinkSync(input.data, alias)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, passauthSqlitePath: join(alias, 'platform.sqlite') }), /symlink/i)
  rmSync(input.sqlitePath)
  symlinkSync(join(input.root, 'missing.sqlite'), input.sqlitePath)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /symlink/i)
  rmSync(input.sqlitePath)
  mkdirSync(input.sqlitePath)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /regular/i)
  rmSync(input.sqlitePath, { recursive: true })
  makeIdentity(input.sqlitePath)
  linkSync(input.sqlitePath, join(input.root, 'hardlink.sqlite'))
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /link/i)
})

test('rejects public permissions and wrong owner', (t) => {
  const input = fixture(t)
  makeIdentity(input.sqlitePath)
  chmodSync(input.sqlitePath, 0o644)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /private|permission/i)
  chmodSync(input.sqlitePath, 0o700)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /0600|permission/i)
  chmodSync(input.sqlitePath, 0o600)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input, expectedUid: (process.getuid?.() ?? 0) + 1 }), /owner|uid/i)
  chmodSync(input.data, 0o777)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /parent directory.*permission/i)
})

test('rejects corrupt, mixed, and wrong-version databases without modifying them', (t) => {
  const input = fixture(t)
  writeFileSync(input.sqlitePath, 'not a sqlite database', { mode: 0o600 })
  makeMarker(input.markerPath)
  const corrupt = readFileSync(input.sqlitePath)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /sqlite|integrity|database/i)
  assert.deepEqual(readFileSync(input.sqlitePath), corrupt)
  rmSync(input.sqlitePath)
  makeIdentity(input.sqlitePath, 'create table shared_accounts (id text)')
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /foreign|unexpected|owned|independent/i)
  rmSync(input.sqlitePath)
  makeIdentity(input.sqlitePath)
  const db = new DatabaseSync(input.sqlitePath)
  db.exec('delete from integration_identity_schema')
  db.close()
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /version|schema/i)
  rmSync(input.sqlitePath)
  makeIdentity(input.sqlitePath)
  const missingTable = new DatabaseSync(input.sqlitePath)
  missingTable.exec('drop table feishu_identity_binding_intents')
  missingTable.close()
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /schema|owned/i)
  rmSync(input.sqlitePath)
  const emptyShell = new DatabaseSync(input.sqlitePath)
  for (const name of [
    'integration_identity_schema', 'feishu_person_identities', 'feishu_identity_connections',
    'feishu_identity_evidence', 'feishu_identity_audit', 'feishu_identity_conflicts',
    'feishu_identity_binding_intents',
  ]) emptyShell.exec(`create table ${name} (id text primary key)`)
  emptyShell.close()
  chmodSync(input.sqlitePath, 0o600)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /schema|owned/i)
})

test('initialization marker and identity database must always remain paired', (t) => {
  const input = fixture(t)
  makeMarker(input.markerPath)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /marker exists.*missing|recover/i)
  rmSync(input.markerPath)
  makeIdentity(input.sqlitePath)
  rmSync(input.markerPath)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /without.*marker/i)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: true, ...input }), /without.*marker/i)
})

test('marker verifier is reusable for private backup copies', (t) => {
  const input = fixture(t)
  makeMarker(input.markerPath)
  const marker = verifyFeishuIdentityInitializationMarker({ path: input.markerPath })
  assert.equal(marker.schemaVersion, 1)
  assert.equal(marker.operation, 'first-initialization')
  assert.equal(marker.createdAt, '2026-10-25T00:00:00.000Z')
  assert.throws(() => verifyFeishuIdentityInitializationMarker({ path: input.markerPath, expectedUid: (process.getuid?.() ?? 0) + 1 }), /owner|owned/i)
  assert.throws(() => verifyFeishuIdentityInitializationMarker({ path: join(input.data, 'other-marker.json') }), /filename/i)
})

test('rejects corrupt, foreign, linked and public initialization markers', (t) => {
  const input = fixture(t)
  makeIdentity(input.sqlitePath)
  writeFileSync(input.markerPath, 'not-json')
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /marker JSON/i)
  for (const mutation of [
    { schemaVersion: 2, operation: 'first-initialization', createdAt: '2026-10-25T00:00:00.000Z' },
    { schemaVersion: 1, operation: 'reinitialization', createdAt: '2026-10-25T00:00:00.000Z' },
    { schemaVersion: 1, operation: 'first-initialization', createdAt: '2026-02-30T00:00:00.000Z' },
    { schemaVersion: 1, operation: 'first-initialization', createdAt: '2026-10-25T00:00:00.000Z', foreign: true },
  ]) {
    writeFileSync(input.markerPath, JSON.stringify(mutation))
    assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /marker metadata/i)
  }
  writeFileSync(input.markerPath, '{"schemaVersion":1,"operation":"first-initialization","createdAt":"2026-10-25T00:00:00.000Z","schemaVersion":1}\n')
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /marker encoding/i)
  makeMarker(input.markerPath)
  chmodSync(input.markerPath, 0o644)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /private regular|marker/i)
  chmodSync(input.markerPath, 0o600)
  linkSync(input.markerPath, join(input.root, 'marker-hardlink.json'))
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /single-link/i)
  rmSync(join(input.root, 'marker-hardlink.json'))
  rmSync(input.markerPath)
  symlinkSync(join(input.root, 'missing-marker.json'), input.markerPath)
  assert.throws(() => inspectFeishuIdentityStorage({ enabled: false, ...input }), /symlink/i)
})
