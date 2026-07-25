import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { createRepository as createExpensesRepository } from '../../backend/apps/expenses/server/repository.ts'
import { createRepository as createFapiaoRepository } from '../../backend/apps/fapiaorule/server/repository.ts'
import { migratePlatformDatabase } from '../../backend/apps/platform/server/db/migrate.ts'

import {
  auditFapiaoExpensesRetirement,
  evaluateFapiaoRetirementStaticGates,
} from './audit-fapiao-expenses-retirement.mjs'

const NOW = '2026-07-20T00:00:00.000Z'
const STATIC_FILES = [
  'packages/shared/src/app-manifest.json',
  'package.json',
  'docs/ops/nginx-trada-dual-app.conf',
  'scripts/ops/deploy-production.sh',
  'scripts/ops/deploy-production-remote.sh',
  'scripts/ops/create-deploy-backups.mjs',
  'backend/apps/platform/server/createApp.ts',
  'backend/apps/fapiaorule/server/auth.ts',
]

function hash(value) { return createHash('sha256').update(value).digest('hex') }

function applyCurrentExpensesFeishuSchema(sqlitePath) {
  const source = readFileSync(path.join(process.cwd(), 'backend/apps/expenses/server/feishuIntegration.ts'), 'utf8')
  const schema = source.match(/this\.db\.exec\(`([\s\S]*?create table if not exists expenses_feishu_events[\s\S]*?)`\)/)?.[1]
  assert.ok(schema, 'Expenses Feishu production schema SQL was not found')
  const db = new DatabaseSync(sqlitePath)
  db.exec(schema)
  db.close()
}

function createCurrentSchemas(fapiaoSqlite, expensesSqlite, passauthSqlite) {
  const fapiao = createFapiaoRepository({ sqlitePath: fapiaoSqlite }); fapiao.close()
  const expenses = createExpensesRepository({ sqlitePath: expensesSqlite }); expenses.close()
  applyCurrentExpensesFeishuSchema(expensesSqlite)
  const passauth = new DatabaseSync(passauthSqlite); migratePlatformDatabase(passauth); passauth.close()
}

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'trada-fapiao-retirement-audit-'))
  const fapiaoStorage = path.join(root, 'fapiao-uploads')
  const expensesStorage = path.join(root, 'expenses-uploads')
  mkdirSync(fapiaoStorage)
  mkdirSync(expensesStorage)
  const fapiaoSqlite = path.join(root, 'fapiao.sqlite')
  const expensesSqlite = path.join(root, 'expenses.sqlite')
  const passauthSqlite = path.join(root, 'passauth.sqlite')
  createCurrentSchemas(fapiaoSqlite, expensesSqlite, passauthSqlite)
  return {
    root, fapiaoStorage, expensesStorage, fapiaoSqlite, expensesSqlite, passauthSqlite,
    fapiaoDb: new DatabaseSync(fapiaoSqlite),
    expensesDb: new DatabaseSync(expensesSqlite),
    passauthDb: new DatabaseSync(passauthSqlite),
  }
}

function closeFixture(current) {
  for (const db of [current.fapiaoDb, current.expensesDb, current.passauthDb]) {
    db.exec('pragma wal_checkpoint(truncate)')
    db.close()
  }
}

function auditOptions(current, overrides = {}) {
  return {
    fapiaoSqlite: current.fapiaoSqlite,
    fapiaoStorage: current.fapiaoStorage,
    expensesSqlite: current.expensesSqlite,
    expensesStorage: current.expensesStorage,
    passauthSqlite: current.passauthSqlite,
    confirmFrozenSnapshot: true,
    repoRoot: process.cwd(),
    ...overrides,
  }
}

function addRule(db, { category = 'RETIREMENT_TEST_CATEGORY', keywords = '["alpha","beta"]' } = {}) {
  db.prepare(`insert into custom_rule_categories
    (name, original_name, form, keywords_json, required_attachments_json, note, updated_at)
    values (?, null, '费用报销', ?, '["凭证","说明"]', '', ?)`)
    .run(category, keywords, NOW)
  db.prepare(`insert into custom_item_types
    (key, original_key, default_category, keywords_json, context_sensitive, context_categories_json, note, updated_at)
    values (?, null, ?, ?, 0, '[]', '', ?)`)
    .run(`${category}_ITEM`, category, keywords, NOW)
}

function addBatch(db, table, id, owner) {
  db.prepare(`insert into ${table} (id, owner_auth_user_id, title, status, created_at, updated_at) values (?, ?, ?, 'draft', ?, ?)`)
    .run(id, owner, id, NOW, NOW)
}

