import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { createAppBuildPlan } from './app-release-build.mjs'

const manifest = JSON.parse(await readFile('trada/foundation/shared/src/app-manifest.json', 'utf8'))

test('installs and builds only selected app surfaces and their local workspace dependencies', () => {
  const plan = createAppBuildPlan(manifest, ['formdesk'], ['expenses'])
  assert.deepEqual(plan.frontendApps, [{ key: 'formdesk', workspace: 'frontend/apps/formdesk', surface: 'frontend' }])
  assert.deepEqual(plan.backendApps, [{ key: 'expenses', workspace: 'backend/apps/expenses', surface: 'backend' }])
  assert.deepEqual(plan.installWorkspaces, [
    'packages/formdesk-domain', 'trada/foundation/shared', 'trada/design-system', 'frontend/apps/formdesk',
    'trada/foundation/contracts', 'trada/foundation/backend-kit', 'packages/document-text', 'packages/feishu-identity', 'backend/apps/expenses',
  ])
  assert.deepEqual(plan.packageBuilds, [
    'packages/formdesk-domain', 'trada/foundation/shared', 'trada/design-system', 'trada/foundation/contracts', 'trada/foundation/backend-kit', 'packages/document-text', 'packages/feishu-identity',
  ])
  assert.deepEqual(plan.installArgs.slice(0, 7), ['ci', '--include=dev', '--include-workspace-root=false', '--prefer-offline', '--no-audit', '--no-fund', '--workspace'])
  assert.equal(plan.installArgs.includes('./backend/apps/stoka'), false)
  assert.equal(plan.installArgs.includes('./frontend/apps/expenses'), false)
})

test('backend-only release does not install or build the UI workspace', () => {
  const plan = createAppBuildPlan(manifest, [], ['stoka', 'richer'])
  assert.deepEqual(plan.appBuilds, [
    { key: 'stoka', workspace: 'backend/apps/stoka', surface: 'backend' },
    { key: 'richer', workspace: 'backend/apps/richer', surface: 'backend' },
  ])
  assert.equal(plan.installWorkspaces.includes('trada/design-system'), false)
  assert.equal(plan.appBuilds.some((app) => app.surface === 'frontend'), false)
  assert.equal(plan.installWorkspaces.includes('packages/feishu-identity'), false)
})

test('Seal and Expenses build their declared identity dependency before their API workspaces', () => {
  const plan = createAppBuildPlan(manifest, [], ['seal', 'expenses'])
  assert.equal(plan.installWorkspaces.filter((workspace) => workspace === 'packages/feishu-identity').length, 1)
  assert.ok(plan.installWorkspaces.indexOf('packages/feishu-identity') < plan.installWorkspaces.indexOf('backend/apps/seal'))
  assert.ok(plan.installWorkspaces.indexOf('packages/feishu-identity') < plan.installWorkspaces.indexOf('backend/apps/expenses'))
  assert.ok(plan.packageBuilds.includes('packages/feishu-identity'))
  assert.equal(plan.installWorkspaces.includes('trada/design-system'), false)
})

test('ButterCheck scoped build includes its document extraction dependency without unrelated Apps', () => {
  const plan = createAppBuildPlan(manifest, ['buttercheck'], ['buttercheck'])
  assert.deepEqual(plan.frontendApps, [{ key: 'buttercheck', workspace: 'frontend/apps/buttercheck', surface: 'frontend' }])
  assert.deepEqual(plan.backendApps, [{ key: 'buttercheck', workspace: 'backend/apps/buttercheck', surface: 'backend' }])
  assert.equal(plan.installWorkspaces.includes('packages/document-text'), true)
  assert.equal(plan.installWorkspaces.includes('backend/apps/expenses'), false)
})

test('allows PassAuth only as a frontend and rejects it as a backend', () => {
  const plan = createAppBuildPlan(manifest, ['passauth'], [])
  assert.deepEqual(plan.frontendApps, [{ key: 'passauth', workspace: 'frontend/apps/platform', surface: 'frontend' }])
  assert.equal(plan.backendApps.length, 0)
  assert.equal(plan.installWorkspaces.includes('frontend/apps/platform'), true)
  assert.throws(() => createAppBuildPlan(manifest, [], ['passauth']), /App release build/)
})

test('rejects empty, duplicate, and unknown app selections', () => {
  for (const [frontend, backend] of [
    [[], []],
    [['expenses', 'expenses'], []],
    [[], ['unknown']],
  ]) assert.throws(() => createAppBuildPlan(manifest, frontend, backend), /App release build/)
})
