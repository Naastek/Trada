import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

// Keep tooling-state regressions in the standard test:ops:app entrypoint.
import './tooling-release-state.test.mjs'
import './reviewed-full-release.test.mjs'

import { isMigrationOrSeedPath, planAppRelease } from './app-release-plan.mjs'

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

test('selects ordinary frontend sources for every runtime app', () => {
  for (const app of runtimeApps) {
    const path = app === 'passauth' ? 'frontend/apps/platform/src/App.tsx' : `frontend/apps/${app}/src/App.tsx`
    const reason = app === 'passauth' ? 'passauth-frontend-source' : 'business-frontend-source'
    const [baseline, candidate] = changed(path)
    assert.deepEqual(planAppRelease(baseline, candidate, manifest), { mode: 'frontend', apps: [app], reasons: [reason] })
  }
})

test('shared UI selects every runtime frontend and composes with changed business backends', () => {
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
  // A moved seed file whose lines all existed in the baseline is a relocation,
  // not a seed change.
  const [seedBase, seedCandidate] = changed('backend/apps/formdesk/server/repositorySeed.ts')
  assert.equal(planAppRelease(seedBase, seedCandidate, manifest, { relocatedMigrationPaths: ['backend/apps/formdesk/server/repositorySeed.ts'] }).mode, 'app')
  // Repository and connection helpers in a database directory are ordinary
  // runtime code; they must not be mistaken for schema changes.
  for (const path of ['backend/apps/platform/server/db/repository.ts', 'backend/apps/platform/server/db/repositoryMapping.ts']) {
    assert.ok(!planAppRelease(...changed(path), manifest).reasons.includes('migration-review-required'), path)
  }
})

test('Drizzle journals and snapshots belong to the migration they describe', () => {
  for (const [path, app] of [
    ['backend/apps/richer/drizzle/meta/_journal.json', 'richer'],
    ['backend/apps/stoka/drizzle/meta/0058_snapshot.json', 'stoka'],
  ]) {
    assert.deepEqual(planAppRelease(...changed(path), manifest), {
      mode: 'blocked', apps: [app], reasons: ['migration-review-required'],
    })
    assert.equal(planAppRelease(...changed(path), manifest, { relocatedMigrationPaths: [path] }).mode, 'blocked')
  }
})

