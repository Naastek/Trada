import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { rmSync } from 'node:fs'
import test from 'node:test'

import { createAppMaintenanceNginx } from './create-app-maintenance-nginx.mjs'
import { prepareFolioV2Release, verifyFolioV2Release, assertFolioV2StoppedHazard, markFolioV2Deployed, verifyFolioV2Completion, completeFolioV2Release } from './folio-catalog-v2-release.mjs'

const sha = 'a'.repeat(40)
const digest = (value) => createHash('sha256').update(value).digest('hex')
const apps = ['folio', 'formdesk', 'stoka', 'richer']
const sourceMapping = (n) => ({ id: `mapping-${n}`, source_system: 'source', source_table: 'table', source_record_id: String(n), kind: 'skus' })
const oldFields = (n) => ({ legacy: `value-${n}` })
const projectionFields = (n) => ({ source: n })
const oldBindings = (n) => ({ first: { recordId: n === 0 ? 'id-5' : 'id-13', fieldName: n === 0 ? '规格名称' : '名称' }, second: { recordId: 'id-14', fieldName: '名称' }, third: { recordId: 'id-15', fieldName: '名称' } })
function save(file, value) { writeFileSync(file, value, { mode: 0o600 }); return file }
function updateDb(file, sql, ...args) { const db = new DatabaseSync(file); try { db.prepare(sql).run(...args) } finally { db.close() } }
function database(file, version, planHash, plan) {
  const db = new DatabaseSync(file)
  db.exec('create table folio_records (id text,kind text,version integer,fields_json text,external_id text); create table folio_sync_baselines (record_id text,version integer,fields_json text); create table folio_source_mappings (id text,source_system text,source_table text,source_record_id text,kind text); create table folio_projection_baselines (source_system text,source_table text,source_record_id text,version integer,fields_json text,bindings_json text); create table folio_catalog_migrations (version integer,plan_hash text); create table folio_catalog_legacy_snapshots (object_type text)')
  const insert = db.prepare('insert into folio_records values(?,?,?,?,?)')
  for (let i = 0; i < (version === 0 ? 107 : 109); i++) {
    const sku = i >= 5 && i < 13
    const plannedSku = plan?.catalogVersion === 3 && sku ? plan.records[i - 5] : null
    insert.run(`id-${i}`, i < 5 ? 'memberships' : sku ? 'skus' : 'groups', version === 3 && sku ? 5 : 4, JSON.stringify(version === 3 && sku ? plannedSku.fields : oldFields(i)), sku ? `sku-${i - 5}` : null)
    db.prepare('insert into folio_sync_baselines values(?,?,?)').run(`id-${i}`, version === 3 && sku ? 3 : 2, JSON.stringify(version === 3 && sku ? plannedSku.baselineFields : oldFields(i)))
  }
  for (let i = 0; i < 118; i++) db.prepare('insert into folio_source_mappings values(?,?,?,?,?)').run(...Object.values(sourceMapping(i)))
  for (let i = 0; i < 105; i++) db.prepare('insert into folio_projection_baselines values(?,?,?,?,?,?)').run('source', 'table', String(i), version === 3 ? 6 : 5, JSON.stringify(projectionFields(i)), JSON.stringify(version === 0 ? Object.fromEntries(Array.from({ length: i < 90 ? 2 : 1 }, (_, n) => [`field-${n}`, {}])) : version === 3 && plan?.catalogVersion === 3 ? plan.projectionBaselines[i].bindings : oldBindings(i)))
  if (version === 2 || version === 3) db.prepare('insert into folio_catalog_migrations values(?,?)').run(version, planHash)
  if (version === 3) {
    for (let i = 0; i < 8; i++) db.prepare('insert into folio_catalog_legacy_snapshots values(?)').run('sku-packaging-v3-record')
    for (let i = 0; i < 105; i++) db.prepare('insert into folio_catalog_legacy_snapshots values(?)').run('sku-packaging-v3-projection')
  }
  db.exec(`pragma user_version=${version}`)
  db.close()
  chmodSync(file, 0o600)
  return file
}
function fixture(version = 2) {
  const root = mkdtempSync(path.join(tmpdir(), `folio-v${version}-release-`))
  const deployRoot = path.join(root, '.trada-deploy')
  const releaseRoot = path.join(root, 'release')
  mkdirSync(deployRoot)
  mkdirSync(releaseRoot)
  const before = `server { listen 443 ssl; location /trada/folio/ { return 200; } location = /trada/folio { return 200; } location /trada/formdesk/ { return 200; } location = /trada/formdesk { return 200; } location /trada/stoka/ { return 200; } location = /trada/stoka { return 200; } location /trada/richer/ { return 200; } location = /trada/richer { return 200; } location /cogentia/ { return 200; } }`
  const nginxBefore = save(path.join(root, 'nginx-before'), before)
  const nginxSite = save(path.join(root, 'nginx-live'), createAppMaintenanceNginx(before, apps))
  const plan = version === 2
    ? { catalogVersion: 2, records: Array.from({ length: 102 }, () => ({ reviewed: true })), historicalMemberships: Array.from({ length: 5 }, () => ({})), projectionBaselines: Array.from({ length: 105 }, () => ({ reviewed: true })), newGroups: [{ id: 'one', externalId: 'rec1', reviewed: true }, { id: 'two', externalId: 'rec2', reviewed: true }] }
    : { catalogVersion: 3,
      records: Array.from({ length: 8 }, (_, n) => ({ id: `id-${n + 5}`, kind: 'skus', version: 4, fieldsHash: digest(JSON.stringify(oldFields(n + 5))), baselineVersion: 2, baselineHash: digest(JSON.stringify(oldFields(n + 5))), externalId: `sku-${n}`, reviewed: true, issues: [], fields: { '规格名称': `${n + 1}kg` }, baselineFields: { '规格名称': `${n + 1}kg` } })),
      otherRecords: [0, 1, 2, 3, 4, ...Array.from({ length: 96 }, (_, n) => n + 13)].map((n) => ({ id: `id-${n}`, kind: n < 5 ? 'memberships' : 'groups', version: 4, fieldsHash: digest(JSON.stringify(oldFields(n))), baselineVersion: 2, baselineHash: digest(JSON.stringify(oldFields(n))) })),
      sourceMappings: Array.from({ length: 118 }, (_, n) => ({ key: `source\u0000table\u0000${n}\u0000skus`, hash: digest(JSON.stringify(sourceMapping(n))) })),
      projectionBaselines: Array.from({ length: 105 }, (_, n) => ({ sourceSystem: 'source', sourceTable: 'table', sourceRecordId: String(n), version: 5, fieldsHash: digest(JSON.stringify(projectionFields(n))), bindingsHash: digest(JSON.stringify(oldBindings(n))), fields: projectionFields(n), bindings: n === 0 ? { ...oldBindings(n), first: { ...oldBindings(n).first, publishAfterVersion: 5 } } : oldBindings(n), reviewed: true })) }
  const planFile = save(path.join(root, 'plan.json'), JSON.stringify(plan))
  const folioFeishuConfig = save(path.join(root, 'folio-feishu-config.json'), '{"tables":{}}')
  const receipt = version === 2
    ? { newGroupRecordIds: { one: 'rec1', two: 'rec2' }, dataPlanSha256: 'b'.repeat(64), configSha256: digest(readFileSync(folioFeishuConfig)) }
    : { planHash: digest(JSON.stringify(plan)), verified: true, records: plan.records.map((row) => ({ recordId: row.id, externalId: row.externalId, fields: row.baselineFields })), configSha256: digest(readFileSync(folioFeishuConfig)) }
  const receiptFile = save(path.join(root, 'feishu-receipt.json'), JSON.stringify(receipt))
  const sqlitePath = database(path.join(root, `folio-v${version}.sqlite`), version, digest(JSON.stringify(plan)), plan)
  const v1Backup = database(path.join(root, `folio-v${version - 1}.sqlite`), version === 3 ? 2 : 0, 'c'.repeat(64), plan)
  const beforeConfig = save(path.join(root, 'before-config.json'), '{}')
  const afterConfigs = [1, 2, 3].map((n) => ({ kind: n === 3 ? 'id-mapping' : 'private', path: save(path.join(root, `after-${n}.json`), `{ "n": ${n} }`) }))
  chmodSync(afterConfigs[2].path, 0o644)
  const manifest = { candidateSha: sha, beforeConfig, feishuReceipt: receiptFile, folioFeishuConfig, nginxBefore, plan: planFile, v1Backup, afterConfigs }
  return { root, deployRoot, releaseRoot, nginxSite, nginxBefore, sqlitePath, manifest, plan }
}

