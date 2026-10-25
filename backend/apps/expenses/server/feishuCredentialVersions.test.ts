import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { ExpensesFeishuIntegration } from './feishuIntegration.js'
import {
  archiveConnectionRevision, decideAdminManagedOAuthProof, installCredentialArchive, promoteCredential, resolveActiveCredential,
  resolveInstanceOwner, resolveRevisionOwner, resolveSubmissionOwner, resolveSubmittedReaderOwner, resolveUnknownRecoveryOwner,
  type CredentialCodec,
} from './feishuCredentialVersions.js'

// Call the production Expenses AES-256-GCM methods against a fixed test key.
// No production integration is constructed and no network or app database opens.
const originalCodec = Object.create(ExpensesFeishuIntegration.prototype) as {
  encryptionKey: Buffer
  encrypt(value: string): string
  decrypt(value: string): string
}
originalCodec.encryptionKey = createHash('sha256').update('fixture-only-encryption-key').digest()
const codec: CredentialCodec = {
  encrypt: (value) => originalCodec.encrypt(value),
  decrypt: (value) => originalCodec.decrypt(value),
}

const opened: DatabaseSync[] = []
afterEach(() => { for (const db of opened.splice(0)) db.close() })

function fixture() {
  const db = new DatabaseSync(':memory:')
  opened.push(db)
  db.exec(`
    create table expenses_feishu_connections (
      id text primary key, name text not null, approval_name text not null, app_id text not null,
      encrypted_app_secret text not null, encrypted_verification_token text not null,
      tenant_key text not null, approval_code text not null, approval_definition_id text not null,
      oauth_redirect_url text not null, enabled integer not null, submit_mode text not null,
      fields_json text not null, category_options_json text not null, revision integer not null, updated_at text not null
    );
    create table expenses_feishu_identity_links (
      connection_id text not null, auth_user_id text not null, feishu_user_id text not null,
      account_option_id text not null, admin_managed integer not null, updated_at text not null,
      primary key(connection_id, auth_user_id)
    );
    create table expenses_feishu_user_defaults (auth_user_id text primary key, connection_id text not null);
    create table expenses_feishu_receipt_accounts (auth_user_id text primary key, encrypted_value text not null);
    create table expenses_feishu_submissions (
      id text primary key, connection_id text not null, app_id text not null, tenant_key text not null,
      approval_code text not null, connection_revision integer not null, owner_auth_user_id text not null, feishu_user_id text not null,
      instance_code text not null, uuid text not null, status text not null
    );
    create table expenses_feishu_revisions (
      id text primary key, source_submission_id text not null, owner_auth_user_id text not null,
      connection_id text not null, approval_code text not null, instance_code text not null,
      feishu_user_id text not null, status text not null
    );
  `)
  db.prepare(`insert into expenses_feishu_connections values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'primary', '原主体', '报销流程', 'cli-old-app', codec.encrypt('old-secret'), codec.encrypt('old-verification-token'),
    'tenant-old', 'approval-old', 'definition-old', 'https://example.test/oauth', 1, 'review',
    '{"reason":"reason-widget","account":"account-widget"}', '{"差旅费":"option-1"}', 7, '2026-10-01T00:00:00Z',
  )
  db.prepare('insert into expenses_feishu_identity_links values(?,?,?,?,?,?)').run('primary', 'auth-owner', 'feishu-owner', 'bank-option', 1, '2026-10-01T00:00:00Z')
  db.prepare('insert into expenses_feishu_user_defaults values(?,?)').run('auth-owner', 'primary')
  db.prepare('insert into expenses_feishu_receipt_accounts values(?,?)').run('auth-owner', codec.encrypt('户名：测试\n收款人账号：123\n收款人账号开户行：测试行'))
  db.prepare('insert into expenses_feishu_submissions values(?,?,?,?,?,?,?,?,?,?,?)').run(
    'submission-old', 'primary', 'cli-old-app', 'tenant-old', 'approval-old', 7,
    'auth-owner', 'feishu-owner', 'instance-old', 'uuid-old', 'submitted',
  )
  db.prepare('insert into expenses_feishu_revisions values(?,?,?,?,?,?,?,?)').run(
    'revision-old', 'submission-old', 'auth-owner', 'primary', 'approval-old', 'instance-old', 'feishu-owner', 'draft',
  )
  return db
}

const tables = [
  'expenses_feishu_connections', 'expenses_feishu_identity_links', 'expenses_feishu_user_defaults',
  'expenses_feishu_receipt_accounts', 'expenses_feishu_submissions', 'expenses_feishu_revisions',
] as const
function snapshot(db: DatabaseSync) {
  return Object.fromEntries(tables.map((table) => [table, db.prepare(`select * from ${table} order by rowid`).all()]))
}

function promote(db: DatabaseSync, appId = 'cli-canonical', secret = 'canonical-secret', revision = 7) {
  return promoteCredential(db, codec, {
    connectionId: 'primary', expectedRevision: revision, appId, tenantKey: 'tenant-old', tenantName: '示例组织', appSecret: secret,
    archivedAt: '2026-10-25T00:00:00Z',
  })
}

const oldReaderProof = {
  submissionId: 'submission-old', connectionId: 'primary', oldAppId: 'cli-old-app',
  observedInstanceCode: 'instance-old', observedApplicantUserId: 'feishu-owner',
  observedApprovalCode: 'approval-old', observedAt: '2026-10-24T23:00:00Z',
  provenance: 'old-app-get-instance' as const,
}

function derivedProof(db: DatabaseSync) {
  const source = db.prepare("select * from expenses_feishu_submissions where id='submission-old'").get()
  const old = db.prepare("select * from expenses_feishu_connections where id='primary'").get() as { revision: number }
  return {
    submissionId: 'submission-old', connectionId: 'primary', oldAppId: 'cli-old-app',
    observedInstanceCode: 'instance-old', observedApplicantUserId: 'feishu-owner',
    observedApprovalCode: 'approval-old', observedAt: '2026-10-24T23:00:00Z',
    provenance: 'old-app-get-instance-and-owner-binding' as const,
    sourceOwnerAuthUserId: 'auth-owner', originalSubmissionSha256: createHash('sha256').update(JSON.stringify(source)).digest('hex'),
    oldConnectionRevision: old.revision, oldConnectionSha256: createHash('sha256').update(JSON.stringify(old)).digest('hex'),
    originalSnapshot: { appId: '' as const, tenantKey: '' as const, approvalCode: '' as const, feishuUserId: '' as const },
    bindingFeishuUserId: 'feishu-owner', bindingUserIdSha256: createHash('sha256').update('feishu-owner').digest('hex'),
    bindingUpdatedAt: '2026-10-01T00:00:00Z', observedTenantKey: '', readerTenantKey: 'tenant-old',
    tenantProvenance: 'old-connection' as const,
  }
}

function fourEmptyFixture() {
  const db = fixture()
  installCredentialArchive(db)
  db.prepare("update expenses_feishu_submissions set app_id='',tenant_key='',approval_code='',feishu_user_id='' where id='submission-old'").run()
  return db
}

describe('Expenses-owned credential and instance version candidate', () => {
  it('archives encrypted original connection and preserves all unrelated legacy rows byte for byte', () => {
    const db = fixture()
    const before = snapshot(db)
    installCredentialArchive(db)
    installCredentialArchive(db)
    expect(promote(db)).toEqual({ changed: true, revision: 8 })
    const after = snapshot(db)
    for (const table of tables.filter((name) => name !== 'expenses_feishu_connections')) expect(after[table]).toEqual(before[table])
    const old = before.expenses_feishu_connections[0] as Record<string, unknown>
    const next = after.expenses_feishu_connections[0] as Record<string, unknown>
    for (const field of ['id', 'name', 'approval_name', 'encrypted_verification_token', 'approval_code',
      'approval_definition_id', 'oauth_redirect_url', 'enabled', 'submit_mode', 'fields_json', 'category_options_json']) {
      expect(next[field]).toEqual(old[field])
    }
    const archived = db.prepare('select * from expenses_feishu_credential_versions').get() as Record<string, unknown>
    expect(JSON.parse(archived.connection_snapshot_json as string)).toEqual(old)
    expect(archived.encrypted_app_secret).toBe(old.encrypted_app_secret)
    expect(codec.decrypt(archived.encrypted_app_secret as string)).toBe('old-secret')
    expect(resolveActiveCredential(db, codec, 'primary')).toMatchObject({ appId: 'cli-canonical', appSecret: 'canonical-secret', approvalCode: 'approval-old', source: 'active' })
    expect(resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner')).toMatchObject({
      appId: 'cli-old-app', appSecret: 'old-secret', approvalCode: 'approval-old',
      ownerAuthUserId: 'auth-owner', feishuUserId: 'feishu-owner', source: 'archive',
      originalConnection: old,
    })
    expect(resolveInstanceOwner(db, codec, 'primary', 'instance-old').submissionId).toBe('submission-old')
    expect(resolveRevisionOwner(db, codec, 'revision-old', 'auth-owner').appSecret).toBe('old-secret')
  })

  it('rolls back archive and active connection together on failure, then repeats promotion idempotently', () => {
    const db = fixture()
    installCredentialArchive(db)
    const before = snapshot(db)
    db.exec(`create trigger reject_credential_update before update of app_id on expenses_feishu_connections
      begin select raise(abort, 'fixture reject'); end;`)
    expect(() => promote(db)).toThrow()
    expect(snapshot(db)).toEqual(before)
    expect(db.prepare('select count(*) as n from expenses_feishu_credential_versions').get()).toEqual({ n: 0 })
    db.exec('drop trigger reject_credential_update')
    expect(promote(db)).toEqual({ changed: true, revision: 8 })
    const first = snapshot(db)
    expect(promote(db, 'cli-canonical', 'canonical-secret', 8)).toEqual({ changed: false, revision: 8 })
    expect(snapshot(db)).toEqual(first)
    expect(db.prepare('select count(*) as n from expenses_feishu_credential_versions').get()).toEqual({ n: 1 })
  })

  it('selects newest valid ciphertext for an old app after same-app secret rotation', () => {
    const db = fixture()
    installCredentialArchive(db)
    expect(promote(db, 'cli-old-app', 'rotated-secret')).toEqual({ changed: true, revision: 8 })
    expect(resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner').appSecret).toBe('rotated-secret')
    expect(promote(db, 'cli-canonical', 'canonical-secret', 8)).toEqual({ changed: true, revision: 9 })
    expect(resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner').appSecret).toBe('rotated-secret')
    expect(db.prepare('select count(*) as n from expenses_feishu_credential_versions').get()).toEqual({ n: 2 })
  })

  it('skips a damaged newer ciphertext but never substitutes an unrelated app or tenant', () => {
    const db = fixture()
    installCredentialArchive(db)
    promote(db, 'cli-old-app', 'rotated-secret')
    promote(db, 'cli-canonical', 'canonical-secret', 8)
    const row = db.prepare('select version, connection_snapshot_json from expenses_feishu_credential_versions order by version desc limit 1').get() as {
      version: number; connection_snapshot_json: string
    }
    const damagedSnapshot = JSON.parse(row.connection_snapshot_json) as Record<string, unknown>
    damagedSnapshot.encrypted_app_secret = 'damaged-ciphertext'
    db.prepare('update expenses_feishu_credential_versions set encrypted_app_secret=?,connection_snapshot_json=? where version=?')
      .run('damaged-ciphertext', JSON.stringify(damagedSnapshot), row.version)
    expect(resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner')).toMatchObject({ appSecret: 'old-secret', source: 'archive' })
    db.prepare("update expenses_feishu_submissions set tenant_key='tenant-other' where id='submission-old'").run()
    expect(() => resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner')).toThrow(/No valid/)
  })

  it('fails closed for missing legacy snapshots, owner mismatch, app/tenant mismatch and revision drift', () => {
    const db = fixture()
    installCredentialArchive(db)
    promote(db)
    expect(() => resolveSubmissionOwner(db, codec, 'submission-old', 'other-owner')).toThrow()
    expect(() => resolveRevisionOwner(db, codec, 'revision-old', 'other-owner')).toThrow()
    db.prepare("update expenses_feishu_submissions set tenant_key='' where id='submission-old'").run()
    expect(() => resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner')).toThrow(/tenantKey/)
    db.prepare("update expenses_feishu_submissions set tenant_key='tenant-wrong' where id='submission-old'").run()
    expect(() => resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner')).toThrow(/No valid/)
    db.prepare("update expenses_feishu_submissions set tenant_key='tenant-old', app_id='cli-wrong' where id='submission-old'").run()
    expect(() => resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner')).toThrow(/No valid/)
    db.prepare("update expenses_feishu_submissions set app_id='cli-old-app' where id='submission-old'").run()
    db.prepare("update expenses_feishu_revisions set feishu_user_id='other-feishu-user' where id='revision-old'").run()
    expect(() => resolveRevisionOwner(db, codec, 'revision-old', 'auth-owner')).toThrow(/differs/)
    expect(() => promote(db, 'another-app', 'another-secret', 7)).toThrow(/revision changed/)
    expect(db.prepare('select count(*) as n from expenses_feishu_credential_versions').get()).toEqual({ n: 1 })
  })

  it('requires a unique instance and never borrows current workflow fields for an unknown old revision', () => {
    const db = fixture()
    installCredentialArchive(db)
    promote(db)
    db.prepare("update expenses_feishu_submissions set connection_revision=1 where id='submission-old'").run()
    const oldScope = resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner')
    expect(oldScope.appSecret).toBe('old-secret')
    expect(oldScope.originalConnection).toBeUndefined()
    db.prepare('insert into expenses_feishu_submissions values(?,?,?,?,?,?,?,?,?,?,?)').run(
      'submission-duplicate', 'primary', 'cli-old-app', 'tenant-old', 'approval-old', 1,
      'auth-owner', 'feishu-owner', 'instance-old', 'uuid-duplicate', 'submitted',
    )
    expect(() => resolveInstanceOwner(db, codec, 'primary', 'instance-old')).toThrow(/no unique/)
  })

  it('keeps an empty historical approval snapshot and reads through proven old-App context after cutover', () => {
    const db = fixture()
    installCredentialArchive(db)
    db.prepare("update expenses_feishu_submissions set approval_code='' where id='submission-old'").run()
    const before = snapshot(db)
    expect(() => promote(db)).toThrow(/lacks old-App reader proof/)
    expect(snapshot(db)).toEqual(before)
    expect(() => promoteCredential(db, codec, {
      connectionId: 'primary', expectedRevision: 7, appId: 'cli-canonical', tenantKey: 'tenant-old',
      tenantName: '示例组织', appSecret: 'canonical-secret', archivedAt: '2026-10-25T00:00:00Z',
      legacyReaderProofs: [{ ...oldReaderProof, observedApplicantUserId: 'different-user' }],
    })).toThrow(/applicant proof differs/)
    expect(db.prepare('select count(*) as n from expenses_feishu_legacy_reader_contexts').get()).toEqual({ n: 0 })
    expect(promoteCredential(db, codec, {
      connectionId: 'primary', expectedRevision: 7, appId: 'cli-canonical', tenantKey: 'tenant-old',
      tenantName: '示例组织', appSecret: 'canonical-secret', archivedAt: '2026-10-25T00:00:00Z', legacyReaderProofs: [oldReaderProof],
    })).toEqual({ changed: true, revision: 8 })
    expect(db.prepare("select approval_code from expenses_feishu_submissions where id='submission-old'").get()).toEqual({ approval_code: '' })
    const reader = resolveSubmittedReaderOwner(db, codec, 'submission-old', 'auth-owner')
    expect(reader).toMatchObject({
      source: 'legacy-reader-context-at-cutover', appId: 'cli-old-app', approvalCode: 'approval-old',
      appSecret: 'old-secret', ownerAuthUserId: 'auth-owner', feishuUserId: 'feishu-owner',
    })
    expect(reader.originalConnection).toMatchObject({ app_id: 'cli-old-app', approval_code: 'approval-old' })
    expect(resolveRevisionOwner(db, codec, 'revision-old', 'auth-owner').appSecret).toBe('old-secret')
    expect(resolveInstanceOwner(db, codec, 'primary', 'instance-old').source).toBe('legacy-reader-context-at-cutover')
    expect(() => resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner')).toThrow(/approvalCode/)
    expect(() => resolveUnknownRecoveryOwner(db, codec, 'submission-old', 'auth-owner')).toThrow(/No unknown/)
  })

  it('captures four-empty legacy history as a reader-only old-App context without filling original fields', () => {
    const db = fourEmptyFixture()
    const before = snapshot(db)
    expect(resolveSubmittedReaderOwner(db, codec, 'submission-old', 'auth-owner')).toMatchObject({
      source: 'legacy-pre-cutover-current-reader', feishuUserId: 'feishu-owner', readerOnly: true,
    })
    expect(promoteCredential(db, codec, {
      connectionId: 'primary', expectedRevision: 7, appId: 'cli-canonical', tenantKey: 'tenant-old',
      tenantName: '示例组织', appSecret: 'canonical-secret', archivedAt: '2026-10-25T00:00:00Z',
      legacyReaderProofs: [derivedProof(db)],
    })).toEqual({ changed: true, revision: 8 })
    expect(db.prepare("select app_id,tenant_key,approval_code,feishu_user_id from expenses_feishu_submissions where id='submission-old'").get())
      .toEqual({ app_id: '', tenant_key: '', approval_code: '', feishu_user_id: '' })
    expect(snapshot(db).expenses_feishu_submissions).toEqual(before.expenses_feishu_submissions)
    const context = db.prepare("select feishu_user_id,proof_provenance_json from expenses_feishu_legacy_reader_contexts where submission_id='submission-old'").get() as { feishu_user_id: string; proof_provenance_json: string }
    expect(context.feishu_user_id).toBe('feishu-owner')
    expect(JSON.parse(context.proof_provenance_json)).toMatchObject({ provenance: 'old-app-get-instance-and-owner-binding',
      sourceOwnerAuthUserId: 'auth-owner', bindingFeishuUserId: 'feishu-owner', bindingUpdatedAt: '2026-10-01T00:00:00Z' })
    expect(resolveSubmittedReaderOwner(db, codec, 'submission-old', 'auth-owner')).toMatchObject({
      appId: 'cli-old-app', appSecret: 'old-secret', feishuUserId: 'feishu-owner', readerOnly: true,
      source: 'legacy-reader-context-at-cutover',
    })
    expect(resolveInstanceOwner(db, codec, 'primary', 'instance-old').readerOnly).toBe(true)
    expect(() => resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner')).toThrow()
    expect(() => resolveUnknownRecoveryOwner(db, codec, 'submission-old', 'auth-owner')).toThrow()
  })

  it('uses only a transient owner-bound reader for an unpromoted four-empty instance', () => {
    const db = fourEmptyFixture()
    const before = snapshot(db)
    const scope = resolveSubmittedReaderOwner(db, codec, 'submission-old', 'auth-owner')
    expect(scope).toMatchObject({ source: 'legacy-pre-cutover-current-reader', appId: 'cli-old-app',
      approvalCode: 'approval-old', feishuUserId: 'feishu-owner', readerOnly: true })
    expect(scope.readerInvariantFingerprint).toMatch(/^[a-f0-9]{64}$/u)
    expect(resolveInstanceOwner(db, codec, 'primary', 'instance-old').readerInvariantFingerprint)
      .toBe(scope.readerInvariantFingerprint)
    expect(snapshot(db)).toEqual(before)
    expect(db.prepare('select count(*) as n from expenses_feishu_legacy_reader_contexts').get()).toEqual({ n: 0 })
    expect(() => resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner')).toThrow()
    expect(() => resolveUnknownRecoveryOwner(db, codec, 'submission-old', 'auth-owner')).toThrow()
    db.prepare("update expenses_feishu_identity_links set updated_at='newer' where auth_user_id='auth-owner'").run()
    expect(resolveInstanceOwner(db, codec, 'primary', 'instance-old').readerInvariantFingerprint)
      .not.toBe(scope.readerInvariantFingerprint)
  })

  it('rejects ambiguous or changed transient owner candidates and any canonical fallback', () => {
    const db = fourEmptyFixture()
    const read = () => resolveSubmittedReaderOwner(db, codec, 'submission-old', 'auth-owner')
    db.prepare("update expenses_feishu_identity_links set feishu_user_id='' where auth_user_id='auth-owner'").run()
    expect(read).toThrow(/binding candidate/)
    db.prepare("update expenses_feishu_identity_links set feishu_user_id='feishu-owner' where auth_user_id='auth-owner'").run()
    db.prepare('insert into expenses_feishu_identity_links values(?,?,?,?,?,?)')
      .run('primary', 'other-owner', 'feishu-owner', '', 0, '2026-10-01T00:00:00Z')
    expect(read).toThrow(/unique original owner/)
    db.prepare("delete from expenses_feishu_identity_links where auth_user_id='other-owner'").run()
    db.prepare('insert into expenses_feishu_submissions values(?,?,?,?,?,?,?,?,?,?,?)')
      .run('duplicate', 'primary', '', '', '', 7, 'other-owner', '', 'instance-old', 'uuid-duplicate', 'submitted')
    expect(read).toThrow(/unique original owner/)
    db.prepare("delete from expenses_feishu_submissions where id='duplicate'").run()
    db.prepare("update expenses_feishu_submissions set app_id='cli-old-app' where id='submission-old'").run()
    expect(read).toThrow(/four-empty/)
    db.prepare("update expenses_feishu_submissions set app_id='' where id='submission-old'").run()
    archiveConnectionRevision(db, 'primary', '2026-10-24T00:00:00Z')
    expect(read).toThrow(/Unversioned/)
    db.prepare('delete from expenses_feishu_credential_versions').run()
    db.prepare("insert into expenses_feishu_canonical_metadata values(?,?,?,?,?)")
      .run('primary', 'cli-canonical', 'tenant-old', '示例组织', '2026-10-25T00:00:00Z')
    expect(read).toThrow(/lacks old-App reader context/)
  })

  it('rejects changed owner binding, known open_id, duplicate owner and partial missing snapshots before cutover writes', () => {
    const db = fixture()
    installCredentialArchive(db)
    db.prepare("update expenses_feishu_submissions set app_id='',tenant_key='',approval_code='',feishu_user_id='' where id='submission-old'").run()
    const proof = derivedProof(db)
    const promoteWith = (candidate: typeof proof) => promoteCredential(db, codec, {
      connectionId: 'primary', expectedRevision: 7, appId: 'cli-canonical', tenantKey: 'tenant-old',
      tenantName: '示例组织', appSecret: 'canonical-secret', archivedAt: '2026-10-25T00:00:00Z',
      legacyReaderProofs: [candidate],
    })
    db.prepare("update expenses_feishu_identity_links set updated_at='changed' where auth_user_id='auth-owner'").run()
    expect(() => promoteWith(proof)).toThrow(/binding or instance changed/)
    db.prepare("update expenses_feishu_identity_links set updated_at='2026-10-01T00:00:00Z' where auth_user_id='auth-owner'").run()
    expect(() => promoteWith({ ...proof, observedOpenIdSha256: proof.bindingUserIdSha256 })).toThrow(/proof differs/)
    db.prepare('insert into expenses_feishu_submissions values(?,?,?,?,?,?,?,?,?,?,?)').run(
      'other-submission', 'primary', '', '', '', 7, 'other-owner', '', 'instance-old', 'uuid-other', 'submitted',
    )
    expect(() => promoteWith(proof)).toThrow(/binding or instance changed/)
    db.prepare("delete from expenses_feishu_submissions where id='other-submission'").run()
    db.prepare("update expenses_feishu_submissions set app_id='cli-old-app' where id='submission-old'").run()
    expect(() => promoteWith(proof)).toThrow(/original submission/)
    expect(db.prepare('select count(*) as n from expenses_feishu_credential_versions').get()).toEqual({ n: 0 })
    expect(db.prepare('select count(*) as n from expenses_feishu_legacy_reader_contexts').get()).toEqual({ n: 0 })
  })

  it('blocks cutover while a UUID or revision remains in flight and never uses reader context for recovery', () => {
    const db = fixture()
    installCredentialArchive(db)
    db.prepare("update expenses_feishu_submissions set status='unknown',approval_code='' where id='submission-old'").run()
    expect(() => promote(db)).toThrow(/in-flight Feishu submission/)
    expect(() => resolveUnknownRecoveryOwner(db, codec, 'submission-old', 'auth-owner')).toThrow(/approvalCode/)
    expect(db.prepare('select count(*) as n from expenses_feishu_credential_versions').get()).toEqual({ n: 0 })
    db.prepare("update expenses_feishu_submissions set status='submitted',approval_code='approval-old' where id='submission-old'").run()
    db.prepare("update expenses_feishu_revisions set status='unknown' where id='revision-old'").run()
    expect(() => promote(db)).toThrow(/in-flight Feishu revision/)
    expect(db.prepare('select count(*) as n from expenses_feishu_credential_versions').get()).toEqual({ n: 0 })
  })

  it('never changes failed or terminal submissions and does not replay remote writes', () => {
    const db = fixture()
    db.prepare("update expenses_feishu_submissions set status='failed' where id='submission-old'").run()
    installCredentialArchive(db)
    const before = db.prepare('select * from expenses_feishu_submissions').all()
    promote(db)
    expect(db.prepare('select * from expenses_feishu_submissions').all()).toEqual(before)
    expect(resolveSubmissionOwner(db, codec, 'submission-old', 'auth-owner').source).toBe('archive')
    db.prepare("update expenses_feishu_submissions set status='approved' where id='submission-old'").run()
    const terminal = db.prepare('select * from expenses_feishu_submissions').all()
    promote(db, 'cli-canonical', 'rotated-canonical-secret', 8)
    expect(db.prepare('select * from expenses_feishu_submissions').all()).toEqual(terminal)
  })

  it('permits admin-managed verify-only OAuth only for the same typed user_id and tenant', () => {
    const base = {
      adminManaged: true, originalFeishuId: 'feishu-owner', originalIdTypeEvidence: 'user_id' as const,
      verifiedUserId: 'feishu-owner', expectedTenantKey: 'tenant-old', verifiedTenantKey: 'tenant-old',
    }
    expect(decideAdminManagedOAuthProof(base)).toBe('shared-proof-only')
    expect(() => decideAdminManagedOAuthProof({ ...base, verifiedUserId: 'another-user' })).toThrow(/conflicts/)
    expect(decideAdminManagedOAuthProof({ ...base, originalIdTypeEvidence: 'unknown' })).toBe('shared-proof-only')
    expect(() => decideAdminManagedOAuthProof({ ...base, originalIdTypeEvidence: 'unknown', originalFeishuId: 'ou_legacy-open-id' })).toThrow(/conflicts/)
    expect(() => decideAdminManagedOAuthProof({ ...base, originalIdTypeEvidence: 'open_id' })).toThrow(/conflicts/)
    expect(() => decideAdminManagedOAuthProof({ ...base, originalFeishuId: '' })).toThrow(/conflicts/)
    expect(() => decideAdminManagedOAuthProof({ ...base, verifiedTenantKey: 'other-tenant' })).toThrow(/tenant differs/)
    expect(decideAdminManagedOAuthProof({ ...base, adminManaged: false })).toBe('normal-binding')
  })
})
