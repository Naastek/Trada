#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { assertLockedSnapshot, planFeishuUnification } from './feishu-unification-plan.mjs'
import { runFeishuUnification } from './feishu-unification-runner.mjs'
import { assertPrivateRegularFile } from './feishu-unification-linux-fs.mjs'
import { attestLinuxSnapshot } from './feishu-unification-linux-state.mjs'
import { createLinuxFeishuAdapter } from './feishu-unification-linux-adapter.mjs'
import { preflightLegacyTenantMetadata } from './feishu-unification-linux-promotion.mjs'

const SHA = /^[0-9a-f]{40}$/
const APP = /^cli_[A-Za-z0-9]{8,128}$/
const TENANT = /^[A-Za-z0-9_-]{3,128}$/
const ID = /^[a-z][a-z0-9_-]{0,63}$/
const OPERATION = /^[a-z0-9][a-z0-9-]{5,95}$/

function object(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) {
    throw new Error(`${label} has missing or unexpected fields`)
  }
}

function nonempty(value, label, max = 256) {
  if (typeof value !== 'string' || value !== value.trim() || !value || value.length > max || /[\x00-\x1f]/.test(value)) {
    throw new Error(`${label} is invalid`)
  }
  return value
}

export function validateReview(value, expectedSha, { allowDraft = false } = {}) {
  object(value, ['schemaVersion', 'expectedSha', 'descriptor', 'operationId', 'nginxSite', 'publicOrigin',
    'orgAlias', 'tenant', 'seal', 'expenses'], 'protected review plan')
  if (value.schemaVersion !== 1 || value.expectedSha !== expectedSha || !SHA.test(expectedSha)) {
    throw new Error('protected review SHA differs')
  }
  if (!OPERATION.test(value.operationId)) throw new Error('invalid operation id')
  if (value.nginxSite !== '/etc/nginx/sites-available/formdesk') throw new Error('Nginx site differs from reviewed production path')
  if (!/^https:\/\/[0-9.]+(?::443)?$/.test(value.publicOrigin) ||
      isIP(new URL(value.publicOrigin).hostname) !== 4) throw new Error('reviewed HTTPS IP origin is required')
  if (!/^[a-z][a-z0-9-]{1,63}$/.test(value.orgAlias)) throw new Error('invalid organization alias')
  object(value.tenant, ['appId', 'tenantKey', 'tenantName'], 'tenant')
  if (!APP.test(value.tenant.appId) || !TENANT.test(value.tenant.tenantKey)) throw new Error('canonical App or tenant key is invalid')
  nonempty(value.tenant.tenantName, 'tenant name', 128)
  object(value.seal, ['connectionId'], 'Seal target')
  object(value.expenses, ['connectionId', 'canonicalProbeInstanceCode', 'canonicalProbeUserId'], 'Expenses target')
  if (!ID.test(value.seal.connectionId) || !ID.test(value.expenses.connectionId)) throw new Error('connection id is invalid')
  nonempty(value.expenses.canonicalProbeInstanceCode, 'Expenses canonical probe instance', 128)
  nonempty(value.expenses.canonicalProbeUserId, 'Expenses canonical probe user', 128)
  if (value.descriptor === null && allowDraft) return value
  object(value.descriptor, ['schemaVersion', 'expectedSha', 'initialStorageState', 'phases', 'digest'], 'pure descriptor')
  if (value.descriptor.expectedSha !== expectedSha || !/^[a-f0-9]{64}$/.test(value.descriptor.digest)) {
    throw new Error('pure descriptor SHA or digest differs')
  }
  return value
}

export function parseArgs(args) {
  const result = { confirm: false }
  for (let index = 0; index < args.length; index++) {
    const key = args[index]
    if (key === '--confirm-feishu-unification') {
      if (result.confirm) throw new Error('duplicate activation confirmation')
      result.confirm = true
    } else if (key === '--confirm-production-head' || key === '--plan') {
      const field = key === '--plan' ? 'planFile' : 'expectedSha'
      if (result[field] || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`missing or duplicate ${key}`)
      result[field] = args[++index]
    } else throw new Error(`unsupported option ${key}`)
  }
  if (!SHA.test(result.expectedSha ?? '') || !result.planFile || !path.isAbsolute(result.planFile)) {
    throw new Error('Usage: feishu-unification-linux.mjs --confirm-production-head <full-SHA> --plan <root-owned-0600-JSON> [--confirm-feishu-unification]')
  }
  return result
}

export async function main(args = process.argv.slice(2), dependencies = {}) {
  const flags = parseArgs(args)
  if (process.getuid?.() !== 0) throw new Error('host activation must run as root')
  if (path.normalize(flags.planFile) !== flags.planFile) throw new Error('plan path is not normalized')
  assertPrivateRegularFile(flags.planFile)
  const review = validateReview(JSON.parse(readFileSync(flags.planFile, 'utf8')), flags.expectedSha,
    { allowDraft: !flags.confirm })
  const snapshot = await (dependencies.attest ?? attestLinuxSnapshot)()
  const plan = planFeishuUnification({ expectedSha: flags.expectedSha, snapshot })
  preflightLegacyTenantMetadata(review)
  if (!flags.confirm) {
    if (review.descriptor) assertLockedSnapshot(review.descriptor, snapshot)
    return { dryRun: true, sha: flags.expectedSha, digest: plan.digest,
      storageState: plan.initialStorageState, phaseCount: plan.phases.length,
      ...(review.descriptor === null ? { proposedDescriptor: plan } : {}) }
  }
  assertLockedSnapshot(review.descriptor, snapshot)
  const adapter = (dependencies.adapterFactory ?? createLinuxFeishuAdapter)({ review })
  const result = await runFeishuUnification(plan, adapter)
  return { dryRun: false, ...result }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await main())) }
  catch (error) {
    console.error(`Feishu unification stopped: ${error instanceof Error ? error.message : 'unknown error'}`)
    process.exitCode = 1
  }
}
