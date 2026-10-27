import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { inspect } from 'node:util'

/** Matches Seal feishuStore.ts v1 AES-256-GCM envelope. Server-side only. */
export interface SecretCodec { encrypt(clear: string): string; decrypt(ciphertext: string): string }
export function sealSecretCodec(secret: string): SecretCodec {
  const key = createHash('sha256').update(secret).digest()
  return {
    encrypt(clear) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const bytes = Buffer.concat([cipher.update(clear, 'utf8'), cipher.final()])
      return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), bytes.toString('base64url')].join('.')
    },
    decrypt(value) {
      const [version, iv, tag, ciphertext] = value.split('.')
      if (version !== 'v1' || !iv || !tag || !ciphertext) throw new Error('飞书连接密钥密文格式无效')
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
      decipher.setAuthTag(Buffer.from(tag, 'base64url'))
      return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8')
    },
  }
}

type Kind = 'legacy' | 'canonical'
type Purpose = 'create' | 'oauth' | 'definition' | 'instance' | 'attachment' | 'batch-task' | 'event'
type EvidenceKind = 'legacy-reader-context' | 'created-by-canonical' | 'native-created-before-cutover' | 'native-created-after-cutover' | 'native-verified-legacy-event'
type VersionRow = {
  id: string; connection_id: string; version_no: number; kind: Kind; app_id: string;
  app_secret_ciphertext: string; verification_token_ciphertext: string;
  configured_tenant_key: string; verified_scope_tenant_key: string; approval_code: string; created_at: string
}
type SelectionRow = { connection_id: string; active_version_id: string; cutover_at_ms: number | null; verified_tenant_name: string }
export type InstanceSource = { tenantKey: string; approvalCode: string; instanceCode: string; connectionId: string }
export type NativeInstanceResult = { instanceCode: string; approvalCode: string; createdAtMs: number | null; applicantUserId: string }
export type UnknownEvent = InstanceSource & { verifiedEventAppId: string }
export type Owner = InstanceSource & { ownerAppId: string; evidenceKind: EvidenceKind; evidenceRef: string }

/** Intentionally cannot be serialized as an API response or logged via inspect. */
export class ProviderCredential {
  private readonly brand = 'seal-provider-credential'
  constructor(
    readonly versionId: string, readonly connectionId: string, readonly appId: string,
    readonly appSecret: string, readonly verificationToken: string,
    readonly tenantKey: string, readonly approvalCode: string,
    readonly purpose: Purpose,
  ) { void this.brand }
  toJSON(): never { throw new Error('ProviderCredential must remain on the server') }
  [inspect.custom](): string { return `ProviderCredential(${this.connectionId}, ${this.appId}, ${this.purpose}, secret=redacted)` }
}

function required(value: string, name: string): string {
  const result = value.trim()
  if (!result) throw new Error(`${name} required`)
  return result
}
function sameSecret(a: string, b: string): boolean {
  const left = createHash('sha256').update(a).digest()
  const right = createHash('sha256').update(b).digest()
  return timingSafeEqual(left, right)
}

/** Owns only Seal's additive credential/owner tables. It never mutates legacy business rows. */
export class SealCredentialDao {
  constructor(private readonly db: DatabaseSync, private readonly codec: SecretCodec, private readonly now: () => number = Date.now) {}

