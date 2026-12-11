#!/usr/bin/env node
import { createHash } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readFileSync,
  readSync, readdirSync, realpathSync,
} from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

function fail(message) { throw new Error(message) }
const sqlite = Object.freeze({
  passauth: 'shared_accounts', formdesk: 'users', seal: 'seal_cases',
  expenses: 'custom_rule_categories', calculator: 'calculator_saved_calculations',
  folio: 'folio_records', label: 'label_user_templates', buttercheck: 'buttercheck_capability_overrides',
  'feishu-identity': 'integration_identity_schema',
})
const identityTables = new Set([
  'integration_identity_schema', 'feishu_person_identities', 'feishu_identity_connections',
  'feishu_identity_evidence', 'feishu_identity_audit', 'feishu_identity_conflicts',
  'feishu_identity_binding_intents',
])
const identityColumns = Object.freeze({
  integration_identity_schema: [['version', 'INTEGER', 0, 1]],
  feishu_person_identities: [
    ['tenant_key', 'TEXT', 1, 1], ['auth_user_id', 'TEXT', 1, 2], ['user_id', 'TEXT', 1, 0],
    ['display_name', 'TEXT', 1, 0], ['status', 'TEXT', 1, 0], ['version', 'INTEGER', 1, 0],
  ],
  feishu_identity_connections: [
    ['module', 'TEXT', 1, 1], ['connection_id', 'TEXT', 1, 2], ['app_id', 'TEXT', 1, 0],
    ['tenant_key', 'TEXT', 1, 0], ['name', 'TEXT', 1, 0], ['enabled', 'INTEGER', 1, 0],
  ],
  feishu_identity_evidence: [
    ['tenant_key', 'TEXT', 1, 1], ['auth_user_id', 'TEXT', 1, 2], ['source_module', 'TEXT', 1, 3],
    ['connection_id', 'TEXT', 1, 4], ['app_id', 'TEXT', 1, 0], ['id_type', 'TEXT', 1, 0],
    ['verified_at', 'TEXT', 1, 0],
  ],
  feishu_identity_audit: [
    ['id', 'TEXT', 0, 1], ['auth_user_id', 'TEXT', 1, 0], ['tenant_key', 'TEXT', 1, 0],
    ['action', 'TEXT', 1, 0], ['version', 'INTEGER', 1, 0], ['created_at', 'TEXT', 1, 0],
  ],
  feishu_identity_conflicts: [
    ['id', 'TEXT', 0, 1], ['auth_user_id', 'TEXT', 1, 0], ['tenant_key', 'TEXT', 1, 0],
    ['source_module', 'TEXT', 1, 0], ['connection_id', 'TEXT', 1, 0], ['created_at', 'TEXT', 1, 0],
  ],
  feishu_identity_binding_intents: [
    ['tenant_key', 'TEXT', 1, 1], ['auth_user_id', 'TEXT', 1, 2],
    ['version', 'INTEGER', 1, 0], ['expires_at', 'INTEGER', 1, 0],
  ],
})
const fullRequired = ['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'stoka']
const appKeys = new Set(['formdesk', 'seal', 'expenses', 'calculator', 'folio', 'label', 'buttercheck', 'pacta', 'stoka', 'richer'])
const identityStates = new Set(['disabled-uninitialized', 'disabled-existing', 'enabled-existing'])
const identityMarkerFilename = '.feishu-identity-initialized.json'
const releasePattern = /^[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z-[0-9]+$/

function secureDirectory(input) {
  const absolute = path.resolve(input)
  const identity = lstatSync(absolute)
  if (!identity.isDirectory() || identity.isSymbolicLink()) fail('backup root must be a real directory')
  return { absolute, real: realpathSync(absolute) }
}

function privateFile(filePath, label) {
  const before = lstatSync(filePath)
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || (before.mode & 0o077) !== 0) {
    fail(`${label} must be a private regular single-link file`)
  }
  const descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  const opened = fstatSync(descriptor)
  if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) {
    closeSync(descriptor)
    fail(`${label} changed during validation`)
  }
  return { descriptor, before }
}

