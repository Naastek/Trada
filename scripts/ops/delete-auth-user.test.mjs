import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import {
  assertStokaErasureSummary,
  assertStokaUserReferenceContract,
  backupExpensesBatchFiles,
  backupFapiaoBatchFiles,
  backupStableFapiaoSnapshotPair,
  backupBeforeApply,
  backupSqliteDatabase,
  buildStokaApplySql,
  buildStokaOperationLogScrubSql,
  buildStokaSummarySql,
  buildStokaTargetSnapshotSql,
  expensesTargetFingerprint,
  freezePlatformAccountForDeletion,
  inspectFapiaoRetirementState,
  parseArgs,
  pseudonymizedAuthUserId,
  purgeFormdeskSqlite,
  purgeExpensesSqlite as purgeExpensesSqliteWithDirfd,
  purgeFapiaoSqlite,
  purgePlatformSqlite,
  purgeCalculatorSqlite,
  purgeSealSqlite,
  readExpensesQuarantineJournal,
  runCli,
  runStokaPsql,
  stokaUserReferenceContract,
  writeAccountErasureCheckpoint,
} from './delete-auth-user.mjs'
import {
  applyRequiredCutoverPlan,
  createCutoverBackupManifest,
  writeCutoverCheckpointAtomic,
} from './passauth-required-cutover.mjs'

const targetAuthUserId = 'auth-user-416d3938-bf17-4491-9ba1-5f57e1736823'
const realGit = execFileSync('bash', ['-lc', 'command -v git'], { encoding: 'utf8' }).trim()

function productionDeployArgs(head) {
  return ['scripts/ops/deploy-production.sh', '--confirm-production-head', head]
}

function purgeExpensesSqlite(options) {
  return purgeExpensesSqliteWithDirfd({ ...options, allowTestPathFallback: true })
}

async function withTempSqlite(name, setup, assertions) {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-user-'))
  const sqlitePath = path.join(tmpdir, name)
  const db = new DatabaseSync(sqlitePath)

  try {
    db.exec('pragma foreign_keys = on')
    setup(db)
    db.close()
    await assertions(sqlitePath)
  } finally {
    try {
      db.close()
    } catch {
      // Already closed.
    }
    await rm(tmpdir, { recursive: true, force: true })
  }
}

function scalar(db, sql, params = []) {
  return db.prepare(sql).get(...params).value
}

async function regularFilesBelow(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await regularFilesBelow(entryPath))
    else if (entry.isFile()) files.push(entryPath)
  }
  return files
}

async function rewriteExpensesJournalPayload(journalPath, transform) {
  const envelopeHeaderSize = 256
  const slotHeaderSize = 256
  const contents = await readFile(journalPath)
  const headerTerminator = contents.indexOf(0x0a)
  const envelope = JSON.parse(contents.subarray(0, headerTerminator).toString('utf8'))
  const slots = []
  for (let slotIndex = 0; slotIndex < 2; slotIndex += 1) {
    const offset = envelopeHeaderSize + (slotIndex * envelope.slotSize)
    const slot = contents.subarray(offset, offset + envelope.slotSize)
    const terminator = slot.indexOf(0x0a)
    if (terminator < 0) continue
    const metadata = JSON.parse(slot.subarray(0, terminator).toString('utf8'))
    const payload = slot.subarray(slotHeaderSize, slotHeaderSize + metadata.length)
    if (createHash('sha256').update(payload).digest('hex') !== metadata.sha256) continue
    slots.push({ generation: metadata.generation, payload })
  }
  slots.sort((left, right) => right.generation - left.generation)
  const journal = JSON.parse(slots[0].payload.toString('utf8'))
  const payload = Buffer.from(`${JSON.stringify(transform(journal), null, 2)}\n`)
  assert.ok(payload.length <= envelope.slotSize - slotHeaderSize)
  contents.fill(0, envelopeHeaderSize)
  const metadata = Buffer.from(`${JSON.stringify({
    generation: slots[0].generation + 1,
    length: payload.length,
    sha256: createHash('sha256').update(payload).digest('hex'),
  })}\n`)
  metadata.copy(contents, envelopeHeaderSize)
  payload.copy(contents, envelopeHeaderSize + slotHeaderSize)
  await writeFile(journalPath, contents)
}

function runExpensesPurgeCrashChild({
  authUserId,
  crashPhase,
  fileBackupPath,
  metadataBackupPath,
  sqlitePath,
  storageDir,
}) {
  const workerSource = `
    import { purgeExpensesSqlite } from ${JSON.stringify(new URL('./delete-auth-user.mjs', import.meta.url).href)}
    const [sqlitePath, storageDir, authUserId, metadataBackupPath, fileBackupPath, crashPhase] = process.argv.slice(1)
    purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId,
      apply: true,
      allowTestPathFallback: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ phase }) => {
        if (phase === crashPhase) process.kill(process.pid, 'SIGKILL')
      },
      onQuarantinePhase: ({ phase }) => {
        if (phase === crashPhase) process.kill(process.pid, 'SIGKILL')
      },
    })
  `
  const result = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    workerSource,
    sqlitePath,
    storageDir,
    authUserId,
    metadataBackupPath,
    fileBackupPath,
    crashPhase,
  ], {
    cwd: process.cwd(),
    detached: true,
    stdio: 'ignore',
    timeout: 60_000,
    killSignal: 'SIGKILL',
  })
  if ((result.error || result.signal === 'SIGKILL') && result.pid) {
    try {
      process.kill(-result.pid, 'SIGKILL')
    } catch {
      // The watchdog may already have removed the entire isolated process group.
    }
  }
  assert.equal(
    result.error,
    undefined,
    `Expenses crash child must reach ${crashPhase} before the 60s watchdog: ${result.error?.message ?? 'unknown error'}`,
  )
  return result
}

function runAccountErasureCheckpointCrashChild(options, crashPhase) {
  const workerSource = `
    import { runCli } from ${JSON.stringify(new URL('./delete-auth-user.mjs', import.meta.url).href)}
    const options = JSON.parse(process.argv[1])
    const crashPhase = process.argv[2]
    runCli({
      ...options,
      beforeCheckpointStorageMutation: ({ phase }) => {
        if (phase === crashPhase) process.kill(process.pid, 'SIGKILL')
      },
    })
  `
  const result = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    workerSource,
    JSON.stringify(options),
    crashPhase,
  ], {
    cwd: process.cwd(),
    detached: true,
    stdio: 'ignore',
    timeout: 60_000,
    killSignal: 'SIGKILL',
  })
  if ((result.error || result.signal === 'SIGKILL') && result.pid) {
    try {
      process.kill(-result.pid, 'SIGKILL')
    } catch {
      // The worker may already have removed its isolated process group.
    }
  }
  assert.equal(
    result.error,
    undefined,
    `Checkpoint crash child must reach ${crashPhase} before the 60s watchdog: ${result.error?.message ?? 'unknown error'}`,
  )
  return result
}

function initializeExpensesSchemaFromRuntime(sqlitePath) {
  const workerSource = `
    import { createRepository } from ${JSON.stringify(new URL('../../backend/apps/expenses/server/repository.ts', import.meta.url).href)}
    import { ExpensesFeishuIntegration } from ${JSON.stringify(new URL('../../backend/apps/expenses/server/feishuIntegration.ts', import.meta.url).href)}
    const sqlitePath = process.argv[1]
    const repository = createRepository({ sqlitePath })
    let integration
    try {
      integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'account-erasure-test-secret')
    } finally {
      integration?.close()
      repository.close()
    }
  `
  execFileSync(process.execPath, [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    workerSource,
    sqlitePath,
  ], { cwd: process.cwd(), encoding: 'utf8' })
}

function currentStokaUserReferenceContractFromSchema() {
  const workerSource = `
    import * as schema from ${JSON.stringify(new URL('../../backend/apps/stoka/server/db/schema.ts', import.meta.url).href)}
    import { getTableConfig } from 'drizzle-orm/pg-core'

    const contract = []
    for (const candidate of Object.values(schema)) {
      let table
      try {
        table = getTableConfig(candidate)
      } catch {
        continue
      }
      for (const foreignKey of table.foreignKeys ?? []) {
        const reference = foreignKey.reference()
        if (reference.foreignTable !== schema.users || reference.foreignColumns?.[0] !== schema.users.id) continue
        const column = reference.columns[0]
        contract.push(
          [table.schema ?? 'public', table.name, column.name].join('.') + ':' +
            (column.notNull ? 'NO' : 'YES') + ':' +
            String(foreignKey.onDelete ?? 'no action').toUpperCase(),
        )
      }
    }
    contract.sort()
    process.stdout.write(JSON.stringify(contract))
  `
  return JSON.parse(execFileSync(process.execPath, [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    workerSource,
  ], { cwd: process.cwd(), encoding: 'utf8' }))
}

function createExpensesCoreSchema(db) {
  db.exec(`
    create table expenses_audit_logs (
      id text primary key, actor_auth_user_id text not null, actor_display_name text not null,
      action text not null default '', category_name text, summary text not null, created_at text not null default ''
    );
    create table expenses_rule_backups (
      id text primary key, reason text not null default '', actor_auth_user_id text not null,
      actor_display_name text not null, snapshot_json text not null default '{}', created_at text not null default ''
    );
    create table expenses_settings (
      key text primary key, value_json text not null default '{}', updated_at text not null default '',
      updated_by_auth_user_id text not null
    );
    create table expenses_batches (
      id text primary key, owner_auth_user_id text not null, title text not null default '',
      status text not null default 'draft', created_at text not null default '', updated_at text not null default ''
    );
    create table expenses_batch_items (
      id text primary key, batch_id text not null, kind text not null default 'invoice',
      original_filename text not null default '', stored_path text not null,
      stored_size_bytes integer not null default 0, extracted_text_excerpt text not null default '',
      classification_status text not null default 'matched', sort_order integer not null default 0,
      created_at text not null default '', updated_at text not null default ''
    );
    create table expenses_batch_attachments (
      id text primary key, batch_id text not null, kind text not null default 'taxi-itinerary',
      original_filename text not null default '', stored_path text not null,
      stored_size_bytes integer not null default 0, media_type text not null default '',
      content_sha256 text not null default '', status text not null default 'active',
      created_at text not null default '', updated_at text not null default ''
    );
    create table expenses_exceptions (
      id text primary key, batch_id text not null, batch_item_id text not null default '',
      reason text not null default '', candidates_json text not null default '[]',
      matched_keywords_json text not null default '[]', status text not null default 'open',
      resolved_by text, created_at text not null default ''
    );
    create table expenses_feishu_connections (
      id text primary key, name text not null default '', app_id text not null default '',
      encrypted_app_secret text not null default '', approval_code text not null default '',
      oauth_redirect_url text not null default '', fields_json text not null default '{}',
      updated_at text not null default ''
    );
    create table expenses_feishu_identity_links (
      connection_id text not null, auth_user_id text not null, feishu_user_id text not null,
      feishu_user_name text not null default '', account_option_id text not null default '',
      encrypted_native_account_value text not null default '',
      native_account_source_instance_code text not null default '',
      native_account_sync_pending integer not null default 1,
      admin_managed integer not null default 0, updated_at text not null default '',
      primary key(connection_id, auth_user_id), unique(connection_id, feishu_user_id)
    );
    create table expenses_feishu_connection_drafts (
      auth_user_id text primary key, name text not null default '', app_id text not null default '',
      encrypted_app_secret text not null default '', encrypted_verification_token text not null default '',
      tenant_key text not null default '', approval_code text not null default '',
      oauth_redirect_url text not null default '', enabled integer not null default 1,
      submit_mode text not null default 'review', fields_json text not null default '{}',
      category_options_json text not null default '{}', updated_at text not null default ''
    );
    create table expenses_feishu_connection_drafts_v2 (
      connection_id text not null, auth_user_id text not null, name text not null default '',
      encrypted_app_secret text not null default '', encrypted_verification_token text not null default '',
      updated_at text not null default '', primary key(connection_id, auth_user_id)
    );
    create table expenses_feishu_user_defaults (
      auth_user_id text primary key, connection_id text not null, updated_at text not null default ''
    );
    create table expenses_feishu_receipt_accounts (
      auth_user_id text primary key, encrypted_value text not null, updated_at text not null default ''
    );
    create table expenses_feishu_submissions (
      id text primary key, batch_id text not null, batch_updated_at text not null default '',
      owner_auth_user_id text not null, actor_username text not null default '',
      actor_display_name text not null default '', uuid text not null unique,
      status text not null default 'pending', instance_code text not null default '',
      connection_id text not null default 'primary', connection_revision integer not null default 1,
      connection_name text not null default '',
      error_message text not null default '', audit_status text not null default 'pending',
      created_at text not null default '', updated_at text not null default ''
    );
    create table expenses_feishu_events (
      id text primary key, instance_code text not null unique,
      applicant_feishu_user_id text not null default '', event_status text not null default '',
      status text not null default 'pending', attempts integer not null default 0,
      error_message text not null default '', created_at text not null default '', updated_at text not null default ''
    );
    create table expenses_feishu_events_v2 (
      id text primary key, connection_id text not null, instance_code text not null,
      applicant_feishu_user_id text not null default '', event_status text not null default '',
      status text not null default 'pending', attempts integer not null default 0,
      error_message text not null default '', created_at text not null default '', updated_at text not null default '',
      unique(connection_id, instance_code)
    );
  `)
}

function createPlatformErasureSchema(db) {
  db.exec(`
    create table shared_accounts (
      id text primary key, username text not null unique, display_name text not null default '',
      password_hash text not null, status text not null, is_platform_admin integer not null default 0,
      must_change_password integer not null default 0, created_at text not null default '',
      updated_at text not null default ''
    );
    create table shared_sessions (
      id text primary key, account_id text not null references shared_accounts(id) on delete cascade,
      token_hash text not null unique, created_at text not null default '', last_activity_at text not null default '',
      expires_at text not null default '', revoked_at text
    );
    create table module_grants (
      account_id text not null references shared_accounts(id) on delete cascade,
      module_key text not null, enabled integer not null default 0, created_at text not null default '',
      updated_at text not null default '', primary key(account_id, module_key)
    );
    create table platform_audit_logs (
      id text primary key, actor_account_id text not null, target_account_id text,
      action text not null default '', module_key text, detail_json text not null default '{}',
      created_at text not null default ''
    );
    create table permission_debug_sessions (
      id text primary key, actor_account_id text not null references shared_accounts(id) on delete cascade,
      target_account_id text not null references shared_accounts(id) on delete cascade,
      module_key text not null default '', token_hash text not null unique,
      created_at text not null default '', expires_at text not null default '', revoked_at text
    );
  `)
}

function createFormdeskErasureSchema(db) {
  db.exec(`
    create table users (
      id text primary key, username text not null unique, role text not null default 'user',
      name text not null, phone text not null default '', signature_image text not null default '',
      auth_user_id text unique, password_hash text not null, initial_password_hash text,
      created_at text not null default '', updated_at text not null default ''
    );
    create table user_sessions (
      id text primary key, user_id text not null references users(id) on delete cascade,
      session_token_hash text not null unique, created_at text not null default '',
      expires_at text not null default '', revoked_at text
    );
    create table user_customer_permissions (
      user_id text not null references users(id) on delete cascade, customer_id text not null,
      primary key(user_id, customer_id)
    );
    create table user_permission_overrides (
      user_id text not null references users(id) on delete cascade, permission_key text not null,
      effect text not null default 'allow', primary key(user_id, permission_key)
    );
    create table master_data_visibility_configurations (
      resource_type text not null, record_id text not null, user_ids text not null,
      primary key(resource_type, record_id)
    );
    create table master_data_visibility_audit_logs (
      id text primary key, actor_auth_user_id text not null, actor_username text not null default '',
      actor_display_name text not null default '', resource_type text not null default '',
      record_id text not null default '', old_user_ids text not null, new_user_ids text not null
    );
    create table customer_permission_audit_logs (
      id text primary key, actor_auth_user_id text not null, actor_username text not null default '',
      actor_display_name text not null default '', target_auth_user_id text not null,
      target_user_id text not null references users(id), old_customer_ids text not null default '[]',
      new_customer_ids text not null default '[]', created_at text not null default ''
    );
    create table formdesk_permission_audit_logs (
      id text primary key, action_type text not null default '', actor_auth_user_id text not null,
      actor_username text not null default '', actor_display_name text not null default '',
      target_auth_user_id text not null, target_user_id text not null references users(id),
      old_value text not null default '{}', new_value text not null default '{}',
      created_at text not null default ''
    );
    create table customers (
      id text primary key, name text not null default '', created_by_user_id text not null default ''
    );
    create table signing_presets (
      id text primary key, kind text not null default '', name text not null default '',
      image_data text not null default '', user_id text not null default '',
      created_at text not null default '', updated_at text not null default ''
    );
  `)
}

function createSealErasureSchema(db) {
  db.exec(`
    create table seal_profiles (
      auth_user_id text primary key, username text not null, display_name text not null,
      status text not null default 'active', created_at text not null default '', updated_at text not null default ''
    );
    create table seal_permission_overrides (
      auth_user_id text not null, permission_key text not null,
      primary key(auth_user_id, permission_key)
    );
    create table seal_cases (
      id text primary key, title text not null default '', seal_reason text not null default '',
      status text not null default 'draft', operator_auth_user_id text not null, operator_username text not null,
      operator_display_name text not null, source_file_name text not null default '',
      created_at text not null default '', updated_at text not null default ''
    );
    create table seal_case_grants (
      id text primary key, case_id text not null default '', grantee_auth_user_id text not null,
      can_read integer not null default 1, can_write integer not null default 0,
      created_at text not null default ''
    );
    create virtual table seal_cases_fts using fts5(
      case_id unindexed, title, seal_reason, operator, source_file_name, asset_names, content
    );
    create table seal_asset_versions (
      id text primary key, asset_id text not null default '', kind text not null default '',
      name text not null default '', owner_auth_user_id text not null, image_path text not null default '',
      image_hash text not null default '', width_px integer not null default 0,
      height_px integer not null default 0, enabled integer not null default 1,
      created_at text not null default ''
    );
    create table seal_audit_logs (
      id text primary key, case_id text not null default '', actor_auth_user_id text not null,
      actor_username text not null default '', actor_display_name text not null default '',
      action text not null default '', detail_json text not null default '{}', created_at text not null default ''
    );
    create table seal_feishu_identity_links (
      id text primary key, connection_id text not null, feishu_user_id text not null,
      feishu_user_name text not null default '', auth_user_id text not null
    );
    create table seal_feishu_connections (
      id text primary key, app_secret_ciphertext text not null default '',
      verification_token_ciphertext text not null default '', updated_by_auth_user_id text not null
    );
    create table seal_feishu_connection_drafts (
      auth_user_id text primary key, app_secret_ciphertext text not null default '',
      verification_token_ciphertext text not null default ''
    );
    create table seal_feishu_connection_mappings (
      connection_id text primary key, updated_by_auth_user_id text not null
    );
    create table seal_feishu_approval_batches (
      id text primary key, connection_id text not null, instance_code text not null,
      applicant_feishu_user_id text not null, operator_auth_user_id text not null
    );
    create table seal_feishu_events (
      id text primary key, connection_id text not null, instance_code text not null,
      applicant_feishu_user_id text not null default ''
    );
  `)
}

function createFapiaoErasureSchema(db) {
  db.exec(`
    create table fapiaorule_audit_logs (
      id text primary key, actor_auth_user_id text not null, actor_display_name text not null,
      action text not null default '', category_name text, summary text not null default '',
      created_at text not null default ''
    );
    create table fapiaorule_rule_backups (
      id text primary key, reason text not null default '', actor_auth_user_id text not null,
      actor_display_name text not null, snapshot_json text not null default '{}', created_at text not null default ''
    );
    create table fapiaorule_settings (
      key text primary key, value_json text not null default '{}', updated_at text not null default '',
      updated_by_auth_user_id text not null
    );
    create table fapiaorule_batches (
      id text primary key, owner_auth_user_id text not null, title text not null default '',
      status text not null default 'draft', created_at text not null default '', updated_at text not null default ''
    );
    create table fapiaorule_batch_items (
      id text primary key, batch_id text not null references fapiaorule_batches(id),
      kind text not null default 'invoice', original_filename text not null default '', stored_path text not null,
      extracted_text_excerpt text not null default '', classification_category text,
      classification_status text not null default 'auto', paired_item_id text,
      sort_order integer not null default 0, created_at text not null default '', updated_at text not null default ''
    );
    create table fapiaorule_exceptions (
      id text primary key, batch_id text not null references fapiaorule_batches(id),
      batch_item_id text not null default '', reason text not null default '', candidates_json text not null default '[]',
      matched_keywords_json text not null default '[]', status text not null default 'open',
      resolved_category text, apply_as_default integer, resolved_by text, resolved_at text,
      created_at text not null default ''
    );
  `)
}

