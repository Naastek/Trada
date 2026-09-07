import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  classifyChangedFiles,
  collectChangedFiles,
  createExplicitAppClassification,
  createVerificationPlan,
  executePlan,
  formatDuration,
} from './verify-affected.mjs'

const manifest = {
  apps: [
    {
      key: 'passauth',
      frontend: { workspace: 'frontend/apps/platform' },
      backend: { workspace: 'backend/apps/platform' },
    },
    {
      key: 'formdesk',
      frontend: { workspace: 'frontend/apps/formdesk' },
      backend: { workspace: 'backend/apps/formdesk' },
    },
    {
      key: 'richer',
      frontend: { workspace: 'frontend/apps/richer' },
      backend: { workspace: 'backend/apps/richer' },
    },
  ],
}

function commandText(plan) {
  return plan.map(([command, args]) => [command, ...args].join(' '))
}

test('keeps an app-owned change inside that app', () => {
  const result = classifyChangedFiles([
    'frontend/apps/richer/src/App.tsx',
    'backend/apps/richer/server/businessRoutes.ts',
    'backend/apps/richer/README.md',
  ], manifest)

  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.apps, ['richer'])
  assert.deepEqual(result.frontendApps, ['richer'])
  assert.deepEqual(result.backendApps, ['richer'])
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.equal(commands[1], 'npm run build:packages')
  assert.ok(commands.includes('npm run check:boundaries'))
  assert.ok(commands.includes('node --test frontend/packages/ui/test/progressive-help.test.mjs'))
  assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run test:run --if-present'))
  assert.ok(commands.includes('npm --workspace ./backend/apps/richer run build:workspace --if-present'))
  assert.ok(!commands.includes('npm --workspace ./backend/apps/richer run build --if-present'))
  assert.ok(commands.every((command) => !command.includes('formdesk')))
})

test('verifies each affected app without expanding to unrelated apps', () => {
  const result = classifyChangedFiles([
    'frontend/apps/richer/src/App.tsx',
    'backend/apps/formdesk/server/index.ts',
  ], manifest)

  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.apps, ['formdesk', 'richer'])
  assert.deepEqual(result.frontendApps, ['richer'])
  assert.deepEqual(result.backendApps, ['formdesk'])
})

test('does not repeat backend validation for a frontend-only app change', () => {
  const result = classifyChangedFiles(['frontend/apps/richer/src/App.tsx'], manifest)

  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.apps, ['richer'])
  assert.deepEqual(result.frontendApps, ['richer'])
  assert.deepEqual(result.backendApps, [])
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run test:run --if-present'))
  assert.ok(!commands.some((command) => command.includes('./backend/apps/richer')))
})

test('keeps frontend consumers covered for an app-local backend contract change', () => {
  const result = classifyChangedFiles(['backend/apps/richer/server/businessRoutes.ts'], manifest)

  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.frontendApps, [])
  assert.deepEqual(result.backendApps, ['richer'])
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm --workspace ./backend/apps/richer run test:run --if-present'))
  for (const script of ['test:run', 'lint', 'build:workspace']) {
    assert.ok(commands.includes(`npm --workspace ./frontend/apps/richer run ${script} --if-present`))
  }
})

test('treats the FormDesk domain package as FormDesk-owned', () => {
  const result = classifyChangedFiles(['packages/formdesk-domain/src/parser.ts'], manifest)

  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.apps, ['formdesk'])
  assert.equal(result.hasFormdeskDomain, true)
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm --workspace ./packages/formdesk-domain run test:run --if-present'))
  assert.ok(!commands.includes('npm --workspace ./packages/formdesk-domain run build --if-present'))
})

test('expands shared UI changes to all frontend validation', () => {
  const result = classifyChangedFiles(['frontend/packages/ui/src/form.tsx'], manifest)

  assert.equal(result.scope, 'frontend')
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.equal(commands[1], 'npm run build:packages')
  assert.ok(commands.includes('npm run test:web'))
  assert.ok(commands.includes('npm run lint:web'))
  assert.ok(commands.includes('npm --workspace ./frontend/packages/ui run build --if-present'))
  for (const app of manifest.apps) {
    assert.ok(
      commands.includes(`npm --workspace ./${app.frontend.workspace} run build:workspace --if-present`),
      app.key,
    )
  }
  assert.ok(commands.includes('npm run verify:architecture:prepared'))
  assert.ok(!commands.includes('npm run build:web'))
  assert.ok(!commands.includes('npm run verify:architecture'))
  assert.ok(commands.every((command) => !command.includes('test:api')))
})

