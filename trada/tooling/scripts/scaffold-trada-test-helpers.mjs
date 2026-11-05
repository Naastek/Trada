import assert from 'node:assert/strict'
import {cp, mkdtemp, mkdir, readFile, readdir, symlink, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {runTradaAppScaffold} from './scaffold-trada-app.mjs'

const recoveryShard=process.env.TRADA_SCAFFOLD_RECOVERY_SHARD
if(recoveryShard!==undefined && process.env.npm_lifecycle_event!=='test:scaffold:recovery') throw new Error('Recovery sharding requires the explicit test:scaffold:recovery entrypoint; full verification cannot be partitioned implicitly')

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

const validInput = {
  key: 'ledger',
  label: 'Ledger',
  port: 9795,
  publicBasePath: '/trada/ledger/',
  apiBasePath: '/trada/ledger/api',
}

// Each recovery case owns a distinct temporary repository, so its filesystem
// transaction and real workspace verification are independent. Keep the
// degree deliberately small: two Vite builds at once shortens the exhaustive
// crash matrix without turning this safety suite into an unbounded resource
// consumer on developer machines or CI. Constrained runners stay serial.
const availableRecoveryCpus = typeof os.availableParallelism === 'function'
  ? os.availableParallelism()
  : os.cpus().length
const processAvailableMemory = typeof process.availableMemory === 'function'
  ? process.availableMemory()
  : os.freemem()
const availableRecoveryMemory = Math.min(os.freemem(), processAvailableMemory)
const scaffoldRecoveryConcurrency = availableRecoveryCpus >= 4 && availableRecoveryMemory >= 1024 ** 3 ? 2 : 1

async function forEachWithConcurrency(items, worker, concurrency = scaffoldRecoveryConcurrency) {
  let nextIndex = 0
  let firstError
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    while (!firstError && nextIndex < items.length) {
      const item = items[nextIndex]
      nextIndex += 1
      try {
        await worker(item)
      } catch (error) {
        firstError ??= error
      }
    }
  }))
  if (firstError) throw firstError
}

async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-scaffold-'))
  await Promise.all([
    mkdir(path.join(root, 'frontend', 'apps'), { recursive: true }),
    mkdir(path.join(root, 'backend', 'apps'), { recursive: true }),
    mkdir(path.join(root, 'trada', 'foundation', 'shared', 'src'), { recursive: true }),
  ])
  await writeFile(path.join(root, 'package.json'), `${JSON.stringify({
    name: 'fixture',
    private: true,
    type: 'module',
    workspaces: ['frontend/apps/*', 'backend/apps/*', 'packages/*', 'trada/foundation/*', 'trada/design-system'],
    scripts: {
      'build:web': 'keep-build-web',
      'build:api': 'keep-build-api',
      'lint:web': 'keep-lint-web',
      'lint:api': 'keep-lint-api',
      'test:web': 'keep-test-web',
      'test:api': 'keep-test-api',
    },
  }, null, 2)}\n`)
  await writeFile(
    path.join(root, 'trada', 'foundation', 'shared', 'src', 'app-manifest.json'),
    '{\n  "schemaVersion": 1,\n  "apps": []\n}\n',
  )
  await writeFile(path.join(root, 'trada', 'foundation', 'shared', 'tsconfig.json'), `${JSON.stringify({
    compilerOptions: {
      declaration: true,
      module: 'ESNext',
      moduleResolution: 'Bundler',
      outDir: 'dist',
      rootDir: 'src',
      target: 'ES2022',
    },
    include: ['src/**/*.ts'],
  }, null, 2)}\n`)
  return root
}