function secureFile(root, filename, expectedSize, expectedSha256) {
  if (typeof filename !== 'string' || !filename || path.basename(filename) !== filename || filename === '.' || filename === '..') {
    fail('manifest filename is unsafe')
  }
  const filePath = path.join(root.absolute, filename)
  if (realpathSync(path.dirname(filePath)) !== root.real) fail('backup artifact escaped its directory')
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 1 || !/^[a-f0-9]{64}$/.test(expectedSha256 ?? '')) {
    fail(`backup artifact metadata is invalid: ${filename}`)
  }
  const { descriptor, before } = privateFile(filePath, `backup artifact ${filename}`)
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  try {
    if (before.size !== expectedSize) fail(`backup artifact size mismatch: ${filename}`)
    for (;;) {
      const bytes = readSync(descriptor, buffer, 0, buffer.length, null)
      if (bytes === 0) break
      hash.update(buffer.subarray(0, bytes))
    }
    const after = fstatSync(descriptor)
    const atPath = lstatSync(filePath)
    if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs || atPath.dev !== before.dev || atPath.ino !== before.ino ||
        atPath.size !== before.size || atPath.mtimeMs !== before.mtimeMs) {
      fail(`backup artifact changed during validation: ${filename}`)
    }
  } finally { closeSync(descriptor) }
  if (hash.digest('hex') !== expectedSha256) fail(`backup artifact hash mismatch: ${filename}`)
}

function readManifest(root) {
  const manifestPath = path.join(root.absolute, 'backup-manifest.json')
  const { descriptor } = privateFile(manifestPath, 'backup manifest')
  try { return JSON.parse(readFileSync(descriptor, 'utf8')) }
  finally { closeSync(descriptor) }
}

function keysExactly(object, expected) {
  return object && typeof object === 'object' && !Array.isArray(object) &&
    Object.keys(object).sort().join(',') === [...expected].sort().join(',')
}