function addStoredItem(db, { table, id, batchId, file, content, expectedSize = Buffer.byteLength(content), expectedHash = hash(content), pairedItemId = null }) {
  writeFileSync(file, content)
  db.prepare(`insert into ${table}
    (id, batch_id, kind, original_filename, stored_path, stored_size_bytes, extracted_text_excerpt,
     classification_status, paired_item_id, sort_order, created_at, updated_at, content_sha256)
    values (?, ?, 'invoice', ?, ?, ?, '', 'confirmed', ?, 0, ?, ?, ?)`)
    .run(id, batchId, path.basename(file), file, expectedSize, pairedItemId, NOW, NOW, expectedHash)
}

function addItemMetadata(db, { table, id, batchId, file, size, contentHash, pairedItemId = null }) {
  db.prepare(`insert into ${table}
    (id, batch_id, kind, original_filename, stored_path, stored_size_bytes, extracted_text_excerpt,
     classification_status, paired_item_id, sort_order, created_at, updated_at, content_sha256)
    values (?, ?, 'invoice', ?, ?, ?, '', 'confirmed', ?, 0, ?, ?, ?)`)
    .run(id, batchId, path.basename(file), file, size, pairedItemId, NOW, NOW, contentHash)
}

function addException(db, table, id, batchId, itemId) {
  db.prepare(`insert into ${table}
    (id, batch_id, batch_item_id, reason, candidates_json, matched_keywords_json, status, created_at)
    values (?, ?, ?, 'test', '[]', '[]', 'open', ?)`)
    .run(id, batchId, itemId, NOW)
}

function addAccount(db, id, status = 'active', isAdmin = 0, mustChangePassword = 0) {
  db.prepare(`insert into shared_accounts
    (id, username, display_name, platform_display_label, password_hash, status, is_platform_admin,
     must_change_password, created_at, updated_at)
    values (?, ?, '', '', 'hash', ?, ?, ?, ?, ?)`)
    .run(id, id, status, isAdmin, mustChangePassword, NOW, NOW)
}

function addGrant(db, accountId, moduleKey) {
  db.prepare(`insert into module_grants (account_id, module_key, enabled, display_label, created_at, updated_at)
    values (?, ?, 1, '', ?, ?)`)
    .run(accountId, moduleKey, NOW, NOW)
}

function addFeishuSensitiveRows(db, secret) {
  db.prepare(`insert into expenses_feishu_connections
    (id, name, app_id, encrypted_app_secret, encrypted_verification_token, tenant_key, approval_code,
     approval_definition_id, oauth_redirect_url, enabled, submit_mode, fields_json, category_options_json, revision, updated_at)
    values ('primary', 'Expenses', 'app-id-must-not-print', ?, ?, '', 'approval', '', 'https://invalid.example/callback', 1, 'review', '{}', '{}', 1, ?)`)
    .run(secret, secret, NOW)
  db.prepare(`insert into expenses_feishu_identity_links
    (connection_id, auth_user_id, feishu_user_id, feishu_user_name, account_option_id,
     encrypted_native_account_value, native_account_source_instance_code, native_account_sync_pending, admin_managed, updated_at)
    values ('primary', 'u1', 'feishu-user-must-not-print', '', '', ?, 'instance-secret', 0, 1, ?)`)
    .run(secret, NOW)
  db.prepare(`insert into expenses_feishu_connection_drafts
    (auth_user_id, name, app_id, encrypted_app_secret, encrypted_verification_token, tenant_key,
     approval_code, approval_definition_id, oauth_redirect_url, enabled, submit_mode, fields_json, category_options_json, updated_at)
    values ('admin', 'draft', 'draft-app', ?, ?, '', 'approval', '', 'https://invalid.example/callback', 1, 'review', '{}', '{}', ?)`)
    .run(secret, secret, NOW)
  db.prepare(`insert into expenses_feishu_receipt_accounts
    (auth_user_id, encrypted_value, updated_at)
    values ('u1', 'receipt-account-ciphertext-do-not-print', ?)`)
    .run(NOW)
}

function staticFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'trada-fapiao-static-gates-'))
  for (const relativePath of STATIC_FILES) {
    const destination = path.join(root, relativePath)
    mkdirSync(path.dirname(destination), { recursive: true })
    writeFileSync(destination, readFileSync(path.join(process.cwd(), relativePath)))
  }
  return root
}

function replaceRequired(root, relativePath, search, replacement) {
  const target = path.join(root, relativePath)
  const body = readFileSync(target, 'utf8')
  assert.equal(body.includes(search), true, `missing mutation source in ${relativePath}`)
  writeFileSync(target, body.replace(search, replacement))
}

