import assert from 'node:assert/strict'
import test from 'node:test'
import { createCiVerificationPlan, verifyCiResults } from './verification-ci-plan.mjs'
import { classifyRequiredVerification, loadAppManifest } from './verify-affected.mjs'

const manifest=loadAppManifest()
const base='1'.repeat(40)
const context={head:'2'.repeat(40),base,runId:'fixture-run',attempt:'2'}
const planFor=files=>createCiVerificationPlan(classifyRequiredVerification(files,manifest),manifest,{base})

test('local App scope becomes isolated complete CI workspace tasks',()=>{
  for(const [file,bilateral] of [['frontend/apps/calculator/src/App.tsx',false],['backend/apps/calculator/server/calculation.ts',true]]) {
    const plan=planFor([file])
    assert.equal(plan.scope,'scoped')
    assert.deepEqual(plan.jobs.map(job=>job.id),['app-calculator'])
    const commands=plan.jobs[0].commands.map(([cmd,args])=>[cmd,...args].join(' '))
    assert.ok(commands.includes('npm --workspace ./frontend/apps/calculator run test:run'))
    assert.equal(commands.includes('npm --workspace ./backend/apps/calculator run test:run'),bilateral)
    assert.ok(!commands.some(command=>/test:ops:core|verify:full|apps\/stoka/.test(command)))
  }
})

test('shared frontend work retains every consumer and its package/static/prototype checks',()=>{
  const plan=planFor(['trada/design-system/src/form.tsx'])
  assert.deepEqual(plan.jobs.filter(job=>job.id.startsWith('app-')).map(job=>job.id),manifest.apps.filter(app=>app.runtimeEnabled).map(app=>`app-${app.key}`).sort())
  const commands=plan.jobs.find(job=>job.id==='checks').commands.map(([cmd,args])=>[cmd,...args].join(' '))
  assert.ok(commands.includes('npm --workspace ./trada/design-system run test'))
  assert.ok(commands.includes('npm --workspace ./trada/design-system run build'))
  assert.ok(commands.includes('node trada/tooling/scripts/verification-prototypes.mjs user-guide'))
  const platform=plan.jobs.find(job=>job.id==='app-passauth').commands.map(([cmd,args])=>[cmd,...args].join(' '))
  assert.ok(platform.includes('node frontend/apps/platform/static/index.test.mjs'))
})

test('domain package work includes its own suite and only its App consumers',()=>{
  const plan=planFor(['packages/document-text/src/index.ts'])
  assert.deepEqual(plan.jobs.map(job=>job.id),['app-buttercheck','app-expenses','checks'])
  assert.ok(plan.jobs.find(job=>job.id==='checks').commands.some(([,args])=>args.includes('./packages/document-text')&&args.includes('test:prepared')))
  assert.deepEqual(planFor(['README.md']),{scope:'docs',jobs:[]})
  assert.deepEqual(planFor(['unknown/input.ts']),{scope:'full',jobs:[]})
})

test('aggregation requires every exact task, command, candidate, run and attempt',()=>{
  const plan=planFor(['frontend/apps/calculator/src/App.tsx','frontend/apps/label/src/App.tsx'])
  const results=plan.jobs.map(job=>({id:job.id,digest:job.digest,...context,ok:true,
    commands:job.commands.map(([cmd,args])=>({command:[cmd,...args].join(' '),status:0,signal:null}))}))
  assert.equal(verifyCiResults(plan,results,context),true)
  for(const mutate of [
    rows=>rows.pop(),rows=>rows.push(rows[0]),rows=>{rows[1]=structuredClone(rows[0])},
    rows=>{rows[0].head='3'.repeat(40)},rows=>{rows[0].base='4'.repeat(40)},rows=>{rows[0].attempt='1'},
    rows=>{rows[0].runId='other'},rows=>{rows[0].digest='bad'},rows=>{rows[0].ok=false},
    rows=>{rows[0].commands[0].status=17},rows=>{rows[0].commands[0].signal='SIGTERM'},
    rows=>{rows[0].commands.pop()},rows=>{rows[0].commands[0].command='true'},
  ]) {const changed=structuredClone(results);mutate(changed);assert.throws(()=>verifyCiResults(plan,changed,context))}
})


test('rerunning failed jobs can retain prior passed tasks only with GitHub matrix success',()=>{
  const plan=planFor(['frontend/apps/calculator/src/App.tsx'])
  const job=plan.jobs[0]
  const result={id:job.id,digest:job.digest,...context,attempt:'1',ok:true,
    commands:job.commands.map(([cmd,args])=>({command:[cmd,...args].join(' '),status:0,signal:null}))}
  assert.throws(()=>verifyCiResults(plan,[result],context))
  assert.throws(()=>verifyCiResults(plan,[result],{...context,matrixResult:'failure'}))
  assert.equal(verifyCiResults(plan,[result],{...context,matrixResult:'success'}),true)
  assert.throws(()=>verifyCiResults(plan,[{...result,attempt:'3'}],{...context,matrixResult:'success'}))
})


test('CI commands include local standalone theme integration checks',()=>{
  const file='frontend/integrations/themePreference/index.tsx'
  const commands=planFor([file]).jobs.flatMap(job=>job.commands).map(([cmd,args])=>[cmd,...args].join(' '))
  assert.equal(commands.filter(command=>command==='npm run test:theme-integration').length,1)
})
