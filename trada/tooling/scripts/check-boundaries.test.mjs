import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

import { evaluateDependencyBoundaries, isIgnoredRelativePath } from './check-boundaries.mjs'
import { copyWorkspaceManifests } from './ops/verify-seal-production-layout.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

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
      'trada/foundation/shared/src/app-manifest.json',
      JSON.stringify({
        schemaVersion: 1,
        apps: [{
          key: 'stoka',
          technicalKey: 'stoka',
          label: 'Stoka',
          kind: 'business-app',
          lifecycle: 'active',
          runtimeEnabled: true,
          grantable: true,
          localPort: 3000,
          publicBasePath: '/trada/stoka/',
          apiBasePath: '/trada/stoka/api',
          frontend: { workspace: 'frontend/apps/stoka', packageName: '@trada/stoka-web', sourceRoots: ['src'] },
          backend: { workspace: 'backend/apps/stoka', packageName: '@trada/stoka-api', sourceRoots: ['server'] },
        }],
      }),
    )
    await writeFixtureFile(
      fixtureRoot,
      'backend/apps/stoka/server/badBackendImport.ts',
      "import { Button } from '@trada/ui/controls'\nexport const button = Button\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'backend/apps/stoka/package.json',
      JSON.stringify({ name: '@trada/stoka-api', dependencies: { react: 'latest' } }, null, 2),
    )
    await writeFixtureFile(
      fixtureRoot,
      'frontend/apps/stoka/src/badFrontendImport.ts',
      "import fs from 'node:fs'\nexport const read = fs.readFileSync\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'frontend/apps/stoka/package.json',
      JSON.stringify({ name: '@trada/stoka-web', dependencies: { express: 'latest' } }, null, 2),
    )
    await writeFixtureFile(
      fixtureRoot,
      'trada/design-system/src/badUiImport.ts',
      "import { App } from 'frontend/apps/stoka/src/App'\nexport const app = App\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'trada/foundation/contracts/package.json',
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
      'trada/design-system/coverage/generated.ts',
      "import express from 'express'\nexport const ignored = express\n",
    )

    const report = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })

    assert.equal(isIgnoredRelativePath('coverage'), true)
    assert.equal(isIgnoredRelativePath('coverage/example.txt'), true)
    assert.equal(isIgnoredRelativePath('apps/stoka/coverage'), true)
    assert.equal(isIgnoredRelativePath('apps/stoka/coverage/example.txt'), true)
    assert.equal(isIgnoredRelativePath('backend/apps/stoka/coverage'), true)
    assert.equal(isIgnoredRelativePath('backend/apps/stoka/coverage/example.txt'), true)
    assert.equal(isIgnoredRelativePath('trada/design-system/coverage'), true)
    assert.equal(isIgnoredRelativePath('trada/design-system/coverage/example.txt'), true)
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
        'trada/design-system/src/badUiImport.ts',
        'trada/foundation/contracts/package.json',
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
      [path.join(repoRoot, 'trada/tooling/scripts/check-boundaries.mjs'), '--strict', '--repo-root', fixtureRoot],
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

