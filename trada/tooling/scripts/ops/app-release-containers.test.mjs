import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const RUN_DOCKER = process.env.TRADA_RUN_APP_CONTAINER_TEST === '1'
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
    volume: ['volume', 'ls', '-q'],
    network: ['network', 'ls', '-q'],
    images: ['image', 'ls', '-q'],
  }
  return docker(...commands[kind], '--filter', `label=${label}`).split(/\s+/).filter(Boolean)
}

async function waitForHealth(container, expectedVersion) {
  let last = 'no response'
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const payload = JSON.parse(docker('exec', container, 'node', '--input-type=module', '-e', 'const r=await fetch(\"http://127.0.0.1:3000/api/health\"); console.log(await r.text())'))
      if (payload.version === expectedVersion) return payload
      last = JSON.stringify(payload)
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`health endpoint did not reach ${expectedVersion}: ${last}`)
}

function compose(project, envFile, composeFile, ...args) {
  return docker('compose', '-p', project, '--env-file', envFile, '-f', composeFile, ...args)
}

function inspectJson(target) {
  return JSON.parse(docker('inspect', target))[0]
}

function stablePostgresIdentity(container) {
  const inspected = inspectJson(container)
  return {
    id: inspected.Id,
    pid: inspected.State.Pid,
    startedAt: inspected.State.StartedAt,
    status: inspected.State.Status,
  }
}

function assertNoBindMounts(container) {
  assert.equal(inspectJson(container).Mounts.some((mount) => mount.Type === 'bind'), false, `${container} must not use a host bind mount`)
}

