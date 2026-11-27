import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync, realpathSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { artifactInventory, assertAppScope, atomicJson, carryPreviousHashedAssets, isCarryableHashedAsset, parseReleaseResult, recordFullRetained, relocatedMigrationPaths, selectPlan, readEffectiveSourceState, validateWebRoot, validateCandidateWebRoot, validateStaticParent, verifyFullStaticWithRetained } from './frontend-release-artifacts.mjs'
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

test('isCarryableHashedAsset admits Vite and Stoka hashed assets and rejects unhashed or unsafe files', () => {
  for (const ok of [
    'assets/index-B7k2x9Qa.js',
    'assets/index-B7k2x9Qa.js.gz',
    'assets/pdf.worker.min-Ck9x12ab.mjs',
    'assets/pdf.worker.min-Ck9x12ab.mjs.gz',
    'assets/style-1a2b3c4d.css',
    'assets/style-1a2b3c4d.css.gz',
    'assets/inter-latin-400-normal-abcdef12.woff2',
    'assets/OrdersPage-C4x8Lp2N-date-picker.js',
  ]) assert.equal(isCarryableHashedAsset(ok), true, ok)

  for (const bad of [
    'index.html',
    'index.html.gz',
    'release-metadata.json',
    'main.js',
    'assets/favicon.svg',
    'assets/trada-favicon.svg',
    'assets/plain.js',
    'assets/plain.js.gz',
    'assets/.env-12345678.js',
    'assets/app-12345678.test.js',
    'assets/secret-12345678.key',
    'assets/../index-12345678.js',
  ]) assert.equal(isCarryableHashedAsset(bad), false, bad)
})

test('hashed asset carry-over enforces 1-generation retention, baseline digest verification, and nested-dir recovery equality', () => {
  const f = fixture()
  try {
    const v1Dist = path.join(f.runtime, 'frontend', 'apps', 'richer', 'dist')
    const v1Live = path.join(f.root, 'live-v1')
    const v2Stage = path.join(f.root, 'stage-v2')
    const v3Stage = path.join(f.root, 'stage-v3')
    for (const dir of [v1Dist, v1Live, v2Stage, v3Stage]) mkdirSync(path.join(dir, 'assets'), { recursive: true })

    // Seed V1 in both the immutable full-release dist and live (including nested assets/a/* alongside assets/a-long-*).
    for (const dir of [v1Dist, v1Live]) {
      mkdirSync(path.join(dir, 'assets', 'a'), { recursive: true })
      writeFileSync(path.join(dir, 'index.html'), '<html>v1</html>')
      atomicJson(path.join(dir, 'release-metadata.json'), identity(commit(1), 'richer'))
      writeFileSync(path.join(dir, 'assets/a/thing-1111aaaa.js'), 'nested v1 chunk')
      writeFileSync(path.join(dir, 'assets/a-long-aaaa1111.js'), 'sibling v1 chunk')
      writeFileSync(path.join(dir, 'assets/vendor-99999999.js'), 'shared vendor')
      writeFileSync(path.join(dir, 'assets/favicon.svg'), '<svg/>')
    }

    writeFileSync(path.join(v2Stage, 'index.html'), '<html>v2</html>')
    atomicJson(path.join(v2Stage, 'release-metadata.json'), identity(commit(2), 'richer'))
    writeFileSync(path.join(v2Stage, 'assets/app-bbbb2222.js'), 'v2 app')
    writeFileSync(path.join(v2Stage, 'assets/vendor-99999999.js'), 'shared vendor')

    // Drift on the first scoped release after a full release (no frontend-source.json):
    // 1) modified live chunk must be rejected before copying;
    writeFileSync(path.join(v1Live, 'assets/a-long-aaaa1111.js'), 'tampered v1 chunk')
    assert.throws(
      () => carryPreviousHashedAssets(v1Live, v2Stage, 'richer', { stateFile: f.state, runtimeRoot: f.runtime }),
      /drifted from baseline release/,
    )
    writeFileSync(path.join(v1Live, 'assets/a-long-aaaa1111.js'), 'sibling v1 chunk')
    // 2) unexpected hash-shaped file planted in live must also be rejected;
    writeFileSync(path.join(v1Live, 'assets/injected-deadbeef.js'), 'untrusted')
    assert.throws(
      () => carryPreviousHashedAssets(v1Live, v2Stage, 'richer', { stateFile: f.state, runtimeRoot: f.runtime }),
      /drifted from baseline release/,
    )
    rmSync(path.join(v1Live, 'assets/injected-deadbeef.js'))

    // Clean first carry verifies against immutable v1Dist and copies only V1-owned hashed assets.
    const r2 = carryPreviousHashedAssets(v1Live, v2Stage, 'richer', { stateFile: f.state, runtimeRoot: f.runtime })
    assert.deepEqual(r2.retainedAssets, ['assets/a-long-aaaa1111.js', 'assets/a/thing-1111aaaa.js'])
    assert.equal(readFileSync(path.join(v2Stage, 'assets/a-long-aaaa1111.js'), 'utf8'), 'sibling v1 chunk')
    assert.equal(readFileSync(path.join(v2Stage, 'assets/a/thing-1111aaaa.js'), 'utf8'), 'nested v1 chunk')
    assert.equal(readFileSync(path.join(v2Stage, 'assets/vendor-99999999.js'), 'utf8'), 'shared vendor')
    assert.throws(() => readFileSync(path.join(v2Stage, 'assets/favicon.svg')), /ENOENT/)

    // Persist V2 state with retainedAssets and confirm readEffectiveSourceState accepts it without frontend-state-invalid.
    const overlayV2 = inventory(commit(2), { 'frontend/apps/richer/src/App.tsx': `100644:${commit(2)}` })
    atomicJson(f.state, {
      schemaVersion: 1,
      runtimeCommit: commit(1),
      runtimeRelease: 'runtime-1',
      inventory: overlayV2,
      frontends: {
        richer: {
          commit: commit(2),
          live: v2Stage,
          artifacts: artifactInventory(v2Stage),
          retainedAssets: r2.retainedAssets,
        },
      },
    })
    assert.equal(readEffectiveSourceState(f.runtime, f.state, 'richer', v2Stage).baseline.commit, commit(2))

    // V3 drops V1 (N-2) and carries V2's own assets (including vendor-99999999.js which V2 built itself!).
    writeFileSync(path.join(v3Stage, 'index.html'), '<html>v3</html>')
    atomicJson(path.join(v3Stage, 'release-metadata.json'), identity(commit(3), 'richer'))
    writeFileSync(path.join(v3Stage, 'assets/app-cccc3333.js'), 'v3 app')
    const r3 = carryPreviousHashedAssets(v2Stage, v3Stage, 'richer', { stateFile: f.state, runtimeRoot: f.runtime })
    assert.deepEqual(r3.retainedAssets, ['assets/app-bbbb2222.js', 'assets/vendor-99999999.js'])
    assert.throws(() => readFileSync(path.join(v3Stage, 'assets/a-long-aaaa1111.js')), /ENOENT/)
    assert.throws(() => readFileSync(path.join(v3Stage, 'assets/a/thing-1111aaaa.js')), /ENOENT/)

    // Tampered retainedAssets fails closed as frontend-state-invalid.
    const broken = JSON.parse(readFileSync(f.state, 'utf8'))
    broken.frontends.richer.retainedAssets = ['assets/missing-deadbeef.js']
    atomicJson(f.state, broken)
    assert.deepEqual(readEffectiveSourceState(f.runtime, f.state, 'richer', v2Stage).reasons, ['frontend-state-invalid'])

    // Full release manifest (.trada-static-retained.json) bridges full -> frontend retention and
    // order-independent recovery verification even when nested `assets/a/thing-*` coexists with `assets/a-long-*`.
    const fullRollback = path.join(f.root, 'full-rollback')
    mkdirSync(fullRollback)
    atomicJson(path.join(fullRollback, 'full-retained-richer.json'), r2)
    const fullManifest = path.join(f.runtime, '.trada-static-retained.json')
    recordFullRetained(fullManifest, fullRollback)
    const v2Dist = path.join(f.root, 'dist-v2')
    mkdirSync(path.join(v2Dist, 'assets'), { recursive: true })
    writeFileSync(path.join(v2Dist, 'index.html'), '<html>v2</html>')
    atomicJson(path.join(v2Dist, 'release-metadata.json'), identity(commit(2), 'richer'))
    writeFileSync(path.join(v2Dist, 'assets/app-bbbb2222.js'), 'v2 app')
    writeFileSync(path.join(v2Dist, 'assets/vendor-99999999.js'), 'shared vendor')
    verifyFullStaticWithRetained(v2Dist, v2Stage, 'richer', fullManifest)
    writeFileSync(path.join(v2Stage, 'assets/a/thing-1111aaaa.js'), 'tampered nested')
    assert.throws(() => verifyFullStaticWithRetained(v2Dist, v2Stage, 'richer', fullManifest), /Full static bytes differ/)
  } finally {
    rmSync(f.root, { recursive: true, force: true })
  }
})