test('boundary scanner derives app roots from the manifest and rejects unregistered or cross-app sources', async () => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-manifest-boundaries-'))
  try {
    await writeFixtureFile(
      fixtureRoot,
      'trada/foundation/shared/src/app-manifest.json',
      JSON.stringify({
        schemaVersion: 1,
        apps: [
          {
            key: 'alpha',
            technicalKey: 'alpha',
            label: 'Alpha',
            kind: 'business-app',
            lifecycle: 'active',
            runtimeEnabled: true,
            grantable: true,
            localPort: 8001,
            publicBasePath: '/trada/alpha/',
            apiBasePath: '/trada/alpha/api',
            frontend: { workspace: 'frontend/apps/alpha', packageName: '@trada/alpha-web', sourceRoots: ['src'] },
            backend: { workspace: 'backend/apps/alpha', packageName: '@trada/alpha-api', sourceRoots: ['server'] },
          },
          {
            key: 'beta',
            technicalKey: 'beta',
            label: 'Beta',
            kind: 'business-app',
            lifecycle: 'active',
            runtimeEnabled: true,
            grantable: true,
            localPort: 8002,
            publicBasePath: '/trada/beta/',
            apiBasePath: '/trada/beta/api',
            frontend: { workspace: 'frontend/apps/beta', packageName: '@trada/beta-web', sourceRoots: ['src', 'missing-source'] },
            backend: { workspace: 'backend/apps/beta', packageName: '@trada/beta-api', sourceRoots: ['server'] },
          },
        ],
      }),
    )
    await writeFixtureFile(
      fixtureRoot,
      'frontend/apps/alpha/src/crossApp.ts',
      "import { owner } from '../../beta/src/owner'\nexport const value = owner\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'frontend/apps/alpha/src/crossAlias.ts',
      "import { owner } from '@/../../beta/src/owner'\nexport const value = owner\n",
    )
    await writeFixtureFile(fixtureRoot, 'frontend/apps/beta/src/owner.ts', 'export const owner = true\n')
    await writeFixtureFile(
      fixtureRoot,
      'backend/apps/alpha/server/crossPackage.ts',
      "import { owner } from '@trada/beta-api/internal'\nexport const value = owner\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'frontend/apps/alpha/src/backendPackageLeak.ts',
      "import { alpha } from '@trada/alpha-api/internal'\nexport const leaked = alpha\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'backend/apps/alpha/server/frontendPackageLeak.ts',
      "import { alpha } from '@trada/alpha-web/private'\nexport const leaked = alpha\n",
    )
    await writeFixtureFile(fixtureRoot, 'frontend/apps/unregistered/src/index.ts', 'export const value = true\n')
    await writeFixtureFile(fixtureRoot, 'backend/apps/alpha/server/index.ts', 'export const value = true\n')
    await writeFixtureFile(fixtureRoot, 'backend/apps/beta/server/index.ts', 'export const value = true\n')
    await writeFixtureFile(fixtureRoot, 'frontend/apps/alpha/package.json', JSON.stringify({
      name: '@trada/alpha-web',
      dependencies: {
        '@trada/alpha-api': 'file:../../../backend/apps/alpha',
        '@trada/beta-web': 'file:../beta',
      },
    }))
    await writeFixtureFile(fixtureRoot, 'frontend/apps/beta/package.json', JSON.stringify({ name: '@trada/not-beta-web' }))
    await writeFixtureFile(fixtureRoot, 'backend/apps/alpha/package.json', JSON.stringify({
      name: '@trada/alpha-api',
      dependencies: {
        '@trada/alpha-web': 'file:../../../frontend/apps/alpha',
        '@trada/beta-api': 'file:../beta',
      },
    }))
    await writeFixtureFile(
      fixtureRoot,
      'trada/foundation/shared/src/appLeak.ts',
      "import { alpha } from '@trada/alpha-api/internal'\nexport const leaked = alpha\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'trada/foundation/contracts/src/appLeak.ts',
      "import type { Alpha } from '@trada/alpha-web/private'\nexport type Leaked = Alpha\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'trada/design-system/src/appLeak.ts',
      "export { alpha } from '@trada/alpha-api/internal'\n",
    )
    await writeFixtureFile(fixtureRoot, 'trada/foundation/shared/package.json', JSON.stringify({ name: '@trada/shared', dependencies: { '@trada/alpha-api': 'workspace:*' } }))
    await writeFixtureFile(fixtureRoot, 'trada/foundation/contracts/package.json', JSON.stringify({ name: '@trada/contracts', dependencies: { '@trada/alpha-web': 'workspace:*' } }))
    await writeFixtureFile(fixtureRoot, 'trada/design-system/package.json', JSON.stringify({ name: '@trada/ui', dependencies: { '@trada/alpha-api': 'workspace:*' } }))

    const report = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })

    assert.ok(report.violations.some((violation) =>
      violation.rule === 'frontend-app-no-cross-app-imports' &&
      violation.file === 'frontend/apps/alpha/src/crossApp.ts',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'app-manifest-unregistered-frontend-app' &&
      violation.file === 'frontend/apps/unregistered',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'backend-app-no-cross-app-imports' &&
      violation.file === 'backend/apps/alpha/server/crossPackage.ts',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'frontend-no-server-imports' &&
      violation.file === 'frontend/apps/alpha/src/backendPackageLeak.ts' &&
      violation.import === '@trada/alpha-api/internal',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'backend-no-frontend-imports' &&
      violation.file === 'backend/apps/alpha/server/frontendPackageLeak.ts' &&
      violation.import === '@trada/alpha-web/private',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'frontend-app-no-cross-app-imports' &&
      violation.file === 'frontend/apps/alpha/src/crossAlias.ts',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'frontend-app-manifest-no-cross-app-deps' &&
      violation.file === 'frontend/apps/alpha/package.json',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'backend-app-manifest-no-cross-app-deps' &&
      violation.file === 'backend/apps/alpha/package.json',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'frontend-manifest-no-backend-runtime-deps' &&
      violation.file === 'frontend/apps/alpha/package.json' &&
      violation.dependency === '@trada/alpha-api',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'backend-manifest-no-frontend-runtime-deps' &&
      violation.file === 'backend/apps/alpha/package.json' &&
      violation.dependency === '@trada/alpha-web',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'app-manifest-frontend-package-name-mismatch' &&
      violation.file === 'frontend/apps/beta/package.json',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'app-manifest-missing-backend-package-manifest' &&
      violation.file === 'backend/apps/beta/package.json',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'app-manifest-missing-frontend-source-root' &&
      violation.file === 'frontend/apps/beta/missing-source',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'shared-no-react-server-db-imports' &&
      violation.file === 'trada/foundation/shared/src/appLeak.ts' &&
      violation.import === '@trada/alpha-api/internal',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'contracts-no-runtime-imports' &&
      violation.file === 'trada/foundation/contracts/src/appLeak.ts' &&
      violation.import === '@trada/alpha-web/private',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'ui-no-app-or-server-imports' &&
      violation.file === 'trada/design-system/src/appLeak.ts' &&
      violation.import === '@trada/alpha-api/internal',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'shared-manifest-no-runtime-deps' &&
      violation.file === 'trada/foundation/shared/package.json' &&
      violation.dependency === '@trada/alpha-api',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'contracts-manifest-no-runtime-deps' &&
      violation.file === 'trada/foundation/contracts/package.json' &&
      violation.dependency === '@trada/alpha-web',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'frontend-ui-manifest-no-app-runtime-deps' &&
      violation.file === 'trada/design-system/package.json' &&
      violation.dependency === '@trada/alpha-api',
    ))
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})

