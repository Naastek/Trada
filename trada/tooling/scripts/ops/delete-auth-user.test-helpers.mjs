import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import {
  assertAccountErasureIdentityCoverage,
  assertStokaErasureSummary,
  assertStokaUserReferenceContract,
  backupExpensesBatchFiles,
  backupBeforeApply,
  backupSqliteDatabase,
  buildStokaApplySql,
  buildStokaOperationLogScrubSql,
  buildStokaRetiredModelAuditScrubSql,
  buildStokaSummarySql,
  buildStokaTargetSnapshotSql,
  expensesTargetFingerprint,
  freezePlatformAccountForDeletion,
  inspectFapiaoRetirementState,
  parseArgs,
  pseudonymizedAuthUserId,
  purgeFormdeskSqlite,
  purgeExpensesSqlite as purgeExpensesSqliteWithDirfd,
  purgePlatformSqlite,
  purgeCalculatorSqlite,
  purgeLabelSqlite,
  purgeSealSqlite,
  readExpensesQuarantineJournal,
  runCli,
  runStokaPsql,
  stokaUserReferenceContract,
  writeAccountErasureCheckpoint,
} from './delete-auth-user.mjs'
import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'

const targetAuthUserId = 'auth-user-416d3938-bf17-4491-9ba1-5f57e1736823'
const realGit = execFileSync('bash', ['-lc', 'command -v git'], { encoding: 'utf8' }).trim()