async function createBuildFixture({ withContracts = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-scaffold-build-'))
  const copies = [
    cp(path.join(repositoryRoot, 'trada/foundation/shared'), path.join(root, 'trada/foundation/shared'), { recursive: true }),
    cp(path.join(repositoryRoot, 'trada/design-system'), path.join(root, 'trada/design-system'), { recursive: true }),
    cp(path.join(repositoryRoot, 'trada/tooling/config-presets'), path.join(root, 'trada/tooling/config-presets'), { recursive: true }),
    mkdir(path.join(root, 'frontend/apps'), { recursive: true }),
    mkdir(path.join(root, 'backend/apps'), { recursive: true }),
  ]
  if (withContracts) {
    copies.push(cp(path.join(repositoryRoot, 'trada/foundation/contracts'), path.join(root, 'trada/foundation/contracts'), { recursive: true }))
  }
  await Promise.all(copies)
  const manifest = await readJson(path.join(root, 'trada/foundation/shared/src/app-manifest.json'))
  for (const app of manifest.apps) {
    for (const layer of ['frontend', 'backend']) {
      const ownership = app[layer]
      await mkdir(path.join(root, ownership.workspace), { recursive: true })
      await writeFile(path.join(root, ownership.workspace, 'package.json'), `${JSON.stringify({
        name: ownership.packageName,
        private: true,
        type: 'module',
      }, null, 2)}\n`)
      for (const sourceRoot of ownership.sourceRoots) {
        await mkdir(path.join(root, ownership.workspace, sourceRoot), { recursive: true })
        await writeFile(path.join(root, ownership.workspace, sourceRoot, 'index.ts'), 'export {}\n')
      }
    }
  }
  await writeFile(path.join(root, 'package.json'), `${JSON.stringify({
    name: 'build-fixture',
    private: true,
    type: 'module',
    workspaces: ['frontend/apps/*', 'backend/apps/*', 'packages/*', 'trada/foundation/*', 'trada/design-system'],
    scripts: {
      'build:web': 'keep-build-web',
      'build:api': 'keep-build-api',
      'lint:web': 'keep-lint-web',
      'lint:api': 'keep-lint-api',
      'test:web': 'keep-test-web',
      'test:api': 'keep-test-api',
    },
  }, null, 2)}\n`)

  const fixtureNodeModules = path.join(root, 'node_modules')
  await linkFixtureDependencies(path.join(repositoryRoot, 'node_modules'), fixtureNodeModules)
  await mkdir(path.join(fixtureNodeModules, '@trada'))
  await symlink(path.join(root, 'trada/foundation/shared'), path.join(fixtureNodeModules, '@trada/shared'))
  await symlink(path.join(root, 'trada/design-system'), path.join(fixtureNodeModules, '@trada/ui'))
  return root
}

async function linkFixtureDependencies(source, destination) {
  await mkdir(destination)
  for (const entry of await readdir(source, { withFileTypes: true })) {
    // Link immutable installed dependencies, never writable tool caches. Vite
    // writes its bundled config into the nearest node_modules/.vite-temp.
    if (entry.name === '@trada' || (entry.name.startsWith('.') && entry.name !== '.bin')) continue
    await symlink(path.join(source, entry.name), path.join(destination, entry.name))
  }
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

async function readLatestOwner(root) {
  const recordsRoot = path.join(root, '.codex-local/scaffold-owner-records')
  const records = (await readdir(recordsRoot)).sort()
  assert.ok(records.length > 0, 'owner history must contain at least one immutable generation')
  return readJson(path.join(recordsRoot, records.at(-1)))
}

async function assertWriteFailsBeforeMutation(root, pattern) {
  const manifestPath = path.join(root, 'trada/foundation/shared/src/app-manifest.json')
  const packagePath = path.join(root, 'package.json')
  const manifestBefore = await readFile(manifestPath, 'utf8')
  const packageBefore = await readFile(packagePath, 'utf8')
  await assert.rejects(runTradaAppScaffold({ root, input: validInput, write: true }), pattern)
  assert.equal(await readFile(manifestPath, 'utf8'), manifestBefore)
  assert.equal(await readFile(packagePath, 'utf8'), packageBefore)
  await assert.rejects(readFile(path.join(root, 'frontend/apps/ledger/package.json')), /ENOENT/)
  assert.equal((await readdir(root)).includes('.codex-local'), false)
}


export { recoveryShard, repositoryRoot, validInput, forEachWithConcurrency, createFixture, createBuildFixture, linkFixtureDependencies, readJson, readLatestOwner, assertWriteFailsBeforeMutation }
