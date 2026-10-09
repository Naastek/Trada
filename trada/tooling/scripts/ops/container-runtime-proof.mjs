import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const docker = (args) => {
  const result = spawnSync('docker', args, {
    encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error || result.status !== 0) {
    const error = new Error(`Docker ${args[0]} failed (${result.status ?? 'unavailable'})`)
    if (args[0] === 'logs') Object.assign(error, { stdout: result.stdout, stderr: result.stderr })
    throw error
  }
  return args[0] === 'logs' ? `${result.stdout}\n${result.stderr}` : result.stdout
}

function containers(project, service, run) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) throw new Error('Invalid Compose project')
  const ids = run(['ps', '-aq', '--filter', `label=com.docker.compose.project=${project}`,
    '--filter', `label=com.docker.compose.service=${service}`]).trim().split(/\s+/).filter(Boolean)
  return ids.length ? JSON.parse(run(['inspect', ...ids])) : []
}

function identity(container) {
  const logging = container.HostConfig.LogConfig
  const options = Object.fromEntries(Object.entries(logging.Config ?? {}).sort())
  const safeOptions = new Set(['max-size', 'max-file', 'compress', 'mode', 'max-buffer-size'])
  return {
    id: container.Id, image: container.Image, startedAt: container.State.StartedAt,
    mounts: container.Mounts.map(({ Type, Name, Source, Destination, RW }) => ({
      type: Type, name: Name ?? null, source: Source, destination: Destination, writable: RW,
    })).sort((a, b) => a.destination.localeCompare(b.destination)),
    networks: Object.fromEntries(Object.entries(container.NetworkSettings.Networks).sort().map(([name, network]) => [name, {
      id: network.NetworkID, address: network.IPAddress, aliases: [...(network.Aliases ?? [])].sort(),
    }])),
    logging: {
      Type: logging.Type,
      Config: Object.fromEntries(Object.entries(options).filter(([key]) => safeOptions.has(key))),
      sha256: createHash('sha256').update(JSON.stringify([logging.Type, options])).digest('hex'),
    },
  }
}

/** Ordinary application releases must never reconcile or replace PostgreSQL. */
export function capturePostgresRuntime(project, run = docker) {
  const matches = containers(project, 'postgres', run)
  // Renaming a stopped container does not remove its Compose service labels.
  // Reject ambiguous identity before maintenance, including stopped duplicates.
  if (matches.length !== 1) throw new Error(`${project}: expected one PostgreSQL container, including stopped containers; provision or reconcile database identity separately`)
  const database = matches[0]
  if (!database.State.Running || database.State.Health?.Status !== 'healthy') {
    throw new Error(`${project}: PostgreSQL must already be running and healthy`)
  }
  const proof = identity(database)
  const data = proof.mounts.filter(mount => mount.destination === '/var/lib/postgresql/data')
  if (data.length !== 1 || data[0].type !== 'volume' || !data[0].name) throw new Error(`${project}: PostgreSQL named data volume is required`)
  if (!Object.values(proof.networks).some(network => network.address && network.aliases.includes('postgres'))) {
    throw new Error(`${project}: PostgreSQL network alias is missing`)
  }
  const writers = run(['ps', '-q', '--filter', `volume=${data[0].name}`]).trim().split(/\s+/).filter(Boolean)
  if (writers.length !== 1 || !database.Id.startsWith(writers[0])) throw new Error(`${project}: PostgreSQL data volume has an unexpected running consumer`)
  return { schemaVersion: 1, project, database: proof }
}

export function verifyPostgresRuntime(expected, run = docker) {
  const actual = capturePostgresRuntime(expected.project, run)
  if (!isDeepStrictEqual(expected, actual)) throw new Error(`${expected.project}: PostgreSQL identity, volume, network or logging changed; keep maintenance and reconcile before reopening traffic`)
  return actual
}

/** Preserve failure classification without exporting raw logs, env or business data. */
export function captureContainerFailure(project, run = docker) {
  return { schemaVersion: 1, project, containers: containers(project, 'app', run).map(container => {
    let logs = ''
    try { logs = run(['logs', '--tail', '100', container.Id]) } catch (error) {
      logs = `${error.stdout ?? ''}\n${error.stderr ?? ''}`
    }
    const codes = [...new Set(logs.match(/\b(?:EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_DLOPEN_FAILED)\b/g) ?? [])]
    const phases = ['db:migrate:server', 'npm run start', 'listening on'].filter(marker => logs.includes(marker))
    if (/>\s+(?:@trada\/richer-api@\S+\s+start|node dist-server\/server\/index\.js)/.test(logs)) phases.push('compiled-server-start')
    const postgresCodes = [...new Set(logs.match(/\b(?:28P01|28000|42501|42P01|42703|23505|53300|57P01|55P03|57014)\b/g) ?? [])]
    return {
      ...identity(container), exitCode: container.State.ExitCode,
      running: container.State.Running, oomKilled: container.State.OOMKilled,
      restartCount: container.RestartCount, health: container.State.Health?.Status ?? null,
      errorCodes: codes, postgresErrorCodes: postgresCodes, startupMarkers: phases,
      runtimeConfigError: /(?:RICHER_|FOLIO_|QWEN_|PLATFORM_|TRADA_)[A-Z_]+.*(?:必须|无效|不能为空|required|invalid)/.test(logs),
    }
  }) }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    const [command, subject, output, ...extra] = process.argv.slice(2)
    if (extra.length || !subject || !['capture', 'verify', 'diagnose'].includes(command) || (command !== 'verify' && !output) || (command === 'verify' && output)) {
      throw new Error('Usage: container-runtime-proof.mjs capture|diagnose <project> <output> | verify <proof>')
    }
    if (command === 'verify') verifyPostgresRuntime(JSON.parse(readFileSync(subject, 'utf8')))
    else writeFileSync(output, `${JSON.stringify(command === 'capture' ? capturePostgresRuntime(subject) : captureContainerFailure(subject), null, 2)}\n`, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
