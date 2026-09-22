import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { createInventory, planFrontendRelease, validateInventory } from './frontend-release-plan.mjs'

const script = fileURLToPath(new URL('./frontend-release-plan.mjs', import.meta.url))
const node = process.execPath

function inventory({ commit = 'a'.repeat(40), files, nginxHash = `sha256:${'b'.repeat(64)}` }) {
  return { schemaVersion: 1, commit, files, nginxHash }
}

const manifest = {
  schemaVersion: 1,
  apps: [
    { key: 'passauth', kind: 'platform-host', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/platform', sourceRoots: ['src'] } },
    { key: 'formdesk', kind: 'business-app', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/formdesk', sourceRoots: ['src', 'shared'] } },
    { key: 'stoka', kind: 'business-app', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/stoka', sourceRoots: ['src'] } },
    { key: 'seal', kind: 'business-app', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/seal', sourceRoots: ['src', 'shared'] } },
    { key: 'expenses', kind: 'business-app', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/expenses', sourceRoots: ['src'] } },
    { key: 'richer', kind: 'business-app', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/richer', sourceRoots: ['src'] } },
    { key: 'calculator', kind: 'business-app', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/calculator', sourceRoots: ['src'] } },
    { key: 'folio', kind: 'business-app', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/folio', sourceRoots: ['src'] } },
    { key: 'buttercheck', kind: 'business-app', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/buttercheck', sourceRoots: ['src'] } },
  ],
}

function withChanges(changes) {
  return inventory({ files: { ...changes } })
}

test('planFrontendRelease accepts business frontend Apps with ordinary Markdown', () => {
  const baseline = withChanges({
    'frontend/apps/richer/src/App.tsx': `100644:${'1'.repeat(40)}`,
    'frontend/apps/richer/src/help.md': `100644:${'5'.repeat(40)}`,
    'README.md': `100644:${'2'.repeat(40)}`,
  })
  const candidate = withChanges({
    'frontend/apps/richer/src/App.tsx': `100644:${'3'.repeat(40)}`,
    'frontend/apps/richer/src/help.md': `100644:${'6'.repeat(40)}`,
    'README.md': `100644:${'4'.repeat(40)}`,
  })

  assert.deepEqual(planFrontendRelease(baseline, candidate, manifest), {
    mode: 'frontend', apps: ['richer'], reasons: ['business-frontend-source'],
  })
})

test('Folio frontend source is eligible after the runtime is enabled', () => {
  const [baseline, candidate] = [withChanges({ 'frontend/apps/folio/src/App.tsx': `100644:${'1'.repeat(40)}` }), withChanges({ 'frontend/apps/folio/src/App.tsx': `100644:${'2'.repeat(40)}` })]
  assert.deepEqual(planFrontendRelease(baseline, candidate, manifest), {
    mode: 'frontend', apps: ['folio'], reasons: ['business-frontend-source'],
  })
})

test('ButterCheck frontend source is eligible after the runtime is enabled', () => {
  const [baseline, candidate] = [withChanges({ 'frontend/apps/buttercheck/src/App.tsx': `100644:${'1'.repeat(40)}` }), withChanges({ 'frontend/apps/buttercheck/src/App.tsx': `100644:${'2'.repeat(40)}` })]
  assert.deepEqual(planFrontendRelease(baseline, candidate, manifest), {
    mode: 'frontend', apps: ['buttercheck'], reasons: ['business-frontend-source'],
  })
})

test('planFrontendRelease batches business Apps in manifest order, including Stoka, deletion, and rename sides', () => {
  const baseline = withChanges({
    'frontend/apps/richer/src/Old.tsx': `100644:${'1'.repeat(40)}`,
    'frontend/apps/richer/src/App.tsx': `100644:${'2'.repeat(40)}`,
  })
  const deletion = withChanges({ 'frontend/apps/richer/src/App.tsx': `100644:${'2'.repeat(40)}` })
  assert.equal(planFrontendRelease(baseline, deletion, manifest).mode, 'frontend')

  const renamedToAnotherApp = withChanges({
    'frontend/apps/formdesk/src/Old.tsx': `100644:${'1'.repeat(40)}`,
    'frontend/apps/richer/src/App.tsx': `100644:${'2'.repeat(40)}`,
  })
  assert.deepEqual(planFrontendRelease(baseline, renamedToAnotherApp, manifest), {
    mode: 'frontend', apps: ['formdesk', 'richer'], reasons: ['business-frontend-source'],
  })

  const stoka = withChanges({
    'README.md': `100644:${'4'.repeat(40)}`,
    'frontend/apps/stoka/src/App.tsx': `100644:${'3'.repeat(40)}`,
  })
  assert.deepEqual(planFrontendRelease(withChanges({ 'README.md': `100644:${'4'.repeat(40)}` }), stoka, manifest), {
    mode: 'frontend', apps: ['stoka'], reasons: ['business-frontend-source'],
  })
})

test('planFrontendRelease rebuilds every runtime frontend for shared UI source changes', () => {
  const baseline = withChanges({
    'trada/design-system/src/styles/foundation.css': `100644:${'1'.repeat(40)}`,
    'frontend/apps/richer/src/App.tsx': `100644:${'2'.repeat(40)}`,
  })
  const uiOnly = withChanges({
    'trada/design-system/src/styles/foundation.css': `100644:${'3'.repeat(40)}`,
    'frontend/apps/richer/src/App.tsx': `100644:${'2'.repeat(40)}`,
  })
  const allRuntimeFrontends = ['passauth', 'formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck']
  assert.deepEqual(planFrontendRelease(baseline, uiOnly, manifest), {
    mode: 'frontend', apps: allRuntimeFrontends, reasons: ['shared-ui-frontend-source'],
  })

  const uiAndBusiness = withChanges({
    'trada/design-system/src/styles/foundation.css': `100644:${'3'.repeat(40)}`,
    'frontend/apps/stoka/src/App.tsx': `100644:${'4'.repeat(40)}`,
    'frontend/apps/richer/src/App.tsx': `100644:${'2'.repeat(40)}`,
  })
  assert.deepEqual(planFrontendRelease(baseline, uiAndBusiness, manifest), {
    mode: 'frontend', apps: allRuntimeFrontends, reasons: ['business-frontend-source', 'shared-ui-frontend-source'],
  })
})

test('planFrontendRelease uses the complete controller for shared typography copied into the independent selector', () => {
  const cases = [
    'trada/design-system/src/styles/typography.css',
    'trada/design-system/src/styles/fonts/hanken-grotesk/face.css',
    'trada/design-system/src/styles/fonts/noto-sans-sc/chinese-simplified-wght-normal.woff2',
  ]

  for (const typographyPath of cases) {
    const baseline = withChanges({ [typographyPath]: `100644:${'1'.repeat(40)}` })
    const candidate = withChanges({ [typographyPath]: `100644:${'2'.repeat(40)}` })
    assert.deepEqual(planFrontendRelease(baseline, candidate, manifest), {
      mode: 'full', apps: [], reasons: ['shared-ui-selector-typography-changed'],
    }, typographyPath)
  }
})

test('planFrontendRelease fails closed for deployment, shared, backend, configuration, and ambiguous input', () => {
  const base = withChanges({ 'frontend/apps/richer/src/App.tsx': `100644:${'1'.repeat(40)}` })
  const cases = [
    ['trada/tooling/scripts/ops/frontend-release-plan.mjs', 'changed-path-outside-eligible-frontend'],
    ['trada/docs/ops/online-dual-app-runbook.md', 'changed-path-outside-eligible-frontend'],
    ['trada/design-system/package.json', 'changed-path-outside-eligible-frontend'],
    ['trada/design-system/test/surfaces.test.mjs', 'changed-path-outside-eligible-frontend'],
    ['backend/apps/richer/server/app.ts', 'changed-path-outside-eligible-frontend'],
    ['backend/apps/stoka/server/app.ts', 'changed-path-outside-eligible-frontend'],
    ['frontend/apps/platform/src/App.tsx', 'changed-path-outside-eligible-frontend'],
    ['frontend/apps/richer/package.json', 'changed-path-outside-eligible-frontend'],
    ['package.json', 'changed-path-outside-eligible-frontend'],
    ['package-lock.json', 'changed-path-outside-eligible-frontend'],
    ['trada/foundation/shared/src/app-manifest.json', 'changed-path-outside-eligible-frontend'],
  ]
  for (const [changedPath, reason] of cases) {
    const candidate = withChanges({ ...base.files, [changedPath]: `100644:${'2'.repeat(40)}` })
    assert.deepEqual(planFrontendRelease(base, candidate, manifest), { mode: 'full', apps: [], reasons: [reason] }, changedPath)
  }
  assert.deepEqual(planFrontendRelease(base, { ...base, nginxHash: `sha256:${'3'.repeat(64)}` }, manifest), {
    mode: 'full', apps: [], reasons: ['nginx-config-changed'],
  })
  assert.deepEqual(planFrontendRelease({}, base, manifest), {
    mode: 'full', apps: [], reasons: ['baseline-inventory-invalid'],
  })
})

test('validateInventory rejects schema drift, unsafe paths, non-blob entries, and unknown fields', () => {
  const valid = inventory({ files: { 'frontend/apps/richer/src/App.tsx': `100644:${'a'.repeat(40)}` } })
  assert.deepEqual(validateInventory(valid), valid)
  for (const invalid of [
    { ...valid, schemaVersion: 2 },
    { ...valid, files: { '../private.txt': `100644:${'a'.repeat(40)}` } },
    { ...valid, files: { 'frontend/apps/richer/src/App.tsx': `160000:${'a'.repeat(40)}` } },
    { ...valid, extra: true },
  ]) {
    assert.throws(() => validateInventory(invalid), /Frontend release plan/)
  }
})

test('source symlink changes cannot turn a backend file into a frontend-only release', () => {
  const baseline = withChanges({ 'frontend/apps/richer/src/App.tsx': `100644:${'1'.repeat(40)}` })
  const candidate = withChanges({ 'frontend/apps/richer/src/App.tsx': `120000:${'2'.repeat(40)}` })
  assert.equal(planFrontendRelease(baseline, candidate, manifest).mode, 'full')
  assert.equal(planFrontendRelease(candidate, baseline, manifest).mode, 'full')
})

async function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

async function writeFixture(root, relativePath, contents) {
  const destination = path.join(root, relativePath)
  await mkdir(path.dirname(destination), { recursive: true })
  await writeFile(destination, contents)
}

test('inventory CLI uses a confirmed Git tree and a real temporary repository stays eligible after a frontend-only commit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-frontend-release-plan-'))
  const nginx = path.join(root, 'nginx.conf')
  const baselinePath = path.join(root, '.trada-source-baseline.json')
  const candidatePath = path.join(root, '.trada-source-candidate.json')
  const manifestPath = path.join(root, 'manifest.json')
  try {
    await git(root, 'init', '--quiet')
    await git(root, 'config', 'user.name', 'Trada Test')
    await git(root, 'config', 'user.email', 'trada-test@example.invalid')
    await writeFixture(root, 'frontend/apps/richer/src/App.tsx', 'export const version = 1\n')
    await writeFixture(root, 'README.md', '# Fixture\n')
    await writeFile(nginx, 'server { listen 443 ssl; }\n')
    await git(root, 'add', 'frontend', 'README.md')
    await git(root, 'commit', '--quiet', '-m', 'initial fixture')
    const baselineCommit = await git(root, 'rev-parse', 'HEAD')

    let result = spawnSync(node, [script, 'inventory', root, baselineCommit, nginx, baselinePath], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const baseline = JSON.parse(await readFile(baselinePath, 'utf8'))
    assert.deepEqual(validateInventory(baseline), baseline)
    assert.equal(baseline.files['frontend/apps/richer/src/App.tsx'].startsWith('100644:'), true)
    assert.equal(Object.hasOwn(baseline.files, '.trada-source-baseline.json'), false, 'the generated inventory is untracked and absent from its own Git tree')
    assert.equal(JSON.stringify(baseline).includes(nginx), false, 'the private nginx-config path is not persisted')
    assert.equal(JSON.stringify(baseline).includes('server {'), false, 'Nginx file contents are not persisted')

    await writeFixture(root, 'frontend/apps/richer/src/App.tsx', 'export const version = 2\n')
    await writeFixture(root, 'docs/release-note.md', '# Regular release note\n')
    await git(root, 'add', 'frontend', 'docs')
    await git(root, 'commit', '--quiet', '-m', 'frontend change')
    const candidateCommit = await git(root, 'rev-parse', 'HEAD')
    result = spawnSync(node, [script, 'inventory', root, candidateCommit, nginx, candidatePath], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    await writeFile(manifestPath, JSON.stringify(manifest))

    result = spawnSync(node, [script, 'plan', baselinePath, candidatePath, manifestPath], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { mode: 'frontend', apps: ['richer'], reasons: ['business-frontend-source'] })
    assert.equal(execFileSync(node, [script, 'commit', candidatePath], { encoding: 'utf8' }).trim(), candidateCommit)

    await unlink(path.join(root, 'frontend/apps/richer/src/App.tsx'))
    await git(root, 'add', '-u', 'frontend')
    await git(root, 'commit', '--quiet', '-m', 'delete frontend source')
    const deletionCommit = await git(root, 'rev-parse', 'HEAD')
    const deletion = createInventory(root, deletionCommit, nginx)
    assert.equal(planFrontendRelease(JSON.parse(await readFile(candidatePath, 'utf8')), deletion, manifest).mode, 'frontend')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('inventory refuses a non-commit SHA and plan CLI fails clearly on unreadable files', async () => {
  const invalid = spawnSync(node, [script, 'inventory', process.cwd(), 'A'.repeat(40), '/missing/nginx', '/tmp/out.json'], { encoding: 'utf8' })
  assert.notEqual(invalid.status, 0)
  assert.match(invalid.stderr, /40-character lowercase SHA/)

  const missing = spawnSync(node, [script, 'plan', '/missing/base', '/missing/candidate', '/missing/manifest'], { encoding: 'utf8' })
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /cannot inspect baseline inventory/)
})
