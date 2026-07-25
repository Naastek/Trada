#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REQUIRED_INPUTS = Object.freeze([
  'fapiaoSqlite',
  'fapiaoStorage',
  'expensesSqlite',
  'expensesStorage',
  'passauthSqlite',
])

function stripBalancedOuterParentheses(value) {
  let result = value.trim()
  while (result.startsWith('(') && result.endsWith(')')) {
    let depth = 0
    let enclosesWholeValue = true
    for (let index = 0; index < result.length; index += 1) {
      if (result[index] === '(') depth += 1
      else if (result[index] === ')') depth -= 1
      if (depth === 0 && index < result.length - 1) { enclosesWholeValue = false; break }
    }
    if (!enclosesWholeValue || depth !== 0) break
    result = result.slice(1, -1).trim()
  }
  return result
}

function normalizeDefaultValue(value) {
  if (value === null || value === undefined) return null
  const normalized = stripBalancedOuterParentheses(String(value))
  if (/^null$/i.test(normalized)) return null
  if (/^'(?:''|[^'])*'$/.test(normalized)) return `text:${normalized.slice(1, -1).replaceAll("''", "'")}`
  if (/^"(?:""|[^"])*"$/.test(normalized)) return `text:${normalized.slice(1, -1).replaceAll('""', '"')}`
  if (/^[+-]?\d+$/.test(normalized)) return `integer:${BigInt(normalized).toString()}`
  if (/^[+-]?(?:\d+\.\d*|\d*\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) return `number:${Number(normalized).toString()}`
  return `expression:${normalized.replace(/\s+/g, ' ').toLowerCase()}`
}

function normalizeSqlFragment(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const source = stripBalancedOuterParentheses(String(value))
  let result = ''
  let quote = ''
  let pendingSpace = false
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (quote) {
      result += character
      if (character === quote && source[index + 1] === quote) { result += source[index + 1]; index += 1 }
      else if (character === quote) quote = ''
      continue
    }
    if (character === "'" || character === '"') {
      if (pendingSpace && result) result += ' '
      pendingSpace = false
      quote = character
      result += character
    } else if (/\s/.test(character)) pendingSpace = true
    else {
      if (pendingSpace && result) result += ' '
      pendingSpace = false
      result += character.toLowerCase()
    }
  }
  return result.trim()
}

function columns(definitions) {
  return definitions.map(([name, type, notNull = 0, primaryKeyPosition = 0, defaultValue = null]) => ({
    name, type, notNull, primaryKeyPosition, defaultValue: normalizeDefaultValue(defaultValue), hidden: 0,
  }))
}

function table(columnsValue, { indexes = [], foreignKeys = [], checks = [], withoutRowid = false, strict = false } = {}) {
  return { columns: columnsValue, indexes, foreignKeys, checks: checks.map(normalizeSqlFragment), withoutRowid, strict }
}

const ruleCategoryTable = table(columns([
  ['name', 'TEXT', 0, 1], ['original_name', 'TEXT'], ['form', 'TEXT', 1], ['keywords_json', 'TEXT', 1],
  ['required_attachments_json', 'TEXT', 1], ['note', 'TEXT', 1], ['updated_at', 'TEXT', 1],
]), { indexes: [{ columns: ['original_name'], unique: true, predicate: 'original_name is not null' }] })

const itemTypeTable = table(columns([
  ['key', 'TEXT', 0, 1], ['original_key', 'TEXT'], ['default_category', 'TEXT', 1], ['keywords_json', 'TEXT', 1],
  ['context_sensitive', 'INTEGER', 1, 0, '0'], ['context_categories_json', 'TEXT', 1, 0, "'[]'"], ['note', 'TEXT', 1], ['updated_at', 'TEXT', 1],
]), { indexes: [{ columns: ['original_key'], unique: true, predicate: 'original_key is not null' }] })

const batchColumns = columns([
  ['id', 'TEXT', 0, 1], ['owner_auth_user_id', 'TEXT', 1], ['title', 'TEXT', 1], ['status', 'TEXT', 1, 0, "'draft'"],
  ['created_at', 'TEXT', 1], ['updated_at', 'TEXT', 1],
  ['pdf_corner_config_json', 'TEXT', 1, 0, "'{\"top_left\":\"sequence\",\"top_right\":\"reimbursement_person\",\"bottom_left\":\"category\",\"bottom_right\":\"amount\"}'"],
  ['last_upload_sequence', 'INTEGER', 1, 0, '0'],
])

const batchItemColumns = columns([
  ['id', 'TEXT', 0, 1], ['batch_id', 'TEXT', 1], ['kind', 'TEXT', 1], ['original_filename', 'TEXT', 1],
  ['stored_path', 'TEXT', 1], ['stored_size_bytes', 'INTEGER', 1, 0, '0'], ['extracted_text', 'TEXT', 1, 0, "''"],
  ['extracted_text_excerpt', 'TEXT', 1], ['matched_item_type_keys_json', 'TEXT', 1, 0, "'[]'"], ['classification_category', 'TEXT'],
  ['classification_status', 'TEXT', 1], ['paired_item_id', 'TEXT'], ['sort_order', 'INTEGER', 1], ['created_at', 'TEXT', 1],
  ['updated_at', 'TEXT', 1], ['amount_cents', 'INTEGER'], ['reimbursement_person', 'TEXT', 1, 0, "''"], ['note', 'TEXT', 1, 0, "''"],
  ['media_type', 'TEXT', 1, 0, "'application/pdf'"], ['content_sha256', 'TEXT', 1, 0, "''"], ['invoice_identity', 'TEXT'],
  ['amount_verification_status', 'TEXT', 1, 0, "'missing'"], ['information_confirmed', 'INTEGER', 1, 0, '0'],
  ['recognition_method', 'TEXT', 1, 0, "'none'"], ['upload_sequence', 'INTEGER', 1, 0, '1'],
])

const exceptionColumns = columns([
  ['id', 'TEXT', 0, 1], ['batch_id', 'TEXT', 1], ['batch_item_id', 'TEXT', 1], ['reason', 'TEXT', 1],
  ['candidates_json', 'TEXT', 1], ['matched_keywords_json', 'TEXT', 1], ['status', 'TEXT', 1, 0, "'open'"], ['resolved_category', 'TEXT'],
  ['apply_as_default', 'INTEGER'], ['resolved_by', 'TEXT'], ['resolved_at', 'TEXT'], ['created_at', 'TEXT', 1],
])

const auditColumns = columns([
  ['id', 'TEXT', 0, 1], ['actor_auth_user_id', 'TEXT', 1], ['actor_display_name', 'TEXT', 1], ['action', 'TEXT', 1],
  ['category_name', 'TEXT'], ['summary', 'TEXT', 1], ['created_at', 'TEXT', 1],
])

const backupColumns = columns([
  ['id', 'TEXT', 0, 1], ['reason', 'TEXT', 1], ['actor_auth_user_id', 'TEXT', 1], ['actor_display_name', 'TEXT', 1],
  ['snapshot_json', 'TEXT', 1], ['created_at', 'TEXT', 1],
])

function businessSchema(prefix) {
  return {
    custom_rule_categories: ruleCategoryTable,
    custom_item_types: itemTypeTable,
    [`${prefix}_category_keyword_backfills`]: table(columns([['category_name', 'TEXT', 0, 1], ['item_type_key', 'TEXT', 1]])),
    [`${prefix}_item_type_suppression_backfills`]: table(columns([['item_type_key', 'TEXT', 0, 1], ['category_name', 'TEXT', 1]])),
    [`${prefix}_audit_logs`]: table(auditColumns, { indexes: [{ columns: [{ name: 'created_at', descending: true }, { name: 'id', descending: true }] }] }),
    [`${prefix}_rule_backups`]: table(backupColumns, { indexes: [{ columns: [{ name: 'created_at', descending: true }, { name: 'id', descending: true }] }] }),
    [`${prefix}_settings`]: table(columns([
      ['key', 'TEXT', 0, 1], ['value_json', 'TEXT', 1], ['updated_at', 'TEXT', 1], ['updated_by_auth_user_id', 'TEXT', 1],
    ])),
    [`${prefix}_batches`]: table(batchColumns, { indexes: [{ columns: ['owner_auth_user_id', { name: 'created_at', descending: true }] }] }),
    [`${prefix}_batch_items`]: table(batchItemColumns, {
      indexes: [{ columns: ['batch_id', 'sort_order'] }],
      foreignKeys: [
        { from: 'batch_id', table: `${prefix}_batches`, to: 'id', onDelete: 'NO ACTION' },
        { from: 'paired_item_id', table: `${prefix}_batch_items`, to: 'id', onDelete: 'NO ACTION' },
      ],
    }),
    [`${prefix}_exceptions`]: table(exceptionColumns, {
      indexes: [{ columns: ['batch_id', 'status'] }],
      foreignKeys: [
        { from: 'batch_id', table: `${prefix}_batches`, to: 'id', onDelete: 'NO ACTION' },
        { from: 'batch_item_id', table: `${prefix}_batch_items`, to: 'id', onDelete: 'NO ACTION' },
      ],
    }),
  }
}