  install(): void {
    this.db.exec(`
      create table if not exists seal_feishu_credential_versions (
        id text primary key, connection_id text not null, version_no integer not null,
        kind text not null check(kind in ('legacy','canonical')), app_id text not null,
        app_secret_ciphertext text not null, verification_token_ciphertext text not null,
        configured_tenant_key text not null, verified_scope_tenant_key text not null,
        approval_code text not null, created_at text not null,
        unique(connection_id,version_no)
      );
      create table if not exists seal_feishu_credential_usability (
        version_id text primary key references seal_feishu_credential_versions(id), usable integer not null check(usable in (0,1))
      );
      create table if not exists seal_feishu_credential_selection (
        connection_id text primary key, active_version_id text not null references seal_feishu_credential_versions(id),
        cutover_at_ms integer, verified_tenant_name text not null default ''
      );
      create table if not exists seal_feishu_instance_owners (
        tenant_key text not null, approval_code text not null, instance_code text not null,
        connection_id text not null, owner_app_id text not null, evidence_kind text not null,
        evidence_ref text not null, first_seen_at text not null,
        primary key(tenant_key,approval_code,instance_code)
      );
      create trigger if not exists seal_feishu_credential_versions_no_update
        before update on seal_feishu_credential_versions begin select raise(abort,'credential version immutable'); end;
      create trigger if not exists seal_feishu_credential_versions_no_delete
        before delete on seal_feishu_credential_versions begin select raise(abort,'credential version immutable'); end;
      create trigger if not exists seal_feishu_instance_owners_no_update
        before update on seal_feishu_instance_owners begin select raise(abort,'instance owner immutable'); end;
      create trigger if not exists seal_feishu_instance_owners_no_delete
        before delete on seal_feishu_instance_owners begin select raise(abort,'instance owner immutable'); end;
    `)
    const columns=this.db.prepare('pragma table_info(seal_feishu_credential_selection)').all() as Array<{name:string}>
    if (!columns.some(column=>column.name==='verified_tenant_name'))
      this.db.exec("alter table seal_feishu_credential_selection add column verified_tenant_name text not null default ''")
  }

  private transaction<T>(run: () => T): T {
    const nested = this.db.isTransaction
    const savepoint = nested ? `seal_credential_${randomUUID().replaceAll('-','')}` : ''
    this.db.exec(nested ? `savepoint ${savepoint}` : 'begin immediate')
    try { const result = run(); this.db.exec(nested ? `release ${savepoint}` : 'commit'); return result }
    catch (error) {
      if (nested) { this.db.exec(`rollback to ${savepoint}`); this.db.exec(`release ${savepoint}`) }
      else this.db.exec('rollback')
      throw error
    }
  }
  private version(id: string): VersionRow {
    const row = this.db.prepare('select * from seal_feishu_credential_versions where id=?').get(id) as VersionRow | undefined
    if (!row) throw new Error('credential version missing')
    return row
  }
  private selection(connectionId: string): SelectionRow {
    const row = this.db.prepare('select * from seal_feishu_credential_selection where connection_id=?').get(connectionId) as SelectionRow | undefined
    if (!row) throw new Error('credential lineage not installed for connection')
    return row
  }
  private latestUsable(connectionId: string, appId: string): VersionRow {
    const row = this.db.prepare(`select v.* from seal_feishu_credential_versions v
      join seal_feishu_credential_usability u on u.version_id=v.id and u.usable=1
      where v.connection_id=? and v.app_id=? order by v.version_no desc limit 1`).get(connectionId, appId) as VersionRow | undefined
    if (!row) throw new Error('owner app has no usable credential')
    return row
  }
  private provider(row: VersionRow, purpose: Purpose): ProviderCredential {
    return new ProviderCredential(row.id, row.connection_id, row.app_id,
      this.codec.decrypt(row.app_secret_ciphertext), this.codec.decrypt(row.verification_token_ciphertext),
      row.verified_scope_tenant_key, row.approval_code, purpose)
  }

