import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { collectVerification, fullStages, sourceIdentity } from './verification-collect.mjs'

function fixture() {
  const owned = mkdtempSync(path.join(tmpdir(), 'trada-collector-fixture-')), root = path.join(owned, 'repo')
  mkdirSync(root)
  const git = (...args) => { const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); return result.stdout.trim() }
  git('init', '--quiet')
  writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n.cache/\nexecution-count.txt\n')
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { 'verify:full': 'node --test sample.test.mjs' } }))
  writeFileSync(path.join(root, 'sample.test.mjs'), "import {test} from 'node:test'; test('outer', async t => {await t.test('nested', () => {})}); test.skip('skip remains visible', () => {})\n")
  git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture')
  return { root, owned, git, cleanup: () => rmSync(owned, { recursive: true, force: true }) }
}

test('source identity hashes all real source and never labels dirty contents as a committed SHA', () => {
  const item = fixture()
  try {
    const before = sourceIdentity(item.root)
    assert.equal(before.committedSha, before.baseHead)
    writeFileSync(path.join(item.root, 'new.txt'), 'dirty')
    const after = sourceIdentity(item.root)
    assert.equal(after.baseHead, before.baseHead); assert.equal(after.committedSha, null)
    assert.notEqual(after.sourceId, before.sourceId)
    item.git('add', 'new.txt')
    assert.equal(sourceIdentity(item.root).sourceId, after.sourceId)
    symlinkSync('/outside/not-read', path.join(item.root, 'link'))
    assert.throws(() => sourceIdentity(item.root), /symlink/)
  } finally { item.cleanup() }
})

test('only exact aggregate semantics without lifecycle hooks allow expanded full stages', () => {
  const scripts = { 'verify:full': 'npm run test && npm run lint && npm run build:web:apps && npm run build:api:apps', test: 'npm run check:file-size && npm run verify:architecture && npm run test:web && npm run test:api && npm run test:ops:core', lint: 'npm run lint:packages && npm run lint:web && npm run lint:api' }
  assert.deepEqual(fullStages(scripts).commands.map(stage => stage.name), ['check:file-size', 'verify:architecture', 'test:web', 'test:api', 'test:ops:core', 'lint:packages', 'lint:web', 'lint:api', 'build:web:apps', 'build:api:apps'])
  assert.deepEqual(fullStages({ ...scripts, test: scripts.test.replace('npm run check:file-size && ', '') }).commands.map(stage => stage.name), ['verify:full'])
  assert.deepEqual(fullStages({ ...scripts, pretest: 'echo required' }).commands.map(stage => stage.name), ['verify:full'])
  assert.deepEqual(fullStages({ ...scripts, lint: 'custom' }).commands.map(stage => stage.name), ['verify:full'])
})

test('the current repository aggregate includes the file-size gate in its expanded collection', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
  const plan = fullStages(scripts)
  assert.equal(plan.mode, 'expanded-equivalent-full')
  assert.equal(plan.commands.length, 10)
  assert.equal(plan.commands[0].name, 'check:file-size')
})

test('real Node subprocess retains nested/skip results with explicitly non-independent discovery', async () => {
  const item = fixture()
  try {
    const output = path.join(item.owned, 'evidence')
    const report = await collectVerification({ root: item.root, output, execute: true })
    assert.equal(report.status, 'full-commands-passed', JSON.stringify(report))
    assert.equal(report.sourceBefore.committedSha, item.git('rev-parse', 'HEAD'))
    assert.equal(report.inputsStable, true)
    assert.equal(report.observations.nodeInvocations, 1)
    assert.equal(report.observations.skippedOrTodo, 1)
    assert.equal(report.observations.independentNodeInventory, false)
    const invocation = path.join(output, 'invocations', readdirSync(path.join(output, 'invocations'))[0])
    const events = readFileSync(path.join(invocation, 'node-events.jsonl'), 'utf8')
    assert.match(events, /nested/); assert.match(events, /reporter-end/)
    await assert.rejects(collectVerification({ root: item.root, output, execute: true }), /EEXIST/)
  } finally { item.cleanup() }
})

