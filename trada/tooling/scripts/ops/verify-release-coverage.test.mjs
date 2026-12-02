import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { maintenanceApps } from './create-app-maintenance-nginx.mjs'
import { deploymentBackupCapabilities } from './create-deploy-backups.mjs'
import { backendApps } from './app-release-runtime.mjs'
import { ALL_APP_KEYS } from './deploy-remote-apply.mjs'
const frontendBuildApps = ALL_APP_KEYS
const frontendApps = ALL_APP_KEYS
import {
  reviewedFullReleaseApps,
  validateReleaseCoverage,
  verifyInstalledMaintenanceTools,
  verifyReleaseCoverage,
} from './verify-release-coverage.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const manifest = JSON.parse(readFileSync(path.join(root, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
const profile = JSON.parse(readFileSync(path.join(root, 'trada/tooling/scripts/ops/release-coverage.json'), 'utf8'))
const clone = (value) => structuredClone(value)

test('current runtime Apps have explicit maintenance, checkpoint, daily and host-tool coverage', () => {
  const result = verifyReleaseCoverage(root)
  assert.equal(result.apps.length, 11)
  assert.equal(result.businessApps.length, 10)
  assert(result.dailyComponents.includes('richer-attachments'))
  assert(result.dailyComponents.includes('pacta-postgresql'))
  assert(!result.apps.includes('feishu-identity'))
  assert(!result.dailyComponentsByState['disabled-uninitialized'].includes('feishu-identity'))
  assert(result.dailyComponentsByState['disabled-existing'].includes('feishu-identity'))
  assert(result.dailyComponentsByState['enabled-existing'].includes('feishu-identity'))
})

test('PassAuth identity sidecar requires policy v4 and the complete three-state contract', () => {
  const oldProfile = clone(profile)
  oldProfile.schemaVersion = 1
  assert.throws(() => validateReleaseCoverage(manifest, oldProfile), /profile version/i)

  const oldPolicy = clone(profile)
  oldPolicy.dailyPolicyVersion = 5
  assert.throws(() => validateReleaseCoverage(manifest, oldPolicy), /daily policy v6/i)

  const missingSidecar = clone(profile)
  delete missingSidecar.sidecars['feishu-identity']
  assert.throws(() => validateReleaseCoverage(manifest, missingSidecar), /sidecar/i)

  const wrongHost = clone(profile)
  wrongHost.sidecars['feishu-identity'].hostApp = 'seal'
  assert.throws(() => validateReleaseCoverage(manifest, wrongHost), /PassAuth|sidecar/i)

  const missingExisting = clone(profile)
  missingExisting.sidecars['feishu-identity'].states['disabled-existing'].backedUp = false
  assert.throws(() => validateReleaseCoverage(manifest, missingExisting), /sidecar|state/i)

  assert.throws(() => validateReleaseCoverage(manifest, profile, { identityBackup: null }), /sidecar backup capability/i)

  const inventedApp = clone(profile)
  inventedApp.apps['feishu-identity'] = { storage: { kind: 'sqlite', requiredTable: 'integration_identity_schema' }, dailyComponents: ['feishu-identity'] }
  assert.throws(() => validateReleaseCoverage(manifest, inventedApp), /coverage profile.*does not match/i)
})

test('a scaffolded disabled App does not need production coverage until activation', () => {
  const next = clone(manifest)
  next.apps.push({ key: 'future-app', lifecycle: 'active', runtimeEnabled: false, kind: 'business-app' })
  assert.equal(validateReleaseCoverage(next, profile).apps.length, 11)
})

test('a retiring App remains covered while its runtime is enabled', () => {
  const next = clone(manifest)
  next.apps.find((app) => app.key === 'label').lifecycle = 'retiring'
  assert.equal(validateReleaseCoverage(next, profile).apps.length, 11)
})

test('an active new App is rejected before its implementations and daily policy are ready', () => {
  const next = clone(manifest)
  next.apps.push({ key: 'future-app', lifecycle: 'active', runtimeEnabled: true, kind: 'business-app' })
  assert.throws(() => validateReleaseCoverage(next, profile), /coverage profile.*does not match/)
})