test('backend shared infrastructure rejects App source and package dependencies while allowing shared contracts', async () => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-backend-shared-boundaries-'))
  try {
    await writeFixtureFile(
      fixtureRoot,
      'trada/foundation/shared/src/app-manifest.json',
      JSON.stringify({
        schemaVersion: 1,
        apps: [{
          key: 'seal',
          technicalKey: 'seal',
          label: 'Seal',
          kind: 'business-app',
          lifecycle: 'active',
          runtimeEnabled: true,
          grantable: true,
          localPort: 8792,
          publicBasePath: '/trada/seal/',
          apiBasePath: '/trada/seal/api',
          frontend: { workspace: 'frontend/apps/seal', packageName: '@trada/seal-web', sourceRoots: ['src'] },
          backend: { workspace: 'backend/apps/seal', packageName: '@trada/seal-api', sourceRoots: ['server'] },
        }],
      }),
    )
    await writeFixtureFile(fixtureRoot, 'frontend/apps/seal/src/index.ts', 'export const sealWeb = true\n')
    await writeFixtureFile(fixtureRoot, 'backend/apps/seal/server/index.ts', 'export const sealApi = true\n')
    await writeFixtureFile(fixtureRoot, 'frontend/apps/seal/package.json', JSON.stringify({ name: '@trada/seal-web' }))
    await writeFixtureFile(fixtureRoot, 'backend/apps/seal/package.json', JSON.stringify({ name: '@trada/seal-api' }))
    await writeFixtureFile(
      fixtureRoot,
      'trada/foundation/backend-kit/src/appSourceLeak.ts',
      "import { createApp } from '../../../backend/apps/seal/server/createApp'\nexport const leaked = createApp\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'trada/foundation/backend-kit/src/appPackageLeak.ts',
      "import { createApp } from '@trada/seal-api/createApp'\nexport const leaked = createApp\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'trada/foundation/backend-kit/src/frontendRuntimeLeak.ts',
      "import { Button } from '@trada/ui/controls'\nexport const leaked = Button\n",
    )
    await writeFixtureFile(
      fixtureRoot,
      'trada/foundation/backend-kit/src/safeTransport.ts',
      "import type { PlatformModuleAccessResponseDto } from '@trada/contracts/passauth'\nimport { MODULE_KEYS } from '@trada/shared/moduleAccess'\nexport const safe = [MODULE_KEYS, null as PlatformModuleAccessResponseDto | null]\n",
    )
    await writeFixtureFile(fixtureRoot, 'trada/foundation/contracts/package.json', JSON.stringify({ name: '@trada/contracts' }))
    await writeFixtureFile(fixtureRoot, 'trada/foundation/shared/package.json', JSON.stringify({ name: '@trada/shared' }))
    await writeFixtureFile(fixtureRoot, 'trada/foundation/backend-kit/package.json', JSON.stringify({
      name: '@trada/backend-kit',
      dependencies: {
        '@trada/contracts': 'file:../contracts',
        '@trada/seal-api': 'file:../../backend/apps/seal',
        '@trada/shared': 'file:../shared',
        react: '^19.2.5',
      },
      devDependencies: {
        '@trada/seal-web': 'file:../../frontend/apps/seal',
        '@trada/ui': 'file:../../trada/design-system',
      },
      optionalDependencies: {
        vite: '^8.0.1',
      },
      peerDependencies: {
        'react-dom': '^19.2.5',
      },
    }))

    const report = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })

    assert.equal(report.ok, false)
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'backend-shared-no-app-source-imports' &&
      violation.file === 'trada/foundation/backend-kit/src/appSourceLeak.ts' &&
      violation.import === '../../../backend/apps/seal/server/createApp',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'backend-shared-no-app-package-imports' &&
      violation.file === 'trada/foundation/backend-kit/src/appPackageLeak.ts' &&
      violation.import === '@trada/seal-api/createApp',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'backend-shared-no-frontend-runtime-imports' &&
      violation.file === 'trada/foundation/backend-kit/src/frontendRuntimeLeak.ts' &&
      violation.import === '@trada/ui/controls',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'backend-shared-manifest-no-app-deps' &&
      violation.file === 'trada/foundation/backend-kit/package.json' &&
      violation.dependencySection === 'dependencies' &&
      violation.dependency === '@trada/seal-api',
    ))
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'backend-shared-manifest-no-app-deps' &&
      violation.file === 'trada/foundation/backend-kit/package.json' &&
      violation.dependencySection === 'devDependencies' &&
      violation.dependency === '@trada/seal-web',
    ))
    for (const [dependencySection, dependency] of [
      ['dependencies', 'react'],
      ['devDependencies', '@trada/ui'],
      ['optionalDependencies', 'vite'],
      ['peerDependencies', 'react-dom'],
    ]) {
      assert.ok(report.violations.some((violation) =>
        violation.rule === 'backend-shared-manifest-no-frontend-runtime-deps' &&
        violation.file === 'trada/foundation/backend-kit/package.json' &&
        violation.dependencySection === dependencySection &&
        violation.dependency === dependency,
      ))
    }
    assert.equal(
      report.violations.some((violation) => violation.file === 'trada/foundation/backend-kit/src/safeTransport.ts'),
      false,
    )
    assert.equal(
      report.violations.some((violation) =>
        violation.file === 'trada/foundation/backend-kit/package.json' &&
        (violation.dependency === '@trada/contracts' || violation.dependency === '@trada/shared'),
      ),
      false,
    )
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})

