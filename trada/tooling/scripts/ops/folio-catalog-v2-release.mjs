#!/usr/bin/env node
// Folio catalog release journal. It never migrates business data.
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { constants, existsSync, lstatSync, readFileSync, realpathSync, renameSync, openSync, closeSync, fsyncSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

import { createAppMaintenanceNginx } from './create-app-maintenance-nginx.mjs'

const APPS = Object.freeze(['folio', 'formdesk', 'stoka', 'richer'])
const SHA = /^[0-9a-f]{40}$/
const HASH = /^[0-9a-f]{64}$/
const markerName = 'folio-v2-pending.json'
const digest = (data) => createHash('sha256').update(data).digest('hex')
const fail = (message) => { throw new Error(`Folio v2 release: ${message}`) }
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key)

function regular(file, label, { privateFile = true } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) fail(`${label} must be an absolute path`)
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) fail(`${label} must be a nonempty regular file`)
  if (privateFile && (stat.mode & 0o077) !== 0) fail(`${label} must not be readable by group or others`)
  return stat
}
function fileEvidence(file, label, options) {
  const stat = regular(file, label, options)
  return { path: file, sha256: digest(readFileSync(file)), size: stat.size }
}
function configEvidence(entry) {
  if (!entry || Object.keys(entry).sort().join(',') !== 'kind,path' || !['private', 'id-mapping'].includes(entry.kind)) fail('after-config descriptor is invalid')
  const stat = regular(entry.path, 'after config', { privateFile: entry.kind === 'private' })
  if (entry.kind === 'id-mapping') {
    if ((stat.mode & 0o022) !== 0 || process.getuid?.() === 0 && stat.uid !== 0) fail('public ID mapping must be root-owned and read-only')
    const mapping = JSON.parse(readFileSync(entry.path, 'utf8'))
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) fail('public ID mapping is not JSON object')
  }
  return { kind: entry.kind, ...fileEvidence(entry.path, 'after config', { privateFile: entry.kind === 'private' }) }
}
function assertConfigEvidence(entry) {
  if (!entry || !['private', 'id-mapping'].includes(entry.kind)) fail('after-config evidence kind is invalid')
  configEvidence({ kind: entry.kind, path: entry.path })
  assertEvidence(entry, 'after config', { privateFile: entry.kind === 'private' })
}
function assertEvidence(evidence, label, options) {
  if (!evidence || typeof evidence !== 'object' || !HASH.test(evidence.sha256 ?? '') || !Number.isSafeInteger(evidence.size) || evidence.size < 1) fail(`${label} evidence is invalid`)
  const actual = fileEvidence(evidence.path, label, options)
  if (actual.sha256 !== evidence.sha256 || actual.size !== evidence.size) fail(`${label} changed after cutover preparation`)
}
function catalogVersion(marker) { return marker.kind === 'folio-sku-v3' ? 3 : 2 }
function objectJson(value) {
  try { const parsed = JSON.parse(value); return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) } catch { return false }
}
function checkV3Rows(db, plan, version, mode) {
  const runtime = mode === 'runtime'
  const records = new Map(db.prepare('select id,kind,version,fields_json,external_id from folio_records').all().map((row) => [row.id, row]))
  const baselines = new Map(db.prepare('select record_id,version,fields_json from folio_sync_baselines').all().map((row) => [row.record_id, row]))
  for (const item of [...plan.records, ...plan.otherRecords]) {
    const row = records.get(item.id)
    const sku = item.kind === 'skus'
    const migratedVersion = item.version + (version === 3 && sku ? 1 : 0)
    const migratedHash = version === 3 && sku ? digest(JSON.stringify(item.fields)) : item.fieldsHash
    if (!row || row.kind !== item.kind || !Number.isSafeInteger(row.version) || row.version < migratedVersion || !runtime && row.version !== migratedVersion || !objectJson(row.fields_json) || row.version === migratedVersion && digest(row.fields_json) !== migratedHash) fail(`Folio ${version === 2 ? 'v2 guard' : 'v3 migrated'} record ${item.id} changed`)
    if (sku && row.external_id !== item.externalId) fail(`Folio SKU ${item.id} external ID changed`)
    const baseline = baselines.get(item.id)
    const expectedBaselineVersion = item.baselineVersion === null ? null : item.baselineVersion + (version === 3 && sku ? 1 : 0)
    const expectedBaselineHash = version === 3 && sku ? digest(JSON.stringify(item.baselineFields)) : item.baselineHash
    if (expectedBaselineVersion === null) {
      if (!runtime && baseline) fail(`Folio record ${item.id} gained an unexpected baseline`)
    } else if (!baseline || !Number.isSafeInteger(baseline.version) || baseline.version < expectedBaselineVersion || !runtime && baseline.version !== expectedBaselineVersion || !objectJson(baseline.fields_json) || baseline.version === expectedBaselineVersion && digest(baseline.fields_json) !== expectedBaselineHash) fail(`Folio record ${item.id} sync baseline changed`)
  }
  const projections = new Map(db.prepare('select source_system,source_table,source_record_id,version,fields_json,bindings_json from folio_projection_baselines').all().map((row) => [`${row.source_system}\u0000${row.source_table}\u0000${row.source_record_id}`, row]))
  for (const item of plan.projectionBaselines) {
    const key = `${item.sourceSystem}\u0000${item.sourceTable}\u0000${item.sourceRecordId}`
    const row = projections.get(key)
    const migratedVersion = item.version + (version === 3 ? 1 : 0)
    const migratedBindingsHash = version === 3 ? digest(JSON.stringify(item.bindings)) : item.bindingsHash
    if (!row || !Number.isSafeInteger(row.version) || row.version < migratedVersion || !runtime && row.version !== migratedVersion || !objectJson(row.fields_json) || !objectJson(row.bindings_json) || row.version === migratedVersion && (digest(row.fields_json) !== item.fieldsHash || digest(row.bindings_json) !== migratedBindingsHash)) fail(`Folio projection baseline ${key} changed`)
  }
}
function sqliteEvidence(file, version, count, expectedRecords, expectedMappings, v3Plan, mode = 'strict') {
  regular(file, 'Folio SQLite', { privateFile: false })
  const db = new DatabaseSync(file, { readOnly: true })
  db.exec('begin')
  try {
    if (Number(db.prepare('pragma user_version').get().user_version) !== version) fail(`Folio SQLite must be catalog v${version === 0 ? 1 : version}`)
    if (db.prepare('pragma quick_check').get()?.quick_check !== 'ok') fail('Folio SQLite quick_check failed')
    if (Number(db.prepare('select count(*) as n from folio_records').get().n) !== count) fail(`Folio SQLite record count must be ${count}`)
    if (expectedRecords) {
      const actual = db.prepare('select id,kind from folio_records').all()
      const expected = new Map(expectedRecords.map((row) => [row.id, row.kind]))
      if (actual.length !== expectedRecords.length || expected.size !== actual.length || actual.some((row) => expected.get(row.id) !== row.kind)) fail('Folio record IDs or kinds changed during cutover')
    }
    if (version === 3 && Number(db.prepare("select count(*) as n from folio_records where kind='skus'").get().n) !== 8) fail('Folio SKU count changed')
    if (Number(db.prepare('select count(*) as n from folio_source_mappings').get().n) !== 118) fail('Folio source mapping count changed')
    if (expectedMappings) {
      const actual = db.prepare('select * from folio_source_mappings').all()
      const planned = new Map(expectedMappings.map((row) => [row.key, row.hash]))
      if (planned.size !== actual.length || actual.some((row) => planned.get(`${row.source_system}\u0000${row.source_table}\u0000${row.source_record_id}\u0000${row.kind}`) !== digest(JSON.stringify(row)))) fail('Folio source mapping identities or contents changed during cutover')
    }
    if (Number(db.prepare("select count(*) as n from folio_records where kind='memberships'").get().n) !== 5) fail('Folio historical relationship count changed')
    const projections = db.prepare('select bindings_json from folio_projection_baselines').all()
    const bindings = projections.reduce((sum, row) => sum + Object.keys(JSON.parse(row.bindings_json)).length, 0)
    if (projections.length !== 105 || bindings !== (version === 0 ? 195 : 315)) fail('Folio projection baseline or field binding count changed')
    if (v3Plan) checkV3Rows(db, v3Plan, version, mode)
    if (version === 2 || version === 3) {
      const marker = db.prepare('select plan_hash from folio_catalog_migrations where version=?').get(version)
      if (!marker || !HASH.test(marker.plan_hash)) fail(`Folio v${version} migration marker is missing`)
      if (version === 3) {
        const archivedRecords = db.prepare("select count(*) as n from folio_catalog_legacy_snapshots where object_type='sku-packaging-v3-record'").get().n
        const archivedProjections = db.prepare("select count(*) as n from folio_catalog_legacy_snapshots where object_type='sku-packaging-v3-projection'").get().n
        if (archivedRecords !== 8 || archivedProjections !== 105) fail('Folio v3 legacy archive count changed')
      }
      return marker.plan_hash
    }
    return null
  } finally { db.exec('rollback'); db.close() }
}
function writeDurably(file, value, { exclusive = false } = {}) {
  if (exclusive && existsSync(file)) fail('cutover marker or receipt already exists')
  const tmp = `${file}.stage-${process.pid}`
  const bytes = `${JSON.stringify(value, null, 2)}\n`
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { writeFileSync(fd, bytes); fsyncSync(fd) } finally { closeSync(fd) }
  renameSync(tmp, file)
  const dir = openSync(path.dirname(file), constants.O_RDONLY)
  try { fsyncSync(dir) } finally { closeSync(dir) }
}
function writeRecoveryGate(file, bytes) {
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { writeFileSync(fd, bytes); fsyncSync(fd) } finally { closeSync(fd) }
  const dir = openSync(path.dirname(file), constants.O_RDONLY)
  try { fsyncSync(dir) } finally { closeSync(dir) }
}
function markerPath(deployRoot) {
  if (typeof deployRoot !== 'string' || !path.isAbsolute(deployRoot) || path.basename(deployRoot) !== '.trada-deploy') fail('invalid deployment root')
  return path.join(deployRoot, markerName)
}
function readMarker(deployRoot) {
  const file = markerPath(deployRoot)
  regular(file, 'cutover marker')
  const marker = JSON.parse(readFileSync(file, 'utf8'))
  if (marker.schemaVersion !== 1 || !['folio-catalog-v2', 'folio-sku-v3'].includes(marker.kind) || !SHA.test(marker.candidateSha ?? '') || !['prepared', 'deployed'].includes(marker.phase)) fail('cutover marker is invalid')
  return marker
}
function requireStopped(serviceState) {
  if (serviceState !== 'inactive') fail('old Folio service must be stopped and inactive')
}
function validatePlan(planFile, receiptFile) {
  const plan = JSON.parse(readFileSync(planFile, 'utf8'))
  const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'))
  if (plan.catalogVersion === 2) {
    if (plan.records?.length !== 102 || plan.historicalMemberships?.length !== 5 || plan.projectionBaselines?.length !== 105 || plan.newGroups?.length !== 2 || !plan.records.every((row) => row.reviewed === true) || !plan.projectionBaselines.every((row) => row.reviewed === true)) fail('catalog plan has an unexpected or unreviewed scope')
    if (!receipt.newGroupRecordIds || !HASH.test(receipt.dataPlanSha256 ?? '') || !HASH.test(receipt.configSha256 ?? '')) fail('Feishu migration receipt is incomplete')
    for (const group of plan.newGroups) if (!group.reviewed || !group.externalId || group.externalId !== receipt.newGroupRecordIds[group.id]) fail('new group external IDs are not the verified Feishu record IDs')
  } else if (plan.catalogVersion === 3) {
    if (plan.records?.length !== 8 || plan.otherRecords?.length !== 101 || plan.sourceMappings?.length !== 118 || plan.projectionBaselines?.length !== 105 || !plan.records.every((row) => row.kind === 'skus' && row.reviewed === true && row.issues?.length === 0 && row.externalId && row.baselineFields) || !plan.projectionBaselines.every((row) => row.reviewed === true)) fail('catalog v3 plan has an unexpected or unreviewed scope')
    const identity = [...plan.records, ...plan.otherRecords].map(({ id, kind }) => ({ id, kind }))
    if (identity.some((row) => typeof row.id !== 'string' || !row.id || typeof row.kind !== 'string' || !row.kind) || new Set(identity.map((row) => row.id)).size !== 109 || new Set(plan.sourceMappings.map((row) => row.key)).size !== 118 || new Set(plan.projectionBaselines.map((row) => `${row.sourceSystem}\u0000${row.sourceTable}\u0000${row.sourceRecordId}`)).size !== 105) fail('catalog v3 plan contains duplicate or invalid identities')
    if (receipt.verified !== true || receipt.planHash !== digest(JSON.stringify(plan)) || !HASH.test(receipt.configSha256 ?? '') || receipt.records?.length !== 8) fail('Feishu v3 migration receipt is incomplete or for a different plan')
    const readbacks = new Map(receipt.records.map((row) => [row.recordId, row]))
    if (readbacks.size !== 8) fail('Feishu v3 migration receipt contains duplicate records')
    for (const sku of plan.records) {
      const row = readbacks.get(sku.id)
      const fields = row?.fields
      if (!row || row.externalId !== sku.externalId || !fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).length !== Object.keys(sku.baselineFields).length || Object.keys(sku.baselineFields).some((key) => !own(fields, key) || JSON.stringify(fields[key]) !== JSON.stringify(sku.baselineFields[key]))) fail(`Feishu v3 readback differs from reviewed SKU ${sku.id}`)
    }
  } else fail('catalog plan version is unsupported')
  return plan
}

