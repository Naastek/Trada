import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { planAppRelease } from './app-release-plan.mjs'
import { createPrimaryReviewedReceipt, createReviewedReceipt, validateReviewedReceipt } from './reviewed-full-receipt.mjs'
import { suggestDeployCommand } from './deploy-preflight.mjs'

const manifest = JSON.parse(readFileSync('trada/foundation/shared/src/app-manifest.json', 'utf8'))
const runtime = 'backend/apps/folio/server/primaryRuntime.ts'
const env = 'backend/apps/folio/.env.example'
const size = 'trada/tooling/file-size-baseline.json'
const blob = n => `100644:${n.repeat(40)}`
const inventory = files => ({ schemaVersion: 1, commit: 'a'.repeat(40), files, nginxHash: `sha256:${'f'.repeat(64)}` })
const changed = (...paths) => [inventory(Object.fromEntries(paths.map(path => [path, blob('1')]))), { ...inventory(Object.fromEntries(paths.map(path => [path, blob('2')]))), commit: 'b'.repeat(40) }]
const review = { reviewedPrimaryFull: true, reviewedNonruntimePaths: [env, size] }

test('primary receipt binds its exact purpose and only the two approved non-runtime inputs', () => {
  const [base, candidate] = changed(runtime, env, size)
  const receipt = createPrimaryReviewedReceipt('c'.repeat(40), base, candidate, [env, size])
  assert.equal(receipt.schemaVersion, 2)
  assert.equal(receipt.purpose, 'folio-primary')
  assert.deepEqual(validateReviewedReceipt(receipt, 'c'.repeat(40), base, candidate), [env, size])
  assert.throws(() => createReviewedReceipt('c'.repeat(40), base, candidate, [env]))
  assert.throws(() => createPrimaryReviewedReceipt('c'.repeat(40), base, candidate, ['unowned/run.js']))
  assert.throws(() => createPrimaryReviewedReceipt('c'.repeat(40), base, candidate, ['packages/feishu-identity/README.md']))
  for (const altered of [{ ...receipt, purpose: 'other' }, { ...receipt, schemaVersion: 1 }, { ...receipt, inputs: [{ ...receipt.inputs[0], after: blob('3') }, receipt.inputs[1]] }]) {
    assert.throws(() => validateReviewedReceipt(altered, 'c'.repeat(40), base, candidate))
  }
  assert.throws(() => validateReviewedReceipt(receipt, 'd'.repeat(40), base, candidate))
  const omitted = validateReviewedReceipt({ ...receipt, inputs: [] }, 'c'.repeat(40), base, candidate)
  assert.equal(planAppRelease(base, candidate, manifest, { reviewedPrimaryFull: true, reviewedNonruntimePaths: omitted }).mode, 'blocked')
})

test('primary full admission is explicit and does not grant PassAuth or unrelated input exceptions', () => {
  const pair = changed(runtime, env, size)
  assert.equal(planAppRelease(...pair, manifest).mode, 'blocked')
  assert.equal(planAppRelease(...pair, manifest, { reviewedPassauthFull: true, reviewedNonruntimePaths: [env, size] }).mode, 'blocked')
  const plan = planAppRelease(...pair, manifest, review)
  assert.equal(plan.mode, 'full')
  assert.ok(plan.reasons.includes('folio-primary-reviewed-cutover'))
  for (const [path, reason] of [
    ['unknown/config.json', 'unknown-path-changed'],
    ['backend/apps/stoka/server/db/migrate.ts', 'migration-review-required'],
    ['trada/foundation/shared/src/app-manifest.json', 'shared-runtime-changed'],
    ['backend/apps/platform/server/feishuIdentityRoutes.ts', 'passauth-backend-changed'],
  ]) assert.ok(planAppRelease(...changed(runtime, env, size, path), manifest, review).reasons.includes(reason), path)
  assert.ok(planAppRelease(...changed('backend/apps/richer/server/businessRepository.ts'), manifest, review).reasons.includes('folio-primary-runtime-missing'))
})

test('a subsequent primary release can retain an unchanged primary runtime', () => {
  const [base, candidate] = changed('backend/apps/richer/server/businessRepository.ts')
  base.files[runtime] = candidate.files[runtime] = blob('3')
  assert.equal(planAppRelease(base, candidate, manifest, { reviewedPrimaryFull: true }).mode, 'full')
})

test('primary keeps tooling as a separate first step and emits the primary launcher command', () => {
  const pair = changed(runtime, env, size, 'trada/tooling/scripts/ops/deploy-preflight.mjs')
  const plan = planAppRelease(...pair, manifest, review)
  assert.ok(plan.reasons.includes('deployment-tools-update-required'))
  const common = { production: { journal: { phase: 'active' } }, dirty: false, noteError: null, baseline: 'a'.repeat(40), head: 'b'.repeat(40), reviewedFull: '/private/tmp/primary-review.json', reviewedPrimaryFull: true }
  assert.match(suggestDeployCommand({ ...common, plan }).command, /--tools-only$/)
  assert.equal(suggestDeployCommand({ ...common, production: {}, plan: { mode: 'full', apps: ['folio'], reasons: [] } }).ready, false)
  assert.match(suggestDeployCommand({ ...common, plan: { mode: 'full', apps: ['folio'], reasons: [] } }).command, /--folio-primary --reviewed-full \/private\/tmp\/primary-review\.json$/)
})

test('the primary receipt CLI rejects offline preparation before any write', () => {
  const result = spawnSync(process.execPath, ['trada/tooling/scripts/ops/deploy-preflight.mjs', 'plan', '--prepare-primary-full', '/private/tmp/primary-not-written.json', '--offline'], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /online production plan/)
})

test('the real launcher requires a primary receipt and rejects PassAuth receipts before contacting a server',()=>{
 const root=mkdtempSync(join(tmpdir(),'primary-launcher-'))
 try {
  const receipt=join(root,'review.json')
  const args=['trada/tooling/scripts/ops/deploy-production.sh','--confirm-production-head','0'.repeat(40),'--folio-primary']
  const missing=spawnSync('bash',args,{encoding:'utf8'});assert.equal(missing.status,2);assert.match(missing.stderr,/requires its reviewed full receipt/)
  writeFileSync(receipt,JSON.stringify({schemaVersion:1}))
  const wrong=spawnSync('bash',[...args,'--reviewed-full',receipt],{encoding:'utf8'});assert.equal(wrong.status,2);assert.match(wrong.stderr,/purpose mismatch/)
  writeFileSync(receipt,JSON.stringify({schemaVersion:2,purpose:'folio-primary'}))
  const accepted=spawnSync('bash',[...args,'--reviewed-full',receipt],{encoding:'utf8'});assert.equal(accepted.status,2);assert.match(accepted.stderr,/does not match the current HEAD/)
 }finally{rmSync(root,{recursive:true,force:true})}
})