test('boundary scanner fails closed when the app manifest is missing', async () => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-missing-manifest-'))
  try {
    await writeFixtureFile(fixtureRoot, 'frontend/apps/expenses/src/index.ts', 'export const value = true\n')
    const report = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })

    assert.equal(report.ok, false)
    assert.ok(report.violations.some((violation) =>
      violation.rule === 'app-manifest-missing' &&
      violation.file === 'trada/foundation/shared/src/app-manifest.json',
    ))
    const strictResult = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'trada/tooling/scripts/check-boundaries.mjs'), '--strict', '--repo-root', fixtureRoot],
      { encoding: 'utf8' },
    )
    assert.notEqual(strictResult.status, 0)
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})

test('root build checks architecture before broad App work and verification retains the test suites', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'))
  const sharedManifest = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/package.json'), 'utf8'))
  assert.equal(
    manifest.scripts?.build,
    'npm run build:packages && npm run check:architecture && npm run build:web:apps && npm run build:api:apps',
  )
  assert.equal(manifest.scripts?.['check:architecture'], 'node scripts/verify-architecture.mjs')
  assert.match(manifest.scripts?.['test:packages'] ?? '', /^npm run build:packages && /)
  assert.match(manifest.scripts?.test ?? '', /^npm run check:file-size && npm run verify:architecture && /)
  assert.equal(
    manifest.scripts?.['generate:app-manifest'],
    'npm --workspace ./trada/foundation/shared run generate:app-manifest',
  )
  assert.equal(
    sharedManifest.scripts?.build,
    'node scripts/generate-app-manifest.mjs --regenerate',
  )
  assert.equal(
    sharedManifest.scripts?.['generate:app-manifest'],
    'node scripts/generate-app-manifest.mjs --regenerate',
  )
  assert.equal(manifest.scripts?.['verify:architecture'], 'npm run test:packages && node scripts/verify-architecture.mjs')
})

