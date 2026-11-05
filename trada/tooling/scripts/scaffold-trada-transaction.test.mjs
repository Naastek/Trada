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

test('a second identical write returns the retained completed transaction without changing the App', async () => {
  const root = await createBuildFixture()
  try {
    await runTradaAppScaffold({ root, input: validInput, write: true })
    const packageBefore = await readFile(path.join(root, 'frontend/apps/ledger/package.json'), 'utf8')

    const recovered = await runTradaAppScaffold({ root, input: validInput, write: true })
    assert.equal(recovered.mode, 'recovered')
    assert.equal(await readFile(path.join(root, 'frontend/apps/ledger/package.json'), 'utf8'), packageBefore)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a completed tombstone rejects same-key request parameter drift', async () => {
  const root = await createBuildFixture()
  try {
    await runTradaAppScaffold({ root, input: validInput, write: true })
    await assert.rejects(
      runTradaAppScaffold({
        root,
        input: { ...validInput, label: 'Ledger renamed' },
        write: true,
      }),
      /completed scaffold request does not match/i,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a completed tombstone revalidates every live output before returning recovered', async (context) => {
  for (const [name, relativePath] of [
    ['frontend workspace', 'frontend/apps/ledger/package.json'],
    ['manifest', 'trada/foundation/shared/src/app-manifest.json'],
    ['root package', 'package.json'],
    ['generated artifact', 'trada/foundation/shared/src/appManifest.generated.ts'],
  ]) {
    await context.test(name, async () => {
      const root = await createBuildFixture()
      try {
        await runTradaAppScaffold({ root, input: validInput, write: true })
        const target = path.join(root, relativePath)
        await writeFile(target, `${await readFile(target, 'utf8')}\ncorrupted after completion\n`)
        await assert.rejects(
          runTradaAppScaffold({ root, input: validInput, write: true }),
          /completed scaffold live/i,
        )
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })
  }
})

test('retained CAS evidence does not share an inode with later legitimate manifest or root-package edits', async () => {
  const root = await createBuildFixture()
  try {
    await runTradaAppScaffold({ root, input: validInput, write: true })
    const manifestPath = path.join(root, 'trada/foundation/shared/src/app-manifest.json')
    const packagePath = path.join(root, 'package.json')
    const manifest = await readJson(manifestPath)
    const rootPackage = await readJson(packagePath)
    manifest.laterEdit = 'preserved'
    rootPackage.laterEdit = 'preserved'
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
    await writeFile(packagePath, `${JSON.stringify(rootPackage, null, 2)}\n`)

    const result = await runTradaAppScaffold({
      root,
      input: {
        key: 'reports',
        label: 'Reports',
        port: 9796,
        publicBasePath: '/trada/reports/',
        apiBasePath: '/trada/reports/api',
      },
      write: true,
    })

    assert.equal(result.mode, 'write')
    assert.equal((await readJson(manifestPath)).laterEdit, 'preserved')
    assert.equal((await readJson(packagePath)).laterEdit, 'preserved')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('immutable generations and live CAS installs never share an inode with retained writable evidence', async () => {
  const root = await createBuildFixture()
  let journalEvidence
  let ownerEvidence
  let journalGeneration
  let ownerGeneration
  try {
    await runTradaAppScaffold({
      root,
      input: validInput,
      write: true,
      testHooks: {
        async onBoundary(name, context) {
          if (name === 'journal:after-next-durable-before-commit' && !journalEvidence) {
            journalEvidence = path.join(root, context.stagingRelativePath)
            journalGeneration = context.generation
          }
          if (name === 'owner:after-next-durable-before-commit' && !ownerEvidence) {
            ownerEvidence = path.join(root, context.stagingRelativePath)
            ownerGeneration = context.generation
          }
        },
      },
    })

    const [completed] = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
    const journal = path.join(
      root,
      '.codex-local/scaffold-transactions',
      completed,
      `journal.${String(journalGeneration).padStart(6, '0')}.json`,
    )
    const owner = path.join(
      root,
      '.codex-local/scaffold-owner-records',
      `owner.${String(ownerGeneration).padStart(6, '0')}.json`,
    )
    const liveManifest = path.join(root, 'trada/foundation/shared/src/app-manifest.json')
    const casNext = path.join(root, '.codex-local/scaffold-transactions', completed, 'cas/manifest.next')

    for (const [evidence, published] of [
      [journalEvidence, journal],
      [ownerEvidence, owner],
      [casNext, liveManifest],
    ]) {
      const [evidenceStat, publishedStat] = await Promise.all([stat(evidence), stat(published)])
      assert.notDeepEqual(
        [String(evidenceStat.dev), String(evidenceStat.ino)],
        [String(publishedStat.dev), String(publishedStat.ino)],
      )
      const publishedBefore = await readFile(published, 'utf8')
      await writeFile(evidence, 'tampered retained evidence\n')
      assert.equal(await readFile(published, 'utf8'), publishedBefore)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a parent-directory symlink swap at the rename boundary fails before writing outside root', async () => {
  const root = await createBuildFixture()
  const outside = await mkdtemp(path.join(os.tmpdir(), 'trada-app-scaffold-race-outside-'))
  try {
    await assert.rejects(
      runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name) {
            if (name !== 'frontend-workspace:before-rename') return
            await rename(path.join(root, 'frontend/apps'), path.join(root, 'frontend/apps-original'))
            await symlink(outside, path.join(root, 'frontend/apps'))
          },
        },
      }),
      (error) => {
        assert.match(String(error) + JSON.stringify(error.errors ?? []), /symbolic link|identity changed/i)
        return true
      },
    )
    assert.deepEqual(await readdir(outside), [])
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('journal append binds its destination transaction directory across the durable hook', async () => {
  const root = await createBuildFixture()
  const outside = await mkdtemp(path.join(os.tmpdir(), 'trada-journal-link-race-'))
  let preservedTransaction
  let swapped = false
  try {
    await assert.rejects(runTradaAppScaffold({
      root,
      input: validInput,
      write: true,
      testHooks: {
        async onBoundary(name, context) {
          if (name !== 'journal:after-next-durable-before-commit' || swapped) return
          swapped = true
          const transaction = path.join(root, context.transactionRelativePath)
          preservedTransaction = `${transaction}-inside`
          await rename(transaction, preservedTransaction)
          await symlink(outside, transaction)
        },
      },
    }))

    assert.deepEqual(await readdir(outside), [])
    assert.ok(await readFile(path.join(preservedTransaction, 'ownership.json'), 'utf8'))
    await assert.rejects(readFile(path.join(root, 'frontend/apps/ledger/package.json')), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('owner append binds its destination history directory across the durable hook', async () => {
  const root = await createBuildFixture()
  const outside = await mkdtemp(path.join(os.tmpdir(), 'trada-owner-link-race-'))
  const ownerHistory = path.join(root, '.codex-local/scaffold-owner-records')
  const preservedHistory = `${ownerHistory}-inside`
  let swapped = false
  try {
    await assert.rejects(runTradaAppScaffold({
      root,
      input: validInput,
      write: true,
      testHooks: {
        async onBoundary(name) {
          if (name !== 'owner:after-next-durable-before-commit' || swapped) return
          swapped = true
          await rename(ownerHistory, preservedHistory)
          await symlink(outside, ownerHistory)
        },
      },
    }))

    assert.deepEqual(await readdir(outside), [])
    await assert.rejects(readFile(path.join(root, 'frontend/apps/ledger/package.json')), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('CAS binds quarantine and install parents across both mutation hooks', async (context) => {
  await context.test('quarantine destination', async () => {
    const root = await createBuildFixture()
    const outside = await mkdtemp(path.join(os.tmpdir(), 'trada-cas-rename-race-'))
    let preservedCas
    let swapped = false
    try {
      await assert.rejects(runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name) {
            if (name !== 'manifest:after-final-check-before-quarantine' || swapped) return
            swapped = true
            const [transaction] = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
            const cas = path.join(root, '.codex-local/scaffold-transactions', transaction, 'cas')
            preservedCas = `${cas}-inside`
            await rename(cas, preservedCas)
            await symlink(outside, cas)
          },
        },
      }))

      assert.deepEqual(await readdir(outside), [])
      assert.ok(await readFile(path.join(root, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
      assert.ok(await readFile(path.join(preservedCas, 'manifest.next'), 'utf8'))
      await assert.rejects(readFile(path.join(preservedCas, 'manifest.old')), /ENOENT/)
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  await context.test('managed install destination', async () => {
    const root = await createBuildFixture()
    const outside = await mkdtemp(path.join(os.tmpdir(), 'trada-cas-link-race-'))
    const managedParent = path.join(root, 'trada/foundation/shared/src')
    const preservedManagedParent = path.join(root, 'trada/foundation/shared/src-inside')
    let swapped = false
    try {
      await assert.rejects(runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name) {
            if (name !== 'manifest:after-quarantine-before-install' || swapped) return
            swapped = true
            await rename(managedParent, preservedManagedParent)
            await symlink(outside, managedParent)
          },
        },
      }))

      assert.deepEqual(await readdir(outside), [])
      await assert.rejects(readFile(path.join(preservedManagedParent, 'app-manifest.json')), /ENOENT/)
      const [transaction] = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
      assert.ok(await readFile(path.join(root, '.codex-local/scaffold-transactions', transaction, 'cas/manifest.old'), 'utf8'))
      const [installStaging] = await readdir(path.join(root, '.codex-local/scaffold-install-staging'))
      assert.ok(await readFile(path.join(root, '.codex-local/scaffold-install-staging', installStaging), 'utf8'))
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })
})

test('manifest compare-and-swap preserves a concurrent marker instead of committing or rolling it back', async () => {
  const root = await createBuildFixture()
  try {
    await assert.rejects(runTradaAppScaffold({
      root,
      input: validInput,
      write: true,
      testHooks: {
        async onBoundary(name) {
          if (name !== 'manifest:before-final-compare') return
          const manifestPath = path.join(root, 'trada/foundation/shared/src/app-manifest.json')
          const manifest = await readJson(manifestPath)
          manifest.concurrentMarker = 'keep-manifest-edit'
          await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
        },
      },
    }), /failed.*rollback stopped safely/i)
    assert.equal((await readJson(path.join(root, 'trada/foundation/shared/src/app-manifest.json'))).concurrentMarker, 'keep-manifest-edit')
    assert.equal((await readJson(path.join(root, 'package.json'))).concurrentMarker, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('identity-bound CAS preserves replacements introduced in the final compare-to-quarantine window', async (context) => {
  for (const boundary of ['manifest', 'root-package']) {
    await context.test(boundary, async () => {
      const root = await createBuildFixture()
      const target = boundary === 'manifest'
        ? path.join(root, 'trada/foundation/shared/src/app-manifest.json')
        : path.join(root, 'package.json')
      const nextArtifact = boundary === 'manifest' ? 'manifest.next' : 'root-package.next'
      const oldArtifact = boundary === 'manifest' ? 'manifest.old' : 'root-package.old'
      try {
        await assert.rejects(runTradaAppScaffold({
          root,
          input: validInput,
          write: true,
          testHooks: {
            async onBoundary(name) {
              if (name !== `${boundary}:after-final-check-before-quarantine`) return
              const replacement = `${target}.concurrent-replacement`
              const payload = await readJson(target)
              payload.concurrentMarker = `keep-${boundary}-replacement`
              await writeFile(replacement, `${JSON.stringify(payload, null, 2)}\n`)
              await rename(replacement, target)
            },
          },
        }), /failed.*rollback stopped safely|final compare-to-quarantine window/i)

        assert.equal((await readJson(target)).concurrentMarker, `keep-${boundary}-replacement`)
        const [transaction] = (await readdir(path.join(root, '.codex-local/scaffold-transactions')))
          .filter((entry) => !entry.startsWith('.completed-') && !entry.startsWith('.rolled-back-'))
        assert.ok(transaction)
        assert.ok(await readFile(path.join(root, '.codex-local/scaffold-transactions', transaction, 'cas', nextArtifact), 'utf8'))
        await assert.rejects(
          readFile(path.join(root, '.codex-local/scaffold-transactions', transaction, 'cas', oldArtifact)),
          /ENOENT/,
        )
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })
  }
})

test('rollback compare-and-swap preserves a root package edit introduced during rollback', async () => {
  const root = await createBuildFixture()
  try {
    await assert.rejects(runTradaAppScaffold({
      root,
      input: validInput,
      write: true,
      testHooks: {
        async onBoundary(name) {
          if (name === 'transaction:before-verify') throw new Error('induced verification failure')
          if (name !== 'rollback-root-package:before-final-compare') return
          const packagePath = path.join(root, 'package.json')
          const packageJson = await readJson(packagePath)
          packageJson.concurrentMarker = 'keep-root-edit'
          await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`)
        },
      },
    }), /failed.*rollback stopped safely/i)
    const rootPackage = await readJson(path.join(root, 'package.json'))
    assert.equal(rootPackage.concurrentMarker, 'keep-root-edit')
    assert.match(rootPackage.scripts['dev:ledger'], /frontend\/apps\/ledger/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

