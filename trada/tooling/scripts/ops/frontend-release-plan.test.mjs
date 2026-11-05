import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { validateInventory } from './frontend-release-plan.mjs'

const script = fileURLToPath(new URL('./frontend-release-plan.mjs', import.meta.url))
const node = process.execPath

function inventory({ commit = 'a'.repeat(40), files, nginxHash = `sha256:${'b'.repeat(64)}` }) {
  return { schemaVersion: 1, commit, files, nginxHash }
}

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

test('inventory CLI uses a confirmed Git tree and stays private', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-frontend-release-plan-'))
  const nginx = path.join(root, 'nginx.conf')
  const baselinePath = path.join(root, '.trada-source-baseline.json')
  const candidatePath = path.join(root, '.trada-source-candidate.json')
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
    assert.equal(execFileSync(node, [script, 'commit', candidatePath], { encoding: 'utf8' }).trim(), candidateCommit)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('inventory refuses a non-commit SHA', () => {
  const invalid = spawnSync(node, [script, 'inventory', process.cwd(), 'A'.repeat(40), '/missing/nginx', '/tmp/out.json'], { encoding: 'utf8' })
  assert.notEqual(invalid.status, 0)
  assert.match(invalid.stderr, /40-character lowercase SHA/)
})
