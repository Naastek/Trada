import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildReport,
  classifyChanges,
  isIgnoredDirtyPath,
  isInertPath,
  isMigrationPath,
  isRiskyPath,
  parseBlockingDirtyEntries,
  parseRemoteState,
  readRuntimeApps,
  suggestDeployCommand,
} from './deploy-plan.mjs'

const APPS = readRuntimeApps()
const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)

test('parseRemoteState reads both state_v1 (state.json) and legacy formats', () => {
  const statePayload = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    currentRelease: 'aaaaaaaaaaaa-20261202T010000Z-100',
    previousRelease: 'bbbbbbbbbbbb-20261201T010000Z-99',
    fullBaselineCommit: BASE,
    nginxHash: 'sha256:1234',
    apps: { pacta: { frontendCommit: HEAD, backendCommit: BASE, backendRelease: 'bbbbbbbbbbbb-20261201T010000Z-99' } },
  })).toString('base64')

  const v1 = parseRemoteState(`state_v1\t0\t0\t${statePayload}`)
  assert.equal(v1.stateSource, 'state.json')
  assert.equal(v1.releaseCommit, BASE)
  assert.equal(v1.apps.pacta.frontendCommit, HEAD)

  const legacyOverlay = Buffer.from(JSON.stringify({
    frontends: { stoka: HEAD },
    backends: { stoka: BASE },
  })).toString('base64')
  const legacy = parseRemoteState(`legacy\t0\t1\t${BASE}\tbbbbbbbbbbbb-20261201T010000Z-99\t${legacyOverlay}`)
  assert.equal(legacy.stateSource, 'legacy')
  assert.equal(legacy.releaseCommit, BASE)
  assert.equal(legacy.deployLockUsers, 1)
  assert.equal(legacy.apps.stoka.frontendCommit, HEAD)
})

test('classifyChanges treats docs, tests, and trada/tooling as noop (no --tools-only)', () => {
  const plan = classifyChanges({
    apps: APPS,
    globalChangedPaths: [
      'README.md',
      'trada/tooling/scripts/ops/deploy.mjs',
      'frontend/apps/pacta/src/App.test.tsx',
      'docs/prototypes/mock.html',
    ],
  })
  assert.equal(plan.mode, 'noop')
  assert.deepEqual(plan.apps, [])
  assert.equal(plan.requiresMaintenance, false)
})

test('classifyChanges routes pure frontend changes to zero-downtime frontend mode', () => {
  const plan = classifyChanges({
    apps: APPS,
    globalChangedPaths: ['frontend/apps/stoka/src/pages/PlanMatrix.tsx'],
  })
  assert.equal(plan.mode, 'frontend')
  assert.deepEqual(plan.frontendApps, ['stoka'])
  assert.deepEqual(plan.backendApps, [])
  assert.equal(plan.requiresConfirmation, false)
  assert.equal(plan.requiresMaintenance, false)
})

test('classifyChanges routes ordinary single-app backend CRUD to maintenance-free app mode', () => {
  const plan = classifyChanges({
    apps: APPS,
    globalChangedPaths: ['backend/apps/pacta/server/routes/orders.ts'],
  })
  assert.equal(plan.mode, 'app')
  assert.deepEqual(plan.backendApps, ['pacta'])
  assert.equal(plan.requiresConfirmation, false)
  assert.equal(plan.requiresMaintenance, false)

  const suggestion = suggestDeployCommand({ plan, metadataError: null, dirty: false })
  assert.equal(suggestion.ready, true)
  assert.equal(suggestion.maintenance, false)
  assert.equal(suggestion.command, 'npm run deploy:production -- --app pacta')
})

test('classifyChanges intercepts real DDL/migrations/seeds with 503 maintenance while keeping permission changes maintenance-free', () => {
  const migPlan = classifyChanges({
    apps: APPS,
    globalChangedPaths: ['backend/apps/stoka/drizzle/0015_add_column.sql'],
  })
  assert.equal(migPlan.mode, 'app')
  assert.equal(migPlan.requiresConfirmation, true)
  assert.equal(migPlan.requiresMigration, true)
  assert.equal(migPlan.requiresMaintenance, true)
  assert.deepEqual(migPlan.riskyPaths, ['backend/apps/stoka/drizzle/0015_add_column.sql'])
  assert.deepEqual(migPlan.migrationPaths, ['backend/apps/stoka/drizzle/0015_add_column.sql'])

  const migSuggestion = suggestDeployCommand({ plan: migPlan, metadataError: null, dirty: false })
  assert.equal(migSuggestion.maintenance, true)
  assert.match(migSuggestion.command, /--confirm-risky-change/)

  const permPlan = classifyChanges({
    apps: APPS,
    globalChangedPaths: ['backend/apps/pacta/server/permissions/policy.ts'],
  })
  assert.equal(permPlan.mode, 'app')
  assert.equal(permPlan.requiresConfirmation, true)
  assert.equal(permPlan.requiresMigration, false)
  assert.equal(permPlan.requiresMaintenance, false)
  assert.deepEqual(permPlan.migrationPaths, [])

  const permSuggestion = suggestDeployCommand({ plan: permPlan, metadataError: null, dirty: false })
  assert.equal(permSuggestion.maintenance, false)
  assert.equal(permSuggestion.command, 'npm run deploy:production -- --app pacta --confirm-risky-change')

  assert.equal(isMigrationPath('backend/apps/expenses/server/db/init.ts', '+ALTER TABLE expenses ADD COLUMN note TEXT;'), true)
  assert.equal(isMigrationPath('backend/apps/passauth/server/permissions/policy.ts'), false)
  assert.equal(isRiskyPath('backend/apps/passauth/server/permissions/policy.ts'), true)
  assert.equal(isRiskyPath('backend/apps/pacta/server/routes/orders.ts', '+const x = 1;'), false)
})