test('build-only Vite and tsx packages are not production runtime dependencies', async () => {
  const appManifest = JSON.parse(await readFile(
    path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json'),
    'utf8',
  ))
  for (const app of appManifest.apps) {
    const frontendManifest = JSON.parse(await readFile(
      path.join(repoRoot, app.frontend.workspace, 'package.json'),
      'utf8',
    ))
    assert.equal(frontendManifest.dependencies?.vite, undefined, `${app.key} must not ship Vite as a runtime dependency`)
    assert.equal(frontendManifest.dependencies?.['@vitejs/plugin-react'], undefined, `${app.key} must not ship the Vite React plugin at runtime`)
    assert.match(frontendManifest.devDependencies?.vite ?? '', /^\^8\./)
    assert.match(frontendManifest.devDependencies?.['@vitejs/plugin-react'] ?? '', /^\^6\./)

    const backendManifest = JSON.parse(await readFile(
      path.join(repoRoot, app.backend.workspace, 'package.json'),
      'utf8',
    ))
    assert.equal(backendManifest.dependencies?.tsx, undefined, `${app.key} must not ship tsx in the compiled runtime`)
    assert.match(backendManifest.devDependencies?.tsx ?? '', /^\^4\./)
  }
})

test('Seal production layout copies declared workspaces without retired parent directories', async () => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-seal-workspaces-'))
  const sourceRoot = path.join(fixtureRoot, 'source')
  const layoutRoot = path.join(fixtureRoot, 'production')
  const workspaces = ['frontend/apps/*', 'backend/apps/*', 'packages/*', 'trada/foundation/*', 'trada/design-system']
  const packages = ['frontend/apps/seal', 'backend/apps/seal', 'packages/document-text', 'trada/foundation/shared', 'trada/foundation/contracts', 'trada/foundation/backend-kit', 'trada/design-system']
  try {
    await writeFixtureFile(sourceRoot, 'package.json', JSON.stringify({ private: true, workspaces }))
    await writeFixtureFile(sourceRoot, 'package-lock.json', JSON.stringify({ lockfileVersion: 3 }))
    for (const workspace of packages) {
      await writeFixtureFile(sourceRoot, `${workspace}/package.json`, JSON.stringify({ name: workspace }))
    }
    copyWorkspaceManifests(layoutRoot, sourceRoot)
    for (const workspace of packages) {
      assert.equal(
        await readFile(path.join(layoutRoot, workspace, 'package.json'), 'utf8'),
        await readFile(path.join(sourceRoot, workspace, 'package.json'), 'utf8'),
      )
    }
    assert.deepEqual(JSON.parse(await readFile(path.join(layoutRoot, 'package.json'), 'utf8')).workspaces, workspaces)
    assert.equal(await readFile(path.join(layoutRoot, 'package-lock.json'), 'utf8'), await readFile(path.join(sourceRoot, 'package-lock.json'), 'utf8'))
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true })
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
    path.join(repoRoot, 'trada/tooling/scripts/ops/verify-seal-production-layout.mjs'),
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
  const runbook = await readFile(path.join(repoRoot, 'trada/docs/ops/online-dual-app-runbook.md'), 'utf8')
  const authDeployment = await readFile(path.join(repoRoot, 'docs/ops/platform-auth-deployment.md'), 'utf8')

  assert.match(runbook, /deploy-production\.sh.*requires `TRADA_PUBLIC_ORIGIN`/s)
  assert.match(runbook, /normal TLS validation/i)
  assert.match(authDeployment, /passauth-required-cutover\.mjs manifest --backup-dir/)
  assert.match(authDeployment, /backup-manifest\.json/)
  assert.match(authDeployment, /passauth-required-cutover-checkpoints\.json/)
  assert.match(authDeployment, /same source databases, unchanged backup artifacts/i)
})

test('current route and split-workspace docs cover every runtime App from the manifest', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
  const routeDocs = await Promise.all([
    'trada/docs/ops/online-dual-app-runbook.md',
    'docs/ops/platform-auth-deployment.md',
  ].map((relativePath) => readFile(path.join(repoRoot, relativePath), 'utf8')))
  const splitDocs = await Promise.all([
    'docs/architecture/frontend-backend-split/runtime-boundaries.md',
    'docs/ops/frontend-backend-split-deploy.md',
  ].map((relativePath) => readFile(path.join(repoRoot, relativePath), 'utf8')))

  for (const app of manifest.apps.filter((candidate) => candidate.runtimeEnabled)) {
    for (const contents of routeDocs) {
      assert.match(contents, new RegExp(app.publicBasePath.replaceAll('/', '\\/')))
      if (app.key === 'passauth') {
        const hasGenericContract = /\/trada\/passauth\/api\/\*/.test(contents)
        const hasExplicitContracts = /\/trada\/passauth\/api\/auth\/\*/.test(contents)
          && /\/trada\/passauth\/api\/passauth\/\*/.test(contents)
        assert.ok(hasGenericContract || hasExplicitContracts, 'PassAuth API route contract is missing')
      } else {
        assert.match(contents, new RegExp(`${app.apiBasePath.replaceAll('/', '\\/')}\\/\\*`))
      }
    }
    for (const contents of splitDocs) {
      assert.match(contents, new RegExp(app.frontend.workspace.replaceAll('/', '\\/')))
      assert.match(contents, new RegExp(app.backend.workspace.replaceAll('/', '\\/')))
    }
  }
})

