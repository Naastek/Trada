import { assertLockedSnapshot } from './feishu-unification-plan.mjs'

export const UNIFICATION_ADAPTER_METHODS = Object.freeze([
  'acquireOrderedLocks', 'attestLocked', 'createPending', 'recordPhase',
  'captureExactNginx', 'installMaintenance', 'verify503', 'stopAndProve',
  'snapshotAndRestoreProof', 'bootstrapOff', 'acquireIdentityLifecycleLock',
  'startCompatibleOff', 'readPromotionPlans', 'promoteSeal', 'promoteExpenses',
  'installPrivateConfigAtomically', 'startPassauthEnabled',
  'startConsumersEnabled', 'verifyEnabledContracts', 'restoreExactNginx',
  'verifyPublicOriginal', 'completeReceipt', 'reactivateOwnedMaintenance',
  'preserveFailure', 'releaseOwnedIdentityLifecycleLock', 'releaseOwnedLocks',
])

const STOP_ORDER = Object.freeze(['seal', 'expenses', 'passauth'])
const BACKUP_SCOPE = 'passauth-seal-expenses'
const HTTP_PROOF_FAILURE_CODES = new Set([
  'MAINTENANCE_HTTP_NOT_503', 'MAINTENANCE_HTTP_PROBE_FAILED', 'MAINTENANCE_HTTP_DEADLINE_EXCEEDED',
  'PUBLIC_HTTP_NOT_200', 'PUBLIC_HTTP_PROBE_FAILED', 'PUBLIC_HTTP_DEADLINE_EXCEEDED',
])

function safeHttpProofFailure(error) {
  if (!HTTP_PROOF_FAILURE_CODES.has(error?.code)) return {}
  return {
    failureCode: error.code,
    lastHttpStatus: Number.isSafeInteger(error.lastHttpStatus) &&
      error.lastHttpStatus >= 100 && error.lastHttpStatus <= 599 ? error.lastHttpStatus : null,
  }
}

function requireResult(value, test, label) {
  if (!test(value)) throw new Error(`Feishu unification: ${label} proof is incomplete`)
  return value
}

function backupProof(value, phase, state) {
  return requireResult(value, (item) => item?.phase === phase && item.scope === BACKUP_SCOPE &&
    item.storageState === state && item.databaseCount === 3 &&
    item.configSnapshotsVerified === true && item.sqliteOnlineBackup === true &&
    item.identityArtifactPresent === (state !== 'disabled-uninitialized') &&
    item.quickCheck === true && item.hashVerified === true &&
    item.isolatedRestore === true && item.privateReceipt === true,
  `${phase} backup and isolated restore`)
}

function stopped(value) {
  return requireResult(value, (item) => item?.writersDrained === true &&
    JSON.stringify(item.stopped) === JSON.stringify(STOP_ORDER), 'service quiesce')
}

function offServices(value) {
  return requireResult(value, (item) => item?.actualFlag === '0' &&
    item.passauthHealthy === true && item.sealHealthy === true && item.expensesHealthy === true,
  'compatible disabled services')
}

function promotion(value, label) {
  return requireResult(value, (item) => typeof item?.written === 'boolean' &&
    item.receiptVerified === true && item.legacyPreserved === true &&
    item.ownerFenceVerified === true, `${label} promotion`)
}

/**
 * Orchestrates an already reviewed descriptor. Every external effect is an
 * injected adapter method; this module never opens a file, socket, or service.
 * A production adapter must make every receipt durable before resolving.
 */