  isVersioned(connectionId: string): boolean {
    return Boolean(this.db.prepare('select 1 from seal_feishu_credential_selection where connection_id=?').get(connectionId))
  }
  canonicalTenantName(connectionId: string): string {
    return this.isVersioned(connectionId) && this.canonicalActive(connectionId) ? this.selection(connectionId).verified_tenant_name : ''
  }
  canonicalActive(connectionId: string): ProviderCredential | null {
    if (!this.isVersioned(connectionId)) return null
    const selected = this.selection(connectionId)
    const active = this.version(selected.active_version_id)
    return active.kind === 'canonical' ? this.provider(this.latestUsable(connectionId, active.app_id), 'event') : null
  }
  legacyWebhook(connectionId: string): ProviderCredential | null {
    if (!this.isVersioned(connectionId)) return null
    const row = this.db.prepare("select * from seal_feishu_credential_versions where connection_id=? and kind='legacy' order by version_no limit 1").get(connectionId) as VersionRow | undefined
    return row ? this.provider(this.latestUsable(connectionId, row.app_id), 'event') : null
  }

  archiveLegacy(connectionId: string, verifiedScopeTenantKey: string): string {
    required(connectionId, 'connectionId'); required(verifiedScopeTenantKey, 'verified scope tenant')
    return this.transaction(() => {
      const source = this.db.prepare('select * from seal_feishu_connections where id=?').get(connectionId) as
        { id: string; app_id: string; app_secret_ciphertext: string; verification_token_ciphertext: string; tenant_key: string; approval_code: string } | undefined
      if (!source) throw new Error('legacy connection missing')
      const appId = required(source.app_id, 'legacy appId')
      required(this.codec.decrypt(source.app_secret_ciphertext), 'legacy secret')
      required(this.codec.decrypt(source.verification_token_ciphertext), 'legacy token')
      const existing = this.db.prepare("select * from seal_feishu_credential_versions where connection_id=? and kind='legacy' order by version_no limit 1").get(connectionId) as VersionRow | undefined
      if (existing) {
        if (existing.app_id !== appId || existing.app_secret_ciphertext !== source.app_secret_ciphertext ||
          existing.verification_token_ciphertext !== source.verification_token_ciphertext ||
          existing.configured_tenant_key !== source.tenant_key || existing.verified_scope_tenant_key !== verifiedScopeTenantKey ||
          existing.approval_code !== source.approval_code) throw new Error('legacy snapshot changed; manual review required')
        return existing.id
      }
      const id = randomUUID()
      this.db.prepare(`insert into seal_feishu_credential_versions values(?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, connectionId, 1, 'legacy', appId, source.app_secret_ciphertext, source.verification_token_ciphertext,
        source.tenant_key, verifiedScopeTenantKey, source.approval_code, new Date(this.now()).toISOString())
      this.db.prepare('insert into seal_feishu_credential_usability values(?,1)').run(id)
      this.db.prepare('insert into seal_feishu_credential_selection(connection_id,active_version_id,cutover_at_ms) values(?,?,null)').run(connectionId, id)
      return id
    })
  }

  addCanonicalActive(input: { connectionId: string; appId: string; appSecret: string; verificationToken: string; verifiedScopeTenantKey: string; verifiedTenantName: string; approvalCode: string; cutoverAtMs: number }): string {
    return this.transaction(() => {
      const selection = this.selection(input.connectionId)
      const legacy = this.version(selection.active_version_id)
      if (legacy.kind !== 'legacy') {
        const active = legacy
        if (active.app_id === input.appId && active.verified_scope_tenant_key === input.verifiedScopeTenantKey && active.approval_code === input.approvalCode &&
          selection.cutover_at_ms === input.cutoverAtMs && selection.verified_tenant_name === input.verifiedTenantName && sameSecret(this.codec.decrypt(active.app_secret_ciphertext), input.appSecret) &&
          sameSecret(this.codec.decrypt(active.verification_token_ciphertext), input.verificationToken)) return active.id
        throw new Error('canonical activation already differs')
      }
      if (!Number.isSafeInteger(input.cutoverAtMs) || input.cutoverAtMs <= 0) throw new Error('invalid cutover time')
      required(input.verifiedTenantName,'verified tenant name')
      if (required(input.verifiedScopeTenantKey, 'verified scope tenant') !== legacy.verified_scope_tenant_key ||
          required(input.approvalCode, 'approval code') !== legacy.approval_code) throw new Error('canonical scope or approval differs')
      if (required(input.appId, 'canonical appId') === legacy.app_id) throw new Error('canonical appId must differ from legacy')
      required(input.appSecret, 'canonical secret'); required(input.verificationToken, 'canonical token')
      if (sameSecret(input.verificationToken, this.codec.decrypt(legacy.verification_token_ciphertext))) throw new Error('event tokens must differ')
      const id = randomUUID()
      const next = this.db.prepare('select coalesce(max(version_no),0)+1 as n from seal_feishu_credential_versions where connection_id=?').get(input.connectionId) as { n: number }
      this.db.prepare(`insert into seal_feishu_credential_versions values(?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, input.connectionId, next.n, 'canonical', input.appId, this.codec.encrypt(input.appSecret), this.codec.encrypt(input.verificationToken),
        legacy.configured_tenant_key, input.verifiedScopeTenantKey, input.approvalCode, new Date(this.now()).toISOString())
      this.db.prepare('insert into seal_feishu_credential_usability values(?,1)').run(id)
      this.db.prepare('update seal_feishu_credential_selection set active_version_id=?,cutover_at_ms=?,verified_tenant_name=? where connection_id=?').run(id, input.cutoverAtMs, input.verifiedTenantName, input.connectionId)
      return id
    })
  }

  rotateSecret(input: { connectionId: string; appId: string; appSecret: string; verificationToken: string }): string {
    return this.transaction(() => {
      const prior = this.latestUsable(input.connectionId, required(input.appId, 'appId'))
      required(input.appSecret, 'secret'); required(input.verificationToken, 'token')
      const otherTokens = this.db.prepare(`select v.verification_token_ciphertext from seal_feishu_credential_versions v
        join seal_feishu_credential_usability u on u.version_id=v.id and u.usable=1
        where v.connection_id=? and v.app_id<>?`).all(input.connectionId, input.appId) as Array<{ verification_token_ciphertext: string }>
      if (otherTokens.some(row => sameSecret(this.codec.decrypt(row.verification_token_ciphertext), input.verificationToken)))
        throw new Error('event token must differ from other app')
      if (sameSecret(this.codec.decrypt(prior.app_secret_ciphertext), input.appSecret) &&
          sameSecret(this.codec.decrypt(prior.verification_token_ciphertext), input.verificationToken)) return prior.id
      const next = this.db.prepare('select coalesce(max(version_no),0)+1 as n from seal_feishu_credential_versions where connection_id=?').get(input.connectionId) as { n: number }
      const id = randomUUID()
      this.db.prepare('insert into seal_feishu_credential_versions values(?,?,?,?,?,?,?,?,?,?,?)').run(id, input.connectionId, next.n,
        prior.kind, prior.app_id, this.codec.encrypt(input.appSecret), this.codec.encrypt(input.verificationToken),
        prior.configured_tenant_key, prior.verified_scope_tenant_key, prior.approval_code, new Date(this.now()).toISOString())
      this.db.prepare('insert into seal_feishu_credential_usability values(?,1)').run(id)
      const selected = this.selection(input.connectionId)
      if (this.version(selected.active_version_id).app_id === input.appId)
        this.db.prepare('update seal_feishu_credential_selection set active_version_id=? where connection_id=?').run(id, input.connectionId)
      return id
    })
  }
  setUsable(versionId: string, usable: boolean): void {
    this.transaction(() => {
      const row = this.version(versionId)
      if (!usable && this.selection(row.connection_id).active_version_id === versionId) throw new Error('cannot disable active credential')
      this.db.prepare('update seal_feishu_credential_usability set usable=? where version_id=?').run(Number(usable), versionId)
    })
  }

  forNew(connectionId: string, purpose: 'create' | 'oauth' | 'definition'): ProviderCredential {
    const selected = this.selection(connectionId)
    const active = this.version(selected.active_version_id)
    return this.provider(this.latestUsable(connectionId, active.app_id), purpose)
  }
  forInstance(source: InstanceSource, purpose: 'instance' | 'attachment' | 'batch-task' | 'event'): ProviderCredential {
    const owner = this.owner(source)
    if (!owner) throw new Error('instance owner unknown; blocked')
    if (owner.connectionId !== source.connectionId) throw new Error('logical connection conflict')
    return this.provider(this.latestUsable(source.connectionId, owner.ownerAppId), purpose)
  }
  owner(source: InstanceSource): Owner | null {
    const row = this.db.prepare('select * from seal_feishu_instance_owners where tenant_key=? and approval_code=? and instance_code=?').get(
      source.tenantKey, source.approvalCode, source.instanceCode) as
      { tenant_key: string; approval_code: string; instance_code: string; connection_id: string; owner_app_id: string; evidence_kind: EvidenceKind; evidence_ref: string } | undefined
    return row ? { tenantKey: row.tenant_key, approvalCode: row.approval_code, instanceCode: row.instance_code,
      connectionId: row.connection_id, ownerAppId: row.owner_app_id, evidenceKind: row.evidence_kind, evidenceRef: row.evidence_ref } : null
  }
  private claim(source: InstanceSource, appId: string, evidenceKind: EvidenceKind, evidenceRef: string): Owner {
    required(source.tenantKey, 'tenant'); required(source.approvalCode, 'approval'); required(source.instanceCode, 'instance')
    const existing = this.owner(source)
    if (existing) {
      if (existing.connectionId !== source.connectionId || existing.ownerAppId !== appId) throw new Error('instance owner conflict')
      return existing
    }
    this.db.prepare('insert into seal_feishu_instance_owners values(?,?,?,?,?,?,?,?)').run(source.tenantKey, source.approvalCode,
      source.instanceCode, source.connectionId, appId, evidenceKind, required(evidenceRef, 'evidence'), new Date(this.now()).toISOString())
    return this.owner(source)!
  }
  /** Derived owner rows only; source batch/event/case rows are untouched. */
  backfillKnownLegacy(connectionId: string): number {
    return this.transaction(() => {
      const selection = this.selection(connectionId)
      const legacy = this.db.prepare("select * from seal_feishu_credential_versions where connection_id=? and kind='legacy' order by version_no limit 1").get(connectionId) as VersionRow | undefined
      if (!legacy) throw new Error('legacy version missing')
      if (selection.cutover_at_ms !== null && this.version(selection.active_version_id).kind !== 'canonical') throw new Error('invalid selection')
      const rows = this.db.prepare(`select approval_code,instance_code,'batch' as origin from seal_feishu_approval_batches where connection_id=?
        union select approval_code,instance_code,'event' as origin from seal_feishu_events where connection_id=?`).all(connectionId, connectionId) as
        Array<{ approval_code: string; instance_code: string; origin: string }>
      const distinct = new Set<string>()
      for (const row of rows) {
        if (row.approval_code !== legacy.approval_code) throw new Error('legacy approval mismatch')
        const source = { tenantKey: legacy.verified_scope_tenant_key, approvalCode: row.approval_code, instanceCode: row.instance_code, connectionId }
        this.claim(source, legacy.app_id, 'legacy-reader-context', `${row.origin}:${row.instance_code}`)
        distinct.add(row.instance_code)
      }
      // A case without a matching batch cannot establish its historical approval code.
      const orphan = this.db.prepare(`select 1 from seal_cases c where c.feishu_connection_id=? and c.feishu_instance_code<>''
        and not exists(select 1 from seal_feishu_approval_batches b where b.id=c.feishu_batch_id and b.connection_id=c.feishu_connection_id and b.instance_code=c.feishu_instance_code) limit 1`).get(connectionId)
      if (orphan) throw new Error('orphan historical Seal case requires manual review')
      return distinct.size
    })
  }

  /** Caller must use native getInstance with a credential supplied by this DAO. */
  async claimUnknownFromNative(event: UnknownEvent, nativeGetInstance: (credential: ProviderCredential, instanceCode: string) => Promise<NativeInstanceResult>, boundaryGuardMs = 60_000): Promise<Owner> {
    if (!Number.isSafeInteger(boundaryGuardMs) || boundaryGuardMs < 0) throw new Error('invalid boundary guard')
    const known = this.owner(event)
    if (known) {
      if (known.connectionId !== event.connectionId) throw new Error('logical connection conflict')
      return known
    }
    const selected = this.selection(event.connectionId)
    if (selected.cutover_at_ms === null) throw new Error('cutover not configured; unknown owner blocked')
    const active = this.version(selected.active_version_id)
    const legacy = this.db.prepare("select * from seal_feishu_credential_versions where connection_id=? and kind='legacy' order by version_no limit 1").get(event.connectionId) as VersionRow | undefined
    if (!legacy || active.kind !== 'canonical' || event.tenantKey !== active.verified_scope_tenant_key || event.approvalCode !== active.approval_code)
      throw new Error('event scope unknown; blocked')
    if (event.verifiedEventAppId !== legacy.app_id && event.verifiedEventAppId !== active.app_id) throw new Error('event app unknown; blocked')
    const readVersion = this.latestUsable(event.connectionId, event.verifiedEventAppId)
    const native = await nativeGetInstance(this.provider(readVersion, 'instance'), event.instanceCode)
    if (native.instanceCode !== event.instanceCode || native.approvalCode !== event.approvalCode || !native.applicantUserId)
      throw new Error('native instance evidence incomplete; blocked')
    if (!Number.isSafeInteger(native.createdAtMs) || native.createdAtMs === null || native.createdAtMs <= 0) throw new Error('native creation time missing; blocked')
    const before = native.createdAtMs < selected.cutover_at_ms - boundaryGuardMs
    const after = native.createdAtMs > selected.cutover_at_ms + boundaryGuardMs
    if (!before && !after) throw new Error('instance in cutover boundary; blocked')
    const legacyEvent = event.verifiedEventAppId === legacy.app_id
    const appId = before || legacyEvent ? legacy.app_id : active.app_id
    const evidenceKind = before ? 'native-created-before-cutover' : legacyEvent ? 'native-verified-legacy-event' : 'native-created-after-cutover'
    const evidenceSuffix = `:${native.createdAtMs}:${createHash('sha256').update(native.applicantUserId).digest('hex')}`
    return this.transaction(() => {
      const existing = this.owner(event)
      if (existing) {
        if (existing.connectionId !== event.connectionId) throw new Error('logical connection conflict')
        if (!existing.evidenceRef.endsWith(evidenceSuffix)) throw new Error('concurrent native evidence conflict')
        return existing
      }
      return this.claim(event, appId, evidenceKind, `${event.verifiedEventAppId}${evidenceSuffix}`)
    })
  }

  /** Only a new, already-pinned canonical create response may call this. */
  claimCreatedCanonical(source: InstanceSource, credentialVersionId: string, idempotencyRef: string): Owner {
    return this.transaction(() => {
      const selected = this.selection(source.connectionId)
      const version = this.version(credentialVersionId)
      if (version.kind !== 'canonical' || version.app_id !== this.version(selected.active_version_id).app_id ||
          source.tenantKey !== version.verified_scope_tenant_key || source.approvalCode !== version.approval_code) throw new Error('create credential mismatch')
      const existing = this.owner(source)
      if (existing && (existing.evidenceKind !== 'created-by-canonical' || existing.evidenceRef !== idempotencyRef))
        throw new Error('canonical create idempotency conflict')
      return this.claim(source, version.app_id, 'created-by-canonical', idempotencyRef)
    })
  }
}
