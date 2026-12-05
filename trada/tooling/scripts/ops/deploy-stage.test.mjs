import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { parseCliArgs, stageRuntimeRelease } from './deploy.mjs'

function createRepoFixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'trada-deploy-stage-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'trada-fixture', private: true }))
  writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3 }))
  const appsByKey = {
    expenses: { key: 'expenses', backend: { workspace: 'backend/apps/expenses' }, frontend: { workspace: 'frontend/apps/expenses' } },
    formdesk: { key: 'formdesk', backend: { workspace: 'backend/apps/formdesk' }, frontend: { workspace: 'frontend/apps/formdesk' } },
  }
  for (const app of Object.values(appsByKey)) {
    mkdirSync(path.join(root, app.backend.workspace, 'dist-server/server'), { recursive: true })
    writeFileSync(path.join(root, app.backend.workspace, 'package.json'), JSON.stringify({ name: app.key }))
    writeFileSync(path.join(root, app.backend.workspace, 'dist-server/server/index.js'), 'export {}\n')
  }
  mkdirSync(path.join(root, 'backend/apps/expenses/server/assets'), { recursive: true })
  writeFileSync(path.join(root, 'backend/apps/expenses/server/assets/NotoSansCJKsc-Regular.otf'), 'font-bytes')
  mkdirSync(path.join(root, 'backend/apps/formdesk/server/assets'), { recursive: true })
  writeFileSync(path.join(root, 'backend/apps/formdesk/server/assets/giverny-business-stamp.png'), 'png-bytes')
  return { root, appsByKey }
}

test('stageRuntimeRelease includes built dist-server/server/assets for expenses and formdesk', (t) => {
  const { root, appsByKey } = createRepoFixture(t)
  mkdirSync(path.join(root, 'backend/apps/expenses/dist-server/server/assets'), { recursive: true })
  writeFileSync(path.join(root, 'backend/apps/expenses/dist-server/server/assets/NotoSansCJKsc-Regular.otf'), 'font-bytes')
  mkdirSync(path.join(root, 'backend/apps/formdesk/dist-server/server/assets'), { recursive: true })
  writeFileSync(path.join(root, 'backend/apps/formdesk/dist-server/server/assets/giverny-business-stamp.png'), 'png-bytes')

  const destDir = path.join(root, '.stage')
  stageRuntimeRelease({
    repoRoot: root,
    appsByKey,
    workspaceRelPaths: ['backend/apps/expenses', 'backend/apps/formdesk'],
    releaseMetadata: { commit: 'a'.repeat(40), releaseId: 'rel-1' },
    frontendApps: [],
    backendApps: ['expenses', 'formdesk'],
    destDir,
  })

  assert.equal(existsSync(path.join(destDir, 'backend/apps/expenses/dist-server/server/assets/NotoSansCJKsc-Regular.otf')), true)
  assert.equal(existsSync(path.join(destDir, 'backend/apps/formdesk/dist-server/server/assets/giverny-business-stamp.png')), true)
})

test('stageRuntimeRelease fails fast when built dist-server/server/assets is missing', (t) => {
  const { root, appsByKey } = createRepoFixture(t)
  const destDir = path.join(root, '.stage')

  assert.throws(
    () => stageRuntimeRelease({
      repoRoot: root,
      appsByKey,
      workspaceRelPaths: ['backend/apps/expenses', 'backend/apps/formdesk'],
      releaseMetadata: { commit: 'a'.repeat(40), releaseId: 'rel-2' },
      frontendApps: [],
      backendApps: ['expenses'],
      destDir,
    }),
    /Missing built backend server\/assets for expenses/,
  )
})

test('parseCliArgs supports --frontend-only with --app and rejects invalid combinations', () => {
  const parsed = parseCliArgs(['--frontend-only', '--app', 'pacta,richer', '--dry-run'])
  assert.equal(parsed.frontendOnly, true)
  assert.deepEqual(parsed.apps, ['pacta', 'richer'])
  assert.equal(parsed.dryRun, true)

  assert.throws(() => parseCliArgs(['--frontend-only']), /--frontend-only requires at least one --app/)
  assert.throws(() => parseCliArgs(['--frontend-only', '--full', '--app', 'pacta']), /cannot be combined with --full/)
})