function replaceBetweenRequired(root, relativePath, startMarker, endMarker, search, replacement) {
  const target = path.join(root, relativePath)
  const body = readFileSync(target, 'utf8')
  const start = body.indexOf(startMarker)
  const end = start < 0 ? -1 : body.indexOf(endMarker, start + startMarker.length)
  assert.equal(start >= 0 && end >= 0, true, `missing delimited block in ${relativePath}`)
  const block = body.slice(start, end)
  assert.equal(block.includes(search), true, `missing block mutation source in ${relativePath}`)
  writeFileSync(target, `${body.slice(0, start)}${block.replace(search, replacement)}${body.slice(end)}`)
}

function mutateManifest(root, mutate) {
  const target = path.join(root, 'packages/shared/src/app-manifest.json')
  const manifest = JSON.parse(readFileSync(target, 'utf8'))
  mutate(manifest.apps.find((app) => app.key === 'fapiaorule'))
  writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`)
}

function rewriteSchemaSql(db, type, name, search, replacement) {
  const row = db.prepare('select sql from sqlite_schema where type=? and name=?').get(type, name)
  assert.equal(typeof row?.sql, 'string', `missing schema SQL for ${name}`)
  assert.equal(row.sql.includes(search), true, `missing schema mutation source for ${name}`)
  const schemaVersion = Number(db.prepare('pragma schema_version').get().schema_version)
  db.exec('pragma writable_schema=on')
  try {
    db.prepare('update sqlite_schema set sql=? where type=? and name=?').run(row.sql.replace(search, replacement), type, name)
    db.exec(`pragma schema_version=${schemaVersion + 1}`)
  } finally {
    db.exec('pragma writable_schema=off')
  }
}

test('requires every path and an explicit frozen-snapshot confirmation without creating a missing database', () => {
  assert.throws(() => auditFapiaoExpensesRetirement({}), /missing-required-input/)
  const current = fixture()
  closeFixture(current)
  assert.throws(() => auditFapiaoExpensesRetirement(auditOptions(current, { confirmFrozenSnapshot: false })), /frozen-snapshot-confirmation-required/)
  const missing = path.join(current.root, 'missing.sqlite')
  assert.throws(() => auditFapiaoExpensesRetirement(auditOptions(current, { fapiaoSqlite: missing })), /fapiao-sqlite:missing/)
  assert.equal(existsSync(missing), false)
})

test('CLI requires the explicit frozen-snapshot flag and returns a non-cutover report when confirmed', () => {
  const current = fixture()
  closeFixture(current)
  const paths = [
    '--fapiao-sqlite', current.fapiaoSqlite,
    '--fapiao-storage', current.fapiaoStorage,
    '--expenses-sqlite', current.expensesSqlite,
    '--expenses-storage', current.expensesStorage,
    '--passauth-sqlite', current.passauthSqlite,
  ]
  const script = path.join(process.cwd(), 'scripts/ops/audit-fapiao-expenses-retirement.mjs')
  const rejected = spawnSync(process.execPath, [script, ...paths], { cwd: process.cwd(), encoding: 'utf8' })
  assert.equal(rejected.status, 1)
  assert.equal(JSON.parse(rejected.stdout).error.code, 'frozen-snapshot-confirmation-required')

  const confirmed = spawnSync(process.execPath, [script, '--confirm-frozen-snapshot', ...paths], { cwd: process.cwd(), encoding: 'utf8' })
  assert.equal(confirmed.status, 0, confirmed.stderr)
  const report = JSON.parse(confirmed.stdout)
  assert.equal(report.snapshotBoundary.confirmed, true)
  assert.equal(report.cutoverReady, false)
})

test('validates current schema columns, PK/not-null traits, unique indexes, and foreign keys', () => {
  const mutations = [
    {
      label: 'critical d096 column',
      edit(current) { current.expensesDb.exec('alter table expenses_feishu_connections drop column encrypted_verification_token') },
      expected: /expenses_feishu_connections:columns/,
    },
    {
      label: 'Feishu approval definition column',
      edit(current) { current.expensesDb.exec('alter table expenses_feishu_connection_drafts drop column approval_definition_id') },
      expected: /expenses_feishu_connection_drafts:columns/,
    },
    {
      label: 'encrypted receipt account column',
      edit(current) { current.expensesDb.exec('alter table expenses_feishu_receipt_accounts drop column encrypted_value') },
      expected: /expenses_feishu_receipt_accounts:columns/,
    },
    {
      label: 'submitted approval archive column',
      edit(current) { current.expensesDb.exec('alter table expenses_feishu_submissions drop column batch_title') },
      expected: /expenses_feishu_submissions:columns/,
    },
    {
      label: 'primary key and not-null traits',
      edit(current) {
        current.expensesDb.exec('drop table expenses_initial_rule_snapshots; create table expenses_initial_rule_snapshots (version text, applied_at text)')
      },
      expected: /expenses_initial_rule_snapshots:columns/,
    },
    {
      label: 'status default constraint',
      edit(current) {
        rewriteSchemaSql(current.fapiaoDb, 'table', 'fapiaorule_batches', "status text not null default 'draft'", "status text not null default 'submitted'")
      },
      expected: /fapiaorule_batches:columns/,
    },
    {
      label: 'unique index',
      edit(current) { current.fapiaoDb.exec('drop index idx_custom_rule_categories_original') },
      expected: /custom_rule_categories:indexes/,
    },
    {
      label: 'partial-index predicate',
      edit(current) {
        rewriteSchemaSql(current.fapiaoDb, 'index', 'idx_custom_rule_categories_original', 'where original_name is not null', "where original_name <> ''")
      },
      expected: /custom_rule_categories:indexes/,
    },
    {
      label: 'descending index order',
      edit(current) {
        rewriteSchemaSql(current.fapiaoDb, 'index', 'idx_fapiaorule_audit_logs_created', 'created_at desc, id desc', 'created_at asc, id desc')
      },
      expected: /fapiaorule_audit_logs:indexes/,
    },
    {
      label: 'index collation',
      edit(current) {
        rewriteSchemaSql(current.fapiaoDb, 'index', 'idx_fapiaorule_audit_logs_created', 'created_at desc, id desc', 'created_at collate nocase desc, id desc')
      },
      expected: /fapiaorule_audit_logs:indexes/,
    },
    {
      label: 'table check constraint',
      edit(current) {
        rewriteSchemaSql(current.passauthDb, 'table', 'shared_accounts', "status in ('active', 'disabled')", "status in ('active', 'locked')")
      },
      expected: /shared_accounts:checks/,
    },
    {
      label: 'PassAuth module grant FK',
      edit(current) {
        current.passauthDb.exec(`
          alter table module_grants rename to module_grants_old;
          create table module_grants (
            account_id text not null, module_key text not null, enabled integer not null default 0,
            display_label text not null default '', created_at text not null, updated_at text not null,
            primary key (account_id, module_key)
          );
          drop table module_grants_old;
        `)
      },
      expected: /module_grants:foreign-keys/,
    },
    {
      label: 'PassAuth permission-debug index',
      edit(current) { current.passauthDb.exec('drop index idx_permission_debug_sessions_actor_module') },
      expected: /permission_debug_sessions:indexes/,
    },
    {
      label: 'unexpected user table',
      edit(current) { current.fapiaoDb.exec('create table retirement_unknown_table (id text primary key)') },
      expected: /schema-mismatch:unexpected-tables/,
    },
  ]
  for (const mutation of mutations) {
    const current = fixture()
    mutation.edit(current)
    closeFixture(current)
    assert.throws(() => auditFapiaoExpensesRetirement(auditOptions(current)), mutation.expected, mutation.label)
  }
})

test('reports an offline frozen-copy inspection without exposing Feishu values and separates stored grants from admin-bypass access', () => {
  const current = fixture()
  addRule(current.fapiaoDb)
  addRule(current.expensesDb, { keywords: '[ "alpha", "beta" ]' })
  addBatch(current.fapiaoDb, 'fapiaorule_batches', 'fb1', 'u1')
  addStoredItem(current.fapiaoDb, { table: 'fapiaorule_batch_items', id: 'fi1', batchId: 'fb1', file: path.join(current.fapiaoStorage, 'f.pdf'), content: 'fapiao' })
  addBatch(current.expensesDb, 'expenses_batches', 'eb1', 'u1')
  addStoredItem(current.expensesDb, { table: 'expenses_batch_items', id: 'ei1', batchId: 'eb1', file: path.join(current.expensesStorage, 'e.pdf'), content: 'expenses' })
  addFeishuSensitiveRows(current.expensesDb, 'ciphertext-do-not-print')
  current.expensesDb.prepare(`insert into expenses_feishu_events
    (id, instance_code, applicant_feishu_user_id, event_status, status, attempts, error_message, created_at, updated_at)
    values ('event-1', 'event-instance', '', '', 'event-status-do-not-print', 0, '', ?, ?)`)
    .run(NOW, NOW)
  addAccount(current.passauthDb, 'u1')
  addGrant(current.passauthDb, 'u1', 'fapiaorule')
  addGrant(current.passauthDb, 'u1', 'expenses')
  addAccount(current.passauthDb, 'admin', 'active', 1)
  addAccount(current.passauthDb, 'forced', 'active', 0, 1)
  addGrant(current.passauthDb, 'forced', 'fapiaorule')
  addAccount(current.passauthDb, 'forced-admin', 'active', 1, 1)
  assert.equal(current.fapiaoDb.prepare('pragma journal_mode').get().journal_mode, 'wal')
  assert.equal(current.expensesDb.prepare('pragma journal_mode').get().journal_mode, 'wal')
  closeFixture(current)

  for (const database of [current.fapiaoSqlite, current.expensesSqlite]) {
    assert.equal(existsSync(`${database}-wal`), false)
    assert.equal(existsSync(`${database}-shm`), false)
  }
  const report = auditFapiaoExpensesRetirement(auditOptions(current))
  assert.equal(report.inspectionOk, true)
  assert.equal(report.cutoverReady, false)
  assert.equal(report.snapshotBoundary.mode, 'offline-frozen-copies-only')
  assert.equal(report.snapshotBoundary.globalAtomicSnapshot, false)
  assert.equal(report.snapshotBoundary.databaseAndStorageCapturedAtomically, false)
  assert.equal(report.snapshotBoundary.stability.databases.fapiao.status, 'stable')
  assert.equal(report.databases.fapiao.requiredTableCount, 10)
  assert.equal(report.databases.expenses.requiredTableCount, 17)
  assert.equal(report.databases.passauth.requiredTableCount, 6)
  assert.equal(report.databases.fapiao.schemaMatchesExpected, true)
  assert.match(report.databases.fapiao.expectedShapeFingerprint, /^[a-f0-9]{64}$/)
  assert.equal(report.rules.categories.differentCount, 0, 'JSON whitespace must not create a rule conflict')
  assert.deepEqual(report.grantsAndOwners.storedGrantQuadrants, { both: 1, fapiaoOnly: 1, expensesOnly: 0, neither: 2 })
  assert.deepEqual(report.grantsAndOwners.grantEligibleAccessQuadrants, { both: 1, fapiaoOnly: 0, expensesOnly: 0, neither: 3 })
  assert.deepEqual(report.grantsAndOwners.effectiveAccessQuadrants, { both: 2, fapiaoOnly: 0, expensesOnly: 0, neither: 2 })
  assert.equal(report.grantsAndOwners.activePlatformAdminAccountCount, 2)
  assert.equal(report.grantsAndOwners.effectivePlatformAdminAccountCount, 1)
  assert.equal(report.grantsAndOwners.effectivePlatformAdminBypassAccountCount, 1)
  assert.equal(report.grantsAndOwners.forcedPasswordAccountCount, 2)
  assert.equal(report.expensesFeishu.nativeAccountPresentCount, 1)
  assert.equal(report.expensesFeishu.eventStatusCounts.other, 1)
  for (const database of [current.fapiaoSqlite, current.expensesSqlite]) {
    assert.equal(existsSync(`${database}-wal`), false, 'immutable audit must not create a WAL sidecar')
    assert.equal(existsSync(`${database}-shm`), false, 'immutable audit must not create an SHM sidecar')
  }
  for (const forbidden of [
    'ciphertext-do-not-print', 'app-id-must-not-print', 'event-status-do-not-print', 'feishu-user-must-not-print',
    'receipt-account-ciphertext-do-not-print',
    'encrypted_app_secret', 'encrypted_verification_token', 'encrypted_native_account_value', 'native_account_source_instance_code',
    'encrypted_value',
  ]) assert.equal(JSON.stringify(report).includes(forbidden), false)
})

test('preserves business array order in rule hashes and fails closed on malformed rule JSON', () => {
  const ordered = fixture()
  addRule(ordered.fapiaoDb, { category: 'ORDER_TEST', keywords: '["alpha","beta"]' })
  addRule(ordered.expensesDb, { category: 'ORDER_TEST', keywords: '["beta","alpha"]' })
  closeFixture(ordered)
  const orderedReport = auditFapiaoExpensesRetirement(auditOptions(ordered))
  assert.equal(orderedReport.rules.categories.differentCount >= 1, true)
  assert.equal(orderedReport.rules.itemTypes.differentCount >= 1, true)

  const malformed = fixture()
  addRule(malformed.fapiaoDb, { category: 'MALFORMED_TEST', keywords: '{"not":"an-array"}' })
  addRule(malformed.expensesDb, { category: 'MALFORMED_TEST' })
  closeFixture(malformed)
  assert.throws(() => auditFapiaoExpensesRetirement(auditOptions(malformed)), /rules-json-malformed/)
})

test('rejects SQLite snapshots with WAL/SHM/journal sidecars', () => {
  const current = fixture()
  closeFixture(current)
  writeFileSync(`${current.fapiaoSqlite}-wal`, 'not-a-frozen-single-file-snapshot')
  assert.throws(() => auditFapiaoExpensesRetirement(auditOptions(current)), /snapshot-sidecar-present/)
})

test('detects references, IDs, combined limits, storage conflicts, owner states, and stored/effective grant quadrants', () => {
  const current = fixture()
  current.fapiaoDb.exec('pragma foreign_keys=off')
  current.expensesDb.exec('pragma foreign_keys=off')
  const outside = path.join(current.root, 'outside.pdf')
  writeFileSync(outside, 'outside')
  const linked = path.join(current.fapiaoStorage, 'linked.pdf')
  symlinkSync(outside, linked)
  addBatch(current.fapiaoDb, 'fapiaorule_batches', 'same-batch', 'both')
  addBatch(current.fapiaoDb, 'fapiaorule_batches', 'fb2', 'both')
  addBatch(current.fapiaoDb, 'fapiaorule_batches', 'fb3', 'disabled-owner')
  addBatch(current.fapiaoDb, 'fapiaorule_batches', 'fb4', 'forced-both')
  addStoredItem(current.fapiaoDb, { table: 'fapiaorule_batch_items', id: 'same-item', batchId: 'same-batch', file: path.join(current.fapiaoStorage, 'valid.pdf'), content: 'valid' })
  addItemMetadata(current.fapiaoDb, { table: 'fapiaorule_batch_items', id: 'escape', batchId: 'same-batch', file: outside, size: 7, contentHash: hash('outside') })
  addItemMetadata(current.fapiaoDb, { table: 'fapiaorule_batch_items', id: 'symlink', batchId: 'same-batch', file: linked, size: 7, contentHash: hash('outside') })
  addItemMetadata(current.fapiaoDb, { table: 'fapiaorule_batch_items', id: 'missing', batchId: 'same-batch', file: path.join(current.fapiaoStorage, 'missing.pdf'), size: 1, contentHash: hash('x') })
  addStoredItem(current.fapiaoDb, { table: 'fapiaorule_batch_items', id: 'size', batchId: 'same-batch', file: path.join(current.fapiaoStorage, 'size.pdf'), content: 'size', expectedSize: 999 })
  addStoredItem(current.fapiaoDb, { table: 'fapiaorule_batch_items', id: 'hash', batchId: 'same-batch', file: path.join(current.fapiaoStorage, 'hash.pdf'), content: 'hash', expectedHash: hash('other') })
  addItemMetadata(current.fapiaoDb, { table: 'fapiaorule_batch_items', id: 'orphan-item', batchId: 'absent-batch', file: path.join(current.fapiaoStorage, 'missing-orphan.pdf'), size: 1, contentHash: hash('x') })
  addException(current.fapiaoDb, 'fapiaorule_exceptions', 'same-exception', 'absent-batch', 'absent-item')

  addBatch(current.expensesDb, 'expenses_batches', 'same-batch', 'both')
  addBatch(current.expensesDb, 'expenses_batches', 'eb2', 'both')
  addStoredItem(current.expensesDb, { table: 'expenses_batch_items', id: 'same-item', batchId: 'same-batch', file: path.join(current.expensesStorage, 'valid.pdf'), content: 'valid' })
  addException(current.expensesDb, 'expenses_exceptions', 'same-exception', 'same-batch', 'same-item')
  current.expensesDb.prepare(`insert into expenses_feishu_submissions
    (id, batch_id, batch_updated_at, owner_auth_user_id, uuid, status, created_at, updated_at)
    values ('s1', 'absent', ?, 'both', 'uuid-s1', 'pending', ?, ?)`)
    .run(NOW, NOW, NOW)

  for (const [id, status, admin, mustChangePassword] of [
    ['both', 'active', 0], ['f-only', 'active', 0], ['e-only', 'active', 0], ['neither', 'active', 0],
    ['disabled-owner', 'disabled', 0], ['admin', 'active', 1], ['forced-both', 'active', 0, 1],
  ]) addAccount(current.passauthDb, id, status, admin, mustChangePassword)
  for (const [account, module] of [
    ['both', 'fapiaorule'], ['both', 'expenses'], ['f-only', 'fapiaorule'], ['e-only', 'expenses'],
    ['forced-both', 'fapiaorule'], ['forced-both', 'expenses'],
  ]) {
    addGrant(current.passauthDb, account, module)
  }
  closeFixture(current)

  const report = auditFapiaoExpensesRetirement(auditOptions(current))
  assert.equal(report.inspectionOk, false)
  assert.equal(report.batches.references.fapiao.orphanItems, 1)
  assert.equal(report.batches.references.expensesFeishuSubmissionOrphans, 1)
  assert.equal(report.batches.idConflicts.batches.count, 1)
  assert.equal(report.batches.idConflicts.items.count, 1)
  assert.equal(report.batches.idConflicts.exceptions.count, 1)
  assert.equal(report.batches.combinedUserBatchLimit.affectedUserCount, 1)
  assert.equal(report.storage.fapiao.pathEscapeCount, 1)
  assert.equal(report.storage.fapiao.symlinkCount, 1)
  assert.equal(report.storage.fapiao.missingCount, 2)
  assert.equal(report.storage.fapiao.sizeMismatchCount, 1)
  assert.equal(report.storage.fapiao.hashMismatchCount, 1)
  assert.equal(report.storage.fapiao.snapshot.symlinkCount, 1)
  assert.deepEqual(report.grantsAndOwners.storedGrantQuadrants, { both: 2, fapiaoOnly: 1, expensesOnly: 1, neither: 3 })
  assert.deepEqual(report.grantsAndOwners.grantEligibleAccessQuadrants, { both: 1, fapiaoOnly: 1, expensesOnly: 1, neither: 4 })
  assert.deepEqual(report.grantsAndOwners.effectiveAccessQuadrants, { both: 2, fapiaoOnly: 1, expensesOnly: 1, neither: 3 })
  assert.equal(report.grantsAndOwners.ownerStatus.disabled, 1)
  assert.equal(report.grantsAndOwners.ownerStatus.passwordChangeRequired, 1)
})

test('every retiring-runtime static relationship has a mutation that makes its exact gate red', () => {
  const gateOrder = [
    'manifest-retiring', 'manifest-runtime-enabled', 'manifest-grantable', 'technical-key-preserved',
    'public-route-preserved', 'passauth-effective-access-preserved', 'fapiao-auth-keys-preserved', 'build-preserved', 'nginx-upstream-preserved',
    'canonical-asset-root-preserved', 'systemd-service-preserved', 'deploy-inputs-preserved', 'backup-preserved',
    'public-smoke-preserved',
  ]
  const cases = [
    ['manifest lifecycle', 'manifest-retiring', (root) => mutateManifest(root, (app) => { app.lifecycle = 'active' })],
    ['manifest runtime', 'manifest-runtime-enabled', (root) => mutateManifest(root, (app) => { app.runtimeEnabled = false })],
    ['manifest grantability', 'manifest-grantable', (root) => mutateManifest(root, (app) => { app.grantable = false })],
    ['manifest technical key', 'technical-key-preserved', (root) => mutateManifest(root, (app) => { app.technicalKey = 'expenses' })],
    ['manifest runtime port', 'technical-key-preserved', (root) => mutateManifest(root, (app) => { app.localPort = 8794 })],
    ['manifest public route', 'public-route-preserved', (root) => mutateManifest(root, (app) => { app.publicBasePath = '/trada/expenses/' })],
    ['PassAuth admin bypass', 'passauth-effective-access-preserved', (root) => replaceRequired(root, 'backend/apps/platform/server/createApp.ts', "if (!account.isPlatformAdmin && !grant.enabled) {", 'if (!grant.enabled) {')],
    ['Fapiao module access key', 'fapiao-auth-keys-preserved', (root) => replaceRequired(root, 'backend/apps/fapiaorule/server/auth.ts', "moduleKey: 'fapiaorule'", "moduleKey: 'expenses'")],
    ['Fapiao permission-debug cookie key', 'fapiao-auth-keys-preserved', (root) => replaceRequired(root, 'backend/apps/fapiaorule/server/auth.ts', "permissionDebugCookieName('fapiaorule')", "permissionDebugCookieName('expenses')")],
    ['frontend build workspace', 'build-preserved', (root) => replaceRequired(root, 'package.json', 'npm --workspace ./frontend/apps/fapiaorule run build', 'npm --workspace ./frontend/apps/expenses run build')],
    ['canonical API upstream', 'nginx-upstream-preserved', (root) => replaceRequired(root, 'docs/ops/nginx-trada-dual-app.conf', 'location /trada/fapiao/api/ {\n        # The API enforces an 80 MiB aggregate file cap. Leave room for multipart boundaries.\n        client_max_body_size 82m;\n        proxy_pass http://127.0.0.1:8793/api/;', 'location /trada/fapiao/api/ {\n        # The API enforces an 80 MiB aggregate file cap. Leave room for multipart boundaries.\n        client_max_body_size 82m;\n        proxy_pass http://127.0.0.1:8794/api/;')],
    ['canonical asset rewrite', 'canonical-asset-root-preserved', (root) => replaceRequired(root, 'docs/ops/nginx-trada-dual-app.conf', 'rewrite ^/trada/fapiao/(assets/.*)$ /fapiaorule/$1 break;', 'rewrite ^/trada/fapiao/(assets/.*)$ /expenses/$1 break;')],
    ['canonical asset staging root', 'canonical-asset-root-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production-remote.sh', 'stage_web_root "$release_root/frontend/apps/fapiaorule/dist" "$fapiaorule_web_root" fapiaorule', 'stage_web_root "$release_root/frontend/apps/expenses/dist" "$fapiaorule_web_root" fapiaorule')],
    ['systemd start workspace', 'systemd-service-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production-remote.sh', 'ExecStart=/usr/bin/npm --workspace ./backend/apps/fapiaorule run start', 'ExecStart=/usr/bin/npm --workspace ./backend/apps/expenses run start')],
    ['systemd runtime port', 'systemd-service-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production-remote.sh', 'Environment=PORT=8793', 'Environment=PORT=8794')],
    ['systemd SQLite path', 'systemd-service-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production-remote.sh', 'Environment="SQLITE_PATH=$fapiaorule_sqlite_path_unit"', 'Environment="SQLITE_PATH=$expenses_sqlite_path_unit"')],
    ['systemd write path', 'systemd-service-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production-remote.sh', 'ReadWritePaths="$(systemd_escape "$(dirname "$fapiaorule_sqlite_path")")" "$fapiaorule_storage_dir_unit" /tmp', 'ReadWritePaths="$(systemd_escape "$(dirname "$expenses_sqlite_path")")" "$expenses_storage_dir_unit" /tmp')],
    ['systemd PassAuth required mode', 'systemd-service-preserved', (root) => replaceBetweenRequired(root, 'scripts/ops/deploy-production-remote.sh', '# FAPIAORULE_UNIT_CONTENT', '# FAPIAORULE_UNIT_CONTENT_END', 'Environment=PLATFORM_AUTH_MODE=required', 'Environment=PLATFORM_AUTH_MODE=optional')],
    ['systemd PassAuth verify URL', 'systemd-service-preserved', (root) => replaceBetweenRequired(root, 'scripts/ops/deploy-production-remote.sh', '# FAPIAORULE_UNIT_CONTENT', '# FAPIAORULE_UNIT_CONTENT_END', 'Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176', 'Environment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:8794')],
    ['systemd PassAuth session cookie', 'systemd-service-preserved', (root) => replaceBetweenRequired(root, 'scripts/ops/deploy-production-remote.sh', '# FAPIAORULE_UNIT_CONTENT', '# FAPIAORULE_UNIT_CONTENT_END', 'Environment=PLATFORM_SESSION_COOKIE_NAME=passauth_session', 'Environment=PLATFORM_SESSION_COOKIE_NAME=expenses_session')],
    ['controller deploy input', 'deploy-inputs-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production.sh', 'fapiaorule_sqlite_path="${TRADA_FAPIAORULE_SQLITE_PATH:-}"', 'fapiaorule_sqlite_path="${TRADA_EXPENSES_SQLITE_PATH:-}"')],
    ['controller argument position', 'deploy-inputs-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production.sh', '  "$fapiaorule_sqlite_path"\n  "$fapiaorule_storage_dir"', '  "$expenses_sqlite_path"\n  "$fapiaorule_storage_dir"')],
    ['remote argument decode', 'deploy-inputs-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production-remote.sh', 'fapiaorule_sqlite_path="$(decode_arg "${15}")"', 'fapiaorule_sqlite_path="$(decode_arg "${23}")"')],
    ['backup specification', 'backup-preserved', (root) => replaceRequired(root, 'scripts/ops/create-deploy-backups.mjs', "filename: 'fapiaorule.sqlite', requiredTable: 'custom_rule_categories'", "filename: 'expenses.sqlite', requiredTable: 'custom_rule_categories'")],
    ['remote backup relationship', 'backup-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production-remote.sh', '--database-identity fapiaorule \\\n      --required-table custom_rule_categories', '--database-identity expenses \\\n      --required-table custom_rule_categories')],
    ['controller public smoke', 'public-smoke-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production.sh', 'wait_for_public_status public-fapiao "$public_origin/trada/fapiao/"', 'wait_for_public_status public-fapiao "$public_origin/trada/expenses/"')],
    ['remote internal health', 'public-smoke-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production-remote.sh', 'run_with_stoka_lock_watchdog wait_for_fapiaorule_health fapiaorule http://127.0.0.1:8793/internal/platform/health', 'run_with_stoka_lock_watchdog wait_for_expenses_health fapiaorule http://127.0.0.1:8794/internal/platform/health')],
    ['remote public smoke', 'public-smoke-preserved', (root) => replaceRequired(root, 'scripts/ops/deploy-production-remote.sh', 'run_with_stoka_lock_watchdog wait_for_http_status public-fapiao "$public_origin/trada/fapiao/" \'200\'', 'run_with_stoka_lock_watchdog wait_for_http_status public-fapiao "$public_origin/trada/expenses/" \'200\'')],
  ]
  const clean = evaluateFapiaoRetirementStaticGates({ repoRoot: process.cwd() })
  assert.equal(clean.status, 'ok')
  assert.deepEqual(clean.gates.map((gate) => gate.id), gateOrder)
  for (const [label, expectedGate, mutate] of cases) {
    const root = staticFixture()
    mutate(root)
    const report = evaluateFapiaoRetirementStaticGates({ repoRoot: root })
    assert.equal(report.gates.find((gate) => gate.id === expectedGate)?.passed, false, label)
    assert.equal(report.status, 'conflict', label)
  }
})