// Historical v3 (pre-ButterCheck retirement) requires buttercheck.sqlite and calculator.sqlite for full checkpoints.
// Historical v4 (post-ButterCheck, pre-Calculator retirement) requires calculator.sqlite and rejects buttercheck.
// Current v5 (post-Calculator retirement) requires the active 9-app set and rejects retired calculator/buttercheck.
const V3_FULL_REQUIRED = ['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'buttercheck', 'label', 'core-pg']
const V4_FULL_REQUIRED = ['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'label', 'core-pg']
const V5_FULL_REQUIRED = ['passauth', 'formdesk', 'seal', 'expenses', 'label', 'core-pg']
const V3_ALLOWED_KEYS = new Set([...V3_FULL_REQUIRED, 'feishu-identity'])
const V4_ALLOWED_KEYS = new Set([...V4_FULL_REQUIRED, 'feishu-identity'])
const V5_ALLOWED_KEYS = new Set([...V5_FULL_REQUIRED, 'feishu-identity'])

function verifyTradaUnified(root, manifest, releaseId) {
  const version = manifest.schemaVersion
  const requiredFull = version === 3 ? V3_FULL_REQUIRED : version === 4 ? V4_FULL_REQUIRED : V5_FULL_REQUIRED
  const allowedKeys = version === 3 ? V3_ALLOWED_KEYS : version === 4 ? V4_ALLOWED_KEYS : V5_ALLOWED_KEYS
  if (!keysExactly(manifest, ['schemaVersion', 'operation', 'createdAt', 'artifacts']) ||
      typeof manifest.createdAt !== 'string' || !manifest.createdAt) {
    fail(`Trada v${version} backup manifest identity mismatch`)
  }
  const kind = manifest.operation === `production-deploy:${releaseId}` ? 'full' :
    manifest.operation === `app-deploy:${releaseId}` ? 'app' : ''
  if (!kind) fail(`Trada v${version} backup manifest operation mismatch`)
  const artifacts = manifest.artifacts
  const keys = Object.keys(artifacts ?? {})
  if (!keys.length) fail(`Trada v${version} backup manifest has no artifacts`)
  const unsupportedKeys = keys.filter(key => !allowedKeys.has(key))
  if (unsupportedKeys.length > 0) {
    fail(`Trada v${version} backup manifest has unsupported artifacts: ${unsupportedKeys.join(',')}`)
  }
  const expectedFiles = new Set(['backup-manifest.json'])
  for (const key of keys) {
    const artifact = artifacts[key]
    if (!artifact || typeof artifact !== 'object' || artifact.databaseIdentity !== key) {
      fail(`Trada v${version} backup artifact identity mismatch: ${key}`)
    }
    if (artifact.format === 'sqlite3') {
      if (artifact.filename !== `${key}.sqlite` || artifact.quickCheck !== 'ok') {
        fail(`Trada v${version} SQLite backup was not verified: ${key}`)
      }
      secureFile(root, artifact.filename, artifact.sizeBytes, artifact.sha256)
      const db = new DatabaseSync(`${pathToFileURL(path.join(root.absolute, artifact.filename)).href}?immutable=1`, { readOnly: true })
      try {
        const rows = db.prepare('PRAGMA quick_check').all()
        if (rows.length !== 1 || Object.values(rows[0])[0] !== 'ok') {
          fail(`Trada v${version} SQLite quick_check failed: ${key}`)
        }
      } finally { db.close() }
      expectedFiles.add(artifact.filename)
    } else if (artifact.format === 'postgresql-custom') {
      if (key !== 'core-pg' || artifact.filename !== 'core-pg.dump') {
        fail(`Trada v${version} PostgreSQL backup identity mismatch: ${key}`)
      }
      secureFile(root, artifact.filename, artifact.sizeBytes, artifact.sha256)
      expectedFiles.add(artifact.filename)
    } else {
      fail(`Trada v${version} backup artifact format unsupported: ${key}`)
    }
  }
  const sqliteFiles = new Set(
    keys.filter(key => artifacts[key]?.format === 'sqlite3').map(key => artifacts[key].filename),
  )
  const extraEvidence = readdirSync(root.absolute).some((name) => {
    if (expectedFiles.has(name)) return false
    if (name.endsWith('-shm') && sqliteFiles.has(name.slice(0, -4))) return false
    if (name.endsWith('-wal') && sqliteFiles.has(name.slice(0, -4))) {
      const info = lstatSync(path.join(root.absolute, name))
      if (info.isFile() && info.size === 0) return false
    }
    return true
  })
  const hasAllFullRequired = requiredFull.every(req => keys.includes(req))
  const coverage = kind === 'app'
    ? 'app-scoped'
    : (hasAllFullRequired ? 'unified-complete' : 'identity-incomplete')
  return { kind, keys, extraEvidence, coverage }
}

function verifyTrada(root) {
  const manifest = readManifest(root)
  const backupId = path.basename(root.absolute)
  const quiesced = backupId.endsWith('-quiesced')
  const releaseId = quiesced ? backupId.slice(0, -'-quiesced'.length) : backupId
  if (releasePattern.test(releaseId) && !quiesced && (manifest?.schemaVersion === 3 || manifest?.schemaVersion === 4 || manifest?.schemaVersion === 5)) {
    return verifyTradaUnified(root, manifest, releaseId)
  }
  if (!releasePattern.test(releaseId) || manifest?.schemaVersion !== 2 ||
      !keysExactly(manifest, ['schemaVersion', 'operation', 'artifacts'])) {
    fail('Trada backup manifest identity mismatch')
  }
  const operation = manifest.operation
  const kind = operation === `production-deploy:${releaseId}` && !quiesced ? 'full' :
    operation === `app-deploy:${releaseId}` && !quiesced ? 'app' :
    operation === `production-deploy-quiesced:${releaseId}` && quiesced ? 'quiesced' : ''
  if (!kind) fail('Trada backup manifest operation mismatch')
  const artifacts = manifest.artifacts
  const keys = Object.keys(artifacts ?? {})
  if (!keys.length || new Set(keys).size !== keys.length || keys.some(key => !appKeys.has(key) && key !== 'passauth' && key !== 'feishu-identity')) {
    fail('Trada backup manifest has unsupported artifacts')
  }
  if (kind === 'full' && (keys.some(key => ![...fullRequired, 'folio', 'label', 'buttercheck', 'pacta', 'feishu-identity', 'richer'].includes(key)) ||
      fullRequired.some(key => !keys.includes(key)))) fail('Trada full backup manifest is incomplete')
  if (kind === 'app' && keys.includes('passauth')) fail('App backup cannot contain PassAuth')
  if (kind === 'quiesced') {
    const oldSubset = ['formdesk', 'stoka', 'folio', 'richer']
    const newSubset = [...fullRequired, 'folio', 'label', 'buttercheck', 'pacta', 'feishu-identity', 'richer']
    if (keys.includes('passauth')) {
      if (keys.some(key => !newSubset.includes(key)) || fullRequired.some(key => !keys.includes(key)) ||
          !keys.includes('richer')) fail('Quiesced full backup manifest is incomplete')
    } else if (keys.some(key => !oldSubset.includes(key)) ||
               !keys.includes('formdesk') || !keys.includes('stoka')) {
      fail('Quiesced legacy backup manifest is invalid')
    }
  }

  let coverage = 'app-scoped'
  if (kind !== 'app' || keys.includes('feishu-identity')) {
    coverage = 'identity-incomplete'
  }
  if (keys.includes('passauth')) {
    const state = artifacts.passauth?.feishuIdentityState
    if (state !== undefined) {
      if (!identityStates.has(state) ||
          keys.includes('feishu-identity') !== (state !== 'disabled-uninitialized')) {
        fail('PassAuth Feishu identity backup state does not match sidecar artifact')
      }
      coverage = 'identity-complete'
    }
  }

  const expectedFilename = key => {
    if (key === 'stoka') return 'stoka.sql'
    if (key === 'pacta') return 'pacta.sql'
    if (key === 'richer') return 'richer-backup-manifest.json'
    if (key === 'folio' && artifacts.folio?.format === 'postgresql-plain') return 'folio.sql'
    return `${key}.sqlite`
  }
  const expectedFiles = new Set(['backup-manifest.json', ...keys.map(expectedFilename)])
  if (keys.includes('feishu-identity')) expectedFiles.add(identityMarkerFilename)
  if (readdirSync(root.absolute).includes(identityMarkerFilename) !== keys.includes('feishu-identity')) {
    fail('Feishu identity initialization marker and SQLite artifact are not paired')
  }
  // Extra entries are preserved as separate, unverified evidence. They do not
  // weaken validation of the files named by the manifest.
  const extraEvidence = readdirSync(root.absolute).some(name => !expectedFiles.has(name))
  for (const key of keys) {
    const artifact = artifacts[key]
    if (!artifact || typeof artifact !== 'object' || artifact.databaseIdentity !== key ||
        artifact.filename !== expectedFilename(key)) {
      fail(`Trada backup artifact identity mismatch: ${key}`)
    }
    if (key === 'folio' && artifact.format === 'postgresql-plain') {
      if (artifact.schemaIdentity !== 'folio-core-pg-v1' || artifact.source !== 'folio-postgres') {
        fail('Folio Core PostgreSQL backup identity mismatch')
      }
    } else if (key === 'pacta') {
      if (artifact.format !== 'postgresql-plain' || artifact.schemaIdentity !== 'pacta-core-pg-v1' ||
          artifact.source !== 'pacta-postgres') {
        fail('Pacta Core PostgreSQL backup identity mismatch')
      }
    } else if (key in sqlite) {
      if (artifact.format !== 'sqlite3' || artifact.quickCheck !== 'ok' ||
          artifact.schemaIdentity !== sqlite[key] || artifact.source !== `${key}-sqlite`) {
        fail(`Trada SQLite backup was not verified: ${key}`)
      }
    } else if (key === 'stoka') {
      if (artifact.format !== 'postgresql-plain' || artifact.schemaIdentity !== 'stoka-critical-v1' ||
          artifact.source !== 'stoka-postgres') fail('Stoka backup identity mismatch')
    } else if (artifact.format !== 'richer-backup-manifest' || artifact.schemaIdentity !== 'richer-backup-manifest-v1' ||
               artifact.source !== 'richer-backup-production' || artifact.verifiedBackupManifestSha256 !== artifact.sha256) {
      fail('Richer backup evidence identity mismatch')
    }
    secureFile(root, artifact.filename, artifact.sizeBytes, artifact.sha256)
    if (key === 'feishu-identity') {
      verifyIdentitySqlite(path.join(root.absolute, artifact.filename))
      const marker = artifact.initializationMarker
      if (!keysExactly(marker, ['filename', 'format', 'schemaVersion', 'operation', 'createdAt', 'sha256', 'sizeBytes']) ||
          marker.filename !== identityMarkerFilename || marker.format !== 'json' ||
          marker.schemaVersion !== 1 || marker.operation !== 'first-initialization') {
        fail('Feishu identity initialization marker manifest metadata is invalid')
      }
      secureFile(root, identityMarkerFilename, marker.sizeBytes, marker.sha256)
      const content = verifyIdentityMarker(path.join(root.absolute, identityMarkerFilename),
        path.join(root.absolute, artifact.filename))
      if (content.createdAt !== marker.createdAt) fail('Feishu identity initialization marker timestamp differs from manifest')
    }
  }
  return { kind, keys, extraEvidence, coverage }
}

function verifyRicher(root) {
  const manifest = readManifest(root)
  const backupId = path.basename(root.absolute)
  if (manifest?.schemaVersion !== 1 || manifest?.application !== 'richer' ||
      manifest?.backupId !== backupId || manifest?.databaseIdentity !== 'richer' ||
      manifest?.databaseFormat !== 'postgresql-custom' ||
      manifest?.databaseSnapshot !== 'pg-dump-consistent-snapshot') {
    fail('Richer backup manifest identity mismatch')
  }
  const expectedArtifacts = {
    database: 'database.dump',
    attachmentsArchive: 'attachments.tar',
    attachmentsManifest: 'attachments-manifest.json',
  }
  if (!keysExactly(manifest?.artifacts, Object.keys(expectedArtifacts))) {
    fail('Richer backup manifest artifact set is invalid')
  }
  const expectedFiles = ['backup-manifest.json', ...Object.values(expectedArtifacts)]
  if (readdirSync(root.absolute).sort().join(',') !== expectedFiles.sort().join(',')) {
    fail('Richer backup contains files outside its verified manifest')
  }
  for (const [key, filename] of Object.entries(expectedArtifacts)) {
    const artifact = manifest.artifacts[key]
    if (artifact.filename !== filename) fail(`Richer backup artifact filename mismatch: ${key}`)
    secureFile(root, filename, artifact.sizeBytes, artifact.sha256)
  }
}

const dailyBaseFiles = [
  'passauth.sqlite', 'formdesk.sqlite', 'seal.sqlite', 'expenses.sqlite',
  'calculator.sqlite', 'folio.sqlite', 'label.sqlite', 'stoka.dump',
  'seal-files.tar.gz', 'expenses-uploads.tar.gz', 'metadata.env',
]
const dailyV5BaseFiles = [
  'passauth.sqlite', 'formdesk.sqlite', 'seal.sqlite', 'expenses.sqlite',
  'calculator.sqlite', 'label.sqlite', 'core.dump', 'folio-attachments.tar.gz',
  'seal-files.tar.gz', 'expenses-uploads.tar.gz', 'metadata.env',
]
const dailyV6BaseFiles = [
  'passauth.sqlite', 'formdesk.sqlite', 'seal.sqlite', 'expenses.sqlite',
  'label.sqlite', 'folio-attachments.tar.gz',
  'seal-files.tar', 'expenses-uploads.tar.gz', 'metadata.env',
]
const dailyBaseComponents = 'passauth,formdesk,seal,expenses,calculator,folio,label,stoka-postgresql,richer-postgresql,richer-attachments'
const dailyIdentityComponents = 'passauth,feishu-identity,formdesk,seal,expenses,calculator,folio,label,stoka-postgresql,richer-postgresql,richer-attachments'
// Historical v5 and pre-retirement v6 daily component lists (kept for verifying 14-day historical snapshots).
const dailyV5BaseComponents = 'passauth,formdesk,seal,expenses,calculator,label,buttercheck,folio-postgresql,folio-attachments,stoka-postgresql,richer-postgresql,richer-attachments'
const dailyV5IdentityComponents = 'passauth,feishu-identity,formdesk,seal,expenses,calculator,label,buttercheck,folio-postgresql,folio-attachments,stoka-postgresql,richer-postgresql,richer-attachments'
const dailyV6NoButtercheckBaseComponents = 'passauth,formdesk,seal,expenses,calculator,label,folio-postgresql,folio-attachments,stoka-postgresql,richer-postgresql,richer-attachments'
const dailyV6NoButtercheckIdentityComponents = 'passauth,feishu-identity,formdesk,seal,expenses,calculator,label,folio-postgresql,folio-attachments,stoka-postgresql,richer-postgresql,richer-attachments'
const dailyV6NoCalculatorBaseComponents = 'passauth,formdesk,seal,expenses,label,folio-postgresql,folio-attachments,stoka-postgresql,richer-postgresql,richer-attachments'
const dailyV6NoCalculatorIdentityComponents = 'passauth,feishu-identity,formdesk,seal,expenses,label,folio-postgresql,folio-attachments,stoka-postgresql,richer-postgresql,richer-attachments'
const dailyStates = new Set(['disabled-uninitialized', 'disabled-existing', 'enabled-existing'])

function privateText(filePath, label) {
  const { descriptor, before } = privateFile(filePath, label)
  try {
    const text = readFileSync(descriptor, 'utf8')
    const after = fstatSync(descriptor)
    if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      fail(`${label} changed during validation`)
    }
    return text
  } finally { closeSync(descriptor) }
}

function parseDailyMetadata(text, date) {
  if (!text.endsWith('\n') || text.endsWith('\n\n')) fail('Trada daily metadata has invalid line endings')
  const entries = text.slice(0, -1).split('\n')
  const metadata = {}
  for (const line of entries) {
    const match = /^([a-z_]+)=([^\r\n]*)$/.exec(line)
    if (!match || Object.hasOwn(metadata, match[1])) fail('Trada daily metadata is malformed or duplicated')
    metadata[match[1]] = match[2]
  }
  const textOnly = Object.hasOwn(metadata, 'expenses_attachments')
  const policyVersion = metadata.policy_version
  if (!keysExactly(metadata, [
    ...(textOnly ? ['expenses_attachments'] : []),
    'policy_version', 'project', 'kind', 'retention_key', 'created_at',
    'source_release', 'components', 'feishu_identity_state',
  ]) || (textOnly && metadata.expenses_attachments !== 'excluded') || (policyVersion !== '4' && policyVersion !== '5' && policyVersion !== '6') || metadata.project !== 'trada' ||
      metadata.kind !== 'daily' || metadata.retention_key !== `trada:daily:${date}` ||
      !releasePattern.test(metadata.source_release) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(metadata.created_at) ||
      !dailyStates.has(metadata.feishu_identity_state)) {
    fail('Trada policy daily metadata identity mismatch')
  }
  const hasIdentity = metadata.feishu_identity_state !== 'disabled-uninitialized'
  if (policyVersion === '5') {
    const expectedV5 = hasIdentity ? dailyV5IdentityComponents : dailyV5BaseComponents
    if (metadata.components !== expectedV5) {
      fail('Trada policy v5 daily component list is inconsistent with identity state')
    }
    return { policyVersion: 5, hasIdentity, hasCapabilities: true, hasCalculator: false, textOnly, state: metadata.feishu_identity_state }
  }
  if (policyVersion === '6') {
    const legacyV6WithButtercheck = hasIdentity ? dailyV5IdentityComponents : dailyV5BaseComponents
    const legacyV6WithCalculator = hasIdentity ? dailyV6NoButtercheckIdentityComponents : dailyV6NoButtercheckBaseComponents
    const currentV6 = hasIdentity ? dailyV6NoCalculatorIdentityComponents : dailyV6NoCalculatorBaseComponents
    if (metadata.components === legacyV6WithButtercheck) {
      return { policyVersion: 6, hasIdentity, hasCapabilities: true, hasCalculator: true, textOnly, state: metadata.feishu_identity_state }
    }
    if (metadata.components === legacyV6WithCalculator) {
      return { policyVersion: 6, hasIdentity, hasCapabilities: false, hasCalculator: true, textOnly, state: metadata.feishu_identity_state }
    }
    if (metadata.components === currentV6) {
      return { policyVersion: 6, hasIdentity, hasCapabilities: false, hasCalculator: false, textOnly, state: metadata.feishu_identity_state }
    }
    fail('Trada policy v6 daily component list is inconsistent with identity state')
  }
  const hasCapabilities = metadata.components === (hasIdentity ? dailyIdentityComponents : dailyBaseComponents).replace(',label,', ',label,buttercheck,')
  if (!hasCapabilities && metadata.components !== (hasIdentity ? dailyIdentityComponents : dailyBaseComponents)) {
    fail('Trada policy v4 daily component list is inconsistent with identity state')
  }
  return { policyVersion: 4, hasIdentity, hasCapabilities, hasCalculator: false, textOnly, state: metadata.feishu_identity_state }
}

function verifyIdentitySqlite(filePath) {
  const url = pathToFileURL(filePath)
  url.searchParams.set('mode', 'ro')
  url.searchParams.set('immutable', '1')
  const database = new DatabaseSync(url, { readOnly: true })
  try {
    const check = database.prepare('pragma quick_check').get()
    if (check?.quick_check !== 'ok') fail('Feishu identity SQLite quick_check failed')
    const schema = database.prepare("select type, name, tbl_name, sql from sqlite_schema where name not like 'sqlite_autoindex_%'").all()
    const tables = new Set(schema.filter(row => row.type === 'table').map(row => row.name))
    if (schema.some(row => row.type === 'view' || row.type === 'trigger' ||
        (row.type === 'index' && !identityTables.has(row.tbl_name))) ||
        tables.size !== identityTables.size || [...tables].some(name => !identityTables.has(name))) {
      fail('Feishu identity SQLite has foreign or missing module-owned schema')
    }
    for (const [name, columns] of Object.entries(identityColumns)) {
      const actual = database.prepare(`pragma table_info(${name})`).all()
        .map(column => [column.name, column.type.toUpperCase(), column.notnull, column.pk])
      if (JSON.stringify(actual) !== JSON.stringify(columns)) fail(`Feishu identity SQLite columns differ: ${name}`)
    }
    const tableSql = Object.fromEntries(schema.filter(row => row.type === 'table')
      .map(row => [row.name, row.sql.toLowerCase().replace(/\s+/g, '').replace(/["`\[\]]/g, '')]))
    if (!tableSql.integration_identity_schema.includes('check(version=1)') ||
        !tableSql.feishu_person_identities.includes("check(statusin('active','revoked'))") ||
        !tableSql.feishu_identity_evidence.includes("check(id_type='user_id')")) {
      fail('Feishu identity SQLite constraints differ')
    }
    const hasIdentityUnique = database.prepare('pragma index_list(feishu_person_identities)').all().some(index => {
      const quotedName = `"${index.name.replaceAll('"', '""')}"`
      return index.unique === 1 && JSON.stringify(database.prepare(`pragma index_info(${quotedName})`).all().map(part => part.name)) ===
        JSON.stringify(['tenant_key', 'user_id'])
    })
    if (!hasIdentityUnique) fail('Feishu identity SQLite identity uniqueness constraint is missing')
    const marker = database.prepare("select version from integration_identity_schema").all()
    if (marker.length !== 1 || marker[0].version !== 1) fail('Feishu identity SQLite schema version must be 1')
  } finally { database.close() }
}

function verifyIdentityMarker(filePath, databasePath) {
  const info = lstatSync(filePath)
  const database = lstatSync(databasePath)
  if (info.uid !== database.uid) fail('Feishu identity SQLite and initialization marker owners differ')
  const raw = privateText(filePath, 'Feishu identity initialization marker')
  let value
  try { value = JSON.parse(raw) } catch { fail('Feishu identity initialization marker JSON is invalid') }
  if (!keysExactly(value, ['schemaVersion', 'operation', 'createdAt']) ||
      value.schemaVersion !== 1 || value.operation !== 'first-initialization' ||
      typeof value.createdAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.createdAt) ||
      new Date(value.createdAt).toISOString() !== value.createdAt ||
      raw !== `${JSON.stringify({ schemaVersion: 1, operation: 'first-initialization', createdAt: value.createdAt })}\n`) {
    fail('Feishu identity initialization marker content is invalid')
  }
  return value
}

function verifyTradaDaily(root) {
  const name = path.basename(root.absolute)
  const match = /^daily-(\d{8})-v([456])(?:-r(?:[2-9]|[1-9][0-9]+))?$/.exec(name) ||
    /^\.stage-daily-(\d{8})-v([456])-[0-9]+$/.exec(name)
  if (!match) fail('Trada policy daily directory name is invalid')
  const date = match[1]
  const dirPolicyVersion = Number(match[2])
  const { policyVersion, hasIdentity, hasCapabilities, hasCalculator, textOnly, state } = parseDailyMetadata(privateText(path.join(root.absolute, 'metadata.env'), 'Trada daily metadata'), date)
  if (policyVersion !== dirPolicyVersion) fail('Trada daily directory policy version differs from metadata')
  const baseList = policyVersion === 6 ? dailyV6BaseFiles : policyVersion === 5 ? dailyV5BaseFiles : dailyBaseFiles
  const files = baseList.filter(file => !textOnly || file !== 'expenses-uploads.tar.gz')
  const richerName = `trada-richer-daily-${date}`
  const richerFiles = ['database.dump', 'attachments.tar', 'attachments-manifest.json', 'backup-manifest.json']
  const expected = [...files, ...(hasCalculator ? ['calculator.sqlite'] : []), ...(hasCapabilities ? ['buttercheck.sqlite'] : []), ...(hasIdentity ? ['feishu-identity.sqlite', identityMarkerFilename] : []),
    ...richerFiles.map(file => `${richerName}/${file}`)]
  const sums = privateText(path.join(root.absolute, 'SHA256SUMS'), 'Trada daily checksums')
  if (!sums.endsWith('\n') || sums.endsWith('\n\n')) fail('Trada daily checksums have invalid line endings')
  const hashes = new Map()
  for (const line of sums.slice(0, -1).split('\n')) {
    const match = /^([a-f0-9]{64})  ([A-Za-z0-9._/-]+)$/.exec(line)
    if (!match || hashes.has(match[2])) fail('Trada daily checksums are malformed or duplicated')
    hashes.set(match[2], match[1])
  }
  if ([...hashes.keys()].sort().join(',') !== expected.sort().join(',')) {
    fail('Trada policy v4 daily checksum artifact set is incomplete or has extras')
  }
  const topExpected = [...files, ...(hasCalculator ? ['calculator.sqlite'] : []), ...(hasCapabilities ? ['buttercheck.sqlite'] : []), ...(hasIdentity ? ['feishu-identity.sqlite', identityMarkerFilename] : []), richerName, 'SHA256SUMS']
  if (readdirSync(root.absolute).sort().join(',') !== topExpected.sort().join(',')) {
    fail('Trada policy v4 daily directory has missing or extra entries')
  }
  const richerRoot = secureDirectory(path.join(root.absolute, richerName))
  if (readdirSync(richerRoot.absolute).sort().join(',') !== richerFiles.sort().join(',')) {
    fail('Trada policy v4 Richer component has missing or extra entries')
  }
  for (const filename of expected) {
    const nested = filename.startsWith(`${richerName}/`)
    const parent = nested ? richerRoot : root
    const basename = nested ? path.basename(filename) : filename
    const filePath = path.join(parent.absolute, basename)
    const size = lstatSync(filePath).size
    secureFile(parent, basename, size, hashes.get(filename))
  }
  if (hasIdentity) {
    verifyIdentitySqlite(path.join(root.absolute, 'feishu-identity.sqlite'))
    verifyIdentityMarker(path.join(root.absolute, identityMarkerFilename), path.join(root.absolute, 'feishu-identity.sqlite'))
  }
  return { date, policyVersion, state }
}

const [mode, directory, ...extra] = process.argv.slice(2)
if (!['trada', 'richer', 'daily-trada'].includes(mode) || !directory || extra.length) {
  fail('usage: verify-backup-manifest.mjs <trada|richer|daily-trada> <backup-directory>')
}
const root = secureDirectory(directory)
if (mode === 'trada') {
  const result = verifyTrada(root)
  process.stdout.write(`verified|trada|${path.basename(root.absolute)}|${result.kind}|${result.keys.join(',')}|${result.extraEvidence ? 'extra-evidence' : 'clean'}|${result.coverage}\n`)
} else {
  if (mode === 'richer') {
    verifyRicher(root)
    process.stdout.write(`verified|richer|${path.basename(root.absolute)}\n`)
  } else {
    const result = verifyTradaDaily(root)
    process.stdout.write(`verified|trada-daily|${result.date}|v${result.policyVersion}|${result.state}\n`)
  }
}
