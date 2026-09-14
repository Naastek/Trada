import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

// Keep tooling-state regressions in the standard test:ops:app entrypoint.
import './tooling-release-state.test.mjs'

import { planAppRelease } from './app-release-plan.mjs'

const manifest = JSON.parse(await readFile('trada/foundation/shared/src/app-manifest.json', 'utf8'))
const runtimeApps = manifest.apps.filter((app) => app.runtimeEnabled).map((app) => app.key)
const sha = (letter) => `100644:${letter.repeat(40)}`
const inventory = (files = {}) => ({
  schemaVersion: 1,
  commit: 'a'.repeat(40),
  files,
  nginxHash: `sha256:${'f'.repeat(64)}`,
})
const changed = (...paths) => [inventory(Object.fromEntries(paths.map((path) => [path, sha('1')]))), inventory(Object.fromEntries(paths.map((path) => [path, sha('2')]))) ]

test('selects ordinary frontend sources for each of the eight runtime apps', () => {
  for (const app of runtimeApps) {
    const path = app === 'passauth' ? 'frontend/apps/platform/src/App.tsx' : `frontend/apps/${app}/src/App.tsx`
    const reason = app === 'passauth' ? 'passauth-frontend-source' : 'business-frontend-source'
    const [baseline, candidate] = changed(path)
    assert.deepEqual(planAppRelease(baseline, candidate, manifest), { mode: 'frontend', apps: [app], reasons: [reason] })
  }
})

test('shared UI selects all eight frontends and composes with changed business backends', () => {
  const [baseline, candidate] = changed(
    'trada/design-system/src/Button.tsx',
    'backend/apps/expenses/server/repository.ts',
    'backend/apps/stoka/server/index.ts',
  )
  assert.deepEqual(planAppRelease(baseline, candidate, manifest), {
    mode: 'app', apps: runtimeApps, frontendApps: runtimeApps, backendApps: ['stoka', 'expenses'],
    reasons: ['business-backend-source', 'shared-ui-frontend-source'],
  })
})

test('combines business frontend and backend surfaces in manifest order', () => {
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

test('ordinary business backend files, including repository and index, remain app-scoped for the schema guard to verify', () => {
  for (const app of runtimeApps.filter((app) => app !== 'passauth')) {
    const path = `backend/apps/${app}/server/${app === 'expenses' ? 'index' : 'repository'}.ts`
    const [baseline, candidate] = changed(path)
    assert.deepEqual(planAppRelease(baseline, candidate, manifest), {
      mode: 'app', apps: [app], frontendApps: [], backendApps: [app], reasons: ['business-backend-source'],
    })
  }
})

test('migration and seed paths stop for a migration review instead of choosing full automatically', () => {
  for (const [path, app] of [
    ['backend/apps/stoka/server/db/migrate.ts', 'stoka'],
    ['backend/apps/richer/drizzle/0001_init.sql', 'richer'],
    ['backend/apps/folio/server/seed/catalog.ts', 'folio'],
  ]) {
    const [baseline, candidate] = changed(path)
    assert.deepEqual(planAppRelease(baseline, candidate, manifest), { mode: 'blocked', apps: [app], reasons: ['migration-review-required'] })
  }
})

test('docs and tests alone produce noop, while release tooling has its own mode', () => {
  for (const path of [
    'docs/user/expenses.md',
    'trada/docs/ops/scoped-release.md',
    'frontend/apps/expenses/src/App.test.tsx',
    'backend/apps/expenses/server/rules/ruleService.test.ts',
  ]) {
    const [baseline, candidate] = changed(path)
    assert.deepEqual(planAppRelease(baseline, candidate, manifest), { mode: 'noop', apps: [], reasons: ['documentation-or-test-only-changes'] })
  }
  for (const toolPath of ['trada/tooling/scripts/ops/app-release-plan.mjs', 'scripts/release/resolve-release-metadata.mjs']) {
    const [toolBaseline, toolCandidate] = changed(toolPath)
    assert.deepEqual(planAppRelease(toolBaseline, toolCandidate, manifest), { mode: 'tooling', apps: [], reasons: ['deployment-tools-changed'] })
  }
})

test('mixed deployment tooling and business source requires an explicit tooling update release', () => {
  const [baseline, candidate] = changed('scripts/ops/app-release-plan.mjs', 'frontend/apps/expenses/src/App.tsx')
  assert.deepEqual(planAppRelease(baseline, candidate, manifest), {
    mode: 'blocked', apps: ['expenses'], reasons: ['deployment-tools-update-required'],
  })
})

test('selector assets and unsafe shared, configuration, auth, unknown, and symlink paths are blocked', () => {
  for (const [path, apps, reason] of [
    ['trada/design-system/src/styles/typography.css', runtimeApps, 'shared-ui-selector-typography-changed'],
    ['trada/foundation/shared/src/app-manifest.json', [], 'shared-runtime-changed'],
    ['package-lock.json', [], 'configuration-or-root-dependency-changed'],
    ['backend/apps/platform/server/createApp.ts', ['passauth'], 'passauth-backend-changed'],
    ['frontend/apps/expenses/index.html', [], 'unknown-path-changed'],
  ]) {
    const [baseline, candidate] = changed(path)
    assert.deepEqual(planAppRelease(baseline, candidate, manifest), { mode: 'blocked', apps, reasons: [reason] }, path)
  }
  const [baseline, candidate] = changed('frontend/apps/expenses/src/link.ts')
  candidate.files['frontend/apps/expenses/src/link.ts'] = `120000:${'2'.repeat(40)}`
  assert.deepEqual(planAppRelease(baseline, candidate, manifest), { mode: 'blocked', apps: [], reasons: ['changed-symbolic-link'] })
})
