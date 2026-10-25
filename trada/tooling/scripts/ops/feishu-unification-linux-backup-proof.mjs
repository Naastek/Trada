import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const OWNER_QUERIES = Object.freeze({
  passauth: [
    'select id,status,is_platform_admin,must_change_password from shared_accounts order by id',
    'select account_id,revoked_at from shared_sessions order by id',
  ],
  seal: [
    'select id,operator_auth_user_id,status from seal_cases order by id',
    'select case_id,grantee_auth_user_id,can_read,can_write from seal_case_grants order by case_id,grantee_auth_user_id',
    'select tenant_key,approval_code,instance_code,connection_id,owner_app_id from seal_feishu_instance_owners order by tenant_key,approval_code,instance_code',
  ],
  expenses: [
    'select id,owner_auth_user_id,status,instance_code from expenses_feishu_submissions order by id',
    'select id,source_submission_id,owner_auth_user_id,status,instance_code from expenses_feishu_revisions order by id',
    'select submission_id,connection_id,owner_auth_user_id,instance_code from expenses_feishu_legacy_reader_contexts order by submission_id',
  ],
  identity: [
    'select tenant_key,auth_user_id,user_id,status,version from feishu_person_identities order by tenant_key,auth_user_id',
  ],
})

function encode(value) {
  if (value === null) return ['null']
  if (typeof value === 'bigint') return ['integer', value.toString()]
  if (typeof value === 'number') return ['number', Object.is(value, -0) ? '-0' : String(value)]
  if (typeof value === 'string') return ['text', value]
  if (value instanceof Uint8Array) return ['blob', Buffer.from(value).toString('hex')]
  throw new Error('unsupported SQLite value while fingerprinting')
}

function rowHash(query) {
  const hash = createHash('sha256')
  let count = 0
  for (const row of query) {
    const value = JSON.stringify(Object.entries(row).map(([key, item]) => [key, encode(item)]))
    hash.update(String(Buffer.byteLength(value))).update(':').update(value)
    count++
  }
  return { sha256: hash.digest('hex'), count }
}

function quoted(name) { return `"${name.replaceAll('"', '""')}"` }

/** Full logical data + schema fingerprint, including business, FTS shadow, and owner tables. */
export function fingerprintSqlite(filename, identity) {
  if (!OWNER_QUERIES[identity]) throw new Error('unknown SQLite identity')
  const db = new DatabaseSync(filename, { readOnly: true })
  try {
    db.exec('begin')
    const check = db.prepare('pragma quick_check').all()
    if (check.length !== 1 || check[0].quick_check !== 'ok') throw new Error(`${identity} SQLite quick_check failed`)
    if (db.prepare('pragma foreign_key_check').all().length !== 0) throw new Error(`${identity} SQLite foreign keys are invalid`)
    const schema = db.prepare('select type,name,tbl_name,sql from sqlite_schema order by type,name').all()
    const schemaSha256 = createHash('sha256').update(JSON.stringify(schema)).digest('hex')
    const tables = schema.filter((item) => item.type === 'table').map((item) => item.name)
    const overall = createHash('sha256')
    let totalRows = 0
    for (const name of tables) {
      const columns = db.prepare(`pragma table_info(${quoted(name)})`).all()
      const primary = columns.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk).map((column) => quoted(column.name))
      const order = primary.length ? primary.join(',') : 'rowid'
      const table = rowHash(db.prepare(`select * from ${quoted(name)} order by ${order}`).iterate())
      overall.update(JSON.stringify([name, table.count, table.sha256]))
      totalRows += table.count
    }
    const owners = createHash('sha256')
    for (const sql of OWNER_QUERIES[identity]) owners.update(JSON.stringify([sql, rowHash(db.prepare(sql).iterate())]))
    const proof = {
      identity, schemaSha256, logicalSha256: overall.digest('hex'),
      ownerQuerySha256: owners.digest('hex'), tableCount: tables.length, totalRows,
      userVersion: db.prepare('pragma user_version').get().user_version,
    }
    db.exec('commit')
    return proof
  } finally { db.close() }
}

export function assertSameFingerprint(source, backup, restored, label) {
  const fields = ['schemaSha256', 'logicalSha256', 'ownerQuerySha256', 'tableCount', 'totalRows', 'userVersion']
  for (const field of fields) {
    if (source[field] !== backup[field] || source[field] !== restored[field]) {
      throw new Error(`${label} source, online backup and isolated restore differ at ${field}`)
    }
  }
  return true
}