function createMinimalAccountErasureFixture(paths) {
  const platform = new DatabaseSync(paths.platform)
  const formdesk = new DatabaseSync(paths.formdesk)
  const seal = new DatabaseSync(paths.seal)
  const fapiaorule = new DatabaseSync(paths.fapiaorule)
  const expenses = new DatabaseSync(paths.expenses)
  try {
    createPlatformErasureSchema(platform)
    createFormdeskErasureSchema(formdesk)
    createSealErasureSchema(seal)
    createFapiaoErasureSchema(fapiaorule)
    createExpensesCoreSchema(expenses)
    platform.prepare(`insert into shared_accounts(
      id, username, display_name, password_hash, status, updated_at
    ) values (?, 'target', 'Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
    formdesk.prepare(`insert into users(
      id, username, name, auth_user_id, password_hash
    ) values ('form-target', 'target', 'Target', ?, 'hash')`).run(targetAuthUserId)
    seal.prepare(
      `insert into seal_profiles(auth_user_id, username, display_name)
       values (?, 'target', 'Target')`,
    ).run(targetAuthUserId)
  } finally {
    platform.close()
    formdesk.close()
    seal.close()
    fapiaorule.close()
    expenses.close()
  }
}

function shellSingleQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function deployTestEnv({ binDir, committedDeploy, keyPath, nginxPath, tmpdir, overrides = {} }) {
  return {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
    TRADA_DEPLOY_ENV_FILE: path.join(tmpdir, 'missing.env'),
    TRADA_DEPLOY_SSH_KEY: keyPath,
    TRADA_DEPLOY_REMOTE: 'deploy@example.invalid',
    TRADA_DEPLOY_REMOTE_ROOT: '/opt/trada',
    TRADA_DEPLOY_SSH_PORT: '22',
    TRADA_DEPLOY_NGINX_CONFIG: nginxPath,
    TRADA_PASSAUTH_WEB_ROOT: '/var/www/passauth',
    TRADA_SELECTOR_WEB_ROOT: '/var/www/trada',
    TRADA_FORMDESK_WEB_ROOT: '/var/www/formdesk',
    TRADA_SEAL_WEB_ROOT: '/var/www/seal',
    TRADA_FAPIAORULE_WEB_ROOT: '/var/www/fapiaorule',
    TRADA_EXPENSES_WEB_ROOT: '/var/www/expenses',
    TRADA_RICHER_WEB_ROOT: '/var/www/richer',
    TRADA_PASSAUTH_ENV_FILE: '/etc/passauth/passauth.env',
    TRADA_PASSAUTH_DATA_DIR: '/var/lib/passauth',
    TRADA_FORMDESK_SQLITE_PATH: '/var/lib/formdesk/formdesk.sqlite',
    TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: '/etc/formdesk/auth-bridge.env',
    TRADA_FORMDESK_DATA_DIR: '/var/lib/formdesk',
    TRADA_SEAL_SQLITE_PATH: '/var/lib/seal/seal.sqlite',
    TRADA_SEAL_STORAGE_DIR: '/var/lib/seal/uploads',
    TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: '/etc/seal/auth-bridge.env',
    TRADA_FAPIAORULE_SQLITE_PATH: '/var/lib/fapiaorule/fapiaorule.sqlite',
    TRADA_EXPENSES_SQLITE_PATH: '/var/lib/expenses/expenses.sqlite',
    TRADA_EXPENSES_STORAGE_DIR: '/var/lib/expenses/uploads',
    TRADA_EXPENSES_ENV_FILE: '/etc/expenses/expenses.env',
    TRADA_RICHER_ENV_FILE: '/etc/richer/richer.env',
    TRADA_RICHER_STORAGE_DIR: '/var/lib/richer/storage',
    TRADA_RICHER_BACKUP_DIR: '/var/lib/richer/backups',
    TRADA_NGINX_SITE: '/etc/nginx/sites-available/trada',
    TRADA_PUBLIC_ORIGIN: 'https://public.example.invalid',
    TRADA_HEALTH_ATTEMPTS: '1',
    TRADA_TEST_DEPLOY_REPO: committedDeploy.repository,
    TRADA_TEST_REAL_GIT: realGit,
    ...overrides,
  }
}

async function writeCommittedDeployGitFixture(binDir) {
  const repository = path.join(path.dirname(binDir), 'deploy-repository')
  await mkdir(path.join(repository, 'scripts', 'ops'), { recursive: true })
  await mkdir(path.join(repository, 'docs', 'ops'), { recursive: true })
  await Promise.all([
    readFile('package.json').then((contents) => writeFile(path.join(repository, 'package.json'), contents)),
    readFile(new URL('./deploy-production.sh', import.meta.url)).then((contents) => (
      writeFile(path.join(repository, 'scripts', 'ops', 'deploy-production.sh'), contents)
    )),
    readFile(new URL('./deploy-production-remote.sh', import.meta.url)).then((contents) => (
      writeFile(path.join(repository, 'scripts', 'ops', 'deploy-production-remote.sh'), contents)
    )),
    writeFile(path.join(repository, 'docs', 'ops', 'fixture.md'), 'committed deploy fixture\n'),
  ])
  for (const args of [
    ['init', '--quiet'],
    ['add', '.'],
    ['-c', 'user.name=Trada Test', '-c', 'user.email=trada-test@example.invalid', 'commit', '--quiet', '-m', 'deploy fixture'],
  ]) {
    const result = spawnSync(realGit, args, { cwd: repository, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
  }
  const head = execFileSync(realGit, ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim()

  await writeFile(path.join(binDir, 'git'), `#!/usr/bin/env bash
set -euo pipefail
exec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"
`)
  await chmod(path.join(binDir, 'git'), 0o755)
  return { head, repository }
}

async function writeValidCutoverArtifacts(tmpdir) {
  const passauthPath = path.join(tmpdir, 'passauth.sqlite')
  const formdeskPath = path.join(tmpdir, 'formdesk.sqlite')
  const stokaPath = path.join(tmpdir, 'stoka.sql')
  const passauth = new DatabaseSync(passauthPath)
  const formdesk = new DatabaseSync(formdeskPath)

  try {
    passauth.exec('create table shared_accounts (id text primary key, username text not null)')
    formdesk.exec('create table users (id text primary key, username text not null)')
  } finally {
    passauth.close()
    formdesk.close()
  }

  const stokaTables = ['users', 'customers', 'products', 'warehouses', 'inventories', 'shipments', 'actual_pickups']
  const stokaTableBlocks = stokaTables.map((table) => `CREATE TABLE public.${table} (
    id text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    status text NOT NULL
);
COPY public.${table} (id, created_at, status) FROM stdin;
${table.toUpperCase()}-1\t2026-07-10 00:00:00+00\tactive
\\.
`).join('\n')
  await writeFile(
    stokaPath,
    `-- PostgreSQL database dump
-- Dumped from database version 16.4
-- Dumped by pg_dump version 16.4
SET statement_timeout = 0;
${stokaTableBlocks}
-- PostgreSQL database dump complete
`,
  )

  return { formdeskPath, passauthPath, stokaPath }
}

test('purges PassAuth account records while retaining pseudonymized audit rows', async () => {
  await withTempSqlite('platform.sqlite', (db) => {
    createPlatformErasureSchema(db)
    db.prepare(
      `insert into shared_accounts (
        id, username, display_name, password_hash, status, is_platform_admin,
        must_change_password, created_at, updated_at
      ) values (?, ?, ?, ?, 'active', 0, 0, '2026-06-11T00:00:00.000Z', '2026-06-11T00:00:00.000Z')`,
    ).run(targetAuthUserId, 'target', 'Target', 'hash')
    db.prepare(
      `insert into shared_accounts (
        id, username, display_name, password_hash, status, is_platform_admin,
        must_change_password, created_at, updated_at
      ) values (?, ?, ?, ?, 'active', 0, 0, '2026-06-11T00:00:00.000Z', '2026-06-11T00:00:00.000Z')`,
    ).run('auth-user-keep', 'keep', 'Keep', 'hash')
    db.prepare(
      `insert into shared_sessions (
        id, account_id, token_hash, created_at, last_activity_at, expires_at
      ) values ('session-target', ?, 'token-target', 'now', 'now', 'later')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into module_grants (account_id, module_key, enabled, created_at, updated_at)
       values (?, 'formdesk', 1, 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into permission_debug_sessions (
        id, actor_account_id, target_account_id, module_key, token_hash, created_at, expires_at
      ) values ('debug-target', 'auth-user-keep', ?, 'formdesk', 'debug-token', 'now', 'later')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into platform_audit_logs (
        id, actor_account_id, target_account_id, action, detail_json, created_at
      ) values ('audit-target', 'auth-user-keep', ?, 'status_update', '{}', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into platform_audit_logs (
        id, actor_account_id, target_account_id, action, detail_json, created_at
      ) values ('audit-detail', 'auth-user-keep', null, 'login_success', ?, 'now')`,
    ).run(JSON.stringify({ authUserId: targetAuthUserId }))
    db.prepare(
      `insert into platform_audit_logs (
        id, actor_account_id, target_account_id, action, detail_json, created_at
      ) values ('audit-keep', 'auth-user-keep', null, 'login_success', '{}', 'now')`,
    ).run()
  }, async (sqlitePath) => {
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'platform-initial.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const summary = purgePlatformSqlite({
      sqlitePath,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
    })
    const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)

    assert.equal(summary.sharedAccounts, 1)
    assert.equal(summary.platformAuditLogs, 2)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from shared_accounts where id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from shared_sessions where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from module_grants where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from permission_debug_sessions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from platform_audit_logs'), 3)
      assert.equal(scalar(db, 'select count(*) as value from platform_audit_logs where target_account_id = ?', [pseudonym]), 1)
      assert.equal(
        scalar(db, 'select count(*) as value from platform_audit_logs where detail_json like ?', [`%${pseudonym}%`]),
        1,
      )
      assert.equal(
        scalar(db, 'select count(*) as value from platform_audit_logs where detail_json like ?', [`%${targetAuthUserId}%`]),
        0,
      )
      assert.equal(scalar(db, 'select count(*) as value from shared_accounts where id = ?', ['auth-user-keep']), 1)
    } finally {
      db.close()
    }
  })
})

test('freezes the PassAuth account and revokes sessions before deletion backups', async () => {
  await withTempSqlite('platform.sqlite', (db) => {
    db.exec(`
      create table shared_accounts (
        id text primary key,
        status text not null,
        updated_at text not null
      );
      create table shared_sessions (
        id text primary key,
        account_id text not null,
        revoked_at text
      );
    `)
    db.prepare(
      "insert into shared_accounts values (?, 'active', '2026-07-14T00:00:00.000Z')",
    ).run(targetAuthUserId)
    db.prepare("insert into shared_sessions values ('session-target', ?, null)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    assert.deepEqual(
      freezePlatformAccountForDeletion({ sqlitePath, authUserId: targetAuthUserId }),
      { sharedAccounts: 1, previousStatus: 'active', revokedSessions: 1 },
    )

    const backupPath = path.join(path.dirname(sqlitePath), 'platform-backup.sqlite')
    backupSqliteDatabase(sqlitePath, backupPath)
    const backup = new DatabaseSync(backupPath, { readOnly: true })
    try {
      assert.equal(
        backup.prepare('select status from shared_accounts where id = ?').get(targetAuthUserId).status,
        'disabled',
      )
      assert.notEqual(
        backup.prepare('select revoked_at from shared_sessions where account_id = ?').get(targetAuthUserId).revoked_at,
        null,
      )
    } finally {
      backup.close()
    }
  })
})

test('apply freezes PassAuth before backup and succeeds when a referenced Fapiao file is already missing', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-ordering-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
  }

  try {
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const fapiaorule = new DatabaseSync(paths.fapiaorule)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)
      createFapiaoErasureSchema(fapiaorule)
      platform.prepare(`insert into shared_accounts (
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'target', 'Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
      platform.prepare(`insert into shared_sessions (
        id, account_id, token_hash, revoked_at
      ) values ('session-target', ?, 'token-target', null)`).run(targetAuthUserId)
      fapiaorule.prepare(
        "insert into fapiaorule_batches (id, owner_auth_user_id) values ('batch-missing', ?)",
      ).run(targetAuthUserId)
      fapiaorule.prepare(
        "insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-missing', 'batch-missing', ?)",
      ).run(path.join(tmpdir, 'uploads', 'batch-missing', 'missing.pdf'))
      createExpensesCoreSchema(expenses)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      fapiaorule.close()
      expenses.close()
    }

    const result = runCli({
      mode: 'apply',
      authUserId: targetAuthUserId,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule,
      fapiaoruleStorageDir: path.join(tmpdir, 'uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
      backupDir: path.join(tmpdir, 'backups'),
      stokaMode: 'none',
    })
    assert.deepEqual(result.freeze, {
      sharedAccounts: 1,
      previousStatus: 'active',
      revokedSessions: 1,
    })
    assert.equal(result.backups.artifacts.fapiaoruleFiles, null)
    assert.deepEqual(result.fapiaorule, {
      auditLogs: 0,
      ruleBackups: 0,
      settings: 0,
      batches: 1,
      batchItems: 1,
      batchFiles: 1,
      removableBatchFiles: 0,
      skippedBatchFiles: 1,
      unsafeBatchFiles: 0,
      exceptions: 0,
      warnings: [],
    })

    const platformBackup = new DatabaseSync(result.backups.artifacts.platform.path, { readOnly: true })
    try {
      assert.equal(
        platformBackup.prepare('select status from shared_accounts where id = ?').get(targetAuthUserId).status,
        'disabled',
      )
      assert.notEqual(
        platformBackup.prepare('select revoked_at from shared_sessions where account_id = ?').get(targetAuthUserId).revoked_at,
        null,
      )
    } finally {
      platformBackup.close()
    }

    const livePlatform = new DatabaseSync(paths.platform, { readOnly: true })
    const liveFapiaorule = new DatabaseSync(paths.fapiaorule, { readOnly: true })
    try {
      assert.equal(scalar(livePlatform, 'select count(*) as value from shared_accounts'), 0)
      assert.equal(scalar(liveFapiaorule, 'select count(*) as value from fapiaorule_batches'), 0)
      assert.equal(scalar(liveFapiaorule, 'select count(*) as value from fapiaorule_batch_items'), 0)
    } finally {
      livePlatform.close()
      liveFapiaorule.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('purges FormDesk local profile records while preserving business customers and audit trail', async () => {
  await withTempSqlite('formdesk.sqlite', (db) => {
    createFormdeskErasureSchema(db)
    db.prepare(
      `insert into users (
        id, username, role, name, auth_user_id, password_hash, created_at, updated_at
      ) values ('form-user-target', 'target', 'user', 'Target', ?, 'hash', 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into users (
        id, username, role, name, auth_user_id, password_hash, created_at, updated_at
      ) values ('form-user-keep', 'keep', 'user', 'Keep', 'auth-user-keep', 'hash', 'now', 'now')`,
    ).run()
    db.prepare("insert into customers (id, name, created_by_user_id) values ('customer-1', 'Customer', 'form-user-target')").run()
    db.prepare("insert into user_customer_permissions (user_id, customer_id) values ('form-user-target', 'customer-1')").run()
    db.prepare(
      "insert into user_permission_overrides (user_id, permission_key) values ('form-user-target', 'document.write')",
    ).run()
    db.prepare(
      `insert into master_data_visibility_configurations(resource_type, record_id, user_ids)
       values ('products', 'product-mixed', ?), ('products', 'product-target-only', ?)`,
    ).run(
      JSON.stringify(['form-user-target', 'form-user-keep']),
      JSON.stringify(['form-user-target']),
    )
    db.prepare(
      `insert into master_data_visibility_audit_logs(
        id, actor_auth_user_id, actor_username, actor_display_name,
        resource_type, record_id, old_user_ids, new_user_ids
      ) values ('visibility-audit', ?, 'target', 'Target', 'products', 'product-mixed', ?, ?)`,
    ).run(
      targetAuthUserId,
      JSON.stringify(['form-user-target']),
      JSON.stringify(['form-user-target', 'form-user-keep']),
    )
    db.prepare(
      `insert into user_sessions (id, user_id, session_token_hash, created_at, expires_at)
       values ('session-1', 'form-user-target', 'token', 'now', 'later')`,
    ).run()
    db.prepare(
      `insert into customer_permission_audit_logs (
        id, actor_auth_user_id, actor_username, actor_display_name,
        target_auth_user_id, target_user_id,
        old_customer_ids, new_customer_ids, created_at
      ) values ('audit-1', ?, 'target', 'Target', ?, 'form-user-target', '[]', '["customer-1"]', 'now')`,
    ).run(targetAuthUserId, targetAuthUserId)
    db.prepare(
      `insert into formdesk_permission_audit_logs (
        id, actor_auth_user_id, actor_username, actor_display_name,
        target_auth_user_id, target_user_id
      ) values ('permission-audit-1', ?, 'target', 'Target', ?, 'form-user-target')`,
    ).run(targetAuthUserId, targetAuthUserId)
    db.prepare(
      `insert into signing_presets (id, kind, name, image_data, user_id, created_at, updated_at)
       values ('signature-1', 'signature', 'Target Sign', 'data', 'form-user-target', 'now', 'now')`,
    ).run()
  }, async (sqlitePath) => {
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'formdesk-initial.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const summary = purgeFormdeskSqlite({
      sqlitePath,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
    })
    const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)

    assert.equal(summary.users, 1)
    assert.equal(summary.customerPermissionAuditLogs, 1)
    assert.equal(summary.formdeskPermissionAuditLogs, 1)
    assert.equal(summary.userPermissionOverrides, 1)
    assert.equal(summary.masterDataVisibilityConfigurations, 2)
    assert.equal(summary.masterDataVisibilityAuditLogs, 1)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from user_sessions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from user_customer_permissions'), 0)
      assert.equal(scalar(db, 'select count(*) as value from user_permission_overrides'), 0)
      assert.equal(scalar(db, 'select count(*) as value from customer_permission_audit_logs'), 1)
      assert.equal(
        scalar(db, 'select count(*) as value from customer_permission_audit_logs where actor_auth_user_id = ?', [pseudonym]),
        1,
      )
      assert.equal(
        scalar(db, 'select count(*) as value from customer_permission_audit_logs where target_auth_user_id = ?', [pseudonym]),
        1,
      )
      assert.equal(scalar(db, 'select count(*) as value from signing_presets'), 0)
      assert.equal(scalar(db, "select count(*) as value from customers where id = 'customer-1' and created_by_user_id = ''"), 1)
      assert.equal(scalar(db, "select count(*) as value from users where id = 'form-user-keep'"), 1)
      assert.equal(scalar(db, "select count(*) as value from users where id like 'deleted-user-%'"), 1)
      assert.equal(scalar(db, "select count(*) as value from users where id like 'deleted-user-%' and role = 'deleted'"), 1)
      const deletedUserId = db.prepare("select id from users where id like 'deleted-user-%'").get().id
      assert.equal(
        db.prepare(
          `select user_ids from master_data_visibility_configurations
           where resource_type = 'products' and record_id = 'product-mixed'`,
        ).get().user_ids,
        JSON.stringify(['form-user-keep']),
      )
      assert.equal(
        db.prepare(
          `select user_ids from master_data_visibility_configurations
           where resource_type = 'products' and record_id = 'product-target-only'`,
        ).get().user_ids,
        '[]',
      )
      assert.deepEqual(
        { ...db.prepare(
          `select actor_auth_user_id, actor_username, actor_display_name,
                  old_user_ids, new_user_ids
           from master_data_visibility_audit_logs where id = 'visibility-audit'`,
        ).get() },
        {
          actor_auth_user_id: pseudonym,
          actor_username: '',
          actor_display_name: '已删除账号',
          old_user_ids: JSON.stringify([deletedUserId]),
          new_user_ids: JSON.stringify([deletedUserId, 'form-user-keep']),
        },
      )
      for (const table of ['customer_permission_audit_logs', 'formdesk_permission_audit_logs']) {
        const audit = db.prepare(
          `select actor_auth_user_id, actor_username, actor_display_name,
                  target_auth_user_id, target_user_id from ${table}`,
        ).get()
        assert.deepEqual({ ...audit }, {
          actor_auth_user_id: pseudonym,
          actor_username: '',
          actor_display_name: '已删除账号',
          target_auth_user_id: pseudonym,
          target_user_id: deletedUserId,
        })
      }
    } finally {
      db.close()
    }
  })
})

test('purges Fapiao-owned batches and files, pseudonymizes retained exception identities, and reports dry-run counts', async () => {
  await withTempSqlite('fapiaorule.sqlite', (db) => {
    createFapiaoErasureSchema(db)
    db.prepare(
      `insert into fapiaorule_audit_logs (
        id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at
      ) values ('audit-target', ?, 'Target User', 'category_saved', '费用', '保存规则分类：费用', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into fapiaorule_audit_logs (
        id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at
      ) values ('audit-keep', 'auth-user-keep', 'Keep User', 'category_saved', '交通', '保存规则分类：交通', 'now')`,
    ).run()
    db.prepare(
      `insert into fapiaorule_rule_backups (
        id, actor_auth_user_id, actor_display_name
      ) values ('rule-backup-target', ?, 'Target User')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into fapiaorule_settings (key, updated_by_auth_user_id)
       values ('pdf-settings', ?)`,
    ).run(targetAuthUserId)
  }, async (sqlitePath) => {
    const directory = path.dirname(sqlitePath)
    const storageDir = path.join(directory, 'uploads')
    const targetBatchDir = path.join(storageDir, 'batch-target')
    const outsideDir = path.join(directory, 'outside')
    const safePath = path.join(targetBatchDir, 'safe.pdf')
    const outsidePath = path.join(outsideDir, 'outside.pdf')
    const symlinkedOutsidePath = path.join(storageDir, 'linked', 'linked-outside.pdf')
    await Promise.all([mkdir(targetBatchDir, { recursive: true }), mkdir(outsideDir, { recursive: true })])
    await Promise.all([writeFile(safePath, 'safe'), writeFile(outsidePath, 'outside'), writeFile(path.join(outsideDir, 'linked-outside.pdf'), 'linked')])
    await symlink(outsideDir, path.join(storageDir, 'linked'))

    const setup = new DatabaseSync(sqlitePath)
    try {
      setup.prepare("insert into fapiaorule_batches values ('batch-target', ?, 'Target', 'draft', 'now', 'now')").run(targetAuthUserId)
      setup.prepare("insert into fapiaorule_batches values ('batch-keep', 'auth-user-keep', 'Keep', 'draft', 'now', 'now')").run()
      const insertItem = setup.prepare(`insert into fapiaorule_batch_items (
        id, batch_id, kind, original_filename, stored_path, extracted_text_excerpt,
        classification_category, classification_status, paired_item_id, sort_order, created_at, updated_at
      ) values (?, ?, 'invoice', 'invoice.pdf', ?, '', null, 'auto', null, 0, 'now', 'now')`)
      insertItem.run('item-safe', 'batch-target', safePath)
      insertItem.run('item-outside', 'batch-target', outsidePath)
      insertItem.run('item-symlinked-outside', 'batch-target', symlinkedOutsidePath)
      insertItem.run('item-keep', 'batch-keep', path.join(storageDir, 'batch-keep', 'keep.pdf'))
      const insertException = setup.prepare(`insert into fapiaorule_exceptions (
        id, batch_id, batch_item_id, reason, candidates_json, matched_keywords_json,
        status, resolved_by, created_at
      ) values (?, ?, ?, 'reason', '[]', '[]', 'resolved', ?, 'now')`)
      insertException.run('exception-target', 'batch-target', 'item-safe', targetAuthUserId)
      insertException.run('exception-keep', 'batch-keep', 'item-keep', targetAuthUserId)
    } finally {
      setup.close()
    }

    const dryRun = purgeFapiaoSqlite({ sqlitePath, storageDir, authUserId: targetAuthUserId, apply: false })
    assert.deepEqual(dryRun, {
      auditLogs: 1,
      ruleBackups: 1,
      settings: 1,
      batches: 1,
      batchItems: 3,
      batchFiles: 3,
      removableBatchFiles: 1,
      skippedBatchFiles: 2,
      unsafeBatchFiles: 2,
      exceptions: 2,
    })
    const unsafeMetadataBackupPath = path.join(directory, 'fapiaorule-unsafe-metadata.sqlite')
    backupSqliteDatabase(sqlitePath, unsafeMetadataBackupPath)
    assert.throws(
      () => purgeFapiaoSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath: unsafeMetadataBackupPath,
      }),
      /Refusing Fapiao deletion.*--fapiaorule-storage-dir/s,
    )
    assert.equal((await readFile(safePath, 'utf8')), 'safe')

    const setupForSafePurge = new DatabaseSync(sqlitePath)
    try {
      setupForSafePurge.prepare("delete from fapiaorule_batch_items where id in ('item-outside', 'item-symlinked-outside')").run()
    } finally {
      setupForSafePurge.close()
    }
    const metadataBackupPath = path.join(directory, 'fapiaorule-metadata.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const backupPath = path.join(directory, 'fapiaorule-files.sqlite')
    backupFapiaoBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath,
    })
    assert.deepEqual(
      purgeFapiaoSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath: backupPath,
      }),
      {
        auditLogs: 1,
        ruleBackups: 1,
        settings: 1,
        batches: 1,
        batchItems: 1,
        batchFiles: 1,
        removableBatchFiles: 1,
        skippedBatchFiles: 0,
        unsafeBatchFiles: 0,
        exceptions: 2,
        warnings: [],
      },
    )

    await assert.rejects(stat(safePath), /ENOENT/)
    assert.equal((await readFile(outsidePath, 'utf8')), 'outside')
    assert.equal((await readFile(path.join(outsideDir, 'linked-outside.pdf'), 'utf8')), 'linked')

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.deepEqual(
        { ...db.prepare('select actor_auth_user_id, actor_display_name from fapiaorule_audit_logs where id = ?').get('audit-target') },
        { actor_auth_user_id: pseudonymizedAuthUserId(targetAuthUserId), actor_display_name: '已删除账号' },
      )
      assert.equal(scalar(db, 'select count(*) as value from fapiaorule_audit_logs where actor_auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(
        scalar(db, 'select count(*) as value from fapiaorule_rule_backups where actor_auth_user_id = ?', [pseudonymizedAuthUserId(targetAuthUserId)]),
        1,
      )
      assert.equal(
        scalar(db, 'select count(*) as value from fapiaorule_settings where updated_by_auth_user_id = ?', [pseudonymizedAuthUserId(targetAuthUserId)]),
        1,
      )
      assert.equal(scalar(db, "select count(*) as value from fapiaorule_batches where id = 'batch-target'"), 0)
      assert.equal(scalar(db, "select count(*) as value from fapiaorule_batch_items where batch_id = 'batch-target'"), 0)
      assert.equal(scalar(db, "select count(*) as value from fapiaorule_exceptions where batch_id = 'batch-target'"), 0)
      assert.equal(
        scalar(db, "select count(*) as value from fapiaorule_exceptions where id = 'exception-keep' and resolved_by = ?", [pseudonymizedAuthUserId(targetAuthUserId)]),
        1,
      )
      assert.deepEqual(
        { ...db.prepare('select actor_auth_user_id, actor_display_name from fapiaorule_audit_logs where id = ?').get('audit-keep') },
        { actor_auth_user_id: 'auth-user-keep', actor_display_name: 'Keep User' },
      )
    } finally {
      db.close()
    }
  })
})

test('accepts a dedicated Fapiao SQLite path for account-deletion dry runs', () => {
  const options = parseArgs([
    'dry-run',
    '--auth-user-id', targetAuthUserId,
    '--fapiaorule-sqlite', '/private/fapiaorule.sqlite',
    '--skip-stoka',
  ])
  assert.equal(options.fapiaoruleSqlite, '/private/fapiaorule.sqlite')
  assert.equal(options.fapiaoruleStorageDir, '/private/uploads')
  assert.equal(options.stokaMode, 'none')

  const customStorage = parseArgs([
    'dry-run',
    '--auth-user-id', targetAuthUserId,
    '--fapiaorule-sqlite', '/private/fapiaorule.sqlite',
    '--fapiaorule-storage-dir', '/mnt/fapiaorule-files',
    '--skip-stoka',
  ])
  assert.equal(customStorage.fapiaoruleStorageDir, '/mnt/fapiaorule-files')

  const expenses = parseArgs([
    'dry-run',
    '--auth-user-id', targetAuthUserId,
    '--expenses-sqlite', '/private/expenses.sqlite',
    '--skip-stoka',
  ])
  assert.equal(expenses.expensesSqlite, '/private/expenses.sqlite')
  assert.equal(expenses.expensesStorageDir, '/private/uploads')

  const calculator = parseArgs([
    'dry-run',
    '--auth-user-id', targetAuthUserId,
    '--calculator-sqlite', '/private/calculator.sqlite',
    '--skip-stoka',
  ])
  assert.equal(calculator.calculatorSqlite, '/private/calculator.sqlite')
})

