import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

/** Expenses-only candidate. The caller owns the existing AES-GCM codec and approval validation. */
export interface CredentialCodec {
  encrypt(plainText: string): string
  decrypt(cipherText: string): string
}

interface ConnectionRow {
  id: string
  approval_name: string
  app_id: string
  tenant_key: string
  encrypted_app_secret: string
  encrypted_verification_token: string
  approval_code: string
  approval_definition_id: string
  oauth_redirect_url: string
  fields_json: string
  category_options_json: string
  revision: number
  [column: string]: unknown
}

interface ArchivedRow {
  app_id: string
  tenant_key: string
  encrypted_app_secret: string
  connection_snapshot_json: string
  version: number
  connection_revision: number
}

interface SubmissionRow {
  id: string
  connection_id: string
  app_id: string
  tenant_key: string
  approval_code: string
  connection_revision: number
  owner_auth_user_id: string
  feishu_user_id: string
  instance_code: string
  uuid: string
  status: string
}

export interface CredentialScope {
  connectionId: string
  appId: string
  tenantKey: string
  approvalCode: string
  appSecret: string
  verificationToken?: string
  source: 'active' | 'archive' | 'legacy-pre-cutover-current-reader' | 'legacy-reader-context-at-cutover'
  /** The original, immutable submission owner; never derived from a new binding. */
  ownerAuthUserId?: string
  feishuUserId?: string
  submissionId?: string
  instanceCode?: string
  uuid?: string
  /** Exact workflow snapshot, when the submission revision is recoverable. */
  originalConnection?: Readonly<ConnectionRow>
  /** A legacy reader may only read historical approval status. */
  readerOnly?: boolean
  /** Recheck this transient owner and current-credential fingerprint after the native read. */
  readerInvariantFingerprint?: string
}

export interface PromotionInput {
  connectionId: string
  expectedRevision: number
  appId: string
  tenantKey: string
  appSecret: string
  archivedAt: string
  tenantName?: string
  nextWorkflow?: {
    approvalName: string
    approvalCode: string
    approvalDefinitionId: string
    oauthRedirectUrl: string
    encryptedVerificationToken: string
    fieldsJson: string
    categoryOptionsJson: string
  }
  /** Read-only old-App proof for each submitted legacy row with an incomplete creation snapshot. */
  legacyReaderProofs?: LegacyReaderProof[]
  audit?: { actorAuthUserId: string; actorDisplayName: string; operationId: string; origin: 'system-migration' | 'platform-admin' }
}

interface LegacyReaderProofBase {
  submissionId: string
  connectionId: string
  oldAppId: string
  observedInstanceCode: string
  observedApplicantUserId: string
  observedApprovalCode: string
  observedAt: string
}

export type LegacyReaderProof = LegacyReaderProofBase & (
  | { provenance: 'old-app-get-instance' }
  | {
    provenance: 'old-app-get-instance-and-owner-binding'
    sourceOwnerAuthUserId: string
    originalSubmissionSha256: string
    oldConnectionRevision: number
    oldConnectionSha256: string
    originalSnapshot: { appId: ''; tenantKey: ''; approvalCode: ''; feishuUserId: '' }
    bindingFeishuUserId: string
    bindingUserIdSha256: string
    bindingUpdatedAt: string
    observedOpenIdSha256?: string
    observedTenantKey: string
    readerTenantKey: string
    tenantProvenance: 'old-connection' | 'old-app-instance' | 'old-app-credential-scope'
  }
)

interface LegacyReaderRow {
  submission_id: string
  connection_id: string
  owner_auth_user_id: string
  feishu_user_id: string
  instance_code: string
  reader_app_id: string
  reader_tenant_key: string
  reader_approval_code: string
  encrypted_app_secret: string
  connection_snapshot_json: string
  proof_provenance_json: string
  captured_at: string
}

/**
 * Decision only. The caller must perform the normal OAuth state/session checks
 * and exchange the code with the canonical App before using this result.
 */
