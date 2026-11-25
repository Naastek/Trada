import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

const root = fileURLToPath(new URL('../../', import.meta.url))
const override = path.join(root, 'docs/ops/postgres-logging.override.yml')
const expected = { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } }
const controller = readFileSync(path.join(root, 'trada/tooling/scripts/ops/deploy-production-remote.sh'), 'utf8')
const appController = readFileSync(path.join(root, 'trada/tooling/scripts/ops/deploy-app-remote.sh'), 'utf8')

function fixture(fn) {
  const temp = mkdtempSync(path.join(tmpdir(), 'trada-logging-'))
  try {
    const envFile = path.join(temp, 'empty.env')
    writeFileSync(envFile, '')
    const env = { PATH: process.env.PATH, HOME: temp }
    // Homebrew discovers Compose through user config; expose only its executable,
    // not the user's Docker credentials/config, to this hermetic fixture.
    const plugin = spawnSync('sh', ['-c', 'command -v docker-compose'], { encoding: 'utf8' })
    if (plugin.status === 0) {
      const plugins = path.join(temp, '.docker/cli-plugins')
      mkdirSync(plugins, { recursive: true })
      symlinkSync(plugin.stdout.trim(), path.join(plugins, 'docker-compose'))
    }
    for (const app of ['stoka', 'richer']) {
      const text = readFileSync(path.join(root, `backend/apps/${app}/docker-compose.yml`), 'utf8')
      for (const match of text.matchAll(/\$\{([A-Z_]+):\?/g)) env[match[1]] = `fixture-only-${match[1]}`
      const oldFile = path.join(temp, `backend/apps/${app}/docker-compose.yml`)
      mkdirSync(path.dirname(oldFile), { recursive: true })
      writeFileSync(oldFile, text.replace(/    logging:\n      driver: json-file\n      options:\n        max-size: "10m"\n        max-file: "3"\n/, ''))
    }
    Object.assign(env, { STOKA_STATIC_PARENT: temp, RICHER_STORAGE_DIR: temp, RICHER_BACKUP_DIR: temp, PLATFORM_AUTH_MODE: 'required' })
    fn({ temp, envFile, env })
  } finally { rmSync(temp, { recursive: true, force: true }) }
}

function run(command, args, env) {
  const result = spawnSync(command, args, { cwd: root, env, encoding: 'utf8', timeout: 30_000 })
  assert.equal(result.status, 0, result.stderr || String(result.error))
  return JSON.parse(result.stdout)
}

function compose(file, context, merge = false) {
  return run('docker', ['compose', '-p', 'trada-logging-fixture', '--env-file', context.envFile, '-f', file,
    ...(merge ? ['-f', override] : []), 'config', '--format', 'json'], context.env)
}

test('richer: base and historical rollback merge retain logging and database identity', () => fixture(context => {
  const current = compose(path.join(root, 'backend/apps/richer/docker-compose.yml'), context)
  const legacyPath = path.join(context.temp, 'backend/apps/richer/docker-compose.yml')
  const legacy = compose(legacyPath, context)
  const merged = compose(legacyPath, context, true)
  assert.equal(legacy.services.postgres.logging, undefined)
  assert.deepEqual(current.services.postgres.logging, expected)
  assert.deepEqual(merged.services.postgres.logging, expected)
  const { logging, ...withoutLogging } = merged.services.postgres
  assert.deepEqual(withoutLogging, legacy.services.postgres)
  assert.deepEqual(merged.volumes, legacy.volumes)
  assert.deepEqual(merged.services.app, legacy.services.app)
}))

test('stoka: Core PG compose has no dedicated postgres container and validates cleanly without logging override', () => fixture(context => {
  const current = compose(path.join(root, 'backend/apps/stoka/docker-compose.yml'), context)
  assert.equal(current.services.postgres, undefined)
  assert.ok(current.services.app)
}))

const shellContext = `set -euo pipefail
sudo() { command "$@"; }
run_with_stoka_lock_watchdog() { "$@"; }
release_root="$FIXTURE_ROOT"
previous_active_release="$FIXTURE_OLD_ROOT"
stoka_static_parent="$FIXTURE_OLD_ROOT"
stoka_project=stoka
richer_project=richer
stoka_env_file="$FIXTURE_ENV_FILE"
richer_env_file="$FIXTURE_ENV_FILE"
previous_richer_image=richer-fixture:old
richer_stable_image=richer-fixture:current
`

const upCommands = controller.replace(/\\\n\s*/g, ' ').split('\n')
  .filter(line => line.includes('docker compose') && line.includes(' up -d'))

test('all full-deploy and rollback up commands actually merge the current logging policy', () => fixture(context => {
  assert.equal(upCommands.length, 2)
  for (const command of upCommands) {
    assert.match(command, /-f "\$release_root\/docs\/ops\/postgres-logging.override.yml"/)
    const prefix = command.slice(0, command.indexOf(' up -d'))
    const result = run('bash', ['-c', shellContext + prefix + ' config --format json'], {
      ...context.env, FIXTURE_ROOT: root, FIXTURE_OLD_ROOT: context.temp, FIXTURE_ENV_FILE: context.envFile,
    })
    assert.deepEqual(result.services.postgres.logging, expected)
  }
}))

test('scoped app compose uses current policy for Core PG and omits override for postgres-less Stoka', () => fixture(context => {
  const functionSource = appController.match(/^app_compose\(\) \{[\s\S]*?^\}/m)?.[0]
  assert.ok(functionSource)
  const richerResult = run('bash', ['-c', shellContext + functionSource + '\napp_compose richer "$previous_active_release" fixture:old config --format json'], {
    ...context.env, FIXTURE_ROOT: root, FIXTURE_OLD_ROOT: context.temp, FIXTURE_ENV_FILE: context.envFile,
  })
  assert.deepEqual(richerResult.services.postgres.logging, expected)
  const stokaResult = run('bash', ['-c', shellContext + functionSource + '\napp_compose stoka "$previous_active_release" fixture:old config --format json'], {
    ...context.env, FIXTURE_ROOT: root, FIXTURE_OLD_ROOT: context.temp, FIXTURE_ENV_FILE: context.envFile,
  })
  assert.equal(stokaResult.services.postgres, undefined)
  assert.ok(stokaResult.services.app)
}))

test('Richer restore command merges logging before any restoration is attempted', () => fixture(context => {
  const restore = readFileSync(path.join(root, 'backend/apps/richer/scripts/restore-production.sh'), 'utf8')
  const array = restore.match(/^compose=\(.*\)$/m)?.[0]
  assert.ok(array)
  assert.match(array, /postgres-logging.override.yml/)
  const result = run('bash', ['-c', shellContext + '\napp_root="$FIXTURE_ROOT/backend/apps/richer"\nenv_file="$FIXTURE_ENV_FILE"\ncompose_project=richer\n' + array + '\n"${compose[@]}" config --format json'], {
    ...context.env, FIXTURE_ROOT: root, FIXTURE_OLD_ROOT: context.temp, FIXTURE_ENV_FILE: context.envFile,
  })
  assert.deepEqual(result.services.postgres.logging, expected)
}))

test('missing override refuses configuration instead of silently removing limits', () => fixture(context => {
  const missing = path.join(context.temp, 'missing-logging.override.yml')
  const result = spawnSync('docker', ['compose', '-p', 'trada-logging-fixture', '--env-file', context.envFile,
    '-f', path.join(root, 'backend/apps/stoka/docker-compose.yml'), '-f', missing, 'config', '--format', 'json'],
  { cwd: root, env: context.env, encoding: 'utf8', timeout: 30_000 })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /missing-logging.override.yml/)
}))
