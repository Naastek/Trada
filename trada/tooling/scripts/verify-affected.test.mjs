import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  classifyChangedFiles,
  classifyRequiredVerification,
  collectChangedFiles,
  createExplicitAppClassification,
  createSupplementalPlan,
  createVerificationPlan,
  executePlan,
  formatDuration,
  loadDependencyContext,
} from './verify-affected.mjs'
import { groupsForRootScripts, verificationGroups } from './verification-groups.mjs'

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

test('formal scope uses only changed paths and selects registered App changes and retains unknown global fallback', () => {
  assert.deepEqual(classifyRequiredVerification(['README.md', 'trada/foundation/shared/README.md']).scope, 'docs')
  assert.deepEqual(classifyRequiredVerification(['README.md', 'frontend/apps/richer/src/App.tsx']).scope, 'apps')
  assert.deepEqual(classifyRequiredVerification(['package-lock.json']).scope, 'full')
  assert.deepEqual(classifyRequiredVerification(['docs/prototypes/user-guide/model.ts']).scope, 'checks')
  assert.deepEqual(classifyRequiredVerification(['.\\README.md', 'README.md']).files, ['README.md'])
})

test('supplemental plan preserves extra checks without duplicating the full matrix', () => {
  const formal = classifyRequiredVerification([
    'docs/prototypes/user-guide/model.ts',
    'trada/tooling/scripts/ops/app-release-containers.test.mjs',
  ])
  const plan = createVerificationPlan({...formal,scope:'full'}, manifest, { availablePrototypes: ['user-guide'] })
  assert.deepEqual(commandText(createSupplementalPlan(plan)), [
    'node --test --test-concurrency=1 trada/tooling/scripts/ops/app-release-containers.test.mjs',
    'node trada/tooling/scripts/verification-prototypes.mjs user-guide',
  ])
  const docs = createVerificationPlan(classifyRequiredVerification(['AGENTS.md']), manifest)
  assert.deepEqual(commandText(createSupplementalPlan(docs)), [
    'node --test trada/design-system/test/progressive-help.test.mjs',
  ])
})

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
  assert.equal(commands[1], 'npm run check:file-size')
  assert.ok(commands.includes('npm run check:boundaries'))
  assert.ok(commands.includes('node --test trada/design-system/test/progressive-help.test.mjs'))
  assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run test:run'))
  assert.ok(commands.includes('npm --workspace ./backend/apps/richer run build:workspace'))
  assert.ok(!commands.includes('npm --workspace ./backend/apps/richer run build'))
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
  assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run test:run'))
  assert.ok(!commands.some((command) => command.includes('./backend/apps/richer')))
})

test('keeps frontend consumers covered for an app-local backend contract change', () => {
  const result = classifyChangedFiles(['backend/apps/richer/server/businessRoutes.ts'], manifest)

  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.frontendApps, [])
  assert.deepEqual(result.backendApps, ['richer'])
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm --workspace ./backend/apps/richer run test:run'))
  for (const script of ['test:run', 'lint', 'build:workspace']) {
    assert.ok(commands.includes(`npm --workspace ./frontend/apps/richer run ${script}`))
  }
})

test('treats the FormDesk domain package as FormDesk-owned', () => {
  const result = classifyChangedFiles(['packages/formdesk-domain/src/parser.ts'], manifest)

  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.apps, ['formdesk'])
  assert.equal(result.hasFormdeskDomain, true)
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm --workspace ./packages/formdesk-domain run test:run'))
  assert.equal(commands.filter(command => command === 'npm --workspace ./packages/formdesk-domain run build').length, 1)
})

test('expands shared UI changes to all frontend validation', () => {
  const result = classifyChangedFiles(['trada/design-system/src/form.tsx'], manifest)

  assert.equal(result.scope, 'frontend')
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.equal(commands[1], 'npm run check:file-size')
  assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run test:run'))
  assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run lint'))
  assert.ok(commands.includes('npm --workspace ./trada/design-system run build'))
  for (const app of manifest.apps) {
    assert.ok(
      commands.includes(`npm --workspace ./${app.frontend.workspace} run build:workspace`),
      app.key,
    )
  }
  assert.ok(commands.includes('node trada/tooling/scripts/verify-architecture.mjs'))
  assert.ok(!commands.includes('npm run build:web'))
  assert.ok(!commands.includes('npm run verify:architecture'))
  assert.ok(commands.every((command) => !command.includes('test:api')))
})

