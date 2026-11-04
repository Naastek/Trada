import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { BASELINE_PATH, checkFileSizes, countPhysicalLines, evaluateFileSizes, isSizeCheckedFile, validateBaseline } from './check-file-size.mjs'

const legacy = 'frontend/apps/example/src/Legacy.tsx'
const added = 'backend/apps/example/server/new.ts'
const baseline = files => ({ version: 1, limit: 1000, files })
const content = count => 'line\n'.repeat(count)

test('physical lines include blanks and an unterminated last line across line endings', () => {
  for (const [source, lines] of [['', 0], ['one', 1], ['one\n', 1], ['\n', 1], ['one\n\ntwo', 3], ['one\r\ntwo\r\n', 2], ['one\rtwo', 2]]) {
    assert.equal(countPhysicalLines(source), lines)
  }
})

test('size scope covers app runtime, tests, styles and SQL but excludes generated JSON snapshots', () => {
  for (const file of [legacy, added, 'backend/apps/a/server/app.test.ts', 'frontend/apps/a/style.css', 'backend/apps/a/drizzle/001.sql', 'trada/tooling/scripts/ops/check.mjs', 'trada/design-system/src/form.tsx', 'trada/design-system/test/example.test.mjs']) assert.equal(isSizeCheckedFile(file), true)
  for (const file of ['backend/apps/a/drizzle/meta/0001_snapshot.json', 'docs/long.md', 'packages/domain/src/index.ts', 'frontendish/app.ts', 'design-system/src/form.tsx', 'trada/tooling/config-presets/release.ts']) assert.equal(isSizeCheckedFile(file), false)
})

test('new files stop at 1000 and existing oversized files cannot grow', () => {
  assert.equal(evaluateFileSizes({ [legacy]: 1200, [added]: 1000 }, baseline({ [legacy]: 1200 }), { [legacy]: 1200 }).ok, true)
  const report = evaluateFileSizes({ [legacy]: 1201, [added]: 1001 }, baseline({ [legacy]: 1200 }), { [legacy]: 1200 })
  assert.equal(report.ok, false)
  assert.equal(report.violations.length, 2)
})

test('shrinking and deletion require tightening the baseline; later growth cannot reclaim headroom', () => {
  assert.match(evaluateFileSizes({ [legacy]: 1100 }, baseline({ [legacy]: 1200 }), { [legacy]: 1200 }).violations[0], /lower the baseline/)
  assert.equal(evaluateFileSizes({ [legacy]: 1100 }, baseline({ [legacy]: 1100 }), { [legacy]: 1200 }).ok, true)
  for (const counts of [{}, { [legacy]: 1000 }]) {
    assert.match(evaluateFileSizes(counts, baseline({ [legacy]: 1200 }), { [legacy]: 1200 }).violations[0], /remove the retired baseline/)
    assert.equal(evaluateFileSizes(counts, baseline({}), { [legacy]: 1200 }).ok, true)
  }
  assert.equal(evaluateFileSizes({ [legacy]: 1200 }, baseline({ [legacy]: 1200 }), { [legacy]: 1100 }).ok, false)
  assert.equal(evaluateFileSizes({ [added]: 1200 }, baseline({ [added]: 1200 }), {}).ok, false)
})

test('invalid baseline schemas, limits and path escapes fail closed', () => {
  for (const value of [null, {}, { ...baseline({}), limit: 2000 }, baseline([]), baseline({ '../outside.ts': 1200 }), baseline({ 'frontend/../outside.ts': 1200 }), baseline({ [legacy]: 1000 }), baseline({ [legacy]: '1200' })]) {
    assert.throws(() => validateBaseline(value), /Invalid file-size baseline/)
  }
})

async function fixture(t, { withBaseline = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-file-size-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const write = async (file, text) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), text)
  }
  const commit = () => {
    git('add', '.')
    git('-c', 'user.name=Size Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Record fixture')
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q')
  await write(legacy, content(1200))
  if (withBaseline) await write(BASELINE_PATH, JSON.stringify(baseline({ [legacy]: 1200 })))
  const base = commit()
  await write(BASELINE_PATH, JSON.stringify(baseline({ [legacy]: 1200 })))
  return { root, write, commit, base }
}

test('first adoption verifies exceptions against real base sources and scans untracked files', async t => {
  const f = await fixture(t)
  assert.equal((await checkFileSizes({ root: f.root, base: f.base })).ok, true)
  await f.write(added, content(1001))
  assert.equal((await checkFileSizes({ root: f.root, base: f.base })).ok, false)
  await f.write(BASELINE_PATH, JSON.stringify(baseline({ [legacy]: 1200, [added]: 1001 })))
  assert.match((await checkFileSizes({ root: f.root, base: f.base })).violations[0], /cannot add an oversized file/)
  await f.write(BASELINE_PATH, JSON.stringify(baseline({ [legacy]: 1201 })))
  await f.write(legacy, content(1201))
  assert.match((await checkFileSizes({ root: f.root, base: f.base })).violations[0], /increase its allowance/)
})

