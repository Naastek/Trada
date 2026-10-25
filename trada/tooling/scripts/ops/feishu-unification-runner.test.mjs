import assert from 'node:assert/strict'
import test from 'node:test'

import { planFeishuUnification } from './feishu-unification-plan.mjs'
import { runFeishuUnification, UNIFICATION_ADAPTER_METHODS } from './feishu-unification-runner.mjs'

const sha = 'a'.repeat(40)

function snapshot(storageState = 'disabled-uninitialized') {
  const flag = () => ({ env: '0', runtime: '0', healthy: true })
  return {
    activeCurrent: { sha, kind: 'full', complete: true },
    folioJournal: { sha, phase: 'active', healthy: true },
    identity: {
      storageState, lifecycleLockAbsent: true,
      flags: { passauth: flag(), seal: flag(), expenses: flag() },
    },
    pending: false,
  }
}

function fixture({ failAt, lockedSnapshot = snapshot(), storageState = 'disabled-uninitialized' } = {}) {
  const calls = []
  let failureContext
  const returns = {
    acquireOrderedLocks: { owned: true, order: 'backup-deploy' },
    attestLocked: lockedSnapshot,
    createPending: { owned: true, directoryMode: 0o700, receiptMode: 0o600 },
    captureExactNginx: { exactBytes: true, privateReceipt: true },
    installMaintenance: { owned: true },
    verify503: { status: 503 },
    stopAndProve: { writersDrained: true, stopped: ['seal', 'expenses', 'passauth'] },
    bootstrapOff: { state: 'disabled-existing', markerVerified: true, ownerVerified: true, ranAsServiceOwner: true, helperReleasedOwnLock: true },
    acquireIdentityLifecycleLock: { owned: true },
    startCompatibleOff: { actualFlag: '0', passauthHealthy: true, sealHealthy: true, expensesHealthy: true },
    readPromotionPlans: { seal: true, expenses: true, nativeProof: true, conflicts: 0, inFlight: 0 },
    promoteSeal: { written: true, receiptVerified: true, legacyPreserved: true, ownerFenceVerified: true },
    promoteExpenses: { written: true, receiptVerified: true, legacyPreserved: true, ownerFenceVerified: true },
    installPrivateConfigAtomically: { threeFlagsEnabled: true, envRollbackReceipt: true, ingressPrivate: true, atomic: true },
    startPassauthEnabled: { healthy: true, actualFlag: '1', identitySchemaValid: true, ingressLoaded: true },
    startConsumersEnabled: { sealHealthy: true, expensesHealthy: true, sealActualFlag: '1', expensesActualFlag: '1' },
    verifyEnabledContracts: { targetsExact: true, configRevisionExact: true, anonymousAndInternalGuardsVerified: true, schemaValid: true, durableInboxSchemaVerified: true },
    restoreExactNginx: { originalBytesRestored: true },
    verifyPublicOriginal: { originalRouting: true, releaseSha: sha },
    completeReceipt: { committed: true, sha },
  }
  const adapter = Object.fromEntries(UNIFICATION_ADAPTER_METHODS.map((name) => [name, async (...args) => {
    calls.push([name, ...args])
    if (name === 'preserveFailure') failureContext = args[0]
    if (failAt === name) throw new Error(`injected ${name}`)
    if (name === 'snapshotAndRestoreProof') return {
      phase: args[0], scope: 'passauth-seal-expenses',
      storageState: args[0] === 'baseline' ? storageState : 'disabled-existing',
      databaseCount: 3, configSnapshotsVerified: true, sqliteOnlineBackup: true,
      identityArtifactPresent: args[0] !== 'baseline' || storageState === 'disabled-existing',
      quickCheck: true, hashVerified: true, isolatedRestore: true, privateReceipt: true,
    }
    return returns[name]
  }]))
  return { adapter, calls, get failureContext() { return failureContext } }
}

test('plan binds exact complete current SHA, active Folio journal and disabled running flags', () => {
  const plan = planFeishuUnification({ expectedSha: sha, snapshot: snapshot() })
  assert.equal(plan.expectedSha, sha)
  assert.equal(plan.initialStorageState, 'disabled-uninitialized')
  assert.match(plan.digest, /^[a-f0-9]{64}$/)
  for (const mutated of [
    { ...snapshot(), activeCurrent: { sha: 'b'.repeat(40), kind: 'full', complete: true } },
    { ...snapshot(), activeCurrent: { sha, kind: 'app', complete: true } },
    { ...snapshot(), folioJournal: { sha, phase: 'recovery-required', healthy: false } },
    { ...snapshot(), identity: { ...snapshot().identity, flags: { ...snapshot().identity.flags, seal: { env: '0', runtime: '1', healthy: true } } } },
    { ...snapshot(), pending: true },
    { ...snapshot(), secret: 'must not enter the descriptor' },
  ]) assert.throws(() => planFeishuUnification({ expectedSha: sha, snapshot: mutated }))
})

