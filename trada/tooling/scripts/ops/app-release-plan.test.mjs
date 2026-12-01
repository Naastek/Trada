import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { planAppRelease, isMigrationOrSeedPath } from './app-release-plan.mjs'
const manifest = JSON.parse(readFileSync('trada/foundation/shared/src/app-manifest.json'))
const inventory = files => ({schemaVersion:1,commit:'a'.repeat(40),nginxHash:`sha256:${'f'.repeat(64)}`,files})
const changed = (...paths) => [inventory(Object.fromEntries(paths.map(p=>[p,`100644:${'1'.repeat(40)}`]))),inventory(Object.fromEntries(paths.map(p=>[p,`100644:${'2'.repeat(40)}`])))]
const plan = (...paths) => planAppRelease(...changed(...paths),manifest)
test('ordinary App changes retain narrow surfaces',()=>{
  assert.equal(plan('frontend/apps/seal/src/App.tsx').mode,'frontend')
  const result=plan('backend/apps/seal/server/routes.ts')
  assert.equal(result.mode,'app'); assert.deepEqual(result.backendApps,['seal'])
})
test('shared runtime, root dependencies and PassAuth need no receipt or extra approval',()=>{
  for(const file of ['trada/foundation/backend-kit/src/index.ts','package-lock.json','backend/apps/platform/server/routes.ts','unknown/build-config.json']) {
    const result=plan(file); assert.equal(result.mode,'full',file); assert.equal(result.requiresConfirmation,undefined,file)
  }
})
test('shared UI remains frontend only, including fonts',()=>{
  assert.equal(plan('trada/design-system/src/Button.tsx').mode,'frontend')
  assert.notEqual(plan('trada/design-system/src/styles/typography.css').mode,'blocked')
})
test('migrations and seed require one confirmation, relocation does not',()=>{
  const file='backend/apps/stoka/drizzle/0002_add.sql'
  assert.equal(plan(file).requiresConfirmation,true)
  assert.equal(plan(file).mode,'full')
  const relocated=planAppRelease(...changed(file),manifest,{relocatedMigrationPaths:[file]})
  assert.equal(relocated.requiresConfirmation,undefined)
  assert.equal(isMigrationOrSeedPath('backend/apps/stoka/drizzle/meta/_journal.json',manifest.apps.find(a=>a.key==='stoka')),true)
})
test('removing the retired PassAuth cutover planner is an ordinary backend change', () => {
  const planner = 'backend/apps/platform/server/migration/requiredCutover.ts'
  const migration = 'backend/apps/platform/server/migration/upgrade.sql'
  const retainedPath = 'backend/apps/platform/server/index.ts'
  for (const file of [planner, migration]) {
    const [before, after] = changed(file, retainedPath)
    after.files[retainedPath] = before.files[retainedPath]
    delete after.files[file]
    const result = planAppRelease(before, after, manifest)
    assert.equal(result.mode, 'full')
    assert.deepEqual(result.apps, ['passauth'])
    assert.equal(result.requiresConfirmation, file === planner ? undefined : true)
  }
  assert.equal(plan(planner).requiresConfirmation, true)
})
test('documentation and tests do not deploy; mixed tools no longer require two releases',()=>{
  assert.equal(plan('docs/development.md').mode,'noop')
  assert.equal(plan('backend/apps/seal/server/routes.test.ts').mode,'noop')
  assert.equal(plan('trada/tooling/scripts/ops/deploy-app-remote.sh').mode,'tooling')
  assert.equal(plan('trada/tooling/scripts/ops/deploy-app-remote.sh','backend/apps/seal/server/routes.ts').mode,'app')
})
test('invalid inventories, symlinks and actual Nginx changes remain protected',()=>{
  assert.equal(planAppRelease({},inventory({}),manifest).mode,'blocked')
  const [before,after]=changed('unknown/link');after.files['unknown/link']=`120000:${'2'.repeat(40)}`
  assert.equal(planAppRelease(before,after,manifest).mode,'blocked')
  after.files={'README.md': `100644:${'2'.repeat(40)}`};before.files=after.files;after.nginxHash=`sha256:${'1'.repeat(64)}`
  assert.equal(planAppRelease(before,after,manifest).mode,'blocked')
  const verified = planAppRelease(before,after,manifest,{verifiedNginxAdditions:true})
  assert.equal(verified.mode,'full')
  assert.deepEqual(verified.reasons,['nginx-managed-locations-added'])
})

test('workspace compiler and bundler configuration use the scoped build executor',()=>{
 assert.deepEqual(plan('frontend/apps/seal/vite.config.ts').apps,['seal'])
 assert.equal(plan('frontend/apps/seal/vite.config.ts').mode,'frontend')
 assert.equal(plan('backend/apps/seal/tsconfig.json').mode,'app')
 assert.equal(plan('trada/tooling/config-presets/vite.mjs').mode,'full')
})

