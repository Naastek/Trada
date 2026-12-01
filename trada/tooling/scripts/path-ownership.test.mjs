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
import { planAppRelease } from './ops/app-release-plan.mjs'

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
    const expectedApps = [...new Set([...mod.frontendApps, ...mod.backendApps])].sort()
    assert.deepEqual([...policy.sharedPaths[policyKey]].sort(), expectedApps, `sharedPaths["${policyKey}"] mismatch`)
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

  const docsOpsTestPlan = plan('docs/ops/postgres-logging.test.mjs')
  assert.equal(docsOpsTestPlan.scope, 'affected')
  assert.ok(docsOpsTestPlan.commands.some((cmd) => cmd.includes('docs/ops/postgres-logging.test.mjs')))

  const docsOpsOverridePlan = plan('docs/ops/postgres-logging.override.yml')
  assert.equal(docsOpsOverridePlan.scope, 'affected')
  assert.ok(docsOpsOverridePlan.commands.some((cmd) => cmd.includes('docs/ops/postgres-logging.test.mjs')))

  const presetPlan = plan('trada/tooling/config-presets/vite.ts')
  assert.equal(presetPlan.scope, 'affected')
  assert.ok(presetPlan.commands.some((cmd) => cmd.includes('test:tooling')))

  const pyPlan = plan('trada/tooling/host-maintenance/backup-health.py')
  assert.equal(pyPlan.scope, 'affected')
  assert.ok(pyPlan.commands.some((cmd) => cmd.includes('trada/tooling/host-maintenance/backup-health.test.py')))
})

test('app-release-plan.mjs maps folioCatalog, passAuthSession.ts and trada-core-db migrations accurately', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
  const base = {
    schemaVersion: 1,
    commit: 'a'.repeat(40),
    nginxHash: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
    files: { 'README.md': `100644:${'a'.repeat(40)}` },
  }
  const makeCandidate = (file) => ({
    ...base,
    commit: 'b'.repeat(40),
    files: { ...base.files, [file]: `100644:${'b'.repeat(40)}` },
  })

  const folioCatalogResult = planAppRelease(base, makeCandidate('frontend/integrations/folioCatalog/api.ts'), manifest)
  assert.equal(folioCatalogResult.mode, 'frontend')
  assert.deepEqual([...folioCatalogResult.apps].sort(), ['folio', 'formdesk', 'label', 'pacta', 'richer', 'seal', 'stoka'])
  assert.ok(!folioCatalogResult.reasons.includes('unknown-path-changed'))

  const passAuthSessionResult = planAppRelease(base, makeCandidate('frontend/integrations/passAuthSession.ts'), manifest)
  assert.equal(passAuthSessionResult.mode, 'frontend')
  assert.equal(passAuthSessionResult.apps.length, manifest.apps.filter((app) => app.runtimeEnabled).length)
  assert.ok(!passAuthSessionResult.reasons.includes('unknown-path-changed'))

  for (const migrationPath of [
    'packages/trada-core-db/src/schema.ts',
    'packages/trada-core-db/src/migration.ts',
    'packages/trada-core-db/src/sequences.ts',
    'packages/trada-core-db/src/richerContractSimplification.ts',
    'packages/trada-core-db/src/formdeskConsolidation.ts',
    'packages/trada-core-db/src/signingAssets.ts',
    'packages/trada-core-db/scripts/migrate-core-db.mjs',
    'packages/trada-core-db/scripts/migrate-richer-1to1.mjs',
    'packages/trada-core-db/scripts/migrate-signing-assets.mjs',
    'packages/trada-core-db/scripts/consolidate-formdesk-to-folio.mjs',
  ]) {
    assert.ok(isSharedMigrationOrSchemaPath(migrationPath), `expected migration path: ${migrationPath}`)
  }
  const coreDbMigrationResult = planAppRelease(base, makeCandidate('packages/trada-core-db/src/schema.ts'), manifest)
  assert.equal(coreDbMigrationResult.mode, 'full')
  assert.equal(coreDbMigrationResult.requiresConfirmation, true)
  assert.ok(coreDbMigrationResult.reasons.includes('migration-review-required'))
  assert.deepEqual([...coreDbMigrationResult.apps].sort(), ['folio', 'formdesk', 'pacta', 'richer', 'seal', 'stoka'])
})