const DATABASE_SCHEMAS = Object.freeze({
  fapiao: Object.freeze(businessSchema('fapiaorule')),
  expenses: Object.freeze({
    ...businessSchema('expenses'),
    expenses_initial_rule_snapshots: table(columns([['version', 'TEXT', 0, 1], ['applied_at', 'TEXT', 1]])),
    expenses_feishu_connections: table(columns([
      ['id', 'TEXT', 0, 1], ['name', 'TEXT', 1], ['app_id', 'TEXT', 1], ['encrypted_app_secret', 'TEXT', 1],
      ['encrypted_verification_token', 'TEXT', 1, 0, "''"], ['tenant_key', 'TEXT', 1, 0, "''"], ['approval_code', 'TEXT', 1],
      ['approval_definition_id', 'TEXT', 1, 0, "''"],
      ['oauth_redirect_url', 'TEXT', 1], ['enabled', 'INTEGER', 1, 0, '1'], ['submit_mode', 'TEXT', 1, 0, "'review'"], ['fields_json', 'TEXT', 1],
      ['category_options_json', 'TEXT', 1, 0, "'{}'"], ['revision', 'INTEGER', 1, 0, '1'], ['updated_at', 'TEXT', 1],
    ])),
    expenses_feishu_identity_links: table(columns([
      ['connection_id', 'TEXT', 1, 1], ['auth_user_id', 'TEXT', 1, 2], ['feishu_user_id', 'TEXT', 1],
      ['feishu_user_name', 'TEXT', 1, 0, "''"], ['account_option_id', 'TEXT', 1, 0, "''"], ['encrypted_native_account_value', 'TEXT', 1, 0, "''"],
      ['native_account_source_instance_code', 'TEXT', 1, 0, "''"], ['native_account_sync_pending', 'INTEGER', 1, 0, '1'],
      ['admin_managed', 'INTEGER', 1, 0, '0'], ['updated_at', 'TEXT', 1],
    ]), { indexes: [{ columns: ['connection_id', 'feishu_user_id'], unique: true, origin: 'u' }] }),
    expenses_feishu_connection_drafts: table(columns([
      ['auth_user_id', 'TEXT', 0, 1], ['name', 'TEXT', 1], ['app_id', 'TEXT', 1], ['encrypted_app_secret', 'TEXT', 1, 0, "''"],
      ['encrypted_verification_token', 'TEXT', 1, 0, "''"], ['tenant_key', 'TEXT', 1, 0, "''"], ['approval_code', 'TEXT', 1],
      ['approval_definition_id', 'TEXT', 1, 0, "''"],
      ['oauth_redirect_url', 'TEXT', 1], ['enabled', 'INTEGER', 1, 0, '1'], ['submit_mode', 'TEXT', 1, 0, "'review'"], ['fields_json', 'TEXT', 1],
      ['category_options_json', 'TEXT', 1, 0, "'{}'"], ['updated_at', 'TEXT', 1],
    ])),
    expenses_feishu_receipt_accounts: table(columns([
      ['auth_user_id', 'TEXT', 0, 1], ['encrypted_value', 'TEXT', 1], ['updated_at', 'TEXT', 1],
    ])),
    expenses_feishu_submissions: table(columns([
      ['id', 'TEXT', 0, 1], ['batch_id', 'TEXT', 1], ['batch_updated_at', 'TEXT', 1], ['owner_auth_user_id', 'TEXT', 1],
      ['actor_username', 'TEXT', 1, 0, "''"], ['actor_display_name', 'TEXT', 1, 0, "''"],
      ['batch_title', 'TEXT', 1, 0, "''"], ['total_amount_cents', 'INTEGER', 1, 0, '0'], ['invoice_count', 'INTEGER', 1, 0, '0'],
      ['uuid', 'TEXT', 1], ['status', 'TEXT', 1],
      ['instance_code', 'TEXT', 1, 0, "''"], ['error_message', 'TEXT', 1, 0, "''"], ['audit_status', 'TEXT', 1, 0, "'pending'"], ['created_at', 'TEXT', 1],
      ['updated_at', 'TEXT', 1],
    ]), { indexes: [
      { columns: ['owner_auth_user_id', { name: 'created_at', descending: true }] },
      { columns: ['batch_id', 'batch_updated_at', 'owner_auth_user_id'], unique: true, origin: 'u' },
      { columns: ['uuid'], unique: true, origin: 'u' },
    ] }),
    expenses_feishu_events: table(columns([
      ['id', 'TEXT', 0, 1], ['instance_code', 'TEXT', 1], ['applicant_feishu_user_id', 'TEXT', 1, 0, "''"],
      ['event_status', 'TEXT', 1, 0, "''"], ['status', 'TEXT', 1], ['attempts', 'INTEGER', 1, 0, '0'], ['error_message', 'TEXT', 1, 0, "''"],
      ['created_at', 'TEXT', 1], ['updated_at', 'TEXT', 1],
    ]), { indexes: [
      { columns: ['status', 'updated_at'] },
      { columns: ['instance_code'], unique: true, origin: 'u' },
    ] }),
  }),
  passauth: Object.freeze({
    shared_accounts: table(columns([
      ['id', 'TEXT', 0, 1], ['username', 'TEXT', 1], ['display_name', 'TEXT', 1, 0, "''"], ['platform_display_label', 'TEXT', 1, 0, "''"],
      ['password_hash', 'TEXT', 1], ['status', 'TEXT', 1], ['is_platform_admin', 'INTEGER', 1, 0, '0'],
      ['must_change_password', 'INTEGER', 1, 0, '0'], ['created_at', 'TEXT', 1], ['updated_at', 'TEXT', 1],
    ]), {
      indexes: [{ columns: ['username'], unique: true, origin: 'u' }],
      checks: ["status in ('active', 'disabled')"],
    }),
    shared_sessions: table(columns([
      ['id', 'TEXT', 0, 1], ['account_id', 'TEXT', 1], ['token_hash', 'TEXT', 1], ['created_at', 'TEXT', 1],
      ['last_activity_at', 'TEXT', 1], ['expires_at', 'TEXT', 1], ['revoked_at', 'TEXT'],
    ]), {
      indexes: [{ columns: ['token_hash'], unique: true, origin: 'u' }],
      foreignKeys: [{ from: 'account_id', table: 'shared_accounts', to: 'id', onDelete: 'CASCADE' }],
    }),
    module_grants: table(columns([
      ['account_id', 'TEXT', 1, 1], ['module_key', 'TEXT', 1, 2], ['enabled', 'INTEGER', 1, 0, '0'],
      ['display_label', 'TEXT', 1, 0, "''"], ['created_at', 'TEXT', 1], ['updated_at', 'TEXT', 1],
    ]), { foreignKeys: [{ from: 'account_id', table: 'shared_accounts', to: 'id', onDelete: 'CASCADE' }] }),
    platform_audit_logs: table(columns([
      ['id', 'TEXT', 0, 1], ['actor_account_id', 'TEXT', 1], ['target_account_id', 'TEXT'], ['action', 'TEXT', 1],
      ['module_key', 'TEXT'], ['detail_json', 'TEXT', 1, 0, "'{}'"], ['created_at', 'TEXT', 1],
    ])),
    permission_debug_sessions: table(columns([
      ['id', 'TEXT', 0, 1], ['actor_account_id', 'TEXT', 1], ['target_account_id', 'TEXT', 1], ['module_key', 'TEXT', 1],
      ['token_hash', 'TEXT', 1], ['created_at', 'TEXT', 1], ['expires_at', 'TEXT', 1], ['revoked_at', 'TEXT'],
    ]), {
      indexes: [
        { columns: ['actor_account_id', 'module_key'] },
        { columns: ['token_hash'], unique: true, origin: 'u' },
      ],
      foreignKeys: [
        { from: 'actor_account_id', table: 'shared_accounts', to: 'id', onDelete: 'CASCADE' },
        { from: 'target_account_id', table: 'shared_accounts', to: 'id', onDelete: 'CASCADE' },
      ],
    }),
    platform_bootstrap_markers: table(columns([
      ['marker_key', 'TEXT', 0, 1], ['outcome', 'TEXT', 1], ['completed_at', 'TEXT', 1],
    ])),
  }),
})

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function hashValues(values) {
  return sha256(JSON.stringify([...values].sort()))
}