test('failure and source mutation stay failed; dry-run never executes the command', async () => {
  const item = fixture()
  try {
    writeFileSync(path.join(item.root, 'sample.test.mjs'), "import {test} from 'node:test'; test('failure', () => {throw Error('fixture failure')})")
    const dry = await collectVerification({ root: item.root, output: path.join(item.owned, 'plan') })
    assert.equal(dry.status, 'planned'); assert.equal(dry.stages[0].status, 'not-run'); assert.equal(dry.sourceBefore.committedSha, null)
    const failed = await collectVerification({ root: item.root, output: path.join(item.owned, 'failed'), execute: true })
    assert.equal(failed.status, 'failed'); assert.notEqual(failed.stages[0].exitCode, 0)
    writeFileSync(path.join(item.root, 'sample.test.mjs'), "import {writeFileSync} from 'node:fs'; writeFileSync('mutation.txt','changed')")
    const changed = await collectVerification({ root: item.root, output: path.join(item.owned, 'changed'), execute: true })
    assert.equal(changed.inputsStable, false); assert.equal(changed.status, 'failed')
  } finally { item.cleanup() }
})

test('real installed Vitest writes original JSON results and executes top-level code only once', async () => {
  const item = fixture()
  try {
    const cli = fileURLToPath(new URL('../../../node_modules/vitest/vitest.mjs', import.meta.url))
    const api = new URL('../../../node_modules/vitest/dist/index.js', import.meta.url).href
    writeFileSync(path.join(item.root, 'tiny.test.mjs'), `import {test,expect} from ${JSON.stringify(api)}; import {existsSync,readFileSync,writeFileSync} from 'node:fs'; writeFileSync('execution-count.txt', String((existsSync('execution-count.txt') ? Number(readFileSync('execution-count.txt','utf8')) : 0)+1)); test('synthetic tiny assertion', () => expect(2+2).toBe(4))\n`)
    writeFileSync(path.join(item.root, 'vitest.config.mjs'), "export default {cacheDir: '.cache', test: {include: ['tiny.test.mjs'], fileParallelism: false, maxWorkers: 1}}\n")
    // Shell path in this synthetic fixture is single-quoted, never interpolated unescaped.
    const quoted = "'" + cli.replaceAll("'", "'\\''") + "'"
    writeFileSync(path.join(item.root, 'package.json'), JSON.stringify({ type: 'module', scripts: { 'verify:full': `node ${quoted} run --config vitest.config.mjs` } }))
    const output = path.join(item.owned, 'vitest-evidence')
    const report = await collectVerification({ root: item.root, output, execute: true })
    assert.equal(report.status, 'full-commands-passed', JSON.stringify(report))
    assert.equal(report.observations.vitestInvocations, 1)
    const directory = path.join(output, 'invocations', readdirSync(path.join(output, 'invocations'))[0])
    const invocation = JSON.parse(readFileSync(path.join(directory, 'invocation.json')))
    const inventory = JSON.parse(readFileSync(path.join(directory, 'observed-inventory.json')))
    const results = JSON.parse(readFileSync(path.join(directory, 'vitest-results.json')))
    assert.equal(inventory.tests.length, 1); assert.equal(results.numPassedTests, 1)
    assert.equal(invocation.inventory.independent, false)
    assert.equal(readFileSync(path.join(item.root, 'execution-count.txt'), 'utf8'), '1')
  } finally { item.cleanup() }
})


test('ordinary node children keep the signalled PID and cleanup handler through capture PATH', async () => {
  const item = fixture()
  try {
    writeFileSync(path.join(item.root, 'sample.test.mjs'), `import {test} from 'node:test'; import assert from 'node:assert/strict'; import {spawn} from 'node:child_process'; import {once} from 'node:events';
      test('child PID and signal survive', {timeout: 5000}, async t => {
        const child = spawn('node', ['-e', "function fixtureTermHandler(){process.exit(23)};process.on('SIGTERM',fixtureTermHandler);console.log(JSON.stringify({pid:process.pid,handlerReady:process.listeners('SIGTERM').includes(fixtureTermHandler)}));setInterval(()=>{},1000)"], {stdio:['ignore','pipe','pipe']});
        t.after(()=>{if(child.exitCode===null && child.signalCode===null) child.kill('SIGKILL')});
        const [bytes] = await once(child.stdout,'data'); const ready = JSON.parse(bytes.toString().trim());
        assert.equal(ready.pid,child.pid); assert.equal(ready.handlerReady,true);
        const exited = once(child,'exit'); child.kill('SIGTERM'); assert.deepEqual(await exited,[23,null]);
      });`)
    const report = await collectVerification({ root: item.root, output: path.join(item.owned, 'pid-evidence'), execute: true })
    assert.equal(report.status, 'full-commands-passed', JSON.stringify(report))
  } finally { item.cleanup() }
})
