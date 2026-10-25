import { DatabaseSync } from 'node:sqlite'

const INBOX = Object.freeze({
  seal: ['idempotency_key', 'event_id', 'connection_id', 'app_id', 'tenant_key', 'approval_code',
    'instance_code', 'config_revision', 'payload_sha256', 'applicant_feishu_user_id', 'event_status',
    'queue_event_id', 'status', 'attempts', 'last_error', 'received_at', 'updated_at'],
  expenses: ['idempotency_key', 'event_id', 'org_alias', 'connection_id', 'app_id', 'tenant_key',
    'approval_code', 'instance_code', 'config_revision', 'payload_sha256', 'queue_event_id', 'received_at'],
})

function quoted(name) { return `"${name.replaceAll('"', '""')}"` }

function columns(db, table) {
  const actual = db.prepare(`pragma table_info(${quoted(table)})`).all()
  if (!actual.length) throw new Error(`${table} missing`)
  return actual
}

function requireColumns(db, table, expected, primary = []) {
  const actual = columns(db, table)
  const names = new Set(actual.map((column) => column.name))
  for (const name of expected) if (!names.has(name)) throw new Error(`${table}.${name} missing`)
  const pk = actual.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk).map((column) => column.name)
  if (JSON.stringify(pk) !== JSON.stringify(primary)) throw new Error(`${table} primary key differs`)
  for (const column of actual) {
    if (expected.includes(column.name) && column.pk === 0 && column.notnull !== 1) {
      throw new Error(`${table}.${column.name} is nullable`)
    }
  }
}

function requireUnique(db, table, names) {
  const indexes = db.prepare(`pragma index_list(${quoted(table)})`).all()
  const found = indexes.some((index) => index.unique === 1 && index.partial === 0 &&
    JSON.stringify(db.prepare(`pragma index_info(${quoted(index.name)})`).all()
      .sort((a, b) => a.seqno - b.seqno).map((column) => column.name)) === JSON.stringify(names))
  if (!found) throw new Error(`${table} unique ${names.join(',')} missing`)
}

function requireTrigger(db, name, table, operation) {
  const row = db.prepare("select sql from sqlite_schema where type='trigger' and name=? and tbl_name=?").get(name, table)
  const full = new RegExp(`^create\\s+trigger(?:\\s+if\\s+not\\s+exists)?\\s+${name}\\s+before\\s+${operation}\\s+on\\s+${table}\\s+begin\\s+select\\s+raise\\s*\\(\\s*abort\\s*,[^)]*\\)\\s*;\\s*end\\s*;?$`, 'i')
  if (!row?.sql || !full.test(row.sql.trim())) throw new Error(`${name} immutability trigger missing`)
}

/** Inspect the actual SQLite schema and enforcing indexes, not a route-provided boolean. */
export function verifyInboxSchema(filename, app) {
  if (!INBOX[app]) throw new Error('unknown event inbox app')
  const db = new DatabaseSync(filename, { readOnly: true })
  try {
    const inbox = `${app}_feishu_verified_event_inbox`
    requireColumns(db, inbox, INBOX[app], ['idempotency_key'])
    requireUnique(db, inbox, ['idempotency_key'])
    if (app === 'seal') {
      const owner = 'seal_feishu_instance_owners'
      requireColumns(db, owner, ['tenant_key', 'approval_code', 'instance_code', 'connection_id',
        'owner_app_id', 'evidence_kind', 'evidence_ref', 'first_seen_at'],
      ['tenant_key', 'approval_code', 'instance_code'])
      requireUnique(db, owner, ['tenant_key', 'approval_code', 'instance_code'])
      requireTrigger(db, 'seal_feishu_instance_owners_no_update', owner, 'update')
      requireTrigger(db, 'seal_feishu_instance_owners_no_delete', owner, 'delete')
      const archive = 'seal_feishu_credential_versions'
      requireColumns(db, archive, ['id', 'connection_id', 'version_no', 'kind', 'app_id',
        'app_secret_ciphertext', 'verification_token_ciphertext', 'configured_tenant_key',
        'verified_scope_tenant_key', 'approval_code', 'created_at'], ['id'])
      requireUnique(db, archive, ['connection_id', 'version_no'])
      requireTrigger(db, 'seal_feishu_credential_versions_no_update', archive, 'update')
      requireTrigger(db, 'seal_feishu_credential_versions_no_delete', archive, 'delete')
    } else {
      const archive = 'expenses_feishu_credential_versions'
      requireColumns(db, archive, ['version', 'connection_id', 'app_id', 'tenant_key',
        'encrypted_app_secret', 'connection_revision', 'connection_snapshot_json', 'archived_at'], ['version'])
      requireUnique(db, archive, ['connection_id', 'connection_revision'])
      requireColumns(db, 'expenses_feishu_legacy_reader_contexts', ['submission_id', 'connection_id',
        'owner_auth_user_id', 'feishu_user_id', 'instance_code', 'reader_app_id', 'reader_tenant_key',
        'reader_approval_code', 'encrypted_app_secret', 'connection_snapshot_json',
        'proof_provenance_json', 'captured_at'], ['submission_id'])
      requireTrigger(db, 'expenses_feishu_legacy_reader_contexts_no_update', 'expenses_feishu_legacy_reader_contexts', 'update')
      requireTrigger(db, 'expenses_feishu_legacy_reader_contexts_no_delete', 'expenses_feishu_legacy_reader_contexts', 'delete')
      requireColumns(db, 'expenses_feishu_canonical_metadata', ['connection_id', 'app_id',
        'tenant_key', 'tenant_name', 'enabled_at'], ['connection_id'])
    }
    return true
  } finally { db.close() }
}
