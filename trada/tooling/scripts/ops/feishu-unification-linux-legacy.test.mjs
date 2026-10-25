import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { assertLegacyPreserved, assertLegacyReaderContext, captureLegacyState } from './feishu-unification-linux-legacy-proof.mjs'
import { verifyInboxSchema } from './feishu-unification-linux-schema-proof.mjs'

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'trada-unification-legacy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('legacy proof detects equal-count business mutation and exact archived ciphertext', (t) => {
  const root = fixture(t)
  const file = path.join(root, 'seal.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`create table seal_feishu_connections(id text primary key,app_id text,app_secret_ciphertext text,verification_token_ciphertext text,tenant_key text,approval_code text);
    create table seal_feishu_events(connection_id text,status text);
    create table seal_feishu_verified_event_inbox(connection_id text,status text);
    create table seal_feishu_instance_owners(connection_id text,tenant_key text,approval_code text,instance_code text,owner_app_id text);
    create table seal_cases(id text primary key,status text);
    create table seal_feishu_credential_versions(connection_id text,kind text,app_id text,app_secret_ciphertext text,verification_token_ciphertext text,configured_tenant_key text,verified_scope_tenant_key text,approval_code text);`)
  db.prepare('insert into seal_feishu_connections values(?,?,?,?,?,?)').run('main','cli_legacy','cipher-secret','cipher-token','tenant_1','approval-1')
  db.prepare('insert into seal_cases values(?,?)').run('case-1','pending')
  db.close()
  const prior = captureLegacyState(file, 'seal', 'main')
  const promoted = new DatabaseSync(file)
  promoted.prepare('insert into seal_feishu_credential_versions values(?,?,?,?,?,?,?,?)').run('main','legacy','cli_legacy','cipher-secret','cipher-token','tenant_1','tenant_1','approval-1')
  promoted.close()
  assert.deepEqual(assertLegacyPreserved(file, prior, { tenantKey: 'tenant_1' }),
    { businessTablesVerified: 4, oldCredentialArchived: true, ownerRowsVerified: true })
  const changed = new DatabaseSync(file)
  changed.prepare('update seal_cases set status=? where id=?').run('approved','case-1')
  changed.close()
  assert.throws(() => assertLegacyPreserved(file, prior, { tenantKey: 'tenant_1' }), /business rows changed/)
})

test('legacy proof preserves WITHOUT ROWID composite keys, quoted identifiers and duplicate rowid rows', (t) => {
  const file = path.join(fixture(t), 'seal-without-rowid.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`create table seal_feishu_connections(id text primary key,app_id text,app_secret_ciphertext text,verification_token_ciphertext text,tenant_key text,approval_code text);
    create table seal_feishu_events(connection_id text,status text);
    create table seal_feishu_verified_event_inbox(connection_id text,status text);
    create table seal_feishu_instance_owners(connection_id text,tenant_key text,approval_code text,instance_code text,owner_app_id text);
    create table seal_feishu_credential_versions(connection_id text,kind text,app_id text,app_secret_ciphertext text,verification_token_ciphertext text,configured_tenant_key text,verified_scope_tenant_key text,approval_code text);
    create table seal_case_refs("kind""code" text,case_id text,note blob,primary key(case_id,"kind""code")) without rowid;
    create table seal_case_notes(note text);
    create table "seal_z""history"("key" text primary key,content text) without rowid;`)
  db.prepare('insert into seal_feishu_connections values(?,?,?,?,?,?)').run('main','cli_legacy','cipher-secret','cipher-token','tenant_1','approval-1')
  db.prepare('insert into seal_case_refs values(?,?,?)').run('later','case-2',Buffer.from([0, 255]))
  db.prepare('insert into seal_case_refs values(?,?,?)').run('first','case-1',Buffer.from([0, 255]))
  db.prepare('insert into seal_case_notes values(?)').run('duplicate')
  db.prepare('insert into seal_case_notes values(?)').run('duplicate')
  db.prepare('insert into "seal_z""history" values(?,?)').run('k','unchanged')
  db.close()

  const prior = captureLegacyState(file, 'seal', 'main')
  assert.equal(prior.preserved.seal_case_refs.count, 2)
  assert.equal(prior.preserved.seal_case_notes.count, 2)
  assert.equal(prior.preserved['seal_z"history'].count, 1)
  const promoted = new DatabaseSync(file)
  promoted.prepare('insert into seal_feishu_credential_versions values(?,?,?,?,?,?,?,?)')
    .run('main','legacy','cli_legacy','cipher-secret','cipher-token','tenant_1','tenant_1','approval-1')
  promoted.close()
  assert.equal(assertLegacyPreserved(file, prior, { tenantKey: 'tenant_1' }).businessTablesVerified, 6)

  const changed = new DatabaseSync(file)
  changed.prepare('update seal_case_refs set note=? where case_id=? and "kind""code"=?')
    .run(Buffer.from([0, 254]), 'case-1', 'first')
  changed.close()
  assert.throws(() => assertLegacyPreserved(file, prior, { tenantKey: 'tenant_1' }), /business rows changed in seal_case_refs/)
  const restored = new DatabaseSync(file)
  restored.prepare('update seal_case_refs set note=? where case_id=? and "kind""code"=?')
    .run(Buffer.from([0, 255]), 'case-1', 'first')
  restored.prepare('update seal_case_notes set note=? where rowid=1').run('changed')
  restored.close()
  assert.throws(() => assertLegacyPreserved(file, prior, { tenantKey: 'tenant_1' }), /business rows changed in seal_case_notes/)
})

test('legacy proof covers real FTS5 shadow tables including WITHOUT ROWID config and composite idx', (t) => {
  const file = path.join(fixture(t), 'seal-fts.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`create table seal_feishu_connections(id text primary key,app_id text,app_secret_ciphertext text,verification_token_ciphertext text,tenant_key text,approval_code text);
    create table seal_feishu_events(connection_id text,status text);
    create table seal_feishu_verified_event_inbox(connection_id text,status text);
    create table seal_feishu_instance_owners(connection_id text,tenant_key text,approval_code text,instance_code text,owner_app_id text);
    create table seal_feishu_credential_versions(connection_id text,kind text,app_id text,app_secret_ciphertext text,verification_token_ciphertext text,configured_tenant_key text,verified_scope_tenant_key text,approval_code text);
    create table seal_cases(id text primary key,title text);
    create virtual table seal_cases_fts using fts5(title);`)
  db.prepare('insert into seal_feishu_connections values(?,?,?,?,?,?)').run('main','cli_legacy','cipher-secret','cipher-token','tenant_1','approval-1')
  db.prepare('insert into seal_cases values(?,?)').run('case-1','合同原文')
  db.prepare('insert into seal_cases_fts(rowid,title) values(?,?)').run(1,'合同原文')
  db.prepare('insert into seal_cases_fts(rowid,title) values(?,?)').run(2,'第二份文件')
  db.close()

  const prior = captureLegacyState(file, 'seal', 'main')
  for (const name of ['seal_cases', 'seal_cases_fts', 'seal_cases_fts_config',
    'seal_cases_fts_content', 'seal_cases_fts_data', 'seal_cases_fts_docsize', 'seal_cases_fts_idx']) {
    assert.ok(Object.hasOwn(prior.preserved, name), `${name} must remain in business preservation scope`)
  }
  assert.equal(prior.preserved.seal_cases_fts_config.count > 0, true)
  assert.equal(prior.preserved.seal_cases_fts_idx.count > 0, true)
  const promoted = new DatabaseSync(file)
  promoted.prepare('insert into seal_feishu_credential_versions values(?,?,?,?,?,?,?,?)')
    .run('main','legacy','cli_legacy','cipher-secret','cipher-token','tenant_1','tenant_1','approval-1')
  promoted.close()
  assert.equal(assertLegacyPreserved(file, prior, { tenantKey: 'tenant_1' }).businessTablesVerified,
    Object.keys(prior.preserved).length)

  const changed = new DatabaseSync(file)
  changed.prepare('update seal_cases_fts set title=? where rowid=?').run('篡改后的索引内容',1)
  changed.close()
  assert.throws(() => assertLegacyPreserved(file, prior, { tenantKey: 'tenant_1' }), /business rows changed in seal_cases_fts/)
})

test('four-empty historical reader requires original owner binding and unique old-App claim', (t) => {
  const root = fixture(t)
  const db = new DatabaseSync(path.join(root, 'expenses.sqlite'))
  db.exec(`create table expenses_feishu_submissions (
    id text,connection_id text,owner_auth_user_id text,status text,instance_code text,
    app_id text,tenant_key text,approval_code text,feishu_user_id text);
    create table expenses_feishu_identity_links (
      connection_id text,auth_user_id text,feishu_user_id text,updated_at text);`)
  db.prepare('insert into expenses_feishu_submissions values(?,?,?,?,?,?,?,?,?)')
    .run('old-submission','primary','owner-1','submitted','instance-1','','','','')
  db.prepare('insert into expenses_feishu_identity_links values(?,?,?,?)')
    .run('primary','owner-1','user-1','2026-10-25T01:00:00Z')
  const submission = db.prepare('select * from expenses_feishu_submissions').get()
  const old = { id: 'primary', app_id: 'cli_old', tenant_key: '', approval_code: 'approval-1',
    encrypted_app_secret: 'cipher-old', revision: 1 }
  const digest = (value) => createHash('sha256').update(value).digest('hex')
  const proof = { provenance: 'old-app-get-instance-and-owner-binding', submissionId: 'old-submission',
    connectionId: 'primary', oldAppId: 'cli_old', observedInstanceCode: 'instance-1',
    observedApplicantUserId: 'user-1', observedApprovalCode: 'approval-1', observedAt: '2026-10-25T01:01:00Z',
    sourceOwnerAuthUserId: 'owner-1', originalSubmissionSha256: digest(JSON.stringify(submission)),
    oldConnectionRevision: 1, oldConnectionSha256: digest(JSON.stringify(old)),
    originalSnapshot: { appId: '', tenantKey: '', approvalCode: '', feishuUserId: '' },
    bindingFeishuUserId: 'user-1', bindingUserIdSha256: digest('user-1'),
    bindingUpdatedAt: '2026-10-25T01:00:00Z', observedTenantKey: '', readerTenantKey: '',
    tenantProvenance: 'old-app-credential-scope' }
  const context = { submission_id: 'old-submission', connection_id: 'primary', owner_auth_user_id: 'owner-1',
    feishu_user_id: 'user-1', instance_code: 'instance-1', reader_app_id: 'cli_old', reader_tenant_key: '',
    reader_approval_code: 'approval-1', encrypted_app_secret: 'cipher-old',
    connection_snapshot_json: JSON.stringify(old), proof_provenance_json: JSON.stringify(proof),
    captured_at: '2026-10-25T01:02:00Z' }
  assert.equal(assertLegacyReaderContext(db, context, submission, old), 'reader-only')
  assert.throws(() => assertLegacyReaderContext(db, { ...context,
    proof_provenance_json: JSON.stringify({ ...proof, originalSnapshot: { ...proof.originalSnapshot, appId: 'cli_fake' } }),
  }, submission, old), /four-empty/)
  db.prepare('insert into expenses_feishu_identity_links values(?,?,?,?)')
    .run('primary','owner-2','user-1','2026-10-25T01:00:00Z')
  assert.throws(() => assertLegacyReaderContext(db, context, submission, old), /competing claim/)
  db.close()
})

test('inbox schema proof rejects a missing durable unique constraint', (t) => {
  const root = fixture(t)
  const file = path.join(root, 'expenses.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`create table expenses_feishu_verified_event_inbox (
    idempotency_key text, event_id text not null, org_alias text not null,
    connection_id text not null, app_id text not null, tenant_key text not null,
    approval_code text not null, instance_code text not null, config_revision text not null,
    payload_sha256 text not null, queue_event_id text not null, received_at text not null);`)
  db.close()
  assert.throws(() => verifyInboxSchema(file, 'expenses'), /primary key differs/)
})

test('inbox schema proof accepts Expenses enforcing schema and rejects a missing column', (t) => {
  const root = fixture(t)
  const file = path.join(root, 'expenses.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`create table expenses_feishu_verified_event_inbox (
    idempotency_key text primary key, event_id text not null, org_alias text not null,
    connection_id text not null, app_id text not null, tenant_key text not null,
    approval_code text not null, instance_code text not null, config_revision text not null,
    payload_sha256 text not null, queue_event_id text not null, received_at text not null);
    create table expenses_feishu_credential_versions (
      version integer primary key autoincrement, connection_id text not null, app_id text not null,
      tenant_key text not null, encrypted_app_secret text not null, connection_revision integer not null,
      connection_snapshot_json text not null, archived_at text not null, unique(connection_id,connection_revision));
    create table expenses_feishu_legacy_reader_contexts (
      submission_id text primary key, connection_id text not null, owner_auth_user_id text not null,
      feishu_user_id text not null, instance_code text not null, reader_app_id text not null,
      reader_tenant_key text not null, reader_approval_code text not null,
      encrypted_app_secret text not null, connection_snapshot_json text not null,
      proof_provenance_json text not null, captured_at text not null);
    create trigger expenses_feishu_legacy_reader_contexts_no_update
      before update on expenses_feishu_legacy_reader_contexts begin select raise(abort,'immutable'); end;
    create trigger expenses_feishu_legacy_reader_contexts_no_delete
      before delete on expenses_feishu_legacy_reader_contexts begin select raise(abort,'immutable'); end;
    create table expenses_feishu_canonical_metadata (
      connection_id text primary key, app_id text not null, tenant_key text not null,
      tenant_name text not null, enabled_at text not null);`)
  assert.equal(verifyInboxSchema(file, 'expenses'), true)
  db.exec('alter table expenses_feishu_credential_versions rename to expenses_feishu_credential_versions_old')
  db.exec(`create table expenses_feishu_credential_versions (
    version integer primary key autoincrement, connection_id text not null, app_id text not null,
    tenant_key text not null, encrypted_app_secret text not null, connection_revision integer not null,
    connection_snapshot_json text not null, archived_at text not null);
    create unique index expenses_archive_partial on expenses_feishu_credential_versions(connection_id,connection_revision)
      where connection_revision > 0;`)
  assert.throws(() => verifyInboxSchema(file, 'expenses'), /unique connection_id,connection_revision missing/)
  db.exec('alter table expenses_feishu_verified_event_inbox rename to expenses_feishu_verified_event_inbox_old')
  db.exec(`create table expenses_feishu_verified_event_inbox (
    idempotency_key text primary key, event_id text not null, org_alias text not null,
    connection_id text not null, app_id text not null, tenant_key text not null,
    approval_code text not null, instance_code text not null, config_revision text not null,
    payload_sha256 text not null, received_at text not null)`)
  assert.throws(() => verifyInboxSchema(file, 'expenses'), /queue_event_id missing/)
  db.close()
})