test('business modules share the required-mode verifier URL parser and Seal has no local-session dead config', async () => {
  const sharedModuleAccess = await readFile(
    path.join(repoRoot, 'trada/foundation/shared/src/moduleAccess.ts'),
    'utf8',
  )
  assert.match(sharedModuleAccess, /export function parsePlatformAuthVerifyUrl/)

  for (const app of ['formdesk', 'seal', 'expenses']) {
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
  assert.match(audit, /\| Stoka 计划\/订单对象历史 \| Covered \|/)
  assert.match(audit, /PlanEntrySection\.tsx[^\n]*OrderEntrySection\.tsx[^\n]*OperationHistoryDialog\.tsx/)
  assert.match(strategy, /Stoka 计划\/订单对象历史保持 Covered/)
})

test('business-module env templates select required PassAuth mode', async () => {
  for (const app of ['formdesk', 'stoka', 'seal', 'expenses']) {
    const template = await readFile(path.join(repoRoot, 'backend/apps', app, '.env.example'), 'utf8')
    assert.match(template, /^PLATFORM_AUTH_MODE=required$/m, `${app} template must use required auth mode`)
    assert.doesNotMatch(template, /^PLATFORM_AUTH_MODE=(?:off|bridge)$/m)
  }
})

test('application-owned support packages keep their real consumers after the public-layer move', async () => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-owned-packages-'))
  try {
    const manifest = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
    await writeFixtureFile(fixtureRoot, 'trada/foundation/shared/src/app-manifest.json', JSON.stringify(manifest))
    for (const app of manifest.apps) {
      for (const layer of ['frontend', 'backend']) {
        await writeFixtureFile(fixtureRoot, `${app[layer].workspace}/package.json`, JSON.stringify({ name: app[layer].packageName }))
        for (const sourceRoot of app[layer].sourceRoots) await mkdir(path.join(fixtureRoot, app[layer].workspace, sourceRoot), { recursive: true })
      }
    }
    await writeFixtureFile(fixtureRoot, 'backend/apps/expenses/server/ocr.ts', "import { recognizeChinesePage } from '@trada/document-text'\n")
    await writeFixtureFile(fixtureRoot, 'backend/apps/buttercheck/server/evidence.ts', "import { extractDocumentEvidence } from '@trada/document-text'\n")
    await writeFixtureFile(fixtureRoot, 'frontend/apps/formdesk/src/intake.ts', "import { parse } from '@trada/formdesk-domain/intake'\n")
    await writeFixtureFile(fixtureRoot, 'backend/apps/formdesk/server/intake.ts', "import { parse } from '@trada/formdesk-domain/intake'\n")
    for (const app of ['platform', 'seal', 'expenses']) {
      await writeFixtureFile(fixtureRoot, `backend/apps/${app}/server/identity.ts`, "import type { SharedIdentity } from '@trada/feishu-identity'\n")
    }
    await writeFixtureFile(fixtureRoot, 'packages/feishu-identity/package.json', JSON.stringify({ name: '@trada/feishu-identity' }))
    await writeFixtureFile(fixtureRoot, 'packages/feishu-identity/src/store.ts', "import { DatabaseSync } from 'node:sqlite'\n")
    const allowed = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })
    assert.equal(allowed.ok, true, JSON.stringify(allowed.violations))

    await writeFixtureFile(fixtureRoot, 'backend/apps/richer/server/ocr.ts', "import { recognizeChinesePage } from '@trada/document-text'\n")
    await writeFixtureFile(fixtureRoot, 'backend/apps/seal/server/ocr.ts', "export * from '../../../../packages/document-text/src/index'\n")
    await writeFixtureFile(fixtureRoot, 'trada/foundation/shared/src/ocr.ts', "export * from '@trada/document-text'\n")
    await writeFixtureFile(fixtureRoot, 'frontend/apps/expenses/src/intake.ts', "export * from '@trada/formdesk-domain/intake'\n")
    await writeFixtureFile(fixtureRoot, 'backend/apps/richer/package.json', JSON.stringify({ name: '@trada/richer-api', devDependencies: { '@trada/document-text': 'file:../../../packages/document-text' } }))
    await writeFixtureFile(fixtureRoot, 'packages/formdesk-domain/src/bad.ts', "import fs from 'node:fs'\n")
    await writeFixtureFile(fixtureRoot, 'frontend/apps/platform/src/identity.ts', "import { createFeishuIdentityStore } from '@trada/feishu-identity/store'\n")
    await writeFixtureFile(fixtureRoot, 'trada/foundation/contracts/src/identity.ts', "export * from '@trada/feishu-identity'\n")
    await writeFixtureFile(fixtureRoot, 'packages/feishu-identity/src/bad.ts', "import { repository } from '../../../backend/apps/seal/server/repository'\n")
    await writeFixtureFile(fixtureRoot, 'packages/feishu-identity/package.json', JSON.stringify({ name: '@trada/feishu-identity', dependencies: { react: 'latest' } }))
    const rejected = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })
    assert.deepEqual(rejected.violations.filter(({ rule }) => rule === 'app-owned-package-consumer').map(({ file }) => file).sort(), [
      'backend/apps/richer/package.json',
      'backend/apps/richer/server/ocr.ts',
      'backend/apps/seal/server/ocr.ts',
      'frontend/apps/expenses/src/intake.ts',
      'frontend/apps/platform/src/identity.ts',
      'trada/foundation/contracts/src/identity.ts',
      'trada/foundation/shared/src/ocr.ts',
    ])
    assert.ok(rejected.violations.some(({ file, rule }) => file === 'packages/formdesk-domain/src/bad.ts' && rule === 'app-domain-no-framework-or-io-imports'))
    assert.ok(rejected.violations.some(({ file, rule }) => file === 'packages/feishu-identity/src/bad.ts' && rule === 'backend-shared-no-app-source-imports'))
    assert.ok(rejected.violations.some(({ file, rule }) => file === 'packages/feishu-identity/package.json' && rule === 'backend-shared-manifest-no-frontend-runtime-deps'))
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})