test('real app_compose only replaces the selected Stoka app and restores A after B', { skip: !RUN_DOCKER && 'Set TRADA_RUN_APP_CONTAINER_TEST=1 to run Docker acceptance.', timeout: 120000 }, async (t) => {
  const token = randomUUID().replaceAll('-', '')
  const project = `trada-app-test-${token.slice(0, 12)}`
  const ownerLabel = `com.trada.test.owner=${token}`
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-app-container-'))
  const releaseRoot = path.join(root, 'release')
  const context = path.join(root, 'image-context')
  const bin = path.join(root, 'bin')
  const envFile = path.join(root, 'stoka.env')
  const composeFile = path.join(releaseRoot, 'backend', 'apps', 'stoka', 'docker-compose.yml')
  const imageA = `trada-app-test-${token.slice(0, 12)}:a`
  const imageB = `trada-app-test-${token.slice(0, 12)}:b`
  const appName = `${project}-app-1`
  const postgresName = `${project}-postgres-1`
  let cleanupStarted = false

  const cleanup = () => {
    if (cleanupStarted) return
    cleanupStarted = true
    try { compose(project, envFile, composeFile, 'down', '--volumes', '--remove-orphans') } catch { /* Continue with label-scoped recovery. */ }
    for (const id of labeledIds('ps', ownerLabel)) { try { docker('rm', '-f', id) } catch { /* Checked below. */ } }
    for (const id of labeledIds('volume', ownerLabel)) { try { docker('volume', 'rm', id) } catch { /* Checked below. */ } }
    for (const id of labeledIds('network', ownerLabel)) { try { docker('network', 'rm', id) } catch { /* Checked below. */ } }
    for (const id of labeledIds('images', ownerLabel)) { try { docker('image', 'rm', '-f', id) } catch { /* Checked below. */ } }
    for (const kind of ['ps', 'volume', 'network', 'images']) {
      assert.deepEqual(labeledIds(kind, ownerLabel), [], `task-owned Docker ${kind} remain after cleanup`)
    }
  }
  t.after(async () => {
    try { cleanup() } finally { await rm(root, { recursive: true, force: true }) }
  })

  // Fail instead of pulling: this acceptance only runs with the explicitly
  // pre-cached base images supplied by the local test environment.
  docker('image', 'inspect', 'node:24-slim')
  docker('image', 'inspect', 'postgres:16')
  await mkdir(path.dirname(composeFile), { recursive: true })
  await mkdir(context, { recursive: true })
  await mkdir(bin, { recursive: true })
  await writeFile(path.join(bin, 'sudo'), '#!/bin/sh\nexec "$@"\n')
  await chmod(path.join(bin, 'sudo'), 0o755)
  await writeFile(path.join(context, 'server.mjs'), `
import http from 'node:http'
const version = process.env.APP_VERSION
http.createServer((request, response) => {
  if (request.url !== '/api/health') return response.writeHead(404).end()
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ version }))
}).listen(3000, '0.0.0.0')
`)
  await writeFile(path.join(context, 'Dockerfile'), `
FROM node:24-slim
ARG APP_VERSION
ENV APP_VERSION=$APP_VERSION
COPY server.mjs /app/server.mjs
CMD ["node", "/app/server.mjs"]
`)
  await writeFile(composeFile, `
services:
  postgres:
    image: postgres:16
    container_name: ${postgresName}
    environment:
      POSTGRES_DB: testdb
      POSTGRES_USER: testuser
      POSTGRES_PASSWORD: testpassword
    volumes:
      - postgres-data:/var/lib/postgresql/data
    labels:
      - "${ownerLabel}"
    networks: [isolated]
  app:
    image: "${'${APP_IMAGE:?APP_IMAGE is required}'}"
    container_name: ${appName}
    environment:
      APP_VERSION: "${'${APP_VERSION:?APP_VERSION is required}'}"
    labels:
      - "${ownerLabel}"
    networks: [isolated]
volumes:
  postgres-data:
    labels:
      - "${ownerLabel}"
networks:
  isolated:
    internal: true
    labels:
      - "${ownerLabel}"
`)

  const build = (image, version, revision) => docker('build', '--pull=false', '--label', ownerLabel, '--label', `org.opencontainers.image.revision=${revision}`, '--build-arg', `APP_VERSION=${version}`, '-t', image, context)
  build(imageA, 'A', 'a'.repeat(40))
  build(imageB, 'B', 'b'.repeat(40))
  await writeFile(envFile, `APP_IMAGE=${imageA}\nAPP_VERSION=A\n`, { mode: 0o600 })
  compose(project, envFile, composeFile, 'up', '-d', '--no-build', 'postgres')
  const initialPostgres = stablePostgresIdentity(postgresName)
  assert.equal(initialPostgres.status, 'running')
  const initialVolume = inspectJson(`${project}_postgres-data`)
  assertNoBindMounts(postgresName)

  const appCompose = (image, version) => {
    execFileSync('bash', ['-c', 'source "$DEPLOY_HELPER"; app_compose stoka "$TEST_RELEASE_ROOT" ignored up -d --no-deps --no-build app'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        DEPLOY_HELPER: path.resolve('trada/tooling/scripts/ops/deploy-app-remote.sh'),
        TEST_RELEASE_ROOT: releaseRoot,
        release_root: path.resolve('.'),
        stoka_static_parent: '',
        stoka_project: project,
        stoka_env_file: envFile,
        APP_IMAGE: image,
        APP_VERSION: version,
      },
    })
  }
  const assertApp = async (image, version, revision) => {
    await waitForHealth(appName, version)
    assert.equal(inspectJson(appName).Config.Image, image)
    assert.equal(docker('image', 'inspect', '-f', '{{index .Config.Labels "org.opencontainers.image.revision"}}', image), revision)
    assertNoBindMounts(appName)
    assert.deepEqual(stablePostgresIdentity(postgresName), initialPostgres, 'Postgres must not restart during app-only compose up')
    assert.deepEqual(inspectJson(`${project}_postgres-data`), initialVolume, 'Postgres Docker volume must remain unchanged')
  }

  appCompose(imageA, 'A')
  await assertApp(imageA, 'A', 'a'.repeat(40))
  await writeFile(envFile, `APP_IMAGE=${imageB}\nAPP_VERSION=B\n`, { mode: 0o600 })
  appCompose(imageB, 'B')
  await assertApp(imageB, 'B', 'b'.repeat(40))
  await writeFile(envFile, `APP_IMAGE=${imageA}\nAPP_VERSION=A\n`, { mode: 0o600 })
  appCompose(imageA, 'A')
  await assertApp(imageA, 'A', 'a'.repeat(40))
})
