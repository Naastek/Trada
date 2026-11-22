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