test('migration detection accepts both plan apps and raw manifest entries', () => {
  const platform = manifest.apps.find((app) => app.key === 'passauth')
  const cases = [
    ['backend/apps/platform/server/db/migrate.ts', true],
    ['backend/apps/platform/server/db/seeds/roles.ts', true],
    ['backend/apps/platform/server/db/repository.ts', false],
  ]
  for (const [path, expected] of cases) {
    assert.equal(isMigrationOrSeedPath(path, { backendWorkspace: platform.backend.workspace }), expected, path)
    assert.equal(isMigrationOrSeedPath(path, platform), expected, path)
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
  for (const toolPath of ['trada/tooling/scripts/ops/app-release-plan.mjs', 'trada/tooling/scripts/release/resolve-release-metadata.mjs']) {
    const [toolBaseline, toolCandidate] = changed(toolPath)
    assert.deepEqual(planAppRelease(toolBaseline, toolCandidate, manifest), { mode: 'tooling', apps: [], reasons: ['deployment-tools-changed'] })
  }
})

test('registered App workspace READMEs are documentation and compose with frontend changes', () => {
  for (const app of manifest.apps.filter(app => app.runtimeEnabled)) {
    for (const workspace of [app.frontend.workspace, app.backend.workspace]) {
      const readme = `${workspace}/README.md`
      assert.deepEqual(planAppRelease(...changed(readme), manifest), {
        mode: 'noop', apps: [], reasons: ['documentation-or-test-only-changes'],
      })
      assert.deepEqual(planAppRelease(...changed(readme, 'frontend/apps/expenses/src/App.tsx'), manifest), {
        mode: 'frontend', apps: ['expenses'], reasons: ['business-frontend-source'],
      })
    }
  }
})

test('app workspace and retired apps/ markdown stay non-runtime while unknown files and links stay gated', () => {
  for (const path of ['frontend/apps/expenses/unknown.md', 'backend/apps/stoka/docs/notes.md', 'apps/formdesk/docs/plan.md', 'docs/any/nested.md'])
    assert.equal(planAppRelease(...changed(path), manifest).mode, 'noop', path)
  for (const path of ['frontend/apps/expenses/unknown.txt', 'backend/apps/stoka/docs/notes.txt', 'apps/formdesk/plan.txt'])
    assert.deepEqual(planAppRelease(...changed(path), manifest), { mode: 'blocked', apps: [], reasons: ['unknown-path-changed'] }, path)
  for (const path of ['backend/apps/stoka/docs/notes.md', 'apps/formdesk/docs/plan.md']) {
    const [baseline, candidate] = changed(path)
    candidate.files[path] = `120000:${'2'.repeat(40)}`
    assert.deepEqual(planAppRelease(baseline, candidate, manifest), {
      mode: 'blocked', apps: [], reasons: ['changed-symbolic-link'],
    }, path)
  }
  for (const app of manifest.apps.filter(app => app.runtimeEnabled)) {
    for (const workspace of [app.frontend.workspace, app.backend.workspace]) {
      const path = `${workspace}/README.md`
      assert.equal(planAppRelease(...changed(path), manifest).mode, 'noop', path)
    }
  }
})

test('mixed deployment tooling and business source requires an explicit tooling update release', () => {
  const [baseline, candidate] = changed('trada/tooling/scripts/ops/app-release-plan.mjs', 'frontend/apps/expenses/src/App.tsx')
  assert.deepEqual(planAppRelease(baseline, candidate, manifest), {
    mode: 'blocked', apps: ['expenses'], reasons: ['deployment-tools-update-required'],
  })
})

test('reports migration, tooling and frontend changes together in manifest order', () => {
  const result = planAppRelease(...changed(
    'backend/apps/richer/drizzle/0001_init.sql',
    'trada/tooling/scripts/ops/app-release-plan.mjs',
    'frontend/apps/expenses/src/App.tsx',
  ), manifest)
  assert.deepEqual(result, {
    mode: 'blocked', apps: ['expenses', 'richer'],
    reasons: ['deployment-tools-update-required', 'migration-review-required'],
  })
})

test('reports unknown paths alongside migration and tooling blockers', () => {
  const result = planAppRelease(...changed(
    'backend/apps/richer/drizzle/0001_init.sql',
    'trada/tooling/scripts/ops/app-release-plan.mjs',
    'unknown-release-input.txt',
  ), manifest)
  assert.deepEqual(result, {
    mode: 'blocked', apps: ['richer'],
    reasons: ['deployment-tools-update-required', 'migration-review-required', 'unknown-path-changed'],
  })
})

test('a migration alone retains the exact blocked plan', () => {
  assert.deepEqual(planAppRelease(...changed('backend/apps/richer/drizzle/0001_init.sql'), manifest), {
    mode: 'blocked', apps: ['richer'], reasons: ['migration-review-required'],
  })
})

test('aggregates Nginx and configuration blockers with migration review', () => {
  const [baseline, candidate] = changed('package.json', 'backend/apps/stoka/drizzle/0058.sql')
  candidate.nginxHash = `sha256:${'e'.repeat(64)}`
  assert.deepEqual(planAppRelease(baseline, candidate, manifest), {
    mode: 'blocked', apps: ['stoka'],
    reasons: ['configuration-or-root-dependency-changed', 'migration-review-required', 'nginx-config-changed'],
  })
  const same = inventory({ 'README.md': sha('1') })
  assert.deepEqual(planAppRelease(same, { ...same, nginxHash: candidate.nginxHash }, manifest), {
    mode: 'blocked', apps: [], reasons: ['nginx-config-changed'],
  })
})

test('Design System catalog remains non-runtime while shared sources and unknown JSON retain their gates', () => {
  const retiredAudit = 'trada/design-system/test/catalog-v2-audit.json'
  const [auditBaseline, auditCandidate] = changed(retiredAudit)
  auditBaseline.files['README.md'] = auditCandidate.files['README.md'] = sha('1')
  delete auditCandidate.files[retiredAudit]
  assert.equal(planAppRelease(auditBaseline, auditCandidate, manifest).mode, 'noop')
  assert.equal(planAppRelease(...changed(retiredAudit), manifest).mode, 'blocked')
  assert.equal(planAppRelease(auditCandidate, auditBaseline, manifest).mode, 'blocked')
  const catalogs = ['trada/design-system/catalog.json']
  for (const catalog of catalogs) {
    assert.equal(planAppRelease(...changed(catalog), manifest).mode, 'noop')
    assert.deepEqual(planAppRelease(...changed(catalog, 'trada/design-system/src/scrollArea.tsx'), manifest), {
      mode: 'frontend', apps: runtimeApps, reasons: ['shared-ui-frontend-source'],
    })
    const [baseline, candidate] = changed(catalog)
    candidate.files[catalog] = `120000:${'2'.repeat(40)}`
    assert.equal(planAppRelease(baseline, candidate, manifest).mode, 'blocked')
  }
  for (const path of ['trada/design-system/unknown.json', 'trada/design-system/test/unknown.json']) {
    assert.deepEqual(planAppRelease(...changed(path), manifest), {
      mode: 'blocked', apps: [], reasons: ['unknown-path-changed'],
    })
  }
})

test('build config presets and non-inert docs artifacts stay gated', () => {
  for (const path of ['trada/tooling/config-presets/release.ts', 'trada/tooling/config-presets/theme-boot.ts']) {
    assert.deepEqual(planAppRelease(...changed(path), manifest), {
      mode: 'blocked', apps: [], reasons: ['unknown-path-changed'],
    }, path)
  }
  assert.deepEqual(planAppRelease(...changed('docs/ops/nginx-trada-dual-app.conf'), manifest), {
    mode: 'blocked', apps: [], reasons: ['unknown-path-changed'],
  })
  for (const path of ['docs/prototypes/user-guide/style.css', 'docs/prototypes/user-guide/vite.config.mjs'])
    assert.equal(planAppRelease(...changed(path), manifest).mode, 'noop', path)
  // Removing documentation is inert whatever its format; adding or editing a
  // non-Markdown release input still needs review.
  const [docsBase] = changed('docs/ui/design-system-evidence/replay.json', 'trada/docs/ui/references/license.txt')
  const docsRemoved = inventory({ 'docs/prototypes/user-guide/README.md': sha('2') })
  assert.equal(planAppRelease(docsBase, docsRemoved, manifest).mode, 'noop')
  assert.equal(planAppRelease(...changed('docs/ui/design-system-evidence/replay.json'), manifest).mode, 'blocked')
  // The Compose override the release ships is still a release input when removed.
  const [overrideBase] = changed('docs/ops/postgres-logging.override.yml')
  assert.equal(planAppRelease(overrideBase, docsRemoved, manifest).mode, 'blocked')
})

test('host maintenance patches remain non-runtime while other host patch paths are blocked', () => {
  assert.equal(planAppRelease(...changed('trada/tooling/scripts/ops/host-patches/capability-backup.patch'), manifest).mode, 'noop')
  for (const path of ['trada/tooling/scripts/ops/host-patches/apply.sh', 'trada/tooling/scripts/ops/host-patches/x/y.patch']) {
    assert.deepEqual(planAppRelease(...changed(path), manifest), {
      mode: 'blocked', apps: [], reasons: ['unknown-path-changed'],
    })
  }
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


test('owned domain and extraction packages target only their declared runtime adapters',()=>{
  const cases=[['packages/formdesk-domain/src/calculation.ts',['formdesk'],['formdesk']],['packages/document-text/src/pdf.ts',[],['expenses','buttercheck']]]
  for(const [file,front,back]of cases){
    const result=planAppRelease(...changed(file),manifest)
    assert.equal(result.mode,'app')
    assert.deepEqual(result.frontendApps,front)
    assert.deepEqual(result.backendApps,back)
  }
  for(const file of ['frontend/integrations/themePreference/client.ts','frontend/integrations/feishuIdentity/client.ts']){
    assert.deepEqual(planAppRelease(...changed(file),manifest).apps,runtimeApps)
    assert.equal(planAppRelease(...changed(file),manifest).mode,'frontend')
  }
  for(const file of ['trada/design-system/src/Button.test.tsx','frontend/integrations/themePreference/client.test.ts','packages/document-text/src/pdf.test.ts'])assert.equal(planAppRelease(...changed(file),manifest).mode,'noop')
})

test('root developer script edits are non-runtime while build and lifecycle scripts stay blocked', () => {
  const basePackage = { private: true, workspaces: ['frontend/apps/*'], scripts: { build: 'node scripts/build.mjs', verify: 'node scripts/verify.mjs' } }
  const relocated = { ...basePackage, scripts: { build: 'node scripts/build.mjs', verify: 'node trada/tooling/scripts/verify.mjs' } }
  const lock = { lockfileVersion: 3, packages: { '': { workspaces: basePackage.workspaces } } }
  const context = head => ({ basePackage, headPackage: head, baseLock: lock, headLock: structuredClone(lock), workspacePackages: {} })
  assert.deepEqual(planAppRelease(...changed('package.json'), manifest, { dependencyContext: context(relocated) }), {
    mode: 'noop', apps: [], reasons: ['documentation-or-test-only-changes'],
  })
  assert.equal(planAppRelease(...changed('package.json', 'trada/tooling/scripts/ops/x.mjs'), manifest, { dependencyContext: context(relocated) }).mode, 'tooling')
  for (const scripts of [
    { ...relocated.scripts, build: 'node trada/tooling/scripts/build.mjs' },
    { ...relocated.scripts, postinstall: 'node scripts/hook.mjs' },
    { verify: 'node trada/tooling/scripts/verify.mjs' },
  ]) {
    const head = { ...basePackage, scripts }
    for (const extra of [[], ['frontend/apps/expenses/src/App.tsx']]) {
      assert.deepEqual(planAppRelease(...changed('package.json', ...extra), manifest, { dependencyContext: context(head) }), {
        mode: 'blocked', apps: [], reasons: ['configuration-or-root-dependency-changed'],
      }, JSON.stringify(scripts))
    }
  }
  assert.equal(planAppRelease(...changed('package.json'), manifest).mode, 'blocked')
  // Named build aliases are not deployment entry points; only `build`, start and
  // lifecycle hooks stay gated.
  const withAlias = { ...basePackage, scripts: { ...basePackage.scripts, 'build:web': 'node scripts/build-web.mjs' } }
  assert.equal(planAppRelease(...changed('package.json'), manifest, { dependencyContext: context(withAlias) }).mode, 'noop')
  const aliasContext = head => ({ basePackage: withAlias, headPackage: head, baseLock: lock, headLock: structuredClone(lock), workspacePackages: {} })
  assert.equal(planAppRelease(...changed('package.json'), manifest, { dependencyContext: aliasContext(basePackage) }).mode, 'noop')
})

test('CI workflow changes never widen the release scope', () => {
  assert.equal(planAppRelease(...changed('.github/workflows/verify.yml'), manifest).mode, 'noop')
  assert.deepEqual(planAppRelease(...changed('.github/workflows/verify.yml', 'frontend/apps/expenses/src/App.tsx'), manifest), {
    mode: 'frontend', apps: ['expenses'], reasons: ['business-frontend-source'],
  })
})

test('private lockfile upgrades retain App scope but scripts, native lifecycle and topology remain gated',()=>{
  const workspace='frontend/apps/calculator'
  const basePackage={private:true,workspaces:['frontend/apps/*'],scripts:{build:'stable'}}
  const baseLock={lockfileVersion:3,packages:{'':{workspaces:basePackage.workspaces},[workspace]:{dependencies:{chart:'1'}},'node_modules/chart':{version:'1'}}}
  const headLock=structuredClone(baseLock);headLock.packages['node_modules/chart'].version='2'
  const pair={before:{name:'calculator',dependencies:{chart:'1'}},after:{name:'calculator',dependencies:{chart:'1'}}}
  const dependencyContext={basePackage,headPackage:structuredClone(basePackage),baseLock,headLock,workspacePackages:{[workspace]:pair}}
  const inventories=changed('package-lock.json')
  assert.deepEqual(planAppRelease(...inventories,manifest,{dependencyContext}).apps,['calculator'])
  assert.equal(planAppRelease(...inventories,manifest,{dependencyContext}).mode,'frontend')
  for(const mutate of [c=>c.headPackage.scripts.build='different',c=>c.headLock.packages['node_modules/chart'].hasInstallScript=true,c=>{c.baseLock.packages['node_modules/chart'].hasInstallScript=true;c.headLock.packages['node_modules/chart'].hasInstallScript=true},c=>c.headPackage.engines={node:'>=28'},c=>c.workspacePackages[workspace].after.scripts={postinstall:'exec'}]){
    const c=structuredClone(dependencyContext);mutate(c)
    assert.equal(planAppRelease(...inventories,manifest,{dependencyContext:c}).mode,'blocked')
  }
  assert.equal(planAppRelease(...inventories,manifest).mode,'blocked')
})