test('expanded shared frontend and contract modules route to scoped frontend or noop releases, including paired generated dist files', () => {
  for (const file of [
    'trada/foundation/shared/src/browserTransport.ts',
    'trada/foundation/shared/src/browserPreview.ts',
    'trada/foundation/shared/src/releaseVersions.ts',
  ]) {
    const result = plan(file)
    assert.equal(result.mode, 'frontend', file)
    assert.equal(result.apps.length, manifest.apps.filter((app) => app.runtimeEnabled).length, file)
    assert.ok(result.reasons.includes('shared-frontend-module-source'), file)
  }

  // Paired tracked dist/*.js and dist/*.d.ts companions change alongside their scoped src/*.ts.
  const pairedBrowserTransport = plan(
    'trada/foundation/shared/src/browserTransport.ts',
    'trada/foundation/shared/dist/browserTransport.js',
    'trada/foundation/shared/dist/browserTransport.d.ts',
  )
  assert.equal(pairedBrowserTransport.mode, 'frontend')
  assert.equal(pairedBrowserTransport.apps.length, manifest.apps.filter((app) => app.runtimeEnabled).length)

  const pairedNavState = plan(
    'trada/foundation/shared/src/navigationState.ts',
    'trada/foundation/shared/dist/navigationState.js',
    'trada/foundation/shared/dist/navigationState.d.ts',
  )
  assert.equal(pairedNavState.mode, 'frontend')
  assert.deepEqual(pairedNavState.apps, ['passauth', 'stoka', 'seal', 'expenses'])

  // Unexplained dist-only edits (without the corresponding scoped src/*.ts) stay gated as full.
  for (const distOnly of [
    'trada/foundation/shared/dist/browserTransport.js',
    'trada/foundation/shared/dist/navigationState.d.ts',
    'trada/foundation/shared/dist/moduleAccess.js',
  ]) {
    const result = plan(distOnly)
    assert.equal(result.mode, 'full', distOnly)
    assert.ok(result.reasons.includes('shared-runtime-changed'), distOnly)
  }

  // Type-only contract files have no runtime consumers: solo edits are noop, and pairing with
  // a frontend edit never triggers an unnecessary backend stop/backup/restart.
  for (const file of [
    'trada/foundation/contracts/src/platform.ts',
    'trada/foundation/contracts/src/passauth.ts',
    'trada/foundation/contracts/src/formdesk.ts',
    'trada/foundation/contracts/src/stoka.ts',
  ]) {
    const result = plan(file)
    assert.equal(result.mode, 'noop', file)
    assert.deepEqual(result.apps, [], file)
    assert.ok(result.reasons.includes('shared-contract-source'), file)
  }

  const stokaFrontendWithContract = plan('trada/foundation/contracts/src/stoka.ts', 'frontend/apps/stoka/src/App.tsx')
  assert.equal(stokaFrontendWithContract.mode, 'frontend')
  assert.deepEqual(stokaFrontendWithContract.apps, ['stoka'])

  const formdeskBackendWithContract = plan('trada/foundation/contracts/src/formdesk.ts', 'backend/apps/formdesk/server/routes.ts')
  assert.equal(formdeskBackendWithContract.mode, 'app')
  assert.deepEqual(formdeskBackendWithContract.frontendApps, [])
  assert.deepEqual(formdeskBackendWithContract.backendApps, ['formdesk'])
})

