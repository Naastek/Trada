import { DatabaseSync } from 'node:sqlite'
import { LINUX_PATHS } from './feishu-unification-linux-fs.mjs'
import { internalJson, readLiveFolioCredentials, verifyNativeTenant } from './feishu-unification-linux-commands.mjs'
import { environmentValue } from './feishu-unification-linux-state.mjs'
import { assertLegacyPreserved, captureLegacyState } from './feishu-unification-linux-legacy-proof.mjs'

const ORIGINS = Object.freeze({ seal: 'http://127.0.0.1:8792', expenses: 'http://127.0.0.1:8794' })
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/

function readSqlite(filename, action) {
  const db = new DatabaseSync(filename, { readOnly: true })
  try { return action(db) } finally { db.close() }
}

function requireTarget(value, expected, label) {
  const matches = value?.targets?.filter((target) => target.connectionId === expected.connectionId)
  if (value?.schemaVersion !== 1 || matches?.length !== 1 ||
      matches[0].appId !== expected.appId || matches[0].tenantKey !== expected.tenantKey ||
      matches[0].approvalCode !== expected.approvalCode || matches[0].mode !== 'receive' ||
      !/^[0-9a-f]{64}$/.test(matches[0].configRevision)) throw new Error(`${label} canonical target differs`)
  return matches[0]
}

/** Read-only early guard so a reviewed legacy tenant conflict fails before maintenance. */
export function preflightLegacyTenantMetadata(review, paths = LINUX_PATHS) {
  for (const app of ['seal', 'expenses']) {
    const connectionId = review[app].connectionId
    if (!SAFE_ID.test(connectionId)) throw new Error(`${app} connection id is invalid`)
    const row = readSqlite(paths.db[app], (db) => db.prepare(`select tenant_key from ${app}_feishu_connections where id=?`).get(connectionId))
    if (typeof row?.tenant_key !== 'string' ||
        (row.tenant_key && row.tenant_key !== review.tenant.tenantKey)) {
      throw new Error(`${app} legacy tenant metadata is missing or conflicts with reviewed tenant`)
    }
  }
  return { legacyTenantsCompatible: true }
}