export function prepareFolioV2Release(manifest, { serviceState, deployRoot, nginxSite, sqlitePath }) {
  if (!manifest || Object.keys(manifest).sort().join(',') !== ['afterConfigs', 'beforeConfig', 'candidateSha', 'feishuReceipt', 'folioFeishuConfig', 'nginxBefore', 'plan', 'v1Backup'].sort().join(',') || !SHA.test(manifest.candidateSha ?? '')) fail('cutover manifest has invalid fields or candidate SHA')
  requireStopped(serviceState)
  if (existsSync(markerPath(deployRoot))) fail('cutover marker already exists')
  const evidence = Object.fromEntries(['beforeConfig', 'feishuReceipt', 'folioFeishuConfig', 'nginxBefore', 'plan', 'v1Backup'].map((key) => [key, fileEvidence(manifest[key], key)]))
  if (!Array.isArray(manifest.afterConfigs) || manifest.afterConfigs.length < 2 || new Set(manifest.afterConfigs.map((entry) => entry?.path)).size !== manifest.afterConfigs.length) fail('after-config path set is invalid')
  evidence.afterConfigs = manifest.afterConfigs.map(configEvidence)
  if (JSON.parse(readFileSync(manifest.feishuReceipt, 'utf8')).configSha256 !== evidence.folioFeishuConfig.sha256) fail('installed Folio Feishu field config differs from Feishu readback receipt')
  evidence.nginxGate = fileEvidence(nginxSite, 'live App maintenance Nginx', { privateFile: false })
  if (createAppMaintenanceNginx(readFileSync(manifest.nginxBefore, 'utf8'), APPS) !== readFileSync(nginxSite, 'utf8')) fail('live Nginx is not the exact four-App maintenance gate over the saved original')
  const plan = validatePlan(manifest.plan, manifest.feishuReceipt)
  const version = plan.catalogVersion
  const identities = version === 3 ? [...plan.records, ...plan.otherRecords].map(({ id, kind }) => ({ id, kind })) : undefined
  sqliteEvidence(manifest.v1Backup, version === 3 ? 2 : 0, version === 3 ? 109 : 107, identities, plan.sourceMappings, version === 3 ? plan : undefined)
  const actualPlanHash = sqliteEvidence(sqlitePath, version, 109, identities, plan.sourceMappings, version === 3 ? plan : undefined)
  if (actualPlanHash !== digest(JSON.stringify(plan))) fail(`live Folio v${version} migration hash does not match reviewed plan`)
  const marker = { schemaVersion: 1, kind: version === 3 ? 'folio-sku-v3' : 'folio-catalog-v2', phase: 'prepared', candidateSha: manifest.candidateSha, createdAt: new Date().toISOString(), sqlitePath, nginxSite, planHash: actualPlanHash, evidence }
  writeDurably(markerPath(deployRoot), marker, { exclusive: true })
  return { phase: marker.phase, candidateSha: marker.candidateSha, planHash: marker.planHash }
}

