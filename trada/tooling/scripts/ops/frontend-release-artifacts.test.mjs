import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync, realpathSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { artifactInventory, assertAppScope, atomicJson, parseReleaseResult, relocatedMigrationPaths, selectPlan, selectReviewedFullPlan, readEffectiveSourceState, validateWebRoot, validateCandidateWebRoot, validateStaticParent } from './frontend-release-artifacts.mjs'
import { createReviewedReceipt, createPrimaryReviewedReceipt } from './reviewed-full-receipt.mjs'
import { commitToolingState, proveToolingState } from './tooling-release-state.mjs'

const script = new URL('./frontend-release-artifacts.mjs', import.meta.url).pathname
const manifest = JSON.parse(readFileSync(new URL('../../../foundation/shared/src/app-manifest.json', import.meta.url)))
const commit = (n) => String(n).repeat(40)
const identity = (sha, app) => ({ source: { commit: sha, dirty: false }, app: { key: app } })
const inventory = (sha, changes = {}) => ({
  schemaVersion: 1, commit: sha, nginxHash: `sha256:${'a'.repeat(64)}`,
  files: { 'package.json': `100644:${commit(1)}`, 'frontend/apps/richer/src/App.tsx': `100644:${commit(1)}`, 'frontend/apps/seal/src/App.tsx': `100644:${commit(1)}`, ...changes },
})

function fixture() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'trada-frontend-artifacts-')))
  const runtime = path.join(root, 'runtime-1')
  const candidate = path.join(root, 'candidate')
  const state = path.join(root, 'state.json')
  const live = path.join(root, 'richer')
  for (const directory of [runtime, live, path.join(candidate, 'trada/foundation/shared/src')]) mkdirSync(directory, { recursive: true })
  atomicJson(path.join(runtime, '.trada-source.json'), inventory(commit(1)))
  atomicJson(path.join(runtime, '.trada-release.json'), identity(commit(1)))
  atomicJson(path.join(candidate, '.trada-source.json'), inventory(commit(2), { 'frontend/apps/richer/src/App.tsx': `100644:${commit(2)}` }))
  atomicJson(path.join(candidate, '.trada-release.json'), identity(commit(2)))
  atomicJson(path.join(candidate, 'trada/foundation/shared/src/app-manifest.json'), manifest)
  writeFileSync(path.join(live, 'index.html'), '<html>richer</html>')
  atomicJson(path.join(live, 'release-metadata.json'), identity(commit(2), 'richer'))
  return { root, runtime, candidate, state, live }
}