function fileIdentity(stats) {
  return {
    device: stats.dev.toString(),
    inode: stats.ino.toString(),
    mode: stats.mode.toString(),
    links: stats.nlink.toString(),
    size: stats.size.toString(),
    modifiedNs: stats.mtimeNs.toString(),
    changedNs: stats.ctimeNs.toString(),
  }
}

function captureStableRegularFile(filePath, label) {
  const before = lstatSync(filePath, { bigint: true })
  if (before.isSymbolicLink() || !before.isFile()) throw new Error(`${label}:not-regular-file`)
  const descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(descriptor, { bigint: true })
    if (!opened.isFile() || stableJson(fileIdentity(before)) !== stableJson(fileIdentity(opened))) {
      throw new Error(`${label}:changed-during-scan`)
    }
    const contentHash = sha256(readFileSync(descriptor))
    const afterDescriptor = fstatSync(descriptor, { bigint: true })
    const afterPath = lstatSync(filePath, { bigint: true })
    if (
      stableJson(fileIdentity(opened)) !== stableJson(fileIdentity(afterDescriptor))
      || stableJson(fileIdentity(opened)) !== stableJson(fileIdentity(afterPath))
    ) throw new Error(`${label}:changed-during-scan`)
    return { identity: fileIdentity(opened), contentHash }
  } finally {
    closeSync(descriptor)
  }
}

function captureDatabaseSnapshot(filePath, label) {
  const resolved = assertRealRegularFile(filePath, label)
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (existsSync(`${resolved}${suffix}`)) throw new Error(`${label}:snapshot-sidecar-present`)
  }
  const captured = captureStableRegularFile(resolved, label)
  return {
    resolved,
    captured,
    report: { status: 'stable', fileFingerprint: sha256(stableJson(captured)) },
  }
}

function storageEntryType(identity) {
  if (identity.isDirectory()) return 'directory'
  if (identity.isFile()) return 'file'
  if (identity.isSymbolicLink()) return 'symlink'
  return 'other'
}

function captureStorageSnapshot(storagePath, label) {
  const roots = assertRealDirectory(storagePath, label)
  const rootIdentity = fileIdentity(lstatSync(roots.realRoot, { bigint: true }))
  const entries = []
  const summary = { status: 'stable', regularFileCount: 0, directoryCount: 0, symlinkCount: 0, otherCount: 0, totalBytes: 0 }
  const visit = (directory, relativeDirectory = '') => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const absolutePath = path.join(directory, entry.name)
      const relativePath = path.join(relativeDirectory, entry.name)
      const before = lstatSync(absolutePath, { bigint: true })
      const type = storageEntryType(before)
      if (type === 'directory') {
        summary.directoryCount += 1
        entries.push({ relativePath, type, identity: fileIdentity(before) })
        visit(absolutePath, relativePath)
        const after = lstatSync(absolutePath, { bigint: true })
        if (stableJson(fileIdentity(before)) !== stableJson(fileIdentity(after))) throw new Error(`${label}:changed-during-scan`)
      } else if (type === 'file') {
        const captured = captureStableRegularFile(absolutePath, label)
        summary.regularFileCount += 1
        summary.totalBytes += Number(before.size)
        entries.push({ relativePath, type, ...captured })
      } else {
        if (type === 'symlink') summary.symlinkCount += 1
        else summary.otherCount += 1
        entries.push({ relativePath, type, identity: fileIdentity(before) })
      }
    }
  }
  visit(roots.realRoot)
  const afterRootIdentity = fileIdentity(lstatSync(roots.realRoot, { bigint: true }))
  if (stableJson(rootIdentity) !== stableJson(afterRootIdentity)) throw new Error(`${label}:changed-during-scan`)
  const captured = { rootIdentity, entries }
  return {
    roots,
    captured,
    report: {
      ...summary,
      status: summary.symlinkCount === 0 && summary.otherCount === 0 ? 'stable' : 'conflict',
      inventoryFingerprint: sha256(stableJson(captured)),
      contentSetHash: hashValues(entries.filter((entry) => entry.type === 'file').map((entry) => entry.contentHash)),
    },
  }
}

function assertSameSnapshot(before, after, label) {
  if (stableJson(before) !== stableJson(after)) throw new Error(`${label}:changed-during-audit`)
}

function count(db, sql, params = []) {
  return Number(db.prepare(sql).get(...params).value)
}

function rows(db, sql, params = []) {
  return db.prepare(sql).all(...params)
}

function assertExplicitInputs(options) {
  const missing = REQUIRED_INPUTS.filter((key) => typeof options[key] !== 'string' || options[key].trim() === '')
  if (missing.length) throw new Error(`missing-required-input:${missing.join(',')}`)
  if (options.confirmFrozenSnapshot !== true) throw new Error('frozen-snapshot-confirmation-required')
}

function assertRealRegularFile(filePath, label) {
  if (!existsSync(filePath)) throw new Error(`${label}:missing`)
  const identity = lstatSync(filePath)
  if (identity.isSymbolicLink() || !identity.isFile()) throw new Error(`${label}:not-regular-file`)
  return realpathSync(filePath)
}

function assertRealDirectory(directory, label) {
  if (!existsSync(directory)) throw new Error(`${label}:missing`)
  const identity = lstatSync(directory)
  if (identity.isSymbolicLink() || !identity.isDirectory()) throw new Error(`${label}:not-real-directory`)
  return { lexicalRoot: path.resolve(directory), realRoot: realpathSync(directory) }
}

function openReadOnlyDatabase(filePath, label) {
  const resolved = assertRealRegularFile(filePath, label)
  const immutableUrl = pathToFileURL(resolved)
  immutableUrl.searchParams.set('immutable', '1')
  const db = new DatabaseSync(immutableUrl.href, { readOnly: true })
  db.exec('pragma query_only = on')
  const quickCheck = rows(db, 'pragma quick_check').map((entry) => String(entry.quick_check ?? '')).filter(Boolean)
  if (quickCheck.length !== 1 || quickCheck[0] !== 'ok') {
    db.close()
    throw new Error(`${label}:quick-check-failed`)
  }
  db.exec('begin')
  return { db, quickCheck: 'ok' }
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalValue(value[key])]))
  }
  return value
}

function stableJson(value) {
  return JSON.stringify(canonicalValue(value))
}

function normalizedExpectedIndex(index) {
  return {
    keys: index.columns.map((column) => {
      const definition = typeof column === 'string' ? { name: column } : column
      return {
        name: String(definition.name),
        descending: definition.descending === true,
        collation: String(definition.collation ?? 'BINARY').toUpperCase(),
      }
    }),
    unique: Boolean(index.unique),
    origin: String(index.origin ?? 'c'),
    partial: normalizeSqlFragment(index.predicate) !== null,
    predicate: normalizeSqlFragment(index.predicate),
  }
}