export function verifyFolioV2Release(deployRoot, sha, nginxSite, sqlitePath, serviceState) {
  const marker = readMarker(deployRoot)
  if (marker.phase !== 'prepared' || marker.candidateSha !== sha || marker.nginxSite !== nginxSite || marker.sqlitePath !== sqlitePath) fail('cutover marker does not match this exact release and production paths')
  requireStopped(serviceState)
  for (const key of ['beforeConfig', 'feishuReceipt', 'folioFeishuConfig', 'nginxBefore', 'plan', 'v1Backup', 'nginxGate']) assertEvidence(marker.evidence[key], key, { privateFile: key !== 'nginxGate' })
  for (const entry of marker.evidence.afterConfigs) assertConfigEvidence(entry)
  if (createAppMaintenanceNginx(readFileSync(marker.evidence.nginxBefore.path, 'utf8'), APPS) !== readFileSync(nginxSite, 'utf8')) fail('four-App maintenance gate is no longer exact')
  const version = catalogVersion(marker)
  const plan = validatePlan(marker.evidence.plan.path, marker.evidence.feishuReceipt.path)
  if (plan.catalogVersion !== version || digest(JSON.stringify(plan)) !== marker.planHash) fail('catalog plan changed after cutover preparation')
  const identities = version === 3 ? [...plan.records, ...plan.otherRecords].map(({ id, kind }) => ({ id, kind })) : undefined
  sqliteEvidence(marker.evidence.v1Backup.path, version === 3 ? 2 : 0, version === 3 ? 109 : 107, identities, plan.sourceMappings, version === 3 ? plan : undefined)
  if (sqliteEvidence(sqlitePath, version, 109, identities, plan.sourceMappings, version === 3 ? plan : undefined) !== marker.planHash) fail(`live Folio v${version} migration changed`)
  return { phase: marker.phase, candidateSha: marker.candidateSha }
}