test('Calculator account erasure deletes only the target owner after a verified backup', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-calculator-'))
  const sqlitePath = path.join(tmpdir, 'calculator.sqlite')
  const backupPath = path.join(tmpdir, 'calculator-backup.sqlite')
  const db = new DatabaseSync(sqlitePath)
  try {
    db.exec(`create table calculator_saved_calculations (
      id text primary key, owner_auth_user_id text not null, name text not null,
      input_json text not null, result_json text not null, created_at text not null, updated_at text not null
    )`)
    const insert = db.prepare('insert into calculator_saved_calculations values (?, ?, ?, ?, ?, ?, ?)')
    insert.run('target', targetAuthUserId, 'Target', '{}', '{}', 'now', 'now')
    insert.run('keep', 'auth-user-keep', 'Keep', '{}', '{}', 'now', 'now')
    db.close()

    backupSqliteDatabase(sqlitePath, backupPath, {
      databaseIdentity: 'calculator', requiredTable: 'calculator_saved_calculations',
    })
    assert.deepEqual(
      purgeCalculatorSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true, metadataBackupPath: backupPath }),
      { skipped: false, savedCalculations: 1 },
    )
    const verified = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.deepEqual(
        verified.prepare('select id, owner_auth_user_id from calculator_saved_calculations order by id').all().map((row) => ({ ...row })),
        [{ id: 'keep', owner_auth_user_id: 'auth-user-keep' }],
      )
    } finally {
      verified.close()
    }
    assert.deepEqual(
      purgeCalculatorSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: true, metadataBackupPath: backupPath }),
      { skipped: false, savedCalculations: 0 },
    )
  } finally {
    try { db.close() } catch { /* already closed */ }
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses dry-run refuses a missing database without creating an empty SQLite file', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-missing-db-'))
  const sqlitePath = path.join(tmpdir, 'missing.sqlite')

  try {
    assert.throws(
      () => purgeExpensesSqlite({ sqlitePath, authUserId: targetAuthUserId }),
      /Expenses database.*exist|missing.*Expenses database|ENOENT/i,
    )
    await assert.rejects(stat(sqlitePath), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('treats fully removed Fapiao data as retired and rejects partial remnants', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-retired-fapiao-'))
  const sqlitePath = path.join(tmpdir, 'fapiaorule.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const options = { fapiaoruleSqlite: sqlitePath, fapiaoruleStorageDir: storageDir }

  try {
    assert.deepEqual(inspectFapiaoRetirementState(options), { retired: true, skipped: true })

    const db = new DatabaseSync(sqlitePath)
    db.close()
    assert.deepEqual(inspectFapiaoRetirementState(options), { retired: false, skipped: false })

    await rm(sqlitePath)
    await mkdir(storageDir)
    assert.throws(() => inspectFapiaoRetirementState(options), /data is incomplete/i)

    await rm(storageDir, { recursive: true })
    for (const suffix of ['-wal', '-shm', '-journal']) {
      await writeFile(`${sqlitePath}${suffix}`, 'retired invoice residue')
      assert.throws(() => inspectFapiaoRetirementState(options), /data is incomplete/i)
      await rm(`${sqlitePath}${suffix}`)
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('account deletion dry-run and apply remain available after Fapiao data is permanently retired', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-retired-fapiao-cli-'))
  const paths = Object.fromEntries(['platform', 'formdesk', 'seal', 'expenses'].map((key) => [
    key,
    path.join(tmpdir, `${key}.sqlite`),
  ]))
  const expensesStorageDir = path.join(tmpdir, 'expenses-uploads')

  try {
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)
      createExpensesCoreSchema(expenses)
      platform.prepare(`insert into shared_accounts (
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'retired-fapiao-target', 'Retired Fapiao Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      expenses.close()
    }
    await mkdir(expensesStorageDir)

    const result = runCli({
      mode: 'dry-run',
      authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: path.join(tmpdir, 'missing-fapiaorule.sqlite'),
      fapiaoruleStorageDir: path.join(tmpdir, 'missing-fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir,
      backupDir: path.join(tmpdir, 'backups'),
      stokaMode: 'none',
    })

    assert.deepEqual(result.fapiaorule, { retired: true, skipped: true })
    assert.equal(result.expenses.batches, 0)

    const applied = runCli({
      mode: 'apply',
      authUserId: targetAuthUserId,
      confirmation: '完全删除',
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: path.join(tmpdir, 'missing-fapiaorule.sqlite'),
      fapiaoruleStorageDir: path.join(tmpdir, 'missing-fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir,
      backupDir: path.join(tmpdir, 'backups'),
      stokaMode: 'none',
    })
    assert.deepEqual(applied.fapiaorule, { retired: true, skipped: true })
    assert.equal(applied.backups.artifacts.fapiaorule, undefined)
    assert.equal(applied.backups.artifacts.fapiaoruleFiles, null)
    assert.doesNotMatch(await readFile(applied.backups.manifestPath, 'utf8'), /fapiaorule/)
    assert.equal(applied.expenses.batches, 0)
    const checkpoint = JSON.parse(await readFile(
      path.join(tmpdir, 'backups', 'delete-auth-user-checkpoint.json'),
      'utf8',
    ))
    assert.equal(checkpoint.targetFingerprints.fapiaorule, null)
    assert.equal(checkpoint.phases.fapiaorule, true)
    assert.deepEqual(checkpoint.results.fapiaorule, { retired: true, skipped: true })
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses dry-run and apply refuse a SQLite database symbolic link', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-symlink-db-'))
  const realPath = path.join(tmpdir, 'expenses.sqlite')
  const linkedPath = path.join(tmpdir, 'expenses-linked.sqlite')
  const db = new DatabaseSync(realPath)

  try {
    createExpensesCoreSchema(db)
    db.close()
    await symlink(realPath, linkedPath)

    for (const apply of [false, true]) {
      assert.throws(
        () => purgeExpensesSqlite({
          sqlitePath: linkedPath,
          authUserId: targetAuthUserId,
          apply,
        }),
        /Expenses database.*symbolic link|existing regular file/i,
      )
    }
  } finally {
    try {
      db.close()
    } catch {
      // Already closed.
    }
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses erasure schema gate executes against the production repository and Feishu schema', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-real-schema-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const metadataBackupPath = path.join(tmpdir, 'expenses-backup.sqlite')

  try {
    initializeExpensesSchemaFromRuntime(sqlitePath)
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(`insert into expenses_feishu_identity_links (
        connection_id, auth_user_id, feishu_user_id, feishu_user_name, updated_at
      ) values ('primary', ?, 'feishu-real-schema-target', 'Target', '2026-07-21T00:00:00.000Z')`).run(targetAuthUserId)
      db.prepare(`insert into expenses_feishu_receipt_accounts (
        auth_user_id, encrypted_value, updated_at
      ) values (?, 'receipt-cipher-real-schema', '2026-07-21T00:00:00.000Z')`).run(targetAuthUserId)
    } finally {
      db.close()
    }

    const dryRun = purgeExpensesSqlite({ sqlitePath, authUserId: targetAuthUserId })
    assert.equal(dryRun.feishuIdentityLinks, 1)
    assert.equal(dryRun.feishuReceiptAccounts, 1)

    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const applied = purgeExpensesSqlite({
      sqlitePath,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
    })
    assert.equal(applied.feishuIdentityLinks, 1)
    assert.equal(applied.feishuReceiptAccounts, 1)

    const verified = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(
        scalar(verified, 'select count(*) as value from expenses_feishu_identity_links where auth_user_id = ?', [targetAuthUserId]),
        0,
      )
      assert.equal(
        scalar(verified, 'select count(*) as value from expenses_feishu_receipt_accounts where auth_user_id = ?', [targetAuthUserId]),
        0,
      )
    } finally {
      verified.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses retry refuses an orphaned owned upload when metadata is already empty', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-orphaned-upload-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const metadataBackupPath = path.join(tmpdir, 'expenses-backup.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'owned.pdf')
  const db = new DatabaseSync(sqlitePath)

  try {
    await mkdir(storageDir)
    await writeFile(storedPath, 'owned upload remains')
    createExpensesCoreSchema(db)
    db.prepare(
      `insert into expenses_batches(id, owner_auth_user_id, title)
       values ('batch-target', ?, 'Target batch')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into expenses_batch_items(id, batch_id, stored_path)
       values ('item-target', 'batch-target', ?)`,
    ).run(storedPath)
    db.close()

    backupSqliteDatabase(sqlitePath, metadataBackupPath)

    const live = new DatabaseSync(sqlitePath)
    try {
      live.exec(`
        delete from expenses_batch_items where batch_id = 'batch-target';
        delete from expenses_batches where id = 'batch-target';
      `)
    } finally {
      live.close()
    }

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
      }),
      /owned upload.*still exists|orphaned owned upload/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'owned upload remains')
  } finally {
    try {
      db.close()
    } catch {
      // Already closed.
    }
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('non-Expenses dry-runs open SQLite read-only and never create a missing database', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-readonly-missing-'))
  const adapters = [
    ['PassAuth', (sqlitePath) => purgePlatformSqlite({ sqlitePath, authUserId: targetAuthUserId })],
    ['FormDesk', (sqlitePath) => purgeFormdeskSqlite({ sqlitePath, authUserId: targetAuthUserId })],
    ['Seal', (sqlitePath) => purgeSealSqlite({ sqlitePath, authUserId: targetAuthUserId })],
    ['Fapiao', (sqlitePath) => purgeFapiaoSqlite({ sqlitePath, authUserId: targetAuthUserId })],
  ]

  try {
    for (const [name, inspect] of adapters) {
      const sqlitePath = path.join(tmpdir, `${name.toLowerCase()}.sqlite`)
      assert.throws(() => inspect(sqlitePath), /database does not exist|existing regular file/i)
      await assert.rejects(stat(sqlitePath), /ENOENT/)
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses dry-run fails closed when the current native-account erasure schema is incomplete', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    db.exec('create table expenses_audit_logs (id text primary key)')
  }, async (sqlitePath) => {
    assert.throws(
      () => purgeExpensesSqlite({ sqlitePath, authUserId: targetAuthUserId }),
      /Expenses schema.*expenses_(batches|batch_items|feishu_identity_links|feishu_events)/i,
    )
  })
})

test('Expenses erasure deletes native and receipt account material plus bound Feishu events', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare(`insert into expenses_feishu_identity_links (
      connection_id, auth_user_id, feishu_user_id, feishu_user_name,
      encrypted_native_account_value, native_account_source_instance_code
    ) values ('primary', ?, 'feishu-target', 'Target', 'cipher-native', 'instance-native-source')`).run(targetAuthUserId)
    db.prepare(`insert into expenses_feishu_receipt_accounts (
      auth_user_id, encrypted_value
    ) values (?, 'receipt-cipher-target')`).run(targetAuthUserId)
    db.prepare(`insert into expenses_feishu_events (
      id, instance_code, applicant_feishu_user_id
    ) values ('event-target', 'instance-feishu-target', 'feishu-target')`).run()
    db.prepare(`insert into expenses_feishu_events (
      id, instance_code, applicant_feishu_user_id
    ) values ('event-native-source', 'instance-native-source', 'feishu-unmapped')`).run()
    db.prepare(`insert into expenses_feishu_events (
      id, instance_code, applicant_feishu_user_id
    ) values ('event-keep', 'instance-keep', 'feishu-keep')`).run()
  }, async (sqlitePath) => {
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-backup.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)

    const summary = purgeExpensesSqlite({
      sqlitePath,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
    })

    assert.equal(summary.feishuIdentityLinks, 1)
    assert.equal(summary.feishuReceiptAccounts, 1)
    assert.equal(summary.feishuEvents, 2)
    const live = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_identity_links'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_receipt_accounts'), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where id = 'event-target'"), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where id = 'event-native-source'"), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where id = 'event-keep'"), 1)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where applicant_feishu_user_id = 'feishu-target'"), 0)
    } finally {
      live.close()
    }
  })
})

test('Expenses apply aborts when attachment, identity, connection preference, draft, submission, or event rows drift from the verified metadata backup', async () => {
  const mutations = [
    [
      'identity',
      "update expenses_feishu_identity_links set encrypted_native_account_value = 'changed-native' where auth_user_id = ?",
    ],
    [
      'draft',
      "update expenses_feishu_connection_drafts set encrypted_app_secret = 'changed-secret' where auth_user_id = ?",
    ],
    [
      'attachment',
      "update expenses_batch_attachments set original_filename = 'changed.pdf' where id = 'attachment-target'",
    ],
    [
      'draft-v2',
      "update expenses_feishu_connection_drafts_v2 set encrypted_app_secret = 'changed-secret-v2' where auth_user_id = ?",
    ],
    [
      'user-default',
      "update expenses_feishu_user_defaults set connection_id = 'other' where auth_user_id = ?",
    ],
    [
      'receipt-account',
      "update expenses_feishu_receipt_accounts set encrypted_value = 'changed-receipt' where auth_user_id = ?",
    ],
    [
      'submission',
      "update expenses_feishu_submissions set status = 'submitted' where owner_auth_user_id = ?",
    ],
    [
      'event',
      "update expenses_feishu_events set event_status = 'APPROVED' where applicant_feishu_user_id = 'feishu-target'",
    ],
    [
      'event-v2',
      "update expenses_feishu_events_v2 set event_status = 'APPROVED' where connection_id = 'primary' and applicant_feishu_user_id = 'feishu-target'",
    ],
  ]

  for (const [label, mutationSql] of mutations) {
    await withTempSqlite(`expenses-${label}.sqlite`, (db) => {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      db.prepare(`insert into expenses_batch_attachments (
        id, batch_id, kind, original_filename, stored_path, stored_size_bytes, media_type, content_sha256, status
      ) values ('attachment-target', 'batch-target', 'taxi-itinerary', 'itinerary.pdf', '/tmp/itinerary.pdf', 1, 'application/pdf', 'hash', 'active')`).run()
      db.prepare(`insert into expenses_feishu_identity_links (
        connection_id, auth_user_id, feishu_user_id, encrypted_native_account_value,
        native_account_source_instance_code
      ) values ('primary', ?, 'feishu-target', 'cipher-native', 'instance-target')`).run(targetAuthUserId)
      db.prepare("insert into expenses_feishu_connection_drafts (auth_user_id, encrypted_app_secret) values (?, 'cipher-secret')").run(targetAuthUserId)
      db.prepare("insert into expenses_feishu_connection_drafts_v2 (connection_id, auth_user_id, encrypted_app_secret) values ('primary', ?, 'cipher-secret-v2')").run(targetAuthUserId)
      db.prepare("insert into expenses_feishu_user_defaults (auth_user_id, connection_id) values (?, 'primary')").run(targetAuthUserId)
      db.prepare("insert into expenses_feishu_receipt_accounts (auth_user_id, encrypted_value) values (?, 'receipt-cipher')").run(targetAuthUserId)
      db.prepare(`insert into expenses_feishu_submissions (
        id, batch_id, owner_auth_user_id, uuid, connection_id, instance_code
      ) values ('submission-target', 'batch-target', ?, 'uuid-target', 'primary', 'instance-target')`).run(targetAuthUserId)
      db.prepare(`insert into expenses_feishu_events (
        id, instance_code, applicant_feishu_user_id
      ) values ('event-target', 'instance-target', 'feishu-target')`).run()
      db.prepare(`insert into expenses_feishu_events_v2 (
        id, connection_id, instance_code, applicant_feishu_user_id
      ) values ('event-v2-target', 'primary', 'instance-target', 'feishu-target')`).run()
    }, async (sqlitePath) => {
      const metadataBackupPath = path.join(path.dirname(sqlitePath), `${label}-backup.sqlite`)
      backupSqliteDatabase(sqlitePath, metadataBackupPath)
      const live = new DatabaseSync(sqlitePath)
      try {
        if (mutationSql.includes('?')) live.prepare(mutationSql).run(targetAuthUserId)
        else live.exec(mutationSql)
      } finally {
        live.close()
      }

      assert.throws(
        () => purgeExpensesSqlite({
          sqlitePath,
          authUserId: targetAuthUserId,
          apply: true,
          metadataBackupPath,
        }),
        new RegExp(`Expenses.*backup.*drift|Expenses.*drift.*backup`, 'i'),
        `${label} drift must abort deletion`,
      )

      const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
      try {
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_attachments'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_identity_links'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_connection_drafts'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_connection_drafts_v2'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_user_defaults'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_receipt_accounts'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_submissions'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_events'), 1)
        assert.equal(scalar(unchanged, 'select count(*) as value from expenses_feishu_events_v2'), 1)
      } finally {
        unchanged.close()
      }
    })
  }
})

test('Expenses file backup refuses missing upload content instead of allowing metadata deletion', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
    db.prepare("insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)")
      .run('placeholder-before-test-path-is-known')
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const missingPath = path.join(storageDir, 'batch-target', 'missing.pdf')
    const live = new DatabaseSync(sqlitePath)
    try {
      live.prepare("update expenses_batch_items set stored_path = ? where id = 'item-target'").run(missingPath)
    } finally {
      live.close()
    }

    const backupPath = path.join(path.dirname(sqlitePath), 'missing-files-backup.sqlite')
    assert.throws(
      () => backupExpensesBatchFiles({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        backupPath,
      }),
      /Expenses.*missing|missing.*Expenses/i,
    )
    await assert.rejects(stat(backupPath), /ENOENT/)
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'missing-metadata-backup.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
      }),
      /Expenses.*missing|missing.*Expenses/i,
    )
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses quarantine restores every file and keeps metadata retryable when the second atomic move fails', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const storedPaths = [path.join(batchDir, 'first.pdf'), path.join(batchDir, 'second.pdf')]
    await mkdir(batchDir, { recursive: true })
    await Promise.all(storedPaths.map((storedPath, index) => writeFile(storedPath, `expenses file ${index + 1}`)))

    const source = new DatabaseSync(sqlitePath)
    try {
      const insertItem = source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
      )
      insertItem.run('item-first', storedPaths[0])
      insertItem.run('item-second', storedPaths[1])
    } finally {
      source.close()
    }

    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let moveCount = 0
    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase, sourcePath }) => {
          if (phase !== 'before-unlink' || !sourcePath) return
          moveCount += 1
          if (moveCount === 2) {
            throw Object.assign(new Error('simulated Expenses quarantine move failure'), { code: 'EIO' })
          }
        },
      }),
      /simulated Expenses quarantine move failure/,
    )

    assert.deepEqual(
      await Promise.all(storedPaths.map((storedPath) => readFile(storedPath, 'utf8'))),
      ['expenses file 1', 'expenses file 2'],
    )
    const afterFailure = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(afterFailure, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(afterFailure, 'select count(*) as value from expenses_batch_items'), 2)
    } finally {
      afterFailure.close()
    }

    const retry = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.equal(retry.batches, 1)
    assert.equal(retry.batchItems, 2)
    assert.deepEqual(retry.warnings, [])
    await Promise.all(storedPaths.map((storedPath) => assert.rejects(stat(storedPath), /ENOENT/)))

    const afterRetry = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(afterRetry, 'select count(*) as value from expenses_batches'), 0)
      assert.equal(scalar(afterRetry, 'select count(*) as value from expenses_batch_items'), 0)
    } finally {
      afterRetry.close()
    }
  })
})

test('Expenses preserves quarantine when SQLite commit fails and lets the next invocation recover', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.exec(`
      create table expenses_commit_guard (
        batch_id text not null references expenses_batches(id) deferrable initially deferred
      );
    `)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
    db.prepare("insert into expenses_commit_guard (batch_id) values ('batch-target')").run()
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expenses commit recovery')
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }

    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-commit-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-commit-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /commit outcome is unknown; recovery required/i,
    )
    await assert.rejects(stat(storedPath), /ENOENT/)
    const afterFailure = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(afterFailure, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(afterFailure, 'select count(*) as value from expenses_batch_items'), 1)
      afterFailure.prepare("delete from expenses_commit_guard where batch_id = 'batch-target'").run()
    } finally {
      afterFailure.close()
    }

    const retry = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(retry.warnings, [])
    await assert.rejects(stat(storedPath), /ENOENT/)
  })
})

test('Expenses defers compensation for commit-succeeded errors and rollback failures', async () => {
  const scenarios = [
    {
      label: 'commit-succeeded-but-threw',
      expectedRowsAfterFailure: 0,
      injection: {
        commitTransaction: (database) => {
          database.exec('commit')
          throw Object.assign(new Error('simulated post-commit transport failure'), { code: 'EIO' })
        },
      },
      pattern: /commit outcome is unknown; recovery required/i,
    },
    {
      label: 'rollback-failed',
      expectedRowsAfterFailure: 1,
      injection: {
        onQuarantinePhase: ({ phase }) => {
          if (phase === 'files-quarantined') throw new Error('simulated transactional work failure')
        },
        rollbackTransaction: () => {
          throw Object.assign(new Error('simulated rollback failure'), { code: 'EIO' })
        },
      },
      pattern: /rollback outcome is unknown; recovery required/i,
    },
  ]

  for (const scenario of scenarios) {
    await withTempSqlite(`expenses-${scenario.label}.sqlite`, (db) => {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
        .run(targetAuthUserId)
    }, async (sqlitePath) => {
      const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
      const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
      await mkdir(path.dirname(storedPath), { recursive: true })
      await writeFile(storedPath, `transaction outcome ${scenario.label}`)
      const source = new DatabaseSync(sqlitePath)
      try {
        source.prepare(
          "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
        ).run(storedPath)
      } finally {
        source.close()
      }
      const metadataBackupPath = path.join(path.dirname(sqlitePath), `${scenario.label}-metadata.sqlite`)
      const fileBackupPath = path.join(path.dirname(sqlitePath), `${scenario.label}-files.sqlite`)
      backupSqliteDatabase(sqlitePath, metadataBackupPath)
      backupExpensesBatchFiles({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        backupPath: fileBackupPath,
      })

      assert.throws(
        () => purgeExpensesSqlite({
          sqlitePath,
          storageDir,
          authUserId: targetAuthUserId,
          apply: true,
          metadataBackupPath,
          fileBackupPath,
          ...scenario.injection,
        }),
        scenario.pattern,
      )
      await assert.rejects(stat(storedPath), /ENOENT/)
      const afterFailure = new DatabaseSync(sqlitePath, { readOnly: true })
      try {
        assert.equal(
          scalar(afterFailure, 'select count(*) as value from expenses_batches where owner_auth_user_id = ?', [targetAuthUserId]),
          scenario.expectedRowsAfterFailure,
        )
      } finally {
        afterFailure.close()
      }
      const pendingFiles = await regularFilesBelow(
        path.join(storageDir, '.trada-account-erasure-quarantine'),
      )
      const journalPath = pendingFiles.find(
        (filePath) => path.basename(filePath) === 'quarantine-journal.json',
      )
      assert.ok(journalPath)
      assert.equal(readExpensesQuarantineJournal(journalPath).phase, 'recovery-required')

      const recovered = purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      })
      assert.equal(recovered.batches, 1)
      assert.deepEqual(recovered.warnings, [])
      await assert.rejects(stat(storedPath), /ENOENT/)
      assert.deepEqual(
        await regularFilesBelow(path.join(storageDir, '.trada-account-erasure-quarantine')),
        [],
      )
    })
  }
})

test('Expenses accounts for duplicate path references and distinct managed hard-link paths', async () => {
  const scenarios = [
    { label: 'duplicate-reference', distinctPaths: false, expectedBatchFiles: 1 },
    { label: 'managed-hard-links', distinctPaths: true, expectedBatchFiles: 2 },
  ]

  for (const scenario of scenarios) {
    await withTempSqlite(`expenses-${scenario.label}.sqlite`, (db) => {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
        .run(targetAuthUserId)
    }, async (sqlitePath) => {
      const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
      const firstPath = path.join(storageDir, 'batch-target', 'first.pdf')
      const secondPath = scenario.distinctPaths
        ? path.join(storageDir, 'batch-target', 'second.pdf')
        : firstPath
      await mkdir(path.dirname(firstPath), { recursive: true })
      await writeFile(firstPath, `managed inode ${scenario.label}`)
      if (scenario.distinctPaths) await link(firstPath, secondPath)

      const source = new DatabaseSync(sqlitePath)
      try {
        const insert = source.prepare(
          "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
        )
        insert.run('item-first', firstPath)
        insert.run('item-second', secondPath)
      } finally {
        source.close()
      }

      const metadataBackupPath = path.join(path.dirname(sqlitePath), `${scenario.label}-metadata.sqlite`)
      const fileBackupPath = path.join(path.dirname(sqlitePath), `${scenario.label}-files.sqlite`)
      backupSqliteDatabase(sqlitePath, metadataBackupPath)
      backupExpensesBatchFiles({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        backupPath: fileBackupPath,
      })

      const result = purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      })
      assert.equal(result.batchItems, 2)
      assert.equal(result.batchFiles, scenario.expectedBatchFiles)
      assert.deepEqual(result.warnings, [])
      await Promise.all([...new Set([firstPath, secondPath])].map(
        (storedPath) => assert.rejects(stat(storedPath), /ENOENT/),
      ))
    })
  }
})

test('Expenses rejects an upload inode with a hard link outside the managed deletion set', async () => {
  await withTempSqlite('expenses-external-hard-link.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const externalLinkPath = path.join(storageDir, 'unmanaged', 'invoice-alias.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await mkdir(path.dirname(externalLinkPath), { recursive: true })
    await writeFile(storedPath, 'externally linked managed content')
    await link(storedPath, externalLinkPath)
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'external-hard-link-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'external-hard-link-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /unexplained hard links outside the deletion set/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'externally linked managed content')
    assert.equal(await readFile(externalLinkPath, 'utf8'), 'externally linked managed content')
    assert.equal((await stat(storedPath)).nlink, 2)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
    await assert.rejects(
      stat(path.join(storageDir, '.trada-account-erasure-quarantine')),
      /ENOENT/,
    )
  })
})

test('Expenses never follows a replaced upload ancestor during a destructive move', async () => {
  await withTempSqlite('expenses-replaced-ancestor.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const displacedBatchDir = path.join(storageDir, 'batch-target-displaced')
    const storedPath = path.join(batchDir, 'invoice.pdf')
    const displacedStoredPath = path.join(displacedBatchDir, 'invoice.pdf')
    await mkdir(batchDir, { recursive: true })
    await writeFile(storedPath, 'captured managed content')
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'replaced-ancestor-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'replaced-ancestor-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let replaced = false
    let result = null
    let failure = null
    try {
      result = purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase }) => {
          if (phase !== 'before-link' || replaced) return
          replaced = true
          renameSync(batchDir, displacedBatchDir)
          mkdirSync(batchDir, { mode: 0o700 })
          writeFileSync(storedPath, 'replacement namespace content')
        },
      })
    } catch (error) {
      failure = error
    }

    assert.equal(replaced, true)
    assert.equal(await readFile(storedPath, 'utf8'), 'replacement namespace content')
    const live = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      if (failure) {
        assert.match(failure.message, /ancestor was replaced|captured directory inode|restoration failed/i)
        assert.equal(await readFile(displacedStoredPath, 'utf8'), 'captured managed content')
        assert.equal(scalar(live, 'select count(*) as value from expenses_batches'), 1)
        assert.equal(scalar(live, 'select count(*) as value from expenses_batch_items'), 1)
      } else {
        assert.equal(result?.batches, 1)
        await assert.rejects(stat(displacedStoredPath), /ENOENT/)
        assert.equal(scalar(live, 'select count(*) as value from expenses_batches'), 0)
        assert.equal(scalar(live, 'select count(*) as value from expenses_batch_items'), 0)
      }
    } finally {
      live.close()
    }
  })
})

test('Expenses never publishes a journal through a replaced operation-directory ancestor', async () => {
  await withTempSqlite('expenses-replaced-journal-ancestor.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'journal ancestor managed content')
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'journal-ancestor-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'journal-ancestor-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let replacementDirectory = ''
    const sentinelName = 'replacement-sentinel.txt'
    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ directory, phase }) => {
          if (phase !== 'before-journal-publish' || replacementDirectory) return
          replacementDirectory = directory
          renameSync(directory, `${directory}-displaced`)
          mkdirSync(directory, { mode: 0o700 })
          writeFileSync(path.join(directory, sentinelName), 'replacement operation directory')
        },
      }),
      /ancestor was replaced|captured directory inode|no longer matches/i,
    )

    assert.ok(replacementDirectory)
    assert.equal(
      await readFile(path.join(replacementDirectory, sentinelName), 'utf8'),
      'replacement operation directory',
    )
    assert.equal(
      (await readdir(replacementDirectory)).includes('quarantine-journal.json'),
      false,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'journal ancestor managed content')
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses apply refuses a non-traversable production directory-fd namespace', {
  skip: process.platform !== 'darwin',
}, async () => {
  await withTempSqlite('expenses-dirfd-namespace.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'production dirfd requirement')
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'dirfd-namespace-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'dirfd-namespace-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    assert.throws(
      () => purgeExpensesSqliteWithDirfd({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /requires traversable \/proc\/self\/fd or \/dev\/fd directory handles/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'production dirfd requirement')
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses quarantine refuses a symlink root before moving files or deleting metadata', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const outsideDir = path.join(path.dirname(sqlitePath), 'outside-quarantine')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await mkdir(outsideDir, { mode: 0o700 })
    await writeFile(storedPath, 'expenses no symlink')
    await symlink(outsideDir, path.join(storageDir, '.trada-account-erasure-quarantine'))
    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      source.close()
    }

    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-symlink-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-symlink-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /quarantine root.*symbolic link|symbolic link.*quarantine root/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'expenses no symlink')
    assert.deepEqual(await readdir(outsideDir), [])
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses reports and retains recoverable quarantine content when the second post-commit unlink fails', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const storedPaths = [path.join(batchDir, 'first.pdf'), path.join(batchDir, 'second.pdf')]
    await mkdir(batchDir, { recursive: true })
    await Promise.all(storedPaths.map((storedPath, index) => writeFile(storedPath, `expenses cleanup ${index + 1}`)))

    const source = new DatabaseSync(sqlitePath)
    try {
      const insertItem = source.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
      )
      insertItem.run('item-first', storedPaths[0])
      insertItem.run('item-second', storedPaths[1])
    } finally {
      source.close()
    }

    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-cleanup-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-cleanup-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let cleanupCount = 0
    const result = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ filePath, phase, sourcePath }) => {
        if (phase !== 'before-unlink' || sourcePath || !filePath) return
        cleanupCount += 1
        if (cleanupCount === 2) {
          throw Object.assign(new Error('simulated Expenses quarantine cleanup failure'), { code: 'EIO' })
        }
      },
    })

    assert.equal(result.warnings.length, 1)
    assert.match(result.warnings[0], /committed.*retained recoverable quarantine file/i)
    await Promise.all(storedPaths.map((storedPath) => assert.rejects(stat(storedPath), /ENOENT/)))
    const committed = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(committed, 'select count(*) as value from expenses_batches'), 0)
      assert.equal(scalar(committed, 'select count(*) as value from expenses_batch_items'), 0)
    } finally {
      committed.close()
    }

    const quarantineFiles = await regularFilesBelow(
      path.join(storageDir, '.trada-account-erasure-quarantine'),
    )
    const retainedUploads = quarantineFiles.filter((filePath) => (
      path.basename(filePath) !== 'quarantine-journal.json' &&
      !path.basename(filePath).startsWith('.trada-erased-entry-')
    ))
    assert.equal(retainedUploads.length, 1)
    assert.match(await readFile(retainedUploads[0], 'utf8'), /^expenses cleanup [12]$/)
    assert.equal((await stat(fileBackupPath)).size > 0, true)

    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.equal(recovered.batches, 1)
    assert.deepEqual(recovered.warnings, [])
    assert.deepEqual(
      await regularFilesBelow(path.join(storageDir, '.trada-account-erasure-quarantine')),
      [],
    )
  })
})

test('Expenses persistent quarantine journal recovers after forced exits at every destructive phase', async () => {
  const crashPhases = [
    'before-journal-publish',
    'journal-prepared',
    'file-linked',
    'files-quarantined',
    'db-committed',
    'quarantine-file-cleaned',
    'after-journal-slot-write',
    'after-terminal-capture',
    'after-control-capture',
    'before-terminal-operation-capture',
    'after-terminal-operation-capture',
  ]
  const selectedCrashPhase = process.env.TRADA_EXPENSES_CRASH_PHASE
  if (selectedCrashPhase && !crashPhases.includes(selectedCrashPhase)) {
    throw new Error(`Unknown TRADA_EXPENSES_CRASH_PHASE: ${selectedCrashPhase}`)
  }

  for (const crashPhase of selectedCrashPhase ? [selectedCrashPhase] : crashPhases) {
    const tmpdir = await mkdtemp(path.join(os.tmpdir(), `trada-expenses-crash-${crashPhase}-`))
    const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
    const storageDir = path.join(tmpdir, 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const storedPaths = [path.join(batchDir, 'first.pdf'), path.join(batchDir, 'second.pdf')]
    const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
    const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')

    try {
      await mkdir(batchDir, { recursive: true })
      await Promise.all(storedPaths.map((storedPath, index) => writeFile(storedPath, `crash file ${index + 1}`)))
      const db = new DatabaseSync(sqlitePath)
      try {
        createExpensesCoreSchema(db)
        db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
        db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-keep', 'auth-user-keep')").run()
        const insertItem = db.prepare(
          "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
        )
        insertItem.run('item-first', storedPaths[0])
        insertItem.run('item-second', storedPaths[1])
        db.prepare(
          "insert into expenses_exceptions (id, batch_id, resolved_by) values ('exception-target', 'batch-target', ?)",
        ).run(targetAuthUserId)
        db.prepare(
          "insert into expenses_exceptions (id, batch_id, resolved_by) values ('exception-keep', 'batch-keep', ?)",
        ).run(targetAuthUserId)
      } finally {
        db.close()
      }
      backupSqliteDatabase(sqlitePath, metadataBackupPath)
      backupExpensesBatchFiles({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        backupPath: fileBackupPath,
      })

      const crashed = runExpensesPurgeCrashChild({
        authUserId: targetAuthUserId,
        crashPhase,
        fileBackupPath,
        metadataBackupPath,
        sqlitePath,
        storageDir,
      })
      assert.equal(crashed.error, undefined, `${crashPhase} child must reach the requested crash hook`)
      assert.equal(crashed.signal, 'SIGKILL', `${crashPhase} must terminate the child at the requested phase`)

      const recovered = purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      })
      assert.deepEqual(recovered.warnings, [], `${crashPhase} recovery must complete without data-loss warnings`)
      await Promise.all(storedPaths.map((storedPath) => assert.rejects(stat(storedPath), /ENOENT/)))
      const live = new DatabaseSync(sqlitePath, { readOnly: true })
      try {
        assert.equal(scalar(live, 'select count(*) as value from expenses_batches where owner_auth_user_id = ?', [targetAuthUserId]), 0)
        assert.equal(scalar(live, "select count(*) as value from expenses_batch_items where batch_id = 'batch-target'"), 0)
        assert.equal(scalar(live, "select count(*) as value from expenses_exceptions where id = 'exception-target'"), 0)
        assert.equal(
          scalar(live, "select count(*) as value from expenses_exceptions where id = 'exception-keep' and resolved_by = ?", [pseudonymizedAuthUserId(targetAuthUserId)]),
          1,
        )
      } finally {
        live.close()
      }
      assert.deepEqual(
        await regularFilesBelow(path.join(storageDir, '.trada-account-erasure-quarantine')),
        [],
      )
    } finally {
      await rm(tmpdir, { recursive: true, force: true })
    }
  }
})

test('Expenses recovers a committed legacy v3 journal and erases a later receipt account', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-legacy-v3-recovery-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'legacy v3 recovery file')
    const db = new DatabaseSync(sqlitePath)
    try {
      createExpensesCoreSchema(db)
      db.prepare(
        "insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)",
      ).run(targetAuthUserId)
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
      db.prepare(
        "insert into expenses_feishu_receipt_accounts (auth_user_id, encrypted_value) values (?, 'legacy-receipt-cipher')",
      ).run(targetAuthUserId)
    } finally {
      db.close()
    }
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'db-committed',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')

    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const journalPath = (await regularFilesBelow(quarantineRoot)).find(
      (filePath) => path.basename(filePath) === 'quarantine-journal.json',
    )
    assert.ok(journalPath)
    await rewriteExpensesJournalPayload(journalPath, (journal) => {
      journal.schemaVersion = 3
      delete journal.rowRefs.receiptAccount
      delete journal.summary.feishuReceiptAccounts
      return journal
    })

    const migrated = new DatabaseSync(sqlitePath)
    try {
      migrated.prepare(
        "insert into expenses_feishu_receipt_accounts (auth_user_id, encrypted_value) values (?, 'post-v3-receipt-cipher')",
      ).run(targetAuthUserId)
    } finally {
      migrated.close()
    }

    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.equal(recovered.feishuReceiptAccounts, 1)
    assert.deepEqual(recovered.warnings, [])
    const verified = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(
        scalar(
          verified,
          'select count(*) as value from expenses_feishu_receipt_accounts where auth_user_id = ?',
          [targetAuthUserId],
        ),
        0,
      )
    } finally {
      verified.close()
    }
    await assert.rejects(stat(storedPath), /ENOENT/)
    assert.deepEqual(await regularFilesBelow(quarantineRoot), [])
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses restores a pending legacy v3 journal with its original fingerprint before deletion', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-legacy-v3-restore-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'legacy v3 restore file')
    const db = new DatabaseSync(sqlitePath)
    let legacyFingerprint
    try {
      createExpensesCoreSchema(db)
      db.prepare(
        "insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)",
      ).run(targetAuthUserId)
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
      db.prepare(
        "insert into expenses_feishu_receipt_accounts (auth_user_id, encrypted_value) values (?, 'legacy-receipt-cipher')",
      ).run(targetAuthUserId)
      legacyFingerprint = expensesTargetFingerprint(db, targetAuthUserId, {
        includeReceiptAccounts: false,
        includeMultiConnection: false,
      })
    } finally {
      db.close()
    }
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'files-quarantined',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')

    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const journalPath = (await regularFilesBelow(quarantineRoot)).find(
      (filePath) => path.basename(filePath) === 'quarantine-journal.json',
    )
    assert.ok(journalPath)
    await rewriteExpensesJournalPayload(journalPath, (journal) => {
      journal.schemaVersion = 3
      journal.targetFingerprint = legacyFingerprint
      delete journal.rowRefs.receiptAccount
      delete journal.summary.feishuReceiptAccounts
      return journal
    })

    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.equal(recovered.feishuReceiptAccounts, 1)
    assert.deepEqual(recovered.warnings, [])
    const verified = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(
        scalar(
          verified,
          'select count(*) as value from expenses_feishu_receipt_accounts where auth_user_id = ?',
          [targetAuthUserId],
        ),
        0,
      )
      assert.equal(
        scalar(
          verified,
          'select count(*) as value from expenses_batches where owner_auth_user_id = ?',
          [targetAuthUserId],
        ),
        0,
      )
    } finally {
      verified.close()
    }
    await assert.rejects(stat(storedPath), /ENOENT/)
    assert.deepEqual(await regularFilesBelow(quarantineRoot), [])
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses preserves an unauthenticated journal temp and requires offline recovery', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-pending-dry-run-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'pending dry-run content')
    const db = new DatabaseSync(sqlitePath)
    try {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'journal-prepared',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')
    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const journalPath = (await regularFilesBelow(quarantineRoot)).find(
      (filePath) => path.basename(filePath) === 'quarantine-journal.json',
    )
    assert.ok(journalPath)
    const interruptedPublishTemp = path.join(
      path.dirname(journalPath),
      '.quarantine-journal.json.simulated.tmp',
    )
    const journal = readExpensesQuarantineJournal(journalPath)
    await link(journalPath, interruptedPublishTemp)
    const journalBefore = await readFile(journalPath, 'utf8')
    assert.equal((await stat(journalPath)).mode & 0o777, 0o600)
    assert.equal(journal.phase, 'prepared')
    assert.equal(path.isAbsolute(journal.entries[0].originalRelativePath), false)
    assert.equal(path.isAbsolute(journal.entries[0].quarantineRelativePath), false)
    assert.match(journal.entries[0].sha256, /^[a-f0-9]{64}$/)
    assert.deepEqual(journal.entries[0].rowIds, ['item-target'])
    assert.deepEqual(journal.rowRefs.batches, ['batch-target'])
    assert.deepEqual(journal.rowRefs.batchItems, ['item-target'])

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: false,
      }),
      /unauthenticated control temporary file.*recovery required/i,
    )
    assert.equal(await readFile(journalPath, 'utf8'), journalBefore)
    assert.equal((await stat(journalPath)).nlink, 2)
    assert.equal((await stat(interruptedPublishTemp)).nlink, 2)
    assert.equal(await readFile(storedPath, 'utf8'), 'pending dry-run content')

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /unauthenticated control temporary file.*recovery required/i,
    )
    assert.equal(await readFile(interruptedPublishTemp, 'utf8'), journalBefore.toString('utf8'))
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
    } finally {
      unchanged.close()
    }

    unlinkSync(interruptedPublishTemp)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    await assert.rejects(stat(storedPath), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses preserves an orphan FOREIGN journal temp byte-for-byte', async () => {
  await withTempSqlite('expenses-orphan-control.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches(id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const operationDir = path.join(
      storageDir,
      '.trada-account-erasure-quarantine',
      'orphan-operation',
    )
    const foreignTempPath = path.join(
      operationDir,
      '.quarantine-journal.json.attacker.tmp',
    )
    const foreignContents = 'FOREIGN orphan control bytes must survive\n'
    await mkdir(operationDir, { recursive: true, mode: 0o700 })
    await chmod(path.join(storageDir, '.trada-account-erasure-quarantine'), 0o700)
    await chmod(operationDir, 0o700)
    await writeFile(foreignTempPath, foreignContents, { mode: 0o600 })

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
      }),
      /unauthenticated control temporary file.*recovery required/i,
    )
    assert.equal(await readFile(foreignTempPath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses rejects an undeclared terminal hard link without truncating the managed upload', async () => {
  await withTempSqlite('expenses-foreign-terminal-hardlink.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches(id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const contents = 'managed upload must never be adopted as terminal data'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, contents)
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items(id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })
    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'journal-prepared',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')
    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const journalPath = (await regularFilesBelow(quarantineRoot)).find(
      (filePath) => path.basename(filePath) === 'quarantine-journal.json',
    )
    const injectedTerminalPath = path.join(
      path.dirname(journalPath),
      '.trada-erased-entry-attacker',
    )
    await link(storedPath, injectedTerminalPath)

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /unauthenticated terminal entry.*recovery required/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), contents)
    assert.equal(await readFile(injectedTerminalPath, 'utf8'), contents)
    assert.equal((await stat(storedPath)).nlink, 2)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses pending recovery fails closed when SQLite target rows are mixed', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-mixed-recovery-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPaths = [
    path.join(storageDir, 'batch-target', 'first.pdf'),
    path.join(storageDir, 'batch-target', 'second.pdf'),
  ]
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')

  try {
    await mkdir(path.dirname(storedPaths[0]), { recursive: true })
    await Promise.all(storedPaths.map((storedPath, index) => writeFile(storedPath, `mixed ${index + 1}`)))
    const db = new DatabaseSync(sqlitePath)
    try {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      const insertItem = db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
      )
      insertItem.run('item-first', storedPaths[0])
      insertItem.run('item-second', storedPaths[1])
    } finally {
      db.close()
    }
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })
    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'files-quarantined',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')
    const changed = new DatabaseSync(sqlitePath)
    try {
      changed.prepare("delete from expenses_batch_items where id = 'item-second'").run()
    } finally {
      changed.close()
    }

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
      }),
      /mixed or identity-mismatched SQLite target row state/i,
    )
    await Promise.all(storedPaths.map((storedPath) => assert.rejects(stat(storedPath), /ENOENT/)))
    const quarantineFiles = await regularFilesBelow(
      path.join(storageDir, '.trada-account-erasure-quarantine'),
    )
    assert.equal(
      quarantineFiles.filter((filePath) => /^\d{4}-/.test(path.basename(filePath))).length,
      2,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses recovery restores files after an atomic source-move failure and keeps metadata retryable', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'unlink failure content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-unlink-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-unlink-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase, sourcePath }) => {
          if (phase !== 'before-unlink' || sourcePath !== storedPath) return
          throw Object.assign(new Error('simulated source unlink failure'), { code: 'EIO' })
        },
      }),
      /simulated source unlink failure/,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'unlink failure content')
    assert.deepEqual(
      await regularFilesBelow(path.join(storageDir, '.trada-account-erasure-quarantine')),
      [],
    )
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
    const retry = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(retry.warnings, [])
    await assert.rejects(stat(storedPath), /ENOENT/)
  })
})

test('Expenses no-replace quarantine move never overwrites a concurrent destination entry', async () => {
  await withTempSqlite('expenses.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'original expenses content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'expenses-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'expenses-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let concurrentPath = ''
    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ destinationPath, phase, sourcePath }) => {
          if (phase !== 'before-unlink' || sourcePath !== storedPath || concurrentPath) return
          concurrentPath = destinationPath
          writeFileSync(destinationPath, 'concurrent replacement')
        },
      }),
      /EEXIST|already exists|no-replace/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), 'original expenses content')
    assert.equal(await readFile(concurrentPath, 'utf8'), 'concurrent replacement')
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }
  })
})

test('Expenses source capture never deletes a concurrent FOREIGN basename replacement', async () => {
  await withTempSqlite('expenses-source-final-entry-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const preservedForeignPath = path.join(storageDir, 'foreign-preserved.txt')
    const displacedExpectedPath = path.join(storageDir, 'expected-source-displaced.pdf')
    const foreignContents = 'FOREIGN source replacement must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected managed source')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'source-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'source-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let raced = false
    let failure = null
    try {
      purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase, sourcePath }) => {
          if (phase !== 'before-unlink' || sourcePath !== storedPath || raced) return
          raced = true
          renameSync(sourcePath, displacedExpectedPath)
          writeFileSync(sourcePath, foreignContents)
        },
      })
    } catch (error) {
      failure = error
    }

    assert.equal(raced, true)
    assert.ok(failure, 'a captured FOREIGN replacement must fail closed before metadata commit')
    assert.equal(await readFile(storedPath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }

    await rename(storedPath, preservedForeignPath)
    await rename(displacedExpectedPath, storedPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Expenses committed cleanup never deletes a concurrent FOREIGN basename replacement', async () => {
  await withTempSqlite('expenses-cleanup-final-entry-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const preservedForeignPath = path.join(storageDir, 'cleanup-foreign-preserved.txt')
    const foreignContents = 'FOREIGN cleanup replacement must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected committed cleanup content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'cleanup-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'cleanup-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let cleanupPath = ''
    let displacedExpectedPath = ''
    const result = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ filePath, phase, sourcePath }) => {
        if (phase !== 'before-unlink' || sourcePath || !filePath || cleanupPath) return
        cleanupPath = filePath
        displacedExpectedPath = `${filePath}.expected-displaced`
        renameSync(filePath, displacedExpectedPath)
        writeFileSync(filePath, foreignContents)
      },
    })

    assert.ok(cleanupPath)
    assert.equal(result.warnings.length, 1)
    assert.equal(await readFile(cleanupPath, 'utf8'), foreignContents)
    const committed = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(committed, 'select count(*) as value from expenses_batches'), 0)
      assert.equal(scalar(committed, 'select count(*) as value from expenses_batch_items'), 0)
    } finally {
      committed.close()
    }

    await rename(cleanupPath, preservedForeignPath)
    await rename(displacedExpectedPath, cleanupPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Expenses restore duplicate capture preserves FOREIGN and remains journal-recoverable', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-restore-duplicate-race-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')
  const preservedForeignPath = path.join(storageDir, 'restore-foreign-preserved.txt')
  const foreignContents = 'FOREIGN restore duplicate must survive byte-for-byte'

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected restore duplicate content')
    const db = new DatabaseSync(sqlitePath)
    try {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
        .run(targetAuthUserId)
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })
    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'files-quarantined',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')
    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const quarantinePath = (await regularFilesBelow(quarantineRoot)).find((filePath) => (
      path.basename(filePath) !== 'quarantine-journal.json' &&
      !path.basename(filePath).startsWith('.quarantine-journal.json.') &&
      !path.basename(filePath).startsWith('.trada-erased-entry-')
    ))
    assert.ok(quarantinePath)
    await link(quarantinePath, storedPath)

    let displacedExpectedPath = ''
    let failure = null
    try {
      purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ filePath, phase }) => {
          if (phase !== 'before-unlink' || filePath !== quarantinePath || displacedExpectedPath) return
          displacedExpectedPath = `${filePath}.expected-displaced`
          renameSync(filePath, displacedExpectedPath)
          writeFileSync(filePath, foreignContents)
        },
      })
    } catch (error) {
      failure = error
    }
    assert.ok(failure)
    assert.equal(await readFile(quarantinePath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }

    await rename(quarantinePath, preservedForeignPath)
    await rename(displacedExpectedPath, quarantinePath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
    const terminalFiles = await regularFilesBelow(
      path.join(storageDir, '.trada-account-erasure-terminal'),
    )
    for (const terminalFile of terminalFiles) {
      assert.notEqual(await readFile(terminalFile, 'utf8'), 'expected restore duplicate content')
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses restores a partial legacy multi-path hard-link group before sanitizing its old inode', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-expenses-legacy-hardlink-group-'))
  const sqlitePath = path.join(tmpdir, 'expenses.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPaths = [
    path.join(storageDir, 'batch-target', 'first.pdf'),
    path.join(storageDir, 'batch-target', 'second.pdf'),
  ]
  const metadataBackupPath = path.join(tmpdir, 'expenses-metadata.sqlite')
  const fileBackupPath = path.join(tmpdir, 'expenses-files.sqlite')
  const originalContents = 'legacy managed hard-link contents'

  try {
    await mkdir(path.dirname(storedPaths[0]), { recursive: true })
    await writeFile(storedPaths[0], originalContents)
    await link(storedPaths[0], storedPaths[1])
    const db = new DatabaseSync(sqlitePath)
    try {
      createExpensesCoreSchema(db)
      db.prepare("insert into expenses_batches(id, owner_auth_user_id) values ('batch-target', ?)")
        .run(targetAuthUserId)
      const insert = db.prepare(
        "insert into expenses_batch_items(id, batch_id, stored_path) values (?, 'batch-target', ?)",
      )
      insert.run('item-first', storedPaths[0])
      insert.run('item-second', storedPaths[1])
    } finally {
      db.close()
    }
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })
    const crashed = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'files-quarantined',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(crashed.signal, 'SIGKILL')
    const quarantineRoot = path.join(storageDir, '.trada-account-erasure-quarantine')
    const quarantined = (await regularFilesBelow(quarantineRoot)).filter((filePath) => (
      /^\d{4}-/.test(path.basename(filePath))
    )).sort()
    assert.equal(quarantined.length, 2)
    await link(quarantined[0], storedPaths[0])
    await rename(quarantined[1], storedPaths[1])

    const interruptedDetach = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'after-terminal-capture',
      fileBackupPath,
      metadataBackupPath,
      sqlitePath,
      storageDir,
    })
    assert.equal(interruptedDetach.signal, 'SIGKILL')

    assert.throws(
      () => purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase }) => {
          if (phase === 'before-link') throw new Error('stop after legacy group restore')
        },
      }),
      /stop after legacy group restore/,
    )
    assert.deepEqual(
      await Promise.all(storedPaths.map((filePath) => readFile(filePath, 'utf8'))),
      [originalContents, originalContents],
    )
    const restoredStats = await Promise.all(storedPaths.map((filePath) => stat(filePath)))
    assert.notEqual(restoredStats[0].ino, restoredStats[1].ino)
    assert.equal(restoredStats[0].nlink, 1)
    assert.equal(restoredStats[1].nlink, 1)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 2)
    } finally {
      unchanged.close()
    }

    const completed = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(completed.warnings, [])
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Expenses control capture preserves FOREIGN journal bytes and can resume', async () => {
  await withTempSqlite('expenses-control-final-entry-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const preservedForeignPath = path.join(storageDir, 'control-foreign-preserved.txt')
    const foreignContents = 'FOREIGN control journal must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected control cleanup content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'control-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'control-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({ sqlitePath, storageDir, authUserId: targetAuthUserId, backupPath: fileBackupPath })

    let controlPath = ''
    let displacedExpectedPath = ''
    const result = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ filePath, phase }) => {
        if (phase !== 'before-control-unlink' || path.basename(filePath ?? '') !== 'quarantine-journal.json' || controlPath) return
        controlPath = filePath
        displacedExpectedPath = `${filePath}.expected-displaced`
        renameSync(filePath, displacedExpectedPath)
        writeFileSync(filePath, foreignContents)
      },
    })
    assert.equal(result.warnings.length, 1)
    assert.equal(await readFile(controlPath, 'utf8'), foreignContents)

    await rename(controlPath, preservedForeignPath)
    await rename(displacedExpectedPath, controlPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Expenses journal exchange never overwrites a concurrent FOREIGN replacement', async () => {
  await withTempSqlite('expenses-journal-exchange-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const preservedForeignPath = path.join(storageDir, 'journal-foreign-preserved.txt')
    const foreignContents = 'FOREIGN journal replacement must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected journal exchange content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'journal-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'journal-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({ sqlitePath, storageDir, authUserId: targetAuthUserId, backupPath: fileBackupPath })

    let journalPath = ''
    let displacedExpectedPath = ''
    let failure = null
    try {
      purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ filePath, phase }) => {
          if (phase !== 'before-journal-replace' || journalPath) return
          journalPath = filePath
          displacedExpectedPath = `${filePath}.expected-displaced`
          renameSync(filePath, displacedExpectedPath)
          writeFileSync(filePath, foreignContents)
        },
      })
    } catch (error) {
      failure = error
    }
    assert.ok(failure)
    assert.equal(await readFile(journalPath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 1)
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batch_items'), 1)
    } finally {
      unchanged.close()
    }

    await rename(journalPath, preservedForeignPath)
    await rename(displacedExpectedPath, journalPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Expenses operation-directory capture preserves a concurrent FOREIGN directory and journal', async () => {
  await withTempSqlite('expenses-operation-directory-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const foreignContents = 'FOREIGN operation directory must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected operation directory content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'operation-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'operation-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({ sqlitePath, storageDir, authUserId: targetAuthUserId, backupPath: fileBackupPath })

    let operationDirectory = ''
    let displacedExpectedDirectory = ''
    let foreignSentinelPath = ''
    const result = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ directory, phase }) => {
        if (phase !== 'before-operation-rmdir' || operationDirectory) return
        operationDirectory = directory
        displacedExpectedDirectory = `${directory}.expected-displaced`
        renameSync(directory, displacedExpectedDirectory)
        mkdirSync(directory, { mode: 0o700 })
        foreignSentinelPath = path.join(directory, 'FOREIGN.txt')
        writeFileSync(foreignSentinelPath, foreignContents)
      },
    })
    assert.equal(result.warnings.length, 1)
    assert.equal(await readFile(foreignSentinelPath, 'utf8'), foreignContents)
    assert.equal(
      (await readdir(displacedExpectedDirectory)).includes('quarantine-journal.json'),
      true,
    )

    const preservedForeignDirectory = path.join(storageDir, 'operation-foreign-preserved')
    await rename(operationDirectory, preservedForeignDirectory)
    await rename(displacedExpectedDirectory, operationDirectory)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(
      await readFile(path.join(preservedForeignDirectory, 'FOREIGN.txt'), 'utf8'),
      foreignContents,
    )
  })
})

test('Expenses never deletes FOREIGN installed after a terminal tombstone capture', async () => {
  await withTempSqlite('expenses-terminal-after-capture-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const foreignContents = 'FOREIGN after terminal capture must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected after-capture content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'terminal-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'terminal-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({ sqlitePath, storageDir, authUserId: targetAuthUserId, backupPath: fileBackupPath })

    let terminalPath = ''
    let displacedTerminalPath = ''
    let failure = null
    let interruptedResult = null
    try {
      interruptedResult = purgeExpensesSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ filePath, phase }) => {
          if (phase !== 'after-terminal-capture' || terminalPath) return
          terminalPath = filePath
          displacedTerminalPath = `${filePath}.expected-displaced`
          renameSync(filePath, displacedTerminalPath)
          writeFileSync(filePath, foreignContents)
        },
      })
    } catch (error) {
      failure = error
    }
    assert.ok(failure || interruptedResult?.warnings?.length)
    assert.equal(await readFile(terminalPath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from expenses_batches'), 0)
    } finally {
      unchanged.close()
    }

    const preservedForeignPath = path.join(storageDir, 'terminal-foreign-preserved.txt')
    await rename(terminalPath, preservedForeignPath)
    await rename(displacedTerminalPath, terminalPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Expenses rejects a declared terminal basename replaced by a managed-upload hard link', async () => {
  await withTempSqlite('expenses-terminal-managed-hardlink-race.sqlite', (db) => {
    createExpensesCoreSchema(db)
    db.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const storedPaths = [path.join(batchDir, 'first.pdf'), path.join(batchDir, 'second.pdf')]
    const secondContents = 'second managed upload must not be adopted as a terminal marker'
    await mkdir(batchDir, { recursive: true })
    await writeFile(storedPaths[0], 'first managed upload')
    await writeFile(storedPaths[1], secondContents)
    const db = new DatabaseSync(sqlitePath)
    try {
      const insert = db.prepare(
        "insert into expenses_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)",
      )
      insert.run('item-first', storedPaths[0])
      insert.run('item-second', storedPaths[1])
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'terminal-link-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'terminal-link-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let terminalPath = ''
    let displacedTerminalPath = ''
    let managedAliasPath = ''
    const interrupted = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
      beforeStorageMutation: ({ filePath, phase }) => {
        if (phase !== 'after-terminal-capture' || terminalPath) return
        terminalPath = filePath
        displacedTerminalPath = `${filePath}.expected-displaced`
        managedAliasPath = readdirSync(path.dirname(filePath))
          .map((name) => path.join(path.dirname(filePath), name))
          .find((candidate) => /^\d{4}-/.test(path.basename(candidate)))
        assert.ok(managedAliasPath)
        renameSync(filePath, displacedTerminalPath)
        linkSync(managedAliasPath, filePath)
      },
    })
    assert.equal(interrupted.recoveryRequired, true)
    assert.equal(await readFile(managedAliasPath, 'utf8'), secondContents)
    assert.equal(await readFile(terminalPath, 'utf8'), secondContents)
    assert.equal((await stat(managedAliasPath)).ino, (await stat(terminalPath)).ino)
    assert.equal(
      (await readdir(path.join(storageDir, '.trada-account-erasure-quarantine'))).length,
      1,
    )

    unlinkSync(terminalPath)
    renameSync(displacedTerminalPath, terminalPath)
    const recovered = purgeExpensesSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
  })
})

test('delete-auth backup workflow rejects a symlink backup directory before writing artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-symlink-backup-dir-'))
  const actualDir = path.join(tmpdir, 'actual')
  const backupDir = path.join(tmpdir, 'backups')

  try {
    await mkdir(actualDir, { mode: 0o700 })
    await symlink(actualDir, backupDir)
    assert.throws(
      () => backupBeforeApply({
        backupDir,
        platformSqlite: path.join(tmpdir, 'platform.sqlite'),
        formdeskSqlite: path.join(tmpdir, 'formdesk.sqlite'),
        sealSqlite: path.join(tmpdir, 'seal.sqlite'),
        fapiaoruleSqlite: path.join(tmpdir, 'fapiaorule.sqlite'),
        expensesSqlite: path.join(tmpdir, 'expenses.sqlite'),
        stokaMode: 'none',
      }),
      /backup directory.*symbolic link|symbolic link.*backup directory/i,
    )
    assert.deepEqual(await readdir(actualDir), [])
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('account deletion orchestrator includes Expenses inspection and a verified backup before removing owned files', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-adapter-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    expensesStorage: path.join(tmpdir, 'expenses-uploads'),
    backupDir: path.join(tmpdir, 'backups'),
  }
  const storedPath = path.join(paths.expensesStorage, 'batch-target', 'invoice.pdf')
  const itineraryPath = path.join(paths.expensesStorage, 'batch-target', 'itinerary.pdf')

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expenses invoice')
    await writeFile(itineraryPath, 'taxi itinerary')
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const fapiaorule = new DatabaseSync(paths.fapiaorule)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)
      createFapiaoErasureSchema(fapiaorule)
      platform.prepare(`insert into shared_accounts (
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'target', 'Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
      createExpensesCoreSchema(expenses)
      expenses.prepare(`insert into expenses_audit_logs (
        id, actor_auth_user_id, actor_display_name, category_name, summary
      ) values ('audit-target', ?, 'Target', ?, ?)`).run(targetAuthUserId, targetAuthUserId, `映射 ${targetAuthUserId}`)
      expenses.prepare(`insert into expenses_rule_backups (
        id, actor_auth_user_id, actor_display_name
      ) values ('rule-target', ?, 'Target')`).run(targetAuthUserId)
      expenses.prepare("insert into expenses_settings (key, updated_by_auth_user_id) values ('pdf-settings', ?)").run(targetAuthUserId)
      expenses.prepare("insert into expenses_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      expenses.prepare("insert into expenses_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)").run(storedPath)
      expenses.prepare(`insert into expenses_batch_attachments (
        id, batch_id, kind, original_filename, stored_path, stored_size_bytes, media_type, content_sha256, status
      ) values ('attachment-target', 'batch-target', 'taxi-itinerary', 'itinerary.pdf', ?, 14, 'application/pdf', 'hash-itinerary', 'active')`).run(itineraryPath)
      expenses.prepare("insert into expenses_exceptions (id, batch_id, resolved_by) values ('exception-target', 'batch-target', ?)").run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_identity_links (
        connection_id, auth_user_id, feishu_user_id, encrypted_native_account_value,
        native_account_source_instance_code
      ) values ('primary', ?, 'feishu-target', 'cipher-native', 'instance-target')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_connection_drafts (
        auth_user_id, encrypted_app_secret
      ) values (?, 'ciphertext')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_connection_drafts_v2 (
        connection_id, auth_user_id, encrypted_app_secret
      ) values ('primary', ?, 'ciphertext-v2')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_user_defaults (
        auth_user_id, connection_id
      ) values (?, 'primary')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_receipt_accounts (
        auth_user_id, encrypted_value
      ) values (?, 'receipt-ciphertext')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_submissions (
        id, batch_id, owner_auth_user_id, uuid, connection_id, instance_code
      ) values ('submission-target', 'batch-target', ?, 'uuid-target', 'primary', 'instance-target')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_events (
        id, instance_code, applicant_feishu_user_id
      ) values ('event-target', 'instance-target', 'feishu-target')`).run()
      expenses.prepare(`insert into expenses_feishu_events (
        id, instance_code, applicant_feishu_user_id
      ) values ('event-keep', 'instance-keep', 'feishu-keep')`).run()
      expenses.prepare(`insert into expenses_feishu_events_v2 (
        id, connection_id, instance_code, applicant_feishu_user_id
      ) values ('event-v2-target', 'primary', 'instance-target', 'feishu-target')`).run()
      expenses.prepare(`insert into expenses_feishu_events_v2 (
        id, connection_id, instance_code, applicant_feishu_user_id
      ) values ('event-v2-keep-other-connection', 'other', 'instance-target', 'feishu-target')`).run()
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      fapiaorule.close()
      expenses.close()
    }

    const options = {
      mode: 'dry-run', authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform, formdeskSqlite: paths.formdesk, sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule, fapiaoruleStorageDir: path.join(tmpdir, 'fapiaorule-uploads'),
      expensesSqlite: paths.expenses, expensesStorageDir: paths.expensesStorage,
      backupDir: paths.backupDir, stokaMode: 'none',
    }
    const dryRun = runCli(options)
    assert.deepEqual(dryRun.expenses, {
      auditLogs: 1, ruleBackups: 1, settings: 1, batches: 1, batchItems: 1, batchAttachments: 1,
      batchFiles: 2, removableBatchFiles: 2, skippedBatchFiles: 0, unsafeBatchFiles: 0,
      exceptions: 1, feishuIdentityLinks: 1, feishuConnectionDrafts: 1, feishuSubmissions: 1,
      feishuConnectionDraftsV2: 1, feishuUserDefaults: 1,
      feishuReceiptAccounts: 1, feishuEvents: 1, feishuEventsV2: 1, pendingQuarantines: 0,
    })
    assert.equal(await readFile(storedPath, 'utf8'), 'expenses invoice')
    assert.equal(await readFile(itineraryPath, 'utf8'), 'taxi itinerary')

    const interruptedMetadataBackup = path.join(tmpdir, 'interrupted-expenses.sqlite')
    const interruptedFileBackup = path.join(tmpdir, 'interrupted-expenses-files.sqlite')
    backupSqliteDatabase(paths.expenses, interruptedMetadataBackup)
    backupExpensesBatchFiles({
      sqlitePath: paths.expenses,
      storageDir: paths.expensesStorage,
      authUserId: targetAuthUserId,
      backupPath: interruptedFileBackup,
    })
    const interrupted = runExpensesPurgeCrashChild({
      authUserId: targetAuthUserId,
      crashPhase: 'files-quarantined',
      fileBackupPath: interruptedFileBackup,
      metadataBackupPath: interruptedMetadataBackup,
      sqlitePath: paths.expenses,
      storageDir: paths.expensesStorage,
    })
    assert.equal(interrupted.signal, 'SIGKILL')
    await assert.rejects(stat(storedPath), /ENOENT/)

    const applied = runCli({ ...options, mode: 'apply' })
    assert.equal(applied.expenses.batches, 1)
    assert.deepEqual(applied.expenses.warnings, [])
    assert.equal(applied.backups.artifacts.expenses.databaseIdentity, 'expenses')
    assert.equal(applied.backups.artifacts.expenses.schemaIdentity, 'expenses_audit_logs')
    assert.equal(applied.backups.artifacts.expensesFiles.databaseIdentity, 'expenses-files')
    assert.equal(applied.backups.artifacts.expensesFiles.schemaIdentity, 'expenses_deleted_batch_files')
    assert.equal(await readFile(applied.backups.manifestPath, 'utf8').then((manifest) => manifest.includes('expenses-files')), true)
    await assert.rejects(readFile(storedPath), /ENOENT/)
    await assert.rejects(readFile(itineraryPath), /ENOENT/)

    const live = new DatabaseSync(paths.expenses, { readOnly: true })
    try {
      const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)
      assert.equal(scalar(live, 'select count(*) as value from expenses_batches'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_batch_items'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_batch_attachments'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_exceptions'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_identity_links'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_connection_drafts'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_connection_drafts_v2'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_user_defaults'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_receipt_accounts'), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_feishu_submissions'), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where id = 'event-target'"), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events where id = 'event-keep'"), 1)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events_v2 where id = 'event-v2-target'"), 0)
      assert.equal(scalar(live, "select count(*) as value from expenses_feishu_events_v2 where id = 'event-v2-keep-other-connection'"), 1)
      assert.equal(scalar(live, 'select count(*) as value from expenses_audit_logs where actor_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(live, 'select count(*) as value from expenses_audit_logs where summary like ?', [`%${targetAuthUserId}%`]), 0)
      assert.equal(scalar(live, 'select count(*) as value from expenses_rule_backups where actor_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(live, 'select count(*) as value from expenses_settings where updated_by_auth_user_id = ?', [pseudonym]), 1)
    } finally {
      live.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('refuses a mismatched Fapiao storage root before backing up or deleting rows', async () => {
  await withTempSqlite('fapiaorule.sqlite', (db) => {
    createFapiaoErasureSchema(db)
  }, async (sqlitePath) => {
    const directory = path.dirname(sqlitePath)
    const storageDir = path.join(directory, 'uploads')
    const safePath = path.join(storageDir, 'batch-target', 'safe.pdf')
    const outsidePath = path.join(directory, 'outside.pdf')
    await mkdir(path.dirname(safePath), { recursive: true })
    await Promise.all([writeFile(safePath, 'safe file'), writeFile(outsidePath, 'outside file')])
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare("insert into fapiaorule_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      db.prepare("insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-safe', 'batch-target', ?)").run(safePath)
      db.prepare("insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-outside', 'batch-target', ?)").run(outsidePath)
    } finally {
      db.close()
    }

    const metadataBackupPath = path.join(directory, 'fapiaorule-metadata.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const backupPath = path.join(directory, 'fapiaorule-files.sqlite')
    assert.throws(
      () => backupFapiaoBatchFiles({ sqlitePath, storageDir, authUserId: targetAuthUserId, backupPath }),
      /Refusing Fapiao deletion.*--fapiaorule-storage-dir/s,
    )
    assert.throws(
      () => purgeFapiaoSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath: backupPath,
      }),
      /Refusing Fapiao deletion.*--fapiaorule-storage-dir/s,
    )

    const source = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(source, "select count(*) as value from fapiaorule_batches where id = 'batch-target'"), 1)
      assert.equal(scalar(source, "select count(*) as value from fapiaorule_batch_items where batch_id = 'batch-target'"), 2)
    } finally {
      source.close()
    }
    assert.equal(await readFile(safePath, 'utf8'), 'safe file')
    assert.equal(await readFile(outsidePath, 'utf8'), 'outside file')
  })
})

test('aborts before deleting Fapiao rows or files when a current file appears after the backup scan', async () => {
  await withTempSqlite('fapiaorule.sqlite', (db) => {
    createFapiaoErasureSchema(db)
  }, async (sqlitePath) => {
    const directory = path.dirname(sqlitePath)
    const storageDir = path.join(directory, 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const initialPath = path.join(batchDir, 'initial.pdf')
    const latePath = path.join(batchDir, 'late.pdf')
    await mkdir(batchDir, { recursive: true })
    await writeFile(initialPath, 'initial file')

    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare("insert into fapiaorule_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      source.prepare("insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-initial', 'batch-target', ?)").run(initialPath)
    } finally {
      source.close()
    }

    const metadataBackupPath = path.join(directory, 'fapiaorule-metadata.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const backupPath = path.join(directory, 'fapiaorule-files.sqlite')
    const backupResult = backupFapiaoBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath,
    })
    assert.equal(backupResult?.path, backupPath)
    assert.equal((await stat(backupPath)).mode & 0o777, 0o600)

    await writeFile(latePath, 'late file')
    const lateWrite = new DatabaseSync(sqlitePath)
    try {
      lateWrite.prepare("insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-late', 'batch-target', ?)").run(latePath)
    } finally {
      lateWrite.close()
    }

    assert.throws(
      () => purgeFapiaoSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath: backupPath,
      }),
      /Fapiao target changed after the initial backup set/,
    )
    assert.equal(await readFile(initialPath, 'utf8'), 'initial file')
    assert.equal(await readFile(latePath, 'utf8'), 'late file')

    const remaining = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(remaining, 'select count(*) as value from fapiaorule_batches'), 1)
      assert.equal(scalar(remaining, 'select count(*) as value from fapiaorule_batch_items'), 2)
    } finally {
      remaining.close()
    }
    const backup = new DatabaseSync(backupPath, { readOnly: true })
    try {
      assert.deepEqual(
        backup.prepare('select stored_path from fapiaorule_deleted_batch_files').all().map((row) => row.stored_path),
        [initialPath],
      )
    } finally {
      backup.close()
    }
  })
})

test('keeps Fapiao file cleanup retryable after metadata commits and a later capture fails', async () => {
  await withTempSqlite('fapiaorule.sqlite', (db) => {
    createFapiaoErasureSchema(db)
    db.prepare("insert into fapiaorule_audit_logs (id, actor_auth_user_id, actor_display_name) values ('audit-target', ?, 'Target User')").run(targetAuthUserId)
  }, async (sqlitePath) => {
    const directory = path.dirname(sqlitePath)
    const storageDir = path.join(directory, 'uploads')
    const batchDir = path.join(storageDir, 'batch-target')
    const storedPaths = [path.join(batchDir, 'first.pdf'), path.join(batchDir, 'second.pdf')]
    await mkdir(batchDir, { recursive: true })
    await Promise.all(storedPaths.map((storedPath, index) => writeFile(storedPath, `file ${index + 1}`)))

    const source = new DatabaseSync(sqlitePath)
    try {
      source.prepare("insert into fapiaorule_batches (id, owner_auth_user_id) values ('batch-target', ?)").run(targetAuthUserId)
      const insertItem = source.prepare("insert into fapiaorule_batch_items (id, batch_id, stored_path) values (?, 'batch-target', ?)")
      insertItem.run('item-first', storedPaths[0])
      insertItem.run('item-second', storedPaths[1])
    } finally {
      source.close()
    }

    const metadataBackupPath = path.join(directory, 'fapiaorule-metadata.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const backupPath = path.join(directory, 'fapiaorule-files.sqlite')
    backupFapiaoBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath,
    })

    let removedPath
    let failedPath
    let captureCount = 0
    assert.throws(
      () => purgeFapiaoSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath: backupPath,
        beforeStorageMutation: ({ filePath, phase }) => {
          if (phase !== 'before-final-entry-capture') return
          captureCount += 1
          if (captureCount === 1) {
            removedPath = filePath
            return
          }
          failedPath = filePath
          throw Object.assign(new Error('simulated Fapiao capture failure'), { code: 'EIO' })
        },
      }),
      /Fapiao database committed.*file cleanup requires recovery/i,
    )

    await assert.rejects(stat(removedPath), /ENOENT/)
    assert.equal(await readFile(failedPath, 'utf8'), failedPath === storedPaths[0] ? 'file 1' : 'file 2')
    const afterFailure = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(afterFailure, 'select count(*) as value from fapiaorule_batches'), 0)
      assert.equal(scalar(afterFailure, 'select count(*) as value from fapiaorule_batch_items'), 0)
      assert.equal(
        scalar(afterFailure, 'select count(*) as value from fapiaorule_audit_logs where actor_auth_user_id = ?', [targetAuthUserId]),
        0,
      )
    } finally {
      afterFailure.close()
    }

    const retry = purgeFapiaoSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath: backupPath,
    })
    assert.deepEqual(retry, {
      auditLogs: 1,
      ruleBackups: 0,
      settings: 0,
      batches: 1,
      batchItems: 2,
      batchFiles: 2,
      removableBatchFiles: 1,
      skippedBatchFiles: 1,
      unsafeBatchFiles: 0,
      exceptions: 0,
      warnings: [],
    })
    await Promise.all(storedPaths.map((storedPath) => assert.rejects(stat(storedPath), /ENOENT/)))

    const afterRetry = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(afterRetry, 'select count(*) as value from fapiaorule_batches'), 0)
      assert.equal(scalar(afterRetry, 'select count(*) as value from fapiaorule_batch_items'), 0)
      assert.equal(
        scalar(afterRetry, 'select count(*) as value from fapiaorule_audit_logs where actor_auth_user_id = ?', [targetAuthUserId]),
        0,
      )
    } finally {
      afterRetry.close()
    }
  })
})

test('Fapiao SIGKILL after held-inode sanitization resumes without terminal plaintext', async () => {
  await withTempSqlite('fapiaorule-sanitize-first-crash.sqlite', (db) => {
    createFapiaoErasureSchema(db)
    db.prepare("insert into fapiaorule_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const plaintext = 'Fapiao plaintext must be sanitized before its basename is captured'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, plaintext)
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'fapiao-crash-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'fapiao-crash-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupFapiaoBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })
    const workerSource = `
      import { purgeFapiaoSqlite } from ${JSON.stringify(new URL('./delete-auth-user.mjs', import.meta.url).href)}
      const [sqlitePath, storageDir, authUserId, metadataBackupPath, fileBackupPath] = process.argv.slice(1)
      purgeFapiaoSqlite({
        sqlitePath,
        storageDir,
        authUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase }) => {
          if (phase === 'after-source-sanitize-before-capture') process.kill(process.pid, 'SIGKILL')
        },
      })
    `
    const crashed = spawnSync(process.execPath, [
      '--input-type=module',
      '-e',
      workerSource,
      sqlitePath,
      storageDir,
      targetAuthUserId,
      metadataBackupPath,
      fileBackupPath,
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(crashed.signal, 'SIGKILL')
    assert.equal(await readFile(storedPath, 'utf8'), 'TRADA_ERASED_ENTRY_V1\n')
    const committed = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(committed, 'select count(*) as value from fapiaorule_batches'), 0)
    } finally {
      committed.close()
    }

    const recovered = purgeFapiaoSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    await assert.rejects(stat(storedPath), /ENOENT/)
    const terminalFiles = await regularFilesBelow(
      path.join(storageDir, '.trada-account-erasure-terminal'),
    )
    assert.ok(terminalFiles.length)
    for (const terminalFile of terminalFiles) {
      assert.equal(await readFile(terminalFile, 'utf8'), 'TRADA_ERASED_ENTRY_V1\n')
      assert.notEqual(await readFile(terminalFile, 'utf8'), plaintext)
    }
  })
})

test('Fapiao final-entry capture preserves a concurrent FOREIGN basename replacement', async () => {
  await withTempSqlite('fapiaorule-final-entry-race.sqlite', (db) => {
    createFapiaoErasureSchema(db)
    db.prepare("insert into fapiaorule_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const displacedExpectedPath = path.join(storageDir, 'fapiao-expected-displaced.pdf')
    const preservedForeignPath = path.join(storageDir, 'fapiao-foreign-preserved.txt')
    const foreignContents = 'FOREIGN Fapiao replacement must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected Fapiao managed content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'fapiao-race-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'fapiao-race-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupFapiaoBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })

    let raced = false
    assert.throws(
      () => purgeFapiaoSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ filePath, phase }) => {
          if (phase !== 'before-final-entry-capture' || filePath !== storedPath || raced) return
          raced = true
          renameSync(filePath, displacedExpectedPath)
          writeFileSync(filePath, foreignContents)
        },
      }),
      /Fapiao database committed.*file cleanup requires recovery/i,
    )
    assert.equal(await readFile(storedPath, 'utf8'), foreignContents)
    const unchanged = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(unchanged, 'select count(*) as value from fapiaorule_batches'), 0)
      assert.equal(scalar(unchanged, 'select count(*) as value from fapiaorule_batch_items'), 0)
    } finally {
      unchanged.close()
    }

    await rename(storedPath, preservedForeignPath)
    await rename(displacedExpectedPath, storedPath)
    const recovered = purgeFapiaoSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)
  })
})

test('Fapiao sanitize-first capture preserves a FOREIGN terminal destination', async () => {
  await withTempSqlite('fapiaorule-terminal-destination-race.sqlite', (db) => {
    createFapiaoErasureSchema(db)
    db.prepare("insert into fapiaorule_batches (id, owner_auth_user_id) values ('batch-target', ?)")
      .run(targetAuthUserId)
  }, async (sqlitePath) => {
    const storageDir = path.join(path.dirname(sqlitePath), 'uploads')
    const storedPath = path.join(storageDir, 'batch-target', 'invoice.pdf')
    const foreignContents = 'FOREIGN terminal destination must survive byte-for-byte'
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'expected sanitize-first content')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.prepare(
        "insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-target', 'batch-target', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }
    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'terminal-destination-metadata.sqlite')
    const fileBackupPath = path.join(path.dirname(sqlitePath), 'terminal-destination-files.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    backupFapiaoBatchFiles({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      backupPath: fileBackupPath,
    })
    let foreignTerminalPath = ''
    assert.throws(
      () => purgeFapiaoSqlite({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        apply: true,
        metadataBackupPath,
        fileBackupPath,
        beforeStorageMutation: ({ phase, terminalPath }) => {
          if (phase !== 'after-source-sanitize-before-capture' || foreignTerminalPath) return
          foreignTerminalPath = terminalPath
          writeFileSync(terminalPath, foreignContents, { flag: 'wx', mode: 0o600 })
        },
      }),
      /Fapiao database committed.*file cleanup requires recovery/i,
    )
    assert.equal(await readFile(foreignTerminalPath, 'utf8'), foreignContents)
    assert.equal(await readFile(storedPath, 'utf8'), 'TRADA_ERASED_ENTRY_V1\n')

    const recovered = purgeFapiaoSqlite({
      sqlitePath,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
      fileBackupPath,
    })
    assert.deepEqual(recovered.warnings, [])
    assert.equal(await readFile(foreignTerminalPath, 'utf8'), foreignContents)
    const terminalFiles = await regularFilesBelow(
      path.join(storageDir, '.trada-account-erasure-terminal'),
    )
    assert.ok(terminalFiles.length >= 2)
    assert.ok((await Promise.all(terminalFiles.map((filePath) => readFile(filePath, 'utf8'))))
      .includes('TRADA_ERASED_ENTRY_V1\n'))
  })
})

test('retries Fapiao metadata and file backups as one stable snapshot pair', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-fapiao-pair-'))
  const backupDir = path.join(tmpdir, 'backups')
  const storageDir = path.join(tmpdir, 'uploads')
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
  }
  const initialPath = path.join(storageDir, 'batch-initial', 'initial.pdf')
  const latePath = path.join(storageDir, 'batch-late', 'late.pdf')

  try {
    await Promise.all([mkdir(path.dirname(initialPath), { recursive: true }), mkdir(path.dirname(latePath), { recursive: true })])
    await writeFile(initialPath, 'initial file')

    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const fapiaorule = new DatabaseSync(paths.fapiaorule)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      platform.exec('create table shared_accounts (id text primary key)')
      formdesk.exec('create table users (id text primary key)')
      seal.exec('create table seal_profiles (auth_user_id text primary key)')
      createFapiaoErasureSchema(fapiaorule)
      fapiaorule.prepare(
        "insert into fapiaorule_batches (id, owner_auth_user_id) values ('batch-initial', ?)",
      ).run(targetAuthUserId)
      fapiaorule.prepare(
        "insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-initial', 'batch-initial', ?)",
      ).run(initialPath)
      createExpensesCoreSchema(expenses)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      fapiaorule.close()
      expenses.close()
    }

    const snapshotAttempts = []
    const result = backupBeforeApply({
      backupDir,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule,
      fapiaoruleStorageDir: storageDir,
      expensesSqlite: paths.expenses,
      expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
      authUserId: targetAuthUserId,
      stokaMode: 'none',
    }, {
      afterFapiaoMetadataSnapshot: ({ attempt }) => {
        snapshotAttempts.push(attempt)
        if (attempt !== 1) return

        writeFileSync(latePath, 'late file')
        const live = new DatabaseSync(paths.fapiaorule)
        try {
          live.prepare(
            "insert into fapiaorule_batches (id, owner_auth_user_id) values ('batch-late', ?)",
          ).run(targetAuthUserId)
          live.prepare(
            "insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-late', 'batch-late', ?)",
          ).run(latePath)
        } finally {
          live.close()
        }
      },
    })

    assert.deepEqual(snapshotAttempts, [1, 2])
    const metadataBackup = new DatabaseSync(result.artifacts.fapiaorule.path, { readOnly: true })
    const fileBackup = new DatabaseSync(result.artifacts.fapiaoruleFiles.path, { readOnly: true })
    try {
      assert.deepEqual(
        metadataBackup.prepare('select id from fapiaorule_batches order by id').all().map((row) => row.id),
        ['batch-initial', 'batch-late'],
      )
      assert.deepEqual(
        metadataBackup.prepare('select id from fapiaorule_batch_items order by id').all().map((row) => row.id),
        ['item-initial', 'item-late'],
      )
      assert.deepEqual(
        fileBackup.prepare('select stored_path from fapiaorule_deleted_batch_files order by stored_path').all().map((row) => row.stored_path),
        [initialPath, latePath],
      )
    } finally {
      metadataBackup.close()
      fileBackup.close()
    }

    purgeFapiaoSqlite({
      sqlitePath: paths.fapiaorule,
      storageDir,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath: result.artifacts.fapiaorule.path,
      fileBackupPath: result.artifacts.fapiaoruleFiles.path,
    })
    await assert.rejects(stat(initialPath), /ENOENT/)
    await assert.rejects(stat(latePath), /ENOENT/)
    const live = new DatabaseSync(paths.fapiaorule, { readOnly: true })
    try {
      assert.equal(scalar(live, 'select count(*) as value from fapiaorule_batches'), 0)
      assert.equal(scalar(live, 'select count(*) as value from fapiaorule_batch_items'), 0)
    } finally {
      live.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Fapiao snapshot validation preserves a FOREIGN replacement after backup creation', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-fapiao-attempt-race-'))
  const sqlitePath = path.join(tmpdir, 'fapiaorule.sqlite')
  const storageDir = path.join(tmpdir, 'uploads')
  const storedPath = path.join(storageDir, 'batch-owned', 'invoice.pdf')
  const retainedExpectedPath = path.join(tmpdir, 'retained-expected.sqlite')
  const foreignContents = 'FOREIGN snapshot basename bytes\n'
  let replacedAttemptPath

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'owned invoice')
    const db = new DatabaseSync(sqlitePath)
    try {
      createFapiaoErasureSchema(db)
      db.prepare(
        "insert into fapiaorule_batches (id, owner_auth_user_id) values ('batch-owned', ?)",
      ).run(targetAuthUserId)
      db.prepare(
        "insert into fapiaorule_batch_items (id, batch_id, stored_path) values ('item-owned', 'batch-owned', ?)",
      ).run(storedPath)
    } finally {
      db.close()
    }

    assert.throws(
      () => backupStableFapiaoSnapshotPair({
        sqlitePath,
        storageDir,
        authUserId: targetAuthUserId,
        sqliteBackupPath: path.join(tmpdir, 'metadata.sqlite'),
        fileBackupPath: path.join(tmpdir, 'files.sqlite'),
        afterMetadataSnapshot: ({ attempt, sqliteBackupPath }) => {
          if (attempt !== 1) return
          replacedAttemptPath = sqliteBackupPath
          renameSync(sqliteBackupPath, retainedExpectedPath)
          writeFileSync(sqliteBackupPath, foreignContents, { flag: 'wx', mode: 0o600 })
        },
      }),
      /database|SQLite|schema/i,
    )
    assert.equal(await readFile(replacedAttemptPath, 'utf8'), foreignContents)
    const retained = new DatabaseSync(retainedExpectedPath, { readOnly: true })
    try {
      assert.equal(String(Object.values(retained.prepare('pragma quick_check').get())[0]), 'ok')
    } finally {
      retained.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('handles Seal local references by backing up, deleting profile access, and pseudonymizing retained records', async () => {
  await withTempSqlite('seal.sqlite', (db) => {
    createSealErasureSchema(db)
    db.prepare(
      `insert into seal_profiles(auth_user_id, username, display_name, status, created_at, updated_at)
       values (?, 'target', 'Target', 'active', 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_profiles(auth_user_id, username, display_name, status, created_at, updated_at)
       values ('auth-user-keep', 'keep', 'Keep', 'active', 'now', 'now')`,
    ).run()
    db.prepare(
      `insert into seal_permission_overrides(auth_user_id, permission_key)
       values (?, 'case.delete')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_cases(
        id, title, seal_reason, status, operator_auth_user_id, operator_username,
        operator_display_name, created_at, updated_at
      ) values ('case-target', '合同', '审批', 'archived', ?, 'target', 'Target', 'now', 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_cases_fts(
        case_id, title, seal_reason, operator, source_file_name, asset_names, content
      ) values ('case-target', '合同', '审批', 'target Target', '', '', '')`,
    ).run()
    db.prepare(
      `insert into seal_case_grants(id, case_id, grantee_auth_user_id, created_at)
       values ('grant-target', 'case-target', ?, 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_asset_versions(
        id, asset_id, kind, name, owner_auth_user_id, image_path, image_hash,
        width_px, height_px, created_at
      ) values ('asset-target-v1', 'asset-target', 'signature', 'Target Sign', ?, 'assets/sign.png', 'hash', 20, 20, 'now')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_audit_logs(
        id, case_id, actor_auth_user_id, actor_username, actor_display_name,
        action, detail_json, created_at
      ) values ('audit-target', 'case-target', ?, 'target', 'Target', 'case_created', ?, 'now')`,
    ).run(targetAuthUserId, JSON.stringify({ authUserId: targetAuthUserId }))
    db.prepare(
      `insert into seal_feishu_connections(
        id, app_secret_ciphertext, verification_token_ciphertext, updated_by_auth_user_id
      ) values ('connection-target', 'shared-secret-cipher', 'shared-token-cipher', ?)`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_feishu_connection_mappings(connection_id, updated_by_auth_user_id)
       values ('connection-target', ?)`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_feishu_connection_drafts(
        auth_user_id, app_secret_ciphertext, verification_token_ciphertext
      ) values (?, 'draft-secret-cipher', 'draft-token-cipher')`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_feishu_identity_links(
        id, connection_id, feishu_user_id, feishu_user_name, auth_user_id
      ) values ('identity-target', 'connection-target', 'feishu-target', 'Target Feishu', ?)`,
    ).run(targetAuthUserId)
    db.prepare(
      `insert into seal_feishu_approval_batches(
        id, connection_id, instance_code, applicant_feishu_user_id, operator_auth_user_id
      ) values (
        'approval-target', 'connection-target', 'instance-target', 'feishu-target', 'auth-user-keep'
      )`,
    ).run()
    db.prepare(
      `insert into seal_feishu_events(
        id, connection_id, instance_code, applicant_feishu_user_id
      ) values
        ('event-target', 'connection-target', 'instance-target', 'feishu-target'),
        ('event-keep', 'connection-target', 'instance-keep', 'feishu-keep')`,
    ).run()
  }, async (sqlitePath) => {
    const dryRun = purgeSealSqlite({ sqlitePath, authUserId: targetAuthUserId, apply: false })

    assert.equal(dryRun.profiles, 1)
    assert.equal(dryRun.cases, 1)
    assert.equal(dryRun.caseGrants, 1)
    assert.equal(dryRun.assetVersions, 1)
    assert.equal(dryRun.auditLogs, 1)
    assert.equal(dryRun.permissionOverrides, 1)
    assert.equal(dryRun.caseFtsRows, 1)
    assert.equal(dryRun.feishuIdentityLinks, 1)
    assert.equal(dryRun.feishuConnectionDrafts, 1)
    assert.equal(dryRun.feishuConnectionsUpdatedBy, 1)
    assert.equal(dryRun.feishuMappingsUpdatedBy, 1)
    assert.equal(dryRun.feishuApprovalBatches, 1)
    assert.equal(dryRun.feishuEvents, 1)

    const metadataBackupPath = path.join(path.dirname(sqlitePath), 'seal-initial.sqlite')
    backupSqliteDatabase(sqlitePath, metadataBackupPath)
    const summary = purgeSealSqlite({
      sqlitePath,
      authUserId: targetAuthUserId,
      apply: true,
      metadataBackupPath,
    })
    const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)

    assert.deepEqual(summary, dryRun)

    const db = new DatabaseSync(sqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from seal_profiles where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_profiles where auth_user_id = ?', ['auth-user-keep']), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_cases where operator_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_asset_versions where owner_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_case_grants where grantee_auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_audit_logs where actor_auth_user_id = ?', [pseudonym]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_audit_logs where detail_json like ?', [`%${pseudonym}%`]), 1)
      assert.equal(scalar(db, 'select count(*) as value from seal_audit_logs where detail_json like ?', [`%${targetAuthUserId}%`]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_permission_overrides where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_feishu_identity_links where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, 'select count(*) as value from seal_feishu_connection_drafts where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(db, "select count(*) as value from seal_feishu_approval_batches where id = 'approval-target'"), 0)
      assert.equal(scalar(db, "select count(*) as value from seal_feishu_events where id = 'event-target'"), 0)
      assert.equal(scalar(db, "select count(*) as value from seal_feishu_events where id = 'event-keep'"), 1)
      assert.deepEqual(
        { ...db.prepare(
          `select app_secret_ciphertext, verification_token_ciphertext, updated_by_auth_user_id
           from seal_feishu_connections where id = 'connection-target'`,
        ).get() },
        {
          app_secret_ciphertext: 'shared-secret-cipher',
          verification_token_ciphertext: 'shared-token-cipher',
          updated_by_auth_user_id: pseudonym,
        },
      )
      assert.equal(
        db.prepare(
          `select updated_by_auth_user_id from seal_feishu_connection_mappings
           where connection_id = 'connection-target'`,
        ).get().updated_by_auth_user_id,
        pseudonym,
      )
      assert.equal(
        db.prepare("select operator from seal_cases_fts where case_id = 'case-target'").get().operator,
        '已删除账号',
      )
      assert.deepEqual(
        { ...db.prepare(
          `select actor_username, actor_display_name from seal_audit_logs
           where id = 'audit-target'`,
        ).get() },
        { actor_username: '', actor_display_name: '已删除账号' },
      )
    } finally {
      db.close()
    }
  })
})

test('every non-Expenses SQLite adapter refuses target rows added after the initial metadata backup', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-backup-drift-'))
  const paths = Object.fromEntries(['platform', 'formdesk', 'seal', 'fapiaorule'].map((key) => [
    key,
    path.join(tmpdir, `${key}.sqlite`),
  ]))

  try {
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const fapiaorule = new DatabaseSync(paths.fapiaorule)
    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)
      createFapiaoErasureSchema(fapiaorule)
      platform.prepare(`insert into shared_accounts(
        id, username, display_name, password_hash, status
      ) values (?, 'target', 'Target', 'hash', 'active')`).run(targetAuthUserId)
      formdesk.prepare(`insert into users(
        id, username, name, auth_user_id, password_hash
      ) values ('form-target', 'target', 'Target', ?, 'hash')`).run(targetAuthUserId)
      seal.prepare(
        `insert into seal_profiles(auth_user_id, username, display_name)
         values (?, 'target', 'Target')`,
      ).run(targetAuthUserId)
      fapiaorule.prepare(
        `insert into fapiaorule_audit_logs(id, actor_auth_user_id, actor_display_name)
         values ('audit-target', ?, 'Target')`,
      ).run(targetAuthUserId)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      fapiaorule.close()
    }

    const backups = Object.fromEntries(Object.entries(paths).map(([key, sqlitePath]) => {
      const backupPath = path.join(tmpdir, `${key}-initial.sqlite`)
      backupSqliteDatabase(sqlitePath, backupPath)
      return [key, backupPath]
    }))

    const platformLive = new DatabaseSync(paths.platform)
    const formdeskLive = new DatabaseSync(paths.formdesk)
    const sealLive = new DatabaseSync(paths.seal)
    const fapiaoLive = new DatabaseSync(paths.fapiaorule)
    try {
      platformLive.prepare(`insert into shared_sessions(
        id, account_id, token_hash
      ) values ('late-session', ?, 'late-token')`).run(targetAuthUserId)
      formdeskLive.prepare(
        `insert into user_permission_overrides(user_id, permission_key)
         values ('form-target', 'late.permission')`,
      ).run()
      sealLive.prepare(
        `insert into seal_permission_overrides(auth_user_id, permission_key)
         values (?, 'late.permission')`,
      ).run(targetAuthUserId)
      fapiaoLive.prepare(
        `insert into fapiaorule_settings(key, updated_by_auth_user_id)
         values ('late-setting', ?)`,
      ).run(targetAuthUserId)
    } finally {
      platformLive.close()
      formdeskLive.close()
      sealLive.close()
      fapiaoLive.close()
    }

    const attempts = [
      () => purgePlatformSqlite({
        sqlitePath: paths.platform, authUserId: targetAuthUserId, apply: true,
        metadataBackupPath: backups.platform,
      }),
      () => purgeFormdeskSqlite({
        sqlitePath: paths.formdesk, authUserId: targetAuthUserId, apply: true,
        metadataBackupPath: backups.formdesk,
      }),
      () => purgeSealSqlite({
        sqlitePath: paths.seal, authUserId: targetAuthUserId, apply: true,
        metadataBackupPath: backups.seal,
      }),
      () => purgeFapiaoSqlite({
        sqlitePath: paths.fapiaorule, authUserId: targetAuthUserId, apply: true,
        metadataBackupPath: backups.fapiaorule,
      }),
    ]
    for (const attempt of attempts) {
      assert.throws(attempt, /target changed after the initial backup set/i)
    }

    const platformAfter = new DatabaseSync(paths.platform, { readOnly: true })
    const formdeskAfter = new DatabaseSync(paths.formdesk, { readOnly: true })
    const sealAfter = new DatabaseSync(paths.seal, { readOnly: true })
    const fapiaoAfter = new DatabaseSync(paths.fapiaorule, { readOnly: true })
    try {
      assert.equal(scalar(platformAfter, 'select count(*) as value from shared_accounts where id = ?', [targetAuthUserId]), 1)
      assert.equal(scalar(formdeskAfter, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 1)
      assert.equal(scalar(sealAfter, 'select count(*) as value from seal_profiles where auth_user_id = ?', [targetAuthUserId]), 1)
      assert.equal(scalar(fapiaoAfter, 'select count(*) as value from fapiaorule_audit_logs where actor_auth_user_id = ?', [targetAuthUserId]), 1)
    } finally {
      platformAfter.close()
      formdeskAfter.close()
      sealAfter.close()
      fapiaoAfter.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('cross-App erasure resumes from one durable backup set and never deletes post-backup target drift', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-resume-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    backupDir: path.join(tmpdir, 'backups'),
  }

  try {
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const fapiaorule = new DatabaseSync(paths.fapiaorule)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)
      createFapiaoErasureSchema(fapiaorule)
      createExpensesCoreSchema(expenses)
      platform.prepare(`insert into shared_accounts(
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'target', 'Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
      formdesk.prepare(`insert into users(
        id, username, name, auth_user_id, password_hash
      ) values ('form-target', 'target', 'Target', ?, 'hash')`).run(targetAuthUserId)
      seal.prepare(
        `insert into seal_profiles(auth_user_id, username, display_name)
         values (?, 'target', 'Target')`,
      ).run(targetAuthUserId)
      seal.prepare(
        `insert into seal_permission_overrides(auth_user_id, permission_key)
         values (?, 'case.delete')`,
      ).run(targetAuthUserId)
      fapiaorule.prepare(
        `insert into fapiaorule_rule_backups(id, actor_auth_user_id, actor_display_name)
         values ('rule-target', ?, 'Target')`,
      ).run(targetAuthUserId)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      fapiaorule.close()
      expenses.close()
    }

    const options = {
      mode: 'apply',
      authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule,
      fapiaoruleStorageDir: path.join(tmpdir, 'fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
      backupDir: paths.backupDir,
      stokaMode: 'none',
    }
    assert.throws(
      () => runCli({
        ...options,
        afterAccountErasurePhase: ({ phase }) => {
          if (phase === 'seal') throw new Error('simulated crash after Seal commit')
        },
      }),
      /simulated crash after Seal commit/,
    )

    const checkpointPath = path.join(paths.backupDir, 'delete-auth-user-checkpoint.json')
    const manifestPath = path.join(paths.backupDir, 'backup-manifest.json')
    const manifestBefore = await readFile(manifestPath)
    const manifest = JSON.parse(manifestBefore.toString('utf8'))
    const artifactNames = Object.values(manifest.artifacts).map((entry) => entry.filename).sort()
    let checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.deepEqual(
      { expenses: checkpoint.phases.expenses, fapiaorule: checkpoint.phases.fapiaorule, seal: checkpoint.phases.seal },
      { expenses: true, fapiaorule: true, seal: false },
    )

    const formdeskDrift = new DatabaseSync(paths.formdesk)
    try {
      formdeskDrift.prepare(
        `insert into user_permission_overrides(user_id, permission_key)
         values ('form-target', 'late.permission')`,
      ).run()
    } finally {
      formdeskDrift.close()
    }
    assert.throws(
      () => runCli(options),
      /FormDesk target changed after the initial backup set/,
    )
    checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(checkpoint.phases.seal, true)
    assert.equal(checkpoint.phases.formdesk, false)
    const formdeskAfterRefusal = new DatabaseSync(paths.formdesk, { readOnly: true })
    try {
      assert.equal(
        scalar(formdeskAfterRefusal, "select count(*) as value from user_permission_overrides where permission_key = 'late.permission'"),
        1,
      )
      assert.equal(scalar(formdeskAfterRefusal, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 1)
    } finally {
      formdeskAfterRefusal.close()
    }

    const removeOnlyTestDrift = new DatabaseSync(paths.formdesk)
    try {
      removeOnlyTestDrift.prepare(
        "delete from user_permission_overrides where user_id = 'form-target' and permission_key = 'late.permission'",
      ).run()
    } finally {
      removeOnlyTestDrift.close()
    }
    const completed = runCli(options)
    assert.equal(completed.platform.sharedAccounts, 1)
    assert.equal(completed.formdesk.users, 1)
    assert.equal(completed.seal.profiles, 1)
    assert.equal(completed.fapiaorule.ruleBackups, 1)
    assert.equal(completed.stoka, null)
    assert.deepEqual(await readFile(manifestPath), manifestBefore)
    const finalEntries = (await readdir(paths.backupDir)).sort()
    assert.deepEqual(
      finalEntries,
      [
        ...artifactNames,
        '.trada-account-erasure-terminal',
        'backup-manifest.json',
        'delete-auth-user-checkpoint.json',
      ].sort(),
    )
    for (const terminalName of await readdir(path.join(
      paths.backupDir,
      '.trada-account-erasure-terminal',
    ))) {
      assert.equal(
        await readFile(path.join(
          paths.backupDir,
          '.trada-account-erasure-terminal',
          terminalName,
        ), 'utf8'),
        'TRADA_ERASED_ENTRY_V1\n',
      )
    }
    checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(Object.values(checkpoint.phases).every(Boolean), true)

    const platformAfter = new DatabaseSync(paths.platform, { readOnly: true })
    const formdeskAfter = new DatabaseSync(paths.formdesk, { readOnly: true })
    const sealAfter = new DatabaseSync(paths.seal, { readOnly: true })
    const fapiaoAfter = new DatabaseSync(paths.fapiaorule, { readOnly: true })
    const expensesAfter = new DatabaseSync(paths.expenses, { readOnly: true })
    try {
      assert.equal(scalar(platformAfter, 'select count(*) as value from shared_accounts where id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(platformAfter, 'select count(*) as value from shared_sessions where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(platformAfter, 'select count(*) as value from module_grants where account_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(formdeskAfter, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(formdeskAfter, 'select count(*) as value from user_permission_overrides where user_id = ?', ['form-target']), 0)
      assert.equal(scalar(sealAfter, 'select count(*) as value from seal_profiles where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(sealAfter, 'select count(*) as value from seal_permission_overrides where auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(fapiaoAfter, 'select count(*) as value from fapiaorule_rule_backups where actor_auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(expensesAfter, 'select count(*) as value from expenses_batches where owner_auth_user_id = ?', [targetAuthUserId]), 0)
      assert.equal(scalar(expensesAfter, 'select count(*) as value from expenses_feishu_identity_links where auth_user_id = ?', [targetAuthUserId]), 0)
    } finally {
      platformAfter.close()
      formdeskAfter.close()
      sealAfter.close()
      fapiaoAfter.close()
      expensesAfter.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('checkpoint SIGKILL after held-inode sanitization resumes with marker-only terminal state', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-sanitize-crash-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    backupDir: path.join(tmpdir, 'backups'),
  }
  try {
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const fapiaorule = new DatabaseSync(paths.fapiaorule)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)
      createFapiaoErasureSchema(fapiaorule)
      createExpensesCoreSchema(expenses)
      platform.prepare(`insert into shared_accounts(
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'target', 'Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
      formdesk.prepare(`insert into users(
        id, username, name, auth_user_id, password_hash
      ) values ('form-target', 'target', 'Target', ?, 'hash')`).run(targetAuthUserId)
      seal.prepare(
        `insert into seal_profiles(auth_user_id, username, display_name)
         values (?, 'target', 'Target')`,
      ).run(targetAuthUserId)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      fapiaorule.close()
      expenses.close()
    }
    const options = {
      mode: 'apply',
      authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule,
      fapiaoruleStorageDir: path.join(tmpdir, 'fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
      backupDir: paths.backupDir,
      stokaMode: 'none',
    }
    const workerSource = `
      import { runCli } from ${JSON.stringify(new URL('./delete-auth-user.mjs', import.meta.url).href)}
      const options = JSON.parse(process.argv[1])
      runCli({
        ...options,
        beforeCheckpointStorageMutation: ({ phase }) => {
          if (phase === 'after-source-sanitize-before-capture') process.kill(process.pid, 'SIGKILL')
        },
      })
    `
    const crashed = spawnSync(process.execPath, [
      '--input-type=module',
      '-e',
      workerSource,
      JSON.stringify(options),
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(crashed.signal, 'SIGKILL')
    const interruptedTemps = (await readdir(paths.backupDir))
      .filter((name) => name.startsWith('.delete-auth-user-checkpoint.json.') && name.endsWith('.tmp'))
    assert.equal(interruptedTemps.length, 1)
    assert.equal(
      await readFile(path.join(paths.backupDir, interruptedTemps[0]), 'utf8'),
      'TRADA_ERASED_ENTRY_V1\n',
    )

    const completed = runCli(options)
    assert.equal(completed.platform.sharedAccounts, 1)
    const terminalFiles = await regularFilesBelow(
      path.join(paths.backupDir, '.trada-account-erasure-terminal'),
    )
    assert.ok(terminalFiles.length >= 2)
    for (const terminalFile of terminalFiles) {
      const contents = await readFile(terminalFile, 'utf8')
      assert.equal(contents, 'TRADA_ERASED_ENTRY_V1\n')
      assert.doesNotMatch(contents, /auth-user-|Target|preparing|active/)
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('checkpoint exchange SIGKILL before old capture resumes from its exact durable generation record', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-exchange-crash-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    backupDir: path.join(tmpdir, 'backups'),
  }
  try {
    createMinimalAccountErasureFixture(paths)
    const options = {
      mode: 'apply',
      authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule,
      fapiaoruleStorageDir: path.join(tmpdir, 'fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
      backupDir: paths.backupDir,
      stokaMode: 'none',
    }
    const crashed = runAccountErasureCheckpointCrashChild(
      options,
      'before-old-checkpoint-capture',
    )
    assert.equal(crashed.signal, 'SIGKILL')

    const checkpointPath = path.join(paths.backupDir, 'delete-auth-user-checkpoint.json')
    const interruptedCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(interruptedCheckpoint.schemaVersion, 2)
    assert.ok(interruptedCheckpoint.displacedGeneration)
    const displacedName = interruptedCheckpoint.displacedGeneration.temporaryName
    const displacedPath = path.join(paths.backupDir, displacedName)
    const displacedPlaintext = await readFile(displacedPath, 'utf8')
    assert.match(displacedPlaintext, /"state": "preparing"/)
    assert.match(displacedPlaintext, new RegExp(targetAuthUserId))

    const completed = runCli(options)
    assert.equal(completed.platform.sharedAccounts, 1)
    const finalCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(Object.values(finalCheckpoint.phases).every(Boolean), true)
    assert.equal(
      (await readdir(paths.backupDir)).some((name) => (
        name.startsWith('.delete-auth-user-checkpoint.json.') && name.endsWith('.tmp')
      )),
      false,
    )
    for (const terminalFile of await regularFilesBelow(
      path.join(paths.backupDir, '.trada-account-erasure-terminal'),
    )) {
      const contents = await readFile(terminalFile, 'utf8')
      assert.equal(contents, 'TRADA_ERASED_ENTRY_V1\n')
      assert.doesNotMatch(contents, /auth-user-|Target|preparing|active/)
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('checkpoint schema v1 remains readable and upgrades on the next durable publication', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-v1-upgrade-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    backupDir: path.join(tmpdir, 'backups'),
  }
  try {
    createMinimalAccountErasureFixture(paths)
    const options = {
      mode: 'apply',
      authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule,
      fapiaoruleStorageDir: path.join(tmpdir, 'fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
      backupDir: paths.backupDir,
      stokaMode: 'none',
    }
    assert.throws(
      () => runCli({
        ...options,
        afterAccountErasurePhase: ({ phase }) => {
          if (phase === 'seal') throw new Error('simulated stop before Seal checkpoint')
        },
      }),
      /simulated stop before Seal checkpoint/,
    )
    const checkpointPath = path.join(paths.backupDir, 'delete-auth-user-checkpoint.json')
    const legacyCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    legacyCheckpoint.schemaVersion = 1
    delete legacyCheckpoint.displacedGeneration
    await writeFile(checkpointPath, `${JSON.stringify(legacyCheckpoint, null, 2)}\n`, { mode: 0o600 })

    const completed = runCli(options)
    assert.equal(completed.platform.sharedAccounts, 1)
    const upgraded = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(upgraded.schemaVersion, 2)
    assert.ok(upgraded.displacedGeneration)
    assert.equal(Object.values(upgraded.phases).every(Boolean), true)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('cross-App retry recognizes an Expenses identity-only commit before its phase checkpoint', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-phase-resume-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    backupDir: path.join(tmpdir, 'backups'),
  }

  try {
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const fapiaorule = new DatabaseSync(paths.fapiaorule)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)
      createFapiaoErasureSchema(fapiaorule)
      createExpensesCoreSchema(expenses)
      platform.prepare(`insert into shared_accounts(
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'target', 'Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
      expenses.prepare(`insert into expenses_feishu_identity_links(
        connection_id, auth_user_id, feishu_user_id, feishu_user_name
      ) values ('connection-target', ?, 'feishu-target', 'Target')`).run(targetAuthUserId)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      fapiaorule.close()
      expenses.close()
    }

    const options = {
      mode: 'apply',
      authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule,
      fapiaoruleStorageDir: path.join(tmpdir, 'fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
      backupDir: paths.backupDir,
      stokaMode: 'none',
    }
    assert.throws(
      () => runCli({
        ...options,
        afterAccountErasurePhase: ({ phase }) => {
          if (phase === 'expenses') throw new Error('simulated crash after Expenses commit')
        },
      }),
      /simulated crash after Expenses commit/,
    )

    const checkpointPath = path.join(paths.backupDir, 'delete-auth-user-checkpoint.json')
    const interruptedCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(interruptedCheckpoint.phases.expenses, false)
    const afterCommit = new DatabaseSync(paths.expenses, { readOnly: true })
    try {
      assert.equal(
        scalar(afterCommit, 'select count(*) as value from expenses_feishu_identity_links where auth_user_id = ?', [targetAuthUserId]),
        0,
      )
    } finally {
      afterCommit.close()
    }

    const completed = runCli(options)
    assert.equal(completed.expenses.feishuIdentityLinks, 1)
    const completedCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(completedCheckpoint.phases.expenses, true)
    assert.equal(Object.values(completedCheckpoint.phases).every(Boolean), true)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('cross-App orchestration stops after committed Expenses cleanup requires recovery', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-expenses-cleanup-gate-'))
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
    expensesStorage: path.join(tmpdir, 'expenses-uploads'),
    backupDir: path.join(tmpdir, 'backups'),
  }
  const storedPath = path.join(paths.expensesStorage, 'batch-target', 'invoice.pdf')

  try {
    await mkdir(path.dirname(storedPath), { recursive: true })
    await writeFile(storedPath, 'sensitive Expenses upload')
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const fapiaorule = new DatabaseSync(paths.fapiaorule)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      createPlatformErasureSchema(platform)
      createFormdeskErasureSchema(formdesk)
      createSealErasureSchema(seal)
      createFapiaoErasureSchema(fapiaorule)
      createExpensesCoreSchema(expenses)
      platform.prepare(`insert into shared_accounts(
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'target', 'Target', 'hash', 'active', 'before-freeze')`).run(targetAuthUserId)
      formdesk.prepare(`insert into users(
        id, username, name, auth_user_id, password_hash
      ) values ('form-target', 'target', 'Target', ?, 'hash')`).run(targetAuthUserId)
      seal.prepare(
        "insert into seal_profiles(auth_user_id, username, display_name) values (?, 'target', 'Target')",
      ).run(targetAuthUserId)
      fapiaorule.prepare(
        `insert into fapiaorule_rule_backups(id, actor_auth_user_id, actor_display_name)
         values ('rule-target', ?, 'Target')`,
      ).run(targetAuthUserId)
      expenses.prepare(
        "insert into expenses_batches(id, owner_auth_user_id) values ('batch-target', ?)",
      ).run(targetAuthUserId)
      expenses.prepare(
        `insert into expenses_batch_items(id, batch_id, stored_path)
         values ('item-target', 'batch-target', ?)`,
      ).run(storedPath)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      fapiaorule.close()
      expenses.close()
    }

    const options = {
      mode: 'apply',
      authUserId: targetAuthUserId,
      allowExpensesTestPathFallback: true,
      platformSqlite: paths.platform,
      formdeskSqlite: paths.formdesk,
      sealSqlite: paths.seal,
      fapiaoruleSqlite: paths.fapiaorule,
      fapiaoruleStorageDir: path.join(tmpdir, 'fapiaorule-uploads'),
      expensesSqlite: paths.expenses,
      expensesStorageDir: paths.expensesStorage,
      backupDir: paths.backupDir,
      stokaMode: 'none',
    }
    let cleanupFailed = false
    assert.throws(
      () => runCli({
        ...options,
        beforeExpensesStorageMutation: ({ filePath, phase, sourcePath }) => {
          if (cleanupFailed || phase !== 'before-unlink' || sourcePath || !filePath) return
          cleanupFailed = true
          throw Object.assign(new Error('simulated committed Expenses cleanup failure'), { code: 'EIO' })
        },
      }),
      /Expenses.*recovery|required.*Expenses/i,
    )
    assert.equal(cleanupFailed, true)

    const checkpointPath = path.join(paths.backupDir, 'delete-auth-user-checkpoint.json')
    const interrupted = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(interrupted.phases.expenses, false)
    for (const phase of ['fapiaorule', 'seal', 'formdesk', 'platform']) {
      assert.equal(interrupted.phases[phase], false, `${phase} must not run after Expenses cleanup warning`)
    }
    const expensesAfterCommit = new DatabaseSync(paths.expenses, { readOnly: true })
    const platformFrozen = new DatabaseSync(paths.platform, { readOnly: true })
    const formdeskUntouched = new DatabaseSync(paths.formdesk, { readOnly: true })
    const sealUntouched = new DatabaseSync(paths.seal, { readOnly: true })
    const fapiaoUntouched = new DatabaseSync(paths.fapiaorule, { readOnly: true })
    try {
      assert.equal(scalar(expensesAfterCommit, 'select count(*) as value from expenses_batches'), 0)
      assert.equal(platformFrozen.prepare('select status from shared_accounts where id = ?').get(targetAuthUserId).status, 'disabled')
      assert.equal(scalar(formdeskUntouched, 'select count(*) as value from users where auth_user_id = ?', [targetAuthUserId]), 1)
      assert.equal(scalar(sealUntouched, 'select count(*) as value from seal_profiles where auth_user_id = ?', [targetAuthUserId]), 1)
      assert.equal(scalar(fapiaoUntouched, 'select count(*) as value from fapiaorule_rule_backups where actor_auth_user_id = ?', [targetAuthUserId]), 1)
    } finally {
      expensesAfterCommit.close()
      platformFrozen.close()
      formdeskUntouched.close()
      sealUntouched.close()
      fapiaoUntouched.close()
    }
    const retained = await regularFilesBelow(path.join(
      paths.expensesStorage,
      '.trada-account-erasure-quarantine',
    ))
    assert.equal(retained.some((filePath) => (
      !path.basename(filePath).startsWith('.trada-erased-entry-') &&
      path.basename(filePath) !== 'quarantine-journal.json'
    )), true)

    const completed = runCli(options)
    assert.deepEqual(completed.expenses.warnings, [])
    const finalCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(Object.values(finalCheckpoint.phases).every(Boolean), true)
    assert.deepEqual(
      await regularFilesBelow(path.join(
        paths.expensesStorage,
        '.trada-account-erasure-quarantine',
      )),
      [],
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('cross-App apply completes every schema preflight before freezing the PassAuth account', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-preflight-first-'))
  const platformPath = path.join(tmpdir, 'platform.sqlite')
  const formdeskPath = path.join(tmpdir, 'formdesk.sqlite')
  const sealPath = path.join(tmpdir, 'seal.sqlite')
  const fapiaoPath = path.join(tmpdir, 'fapiaorule.sqlite')
  const expensesPath = path.join(tmpdir, 'expenses.sqlite')
  try {
    const platform = new DatabaseSync(platformPath)
    const formdesk = new DatabaseSync(formdeskPath)
    const seal = new DatabaseSync(sealPath)
    const fapiao = new DatabaseSync(fapiaoPath)
    const expenses = new DatabaseSync(expensesPath)
    try {
      createPlatformErasureSchema(platform)
      formdesk.exec('create table users (id text primary key, auth_user_id text)')
      createSealErasureSchema(seal)
      createFapiaoErasureSchema(fapiao)
      createExpensesCoreSchema(expenses)
      platform.prepare(`insert into shared_accounts(
        id, username, display_name, password_hash, status, updated_at
      ) values (?, 'target', 'Target', 'hash', 'active', 'before')`).run(targetAuthUserId)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      fapiao.close()
      expenses.close()
    }
    assert.throws(
      () => runCli({
        mode: 'apply',
        authUserId: targetAuthUserId,
        allowExpensesTestPathFallback: true,
        platformSqlite: platformPath,
        formdeskSqlite: formdeskPath,
        sealSqlite: sealPath,
        fapiaoruleSqlite: fapiaoPath,
        fapiaoruleStorageDir: path.join(tmpdir, 'fapiao-uploads'),
        expensesSqlite: expensesPath,
        expensesStorageDir: path.join(tmpdir, 'expenses-uploads'),
        backupDir: path.join(tmpdir, 'backups'),
        stokaMode: 'none',
      }),
      /FormDesk schema is incomplete/,
    )
    const unchanged = new DatabaseSync(platformPath, { readOnly: true })
    try {
      assert.deepEqual(
        { ...unchanged.prepare('select status, updated_at from shared_accounts where id = ?').get(targetAuthUserId) },
        { status: 'active', updated_at: 'before' },
      )
    } finally {
      unchanged.close()
    }
    await assert.rejects(stat(path.join(tmpdir, 'backups', 'delete-auth-user-checkpoint.json')), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Stoka SQL clears all user references before deleting the profile', () => {
  const summarySql = buildStokaSummarySql()
  const applySql = buildStokaApplySql()
  const snapshotSql = buildStokaTargetSnapshotSql()

  assert.match(summarySql, /from users\s+where auth_user_id = :'auth_user_id'/)
  assert.match(summarySql, /'operation_logs'/)
  assert.match(
    snapshotSql,
    /'operation_logs'.*exists\s*\(\s*select 1 from target.*target\.username.*target\.display_name/s,
  )
  assert.match(summarySql, /user_permission_overrides/)
  assert.match(summarySql, /'inventory_import_previews'.*from inventory_import_previews/s)
  assert.match(summarySql, /'inventory_import_templates_created_by'.*from inventory_import_templates/s)
  assert.match(summarySql, /inventory_snapshots_operator_id/)
  assert.match(summarySql, /feishu_bitable_settings_updated_by/)
  assert.match(summarySql, /feishu_bitable_sync_runs_triggered_by/)
  assert.match(summarySql, /shipment_import_mappings_updated_by/)
  assert.match(summarySql, /shipment_schedule_previews/)
  assert.match(summarySql, /shipment_schedule_snapshots_confirmed_by/)
  assert.match(summarySql, /shipments_inventory_entered_by/)
  assert.match(summarySql, /platform_account_id = :'auth_user_id'/)
  assert.match(summarySql, /platform_session_reauth_blocks/)
  assert.match(applySql, /update customer_plans\s+set created_by = null/)
  assert.match(applySql, /update customer_plan_split_templates\s+set created_by = null/)
  assert.match(applySql, /update actual_pickups\s+set created_by = null,\s+cancelled_by = null/)
  assert.match(applySql, /delete from inventory_import_previews\s+where actor_id in \(select id from target\)/)
  assert.match(applySql, /update inventory_import_templates\s+set created_by = null/)
  assert.match(applySql, /union all select 1 from inventory_import_previews where actor_id in \(select id from target\)/)
  assert.match(applySql, /union all select 1 from inventory_import_templates where created_by in \(select id from target\)/)
  assert.match(applySql, /union all select 1 from feishu_bitable_settings where updated_by in \(select id from target\)/)
  assert.match(applySql, /union all select 1 from feishu_bitable_sync_runs where triggered_by in \(select id from target\)/)
  assert.match(applySql, /update inventory_snapshots\s+set operator_id = null/)
  assert.match(applySql, /update feishu_bitable_settings\s+set updated_by = null/)
  assert.match(applySql, /update feishu_bitable_sync_runs\s+set triggered_by = null/)
  assert.match(applySql, /update shipment_import_mappings\s+set updated_by = null/)
  assert.match(applySql, /delete from shipment_schedule_previews\s+where actor_id in \(select id from target\)/)
  assert.match(applySql, /update shipment_schedule_snapshots\s+set confirmed_by = null/)
  assert.match(applySql, /union all select 1 from shipment_schedule_previews where actor_id in \(select id from target\)/)
  assert.match(applySql, /union all select 1 from shipment_schedule_snapshots where confirmed_by in \(select id from target\)/)
  assert.match(applySql, /update shipments\s+set inventory_reminder_notified_by = null,\s+inventory_entered_by = null/)
  assert.match(applySql, /update calculation_runs\s+set triggered_by = null/)
  assert.match(applySql, /update allocations\s+set adjusted_by = null/)
  assert.match(applySql, /update backup_files\s+set created_by = null/)
  assert.match(applySql, /update restore_jobs\s+set requested_by = null/)
  assert.match(
    applySql,
    /update operation_logs\s+set user_id = case\s+when operation_logs\.user_id = target\.id then null/,
  )
  assert.match(applySql, /jsonb_each/)
  assert.match(applySql, /jsonb_array_elements/)
  assert.match(applySql, /trada_scrub_identity_jsonb\(\s*old_value/)
  assert.doesNotMatch(applySql, /replace\(\s*old_value::text/)
  assert.doesNotMatch(applySql, /replace\(\s*new_value::text/)
  assert.match(applySql, /target changed after the initial backup set/i)
  assert.match(applySql, /current_setting\('trada.pseudonym_auth_user_id'\)/)
  assert.doesNotMatch(applySql, /delete from operation_logs/)
  assert.match(
    applySql,
    /delete from platform_session_reauth_blocks\s+where stoka_user_id in \(select id from target\)\s+or platform_account_id/,
  )
  assert.match(applySql, /delete from user_permission_overrides/)
  assert.match(applySql, /delete from users/)
  for (const ownershipTable of [
    'user_permission_overrides',
    'inventory_import_previews',
    'inventory_import_templates',
    'inventory_snapshots',
    'feishu_bitable_settings',
    'feishu_bitable_sync_runs',
    'shipment_import_mappings',
    'shipment_schedule_previews',
    'shipment_schedule_snapshots',
    'shipments',
    'shortages',
    'alerts',
    'platform_session_reauth_blocks',
  ]) {
    assert.match(snapshotSql, new RegExp(ownershipTable))
  }
})

test('Stoka identity helpers always resolve in the PostgreSQL temporary schema', () => {
  const sql = [buildStokaSummarySql(targetAuthUserId), buildStokaTargetSnapshotSql(targetAuthUserId), buildStokaApplySql(targetAuthUserId)].join('\n')
  assert.doesNotMatch(sql, /(?<![\w.])trada_(?:jsonb_contains_identity|scrub_identity_text|scrub_identity_jsonb)\(/)
  assert.match(sql, /pg_temp\.trada_jsonb_contains_identity\(/)
  assert.match(sql, /pg_temp\.trada_scrub_identity_jsonb\(/)
})

test('Stoka SQL can render a quoted auth id literal for psql command execution', () => {
  const authUserId = "auth-user-o'hare"
  const summarySql = buildStokaSummarySql(authUserId)
  const applySql = buildStokaApplySql(authUserId)

  assert.match(summarySql, /where auth_user_id = 'auth-user-o''hare'/)
  assert.doesNotMatch(summarySql, /:'auth_user_id'/)
  assert.match(applySql, /set_config\('trada.auth_user_id', 'auth-user-o''hare', true\)/)
  assert.match(applySql, /set_config\('trada.pseudonym_auth_user_id', 'auth-user-deleted-[a-f0-9]{16}', true\)/)
  assert.doesNotMatch(applySql, /:'auth_user_id'/)
})

test('Stoka psql failures redact SQL, variable values, snapshots, and process output', () => {
  const passwordHash = 'argon2id-secret-password-hash'
  const snapshotBase64 = Buffer.from(JSON.stringify({ password_hash: passwordHash })).toString('base64')
  const sensitiveSql = `select * from users where snapshot = '${snapshotBase64}'`
  const sensitiveOutput = `database failure ${passwordHash} ${snapshotBase64}`
  let capturedArgs = null

  assert.throws(
    () => runStokaPsql({
      sql: sensitiveSql,
      authUserId: targetAuthUserId,
      composeDir: '/tmp/stoka-compose',
      envFile: '/tmp/stoka.env',
      dbUser: 'stoka',
      dbName: 'stoka',
      useSudo: false,
      spawnCommand: (_command, args) => {
        capturedArgs = args
        return { status: 7, signal: null, stdout: sensitiveOutput, stderr: sensitiveOutput }
      },
    }),
    (error) => {
      assert.match(error.message, /Stoka psql failed.*status=7.*redacted/i)
      for (const secret of [passwordHash, snapshotBase64, sensitiveSql, sensitiveOutput, 'select * from users']) {
        assert.equal(error.message.includes(secret), false)
      }
      assert.equal(error.message.includes('auth_user_id='), false)
      return true
    },
  )
  assert.equal(capturedArgs.includes(sensitiveSql), true, 'test must inject the secret SQL into psql args')
})

test('Stoka users FK contract is derived from the current Drizzle source schema', () => {
  const currentEntries = currentStokaUserReferenceContractFromSchema()
  assert.ok(currentEntries.length > 0)
  assert.deepEqual(stokaUserReferenceContract(), currentEntries)

  const currentContract = currentEntries.join('|')
  assert.equal(assertStokaUserReferenceContract(currentContract), true)
  assert.throws(
    () => assertStokaUserReferenceContract(
      `${currentContract}|public.future_records.approved_by:YES:NO ACTION`,
    ),
    /unknown: public\.future_records\.approved_by:YES:NO ACTION/,
  )
})

test('Stoka erasure summary is an executable complete-contract zero-residual gate', () => {
  const zeroSummary = Object.fromEntries([
    'actual_pickups_cancelled_by',
    'actual_pickups_created_by',
    'alerts_owner',
    'allocations_adjusted_by',
    'backup_files_created_by',
    'calculation_runs_triggered_by',
    'customer_plan_split_templates_created_by',
    'customer_plans_created_by',
    'feishu_bitable_settings_updated_by',
    'feishu_bitable_sync_runs_triggered_by',
    'inventory_import_previews',
    'inventory_import_templates_created_by',
    'inventory_snapshots_operator_id',
    'operation_logs',
    'platform_session_reauth_blocks',
    'restore_jobs_requested_by',
    'shipment_import_mappings_updated_by',
    'shipment_schedule_previews',
    'shipment_schedule_snapshots_confirmed_by',
    'shipments_inventory_entered_by',
    'shipments_inventory_reminder_notified_by',
    'shortages_owner',
    'user_customer_scopes',
    'user_default_managed_customers',
    'user_permission_overrides',
    'user_preferences',
    'users',
  ].map((key) => [key, 0]))

  assert.deepEqual(assertStokaErasureSummary(zeroSummary, { requireErased: true }), { erased: true })
  assert.throws(
    () => assertStokaErasureSummary({ ...zeroSummary, operation_logs: 1 }, { requireErased: true }),
    /residual ownership.*operation_logs/i,
  )
  for (const key of ['shipment_schedule_previews', 'shipment_schedule_snapshots_confirmed_by']) {
    assert.throws(
      () => assertStokaErasureSummary({ ...zeroSummary, [key]: 1 }, { requireErased: true }),
      new RegExp(`residual ownership.*${key}`, 'i'),
    )
  }
  const { users: _users, ...incomplete } = zeroSummary
  assert.throws(
    () => assertStokaErasureSummary(incomplete),
    /explicit ownership contract/i,
  )
})

test('Stoka operation-log SQL scrubs nested name-only JSON without breaking quotes or backslashes', async () => {
  const { DataType, newDb } = await import('pg-mem')
  const memory = newDb({ noAstCoverageCheck: true })
  const temporaryFunctions = memory.createSchema('pg_temp')
  const pseudonym = pseudonymizedAuthUserId(targetAuthUserId)
  const username = 'only"name\\user'
  const displayName = 'Only "Display" \\ Folder'
  const settings = new Map([
    ['trada.auth_user_id', targetAuthUserId],
    ['trada.pseudonym_auth_user_id', pseudonym],
  ])
  const scrubText = (input, authUserId, replacement, localUserId, targetUsername, targetDisplayName) => {
    if (input === null || input === undefined) return null
    let scrubbed = String(input)
    for (const [needle, value] of [
      [authUserId, replacement],
      [localUserId, replacement],
      [targetDisplayName, '已删除账号'],
      [targetUsername, ''],
    ]) {
      if (needle) scrubbed = scrubbed.split(needle).join(value)
    }
    return scrubbed
  }
  const scrubJson = (value, ...identity) => {
    if (Array.isArray(value)) return value.map((entry) => scrubJson(entry, ...identity))
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
        scrubText(key, ...identity),
        scrubJson(entry, ...identity),
      ]))
    }
    return typeof value === 'string' ? scrubText(value, ...identity) : value
  }
  const containsIdentity = (value, identity) => {
    if (!identity || value === null || value === undefined) return false
    if (Array.isArray(value)) return value.some((entry) => containsIdentity(entry, identity))
    if (value && typeof value === 'object') {
      return Object.entries(value).some(([key, entry]) => (
        key.includes(identity) || containsIdentity(entry, identity)
      ))
    }
    return typeof value === 'string' && value.includes(identity)
  }
  temporaryFunctions.registerFunction({
    name: 'trada_jsonb_contains_identity',
    args: [DataType.jsonb, DataType.text],
    returns: DataType.bool,
    allowNullArguments: true,
    implementation: containsIdentity,
  })
  memory.public.registerFunction({
    name: 'current_setting',
    args: [DataType.text],
    returns: DataType.text,
    implementation: (key) => settings.get(key) ?? null,
  })
  memory.public.registerFunction({
    name: 'strpos',
    args: [DataType.text, DataType.text],
    returns: DataType.integer,
    implementation: (value, needle) => value.indexOf(needle) + 1,
  })
  temporaryFunctions.registerFunction({
    name: 'trada_scrub_identity_text',
    args: Array(6).fill(DataType.text),
    returns: DataType.text,
    allowNullArguments: true,
    implementation: scrubText,
  })
  temporaryFunctions.registerFunction({
    name: 'trada_scrub_identity_jsonb',
    args: [DataType.jsonb, ...Array(5).fill(DataType.text)],
    returns: DataType.jsonb,
    allowNullArguments: true,
    implementation: scrubJson,
  })
  memory.public.none(`
    create table users (
      id text primary key, username text not null, display_name text not null, auth_user_id text
    );
    create table operation_logs (
      id text primary key, user_id text, old_value jsonb, new_value jsonb, reason text
    );
  `)
  const { Pool } = memory.adapters.createPg()
  const pool = new Pool()
  try {
    memory.public.getTable('users').insert({
      id: 'stoka-target',
      username,
      display_name: displayName,
      auth_user_id: targetAuthUserId,
    })
    const oldValue = {
      nested: [{ label: `approved for ${displayName}` }],
      escaped: 'Keep "quote" \\ slash',
      [displayName]: 'identity-key',
    }
    const newValue = [displayName, { account: username }]
    memory.public.getTable('operation_logs').insert({
      id: 'log-name-only',
      user_id: 'other-user',
      old_value: oldValue,
      new_value: newValue,
      reason: null,
    })
    memory.public.getTable('operation_logs').insert({
      id: 'log-owned',
      user_id: 'stoka-target',
      old_value: { safe: true },
      new_value: null,
      reason: null,
    })

    await pool.query(buildStokaOperationLogScrubSql())
    const { rows } = await pool.query(
      'select id, user_id, old_value, new_value, reason from operation_logs order by id',
    )
    const row = rows.find((entry) => entry.id === 'log-name-only')
    const ownedRow = rows.find((entry) => entry.id === 'log-owned')
    const retained = JSON.stringify([row.old_value, row.new_value, row.reason])
    assert.equal(row.user_id, 'other-user')
    assert.equal(ownedRow.user_id, null)
    assert.equal(row.old_value.escaped, 'Keep "quote" \\ slash')
    assert.equal(retained.includes(displayName), false)
    assert.equal(retained.includes(username), false)
    assert.equal(retained.includes('已删除账号'), true)
  } finally {
    await pool.end()
  }
})

test('backs up SQLite databases without requiring the sqlite3 CLI', async () => {
  await withTempSqlite('source.sqlite', (db) => {
    db.exec('create table records (id text primary key, name text not null)')
    db.prepare("insert into records (id, name) values ('record-1', 'Target')").run()
  }, async (sqlitePath) => {
    const backupPath = path.join(path.dirname(sqlitePath), 'backup.sqlite')

    const verification = backupSqliteDatabase(sqlitePath, backupPath)

    assert.equal(verification.path, backupPath)
    assert.ok(verification.sizeBytes > 0)
    assert.match(verification.sha256, /^[a-f0-9]{64}$/)
    assert.equal(verification.quickCheck, 'ok')
    assert.equal((await stat(backupPath)).mode & 0o777, 0o600)

    const backup = new DatabaseSync(backupPath)
    try {
      assert.equal(scalar(backup, 'select count(*) as value from records'), 1)
    } finally {
      backup.close()
    }
  })
})

test('account-erasure checkpoint exchange preserves a concurrent FOREIGN replacement', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-race-'))
  const checkpointPath = path.join(tmpdir, 'delete-auth-user-checkpoint.json')
  const displacedExpectedPath = path.join(tmpdir, 'expected-checkpoint.json')
  const preservedForeignPath = path.join(tmpdir, 'preserved-foreign-checkpoint.json')
  const foreignContents = 'FOREIGN checkpoint bytes\n'

  try {
    writeAccountErasureCheckpoint(tmpdir, { revision: 1 })
    const originalContents = await readFile(checkpointPath)
    assert.throws(
      () => writeAccountErasureCheckpoint(tmpdir, { revision: 2 }, {
        beforeStorageMutation: ({ phase }) => {
          if (phase !== 'before-checkpoint-exchange') return
          renameSync(checkpointPath, displacedExpectedPath)
          writeFileSync(checkpointPath, foreignContents, { flag: 'wx', mode: 0o600 })
        },
      }),
      /replacement destination changed|pinned identity/,
    )
    assert.equal(await readFile(checkpointPath, 'utf8'), foreignContents)
    assert.deepEqual(await readFile(displacedExpectedPath), originalContents)

    await rename(checkpointPath, preservedForeignPath)
    await rename(displacedExpectedPath, checkpointPath)
    writeAccountErasureCheckpoint(tmpdir, { revision: 2 })
    const published = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(published.revision, 2)
    assert.match(
      published.displacedGeneration.temporaryName,
      /^\.delete-auth-user-checkpoint\.json\.[0-9a-f-]+\.tmp$/,
    )
    assert.equal(await readFile(preservedForeignPath, 'utf8'), foreignContents)

    const terminalRoot = path.join(tmpdir, '.trada-account-erasure-terminal')
    const terminalNames = await readdir(terminalRoot)
    assert.equal(terminalNames.length, 2)
    for (const terminalName of terminalNames) {
      assert.equal(
        await readFile(path.join(terminalRoot, terminalName), 'utf8'),
        'TRADA_ERASED_ENTRY_V1\n',
      )
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('account-erasure checkpoint recovery rejects a FOREIGN strict-UUID plaintext generation', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-checkpoint-foreign-temp-'))
  const foreignName = '.delete-auth-user-checkpoint.json.11111111-1111-4111-8111-111111111111.tmp'
  const foreignPath = path.join(tmpdir, foreignName)
  const foreignContents = 'FOREIGN strict UUID checkpoint bytes\n'
  try {
    await writeFile(foreignPath, foreignContents, { mode: 0o600 })
    assert.throws(
      () => writeAccountErasureCheckpoint(tmpdir, { revision: 1 }),
      /not an authenticated terminal marker|offline recovery required/i,
    )
    assert.equal(await readFile(foreignPath, 'utf8'), foreignContents)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('terminal marker bridge loops short writes and verifies the held descriptor bytes', async () => {
  const source = await readFile(new URL('./delete-auth-user.mjs', import.meta.url), 'utf8')
  assert.match(source, /def write_all\(descriptor, contents, writer=os\.write\):/)
  assert.match(source, /written = writer\(descriptor, contents\[offset:\]\)/)
  assert.match(source, /lambda descriptor, chunk: os\.write\(descriptor, chunk\[:1\]\)/)
  assert.match(source, /final_value\.st_size != len\(TERMINAL_MARKER\)/)
  assert.match(source, /descriptor_sha256\(descriptor\) != hashlib\.sha256\(TERMINAL_MARKER\)\.hexdigest\(\)/)
  assert.doesNotMatch(source, /os\.write\(descriptor, marker\)/)
})

test('delete-auth backups use a private directory and private artifact modes', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-private-backups-'))
  const backupDir = path.join(tmpdir, 'backups')
  const sourcePaths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
  }

  try {
    for (const [kind, sqlitePath] of Object.entries(sourcePaths)) {
      const db = new DatabaseSync(sqlitePath)
      try {
        if (kind === 'expenses') {
          createExpensesCoreSchema(db)
        } else {
          const requiredTable = kind === 'platform'
            ? 'shared_accounts'
            : kind === 'formdesk'
              ? 'users'
              : kind === 'seal'
              ? 'seal_profiles'
                : 'fapiaorule_audit_logs'
          db.exec(`create table ${requiredTable} (id text primary key)`)
        }
      } finally {
        db.close()
      }
    }
    await mkdir(backupDir, { mode: 0o777 })
    await chmod(backupDir, 0o777)

    const result = backupBeforeApply({
      backupDir,
      formdeskSqlite: sourcePaths.formdesk,
      platformSqlite: sourcePaths.platform,
      sealSqlite: sourcePaths.seal,
      fapiaoruleSqlite: sourcePaths.fapiaorule,
      expensesSqlite: sourcePaths.expenses,
      stokaMode: 'none',
    })

    assert.equal((await stat(backupDir)).mode & 0o777, 0o700)
    for (const artifact of Object.values(result.artifacts).filter(Boolean)) {
      assert.equal((await stat(artifact.path)).mode & 0o777, 0o600)
    }
    assert.equal((await stat(result.manifestPath)).mode & 0o777, 0o600)
    assert.equal(result.artifacts.fapiaorule.databaseIdentity, 'fapiaorule')
    assert.equal(result.artifacts.fapiaorule.schemaIdentity, 'fapiaorule_audit_logs')
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('SQLite backup identity validation rejects a swapped database schema', async () => {
  await withTempSqlite('swapped.sqlite', (db) => {
    db.exec('create table users (id text primary key)')
  }, async (sqlitePath) => {
    const backupPath = path.join(path.dirname(sqlitePath), 'passauth-backup.sqlite')
    assert.throws(
      () => backupSqliteDatabase(sqlitePath, backupPath, {
        databaseIdentity: 'passauth',
        requiredTable: 'shared_accounts',
      }),
      /passauth.*shared_accounts|schema identity/i,
    )
  })
})

test('shared Stoka backup writer rejects a SET-only pg_dump stub before writing an artifact', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-stoka-stub-'))
  const backupPath = path.join(tmpdir, 'stoka.sql')

  try {
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.writeVerifiedStokaPostgresBackup, 'function')
    assert.throws(
      () => integrity.writeVerifiedStokaPostgresBackup('SET statement_timeout = 0;\n', backupPath),
      /PostgreSQL dump header|database version|critical Stoka|COPY/i,
    )
    await assert.rejects(readFile(backupPath), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('private atomic writer refuses a dangling target entry without replacing it', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-private-atomic-dangling-'))
  const targetPath = path.join(tmpdir, 'backup-manifest.json')

  try {
    await symlink('missing-manifest.json', targetPath)
    const integrity = await import('./backup-integrity.mjs')

    assert.throws(
      () => integrity.writePrivateFileAtomic(targetPath, 'replacement\n'),
      /overwrite|exist|symbolic link/i,
    )
    assert.equal((await lstat(targetPath)).isSymbolicLink(), true)
    assert.deepEqual(
      (await readdir(tmpdir)).filter((entry) => entry.endsWith('.tmp')),
      [],
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('private atomic writer publishes exactly one winner under concurrent no-overwrite calls', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-private-atomic-concurrent-'))
  const targetPath = path.join(tmpdir, 'backup-manifest.json')
  const startPath = path.join(tmpdir, 'start')
  const workerCount = 8
  const workerSource = `
    import { existsSync, writeFileSync } from 'node:fs'
    import { writePrivateFileAtomic } from './scripts/ops/backup-integrity.mjs'
    const [targetPath, startPath, readyPath, marker] = process.argv.slice(1)
    writeFileSync(readyPath, '')
    const waitArray = new Int32Array(new SharedArrayBuffer(4))
    while (!existsSync(startPath)) Atomics.wait(waitArray, 0, 0, 5)
    try {
      writePrivateFileAtomic(targetPath, Buffer.alloc(8 * 1024 * 1024, Number(marker)))
      process.exit(0)
    } catch {
      process.exit(3)
    }
  `

  try {
    const workers = Array.from({ length: workerCount }, (_, index) => {
      const readyPath = path.join(tmpdir, `ready-${index}`)
      const child = spawn(process.execPath, [
        '--input-type=module',
        '-e',
        workerSource,
        targetPath,
        startPath,
        readyPath,
        String(index + 1),
      ], { cwd: process.cwd(), stdio: 'ignore' })
      return {
        child,
        readyPath,
        completion: new Promise((resolve, reject) => {
          child.once('error', reject)
          child.once('exit', (code, signal) => resolve({ code, signal }))
        }),
      }
    })

    const readyDeadline = Date.now() + 5_000
    while (Date.now() < readyDeadline) {
      const ready = await Promise.all(workers.map(async ({ readyPath }) => {
        try {
          return (await stat(readyPath)).isFile()
        } catch {
          return false
        }
      }))
      if (ready.every(Boolean)) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(
      (await Promise.all(workers.map(async ({ readyPath }) => {
        try {
          return (await stat(readyPath)).isFile()
        } catch {
          return false
        }
      }))).every(Boolean),
      true,
      'all atomic writer workers must reach the start barrier',
    )

    await writeFile(startPath, 'go\n')
    const results = await Promise.all(workers.map(({ completion }) => completion))
    assert.equal(results.filter(({ code }) => code === 0).length, 1)
    assert.equal(results.filter(({ code }) => code === 3).length, workerCount - 1)
    assert.equal((await readFile(targetPath)).length, 8 * 1024 * 1024)
    assert.equal((await stat(targetPath)).nlink, 1)
    assert.deepEqual(
      (await readdir(tmpdir)).filter((entry) => entry.endsWith('.tmp')),
      [],
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('private atomic writer rejects a published artifact with an unexpected extra hard link', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-private-atomic-hardlink-'))
  const targetPath = path.join(tmpdir, 'backup-manifest.json')
  const extraPath = path.join(tmpdir, 'unexpected-hardlink.json')

  try {
    const integrity = await import('./backup-integrity.mjs')
    assert.throws(
      () => integrity.writePrivateFileAtomic(targetPath, 'verified\n', {
        linkSyncFn: (temporaryPath, destinationPath) => {
          execFileSync('ln', [temporaryPath, destinationPath])
          execFileSync('ln', [temporaryPath, extraPath])
        },
      }),
      /hard link|link count|nlink|private file/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('stable private file validation rejects an inode replacement during inspection', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-stable-private-file-'))
  const filePath = path.join(tmpdir, 'artifact.sqlite')
  const replacementPath = path.join(tmpdir, 'replacement.sqlite')
  const displacedPath = path.join(tmpdir, 'displaced.sqlite')

  try {
    await writeFile(filePath, 'original')
    await writeFile(replacementPath, 'replacement')
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.withStablePrivateRegularFile, 'function')

    assert.throws(
      () => integrity.withStablePrivateRegularFile(filePath, () => {
        renameSync(filePath, displacedPath)
        renameSync(replacementPath, filePath)
      }),
      /changed|identity|stable|replaced/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('delete-auth backup workflow writes a versioned identity and hash manifest through the shared gate', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-manifest-'))

  try {
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.writeBackupIntegrityManifest, 'function')
    const artifactPath = path.join(tmpdir, 'passauth.sqlite')
    await writeFile(artifactPath, 'verified-fixture')
    const result = integrity.writeBackupIntegrityManifest({
      artifacts: {
        passauth: {
          databaseIdentity: 'passauth',
          format: 'sqlite3',
          path: artifactPath,
          schemaIdentity: 'shared_accounts',
          sha256: integrity.sha256Buffer(Buffer.from('verified-fixture')),
          sizeBytes: 16,
          source: 'passauth-sqlite',
        },
      },
      directory: tmpdir,
      operation: 'delete-auth-user',
    })
    assert.equal(result.manifest.schemaVersion, 2)
    assert.equal(result.manifest.artifacts.passauth.filename, 'passauth.sqlite')
    assert.equal(result.manifest.artifacts.passauth.schemaIdentity, 'shared_accounts')
    const deleteScript = await readFile(new URL('./delete-auth-user.mjs', import.meta.url), 'utf8')
    assert.match(deleteScript, /writeDeleteAuthBackupIntegrityManifest/)
    assert.doesNotMatch(deleteScript, /\bwriteBackupIntegrityManifest\(/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('delete-auth manifest publication preserves a FOREIGN temporary basename without deleting data', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-delete-auth-manifest-temp-race-'))
  const backupDir = path.join(tmpdir, 'backups')
  const paths = {
    platform: path.join(tmpdir, 'platform.sqlite'),
    formdesk: path.join(tmpdir, 'formdesk.sqlite'),
    seal: path.join(tmpdir, 'seal.sqlite'),
    fapiaorule: path.join(tmpdir, 'fapiaorule.sqlite'),
    expenses: path.join(tmpdir, 'expenses.sqlite'),
  }
  const foreignContents = 'FOREIGN manifest temp bytes\n'
  let foreignTempPath
  let displacedExpectedPath

  try {
    const platform = new DatabaseSync(paths.platform)
    const formdesk = new DatabaseSync(paths.formdesk)
    const seal = new DatabaseSync(paths.seal)
    const fapiaorule = new DatabaseSync(paths.fapiaorule)
    const expenses = new DatabaseSync(paths.expenses)
    try {
      platform.exec('create table shared_accounts (id text primary key)')
      platform.prepare("insert into shared_accounts(id) values ('keep-account')").run()
      formdesk.exec('create table users (id text primary key)')
      seal.exec('create table seal_profiles (auth_user_id text primary key)')
      fapiaorule.exec('create table fapiaorule_audit_logs (id text primary key)')
      createExpensesCoreSchema(expenses)
    } finally {
      platform.close()
      formdesk.close()
      seal.close()
      fapiaorule.close()
      expenses.close()
    }

    assert.throws(
      () => backupBeforeApply({
        backupDir,
        platformSqlite: paths.platform,
        formdeskSqlite: paths.formdesk,
        sealSqlite: paths.seal,
        fapiaoruleSqlite: paths.fapiaorule,
        expensesSqlite: paths.expenses,
        stokaMode: 'none',
      }, {
        beforeBackupControlMutation: ({ phase, temporaryPath }) => {
          if (phase !== 'before-manifest-publish') return
          foreignTempPath = temporaryPath
          displacedExpectedPath = `${temporaryPath}.expected-displaced`
          renameSync(temporaryPath, displacedExpectedPath)
          writeFileSync(temporaryPath, foreignContents, { flag: 'wx', mode: 0o600 })
        },
      }),
      /FOREIGN entry restored|did not match the expected identity/,
    )
    assert.equal(await readFile(foreignTempPath, 'utf8'), foreignContents)
    assert.equal(JSON.parse(await readFile(displacedExpectedPath, 'utf8')).operation, 'delete-auth-user')
    await assert.rejects(stat(path.join(backupDir, 'backup-manifest.json')), /ENOENT/)
    const platformAfter = new DatabaseSync(paths.platform, { readOnly: true })
    try {
      assert.equal(scalar(platformAfter, 'select count(*) as value from shared_accounts'), 1)
    } finally {
      platformAfter.close()
    }
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy production units force production env and secure FormDesk cookies', async () => {
  const script = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
  const passauthPreflight = await readFile(new URL('./passauth-production-preflight.mjs', import.meta.url), 'utf8')
  const passauthUnit = script.match(/sudo tee \/etc\/systemd\/system\/passauth\.service[\s\S]*?\nPASSAUTH_UNIT/)?.[0] ?? ''
  const formdeskUnit = script.match(/sudo tee \/etc\/systemd\/system\/formdesk\.service[\s\S]*?\nFORMDESK_UNIT/)?.[0] ?? ''

  assert.match(passauthUnit, /Environment=NODE_ENV=production/)
  assert.match(script, /preflight_passauth_production_env/)
  assert.match(script, /node scripts\/ops\/passauth-production-preflight\.mjs/)
  assert.match(passauthPreflight, /PLATFORM_SESSION_COOKIE_SECURE/)
  assert.match(formdeskUnit, /Environment=SESSION_COOKIE_SECURE=true/)
  assert.doesNotMatch(formdeskUnit, /Environment=SESSION_COOKIE_SECURE=false/)
  assert.match(script, /FormDesk login smoke test/)
})

test('deploy waits for every backend and the HTTPS edge before reporting success', async () => {
  const script = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
  const launcher = await readFile(new URL('./deploy-production.sh', import.meta.url), 'utf8')

  assert.match(script, /wait_for_http_status\(\)/)
  assert.match(script, /systemctl is-active --quiet passauth/)
  assert.match(script, /systemctl is-active --quiet formdesk/)
  assert.match(script, /systemctl is-active --quiet seal/)
  assert.match(script, /systemctl is-active --quiet fapiaorule/)
  assert.match(script, /127\.0\.0\.1:5176\/api\/auth\/me/)
  assert.match(script, /127\.0\.0\.1:8791\/api\/bootstrap/)
  assert.match(script, /127\.0\.0\.1:3000\/api\/health/)
  assert.match(script, /127\.0\.0\.1:8792\/api\/bootstrap/)
  assert.match(script, /127\.0\.0\.1:8793\/internal\/platform\/health/)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/passauth\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/formdesk\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/stoka\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/seal\//)
  assert.match(script, /https:\/\/127\.0\.0\.1\/trada\/fapiao\//)
  assert.match(launcher, /require_value TRADA_PUBLIC_ORIGIN/)
  assert.match(launcher, /wait_for_public_status public-passauth/)
  assert.match(launcher, /wait_for_public_status public-expenses/)
  assert.match(script, /wait_for_http_status public-fapiao-retired/)
  assert.doesNotMatch(launcher, /public-fapiaorule-legacy-redirect/)
  assert.doesNotMatch(launcher.match(/wait_for_public_status\(\)[\s\S]*?^\}/m)?.[0] ?? '', /-k/)
})

test('deploy fails when the configured public-origin certificate or HTTP smoke fails', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-public-smoke-'))
  const binDir = path.join(tmpdir, 'bin')
  const keyPath = path.join(tmpdir, 'deploy.pem')
  const nginxPath = path.join(tmpdir, 'nginx.conf')

  try {
    await mkdir(binDir)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    await writeFile(path.join(binDir, 'rsync'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(path.join(binDir, 'ssh'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\necho 000\nexit 60\n')
    const committedDeploy = await writeCommittedDeployGitFixture(binDir)
    await Promise.all(['rsync', 'ssh', 'curl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const certificateFailure = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({
        binDir,
        committedDeploy,
        keyPath,
        nginxPath,
        tmpdir,
        overrides: {
          'BASH_FUNC_curl%%': '() { printf "000"; return 60; }',
        },
      }),
    })

    assert.notEqual(certificateFailure.status, 0)
    assert.match(certificateFailure.stderr, /public.*trada-selector|trada-selector.*public/i)

    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nprintf "503"\nexit 0\n')
    const httpFailure = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({
        binDir,
        committedDeploy,
        keyPath,
        nginxPath,
        tmpdir,
        overrides: {
          'BASH_FUNC_curl%%': '() { printf "503"; return 0; }',
        },
      }),
    })
    assert.notEqual(httpFailure.status, 0)
    assert.match(httpFailure.stderr, /expected \[200\], got 503/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy rejects an SSH option-like remote before invoking rsync or ssh', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-remote-injection-'))
  const binDir = path.join(tmpdir, 'bin')
  const keyPath = path.join(tmpdir, 'deploy.pem')
  const nginxPath = path.join(tmpdir, 'nginx.conf')
  const invokedPath = path.join(tmpdir, 'transport-invoked')

  try {
    await mkdir(binDir)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    for (const name of ['rsync', 'ssh']) {
      await writeFile(
        path.join(binDir, name),
        `#!/usr/bin/env bash\nprintf invoked > ${shellSingleQuote(invokedPath)}\nexit 0\n`,
      )
      await chmod(path.join(binDir, name), 0o755)
    }
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nprintf "200"\n')
    await chmod(path.join(binDir, 'curl'), 0o755)

    const committedDeploy = await writeCommittedDeployGitFixture(binDir)
    const result = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({
        binDir,
        committedDeploy,
        keyPath,
        nginxPath,
        tmpdir,
        overrides: { TRADA_DEPLOY_REMOTE: '-oProxyCommand=touch /tmp/injected' },
      }),
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /TRADA_DEPLOY_REMOTE.*user@host|invalid deploy remote/i)
    await assert.rejects(readFile(invokedPath), /ENOENT/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx config install refuses to overwrite when the live-config backup fails', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-backup-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const missingBackupPath = path.join(tmpdir, 'missing', 'live.conf.bak')

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, 'new config\n')
    await writeFile(sitePath, 'old config\n')
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await chmod(path.join(binDir, 'sudo'), 0o755)

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, missingBackupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), 'old config\n')
    assert.match(result.stderr, /backup.*failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx candidate copy failure cannot partially overwrite the live config', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-candidate-copy-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const cpCountPath = path.join(tmpdir, 'cp-count')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(
      path.join(binDir, 'sudo'),
      `#!/usr/bin/env bash
if [[ "$1" == "cp" ]]; then
  count=0
  [[ -f ${shellSingleQuote(cpCountPath)} ]] && count=$(<${shellSingleQuote(cpCountPath)})
  count=$((count + 1))
  printf '%s' "$count" > ${shellSingleQuote(cpCountPath)}
  if [[ "$count" == "2" ]]; then
    destination="\${!#}"
    printf 'partial candidate' > "$destination"
    exit 74
  fi
fi
"$@"
`,
    )
    await chmod(path.join(binDir, 'sudo'), 0o755)

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` } },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
    assert.match(result.stderr, /candidate.*copy|install failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy delegates Nginx replacement to the fail-closed transaction script', async () => {
  const script = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')

  assert.match(script, /bash scripts\/ops\/install-nginx-config\.sh/)
  assert.doesNotMatch(script, /cp -f .*nginx_site.*\|\| true/)
})

test('Nginx config install reports and propagates a restore failure', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-restore-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const cpCountPath = path.join(tmpdir, 'cp-count')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(
      path.join(binDir, 'sudo'),
      `#!/usr/bin/env bash
if [[ "$1" == "cp" ]]; then
  count=0
  [[ -f ${shellSingleQuote(cpCountPath)} ]] && count=$(<${shellSingleQuote(cpCountPath)})
  count=$((count + 1))
  printf '%s' "$count" > ${shellSingleQuote(cpCountPath)}
  if [[ "$count" == "3" ]]; then exit 73; fi
fi
"$@"
`,
    )
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 1\n')
    await Promise.all(['sudo', 'nginx'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), newConfig)
    assert.match(result.stderr, /restore failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx config install restores the previous file when validation fails', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-restore-success-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 1\n')
    await Promise.all(['sudo', 'nginx'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx reload failure atomically restores and reloads the previous config', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-reload-rollback-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const reloadCountPath = path.join(tmpdir, 'reload-count')
  const oldConfig = 'server { listen 443; location /trada/ { proxy_pass http://old_trada; } }\n'
  const newConfig = 'server { listen 443; location /trada/ { proxy_pass http://new_trada; } }\n'

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, newConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(
      path.join(binDir, 'systemctl'),
      `#!/usr/bin/env bash
count=0
[[ -f ${shellSingleQuote(reloadCountPath)} ]] && count=$(<${shellSingleQuote(reloadCountPath)})
count=$((count + 1))
printf '%s' "$count" > ${shellSingleQuote(reloadCountPath)}
[[ "$count" == "1" ]] && exit 75
exit 0
`,
    )
    await Promise.all(['sudo', 'nginx', 'systemctl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
    assert.equal(await readFile(reloadCountPath, 'utf8'), '2')
    assert.match(result.stderr, /reload failed.*restor/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx replacement rejects a candidate that drops live non-Trada locations', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-preserve-locations-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const oldConfig = `server {
  location /trada/ { proxy_pass http://trada; }
  location   /hwsc/   { proxy_pass http://hwsc; }
  location ~ ^/cogentia/(api|assets)/ { proxy_pass http://cogentia; }
}
`
  const candidateConfig = `server {
  location /trada/ { proxy_pass http://new-trada; }
}
`

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, candidateConfig)
    await writeFile(sitePath, oldConfig)
    await writeFile(path.join(binDir, 'sudo'), '#!/usr/bin/env bash\n"$@"\n')
    await writeFile(path.join(binDir, 'nginx'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(path.join(binDir, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n')
    await Promise.all(['sudo', 'nginx', 'systemctl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), oldConfig)
    assert.equal(await readFile(backupPath, 'utf8'), oldConfig)
    assert.match(result.stderr, /non-Trada location.*(?:hwsc|cogentia)|preserv.*location/i)

    const preservingCandidate = `server {
  location /trada/ { proxy_pass http://new-trada; }
  location /hwsc/ { proxy_pass http://hwsc; }
  location   ~   ^/cogentia/(api|assets)/   { proxy_pass http://cogentia; }
}
`
    await writeFile(sourcePath, preservingCandidate)
    const preservingResult = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )
    assert.equal(preservingResult.status, 0, preservingResult.stderr)
    assert.equal(await readFile(sitePath, 'utf8'), preservingCandidate)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('Nginx installer fails closed when live-config existence cannot be determined', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-nginx-existence-failure-'))
  const binDir = path.join(tmpdir, 'bin')
  const sourcePath = path.join(tmpdir, 'new.conf')
  const sitePath = path.join(tmpdir, 'live.conf')
  const backupPath = path.join(tmpdir, 'live.conf.bak')
  const mutationMarker = path.join(tmpdir, 'mutation-attempted')

  try {
    await mkdir(binDir)
    await writeFile(sourcePath, 'new config\n')
    await writeFile(sitePath, 'old config\n')
    await writeFile(
      path.join(binDir, 'sudo'),
      `#!/usr/bin/env bash
if [[ "$1" == "test" ]]; then exit 76; fi
printf mutation > ${shellSingleQuote(mutationMarker)}
"$@"
`,
    )
    await chmod(path.join(binDir, 'sudo'), 0o755)

    const result = spawnSync(
      'bash',
      ['scripts/ops/install-nginx-config.sh', sourcePath, sitePath, backupPath],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      },
    )

    assert.notEqual(result.status, 0)
    assert.equal(await readFile(sitePath, 'utf8'), 'old config\n')
    await assert.rejects(readFile(backupPath), /ENOENT/)
    await assert.rejects(readFile(mutationMarker), /ENOENT/)
    assert.match(result.stderr, /existence check failed/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects empty backup artifacts before applying changes', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-backups-'))

  try {
    await writeFile(path.join(tmpdir, 'passauth.sqlite'), '')
    await writeFile(path.join(tmpdir, 'formdesk.sqlite'), '')
    await writeFile(path.join(tmpdir, 'stoka.sql'), '')
    await writeFile(
      path.join(tmpdir, 'backup-manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        artifacts: {
          passauth: { databaseIdentity: 'passauth', filename: 'passauth.sqlite', sha256: '0'.repeat(64), sizeBytes: 0, source: 'passauth-sqlite' },
          formdesk: { databaseIdentity: 'formdesk', filename: 'formdesk.sqlite', sha256: '0'.repeat(64), sizeBytes: 0, source: 'formdesk-sqlite' },
          stoka: { databaseIdentity: 'stoka', filename: 'stoka.sql', sha256: '0'.repeat(64), sizeBytes: 0, source: 'stoka-postgres' },
        },
      }),
    )
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.equal(typeof cutover.validateCutoverBackups, 'function')
    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /passauth\.sqlite.*empty|invalid/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects otherwise valid artifacts when the versioned manifest is missing', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-missing-manifest-'))

  try {
    await writeValidCutoverArtifacts(tmpdir)
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /manifest/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover accepts verified SQLite and PostgreSQL backup artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-valid-backups-'))

  try {
    await writeValidCutoverArtifacts(tmpdir)
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.equal(typeof cutover.createCutoverBackupManifest, 'function')
    const manifest = cutover.createCutoverBackupManifest(tmpdir)
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.artifacts.passauth.format, 'sqlite3')
    assert.equal(manifest.artifacts.passauth.schemaIdentity, 'shared_accounts')
    assert.equal(manifest.artifacts.formdesk.schemaIdentity, 'users')
    assert.equal(manifest.artifacts.stoka.format, 'postgresql-plain')
    assert.equal(manifest.artifacts.stoka.dumpedFromVersion, '16.4')
    assert.equal(manifest.artifacts.stoka.pgDumpVersion, '16.4')
    assert.deepEqual(manifest.artifacts.stoka.criticalTables, [
      'users', 'customers', 'products', 'warehouses', 'inventories', 'shipments', 'actual_pickups',
    ])
    assert.equal(typeof cutover.validateCutoverBackups, 'function')
    const verification = cutover.validateCutoverBackups(tmpdir)
    assert.equal(verification.passauth.quickCheck, 'ok')
    assert.equal(verification.formdesk.quickCheck, 'ok')
    assert.match(verification.passauth.sha256, /^[a-f0-9]{64}$/)
    assert.equal(verification.passauth.databaseIdentity, 'passauth')
    assert.equal(verification.formdesk.databaseIdentity, 'formdesk')
    assert.equal(verification.stoka.databaseIdentity, 'stoka')
    assert.ok(verification.stoka.sizeBytes > 0)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects swapped PassAuth and FormDesk SQLite artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-swapped-backups-'))

  try {
    const { formdeskPath, passauthPath } = await writeValidCutoverArtifacts(tmpdir)
    const cutover = await import('./passauth-required-cutover.mjs')
    cutover.createCutoverBackupManifest(tmpdir)
    const passauthContents = await readFile(passauthPath)
    const formdeskContents = await readFile(formdeskPath)
    await writeFile(passauthPath, formdeskContents)
    await writeFile(formdeskPath, passauthContents)

    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /passauth.*schema|shared_accounts/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects stub and truncated PostgreSQL dumps', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-truncated-stoka-'))

  try {
    const { stokaPath } = await writeValidCutoverArtifacts(tmpdir)
    const cutover = await import('./passauth-required-cutover.mjs')
    cutover.createCutoverBackupManifest(tmpdir)

    await writeFile(stokaPath, '-- PostgreSQL database dump\n-- Dumped from database version 16.4\n-- Dumped by pg_dump version 16.4\nSET statement_timeout = 0;\n-- PostgreSQL database dump complete\n')
    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /schema marker/i)

    await writeFile(stokaPath, '-- PostgreSQL database dump\n-- Dumped from database version 16.4\n-- Dumped by pg_dump version 16.4\nCREATE TABLE public.users (id text);\n')
    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /truncated|completion footer/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects a tiny PostgreSQL stub even when all three legacy markers are present', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-tiny-stoka-stub-'))

  try {
    const { stokaPath } = await writeValidCutoverArtifacts(tmpdir)
    await writeFile(
      stokaPath,
      '-- PostgreSQL database dump\n-- Dumped from database version 16.4\n-- Dumped by pg_dump version 16.4\nCREATE TABLE public.users (\n);\n-- PostgreSQL database dump complete\n',
    )
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.throws(() => cutover.createCutoverBackupManifest(tmpdir), /COPY|substantive|stub/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects PostgreSQL dumps without source and pg_dump version identity', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-unversioned-stoka-'))

  try {
    const { stokaPath } = await writeValidCutoverArtifacts(tmpdir)
    await writeFile(
      stokaPath,
      '-- PostgreSQL database dump\nCREATE TABLE public.users (id text);\nCOPY public.users (id) FROM stdin;\nUSER-1\n\\.\n-- PostgreSQL database dump complete\n',
    )
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.throws(() => cutover.createCutoverBackupManifest(tmpdir), /database version|pg_dump version/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects a users-only dump that lacks the critical Stoka schema and content', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-users-only-stoka-'))

  try {
    const { stokaPath } = await writeValidCutoverArtifacts(tmpdir)
    await writeFile(
      stokaPath,
      `-- PostgreSQL database dump
-- Dumped from database version 16.4
-- Dumped by pg_dump version 16.4
CREATE TABLE public.users (id text, username text);
COPY public.users (id, username) FROM stdin;
USER-1\tadmin
\\.
-- PostgreSQL database dump complete
`,
    )
    const cutover = await import('./passauth-required-cutover.mjs')

    assert.throws(() => cutover.createCutoverBackupManifest(tmpdir), /critical Stoka table|customers|substantive/i)
    assert.ok((await readFile(stokaPath)).length > 0)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects a manifest hash mismatch', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-hash-mismatch-'))

  try {
    await writeValidCutoverArtifacts(tmpdir)
    const cutover = await import('./passauth-required-cutover.mjs')
    const manifest = cutover.createCutoverBackupManifest(tmpdir)
    manifest.artifacts.passauth.sha256 = '0'.repeat(64)
    await writeFile(path.join(tmpdir, 'backup-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

    assert.throws(() => cutover.validateCutoverBackups(tmpdir), /SHA-256 mismatch for passauth/i)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover manifest mode writes the versioned artifact manifest without production env', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-manifest-cli-'))

  try {
    await writeValidCutoverArtifacts(tmpdir)
    const result = spawnSync(
      process.execPath,
      ['scripts/ops/passauth-required-cutover.mjs', 'manifest', '--backup-dir', tmpdir],
      { cwd: process.cwd(), encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } },
    )

    assert.equal(result.status, 0, result.stderr)
    const manifest = JSON.parse(await readFile(path.join(tmpdir, 'backup-manifest.json'), 'utf8'))
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.artifacts.passauth.databaseIdentity, 'passauth')
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects a symlinked backup directory', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-symlink-dir-'))
  const backupDir = path.join(tmpdir, 'backups')
  const aliasDir = path.join(tmpdir, 'backup-alias')

  try {
    await mkdir(backupDir)
    await writeValidCutoverArtifacts(backupDir)
    await symlink(backupDir, aliasDir, 'dir')

    assert.throws(
      () => createCutoverBackupManifest(aliasDir),
      /symbolic link|symlink|directory/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects symlinked backup artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-symlink-artifact-'))
  const backupDir = path.join(tmpdir, 'backups')
  const externalPath = path.join(tmpdir, 'external-passauth.sqlite')

  try {
    await mkdir(backupDir)
    const { passauthPath } = await writeValidCutoverArtifacts(backupDir)
    await rename(passauthPath, externalPath)
    await symlink(externalPath, passauthPath)

    assert.throws(
      () => createCutoverBackupManifest(backupDir),
      /symbolic link|symlink|regular file/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects hard-linked backup and control artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-hardlink-artifacts-'))
  const backupDir = path.join(tmpdir, 'backups')

  try {
    await mkdir(backupDir)
    const { passauthPath } = await writeValidCutoverArtifacts(backupDir)
    await link(passauthPath, path.join(tmpdir, 'passauth-alias.sqlite'))
    assert.throws(
      () => createCutoverBackupManifest(backupDir),
      /hard link|link count|nlink|regular file/i,
    )

    await rm(path.join(tmpdir, 'passauth-alias.sqlite'))
    createCutoverBackupManifest(backupDir)
    const manifestPath = path.join(backupDir, 'backup-manifest.json')
    await link(manifestPath, path.join(tmpdir, 'manifest-alias.json'))
    const cutover = await import('./passauth-required-cutover.mjs')
    assert.throws(
      () => cutover.validateCutoverBackups(backupDir),
      /hard link|link count|nlink|regular file/i,
    )

    await rm(path.join(tmpdir, 'manifest-alias.json'))
    const checkpointPath = path.join(backupDir, 'passauth-required-cutover-checkpoints.json')
    await writeFile(checkpointPath, '{}\n')
    await link(checkpointPath, path.join(tmpdir, 'checkpoint-alias.json'))
    assert.throws(
      () => cutover.validateCutoverBackups(backupDir),
      /hard link|link count|nlink|regular file/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('cutover live SQLite databases must be distinct from their backup artifacts', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-live-backup-hardlink-'))
  const livePath = path.join(tmpdir, 'platform.sqlite')
  const backupPath = path.join(tmpdir, 'passauth.sqlite')

  try {
    await writeFile(livePath, 'sqlite fixture')
    await link(livePath, backupPath)
    const integrity = await import('./backup-integrity.mjs')
    assert.equal(typeof integrity.assertDistinctStableRegularFiles, 'function')
    assert.throws(
      () => integrity.assertDistinctStableRegularFiles(livePath, backupPath, {
        firstLabel: 'PassAuth live SQLite',
        secondLabel: 'PassAuth backup',
      }),
      /same file|same inode|hard link|distinct/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects symlinked manifest and checkpoint files', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-symlink-control-files-'))

  try {
    const manifestBackupDir = path.join(tmpdir, 'manifest-backups')
    await mkdir(manifestBackupDir)
    await writeValidCutoverArtifacts(manifestBackupDir)
    const externalManifestPath = path.join(tmpdir, 'external-manifest.json')
    await writeFile(externalManifestPath, '{}\n')
    await symlink(externalManifestPath, path.join(manifestBackupDir, 'backup-manifest.json'))
    assert.throws(
      () => createCutoverBackupManifest(manifestBackupDir),
      /symbolic link|symlink|regular file/i,
    )

    const checkpointBackupDir = path.join(tmpdir, 'checkpoint-backups')
    await mkdir(checkpointBackupDir)
    await writeValidCutoverArtifacts(checkpointBackupDir)
    createCutoverBackupManifest(checkpointBackupDir)
    const externalCheckpointPath = path.join(tmpdir, 'external-checkpoint.json')
    await writeFile(externalCheckpointPath, '{}\n')
    await symlink(
      externalCheckpointPath,
      path.join(checkpointBackupDir, 'passauth-required-cutover-checkpoints.json'),
    )
    const cutover = await import('./passauth-required-cutover.mjs')
    assert.throws(
      () => cutover.validateCutoverBackups(checkpointBackupDir),
      /symbolic link|symlink|regular file/i,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover rejects a non-regular artifact before changing its mode', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-non-regular-artifact-'))
  const backupDir = path.join(tmpdir, 'backups')

  try {
    await mkdir(backupDir)
    const { passauthPath } = await writeValidCutoverArtifacts(backupDir)
    await rename(passauthPath, `${passauthPath}.displaced`)
    await mkdir(passauthPath, { mode: 0o755 })
    await chmod(passauthPath, 0o755)

    assert.throws(() => createCutoverBackupManifest(backupDir))
    assert.equal((await stat(passauthPath)).mode & 0o777, 0o755)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('required cutover secures backup artifacts and manifest under umask 022', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-private-backups-'))
  const originalUmask = process.umask(0o022)

  try {
    const artifacts = await writeValidCutoverArtifacts(tmpdir)
    await chmod(tmpdir, 0o755)
    await Promise.all(Object.values(artifacts).map((artifactPath) => chmod(artifactPath, 0o644)))

    createCutoverBackupManifest(tmpdir)

    const manifestPath = path.join(tmpdir, 'backup-manifest.json')
    assert.equal((await stat(tmpdir)).mode & 0o777, 0o700)
    for (const artifactPath of Object.values(artifacts)) {
      assert.equal((await stat(artifactPath)).mode & 0o777, 0o600)
    }
    assert.equal((await stat(manifestPath)).mode & 0o777, 0o600)
    assert.deepEqual(
      (await readdir(tmpdir)).filter((entry) => entry.endsWith('.tmp')),
      [],
    )

    const checkpointPath = path.join(tmpdir, 'passauth-required-cutover-checkpoints.json')
    await writeFile(checkpointPath, '{}\n')
    await chmod(tmpdir, 0o755)
    await chmod(manifestPath, 0o644)
    await chmod(checkpointPath, 0o644)
    await Promise.all(Object.values(artifacts).map((artifactPath) => chmod(artifactPath, 0o644)))

    const cutover = await import('./passauth-required-cutover.mjs')
    cutover.validateCutoverBackups(tmpdir)

    assert.equal((await stat(tmpdir)).mode & 0o777, 0o700)
    for (const artifactPath of Object.values(artifacts)) {
      assert.equal((await stat(artifactPath)).mode & 0o777, 0o600)
    }
    assert.equal((await stat(manifestPath)).mode & 0o777, 0o600)
    assert.equal((await stat(checkpointPath)).mode & 0o777, 0o600)
  } finally {
    process.umask(originalUmask)
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy production executes the uploaded controller instead of an inline SSH script', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-preflight-'))
  const binDir = path.join(tmpdir, 'bin')
  const capturePath = path.join(tmpdir, 'ssh-command.txt')
  const keyPath = path.join(tmpdir, 'deploy.pem')
  const nginxPath = path.join(tmpdir, 'nginx.conf')

  try {
    await mkdir(binDir)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    await writeFile(path.join(binDir, 'rsync'), '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nprintf "200"\n')
    await writeFile(
      path.join(binDir, 'ssh'),
      `#!/usr/bin/env bash\nfor arg in "$@"; do printf '%s\\0' "$arg"; done > ${shellSingleQuote(capturePath)}\n`,
    )
    const committedDeploy = await writeCommittedDeployGitFixture(binDir)
    await chmod(path.join(binDir, 'rsync'), 0o755)
    await chmod(path.join(binDir, 'ssh'), 0o755)
    await chmod(path.join(binDir, 'curl'), 0o755)

    execFileSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      env: deployTestEnv({ binDir, committedDeploy, keyPath, nginxPath, tmpdir }),
      stdio: 'pipe',
    })

    const sshArgs = (await readFile(capturePath)).toString('utf8').split('\0').filter(Boolean)
    assert.equal(sshArgs.length, 6)
    const sshCommand = sshArgs.at(-1) ?? ''
    assert.match(sshCommand, /^incoming=\$\(printf %s [A-Za-z0-9+/=]+ \| base64 -d\); exec bash "\$incoming\/scripts\/ops\/deploy-production-remote\.sh" (?:[A-Za-z0-9+/=]+ ?)+$/)
    const remoteScript = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
    assert.doesNotMatch(remoteScript, /from \.\/backend\/apps\/platform\/dist-server\/server\/env\.js/)
    assert.doesNotMatch(remoteScript, /node --input-type=module <<NODE/)
    assert.match(remoteScript, /node scripts\/ops\/passauth-production-preflight\.mjs/)

    execFileSync(process.execPath, ['--check', 'scripts/ops/passauth-production-preflight.mjs'], {
      cwd: process.cwd(),
      stdio: 'pipe',
    })
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('deploy uses real rsync for special-character paths accepted by the systemd path contract', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-quoting-'))
  const binDir = path.join(tmpdir, 'bin')
  const keyDir = path.join(tmpdir, "keys O'Hare")
  const keyPath = path.join(keyDir, 'deploy key.pem')
  const nginxPath = path.join(tmpdir, "Nginx O'Hare.conf")
  const sshCapturePath = path.join(tmpdir, 'ssh-args.bin')
  const rsyncSshCapturePath = path.join(tmpdir, 'rsync-ssh-args.bin')
  const remoteRsyncCommandCapturePath = path.join(tmpdir, 'remote-rsync-command.txt')
  const remoteRsyncProtocolCapturePath = path.join(tmpdir, 'remote-rsync-protocol.bin')
  const rsyncRelayPath = path.join(tmpdir, 'rsync-relay.mjs')
  const remoteRoot = path.join(tmpdir, "-Trada-O'Hare;exit91")
  const remoteValues = [
    remoteRoot,
    "/var/www/-PassAuth O'Hare",
    "/var/www/selector O'Hare",
    "/var/www/FormDesk O'Hare",
    "/var/www/Seal O'Hare",
    "/var/www/Fapiao O'Hare",
    "/etc/PassAuth-O'Hare/passauth.env",
    "/var/lib/PassAuth O'Hare",
    "/var/lib/FormDesk O'Hare/formdesk.sqlite",
    "/etc/FormDesk-O'Hare/auth-bridge.env",
    "/var/lib/FormDesk O'Hare",
    "/var/lib/Seal O'Hare/seal.sqlite",
    "/var/lib/Seal O'Hare/uploads",
    "/etc/Seal-O'Hare/auth-bridge.env",
    "/var/lib/Fapiao O'Hare/fapiaorule.sqlite",
    "/var/lib/Fapiao O'Hare/uploads",
    "/etc/nginx/sites-available/Trada O'Hare",
    "/etc/nginx/sites-available/Trada O'Hare.bak",
    '1',
  ]
  const expensesValues = [
    "/var/www/Expenses O'Hare",
    "/var/lib/Expenses O'Hare/expenses.sqlite",
    "/var/lib/Expenses O'Hare/uploads",
    "/etc/Expenses-O'Hare/expenses.env",
  ]
  const richerValues = [
    "/var/www/Richer O'Hare",
    "/etc/Richer-O'Hare/richer.env",
    "/var/lib/Richer O'Hare/storage",
    "/var/lib/Richer O'Hare/backups",
  ]
  const calculatorValues = [
    "/var/www/Calculator O'Hare",
    "/var/lib/Calculator O'Hare/calculator.sqlite",
  ]
  const activeRemoteValues = [
    ...remoteValues.slice(0, 5),
    ...remoteValues.slice(6, 14),
    ...remoteValues.slice(16),
  ]

  try {
    await mkdir(binDir)
    await mkdir(keyDir)
    await mkdir(remoteRoot)
    await writeFile(keyPath, 'test deploy key\n')
    await writeFile(nginxPath, 'server {}\n')
    await writeFile(
      rsyncRelayPath,
      `import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { PassThrough } from 'node:stream'

const [capturePath, remoteCommand] = process.argv.slice(2)
const child = spawn('bash', ['-c', remoteCommand], { stdio: ['pipe', 'pipe', 'inherit'] })
const capture = createWriteStream(capturePath)
const tee = new PassThrough()

process.stdin.pipe(tee)
tee.pipe(child.stdin)
tee.pipe(capture)
child.stdout.pipe(process.stdout)

const childDone = new Promise((resolve, reject) => {
  child.once('error', reject)
  child.once('close', (code) => resolve(code))
})
const captureDone = new Promise((resolve, reject) => {
  capture.once('error', reject)
  capture.once('finish', resolve)
})
const code = await childDone
tee.unpipe(capture)
capture.end()
await captureDone
await new Promise((resolve) => process.stdout.write('', resolve))
process.exit(code ?? 1)
`,
    )
    await writeFile(
      path.join(binDir, 'ssh'),
      `#!/usr/bin/env bash
set -euo pipefail
args=("$@")
index=0
while (( index < \${#args[@]} )); do
  case "\${args[$index]}" in
    -i|-p) index=$((index + 2)) ;;
    *) break ;;
  esac
done
host="\${args[$index]}"
index=$((index + 1))
command_parts=("\${args[@]:$index}")
remote_command="\${command_parts[*]}"

if [[ "$remote_command" == *deploy-production-remote.sh* ]]; then
  for arg in "$@"; do printf '%s\\0' "$arg"; done > ${shellSingleQuote(sshCapturePath)}
  exit 0
fi

for arg in "$@"; do printf '%s\\0' "$arg"; done > ${shellSingleQuote(rsyncSshCapturePath)}
printf '%s' "$remote_command" > ${shellSingleQuote(remoteRsyncCommandCapturePath)}
exec ${shellSingleQuote(process.execPath)} ${shellSingleQuote(rsyncRelayPath)} ${shellSingleQuote(remoteRsyncProtocolCapturePath)} "$remote_command"
`,
    )
    await writeFile(path.join(binDir, 'curl'), '#!/usr/bin/env bash\nprintf "200"\n')
    const committedDeploy = await writeCommittedDeployGitFixture(binDir)
    await Promise.all(['ssh', 'curl'].map((name) => chmod(path.join(binDir, name), 0o755)))

    const realRsync = execFileSync('bash', ['-lc', 'command -v rsync'], { encoding: 'utf8' }).trim()
    assert.match(realRsync, /\/rsync$/)

    const result = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: deployTestEnv({
        binDir,
        committedDeploy,
        keyPath,
        nginxPath,
        tmpdir,
        overrides: {
          TRADA_DEPLOY_REMOTE_ROOT: remoteValues[0],
          TRADA_DEPLOY_SSH_PORT: '2222',
          TRADA_PASSAUTH_WEB_ROOT: remoteValues[1],
          TRADA_SELECTOR_WEB_ROOT: remoteValues[2],
          TRADA_FORMDESK_WEB_ROOT: remoteValues[3],
          TRADA_SEAL_WEB_ROOT: remoteValues[4],
          TRADA_FAPIAORULE_WEB_ROOT: remoteValues[5],
          TRADA_PASSAUTH_ENV_FILE: remoteValues[6],
          TRADA_PASSAUTH_DATA_DIR: remoteValues[7],
          TRADA_FORMDESK_SQLITE_PATH: remoteValues[8],
          TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: remoteValues[9],
          TRADA_FORMDESK_DATA_DIR: remoteValues[10],
          TRADA_SEAL_SQLITE_PATH: remoteValues[11],
          TRADA_SEAL_STORAGE_DIR: remoteValues[12],
          TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: remoteValues[13],
          TRADA_FAPIAORULE_SQLITE_PATH: remoteValues[14],
          TRADA_FAPIAORULE_STORAGE_DIR: remoteValues[15],
          TRADA_NGINX_SITE: remoteValues[16],
          TRADA_EXPENSES_WEB_ROOT: expensesValues[0],
          TRADA_EXPENSES_SQLITE_PATH: expensesValues[1],
          TRADA_EXPENSES_STORAGE_DIR: expensesValues[2],
          TRADA_EXPENSES_ENV_FILE: expensesValues[3],
          TRADA_RICHER_WEB_ROOT: richerValues[0],
          TRADA_RICHER_ENV_FILE: richerValues[1],
          TRADA_RICHER_STORAGE_DIR: richerValues[2],
          TRADA_RICHER_BACKUP_DIR: richerValues[3],
          TRADA_CALCULATOR_WEB_ROOT: calculatorValues[0],
          TRADA_CALCULATOR_SQLITE_PATH: calculatorValues[1],
        },
      }),
    })

    const remoteRsyncCommand = await readFile(remoteRsyncCommandCapturePath, 'utf8').catch(() => '<not captured>')
    assert.equal(result.status, 0, `${result.stderr}\nremote rsync command: ${remoteRsyncCommand}`)
    const sshArgs = (await readFile(sshCapturePath)).toString('utf8').split('\0').filter(Boolean)
    const remoteCommand = sshArgs.at(-1) ?? ''
    const encodedArgs = remoteCommand.match(/deploy-production-remote\.sh" ([A-Za-z0-9+/= ]+)$/)?.[1].split(' ') ?? []
    const decodedArgs = encodedArgs.map((value) => Buffer.from(value, 'base64').toString('utf8'))
    assert.equal(decodedArgs.length, 31)
    assert.deepEqual(decodedArgs.slice(0, 16), activeRemoteValues)
    assert.match(decodedArgs[16], /^[a-f0-9]+-[0-9]{8}T[0-9]{6}Z-[0-9]+$/)
    assert.equal(decodedArgs[17], 'https://public.example.invalid')
    assert.deepEqual(decodedArgs.slice(18, 22), expensesValues)
    assert.deepEqual(decodedArgs.slice(22, 25), [remoteValues[5], remoteValues[14], remoteValues[15]])
    assert.deepEqual(decodedArgs.slice(25, 29), richerValues)
    assert.deepEqual(decodedArgs.slice(29), calculatorValues)

    const rsyncSshArgs = (await readFile(rsyncSshCapturePath)).toString('utf8').split('\0').filter(Boolean)
    assert.deepEqual(rsyncSshArgs.slice(0, 5), ['-i', keyPath, '-p', '2222', 'deploy@example.invalid'])
    const incomingRoot = path.join(remoteRoot, '.trada-deploy', `incoming-${decodedArgs[16]}`)
    const encodedRemoteRoot = Buffer.from(incomingRoot, 'utf8').toString('base64')
    assert.match(remoteRsyncCommand, /cd --/)
    assert.match(remoteRsyncCommand, /base64 -d/)
    assert.ok(remoteRsyncCommand.includes(encodedRemoteRoot))
    assert.ok(!remoteRsyncCommand.includes(remoteRoot))

    const rsyncProtocol = await readFile(remoteRsyncProtocolCapturePath)
    assert.ok(rsyncProtocol.length > 0)
    assert.equal(
      await readFile(path.join(incomingRoot, 'package.json'), 'utf8'),
      execFileSync(realGit, ['show', `${committedDeploy.head}:package.json`], {
        cwd: committedDeploy.repository,
        encoding: 'utf8',
      }),
    )

    const launcher = await readFile(new URL('./deploy-production.sh', import.meta.url), 'utf8')
    assert.match(launcher, /--secluded-args/)
    assert.match(launcher, /--protect-args/)
    assert.match(launcher, /--rsync-path/)
    assert.match(launcher, /"\$remote:\.\/"/)
    assert.doesNotMatch(launcher, /quote_remote_shell_arg/)
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

async function withCutoverDatabases(assertions) {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-'))
  const platformSqlitePath = path.join(tmpdir, 'platform.sqlite')
  const formdeskSqlitePath = path.join(tmpdir, 'formdesk.sqlite')
  const backupDir = path.join(tmpdir, 'backups')
  const platform = new DatabaseSync(platformSqlitePath)
  const formdesk = new DatabaseSync(formdeskSqlitePath)

  try {
    platform.exec(`
      create table shared_accounts (
        id text primary key,
        username text not null unique,
        password_hash text not null,
        status text not null,
        is_platform_admin integer not null default 0,
        created_at text not null,
        updated_at text not null
      );
      create table shared_sessions (
        id text primary key,
        account_id text not null,
        revoked_at text
      );
      create table module_grants (
        account_id text not null,
        module_key text not null,
        enabled integer not null default 0,
        created_at text not null,
        updated_at text not null,
        primary key (account_id, module_key)
      );
    `)
    formdesk.exec(`
      create table users (
        id text primary key,
        username text not null unique,
        password_hash text not null,
        auth_user_id text
      );
      insert into users(id, username, password_hash) values ('form-user-1', 'target', 'hash');
    `)
    platform.close()
    formdesk.close()

    await mkdir(backupDir)
    await writeValidCutoverArtifacts(backupDir)
    createCutoverBackupManifest(backupDir)

    await assertions({ platformSqlitePath, formdeskSqlitePath, backupDir })
  } finally {
    try {
      platform.close()
    } catch {
      // Already closed.
    }
    try {
      formdesk.close()
    } catch {
      // Already closed.
    }
    await rm(tmpdir, { recursive: true, force: true })
  }
}

function cutoverPlan(overrides = {}) {
  return {
    accountsToUpsert: [
      {
        username: 'target',
        passwordHash: 'hash',
        status: 'active',
        isPlatformAdmin: true,
        sources: ['formdesk', 'stoka'],
      },
    ],
    platformAccountsToDisable: [],
    profileLinks: [
      { module: 'formdesk', username: 'target', profileId: 'form-user-1' },
      { module: 'stoka', username: 'target', profileId: 'stoka-user-1' },
    ],
    moduleGrants: [{ username: 'target', moduleKey: 'formdesk', enabled: true }],
    passwordConflicts: [],
    ...overrides,
  }
}

test('PassAuth required cutover preflights all module links before mutating Platform', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [],
        applyStokaLinksFn: () => {},
      }),
      /Stoka profile missing before cutover apply: target/,
    )

    const db = new DatabaseSync(platformSqlitePath)
    try {
      assert.equal(scalar(db, 'select count(*) as value from shared_accounts'), 0)
    } finally {
      db.close()
    }
  })
})

test('PassAuth required cutover writes resumable checkpoints between phases', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const checkpointPath = path.join(backupDir, 'passauth-required-cutover-checkpoints.json')
    const partialCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(partialCheckpoint.schemaVersion, 2)
    assert.equal(partialCheckpoint.backupManifestSchemaVersion, 2)
    assert.match(partialCheckpoint.planDigest, /^[a-f0-9]{64}$/)
    assert.match(partialCheckpoint.backupManifestDigest, /^[a-f0-9]{64}$/)
    assert.equal(partialCheckpoint.phases.platform, true)
    assert.equal(partialCheckpoint.phases.formdesk, true)
    assert.equal(partialCheckpoint.phases.stoka, false)

    let stokaApplyCount = 0
    const stokaState = [{
      id: 'stoka-user-1',
      username: 'target',
      status: 'active',
      authUserId: null,
    }]
    const result = applyRequiredCutoverPlan({
      plan: cutoverPlan(),
      platformSqlitePath,
      formdeskSqlitePath,
      stokaComposeDir: '/unused',
      backupDir,
      stokaUsers: stokaState,
      applyStokaLinksFn: (_plan, usernameToAccountId) => {
        stokaApplyCount += 1
        assert.match(usernameToAccountId.get('target'), /^auth-user-/)
        stokaState[0].authUserId = usernameToAccountId.get('target')
      },
    })

    const finalCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'))
    assert.equal(result.resumedFromCheckpoint, true)
    assert.equal(stokaApplyCount, 1)
    assert.deepEqual(finalCheckpoint.phases, { platform: true, formdesk: true, stoka: true })
  })
})

test('PassAuth required cutover rejects a different plan before resuming any mutation', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    let stokaApplyCount = 0
    const changedPlan = cutoverPlan({
      moduleGrants: [{ username: 'target', moduleKey: 'formdesk', enabled: false }],
    })
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: changedPlan,
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          stokaApplyCount += 1
        },
      }),
      /checkpoint.*plan|plan.*checkpoint/i,
    )

    assert.equal(stokaApplyCount, 0)
    const platform = new DatabaseSync(platformSqlitePath, { readOnly: true })
    try {
      assert.equal(
        scalar(platform, "select enabled as value from module_grants where module_key = 'formdesk'"),
        1,
      )
    } finally {
      platform.close()
    }
  })
})

test('PassAuth required cutover rejects a changed valid backup manifest before resuming', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const passauthBackup = new DatabaseSync(path.join(backupDir, 'passauth.sqlite'))
    try {
      passauthBackup.exec('create table checkpoint_manifest_revision (id text primary key)')
    } finally {
      passauthBackup.close()
    }
    createCutoverBackupManifest(backupDir)

    let stokaApplyCount = 0
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          stokaApplyCount += 1
        },
      }),
      /checkpoint.*backup manifest|backup manifest.*checkpoint/i,
    )
    assert.equal(stokaApplyCount, 0)
  })
})

