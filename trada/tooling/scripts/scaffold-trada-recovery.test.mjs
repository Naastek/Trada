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


import { recoveryShard, repositoryRoot, validInput, forEachWithConcurrency, createFixture, createBuildFixture, linkFixtureDependencies, readJson, readLatestOwner, assertWriteFailsBeforeMutation } from './scaffold-trada-test-helpers.mjs'

test('SIGKILL at every visible commit boundary is idempotently recovered on the next write', { timeout: 480_000 }, async (context) => {
  const script = path.join(repositoryRoot, 'trada/tooling/scripts/scaffold-trada-app.mjs')
  const argumentsFor = (root) => [
    script,
    '--root', root,
    '--key', validInput.key,
    '--label', validInput.label,
    '--port', String(validInput.port),
    '--public-path', validInput.publicBasePath,
    '--api-path', validInput.apiBasePath,
    '--write',
  ]
  await forEachWithConcurrency(selectRecoveryCases([
    'transaction:before-bootstrap-publish',
    'transaction:journal-prepared',
    'journal:after-next-durable-before-commit',
    'frontend-workspace:after-rename-before-journal',
    'frontend-workspace:committed',
    'backend-workspace:after-rename-before-journal',
    'backend-workspace:committed',
    'manifest:after-quarantine-before-install',
    'manifest:committed',
    'root-package:after-quarantine-before-install',
    'root-package:committed',
    'artifact-0:after-quarantine-before-install',
    'manifest-artifacts:committed',
    'transaction:checks-complete',
    'transaction:cleanup-committed',
  ],recoveryShard), async (boundary) => {
    const root = await createBuildFixture()
    try {
      const killed = await runScaffoldChild(argumentsFor(root), {
        signal: context.signal,
        env: { ...process.env, TRADA_SCAFFOLD_TEST_KILL_AT: boundary },
      })
      assert.equal(killed.signal, 'SIGKILL', `${boundary}: ${killed.stderr}`)
      const interruptedOwner = await readLatestOwner(root)
      assert.ok(
        interruptedOwner.ownershipTokens.some((token) => /^[a-f0-9]{32}$/.test(token)),
        `${boundary}: interrupted owner record must preserve a recovery token`,
      )

      const recovered = await runScaffoldChild(argumentsFor(root), { signal: context.signal })
      assert.equal(recovered.status, 0, `${boundary}: ${recovered.stderr}`)
      assert.match(recovered.stdout, /written .*architecture verified|recovered/i)
      const manifest = await readJson(path.join(root, 'trada/foundation/shared/src/app-manifest.json'))
      assert.equal(manifest.apps.find((app) => app.key === 'ledger').runtimeEnabled, false)
      assert.equal(manifest.apps.find((app) => app.key === 'ledger').grantable, false)
      assert.match((await readJson(path.join(root, 'package.json'))).scripts['dev:ledger'], /backend\/apps\/ledger/)
      const transactions = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
      assert.equal(transactions.length, 1)
      assert.match(transactions[0], /^\.completed-/)
      assert.equal(await readFile(path.join(root, '.codex-local/scaffold.lock'), 'utf8'), '')
      assert.equal((await readLatestOwner(root)).ownershipTokens.length, 1)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

test('SIGKILL during rollback quarantine and rollback-ready cleanup is recovered explicitly', { timeout: 240_000 }, async (context) => {
  const script = path.join(repositoryRoot, 'trada/tooling/scripts/scaffold-trada-app.mjs')
  const argumentsFor = (root) => [
    script,
    '--root', root,
    '--key', validInput.key,
    '--label', validInput.label,
    '--port', String(validInput.port),
    '--public-path', validInput.publicBasePath,
    '--api-path', validInput.apiBasePath,
    '--write',
  ]
  await forEachWithConcurrency(selectRecoveryCases([
    'rollback-artifact-0:after-quarantine-before-install',
    'rollback-frontend:after-rename-before-journal',
    'rollback-backend:after-rename-before-journal',
    'rollback:before-cleanup',
  ],recoveryShard), async (boundary) => {
    const root = await createBuildFixture()
    try {
      const killed = await runScaffoldChild(argumentsFor(root), {
        signal: context.signal,
        env: {
          ...process.env,
          TRADA_SCAFFOLD_TEST_FAIL_AT: 'transaction:before-verify',
          TRADA_SCAFFOLD_TEST_KILL_AT: boundary,
        },
      })
      assert.equal(killed.signal, 'SIGKILL', `${boundary}: ${killed.stderr}`)

      const recovered = await runScaffoldChild(argumentsFor(root), { signal: context.signal })
      assert.equal(recovered.status, 0, `${boundary}: ${recovered.stderr}`)
      const manifest = await readJson(path.join(root, 'trada/foundation/shared/src/app-manifest.json'))
      assert.equal(manifest.apps.filter((app) => app.key === 'ledger').length, 1)
      const transactions = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
      assert.equal(transactions.length, 2)
      assert.equal(transactions.filter((entry) => entry.startsWith('.rolled-back-')).length, 1)
      assert.equal(transactions.filter((entry) => entry.startsWith('.completed-')).length, 1)
      assert.equal((await readLatestOwner(root)).ownershipTokens.length, 2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

test('recovery rejects a tampered staged workspace before making it visible', { timeout: 20_000 }, async () => {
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
    const killed = spawnSync(process.execPath, arguments_, {
      encoding: 'utf8',
      env: { ...process.env, TRADA_SCAFFOLD_TEST_KILL_AT: 'transaction:journal-prepared' },
    })
    assert.equal(killed.signal, 'SIGKILL', killed.stderr)
    const [transaction] = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
    const stagedStyles = path.join(
      root,
      '.codex-local/scaffold-transactions',
      transaction,
      'stage/frontend/apps/ledger/src/styles.css',
    )
    await writeFile(stagedStyles, `${await readFile(stagedStyles, 'utf8')}\n/* tampered */\n`)

    const recovered = spawnSync(process.execPath, arguments_, { encoding: 'utf8' })
    assert.equal(recovered.status, 1)
    assert.match(recovered.stderr, /failed staged-content verification|owned file changed after journaling/i)
    await assert.rejects(readFile(path.join(root, 'frontend/apps/ledger/src/styles.css')), /ENOENT/)
    assert.equal(
      (await readJson(path.join(root, 'trada/foundation/shared/src/app-manifest.json'))).apps.some((app) => app.key === 'ledger'),
      false,
    )
    assert.deepEqual(await readdir(path.join(root, '.codex-local/scaffold-transactions')), [transaction])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('recovery preserves a foreign creating directory without an authenticated marker', async () => {
  const root = await createBuildFixture()
  const foreign = path.join(root, '.codex-local/scaffold-transactions/.creating-foreign')
  try {
    await mkdir(foreign, { recursive: true })
    await writeFile(path.join(foreign, 'foreign.txt'), 'must survive\n')

    await assert.rejects(
      runTradaAppScaffold({ root, input: validInput, write: true }),
      /refuses foreign creating transaction.*ownership marker/i,
    )

    assert.equal(await readFile(path.join(foreign, 'foreign.txt'), 'utf8'), 'must survive\n')
    await assert.rejects(readFile(path.join(root, 'frontend/apps/ledger/package.json')), /ENOENT/)
    assert.equal(
      (await readJson(path.join(root, 'trada/foundation/shared/src/app-manifest.json'))).apps.some((app) => app.key === 'ledger'),
      false,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('recovery preserves a creating transaction whose authenticated marker was changed', { timeout: 20_000 }, async () => {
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
    const killed = spawnSync(process.execPath, arguments_, {
      encoding: 'utf8',
      env: { ...process.env, TRADA_SCAFFOLD_TEST_KILL_AT: 'transaction:before-journal-rename' },
    })
    assert.equal(killed.signal, 'SIGKILL', killed.stderr)
    const [creating] = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
    assert.match(creating, /^\.creating-/)
    const markerPath = path.join(root, '.codex-local/scaffold-transactions', creating, 'ownership.json')
    await writeFile(markerPath, `${await readFile(markerPath, 'utf8')}\n`)

    const recovered = spawnSync(process.execPath, arguments_, { encoding: 'utf8' })
    assert.equal(recovered.status, 1)
    assert.match(recovered.stderr, /marker or journal does not match/i)
    assert.ok(await readFile(markerPath, 'utf8'))
    await assert.rejects(readFile(path.join(root, 'frontend/apps/ledger/package.json')), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('recovery preserves a creating transaction with an extra file', { timeout: 20_000 }, async () => {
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
    const killed = spawnSync(process.execPath, arguments_, {
      encoding: 'utf8',
      env: { ...process.env, TRADA_SCAFFOLD_TEST_KILL_AT: 'transaction:before-journal-rename' },
    })
    assert.equal(killed.signal, 'SIGKILL', killed.stderr)
    const [creating] = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
    const extraPath = path.join(root, '.codex-local/scaffold-transactions', creating, 'foreign-extra.txt')
    await writeFile(extraPath, 'must survive\n')

    const recovered = spawnSync(process.execPath, arguments_, { encoding: 'utf8' })
    assert.equal(recovered.status, 1)
    assert.match(recovered.stderr, /unexpected or incomplete file inventory/i)
    assert.equal(await readFile(extraPath, 'utf8'), 'must survive\n')
    await assert.rejects(readFile(path.join(root, 'frontend/apps/ledger/package.json')), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ordinary promoted recovery preserves an extra file and fails closed', { timeout: 20_000 }, async () => {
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
    const killed = spawnSync(process.execPath, arguments_, {
      encoding: 'utf8',
      env: { ...process.env, TRADA_SCAFFOLD_TEST_KILL_AT: 'frontend-workspace:committed' },
    })
    assert.equal(killed.signal, 'SIGKILL', killed.stderr)
    const interruptedOwner = await readLatestOwner(root)
    const [transaction] = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
    assert.doesNotMatch(transaction, /^\./)
    const extraPath = path.join(root, '.codex-local/scaffold-transactions', transaction, 'promoted-extra.txt')
    await writeFile(extraPath, 'must survive\n')

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const recovered = spawnSync(process.execPath, arguments_, { encoding: 'utf8' })
      assert.equal(recovered.status, 1)
      assert.match(recovered.stderr, /unexpected or incomplete phase inventory/i)
      assert.equal(await readFile(extraPath, 'utf8'), 'must survive\n')
      const retainedOwner = await readLatestOwner(root)
      assert.deepEqual(retainedOwner.ownershipTokens, interruptedOwner.ownershipTokens)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('completed recovery preserves an extra file and fails closed', { timeout: 30_000 }, async () => {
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
    const killed = spawnSync(process.execPath, arguments_, {
      encoding: 'utf8',
      env: { ...process.env, TRADA_SCAFFOLD_TEST_KILL_AT: 'transaction:cleanup-committed' },
    })
    assert.equal(killed.signal, 'SIGKILL', killed.stderr)
    const [completed] = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
    assert.match(completed, /^\.completed-/)
    const extraPath = path.join(root, '.codex-local/scaffold-transactions', completed, 'completed-extra.txt')
    await writeFile(extraPath, 'must survive\n')

    const recovered = spawnSync(process.execPath, arguments_, { encoding: 'utf8' })
    assert.equal(recovered.status, 1)
    assert.match(recovered.stderr, /unexpected or incomplete phase inventory/i)
    assert.equal(await readFile(extraPath, 'utf8'), 'must survive\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('live tombstone retention preserves content injected after final validation', { timeout: 30_000 }, async () => {
  const root = await createBuildFixture()
  let extraPath
  try {
    await assert.rejects(
      runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name, context) {
            if (name !== 'transaction:after-final-validate-before-retain') return
            extraPath = path.join(root, context.transactionRelativePath, 'late-live-extra.txt')
            await writeFile(extraPath, 'must survive live cleanup\n')
          },
        },
      }),
      /failed.*rollback stopped safely/i,
    )
    assert.equal(await readFile(extraPath, 'utf8'), 'must survive live cleanup\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('completed recovery preserves a replacement injected after final validation', { timeout: 30_000 }, async () => {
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
  let replacementPath
  try {
    const killed = spawnSync(process.execPath, arguments_, {
      encoding: 'utf8',
      env: { ...process.env, TRADA_SCAFFOLD_TEST_KILL_AT: 'transaction:cleanup-committed' },
    })
    assert.equal(killed.signal, 'SIGKILL', killed.stderr)

    await assert.rejects(
      runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name, context) {
            if (name !== 'recovery:after-final-validate-before-retain') return
            replacementPath = path.join(root, context.transactionRelativePath, 'ownership.json')
            const replacement = path.join(root, context.transactionRelativePath, 'replacement.tmp')
            await writeFile(replacement, 'foreign replacement\n')
            await rename(replacement, replacementPath)
          },
        },
      }),
      /ownership marker|phase inventory/i,
    )
    assert.equal(await readFile(replacementPath, 'utf8'), 'foreign replacement\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('rollback cleanup preserves an extra file and fails closed', { timeout: 30_000 }, async () => {
  const root = await createBuildFixture()
  let extraPath
  try {
    await assert.rejects(
      runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name, context) {
            if (name === 'transaction:before-verify') throw new Error('induced verification failure')
            if (name !== 'rollback:after-final-validate-before-retain') return
            extraPath = path.join(root, context.transactionRelativePath, 'rollback-extra.txt')
            await writeFile(extraPath, 'must survive\n')
          },
        },
      }),
      /failed.*rollback stopped safely/i,
    )
    assert.equal(await readFile(extraPath, 'utf8'), 'must survive\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

