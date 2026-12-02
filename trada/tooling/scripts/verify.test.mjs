import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
  const shell = plan('trada/tooling/scripts/ops/install-nginx-config.sh')
  assert.ok(shell.commands.some(command => command.includes('trada/tooling/scripts/ops/install-nginx-config.test.mjs')))
  assert.ok(!shell.commands.some(command => command.includes('trada/tooling/scripts/ops/install-nginx-config.sh')))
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

test('valid root dependency and metadata changes retain known checks and report gaps', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-verify-dependencies-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const put = async (file, value) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), JSON.stringify(value))
  }
  for (const file of ['verify.mjs', 'verify-plan.mjs', 'verification-dependencies.mjs', 'path-ownership.mjs']) {
    await mkdir(path.join(root, 'trada/tooling/scripts'), { recursive: true })
    await copyFile(new URL(file, import.meta.url), path.join(root, 'trada/tooling/scripts', file))
  }
  const pkg = { name: 'fixture', private: true, workspaces: ['packages/consumer', 'packages/unrelated'], dependencies: { shared: '1' } }
  await put('package.json', pkg)
  await put('trada/foundation/shared/src/app-manifest.json', { apps: [] })
  await put('packages/consumer/package.json', { name: 'consumer', dependencies: { shared: '1' }, scripts: { test: 'node -e "console.log(12345)"' } })
  await put('packages/unrelated/package.json', { name: 'unrelated', scripts: { test: 'exit 99' } })
  const before = { lockfileVersion: 3, requires: false, packages: {
    '': pkg, 'packages/consumer': { dependencies: { shared: '1' } },
    'packages/unrelated': {}, 'node_modules/shared': { version: '1' },
  } }
  await put('package-lock.json', before)
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  const base = git('rev-parse', 'HEAD')
  const run = (...args) => spawnSync(process.execPath, [path.join(root, 'trada/tooling/scripts/verify.mjs'), '--base', base, ...args], { encoding: 'utf8' })
  const after = structuredClone(before)
  after.packages['node_modules/shared'].version = '2'
  after.packages[''].dependencies.shared = '2'
  after.packages['node_modules/orphan'] = { version: '1' }
  await put('package.json', { ...pkg, dependencies: { shared: '2' } })
  await put('package-lock.json', after)
  let result = run('--json')
  assert.equal(result.status, 0, result.stderr)
  let plan = JSON.parse(result.stdout)
  assert.deepEqual(plan.workspaces, ['packages/consumer'])
  for (const reason of ['root-lock-entry', 'root-config:dependencies', 'root-dependency:node_modules/shared', 'unowned-dependency:node_modules/orphan']) assert.ok(plan.unmapped.includes(reason))
  result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /12345/)
  assert.match(result.stdout, /未映射检查入口/)
  // Metadata alone is valid but cannot be represented as a workspace check.
  await put('package.json', pkg)
  await put('package-lock.json', { ...before, requires: true })
  result = run('--json')
  assert.equal(result.status, 0, result.stderr)
  plan = JSON.parse(result.stdout)
  assert.deepEqual(plan.workspaces, [])
  assert.ok(plan.unmapped.includes('lock-metadata:requires'))
  // Metadata must not discard independently known consumers.
  after.requires = true
  await put('package-lock.json', after)
  result = run('--json')
  assert.equal(result.status, 0, result.stderr)
  plan = JSON.parse(result.stdout)
  assert.deepEqual(plan.workspaces, ['packages/consumer'])
  assert.ok(plan.unmapped.includes('lock-metadata:requires'))
  await put('package-lock.json', { lockfileVersion: 3, packages: [] })
  assert.notEqual(run('--json').status, 0)
})
