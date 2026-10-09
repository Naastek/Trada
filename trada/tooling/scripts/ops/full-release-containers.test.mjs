import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { captureContainerFailure, capturePostgresRuntime, verifyPostgresRuntime } from './container-runtime-proof.mjs'

const enabled = process.env.TRADA_RUN_FULL_CONTAINER_TEST === '1'
const image = process.env.TRADA_RICHER_TEST_IMAGE
const repo = path.resolve(new URL('../../../..', import.meta.url).pathname)
function docker(...args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 60000, maxBuffer: 1024 * 1024 })
  if (result.status !== 0) throw new Error(`Local docker ${args[0]} failed: ${result.stderr}`)
  return result.stdout.trim()
}
const inspect = name => JSON.parse(docker('inspect', name))[0]
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check) {
  for (let i = 0; i < 90; i++) {
    try { if (check()) return } catch { /* Container may still be starting. */ }
    await sleep(500)
  }
  throw new Error('Isolated container did not reach expected state')
}
function fullFunction(source, name) {
  const match = source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))
  assert.ok(match, `Missing production function ${name}`)
  return match[0]
}

test('real Richer CMD and full rollback preserve PostgreSQL volume, network, logging and advisory lock', {
  skip: !enabled && 'Set TRADA_RUN_FULL_CONTAINER_TEST=1 and TRADA_RICHER_TEST_IMAGE=sha256:… for isolated Docker acceptance.',
  timeout: 360000,
}, async t => {
  assert.match(image ?? '', /^sha256:[a-f0-9]{64}$/, 'Use an explicitly inspected immutable local Richer image')
  assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST.startsWith('unix:'), 'Remote Docker endpoints are forbidden')
  assert.match(docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'), /^unix:/)
  docker('image', 'inspect', image)
  docker('image', 'inspect', 'postgres:16') // Never pull or access a production engine.
  const token = randomBytes(6).toString('hex')
  const project = `trada-full-test-${token}`
  const owner = `com.trada.test.owner=${token}`
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-full-container-'))
  const previous = path.join(root, 'previous')
  const composePath = path.join(previous, 'backend/apps/richer/docker-compose.json')
  const yamlPath = path.join(previous, 'backend/apps/richer/docker-compose.yml')
  const envFile = path.join(root, 'synthetic.env')
  const bin = path.join(root, 'bin')
  const dbName = `${project}-postgres-1`, appName = `${project}-app-1`
  let lockProcess
  const compose = (...args) => docker('compose', '-p', project, '--env-file', envFile, '-f', yamlPath, ...args)
  const record = { project, image, composeVersion: docker('compose', 'version', '--short'), checks: [] }
  t.after(async () => {
    lockProcess?.kill('SIGTERM')
    for (const id of docker('ps', '-aq', '--filter', `label=${owner}`).split(/\s+/).filter(Boolean)) docker('rm', '-f', id)
    for (const id of docker('volume', 'ls', '-q', '--filter', `label=${owner}`).split(/\s+/).filter(Boolean)) docker('volume', 'rm', id)
    for (const id of docker('network', 'ls', '-q', '--filter', `label=${owner}`).split(/\s+/).filter(Boolean)) docker('network', 'rm', id)
    assert.equal(docker('ps', '-aq', '--filter', `label=${owner}`), '')
    record.cleaned = true
    if (process.env.TRADA_CONTAINER_PROOF_OUTPUT) await writeFile(process.env.TRADA_CONTAINER_PROOF_OUTPUT, JSON.stringify(record, null, 2))
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(path.dirname(composePath), { recursive: true })
  await mkdir(bin)
  await writeFile(path.join(bin, 'sudo'), '#!/bin/sh\nexec "$@"\n'); await chmod(path.join(bin, 'sudo'), 0o755)
  await writeFile(envFile, `RICHER_APP_IMAGE=${image}\n`, { mode: 0o600 })
  const password = randomBytes(24).toString('hex')
  const environment = {
    NODE_ENV: 'production', HOST: '0.0.0.0', PORT: '8795',
    RICHER_DATABASE_URL: `postgresql://richer_fixture:${password}@postgres:5432/richer_fixture`,
    RICHER_DATABASE_NAME: 'richer_fixture', RICHER_DATABASE_USER: 'richer_fixture',
    TRADA_INTERNAL_TOKEN: randomBytes(32).toString('hex'), RICHER_API_SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    PLATFORM_AUTH_MODE: 'required', PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1:5176',
    RICHER_STORAGE_DIR: '/tmp/fixture-storage', RICHER_BACKUP_DIR: '/tmp/fixture-backups',
  }
  const specification = {
    services: {
      postgres: { image: 'postgres:16', environment: { POSTGRES_DB: 'richer_fixture', POSTGRES_USER: 'richer_fixture', POSTGRES_PASSWORD: password },
        volumes: ['data:/var/lib/postgresql/data'], labels: [owner],
        logging: { driver: 'local', options: { 'max-size': '10m', 'max-file': '3' } },
        healthcheck: { test: ['CMD-SHELL', 'pg_isready -U richer_fixture -d richer_fixture'], interval: '1s', timeout: '3s', retries: 30 } },
      app: { image: '${RICHER_APP_IMAGE:?}', platform: 'linux/amd64', environment, labels: [owner],
        tmpfs: ['/tmp'], depends_on: { postgres: { condition: 'service_healthy' } } },
    },
    volumes: { data: { labels: [owner] } },
    networks: { default: { internal: true, labels: [owner] } },
  }
  await writeFile(yamlPath, JSON.stringify(specification))
  compose('up', '-d', '--no-build', 'postgres')
  await until(() => inspect(dbName).State.Health.Status === 'healthy')
  const proof = capturePostgresRuntime(project)
  assert.equal(proof.database.logging.Type, 'local')
  compose('up', '-d', '--no-deps', '--no-build', 'app')
  const apiStatus = api => Number(docker('exec', appName, 'node', '--input-type=module', '-e', `console.log((await fetch('http://127.0.0.1:8795${api}')).status)`))
  await until(() => apiStatus('/api/health') === 200)
  assert.equal(apiStatus('/api/bootstrap'), 401)
  verifyPostgresRuntime(proof)
  record.checks.push('actual-image-migration-and-startup', 'anonymous-bootstrap-401')
  docker('restart', appName)
  await until(() => apiStatus('/api/health') === 200)
  verifyPostgresRuntime(proof)
  record.checks.push('idempotent-application-restart')

  const lockSql = "select pg_advisory_lock(551003, 61008); select pg_sleep(180);"
  lockProcess = spawn('docker', ['exec', dbName, 'psql', '-X', '-At', '-U', 'richer_fixture', '-d', 'richer_fixture', '-c', lockSql], { stdio: 'ignore' })
  const locks = () => Number(docker('exec', dbName, 'psql', '-X', '-At', '-U', 'richer_fixture', '-d', 'richer_fixture', '-c', "select count(*) from pg_locks where locktype='advisory'"))
  await until(() => locks() === 1)
  const baselineApp = inspect(appName).Id
  const badPath = path.join(root, 'failed-candidate.json')
  const bad = structuredClone(specification)
  bad.services.app.environment.RICHER_DATABASE_URL = environment.RICHER_DATABASE_URL.replace(':5432/', ':5433/')
  await writeFile(badPath, JSON.stringify(bad))
  docker('compose', '-p', project, '--env-file', envFile, '-f', badPath, 'up', '-d', '--no-deps', '--no-build', 'app')
  await until(() => !inspect(appName).State.Running)
  const failure = captureContainerFailure(project)
  assert.ok(failure.containers[0].errorCodes.includes('ECONNREFUSED'), JSON.stringify(failure))
  verifyPostgresRuntime(proof); assert.equal(locks(), 1)
  record.checks.push('failed-real-CMD-diagnosed-before-rollback')

  await writeFile(path.join(root, 'stoka.postgres.json'), JSON.stringify(proof))
  await writeFile(path.join(root, 'richer.postgres.json'), JSON.stringify(proof))
  const source = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
  const script = ['verify_postgres_runtime', 'start_preserved_app_container', 'restore_richer_container', 'restore_stoka_container'].map(name => fullFunction(source, name)).join('\n')
  const baseEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, release_root: repo,
    rollback_root: root, postgres_runtime_captured: '1', previous_active_release: previous,
    richer_project: project, richer_env_file: envFile, richer_container_switch_attempted: '1', richer_app_stopped: '1',
    previous_richer_running: '1', previous_richer_container: baselineApp, previous_richer_image: image, richer_stable_tag_mutated: '0',
  }
  execFileSync('bash', ['-c', `set -euo pipefail\n${script}\nrestore_richer_container`], { env: baseEnv, encoding: 'utf8', timeout: 60000 })
  await until(() => apiStatus('/api/health') === 200)
  assert.notEqual(inspect(appName).Id, baselineApp)
  verifyPostgresRuntime(proof); assert.equal(locks(), 1)
  record.checks.push('actual-full-richer-rollback', 'database-identity-network-logging-lock-preserved')
  // A failed Compose attempt may leave the original container intact.
  const intact = inspect(appName)
  docker('stop', appName)
  const failedBeforeReplace = spawnSync('docker', ['compose', '-p', project, '-f', path.join(root, 'absent.json'), 'up', '-d', '--no-deps', '--no-build', 'app'], { encoding: 'utf8' })
  assert.notEqual(failedBeforeReplace.status, 0)
  execFileSync('bash', ['-c', `set -euo pipefail\n${script}\nrestore_richer_container`], {
    encoding: 'utf8', timeout: 60000, env: { ...baseEnv, previous_richer_container: intact.Id },
  })
  await until(() => apiStatus('/api/health') === 200)
  assert.equal(inspect(appName).Id, intact.Id)
  assert.deepEqual(inspect(appName).Config.Env, intact.Config.Env)
  assert.deepEqual(inspect(appName).HostConfig.LogConfig, intact.HostConfig.LogConfig)
  record.checks.push('failed-compose-before-replacement-preserves-original-app')
  const stoppedApp = inspect(appName).Id
  docker('stop', appName)
  execFileSync('bash', ['-c', `set -euo pipefail\n${script}\nrestore_stoka_container`], { encoding: 'utf8', timeout: 60000, env: {
    ...baseEnv, stoka_stable_tag_mutated: '0', stoka_container_switch_attempted: '0', stoka_app_stopped: '1',
    stoka_retirement_app_stopped: '0', previous_stoka_container: stoppedApp, previous_stoka_image: image, stoka_project: project,
  } })
  await until(() => apiStatus('/api/health') === 200)
  assert.equal(inspect(appName).Id, stoppedApp)
  verifyPostgresRuntime(proof); assert.equal(locks(), 1)
  record.checks.push('stopped-only-rollback-starts-exact-container')
  record.databaseAfter = verifyPostgresRuntime(proof).database

  // Quarantined containers must not remain discoverable as another replica.
  const old = inspect(dbName)
  const stale = `${project}-postgres-logging-rollback`
  const duplicateArgs = ['create', '--name', stale, '--network', 'none', '--label', owner]
  for (const key of ['com.docker.compose.project', 'com.docker.compose.service', 'com.docker.compose.container-number']) duplicateArgs.push('--label', `${key}=${old.Config.Labels[key]}`)
  docker(...duplicateArgs, '--mount', `type=volume,src=${project}_data,dst=/var/lib/postgresql/data`, 'postgres:16')
  assert.throws(() => capturePostgresRuntime(project), /including stopped containers/)
  assert.equal(inspect(dbName).Id, proof.database.id)
  assert.equal(inspect(dbName).State.StartedAt, proof.database.startedAt)
  assert.equal(inspect(stale).State.Running, false)
  assert.equal(locks(), 1)
  record.checks.push('stale-same-label-container-rejected-without-mutation')
  record.databaseBefore = proof.database
  t.diagnostic(JSON.stringify({ image, checks: record.checks }))
})
