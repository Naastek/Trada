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

test('build fixtures keep writable dependency caches private', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-scaffold-cache-isolation-'))
  const source = path.join(root, 'installed')
  const destinations = ['first', 'second'].map((name) => path.join(root, name))
  const caches = ['.vite', '.vite-temp', '.cache', '.tmp']
  try {
    await mkdir(source)
    for (const name of [...caches, '.bin', 'dependency']) {
      await mkdir(path.join(source, name))
      await writeFile(path.join(source, name, 'original'), 'installed content\n')
    }
    await Promise.all(destinations.map((destination) => linkFixtureDependencies(source, destination)))
    for (const destination of destinations) {
      for (const name of ['.bin', 'dependency']) {
        assert.equal(await realpath(path.join(destination, name)), await realpath(path.join(source, name)))
      }
    }
    for (const cache of caches) {
      const directories = destinations.map((destination) => path.join(destination, cache))
      await Promise.all(directories.map((directory) => mkdir(directory)))
      for (const [index, directory] of directories.entries()) {
        assert.equal(await realpath(directory), path.join(await realpath(destinations[index]), cache))
      }
      const marker = 'fixture-private-cache-marker'
      await writeFile(path.join(directories[0], marker), 'first fixture only\n')
      await assert.rejects(readFile(path.join(directories[1], marker)), /ENOENT/)
      await assert.rejects(readFile(path.join(source, cache, marker)), /ENOENT/)
      await writeFile(path.join(directories[1], marker), 'second fixture only\n')
      await rm(directories[0], { recursive: true })
      assert.equal(await readFile(path.join(directories[1], marker), 'utf8'), 'second fixture only\n')
      assert.equal(await readFile(path.join(source, cache, 'original'), 'utf8'), 'installed content\n')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a generated App really typechecks, builds both workspaces, loads Vite config, and lints in an isolated fixture', { timeout: 60_000 }, async () => {
  const root = await createBuildFixture()
  try {
    const result = await runTradaAppScaffold({ root, input: validInput, write: true })
    assert.equal(result.architectureVerified, true)
    assert.equal(result.verified, true)
    assert.equal(result.verificationLevel, 'workspace')
    assert.deepEqual(result.workspaceVerification, {
      status: 'passed',
      checks: [
        'frontend-typescript',
        'backend-typescript-build',
        'frontend-eslint',
        'backend-eslint',
        'vite-config-load',
        'vite-production-build',
      ],
    })
    await assert.rejects(readFile(path.join(root, 'backend/apps/ledger/dist-server/server/index.js')), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the production build rejects a mutation that passed TypeScript and Vite config loading', { timeout: 60_000 }, async () => {
  const root = await createBuildFixture()
  let configLoaded = false
  try {
    await assert.rejects(
      runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name) {
            if (name !== 'verification:after-vite-config-load') return
            configLoaded = true
            const mainPath = path.join(root, 'frontend/apps/ledger/src/main.tsx')
            await writeFile(mainPath, `${await readFile(mainPath, 'utf8')}\nimport './missing-production-only.css'\n`)
          },
        },
      }),
      (error) => {
        const messages = [error, ...(error.errors ?? [])].map(String).join('\n')
        assert.match(messages, /Vite production build failed/i)
        assert.match(messages, /missing-production-only\.css|could not resolve/i)
        return true
      },
    )
    assert.equal(configLoaded, true)
    assert.match(
      await readFile(path.join(root, 'frontend/apps/ledger/src/main.tsx'), 'utf8'),
      /missing-production-only\.css/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('verification detects a generated-workspace mutation and rollback preserves it for manual recovery', async () => {
  const root = await createBuildFixture()
  try {
    await assert.rejects(
      runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name) {
            if (name !== 'transaction:before-verify') return
            const stylesPath = path.join(root, 'frontend/apps/ledger/src/styles.css')
            await writeFile(stylesPath, `${await readFile(stylesPath, 'utf8')}\n:root { --mutated: 1; }\n`)
          },
        },
      }),
      (error) => {
        const messages = [error, ...(error.errors ?? [])].map(String).join('\n')
        assert.match(messages, /Generated file failed verification|rollback.*stopped/i)
        return true
      },
    )
    assert.match(await readFile(path.join(root, 'frontend/apps/ledger/src/styles.css'), 'utf8'), /--mutated/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('alternate-root verification checks its contracts artifact plan exactly', async () => {
  const root = await createBuildFixture({ withContracts: true })
  const contractArtifact = path.join(root, 'trada/foundation/contracts/src/appManifest.generated.ts')
  try {
    await assert.rejects(
      runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name) {
            if (name !== 'transaction:before-verify') return
            await writeFile(contractArtifact, `${await readFile(contractArtifact, 'utf8')}\ncorrupted contract artifact\n`)
          },
        },
      }),
      (error) => {
        const messages = [error, ...(error.errors ?? [])].map(String).join('\n')
        assert.match(messages, /trada\/foundation\/contracts\/src\/appManifest\.generated\.ts|rollback.*stopped/i)
        return true
      },
    )
    assert.match(await readFile(contractArtifact, 'utf8'), /corrupted contract artifact/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the repository root exposes the safe scaffold command and documents the no-deploy workflow', async () => {
  const rootPackage = await readJson(path.join(repositoryRoot, 'package.json'))

  assert.equal(rootPackage.scripts['scaffold:app'], 'node trada/tooling/scripts/scaffold-trada-app.mjs')
  const scaffoldSources = await Promise.all((await readdir(path.join(repositoryRoot, 'trada/tooling/scripts')))
    .filter((file) => /^scaffold-trada-(?!app\.test)[\w-]+\.mjs$/.test(file))
    .map((file) => readFile(path.join(repositoryRoot, 'trada/tooling/scripts', file), 'utf8')))
  assert.doesNotMatch(scaffoldSources.join('\n'), /\/usr\/bin\/lockf/)
  assert.match(await readFile(path.join(repositoryRoot, 'trada/tooling/scripts/scaffold-trada-lock.mjs'), 'utf8'), /fcntl\.flock/)
})