test('keeps backend validation when shared UI and a business backend change together', () => {
  const result = classifyChangedFiles([
    'frontend/packages/ui/src/form.tsx',
    'backend/apps/richer/server/businessRoutes.ts',
  ], manifest)

  assert.equal(result.scope, 'frontend')
  assert.equal(result.hasSharedUi, true)
  assert.deepEqual(result.frontendApps, [])
  assert.deepEqual(result.backendApps, ['richer'])
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm run test:web'))
  assert.ok(commands.includes('npm --workspace ./backend/apps/richer run test:run --if-present'))
  assert.ok(commands.includes('npm --workspace ./backend/apps/richer run build:workspace --if-present'))
})

test('lints FormDesk domain changes within a shared UI plan without repeating its architecture test', () => {
  const result = classifyChangedFiles([
    'frontend/packages/ui/src/form.tsx',
    'packages/formdesk-domain/src/parser.ts',
  ], manifest)

  assert.equal(result.scope, 'frontend')
  assert.equal(result.hasFormdeskDomain, true)
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm run verify:architecture:prepared'))
  assert.ok(commands.includes('npm --workspace ./packages/formdesk-domain run lint --if-present'))
  assert.ok(!commands.includes('npm --workspace ./packages/formdesk-domain run test:run --if-present'))
})

test('keeps explicit app verification bilateral and old plan input fail-closed', () => {
  const explicit = createExplicitAppClassification('richer')
  assert.deepEqual(explicit.frontendApps, ['richer'])
  assert.deepEqual(explicit.backendApps, ['richer'])
  for (const classification of [explicit, {
    scope: 'apps', apps: ['richer'], files: [], reasons: ['legacy-caller'],
  }]) {
    const commands = commandText(createVerificationPlan(classification, manifest))
    assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run build:workspace --if-present'))
    assert.ok(commands.includes('npm --workspace ./backend/apps/richer run build:workspace --if-present'))
  }
})

test('keeps FormDesk domain checks for explicit and legacy app plans', () => {
  for (const classification of [
    createExplicitAppClassification('formdesk'),
    { scope: 'apps', apps: ['formdesk'], files: [] },
  ]) {
    const commands = commandText(createVerificationPlan(classification, manifest))
    assert.ok(commands.includes('npm --workspace ./packages/formdesk-domain run test:run --if-present'))
    assert.ok(commands.includes('npm --workspace ./packages/formdesk-domain run lint --if-present'))
  }
})

test('fails closed to full verification for shared, root, platform, and unknown changes', () => {
  for (const file of [
    'packages/contracts/src/index.ts',
    'packages/shared/README.md',
    'package-lock.json',
    'backend/apps/platform/server/auth.ts',
    'some-new-root/config.json',
  ]) {
    const result = classifyChangedFiles([file], manifest)
    assert.equal(result.scope, 'full', file)
    assert.deepEqual(commandText(createVerificationPlan(result, manifest)), [
      'git diff --check HEAD',
      'npm run verify:full',
    ])
  }
})

test('keeps documentation-only changes lightweight', () => {
  const result = classifyChangedFiles(['README.md', 'docs/development.md'], manifest)

  assert.equal(result.scope, 'docs')
  assert.deepEqual(commandText(createVerificationPlan(result, manifest)), ['git diff --check HEAD'])
})

test('keeps ordinary operational Markdown lightweight while retaining executable ops files as full-scope', () => {
  const docsResult = classifyChangedFiles(['docs/ops/scoped-release.md'], manifest)
  assert.equal(docsResult.scope, 'docs')
  assert.deepEqual(commandText(createVerificationPlan(docsResult, manifest)), ['git diff --check HEAD'])

  for (const file of ['docs/ops/nginx-trada-dual-app.conf', 'docs/ops/nginx-trada-dual-app.test.mjs']) {
    assert.equal(classifyChangedFiles([file], manifest).scope, 'full', file)
  }
})

