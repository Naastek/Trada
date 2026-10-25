import { createHash } from 'node:crypto'

const SHA = /^[0-9a-f]{40}$/
const APP_KEYS = ['passauth', 'seal', 'expenses']

export const UNIFICATION_PHASES = Object.freeze([
  'locks-acquired', 'locked-preflight', 'pending-created', 'nginx-captured',
  'maintenance-active', 'services-quiesced', 'baseline-proven',
  'identity-bootstrapped', 'identity-lock-acquired', 'disabled-backup-proven',
  'compatible-services-healthy', 'promotion-plans-proven',
  'seal-promoted', 'expenses-promoted', 'services-requiesced',
  'post-promotion-proven', 'private-config-installed', 'passauth-enabled',
  'consumers-enabled', 'enabled-contracts-proven', 'nginx-restored',
  'public-proof-complete', 'receipt-complete',
])

function fail(message) {
  throw new Error(`Feishu unification plan: ${message}`)
}

function exactKeys(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) {
    fail(`${label} has missing or unexpected fields`)
  }
}

function validateSnapshot(snapshot, expectedSha) {
  exactKeys(snapshot, ['activeCurrent', 'folioJournal', 'identity', 'pending'], 'snapshot')
  exactKeys(snapshot.activeCurrent, ['sha', 'kind', 'complete'], 'activeCurrent')
  exactKeys(snapshot.folioJournal, ['sha', 'phase', 'healthy'], 'folioJournal')
  exactKeys(snapshot.identity, ['storageState', 'lifecycleLockAbsent', 'flags'], 'identity')
  exactKeys(snapshot.identity.flags, APP_KEYS, 'identity.flags')
  if (snapshot.activeCurrent.sha !== expectedSha || snapshot.activeCurrent.kind !== 'full' ||
      snapshot.activeCurrent.complete !== true) fail('current release must be the exact completed full SHA')
  if (snapshot.folioJournal.sha !== expectedSha || snapshot.folioJournal.phase !== 'active' ||
      snapshot.folioJournal.healthy !== true) fail('Folio read-model journal must be active and healthy at the exact SHA')
  if (!['disabled-uninitialized', 'disabled-existing'].includes(snapshot.identity.storageState) ||
      snapshot.identity.lifecycleLockAbsent !== true) fail('identity storage or lifecycle lock is not safe for disabled activation')
  for (const key of APP_KEYS) {
    const value = snapshot.identity.flags[key]
    exactKeys(value, ['env', 'runtime', 'healthy'], `${key} flag`)
    if (value.env !== '0' || value.runtime !== '0' || value.healthy !== true) {
      fail(`${key} must be healthy with disabled env and running flag`)
    }
  }
  if (snapshot.pending !== false) fail('an existing unification transaction must be reconciled')
}

/** A secret-free, deterministic descriptor. The adapter must read current state again under both locks. */
export function planFeishuUnification({ expectedSha, snapshot } = {}) {
  if (typeof expectedSha !== 'string' || !SHA.test(expectedSha)) fail('exact lowercase 40-character SHA is required')
  validateSnapshot(snapshot, expectedSha)
  const descriptor = {
    schemaVersion: 1,
    expectedSha,
    initialStorageState: snapshot.identity.storageState,
    phases: [...UNIFICATION_PHASES],
  }
  const digest = createHash('sha256').update(JSON.stringify(descriptor)).digest('hex')
  return Object.freeze({ ...descriptor, phases: UNIFICATION_PHASES, digest })
}

export function assertLockedSnapshot(plan, snapshot) {
  if (!plan || plan.schemaVersion !== 1 || !SHA.test(plan.expectedSha) ||
      !/^[0-9a-f]{64}$/.test(plan.digest) ||
      JSON.stringify(plan.phases) !== JSON.stringify(UNIFICATION_PHASES)) fail('plan descriptor is invalid')
  const regenerated = planFeishuUnification({ expectedSha: plan.expectedSha, snapshot })
  if (regenerated.digest !== plan.digest) fail('plan or locked state changed before mutation')
  return true
}
