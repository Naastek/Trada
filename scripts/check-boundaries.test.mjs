import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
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
