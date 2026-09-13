import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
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
function save(file, value) { writeFileSync(file, value, { mode: 0o600 }); return file }
function database(file, version, planHash) {
  const db = new DatabaseSync(file)
  db.exec('create table folio_records (id text,kind text); create table folio_source_mappings (id text); create table folio_projection_baselines (bindings_json text); create table folio_catalog_migrations (version integer,plan_hash text)')
  const insert = db.prepare('insert into folio_records values(?,?)')
  for (let i = 0; i < (version === 2 ? 109 : 107); i++) insert.run(`id-${i}`, i < 5 ? 'memberships' : 'groups')
  for (let i = 0; i < 118; i++) db.prepare('insert into folio_source_mappings values(?)').run(`mapping-${i}`)
  for (let i = 0; i < 105; i++) db.prepare('insert into folio_projection_baselines values(?)').run(JSON.stringify(Object.fromEntries(Array.from({ length: version === 2 ? 3 : i < 90 ? 2 : 1 }, (_, n) => [`field-${n}`, {}]))))
  if (version === 2) db.prepare('insert into folio_catalog_migrations values(2,?)').run(planHash)
  db.exec(`pragma user_version=${version}`)
  db.close()
  chmodSync(file, 0o600)
  return file
}
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'folio-v2-release-'))
  const deployRoot = path.join(root, '.trada-deploy')
  const releaseRoot = path.join(root, 'release')
  mkdirSync(deployRoot)
  mkdirSync(releaseRoot)
  const before = `server { listen 443 ssl; location /trada/folio/ { return 200; } location = /trada/folio { return 200; } location /trada/formdesk/ { return 200; } location = /trada/formdesk { return 200; } location /trada/stoka/ { return 200; } location = /trada/stoka { return 200; } location /trada/richer/ { return 200; } location = /trada/richer { return 200; } location /cogentia/ { return 200; } }`
  const nginxBefore = save(path.join(root, 'nginx-before'), before)
  const nginxSite = save(path.join(root, 'nginx-live'), createAppMaintenanceNginx(before, apps))
  const plan = { catalogVersion: 2, records: Array.from({ length: 102 }, () => ({ reviewed: true })), historicalMemberships: Array.from({ length: 5 }, () => ({})), projectionBaselines: Array.from({ length: 105 }, () => ({ reviewed: true })), newGroups: [{ id: 'one', externalId: 'rec1', reviewed: true }, { id: 'two', externalId: 'rec2', reviewed: true }] }
  const planFile = save(path.join(root, 'plan.json'), JSON.stringify(plan))
  const folioFeishuConfig = save(path.join(root, 'folio-feishu-config.json'), '{"tables":{}}')
  const receiptFile = save(path.join(root, 'feishu-receipt.json'), JSON.stringify({ newGroupRecordIds: { one: 'rec1', two: 'rec2' }, dataPlanSha256: 'b'.repeat(64), configSha256: digest(readFileSync(folioFeishuConfig)) }))
  const sqlitePath = database(path.join(root, 'folio-v2.sqlite'), 2, digest(JSON.stringify(plan)))
  const v1Backup = database(path.join(root, 'folio-v1.sqlite'), 0)
  const beforeConfig = save(path.join(root, 'before-config.json'), '{}')
  const afterConfigs = [1, 2, 3].map((n) => ({ kind: n === 3 ? 'id-mapping' : 'private', path: save(path.join(root, `after-${n}.json`), `{ "n": ${n} }`) }))
  chmodSync(afterConfigs[2].path, 0o644)
  const manifest = { candidateSha: sha, beforeConfig, feishuReceipt: receiptFile, folioFeishuConfig, nginxBefore, plan: planFile, v1Backup, afterConfigs }
  return { root, deployRoot, releaseRoot, nginxSite, nginxBefore, sqlitePath, manifest }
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
      } else {
        assert.equal(completeFolioV2Release(f.deployRoot, sha, f.nginxSite, proof, actions).phase, 'completed')
        assert.equal(readFileSync(f.nginxSite, 'utf8'), readFileSync(f.nginxBefore, 'utf8'))
        assert.equal(existsSync(path.join(f.deployRoot, 'folio-v2-pending.json')), false)
        assert.equal(existsSync(path.join(f.deployRoot, `folio-v2-completed-${sha}.json`)), true)
      }
    } finally { rmSync(f.root, { recursive: true, force: true }) }
  }
})