export async function runFeishuUnification(plan, adapter) {
  if (!adapter || UNIFICATION_ADAPTER_METHODS.some((name) => typeof adapter[name] !== 'function')) {
    throw new Error('Feishu unification: adapter is incomplete')
  }
  let orderedLocks
  let identityLock
  let pendingAttempted = false
  let maintenanceAttempted = false
  let gateMayBeOpen = true
  let promotionWritten = false
  let phase = 'preflight'
  const errors = []
  let regateFailure
  let result

  async function step(name, action) {
    phase = name
    const value = await action()
    if (pendingAttempted) await adapter.recordPhase(name)
    return value
  }

  try {
    phase = 'locks-acquired'
    orderedLocks = requireResult(await adapter.acquireOrderedLocks(),
      (item) => item?.owned === true && item.order === 'backup-deploy', 'ordered locks')
    const lockedSnapshot = await step('locked-preflight', () => adapter.attestLocked())
    assertLockedSnapshot(plan, lockedSnapshot)

    pendingAttempted = true
    requireResult(await step('pending-created', () => adapter.createPending(plan)),
      (item) => item?.owned === true && item.directoryMode === 0o700 && item.receiptMode === 0o600,
      'private pending journal')
    requireResult(await step('nginx-captured', () => adapter.captureExactNginx()),
      (item) => item?.exactBytes === true && item.privateReceipt === true, 'original Nginx capture')

    maintenanceAttempted = true
    await step('maintenance-active', async () => {
      requireResult(await adapter.installMaintenance(),
        (item) => item?.owned === true, 'owned maintenance gate')
      requireResult(await adapter.verify503(), (item) => item?.status === 503, 'maintenance HTTP 503')
      gateMayBeOpen = false
    })
    stopped(await step('services-quiesced', () => adapter.stopAndProve(STOP_ORDER)))
    backupProof(await step('baseline-proven', () => adapter.snapshotAndRestoreProof('baseline')),
      'baseline', plan.initialStorageState)

    if (plan.initialStorageState === 'disabled-uninitialized') {
      requireResult(await step('identity-bootstrapped', () => adapter.bootstrapOff()),
        (item) => item?.state === 'disabled-existing' && item.markerVerified === true &&
          item.ownerVerified === true && item.ranAsServiceOwner === true &&
          item.helperReleasedOwnLock === true,
      'disabled identity bootstrap')
    } else {
      await step('identity-bootstrapped', async () => undefined)
    }
    identityLock = requireResult(await step('identity-lock-acquired', () => adapter.acquireIdentityLifecycleLock()),
      (item) => item?.owned === true, 'identity lifecycle lock')
    backupProof(await step('disabled-backup-proven', () => adapter.snapshotAndRestoreProof('disabled-existing')),
      'disabled-existing', 'disabled-existing')
    offServices(await step('compatible-services-healthy', () => adapter.startCompatibleOff()))
    requireResult(await step('promotion-plans-proven', () => adapter.readPromotionPlans()),
      (item) => item?.seal === true && item.expenses === true && item.nativeProof === true &&
        item.conflicts === 0 && item.inFlight === 0, 'canonical promotion plans')

    // Once a write call starts, a timeout or lost receipt cannot prove it did
    // not commit. Treat every subsequent failure as possibly post-promotion.
    promotionWritten = true
    promotion(await step('seal-promoted', () => adapter.promoteSeal()), 'Seal')
    promotion(await step('expenses-promoted', () => adapter.promoteExpenses()), 'Expenses')
    stopped(await step('services-requiesced', () => adapter.stopAndProve(STOP_ORDER)))
    backupProof(await step('post-promotion-proven', () => adapter.snapshotAndRestoreProof('post-promotion')),
      'post-promotion', 'disabled-existing')

    requireResult(await step('private-config-installed', () => adapter.installPrivateConfigAtomically()),
      (item) => item?.threeFlagsEnabled === true && item.envRollbackReceipt === true &&
        item.ingressPrivate === true && item.atomic === true, 'private configuration')
    requireResult(await step('passauth-enabled', () => adapter.startPassauthEnabled()),
      (item) => item?.healthy === true && item.actualFlag === '1' &&
        item.identitySchemaValid === true && item.ingressLoaded === true, 'PassAuth enabled runtime')
    requireResult(await step('consumers-enabled', () => adapter.startConsumersEnabled()),
      (item) => item?.sealHealthy === true && item.expensesHealthy === true &&
        item.sealActualFlag === '1' && item.expensesActualFlag === '1', 'consumer enabled runtime')
    requireResult(await step('enabled-contracts-proven', () => adapter.verifyEnabledContracts()),
      (item) => item?.targetsExact === true && item.configRevisionExact === true &&
        item.anonymousAndInternalGuardsVerified === true &&
        item.schemaValid === true && item.durableInboxSchemaVerified === true,
    'enabled contract')

    gateMayBeOpen = true // Even a partly completed restore must be re-gated on failure.
    requireResult(await step('nginx-restored', () => adapter.restoreExactNginx()),
      (item) => item?.originalBytesRestored === true, 'original Nginx restore')
    requireResult(await step('public-proof-complete', () => adapter.verifyPublicOriginal()),
      (item) => item?.originalRouting === true && item.releaseSha === plan.expectedSha,
    'public original routing')
    requireResult(await step('receipt-complete', () => adapter.completeReceipt()),
      (item) => item?.committed === true && item.sha === plan.expectedSha,
    'completion receipt')
    result = Object.freeze({ ok: true, sha: plan.expectedSha, digest: plan.digest })
  } catch (error) {
    errors.push(error)
    if (pendingAttempted) {
      if (maintenanceAttempted && gateMayBeOpen) {
        try {
          await adapter.reactivateOwnedMaintenance()
          requireResult(await adapter.verify503(), (item) => item?.status === 503, 'failure re-gate 503')
          gateMayBeOpen = false
        } catch (regateError) { regateFailure = regateError; errors.push(regateError) }
      }
      try {
        await adapter.preserveFailure({
          phase, promotionWritten, maintenanceAttempted,
          gateConfirmedClosed: maintenanceAttempted && !gateMayBeOpen,
          ...safeHttpProofFailure(error),
          ...(regateFailure ? Object.fromEntries(Object.entries(safeHttpProofFailure(regateFailure))
            .map(([key, value]) => [`regate${key[0].toUpperCase()}${key.slice(1)}`, value])) : {}),
        })
      } catch (preserveError) { errors.push(preserveError) }
    }
  } finally {
    if (identityLock?.owned) {
      try { await adapter.releaseOwnedIdentityLifecycleLock(identityLock) }
      catch (releaseError) { errors.push(releaseError) }
    }
    if (orderedLocks?.owned) {
      try { await adapter.releaseOwnedLocks(orderedLocks) }
      catch (releaseError) { errors.push(releaseError) }
    }
  }
  if (errors.length) throw new AggregateError(errors, `Feishu unification stopped at ${phase}`)
  return result
}
