import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyRequiredVerification, createVerificationPlan, loadAppManifest } from './verify-affected.mjs'
import { runtimeDependencyWitnesses } from './verification-runtime-impact.mjs'
import { existsSync } from 'node:fs'

const manifest = loadAppManifest()
for (const app of manifest.apps.filter(app => app.runtimeEnabled)) {
  test(`${app.key} frontend uses its formal complete workspace gate`, () => {
    const result = classifyRequiredVerification([`${app.frontend.workspace}/src/App.tsx`], manifest)
    assert.equal(result.scope, 'apps')
    assert.deepEqual(result.apps, [app.key])
    assert.deepEqual(result.backendApps, [])
    const commands = createVerificationPlan(result, manifest).map(([cmd,args]) => [cmd,...args].join(' '))
    assert.ok(commands.includes(`npm --workspace ./${app.frontend.workspace} run ${app.key==='formdesk'?'test:prepared':'test:run'}`))
    assert.ok(commands.includes('npm run check:file-size'))
    assert.ok(commands.includes('node trada/tooling/scripts/verify-architecture.mjs'))
    assert.ok(!commands.some(command => /verify:full|test:ops:core/.test(command)))
  })
  if (app.key === 'passauth' || app.key === 'folio') continue
  test(`${app.key} ordinary backend keeps its complete bilateral gate`, () => {
    const result = classifyRequiredVerification([`${app.backend.workspace}/server/ordinaryFeature.ts`], manifest)
    assert.equal(result.scope, 'apps')
    assert.deepEqual(result.apps, [app.key])
    const commands = createVerificationPlan(result, manifest).map(([cmd,args]) => [cmd,...args].join(' '))
    for (const side of ['frontend','backend']) for (const script of (app.key==='formdesk'?['test:prepared','lint:prepared','build:workspace']:['test:run','lint','build:workspace'])) {
      assert.ok(commands.includes(`npm --workspace ./${app[side].workspace} run ${script}`))
    }
  })
}

test('HTTP producer and consumer scopes expand once without recursive authentication fanout', () => {
  const folio = classifyRequiredVerification(['backend/apps/folio/server/createApp.ts'], manifest)
  assert.deepEqual(folio.backendApps, ['folio','formdesk','label','richer','stoka'])
  const label = classifyRequiredVerification(['backend/apps/label/server/folioCatalog.ts'], manifest)
  assert.deepEqual(label.backendApps, ['folio','label'])
  const auth = classifyRequiredVerification(['backend/apps/calculator/server/auth.ts'], manifest)
  assert.deepEqual(auth.backendApps, ['calculator','passauth'])
  assert.equal(auth.scope, 'apps')
  const rootAuth = classifyRequiredVerification(['backend/apps/platform/server/auth/session.ts'], manifest)
  assert.equal(rootAuth.scope, 'full')
})

test('workspace-external integrations and narrow packages select their actual consumers', () => {
  const all = manifest.apps.filter(app => app.runtimeEnabled).map(app => app.key).sort()
  for (const file of ['frontend/integrations/themePreference/index.tsx','frontend/integrations/feishuIdentity/index.tsx']) {
    const result = classifyRequiredVerification([file], manifest)
    assert.equal(result.scope, 'frontend')
    const commands = createVerificationPlan(result, manifest).map(([cmd,args]) => [cmd,...args].join(' '))
    for (const app of all) assert.ok(commands.some(command => command.includes(`./${manifest.apps.find(a=>a.key===app).frontend.workspace} run ${app==='formdesk'?'test:prepared':'test:run'}`)))
    if (file.includes('feishuIdentity')) assert.deepEqual(result.backendApps, ['expenses','passauth','seal'])
    assert.ok(commands.includes('node frontend/apps/platform/static/index.test.mjs'))
  }
  const document = classifyRequiredVerification(['packages/document-text/src/index.ts'], manifest)
  assert.deepEqual(document.backendApps, ['buttercheck','expenses'])
  const ingress = classifyRequiredVerification(['backend/integrations/feishu-ingress/src/router.ts'], manifest)
  assert.deepEqual(ingress.backendApps, ['expenses','passauth','seal'])
})

test('unknown, unregistered runtime roots, Docker, and selection-policy changes retain full', () => {
  for (const file of ['new-location/runtime.ts','frontend/apps/calculator/new-runtime/index.ts','backend/apps/calculator/Dockerfile',
    'package-lock.json','trada/tooling/scripts/verify-affected.mjs']) assert.equal(classifyRequiredVerification([file],manifest).scope,'full',file)
  assert.equal(classifyRequiredVerification(['frontend/apps/calculator/src/App.tsx','unknown/runtime.ts'],manifest).scope,'full')
  for (const edge of runtimeDependencyWitnesses) for (const source of edge.sources) assert.ok(existsSync(source),source)
})

test('App-local schema paths carry a concrete data acceptance obligation', () => {
  const result = classifyRequiredVerification(['backend/apps/stoka/drizzle/new.sql'],manifest)
  assert.equal(result.scope,'apps')
  assert.ok(result.impact.obligations.includes('isolated-real-database-upgrade-backup-restore'))
  assert.equal(result.impact.selectionEnabled,true)
  assert.equal(classifyRequiredVerification(['trada/foundation/shared/README.md'],manifest).scope,'docs')
})

test('existing protocol assembly and event producers select named counterparts', () => {
  for (const [file,backends,workspace] of [
    ['backend/apps/formdesk/server/moduleAdminRoutes.ts',['formdesk','passauth']],
    ['backend/apps/richer/server/createApp.ts',['folio','passauth','richer']],
    ['backend/apps/seal/server/sealFeishuEventRoutes.ts',['passauth','seal'],'backend/integrations/feishu-ingress'],
    ['backend/apps/expenses/server/feishuRoutes.ts',['expenses','passauth'],'backend/integrations/feishu-ingress'],
    ['backend/apps/expenses/server/index.ts',['expenses','passauth'],'packages/feishu-identity'],
  ]) {
    const result = classifyRequiredVerification([file],manifest)
    assert.equal(result.scope,'apps',file)
    assert.deepEqual(result.backendApps,backends,file)
    if (workspace) assert.ok(result.packageWorkspaces.includes(workspace),file)
  }
  const identity = classifyRequiredVerification(['backend/apps/seal/server/sealFeishuIdentityRoutes.ts'],manifest)
  assert.equal(identity.scope,'frontend')
  assert.deepEqual(identity.frontendApps,manifest.apps.filter(app=>app.runtimeEnabled).map(app=>app.key).sort())
  const selector = classifyRequiredVerification(['frontend/apps/platform/static/index.html'],manifest)
  const commands = createVerificationPlan(selector,manifest).map(([cmd,args])=>[cmd,...args].join(' '))
  assert.equal(commands.filter(cmd=>cmd==='node frontend/apps/platform/static/index.test.mjs').length,1)
})

test('registered standalone prototype remains checks-scoped',()=>{
const result=classifyRequiredVerification(['docs/prototypes/user-guide/main.tsx'],manifest);assert.equal(result.scope,'checks');assert.deepEqual(result.prototypes,['user-guide'])
})
