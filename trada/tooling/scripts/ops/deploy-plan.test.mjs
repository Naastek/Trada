import assert from 'node:assert/strict'
import test from 'node:test'

import {
  classifyChanges,
  isMigrationPath,
  isRiskyPath,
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