function extractCheckConstraints(sql) {
  const checks = []
  const source = String(sql ?? '')
  const lower = source.toLowerCase()
  let cursor = 0
  while (cursor < source.length) {
    const match = /\bcheck\s*\(/g
    match.lastIndex = cursor
    const found = match.exec(lower)
    if (!found) break
    const opening = lower.indexOf('(', found.index)
    let depth = 0
    let quote = ''
    let closing = -1
    for (let index = opening; index < source.length; index += 1) {
      const character = source[index]
      if (quote) {
        if (character === quote && source[index + 1] === quote) index += 1
        else if (character === quote) quote = ''
        continue
      }
      if (character === "'" || character === '"') { quote = character; continue }
      if (character === '(') depth += 1
      else if (character === ')') {
        depth -= 1
        if (depth === 0) { closing = index; break }
      }
    }
    if (closing < 0) throw new Error('schema-check-constraint-unbalanced')
    checks.push(normalizeSqlFragment(source.slice(opening + 1, closing)))
    cursor = closing + 1
  }
  return checks
}

function indexPredicate(sql, partial) {
  if (!partial) return null
  const match = /\bwhere\b([\s\S]*)$/i.exec(String(sql ?? ''))
  return normalizeSqlFragment(match?.[1] ?? '')
}

function actualTableShape(db, tableName) {
  const tableSql = String(db.prepare("select sql from sqlite_schema where type='table' and name=?").get(tableName)?.sql ?? '')
  const tableListEntry = rows(db, 'pragma table_list').find((entry) => String(entry.name) === tableName)
  const columnsValue = rows(db, `pragma table_xinfo(${JSON.stringify(tableName)})`).map((column) => ({
    name: String(column.name),
    type: String(column.type).toUpperCase(),
    notNull: Number(column.notnull),
    primaryKeyPosition: Number(column.pk),
    defaultValue: normalizeDefaultValue(column.dflt_value),
    hidden: Number(column.hidden),
  }))
  const indexes = rows(db, `pragma index_list(${JSON.stringify(tableName)})`).map((index) => ({
    name: String(index.name),
    unique: Boolean(index.unique),
    origin: String(index.origin),
    partial: Boolean(index.partial),
    predicate: indexPredicate(db.prepare('select sql from sqlite_schema where type=\'index\' and name=?').get(String(index.name))?.sql, Boolean(index.partial)),
    keys: rows(db, `pragma index_xinfo(${JSON.stringify(String(index.name))})`)
      .filter((entry) => Number(entry.key) === 1)
      .map((entry) => ({
        name: entry.name === null ? null : String(entry.name),
        descending: Number(entry.desc) === 1,
        collation: String(entry.coll ?? 'BINARY').toUpperCase(),
      })),
  }))
  const foreignKeys = rows(db, `pragma foreign_key_list(${JSON.stringify(tableName)})`).map((foreignKey) => ({
    from: String(foreignKey.from),
    table: String(foreignKey.table),
    to: String(foreignKey.to),
    onUpdate: String(foreignKey.on_update),
    onDelete: String(foreignKey.on_delete),
    match: String(foreignKey.match),
  }))
  return {
    columns: columnsValue,
    indexes,
    foreignKeys,
    checks: extractCheckConstraints(tableSql),
    withoutRowid: Number(tableListEntry?.wr) === 1,
    strict: Number(tableListEntry?.strict) === 1,
  }
}

function sortedRelationships(values) {
  return values.map((value) => stableJson(value)).sort()
}

function inspectSchema(db, spec, label) {
  const existingTables = new Set(rows(db, "select name from sqlite_schema where type = 'table' and name not like 'sqlite_%'").map((entry) => String(entry.name)))
  const expectedTables = new Set(Object.keys(spec))
  const unexpectedTables = [...existingTables].filter((tableName) => !expectedTables.has(tableName))
  const actualShapes = {}
  for (const [tableName, expected] of Object.entries(spec)) {
    if (!existingTables.has(tableName)) throw new Error(`${label}:schema-mismatch:${tableName}`)
    const actual = actualTableShape(db, tableName)
    actualShapes[tableName] = actual
    if (stableJson(actual.columns) !== stableJson(expected.columns)) throw new Error(`${label}:schema-mismatch:${tableName}:columns`)
    const primaryKeyColumns = expected.columns
      .filter((column) => column.primaryKeyPosition > 0)
      .sort((left, right) => left.primaryKeyPosition - right.primaryKeyPosition)
      .map((column) => column.name)
    const expectedIndexes = [
      ...expected.indexes,
      ...(primaryKeyColumns.length ? [{ columns: primaryKeyColumns, unique: true, origin: 'pk' }] : []),
    ].map(normalizedExpectedIndex)
    const actualIndexes = actual.indexes.map(({ name: _name, ...index }) => index)
    if (stableJson(sortedRelationships(actualIndexes)) !== stableJson(sortedRelationships(expectedIndexes))) {
      throw new Error(`${label}:schema-mismatch:${tableName}:indexes`)
    }
    const actualForeignKeys = actual.foreignKeys.map((foreignKey) => ({
      ...foreignKey,
      onUpdate: foreignKey.onUpdate || 'NO ACTION',
      onDelete: foreignKey.onDelete || 'NO ACTION',
      match: foreignKey.match || 'NONE',
    }))
    const expectedForeignKeys = expected.foreignKeys.map((foreignKey) => ({
      ...foreignKey,
      onUpdate: foreignKey.onUpdate ?? 'NO ACTION',
      onDelete: foreignKey.onDelete ?? 'NO ACTION',
      match: foreignKey.match ?? 'NONE',
    }))
    if (stableJson(sortedRelationships(actualForeignKeys)) !== stableJson(sortedRelationships(expectedForeignKeys))) {
      throw new Error(`${label}:schema-mismatch:${tableName}:foreign-keys`)
    }
    if (stableJson([...actual.checks].sort()) !== stableJson([...expected.checks].sort())) {
      throw new Error(`${label}:schema-mismatch:${tableName}:checks`)
    }
    if (actual.withoutRowid !== expected.withoutRowid || actual.strict !== expected.strict) {
      throw new Error(`${label}:schema-mismatch:${tableName}:table-options`)
    }
  }
  if (unexpectedTables.length) throw new Error(`${label}:schema-mismatch:unexpected-tables`)
  const names = Object.keys(spec)
  const schemaSql = rows(db, "select type, name, tbl_name, sql from sqlite_schema where name not like 'sqlite_%' order by type, name")
  return {
    status: 'ok',
    requiredTableCount: names.length,
    actualTableCount: existingTables.size,
    requiredColumnCount: Object.values(spec).reduce((total, tableSpec) => total + tableSpec.columns.length, 0),
    schemaFingerprint: sha256(stableJson({ schemaSql, tables: actualShapes })),
    expectedShapeFingerprint: sha256(stableJson(spec)),
    schemaMatchesExpected: true,
  }
}

function parseRuleArray(value, identity, column) {
  let parsed
  try { parsed = JSON.parse(String(value)) } catch { throw new Error(`rules-json-malformed:${identity}:${column}`) }
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== 'string')) {
    throw new Error(`rules-json-malformed:${identity}:${column}`)
  }
  return parsed
}

function keyedHashes(db, table, keyColumn, valueColumns, jsonArrayColumns) {
  const selected = [keyColumn, ...valueColumns].map((column) => `"${column}"`).join(', ')
  const data = rows(db, `select ${selected} from "${table}" order by "${keyColumn}"`)
  return new Map(data.map((row) => {
    const key = String(row[keyColumn])
    const normalized = Object.fromEntries(valueColumns.map((column) => [
      column,
      jsonArrayColumns.has(column) ? parseRuleArray(row[column], `${table}.${key}`, column) : row[column] ?? null,
    ]))
    return [key, sha256(stableJson(normalized))]
  }))
}

function compareKeyedHashes(left, right) {
  const leftOnly = [...left.keys()].filter((key) => !right.has(key))
  const rightOnly = [...right.keys()].filter((key) => !left.has(key))
  const different = [...left.keys()].filter((key) => right.has(key) && left.get(key) !== right.get(key))
  const exact = [...left.keys()].filter((key) => right.has(key) && left.get(key) === right.get(key))
  return {
    leftOnlyCount: leftOnly.length,
    rightOnlyCount: rightOnly.length,
    differentCount: different.length,
    exactCount: exact.length,
    conflictHash: hashValues([...leftOnly.map((key) => `l:${key}`), ...rightOnly.map((key) => `r:${key}`), ...different.map((key) => `d:${key}`)]),
  }
}

