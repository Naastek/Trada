import './primary-reviewed-full.test.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { planAppRelease } from './app-release-plan.mjs'
import { createReviewedReceipt, inventoryDigest, validateReviewedReceipt } from './reviewed-full-receipt.mjs'
import { suggestDeployCommand, buildReport } from './deploy-preflight.mjs'

const manifest=JSON.parse(readFileSync('trada/foundation/shared/src/app-manifest.json','utf8'))
const entry=(n)=>`100644:${n.repeat(40)}`
const inventory=(files)=>({schemaVersion:1,commit:'a'.repeat(40),files,nginxHash:`sha256:${'f'.repeat(64)}`})
const changed=(...paths)=>[inventory(Object.fromEntries(paths.map(path=>[path,entry('1')]))),inventory(Object.fromEntries(paths.map(path=>[path,entry('2')]))) ]
const passauth='backend/apps/platform/server/feishuIdentityRoutes.ts'
const seal='backend/apps/seal/server/feishuIntegration.ts'
const options={reviewedPassauthFull:true}

test('PassAuth requires the full path only after explicit reviewed classification',()=>{
  const pair=changed(passauth,seal)
  assert.equal(planAppRelease(...pair,manifest).mode,'blocked')
  const result=planAppRelease(...pair,manifest,options)
  assert.equal(result.mode,'full')
  assert.deepEqual(result.apps,['passauth','seal'])
  assert.ok(result.reasons.includes('passauth-backend-changed'))
})

test('reviewing PassAuth does not hide later independent blockers',()=>{
  for(const [path,reason] of [
    ['backend/apps/seal/server/db/migrate.ts','migration-review-required'],
    ['frontend/apps/unknown/unsafe.json','unknown-path-changed'],
    ['trada/foundation/shared/src/app-manifest.json','shared-runtime-changed'],
    ['package-lock.json','configuration-or-root-dependency-changed'],
    ['backend/apps/platform/server/db/migrate.ts','migration-review-required'],
  ]) {
    const result=planAppRelease(...changed(passauth,path),manifest,options)
    assert.equal(result.mode,'blocked',path)
    assert.ok(result.reasons.includes(reason),path)
  }
  const pair=changed(passauth,seal);pair[1].files[seal]=`120000:${'2'.repeat(40)}`
  assert.ok(planAppRelease(...pair,manifest,options).reasons.includes('changed-symbolic-link'))
  const nginx=changed(passauth);nginx[1].nginxHash=`sha256:${'e'.repeat(64)}`
  assert.ok(planAppRelease(...nginx,manifest,options).reasons.includes('nginx-config-changed'))
})

test('reviewed non-runtime documents require exact explicit entries and cannot admit executable files',()=>{
  const readme='packages/feishu-identity/README.md', baseline='trada/tooling/file-size-baseline.json'
  assert.equal(planAppRelease(...changed(passauth,readme),manifest,options).mode,'blocked')
  const allow={...options,reviewedNonruntimePaths:[readme,baseline]}
  assert.equal(planAppRelease(...changed(passauth,readme,baseline),manifest,allow).mode,'full')
  assert.equal(planAppRelease(...changed(passauth,'unowned/run.js'),manifest,{...allow,reviewedNonruntimePaths:['unowned/run.js']}).mode,'blocked')
})

test('mixed tooling remains a separate first stage even for reviewed PassAuth',()=>{
  const result=planAppRelease(...changed(passauth,seal,'trada/tooling/scripts/ops/deploy-preflight.mjs'),manifest,options)
  assert.equal(result.mode,'blocked')
  assert.ok(result.reasons.includes('deployment-tools-update-required'))
})

test('receipt binds exact effective and candidate inventories and reviewed input blobs',()=>{
  const paths=['packages/feishu-identity/README.md','trada/README.md']
  const [base,candidate]=changed(passauth,...paths)
  candidate.commit='b'.repeat(40)
  const receipt=createReviewedReceipt('c'.repeat(40),base,candidate,paths)
  assert.deepEqual(validateReviewedReceipt(receipt,'c'.repeat(40),base,candidate),paths.sort())
  assert.equal(inventoryDigest({...base,files:Object.fromEntries(Object.entries(base.files).reverse())}),inventoryDigest(base))
  for(const [runtime,from,to] of [
    ['d'.repeat(40),base,candidate],
    ['c'.repeat(40),{...base,nginxHash:`sha256:${'e'.repeat(64)}`},candidate],
    ['c'.repeat(40),{...base,files:{...base.files,[passauth]:entry('3')}},candidate],
    ['c'.repeat(40),base,{...candidate,commit:'e'.repeat(40)}],
  ]) assert.throws(()=>validateReviewedReceipt(receipt,runtime,from,to))
  assert.throws(()=>validateReviewedReceipt({...receipt,inputs:[{...receipt.inputs[0],after:entry('3')}]},'c'.repeat(40),base,candidate))
  assert.throws(()=>createReviewedReceipt('c'.repeat(40),base,candidate,['unowned/run.js']))
})

test('reviewed planner requires separate tooling stage and preserves other blockers',()=>{
  const common={production:{journal:{phase:'active'}},dirty:false,noteError:null,baseline:'a'.repeat(40),head:'b'.repeat(40),reviewedFull:'/private/tmp/review.json'}
  assert.match(suggestDeployCommand({...common,plan:{mode:'blocked',reasons:['deployment-tools-update-required']}}).command,/--tools-only$/)
  const full=suggestDeployCommand({...common,plan:{mode:'full',apps:['passauth'],reasons:[]}})
  assert.match(full.command,/--folio-read-model --reviewed-full \/private\/tmp\/review\.json$/)
  assert.equal(full.maintenance,true)
  assert.equal(suggestDeployCommand({...common,plan:{mode:'blocked',reasons:['unknown-path-changed']}}).ready,false)
  assert.equal(suggestDeployCommand({...common,dirty:true,plan:{mode:'full',apps:[],reasons:[]}}).ready,false)
  assert.equal(suggestDeployCommand({...common,noteError:'missing notes',plan:{mode:'full',apps:[],reasons:[]}}).ready,false)
  assert.throws(()=>buildReport({offline:true,reviewedFull:'/private/tmp/review.json'}),/requires online/)
  assert.throws(()=>buildReport({baseline:'a'.repeat(40),offline:true,reviewedFull:'/private/tmp/review.json'}),/requires online/)
})

test('frontend planning permits active Folio protection but refuses unfinished recovery', () => {
  const common = { dirty: false, noteError: null, head: 'b'.repeat(40), plan: { mode: 'frontend', apps: ['passauth'], reasons: [] } }
  assert.equal(suggestDeployCommand({ ...common, production: { journal: { phase: 'active' } } }).ready, true)
  for (const phase of ['prepared', 'initializing', 'validating', 'recovery-required']) {
    const result = suggestDeployCommand({ ...common, production: { journal: { phase } } })
    assert.equal(result.ready, false)
    assert.deepEqual(result.blockers, ['folio-journal-recovery-required'])
  }
})