test('missing maintenance, runtime and checkpoint implementations each block release', () => {
  assert.throws(() => validateReleaseCoverage(manifest, profile, {
    maintenance: maintenanceApps.filter((app) => app !== 'label'),
  }), /Maintenance implementation/)
  assert.throws(() => validateReleaseCoverage(manifest, profile, {
    runtime: backendApps.filter((app) => app !== 'label'),
  }), /Backend runtime implementation/)
  const backups = { ...deploymentBackupCapabilities }
  delete backups.label
  assert.throws(() => validateReleaseCoverage(manifest, profile, { backups }), /Checkpoint backup implementation/)
})

test('missing frontend build, artifact or reviewed full-release wiring blocks release', () => {
  assert.throws(() => validateReleaseCoverage(manifest, profile, {
    frontendBuild: frontendBuildApps.filter((app) => app !== 'label'),
  }), /Frontend build implementation/)
  assert.throws(() => validateReleaseCoverage(manifest, profile, {
    frontendArtifacts: frontendApps.filter((app) => app !== 'label'),
  }), /Frontend artifact implementation/)
  assert.throws(() => validateReleaseCoverage(manifest, profile, {
    fullRelease: reviewedFullReleaseApps.filter((app) => app !== 'label'),
  }), /Reviewed full-release implementation/)
})

test('daily database omission, unknown storage kind and unreasoned ephemeral storage block release', () => {
  const missingDaily = clone(profile)
  missingDaily.apps.label.dailyComponents = []
  assert.throws(() => validateReleaseCoverage(manifest, missingDaily), /label daily database coverage is missing/)

  const unsupported = clone(profile)
  unsupported.apps.label.storage.kind = 'unknown'
  assert.throws(() => validateReleaseCoverage(manifest, unsupported), /label storage kind is unsupported/)

  const noReason = clone(profile)
  noReason.apps.buttercheck.storage = { kind: 'ephemeral', reason: '' }
  noReason.apps.buttercheck.dailyComponents = []
  assert.throws(() => validateReleaseCoverage(manifest, noReason, { backups: { ...deploymentBackupCapabilities, buttercheck: { kind: 'ephemeral' } } }), /ephemeral exemption needs a concrete reason/)
})

test('reviewed host-script bytes bind the exact daily component set', () => {
  const withoutAttachment = clone(profile)
  withoutAttachment.apps.seal.dailyComponents = ['seal']
  assert.throws(() => validateReleaseCoverage(manifest, withoutAttachment), /Daily backup coverage is not reviewed/)

  const inventedAttachment = clone(profile)
  inventedAttachment.apps.label.dailyComponents.push('label-files')
  assert.throws(() => validateReleaseCoverage(manifest, inventedAttachment), /Daily backup coverage is not reviewed/)
})

test('the old installed script hashes cannot authorize a new fully declared App', () => {
  const nextManifest = clone(manifest)
  nextManifest.apps.push({ key: 'future-app', lifecycle: 'active', runtimeEnabled: true, kind: 'business-app' })
  const nextProfile = clone(profile)
  nextProfile.apps['future-app'] = {
    storage: { kind: 'sqlite', requiredTable: 'future_records' }, dailyComponents: ['future-app'],
  }
  assert.throws(() => validateReleaseCoverage(nextManifest, nextProfile, {
    maintenance: [...maintenanceApps, 'future-app'],
    runtime: [...backendApps, 'future-app'],
    backups: { ...deploymentBackupCapabilities, 'future-app': { kind: 'sqlite', requiredTable: 'future_records' } },
    frontendBuild: [...frontendBuildApps, 'future-app'],
    frontendArtifacts: [...frontendApps, 'future-app'],
    fullRelease: [...reviewedFullReleaseApps, 'future-app'],
  }), /Daily backup coverage is not reviewed/)
})

test('a changed SQLite identity and a missing installed-tool hash block release', () => {
  const changedTable = clone(profile)
  changedTable.apps.label.storage.requiredTable = 'other_table'
  assert.throws(() => validateReleaseCoverage(manifest, changedTable), /SQLite backup table identity differs/)

  const missingTool = clone(profile)
  delete missingTool.installedTools['/usr/local/sbin/shared-project-daily-backup']
  assert.throws(() => validateReleaseCoverage(manifest, missingTool), /Installed maintenance tool profile/)
})