test('classifies app-local config and tests by their owning workspace', () => {
  const frontend = classifyChangedFiles(['frontend/apps/richer/vite.config.ts'], manifest)
  const backend = classifyChangedFiles(['backend/apps/richer/tests/routes.test.ts'], manifest)

  assert.deepEqual(frontend.frontendApps, ['richer'])
  assert.deepEqual(frontend.backendApps, [])
  assert.deepEqual(backend.frontendApps, [])
  assert.deepEqual(backend.backendApps, ['richer'])
})

test('checks copy policy when its normative instructions change', () => {
  for (const file of ['AGENTS.md', 'docs/ui/trada-ui-design-system.md', 'docs/checklists/PR_REVIEW_CHECKLIST.md']) {
    const result = classifyChangedFiles([file], manifest)
    assert.deepEqual(commandText(createVerificationPlan(result, manifest)), [
      'git diff --check HEAD',
      'node --test frontend/packages/ui/test/progressive-help.test.mjs',
    ])
  }
})

test('treats executable ops docs and the affected verifier as full-scope tooling', () => {
  for (const file of [
    'docs/ops/nginx-trada-dual-app.conf',
    'docs/ops/nginx-trada-dual-app.test.mjs',
    'scripts/verify-affected.mjs',
  ]) {
    const result = classifyChangedFiles([file], manifest)
    assert.equal(result.scope, 'full', file)
  }
})

test('uses an exact pull-request base SHA for the matching whitespace check', () => {
  const result = classifyChangedFiles(['frontend/apps/richer/src/App.tsx'], manifest)
  const base = 'a'.repeat(40)
  const commands = commandText(createVerificationPlan(result, manifest, { base }))

  assert.equal(commands[0], `git diff --check ${base}`)
})

test('reports individual command times and a successful total', () => {
  const logs = []
  const times = [0, 0, 1500, 1500, 3000, 3500]
  const report = executePlan([
    ['first', []],
    ['second', []],
  ], {
    now: () => times.shift(),
    log: (message) => logs.push(message),
    spawnCommand: () => ({ status: 0, signal: null }),
  })

  assert.equal(report.ok, true)
  assert.equal(report.totalDurationMs, 3500)
  assert.deepEqual(report.commands.map((command) => command.durationMs), [1500, 1500])
  assert.ok(logs.includes('✓ completed in 1.5s'))
  assert.ok(logs.includes('Verification completed: 2 commands in 3.5s.'))
  assert.equal(formatDuration(1250), '1.3s')
})

test('stops at a failed command and reports the completed fraction', () => {
  const logs = []
  const times = [0, 0, 1000, 1000, 3250, 4000]
  const statuses = [0, 23]
  const report = executePlan([
    ['first', []],
    ['second', []],
    ['never-runs', []],
  ], {
    now: () => times.shift(),
    log: (message) => logs.push(message),
    spawnCommand: () => ({ status: statuses.shift(), signal: null }),
  })

  assert.equal(report.ok, false)
  assert.equal(report.failedCommand.command, 'second')
  assert.equal(report.failedCommand.status, 23)
  assert.equal(report.totalDurationMs, 4000)
  assert.equal(report.commands.length, 2)
  assert.ok(logs.includes('✗ failed after 2.3s (exit 23)'))
  assert.ok(logs.includes('Verification failed: 1/3 commands passed in 4.0s.'))
})

test('collects deleted paths and both sides of a rename so moves cannot shrink scope', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-verify-affected-'))
  try {
    await mkdir(path.join(root, 'packages/contracts'), { recursive: true })
    await writeFile(path.join(root, 'packages/contracts/value.ts'), 'export const value = true\n')
    assert.equal(spawnSync('git', ['init', '--quiet'], { cwd: root }).status, 0)
    assert.equal(spawnSync('git', ['add', '.'], { cwd: root }).status, 0)
    assert.equal(spawnSync('git', [
      '-c', 'user.name=Trada Test',
      '-c', 'user.email=trada-test@example.invalid',
      'commit', '--quiet', '-m', 'fixture',
    ], { cwd: root }).status, 0)

    await mkdir(path.join(root, 'frontend/apps/richer/src'), { recursive: true })
    await rename(
      path.join(root, 'packages/contracts/value.ts'),
      path.join(root, 'frontend/apps/richer/src/value.ts'),
    )

    assert.deepEqual(collectChangedFiles('HEAD', root).sort(), [
      'frontend/apps/richer/src/value.ts',
      'packages/contracts/value.ts',
    ])
    assert.equal(classifyChangedFiles(collectChangedFiles('HEAD', root), manifest).scope, 'full')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