test('PassAuth required cutover rejects Platform revocation drift before resuming', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    const platform = new DatabaseSync(platformSqlitePath)
    try {
      platform.prepare(
        `insert into shared_accounts (
          id, username, password_hash, status, is_platform_admin, created_at, updated_at
        ) values ('legacy-admin', 'admin', 'legacy-hash', 'active', 1, ?, ?)`,
      ).run('2026-07-10T00:00:00.000Z', '2026-07-10T00:00:00.000Z')
      platform.prepare(
        "insert into shared_sessions (id, account_id, revoked_at) values ('legacy-session', 'legacy-admin', null)",
      ).run()
    } finally {
      platform.close()
    }

    const plan = cutoverPlan({ platformAccountsToDisable: ['admin'] })
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan,
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const driftedPlatform = new DatabaseSync(platformSqlitePath)
    try {
      driftedPlatform.prepare("update shared_sessions set revoked_at = null where id = 'legacy-session'").run()
    } finally {
      driftedPlatform.close()
    }

    let stokaApplyCount = 0
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan,
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          stokaApplyCount += 1
        },
      }),
      /Platform checkpoint drift.*session|unrevoked session/i,
    )
    assert.equal(stokaApplyCount, 0)
  })
})

test('PassAuth required cutover rejects loss of the last active platform admin before resuming', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    const platform = new DatabaseSync(platformSqlitePath)
    try {
      platform.prepare(
        `insert into shared_accounts (
          id, username, password_hash, status, is_platform_admin, created_at, updated_at
        ) values ('existing-admin', 'existing-admin', 'existing-hash', 'active', 1, ?, ?)`,
      ).run('2026-07-10T00:00:00.000Z', '2026-07-10T00:00:00.000Z')
    } finally {
      platform.close()
    }

    const plan = cutoverPlan({
      accountsToUpsert: [
        {
          username: 'target',
          passwordHash: 'hash',
          status: 'active',
          isPlatformAdmin: false,
          sources: ['formdesk', 'stoka'],
        },
      ],
    })

    assert.throws(
      () => applyRequiredCutoverPlan({
        plan,
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const driftedPlatform = new DatabaseSync(platformSqlitePath)
    try {
      driftedPlatform.prepare(
        "update shared_accounts set status = 'disabled', is_platform_admin = 0 where id = 'existing-admin'",
      ).run()
    } finally {
      driftedPlatform.close()
    }

    let stokaApplyCount = 0
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan,
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          stokaApplyCount += 1
        },
      }),
      /Platform checkpoint drift.*active platform admin|active platform admin.*checkpoint drift/i,
    )
    assert.equal(stokaApplyCount, 0)
  })
})

