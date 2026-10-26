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

test('dry-run returns a complete plan without writing files', async () => {
  const root = await createFixture()
  try {
    const beforeManifest = await readFile(path.join(root, 'trada/foundation/shared/src/app-manifest.json'), 'utf8')
    const beforePackage = await readFile(path.join(root, 'package.json'), 'utf8')

    const result = await runTradaAppScaffold({ root, input: validInput, write: false })

    assert.equal(result.mode, 'dry-run')
    assert.equal(result.entry.runtimeEnabled, false)
    assert.equal(result.entry.grantable, false)
    assert.ok(result.files.includes('frontend/apps/ledger/src/App.tsx'))
    assert.ok(result.files.includes('frontend/apps/ledger/public/assets/favicon.svg'))
    assert.ok(result.files.includes('backend/apps/ledger/server/createApp.ts'))
    assert.equal(await readFile(path.join(root, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'), beforeManifest)
    assert.equal(await readFile(path.join(root, 'package.json'), 'utf8'), beforePackage)
    await assert.rejects(readFile(path.join(root, 'frontend/apps/ledger/package.json')), /ENOENT/)

    const escaped = await planTradaAppScaffold({
      root,
      input: {
        key: 'escaped-label',
        label: 'Ledger\'s "${draft}" <safe>',
        port: 9796,
        publicBasePath: '/trada/escaped-label/',
        apiBasePath: '/trada/escaped-label/api',
      },
    })
    assert.match(escaped.files.get('frontend/apps/escaped-label/src/App.tsx'), /const APP_LABEL = "Ledger's \\"\$\{draft\}\\" <safe>"/)
    assert.match(escaped.files.get('frontend/apps/escaped-label/index.html'), /Ledger&#39;s &quot;\$\{draft\}&quot; &lt;safe&gt;/)
    assert.match(escaped.files.get('frontend/apps/escaped-label/index.html'), /<link rel="icon" type="image\/svg\+xml" href="\.\/assets\/favicon\.svg" \/>/)
    assert.match(escaped.files.get('frontend/apps/escaped-label/public/assets/favicon.svg'), /viewBox="0 0 32 32"/)
    const operationsGuide = escaped.files.get('backend/apps/escaped-label/README.md')
    assert.match(operationsGuide, /maintenance, deployment\/daily backup, retention verification and recovery coverage/)
    assert.match(operationsGuide, /Explicitly declare ephemeral storage/)
    assert.match(operationsGuide, /scaffold remains disabled and never installs production maintenance tools/)


    const routeAlias = await planTradaAppScaffold({
      root,
      input: {
        key: 'invoice-v2',
        label: 'Invoice v2',
        port: 8797,
        publicBasePath: '/trada/invoices/',
        apiBasePath: '/trada/invoices/api',
      },
    })
    assert.match(
      routeAlias.files.get('frontend/apps/invoice-v2/vite.config.ts'),
      /application: "invoices"/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('new apps join split build aggregates without changing standalone wrappers', async () => {
  const root = await createFixture()
  try {
    const packagePath = path.join(root, 'package.json')
    const rootPackage = await readJson(packagePath)
    rootPackage.scripts['build:web:apps'] = 'keep-build-web-apps'
    rootPackage.scripts['build:api:apps'] = 'keep-build-api-apps'
    await writeFile(packagePath, `${JSON.stringify(rootPackage, null, 2)}\n`)

    const plan = await planTradaAppScaffold({ root, input: validInput })
    const nextRootPackage = JSON.parse(plan.nextRootPackageSource)

    assert.equal(nextRootPackage.scripts['build:web'], 'keep-build-web')
    assert.equal(nextRootPackage.scripts['build:api'], 'keep-build-api')
    assert.match(nextRootPackage.scripts['build:web:apps'], /^keep-build-web-apps && /)
    assert.match(nextRootPackage.scripts['build:web:apps'], /frontend\/apps\/ledger run build:workspace/)
    assert.match(nextRootPackage.scripts['build:api:apps'], /^keep-build-api-apps && /)
    assert.match(nextRootPackage.scripts['build:api:apps'], /backend\/apps\/ledger run build:workspace/)

    const frontendPackage = JSON.parse(plan.files.get('frontend/apps/ledger/package.json'))
    const backendPackage = JSON.parse(plan.files.get('backend/apps/ledger/package.json'))
    assert.equal(frontendPackage.scripts.build, 'npm --prefix ../../../trada/foundation/shared run build && npm run build:workspace')
    assert.equal(frontendPackage.scripts['build:workspace'], 'tsc -b && vite build')
    assert.equal(backendPackage.scripts.build, 'npm --prefix ../../../trada/foundation/shared run build && npm run build:workspace')
    assert.equal(backendPackage.scripts['build:workspace'], 'tsc -p tsconfig.json')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('explicit write fails before any repository mutation when the workspace toolchain is unavailable', async () => {
  const root = await createFixture()
  try {
    await assertWriteFailsBeforeMutation(
      root,
      /toolchain is unavailable.*no files were written/i,
    )
    await assert.rejects(readFile(path.join(root, '.codex-local/scaffold.lock')), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('manifest artifact staging rejects copied symlinks before the generator can write through them', async () => {
  const root = await createBuildFixture()
  const outside = await mkdtemp(path.join(os.tmpdir(), 'trada-scaffold-artifact-outside-'))
  try {
    const generatedManifest = path.join(root, 'trada/foundation/shared/dist/app-manifest.json')
    const outsideTarget = path.join(outside, 'generated-manifest.json')
    await unlink(generatedManifest)
    await writeFile(outsideTarget, 'unchanged\n')
    await symlink(outsideTarget, generatedManifest)

    await assert.rejects(
      runTradaAppScaffold({ root, input: validInput, write: true }),
      /unsupported entry|symbolic link/i,
    )

    assert.deepEqual(await readdir(outside), ['generated-manifest.json'])
    assert.equal(await readFile(outsideTarget, 'utf8'), 'unchanged\n')
    assert.deepEqual(await readdir(path.join(root, '.codex-local/scaffold-transactions')), [])
    await assert.rejects(readFile(path.join(root, 'frontend/apps/ledger/package.json')), /ENOENT/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('pre-lock verification covers CSS exports, local presets, and executable files', async (context) => {
  for (const cssExport of ['./motion.css', './styles.css']) {
    await context.test(`shared ${cssExport} export`, async () => {
      const root = await createBuildFixture()
      try {
        const uiPackagePath = path.join(root, 'trada/design-system/package.json')
        const uiPackage = await readJson(uiPackagePath)
        delete uiPackage.exports[cssExport]
        await writeFile(uiPackagePath, `${JSON.stringify(uiPackage, null, 2)}\n`)
        await assertWriteFailsBeforeMutation(root, new RegExp(`toolchain is unavailable.*${cssExport.slice(2).replace('.', '\\.')}`, 'i'))
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })
  }

  for (const preset of [
    'eslint.js',
    'tsconfig/node-app.json',
    'tsconfig/react-app.json',
    'vite.ts',
  ]) {
    await context.test(`local ${preset} preset`, async () => {
      const root = await createBuildFixture()
      try {
        await unlink(path.join(root, 'trada/tooling/config-presets', preset))
        await assertWriteFailsBeforeMutation(root, new RegExp(`preset is unavailable.*${path.basename(preset).replace('.', '\\.')}`, 'i'))
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })
  }

  for (const [packageName, binaryName] of [
    ['typescript', 'tsc'],
    ['eslint', 'eslint'],
    ['vite', 'vite'],
    ['vitest', 'vitest'],
    ['tsx', 'tsx'],
    ['concurrently', 'concurrently'],
  ]) {
    await context.test(`${binaryName} executable file`, async () => {
      const root = await createBuildFixture()
      try {
        const fixturePackage = path.join(root, 'node_modules', packageName)
        await unlink(fixturePackage)
        await cp(path.join(repositoryRoot, 'node_modules', packageName), fixturePackage, { recursive: true })
        const packageJson = await readJson(path.join(fixturePackage, 'package.json'))
        const executable = typeof packageJson.bin === 'string'
          ? packageJson.bin
          : packageJson.bin[binaryName]
        await unlink(path.join(fixturePackage, executable))
        await assertWriteFailsBeforeMutation(root, new RegExp(`invalid ${binaryName}`, 'i'))
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })
  }
})

test('write creates disabled split workspaces, shared shell primitives, merged scripts, and generated manifest artifacts', async () => {
  const root = await createBuildFixture()
  try {
    const result = await runTradaAppScaffold({ root, input: validInput, write: true })
    assert.equal(result.mode, 'write')
    assert.equal(result.architectureVerified, true)
    assert.equal(result.verified, true)
    assert.equal(result.verificationLevel, 'workspace')
    assert.equal(result.workspaceVerification.status, 'passed')

    const manifest = await readJson(path.join(root, 'trada/foundation/shared/src/app-manifest.json'))
    assert.deepEqual(manifest.apps.find((app) => app.key === 'ledger'), {
      key: 'ledger',
      technicalKey: 'ledger',
      label: 'Ledger',
      kind: 'business-app',
      lifecycle: 'active',
      runtimeEnabled: false,
      grantable: false,
      localPort: 9795,
      publicBasePath: '/trada/ledger/',
      apiBasePath: '/trada/ledger/api',
      frontend: {
        workspace: 'frontend/apps/ledger',
        packageName: '@trada/ledger-web',
        sourceRoots: ['src'],
      },
      backend: {
        workspace: 'backend/apps/ledger',
        packageName: '@trada/ledger-api',
        sourceRoots: ['server'],
      },
    })

    const appSource = await readFile(path.join(root, 'frontend/apps/ledger/src/App.tsx'), 'utf8')
    assert.match(appSource, /@trada\/ui\/shell/)
    assert.match(appSource, /<AppShell/)
    assert.match(appSource, /getAppReleaseVersion/)
    assert.match(appSource, /version=\{getAppReleaseVersion\(APP_KEY\)\}/)
    assert.match(appSource, /@trada\/ui\/surfaces/)
    assert.match(appSource, /<Page/)
    assert.match(appSource, /@trada\/ui\/states/)
    assert.match(appSource, /<EmptyState/)
    assert.match(appSource, /URLSearchParams\(window\.location\.search\)/)
    assert.match(appSource, /window\.history\.replaceState/)
    assert.match(appSource, /window\.location\.hash/)
    assert.doesNotMatch(appSource, /showTitle/)
    assert.doesNotMatch(appSource, /Feishu|飞书|permission|role|database|sqlite/i)

    const appTestSource = await readFile(path.join(root, 'frontend/apps/ledger/src/App.test.tsx'), 'utf8')
    assert.match(appTestSource, /keeps the current navigation value in the URL/)
    assert.match(appTestSource, /aria-current/)
    assert.match(appTestSource, /window\.location\.search/)
    assert.match(appTestSource, /window\.location\.hash/)

    const mainSource = await readFile(path.join(root, 'frontend/apps/ledger/src/main.tsx'), 'utf8')
    assert.ok(mainSource.indexOf("@trada/ui/motion.css") < mainSource.indexOf("@trada/ui/styles.css"))
    assert.ok(mainSource.indexOf("@trada/ui/styles.css") < mainSource.indexOf("./styles.css"))
    const stylesSource = await readFile(path.join(root, 'frontend/apps/ledger/src/styles.css'), 'utf8')
    assert.doesNotMatch(stylesSource, /:root|--color-brand\s*:|--color-app-bg\s*:/)
    const indexSource = await readFile(path.join(root, 'frontend/apps/ledger/index.html'), 'utf8')
    const faviconSource = await readFile(path.join(root, 'frontend/apps/ledger/public/assets/favicon.svg'), 'utf8')
    assert.match(indexSource, /<link rel="icon" type="image\/svg\+xml" href="\.\/assets\/favicon\.svg" \/>/)
    assert.match(faviconSource, /<rect\b[^>]*rx="7"[^>]*fill="#15241f"/)
    assert.match(faviconSource, /fill="#f1f5ec"/)
    assert.doesNotMatch(faviconSource, /<text\b/)

    const createAppSource = await readFile(path.join(root, 'backend/apps/ledger/server/createApp.ts'), 'utf8')
    assert.match(createAppSource, /\/api\/health/)
    assert.doesNotMatch(createAppSource, /app\.(post|put|patch|delete)\(/)
    assert.match(createAppSource, /No business routes are registered/)

    const rootPackage = await readJson(path.join(root, 'package.json'))
    assert.match(rootPackage.scripts['dev:ledger'], /frontend\/apps\/ledger/)
    assert.match(rootPackage.scripts['dev:ledger'], /backend\/apps\/ledger/)
    assert.match(rootPackage.scripts['build:web'], /^keep-build-web && /)
    assert.match(rootPackage.scripts['build:web'], /frontend\/apps\/ledger/)
    assert.match(rootPackage.scripts['build:api'], /^keep-build-api && /)
    assert.match(rootPackage.scripts['lint:web'], /^keep-lint-web && /)
    assert.match(rootPackage.scripts['lint:api'], /^keep-lint-api && /)
    assert.match(rootPackage.scripts['test:web'], /^keep-test-web && /)
    assert.match(rootPackage.scripts['test:api'], /^keep-test-api && /)

    assert.deepEqual(await evaluateAppManifestArtifacts(path.join(root, 'trada/foundation/shared')), {
      ok: true,
      staleFiles: [],
    })
    const boundaryReport = await evaluateDependencyBoundaries({ repoRoot: root })
    assert.equal(boundaryReport.ok, true, JSON.stringify(boundaryReport.violations, null, 2))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('clean checkout without Shared or Contracts dist installs and rolls back owned parents safely', { timeout: 180_000 }, async (context) => {
  await context.test('successful write and completed recovery', async () => {
    const root = await createBuildFixture({ withContracts: true })
    try {
      await Promise.all([
        rm(path.join(root, 'trada/foundation/shared/dist'), { recursive: true, force: true }),
        rm(path.join(root, 'trada/foundation/contracts/dist'), { recursive: true, force: true }),
      ])

      const written = await runTradaAppScaffold({ root, input: validInput, write: true })
      assert.equal(written.mode, 'write')
      assert.deepEqual(await evaluateAppManifestArtifacts(path.join(root, 'trada/foundation/shared'), {
        contractsRoot: path.join(root, 'trada/foundation/contracts'),
        includeSharedDist: true,
        includeContractsDist: true,
      }), { ok: true, staleFiles: [] })

      const recovered = await runTradaAppScaffold({ root, input: validInput, write: true })
      assert.equal(recovered.mode, 'recovered')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  await context.test('failed verification retains owned parent trees and restores a clean live checkout', async () => {
    const root = await createBuildFixture({ withContracts: true })
    try {
      await Promise.all([
        rm(path.join(root, 'trada/foundation/shared/dist'), { recursive: true, force: true }),
        rm(path.join(root, 'trada/foundation/contracts/dist'), { recursive: true, force: true }),
      ])
      await assert.rejects(runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name) {
            if (name === 'transaction:before-verify') throw new Error('clean checkout rollback probe')
          },
        },
      }), /clean checkout rollback probe/)

      await assert.rejects(stat(path.join(root, 'trada/foundation/shared/dist')), /ENOENT/)
      await assert.rejects(stat(path.join(root, 'trada/foundation/contracts/dist')), /ENOENT/)
      const transactions = await readdir(path.join(root, '.codex-local/scaffold-transactions'))
      const rolledBack = transactions.find((entry) => entry.startsWith('.rolled-back-'))
      assert.ok(rolledBack)
      const retained = await readdir(path.join(root, '.codex-local/scaffold-transactions', rolledBack, 'cas'))
      assert.equal(retained.filter((entry) => entry.startsWith('rollback-missing-parent-')).length, 2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  await context.test('FOREIGN content in a promoted parent is preserved and stops rollback', async () => {
    const root = await createBuildFixture({ withContracts: true })
    const foreignPath = path.join(root, 'trada/foundation/shared/dist/FOREIGN.txt')
    try {
      await Promise.all([
        rm(path.join(root, 'trada/foundation/shared/dist'), { recursive: true, force: true }),
        rm(path.join(root, 'trada/foundation/contracts/dist'), { recursive: true, force: true }),
      ])
      await assert.rejects(runTradaAppScaffold({
        root,
        input: validInput,
        write: true,
        testHooks: {
          async onBoundary(name, details) {
            if (!name.startsWith('manifest-parent-') || details.relativePath !== 'trada/foundation/shared/dist') return
            await writeFile(foreignPath, 'FOREIGN MUST SURVIVE\n')
            throw new Error('foreign parent race probe')
          },
        },
      }), /automatic rollback stopped safely|FOREIGN/i)
      assert.equal(await readFile(foreignPath, 'utf8'), 'FOREIGN MUST SURVIVE\n')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

test('planning rejects identity, port, package, workspace, and route collisions', async () => {
  const root = await createFixture()
  try {
    const manifestPath = path.join(root, 'trada/foundation/shared/src/app-manifest.json')
    const basePlan = await planTradaAppScaffold({ root, input: validInput })
    for (const [name, mutateEntry, mutateInput, pattern] of [
      ['key', () => undefined, (input) => { input.key = 'ledger' }, /key.*already registered/i],
      ['technical key', (entry) => { entry.key = 'existing'; entry.technicalKey = 'other' }, (input) => { input.key = 'other'; input.publicBasePath = '/trada/other/'; input.apiBasePath = '/trada/other/api'; input.port = 8796 }, /technicalKey.*already registered/i],
      ['port', (entry) => { entry.key = 'existing'; entry.technicalKey = 'existing' }, (input) => { input.key = 'other'; input.publicBasePath = '/trada/other/'; input.apiBasePath = '/trada/other/api' }, /port.*already registered/i],
      ['public path', (entry) => { entry.key = 'existing'; entry.technicalKey = 'existing'; entry.publicBasePath = '/trada/ledger/child/'; entry.apiBasePath = '/trada/ledger/child/api' }, (input) => { input.key = 'other'; input.port = 8796 }, /public.*overlaps/i],
      ['API path', (entry) => { entry.key = 'existing'; entry.technicalKey = 'existing' }, (input) => { input.key = 'other'; input.port = 8796 }, /api.*overlaps/i],
      ['package', (entry) => { entry.key = 'existing'; entry.technicalKey = 'existing'; entry.frontend.packageName = '@trada/other-web' }, (input) => { input.key = 'other'; input.publicBasePath = '/trada/other/'; input.apiBasePath = '/trada/other/api'; input.port = 8796 }, /packageName.*already registered/i],
      ['workspace', (entry) => { entry.key = 'existing'; entry.technicalKey = 'existing'; entry.frontend.workspace = 'frontend/apps/other' }, (input) => { input.key = 'other'; input.publicBasePath = '/trada/other/'; input.apiBasePath = '/trada/other/api'; input.port = 8796 }, /workspace.*already registered/i],
    ]) {
      const collisionEntry = structuredClone(basePlan.entry)
      mutateEntry(collisionEntry)
      collisionEntry.label = 'Existing'
      await writeFile(manifestPath, `${JSON.stringify({ schemaVersion: 1, apps: [collisionEntry] }, null, 2)}\n`)
      const input = structuredClone(validInput)
      mutateInput(input)
      await assert.rejects(planTradaAppScaffold({ root, input }), pattern, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('planning fails closed for invalid keys, traversal paths, symlinks, and existing targets', async () => {
  const root = await createFixture()
  const outside = await mkdtemp(path.join(os.tmpdir(), 'trada-app-scaffold-outside-'))
  try {
    for (const [input, pattern] of [
      [{ ...validInput, key: 'Ledger' }, /lowercase/],
      [{ ...validInput, key: '../ledger' }, /lowercase|traversal/],
      [{ ...validInput, publicBasePath: '/trada/../ledger/' }, /traversal/],
      [{ ...validInput, publicBasePath: '/trada/Ledger/', apiBasePath: '/trada/Ledger/api' }, /lowercase/],
      [{ ...validInput, publicBasePath: '/trada/login/', apiBasePath: '/trada/login/api' }, /reserved.*PassAuth/i],
      [{ ...validInput, publicBasePath: '/trada/account-center/', apiBasePath: '/trada/account-center/api' }, /reserved.*PassAuth/i],
      [{ ...validInput, apiBasePath: '/trada/ledger/%2e%2e/api' }, /encoded|traversal/],
    ]) {
      await assert.rejects(planTradaAppScaffold({ root, input }), pattern)
    }

    await symlink(outside, path.join(root, 'frontend/apps/ledger'))
    await assert.rejects(planTradaAppScaffold({ root, input: validInput }), /symbolic link/i)
    await rm(path.join(root, 'frontend/apps/ledger'))
    await mkdir(path.join(root, 'frontend/apps/ledger'))
    await assert.rejects(planTradaAppScaffold({ root, input: validInput }), /already exists/i)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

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
  const futureAppGuide = await readFile(
    path.join(repositoryRoot, 'docs/architecture/frontend-backend-split/future-app-template.md'),
    'utf8',
  )
  const manifestGuide = await readFile(
    path.join(repositoryRoot, 'trada/docs/architecture/app-manifest-governance.md'),
    'utf8',
  )

  assert.equal(rootPackage.scripts['scaffold:app'], 'node scripts/scaffold-trada-app.mjs')
  assert.match(rootPackage.scripts['test:ops'], /npm run test:ops:core/)
  assert.match(rootPackage.scripts['test:ops:core'], /npm run test:ops:prepared/)
  assert.match(rootPackage.scripts['test:ops:prepared'], /scripts\/scaffold-trada-app\.test\.mjs/)
  assert.match(rootPackage.scripts['test:ops:compiled'], /scripts\/scaffold-trada-app\.test\.mjs/)
  assert.doesNotMatch(await readFile(path.join(repositoryRoot, 'trada/tooling/scripts/scaffold-trada-app.mjs'), 'utf8'), /\/usr\/bin\/lockf/)
  assert.match(await readFile(path.join(repositoryRoot, 'trada/tooling/scripts/scaffold-trada-app.mjs'), 'utf8'), /fcntl\.flock/)
  assert.match(futureAppGuide, /scaffold:app/)
  assert.match(futureAppGuide, /--write/)
  assert.match(futureAppGuide, /runtimeEnabled=false/)
  assert.match(futureAppGuide, /grantable=false/)
  assert.match(futureAppGuide, /Nginx|systemd|deploy/)
  assert.match(manifestGuide, /scaffold:app/)
})
