import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

import { evaluateDependencyBoundaries, isIgnoredRelativePath } from './check-boundaries.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function writeFixtureFile(root, relativePath, source) {
  const absolutePath = path.join(root, relativePath)
  await mkdir(path.dirname(absolutePath), { recursive: true })
  await writeFile(absolutePath, source)
}

test('boundary scanner includes source coverage modules but ignores generated coverage reports', async () => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-boundaries-'))
  try {
    await writeFixtureFile(
      fixtureRoot,
      'backend/apps/stoka/server/modules/coverage/coverageRoutes.ts',
      "import React from 'react'\nexport const route = React\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'backend/apps/stoka/server/badBackendImport.ts',
      "import { Button } from '@trada/ui/controls'\nexport const button = Button\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'backend/apps/stoka/package.json',
      JSON.stringify({ dependencies: { react: 'latest' } }, null, 2),
    )
    await writeFixtureFile(
      fixtureRoot,
      'frontend/apps/stoka/src/badFrontendImport.ts',
      "import fs from 'node:fs'\nexport const read = fs.readFileSync\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'frontend/apps/stoka/package.json',
      JSON.stringify({ dependencies: { express: 'latest' } }, null, 2),
    )
    await writeFixtureFile(
      fixtureRoot,
      'frontend/packages/ui/src/badUiImport.ts',
      "import { App } from 'frontend/apps/stoka/src/App'\nexport const app = App\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'packages/contracts/package.json',
      JSON.stringify({ dependencies: { express: 'latest' } }, null, 2),
    )
    await writeFixtureFile(
      fixtureRoot,
      'coverage/generated.ts',
      "import React from 'react'\nexport const ignored = React\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'apps/stoka/coverage/generated.ts',
      "import React from 'react'\nexport const ignored = React\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'frontend/packages/ui/coverage/generated.ts',
      "import express from 'express'\nexport const ignored = express\n",
    )

    const report = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })

    assert.equal(isIgnoredRelativePath('coverage'), true)
    assert.equal(isIgnoredRelativePath('coverage/example.txt'), true)
    assert.equal(isIgnoredRelativePath('apps/stoka/coverage'), true)
    assert.equal(isIgnoredRelativePath('apps/stoka/coverage/example.txt'), true)
    assert.equal(isIgnoredRelativePath('backend/apps/stoka/coverage'), true)
    assert.equal(isIgnoredRelativePath('backend/apps/stoka/coverage/example.txt'), true)
    assert.equal(isIgnoredRelativePath('frontend/packages/ui/coverage'), true)
    assert.equal(isIgnoredRelativePath('frontend/packages/ui/coverage/example.txt'), true)
    assert.equal(isIgnoredRelativePath('backend/apps/stoka/server/modules/coverage'), false)
    assert.equal(isIgnoredRelativePath('backend/apps/stoka/server/modules/coverage/coverageRoutes.ts'), false)

    assert.equal(report.ok, false)
    assert.deepEqual(
      report.violations.map((violation) => violation.file).sort(),
      [
        'backend/apps/stoka/package.json',
        'backend/apps/stoka/server/badBackendImport.ts',
        'backend/apps/stoka/server/modules/coverage/coverageRoutes.ts',
        'frontend/apps/stoka/package.json',
        'frontend/apps/stoka/src/badFrontendImport.ts',
        'frontend/packages/ui/src/badUiImport.ts',
        'packages/contracts/package.json',
      ],
    )
    assert.deepEqual(
      report.violations.map((violation) => violation.rule).sort(),
      [
        'backend-manifest-no-frontend-runtime-deps',
        'backend-no-frontend-imports',
        'backend-no-frontend-imports',
        'contracts-manifest-no-runtime-deps',
        'frontend-manifest-no-backend-runtime-deps',
        'frontend-no-server-imports',
        'ui-no-app-or-server-imports',
      ],
    )

    const strictResult = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'scripts/check-boundaries.mjs'), '--strict', '--repo-root', fixtureRoot],
      { encoding: 'utf8' },
    )
    assert.notEqual(strictResult.status, 0)
    assert.match(strictResult.stdout, /violations found/)
    assert.match(strictResult.stdout, /frontend\/apps\/stoka\/package\.json/)
    assert.match(strictResult.stdout, /backend\/apps\/stoka\/server\/modules\/coverage\/coverageRoutes\.ts/)
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})

