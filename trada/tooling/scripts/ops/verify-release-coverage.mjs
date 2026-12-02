#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { maintenanceApps } from './create-app-maintenance-nginx.mjs'
import { backupFeishuIdentityDatabaseOnline, deploymentBackupCapabilities } from './create-deploy-backups.mjs'
import { backendApps } from './app-release-runtime.mjs'
import { ALL_APP_KEYS } from './deploy-remote-apply.mjs'

const frontendBuildApps = ALL_APP_KEYS
const frontendApps = ALL_APP_KEYS

const toolPaths = Object.freeze([
  '/usr/local/libexec/shared-maintenance/verify-backup-manifest.mjs',
  '/usr/local/sbin/shared-backup-retention',
  '/usr/local/sbin/shared-project-daily-backup',
])
// Reviewed 2026-09-29 host installation. A new host-tool byte version must
// receive an explicit reviewed App/storage/component binding here. Changing
// only release-coverage.json cannot make an old daily script cover a new App.
const reviewedToolCoverage = Object.freeze({
  // Policy v6 (2026-11-27): uncompressed deterministic seal-files.tar for restic CDC dedup and single Core PG dump in trada-richer-daily-YYYYMMDD/database.dump (no duplicate core.dump).
  'dc0f41c0f3abd34032732899c512a212d03e36ea4cd427000a03555455d73a68:deac0873870ba1b45ef82542ae228fff2912d489eef534ded0ec3cf1d9a77d23:9659c3594583b5732ac14a6d34cf7e6bf38d143e60cee3ff0031bca76e608235':
    '476ff7c2aca5a8fb3a45806f7ec61de6846db49548499b5043a7764b78b578aa',
  // Policy v5 (2026-11-27): verify-backup-manifest.mjs also accepts Core PG folio.sql and pacta.sql deployment checkpoints; daily v5 coverage unchanged.
  'ad87479edfc0d6684fe866e67dbda081b8620b32c3332fb1524c07d9a10de6c0:d824fba057ce44fbceeea14203e0ff30ee4eed87f3c889a10903ead20fe8b2c2:9659c3594583b5732ac14a6d34cf7e6bf38d143e60cee3ff0031bca76e608235':
    'ded5def3bc50e1e8f9065f281dc41a50a6987580f363cbf26cefaaddeaa92467',
  // Policy v5 (2026-11-27): Core PG core.dump on richer-postgres-1 already covers the pacta schema alongside folio/stoka/richer.
  '81e3e800f7a0548fdba09272b2f4426b85cde700820a8813fb21ce31a0bdfd3d:d824fba057ce44fbceeea14203e0ff30ee4eed87f3c889a10903ead20fe8b2c2:9659c3594583b5732ac14a6d34cf7e6bf38d143e60cee3ff0031bca76e608235':
    'ded5def3bc50e1e8f9065f281dc41a50a6987580f363cbf26cefaaddeaa92467',
  // Policy v5 (2026-11-25): shared-backup-retention updated to verify stoka.dump via richer-postgres-1 (Core PG).
  '81e3e800f7a0548fdba09272b2f4426b85cde700820a8813fb21ce31a0bdfd3d:8fe12c6145db090ec904bdb03d4ea5609bc2fe43dfd1483045aec16f9f63d039:9659c3594583b5732ac14a6d34cf7e6bf38d143e60cee3ff0031bca76e608235':
    'ded5def3bc50e1e8f9065f281dc41a50a6987580f363cbf26cefaaddeaa92467',
  // Policy v5: unified Core PostgreSQL (folio + stoka + richer + pacta) + folio-attachments + formdesk.sqlite.
  '81e3e800f7a0548fdba09272b2f4426b85cde700820a8813fb21ce31a0bdfd3d:7c504e85ac66773d07d11f103dd7d091fdcf795b6b224c0db7d28127543f01aa:9659c3594583b5732ac14a6d34cf7e6bf38d143e60cee3ff0031bca76e608235':
    'ded5def3bc50e1e8f9065f281dc41a50a6987580f363cbf26cefaaddeaa92467',
  // Expenses 文字备份；历史混合点仍可安全读取。
  '9cf206284a94eaaa8e2ed7fbebb04d4c1ec001ad5bd9a2f197b027ed7e2ab952:7c504e85ac66773d07d11f103dd7d091fdcf795b6b224c0db7d28127543f01aa:9659c3594583b5732ac14a6d34cf7e6bf38d143e60cee3ff0031bca76e608235': 'a4b986363269890f693a5bd73b347f81c1f4f0bb73393f027433e22a4df792c0',
  // Capability-storage candidate: Buttercheck grants only; session materials remain ephemeral.
  'a80c6db6c4aabd19b0ae78bee1fe13785a82dc526b1c6c4b681785c72ef196ad:8dde15fe3ef0727816980527a21c5ee9b6d8f0154b386446e0e738813b331864:dc9b7ba88d32152e4774408f60607b9de1218c491a420ff49ecbfd2ac51fad61': '174bf64f2a1fbd6d56395d56ce484bee0c06d560f1557685940843c886db92d3',
  // Reviewed 2026-11-03: complete-date retention, calendar-gap warnings, category scopes and shared/deploy locks;
  // v4 App/storage/component coverage and default all-category validation unchanged.
  '2ad5ec1b00bd828914a440f0f0494ca477683eeba1ddf871f517ea214c6ec92c:8dde15fe3ef0727816980527a21c5ee9b6d8f0154b386446e0e738813b331864:1303fa9a1fc47c3fe812eaeae6109ca86de5771815a17db9d5cd6f0d79e8dcad':
    '6a7138749dbfe62bb513d826cc1340ad0b9cdd311c829800c31a97f4f46e1512',
  // Policy v4 binds the PassAuth-hosted Feishu identity sidecar's three states
  // to the reviewed verifier, retention and daily producer candidate bytes.
  '2ad5ec1b00bd828914a440f0f0494ca477683eeba1ddf871f517ea214c6ec92c:2e567494a4f52121202b900e06d9becd85a947770b1f3912f1d31bfb66d0f286:1303fa9a1fc47c3fe812eaeae6109ca86de5771815a17db9d5cd6f0d79e8dcad':
    '6a7138749dbfe62bb513d826cc1340ad0b9cdd311c829800c31a97f4f46e1512',
  // Proposed isolation candidate; activation requires the recorded host review.
  'ef2dca14c19ae50252cd8a413033d9a598ecb850222d9b45f0e57d45af4488e9:ae12334dca58ecc01444ca6e5c01634ba96f05a6158514dd55b3f0ec17009881:a410c3873e9308410ceb1f73ed09d481f28303b48ef9761053febc7c2e8e6277':
    '8185720cf5aeada07758c0c8c033cc7fedb4dc0456c493bae135d80ebffc1fbb',
  // Reviewed 2026-10-15: explicit --backup-only skips retention; default flow,
  // backup function bytes and Trada component coverage remain unchanged.
  'ef2dca14c19ae50252cd8a413033d9a598ecb850222d9b45f0e57d45af4488e9:d510210bb47d2835d902638856e661cda55cc251ee96db89d8cdedaa4109f6f3:560ae1d48fe3e73cb5a69f56de08dd5725edceaba5cdff0010792df653b59cf2':
    '8185720cf5aeada07758c0c8c033cc7fedb4dc0456c493bae135d80ebffc1fbb',
  // Reviewed 2026-10-08: added health preflight and retention safeguards;
  // Trada App/storage/daily component coverage is unchanged. This binding
  // does not certify transitive host tools or successful backup execution.
  'ef2dca14c19ae50252cd8a413033d9a598ecb850222d9b45f0e57d45af4488e9:d510210bb47d2835d902638856e661cda55cc251ee96db89d8cdedaa4109f6f3:70c764f30ba93ea1122571e4df7973dd9050971399c4463794ef94846d8852db':
    '8185720cf5aeada07758c0c8c033cc7fedb4dc0456c493bae135d80ebffc1fbb',
  'ef2dca14c19ae50252cd8a413033d9a598ecb850222d9b45f0e57d45af4488e9:55746573cef31d60e656abd6e41fa1b6d238e68d8744fbf70a2c0022fa775a75:9d8b3d24524a06cfcdd282f0c32f7c218e39a37cad62a19e2388abbc03147fa7':
    '8185720cf5aeada07758c0c8c033cc7fedb4dc0456c493bae135d80ebffc1fbb',
})
// Full release still has explicit per-App service, static swap, health and
// rollback wiring. A newly activated App needs those paths and their release
// fixtures reviewed before this list is extended.
export const reviewedFullReleaseApps = Object.freeze([
  'passauth', 'formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label', 'pacta',
])
const supportedStorage = new Set(['sqlite', 'postgresql', 'ephemeral'])
const safeComponent = /^[a-z][a-z0-9-]*$/
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const sameKeys = (left, right) => left.length === right.length && left.every((key, index) => key === right[index])
const sortedKeys = (value) => Object.keys(value).sort()
const canonical = (value) => Array.isArray(value) ? value.map(canonical)
  : isRecord(value) ? Object.fromEntries(sortedKeys(value).map((key) => [key, canonical(value[key])]))
    : value