test('keeps backend validation when shared UI and a business backend change together', () => {
  const result = classifyChangedFiles([
    'trada/design-system/src/form.tsx',
    'backend/apps/richer/server/businessRoutes.ts',
  ], manifest)

  assert.equal(result.scope, 'frontend')
  assert.equal(result.hasSharedUi, true)
  assert.deepEqual(result.frontendApps, [])
  assert.deepEqual(result.backendApps, ['richer'])
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run test:run'))
  assert.ok(commands.includes('npm --workspace ./backend/apps/richer run test:run'))
  assert.ok(commands.includes('npm --workspace ./backend/apps/richer run build:workspace'))
})

test('lints FormDesk domain changes within a shared UI plan without repeating its architecture test', () => {
  const result = classifyChangedFiles([
    'trada/design-system/src/form.tsx',
    'packages/formdesk-domain/src/parser.ts',
  ], manifest)

  assert.equal(result.scope, 'frontend')
  assert.equal(result.hasFormdeskDomain, true)
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('node trada/tooling/scripts/verify-architecture.mjs'))
  assert.ok(commands.includes('npm --workspace ./packages/formdesk-domain run lint'))
  assert.equal(commands.filter(command => command === 'npm --workspace ./packages/formdesk-domain run test:run').length, 1)
})

test('keeps explicit app verification bilateral and old plan input fail-closed', () => {
  const explicit = createExplicitAppClassification('richer')
  assert.equal(explicit.verificationPurpose, 'explicit-app-checkpoint')
  assert.equal(explicit.releaseCoverageEstablished, false)
  assert.deepEqual(explicit.frontendApps, ['richer'])
  assert.deepEqual(explicit.backendApps, ['richer'])
  for (const classification of [explicit, {
    scope: 'apps', apps: ['richer'], files: [], reasons: ['legacy-caller'],
  }]) {
    const commands = commandText(createVerificationPlan(classification, manifest))
    assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run build:workspace'))
    assert.ok(commands.includes('npm --workspace ./backend/apps/richer run build:workspace'))
  }
})

test('keeps FormDesk domain checks for explicit and legacy app plans', () => {
  for (const classification of [
    createExplicitAppClassification('formdesk'),
    { scope: 'apps', apps: ['formdesk'], files: [] },
  ]) {
    const commands = commandText(createVerificationPlan(classification, manifest))
    assert.ok(commands.includes('npm --workspace ./packages/formdesk-domain run test:run'))
    assert.ok(commands.includes('npm --workspace ./packages/formdesk-domain run lint'))
  }
})