test('the server proves migration relocations from baseline bytes', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'trada-relocation-')))
  try {
    const candidateRoot = path.join(root, 'candidate')
    const runtime = path.join(root, 'runtime')
    const write = (base, file, bytes) => {
      const absolute = path.join(base, file)
      mkdirSync(path.dirname(absolute), { recursive: true })
      writeFileSync(absolute, bytes)
      return `100644:${createHash('sha1').update(`blob ${Buffer.byteLength(bytes)}\0`).update(bytes).digest('hex')}`
    }
    const repository = 'backend/apps/formdesk/server/repository.ts'
    const seed = 'backend/apps/formdesk/server/repositorySeed.ts'
    const shared = "import { schema } from './schema'\nconst seedRows = [{ id: 1 }]\n"
    const baseline = inventory(commit(1), { [repository]: write(runtime, repository, shared) })
    const relocated = inventory(commit(2), { [repository]: baseline.files[repository], [seed]: write(candidateRoot, seed, shared) })
    assert.deepEqual(relocatedMigrationPaths(candidateRoot, [runtime], baseline, relocated, manifest), [seed])
    // One new line is a real seed change, not a relocation.
    const edited = inventory(commit(3), { [repository]: baseline.files[repository], [seed]: write(candidateRoot, seed, `${shared}const extra = 2\n`) })
    assert.deepEqual(relocatedMigrationPaths(candidateRoot, [runtime], baseline, edited, manifest), [])
    // Lines borrowed from another App do not make a migration safe to relocate.
    const foreign = 'backend/apps/stoka/server/repository.ts'
    const foreignBase = inventory(commit(1), { [foreign]: baseline.files[repository] })
    const crossed = inventory(commit(2), { [foreign]: foreignBase.files[foreign], [seed]: write(candidateRoot, seed, shared) })
    assert.deepEqual(relocatedMigrationPaths(candidateRoot, [runtime], foreignBase, crossed, manifest), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('source inventories are cross-checked against runtime and confirmed release identities', () => {
  const f = fixture()
  try {
    assert.equal(selectPlan(f.runtime, f.candidate, f.state, commit(2)).mode, 'frontend')
    assert.throws(() => selectPlan(f.runtime, f.candidate, f.state, commit(3)), /confirmed commit/)
    atomicJson(path.join(f.runtime, '.trada-release.json'), identity(commit(9)))
    assert.equal(selectPlan(f.runtime, f.candidate, f.state, commit(2)).mode, 'blocked')
    rmSync(path.join(f.runtime, '.trada-source.json'))
    assert.equal(selectPlan(f.runtime, f.candidate, f.state, commit(2)).mode, 'blocked')
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('reviewed full plan rejects effective-source, runtime, candidate and receipt drift', () => {
  const f = fixture()
  try {
    const backend='backend/apps/platform/server/feishuIdentityRoutes.ts'
    const baseline=inventory(commit(1),{[backend]:`100644:${commit(1)}`})
    const candidate=inventory(commit(2),{[backend]:`100644:${commit(2)}`,'frontend/apps/seal/src/dist':`100644:${commit(4)}`})
    for (const file of Object.keys(candidate.files)) {
      const bytes=Buffer.from(`candidate ${file}\n`)
      const absolute=path.join(f.candidate,file)
      mkdirSync(path.dirname(absolute),{recursive:true})
      writeFileSync(absolute,bytes)
      candidate.files[file]=`100644:${createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')}`
    }
    baseline.files['package.json']=candidate.files['package.json']
    // These tracked archive paths are deliberately excluded by deploy rsync.
    candidate.files['backend/apps/seal/.env.example']=`100644:${commit(4)}`
    candidate.files['trada/foundation/shared/dist/generated.js']=`100644:${commit(4)}`
    baseline.files['backend/apps/seal/.env.example']=candidate.files['backend/apps/seal/.env.example']
    baseline.files['trada/foundation/shared/dist/generated.js']=candidate.files['trada/foundation/shared/dist/generated.js']
    atomicJson(path.join(f.runtime,'.trada-source.json'),baseline)
    atomicJson(path.join(f.candidate,'.trada-source.json'),candidate)
    const receipt=path.join(f.root,'receipt.json')
    atomicJson(receipt,createReviewedReceipt(commit(1),baseline,candidate,[]))
    const review=()=>selectReviewedFullPlan(f.runtime,f.candidate,f.state,commit(2),receipt)
    assert.equal(review().mode,'full')
    writeFileSync(path.join(f.candidate,'frontend/apps/seal/src/dist'),'tampered')
    assert.throws(review,/Candidate file differs/)
    writeFileSync(path.join(f.candidate,'frontend/apps/seal/src/dist'),'candidate frontend/apps/seal/src/dist\n')
    writeFileSync(path.join(f.candidate,backend),'tampered candidate\n')
    assert.throws(review,/Candidate file differs/)
    writeFileSync(path.join(f.candidate,backend),`candidate ${backend}\n`)
    atomicJson(path.join(f.runtime,'.trada-source.json'),{...baseline,files:{...baseline.files,[backend]:`100644:${commit(3)}`}})
    assert.throws(review,/receipt does not match/)
    atomicJson(path.join(f.runtime,'.trada-source.json'),baseline)
    atomicJson(path.join(f.candidate,'.trada-source.json'),{...candidate,files:{...candidate.files,'unknown/config.json':`100644:${commit(3)}`}})
    assert.throws(review,/receipt does not match/)
    atomicJson(path.join(f.candidate,'.trada-source.json'),candidate)
    atomicJson(path.join(f.runtime,'.trada-release.json'),identity(commit(3)))
    assert.throws(review,/no longer qualifies/)
    rmSync(receipt)
    symlinkSync(path.join(f.runtime,'.trada-source.json'),receipt)
    atomicJson(path.join(f.runtime,'.trada-release.json'),identity(commit(1)))
    assert.throws(review,/receipt file/)
  } finally { rmSync(f.root,{recursive:true,force:true}) }
})

test('reviewed full after a real tooling overlay binds and proves the post-tooling baseline', () => {
  const root=realpathSync(mkdtempSync(path.join(tmpdir(),'trada-reviewed-overlay-')))
  try {
    const deploy=path.join(root,'deploy'), runtime=path.join(deploy,'releases','runtime'), candidate=path.join(deploy,'releases','candidate')
    const tool='trada/tooling/scripts/ops/example.mjs', backend='backend/apps/platform/server/feishuIdentityRoutes.ts'
    const write=(base,file,bytes)=>{
      const absolute=path.join(base,file)
      mkdirSync(path.dirname(absolute),{recursive:true})
      writeFileSync(absolute,bytes)
      return `100644:${createHash('sha1').update(`blob ${Buffer.byteLength(bytes)}\0`).update(bytes).digest('hex')}`
    }
    const before=inventory(commit(1),{})
    const after=inventory(commit(2),{})
    before.files={ [tool]:write(runtime,tool,'old tool'), [backend]:write(runtime,backend,'old backend') }
    after.files={ [tool]:write(candidate,tool,'new tool'), [backend]:write(candidate,backend,'new backend') }
    for (const [base,source] of [[runtime,before],[candidate,after]]) {
      atomicJson(path.join(base,'.trada-source.json'),source)
      atomicJson(path.join(base,'.trada-release.json'),identity(source.commit))
    }
    mkdirSync(path.join(candidate,'trada/foundation/shared/src'),{recursive:true})
    atomicJson(path.join(candidate,'trada/foundation/shared/src/app-manifest.json'),manifest)
    commitToolingState(deploy,runtime,candidate,commit(2))
    assert.equal(proveToolingState(deploy,runtime,commit(2)).toolCommit,commit(2))
    const state=path.join(deploy,'frontend-source.json')
    const effective=readEffectiveSourceState(runtime,state).baseline
    const receipt=path.join(root,'review.json')
    atomicJson(receipt,createReviewedReceipt(commit(1),effective,after,[]))
    const review=()=>selectReviewedFullPlan(runtime,candidate,state,commit(2),receipt)
    assert.equal(review().mode,'full')
    writeFileSync(path.join(candidate,tool),'tampered')
    assert.throws(review,/no longer qualifies|differs/)
  } finally { rmSync(root,{recursive:true,force:true}) }
})

test('continuous frontend releases validate prior app artifacts and invalidate overlays after a full redeploy', () => {
  const f = fixture()
  try {
    const overlay = inventory(commit(2), { 'frontend/apps/richer/src/App.tsx': `100644:${commit(2)}` })
    atomicJson(f.state, { schemaVersion: 1, runtimeCommit: commit(1), runtimeRelease: 'runtime-1', inventory: overlay, frontends: { richer: { commit: commit(2), live: f.live, artifacts: artifactInventory(f.live) } } })
    atomicJson(path.join(f.candidate, '.trada-source.json'), inventory(commit(3), { 'frontend/apps/richer/src/App.tsx': `100644:${commit(2)}`, 'frontend/apps/seal/src/App.tsx': `100644:${commit(3)}` }))
    atomicJson(path.join(f.candidate, '.trada-release.json'), identity(commit(3)))
    const plan = () => selectPlan(f.runtime, f.candidate, f.state, commit(3), 'richer', f.live)
    assert.deepEqual(plan().apps, ['seal'])
    assert.deepEqual(readEffectiveSourceState(f.runtime,f.state,'richer',f.live).baseline,overlay)
    const effective=spawnSync(process.execPath,[script,'source-inventory',f.runtime,f.state,'richer',f.live],{encoding:'utf8'})
    assert.equal(effective.status,0,effective.stderr)
    assert.deepEqual(JSON.parse(effective.stdout),overlay)
    writeFileSync(path.join(f.live, 'index.html'), '<html>unexpected manual rollback</html>')
    assert.equal(plan().mode, 'blocked')
    assert.equal(readEffectiveSourceState(f.runtime,f.state,'richer',f.live).mode,'blocked')
    // Same runtime commit, different deployment instance: the overlay is stale.
    const previous = JSON.parse(readFileSync(f.state))
    previous.runtimeRelease = 'runtime-before-redeploy'
    atomicJson(f.state, previous)
    assert.deepEqual(plan().apps, ['seal', 'richer'], 'both pending app changes must be considered against the new full runtime')
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('invalid optional frontend state blocks automatic release widening', () => {
  const f = fixture()
  try {
    for (const contents of ['{broken', '{"schemaVersion":99}', JSON.stringify({ schemaVersion: 1, runtimeCommit: commit(1), runtimeRelease: 'runtime-1', inventory: {} })]) {
      writeFileSync(f.state, contents)
      assert.equal(selectPlan(f.runtime, f.candidate, f.state, commit(2)).mode, 'blocked')
    }
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('static validation rejects overlapping resources and symlinked roots or assets', () => {
  const f = fixture()
  try {
    validateWebRoot(f.live, [f.runtime])
    assert.throws(() => validateWebRoot(f.live, [f.live]), /overlaps/)
    assert.throws(() => validateWebRoot(f.live, [path.join(f.live, 'business.sqlite')]), /overlaps/)
    symlinkSync(f.live, path.join(f.root, 'linked'))
    assert.throws(() => validateWebRoot(path.join(f.root, 'linked'), []), /Unsafe/)
    symlinkSync(path.join(f.runtime, '.trada-source.json'), path.join(f.live, 'linked.json'))
    assert.throws(() => artifactInventory(f.live), /Unsupported/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('first App static root rejects overlapping paths and symlinked ancestors before staging', () => {
  const f = fixture()
  try {
    const label = path.join(f.root, 'label')
    validateCandidateWebRoot(label, [f.live, f.runtime])
    assert.throws(() => validateCandidateWebRoot(f.live, [f.live]), /overlaps/)
    assert.throws(() => validateCandidateWebRoot(f.root, [f.live]), /overlaps/)
    assert.throws(() => validateCandidateWebRoot(path.join(f.live, 'nested'), [f.live]), /overlaps/)
    symlinkSync(f.live, path.join(f.root, 'linked-label-parent'))
    assert.throws(() => validateCandidateWebRoot(path.join(f.root, 'linked-label-parent', 'label'), []), /symlink|unsafe/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('prototype-like static filenames remain part of checksum and drift verification', () => {
  const f = fixture()
  try {
    const file = path.join(f.live, '__proto__')
    writeFileSync(file, 'original asset')
    const before = artifactInventory(f.live)
    assert.equal(Object.hasOwn(before, '__proto__'), true)
    assert.match(JSON.parse(JSON.stringify(before)).__proto__, /^[0-9a-f]{64}$/)
    writeFileSync(file, 'changed asset')
    assert.notEqual(artifactInventory(f.live).__proto__, before.__proto__)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('local post-release scope requires one unambiguous result for the confirmed SHA', () => {
  const f = fixture()
  try {
    const log = path.join(f.root, 'result.log')
    const parse = (text) => {
      writeFileSync(log, text)
      return spawnSync(process.execPath, [script, 'result', log, commit(2)], { encoding: 'utf8' })
    }
    assert.equal(parse(`build output\nTRADA_DEPLOY_RESULT frontend richer ${commit(2)}\n`).stdout.trim(), 'richer')
    assert.equal(parse(`TRADA_DEPLOY_RESULT full - ${commit(2)}\n`).stdout.trim(), '-')
    assert.equal(parse(`TRADA_DEPLOY_RESULT frontend passauth,stoka,richer ${commit(2)}\n`).stdout.trim(), 'passauth,stoka,richer')
    assert.equal(parse(`TRADA_DEPLOY_RESULT tooling - ${commit(2)}\n`).stdout.trim(), '')
    assert.equal(parse(`TRADA_DEPLOY_RESULT noop - ${commit(2)}\n`).stdout.trim(), '')
    assert.notEqual(parse(`TRADA_DEPLOY_RESULT frontend richer,richer ${commit(2)}`).status, 0)
    for (const text of ['', `TRADA_DEPLOY_RESULT frontend richer ${commit(3)}`, `TRADA_DEPLOY_RESULT full richer ${commit(2)}`, `TRADA_DEPLOY_RESULT frontend unknown ${commit(2)}`, `TRADA_DEPLOY_RESULT full - ${commit(2)}\nTRADA_DEPLOY_RESULT frontend richer ${commit(2)}`]) assert.notEqual(parse(text).status, 0)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('non-runtime release receipts preserve their mode and scope rejects a PassAuth backend', () => {
  assert.deepEqual(parseReleaseResult(`TRADA_DEPLOY_RESULT tooling - ${commit(2)}\n`, commit(2)), {
    mode: 'tooling', apps: [], frontendApps: [], backendApps: [],
  })
  assert.deepEqual(parseReleaseResult(`TRADA_DEPLOY_RESULT noop - ${commit(2)}\n`, commit(2)), {
    mode: 'noop', apps: [], frontendApps: [], backendApps: [],
  })
  assert.throws(() => parseReleaseResult(`TRADA_DEPLOY_RESULT noop - ${commit(3)}\n`, commit(2)), /commit mismatch/)
  assert.doesNotThrow(() => assertAppScope({ mode: 'frontend', apps: ['passauth'], frontendApps: ['passauth'], backendApps: [] }, 'passauth'))
  assert.throws(() => assertAppScope({ mode: 'app', apps: ['passauth'], frontendApps: [], backendApps: ['passauth'] }, 'passauth'), /cannot be met/)
})


test('static parent rejects foreign content, overlap, symlinks and unverified relocation', () => {
  const f = fixture()
  try {
    const parent = path.join(f.root, 'static-parent')
    validateStaticParent(parent, f.runtime, [f.live, f.candidate])
    mkdirSync(parent)
    writeFileSync(path.join(parent, 'foreign.txt'), 'other project')
    assert.throws(() => validateStaticParent(parent, f.runtime, []), /not an owned/)
    rmSync(path.join(parent, 'foreign.txt'))
    writeFileSync(path.join(parent, '.trada-stoka-static'), 'trada-stoka-static-v1\n')
    validateStaticParent(parent, f.runtime, [])
    assert.throws(() => validateStaticParent(parent, f.runtime, [path.join(parent, 'database')]), /overlaps/)
    symlinkSync(parent, path.join(f.root, 'linked-parent'))
    assert.throws(() => validateStaticParent(path.join(f.root, 'linked-parent'), f.runtime, []), /real directory/)
    atomicJson(path.join(f.runtime, '.trada-static-topology.json'), { schemaVersion: 1, stokaStaticParent: parent })
    validateStaticParent(parent, f.runtime, [])
    assert.throws(() => validateStaticParent(path.join(f.root, 'another-parent'), f.runtime, []), /relocate/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('public verification retries stale bytes briefly and still rejects persistent mismatches', () => {
  const f = fixture()
  try {
    const bin = path.join(f.root, 'bin')
    const counter = path.join(f.root, 'counter')
    mkdirSync(bin)
    const curl = path.join(bin, 'curl')
    writeFileSync(curl, `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const countFile = process.env.TRADA_TEST_COUNT
const count = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) + 1 : 1
fs.writeFileSync(countFile, String(count))
if (count === 1 || process.env.TRADA_TEST_ALWAYS_STALE === '1') process.stdout.write('stale bytes')
else process.stdout.write(fs.readFileSync(path.join(process.env.TRADA_TEST_LIVE, path.basename(process.argv.at(-1)))))
`)
    chmodSync(curl, 0o755)
    const verify = (extra = {}) => spawnSync(process.execPath, [script, 'public', f.live, 'https://fixture.invalid', 'richer', commit(2)], {
      encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TRADA_TEST_COUNT: counter, TRADA_TEST_LIVE: f.live, ...extra },
    })
    const recovered = verify()
    assert.equal(recovered.status, 0, recovered.stderr)
    assert.equal(Number(readFileSync(counter, 'utf8')), 3)
    rmSync(counter)
    const rejected = verify({ TRADA_TEST_ALWAYS_STALE: '1' })
    assert.notEqual(rejected.status, 0)
    assert.match(rejected.stderr, /Public artifact mismatch/)
    assert.equal(Number(readFileSync(counter, 'utf8')), 3)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('successive frontend dependency upgrades survive candidate cleanup and reject saved-source drift',()=>{
  const f=fixture()
  try{
    const workspace='frontend/apps/richer'
    const rootPackage={private:true,workspaces:['frontend/apps/*']}
    const dependencySources=version=>({
      'package.json':JSON.stringify(rootPackage),
      'package-lock.json':JSON.stringify({lockfileVersion:3,packages:{'':{workspaces:rootPackage.workspaces},[workspace]:{dependencies:{chart:'1'}},'node_modules/chart':{version:String(version)}}}),
      [workspace+'/package.json']:JSON.stringify({name:'richer',dependencies:{chart:'1'}}),
    })
    const gitEntry=bytes=>'100644:'+createHash('sha1').update(`blob ${Buffer.byteLength(bytes)}\0`).update(bytes).digest('hex')
    const writeInputs=(root,version,sha)=>{
      const source=dependencySources(version)
      const inv=inventory(sha,Object.fromEntries(Object.entries(source).map(([file,text])=>[file,gitEntry(text)])))
      for(const[file,text]of Object.entries(source)){mkdirSync(path.dirname(path.join(root,file)),{recursive:true});writeFileSync(path.join(root,file),text)}
      atomicJson(path.join(root,'.trada-source.json'),inv)
      atomicJson(path.join(root,'.trada-release.json'),identity(sha))
      return inv
    }
    writeInputs(f.runtime,1,commit(1))
    const first=writeInputs(f.candidate,2,commit(2))
    assert.equal(selectPlan(f.runtime,f.candidate,f.state,commit(2)).mode,'frontend')
    const state=spawnSync(process.execPath,[script,'state',f.state,path.join(f.candidate,'.trada-source.json'),commit(1),'runtime-1','richer',f.live,path.join(f.root,'backup')],{encoding:'utf8'})
    assert.equal(state.status,0,state.stderr)
    assert.deepEqual(readEffectiveSourceState(f.runtime,f.state,'richer',f.live).baseline,first)
    rmSync(f.candidate,{recursive:true,force:true})
    mkdirSync(path.join(f.candidate,'trada/foundation/shared/src'),{recursive:true})
    atomicJson(path.join(f.candidate,'trada/foundation/shared/src/app-manifest.json'),manifest)
    writeInputs(f.candidate,3,commit(3))
    assert.equal(selectPlan(f.runtime,f.candidate,f.state,commit(3),'richer',f.live).mode,'frontend')
    const saved=JSON.parse(readFileSync(f.state));saved.dependencySources['package-lock.json']='{}';atomicJson(f.state,saved)
    assert.equal(readEffectiveSourceState(f.runtime,f.state,'richer',f.live).mode,'blocked')
  }finally{rmSync(f.root,{recursive:true,force:true})}
})


test('server primary reviewed plan matches local admission and verifies the same candidate bytes', () => {
  const f = fixture()
  try {
    const runtime = 'backend/apps/folio/server/primaryRuntime.ts'
    const env = 'backend/apps/folio/.env.example'
    const size = 'trada/tooling/file-size-baseline.json'
    const baseline = inventory(commit(1), {})
    const candidate = inventory(commit(2), {})
    baseline.files = { [runtime]: `100644:${commit(1)}`, [env]: `100644:${commit(1)}`, [size]: `100644:${commit(1)}` }
    candidate.files = {}
    for (const file of [runtime, env, size]) {
      const bytes = Buffer.from(`primary candidate ${file}\n`)
      const absolute = path.join(f.candidate, file)
      mkdirSync(path.dirname(absolute), { recursive: true })
      writeFileSync(absolute, bytes)
      candidate.files[file] = `100644:${createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')}`
    }
    atomicJson(path.join(f.runtime, '.trada-source.json'), baseline)
    atomicJson(path.join(f.candidate, '.trada-source.json'), candidate)
    const receipt = path.join(f.root, 'primary-review.json')
    atomicJson(receipt, createPrimaryReviewedReceipt(commit(1), baseline, candidate, [env, size]))
    const review = () => selectReviewedFullPlan(f.runtime, f.candidate, f.state, commit(2), receipt)
    assert.equal(review().mode, 'full')
    writeFileSync(path.join(f.candidate, runtime), 'unexpected primary runtime')
    assert.throws(review, /Candidate file differs/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})
