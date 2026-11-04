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


import {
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
} from './delete-auth-user.test-helpers.mjs'

test('Stoka SQL clears all user references before deleting the profile', () => {
  const summarySql = buildStokaSummarySql()
  const applySql = buildStokaApplySql()
  const snapshotSql = buildStokaTargetSnapshotSql()

  assert.match(summarySql, /from users\s+where auth_user_id = :'auth_user_id'/)
  assert.match(summarySql, /'operation_logs'/)
  assert.match(summarySql, /'plan_amplification_receipts'.*from plan_amplification_receipts/s)
  assert.match(summarySql, /'retired_model_audit'.*from retired_model_audit/s)
  assert.match(
    snapshotSql,
    /'operation_logs'.*exists\s*\(\s*select 1 from target.*target\.username.*target\.display_name/s,
  )
  assert.match(summarySql, /user_permission_overrides/)
  assert.match(summarySql, /'user_responsible_customers'.*from user_responsible_customers where user_id in \(select id from target\)/s)
  assert.match(summarySql, /inventory_snapshots_operator_id/)
  assert.match(summarySql, /feishu_bitable_settings_updated_by/)
  assert.match(summarySql, /feishu_bitable_sync_runs_triggered_by/)
  assert.match(summarySql, /feishu_inventory_source_previews/)
  assert.match(summarySql, /feishu_inventory_settings_updated_by/)
  assert.match(summarySql, /folio_business_snapshots_captured_by/)
  assert.match(summarySql, /shipment_import_mappings_updated_by/)
  assert.match(summarySql, /shipment_schedule_snapshots_confirmed_by/)
  assert.match(summarySql, /shipments_inventory_entered_by/)
  assert.match(summarySql, /platform_account_id = :'auth_user_id'/)
  assert.match(summarySql, /platform_session_reauth_blocks/)
  assert.match(applySql, /update customer_plans\s+set created_by = null/)
  assert.match(applySql, /update customer_plan_split_templates\s+set created_by = null/)
  assert.match(applySql, /update actual_pickups\s+set created_by = null,\s+cancelled_by = null/)
  assert.match(applySql, /union all select 1 from feishu_bitable_settings where updated_by in \(select id from target\)/)
  assert.match(applySql, /union all select 1 from feishu_bitable_sync_runs where triggered_by in \(select id from target\)/)
  assert.match(applySql, /delete from feishu_inventory_source_previews\s+where actor_id in \(select id from target\)/)
  assert.match(applySql, /union all select 1 from feishu_inventory_source_previews where actor_id in \(select id from target\)/)
  assert.match(applySql, /update feishu_inventory_settings\s+set updated_by = null/)
  assert.match(applySql, /union all select 1 from feishu_inventory_settings where updated_by in \(select id from target\)/)
  assert.match(
    applySql,
    /update folio_business_snapshots\s+set captured_by = null\s+where captured_by in \(select id from target\)/,
  )
  assert.match(
    applySql,
    /union all select 1 from folio_business_snapshots where captured_by in \(select id from target\)/,
  )
  const folioSnapshotActorUpdate = applySql.match(
    /update folio_business_snapshots[\s\S]*?returning 1/,
  )?.[0]
  assert.ok(folioSnapshotActorUpdate)
  assert.doesNotMatch(
    folioSnapshotActorUpdate,
    /\b(?:source_table|source_record_id|references|fields|captured_at)\s*=/,
  )
  assert.match(applySql, /update inventory_snapshots\s+set operator_id = null/)
  assert.match(applySql, /update feishu_bitable_settings\s+set updated_by = null/)
  assert.match(applySql, /update feishu_bitable_sync_runs\s+set triggered_by = null/)
  assert.match(applySql, /update shipment_import_mappings\s+set updated_by = null/)
  assert.match(applySql, /update shipment_schedule_snapshots\s+set confirmed_by = null/)
  assert.match(applySql, /union all select 1 from shipment_schedule_snapshots where confirmed_by in \(select id from target\)/)
  assert.match(applySql, /update shipments\s+set inventory_reminder_notified_by = null,\s+inventory_entered_by = null/)
  assert.match(applySql, /update calculation_runs\s+set triggered_by = null/)
  assert.match(applySql, /update allocations\s+set adjusted_by = null/)
  assert.match(applySql, /delete from plan_amplification_receipts\s+where user_id in \(select id from target\)/)
  assert.match(applySql, /update retired_model_audit\s+set payload = pg_temp\.trada_scrub_identity_jsonb/)
  assert.doesNotMatch(applySql, /delete from retired_model_audit/)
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
  assert.match(applySql, /delete from user_responsible_customers\s+where user_id in \(select id from target\)/)
  assert.match(applySql, /union all select 1 from user_responsible_customers where user_id in \(select id from target\)/)
  assert.match(applySql, /delete from users/)
  for (const retiredTable of [
    'feishu_inventory_previews',
    'inventory_import_previews',
    'inventory_import_templates',
    'shipment_schedule_previews',
  ]) {
    assert.doesNotMatch([summarySql, snapshotSql, applySql].join('\n'), new RegExp(`\\b${retiredTable}\\b`))
  }
  for (const ownershipTable of [
    'user_permission_overrides',
    'user_responsible_customers',
    'inventory_snapshots',
    'feishu_bitable_settings',
    'feishu_bitable_sync_runs',
    'feishu_inventory_source_previews',
    'feishu_inventory_settings',
    'folio_business_snapshots',
    'shipment_import_mappings',
    'shipment_schedule_snapshots',
    'shipments',
    'shortages',
    'alerts',
    'plan_amplification_receipts',
    'retired_model_audit',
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
  const retiredInventoryContract = [
    ...currentEntries.filter((entry) => !entry.includes('plan_amplification_receipts.user_id')),
    'public.feishu_inventory_previews.actor_id:NO:CASCADE',
    'public.inventory_import_previews.actor_id:NO:CASCADE',
    'public.inventory_import_templates.created_by:YES:NO ACTION',
    'public.shipment_schedule_previews.actor_id:NO:CASCADE',
  ].sort().join('|')
  assert.throws(
    () => assertStokaUserReferenceContract(retiredInventoryContract),
    /schema changed outside the explicit account-erasure contract/i,
  )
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
    'feishu_inventory_source_previews',
    'feishu_inventory_settings_updated_by',
    'folio_business_snapshots_captured_by',
    'inventory_snapshots_operator_id',
    'operation_logs',
    'plan_amplification_receipts',
    'platform_session_reauth_blocks',
    'retired_model_audit',
    'restore_jobs_requested_by',
    'shipment_import_mappings_updated_by',
    'shipment_schedule_snapshots_confirmed_by',
    'shipments_inventory_entered_by',
    'shipments_inventory_reminder_notified_by',
    'shortages_owner',
    'user_customer_scopes',
    'user_default_managed_customers',
    'user_responsible_customers',
    'user_permission_overrides',
    'user_preferences',
    'users',
  ].map((key) => [key, 0]))

  assert.deepEqual(assertStokaErasureSummary(zeroSummary, { requireErased: true }), { erased: true })
  assert.throws(
    () => assertStokaErasureSummary({ ...zeroSummary, operation_logs: 1 }, { requireErased: true }),
    /residual ownership.*operation_logs/i,
  )
  for (const key of [
    'feishu_inventory_source_previews',
    'feishu_inventory_settings_updated_by',
    'folio_business_snapshots_captured_by',
    'plan_amplification_receipts',
    'retired_model_audit',
    'shipment_schedule_snapshots_confirmed_by',
    'user_responsible_customers',
  ]) {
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

test('Stoka retained audit SQL scrubs nested identities and preserves unrelated evidence', async () => {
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
    create table retired_model_audit (
      retirement_key text not null, source_table text not null,
      source_record_id text not null, payload jsonb not null,
      primary key (retirement_key, source_table, source_record_id)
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
    memory.public.getTable('retired_model_audit').insert({
      retirement_key: 'stoka_inventory_model_v1',
      source_table: 'inventory_snapshots',
      source_record_id: 'snapshot-target',
      payload: {
        operator_id: 'stoka-target',
        nested: { authUserId: targetAuthUserId, username, displayName },
        quantity: '12.500',
      },
    })
    const unrelatedPayload = {
      operator_id: 'stoka-other',
      nested: { authUserId: 'auth-user-other', username: 'other-user', displayName: '保留用户' },
      quantity: '99.000',
    }
    memory.public.getTable('retired_model_audit').insert({
      retirement_key: 'stoka_inventory_model_v1',
      source_table: 'inventory_snapshots',
      source_record_id: 'snapshot-other',
      payload: unrelatedPayload,
    })
    await pool.query(buildStokaOperationLogScrubSql())
    await pool.query(buildStokaRetiredModelAuditScrubSql())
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
    const audits = (await pool.query(
      'select source_record_id, payload from retired_model_audit order by source_record_id',
    )).rows
    const targetAudit = audits.find((entry) => entry.source_record_id === 'snapshot-target')
    const unrelatedAudit = audits.find((entry) => entry.source_record_id === 'snapshot-other')
    const targetPayload = JSON.stringify(targetAudit.payload)
    assert.equal(targetAudit.payload.quantity, '12.500')
    assert.equal(targetPayload.includes(targetAuthUserId), false)
    assert.equal(targetPayload.includes('stoka-target'), false)
    assert.equal(targetPayload.includes(username), false)
    assert.equal(targetPayload.includes(displayName), false)
    assert.equal(targetPayload.includes(pseudonym), true)
    assert.equal(targetPayload.includes('已删除账号'), true)
    assert.deepEqual(unrelatedAudit.payload, unrelatedPayload)
  } finally {
    await pool.end()
  }
})