test('build-only Vite and tsx packages are not production runtime dependencies', async () => {
  for (const app of ['platform', 'formdesk', 'stoka', 'seal', 'fapiaorule']) {
    const manifest = JSON.parse(await readFile(path.join(repoRoot, 'frontend/apps', app, 'package.json'), 'utf8'))
    assert.equal(manifest.dependencies?.vite, undefined, `${app} must not ship Vite as a runtime dependency`)
    assert.equal(manifest.dependencies?.['@vitejs/plugin-react'], undefined, `${app} must not ship the Vite React plugin at runtime`)
    assert.match(manifest.devDependencies?.vite ?? '', /^\^8\./)
    assert.match(manifest.devDependencies?.['@vitejs/plugin-react'] ?? '', /^\^6\./)
  }

  for (const app of ['platform', 'formdesk', 'seal', 'fapiaorule']) {
    const manifest = JSON.parse(await readFile(path.join(repoRoot, 'backend/apps', app, 'package.json'), 'utf8'))
    assert.equal(manifest.dependencies?.tsx, undefined, `${app} must not ship tsx in the compiled runtime`)
    assert.match(manifest.devDependencies?.tsx ?? '', /^\^4\./)
  }
})

test('Seal production asset recompression uses compiled JavaScript without tsx', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'backend/apps/seal/package.json'), 'utf8'))
  const rootManifest = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'))

  assert.equal(manifest.scripts?.['assets:recompress'], 'node dist-server/server/scripts/recompressAssets.js')
  assert.equal(manifest.scripts?.['assets:recompress:dev'], 'tsx server/scripts/recompressAssets.ts')
  assert.equal(manifest.dependencies?.tsx, undefined)

  const compiledCommandUrl = pathToFileURL(
    path.join(repoRoot, 'backend/apps/seal/dist-server/server/scripts/recompressAssets.js'),
  ).href
  const loadResult = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', `await import(${JSON.stringify(compiledCommandUrl)})`],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production' },
    },
  )
  assert.equal(loadResult.status, 0, loadResult.stderr)

  assert.equal(
    rootManifest.scripts?.['verify:seal-production-layout'],
    'node scripts/ops/verify-seal-production-layout.mjs',
  )
  const productionLayoutGate = await readFile(
    path.join(repoRoot, 'scripts/ops/verify-seal-production-layout.mjs'),
    'utf8',
  )
  assert.match(productionLayoutGate, /mkdtempSync/)
  assert.match(productionLayoutGate, /\['ci', '--omit=dev', '--workspaces'\]/)
  assert.match(productionLayoutGate, /dist-server\/server\/scripts\/recompressAssets\.js/)
  assert.match(productionLayoutGate, /--dry-run/)
  assert.match(productionLayoutGate, /node_modules.*tsx/)
})

test('ExcelJS uuid mitigation is scoped, authoritative, and valid to npm', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'))
  const lock = JSON.parse(await readFile(path.join(repoRoot, 'package-lock.json'), 'utf8'))

  assert.equal(manifest.dependencies?.uuid, undefined)
  assert.equal(manifest.dependencies?.exceljs, '4.4.0')
  assert.equal(manifest.overrides?.uuid, undefined)
  assert.equal(manifest.overrides?.exceljs?.uuid, '11.1.1')
  assert.equal(lock.packages?.['']?.dependencies?.exceljs, '4.4.0')
  assert.equal(lock.packages?.['node_modules/exceljs']?.version, '4.4.0')
  assert.equal(lock.packages?.['node_modules/exceljs']?.dependencies?.uuid, '^8.3.0')
  assert.equal(lock.packages?.['node_modules/uuid']?.version, '11.1.1')
  assert.equal(lock.packages?.['node_modules/exceljs/node_modules/uuid'], undefined)
  const lockedUuidVersions = Object.entries(lock.packages)
    .filter(([packagePath]) => packagePath.endsWith('/uuid'))
    .map(([, metadata]) => metadata.version)
  assert.deepEqual([...new Set(lockedUuidVersions)], ['11.1.1'])

  const dependencyTree = spawnSync('npm', ['ls', 'uuid', 'exceljs', '--all', '--workspaces', '--depth=3'], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  assert.equal(dependencyTree.status, 0, dependencyTree.stderr || dependencyTree.stdout)
})