export function decideAdminManagedOAuthProof(input: {
  adminManaged: boolean
  originalFeishuId: string
  originalIdTypeEvidence?: 'user_id' | 'open_id' | 'unknown'
  verifiedUserId: string
  expectedTenantKey: string
  verifiedTenantKey: string
}): 'normal-binding' | 'shared-proof-only' {
  const expectedTenantKey = required(input.expectedTenantKey, 'expected tenant')
  const verifiedTenantKey = required(input.verifiedTenantKey, 'verified tenant')
  const verifiedUserId = required(input.verifiedUserId, 'verified Feishu user_id')
  if (verifiedTenantKey !== expectedTenantKey) throw new Error('Verified OAuth tenant differs from canonical Expenses tenant')
  if (!input.adminManaged) return 'normal-binding'
  // A fresh, explicit OAuth user_id equal to the legacy value establishes the
  // type even when old storage has no id_type column. A known open_id is never
  // reinterpreted as user_id, even in the unlikely event of a string collision.
  if (input.originalIdTypeEvidence === 'open_id' || !input.originalFeishuId || input.originalFeishuId !== verifiedUserId) {
    throw new Error('Admin-managed Expenses identity conflicts with verified OAuth user_id')
  }
  return 'shared-proof-only'
}

function required(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) throw new Error(`Missing or invalid ${label}`)
  return value
}

function connection(db: DatabaseSync, connectionId: string): ConnectionRow {
  const row = db.prepare('select * from expenses_feishu_connections where id = ?').get(connectionId) as ConnectionRow | undefined
  if (!row) throw new Error('Expenses Feishu connection is missing')
  return row
}

function safeDecrypt(codec: CredentialCodec, encrypted: string): string | null {
  if (!encrypted) return null
  try { return required(codec.decrypt(encrypted), 'decrypted App Secret') } catch { return null }
}

function sha256(value: string): string { return createHash('sha256').update(value).digest('hex') }
function fourEmptySnapshot(row: SubmissionRow): boolean {
  return row.app_id === '' && row.tenant_key === '' && row.approval_code === '' && row.feishu_user_id === ''
}

export function installCredentialArchive(db: DatabaseSync): void {
  db.exec(`create table if not exists expenses_feishu_credential_versions (
    version integer primary key autoincrement,
    connection_id text not null,
    app_id text not null,
    tenant_key text not null,
    encrypted_app_secret text not null,
    connection_revision integer not null,
    connection_snapshot_json text not null,
    archived_at text not null,
    unique(connection_id, connection_revision)
  );
  create index if not exists idx_expenses_feishu_credential_scope
    on expenses_feishu_credential_versions(connection_id, app_id, tenant_key, version desc);
  create table if not exists expenses_feishu_legacy_reader_contexts (
    submission_id text primary key,
    connection_id text not null,
    owner_auth_user_id text not null,
    feishu_user_id text not null,
    instance_code text not null,
    reader_app_id text not null,
    reader_tenant_key text not null,
    reader_approval_code text not null,
    encrypted_app_secret text not null,
    connection_snapshot_json text not null,
    proof_provenance_json text not null,
    captured_at text not null
  );
  create trigger if not exists expenses_feishu_legacy_reader_contexts_no_update
    before update on expenses_feishu_legacy_reader_contexts begin select raise(abort, 'legacy reader context is immutable'); end;
  create trigger if not exists expenses_feishu_legacy_reader_contexts_no_delete
    before delete on expenses_feishu_legacy_reader_contexts begin select raise(abort, 'legacy reader context is immutable'); end;
  create table if not exists expenses_feishu_canonical_metadata (
    connection_id text primary key,
    app_id text not null,
    tenant_key text not null,
    tenant_name text not null,
    enabled_at text not null
  );`)
}

function needsLegacyReader(submission: SubmissionRow): boolean {
  return submission.status === 'submitted' && Boolean(submission.instance_code) &&
    (!submission.app_id || !submission.tenant_key || !submission.approval_code || !submission.feishu_user_id)
}

function currentReaderFingerprint(row: SubmissionRow, old: ConnectionRow, binding: { feishu_user_id: string; updated_at: string },
  claimants: Array<{ auth_user_id: string }>, instances: Array<{ id: string; owner_auth_user_id: string }>): string {
  return sha256(JSON.stringify([
    row.id, row.connection_id, row.app_id, row.tenant_key, row.approval_code, row.connection_revision,
    row.owner_auth_user_id, row.feishu_user_id, row.instance_code, row.uuid, row.status,
    old.id, old.app_id, old.tenant_key, old.approval_code, old.revision,
    old.encrypted_app_secret, old.encrypted_verification_token, old.updated_at,
    binding.feishu_user_id, binding.updated_at, claimants, instances,
  ]))
}