test('classifyChanges routes nginx changes and initial legacy convergence to full mode', () => {
  const nginxPlan = classifyChanges({
    apps: APPS,
    globalChangedPaths: ['docs/ops/nginx-trada-dual-app.conf'],
  })
  assert.equal(nginxPlan.mode, 'full')
  assert.equal(nginxPlan.requiresMaintenance, true)

  const convergePlan = classifyChanges({
    apps: APPS,
    globalChangedPaths: ['frontend/apps/stoka/src/App.tsx'],
    needsInitialConvergence: true,
  })
  assert.equal(convergePlan.mode, 'full')
  assert.equal(convergePlan.requiresMaintenance, true)
})

test('classifyChanges does not leak another already-deployed app migration into an unrelated app release', () => {
  // Stoka already deployed its migration (so stoka has [] changed paths since its own commit).
  // Seal's baseline is older, so Seal's git diff contains Stoka's migration file AND Seal's ordinary route fix.
  const plan = classifyChanges({
    apps: APPS,
    perAppFrontendPaths: {},
    perAppBackendPaths: {
      stoka: [],
      seal: [
        'backend/apps/stoka/drizzle/0015_add_column.sql',
        'backend/apps/seal/server/routes/cases.ts',
      ],
    },
  })
  assert.equal(plan.mode, 'app')
  assert.deepEqual(plan.backendApps, ['seal'])
  assert.equal(plan.requiresConfirmation, false)
  assert.equal(plan.requiresMaintenance, false)
  assert.deepEqual(plan.riskyPaths, [])
  assert.deepEqual(plan.riskyPathsByApp, {})
})