test('scope extension adopts only files already oversized at a base with a baseline', async t => {
  const f = await fixture(t, { withBaseline: true })
  const existing = 'trada/tooling/scripts/existing.mjs'
  const small = 'trada/tooling/scripts/small.mjs'
  const created = 'trada/tooling/scripts/created.mjs'
  await f.write(existing, content(1200))
  await f.write(small, content(1000))
  const base = f.commit()
  await f.write(BASELINE_PATH, JSON.stringify(baseline({ [legacy]: 1200, [existing]: 1200 })))
  assert.equal((await checkFileSizes({ root: f.root, base })).ok, true)
  for (const file of [small, created]) {
    await f.write(file, content(1001))
    await f.write(BASELINE_PATH, JSON.stringify(baseline({ [legacy]: 1200, [existing]: 1200, [file]: 1001 })))
    assert.match((await checkFileSizes({ root: f.root, base })).violations.join('\n'), /cannot add an oversized file/)
    await rm(path.join(f.root, file))
  }
  await f.write(existing, content(1201))
  await f.write(BASELINE_PATH, JSON.stringify(baseline({ [legacy]: 1200, [existing]: 1201 })))
  assert.match((await checkFileSizes({ root: f.root, base })).violations.join('\n'), /increase its allowance/)
})

test('a committed increase cannot validate itself when CI supplies the prior commit', async t => {
  const f = await fixture(t, { withBaseline: true })
  await f.write(legacy, content(1201))
  await f.write(BASELINE_PATH, JSON.stringify(baseline({ [legacy]: 1201 })))
  f.commit()
  assert.equal((await checkFileSizes({ root: f.root, base: f.base })).ok, false)
})

test('uncommitted deletion requires removing the exception and ignored generated files stay out', async t => {
  const f = await fixture(t, { withBaseline: true })
  await rm(path.join(f.root, legacy))
  assert.equal((await checkFileSizes({ root: f.root, base: f.base })).ok, false)
  await f.write(BASELINE_PATH, JSON.stringify(baseline({})))
  await f.write('.gitignore', 'frontend/apps/example/dist/\n')
  await f.write('frontend/apps/example/dist/generated.js', content(2000))
  await f.write('backend/apps/example/drizzle/meta/0000_snapshot.json', content(2000))
  assert.equal((await checkFileSizes({ root: f.root, base: f.base })).ok, true)
})

test('actual CLI exits nonzero for growth, invalid bases, corrupt baseline and unknown options', async t => {
  const f = await fixture(t, { withBaseline: true })
  const script = path.join(f.root, 'trada/tooling/scripts/check-file-size.mjs')
  await mkdir(path.dirname(script), { recursive: true })
  await copyFile(new URL('./check-file-size.mjs', import.meta.url), script)
  const env = { ...process.env }
  delete env.TRADA_FILE_SIZE_BASE
  const run = (args = [], overrides = {}) => spawnSync(process.execPath, [script, ...args], { cwd: f.root, env: { ...env, ...overrides }, encoding: 'utf8' })
  assert.equal(run().status, 0)
  for (const base of ['', '0'.repeat(40), 'missing-reference']) assert.equal(run(['--base', base]).status, 1, `base ${JSON.stringify(base)} must fail`)
  assert.equal(run([], { TRADA_FILE_SIZE_BASE: '' }).status, 1)
  assert.equal(run(['--update-baseline']).status, 1)
  await f.write(added, content(1001))
  assert.equal(run().status, 1)
  await f.write(BASELINE_PATH, '{broken')
  assert.equal(run().status, 1)
})

test('the actual architecture CLI still runs in a Gitless release tree', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-file-size-archive-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const write = async (file, source) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), source)
  }
  // Stub unrelated architecture checks; execute the actual entrypoint and size
  // checker so adding a Git-history requirement back to build fails this test.
  await write('trada/tooling/scripts/check-boundaries.mjs', 'export async function evaluateDependencyBoundaries() { return {ok:true, scannedFiles:0, scannedManifests:0} }')
  await write('trada/tooling/scripts/ops/verify-release-coverage.mjs', 'export async function verifyReleaseCoverage() {}')
  await write('trada/foundation/shared/scripts/generate-app-manifest.mjs', 'export async function evaluateAppManifestArtifacts() { return {ok:true} }')
  await write(BASELINE_PATH, JSON.stringify(baseline({})))
  for (const file of ['verify-architecture.mjs', 'check-file-size.mjs']) {
    await copyFile(new URL(file, import.meta.url), path.join(root, 'trada/tooling/scripts', file))
  }
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(root) }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  const result = spawnSync(process.execPath, [path.join(root, 'trada/tooling/scripts/verify-architecture.mjs')], { cwd: root, env, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Architecture verification: ok/)
  assert.match(result.stdout, /Release maintenance\/backup coverage: ok/)
})


test('explicit full-history audit recovers an unknown push base without admitting raised allowances',async t=>{
  const f=await fixture(t)
  f.commit()
  assert.equal((await checkFileSizes({root:f.root,base:'0'.repeat(40),auditHistory:true})).ok,true)
  await f.write(legacy,content(1201))
  await f.write(BASELINE_PATH,JSON.stringify(baseline({[legacy]:1201})))
  f.commit()
  await assert.rejects(checkFileSizes({root:f.root,auditHistory:true}),/Historical file-size allowance/)
  await f.write(legacy,content(1200))
  await f.write(BASELINE_PATH,JSON.stringify(baseline({[legacy]:1200})))
  f.commit()
  await assert.rejects(checkFileSizes({root:f.root,auditHistory:true}),/Historical file-size allowance/)
})

test('history audit still rejects an uncommitted oversized exception',async t=>{
  const f=await fixture(t)
  f.commit()
  await f.write(added,content(1001))
  await f.write(BASELINE_PATH,JSON.stringify(baseline({[legacy]:1200,[added]:1001})))
  assert.equal((await checkFileSizes({root:f.root,auditHistory:true})).ok,false)
})
