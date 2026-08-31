import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { classifyChangedFiles, collectChangedFiles, createVerificationPlan } from './verify-affected.mjs'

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
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.equal(commands[1], 'npm run build:packages')
  assert.ok(commands.includes('npm run check:boundaries'))
  assert.ok(commands.includes('npm --workspace ./frontend/apps/richer run test:run --if-present'))
  assert.ok(commands.includes('npm --workspace ./backend/apps/richer run build --if-present'))
  assert.ok(commands.every((command) => !command.includes('formdesk')))
})

test('verifies each affected app without expanding to unrelated apps', () => {
  const result = classifyChangedFiles([
    'frontend/apps/richer/src/App.tsx',
    'backend/apps/formdesk/server/index.ts',
  ], manifest)

  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.apps, ['formdesk', 'richer'])
})

test('treats the FormDesk domain package as FormDesk-owned', () => {
  const result = classifyChangedFiles(['packages/formdesk-domain/src/parser.ts'], manifest)

  assert.equal(result.scope, 'apps')
  assert.deepEqual(result.apps, ['formdesk'])
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.ok(commands.includes('npm --workspace ./packages/formdesk-domain run test:run --if-present'))
})

test('expands shared UI changes to all frontend validation', () => {
  const result = classifyChangedFiles(['frontend/packages/ui/src/form.tsx'], manifest)

  assert.equal(result.scope, 'frontend')
  const commands = commandText(createVerificationPlan(result, manifest))
  assert.equal(commands[1], 'npm run build:packages')
  assert.ok(commands.includes('npm run test:web'))
  assert.ok(commands.includes('npm run lint:web'))
  assert.ok(commands.includes('npm run build:web'))
  assert.ok(commands.every((command) => !command.includes('test:api')))
})

test('fails closed to full verification for shared, root, platform, and unknown changes', () => {
  for (const file of [
    'packages/contracts/src/index.ts',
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
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
