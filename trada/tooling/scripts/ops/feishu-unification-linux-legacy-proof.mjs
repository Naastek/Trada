import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const MUTABLE = Object.freeze({
  seal: new Set(['seal_feishu_credential_versions', 'seal_feishu_credential_usability',
    'seal_feishu_credential_selection', 'seal_feishu_instance_owners', 'seal_feishu_promotion_receipts']),
  expenses: new Set(['expenses_feishu_connections', 'expenses_feishu_credential_versions',
    'expenses_feishu_canonical_metadata', 'expenses_feishu_legacy_reader_contexts', 'expenses_audit_logs']),
})

function encode(value) {
  if (value === null) return ['null']
  if (typeof value === 'bigint') return ['integer', value.toString()]
  if (typeof value === 'number') return ['number', String(value)]
  if (typeof value === 'string') return ['text', value]
  if (value instanceof Uint8Array) return ['blob', Buffer.from(value).toString('hex')]
  throw new Error('unsupported SQLite value in legacy preservation proof')
}

function quoteIdentifier(value) {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw new Error('invalid SQLite identifier in legacy proof')
  return `"${value.replaceAll('"', '""')}"`
}

function tableDigest(db, table) {
  const info = db.prepare("select wr from pragma_table_list where schema='main' and name=?").get(table)
  const columns = db.prepare('select * from pragma_table_xinfo(?) order by cid').all(table)
  if (!info || ![0, 1].includes(info.wr) || !columns.length) throw new Error('legacy table metadata is incomplete')
  const primaryKey = columns.filter((column) => column.pk > 0).sort((left, right) => left.pk - right.pk)
  if (info.wr === 1 && !primaryKey.length) throw new Error('WITHOUT ROWID legacy table lacks a primary key')
  const names = new Set(columns.map((column) => column.name.toLowerCase()))
  const rowidAlias = info.wr === 0 ? ['rowid', '_rowid_', 'oid'].find((name) => !names.has(name)) : null
  if (info.wr === 0 && !rowidAlias) throw new Error('legacy rowid cannot be addressed without shadowing')
  const order = [...primaryKey.map((column) => quoteIdentifier(column.name)), ...(rowidAlias ? [rowidAlias] : [])]
  const selected = columns.map((column) => quoteIdentifier(column.name)).join(',')
  const hash = createHash('sha256')
  hash.update('legacy-table-v2:').update(JSON.stringify(columns)).update('\n')
  let count = 0
  for (const row of db.prepare(`select ${selected} from ${quoteIdentifier(table)} order by ${order.join(',')}`).iterate()) {
    const item = JSON.stringify(Object.entries(row).map(([key, value]) => [key, encode(value)]))
    hash.update(String(Buffer.byteLength(item))).update(':').update(item)
    count++
  }
  return { count, sha256: hash.digest('hex') }
}

function tableSet(db, app) {
  const names = db.prepare("select name from sqlite_schema where type='table' order by name").all()
    .map((row) => row.name).filter((name) => name.startsWith(`${app}_`) && !name.startsWith('sqlite_'))
  return names.filter((name) => !MUTABLE[app].has(name))
}

function directInFlight(db, app, connectionId) {
  if (app === 'seal') {
    const events = db.prepare(`select count(*) as n from seal_feishu_events where connection_id=?
      and status in ('pending','processing','failed','retry','queued','unknown')`).get(connectionId).n
    const inbox = db.prepare(`select count(*) as n from seal_feishu_verified_event_inbox where connection_id=?
      and status in ('pending_owner','processing','retry','queued','unknown')`).get(connectionId).n
    return events + inbox
  }
  const submissions = db.prepare(`select count(*) as n from expenses_feishu_submissions where connection_id=?
    and status in ('pending','preparing','processing','unknown')`).get(connectionId).n
  const revisions = db.prepare(`select count(*) as n from expenses_feishu_revisions where connection_id=?
    and status in ('copying','processing','unknown')`).get(connectionId).n
  return submissions + revisions
}

function connection(db, app, connectionId) {
  return db.prepare(`select * from ${app}_feishu_connections where id=?`).get(connectionId)
}

/** Captures full business table content, plus the exact legacy encrypted connection row. */
export function captureLegacyState(filename, app, connectionId) {
  if (!MUTABLE[app] || !/^[A-Za-z0-9_-]{1,128}$/.test(connectionId)) throw new Error('invalid legacy proof scope')
  const db = new DatabaseSync(filename, { readOnly: true })
  try {
    db.exec('begin')
    const oldConnection = connection(db, app, connectionId)
    if (!oldConnection) throw new Error(`${app} legacy connection missing`)
    const inFlight = directInFlight(db, app, connectionId)
    if (inFlight !== 0) throw new Error(`${app} has ${inFlight} in-flight or retrying legacy events`)
    const tables = tableSet(db, app)
    const preserved = Object.fromEntries(tables.map((table) => [table, tableDigest(db, table)]))
    const owners = app === 'seal'
      ? db.prepare('select * from seal_feishu_instance_owners where connection_id=? order by tenant_key,approval_code,instance_code').all(connectionId)
      : db.prepare('select * from expenses_feishu_legacy_reader_contexts where connection_id=? order by submission_id').all(connectionId)
    db.exec('commit')
    return { app, connectionId, oldConnection, preserved, owners }
  } finally { db.close() }
}

