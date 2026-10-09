import assert from 'node:assert/strict'
import test from 'node:test'
import { captureContainerFailure, capturePostgresRuntime, verifyPostgresRuntime } from './container-runtime-proof.mjs'

function fixture() {
  const container = {
    Id: 'a'.repeat(64), Image: 'sha256:old-database',
    State: { Running: true, StartedAt: '2026-01-01', Health: { Status: 'healthy' }, ExitCode: 0, OOMKilled: false },
    RestartCount: 0, Config: { Env: ['POSTGRES_PASSWORD=do-not-export'] },
    Mounts: [{ Type: 'volume', Name: 'isolated-data', Source: '/test/data', Destination: '/var/lib/postgresql/data', RW: true }],
    HostConfig: { LogConfig: { Type: 'local', Config: { 'max-size': '10m', 'max-file': '3' } } },
    NetworkSettings: { Networks: { isolated: { NetworkID: 'network-1', IPAddress: '172.30.0.2', Aliases: ['postgres', 'fixture-postgres'] } } },
  }
  const state = { containers: [container], writers: [container.Id], logs: '' }
  const run = args => {
    if (args[0] === 'inspect') return JSON.stringify(state.containers)
    if (args[0] === 'logs') return state.logs
    if (args.includes('volume=isolated-data')) return state.writers.join('\n')
    if (args[0] === 'ps') return state.containers.map(c => c.Id).join('\n')
    throw new Error(`unexpected command ${args[0]}`)
  }
  return { state, container, run }
}

test('database proof preserves persistent network and logging without exporting env', () => {
  const { run } = fixture()
  const proof = capturePostgresRuntime('isolated', run)
  assert.equal(proof.database.logging.Type, 'local')
  assert.deepEqual(proof.database.networks.isolated.aliases, ['fixture-postgres', 'postgres'])
  assert.doesNotMatch(JSON.stringify(proof), /PASSWORD|do-not-export/)
  assert.deepEqual(verifyPostgresRuntime(proof, run), proof)
})

test('a renamed stopped PostgreSQL with the same Compose labels blocks before deployment', () => {
  const { state, container, run } = fixture()
  state.containers.push({ ...structuredClone(container), Id: 'b'.repeat(64), State: { Running: false } })
  assert.throws(() => capturePostgresRuntime('isolated', run), /including stopped containers/)
})

for (const [name, mutate] of [
  ['container replaced', c => { c.Id = 'b'.repeat(64) }],
  ['database restarted', c => { c.State.StartedAt = '2026-01-02' }],
  ['volume switched', c => { c.Mounts[0].Source = '/different/data' }],
  ['network replaced', c => { c.NetworkSettings.Networks.isolated.NetworkID = 'network-2' }],
  ['network address changed', c => { c.NetworkSettings.Networks.isolated.IPAddress = '172.30.0.3' }],
  ['logging rotation dropped', c => { c.HostConfig.LogConfig = { Type: 'json-file', Config: {} } }],
]) {
  test(`proof refuses ${name}`, () => {
    const { state, container, run } = fixture()
    const proof = capturePostgresRuntime('isolated', run)
    mutate(container)
    state.writers = [container.Id]
    assert.throws(() => verifyPostgresRuntime(proof, run), /changed/)
  })
}

test('detached network, missing alias, unhealthy DB and competing volume consumer are rejected', () => {
  for (const mutate of [
    ({ container }) => { container.NetworkSettings.Networks = {} },
    ({ container }) => { container.NetworkSettings.Networks.isolated.Aliases = ['old-name'] },
    ({ container }) => { container.State.Health.Status = 'unhealthy' },
    ({ state }) => { state.writers.push('second-database') },
  ]) {
    const f = fixture(); mutate(f)
    assert.throws(() => capturePostgresRuntime('isolated', f.run))
  }
})

test('failure diagnostics classify DNS failure without retaining raw SQL, URLs or secrets', () => {
  const { state, run } = fixture()
  state.logs = 'db:migrate:server\nError: getaddrinfo EAI_AGAIN postgres\npostgres://user:private-secret@postgres/db\nSELECT sensitive_business_data\nFOLIO_MANAGED_SOURCES_PATH 必须配置'
  const proof = captureContainerFailure('isolated', run)
  assert.deepEqual(proof.containers[0].errorCodes, ['EAI_AGAIN'])
  assert.deepEqual(proof.containers[0].startupMarkers, ['db:migrate:server'])
  assert.equal(proof.containers[0].runtimeConfigError, true)
  assert.doesNotMatch(JSON.stringify(proof), /private-secret|sensitive_business_data|POSTGRES_PASSWORD/)
})

test('remote log credentials are fingerprinted but never written into proofs or diagnostics', () => {
  const { container, run } = fixture()
  container.HostConfig.LogConfig = { Type: 'splunk', Config: { 'splunk-token': 'private-logging-secret', 'splunk-url': 'https://private-logging-host' } }
  const proof = capturePostgresRuntime('isolated', run)
  assert.doesNotMatch(JSON.stringify([proof, captureContainerFailure('isolated', run)]), /private-logging/)
  container.HostConfig.LogConfig.Config['splunk-token'] = 'changed-logging-secret'
  assert.throws(() => verifyPostgresRuntime(proof, run), /changed/)
})

test('diagnostics recognize real npm start markers and PostgreSQL authentication failures', () => {
  const { state, run } = fixture()
  state.logs = "> @trada/richer-api@0.1.0 start\n> node dist-server/server/index.js\nerror: authentication failed\ncode: '28P01'"
  const result = captureContainerFailure('isolated', run).containers[0]
  assert.deepEqual(result.postgresErrorCodes, ['28P01'])
  assert.deepEqual(result.startupMarkers, ['compiled-server-start'])
})
