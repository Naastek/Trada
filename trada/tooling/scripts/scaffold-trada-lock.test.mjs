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

test('parent-held advisory lock descriptor serializes two processes with a stale owner record', { timeout: 30_000 }, async () => {
  const root = await createBuildFixture()
  const script = path.join(repositoryRoot, 'trada/tooling/scripts/scaffold-trada-app.mjs')
  const arguments_ = [
    script,
    '--root', root,
    '--key', validInput.key,
    '--label', validInput.label,
    '--port', String(validInput.port),
    '--public-path', validInput.publicBasePath,
    '--api-path', validInput.apiBasePath,
    '--write',
  ]
  const runChild = () => new Promise((resolve) => {
    const child = spawn(process.execPath, arguments_, { env: process.env })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
    child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }))
  })
  try {
    await mkdir(path.join(root, '.codex-local'), { recursive: true })
    await writeFile(path.join(root, '.codex-local/scaffold.lock'), '999999\n')
    await writeFile(path.join(root, '.codex-local/scaffold.lock.owner.json'), `${JSON.stringify({
      schemaVersion: 1,
      pid: 999_999,
      ownershipTokens: ['a'.repeat(32)],
      createdAt: '2026-07-21T00:00:00.000Z',
    })}\n`)

    const results = await Promise.all([runChild(), runChild()])
    assert.deepEqual(results.map((result) => result.status).sort(), [0, 1], JSON.stringify(results, null, 2))
    const failed = results.find((result) => result.status === 1)
    assert.match(failed.stderr, /atomic repository mutex|another scaffold operation/i)
    const manifest = await readJson(path.join(root, 'trada/foundation/shared/src/app-manifest.json'))
    assert.equal(manifest.apps.filter((app) => app.key === 'ledger').length, 1)
    assert.equal(await readFile(path.join(root, '.codex-local/scaffold.lock'), 'utf8'), '999999\n')
    const transactions = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
    assert.equal(transactions.length, 1)
    assert.match(transactions[0], /^\.completed-/)
    assert.equal((await readLatestOwner(root)).ownershipTokens.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('owner history append loses an O_EXCL race without overwriting the competing record', async () => {
  const root = await createBuildFixture()
  const competingRecord = path.join(root, '.codex-local/scaffold-owner-records/owner.000000.json')
  try {
    await assert.rejects(runTradaAppScaffold({
      root,
      input: validInput,
      write: true,
      testHooks: {
        async onBoundary(name) {
          if (name !== 'owner:after-next-durable-before-commit') return
          await writeFile(competingRecord, 'competing immutable owner record\n')
        },
      },
    }), /owner append lost an identity-bound race/i)
    assert.equal(await readFile(competingRecord, 'utf8'), 'competing immutable owner record\n')
    await assert.rejects(readFile(path.join(root, 'frontend/apps/ledger/package.json')), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('bootstrap SIGKILL retries stay outside recovery scan and do not accumulate owner tokens', { timeout: 90_000 }, async () => {
  const root = await createBuildFixture()
  const script = path.join(repositoryRoot, 'trada/tooling/scripts/scaffold-trada-app.mjs')
  const arguments_ = [
    script,
    '--root', root,
    '--key', validInput.key,
    '--label', validInput.label,
    '--port', String(validInput.port),
    '--public-path', validInput.publicBasePath,
    '--api-path', validInput.apiBasePath,
    '--write',
  ]
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const killed = spawnSync(process.execPath, arguments_, {
        encoding: 'utf8',
        env: { ...process.env, TRADA_SCAFFOLD_TEST_KILL_AT: 'transaction:bootstrap-marker-durable-before-journal' },
      })
      assert.equal(killed.signal, 'SIGKILL', killed.stderr)
      assert.deepEqual(await readdir(path.join(root, '.codex-local/scaffold-transactions')), [])
      assert.equal((await readLatestOwner(root)).ownershipTokens.length, 1)
    }

    const recovered = spawnSync(process.execPath, arguments_, { encoding: 'utf8' })
    assert.equal(recovered.status, 0, recovered.stderr)
    assert.equal((await readLatestOwner(root)).ownershipTokens.length, 1)
    assert.equal(
      (await readdir(path.join(root, '.codex-local'))).filter((entry) => entry.startsWith('scaffold-bootstrap-')).length,
      3,
    )
    const transactions = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
    assert.equal(transactions.length, 1)
    assert.match(transactions[0], /^\.completed-/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

