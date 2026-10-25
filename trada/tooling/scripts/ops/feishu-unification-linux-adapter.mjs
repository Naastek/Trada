import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'
import { releaseIdentity } from './folio-read-model-cutover.mjs'
import { attestLinuxSnapshot, environmentValue } from './feishu-unification-linux-state.mjs'
import { acquireOrderedFlocks, createPrivateOperation, LINUX_PATHS, releaseOrderedFlocks,
  replacePrivateJson, sha256File, snapshotConfig, writePrivateJsonExclusive } from './feishu-unification-linux-fs.mjs'
import { runCommand } from './feishu-unification-linux-commands.mjs'
import { snapshotAndRestoreScope } from './feishu-unification-linux-backup.mjs'
import { installPrivateConfiguration } from './feishu-unification-linux-config.mjs'
import { createPromotionOps } from './feishu-unification-linux-promotion.mjs'
import { bootstrapDisabledIdentity, serviceUidGid, startDisabledServices, startEnabledConsumers,
  startEnabledPassauth, stopAndProveServices } from './feishu-unification-linux-services.mjs'
import { attestPassauthListener, loadedNginxSiteMatches, nginxDump, proveChallenge } from './feishu-unification-linux-proof.mjs'
import { verifyInboxSchema } from './feishu-unification-linux-schema-proof.mjs'

function safeNginxSite(filename) {
  if (typeof filename !== 'string' || !filename.startsWith('/etc/nginx/') ||
      path.normalize(filename) !== filename || filename.includes('\0')) throw new Error('invalid reviewed Nginx site path')
  let current = '/'
  for (const part of filename.slice(1).split('/')) {
    current = path.join(current, part)
    const st = lstatSync(current)
    if (st.isSymbolicLink()) throw new Error('Nginx site path contains a symlink')
  }
  const site = lstatSync(filename)
  if (!site.isFile() || site.nlink !== 1 || site.uid !== 0 || site.mode & 0o022) throw new Error('Nginx site is not a safe root-owned regular file')
  return filename
}

function receiptState(operation) {
  return JSON.parse(readFileSync(operation.pending, 'utf8'))
}

async function curlStatus(url, command, remainingMs, { strictTls = false, closeConnection = false } = {}) {
  const boundedMs = Math.max(1, Math.min(remainingMs, 2500))
  const value = (await command('curl', ['--silent', '--show-error', '--noproxy', '*',
    ...(strictTls ? [] : ['--insecure']), ...(closeConnection ? ['--header', 'Connection: close'] : []),
    '--max-time', String(boundedMs / 1000), '--output', '/dev/null',
    '--write-out', '%{http_code}', url], { timeoutMs: boundedMs })).trim()
  if (!/^[0-9]{3}$/.test(value)) throw new Error('HTTP proof did not return a status')
  return Number(value)
}

/** Only the expected HTTP status, observed before the monotonic deadline, proves readiness. */
export async function waitForExpectedHttpStatus({ probe, kind, expectedStatus, now = () => performance.now(),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  deadlineMs = 12000, intervalMs = 250 } = {}) {
  if (typeof probe !== 'function' ||
      !((kind === 'MAINTENANCE' && expectedStatus === 503) || (kind === 'PUBLIC' && expectedStatus === 200)) ||
      !Number.isSafeInteger(deadlineMs) || deadlineMs < 1 ||
      !Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new Error('invalid maintenance proof bounds')
  const deadline = now() + deadlineMs
  let lastHttpStatus = null
  let failureCode = `${kind}_HTTP_PROBE_FAILED`
  const maxAttempts = Math.ceil(deadlineMs / intervalMs) + 1
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const remainingMs = Math.ceil(deadline - now())
    if (remainingMs <= 0) break
    try {
      const status = await probe(remainingMs)
      if (!Number.isSafeInteger(status) || status < 100 || status > 599) throw new Error('invalid HTTP status')
      lastHttpStatus = status
      if (now() >= deadline) { failureCode = `${kind}_HTTP_DEADLINE_EXCEEDED`; break }
      if (status === expectedStatus) return { status }
      failureCode = `${kind}_HTTP_NOT_${expectedStatus}`
    } catch {
      failureCode = now() >= deadline ? `${kind}_HTTP_DEADLINE_EXCEEDED` : `${kind}_HTTP_PROBE_FAILED`
    }
    const pauseMs = Math.min(intervalMs, Math.max(0, deadline - now()))
    if (pauseMs <= 0) break
    await wait(pauseMs)
  }
  const error = new Error(`${kind.toLowerCase()} route did not prove HTTP ${expectedStatus} within bounded deadline`)
  error.code = failureCode
  error.lastHttpStatus = lastHttpStatus
  throw error
}