test('SCOPED_SHARED_MODULES stays aligned with real runtime imports and never includes PassAuth backend runtime consumers', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
  const frontendKeyByWorkspace = new Map(manifest.apps.filter((app) => app.runtimeEnabled).map((app) => [app.frontend.workspace, app.key]))
  const backendKeyByWorkspace = new Map(manifest.apps.filter((app) => app.runtimeEnabled).map((app) => [app.backend.workspace, app.key]))
  const allFrontendKeys = new Set(frontendKeyByWorkspace.values())

  const walkSource = (dir, out = []) => {
    const absolute = path.join(repoRoot, dir)
    if (!existsSync(absolute)) return out
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      if (['node_modules', 'dist', 'dist-server', 'test', 'tests', '__tests__'].includes(entry.name)) continue
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) walkSource(rel, out)
      else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) out.push(rel)
    }
    return out
  }

  const runtimeImportsBySpecifier = new Map()
  const addImport = (specifier, layer, appKeys) => {
    if (!runtimeImportsBySpecifier.has(specifier)) runtimeImportsBySpecifier.set(specifier, { frontend: new Set(), backend: new Set() })
    for (const key of appKeys) runtimeImportsBySpecifier.get(specifier)[layer].add(key)
  }
  const scanFile = (rel, layer, appKeys) => {
    const sf = ts.createSourceFile(rel, readFileSync(path.join(repoRoot, rel), 'utf8'), ts.ScriptTarget.Latest, true)
    for (const statement of sf.statements) {
      if (!((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier))) continue
      const specifier = statement.moduleSpecifier.text
      if (!specifier.startsWith('@trada/')) continue
      let isTypeOnly = false
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause
        if (clause?.isTypeOnly) isTypeOnly = true
        else if (clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((el) => el.isTypeOnly)) isTypeOnly = true
      } else if (ts.isExportDeclaration(statement) && statement.isTypeOnly) {
        isTypeOnly = true
      }
      if (isTypeOnly) continue
      addImport(specifier, layer, appKeys)
    }
  }
  for (const rel of [...walkSource('frontend/apps'), ...walkSource('backend/apps')]) {
    const workspace = rel.split('/').slice(0, 3).join('/')
    const layer = rel.startsWith('frontend/apps/') ? 'frontend' : 'backend'
    const appKey = layer === 'frontend' ? frontendKeyByWorkspace.get(workspace) : backendKeyByWorkspace.get(workspace)
    if (appKey) scanFile(rel, layer, [appKey])
  }
  for (const integration of FRONTEND_PRODUCT_INTEGRATIONS) {
    const files = integration.kind === 'file' ? [integration.path] : walkSource(integration.path)
    const appKeys = integration.scope === 'all-frontends' ? [...allFrontendKeys] : integration.frontendApps
    for (const rel of files) scanFile(rel, 'frontend', appKeys)
  }

  for (const entry of SCOPED_SHARED_MODULES) {
    assert.ok(existsSync(path.join(repoRoot, entry.path)), `missing scoped shared module: ${entry.path}`)
    assert.ok(!entry.backendApps.includes('passauth'), `PassAuth backend must not be in SCOPED_SHARED_MODULES: ${entry.path}`)
    if (!entry.exportSubpath) continue
    const actual = runtimeImportsBySpecifier.get(entry.exportSubpath) ?? { frontend: new Set(), backend: new Set() }
    assert.ok(!actual.backend.has('passauth'), `PassAuth backend runtime-imports ${entry.exportSubpath}; remove ${entry.path} from SCOPED_SHARED_MODULES`)
    const declaredFrontends = entry.scope === 'all-frontends' ? allFrontendKeys : new Set(entry.frontendApps)
    const declaredBackends = new Set(entry.backendApps)
    assert.deepEqual(
      [...declaredFrontends].sort(),
      [...actual.frontend].sort(),
      `${entry.path} frontendApps must match actual runtime consumers without missing or surplus assignments`,
    )
    assert.deepEqual(
      [...declaredBackends].sort(),
      [...actual.backend].sort(),
      `${entry.path} backendApps must match actual runtime consumers without missing or surplus assignments`,
    )
  }
})

test('scoped @trada/ui and @trada/core-db modules narrow verify.mjs, app-release-plan.mjs, and release version classification', async (t) => {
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
  const base = {
    schemaVersion: 1,
    commit: 'a'.repeat(40),
    nginxHash: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
    files: { 'README.md': `100644:${'a'.repeat(40)}` },
  }
  const makeCandidate = (file) => ({
    ...base,
    commit: 'b'.repeat(40),
    files: { ...base.files, [file]: `100644:${'b'.repeat(40)}` },
  })

  const uiRelease = planAppRelease(base, makeCandidate('trada/design-system/src/deletionNotices.tsx'), manifest)
  assert.equal(uiRelease.mode, 'frontend')
  assert.deepEqual([...uiRelease.apps].sort(), ['folio', 'richer'])

  const tableRelease = planAppRelease(base, makeCandidate('trada/design-system/src/table/DataTable.tsx'), manifest)
  assert.equal(tableRelease.mode, 'frontend')
  assert.ok(!tableRelease.apps.includes('calculator'))
  assert.equal(tableRelease.apps.length, 10)

  const coreDbRelease = planAppRelease(base, makeCandidate('packages/trada-core-db/src/contractEditor.ts'), manifest)
  assert.equal(coreDbRelease.mode, 'app')
  assert.deepEqual([...coreDbRelease.backendApps].sort(), ['folio', 'pacta', 'richer'])
  assert.ok(!coreDbRelease.backendApps.includes('stoka'))
  assert.ok(!coreDbRelease.backendApps.includes('seal'))

  const { classifyReleasePaths } = await import('./release/resolve-release-metadata.mjs')
  const policy = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/releaseVersionPolicy.json'), 'utf8'))
  const apps = manifest.apps.filter((app) => app.runtimeEnabled)
  assert.deepEqual(classifyReleasePaths(['trada/design-system/src/deletionNotices.tsx'], { apps, policy }).sort(), ['folio', 'richer'])
  assert.deepEqual(classifyReleasePaths(['packages/trada-core-db/src/contractEditor.ts'], { apps, policy }).sort(), ['folio', 'pacta', 'richer'])
  assert.deepEqual(classifyReleasePaths(['trada/foundation/contracts/src/stoka.ts'], { apps, policy }), [])
})