export function createPromotionOps({ review, paths = LINUX_PATHS, dependencies = {} }) {
  const request = dependencies.internalJson ?? internalJson
  const native = dependencies.verifyNativeTenant ?? verifyNativeTenant
  const liveCredentials = dependencies.readLiveFolioCredentials ?? readLiveFolioCredentials
  const token = () => {
    const value = environmentValue(paths.env.passauth, 'TRADA_INTERNAL_TOKEN')
    if (!value || value.length < 32) throw new Error('internal token missing or weak')
    return value
  }
  const get = async (app, endpoint) => request(ORIGINS[app], endpoint, token())
  const post = async (app, endpoint, body) => request(ORIGINS[app], endpoint, token(), { method: 'POST', body })
  const route = (name, id) => {
    if (!SAFE_ID.test(id)) throw new Error(`invalid ${name} connection id`)
    return `/internal/feishu/${name}/${encodeURIComponent(id)}`
  }
  const context = { sealPlan: null, expensesPlan: null, credentials: null, scopeProof: null, targets: {}, legacy: {} }

  return {
    context,
    async readPromotionPlans() {
      const credentials = await liveCredentials()
      const scopeProof = await native(credentials, review.tenant)
      if (scopeProof.appId !== review.tenant.appId || scopeProof.tenantKey !== review.tenant.tenantKey ||
          scopeProof.tenantName !== review.tenant.tenantName) throw new Error('native scope proof differs')
      const sealPlan = await get('seal', route('promotion-plan', review.seal.connectionId))
      const expensesPlan = await get('expenses', route('promotion-plan', review.expenses.connectionId))
      if (sealPlan.connectionId !== review.seal.connectionId || sealPlan.alreadyVersioned ||
          !sealPlan.legacyAppId || !sealPlan.approvalCode ||
          typeof sealPlan.configuredTenantKey !== 'string' ||
          (sealPlan.configuredTenantKey && sealPlan.configuredTenantKey !== scopeProof.tenantKey)) {
        throw new Error('Seal promotion plan has a conflict')
      }
      if (expensesPlan.connectionId !== review.expenses.connectionId || expensesPlan.blocked ||
          expensesPlan.current?.canonical || !expensesPlan.current?.enabled ||
          !expensesPlan.current?.appId || !expensesPlan.current?.approvalCode ||
          typeof expensesPlan.current?.tenantKey !== 'string' ||
          (expensesPlan.current.tenantKey && expensesPlan.current.tenantKey !== scopeProof.tenantKey) ||
          expensesPlan.pendingSubmissionCount !== 0 || expensesPlan.pendingRevisionCount !== 0 ||
          !Number.isSafeInteger(expensesPlan.current.revision)) {
        throw new Error('Expenses promotion plan has a conflict or in-flight work')
      }
      context.legacy.seal = captureLegacyState(paths.db.seal, 'seal', review.seal.connectionId)
      context.legacy.expenses = captureLegacyState(paths.db.expenses, 'expenses', review.expenses.connectionId)
      context.sealPlan = sealPlan
      context.expensesPlan = expensesPlan
      context.credentials = credentials
      context.scopeProof = scopeProof
      return { seal: true, expenses: true, nativeProof: true, conflicts: 0, inFlight: 0 }
    },
    async promoteSeal() {
      const old = context.sealPlan
      const credentials = context.credentials
      const proof = context.scopeProof
      if (!old || !credentials || !proof) throw new Error('Seal promotion lacks reviewed native proof')
      const before = context.legacy.seal
      const fresh = captureLegacyState(paths.db.seal, 'seal', old.connectionId)
      if (JSON.stringify(fresh) !== JSON.stringify(before)) throw new Error('Seal legacy state changed after promotion review')
      const body = {
        connectionId: old.connectionId, confirmConnectionId: old.connectionId,
        expectedLegacyAppId: old.legacyAppId, verifiedScopeTenantKey: proof.tenantKey,
        verifiedTenantName: proof.tenantName, canonicalAppId: credentials.appId,
        canonicalAppSecret: credentials.appSecret,
        canonicalVerificationToken: credentials.verificationToken,
        approvalCode: old.approvalCode, cutoverAtMs: Date.now(), scopeProof: proof,
      }
      const result = await post('seal', route('promote', old.connectionId), body)
      assertLegacyPreserved(paths.db.seal, before, proof)
      const receipt = readSqlite(paths.db.seal, (db) => db.prepare('select canonical_app_id,tenant_key,tenant_name,tenant_verified_at from seal_feishu_promotion_receipts where connection_id=?').get(old.connectionId))
      if (result.connectionId !== old.connectionId || result.canonicalAppId !== proof.appId ||
          receipt?.canonical_app_id !== proof.appId || receipt.tenant_key !== proof.tenantKey ||
          receipt.tenant_name !== proof.tenantName || receipt.tenant_verified_at !== proof.verifiedAt) {
        throw new Error('Seal durable promotion receipt differs')
      }
      const after = await get('seal', route('promotion-plan', old.connectionId))
      if (!after.alreadyVersioned || after.knownBatches !== old.knownBatches ||
          after.knownEvents !== old.knownEvents || after.knownCases !== old.knownCases) {
        throw new Error('Seal legacy records changed during credential promotion')
      }
      const target = requireTarget(await get('seal', '/internal/feishu/event-targets'),
        { connectionId: old.connectionId, appId: proof.appId, tenantKey: proof.tenantKey, approvalCode: old.approvalCode }, 'Seal')
      context.targets.seal = target
      const fence = readSqlite(paths.db.seal, (db) => db.prepare("select count(*) as n from sqlite_schema where type='trigger' and name in ('seal_feishu_instance_owners_no_update','seal_feishu_instance_owners_no_delete')").get().n)
      if (fence !== 2) throw new Error('Seal owner immutability fence missing')
      return { written: true, receiptVerified: true, legacyPreserved: true, ownerFenceVerified: true }
    },
    async promoteExpenses(operationId) {
      const old = context.expensesPlan
      const credentials = context.credentials
      const proof = context.scopeProof
      if (!old || !credentials || !proof) throw new Error('Expenses promotion lacks reviewed native proof')
      const before = context.legacy.expenses
      const fresh = captureLegacyState(paths.db.expenses, 'expenses', old.connectionId)
      if (JSON.stringify(fresh) !== JSON.stringify(before)) throw new Error('Expenses legacy state changed after promotion review')
      const body = {
        operationId, expectedRevision: old.current.revision, tenantName: proof.tenantName,
        canonicalProbeInstanceCode: review.expenses.canonicalProbeInstanceCode,
        canonicalProbeUserId: review.expenses.canonicalProbeUserId,
        canonical: { appId: credentials.appId, appSecret: credentials.appSecret,
          verificationToken: credentials.verificationToken, tenantKey: proof.tenantKey },
      }
      const result = await post('expenses', route('promote', old.connectionId), body)
      assertLegacyPreserved(paths.db.expenses, before, proof)
      if (result.changed !== true || result.revision !== old.current.revision + 1 ||
          result.connection?.appId !== proof.appId || result.connection?.approvalCode !== old.current.approvalCode) {
        throw new Error('Expenses promotion response differs')
      }
      const receipt = readSqlite(paths.db.expenses, (db) => db.prepare('select app_id,tenant_key,tenant_name from expenses_feishu_canonical_metadata where connection_id=?').get(old.connectionId))
      if (receipt?.app_id !== proof.appId || receipt.tenant_key !== proof.tenantKey || receipt.tenant_name !== proof.tenantName) {
        throw new Error('Expenses durable canonical metadata differs')
      }
      const after = await get('expenses', route('promotion-plan', old.connectionId))
      if (after.workflowHash !== old.workflowHash || after.current.revision !== result.revision ||
          !after.current.canonical || after.current.approvalCode !== old.current.approvalCode) {
        throw new Error('Expenses workflow changed during credential promotion')
      }
      const target = requireTarget(await get('expenses', '/internal/feishu/event-targets'),
        { connectionId: old.connectionId, appId: proof.appId, tenantKey: proof.tenantKey, approvalCode: old.current.approvalCode }, 'Expenses')
      context.targets.expenses = target
      const ownerMismatch = readSqlite(paths.db.expenses, (db) => db.prepare(`select count(*) as n
        from expenses_feishu_legacy_reader_contexts c
        join expenses_feishu_submissions s on s.id=c.submission_id
        where c.connection_id=? and (c.owner_auth_user_id<>s.owner_auth_user_id or c.instance_code<>s.instance_code)`).get(old.connectionId).n)
      if (ownerMismatch !== 0 || after.legacyReaderProbeCount !== 0) throw new Error('Expenses legacy reader owner fence differs')
      return { written: true, receiptVerified: true, legacyPreserved: true, ownerFenceVerified: true }
    },
    async verifyTargets() {
      for (const app of ['seal', 'expenses']) {
        const target = context.targets[app]
        if (!target) throw new Error(`${app} target was not promoted`)
        const fresh = requireTarget(await get(app, '/internal/feishu/event-targets'), target, app)
        if (fresh.configRevision !== target.configRevision) throw new Error(`${app} config revision changed`)
      }
      return true
    },
  }
}