function productionDeployArgs(head) {
  return ['trada/tooling/scripts/ops/deploy-production.sh', '--confirm-production-head', head]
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

function stableMutationPath(filePath) {
  return filePath.startsWith('/proc/self/fd/') || filePath.startsWith('/dev/fd/')
    ? realpathSync(filePath)
    : filePath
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

async function releaseCrashedFixtureLifecycleLock(platformSqlite, crashedPid) {
  // Test-only operator recovery after proving the fixture's child is dead and
  // its sole owner record belongs to that exact child. Production never does this.
  const lockPath = path.join(path.dirname(platformSqlite), '.feishu-identity-lifecycle.lock')
  assert.deepEqual(await readdir(lockPath), ['owner.json'])
  const ownerPath = path.join(lockPath, 'owner.json')
  const owner = JSON.parse(await readFile(ownerPath, 'utf8'))
  assert.equal(owner.pid, crashedPid)
  await unlink(ownerPath)
  await rmdir(lockPath)
}

function initializeExpensesSchemaFromRuntime(sqlitePath) {
  const workerSource = `
    import { createRepository } from ${JSON.stringify(new URL('../../../../backend/apps/expenses/server/repository.ts', import.meta.url).href)}
    import { ExpensesFeishuIntegration } from ${JSON.stringify(new URL('../../../../backend/apps/expenses/server/feishuIntegration.ts', import.meta.url).href)}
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
    import * as schema from ${JSON.stringify(new URL('../../../../backend/apps/stoka/server/db/schema.ts', import.meta.url).href)}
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

function createMinimalAccountErasureFixture(paths) {
  const platform = new DatabaseSync(paths.platform)
  const formdesk = new DatabaseSync(paths.formdesk)
  const seal = new DatabaseSync(paths.seal)

  const expenses = new DatabaseSync(paths.expenses)
  try {
    createPlatformErasureSchema(platform)
    createFormdeskErasureSchema(formdesk)
    createSealErasureSchema(seal)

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
    TRADA_STOKA_STATIC_PARENT: '/var/www/stoka-static',
    TRADA_HEALTH_ATTEMPTS: '1',
    TRADA_TEST_DEPLOY_REPO: committedDeploy.repository,
    TRADA_TEST_COMMIT: committedDeploy.head,
    TRADA_TEST_REAL_GIT: realGit,
    ...overrides,
  }
}

async function writeCommittedDeployGitFixture(binDir) {
  const repository = path.join(path.dirname(binDir), 'deploy-repository')
  await mkdir(path.join(repository, 'trada', 'tooling', 'scripts', 'ops'), { recursive: true })
  await mkdir(path.join(repository, 'trada/foundation/shared/src'), { recursive: true })
  await writeFile(path.join(repository, 'trada/foundation/shared/src/app-manifest.json'), await readFile(new URL('../../../foundation/shared/src/app-manifest.json', import.meta.url)))
  await mkdir(path.join(repository, 'docs', 'ops'), { recursive: true })
  await mkdir(path.join(repository, 'trada', 'tooling', 'scripts', 'release'), { recursive: true })
  // Keep transport tests isolated; real-Git release resolver tests cover metadata semantics.
  await writeFile(path.join(repository, 'trada/tooling/scripts/release/resolve-release-metadata.mjs'), `
    import { writeFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    writeFileSync(args[args.indexOf('--write') + 1], JSON.stringify({
      source: { commit: args[args.indexOf('--revision') + 1], dirty: false }
    }));
  `)
  await Promise.all([
    readFile('package.json').then((contents) => writeFile(path.join(repository, 'package.json'), contents)),
    readFile(new URL('./deploy-production.sh', import.meta.url)).then((contents) => (
      writeFile(path.join(repository, 'trada', 'tooling', 'scripts', 'ops', 'deploy-production.sh'), contents)
    )),
    readFile(new URL('./deploy-production-remote.sh', import.meta.url)).then((contents) => (
      writeFile(path.join(repository, 'trada', 'tooling', 'scripts', 'ops', 'deploy-production-remote.sh'), contents)
    )),
    ...[
      'prebuilt-container-bundle.py',
      'frontend-release-plan.mjs', 'frontend-release-artifacts.mjs', 'frontend-release-build.mjs', 'deploy-frontend-remote.sh',
      'app-release-bundle.mjs', 'release-dependency-context.mjs', '../verification-dependencies.mjs', 'app-release-plan.mjs', 'reviewed-full-receipt.mjs', 'app-release-build.mjs', 'app-release-runtime.mjs', 'folio-runtime-fence.mjs', 'folio-read-model-cutover.mjs', 'public-static-files.mjs', 'app-release-schema.mjs', 'tooling-release-state.mjs',
      'container-runtime-proof.mjs',
      'create-app-maintenance-nginx.mjs', 'deploy-app-remote.sh',
      'verify-release-coverage.mjs', 'release-coverage.json',
      'create-deploy-backups.mjs', 'backup-integrity.mjs', 'verify-forward-compatible-schema.mjs',
      'create-trada-maintenance-nginx.mjs', 'verify-preserved-nginx-locations.mjs', 'install-nginx-config.sh',
      'passauth-production-preflight.mjs', 'expenses-production-preflight.mjs',
      'feishu-identity-storage.mjs', 'feishu-identity-lifecycle.mjs', 'bootstrap-feishu-identity.mjs',
      'folio-production-preflight.mjs',
      'folio-read-model-cutover.mjs', 'folio-release-retention.mjs', 'folio-read-model-deploy.sh', 'folio-read-model-probe.mjs', 'stoka-projection-lock.py',
    ].map(async (name) => (
      writeFile(path.join(repository, 'trada', 'tooling', 'scripts', 'ops', name), await readFile(new URL(name, import.meta.url)))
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

async function readDeleteAuthUserSources() {
  const directory = new URL('./', import.meta.url)
  const names = (await readdir(directory))
    .filter((name) => /^delete-auth-user.*\.mjs$/.test(name) && !name.includes('.test'))
    .sort()
  return (await Promise.all(names.map((name) => readFile(new URL(name, directory), 'utf8')))).join('\n')
}

export {
  targetAuthUserId,
  realGit,
  productionDeployArgs,
  purgeExpensesSqlite,
  withTempSqlite,
  scalar,
  stableMutationPath,
  regularFilesBelow,
  rewriteExpensesJournalPayload,
  runExpensesPurgeCrashChild,
  runAccountErasureCheckpointCrashChild,
  releaseCrashedFixtureLifecycleLock,
  initializeExpensesSchemaFromRuntime,
  currentStokaUserReferenceContractFromSchema,
  createExpensesCoreSchema,
  createPlatformErasureSchema,
  createFormdeskErasureSchema,
  createSealErasureSchema,
  createMinimalAccountErasureFixture,
  shellSingleQuote,
  deployTestEnv,
  writeCommittedDeployGitFixture,
  readDeleteAuthUserSources
}
