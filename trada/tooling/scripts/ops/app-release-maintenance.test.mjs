import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const RUN_DOCKER = process.env.TRADA_RUN_APP_NGINX_TEST === '1'
const docker = (...args) => {
  const result = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 })
  if (result.status !== 0) {
    throw new Error(`docker ${args.join(' ')} failed (${result.status}): ${(result.stderr || result.stdout).slice(-4000)}`)
  }
  return result.stdout.trim()
}

function labeledIds(kind, label) {
  const commands = {
    ps: ['ps', '-aq'],
    images: ['image', 'ls', '-q'],
  }
  return docker(...commands[kind], '--filter', `label=${label}`).split(/\s+/).filter(Boolean)
}

function nginxStatus(container, method, requestPath) {
  const request = `http://127.0.0.1:8080${requestPath}`
  const command = method === 'POST'
    ? `wget -S -O /dev/null --post-data=fixture ${request} 2>&1 || true`
    : `wget -S -O /dev/null ${request} 2>&1 || true`
  const result = spawnSync('docker', ['exec', container, 'sh', '-c', command], { encoding: 'utf8', maxBuffer: 64 * 1024 })
  const output = `${result.stdout}\n${result.stderr}`
  const statuses = [...output.matchAll(/HTTP\/1\.[01]\s+(\d{3})/g)].map((match) => Number(match[1]))
  if (!statuses.length) throw new Error(`Nginx did not return an HTTP status for ${method} ${requestPath}: ${output.slice(-2000)}`)
  return statuses.at(-1)
}

async function waitForStatus(container, method, requestPath, expected, label) {
  let received
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try { received = nginxStatus(container, method, requestPath) }
    catch (error) { received = error instanceof Error ? error.message : String(error) }
    if (received === expected) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(received, expected, `${label} did not reach ${expected} while waiting for Nginx`)
}

function liveConfig() {
  return `
server {
  listen 8080;
  location /trada/expenses/ { return 200 "expenses candidate"; }
  location = /trada/expenses { return 200 "expenses root"; }
  location /trada/stoka/ { return 200 "stoka candidate"; }
  location = /trada/stoka { return 200 "stoka root"; }
  location /trada/seal/ { return 200 "seal unaffected"; }
  location /cogentia/ { return 200 "cogentia unaffected"; }
  location / { return 404; }
}
`
}

test('real Nginx app maintenance gate isolates selected full paths and restores without candidate exposure', { skip: !RUN_DOCKER && 'Set TRADA_RUN_APP_NGINX_TEST=1 to run Nginx Docker acceptance.', timeout: 120000 }, async (t) => {
  const token = randomUUID().replaceAll('-', '')
  const ownerLabel = `com.trada.test.owner=${token}`
  const container = `trada-app-nginx-${token.slice(0, 12)}`
  const image = `trada-app-nginx-${token.slice(0, 12)}:gate`
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-nginx-'))
  const context = path.join(root, 'image-context')
  const livePath = path.join(root, 'live.conf')
  const candidatePath = path.join(root, 'candidate.conf')
  let cleanupStarted = false

  const cleanup = () => {
    if (cleanupStarted) return
    cleanupStarted = true
    for (const id of labeledIds('ps', ownerLabel)) { try { docker('rm', '-f', id) } catch { /* Assert absence below. */ } }
    for (const id of labeledIds('images', ownerLabel)) { try { docker('image', 'rm', '-f', id) } catch { /* Assert absence below. */ } }
    for (const kind of ['ps', 'images']) {
      assert.deepEqual(labeledIds(kind, ownerLabel), [], `task-owned Nginx Docker ${kind} remain after cleanup`)
    }
  }
  t.after(async () => {
    try { cleanup() } finally { await rm(root, { recursive: true, force: true }) }
  })

  docker('image', 'inspect', 'nginx:1.27-alpine')
  const maintenance = await import('./create-app-maintenance-nginx.mjs')
  assert.equal(typeof maintenance.createAppMaintenanceNginx, 'function', 'app maintenance helper must expose createAppMaintenanceNginx')
  const source = liveConfig()
  const candidate = maintenance.createAppMaintenanceNginx(source, ['expenses', 'stoka'])
  await mkdir(context, { recursive: true })
  await writeFile(livePath, source, { mode: 0o600 })
  await writeFile(candidatePath, candidate, { mode: 0o600 })
  await writeFile(path.join(context, 'default.conf'), source)
  await writeFile(path.join(context, 'Dockerfile'), `
FROM nginx:1.27-alpine
COPY default.conf /etc/nginx/conf.d/default.conf
`)
  docker('build', '--pull=false', '--label', ownerLabel, '-t', image, context)
  docker('run', '-d', '--network', 'none', '--label', ownerLabel, '--name', container, image)
  await waitForStatus(container, 'GET', '/trada/expenses', 200, 'initial live config')

  const selected = [
    '/trada/expenses',
    '/trada/expenses/',
    '/trada/expenses/api/rules/state',
    '/trada/stoka',
    '/trada/stoka/',
    '/trada/stoka/api/me',
  ]
  const unaffected = ['/trada/seal/api/bootstrap', '/cogentia/api/health']
  for (const requestPath of selected) assert.equal(nginxStatus(container, 'GET', requestPath), 200, `live config ${requestPath}`)
  assert.equal(nginxStatus(container, 'POST', '/trada/expenses/api/rules/state'), 200)
  for (const requestPath of unaffected) assert.equal(nginxStatus(container, 'GET', requestPath), 200)

  docker('cp', candidatePath, `${container}:/etc/nginx/conf.d/default.conf`)
  docker('exec', container, 'nginx', '-t')
  docker('exec', container, 'nginx', '-s', 'reload')
  // Nginx reloads gracefully, so wait for a newly spawned worker to serve the
  // gate before asserting continuous candidate isolation.
  await waitForStatus(container, 'GET', '/trada/expenses', 503, 'candidate gate')
  // Keep sampling after the candidate config is active; any 200 here would
  // prove the selected App escaped the gate before restoration.
  for (let sample = 0; sample < 12; sample += 1) {
    for (const requestPath of selected) assert.equal(nginxStatus(container, 'GET', requestPath), 503, `gated sample ${sample}: ${requestPath}`)
    assert.equal(nginxStatus(container, 'POST', '/trada/stoka/api/me'), 503, `gated POST sample ${sample}`)
  }
  for (const requestPath of unaffected) assert.equal(nginxStatus(container, 'GET', requestPath), 200, `unaffected while gated: ${requestPath}`)

  docker('cp', livePath, `${container}:/etc/nginx/conf.d/default.conf`)
  docker('exec', container, 'nginx', '-t')
  docker('exec', container, 'nginx', '-s', 'reload')
  await waitForStatus(container, 'GET', '/trada/expenses', 200, 'live config restore')
  for (const requestPath of selected) assert.equal(nginxStatus(container, 'GET', requestPath), 200, `restored ${requestPath}`)
  assert.equal(nginxStatus(container, 'POST', '/trada/expenses/api/rules/state'), 200)
  for (const requestPath of unaffected) assert.equal(nginxStatus(container, 'GET', requestPath), 200, `unaffected after restore: ${requestPath}`)
})