test('expanded business backend shared libraries route to scoped app releases without PassAuth', () => {
  for (const file of ['packages/trada-core-db/src/folioFields.ts', 'packages/trada-core-db/src/contracts.ts', 'packages/trada-core-db/src/pacta.ts']) {
    const coreDb = plan(file)
    assert.equal(coreDb.mode, 'app', file)
    assert.deepEqual(coreDb.frontendApps, [], file)
    assert.deepEqual(coreDb.backendApps, ['formdesk', 'stoka', 'richer', 'folio', 'pacta'], file)
  }

  const contractEditor = plan('packages/trada-core-db/src/contractEditor.ts')
  assert.equal(contractEditor.mode, 'app')
  assert.deepEqual(contractEditor.frontendApps, [])
  assert.deepEqual(contractEditor.backendApps, ['richer', 'folio', 'pacta'])

  const capPerms = plan('trada/foundation/backend-kit/src/capabilityPermissions.ts')
  assert.equal(capPerms.mode, 'app')
  assert.deepEqual(capPerms.frontendApps, [])
  assert.deepEqual(capPerms.backendApps, ['expenses', 'calculator', 'folio', 'buttercheck', 'label'])

  const httpError = plan('trada/foundation/backend-kit/src/httpError.ts')
  assert.equal(httpError.mode, 'app')
  assert.deepEqual(httpError.frontendApps, [])
  assert.deepEqual(httpError.backendApps, ['formdesk', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label'])

  const passauthReq = plan('trada/foundation/backend-kit/src/passauthRequest.ts')
  assert.equal(passauthReq.mode, 'app')
  assert.deepEqual(passauthReq.frontendApps, [])
  assert.deepEqual(passauthReq.backendApps, ['formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label'])

  const feishuClient = plan('packages/feishu-identity/src/client.ts')
  assert.equal(feishuClient.mode, 'app')
  assert.deepEqual(feishuClient.frontendApps, [])
  assert.deepEqual(feishuClient.backendApps, ['seal', 'expenses'])
})

test('PassAuth-consumed shared modules, feishu-ingress, and all Core DB migration implementations/scripts remain full releases', () => {
  for (const file of [
    'trada/foundation/shared/src/app-manifest.json',
    'trada/foundation/shared/src/appManifest.ts',
    'trada/foundation/shared/src/moduleAccess.ts',
    'trada/foundation/shared/src/httpNavigation.ts',
    'trada/foundation/shared/src/passwordPolicy.ts',
    'trada/foundation/shared/src/readOnlyPreview.ts',
    'trada/foundation/shared/src/runtimeTopology.ts',
    'trada/foundation/contracts/src/appManifest.generated.ts',
    'trada/foundation/contracts/src/index.ts',
    'trada/foundation/backend-kit/src/internalToken.ts',
    'trada/foundation/backend-kit/src/sqlite.ts',
    'packages/feishu-identity/src/store.ts',
    'packages/feishu-identity/src/types.ts',
    'packages/feishu-identity/src/migration.ts',
    'backend/integrations/feishu-ingress/src/router.ts',
  ]) {
    const result = plan(file)
    assert.equal(result.mode, 'full', file)
    assert.equal(result.requiresConfirmation, undefined, file)
  }

  for (const migrationFile of [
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
    const result = plan(migrationFile)
    assert.equal(result.mode, 'full', migrationFile)
    assert.equal(result.requiresConfirmation, true, migrationFile)
    assert.ok(result.reasons.includes('migration-review-required'), migrationFile)
  }
})

test('design-system metadata files and ./src/* exports stay within frontend hot-swap', () => {
  assert.equal(plan('trada/design-system/llms.txt').mode, 'noop')
  assert.equal(plan('trada/design-system/catalog.json', 'trada/design-system/llms.txt', 'trada/design-system/src/ime.ts').mode, 'frontend')

  const basePkg = { name: '@trada/ui', private: true, version: '0.2.0', type: 'module', exports: { './form': { types: './src/form.tsx', default: './src/form.tsx' } } }
  const safePkg = { ...basePkg, exports: { ...basePkg.exports, './patternCheck': { types: './src/patternCheck.ts', default: './src/patternCheck.ts' } } }
  const unsafePkg = { ...basePkg, exports: { ...basePkg.exports, './escape': '../shared/index.ts' } }
  const emptyContext = (before, after) => ({
    basePackage: { scripts: {} },
    headPackage: { scripts: {} },
    baseLock: { lockfileVersion: 3, packages: { '': {} } },
    headLock: { lockfileVersion: 3, packages: { '': {} } },
    workspacePackages: { 'trada/design-system': { before, after } },
  })

  const safeResult = planAppRelease(...changed('trada/design-system/package.json', 'trada/design-system/src/patternCheck.ts'), manifest, {
    dependencyContext: emptyContext(basePkg, safePkg),
  })
  assert.equal(safeResult.mode, 'frontend')
  assert.equal(safeResult.apps.length, manifest.apps.filter((app) => app.runtimeEnabled).length)

  const unsafeResult = planAppRelease(...changed('trada/design-system/package.json'), manifest, {
    dependencyContext: emptyContext(basePkg, unsafePkg),
  })
  assert.equal(unsafeResult.mode, 'full')
  assert.ok(unsafeResult.reasons.includes('configuration-or-root-dependency-changed'))
})

test('docs/previews assets and browser test HTML fixtures stay within frontend hot-swap', () => {
  assert.equal(plan('docs/previews/tabs-s07-live/live-indigo-light.png', 'trada/design-system/test/browser/workspace-tabs.html').mode, 'noop')
  const combined = plan(
    'docs/previews/toolbar-s04-live/folio/folio-desktop-light.png',
    'trada/design-system/test/browser/workspace-tabs.html',
    'trada/design-system/src/styles/workspaceTabs.css',
  )
  assert.equal(combined.mode, 'frontend')
  assert.equal(combined.apps.length, manifest.apps.filter((app) => app.runtimeEnabled).length)
})

test('frontend integration CSS stylesheets stay within scoped frontend hot-swap', () => {
  const result = plan('frontend/integrations/logisticsDraftWorkbench/draftWorkbench.css')
  assert.equal(result.mode, 'frontend')
  assert.deepEqual(result.apps, ['formdesk', 'pacta'])
  assert.ok(result.reasons.includes('shared-frontend-integration-source'))
  assert.ok(!result.reasons.includes('unknown-path-changed'))
})
