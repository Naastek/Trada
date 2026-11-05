import assert from 'node:assert/strict'
import { cp, mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { spawn, spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { selectRecoveryCases } from './scaffold-recovery-shard.mjs'
import { runScaffoldChild } from './scaffold-test-process.mjs'
import { evaluateDependencyBoundaries } from './check-boundaries.mjs'
import {
  planTradaAppScaffold,
  runTradaAppScaffold,
} from './scaffold-trada-app.mjs'
import { evaluateAppManifestArtifacts } from '../../foundation/shared/scripts/generate-app-manifest.mjs'


import { repositoryRoot, validInput, forEachWithConcurrency, createFixture, createBuildFixture, linkFixtureDependencies, readJson, readLatestOwner, assertWriteFailsBeforeMutation } from './scaffold-trada-test-helpers.mjs'

test('recovery matrix scheduler stops new work after failure and drains active cleanup', async () => {
  const started = []
  let allowFirstFailure
  const firstFailureReady = new Promise((resolve) => { allowFirstFailure = resolve })
  let secondFinished = false

  await assert.rejects(
    forEachWithConcurrency([0, 1, 2], async (item) => {
      started.push(item)
      if (item === 0) {
        await firstFailureReady
        throw new Error('first recovery worker failed')
      }
      if (item === 1) {
        allowFirstFailure()
        await new Promise((resolve) => setTimeout(resolve, 20))
        secondFinished = true
      }
    }, 2),
    /first recovery worker failed/,
  )
  assert.deepEqual(started, [0, 1])
  assert.equal(secondFinished, true)
})

test('recovery child stops its process group when the test is cancelled', async () => {
  const controller = new AbortController()
  const child = runScaffoldChild(['-e', 'setInterval(() => {}, 1_000)'], { signal: controller.signal })
  await new Promise((resolve) => setTimeout(resolve, 20))
  controller.abort(new Error('test cancellation'))
  await assert.rejects(child, /test cancellation/)
})

test('recovery child kills a SIGTERM-ignoring descendant after its leader exits', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-scaffold-child-cancel-'))
  const descendantPidPath = path.join(root, 'descendant.pid')
  const controller = new AbortController()
  let descendantPid
  try {
    const child = runScaffoldChild(['-e', `
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const descendant = spawn(process.execPath, ['-e', ${JSON.stringify("process.on('SIGTERM', () => {}); setInterval(() => {}, 1_000)")}], { stdio: 'ignore' })
writeFileSync(${JSON.stringify(descendantPidPath)}, String(descendant.pid))
setInterval(() => {}, 1_000)
`], { signal: controller.signal })

    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        descendantPid = Number(await readFile(descendantPidPath, 'utf8'))
        break
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
    assert.ok(Number.isInteger(descendantPid) && descendantPid > 0, 'descendant process must start')
    controller.abort(new Error('test cancellation'))
    await assert.rejects(child, /test cancellation/)

    let descendantStopped = false
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        process.kill(descendantPid, 0)
        await new Promise((resolve) => setTimeout(resolve, 10))
      } catch (error) {
        if (error?.code !== 'ESRCH') throw error
        descendantStopped = true
        break
      }
    }
    assert.equal(descendantStopped, true, 'SIGKILL fallback must stop the descendant after its leader exits')
  } finally {
    if (descendantPid) {
      try {
        process.kill(descendantPid, 'SIGKILL')
      } catch (error) {
        if (error?.code !== 'ESRCH') throw error
      }
    }
    await rm(root, { recursive: true, force: true })
  }
})

test('recovery child rejects an already-aborted test signal without starting', async () => {
  const controller = new AbortController()
  controller.abort(new Error('already cancelled'))
  await assert.rejects(
    runScaffoldChild(['-e', 'process.exitCode = 0'], { signal: controller.signal }),
    /already cancelled/,
  )
})

for (const terminationSignal of ['SIGTERM', 'SIGINT']) {
  test(`CLI ${terminationSignal} drains both detached recovery process groups`, { timeout: 15_000 }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'trada-scaffold-cli-cancel-'))
    const records = []
    let runner
    let completion
    const alive = (pid) => {
      try { process.kill(pid, 0); return true }
      catch (error) { if (error?.code === 'ESRCH') return false; throw error }
    }
    const kill = (pid) => {
      try { process.kill(pid, 'SIGKILL') }
      catch (error) { if (error?.code !== 'ESRCH') throw error }
    }
    try {
      const readyPaths = [0, 1].map(index => path.join(root, `ready-${index}.json`))
      const childProgram = `
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
if (process.argv[2] === '1') process.on('SIGTERM', () => {})
const descendant = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
descendant.once('message', () => writeFileSync(process.argv[1], JSON.stringify({ child: process.pid, descendant: descendant.pid })))
setInterval(() => {}, 1000)
`
      const suite = path.join(root, 'worker.test.mjs')
      await writeFile(suite, `
import test from 'node:test'
import { runScaffoldChild } from ${JSON.stringify(new URL('./scaffold-test-process.mjs', import.meta.url).href)}
test('owns two detached recovery groups', async () => {
  await Promise.all(${JSON.stringify(readyPaths)}.map((ready, index) => runScaffoldChild(['-e', ${JSON.stringify(childProgram)}, ready, String(index)])))
})
`)
      const env = { ...process.env }
      delete env.NODE_TEST_CONTEXT // This must be a real nested CLI, not an inherited file worker.
      runner = spawn(process.execPath, ['--test', suite], { env, detached: true, stdio: 'ignore' })
      completion = new Promise((resolve, reject) => {
        runner.once('error', reject)
        runner.once('close', (status, signal) => resolve({ status, signal }))
      })
      for (const ready of readyPaths) {
        const deadline = Date.now() + 5_000
        while (Date.now() < deadline) {
          try { records.push(JSON.parse(await readFile(ready, 'utf8'))); break }
          catch (error) { if (error?.code !== 'ENOENT') throw error }
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      }
      assert.equal(records.length, 2, 'both process groups must be ready before cancelling')
      runner.kill(terminationSignal) // Signal only the CLI PID, not its entire process group.
      const result = await completion
      assert.ok(result.signal || result.status !== 0, 'cancelled CLI must not pass')
      const pids = records.flatMap(record => [record.child, record.descendant])
      const deadline = Date.now() + 3_000
      while (pids.some(alive) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
      assert.deepEqual(pids.filter(alive), [], 'no detached leader or TERM-ignoring descendant may survive')
    } finally {
      if (runner && runner.exitCode === null && runner.signalCode === null) runner.kill('SIGTERM')
      await completion?.catch(() => {})
      for (const record of records) {
        if (alive(record.child) || alive(record.descendant)) kill(-record.child)
        if (alive(record.descendant)) kill(record.descendant)
      }
      await rm(root, { recursive: true, force: true })
    }
  })
}

