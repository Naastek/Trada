import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('./verify.mjs', import.meta.url))
test('incremental plans classify changes and include untracked files', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'trada-verify-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const git = path.join(dir, 'git')
  await writeFile(git, '#!/bin/sh\nif [ "$1" = diff ]; then printf "%s\\0" "$DIFF_FILE"; else printf "%s\\0" "$NEW_FILE"; fi\n')
  await chmod(git, 0o755)
  const plan = (diff, untracked = '') => {
    const result = spawnSync(process.execPath, [cli, '--base', 'fixture', '--json'], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, DIFF_FILE: diff, NEW_FILE: untracked }, encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  assert.equal(plan('docs/development.md').scope, 'docs-only')
  const shell = plan('trada/tooling/scripts/ops/deploy-production.sh')
  assert.ok(shell.commands.some(command => command.includes('trada/tooling/scripts/ops/deploy-production.test.mjs')))
  assert.ok(!shell.commands.some(command => command.includes('trada/tooling/scripts/ops/deploy-production.sh')))
  const deleted = plan('trada/tooling/scripts/ops/removed.test.mjs')
  assert.ok(!deleted.commands.some(command => command.includes('trada/tooling/scripts/ops/removed.test.mjs')))
  const testOnly = plan('frontend/apps/seal/src/example.test.ts')
  assert.equal(testOnly.scope, 'affected')
  assert.deepEqual(testOnly.workspaces, ['frontend/apps/seal'])
  assert.ok(testOnly.commands.some(command => command.includes('test:run')))
  assert.equal(plan('package.json').scope, 'affected')
  assert.equal(plan('unknown/source.ts').scope, 'affected')
  const app = plan('docs/development.md', 'frontend/apps/seal/src/example.ts')
  assert.equal(app.scope, 'affected')
  assert.deepEqual(app.workspaces, ['frontend/apps/seal'])
  assert.ok(app.commands.some(command => command.includes('test:run')))
  assert.ok(app.commands.some(command => command.includes('build:workspace')))
  assert.ok(!app.commands.some(command => command.includes('check:architecture')))
  assert.deepEqual(plan('unknown/source.ts').unmapped, ['unknown/source.ts'])
  const shared = plan('packages/formdesk-domain/src/index.ts')
  assert.ok(shared.workspaces.includes('backend/apps/formdesk'))
  assert.ok(!shared.workspaces.includes('backend/apps/stoka'))
  const integration = plan('frontend/integrations/themePreference/index.tsx')
  assert.ok(integration.commands.some(command => command.includes('test:theme-integration')))
})