test('installed-tool check rejects changed bytes, unsafe mode and non-regular paths', (t) => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'trada-release-coverage-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const installed = clone(profile)
  const paths = {}
  const canonical = Object.keys(installed.installedTools)
  for (const [index, file] of canonical.entries()) {
    const fixture = path.join(temp, `tool-${index}`)
    const bytes = Buffer.from(`reviewed maintenance tool ${index}\n`)
    writeFileSync(fixture, bytes, { mode: 0o755 })
    chmodSync(fixture, 0o755)
    paths[file] = fixture
    installed.installedTools[file] = createHash('sha256').update(bytes).digest('hex')
  }
  const owner = lstatSync(paths[canonical[0]], { bigint: true })
  const options = { paths, requiredUid: owner.uid, requiredGid: owner.gid }
  assert.doesNotThrow(() => verifyInstalledMaintenanceTools(installed, options))

  writeFileSync(paths[canonical[0]], 'drifted bytes\n')
  assert.throws(() => verifyInstalledMaintenanceTools(installed, options), /hash differs/)
  installed.installedTools[canonical[0]] = createHash('sha256').update('drifted bytes\n').digest('hex')

  chmodSync(paths[canonical[0]], 0o777)
  assert.throws(() => verifyInstalledMaintenanceTools(installed, options), /unsafe identity or permissions/)
  chmodSync(paths[canonical[0]], 0o755)

  const link = path.join(temp, 'tool-link')
  symlinkSync(paths[canonical[0]], link)
  assert.throws(() => verifyInstalledMaintenanceTools(installed, {
    ...options,
    paths: { ...paths, [canonical[0]]: link },
  }), /unsafe identity or permissions/)
  assert.throws(() => verifyInstalledMaintenanceTools(installed, {
    ...options,
    paths: { ...paths, [canonical[0]]: temp },
  }), /unsafe identity or permissions/)
})

test('manifest and coverage profile must be regular files, never symlinks', (t) => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'trada-release-input-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const manifestDirectory = path.join(temp, 'trada/foundation/shared/src')
  const profileDirectory = path.join(temp, 'trada/tooling/scripts/ops')
  mkdirSync(manifestDirectory, { recursive: true })
  mkdirSync(profileDirectory, { recursive: true })
  const manifestTarget = path.join(temp, 'manifest.json')
  const profileTarget = path.join(temp, 'profile.json')
  writeFileSync(manifestTarget, JSON.stringify(manifest))
  writeFileSync(profileTarget, JSON.stringify(profile))
  const manifestFile = path.join(manifestDirectory, 'app-manifest.json')
  const profileFile = path.join(profileDirectory, 'release-coverage.json')
  symlinkSync(manifestTarget, manifestFile)
  writeFileSync(profileFile, JSON.stringify(profile))
  assert.throws(() => verifyReleaseCoverage(temp), /not a regular single-link file/)
  rmSync(manifestFile)
  writeFileSync(manifestFile, JSON.stringify(manifest))
  rmSync(profileFile)
  symlinkSync(profileTarget, profileFile)
  assert.throws(() => verifyReleaseCoverage(temp), /not a regular single-link file/)
})

test('CLI executes through a symlinked parent and rejects an uncovered App', (t) => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'trada-release-cli-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const linkedRepo = path.join(temp, 'linked-repo')
  symlinkSync(root, linkedRepo)
  const script = path.join(linkedRepo, 'trada/tooling/scripts/ops/verify-release-coverage.mjs')
  const good = spawnSync(process.execPath, [script, linkedRepo], { encoding: 'utf8' })
  assert.equal(good.status, 0, good.stderr)
  assert.match(good.stdout, /Release coverage verified/)

  const fixture = path.join(temp, 'fixture')
  const manifestDir = path.join(fixture, 'trada/foundation/shared/src')
  const profileDir = path.join(fixture, 'trada/tooling/scripts/ops')
  mkdirSync(manifestDir, { recursive: true })
  mkdirSync(profileDir, { recursive: true })
  const newApp = clone(manifest)
  newApp.apps.push({ key: 'future-app', lifecycle: 'active', runtimeEnabled: true, kind: 'business-app' })
  writeFileSync(path.join(manifestDir, 'app-manifest.json'), JSON.stringify(newApp))
  writeFileSync(path.join(profileDir, 'release-coverage.json'), JSON.stringify(profile))
  const linkedFixture = path.join(temp, 'linked-fixture')
  symlinkSync(fixture, linkedFixture)
  const bad = spawnSync(process.execPath, [script, linkedFixture], { encoding: 'utf8' })
  assert.notEqual(bad.status, 0)
  assert.match(bad.stderr, /coverage profile does not match runtime-enabled Apps/)
})