test('ops docs describe the required public smoke origin and cutover manifest gate', async () => {
  const runbook = await readFile(path.join(repoRoot, 'docs/ops/online-dual-app-runbook.md'), 'utf8')
  const authDeployment = await readFile(path.join(repoRoot, 'docs/ops/platform-auth-deployment.md'), 'utf8')

  assert.match(runbook, /deploy-production\.sh.*requires `TRADA_PUBLIC_ORIGIN`/s)
  assert.match(runbook, /normal TLS validation/i)
  assert.match(authDeployment, /passauth-required-cutover\.mjs manifest --backup-dir/)
  assert.match(authDeployment, /backup-manifest\.json/)
  assert.match(authDeployment, /passauth-required-cutover-checkpoints\.json/)
  assert.match(authDeployment, /same source databases, unchanged backup artifacts/i)
})

test('business modules share the required-mode verifier URL parser and Seal has no local-session dead config', async () => {
  const sharedModuleAccess = await readFile(
    path.join(repoRoot, 'packages/shared/src/moduleAccess.ts'),
    'utf8',
  )
  assert.match(sharedModuleAccess, /export function parsePlatformAuthVerifyUrl/)

  for (const app of ['formdesk', 'seal', 'fapiaorule']) {
    const runtimeConfig = await readFile(
      path.join(repoRoot, 'backend/apps', app, 'server/runtimeConfig.ts'),
      'utf8',
    )
    assert.match(runtimeConfig, /parsePlatformAuthVerifyUrl/)
    assert.doesNotMatch(runtimeConfig, /function parsePlatformAuthVerifyUrl/)
  }

  const stokaEnv = await readFile(path.join(repoRoot, 'backend/apps/stoka/server/env.ts'), 'utf8')
  assert.match(stokaEnv, /parsePlatformAuthVerifyUrl/)
  assert.doesNotMatch(stokaEnv, /function parsePlatformAuthVerifyUrl/)

  const sealRuntimeConfig = await readFile(
    path.join(repoRoot, 'backend/apps/seal/server/runtimeConfig.ts'),
    'utf8',
  )
  const sealEnvTemplate = await readFile(path.join(repoRoot, 'backend/apps/seal/.env.example'), 'utf8')
  assert.doesNotMatch(sealRuntimeConfig, /secureSessionCookie|sessionCookieName|sessionCookiePath/)
  assert.doesNotMatch(sealEnvTemplate, /^SESSION_COOKIE_(?:NAME|PATH|SECURE)=/m)
})

test('coverage docs consistently record plan and order object history as Covered', async () => {
  const audit = await readFile(path.join(repoRoot, 'docs/product/BACKEND_FRONTEND_COVERAGE_AUDIT.md'), 'utf8')
  const strategy = await readFile(path.join(repoRoot, 'docs/product/BACKEND_FRONTEND_COVERAGE_STRATEGY.md'), 'utf8')

  assert.doesNotMatch(audit, /\| Partial \|[^\n]*Stoka 审计下钻/)
  assert.match(audit, /本轮实际修复[^\n]*对象历史/)
  assert.match(strategy, /当前无已确认的 Stoka 覆盖缺口/)
})

test('business-module env templates select required PassAuth mode', async () => {
  for (const app of ['formdesk', 'stoka', 'seal', 'fapiaorule']) {
    const template = await readFile(path.join(repoRoot, 'backend/apps', app, '.env.example'), 'utf8')
    assert.match(template, /^PLATFORM_AUTH_MODE=required$/m, `${app} template must use required auth mode`)
    assert.doesNotMatch(template, /^PLATFORM_AUTH_MODE=(?:off|bridge)$/m)
  }
})