function inspectRules(fapiaoDb, expensesDb) {
  const categoryColumns = ['original_name', 'form', 'keywords_json', 'required_attachments_json', 'note']
  const itemTypeColumns = ['original_key', 'default_category', 'keywords_json', 'context_sensitive', 'context_categories_json', 'note']
  const categoryJsonArrays = new Set(['keywords_json', 'required_attachments_json'])
  const itemTypeJsonArrays = new Set(['keywords_json', 'context_categories_json'])
  const fapiaoCategories = keyedHashes(fapiaoDb, 'custom_rule_categories', 'name', categoryColumns, categoryJsonArrays)
  const expensesCategories = keyedHashes(expensesDb, 'custom_rule_categories', 'name', categoryColumns, categoryJsonArrays)
  const fapiaoItemTypes = keyedHashes(fapiaoDb, 'custom_item_types', 'key', itemTypeColumns, itemTypeJsonArrays)
  const expensesItemTypes = keyedHashes(expensesDb, 'custom_item_types', 'key', itemTypeColumns, itemTypeJsonArrays)
  return {
    categories: compareKeyedHashes(fapiaoCategories, expensesCategories),
    itemTypes: compareKeyedHashes(fapiaoItemTypes, expensesItemTypes),
    fapiaoRuleHash: hashValues([...fapiaoCategories].map(([key, hash]) => `c:${key}:${hash}`).concat([...fapiaoItemTypes].map(([key, hash]) => `i:${key}:${hash}`))),
    expensesRuleHash: hashValues([...expensesCategories].map(([key, hash]) => `c:${key}:${hash}`).concat([...expensesItemTypes].map(([key, hash]) => `i:${key}:${hash}`))),
  }
}

function inspectReferenceIntegrity(db, prefix) {
  const batches = `${prefix}_batches`
  const items = `${prefix}_batch_items`
  const exceptions = `${prefix}_exceptions`
  return {
    orphanItems: count(db, `select count(*) as value from ${items} i left join ${batches} b on b.id = i.batch_id where b.id is null`),
    orphanExceptionBatches: count(db, `select count(*) as value from ${exceptions} e left join ${batches} b on b.id = e.batch_id where b.id is null`),
    orphanExceptionItems: count(db, `select count(*) as value from ${exceptions} e left join ${items} i on i.id = e.batch_item_id and i.batch_id = e.batch_id where i.id is null`),
    orphanPairedItems: count(db, `select count(*) as value from ${items} i left join ${items} paired on paired.id = i.paired_item_id and paired.batch_id = i.batch_id where i.paired_item_id is not null and paired.id is null`),
  }
}

function intersectIds(leftDb, leftTable, rightDb, rightTable) {
  const left = new Set(rows(leftDb, `select id from ${leftTable}`).map((row) => String(row.id)))
  const conflicts = rows(rightDb, `select id from ${rightTable}`).map((row) => String(row.id)).filter((id) => left.has(id))
  return { count: conflicts.length, hash: hashValues(conflicts) }
}

function inspectBatches(fapiaoDb, expensesDb) {
  const fapiaoOwners = rows(fapiaoDb, 'select owner_auth_user_id as owner, count(*) as count from fapiaorule_batches group by owner_auth_user_id')
  const expensesOwners = rows(expensesDb, 'select owner_auth_user_id as owner, count(*) as count from expenses_batches group by owner_auth_user_id')
  const totals = new Map()
  for (const row of [...fapiaoOwners, ...expensesOwners]) totals.set(String(row.owner), (totals.get(String(row.owner)) ?? 0) + Number(row.count))
  const overLimit = [...totals].filter(([, batchCount]) => batchCount > 3).map(([owner]) => owner)
  return {
    counts: {
      fapiaoBatches: count(fapiaoDb, 'select count(*) as value from fapiaorule_batches'),
      expensesBatches: count(expensesDb, 'select count(*) as value from expenses_batches'),
      fapiaoItems: count(fapiaoDb, 'select count(*) as value from fapiaorule_batch_items'),
      expensesItems: count(expensesDb, 'select count(*) as value from expenses_batch_items'),
    },
    references: {
      fapiao: inspectReferenceIntegrity(fapiaoDb, 'fapiaorule'),
      expenses: inspectReferenceIntegrity(expensesDb, 'expenses'),
      expensesFeishuSubmissionOrphans: count(expensesDb, 'select count(*) as value from expenses_feishu_submissions s left join expenses_batches b on b.id = s.batch_id and b.owner_auth_user_id = s.owner_auth_user_id where b.id is null'),
    },
    idConflicts: {
      batches: intersectIds(fapiaoDb, 'fapiaorule_batches', expensesDb, 'expenses_batches'),
      items: intersectIds(fapiaoDb, 'fapiaorule_batch_items', expensesDb, 'expenses_batch_items'),
      exceptions: intersectIds(fapiaoDb, 'fapiaorule_exceptions', expensesDb, 'expenses_exceptions'),
    },
    combinedUserBatchLimit: { limit: 3, affectedUserCount: overLimit.length, affectedUserHash: hashValues(overLimit) },
  }
}

function hasSymlinkBelowRoot(root, target) {
  const relative = path.relative(root, target)
  let cursor = root
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment)
    if (!existsSync(cursor)) return false
    if (lstatSync(cursor).isSymbolicLink()) return true
  }
  return false
}