export function assertFolioV2StoppedHazard(deployRoot, sha, sqlitePath) {
  const marker = readMarker(deployRoot)
  if (marker.candidateSha !== sha || marker.sqlitePath !== sqlitePath) fail('cutover hazard marker identity does not match')
  const version = catalogVersion(marker)
  const plan = validatePlan(marker.evidence.plan.path, marker.evidence.feishuReceipt.path)
  if (plan.catalogVersion !== version || digest(JSON.stringify(plan)) !== marker.planHash) fail('cutover hazard plan changed')
  const identities = version === 3 ? [...plan.records, ...plan.otherRecords].map(({ id, kind }) => ({ id, kind })) : undefined
  if (sqliteEvidence(sqlitePath, version, 109, identities, plan.sourceMappings, version === 3 ? plan : undefined, version === 3 ? 'runtime' : 'strict') !== marker.planHash) fail(`cutover hazard live database is not the reviewed v${version} plan`)
  return true
}

export function markFolioV2Deployed(deployRoot, sha, nginxSite, finalConfig, releaseRoot) {
  const marker = readMarker(deployRoot)
  if (marker.phase !== 'prepared' || marker.candidateSha !== sha || marker.nginxSite !== nginxSite || !path.isAbsolute(releaseRoot)) fail('cannot mark another Folio release deployed')
  if (readFileSync(nginxSite, 'utf8') !== createAppMaintenanceNginx(readFileSync(finalConfig, 'utf8'), APPS)) fail('final release did not retain the exact four-App gate')
  const version = catalogVersion(marker)
  const plan = validatePlan(marker.evidence.plan.path, marker.evidence.feishuReceipt.path)
  const identities = version === 3 ? [...plan.records, ...plan.otherRecords].map(({ id, kind }) => ({ id, kind })) : undefined
  if (plan.catalogVersion !== version || sqliteEvidence(marker.sqlitePath, version, 109, identities, plan.sourceMappings, version === 3 ? plan : undefined, 'runtime') !== marker.planHash) fail('live Folio migration changed')
  marker.phase = 'deployed'
  marker.releaseRoot = realpathSync(releaseRoot)
  marker.finalConfig = fileEvidence(finalConfig, 'final Nginx config', { privateFile: false })
  marker.deployedAt = new Date().toISOString()
  writeDurably(markerPath(deployRoot), marker)
  return { phase: marker.phase, candidateSha: marker.candidateSha }
}