export function verifyMaintenance503(options) {
  return waitForExpectedHttpStatus({ ...options, kind: 'MAINTENANCE', expectedStatus: 503 })
}

export function verifyPublicReadiness200(origin, command, options = {}) {
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('public proof requires a plain HTTPS origin')
  }
  return waitForExpectedHttpStatus({ ...options, kind: 'PUBLIC', expectedStatus: 200,
    probe: options.probe ?? ((remainingMs) => curlStatus(`${origin}/trada/`, command, remainingMs,
      { strictTls: true, closeConnection: true })) })
}

export function privateFailureReceipt(old, details, pendingEvidence, failedAt) {
  // A failed maintenance-active step has not reached recordPhase; retain only its proven digest.
  const sha = pendingEvidence?.nginxMaintenanceSha256
  const safeEvidence = typeof sha === 'string' && /^[a-f0-9]{64}$/.test(sha)
    ? { nginxMaintenanceSha256: sha } : {}
  return { ...old, status: 'needs-review', failure: details,
    evidence: { ...old.evidence, ...safeEvidence }, updatedAt: failedAt }
}

/** Production adapter. Its effects are owned by the pure runner transaction. */
export function createLinuxFeishuAdapter({ review, paths = LINUX_PATHS, dependencies = {} }) {
  const command = dependencies.command ?? runCommand
  const fetcher = dependencies.fetcher ?? fetch
  const promote = createPromotionOps({ review, paths, dependencies })
  const context = { operation: null, releaseRoot: null, nginx: null, locks: null, evidence: {} }
  const currentRelease = () => {
    const root = realpathSync(paths.current)
    const release = releaseIdentity(root)
    if (release.commit !== review.expectedSha) throw new Error('current release differs from reviewed SHA')
    context.releaseRoot = root
    return root
  }
  const tool = (name) => path.join(currentRelease(), 'trada/tooling/scripts/ops', name)
  const operation = () => {
    if (!context.operation) throw new Error('operation pending journal not created')
    return context.operation
  }
  const record = (key, value) => { context.evidence[key] = value }

  return {
    async acquireOrderedLocks() {
      const locks = await acquireOrderedFlocks(paths, { spawnProcess: dependencies.spawnProcess })
      context.locks = locks
      return locks
    },
    async attestLocked() {
      const snapshot = await attestLinuxSnapshot({ paths, command, fetcher })
      if (snapshot.activeCurrent.sha !== review.expectedSha) throw new Error('locked release SHA differs')
      currentRelease()
      return snapshot
    },
    async createPending(plan) {
      if (plan.expectedSha !== review.expectedSha || plan.digest !== review.descriptor.digest) throw new Error('reviewed plan digest differs')
      const own = createPrivateOperation(paths, review.operationId)
      context.operation = own
      writePrivateJsonExclusive(own.pending, {
        schemaVersion: 1, status: 'pending', operationId: own.id,
        sha: plan.expectedSha, digest: plan.digest, initialStorageState: plan.initialStorageState,
        createdAt: new Date().toISOString(), phase: 'pending-created', evidence: {},
      })
      return { owned: true, directoryMode: 0o700, receiptMode: 0o600 }
    },
    async recordPhase(phase) {
      const own = operation()
      const old = receiptState(own)
      replacePrivateJson(own.pending, { ...old, phase, updatedAt: new Date().toISOString(), evidence: { ...old.evidence, ...context.evidence } })
      context.evidence = {}
    },
    async captureExactNginx() {
      const site = safeNginxSite(review.nginxSite)
      const capture = snapshotConfig(site, path.join(operation().directory, 'nginx.original.conf'))
      context.nginx = { site, capture, candidate: path.join(operation().directory, 'nginx.maintenance.conf') }
      record('nginxOriginalSha256', capture.sha256)
      return { exactBytes: sha256File(site) === capture.sha256, privateReceipt: true }
    },
    async installMaintenance() {
      const nginx = context.nginx
      if (!nginx) throw new Error('Nginx original bytes were not captured')
      await command('/usr/bin/node', [tool('create-trada-maintenance-nginx.mjs'), nginx.capture.path, nginx.candidate])
      await command('/bin/bash', [tool('install-nginx-config.sh'), nginx.candidate, nginx.site,
        path.join(operation().directory, 'nginx.before-maintenance.conf')], { timeoutMs: 30000 })
      if (sha256File(nginx.site) !== sha256File(nginx.candidate)) throw new Error('maintenance config bytes differ after install')
      record('nginxMaintenanceSha256', sha256File(nginx.site))
      return { owned: true }
    },
    async verify503() {
      return verifyMaintenance503({
        probe: (remainingMs) => curlStatus('https://127.0.0.1/trada/', command, remainingMs),
      })
    },
    stopAndProve: (order) => stopAndProveServices(order, { command }),
    async snapshotAndRestoreProof(phase) {
      const state = phase === 'baseline' ? review.descriptor.initialStorageState : 'disabled-existing'
      const proof = await snapshotAndRestoreScope({ phase, operationId: operation().id, state, paths })
      record(`${phase}BackupReceipt`, path.join(paths.backups, operation().id, phase, 'receipt.json'))
      return proof
    },
    bootstrapOff: () => bootstrapDisabledIdentity({ releaseRoot: currentRelease(), paths, command }),
    async acquireIdentityLifecycleLock() {
      const lock = acquireFeishuIdentityLifecycleLock(paths.db.passauth)
      return { owned: true, lock }
    },
    startCompatibleOff: () => startDisabledServices({ paths, command, fetcher }),
    readPromotionPlans: () => promote.readPromotionPlans(),
    promoteSeal: () => promote.promoteSeal(),
    promoteExpenses: () => promote.promoteExpenses(operation().id),
    async installPrivateConfigAtomically() {
      const owner = await serviceUidGid(command)
      const proof = promote.context.scopeProof
      const creds = promote.context.credentials
      if (!proof || !creds) throw new Error('native tenant proof missing before config install')
      return installPrivateConfiguration({ paths, operation: operation(), credentials: creds,
        tenant: { ...review.tenant, nativeProof: proof }, orgAlias: review.orgAlias,
        serviceUid: owner.uid, serviceGid: owner.gid })
    },
    startPassauthEnabled: () => startEnabledPassauth({ paths, command, fetcher,
      releaseRoot: currentRelease(), credentials: promote.context.credentials,
      tenantKey: review.tenant.tenantKey, orgAlias: review.orgAlias }),
    startConsumersEnabled: () => startEnabledConsumers({ paths, command, fetcher }),
    async verifyEnabledContracts() {
      await promote.verifyTargets()
      const anon = await fetcher('http://127.0.0.1:5176/api/passauth/feishu-identities',
        { redirect: 'error', signal: AbortSignal.timeout(5000) })
      if (anon.status !== 401) throw new Error('anonymous identity route was not denied')
      for (const port of [8792, 8794]) {
        const response = await fetcher(`http://127.0.0.1:${port}/internal/feishu/event-targets`,
          { redirect: 'error', signal: AbortSignal.timeout(5000) })
        if (response.status !== 401) throw new Error('unauthenticated event target route was not denied')
      }
      if (!verifyInboxSchema(paths.db.seal, 'seal') || !verifyInboxSchema(paths.db.expenses, 'expenses')) {
        throw new Error('durable inbox or owner schema missing')
      }
      return { targetsExact: true, configRevisionExact: true,
        anonymousAndInternalGuardsVerified: true, schemaValid: true, durableInboxSchemaVerified: true }
    },
    async restoreExactNginx() {
      const nginx = context.nginx
      if (!nginx || sha256File(nginx.site) !== sha256File(nginx.candidate)) throw new Error('maintenance site changed outside transaction')
      await command('/bin/bash', [tool('install-nginx-config.sh'), nginx.capture.path, nginx.site,
        path.join(operation().directory, 'nginx.before-restore.conf')], { timeoutMs: 30000 })
      if (sha256File(nginx.site) !== nginx.capture.sha256) throw new Error('original Nginx bytes were not restored')
      return { originalBytesRestored: true }
    },
    async verifyPublicOriginal() {
      const nginx = context.nginx
      if (!nginx) throw new Error('public Nginx capture is missing')
      await verifyPublicReadiness200(review.publicOrigin, command)
      if (sha256File(nginx.site) !== nginx.capture.sha256) throw new Error('public Nginx site differs from original')
      const loaded = await nginxDump()
      if (!loadedNginxSiteMatches(loaded, nginx.site, readFileSync(nginx.capture.path))) {
        throw new Error('Nginx loaded configuration differs from original site bytes')
      }
      const credentials = promote.context.credentials
      if (!credentials) throw new Error('Folio credentials unavailable for public challenge')
      const binding = { releaseRoot: currentRelease(), ingressConfigPath: paths.ingress,
        identityPath: paths.db.identity, command }
      const before = await attestPassauthListener(binding)
      await proveChallenge(`${review.publicOrigin}/trada/passauth/api/passauth/integrations/feishu/events/${review.orgAlias}`,
        credentials, review.tenant.tenantKey, { fetcher })
      for (const endpoint of ['/trada/passauth/api/passauth/feishu-identities',
        '/trada/seal/api/bootstrap', '/trada/expenses/api/rules/state']) {
        const response = await fetcher(`${review.publicOrigin}${endpoint}`, {
          headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5000),
        })
        if (response.status !== 401) throw new Error(`public anonymous guard differed at ${endpoint}`)
      }
      const after = await attestPassauthListener(binding)
      if (before.mainPid !== after.mainPid || before.listenerPid !== after.listenerPid || before.entry !== after.entry) {
        throw new Error('PassAuth process changed during public HTTPS proof')
      }
      return { originalRouting: true, releaseSha: releaseIdentity(realpathSync(paths.current)).commit }
    },
    async completeReceipt() {
      const own = operation()
      const old = receiptState(own)
      replacePrivateJson(own.pending, { ...old, status: 'complete', completedAt: new Date().toISOString() })
      return { committed: true, sha: review.expectedSha }
    },
    async reactivateOwnedMaintenance() {
      const nginx = context.nginx
      if (!nginx || !existsSync(nginx.candidate)) throw new Error('owned maintenance candidate unavailable')
      await command('/bin/bash', [tool('install-nginx-config.sh'), nginx.candidate, nginx.site,
        path.join(operation().directory, 'nginx.before-regate.conf')], { timeoutMs: 30000 })
      if (sha256File(nginx.site) !== sha256File(nginx.candidate)) throw new Error('failed to re-gate exact maintenance bytes')
    },
    async preserveFailure(details) {
      const own = operation()
      const failedAt = new Date().toISOString()
      if (!existsSync(own.pending)) {
        writePrivateJsonExclusive(own.pending, {
          ...privateFailureReceipt({ schemaVersion: 1, operationId: own.id, sha: review.expectedSha },
            details, context.evidence, failedAt), failedAt,
        })
      } else {
        const old = receiptState(own)
        replacePrivateJson(own.pending, privateFailureReceipt(old, details, context.evidence, failedAt))
      }
    },
    async releaseOwnedIdentityLifecycleLock(holder) { holder.lock.release() },
    releaseOwnedLocks: (holder) => releaseOrderedFlocks(holder),
  }
}
