import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  APP_OWNED_PACKAGES,
  FRONTEND_PRODUCT_INTEGRATIONS,
  SCOPED_SHARED_MODULES,
  isSharedMigrationOrSchemaPath,
} from './path-ownership.mjs'
import { classifyChanges } from './ops/deploy-plan.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

test('path-ownership stays aligned with releaseVersionPolicy.json', async () => {
  const policy = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/releaseVersionPolicy.json'), 'utf8'))

  for (const pkg of APP_OWNED_PACKAGES) {
    const key = `${pkg.root}/`
    assert.ok(Array.isArray(policy.sharedPaths[key]), `releaseVersionPolicy.json missing sharedPaths["${key}"]`)
    const expectedApps = [...new Set([...pkg.frontendApps, ...pkg.backendApps])].sort()
    assert.deepEqual([...policy.sharedPaths[key]].sort(), expectedApps, `sharedPaths["${key}"] mismatch`)
  }

  for (const integration of FRONTEND_PRODUCT_INTEGRATIONS) {
    const policyKey = integration.kind === 'dir' ? `${integration.path}/` : integration.path
    if (integration.scope === 'all-frontends') {
      assert.ok(policy.allAppsPaths.includes(policyKey), `releaseVersionPolicy.json missing allAppsPaths entry "${policyKey}"`)
    } else {
      assert.ok(Array.isArray(policy.sharedPaths[policyKey]), `releaseVersionPolicy.json missing sharedPaths["${policyKey}"]`)
      assert.deepEqual([...policy.sharedPaths[policyKey]].sort(), [...integration.frontendApps].sort())
    }
  }

  for (const mod of SCOPED_SHARED_MODULES) {
    if (mod.scope === 'all-frontends') continue
    const policyKey = mod.kind === 'dir' ? `${mod.path}/` : mod.path
    assert.ok(Array.isArray(policy.sharedPaths[policyKey]), `releaseVersionPolicy.json missing sharedPaths["${policyKey}"]`)
  }
})

test('verify.mjs maps frontend integrations, docs/ops contracts, config-presets and host-maintenance tests', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'trada-ownership-verify-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const git = path.join(dir, 'git')
  await writeFile(git, '#!/bin/sh\nif [ "$1" = diff ]; then printf "%s\\0" "$DIFF_FILE"; fi\n')
  await chmod(git, 0o755)
  const cli = path.join(repoRoot, 'trada/tooling/scripts/verify.mjs')
  const plan = (diff) => {
    const result = spawnSync(process.execPath, [cli, '--base', 'fixture', '--json'], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, DIFF_FILE: diff },
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }

  const folioCatalogPlan = plan('frontend/integrations/folioCatalog/api.ts')
  assert.equal(folioCatalogPlan.scope, 'affected')
  assert.deepEqual(folioCatalogPlan.unmapped, [])
  for (const ws of ['frontend/apps/folio', 'frontend/apps/formdesk', 'frontend/apps/richer', 'frontend/apps/stoka', 'frontend/apps/label', 'frontend/apps/seal']) {
    assert.ok(folioCatalogPlan.workspaces.includes(ws), `expected ${ws} in folioCatalog plan`)
  }
  assert.ok(!folioCatalogPlan.workspaces.includes('frontend/apps/calculator'))
  assert.ok(folioCatalogPlan.commands.length > 0)

  const passAuthSessionPlan = plan('frontend/integrations/passAuthSession.ts')
  assert.equal(passAuthSessionPlan.scope, 'affected')
  assert.deepEqual(passAuthSessionPlan.unmapped, [])
  assert.ok(passAuthSessionPlan.workspaces.includes('frontend/apps/platform'))
  assert.ok(passAuthSessionPlan.workspaces.includes('frontend/apps/folio'))

  const docsOpsTestPlan = plan('docs/ops/nginx-trada-dual-app.test.mjs')
  assert.equal(docsOpsTestPlan.scope, 'affected')
  assert.ok(docsOpsTestPlan.commands.some((cmd) => cmd.includes('docs/ops/nginx-trada-dual-app.test.mjs')))

  const docsOpsConfPlan = plan('docs/ops/nginx-trada-dual-app.conf')
  assert.equal(docsOpsConfPlan.scope, 'affected')
  assert.ok(docsOpsConfPlan.commands.some((cmd) => cmd.includes('docs/ops/nginx-trada-dual-app.test.mjs')))

  const presetPlan = plan('trada/tooling/config-presets/vite.ts')
  assert.equal(presetPlan.scope, 'affected')
  assert.ok(presetPlan.commands.some((cmd) => cmd.includes('test:tooling')))

  const pyPlan = plan('trada/tooling/host-maintenance/backup-health.py')
  assert.equal(pyPlan.scope, 'affected')
  assert.ok(pyPlan.commands.some((cmd) => cmd.includes('trada/tooling/host-maintenance/backup-health.test.py')))
})