export function verifyFolioV2Completion(deployRoot, sha, nginxSite, verificationReceipt) {
  const marker = readMarker(deployRoot)
  if (marker.phase !== 'deployed' || marker.candidateSha !== sha || marker.nginxSite !== nginxSite) fail('deployed cutover marker does not match')
  if (realpathSync(path.join(deployRoot, 'current')) !== marker.releaseRoot) fail('current release changed before cutover completion')
  assertEvidence(marker.finalConfig, 'final Nginx config', { privateFile: false })
  if (readFileSync(nginxSite, 'utf8') !== createAppMaintenanceNginx(readFileSync(marker.finalConfig.path, 'utf8'), APPS)) fail('four-App maintenance gate is no longer exact')
  for (const key of ['beforeConfig', 'feishuReceipt', 'folioFeishuConfig', 'nginxBefore', 'plan', 'v1Backup']) assertEvidence(marker.evidence[key], key)
  for (const entry of marker.evidence.afterConfigs) assertConfigEvidence(entry)
  const version = catalogVersion(marker)
  const plan = validatePlan(marker.evidence.plan.path, marker.evidence.feishuReceipt.path)
  const identities = version === 3 ? [...plan.records, ...plan.otherRecords].map(({ id, kind }) => ({ id, kind })) : undefined
  if (plan.catalogVersion !== version || sqliteEvidence(marker.sqlitePath, version, 109, identities, plan.sourceMappings, version === 3 ? plan : undefined, 'runtime') !== marker.planHash) fail('live Folio migration changed')
  regular(verificationReceipt, 'independent verification receipt')
  const proof = JSON.parse(readFileSync(verificationReceipt, 'utf8'))
  if (proof.candidateSha !== sha || proof.oldRecordIdsVerified !== (version === 3 ? 109 : 107) || proof.newGroupIdsVerified !== (version === 3 ? 0 : 2) || version === 3 && proof.skuRecordsVerified !== 8 || proof.sourceMappingsVerified !== 118 || proof.fieldBindingsVerified !== 315 || proof.historicalMembershipsVerified !== 5 || proof.feishuReadbackVerified !== true || proof.sourceProjectionVerified !== true || proof.syncVerified !== true || proof.runningIdentityVerified !== true || typeof proof.publicOrigin !== 'string' || !/^https:\/\/[^/]+$/.test(proof.publicOrigin)) fail('independent verification receipt is incomplete')
  return { marker, proofSha256: digest(readFileSync(verificationReceipt)) }
}