test('PassAuth required cutover rejects FormDesk link drift before resuming', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          throw new Error('simulated stoka failure')
        },
      }),
      /simulated stoka failure/,
    )

    const formdesk = new DatabaseSync(formdeskSqlitePath)
    try {
      formdesk.prepare("update users set auth_user_id = null where username = 'target'").run()
    } finally {
      formdesk.close()
    }

    let stokaApplyCount = 0
    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {
          stokaApplyCount += 1
        },
      }),
      /FormDesk checkpoint drift/i,
    )
    assert.equal(stokaApplyCount, 0)
  })
})

test('PassAuth required cutover rejects Stoka link drift when all phases are checkpointed', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    const stokaState = [{
      id: 'stoka-user-1',
      username: 'target',
      status: 'active',
      authUserId: null,
    }]
    applyRequiredCutoverPlan({
      plan: cutoverPlan(),
      platformSqlitePath,
      formdeskSqlitePath,
      stokaComposeDir: '/unused',
      backupDir,
      stokaUsers: stokaState,
      applyStokaLinksFn: (_plan, usernameToAccountId) => {
        stokaState[0].authUserId = usernameToAccountId.get('target')
      },
    })

    stokaState[0].authUserId = 'auth-user-drifted'

    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: stokaState,
        applyStokaLinksFn: () => {
          assert.fail('completed Stoka phase must not be applied again')
        },
      }),
      /Stoka checkpoint drift/i,
    )
  })
})