function assertExactKeys(value, expected, label) {
  if (!isRecord(value) || !sameKeys(sortedKeys(value), [...expected].sort())) {
    throw new Error(`${label} has missing or unsupported fields`)
  }
}

function assertSameSet(actual, expected, label) {
  if (!Array.isArray(actual) || actual.some((item) => typeof item !== 'string') ||
      new Set(actual).size !== actual.length || !sameKeys([...actual].sort(), [...expected].sort())) {
    throw new Error(`${label} does not match runtime-enabled Apps`)
  }
}

/**
 * Checks declared daily coverage against the implementations included in this
 * release. The installed-tool check separately binds that declaration to the
 * reviewed host scripts; neither check is a restore test.
 */
export function validateReleaseCoverage(manifest, profile, {
  maintenance = maintenanceApps,
  backups = deploymentBackupCapabilities,
  runtime = backendApps,
  frontendBuild = frontendBuildApps,
  frontendArtifacts = frontendApps,
  fullRelease = reviewedFullReleaseApps,
  identityBackup = backupFeishuIdentityDatabaseOnline,
} = {}) {
  if (!isRecord(manifest) || manifest.schemaVersion !== 1 || !Array.isArray(manifest.apps)) {
    throw new Error('App manifest is invalid')
  }
  assertExactKeys(profile, ['schemaVersion', 'dailyPolicyVersion', 'apps', 'sidecars', 'installedTools'], 'Release coverage profile')
  if (profile.schemaVersion !== 2) throw new Error('Unsupported release coverage profile version')
  if (profile.dailyPolicyVersion !== 6) throw new Error('Trada daily policy v6 coverage is required; legacy v3/v4/v5 is incomplete')
  if (!isRecord(profile.apps)) throw new Error('Release coverage Apps are invalid')

  const active = []
  const activeBusiness = []
  const seen = new Set()
  for (const entry of manifest.apps) {
    if (!isRecord(entry) || typeof entry.key !== 'string' || !safeComponent.test(entry.key) || seen.has(entry.key)) {
      throw new Error('App manifest has an invalid or duplicate App key')
    }
    seen.add(entry.key)
    if (entry.runtimeEnabled !== true) continue
    if (!['active', 'retiring'].includes(entry.lifecycle)) {
      throw new Error(`Runtime App has an unsupported lifecycle: ${entry.key}`)
    }
    if (entry.kind === 'platform-host' && entry.key !== 'passauth') {
      throw new Error(`Unsupported platform host: ${entry.key}`)
    }
    if (entry.kind !== 'platform-host' && entry.kind !== 'business-app') {
      throw new Error(`Unsupported runtime App kind: ${entry.key}`)
    }
    active.push(entry.key)
    if (entry.kind === 'business-app') activeBusiness.push(entry.key)
  }
  if (!active.includes('passauth')) throw new Error('PassAuth runtime is required')
  if (active.includes('feishu-identity')) throw new Error('Feishu identity is a PassAuth sidecar, not a runtime App')
  assertSameSet(sortedKeys(profile.apps), active, 'Release coverage profile')
  assertSameSet(maintenance, activeBusiness, 'Maintenance implementation')
  assertSameSet(runtime, activeBusiness, 'Backend runtime implementation')
  assertSameSet(sortedKeys(backups), active, 'Checkpoint backup implementation')
  assertSameSet(frontendBuild, active, 'Frontend build implementation')
  assertSameSet(frontendArtifacts, active, 'Frontend artifact implementation')
  assertSameSet(fullRelease, active, 'Reviewed full-release implementation')

  const allDailyComponents = new Set()
  for (const app of active) {
    const declaration = profile.apps[app]
    assertExactKeys(declaration, ['storage', 'dailyComponents'], `${app} coverage declaration`)
    const storage = declaration.storage
    if (!isRecord(storage) || !supportedStorage.has(storage.kind)) {
      throw new Error(`${app} storage kind is unsupported`)
    }
    const capability = backups[app]
    if (!isRecord(capability) || capability.kind !== storage.kind) {
      throw new Error(`${app} checkpoint backup kind differs from declared storage`)
    }
    if (storage.kind === 'sqlite') {
      assertExactKeys(storage, ['kind', 'requiredTable'], `${app} SQLite storage`)
      if (!storage.requiredTable || storage.requiredTable !== capability.requiredTable) {
        throw new Error(`${app} SQLite backup table identity differs from implementation`)
      }
    } else if (storage.kind === 'postgresql') {
      assertExactKeys(storage, ['kind'], `${app} PostgreSQL storage`)
    } else {
      assertExactKeys(storage, ['kind', 'reason'], `${app} ephemeral storage`)
      if (typeof storage.reason !== 'string' || storage.reason.trim().length < 20) {
        throw new Error(`${app} ephemeral exemption needs a concrete reason`)
      }
    }

    const components = declaration.dailyComponents
    if (!Array.isArray(components) || components.some((part) => typeof part !== 'string' || !safeComponent.test(part)) ||
        new Set(components).size !== components.length) {
      throw new Error(`${app} daily coverage is invalid`)
    }
    if (storage.kind === 'ephemeral') {
      if (components.length !== 0) throw new Error(`${app} ephemeral App cannot claim a daily backup`)
    } else if (!components.includes(storage.kind === 'postgresql' ? `${app}-postgresql` : app)) {
      throw new Error(`${app} daily database coverage is missing`)
    }
    for (const part of components) {
      if (allDailyComponents.has(part)) throw new Error(`Daily component is declared twice: ${part}`)
      allDailyComponents.add(part)
    }
  }
  assertExactKeys(profile.sidecars, ['feishu-identity'], 'Release coverage sidecars')
  const identity = profile.sidecars['feishu-identity']
  assertExactKeys(identity, ['hostApp', 'storage', 'dailyComponent', 'states'], 'Feishu identity sidecar')
  if (identity.hostApp !== 'passauth' || identity.dailyComponent !== 'feishu-identity' ||
      typeof identityBackup !== 'function') {
    throw new Error('PassAuth Feishu identity sidecar backup capability is invalid')
  }
  assertExactKeys(identity.storage, ['kind', 'requiredTable'], 'Feishu identity sidecar storage')
  if (identity.storage.kind !== 'sqlite' || identity.storage.requiredTable !== 'integration_identity_schema') {
    throw new Error('Feishu identity sidecar SQLite identity is invalid')
  }
  assertExactKeys(identity.states, ['disabled-uninitialized', 'disabled-existing', 'enabled-existing'], 'Feishu identity sidecar states')
  for (const [state, backedUp] of Object.entries({
    'disabled-uninitialized': false,
    'disabled-existing': true,
    'enabled-existing': true,
  })) {
    assertExactKeys(identity.states[state], ['backedUp'], `Feishu identity sidecar ${state}`)
    if (identity.states[state].backedUp !== backedUp) throw new Error(`Feishu identity sidecar ${state} backup policy is invalid`)
  }
  if (allDailyComponents.has(identity.dailyComponent)) throw new Error('Feishu identity sidecar is duplicated in App daily components')
  const dailyComponentsByState = Object.fromEntries(Object.entries(identity.states).map(([state, rule]) => [
    state, rule.backedUp ? [...allDailyComponents, identity.dailyComponent] : [...allDailyComponents],
  ]))
  assertExactKeys(profile.installedTools, toolPaths, 'Installed maintenance tool profile')
  for (const [file, sha] of Object.entries(profile.installedTools)) {
    if (typeof sha !== 'string' || !/^[a-f0-9]{64}$/.test(sha)) {
      throw new Error(`Installed maintenance tool hash is invalid: ${file}`)
    }
  }
  const toolVersion = toolPaths.map((file) => profile.installedTools[file]).join(':')
  const declaredCoverageHash = createHash('sha256')
    .update(JSON.stringify(canonical({ schemaVersion: profile.schemaVersion, apps: profile.apps, sidecars: profile.sidecars, dailyPolicyVersion: profile.dailyPolicyVersion }))).digest('hex')
  if (reviewedToolCoverage[toolVersion] !== declaredCoverageHash) {
    throw new Error('Daily backup coverage is not reviewed for this installed maintenance tool version')
  }
  return { apps: active, businessApps: activeBusiness, dailyComponents: [...allDailyComponents], dailyComponentsByState }
}

