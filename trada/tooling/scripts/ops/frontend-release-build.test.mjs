import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildConcurrency, createBuildPlan, runBuilds } from './frontend-release-build.mjs'

const GiB = 1024 ** 3
const manifest = JSON.parse(await readFile('trada/foundation/shared/src/app-manifest.json', 'utf8'))
const runner = path.resolve('trada/tooling/scripts/ops/frontend-release-build.mjs')
const deferred = () => {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

test('installation includes target frontend build dependencies without backend or root workspaces', () => {
  const plan = createBuildPlan(manifest, ['richer', 'stoka'])
  assert.deepEqual(plan.apps.map(({ key }) => key), ['richer', 'stoka'])
  assert.ok(plan.installArgs.includes('./trada/design-system'))
  assert.ok(!plan.installArgs.some(arg => arg.startsWith('./backend/')))
  assert.ok(plan.installArgs.includes('--include-workspace-root=false'))
  assert.ok(createBuildPlan(manifest, ['formdesk']).installArgs.includes('./packages/formdesk-domain'))
  assert.ok(createBuildPlan(manifest, ['passauth']).installArgs.includes('./frontend/apps/platform'))
  for (const keys of [[], ['richer', 'richer'], ['unknown']]) assert.throws(() => createBuildPlan(manifest, keys))
})

test('parallelism reserves memory, respects CPU capacity and never exceeds two builds', () => {
  for (const capacity of [
    { cpuCount: 1, memoryBytes: 64 * GiB }, { cpuCount: 1.5, memoryBytes: 64 * GiB },
    { cpuCount: 8, memoryBytes: 4.9 * GiB }, { cpuCount: 8, memoryBytes: 0 },
    { cpuCount: NaN, memoryBytes: 64 * GiB }, { cpuCount: 8, memoryBytes: NaN },
  ]) assert.equal(buildConcurrency(capacity), 1)
  assert.equal(buildConcurrency({ cpuCount: 2, memoryBytes: 5 * GiB }), 2)
  assert.equal(buildConcurrency({ cpuCount: 64, memoryBytes: 128 * GiB }), 2)
})

test('scheduler overlaps independent builds, bounds workers and drains before success', async () => {
  const gates = [deferred(), deferred(), deferred()]
  const started = []
  let settled = false
  const result = runBuilds([0, 1, 2], 2, async (index) => { started.push(index); await gates[index].promise }).then(() => { settled = true })
  assert.deepEqual(started, [0, 1])
  gates[1].resolve()
  await new Promise(setImmediate)
  assert.deepEqual(started, [0, 1, 2])
  gates[2].resolve()
  await new Promise(setImmediate)
  assert.equal(settled, false)
  gates[0].resolve()
  await result
  assert.equal(settled, true)
})

test('first observed failure stops queued work and drains all started builds before rejecting', async () => {
  const gate = deferred()
  const started = []
  let settled = false
  const result = runBuilds([0, 1, 2, 3], 2, async (index) => {
    started.push(index)
    if (index === 0) await gate.promise
    throw new Error(`failure-${index}`)
  }).catch((error) => { settled = true; return error })
  await new Promise(setImmediate)
  assert.deepEqual(started, [0, 1])
  assert.equal(settled, false)
  gate.resolve()
  assert.match((await result).message, /failure-0/)
  assert.deepEqual(started, [0, 1])
})

test('serial mode starts no later build after failure', async () => {
  const started = []
  await assert.rejects(runBuilds([0, 1], 1, async (index) => { started.push(index); throw new Error('failed') }))
  assert.deepEqual(started, [0])
})

for (const interruption of ['SIGTERM', 'closed output pipe']) {
test(`${interruption} drains the npm process group, kills a resistant grandchild and stops queued work`, { timeout: 15000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-build-cancel-'))
  let child
  let grandchildPid
  try {
    await mkdir(path.join(root, 'trada/foundation/shared/src'), { recursive: true })
    await mkdir(path.join(root, 'bin'))
    await writeFile(path.join(root, 'trada/foundation/shared/src/app-manifest.json'), JSON.stringify(manifest))
    const { execFileSync } = await import('node:child_process')
    const files = execFileSync('git', ['ls-files', '**/package.json'], {encoding:'utf8'}).trim().split('\n')
    for (const file of files) {
      await mkdir(path.dirname(path.join(root, file)), {recursive:true})
      await writeFile(path.join(root, file), await readFile(file))
    }
    const marker = path.join(root, 'grandchild.pid')
    const heartbeat = path.join(root, 'heartbeat')
    const npm = path.join(root, 'bin/npm')
    await writeFile(npm, `#!${process.execPath}
const { spawn } = require('node:child_process')
const fs = require('node:fs')
fs.writeFileSync(${JSON.stringify(path.join(root, 'npm.calls'))}, process.argv.slice(2).join(' '))
const code = 'process.on("SIGTERM", () => {}); setInterval(() => { require("node:fs").writeFileSync(process.argv[1], String(Date.now())); console.log("building") }, 20)'
const worker = spawn(process.execPath, ['-e', code, ${JSON.stringify(heartbeat)}], {stdio:'inherit'})
fs.writeFileSync(${JSON.stringify(marker)}, String(worker.pid))
setInterval(() => {}, 1000)
`)
    await chmod(npm, 0o755)
    child = spawn(process.execPath, [runner, root, 'richer'], { env: { ...process.env, PATH: `${path.join(root, 'bin')}:${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (data) => { output += data })
    child.stderr.on('data', (data) => { output += data })
    const completion = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })))
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await readFile(heartbeat, 'utf8').catch(() => '')) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    grandchildPid = Number(await readFile(marker, 'utf8'))
    await readFile(heartbeat, 'utf8')
    if (interruption === 'SIGTERM') child.kill('SIGTERM')
    else child.stdout.destroy()
    assert.deepEqual(await completion, { code: 143, signal: null }, output)
    const lastBeat = await readFile(heartbeat, 'utf8')
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(await readFile(heartbeat, 'utf8'), lastBeat)
    assert.doesNotMatch(output, /frontend-build:(shared|ui|richer).*start/)
  } finally {
    child?.kill('SIGKILL')
    if (grandchildPid) { try { process.kill(grandchildPid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error } }
    await rm(root, { recursive: true, force: true })
  }
})
}