test('PassAuth required cutover rejects legacy checkpoints before mutating Platform', async () => {
  await withCutoverDatabases(async ({ platformSqlitePath, formdeskSqlitePath, backupDir }) => {
    await writeFile(
      path.join(backupDir, 'passauth-required-cutover-checkpoints.json'),
      `${JSON.stringify({ schemaVersion: 1, phases: { platform: true, formdesk: false, stoka: false } })}\n`,
    )

    assert.throws(
      () => applyRequiredCutoverPlan({
        plan: cutoverPlan(),
        platformSqlitePath,
        formdeskSqlitePath,
        stokaComposeDir: '/unused',
        backupDir,
        stokaUsers: [{ id: 'stoka-user-1', username: 'target', status: 'active' }],
        applyStokaLinksFn: () => {},
      }),
      /legacy|incompatible|schemaVersion/i,
    )

    const platform = new DatabaseSync(platformSqlitePath, { readOnly: true })
    try {
      assert.equal(scalar(platform, 'select count(*) as value from shared_accounts'), 0)
    } finally {
      platform.close()
    }
  })
})

test('PassAuth cutover checkpoint atomic replacement preserves the previous valid file on rename failure', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-checkpoint-atomic-'))
  const first = {
    schemaVersion: 2,
    planDigest: 'a'.repeat(64),
    backupManifestSchemaVersion: 2,
    backupManifestDigest: 'b'.repeat(64),
    phases: { platform: true, formdesk: false, stoka: false },
  }
  const second = {
    ...first,
    phases: { platform: true, formdesk: true, stoka: false },
  }

  try {
    writeCutoverCheckpointAtomic(tmpdir, first)
    const checkpointPath = path.join(tmpdir, 'passauth-required-cutover-checkpoints.json')
    const previousBytes = await readFile(checkpointPath)

    assert.throws(
      () => writeCutoverCheckpointAtomic(tmpdir, second, {
        renameSyncFn: () => {
          throw new Error('simulated atomic rename failure')
        },
      }),
      /simulated atomic rename failure/,
    )

    assert.deepEqual(await readFile(checkpointPath), previousBytes)
    assert.equal((await stat(checkpointPath)).mode & 0o777, 0o600)
    assert.deepEqual(
      (await readdir(tmpdir)).sort(),
      ['passauth-required-cutover-checkpoints.json'],
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})

test('PassAuth cutover checkpoint fsyncs its parent directory after atomic publication', async () => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'trada-cutover-checkpoint-fsync-'))
  const checkpoint = {
    schemaVersion: 2,
    planDigest: 'a'.repeat(64),
    backupManifestSchemaVersion: 2,
    backupManifestDigest: 'b'.repeat(64),
    phases: { platform: true, formdesk: false, stoka: false },
  }
  const fsyncedDirectories = []

  try {
    writeCutoverCheckpointAtomic(tmpdir, checkpoint, {
      fsyncDirectoryFn: (directory) => fsyncedDirectories.push(directory),
    })

    assert.deepEqual(fsyncedDirectories, [tmpdir])
    assert.equal(
      (await stat(path.join(tmpdir, 'passauth-required-cutover-checkpoints.json'))).mode & 0o777,
      0o600,
    )
  } finally {
    await rm(tmpdir, { recursive: true, force: true })
  }
})