function checkedLegacyReader(db: DatabaseSync, submission: SubmissionRow): LegacyReaderRow | undefined {
  const row = db.prepare('select * from expenses_feishu_legacy_reader_contexts where submission_id=?')
    .get(submission.id) as unknown as LegacyReaderRow | undefined
  if (!row) return undefined
  if (row.connection_id !== submission.connection_id || row.owner_auth_user_id !== submission.owner_auth_user_id ||
      row.instance_code !== submission.instance_code) {
    throw new Error('Legacy reader context owner or instance changed')
  }
  const snapshot = JSON.parse(row.connection_snapshot_json) as ConnectionRow
  const proof = JSON.parse(row.proof_provenance_json) as LegacyReaderProof
  if (snapshot.id !== row.connection_id || snapshot.app_id !== row.reader_app_id ||
      snapshot.approval_code !== row.reader_approval_code || snapshot.encrypted_app_secret !== row.encrypted_app_secret ||
      proof.submissionId !== submission.id ||
      proof.connectionId !== submission.connection_id || proof.oldAppId !== row.reader_app_id ||
      proof.observedInstanceCode !== submission.instance_code ||
      proof.observedApprovalCode !== row.reader_approval_code) {
    throw new Error('Legacy reader context provenance mismatch')
  }
  if (proof.provenance === 'old-app-get-instance-and-owner-binding') {
    if (!fourEmptySnapshot(submission) || proof.sourceOwnerAuthUserId !== submission.owner_auth_user_id ||
        proof.bindingFeishuUserId !== row.feishu_user_id || proof.observedApplicantUserId !== row.feishu_user_id ||
        proof.bindingUserIdSha256 !== sha256(row.feishu_user_id) || !proof.bindingUpdatedAt ||
        proof.originalSnapshot.appId !== '' || proof.originalSnapshot.tenantKey !== '' ||
        proof.originalSnapshot.approvalCode !== '' || proof.originalSnapshot.feishuUserId !== '' ||
        proof.oldConnectionRevision !== snapshot.revision || proof.oldConnectionSha256 !== sha256(JSON.stringify(snapshot)) ||
        proof.readerTenantKey !== row.reader_tenant_key ||
        (proof.tenantProvenance === 'old-connection' && row.reader_tenant_key !== snapshot.tenant_key) ||
        (proof.tenantProvenance === 'old-app-instance' && (snapshot.tenant_key !== '' || !proof.observedTenantKey || row.reader_tenant_key !== proof.observedTenantKey)) ||
        (proof.tenantProvenance === 'old-app-credential-scope' && (snapshot.tenant_key !== '' || proof.observedTenantKey !== '' || row.reader_tenant_key !== '')) ||
        (proof.observedTenantKey && proof.observedTenantKey !== row.reader_tenant_key) ||
        (proof.observedOpenIdSha256 && proof.observedOpenIdSha256 === proof.bindingUserIdSha256)) {
      throw new Error('Derived legacy reader provenance mismatch')
    }
  } else if (proof.provenance !== 'old-app-get-instance' || row.feishu_user_id !== submission.feishu_user_id ||
      proof.observedApplicantUserId !== submission.feishu_user_id || snapshot.tenant_key !== row.reader_tenant_key) {
    throw new Error('Legacy reader context provenance mismatch')
  }
  return row
}