function equal(value, expected) { return JSON.stringify(value) === JSON.stringify(expected) }
function sha256(value) { return createHash('sha256').update(value).digest('hex') }

/** Verify the two explicitly supported historical reader proof shapes against original rows. */
export function assertLegacyReaderContext(db, row, submission, oldConnection) {
  if (!submission || row.owner_auth_user_id !== submission.owner_auth_user_id ||
      row.instance_code !== submission.instance_code || row.connection_id !== submission.connection_id ||
      row.reader_app_id !== oldConnection.app_id || row.encrypted_app_secret !== oldConnection.encrypted_app_secret ||
      row.reader_approval_code !== oldConnection.approval_code ||
      !equal(JSON.parse(row.connection_snapshot_json), oldConnection)) {
    throw new Error('Expenses legacy reader source or owner differs')
  }
  const proof = JSON.parse(row.proof_provenance_json)
  if (proof.submissionId !== submission.id || proof.connectionId !== row.connection_id ||
      proof.oldAppId !== oldConnection.app_id || proof.observedInstanceCode !== submission.instance_code ||
      proof.observedApprovalCode !== oldConnection.approval_code ||
      !Number.isFinite(Date.parse(proof.observedAt)) ||
      !Number.isFinite(Date.parse(row.captured_at))) {
    throw new Error('Expenses old-App instance evidence differs')
  }
  if (proof.provenance === 'old-app-get-instance') {
    if (!submission.feishu_user_id || row.feishu_user_id !== submission.feishu_user_id ||
        proof.observedApplicantUserId !== submission.feishu_user_id ||
        row.reader_tenant_key !== oldConnection.tenant_key) {
      throw new Error('Expenses original legacy reader evidence differs')
    }
    return 'original'
  }
  if (proof.provenance !== 'old-app-get-instance-and-owner-binding') {
    throw new Error('Expenses unsupported legacy reader provenance')
  }
  const empty = { appId: '', tenantKey: '', approvalCode: '', feishuUserId: '' }
  if (submission.status !== 'submitted' || submission.app_id !== '' || submission.tenant_key !== '' ||
      submission.approval_code !== '' || submission.feishu_user_id !== '' || !equal(proof.originalSnapshot, empty) ||
      proof.sourceOwnerAuthUserId !== submission.owner_auth_user_id ||
      proof.originalSubmissionSha256 !== sha256(JSON.stringify(submission)) ||
      proof.oldConnectionRevision !== oldConnection.revision ||
      proof.oldConnectionSha256 !== sha256(JSON.stringify(oldConnection)) ||
      !row.feishu_user_id || proof.bindingFeishuUserId !== row.feishu_user_id ||
      proof.bindingUserIdSha256 !== sha256(row.feishu_user_id) ||
      proof.observedApplicantUserId !== row.feishu_user_id ||
      !Number.isFinite(Date.parse(proof.bindingUpdatedAt)) ||
      (proof.observedOpenIdSha256 && (!/^[0-9a-f]{64}$/.test(proof.observedOpenIdSha256) ||
        proof.observedOpenIdSha256 === proof.bindingUserIdSha256))) {
    throw new Error('Expenses four-empty reader provenance differs')
  }
  const binding = db.prepare(`select feishu_user_id,updated_at from expenses_feishu_identity_links
    where connection_id=? and auth_user_id=?`).get(row.connection_id, submission.owner_auth_user_id)
  const claimants = db.prepare(`select auth_user_id from expenses_feishu_identity_links
    where connection_id=? and feishu_user_id=?`).all(row.connection_id, row.feishu_user_id)
  const instances = db.prepare(`select id,owner_auth_user_id from expenses_feishu_submissions
    where connection_id=? and instance_code=?`).all(row.connection_id, row.instance_code)
  if (binding?.feishu_user_id !== row.feishu_user_id || binding.updated_at !== proof.bindingUpdatedAt ||
      claimants.length !== 1 || claimants[0].auth_user_id !== submission.owner_auth_user_id ||
      instances.length !== 1 || instances[0].id !== submission.id ||
      instances[0].owner_auth_user_id !== submission.owner_auth_user_id) {
    throw new Error('Expenses original owner binding or competing claim differs')
  }
  const oldTenant = oldConnection.tenant_key
  if (proof.readerTenantKey !== row.reader_tenant_key ||
      (oldTenant && (proof.tenantProvenance !== 'old-connection' || row.reader_tenant_key !== oldTenant ||
        (proof.observedTenantKey && proof.observedTenantKey !== oldTenant))) ||
      (!oldTenant && proof.tenantProvenance === 'old-app-instance' &&
        (!proof.observedTenantKey || row.reader_tenant_key !== proof.observedTenantKey)) ||
      (!oldTenant && proof.tenantProvenance === 'old-app-credential-scope' &&
        (proof.observedTenantKey !== '' || row.reader_tenant_key !== '')) ||
      (!oldTenant && !['old-app-instance', 'old-app-credential-scope'].includes(proof.tenantProvenance))) {
    throw new Error('Expenses old-App tenant evidence differs')
  }
  // The server derives readerOnly=true only from this provenance, and keeps
  // all four source snapshot columns unchanged; business row hashes prove that.
  return 'reader-only'
}