test('Feishu ingress is a PassAuth-owned integration without identity or App storage imports', async () => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-ingress-boundaries-'))
  try {
    const manifest = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
    await writeFixtureFile(fixtureRoot, 'trada/foundation/shared/src/app-manifest.json', JSON.stringify(manifest))
    for (const app of manifest.apps) {
      for (const layer of ['frontend', 'backend']) {
        await writeFixtureFile(fixtureRoot, `${app[layer].workspace}/package.json`, JSON.stringify({ name: app[layer].packageName }))
        for (const sourceRoot of app[layer].sourceRoots) await mkdir(path.join(fixtureRoot, app[layer].workspace, sourceRoot), { recursive: true })
      }
    }
    await writeFixtureFile(fixtureRoot, 'backend/integrations/feishu-ingress/package.json', JSON.stringify({
      name: '@trada/feishu-ingress', dependencies: { '@trada/shared': 'file:../../../trada/foundation/shared', express: '^5.2.1' },
    }))
    await writeFixtureFile(fixtureRoot, 'backend/integrations/feishu-ingress/src/index.ts', "import { getTradaApp } from '@trada/shared/appManifest'\nexport const ingress = getTradaApp\n")
    await writeFixtureFile(fixtureRoot, 'backend/apps/platform/server/ingress.ts', "import { ingress } from '@trada/feishu-ingress'\n")
    await writeFixtureFile(fixtureRoot, 'backend/apps/platform/package.json', JSON.stringify({
      name: '@trada/platform-api', dependencies: { '@trada/feishu-ingress': 'file:../../../backend/integrations/feishu-ingress' },
    }))
    const accepted = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })
    assert.equal(accepted.ok, true, JSON.stringify(accepted.violations))
    assert.ok(accepted.scannedFiles >= 2)

    await writeFixtureFile(fixtureRoot, 'backend/apps/seal/server/ingress.ts', "import { ingress } from '@trada/feishu-ingress'\n")
    await writeFixtureFile(fixtureRoot, 'backend/apps/expenses/package.json', JSON.stringify({
      name: '@trada/expenses-api', dependencies: { '@trada/feishu-ingress': 'file:../../../backend/integrations/feishu-ingress' },
    }))
    await writeFixtureFile(fixtureRoot, 'backend/integrations/feishu-ingress/src/identity.ts', "import { createStore } from '@trada/feishu-identity/store'\n")
    await writeFixtureFile(fixtureRoot, 'backend/integrations/feishu-ingress/src/business.ts', "import { store } from '../../../apps/seal/server/repository'\n")
    await writeFixtureFile(fixtureRoot, 'backend/integrations/feishu-ingress/src/sqlite.ts', "import { DatabaseSync } from 'node:sqlite'\n")
    await writeFixtureFile(fixtureRoot, 'backend/integrations/feishu-ingress/package.json', JSON.stringify({
      name: '@trada/feishu-ingress', dependencies: { '@trada/feishu-identity': 'file:../../../packages/feishu-identity' },
    }))
    const rejected = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })
    for (const file of ['backend/apps/seal/server/ingress.ts', 'backend/apps/expenses/package.json']) {
      assert.ok(rejected.violations.some((violation) => violation.file === file && violation.rule === 'app-owned-package-consumer'), file)
    }
    for (const file of ['identity.ts', 'business.ts', 'sqlite.ts']) {
      assert.ok(rejected.violations.some((violation) => violation.file === `backend/integrations/feishu-ingress/src/${file}` && violation.rule === 'ingress-no-auth-or-business-storage-imports'), file)
    }
    assert.ok(rejected.violations.some((violation) => violation.file === 'backend/integrations/feishu-ingress/package.json' && violation.rule === 'ingress-manifest-no-auth-or-business-storage-deps'))
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})