test('v2 marker binds exact SHA, stopped Folio, v1 backup, plan, configs and four-App gate', () => {
  const f = fixture()
  try {
    assert.throws(() => prepareFolioV2Release(f.manifest, { serviceState: 'active', deployRoot: f.deployRoot, nginxSite: f.nginxSite, sqlitePath: f.sqlitePath }), /stopped/)
    const prepared = prepareFolioV2Release(f.manifest, { serviceState: 'inactive', deployRoot: f.deployRoot, nginxSite: f.nginxSite, sqlitePath: f.sqlitePath })
    assert.equal(prepared.candidateSha, sha)
    assert.equal(assertFolioV2StoppedHazard(f.deployRoot, sha, f.sqlitePath), true)
    assert.throws(() => assertFolioV2StoppedHazard(f.deployRoot, 'd'.repeat(40), f.sqlitePath), /identity/)
    assert.throws(() => assertFolioV2StoppedHazard(f.deployRoot, sha, f.manifest.v1Backup), /identity/)
    assert.equal(verifyFolioV2Release(f.deployRoot, sha, f.nginxSite, f.sqlitePath, 'inactive').phase, 'prepared')
    assert.throws(() => verifyFolioV2Release(f.deployRoot, 'd'.repeat(40), f.nginxSite, f.sqlitePath, 'inactive'), /does not match/)
    assert.throws(() => verifyFolioV2Release(f.deployRoot, sha, f.nginxSite, f.sqlitePath, 'active'), /stopped/)
    save(f.manifest.afterConfigs[0].path, 'changed')
    assert.throws(() => verifyFolioV2Release(f.deployRoot, sha, f.nginxSite, f.sqlitePath, 'inactive'), /changed/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('v2 preparation rejects a Feishu receipt for different installed field mappings', () => {
  const f = fixture()
  try {
    const receipt = JSON.parse(readFileSync(f.manifest.feishuReceipt, 'utf8'))
    save(f.manifest.feishuReceipt, JSON.stringify({ ...receipt, configSha256: 'e'.repeat(64) }))
    assert.throws(() => prepareFolioV2Release(f.manifest, { serviceState: 'inactive', deployRoot: f.deployRoot, nginxSite: f.nginxSite, sqlitePath: f.sqlitePath }), /field config differs/)
    assert.equal(existsSync(path.join(f.deployRoot, 'folio-v2-pending.json')), false)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('v2 completion requires retained gate, exact running release and independent verification receipt', () => {
  const f = fixture()
  try {
    prepareFolioV2Release(f.manifest, { serviceState: 'inactive', deployRoot: f.deployRoot, nginxSite: f.nginxSite, sqlitePath: f.sqlitePath })
    symlinkSync(f.releaseRoot, path.join(f.deployRoot, 'current'))
    const finalConfig = f.nginxBefore
    assert.equal(markFolioV2Deployed(f.deployRoot, sha, f.nginxSite, finalConfig, f.releaseRoot).phase, 'deployed')
    const proof = save(path.join(f.root, 'proof.json'), JSON.stringify({ candidateSha: sha, oldRecordIdsVerified: 107, newGroupIdsVerified: 2, sourceMappingsVerified: 118, fieldBindingsVerified: 315, historicalMembershipsVerified: 5, feishuReadbackVerified: true, sourceProjectionVerified: true, syncVerified: true, runningIdentityVerified: true, publicOrigin: 'https://example.invalid' }))
    assert.equal(verifyFolioV2Completion(f.deployRoot, sha, f.nginxSite, proof).proofSha256, digest(readFileSync(proof)))
    save(proof, '{}')
    assert.throws(() => verifyFolioV2Completion(f.deployRoot, sha, f.nginxSite, proof), /incomplete/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('explicit v2 completion opens traffic only after proof and restores the gate on failed probe', () => {
  for (const failProbe of [true, false]) {
    const f = fixture()
    try {
      prepareFolioV2Release(f.manifest, { serviceState: 'inactive', deployRoot: f.deployRoot, nginxSite: f.nginxSite, sqlitePath: f.sqlitePath })
      symlinkSync(f.releaseRoot, path.join(f.deployRoot, 'current'))
      markFolioV2Deployed(f.deployRoot, sha, f.nginxSite, f.nginxBefore, f.releaseRoot)
      const gateBytes = readFileSync(f.nginxSite, 'utf8')
      const proof = save(path.join(f.root, 'proof.json'), JSON.stringify({ candidateSha: sha, oldRecordIdsVerified: 107, newGroupIdsVerified: 2, sourceMappingsVerified: 118, fieldBindingsVerified: 315, historicalMembershipsVerified: 5, feishuReadbackVerified: true, sourceProjectionVerified: true, syncVerified: true, runningIdentityVerified: true, publicOrigin: 'https://example.invalid' }))
      const actions = { state: () => 'active', install: (candidate) => copyFileSync(candidate, f.nginxSite), probe: () => { if (failProbe) throw new Error('synthetic public probe failed') } }
      if (failProbe) {
        assert.throws(() => completeFolioV2Release(f.deployRoot, sha, f.nginxSite, proof, actions), /synthetic public probe failed/)
        assert.equal(readFileSync(f.nginxSite, 'utf8'), gateBytes)
        assert.equal(existsSync(path.join(f.deployRoot, 'folio-v2-pending.json')), true)
        const retry = { ...actions, probe: () => {} }
        assert.equal(completeFolioV2Release(f.deployRoot, sha, f.nginxSite, proof, retry).phase, 'completed')
        assert.equal(readdirSync(f.deployRoot).filter((name) => name.startsWith(`folio-v2-final-gate-${sha}-`)).length, 2)
      } else {
        assert.equal(completeFolioV2Release(f.deployRoot, sha, f.nginxSite, proof, actions).phase, 'completed')
        assert.equal(readFileSync(f.nginxSite, 'utf8'), readFileSync(f.nginxBefore, 'utf8'))
        assert.equal(existsSync(path.join(f.deployRoot, 'folio-v2-pending.json')), false)
        assert.equal(existsSync(path.join(f.deployRoot, `folio-v2-completed-${sha}.json`)), true)
      }
    } finally { rmSync(f.root, { recursive: true, force: true }) }
  }
})

test('v3 preparation binds stopped service, exact reviewed SKU IDs, Feishu readback and migrated SQLite hash', () => {
  const f = fixture(3)
  try {
    const prepare = () => prepareFolioV2Release(f.manifest, { serviceState: 'inactive', deployRoot: f.deployRoot, nginxSite: f.nginxSite, sqlitePath: f.sqlitePath })
    assert.throws(() => prepareFolioV2Release(f.manifest, { serviceState: 'active', deployRoot: f.deployRoot, nginxSite: f.nginxSite, sqlitePath: f.sqlitePath }), /stopped/)
    const receipt = JSON.parse(readFileSync(f.manifest.feishuReceipt, 'utf8'))
    receipt.records[0].fields['规格名称'] = 'wrong'
    save(f.manifest.feishuReceipt, JSON.stringify(receipt))
    assert.throws(prepare, /readback differs/)
    receipt.records[0].fields = f.plan.records[0].baselineFields
    save(f.manifest.feishuReceipt, JSON.stringify(receipt))
    const db = new DatabaseSync(f.sqlitePath)
    db.prepare('update folio_catalog_migrations set plan_hash=? where version=3').run('d'.repeat(64))
    db.close()
    assert.throws(prepare, /migration hash does not match/)
    const fixed = new DatabaseSync(f.sqlitePath)
    fixed.prepare('update folio_catalog_migrations set plan_hash=? where version=3').run(digest(JSON.stringify(f.plan)))
    fixed.close()
    assert.equal(prepare().phase, 'prepared')
    const marker = JSON.parse(readFileSync(path.join(f.deployRoot, 'folio-v2-pending.json'), 'utf8'))
    assert.equal(marker.kind, 'folio-sku-v3')
    assert.equal(marker.planHash, digest(JSON.stringify(f.plan)))
    assert.equal(verifyFolioV2Release(f.deployRoot, sha, f.nginxSite, f.sqlitePath, 'inactive').phase, 'prepared')
    assert.equal(assertFolioV2StoppedHazard(f.deployRoot, sha, f.sqlitePath), true)
    assert.throws(() => verifyFolioV2Release(f.deployRoot, 'd'.repeat(40), f.nginxSite, f.sqlitePath, 'inactive'), /does not match/)
    assert.throws(() => verifyFolioV2Release(f.deployRoot, sha, f.nginxSite, f.sqlitePath, 'active'), /stopped/)
    assert.throws(() => markFolioV2Deployed(f.deployRoot, 'd'.repeat(40), f.nginxSite, f.nginxBefore, f.releaseRoot), /another Folio release/)
    const changed = new DatabaseSync(f.sqlitePath)
    changed.prepare('update folio_records set id=? where id=?').run('not-reviewed', 'id-5')
    changed.close()
    assert.throws(() => assertFolioV2StoppedHazard(f.deployRoot, sha, f.sqlitePath), /record IDs or kinds changed/)
    const remapped = new DatabaseSync(f.sqlitePath)
    remapped.prepare('update folio_records set id=? where id=?').run('id-5', 'not-reviewed')
    remapped.prepare('update folio_source_mappings set source_record_id=? where id=?').run('changed', 'mapping-0')
    remapped.close()
    assert.throws(() => assertFolioV2StoppedHazard(f.deployRoot, sha, f.sqlitePath), /mapping identities or contents changed/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('v3 rejects changed predecessor guards and migrated fields, baselines and projection bindings', () => {
  const f = fixture(3)
  try {
    const prepare = () => prepareFolioV2Release(f.manifest, { serviceState: 'inactive', deployRoot: f.deployRoot, nginxSite: f.nginxSite, sqlitePath: f.sqlitePath })
    updateDb(f.manifest.v1Backup, 'update folio_records set version=version+1 where id=?', 'id-5')
    assert.throws(prepare, /v2 guard record/)
    updateDb(f.manifest.v1Backup, 'update folio_records set version=version-1 where id=?', 'id-5')
    updateDb(f.manifest.v1Backup, 'update folio_sync_baselines set fields_json=? where record_id=?', '{"changed":true}', 'id-5')
    assert.throws(prepare, /sync baseline changed/)
    updateDb(f.manifest.v1Backup, 'update folio_sync_baselines set fields_json=? where record_id=?', JSON.stringify(oldFields(5)), 'id-5')
    updateDb(f.manifest.v1Backup, 'update folio_projection_baselines set bindings_json=? where source_record_id=?', JSON.stringify({ ...oldBindings(0), first: { recordId: 'id-6', fieldName: '规格名称' } }), '0')
    assert.throws(prepare, /projection baseline/)
    updateDb(f.manifest.v1Backup, 'update folio_projection_baselines set bindings_json=? where source_record_id=?', JSON.stringify(oldBindings(0)), '0')
    prepare()
    updateDb(f.sqlitePath, 'update folio_records set fields_json=? where id=?', '{"规格名称":"tampered"}', 'id-5')
    assert.throws(() => verifyFolioV2Release(f.deployRoot, sha, f.nginxSite, f.sqlitePath, 'inactive'), /v3 migrated record/)
    updateDb(f.sqlitePath, 'update folio_records set fields_json=? where id=?', JSON.stringify(f.plan.records[0].fields), 'id-5')
    updateDb(f.sqlitePath, 'update folio_sync_baselines set version=version+1 where record_id=?', 'id-5')
    assert.throws(() => verifyFolioV2Release(f.deployRoot, sha, f.nginxSite, f.sqlitePath, 'inactive'), /sync baseline changed/)
    updateDb(f.sqlitePath, 'update folio_sync_baselines set version=version-1 where record_id=?', 'id-5')
    updateDb(f.sqlitePath, 'update folio_projection_baselines set bindings_json=? where source_record_id=?', JSON.stringify(oldBindings(0)), '0')
    assert.throws(() => verifyFolioV2Release(f.deployRoot, sha, f.nginxSite, f.sqlitePath, 'inactive'), /projection baseline/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('v3 deployment allows later audited version progression while retaining identities and migration floor', () => {
  const f = fixture(3)
  try {
    prepareFolioV2Release(f.manifest, { serviceState: 'inactive', deployRoot: f.deployRoot, nginxSite: f.nginxSite, sqlitePath: f.sqlitePath })
    symlinkSync(f.releaseRoot, path.join(f.deployRoot, 'current'))
    updateDb(f.sqlitePath, 'update folio_records set version=version+1,fields_json=? where id=?', '{"规格名称":"updated after migration"}', 'id-5')
    updateDb(f.sqlitePath, 'update folio_sync_baselines set version=version+1,fields_json=? where record_id=?', '{"规格名称":"updated after migration"}', 'id-5')
    updateDb(f.sqlitePath, 'update folio_projection_baselines set version=version+1,bindings_json=? where source_record_id=?', JSON.stringify(oldBindings(0)), '0')
    assert.equal(assertFolioV2StoppedHazard(f.deployRoot, sha, f.sqlitePath), true)
    assert.equal(markFolioV2Deployed(f.deployRoot, sha, f.nginxSite, f.nginxBefore, f.releaseRoot).phase, 'deployed')
    const proof = save(path.join(f.root, 'proof.json'), JSON.stringify({ candidateSha: sha, oldRecordIdsVerified: 109, newGroupIdsVerified: 0, skuRecordsVerified: 8, sourceMappingsVerified: 118, fieldBindingsVerified: 315, historicalMembershipsVerified: 5, feishuReadbackVerified: true, sourceProjectionVerified: true, syncVerified: true, runningIdentityVerified: true, publicOrigin: 'https://example.invalid' }))
    assert.equal(verifyFolioV2Completion(f.deployRoot, sha, f.nginxSite, proof).proofSha256, digest(readFileSync(proof)))
    updateDb(f.sqlitePath, 'update folio_records set version=? where id=?', 4, 'id-5')
    assert.throws(() => assertFolioV2StoppedHazard(f.deployRoot, sha, f.sqlitePath), /v3 migrated record/)
    assert.throws(() => verifyFolioV2Completion(f.deployRoot, sha, f.nginxSite, proof), /v3 migrated record/)
    updateDb(f.sqlitePath, 'update folio_records set version=?,fields_json=? where id=?', 6, '{invalid', 'id-5')
    assert.throws(() => verifyFolioV2Completion(f.deployRoot, sha, f.nginxSite, proof), /v3 migrated record/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('v3 completion requires independent 109-record and eight-SKU proof and retains gate on failed probe', () => {
  for (const failProbe of [true, false]) {
    const f = fixture(3)
    try {
      prepareFolioV2Release(f.manifest, { serviceState: 'inactive', deployRoot: f.deployRoot, nginxSite: f.nginxSite, sqlitePath: f.sqlitePath })
      symlinkSync(f.releaseRoot, path.join(f.deployRoot, 'current'))
      const gateBytes = readFileSync(f.nginxSite, 'utf8')
      assert.equal(markFolioV2Deployed(f.deployRoot, sha, f.nginxSite, f.nginxBefore, f.releaseRoot).phase, 'deployed')
      const proofObject = { candidateSha: sha, oldRecordIdsVerified: 109, newGroupIdsVerified: 0, skuRecordsVerified: 8, sourceMappingsVerified: 118, fieldBindingsVerified: 315, historicalMembershipsVerified: 5, feishuReadbackVerified: true, sourceProjectionVerified: true, syncVerified: true, runningIdentityVerified: true, publicOrigin: 'https://example.invalid' }
      const proof = save(path.join(f.root, 'proof.json'), JSON.stringify({ ...proofObject, skuRecordsVerified: 7 }))
      assert.throws(() => verifyFolioV2Completion(f.deployRoot, sha, f.nginxSite, proof), /incomplete/)
      save(proof, JSON.stringify(proofObject))
      assert.equal(verifyFolioV2Completion(f.deployRoot, sha, f.nginxSite, proof).proofSha256, digest(readFileSync(proof)))
      const actions = { state: () => 'active', install: (candidate) => copyFileSync(candidate, f.nginxSite), probe: () => { if (failProbe) throw new Error('synthetic public probe failed') } }
      if (failProbe) {
        assert.throws(() => completeFolioV2Release(f.deployRoot, sha, f.nginxSite, proof, actions), /synthetic public probe failed/)
        assert.equal(readFileSync(f.nginxSite, 'utf8'), gateBytes)
        assert.equal(existsSync(path.join(f.deployRoot, 'folio-v2-pending.json')), true)
        assert.equal(completeFolioV2Release(f.deployRoot, sha, f.nginxSite, proof, { ...actions, probe: () => {} }).phase, 'completed')
        assert.equal(readdirSync(f.deployRoot).filter((name) => name.startsWith(`folio-v3-final-gate-${sha}-`)).length, 2)
      } else {
        assert.equal(completeFolioV2Release(f.deployRoot, sha, f.nginxSite, proof, actions).phase, 'completed')
        assert.equal(existsSync(path.join(f.deployRoot, 'folio-v2-pending.json')), false)
        assert.equal(existsSync(path.join(f.deployRoot, `folio-v3-completed-${sha}.json`)), true)
      }
    } finally { rmSync(f.root, { recursive: true, force: true }) }
  }
})