function captureLegacyReader(db: DatabaseSync, row: ConnectionRow, submission: SubmissionRow, proof: LegacyReaderProof, capturedAt: string): void {
  if (!needsLegacyReader(submission)) throw new Error('Legacy reader proof applies only to a submitted instance with incomplete creation snapshot')
  if (checkedLegacyReader(db, submission)) throw new Error('Legacy reader context is already captured')
  if (proof.submissionId !== submission.id || proof.connectionId !== row.id ||
      proof.oldAppId !== row.app_id || proof.observedInstanceCode !== submission.instance_code ||
      proof.observedApprovalCode !== required(row.approval_code, 'old reader approvalCode') ||
      !Number.isFinite(Date.parse(required(proof.observedAt, 'proof observedAt')))) {
    throw new Error('Legacy reader proof does not match the old App, instance, applicant and approval')
  }
  if ((submission.app_id && submission.app_id !== row.app_id) ||
      (submission.tenant_key && submission.tenant_key !== row.tenant_key) ||
      (submission.approval_code && submission.approval_code !== row.approval_code)) {
    throw new Error('Legacy submission snapshot conflicts with old reader context')
  }
  let readerUserId: string
  let readerTenantKey = row.tenant_key
  if (proof.provenance === 'old-app-get-instance-and-owner-binding') {
    if (!fourEmptySnapshot(submission) || proof.sourceOwnerAuthUserId !== submission.owner_auth_user_id ||
        proof.originalSnapshot.appId !== '' || proof.originalSnapshot.tenantKey !== '' ||
        proof.originalSnapshot.approvalCode !== '' || proof.originalSnapshot.feishuUserId !== '' ||
        proof.originalSubmissionSha256 !== sha256(JSON.stringify(submission)) ||
        proof.oldConnectionRevision !== row.revision || proof.oldConnectionSha256 !== sha256(JSON.stringify(row)) ||
        proof.bindingUserIdSha256 !== sha256(proof.bindingFeishuUserId) ||
        proof.observedApplicantUserId !== proof.bindingFeishuUserId ||
        (proof.observedOpenIdSha256 && proof.observedOpenIdSha256 === proof.bindingUserIdSha256)) {
      throw new Error('Derived legacy reader proof differs from original submission or old App')
    }
    const claimants = db.prepare('select auth_user_id from expenses_feishu_identity_links where connection_id=? and feishu_user_id=?')
      .all(row.id, proof.bindingFeishuUserId) as Array<{ auth_user_id: string }>
    const binding = db.prepare('select feishu_user_id,updated_at from expenses_feishu_identity_links where connection_id=? and auth_user_id=?')
      .get(row.id, submission.owner_auth_user_id) as { feishu_user_id: string; updated_at: string } | undefined
    const instances = db.prepare('select id,owner_auth_user_id from expenses_feishu_submissions where connection_id=? and instance_code=?')
      .all(row.id, submission.instance_code) as Array<{ id: string; owner_auth_user_id: string }>
    if (!binding || !required(binding.feishu_user_id, 'owner binding user_id') ||
        binding.feishu_user_id !== proof.bindingFeishuUserId || binding.updated_at !== proof.bindingUpdatedAt ||
        claimants.length !== 1 || claimants[0]?.auth_user_id !== submission.owner_auth_user_id ||
        instances.length !== 1 || instances[0]?.id !== submission.id ||
        instances[0]?.owner_auth_user_id !== submission.owner_auth_user_id) {
      throw new Error('Derived legacy reader owner binding or instance changed')
    }
    if (row.tenant_key) {
      if (proof.tenantProvenance !== 'old-connection' || proof.readerTenantKey !== row.tenant_key ||
          (proof.observedTenantKey && proof.observedTenantKey !== row.tenant_key)) throw new Error('Old App tenant proof differs')
    } else if (proof.tenantProvenance === 'old-app-instance') {
      if (!proof.observedTenantKey || proof.readerTenantKey !== proof.observedTenantKey) throw new Error('Old App tenant proof differs')
    } else if (proof.tenantProvenance !== 'old-app-credential-scope' || proof.observedTenantKey !== '' ||
        proof.readerTenantKey !== '') throw new Error('Old App tenant scope proof differs')
    readerUserId = proof.bindingFeishuUserId
    readerTenantKey = proof.readerTenantKey
  } else if (proof.provenance === 'old-app-get-instance') {
    if (proof.observedApplicantUserId !== required(submission.feishu_user_id, 'original applicant')) {
      throw new Error('Legacy reader applicant proof differs')
    }
    readerUserId = submission.feishu_user_id
  } else throw new Error('Unsupported legacy reader provenance')
  db.prepare(`insert into expenses_feishu_legacy_reader_contexts
    (submission_id,connection_id,owner_auth_user_id,feishu_user_id,instance_code,reader_app_id,reader_tenant_key,
      reader_approval_code,encrypted_app_secret,connection_snapshot_json,proof_provenance_json,captured_at)
    values(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      submission.id, submission.connection_id, required(submission.owner_auth_user_id, 'original owner'), readerUserId,
      submission.instance_code, row.app_id, readerTenantKey, row.approval_code, row.encrypted_app_secret,
      JSON.stringify(row), JSON.stringify(proof), capturedAt,
    )
}

/**
 * Promote one existing logical connection. Flow mapping, identity links, defaults,
 * account options and receipt accounts are deliberately untouched.
 */
export function promoteCredential(db: DatabaseSync, codec: CredentialCodec, input: PromotionInput): { changed: boolean; revision: number } {
  const connectionId = required(input.connectionId, 'connectionId')
  const appId = required(input.appId, 'appId')
  const tenantKey = required(input.tenantKey, 'tenantKey')
  const appSecret = required(input.appSecret, 'appSecret')
  const archivedAt = required(input.archivedAt, 'archivedAt')
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) throw new Error('Invalid expected revision')
  db.exec('begin immediate')
  try {
    const row = connection(db, connectionId)
    if (row.revision !== input.expectedRevision) throw new Error('Expenses Feishu connection revision changed')
    if (!safeDecrypt(codec, row.encrypted_app_secret)) throw new Error('Existing Expenses App Secret cannot be decrypted')
    const workflow = input.nextWorkflow
    const canonical = db.prepare('select app_id,tenant_key,tenant_name from expenses_feishu_canonical_metadata where connection_id=?')
      .get(connectionId) as { app_id: string; tenant_key: string; tenant_name: string } | undefined
    const sameWorkflow = !workflow || (
      workflow.approvalName === row.approval_name && workflow.approvalCode === row.approval_code &&
      workflow.approvalDefinitionId === row.approval_definition_id && workflow.oauthRedirectUrl === row.oauth_redirect_url &&
      (safeDecrypt(codec, workflow.encryptedVerificationToken) ?? '') === (safeDecrypt(codec, row.encrypted_verification_token) ?? '') &&
      workflow.fieldsJson === row.fields_json && workflow.categoryOptionsJson === row.category_options_json
    )
    if (row.app_id === appId && row.tenant_key === tenantKey && codec.decrypt(row.encrypted_app_secret) === appSecret &&
        canonical?.app_id === appId && canonical.tenant_key === tenantKey && canonical.tenant_name === input.tenantName && sameWorkflow) {
      db.exec('commit')
      return { changed: false, revision: row.revision }
    }
    const inFlight = db.prepare(`select id from expenses_feishu_submissions
      where connection_id=? and status in ('pending','preparing','processing','unknown') limit 1`).get(connectionId)
    if (inFlight) throw new Error('Expenses has an in-flight Feishu submission; stop and resolve it before cutover')
    const inFlightRevision = db.prepare(`select id from expenses_feishu_revisions
      where connection_id=? and status in ('copying','processing','unknown') limit 1`).get(connectionId)
    if (inFlightRevision) throw new Error('Expenses has an in-flight Feishu revision; stop and resolve it before cutover')
    const missingSnapshotRows = db.prepare(`select * from expenses_feishu_submissions
      where connection_id=? and status='submitted' and instance_code<>'' and (app_id='' or tenant_key='' or approval_code='' or feishu_user_id='')`).all(connectionId) as unknown as SubmissionRow[]
    const proofs = new Map((input.legacyReaderProofs ?? []).map((proof) => [proof.submissionId, proof]))
    if (proofs.size !== (input.legacyReaderProofs ?? []).length) throw new Error('Duplicate legacy reader proof')
    for (const submission of missingSnapshotRows) {
      if (checkedLegacyReader(db, submission)) continue
      const proof = proofs.get(submission.id)
      if (!proof) throw new Error('Submitted legacy instance lacks old-App reader proof')
      captureLegacyReader(db, row, submission, proof, archivedAt)
      proofs.delete(submission.id)
    }
    if (proofs.size) throw new Error('Legacy reader proof has no eligible original submission')
    // Preserve the complete old connection row, including old ciphertext and
    // workflow fields. SQLite revision is the immutable archive identity.
    db.prepare(`insert into expenses_feishu_credential_versions
      (connection_id,app_id,tenant_key,encrypted_app_secret,connection_revision,connection_snapshot_json,archived_at)
      values(?,?,?,?,?,?,?)`).run(row.id, row.app_id, row.tenant_key, row.encrypted_app_secret, row.revision, JSON.stringify(row), archivedAt)
    if (workflow) {
      required(workflow.approvalCode, 'canonical approvalCode')
      required(workflow.oauthRedirectUrl, 'canonical OAuth redirect')
      JSON.parse(workflow.fieldsJson)
      JSON.parse(workflow.categoryOptionsJson)
    }
    const update = db.prepare(`update expenses_feishu_connections set app_id=?, tenant_key=?, encrypted_app_secret=?,
      approval_name=?,approval_code=?,approval_definition_id=?,oauth_redirect_url=?,encrypted_verification_token=?,
      fields_json=?,category_options_json=?,revision=revision+1, updated_at=? where id=? and revision=?`).run(
      appId, tenantKey, codec.encrypt(appSecret),
      workflow?.approvalName ?? row.approval_name, workflow?.approvalCode ?? row.approval_code,
      workflow?.approvalDefinitionId ?? row.approval_definition_id,
      workflow?.oauthRedirectUrl ?? row.oauth_redirect_url,
      workflow?.encryptedVerificationToken ?? row.encrypted_verification_token,
      workflow?.fieldsJson ?? row.fields_json, workflow?.categoryOptionsJson ?? row.category_options_json,
      archivedAt, connectionId, row.revision,
    )
    if (update.changes !== 1) throw new Error('Expenses Feishu connection revision changed')
    const tenantName = required(input.tenantName, 'canonical tenantName')
    db.prepare(`insert into expenses_feishu_canonical_metadata(connection_id,app_id,tenant_key,tenant_name,enabled_at)
      values(?,?,?,?,?) on conflict(connection_id) do update set app_id=excluded.app_id,tenant_key=excluded.tenant_key,
      tenant_name=excluded.tenant_name,enabled_at=excluded.enabled_at`).run(connectionId, appId, tenantKey, tenantName, archivedAt)
    if (input.audit) {
      const audit = input.audit
      db.prepare(`insert into expenses_audit_logs
        (id,actor_auth_user_id,actor_display_name,action,category_name,summary,created_at)
        values(?,?,?,?,?,?,?)`).run(randomUUID(), audit.actorAuthUserId, audit.actorDisplayName,
          'feishu_canonical_promoted', connectionId,
          `飞书正式切换：${audit.origin}；操作 ${audit.operationId}；连接 ${connectionId}；修订 ${row.revision + 1}`, archivedAt)
    }
    db.exec('commit')
    return { changed: true, revision: row.revision + 1 }
  } catch (error) {
    db.exec('rollback')
    throw error
  }
}

/** Called within an existing Expenses save transaction before a same-App workflow update. */
export function archiveConnectionRevision(db: DatabaseSync, connectionId: string, archivedAt: string): void {
  const row = connection(db, required(connectionId, 'connectionId'))
  db.prepare(`insert into expenses_feishu_credential_versions
    (connection_id,app_id,tenant_key,encrypted_app_secret,connection_revision,connection_snapshot_json,archived_at)
    values(?,?,?,?,?,?,?)`).run(row.id, row.app_id, row.tenant_key, row.encrypted_app_secret, row.revision, JSON.stringify(row), required(archivedAt, 'archivedAt'))
}

export function canonicalTenantName(db: DatabaseSync, connectionId: string, appId: string, tenantKey: string): string | null {
  const row = db.prepare(`select tenant_name from expenses_feishu_canonical_metadata
    where connection_id=? and app_id=? and tenant_key=?`).get(connectionId, appId, tenantKey) as { tenant_name: string } | undefined
  return row?.tenant_name ?? null
}

/** Current app credentials for definition reads, OAuth and new instance creation. */
export function resolveActiveCredential(db: DatabaseSync, codec: CredentialCodec, connectionId: string): CredentialScope {
  const row = connection(db, required(connectionId, 'connectionId'))
  const appSecret = safeDecrypt(codec, row.encrypted_app_secret)
  if (!appSecret) throw new Error('Active Expenses App Secret is unavailable')
  return {
    connectionId: row.id, appId: required(row.app_id, 'active appId'), tenantKey: required(row.tenant_key, 'active tenantKey'),
    approvalCode: required(row.approval_code, 'active approvalCode'), appSecret,
    verificationToken: safeDecrypt(codec, row.encrypted_verification_token) ?? undefined, source: 'active',
  }
}

function resolveHistoricalCredential(db: DatabaseSync, codec: CredentialCodec, submission: SubmissionRow): CredentialScope {
  const connectionId = required(submission.connection_id, 'submission connectionId')
  const appId = required(submission.app_id, 'submission appId')
  const tenantKey = required(submission.tenant_key, 'submission tenantKey')
  const approvalCode = required(submission.approval_code, 'submission approvalCode')
  if (!Number.isSafeInteger(submission.connection_revision) || submission.connection_revision < 1) throw new Error('Missing original connection revision')
  const ownerAuthUserId = required(submission.owner_auth_user_id, 'submission owner')
  const feishuUserId = required(submission.feishu_user_id, 'submission Feishu user')
  const active = connection(db, connectionId)
  const candidates: Array<{ encrypted: string; verification: string; source: 'active' | 'archive' }> = []
  let originalConnection: ConnectionRow | undefined
  if (active.app_id === appId && active.tenant_key === tenantKey) candidates.push({ encrypted: active.encrypted_app_secret, verification: active.encrypted_verification_token, source: 'active' })
  if (active.revision === submission.connection_revision && active.app_id === appId && active.tenant_key === tenantKey && active.approval_code === approvalCode) originalConnection = active
  const archived = db.prepare(`select * from expenses_feishu_credential_versions
    where connection_id=? and app_id=? and tenant_key=? order by version desc`).all(connectionId, appId, tenantKey) as unknown as ArchivedRow[]
  for (const row of archived) {
    const snapshot = JSON.parse(row.connection_snapshot_json) as ConnectionRow
    if (snapshot.id !== connectionId || snapshot.app_id !== appId || snapshot.tenant_key !== tenantKey || snapshot.encrypted_app_secret !== row.encrypted_app_secret) {
      throw new Error('Expenses credential archive integrity mismatch')
    }
    if (row.connection_revision === submission.connection_revision && snapshot.revision === row.connection_revision && snapshot.approval_code === approvalCode) originalConnection = snapshot
    candidates.push({ encrypted: row.encrypted_app_secret, verification: snapshot.encrypted_verification_token, source: 'archive' })
  }
  for (const candidate of candidates) {
    const appSecret = safeDecrypt(codec, candidate.encrypted)
    if (appSecret) return {
      connectionId, appId, tenantKey, approvalCode, appSecret,
      verificationToken: safeDecrypt(codec, candidate.verification) ?? undefined, source: candidate.source,
      ownerAuthUserId, feishuUserId, submissionId: submission.id,
      instanceCode: submission.instance_code, uuid: submission.uuid, originalConnection,
    }
  }
  throw new Error('No valid Expenses credential for the original submission app and tenant')
}

/** Owner-gated read/recovery; missing legacy app/tenant snapshots fail closed. */
export function resolveSubmissionOwner(db: DatabaseSync, codec: CredentialCodec, submissionId: string, ownerAuthUserId: string): CredentialScope {
  const row = db.prepare('select * from expenses_feishu_submissions where id=? and owner_auth_user_id=?')
    .get(required(submissionId, 'submissionId'), required(ownerAuthUserId, 'ownerAuthUserId')) as unknown as SubmissionRow | undefined
  if (!row) throw new Error('Expenses submission is missing or owner does not match')
  return resolveHistoricalCredential(db, codec, row)
}

/** Recovery of an unknown UUID always needs its original, complete creation snapshot. */
export function resolveUnknownRecoveryOwner(db: DatabaseSync, codec: CredentialCodec, submissionId: string, ownerAuthUserId: string): CredentialScope {
  const row = db.prepare('select * from expenses_feishu_submissions where id=? and owner_auth_user_id=?')
    .get(required(submissionId, 'submissionId'), required(ownerAuthUserId, 'ownerAuthUserId')) as unknown as SubmissionRow | undefined
  if (!row || row.status !== 'unknown' || !row.uuid) throw new Error('No unknown Expenses submission with an original UUID')
  return resolveHistoricalCredential(db, codec, row)
}

/** Submitted history may use a separately proven old-App reader, without filling the creation snapshot. */
export function resolveSubmittedReaderOwner(db: DatabaseSync, codec: CredentialCodec, submissionId: string, ownerAuthUserId: string): CredentialScope {
  const row = db.prepare('select * from expenses_feishu_submissions where id=? and owner_auth_user_id=?')
    .get(required(submissionId, 'submissionId'), required(ownerAuthUserId, 'ownerAuthUserId')) as unknown as SubmissionRow | undefined
  if (!row || row.status !== 'submitted' || !row.instance_code) throw new Error('No submitted Expenses instance for this owner')
  if (!needsLegacyReader(row)) return resolveHistoricalCredential(db, codec, row)
  const context = checkedLegacyReader(db, row)
  if (!context) {
    const old = connection(db, row.connection_id)
    const canonical = db.prepare('select 1 from expenses_feishu_canonical_metadata where connection_id=?').get(row.connection_id)
    if (canonical || (row.app_id && row.app_id !== old.app_id) ||
        (row.tenant_key && row.tenant_key !== old.tenant_key) ||
        (row.approval_code && row.approval_code !== old.approval_code)) {
      throw new Error('Submitted legacy instance lacks old-App reader context')
    }
    const appSecret = safeDecrypt(codec, old.encrypted_app_secret)
    if (!appSecret) throw new Error('Pre-cutover Expenses reader App Secret is unavailable')
    let feishuUserId = row.feishu_user_id
    let readerInvariantFingerprint: string | undefined
    if (!feishuUserId) {
      const versioned = db.prepare('select 1 from expenses_feishu_credential_versions where connection_id=? limit 1').get(row.connection_id)
      if (!fourEmptySnapshot(row) || versioned) throw new Error('Unversioned four-empty reader candidate is unavailable')
      const binding = db.prepare('select feishu_user_id,updated_at from expenses_feishu_identity_links where connection_id=? and auth_user_id=?')
        .get(row.connection_id, row.owner_auth_user_id) as { feishu_user_id: string; updated_at: string } | undefined
      if (!binding?.feishu_user_id || !binding.updated_at) throw new Error('Original owner has no current Feishu binding candidate')
      const claimants = db.prepare('select auth_user_id from expenses_feishu_identity_links where connection_id=? and feishu_user_id=?')
        .all(row.connection_id, binding.feishu_user_id) as Array<{ auth_user_id: string }>
      const instances = db.prepare('select id,owner_auth_user_id from expenses_feishu_submissions where connection_id=? and instance_code=?')
        .all(row.connection_id, row.instance_code) as Array<{ id: string; owner_auth_user_id: string }>
      if (claimants.length !== 1 || claimants[0]?.auth_user_id !== row.owner_auth_user_id ||
          instances.length !== 1 || instances[0]?.id !== row.id || instances[0]?.owner_auth_user_id !== row.owner_auth_user_id) {
        throw new Error('Current Feishu reader candidate has no unique original owner')
      }
      feishuUserId = binding.feishu_user_id
      readerInvariantFingerprint = currentReaderFingerprint(row, old, binding, claimants, instances)
    }
    return {
      connectionId: row.connection_id, appId: required(old.app_id, 'legacy reader appId'), tenantKey: old.tenant_key,
      approvalCode: required(old.approval_code, 'legacy reader approvalCode'), appSecret,
      verificationToken: safeDecrypt(codec, old.encrypted_verification_token) ?? undefined,
      source: 'legacy-pre-cutover-current-reader', ownerAuthUserId: row.owner_auth_user_id,
      feishuUserId: required(feishuUserId, 'legacy reader user'), submissionId: row.id,
      instanceCode: row.instance_code, uuid: row.uuid, originalConnection: old,
      ...(readerInvariantFingerprint ? { readerOnly: true, readerInvariantFingerprint } : {}),
    }
  }
  const appSecret = safeDecrypt(codec, context.encrypted_app_secret)
  if (!appSecret) throw new Error('Legacy Expenses reader App Secret is unavailable')
  return {
    connectionId: row.connection_id, appId: context.reader_app_id, tenantKey: context.reader_tenant_key,
    approvalCode: context.reader_approval_code, appSecret,
    verificationToken: safeDecrypt(codec, (JSON.parse(context.connection_snapshot_json) as ConnectionRow).encrypted_verification_token) ?? undefined,
    source: 'legacy-reader-context-at-cutover',
    ownerAuthUserId: row.owner_auth_user_id, feishuUserId: context.feishu_user_id, submissionId: row.id,
    instanceCode: row.instance_code, uuid: row.uuid,
    originalConnection: JSON.parse(context.connection_snapshot_json) as ConnectionRow,
    readerOnly: (JSON.parse(context.proof_provenance_json) as LegacyReaderProof).provenance === 'old-app-get-instance-and-owner-binding',
  }
}

/** Event/status lookup may only use a unique instance with its original owner. */
export function resolveInstanceOwner(db: DatabaseSync, codec: CredentialCodec, connectionId: string, instanceCode: string): CredentialScope {
  const rows = db.prepare(`select * from expenses_feishu_submissions where connection_id=? and instance_code=? limit 2`)
    .all(required(connectionId, 'connectionId'), required(instanceCode, 'instanceCode')) as unknown as SubmissionRow[]
  if (rows.length !== 1) throw new Error('Expenses instance has no unique original submission')
  return resolveSubmittedReaderOwner(db, codec, rows[0]!.id, rows[0]!.owner_auth_user_id)
}

/** Revision has no app snapshot: follow its fixed source submission, never the active app. */
export function resolveRevisionOwner(db: DatabaseSync, codec: CredentialCodec, revisionId: string, ownerAuthUserId: string): CredentialScope {
  const revision = db.prepare('select * from expenses_feishu_revisions where id=? and owner_auth_user_id=?')
    .get(required(revisionId, 'revisionId'), required(ownerAuthUserId, 'ownerAuthUserId')) as {
      source_submission_id: string; connection_id: string; approval_code: string; instance_code: string; feishu_user_id: string
    } | undefined
  if (!revision) throw new Error('Expenses revision is missing or owner does not match')
  const source = resolveSubmittedReaderOwner(db, codec, revision.source_submission_id, ownerAuthUserId)
  if (revision.connection_id !== source.connectionId || revision.approval_code !== source.approvalCode ||
      revision.instance_code !== source.instanceCode || revision.feishu_user_id !== source.feishuUserId) {
    throw new Error('Expenses revision differs from its original submission')
  }
  return source
}