test('runner follows fixed order and never touches a real resource without adapter', async () => {
  const f = fixture()
  const plan = planFeishuUnification({ expectedSha: sha, snapshot: snapshot() })
  assert.deepEqual(await runFeishuUnification(plan, f.adapter), { ok: true, sha, digest: plan.digest })
  const names = f.calls.map(([name]) => name)
  assert.ok(names.indexOf('acquireOrderedLocks') < names.indexOf('attestLocked'))
  assert.ok(names.indexOf('createPending') < names.indexOf('installMaintenance'))
  assert.ok(names.indexOf('stopAndProve') < names.indexOf('bootstrapOff'))
  assert.ok(names.indexOf('bootstrapOff') < names.indexOf('acquireIdentityLifecycleLock'))
  assert.ok(names.indexOf('promoteExpenses') < names.lastIndexOf('stopAndProve'))
  assert.ok(names.indexOf('startPassauthEnabled') < names.indexOf('startConsumersEnabled'))
  assert.ok(names.indexOf('verifyEnabledContracts') < names.indexOf('restoreExactNginx'))
  assert.ok(names.indexOf('completeReceipt') < names.indexOf('releaseOwnedLocks'))
  assert.equal(names.includes('preserveFailure'), false)
})

test('existing sidecar skips bootstrap and still proves disabled backup', async () => {
  const current = snapshot('disabled-existing')
  const f = fixture({ storageState: 'disabled-existing', lockedSnapshot: current })
  await runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: current }), f.adapter)
  assert.equal(f.calls.some(([name]) => name === 'bootstrapOff'), false)
  assert.equal(f.calls.some(([name, phase]) => name === 'snapshotAndRestoreProof' && phase === 'disabled-existing'), true)
})

test('locked preflight failure releases owned locks without creating a pending journal or maintenance gate', async () => {
  const f = fixture({ lockedSnapshot: { ...snapshot(), pending: true } })
  await assert.rejects(runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter), /locked-preflight/)
  const names = f.calls.map(([name]) => name)
  assert.deepEqual(names, ['acquireOrderedLocks', 'attestLocked', 'releaseOwnedLocks'])
})

test('pending failure preserves evidence but never installs maintenance', async () => {
  const f = fixture({ failAt: 'createPending' })
  await assert.rejects(runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter), /pending-created/)
  const names = f.calls.map(([name]) => name)
  assert.equal(names.includes('installMaintenance'), false)
  assert.equal(names.includes('reactivateOwnedMaintenance'), false)
  assert.equal(names.includes('preserveFailure'), true)
  assert.equal(f.failureContext.maintenanceAttempted, false)
})

test('maintenance 503 timeout preserves safe status, re-gates and never quiesces or backs up', async () => {
  const f = fixture()
  const original = f.adapter.verify503
  let probes = 0
  f.adapter.verify503 = async () => {
    probes++
    if (probes === 1) throw Object.assign(new Error('private upstream body'), {
      code: 'MAINTENANCE_HTTP_NOT_503', lastHttpStatus: 200,
    })
    return original()
  }
  await assert.rejects(runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter), /maintenance-active/)
  const names = f.calls.map(([name]) => name)
  assert.equal(probes, 2)
  assert.equal(names.includes('reactivateOwnedMaintenance'), true)
  assert.equal(names.includes('stopAndProve'), false)
  assert.equal(names.includes('snapshotAndRestoreProof'), false)
  assert.equal(names.includes('bootstrapOff'), false)
  assert.equal(names.includes('promoteSeal'), false)
  assert.equal(f.failureContext.gateConfirmedClosed, true)
  assert.equal(f.failureContext.promotionWritten, false)
  assert.equal(f.failureContext.failureCode, 'MAINTENANCE_HTTP_NOT_503')
  assert.equal(f.failureContext.lastHttpStatus, 200)
  assert.equal(JSON.stringify(f.failureContext).includes('private upstream body'), false)
})

test('bootstrap failure keeps confirmed maintenance and never restores a database', async () => {
  const f = fixture({ failAt: 'bootstrapOff' })
  await assert.rejects(runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter), /identity-bootstrapped/)
  assert.equal(f.failureContext.gateConfirmedClosed, true)
  assert.equal(f.failureContext.promotionWritten, false)
  assert.equal(f.calls.some(([name]) => name === 'restoreExactNginx'), false)
  assert.equal(f.calls.some(([name]) => name === 'promoteSeal'), false)
})