test('fails closed to full verification for shared, root, platform, and unknown changes', () => {
  for (const file of [
    'trada/foundation/contracts/src/index.ts',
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
  const result = classifyChangedFiles(['README.md', 'trada/docs/development.md'], manifest)

  assert.equal(result.scope, 'docs')
  assert.deepEqual(commandText(createVerificationPlan(result, manifest)), ['git diff --check HEAD'])
})

test('keeps ordinary operational Markdown lightweight while retaining executable ops files as full-scope', () => {
  const docsResult = classifyChangedFiles(['trada/docs/ops/scoped-release.md'], manifest)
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
  for (const file of ['AGENTS.md', 'trada/docs/ui/trada-ui-design-system.md', 'trada/docs/checklists/PR_REVIEW_CHECKLIST.md']) {
    const result = classifyChangedFiles([file], manifest)
    assert.deepEqual(commandText(createVerificationPlan(result, manifest)), [
      'git diff --check HEAD',
      'node --test trada/design-system/test/progressive-help.test.mjs',
    ])
  }
})

test('keeps unregistered infrastructure and tooling changes full-scope', () => {
  for (const file of [
    'docs/ops/nginx-trada-dual-app.conf',
    'docs/ops/nginx-trada-dual-app.test.mjs',
    'trada/tooling/scripts/new-unregistered-tool.mjs',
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
    await mkdir(path.join(root, 'trada/foundation/contracts'), { recursive: true })
    await writeFile(path.join(root, 'trada/foundation/contracts/value.ts'), 'export const value = true\n')
    assert.equal(spawnSync('git', ['init', '--quiet'], { cwd: root }).status, 0)
    assert.equal(spawnSync('git', ['add', '.'], { cwd: root }).status, 0)
    assert.equal(spawnSync('git', [
      '-c', 'user.name=Trada Test',
      '-c', 'user.email=trada-test@example.invalid',
      'commit', '--quiet', '-m', 'fixture',
    ], { cwd: root }).status, 0)

    await mkdir(path.join(root, 'frontend/apps/richer/src'), { recursive: true })
    await rename(
      path.join(root, 'trada/foundation/contracts/value.ts'),
      path.join(root, 'frontend/apps/richer/src/value.ts'),
    )

    assert.deepEqual(collectChangedFiles('HEAD', root).sort(), [
      'frontend/apps/richer/src/value.ts',
      'trada/foundation/contracts/value.ts',
    ])
    assert.equal(classifyChangedFiles(collectChangedFiles('HEAD', root), manifest).scope, 'full')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('collects NUL-delimited paths and type changes without altering file names', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-verify-paths-'))
  const changedName = 'docs/line one\nline two.md'
  const untrackedName = 'docs/ leading and trailing .md '
  try {
    await mkdir(path.join(root, 'docs'), { recursive: true })
    await writeFile(path.join(root, changedName), 'before\n')
    await writeFile(path.join(root, 'docs/type-change.md'), 'before\n')
    await writeFile(path.join(root, 'docs/renamed-old.md'), 'before\n')
    const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    assert.equal(git('init', '--quiet').status, 0)
    assert.equal(git('add', '.').status, 0)
    assert.equal(git('-c', 'user.name=Trada Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture').status, 0)
    await writeFile(path.join(root, changedName), 'after\n')
    await rm(path.join(root, 'docs/type-change.md'))
    await symlink('target.md', path.join(root, 'docs/type-change.md'))
    await rename(path.join(root, 'docs/renamed-old.md'), path.join(root, 'docs/renamed-new.md'))
    await writeFile(path.join(root, untrackedName), 'new\n')

    assert.deepEqual(collectChangedFiles('HEAD', root).sort(), [
      changedName,
      'docs/renamed-new.md',
      'docs/renamed-old.md',
      'docs/type-change.md',
      untrackedName,
    ].sort())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


function dependencyContext() {
  const rootPackage = { name: 'fixture', scripts: {}, workspaces: ['frontend/apps/*', 'backend/apps/*'] }
  const lock = { lockfileVersion: 3, packages: { '': { workspaces: rootPackage.workspaces } } }
  return {
    basePackage: structuredClone(rootPackage), headPackage: structuredClone(rootPackage),
    baseLock: structuredClone(lock), headLock: structuredClone(lock),
  }
}

test('unions business, ops, tooling, and prototype checks without unrelated App suites', () => {
  const result = classifyChangedFiles([
    'frontend/apps/richer/src/App.tsx',
    'backend/apps/formdesk/server/business.ts',
    'trada/tooling/scripts/ops/deploy-production.sh',
    'trada/tooling/scripts/ops/delete-auth-user.mjs',
    'trada/tooling/scripts/verify-affected.mjs',
    'docs/prototypes/user-guide/main.tsx',
  ], manifest)
  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.groups, ['ops', 'tooling'])
  assert.deepEqual(result.prototypes, ['user-guide'])
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm run test:ops:prepared'))
  assert.ok(commands.includes('node trada/tooling/scripts/verify-architecture.mjs'))
  assert.ok(commands.includes('node trada/tooling/scripts/verification-prototypes.mjs user-guide'))
  assert.ok(commands.includes('npm --workspace ./frontend/apps/formdesk run test:prepared'))
  assert.ok(commands.includes('npm --workspace ./backend/apps/formdesk run test:prepared'))
  assert.ok(!commands.some((command) => /verify:full|test:api|test:web|platform/.test(command)))
  assert.equal(commands.filter((command) => command === 'npm run build:packages').length, 1)
  assert.equal(commands.filter((command) => command === 'npm run verify:architecture:prepared').length, 1)
})

test('every registered ops/tooling file has an executable verification group', () => {
  for (const [group, files] of Object.entries(verificationGroups)) {
    for (const file of files) {
      const result = classifyChangedFiles([file], manifest)
      assert.equal(result.scope, 'checks', file)
      const commands = commandText(createVerificationPlan(result, manifest))
      assert.ok(commands.includes('npm run verify:architecture:prepared'), file)
      if (group === 'ops') assert.ok(commands.includes('npm run test:ops:prepared'), file)
    }
  }
  for (const file of ['trada/tooling/scripts/ops/new-deployer.sh', 'trada/tooling/scripts/release/unknown.mjs', 'docs/prototypes/new-app/index.html']) {
    assert.equal(classifyChangedFiles([file], manifest).scope, 'full', file)
  }
})

test('shared UI plus ops retains all frontend and changed backend gates without duplicate architecture', () => {
  const result = classifyChangedFiles([
    'trada/design-system/src/form.tsx',
    'backend/apps/richer/server/api.ts',
    'trada/tooling/scripts/ops/frontend-release-build.mjs',
  ], manifest)
  const commands = commandText(createVerificationPlan(result, manifest, { availablePrototypes: ['user-guide'] }))
  assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run test:run'))
  assert.ok(commands.includes('npm run test:ops:prepared'))
  assert.ok(commands.includes('npm --workspace ./backend/apps/richer run test:run'))
  assert.ok(commands.includes('node trada/tooling/scripts/verification-prototypes.mjs user-guide'))
  assert.equal(commands.filter((command) => command === 'npm run verify:architecture:prepared').length, 1)
})

test('full fallback still verifies registered prototypes and explicit opt-in container fixtures', () => {
  const result = classifyChangedFiles([
    'trada/foundation/contracts/src/index.ts',
    'trada/tooling/scripts/ops/app-release-containers.test.mjs',
    'docs/prototypes/user-guide/model.ts',
  ], manifest)
  const commands = commandText(createVerificationPlan(result, manifest, { availablePrototypes: ['user-guide'] }))
  assert.ok(commands.includes('npm run verify:full'))
  assert.ok(commands.includes('node --test --test-concurrency=1 trada/tooling/scripts/ops/app-release-containers.test.mjs'))
  assert.equal(commands.filter((command) => command === 'node trada/tooling/scripts/verification-prototypes.mjs user-guide').length, 1)
  assert.ok(!commands.includes('npm run test:ops:prepared')) // already owned by verify:full
})

test('root test script additions select their group while lifecycle and build scripts remain full', () => {
  const context = dependencyContext()
  context.headPackage.scripts['test:ops:app'] = 'node --test trada/tooling/scripts/ops/app-release-plan.test.mjs'
  const result = classifyChangedFiles(['package.json'], manifest, { dependencyContext: context })
  assert.equal(result.scope, 'checks')
  assert.deepEqual(result.groups, ['ops', 'tooling'])
  assert.ok(commandText(createVerificationPlan(result, manifest)).includes('npm run test:ops:prepared'))
  for (const name of ['build:packages', 'postinstall', 'deploy:production', 'new-script']) {
    const candidate = structuredClone(context)
    candidate.headPackage.scripts[name] = 'node something.mjs'
    assert.equal(classifyChangedFiles(['package.json'], manifest, { dependencyContext: candidate }).scope, 'full', name)
  }
  assert.equal(groupsForRootScripts(null, {}), null)
})

test('root runtime/toolchain config and unreadable dependency context cannot narrow scope', () => {
  for (const file of ['package.json', 'package-lock.json']) {
    assert.equal(classifyChangedFiles([file], manifest, { dependencyContext: null }).scope, 'full')
  }
  for (const key of ['engines', 'overrides', 'dependencies', 'devDependencies', 'workspaces']) {
    const context = dependencyContext()
    context.headPackage[key] = key === 'workspaces' ? ['new/*'] : { changed: '1' }
    assert.equal(classifyChangedFiles(['package.json'], manifest, { dependencyContext: context }).scope, 'full', key)
  }
})

test('a dependency-only change reaches its owning App even when no App source changed', () => {
  const context = dependencyContext()
  context.baseLock.packages['frontend/apps/richer'] = { dependencies: { chart: '1' } }
  context.baseLock.packages['node_modules/chart'] = { version: '1', integrity: 'old' }
  context.headLock = structuredClone(context.baseLock)
  context.headLock.packages['node_modules/chart'].integrity = 'new'
  const result = classifyChangedFiles(['package-lock.json'], manifest, { dependencyContext: context })
  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.frontendApps, ['richer'])
  assert.deepEqual(result.backendApps, [])
  assert.deepEqual(result.files, ['package-lock.json'])
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run test:run'))
  assert.ok(!commands.some((command) => command.includes('backend/apps/richer')))
})

test('real CLI JSON separates formal and diagnostic plans, resolves the base, and rejects missing history', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-verifier-cli-'))
  try {
    await mkdir(path.join(root, 'trada/tooling/scripts'), { recursive: true })
    await mkdir(path.join(root, 'trada/foundation/shared/src'), { recursive: true })
    for (const file of ['verify-affected.mjs', 'verification-groups.mjs', 'verification-dependencies.mjs', 'verification-runtime-impact.mjs', 'verification-risk.mjs', 'verification-workspaces.mjs','verification-receipt.mjs']) {
      await writeFile(path.join(root, 'trada/tooling/scripts', file), await readFile(new URL(file, import.meta.url)))
    }
    await writeFile(path.join(root, 'trada/foundation/shared/src/app-manifest.json'), JSON.stringify(manifest))
    const context = dependencyContext()
    await writeFile(path.join(root, 'package.json'), JSON.stringify(context.basePackage))
    await writeFile(path.join(root, 'package-lock.json'), JSON.stringify(context.baseLock))
    const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    assert.equal(git('init', '--quiet').status, 0)
    assert.equal(git('add', '.').status, 0)
    assert.equal(git('-c', 'user.name=Trada Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture').status, 0)
    const sha = git('rev-parse', 'HEAD').stdout.trim()
    context.headPackage.scripts['test:ops:app'] = 'node --test trada/tooling/scripts/ops/app-release-plan.test.mjs'
    await writeFile(path.join(root, 'package.json'), JSON.stringify(context.headPackage))
    const cli = (...args) => spawnSync(process.execPath, ['trada/tooling/scripts/verify-affected.mjs', ...args], { cwd: root, encoding: 'utf8' })
    const output = cli('--json', '--base', sha)
    assert.equal(output.status, 0, output.stderr)
    const report = JSON.parse(output.stdout)
    assert.equal(report.base, sha)
    assert.equal(report.scope, 'checks')
    assert.equal(report.candidateScope, 'checks')
    assert.deepEqual(report.files, ['package.json'])
    assert.ok(report.commands.some(([command, args]) => command === 'npm' && args.includes('verify:architecture:prepared')))
    const explained = cli('--json', '--explain', '--base', sha)
    assert.equal(explained.status, 0, explained.stderr)
    const diagnostic = JSON.parse(explained.stdout)
    assert.equal(diagnostic.candidateScope, 'checks')
    assert.deepEqual(diagnostic.diagnosticGroups, ['ops', 'tooling'])

    await mkdir(path.join(root, 'docs/prototypes/user-guide'), { recursive: true })
    await mkdir(path.join(root, 'trada/tooling/scripts/ops'), { recursive: true })
    await writeFile(path.join(root, 'docs/prototypes/user-guide/vite.config.mjs'), '')
    await writeFile(path.join(root, 'trada/tooling/scripts/ops/app-release-containers.test.mjs'), '')
    const supplemental = cli('--supplemental-json', '--base', sha)
    assert.equal(supplemental.status, 0, supplemental.stderr)
    assert.deepEqual(commandText(JSON.parse(supplemental.stdout).commands), [
      'node --test --test-concurrency=1 trada/tooling/scripts/ops/app-release-containers.test.mjs',
      'node trada/tooling/scripts/verification-prototypes.mjs user-guide',
    ])
    assert.notEqual(cli('--supplemental-json', '--app', 'richer').status, 0)
    assert.notEqual(cli('--supplemental', '--json').status, 0)
    assert.notEqual(cli('--supplemental', '--supplemental-json').status, 0)
    assert.notEqual(cli('--supplemental', '--explain').status, 0)
    await writeFile(path.join(root, 'trada/tooling/scripts/ops/app-release-containers.test.mjs'),
      "import test from 'node:test'; test('synthetic container fixture', () => {});\n")
    await writeFile(path.join(root, 'trada/tooling/scripts/verification-prototypes.mjs'),
      "import {appendFileSync} from 'node:fs'; appendFileSync('extras.txt', process.argv[2]+'\\n');\n")
    const extrasPassed = cli('--supplemental', '--base', sha)
    assert.equal(extrasPassed.status, 0, extrasPassed.stderr)
    assert.equal(await readFile(path.join(root, 'extras.txt'), 'utf8'), 'user-guide\n')
    await writeFile(path.join(root, 'trada/tooling/scripts/verification-prototypes.mjs'), 'process.exit(23)\n')
    const extrasFailed = cli('--supplemental', '--base', sha)
    assert.equal(extrasFailed.status, 23, extrasFailed.stderr)
    assert.match(extrasFailed.stdout, /Verification failed/)
    assert.equal(loadDependencyContext(sha, root).headPackage.scripts['test:ops:app'], 'node --test trada/tooling/scripts/ops/app-release-plan.test.mjs')
    assert.equal(loadDependencyContext('missing-base', root), null)
    await writeFile(path.join(root, 'package-lock.json'), '{ invalid JSON')
    const noDependencyAnalysis = cli('--json', '--base', sha)
    assert.equal(noDependencyAnalysis.status, 0, noDependencyAnalysis.stderr)
    assert.equal(JSON.parse(noDependencyAnalysis.stdout).scope, 'full')
    assert.notEqual(cli('--json', '--base', 'missing-base').status, 0)
    assert.notEqual(cli('--json', '--base', '--all').status, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('docs-only supplemental CLI runs the existing copy guard and otherwise has no extras', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-verifier-docs-'))
  try {
    for (const file of ['verify-affected.mjs', 'verification-groups.mjs', 'verification-dependencies.mjs', 'verification-runtime-impact.mjs', 'verification-risk.mjs', 'verification-workspaces.mjs','verification-receipt.mjs']) {
      const target = path.join(root, 'trada/tooling/scripts', file)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, await readFile(new URL(file, import.meta.url)))
    }
    await mkdir(path.join(root, 'trada/foundation/shared/src'), { recursive: true })
    await writeFile(path.join(root, 'trada/foundation/shared/src/app-manifest.json'), JSON.stringify(manifest))
    await writeFile(path.join(root, 'AGENTS.md'), 'before\n')
    await writeFile(path.join(root, 'README.md'), 'before\n')
    const guard = path.join(root, 'trada/design-system/test/progressive-help.test.mjs')
    await mkdir(path.dirname(guard), { recursive: true })
    await writeFile(guard, "import test from 'node:test'; test('copy guard', () => {});\n")
    const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    assert.equal(git('init', '--quiet').status, 0)
    assert.equal(git('add', '.').status, 0)
    assert.equal(git('-c', 'user.name=Trada Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture').status, 0)
    const cli = (...args) => spawnSync(process.execPath, ['trada/tooling/scripts/verify-affected.mjs', ...args], { cwd: root, encoding: 'utf8' })

    await writeFile(path.join(root, 'AGENTS.md'), 'after\n')
    const copyGuard = cli('--supplemental')
    assert.equal(copyGuard.status, 0, copyGuard.stderr)
    assert.match(copyGuard.stdout, /progressive-help\.test\.mjs/)
    await writeFile(path.join(root, 'AGENTS.md'), 'before\n')
    await writeFile(path.join(root, 'README.md'), 'after\n')
    const ordinaryDocs = cli('--supplemental')
    assert.equal(ordinaryDocs.status, 0, ordinaryDocs.stderr)
    assert.match(ordinaryDocs.stdout, /No supplemental checks/)
    assert.deepEqual(JSON.parse(cli('--supplemental-json').stdout).commands, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('real CLI executes only the selected workspaces and stops before lint/build after failure', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-verifier-execution-'))
  try {
    const files = {
      'trada/foundation/shared/src/app-manifest.json': JSON.stringify(manifest),
      'package.json': JSON.stringify({
        name: 'verification-fixture', private: true, workspaces: ['frontend/apps/*'],
        scripts: { 'build:packages': 'node record.mjs prepare', 'check:boundaries': 'node record.mjs boundaries', 'check:file-size': 'node record.mjs size', 'verify:full': 'node record.mjs full && node frontend/apps/richer/fail.mjs' },
      }),
      'backend/apps/richer/package.json': JSON.stringify({name:'richer-api-fixture',private:true,scripts:{'test:run':'node forbidden.mjs',lint:'node forbidden.mjs','build:workspace':'node forbidden.mjs'}}),
      'trada/tooling/scripts/verify-architecture.mjs': "import {appendFileSync} from 'node:fs'; appendFileSync('executed.txt','architecture\\n');",
      'record.mjs': "import {appendFileSync} from 'node:fs'; appendFileSync('executed.txt', process.argv[2]+'\\n');",
      'frontend/apps/richer/package.json': JSON.stringify({
        name: 'richer-fixture', private: true,
        scripts: { 'test:run': 'node fail.mjs', lint: 'node forbidden.mjs', 'build:workspace': 'node forbidden.mjs' },
      }),
      'frontend/apps/richer/fail.mjs': 'process.exit(17)',
      'frontend/apps/richer/forbidden.mjs': "throw new Error('must not execute after failed tests')",
      'frontend/apps/richer/src/App.tsx': 'export const example = 1',
      'trada/design-system/test/progressive-help.test.mjs': "import test from 'node:test'; test('synthetic guard', () => {});",
    }
    for (const file of ['verify-affected.mjs', 'verification-groups.mjs', 'verification-dependencies.mjs', 'verification-runtime-impact.mjs', 'verification-risk.mjs', 'verification-workspaces.mjs','verification-receipt.mjs']) {
      files[`trada/tooling/scripts/${file}`] = await readFile(new URL(file, import.meta.url), 'utf8')
    }
    for (const [file, contents] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true })
      await writeFile(path.join(root, file), contents)
    }
    const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    assert.equal(git('init', '--quiet').status, 0)
    assert.equal(git('add', '.').status, 0)
    assert.equal(git('-c', 'user.name=Trada Test', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture').status, 0)
    await writeFile(path.join(root, 'frontend/apps/richer/src/App.tsx'), 'export const example = 2\n')
    const output = spawnSync(process.execPath, ['trada/tooling/scripts/verify-affected.mjs', '--app', 'richer'], { cwd: root, encoding: 'utf8' })
    assert.equal(output.status, 17, output.stderr)
    assert.match(output.stdout, /Verification scope: apps/)
    assert.match(output.stdout, /Verification failed: 5\/11 commands passed/)
    assert.doesNotMatch(output.stdout, /> npm .*run (lint|build:workspace)/)
    assert.equal(await readFile(path.join(root, 'executed.txt'), 'utf8'), 'size\nboundaries\narchitecture\n')
    await rm(path.join(root, 'executed.txt'))
    const effective = spawnSync(process.execPath, ['trada/tooling/scripts/verify-affected.mjs'], { cwd: root, encoding: 'utf8' })
    assert.equal(effective.status, 17, effective.stderr)
    assert.match(effective.stdout, /Verification scope: apps/)
    assert.equal(await readFile(path.join(root, 'executed.txt'), 'utf8'), 'size\nboundaries\narchitecture\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


test('registered root scripts allow additive tests but reject removing or bypassing existing gates', () => {
  const basePackage = { scripts: {
    'test:ops:core': 'npm run test:delete-auth && node --test --test-concurrency=1 trada/tooling/scripts/ops/deploy-production.test.mjs',
    'test:tooling': 'node --test trada/tooling/scripts/verify-affected.test.mjs trada/tooling/scripts/dependency-security.test.mjs',
  } }
  const added = structuredClone(basePackage)
  added.scripts['test:ops:app'] = 'node --test --test-concurrency=1 trada/tooling/scripts/ops/app-release-plan.test.mjs'
  added.scripts['test:ops:core'] += ' && npm run test:ops:app'
  added.scripts['test:tooling'] = 'node --test trada/tooling/scripts/verify-affected.test.mjs trada/tooling/scripts/verification-dependencies.test.mjs trada/tooling/scripts/dependency-security.test.mjs'
  assert.deepEqual(groupsForRootScripts(basePackage, added), ['ops', 'tooling'])
  for (const [name, body] of [
    ['test:ops:core', 'true'],
    ['test:ops:core', 'echo skipped'],
    ['test:ops:core', 'node --test --test-concurrency=1 trada/tooling/scripts/ops/deploy-production.test.mjs'],
    ['test:ops:core', basePackage.scripts['test:ops:core'] + ' || true'],
    ['test:tooling', 'node --test trada/tooling/scripts/verify-affected.test.mjs'],
    ['test:tooling', 'node --test --test-name-pattern=never trada/tooling/scripts/verify-affected.test.mjs'],
    ['test:tooling', basePackage.scripts['test:tooling'] + ' && node unregistered.mjs'],
  ]) {
    const candidate = structuredClone(basePackage)
    candidate.scripts[name] = body
    assert.equal(groupsForRootScripts(basePackage, candidate), null, body)
  }
  const context = dependencyContext()
  context.basePackage.scripts = basePackage.scripts
  context.headPackage.scripts = { ...basePackage.scripts, 'test:ops:core': 'true' }
  const rejected = classifyChangedFiles(['package.json', 'trada/tooling/scripts/ops/deploy-production.sh'], manifest, { dependencyContext: context })
  assert.equal(rejected.scope, 'full')
  assert.ok(rejected.reasons.includes('root-script:requires-full:test:ops:core'))
})

// A rename reports both deletion and addition; either side must retain check ownership.
test('public-layer old and canonical paths retain scope and unknown code remains full', () => {
  for (const [before, after, scope] of [
    ['packages/shared/src/runtimeTopology.ts', 'trada/foundation/shared/src/runtimeTopology.ts', 'full'],
    ['packages/contracts/src/index.ts', 'trada/foundation/contracts/src/index.ts', 'full'],
    ['packages/backend-kit/src/index.ts', 'trada/foundation/backend-kit/src/index.ts', 'full'],
    ['frontend/packages/ui/src/shell.tsx', 'trada/design-system/src/shell.tsx', 'frontend'],
    ['scripts/verify-affected.mjs', 'trada/tooling/scripts/verify-affected.mjs', 'checks'],
    ['scripts/ops/app-release-plan.mjs', 'trada/tooling/scripts/ops/app-release-plan.mjs', 'checks'],
  ]) {
    assert.equal(classifyChangedFiles([before], manifest).scope, scope, before)
    assert.equal(classifyChangedFiles([after], manifest).scope, scope, after)
    assert.equal(classifyChangedFiles([before, after], manifest).scope, scope)
  }
  for (const file of ['trada/new-code.mjs', 'trada/tooling/unregistered.mjs', 'trada/docs/unregistered.mjs']) {
    assert.equal(classifyChangedFiles([file], manifest).scope, 'full', file)
  }
})