function command(argv) {
  const result = spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' })
  if (result.status !== 0) fail(`${argv[0]} failed with status ${result.status ?? 'signal'}`)
}
function publicStatus(url, expected) {
  const result = spawnSync('curl', ['--silent', '--show-error', '--output', '/dev/null', '--write-out', '%{http_code}', '--connect-timeout', '2', '--max-time', '8', url], { encoding: 'utf8' })
  if (result.status !== 0 || result.stdout !== String(expected)) fail(`post-cutover HTTPS probe failed for ${new URL(url).pathname}`)
}
function serviceState() { return spawnSync('systemctl', ['is-active', 'trada-folio'], { encoding: 'utf8' }).stdout.trim() }
export function completeFolioV2Release(deployRoot, sha, nginxSite, proof, { state = serviceState, install, probe = publicStatus } = {}) {
  const { marker, proofSha256 } = verifyFolioV2Completion(deployRoot, sha, nginxSite, proof)
  if (state() !== 'active') fail('new Folio service is not active')
  const artifactPrefix = marker.kind === 'folio-sku-v3' ? 'folio-v3' : 'folio-v2'
  const attempt = randomUUID()
  const gatePath = path.join(deployRoot, `${artifactPrefix}-final-gate-${sha}-${attempt}.conf`)
  writeRecoveryGate(gatePath, readFileSync(nginxSite))
  const installer = path.join(marker.releaseRoot, 'trada/tooling/scripts/ops/install-nginx-config.sh')
  const apply = install ?? ((candidate, backup) => command(['bash', installer, candidate, nginxSite, backup, '--allow-managed-location-additions']))
  try {
    apply(marker.finalConfig.path, path.join(deployRoot, `${artifactPrefix}-final-nginx-backup-${sha}-${attempt}`))
    const origin = JSON.parse(readFileSync(proof, 'utf8')).publicOrigin
    for (const app of APPS) probe(`${origin}/trada/${app}/`, 200)
    probe(`${origin}/trada/folio/api/bootstrap`, 401)
    const completed = { ...marker, phase: 'completed', completedAt: new Date().toISOString(), verificationReceipt: fileEvidence(proof, 'independent verification receipt'), verificationReceiptSha256: proofSha256 }
    const completedFile = path.join(deployRoot, `${artifactPrefix}-completed-${sha}.json`)
    writeDurably(completedFile, completed, { exclusive: true })
    renameSync(markerPath(deployRoot), path.join(deployRoot, `${artifactPrefix}-closed-${sha}.json`))
    return { phase: 'completed', candidateSha: sha }
  } catch (error) {
    apply(gatePath, path.join(deployRoot, `${artifactPrefix}-failed-open-nginx-backup-${sha}-${attempt}`))
    throw error
  }
}
function main() {
  const [action, ...args] = process.argv.slice(2)
  if (process.getuid?.() !== 0) fail('root execution is required for production cutover state')
  if (action === 'prepare' && args.length === 4) {
    const [manifestFile, deployRoot, nginxSite, sqlitePath] = args
    regular(manifestFile, 'cutover manifest')
    console.log(JSON.stringify(prepareFolioV2Release(JSON.parse(readFileSync(manifestFile, 'utf8')), { serviceState: serviceState(), deployRoot, nginxSite, sqlitePath })))
  } else if (action === 'verify' && args.length === 4) {
    console.log(JSON.stringify(verifyFolioV2Release(args[0], args[1], args[2], args[3], serviceState())))
  } else if (action === 'guard-stop' && args.length === 3) {
    assertFolioV2StoppedHazard(...args)
  } else if (action === 'mark-deployed' && args.length === 5) {
    console.log(JSON.stringify(markFolioV2Deployed(...args)))
  } else if (action === 'complete' && args.length === 4) {
    const [deployRoot, sha, nginxSite, proof] = args
    if (process.env.TRADA_FOLIO_V2_LOCKED !== '1') {
      const result = spawnSync('flock', ['-n', path.join(deployRoot, 'deploy.lock'), 'env', 'TRADA_FOLIO_V2_LOCKED=1', process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' })
      process.exit(result.status ?? 1)
    }
    console.log(JSON.stringify(completeFolioV2Release(deployRoot, sha, nginxSite, proof)))
  } else fail('usage: prepare MANIFEST DEPLOY_ROOT NGINX_SITE FOLIO_SQLITE | verify DEPLOY_ROOT SHA NGINX_SITE FOLIO_SQLITE | guard-stop DEPLOY_ROOT SHA FOLIO_SQLITE | mark-deployed DEPLOY_ROOT SHA NGINX_SITE FINAL_CONFIG RELEASE_ROOT | complete DEPLOY_ROOT SHA NGINX_SITE VERIFICATION_RECEIPT')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
}