/** Checks archived ciphertext, all non-mutated business rows, and historical owner provenance. */
export function assertLegacyPreserved(filename, before, scope) {
  const db = new DatabaseSync(filename, { readOnly: true })
  try {
    db.exec('begin')
    const { app, connectionId, oldConnection } = before
    const freshTables = tableSet(db, app)
    if (!equal(freshTables, Object.keys(before.preserved))) throw new Error(`${app} business table set changed`)
    for (const table of freshTables) {
      if (!equal(tableDigest(db, table), before.preserved[table])) throw new Error(`${app} legacy business rows changed in ${table}`)
    }
    if (app === 'seal') {
      if (!equal(connection(db, app, connectionId), oldConnection)) throw new Error('Seal legacy connection row changed')
      const archived = db.prepare("select * from seal_feishu_credential_versions where connection_id=? and kind='legacy'").all(connectionId)
      if (archived.length !== 1 || archived[0].app_id !== oldConnection.app_id ||
          archived[0].app_secret_ciphertext !== oldConnection.app_secret_ciphertext ||
          archived[0].verification_token_ciphertext !== oldConnection.verification_token_ciphertext ||
          archived[0].configured_tenant_key !== oldConnection.tenant_key ||
          archived[0].verified_scope_tenant_key !== scope.tenantKey ||
          archived[0].approval_code !== oldConnection.approval_code) throw new Error('Seal archived legacy credential differs')
      const owners = db.prepare('select * from seal_feishu_instance_owners where connection_id=? order by tenant_key,approval_code,instance_code').all(connectionId)
      if (!equal(owners.slice(0, before.owners.length), before.owners)) {
        // New backfilled rows can interleave with old rows; compare each original owner by immutable key.
        const map = new Map(owners.map((row) => [JSON.stringify([row.tenant_key, row.approval_code, row.instance_code]), row]))
        for (const prior of before.owners) {
          const key = JSON.stringify([prior.tenant_key, prior.approval_code, prior.instance_code])
          if (!equal(map.get(key), prior)) throw new Error('Seal historical instance owner changed')
        }
      }
      for (const row of owners) {
        if (row.owner_app_id !== oldConnection.app_id || row.tenant_key !== scope.tenantKey ||
            row.connection_id !== connectionId) throw new Error('Seal legacy instance owner was assigned to wrong app or tenant')
      }
    } else {
      const archived = db.prepare(`select * from expenses_feishu_credential_versions
        where connection_id=? and connection_revision=?`).all(connectionId, oldConnection.revision)
      if (archived.length !== 1 || archived[0].app_id !== oldConnection.app_id ||
          archived[0].tenant_key !== oldConnection.tenant_key ||
          archived[0].encrypted_app_secret !== oldConnection.encrypted_app_secret ||
          !equal(JSON.parse(archived[0].connection_snapshot_json), oldConnection)) {
        throw new Error('Expenses archived legacy connection differs')
      }
      const after = connection(db, app, connectionId)
      const allowed = new Set(['app_id', 'tenant_key', 'encrypted_app_secret', 'encrypted_verification_token', 'revision', 'updated_at'])
      for (const [key, value] of Object.entries(oldConnection)) {
        if (!allowed.has(key) && !equal(after[key], value)) throw new Error(`Expenses workflow field changed: ${key}`)
      }
      const contexts = db.prepare('select * from expenses_feishu_legacy_reader_contexts where connection_id=? order by submission_id').all(connectionId)
      const contextById = new Map(contexts.map((row) => [row.submission_id, row]))
      for (const row of before.owners) {
        if (!equal(contextById.get(row.submission_id), row)) throw new Error('Expenses historical reader context changed')
      }
      for (const row of contexts) {
        const submission = db.prepare('select * from expenses_feishu_submissions where id=?').get(row.submission_id)
        assertLegacyReaderContext(db, row, submission, oldConnection)
      }
    }
    db.exec('commit')
    return { businessTablesVerified: freshTables.length, oldCredentialArchived: true, ownerRowsVerified: true }
  } finally { db.close() }
}