test('public-selector verifies /trada/ and exposed selector assets while skipping unserved font docs', () => {
  const f = fixture()
  try {
    const selectorDir = path.join(f.root, 'selector')
    mkdirSync(path.join(selectorDir, 'fonts', 'hanken-grotesk'), { recursive: true })
    writeFileSync(path.join(selectorDir, 'index.html'), '<html>selector</html>\n')
    writeFileSync(path.join(selectorDir, 'install.js'), 'console.log("install")\n')
    writeFileSync(path.join(selectorDir, 'fonts', 'hanken-grotesk', 'face.css'), '@font-face {}\n')
    writeFileSync(path.join(selectorDir, 'fonts', 'README.md'), 'unserved doc\n')
    writeFileSync(path.join(selectorDir, 'fonts', 'hanken-grotesk', 'LICENSE'), 'unserved license\n')
    const bin = path.join(f.root, 'bin')
    const requested = path.join(f.root, 'requested.log')
    mkdirSync(bin)
    const curl = path.join(bin, 'curl')
    writeFileSync(curl, `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const url = process.argv.at(-1)
fs.appendFileSync(process.env.TRADA_TEST_LOG, url + '\\n')
const suffix = url.replace(/^https:\\/\\/fixture\\.invalid\\/trada\\//, '')
const file = suffix === '' ? 'index.html' : suffix
if (process.env.TRADA_TEST_STALE === '1') process.stdout.write('stale')
else process.stdout.write(fs.readFileSync(path.join(process.env.TRADA_TEST_SELECTOR, file)))
`)
    chmodSync(curl, 0o755)
    const run = (extra = {}) => spawnSync(process.execPath, [script, 'public-selector', selectorDir, 'https://fixture.invalid'], {
      encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TRADA_TEST_LOG: requested, TRADA_TEST_SELECTOR: selectorDir, ...extra },
    })
    const ok = run()
    assert.equal(ok.status, 0, ok.stderr)
    const urls = readFileSync(requested, 'utf8').trim().split('\n').sort()
    assert.deepEqual(urls, [
      'https://fixture.invalid/trada/fonts/hanken-grotesk/face.css',
      'https://fixture.invalid/trada/install.js',
    ])
    const bad = run({ TRADA_TEST_STALE: '1' })
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /Public selector artifact mismatch/)
  } finally {
    rmSync(f.root, { recursive: true, force: true })
  }
})