test('incomplete three-database restore proof stops before initialization', async () => {
  const f = fixture()
  const original = f.adapter.snapshotAndRestoreProof
  f.adapter.snapshotAndRestoreProof = async (phase) => {
    const proof = await original(phase)
    return phase === 'baseline' ? { ...proof, databaseCount: 2 } : proof
  }
  await assert.rejects(runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter), /baseline-proven/)
  assert.equal(f.calls.some(([name]) => name === 'bootstrapOff'), false)
  assert.equal(f.failureContext.gateConfirmedClosed, true)
})

test('promotion timeout is treated as a possible committed business write', async () => {
  const f = fixture({ failAt: 'promoteSeal' })
  await assert.rejects(runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter), /seal-promoted/)
  assert.equal(f.failureContext.promotionWritten, true)
  assert.equal(f.failureContext.gateConfirmedClosed, true)
  assert.equal(f.calls.some(([name]) => name === 'promoteExpenses'), false)
})

test('enabled contract accepts guarded runtime and inbox schema proof without synthetic business events', async () => {
  const f = fixture()
  const original = f.adapter.verifyEnabledContracts
  f.adapter.verifyEnabledContracts = async () => ({ ...await original(),
    anonymousDenied: false, rbacVerified: false, durableReceiptVerified: false })
  await runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter)
  assert.equal(f.calls.some(([name]) => name === 'restoreExactNginx'), true)
})

test('missing anonymous or internal token guard proof keeps maintenance closed', async () => {
  const f = fixture()
  const original = f.adapter.verifyEnabledContracts
  f.adapter.verifyEnabledContracts = async () => ({ ...await original(), anonymousAndInternalGuardsVerified: false })
  await assert.rejects(runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter), /enabled-contracts-proven/)
  assert.equal(f.failureContext.gateConfirmedClosed, true)
  assert.equal(f.calls.some(([name]) => name === 'restoreExactNginx'), false)
})

test('post-open receipt failure reactivates owned maintenance and verifies 503 before preserving journal', async () => {
  const f = fixture({ failAt: 'completeReceipt' })
  await assert.rejects(runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter), /receipt-complete/)
  const names = f.calls.map(([name]) => name)
  assert.ok(names.indexOf('completeReceipt') < names.indexOf('reactivateOwnedMaintenance'))
  assert.ok(names.lastIndexOf('verify503') < names.indexOf('preserveFailure'))
  assert.equal(f.failureContext.gateConfirmedClosed, true)
  assert.equal(f.failureContext.promotionWritten, true)
  assert.ok(names.indexOf('preserveFailure') < names.indexOf('releaseOwnedLocks'))
})

test('public readiness timeout re-gates and retains promotion without claiming completion', async () => {
  const f = fixture()
  f.adapter.verifyPublicOriginal = async () => {
    throw Object.assign(new Error('private public response'), {
      code: 'PUBLIC_HTTP_NOT_200', lastHttpStatus: 503,
    })
  }
  await assert.rejects(runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter), /public-proof-complete/)
  const names = f.calls.map(([name]) => name)
  assert.equal(names.includes('restoreExactNginx'), true)
  assert.equal(names.includes('reactivateOwnedMaintenance'), true)
  assert.equal(names.includes('completeReceipt'), false)
  assert.equal(f.failureContext.promotionWritten, true)
  assert.equal(f.failureContext.gateConfirmedClosed, true)
  assert.equal(f.failureContext.failureCode, 'PUBLIC_HTTP_NOT_200')
  assert.equal(f.failureContext.lastHttpStatus, 503)
  assert.equal(JSON.stringify(f.failureContext).includes('private public response'), false)
  assert.equal(UNIFICATION_ADAPTER_METHODS.some((name) => /restore.*database/i.test(name)), false)
})

test('failed re-gate is reported and never claims the public gate is closed', async () => {
  const f = fixture({ failAt: 'reactivateOwnedMaintenance' })
  f.adapter.completeReceipt = async () => { throw new Error('injected completion') }
  let failure
  try { await runFeishuUnification(planFeishuUnification({ expectedSha: sha, snapshot: snapshot() }), f.adapter) }
  catch (error) { failure = error }
  assert.ok(failure instanceof AggregateError)
  assert.match(failure.errors.map((error) => error.message).join(' '), /injected reactivateOwnedMaintenance/)
  assert.equal(f.failureContext.gateConfirmedClosed, false)
})