function assertSameFile(before, after, label) {
  if (!after.isFile() || after.isSymbolicLink() || after.nlink !== 1n ||
      before.dev !== after.dev || before.ino !== after.ino ||
      before.size !== after.size || before.mtimeNs !== after.mtimeNs) {
    throw new Error(`Installed maintenance tool changed identity: ${label}`)
  }
}

function readJsonRegularFileStable(file) {
  const before = lstatSync(file, { bigint: true })
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n) {
    throw new Error(`Release coverage input is not a regular single-link file: ${file}`)
  }
  const descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    assertSameFile(before, fstatSync(descriptor, { bigint: true }), file)
    const contents = readFileSync(descriptor, 'utf8')
    assertSameFile(before, fstatSync(descriptor, { bigint: true }), file)
    assertSameFile(before, lstatSync(file, { bigint: true }), file)
    return JSON.parse(contents)
  } finally {
    closeSync(descriptor)
  }
}

/** Test-only path injection is available through this exported function; the
 * production CLI and verifyReleaseCoverage always use the fixed host paths. */
export function verifyInstalledMaintenanceTools(profile, {
  paths = Object.fromEntries(toolPaths.map((file) => [file, file])),
  requiredUid = 0n,
  requiredGid = 0n,
} = {}) {
  assertExactKeys(profile.installedTools, toolPaths, 'Installed maintenance tool profile')
  assertExactKeys(paths, toolPaths, 'Installed maintenance tool paths')
  for (const file of toolPaths) {
    const actualPath = paths[file]
    const before = lstatSync(actualPath, { bigint: true })
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n ||
        before.uid !== requiredUid || before.gid !== requiredGid || (before.mode & 0o022n) !== 0n ||
        (before.mode & 0o111n) === 0n) {
      throw new Error(`Installed maintenance tool has unsafe identity or permissions: ${file}`)
    }
    const descriptor = openSync(actualPath, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      assertSameFile(before, fstatSync(descriptor, { bigint: true }), file)
      const actualHash = createHash('sha256').update(readFileSync(descriptor)).digest('hex')
      assertSameFile(before, fstatSync(descriptor, { bigint: true }), file)
      assertSameFile(before, lstatSync(actualPath, { bigint: true }), file)
      if (actualHash !== profile.installedTools[file]) {
        throw new Error(`Installed maintenance tool hash differs from release profile: ${file}`)
      }
    } finally {
      closeSync(descriptor)
    }
  }
}

export function verifyReleaseCoverage(root, { installed = false } = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('Release root must be absolute')
  const manifest = readJsonRegularFileStable(path.join(root, 'trada/foundation/shared/src/app-manifest.json'))
  const profile = readJsonRegularFileStable(path.join(root, 'trada/tooling/scripts/ops/release-coverage.json'))
  const result = validateReleaseCoverage(manifest, profile)
  if (installed) verifyInstalledMaintenanceTools(profile)
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    if (process.argv.length < 3 || process.argv.length > 4 ||
        (process.argv.length === 4 && process.argv[3] !== '--installed')) {
      throw new Error('Usage: verify-release-coverage.mjs <absolute-repo-root> [--installed]')
    }
    const result = verifyReleaseCoverage(process.argv[2], { installed: process.argv[3] === '--installed' })
    process.stdout.write(`Release coverage verified: ${result.apps.join(', ')}\n`)
  } catch (error) {
    process.stderr.write(`Release coverage failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