test('deploy-plan.mjs maps folioCatalog, passAuthSession.ts and trada-core-db migrations accurately', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
  const runtimeApps = manifest.apps.filter((app) => app.runtimeEnabled)

  const folioCatalogResult = classifyChanges({ apps: runtimeApps, globalChangedPaths: ['frontend/integrations/folioCatalog/api.ts'] })
  assert.equal(folioCatalogResult.mode, 'frontend')
  assert.deepEqual([...folioCatalogResult.apps].sort(), ['folio', 'formdesk', 'label', 'pacta', 'richer', 'seal', 'stoka'])
  assert.ok(!folioCatalogResult.reasons.includes('unknown-path-changed'))

  const passAuthSessionResult = classifyChanges({ apps: runtimeApps, globalChangedPaths: ['frontend/integrations/passAuthSession.ts'] })
  assert.equal(passAuthSessionResult.mode, 'frontend')
  assert.equal(passAuthSessionResult.apps.length, runtimeApps.length)
  assert.ok(!passAuthSessionResult.reasons.includes('unknown-path-changed'))

  for (const migrationPath of [
    'packages/trada-core-db/src/schema.ts',
    'packages/trada-core-db/src/sequences.ts',
    'packages/trada-core-db/src/signingAssets.ts',
    'packages/trada-core-db/src/originalContractNumberMerge.ts',
    'packages/trada-core-db/src/orderDeletion.ts',
    'packages/trada-core-db/src/folioRoleMigration.ts',
    'packages/trada-core-db/src/businessCostsMigration.ts',
    'packages/trada-core-db/src/futureCustomMigration.ts',
  ]) {
    assert.ok(isSharedMigrationOrSchemaPath(migrationPath), `expected migration path: ${migrationPath}`)
  }
  assert.equal(isSharedMigrationOrSchemaPath('packages/trada-core-db/src/folioFields.ts'), null)
  const coreDbMigrationResult = classifyChanges({ apps: runtimeApps, globalChangedPaths: ['packages/trada-core-db/src/schema.ts'] })
  assert.equal(coreDbMigrationResult.mode, 'app')
  assert.equal(coreDbMigrationResult.requiresConfirmation, true)
  assert.ok(coreDbMigrationResult.riskyPaths.includes('packages/trada-core-db/src/schema.ts'))
  assert.deepEqual([...coreDbMigrationResult.apps].sort(), ['folio', 'formdesk', 'pacta', 'richer', 'seal', 'stoka'])
})

test('SCOPED_SHARED_MODULES resolves real runtime imports dynamically and never includes PassAuth backend runtime consumers', async () => {
  for (const entry of SCOPED_SHARED_MODULES) {
    assert.ok(existsSync(path.join(repoRoot, entry.path)), `missing scoped shared module: ${entry.path}`)
    assert.ok(!entry.backendApps.includes('passauth'), `PassAuth backend must not be in SCOPED_SHARED_MODULES: ${entry.path}`)
  }
  const passauthReq = SCOPED_SHARED_MODULES.find((entry) => entry.path === 'trada/foundation/backend-kit/src/passauthRequest.ts')
  assert.ok(passauthReq?.backendApps.includes('pacta'), 'dynamic AST resolution should include pacta for passauthRequest.ts')
})

test('scoped @trada/ui and @trada/core-db modules narrow verify.mjs, deploy-plan.mjs, and release version classification', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'trada-scoped-submodules-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const git = path.join(dir, 'git')
  await writeFile(git, '#!/bin/sh\nif [ "$1" = diff ]; then printf "%s\\0" "$DIFF_FILE"; fi\n')
  await chmod(git, 0o755)
  const cli = path.join(repoRoot, 'trada/tooling/scripts/verify.mjs')
  const runVerifyPlan = (diff) => {
    const result = spawnSync(process.execPath, [cli, '--base', 'fixture', '--json'], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, DIFF_FILE: diff },
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }

  const deletionUiPlan = runVerifyPlan('trada/design-system/src/deletionNotices.tsx')
  assert.deepEqual(deletionUiPlan.workspaces, ['frontend/apps/folio', 'frontend/apps/richer', 'trada/design-system'])

  const contractEditorPlan = runVerifyPlan('packages/trada-core-db/src/contractEditor.ts')
  assert.deepEqual(contractEditorPlan.workspaces, ['backend/apps/folio', 'backend/apps/pacta', 'backend/apps/richer', 'packages/trada-core-db'])

  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
  const runtimeApps = manifest.apps.filter((app) => app.runtimeEnabled)

  const uiRelease = classifyChanges({ apps: runtimeApps, globalChangedPaths: ['trada/design-system/src/deletionNotices.tsx'] })
  assert.equal(uiRelease.mode, 'frontend')
  assert.equal(uiRelease.apps.length, runtimeApps.length)

  const tableRelease = classifyChanges({ apps: runtimeApps, globalChangedPaths: ['trada/design-system/src/table/DataTable.tsx'] })
  assert.equal(tableRelease.mode, 'frontend')
  assert.equal(tableRelease.apps.length, runtimeApps.length)

  const coreDbRelease = classifyChanges({ apps: runtimeApps, globalChangedPaths: ['packages/trada-core-db/src/contractEditor.ts'] })
  assert.equal(coreDbRelease.mode, 'app')
  assert.deepEqual([...coreDbRelease.backendApps].sort(), ['folio', 'formdesk', 'pacta', 'richer', 'seal', 'stoka'])

  const { classifyReleasePaths } = await import('./release/resolve-release-metadata.mjs')
  const policy = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/releaseVersionPolicy.json'), 'utf8'))
  const apps = manifest.apps.filter((app) => app.runtimeEnabled)
  assert.deepEqual(classifyReleasePaths(['trada/design-system/src/deletionNotices.tsx'], { apps, policy }).sort(), ['folio', 'richer'])
  assert.deepEqual(classifyReleasePaths(['packages/trada-core-db/src/contractEditor.ts'], { apps, policy }).sort(), ['folio', 'pacta', 'richer'])
  assert.deepEqual(classifyReleasePaths(['trada/foundation/contracts/src/stoka.ts'], { apps, policy }), [])
})
