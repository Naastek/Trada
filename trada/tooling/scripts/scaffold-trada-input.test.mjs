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

