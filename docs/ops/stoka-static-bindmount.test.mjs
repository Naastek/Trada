import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const enabled = process.env.TRADA_RUN_DOCKER_STOKA_STATIC_TEST === '1'
const image = process.env.TRADA_STOKA_STATIC_TEST_IMAGE || 'node:24-slim'

function docker(args, options = {}) {
  return spawnSync('docker', args, { encoding: 'utf8', ...options })
}

async function waitForJson(url) {
  let lastError
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(url)
      if (response.ok) return response.json()
      lastError = new Error(`HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw lastError ?? new Error(`Timed out waiting for ${url}`)
}

async function waitForRelease(origin, expectedCommit) {
  let observedCommit = ''
  for (let attempt = 0; attempt < 50; attempt += 1) {
    observedCommit = (await waitForJson(`${origin}/release-metadata.json`)).source?.commit ?? ''
    if (observedCommit === expectedCommit) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.equal(observedCommit, expectedCommit)
}

async function writeRelease(directory, commit) {
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, 'index.html'), `<!doctype html><title>${commit}</title>\n`)
  await writeFile(path.join(directory, 'release-metadata.json'), `${JSON.stringify({ app: { key: 'stoka' }, source: { commit, dirty: false } })}\n`)
}

test('a running static server sees Stoka live-child cutover and rollback through a read-only parent bind', {
  skip: enabled ? false : 'set TRADA_RUN_DOCKER_STOKA_STATIC_TEST=1 for the Docker bind-mount acceptance',
}, async (t) => {
  const dockerInfo = docker(['info', '--format', '{{.ServerVersion}}'])
  assert.equal(dockerInfo.status, 0, `Docker is unavailable: ${dockerInfo.stderr.trim() || 'docker info failed'}`)
  const imageInfo = docker(['image', 'inspect', image])
  assert.equal(imageInfo.status, 0, `local image ${image} is unavailable; this test never pulls images`)

  const repositoryRoot = await realpath(fileURLToPath(new URL('../..', import.meta.url)))
  if (process.platform === 'darwin') {
    assert.match(repositoryRoot, /^\/Users\//, 'macOS bind-mount acceptance requires the Colima-shared /Users filesystem')
  }
  const testResourceRoot = path.join(repositoryRoot, '.codex-local', 'test-resources')
  await mkdir(testResourceRoot, { recursive: true })
  const staticParent = await mkdtemp(path.join(testResourceRoot, 'trada-stoka-static-bind-'))
  const live = path.join(staticParent, 'live')
  const candidate = path.join(staticParent, 'candidate')
  const backup = path.join(staticParent, 'backup')
  const failedCandidate = path.join(staticParent, 'failed-candidate')
  const containerName = `trada-stoka-static-bind-${process.pid}-${randomUUID().slice(0, 8)}`
  let containerCreated = false

  t.after(async () => {
    if (containerCreated) docker(['rm', '--force', containerName])
    const residual = docker(['container', 'inspect', containerName])
    await rm(staticParent, { recursive: true, force: true })
    assert.notEqual(residual.status, 0, `task-owned container was not removed: ${containerName}`)
  })

  const releaseA = 'a'.repeat(40)
  const releaseB = 'b'.repeat(40)
  await writeRelease(live, releaseA)
  await writeRelease(candidate, releaseB)

  const staticServer = [
    "const http = require('node:http')",
    "const fs = require('node:fs')",
    "const path = require('node:path')",
    "const root = '/srv/static/live'",
    "http.createServer((request, response) => {",
    "  if (request.url === '/api/health') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ ok: true, pid: process.pid })); return }",
    "  const file = request.url === '/' ? 'index.html' : String(request.url).replace(/^\\//, '')",
    "  if (!['index.html', 'release-metadata.json'].includes(file)) { response.statusCode = 404; response.end(); return }",
    "  fs.readFile(path.join(root, file), (error, bytes) => {",
    "    if (error) { response.statusCode = 404; response.end(); return }",
    "    response.setHeader('content-type', file.endsWith('.json') ? 'application/json' : 'text/html')",
    "    response.end(bytes)",
    "  })",
    "}).listen(8080, '0.0.0.0')",
  ].join(';')

  const started = docker([
    'run', '--detach', '--name', containerName,
    '--label', 'com.trada.test.owner=stoka-static-bindmount',
    '--publish', '127.0.0.1::8080',
    '--mount', `type=bind,source=${staticParent},target=/srv/static,readonly`,
    image, 'node', '-e', staticServer,
  ])
  assert.equal(started.status, 0, started.stderr)
  containerCreated = true

  const portResult = docker(['port', containerName, '8080/tcp'])
  assert.equal(portResult.status, 0, portResult.stderr)
  const port = /:(\d+)\s*$/.exec(portResult.stdout)?.[1]
  assert.ok(port, `cannot parse Docker port from ${portResult.stdout}`)
  const origin = `http://127.0.0.1:${port}`
  const baselineHealth = await waitForJson(`${origin}/api/health`)
  const originalContainerId = execFileSync('docker', ['inspect', '--format', '{{.Id}}', containerName], { encoding: 'utf8' }).trim()
  await waitForRelease(origin, releaseA)

  const writeAttempt = docker(['exec', containerName, 'node', '-e', "require('node:fs').writeFileSync('/srv/static/write-probe', 'forbidden')"])
  assert.notEqual(writeAttempt.status, 0, 'container unexpectedly wrote through the read-only bind mount')

  await rename(live, backup)
  await rename(candidate, live)
  await waitForRelease(origin, releaseB)
  assert.equal((await waitForJson(`${origin}/api/health`)).pid, baselineHealth.pid)
  assert.equal(execFileSync('docker', ['inspect', '--format', '{{.Id}}', containerName], { encoding: 'utf8' }).trim(), originalContainerId)

  await rename(live, failedCandidate)
  await rename(backup, live)
  await waitForRelease(origin, releaseA)
  assert.equal((await waitForJson(`${origin}/api/health`)).pid, baselineHealth.pid)
  assert.equal(await readFile(path.join(failedCandidate, 'release-metadata.json'), 'utf8').then(JSON.parse).then((value) => value.source.commit), releaseB)
})