test('dirty working tree check ignores .ai-memory/ while still blocking real changes', (t) => {
  assert.equal(isInertPath('.ai-memory/roles/Builder-Neon.md'), true)
  assert.equal(isInertPath('.ai-memory/state.json'), true)
  assert.equal(isInertPath('.ai-memory-extra/config.json'), false)
  assert.equal(isInertPath('backend/apps/pacta/.ai-memory/config.json'), false)

  assert.equal(isIgnoredDirtyPath('.ai-memory/roles/Builder-Neon.md'), true)
  assert.equal(isIgnoredDirtyPath('.ai-memory/'), true)
  assert.equal(isIgnoredDirtyPath('.ai-memory-extra/file.ts'), false)
  assert.equal(isIgnoredDirtyPath('frontend/apps/pacta/.ai-memory/note.md'), false)

  // Only .ai-memory/ modifications, untracked entries, and in-dir renames are ignored
  const aiMemoryOnly = [
    ' M .ai-memory/roles/Builder-Neon.md',
    '?? .ai-memory/roles/NewRole.md',
    '?? .ai-memory/',
    'R  .ai-memory/roles/New.md',
    '.ai-memory/roles/Old.md',
    '',
  ].join('\0')
  assert.deepEqual(parseBlockingDirtyEntries(aiMemoryOnly), [])

  // Real code/config modifications, similar prefixes, and cross-boundary renames stay blocked
  const mixed = [
    ' M .ai-memory/roles/Builder-Neon.md',
    ' M backend/apps/pacta/server/index.ts',
    '?? .ai-memory-backup/leak.ts',
    'R  .ai-memory/moved.ts',
    'backend/apps/pacta/server/moved.ts',
    '',
  ].join('\0')
  assert.deepEqual(parseBlockingDirtyEntries(mixed), [
    ' M backend/apps/pacta/server/index.ts',
    '?? .ai-memory-backup/leak.ts',
    'R  backend/apps/pacta/server/moved.ts -> .ai-memory/moved.ts',
  ])

  // End-to-end check on a temporary Git repository via buildReport
  const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'trada-deploy-plan-dirty-'))
  t.after(() => rmSync(tmpRepo, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-C', tmpRepo, ...args], { encoding: 'utf8' }).trim()
  const writeRepoFile = (rel, content) => {
    const abs = path.join(tmpRepo, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }

  writeRepoFile('.ai-memory/roles/Builder-Neon.md', '# initial\n')
  writeRepoFile('backend/apps/pacta/server/index.ts', 'export const ok = true\n')
  writeRepoFile('trada/foundation/shared/src/app-manifest.json', JSON.stringify({
    apps: [{ key: 'pacta', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/pacta' }, backend: { workspace: 'backend/apps/pacta' } }],
  }))
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'init')
  const baseCommit = git('rev-parse', 'HEAD')
  writeRepoFile('trada/foundation/shared/releaseVersionPolicy.json', JSON.stringify({
    baselineCommit: baseCommit,
    trada: { version: '1.0.0' },
    apps: { pacta: { version: '1.0.0', lastChangedCommit: baseCommit, lastChangedAt: '2026-12-01T00:00:00Z' } },
  }))
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'policy')
  const headCommit = git('rev-parse', 'HEAD')

  // Dirty only under .ai-memory/ should not block deploy-plan
  writeRepoFile('.ai-memory/roles/Builder-Neon.md', '# updated memory\n')
  writeRepoFile('.ai-memory/roles/NewAgent.md', '# new untracked memory\n')
  const cleanPlan = buildReport({ repoRoot: tmpRepo, offline: true, baseline: headCommit, command: 'plan' })
  assert.deepEqual(cleanPlan.dirty, [])
  assert.equal(cleanPlan.suggestion.ready, true)

  // Dirty real business file alongside .ai-memory/ must still block
  writeRepoFile('backend/apps/pacta/server/index.ts', 'export const ok = false\n')
  const blockedPlan = buildReport({ repoRoot: tmpRepo, offline: true, baseline: headCommit, command: 'plan' })
  assert.deepEqual(blockedPlan.dirty, [' M backend/apps/pacta/server/index.ts'])
  assert.equal(blockedPlan.suggestion.ready, false)
  assert.match(blockedPlan.suggestion.blockers[0], /工作区不干净/)
})

test('deploy-plan flags destructive DDL (DROP TABLE / DROP COLUMN / TRUNCATE) explicitly in plan and suggestion', async (t) => {
  const { isDestructiveDdlPath } = await import('./deploy-plan.mjs')
  assert.equal(isDestructiveDdlPath('backend/apps/richer/drizzle/0099_cleanup.sql', '+ALTER TABLE foo DROP COLUMN bar;\n'), true)
  assert.equal(isDestructiveDdlPath('backend/apps/richer/drizzle/0099_cleanup.sql', '+DROP TABLE old_cache;\n'), true)
  assert.equal(isDestructiveDdlPath('backend/apps/richer/drizzle/0099_cleanup.sql', '+TRUNCATE TABLE tmp_rows;\n'), true)
  assert.equal(isDestructiveDdlPath('backend/apps/richer/drizzle/0099_add.sql', '+ALTER TABLE foo ADD COLUMN bar text;\n'), false)

  const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'trada-deploy-plan-ddl-'))
  t.after(() => rmSync(tmpRepo, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-C', tmpRepo, ...args], { encoding: 'utf8' }).trim()
  const writeRepoFile = (rel, content) => {
    const abs = path.join(tmpRepo, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  writeRepoFile('backend/apps/richer/server/index.ts', 'export const ok = true\n')
  writeRepoFile('trada/foundation/shared/src/app-manifest.json', JSON.stringify({
    apps: [{ key: 'richer', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/richer' }, backend: { workspace: 'backend/apps/richer' } }],
  }))
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'init')
  const baseCommit = git('rev-parse', 'HEAD')
  writeRepoFile('backend/apps/richer/drizzle/0099_drop_legacy.sql', 'ALTER TABLE legacy DROP COLUMN obsolete;\n')
  writeRepoFile('trada/foundation/shared/releaseVersionPolicy.json', JSON.stringify({
    baselineCommit: baseCommit,
    trada: { version: '1.0.0' },
    apps: { richer: { version: '1.0.0', lastChangedCommit: baseCommit, lastChangedAt: '2026-12-01T00:00:00Z' } },
  }))
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'drop column')

  const report = buildReport({ repoRoot: tmpRepo, offline: true, baseline: baseCommit, command: 'plan' })
  assert.equal(report.plan.destructiveDdlRequiresConfirmation, true)
  assert.deepEqual(report.plan.destructiveDdlPaths, ['backend/apps/richer/drizzle/0099_drop_legacy.sql'])
  assert.equal(report.plan.requiresConfirmation, true)
  assert.match(report.suggestion.message, /高危破坏性 DDL/)
})
