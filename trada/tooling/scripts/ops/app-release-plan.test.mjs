import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { planAppRelease } from './app-release-plan.mjs'

const manifest = JSON.parse(await readFile('trada/foundation/shared/src/app-manifest.json', 'utf8'))
const sha = (letter) => `${'100644'}:${letter.repeat(40)}`
const inventory = (files = {}) => ({
  schemaVersion: 1,
  commit: 'a'.repeat(40),
  files,
  nginxHash: `sha256:${'f'.repeat(64)}`,
})
const changed = (...paths) => [inventory(Object.fromEntries(paths.map((path) => [path, sha('1')]))), inventory(Object.fromEntries(paths.map((path) => [path, sha('2')])))]

test('business backend runtime source selects only its backend surface', () => {
  const [baseline, candidate] = changed('backend/apps/expenses/server/rules/ruleService.ts')
  assert.deepEqual(planAppRelease(baseline, candidate, manifest), {
    mode: 'app', apps: ['expenses'], frontendApps: [], backendApps: ['expenses'], reasons: ['business-backend-source'],
  })
})

test('Folio ordinary backend updates are scoped but SQLite startup stays full', () => {
  const [baseline, candidate] = changed('backend/apps/folio/server/domain/fieldReconciliation.ts')
  assert.deepEqual(planAppRelease(baseline, candidate, manifest), {
    mode: 'app', apps: ['folio'], frontendApps: [], backendApps: ['folio'], reasons: ['business-backend-source'],
  })
  const [startup, changedStartup] = changed('backend/apps/folio/server/repository.ts')
  assert.equal(planAppRelease(startup, changedStartup, manifest).mode, 'full')
})

test('combines changed business frontend and backend apps in manifest order', () => {
  const [baseline, candidate] = changed(
    'frontend/apps/richer/src/App.tsx',
    'backend/apps/expenses/server/rules/ruleService.ts',
    'backend/apps/stoka/server/modules/inventory/inventoryService.ts',
  )
  assert.deepEqual(planAppRelease(baseline, candidate, manifest), {
    mode: 'app', apps: ['stoka', 'expenses', 'richer'], frontendApps: ['richer'], backendApps: ['stoka', 'expenses'],
    reasons: ['business-backend-source', 'business-frontend-source'],
  })
})

test('keeps the established frontend plan for frontend-only candidates', () => {
  const [baseline, candidate] = changed('frontend/apps/expenses/src/App.tsx')
  assert.deepEqual(planAppRelease(baseline, candidate, manifest), {
    mode: 'frontend', apps: ['expenses'], reasons: ['business-frontend-source'],
  })
})

test('allows backend tests only when an eligible runtime source also selects that app', () => {
  const [baseline, candidate] = changed(
    'backend/apps/expenses/server/rules/ruleService.ts',
    'backend/apps/expenses/server/rules/ruleService.test.ts',
  )
  assert.equal(planAppRelease(baseline, candidate, manifest).mode, 'app')
  const [testBase, testCandidate] = changed('backend/apps/expenses/server/rules/ruleService.test.ts')
  assert.equal(planAppRelease(testBase, testCandidate, manifest).mode, 'full')
})

test('fails closed for database/startup schema paths, packages, containers and unknown files', () => {
  for (const sourcePath of [
    'backend/apps/formdesk/server/repository.ts',
    'backend/apps/seal/server/repository.ts',
    'backend/apps/expenses/server/repository.ts',
    'backend/apps/expenses/server/db/schema.ts',
    'backend/apps/stoka/server/db/migrate.ts',
    'backend/apps/expenses/server/scripts/recalculate.ts',
    'backend/apps/expenses/server/scripts/recalculate.test.ts',
    'backend/apps/richer/drizzle/0001_init.sql',
    'backend/apps/richer/Dockerfile',
    'backend/apps/expenses/package.json',
    'trada/foundation/shared/src/app-manifest.json',
  ]) {
    const [baseline, candidate] = changed(sourcePath)
    assert.equal(planAppRelease(baseline, candidate, manifest).mode, 'full', sourcePath)
  }
})

test('shared UI with a business backend is full, and PassAuth remains full', () => {
  for (const paths of [
    ['trada/design-system/src/Button.tsx', 'backend/apps/expenses/server/rules/ruleService.ts'],
    ['backend/apps/platform/server/createApp.ts'],
  ]) {
    const [baseline, candidate] = changed(...paths)
    assert.equal(planAppRelease(baseline, candidate, manifest).mode, 'full')
  }
})

test('ordinary documentation may accompany an eligible backend release', () => {
  const [baseline, candidate] = changed('backend/apps/expenses/server/rules/ruleService.ts', 'docs/user/expenses.md')
  assert.equal(planAppRelease(baseline, candidate, manifest).mode, 'app')
})

test('canonical public docs preserve scoped releases but operational and unknown paths remain full', () => {
  for (const [doc, mode] of [
    ['trada/docs/development/runtime-contracts.md', 'app'],
    ['trada/docs/ops/scoped-release.md', 'full'],
    ['trada/unknown-runtime.mjs', 'full'],
    ['packages/shared/src/removed.ts', 'full'],
  ]) {
    const [baseline, candidate] = changed('backend/apps/expenses/server/rules/ruleService.ts', doc)
    assert.equal(planAppRelease(baseline, candidate, manifest).mode, mode, doc)
  }
})