for (const integration of ['feishuIdentity', 'themePreference']) {
test(`${integration} browser integration is scanned and only App roots may consume its public surface`, async () => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-feishu-browser-boundaries-'))
  try {
    const manifest = JSON.parse(await readFile(path.join(repoRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
    await writeFixtureFile(fixtureRoot, 'trada/foundation/shared/src/app-manifest.json', JSON.stringify(manifest))
    for (const app of manifest.apps) {
      for (const layer of ['frontend', 'backend']) {
        await writeFixtureFile(fixtureRoot, `${app[layer].workspace}/package.json`, JSON.stringify({ name: app[layer].packageName }))
        for (const root of app[layer].sourceRoots) await writeFixtureFile(fixtureRoot, `${app[layer].workspace}/${root}/empty.ts`, 'export {}\n')
      }
      if (app.runtimeEnabled) {
        await writeFixtureFile(fixtureRoot, `${app.frontend.workspace}/src/integration.tsx`, `import { FeishuSettingsProvider } from '../../../integrations/${integration}'\n`)
      }
    }
    await writeFixtureFile(fixtureRoot, `frontend/integrations/${integration}/index.tsx`, "import { useState } from 'react'\nimport { Modal } from '@trada/ui/surfaces'\nexport const Example = useState\n")
    const accepted = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })
    assert.equal(accepted.ok, true, JSON.stringify(accepted.violations))
    for (const [name, source] of Object.entries({
      node: "import { DatabaseSync } from 'node:sqlite'\n",
      app: "import { App } from '../../apps/seal/src/App'\n",
      server: "import { store } from '../../../backend/apps/seal/server/repository'\n",
      appPackage: "import { App } from '@trada/seal-web'\n",
      identityStore: "import { createFeishuIdentityStore } from '@trada/feishu-identity/store'\n",
    })) await writeFixtureFile(fixtureRoot, `frontend/integrations/${integration}/${name}.tsx`, source)
    const reverseImports = [
      ['trada/design-system/src/reverse.tsx', `import { Example } from '../../../frontend/integrations/${integration}'\n`],
      ['trada/foundation/shared/src/reverse.ts', `import { Example } from '../../../../frontend/integrations/${integration}'\n`],
      ['trada/foundation/contracts/src/reverse.ts', `import { Example } from '../../../../frontend/integrations/${integration}/index'\n`],
      ['trada/foundation/backend-kit/src/reverse.ts', `import { Example } from '../../../../frontend/integrations/${integration}'\n`],
      ['backend/apps/platform/server/reverse.ts', `import { Example } from '../../../../frontend/integrations/${integration}'\n`],
    ]
    for (const [name, source] of reverseImports) await writeFixtureFile(fixtureRoot, name, source)
    const rejected = await evaluateDependencyBoundaries({ repoRoot: fixtureRoot })
    for (const name of ['node', 'app', 'server']) {
      assert.ok(rejected.violations.some(({ file, rule }) => file === `frontend/integrations/${integration}/${name}.tsx` && rule === 'frontend-product-integration-no-app-or-server-imports'), name)
    }
    assert.ok(rejected.violations.some(({ file, rule }) => file.endsWith('/appPackage.tsx') && rule === 'frontend-product-integration-no-app-imports'))
    assert.ok(rejected.violations.some(({ file, rule }) => file.endsWith('/identityStore.tsx') && rule === 'app-owned-package-consumer'))
    for (const [name] of reverseImports) assert.ok(rejected.violations.some(({ file, rule }) => file === name && rule === 'frontend-product-integration-app-consumers-only'), name)
  } finally { await rm(fixtureRoot, { recursive: true, force: true }) }
})

}