function storageFileStatus(roots, row) {
  const storedPath = String(row.stored_path ?? '')
  const target = path.resolve(storedPath)
  const relative = path.relative(roots.lexicalRoot, target)
  if (!storedPath || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return 'pathEscape'
  if (!existsSync(target)) return 'missing'
  if (hasSymlinkBelowRoot(roots.lexicalRoot, target)) return 'symlink'
  let identity
  try { identity = lstatSync(target) } catch { return 'missing' }
  if (identity.isSymbolicLink()) return 'symlink'
  if (!identity.isFile()) return 'nonRegular'
  let resolved
  try { resolved = realpathSync(target) } catch { return 'missing' }
  const resolvedRelative = path.relative(roots.realRoot, resolved)
  if (resolvedRelative === '..' || resolvedRelative.startsWith(`..${path.sep}`) || path.isAbsolute(resolvedRelative)) return 'symlink'
  let descriptor
  try {
    descriptor = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW)
    const opened = fstatSync(descriptor)
    if (!opened.isFile() || opened.dev !== identity.dev || opened.ino !== identity.ino) return 'unstable'
    if (Number(row.stored_size_bytes) !== opened.size) return 'sizeMismatch'
    const expectedHash = String(row.content_sha256 ?? '')
    if (!/^[a-f0-9]{64}$/i.test(expectedHash)) return 'hashMissing'
    const actualHash = sha256(readFileSync(descriptor))
    const after = fstatSync(descriptor)
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) return 'unstable'
    if (actualHash.toLowerCase() !== expectedHash.toLowerCase()) return 'hashMismatch'
    return 'ok'
  } catch {
    return 'unstable'
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

function inspectStorage(db, table, storagePath, label) {
  const roots = assertRealDirectory(storagePath, label)
  const referenced = rows(db, `select stored_path, stored_size_bytes, content_sha256 from ${table}`)
  const verifiedContentHashes = []
  const result = {
    status: 'ok', referencedCount: referenced.length, validCount: 0, missingCount: 0, pathEscapeCount: 0,
    symlinkCount: 0, nonRegularCount: 0, unstableCount: 0, sizeMismatchCount: 0, hashMissingCount: 0, hashMismatchCount: 0,
  }
  for (const row of referenced) {
    const status = storageFileStatus(roots, row)
    if (status === 'ok') {
      result.validCount += 1
      verifiedContentHashes.push(String(row.content_sha256).toLowerCase())
    }
    else result[`${status}Count`] += 1
  }
  const invalidCount = result.referencedCount - result.validCount
  result.status = invalidCount === 0 ? 'ok' : 'conflict'
  result.verifiedContentSetHash = hashValues(verifiedContentHashes)
  result.inventoryHash = sha256(JSON.stringify(result))
  return result
}

function inspectGrantsAndOwners(fapiaoDb, expensesDb, passauthDb) {
  const accounts = rows(passauthDb, 'select id, status, is_platform_admin, must_change_password from shared_accounts')
  const grants = rows(passauthDb, "select account_id, module_key, enabled from module_grants where module_key in ('fapiaorule', 'expenses')")
  const enabled = new Set(grants.filter((row) => Number(row.enabled) === 1).map((row) => `${row.account_id}:${row.module_key}`))
  const storedGrantQuadrants = { both: 0, fapiaoOnly: 0, expensesOnly: 0, neither: 0 }
  const grantEligibleAccessQuadrants = { both: 0, fapiaoOnly: 0, expensesOnly: 0, neither: 0 }
  const effectiveAccessQuadrants = { both: 0, fapiaoOnly: 0, expensesOnly: 0, neither: 0 }
  let activePlatformAdminAccountCount = 0
  let effectivePlatformAdminAccountCount = 0
  let effectivePlatformAdminBypassAccountCount = 0
  for (const account of accounts) {
    const storedFapiao = enabled.has(`${account.id}:fapiaorule`)
    const storedExpenses = enabled.has(`${account.id}:expenses`)
    storedGrantQuadrants[storedFapiao && storedExpenses ? 'both' : storedFapiao ? 'fapiaoOnly' : storedExpenses ? 'expensesOnly' : 'neither'] += 1
    const activeAdmin = account.status === 'active' && Number(account.is_platform_admin) === 1
    if (activeAdmin) activePlatformAdminAccountCount += 1
    const grantEligible = account.status === 'active' && Number(account.must_change_password) !== 1
    if (grantEligible && activeAdmin) effectivePlatformAdminAccountCount += 1
    if (grantEligible && activeAdmin && (!storedFapiao || !storedExpenses)) effectivePlatformAdminBypassAccountCount += 1
    const grantEligibleFapiao = grantEligible && storedFapiao
    const grantEligibleExpenses = grantEligible && storedExpenses
    grantEligibleAccessQuadrants[grantEligibleFapiao && grantEligibleExpenses ? 'both' : grantEligibleFapiao ? 'fapiaoOnly' : grantEligibleExpenses ? 'expensesOnly' : 'neither'] += 1
    const effectiveFapiao = grantEligible && (activeAdmin || storedFapiao)
    const effectiveExpenses = grantEligible && (activeAdmin || storedExpenses)
    effectiveAccessQuadrants[effectiveFapiao && effectiveExpenses ? 'both' : effectiveFapiao ? 'fapiaoOnly' : effectiveExpenses ? 'expensesOnly' : 'neither'] += 1
  }
  const accountById = new Map(accounts.map((account) => [String(account.id), account]))
  const owners = new Set([
    ...rows(fapiaoDb, 'select distinct owner_auth_user_id as id from fapiaorule_batches').map((row) => String(row.id)),
    ...rows(expensesDb, 'select distinct owner_auth_user_id as id from expenses_batches').map((row) => String(row.id)),
  ])
  const ownerStatus = { activeNonAdmin: 0, activePlatformAdmin: 0, passwordChangeRequired: 0, disabled: 0, missing: 0 }
  const conflictOwners = []
  for (const owner of owners) {
    const account = accountById.get(owner)
    if (!account) { ownerStatus.missing += 1; conflictOwners.push(owner) }
    else if (account.status !== 'active') { ownerStatus.disabled += 1; conflictOwners.push(owner) }
    else if (Number(account.must_change_password) === 1) { ownerStatus.passwordChangeRequired += 1; conflictOwners.push(owner) }
    else if (Number(account.is_platform_admin) === 1) ownerStatus.activePlatformAdmin += 1
    else ownerStatus.activeNonAdmin += 1
  }
  return {
    accountScope: 'all-passauth-accounts',
    accountCount: accounts.length,
    storedGrantQuadrants,
    grantEligibleAccessQuadrants,
    effectiveAccessQuadrants,
    activePlatformAdminAccountCount,
    effectivePlatformAdminAccountCount,
    effectivePlatformAdminBypassAccountCount,
    forcedPasswordAccountCount: accounts.filter((account) => Number(account.must_change_password) === 1).length,
    inactiveAccountCount: accounts.filter((account) => account.status !== 'active').length,
    ownerStatus: { ...ownerStatus, conflictOwnerHash: hashValues(conflictOwners) },
  }
}

function fixedStatusCounts(db, table, column, allowedStatuses) {
  const result = {}
  for (const status of allowedStatuses) {
    result[status] = count(db, `select count(*) as value from ${table} where ${column} = ?`, [status])
  }
  const placeholders = allowedStatuses.map(() => '?').join(', ')
  result.other = count(db, `select count(*) as value from ${table} where ${column} not in (${placeholders}) or ${column} is null`, allowedStatuses)
  return result
}

function inspectExpensesFeishu(db) {
  const connectionCount = count(db, 'select count(*) as value from expenses_feishu_connections')
  const identityCount = count(db, 'select count(*) as value from expenses_feishu_identity_links')
  return {
    expensesOnly: true,
    configured: connectionCount > 0,
    enabled: count(db, 'select count(*) as value from expenses_feishu_connections where enabled = 1') > 0,
    connectionCount,
    identityCount,
    adminManagedIdentityCount: count(db, 'select count(*) as value from expenses_feishu_identity_links where admin_managed = 1'),
    nativeAccountPresentCount: count(db, "select count(*) as value from expenses_feishu_identity_links where coalesce(encrypted_native_account_value, '') <> ''"),
    nativeAccountMissingCount: count(db, "select count(*) as value from expenses_feishu_identity_links where coalesce(encrypted_native_account_value, '') = ''"),
    nativeAccountSyncPendingCount: count(db, 'select count(*) as value from expenses_feishu_identity_links where native_account_sync_pending = 1'),
    draftCount: count(db, 'select count(*) as value from expenses_feishu_connection_drafts'),
    submissionStatusCounts: fixedStatusCounts(db, 'expenses_feishu_submissions', 'status', ['pending', 'processing', 'submitted', 'failed']),
    submissionAuditStatusCounts: fixedStatusCounts(db, 'expenses_feishu_submissions', 'audit_status', ['pending', 'complete']),
    eventStatusCounts: fixedStatusCounts(db, 'expenses_feishu_events', 'status', ['pending', 'processing', 'complete', 'failed', 'dead_letter']),
  }
}

function referencesAreClean(batches) {
  return Object.values(batches.references.fapiao).every((value) => value === 0)
    && Object.values(batches.references.expenses).every((value) => value === 0)
    && batches.references.expensesFeishuSubmissionOrphans === 0
}

function idConflictsAreClean(batches) {
  return Object.values(batches.idConflicts).every((entry) => entry.count === 0)
}

function readJson(repoRoot, relativePath) {
  return JSON.parse(readFileSync(path.join(repoRoot, relativePath), 'utf8'))
}

function readRepoFile(repoRoot, relativePath) {
  return readFileSync(path.join(repoRoot, relativePath), 'utf8')
}

function extractBraceBlock(body, headerPattern) {
  const match = headerPattern.exec(body)
  if (!match) return ''
  const opening = body.indexOf('{', match.index)
  if (opening < 0) return ''
  let depth = 0
  for (let index = opening; index < body.length; index += 1) {
    if (body[index] === '{') depth += 1
    else if (body[index] === '}') {
      depth -= 1
      if (depth === 0) return body.slice(opening + 1, index)
    }
  }
  return ''
}

function extractBetween(body, startMarker, endMarker) {
  const start = body.indexOf(startMarker)
  const end = start < 0 ? -1 : body.indexOf(endMarker, start + startMarker.length)
  return start >= 0 && end >= 0 ? body.slice(start + startMarker.length, end) : ''
}

function exactWorkspaceBuild(script, workspace) {
  return typeof script === 'string' && script.split('&&').map((command) => command.trim()).includes(`npm --workspace ./${workspace} run build`)
}

function passauthAccessRelationshipPreserved(platformCreateApp) {
  const block = extractBetween(
    platformCreateApp,
    "app.get('/internal/passauth/module-access/:moduleKey', async (request, response) => {",
    "app.get('/internal/passauth/module-users/:moduleKey'",
  )
  return Boolean(block)
    && /const moduleKey = moduleKeyFromParam\(request\.params\.moduleKey\)/.test(block)
    && /const account = requireAccount\(request as AuthenticatedRequest\)/.test(block)
    && /const grant = repository\.getModuleGrant\(account\.id, moduleKey\)/.test(block)
    && /if \(!account\.isPlatformAdmin && !grant\.enabled\)\s*\{\s*throw new HttpError\(403, '模块访问未启用'\)/s.test(block)
    && /if \(account\.isPlatformAdmin && !grant\.enabled\)\s*\{\s*await ensureModuleProfile\(moduleKey, moduleAdminClient, account, account\)/s.test(block)
    && /response\.json\(platformModuleAccessResponse\(account, grant, moduleKey\)\)/.test(block)
}

function fapiaoAuthKeysPreserved(fapiaoAuth) {
  const block = extractBetween(fapiaoAuth, 'export async function attachActor', 'export function requireActor')
  return /const access = await verify\(\{\s*moduleKey: 'fapiaorule',\s*sessionToken: token,\s*debugToken: cookies\[permissionDebugCookieName\('fapiaorule'\)\] \?\? undefined,\s*\}\)/s.test(block)
    && !/moduleKey:\s*'expenses'|permissionDebugCookieName\('expenses'\)/.test(block)
}

function nginxRelationshipStatus(nginx) {
  const api = extractBraceBlock(nginx, /location\s+\/trada\/fapiao\/api\/\s*\{/)
  const moduleAssets = extractBraceBlock(nginx, /location\s+\/trada\/fapiao\/assets\/\s*\{/)
  const moduleAssetsMjs = extractBraceBlock(nginx, /location\s+~\s+\^\/trada\/fapiao\/assets\/\.\*\\\.mjs\$\s*\{/)
  const spa = extractBraceBlock(nginx, /location\s+\/trada\/fapiao\/\s*\{/)
  return {
    upstream: /^\s*proxy_pass\s+http:\/\/127\.0\.0\.1:8793\/api\/;\s*$/m.test(api)
      && !/8794|expenses/.test(api),
    canonicalAssets: /^\s*rewrite\s+\^\/trada\/fapiao\/\(assets\/\.\*\)\$\s+\/fapiaorule\/\$1\s+break;\s*$/m.test(moduleAssets)
      && /^\s*rewrite\s+\^\/trada\/fapiao\/\(assets\/\.\*\)\$\s+\/fapiaorule\/\$1\s+break;\s*$/m.test(moduleAssetsMjs)
      && /^\s*try_files\s+\/fapiaorule\/index\.html\s+=404;\s*$/m.test(spa)
      && !/\/expenses\//.test(`${moduleAssets}\n${moduleAssetsMjs}\n${spa}`),
  }
}

function systemdRelationshipPreserved(remoteDeploy) {
  const unit = extractBetween(remoteDeploy, '# FAPIAORULE_UNIT_CONTENT', '# FAPIAORULE_UNIT_CONTENT_END')
  return /^WorkingDirectory=\$release_root_unit$/m.test(unit)
    && /^Environment=PORT=8793$/m.test(unit)
    && /^Environment="SQLITE_PATH=\$fapiaorule_sqlite_path_unit"$/m.test(unit)
    && /^Environment="FAPIAORULE_STORAGE_DIR=\$fapiaorule_storage_dir_unit"$/m.test(unit)
    && /^Environment=PLATFORM_AUTH_MODE=required$/m.test(unit)
    && /^Environment=PLATFORM_AUTH_VERIFY_URL=http:\/\/127\.0\.0\.1:5176$/m.test(unit)
    && /^Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session$/m.test(unit)
    && /^ExecStart=\/usr\/bin\/npm --workspace \.\/backend\/apps\/fapiaorule run start$/m.test(unit)
    && unit.includes('ReadWritePaths="$(systemd_escape "$(dirname "$fapiaorule_sqlite_path")")" "$fapiaorule_storage_dir_unit" /tmp')
    && !/EXPENSES_|backend\/apps\/expenses|PORT=8794/.test(unit)
}

function deployInputRelationshipPreserved(controllerDeploy, remoteDeploy) {
  const remoteValuesBlock = extractBetween(controllerDeploy, 'remote_values=(', ')\nencoded_remote_values=()')
  const remoteValues = [...remoteValuesBlock.matchAll(/^\s*"\$([a-z0-9_]+)"\s*$/gm)].map((match) => match[1])
  return /^fapiaorule_web_root="\$\{TRADA_FAPIAORULE_WEB_ROOT:-\}"$/m.test(controllerDeploy)
    && /^fapiaorule_sqlite_path="\$\{TRADA_FAPIAORULE_SQLITE_PATH:-\}"$/m.test(controllerDeploy)
    && /^fapiaorule_storage_dir="\$\{TRADA_FAPIAORULE_STORAGE_DIR:-\$\(dirname "\$fapiaorule_sqlite_path"\)\/uploads\}"$/m.test(controllerDeploy)
    && /^require_value TRADA_FAPIAORULE_WEB_ROOT "\$fapiaorule_web_root"$/m.test(controllerDeploy)
    && /^require_value TRADA_FAPIAORULE_SQLITE_PATH "\$fapiaorule_sqlite_path"$/m.test(controllerDeploy)
    && controllerDeploy.includes('"TRADA_FAPIAORULE_WEB_ROOT:$fapiaorule_web_root"')
    && controllerDeploy.includes('"TRADA_FAPIAORULE_SQLITE_PATH:$fapiaorule_sqlite_path"')
    && controllerDeploy.includes('"TRADA_FAPIAORULE_STORAGE_DIR:$fapiaorule_storage_dir"')
    && remoteValues[5] === 'fapiaorule_web_root'
    && remoteValues[14] === 'fapiaorule_sqlite_path'
    && remoteValues[15] === 'fapiaorule_storage_dir'
    && /^fapiaorule_web_root="\$\(decode_arg "\$6"\)"$/m.test(remoteDeploy)
    && /^fapiaorule_sqlite_path="\$\(decode_arg "\$\{15\}"\)"$/m.test(remoteDeploy)
    && /^fapiaorule_storage_dir="\$\(decode_arg "\$\{16\}"\)"$/m.test(remoteDeploy)
    && !/^fapiaorule_(?:web_root|sqlite_path|storage_dir)=.*expenses/im.test(`${controllerDeploy}\n${remoteDeploy}`)
}

export function evaluateFapiaoRetirementStaticGates(options = {}) {
  const repoRoot = options.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const manifest = readJson(repoRoot, 'packages/shared/src/app-manifest.json')
  const rootPackage = readJson(repoRoot, 'package.json')
  const nginx = readRepoFile(repoRoot, 'docs/ops/nginx-trada-dual-app.conf')
  const controllerDeploy = readRepoFile(repoRoot, 'scripts/ops/deploy-production.sh')
  const remoteDeploy = readRepoFile(repoRoot, 'scripts/ops/deploy-production-remote.sh')
  const backupScript = readRepoFile(repoRoot, 'scripts/ops/create-deploy-backups.mjs')
  const platformCreateApp = readRepoFile(repoRoot, 'backend/apps/platform/server/createApp.ts')
  const fapiaoAuth = readRepoFile(repoRoot, 'backend/apps/fapiaorule/server/auth.ts')
  const fapiao = manifest.apps.find((app) => app.key === 'fapiaorule')
  const nginxStatus = nginxRelationshipStatus(nginx)
  const gates = [
    ['manifest-retiring', Boolean(fapiao && fapiao.lifecycle === 'retiring' && fapiao.successorKey === 'expenses')],
    ['manifest-runtime-enabled', Boolean(fapiao?.runtimeEnabled === true)],
    ['manifest-grantable', Boolean(fapiao?.grantable === true)],
    ['technical-key-preserved', Boolean(
      fapiao?.technicalKey === 'fapiaorule'
      && fapiao?.localPort === 8793
      && fapiao?.frontend?.workspace === 'frontend/apps/fapiaorule'
      && fapiao?.backend?.workspace === 'backend/apps/fapiaorule'
    )],
    ['public-route-preserved', Boolean(fapiao?.publicBasePath === '/trada/fapiao/' && fapiao?.apiBasePath === '/trada/fapiao/api')],
    ['passauth-effective-access-preserved', passauthAccessRelationshipPreserved(platformCreateApp)],
    ['fapiao-auth-keys-preserved', fapiaoAuthKeysPreserved(fapiaoAuth)],
    ['build-preserved', Boolean(
      exactWorkspaceBuild(rootPackage.scripts?.['build:web'], 'frontend/apps/fapiaorule')
      && exactWorkspaceBuild(rootPackage.scripts?.['build:api'], 'backend/apps/fapiaorule'),
    )],
    ['nginx-upstream-preserved', nginxStatus.upstream],
    ['canonical-asset-root-preserved', nginxStatus.canonicalAssets
      && /^stage_web_root "\$release_root\/frontend\/apps\/fapiaorule\/dist" "\$fapiaorule_web_root" fapiaorule$/m.test(remoteDeploy)],
    ['systemd-service-preserved', systemdRelationshipPreserved(remoteDeploy)],
    ['deploy-inputs-preserved', deployInputRelationshipPreserved(controllerDeploy, remoteDeploy)],
    ['backup-preserved', /^\s*fapiaorule:\s*Object\.freeze\(\{ filename: 'fapiaorule\.sqlite', requiredTable: 'custom_rule_categories', source: 'fapiaorule-sqlite' \}\),$/m.test(backupScript)
      && /--source "\$fapiaorule_sqlite_path"\s+\\\n\s*--destination "\$deployment_backup_stage\/fapiaorule\.sqlite"\s+\\\n\s*--database-identity fapiaorule\s+\\\n\s*--required-table custom_rule_categories/s.test(remoteDeploy)],
    ['public-smoke-preserved', /^wait_for_public_status public-fapiao "\$public_origin\/trada\/fapiao\/"$/m.test(controllerDeploy)
      && /^run_with_stoka_lock_watchdog wait_for_fapiaorule_health fapiaorule http:\/\/127\.0\.0\.1:8793\/internal\/platform\/health$/m.test(remoteDeploy)
      && /^run_with_stoka_lock_watchdog wait_for_http_status public-fapiao "\$public_origin\/trada\/fapiao\/" '200'$/m.test(remoteDeploy)],
  ].map(([id, passed]) => ({ id, passed }))
  return { status: gates.every((gate) => gate.passed) ? 'ok' : 'conflict', gates }
}

export function auditFapiaoExpensesRetirement(options) {
  assertExplicitInputs(options)
  const before = {
    databases: {
      fapiao: captureDatabaseSnapshot(options.fapiaoSqlite, 'fapiao-sqlite'),
      expenses: captureDatabaseSnapshot(options.expensesSqlite, 'expenses-sqlite'),
      passauth: captureDatabaseSnapshot(options.passauthSqlite, 'passauth-sqlite'),
    },
    storage: {
      fapiao: captureStorageSnapshot(options.fapiaoStorage, 'fapiao-storage'),
      expenses: captureStorageSnapshot(options.expensesStorage, 'expenses-storage'),
    },
  }
  const openedDatabases = []
  let report
  let auditError
  try {
    const fapiao = openReadOnlyDatabase(before.databases.fapiao.resolved, 'fapiao-sqlite')
    openedDatabases.push(fapiao)
    const expenses = openReadOnlyDatabase(before.databases.expenses.resolved, 'expenses-sqlite')
    openedDatabases.push(expenses)
    const passauth = openReadOnlyDatabase(before.databases.passauth.resolved, 'passauth-sqlite')
    openedDatabases.push(passauth)
    const databases = {
      fapiao: { quickCheck: fapiao.quickCheck, ...inspectSchema(fapiao.db, DATABASE_SCHEMAS.fapiao, 'fapiao-sqlite') },
      expenses: { quickCheck: expenses.quickCheck, ...inspectSchema(expenses.db, DATABASE_SCHEMAS.expenses, 'expenses-sqlite') },
      passauth: { quickCheck: passauth.quickCheck, ...inspectSchema(passauth.db, DATABASE_SCHEMAS.passauth, 'passauth-sqlite') },
    }
    const rules = inspectRules(fapiao.db, expenses.db)
    const batches = inspectBatches(fapiao.db, expenses.db)
    const storage = {
      fapiao: { ...inspectStorage(fapiao.db, 'fapiaorule_batch_items', options.fapiaoStorage, 'fapiao-storage'), snapshot: before.storage.fapiao.report },
      expenses: { ...inspectStorage(expenses.db, 'expenses_batch_items', options.expensesStorage, 'expenses-storage'), snapshot: before.storage.expenses.report },
    }
    const grantsAndOwners = inspectGrantsAndOwners(fapiao.db, expenses.db, passauth.db)
    const expensesFeishu = inspectExpensesFeishu(expenses.db)
    const staticGates = evaluateFapiaoRetirementStaticGates({ repoRoot: options.repoRoot })
    const inspectionOk = referencesAreClean(batches)
      && idConflictsAreClean(batches)
      && storage.fapiao.status === 'ok'
      && storage.expenses.status === 'ok'
      && storage.fapiao.snapshot.status === 'stable'
      && storage.expenses.snapshot.status === 'stable'
      && grantsAndOwners.ownerStatus.missing === 0
      && grantsAndOwners.ownerStatus.disabled === 0
      && grantsAndOwners.ownerStatus.passwordChangeRequired === 0
      && staticGates.status === 'ok'
    report = {
      schemaVersion: 2,
      inspectionOk,
      cutoverReady: false,
      cutoverBlocker: 'user-decisions-not-recorded',
      databases,
      rules,
      batches,
      storage,
      grantsAndOwners,
      expensesFeishu,
      staticGates,
    }
  } catch (error) {
    auditError = error
  } finally {
    for (const opened of openedDatabases.reverse()) {
      try { opened.db.exec('rollback') } catch { /* read transaction may already be closed */ }
      opened.db.close()
    }
  }
  const after = {
    databases: {
      fapiao: captureDatabaseSnapshot(options.fapiaoSqlite, 'fapiao-sqlite'),
      expenses: captureDatabaseSnapshot(options.expensesSqlite, 'expenses-sqlite'),
      passauth: captureDatabaseSnapshot(options.passauthSqlite, 'passauth-sqlite'),
    },
    storage: {
      fapiao: captureStorageSnapshot(options.fapiaoStorage, 'fapiao-storage'),
      expenses: captureStorageSnapshot(options.expensesStorage, 'expenses-storage'),
    },
  }
  for (const key of ['fapiao', 'expenses', 'passauth']) {
    assertSameSnapshot(before.databases[key].captured, after.databases[key].captured, `${key}-sqlite`)
  }
  for (const key of ['fapiao', 'expenses']) {
    assertSameSnapshot(before.storage[key].captured, after.storage[key].captured, `${key}-storage`)
  }
  if (auditError) throw auditError
  report.snapshotBoundary = {
    mode: 'offline-frozen-copies-only',
    confirmed: true,
    sourceWriteFreezeRequired: true,
    globalAtomicSnapshot: false,
    databaseAndStorageCapturedAtomically: false,
    stability: {
      databases: Object.fromEntries(Object.entries(before.databases).map(([key, value]) => [key, value.report])),
      storage: Object.fromEntries(Object.entries(before.storage).map(([key, value]) => [key, value.report])),
    },
  }
  return report
}

function parseCli(argv) {
  const flagToKey = new Map([
    ['--fapiao-sqlite', 'fapiaoSqlite'],
    ['--fapiao-storage', 'fapiaoStorage'],
    ['--expenses-sqlite', 'expensesSqlite'],
    ['--expenses-storage', 'expensesStorage'],
    ['--passauth-sqlite', 'passauthSqlite'],
  ])
  const options = {}
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--confirm-frozen-snapshot') {
      if (options.confirmFrozenSnapshot) throw new Error('duplicate-argument')
      options.confirmFrozenSnapshot = true
      continue
    }
    const key = flagToKey.get(argv[index])
    if (!key) throw new Error(`unknown-argument:${argv[index]}`)
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) throw new Error(`missing-value:${argv[index]}`)
    options[key] = value
    index += 1
  }
  return options
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = auditFapiaoExpensesRetirement(parseCli(process.argv.slice(2)))
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    if (!report.inspectionOk) process.exitCode = 2
  } catch (error) {
    const code = error instanceof Error ? error.message.split(':', 1)[0] : 'audit-failed'
    process.stdout.write(`${JSON.stringify({
      schemaVersion: 2,
      inspectionOk: false,
      cutoverReady: false,
      snapshotBoundary: {
        mode: 'offline-frozen-copies-only',
        confirmed: process.argv.includes('--confirm-frozen-snapshot'),
        sourceWriteFreezeRequired: true,
        globalAtomicSnapshot: false,
        databaseAndStorageCapturedAtomically: false,
      },
      error: { code },
    }, null, 2)}\n`)
    process.exitCode = 1
  }
}
