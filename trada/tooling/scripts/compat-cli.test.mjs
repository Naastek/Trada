import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

const helper = new URL('./compat-cli.mjs', import.meta.url).href

async function fixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-compat-cli-'))
  const target = path.join(root, 'target.mjs')
  const entry = path.join(root, 'entry.mjs')
  await writeFile(entry, `import { forwardCli } from ${JSON.stringify(helper)}\nawait forwardCli(import.meta.url, new URL('./target.mjs', import.meta.url))\n`)
  try { await run({ root, target, entry }) } finally { await rm(root, { recursive: true, force: true }) }
}

test('compatibility CLI preserves argv, cwd, environment, stdout, stderr and exit status', () => fixture(async ({ root, target, entry }) => {
  await writeFile(target, `console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), marker: process.env.TRADA_COMPAT_MARKER })); console.error('fixture stderr'); process.exitCode = 23`)
  const result = spawnSync(process.execPath, [entry, 'space value', '--literal=$()'], {
    cwd: root, env: { ...process.env, TRADA_COMPAT_MARKER: 'owned fixture' }, encoding: 'utf8',
  })
  assert.equal(result.status, 23)
  assert.deepEqual(JSON.parse(result.stdout), { args: ['space value', '--literal=$()'], cwd: await realpath(root), marker: 'owned fixture' })
  assert.equal(result.stderr.trim(), 'fixture stderr')
}))

test('importing a compatibility entry does not execute its CLI', () => fixture(async ({ root, target, entry }) => {
  await writeFile(target, `throw new Error('CLI must not execute during import')`)
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(entry).href)}); console.log('imported')`], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'imported')
}))

test('root module compatibility entry retains named exports', async () => {
  const canonical = await import('./check-boundaries.mjs')
  const legacy = await import('../../../scripts/check-boundaries.mjs')
  assert.equal(legacy.evaluateDependencyBoundaries, canonical.evaluateDependencyBoundaries)
})

test('SIGTERM reaches the canonical process and its owned children', { skip: process.platform === 'win32', timeout: 10_000 }, () => fixture(async ({ target, entry }) => {
  await writeFile(target, `import { spawn } from 'node:child_process'; const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => { console.log('grandchild stopped'); process.exit(0) }); console.log('ready'); setInterval(() => {}, 1000)"], { stdio: 'inherit' }); process.on('SIGTERM', () => { child.once('exit', () => process.exit(0)); }); setInterval(() => {}, 1000)`)
  const child = spawn(process.execPath, [entry], { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  let sent = false
  const timeout = setTimeout(() => child.kill('SIGKILL'), 8_000)
  try {
    child.stdout.on('data', (chunk) => { output += chunk; if (!sent && output.includes('ready')) { sent = true; child.kill('SIGTERM') } })
    const status = await new Promise((resolve, reject) => { child.once('exit', (code, signal) => resolve({ code, signal })); child.once('error', reject) })
    assert.deepEqual(status, { code: 0, signal: null })
    assert.match(output, /grandchild stopped/)
  } finally { clearTimeout(timeout); if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }
}))

test('root production command remains a thin shell entry to the canonical launcher', async () => {
  const source = await readFile(new URL('../../../scripts/ops/deploy-production.sh', import.meta.url), 'utf8')
  assert.match(source, /exec bash .*trada\/tooling\/scripts\/ops\/deploy-production\.sh" "\$@"/)
  assert.doesNotMatch(source, /ssh|scp|source .*env/)
})

test('import through node eval tolerates a nonexistent application argument', () => fixture(async ({ root, target, entry }) => {
  await writeFile(target, `throw new Error('CLI must not execute during import')`)
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(entry).href)}); console.log('imported')`, path.join(root, 'not-yet-created.json')], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'imported')
}))
