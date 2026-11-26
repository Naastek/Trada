import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { captureBackend } from './app-release-runtime.mjs'

const controller = fileURLToPath(new URL('./deploy-app-remote.sh', import.meta.url))
const artifacts = fileURLToPath(new URL('./frontend-release-artifacts.mjs', import.meta.url))
const runtime = fileURLToPath(new URL('./app-release-runtime.mjs', import.meta.url))
const appPlan = fileURLToPath(new URL('./app-release-plan.mjs', import.meta.url))
const appBuild = fileURLToPath(new URL('./app-release-build.mjs', import.meta.url))
const frontendPlan = fileURLToPath(new URL('./frontend-release-plan.mjs', import.meta.url))
const frontendBuild = fileURLToPath(new URL('./frontend-release-build.mjs', import.meta.url))
const commit = 'a'.repeat(40)
const candidateCommit = 'b'.repeat(40)
const nginxSource = 'server { location = /trada/stoka { return 200; } location /trada/stoka/ { return 200; } location = /trada/expenses { return 200; } location /trada/expenses/ { return 200; } location = /trada/calculator { return 200; } location /trada/calculator/ { return 200; } location /cogentia/ { return 200; } }\n'
const apps = ['formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator']

const hash = (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`
const packageJson = (name) => `${JSON.stringify({ name, version: '1.0.0', type: 'module', scripts: { build: 'true', 'build:workspace': 'true' } })}\n`

async function executable(filename, contents) {
  await writeFile(filename, contents)
  await chmod(filename, 0o755)
}

async function writeStatic(root, app, releaseCommit, label) {
  await mkdir(root, { recursive: true })
  await Promise.all([
    writeFile(path.join(root, 'index.html'), `<html>${label}</html>\n`),
    writeFile(path.join(root, 'main.js'), `${label}\n`),
    writeFile(path.join(root, 'release-metadata.json'), `${JSON.stringify({ source: { commit: releaseCommit, dirty: false }, app: { key: app } })}\n`),
  ])
}

function manifest() {
  return {
    schemaVersion: 1,
    apps: apps.map((key) => ({
      key,
      kind: 'business-app',
      runtimeEnabled: true,
      frontend: { workspace: `frontend/apps/${key}`, sourceRoots: ['src'] },
      backend: { workspace: `backend/apps/${key}`, sourceRoots: ['server'] },
    })),
  }
}

function inventory(releaseCommit) {
  return {
    schemaVersion: 1,
    commit: releaseCommit,
    files: { 'backend/apps/expenses/server/routes.ts': `100644:${releaseCommit}` },
    nginxHash: hash(nginxSource),
  }
}

async function writeRelease(root, releaseCommit) {
  await mkdir(path.join(root, 'trada', 'tooling', 'scripts', 'ops'), { recursive: true })
  await mkdir(path.join(root, 'trada', 'foundation', 'shared', 'src'), { recursive: true })
  await Promise.all([
    writeFile(path.join(root, '.trada-source.json'), `${JSON.stringify(inventory(releaseCommit))}\n`),
    writeFile(path.join(root, '.trada-release.json'), `${JSON.stringify({ source: { commit: releaseCommit, dirty: false } })}\n`),
    writeFile(path.join(root, 'package.json'), packageJson('trada-fixture')),
    writeFile(path.join(root, 'package-lock.json'), '{"lockfileVersion":3}\n'),
    writeFile(path.join(root, 'trada', 'foundation', 'shared', 'src', 'app-manifest.json'), `${JSON.stringify(manifest())}\n`),
    writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'verify-architecture.mjs'), "process.exit(0)\n"),
    writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', 'app-release-schema.mjs'), "process.exit(process.env.TRADA_TEST_SCHEMA_FAIL === '1' ? 1 : 0)\n"),
    readFile(artifacts).then((contents) => writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', 'frontend-release-artifacts.mjs'), contents)),
    readFile('trada/tooling/scripts/ops/tooling-release-state.mjs').then((contents) => writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', 'tooling-release-state.mjs'), contents)),
    ...['verify-candidate-source.mjs', 'folio-runtime-fence.mjs', 'folio-read-model-cutover.mjs', 'public-static-files.mjs'].map(file => readFile(path.join('trada/tooling/scripts/ops', file)).then(contents => writeFile(path.join(root, 'trada/tooling/scripts/ops', file), contents))),
    readFile(runtime).then((contents) => writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', 'app-release-runtime.mjs'), contents)),
    readFile('trada/tooling/scripts/verification-dependencies.mjs').then(contents=>writeFile(path.join(root,'trada/tooling/scripts/verification-dependencies.mjs'),contents)),
    readFile('trada/tooling/scripts/path-ownership.mjs').then(contents=>writeFile(path.join(root,'trada/tooling/scripts/path-ownership.mjs'),contents)),
    readFile('trada/tooling/scripts/ops/release-dependency-context.mjs').then(contents=>writeFile(path.join(root,'trada/tooling/scripts/ops/release-dependency-context.mjs'),contents)),
    readFile(appPlan).then((contents) => writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', 'app-release-plan.mjs'), contents)),
    readFile(frontendPlan).then((contents) => writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', 'frontend-release-plan.mjs'), contents)),
    readFile(frontendBuild).then((contents) => writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', 'frontend-release-build.mjs'), contents)),
    readFile('trada/tooling/scripts/ops/app-release-bundle.mjs').then(contents=>writeFile(path.join(root,'trada/tooling/scripts/ops/app-release-bundle.mjs'),contents)),
    readFile(new URL('./release-build-runner.mjs', import.meta.url)).then(contents => writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', 'release-build-runner.mjs'), contents)),
    readFile(appBuild).then((contents) => writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', 'app-release-build.mjs'), contents)),
    // The backup helper has dedicated coverage.  This substitute only gives the
    // controller a deterministic, non-production backup command boundary.
    writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', 'create-deploy-backups.mjs'), `
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
const [command, ...args] = process.argv.slice(2)
if (process.env.TRADA_TEST_BACKUP_FAIL === '1' && command === 'sqlite') process.exit(71)
if (command === 'sqlite') { const destination = args[args.indexOf('--destination') + 1]; mkdirSync(dirname(destination), { recursive: true }); writeFileSync(destination, 'sqlite backup\\n') }
if (command === 'app-manifest') { const directory = args[args.indexOf('--directory') + 1]; mkdirSync(directory, { recursive: true }); writeFileSync(directory + '/manifest.json', '{}\\n') }
`),
  ])
  for (const helper of ['create-app-maintenance-nginx.mjs', 'install-nginx-config.sh', 'verify-preserved-nginx-locations.mjs', 'trada-maintenance-page.mjs']) await writeFile(path.join(root, 'trada', 'tooling', 'scripts', 'ops', helper), await readFile(new URL(helper, import.meta.url)))
  for (const app of apps) {
    await mkdir(path.join(root, 'frontend', 'apps', app, 'src'), { recursive: true })
    await mkdir(path.join(root, 'backend', 'apps', app, 'server'), { recursive: true })
    await Promise.all([
      writeFile(path.join(root, 'frontend', 'apps', app, 'package.json'), packageJson(`@fixture/${app}-web`)),
      writeFile(path.join(root, 'backend', 'apps', app, 'package.json'), packageJson(`@fixture/${app}-api`)),
      writeFile(path.join(root, 'frontend', 'apps', app, 'src', 'App.tsx'), 'export {}\n'),
      writeFile(path.join(root, 'backend', 'apps', app, 'server', 'routes.ts'), 'export {}\n'),
    ])
  }
  for (const workspace of ['shared', 'contracts', 'backend-kit']) {
    const directory = path.join(root, 'trada', 'foundation', workspace)
    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, 'package.json'), packageJson(`@trada/${workspace}`))
  }
  for (const workspace of ['formdesk-domain', 'document-text', 'feishu-identity']) {
    const directory = path.join(root, 'packages', workspace)
    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, 'package.json'), packageJson(`@trada/${workspace}`))
  }
  await mkdir(path.join(root, 'trada', 'design-system'), { recursive: true })
  await writeFile(path.join(root, 'trada', 'design-system', 'package.json'), packageJson('@trada/ui'))
}

async function installMocks(bin) {
  await executable(path.join(bin, 'sudo'), '#!/usr/bin/env bash\nif [[ "${1:-}" == -u && "${2:-}" == www-data ]]; then shift 2; fi\nexec "$@"\n')
  await executable(path.join(bin, 'nginx'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'systemd-analyze'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'systemctl'), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$TRADA_TEST_SYSTEMCTL_LOG"
service="${'$'}{1:-}"
if [[ "$service" == show ]]; then
  name="${'$'}2"; property="${'$'}3"; root="${'$'}(sed -n 's/^WorkingDirectory=//p' "$TRADA_TEST_UNIT_DIR/${'$'}{name%.service}.service")"
  case "$property" in
    --property=FragmentPath) printf '%s\\n' "$TRADA_TEST_UNIT_DIR/${'$'}{name%.service}.service" ;;
    --property=DropInPaths) printf '\\n' ;;
    --property=WorkingDirectory) printf '%s\\n' "$root" ;;
    --property=ActiveState) printf 'active\\n' ;;
    --property=MainPID) printf '4242\\n' ;;
  esac
  exit 0
fi
case "$service" in
  stop|start) grep -q TRADA_APP_MAINTENANCE_GATE "$nginx_site" || exit 87; printf '%s:%s\\n' "$service" "$2" >> "$TRADA_TEST_SERVICE_EVENTS" ;;
esac
`)
  await executable(path.join(bin, 'readlink'), `#!/usr/bin/env bash
if [[ "${'$'}1" == -f && "${'$'}2" == /proc/*/cwd ]]; then sed -n 's/^WorkingDirectory=//p' "$TRADA_TEST_UNIT_DIR/expenses.service"; else exec /usr/bin/readlink "$@"; fi
`)
  await executable(path.join(bin, 'npm'), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$TRADA_TEST_NPM_LOG"
workspace=''
for ((index=1; index <= $#; index++)); do
  if [[ "${'$'}{!index}" == --workspace ]]; then next=$((index + 1)); workspace="${'$'}{!next}"; break; fi
done
case "$workspace" in
  ./backend/apps/*)
    app="${'$'}{workspace##*/}"; mkdir -p "$PWD/backend/apps/$app/dist-server/server"; printf 'candidate %s\\n' "$app" > "$PWD/backend/apps/$app/dist-server/server/index.js" ;;
  ./frontend/apps/*)
    app="${'$'}{workspace##*/}"; mkdir -p "$PWD/frontend/apps/$app/dist"; printf '<html>%s candidate</html>\\n' "$app" > "$PWD/frontend/apps/$app/dist/index.html"; printf '%s candidate\\n' "$app" > "$PWD/frontend/apps/$app/dist/main.js"; printf '{"source":{"commit":"%s","dirty":false},"app":{"key":"%s"}}\\n' "$TRADA_TEST_CANDIDATE_COMMIT" "$app" > "$PWD/frontend/apps/$app/dist/release-metadata.json" ;;
esac
`)
  await executable(path.join(bin, 'rsync'), `#!/usr/bin/env bash
set -euo pipefail
source="${'$'}{@: -2:1}"; destination="${'$'}{@: -1}"
mkdir -p "$destination"; cp -a "$source/." "$destination/"
`)
  await executable(path.join(bin, 'curl'), `#!/usr/bin/env bash
set -euo pipefail
url="${'$'}{!#}"; path_part="${'$'}{url#*/trada/}"; app="${'$'}{path_part%%/*}"; file="${'$'}{path_part#*/}"
case "$app" in expenses) root="$TRADA_TEST_EXPENSES_ROOT" ;; calculator) root="$TRADA_TEST_CALCULATOR_ROOT" ;; *) exit 94 ;; esac; cat "$root/$file"
`)
}

function systemdConfig(unitDir, envFile, root, app) {
  if(app==='stoka') return {unitDir,envFile,project:'stoka',staticParent:path.join(root,'stoka-static'),imageName:'fixture-stoka:live',sqlitePath:'',storageDir:'',backupDir:''}
  return { unitDir, capabilityEnvFile: ['expenses', 'calculator', 'folio', 'buttercheck', 'label'].includes(app) ? path.join(root, 'capabilities/internal.env') : '', envFile: app === 'calculator' ? '' : envFile, project: '', staticParent: '', imageName: '', sqlitePath: path.join(root, `${app}.sqlite`), storageDir: path.join(root, app === 'expenses' ? 'expenses-files' : `${app}-data`), backupDir: '' } }

async function createFixture({ backendApps = ['expenses'], frontendApps = [] } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'trada-app-remote-')))
  const bin = path.join(root, 'bin')
  const deployRoot = path.join(root, 'deploy')
  const releases = path.join(deployRoot, 'releases')
  const previous = path.join(releases, 'previous')
  const releaseRoot = path.join(releases, 'test-release')
  const rollbackRoot = path.join(deployRoot, 'rollbacks', 'test-release')
  const unitDir = path.join(root, 'units')
  const www = Object.fromEntries(apps.map((app) => [app, path.join(root, 'www', app)]))
  const events = path.join(root, 'events.log')
  const serviceEvents = path.join(root, 'service-events.log')
  const systemctlLog = path.join(root, 'systemctl.log')
  const npmLog = path.join(root, 'npm.log')
  const envFile = path.join(root, 'expenses.env')
  const capabilityEnvFile = path.join(root, 'capabilities/internal.env')
  await mkdir(path.dirname(capabilityEnvFile), { recursive: true })
  await writeFile(capabilityEnvFile, 'FIXTURE=1', { mode: 0o600 })
  await Promise.all([mkdir(bin, { recursive: true }), mkdir(rollbackRoot, { recursive: true }), mkdir(unitDir, { recursive: true }), writeFile(envFile, 'FIXTURE=1\n')])
  await installMocks(bin)
  await writeRelease(previous, commit)
  await writeRelease(releaseRoot, candidateCommit)
  await symlink(previous, path.join(deployRoot, 'current'))
  for (const app of apps) {
    await writeStatic(www[app], app, commit, `${app} baseline`)
    await writeStatic(path.join(previous, 'frontend', 'apps', app, 'dist'), app, commit, `${app} baseline`)
    await mkdir(path.join(previous, 'backend', 'apps', app, 'dist-server', 'server'), { recursive: true })
    await writeFile(path.join(previous, 'backend', 'apps', app, 'dist-server', 'server', 'index.js'), `baseline ${app}\n`)
    const config = systemdConfig(unitDir, envFile, root, app)
    const env = (app === 'calculator' ? '' : `EnvironmentFile=${['formdesk', 'seal'].includes(app) ? '-' : ''}${envFile}\n`) + (config.capabilityEnvFile ? `EnvironmentFile=${config.capabilityEnvFile}\n` : '')
    const storage = ['expenses', 'seal'].includes(app) ? `Environment="${app.toUpperCase()}_STORAGE_DIR=${config.storageDir}"\n` : ''
    const writable = ['formdesk', 'calculator'].includes(app) ? `"${config.storageDir}" /tmp` : `"${root}" "${config.storageDir}" /tmp`
    await writeFile(path.join(unitDir, `${app}.service`), `[Service]\nWorkingDirectory=${previous}\nExecStart=/usr/bin/npm --workspace ./backend/apps/${app} run start\nEnvironment="SQLITE_PATH=${config.sqlitePath}"\n${env}${storage}ReadWritePaths=${writable}\n`)
  }
  await executable(path.join(bin,'docker'), `#!${process.execPath}
const fs=require('node:fs'),p=require('node:path'),root=process.env.TRADA_TEST_CONTAINER_STATE,a=process.argv.slice(2),file=p.join(root,'tags.json');
const old='sha256:'+'1'.repeat(64),next='sha256:'+'2'.repeat(64),tags=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{};
fs.appendFileSync(p.join(root,'docker-events.log'),a.join(' ')+'\\n');
if(a[0]==='image'&&a[1]==='tag'){tags[a[3]]=tags[a[2]]||(a[2].startsWith('trada-stoka-candidate:')?next:a[2]);fs.writeFileSync(file,JSON.stringify(tags));}
else if(a[0]==='image'&&a[1]==='inspect'){console.log(JSON.stringify([{Config:{Labels:{'org.opencontainers.image.revision':a[2]===old?'${commit}':'${candidateCommit}'}}}]))}
else if(a[0]==='inspect'){console.log(JSON.stringify([{State:{Running:true},Image:fs.existsSync(p.join(root,'current-image'))?fs.readFileSync(p.join(root,'current-image'),'utf8'):old}]))}
else if(a.includes('ps'))console.log('a'.repeat(64));
else if(a.includes('config'))console.log('{}');
else if(a.includes('pg_dump'))console.log('-- PostgreSQL database dump');
else if(a.includes('up'))fs.writeFileSync(p.join(root,'current-image'),tags['fixture-stoka:live']||old);
`)
  const expectedBackends = {}
  for (const app of backendApps) {
    const config = systemdConfig(unitDir, envFile, root, app)
    expectedBackends[app] = captureBackend(previous, app, commit, config, app==='stoka' ? (command,args)=>execFileSync(command,args,{encoding:'utf8',env:{...process.env,PATH:bin+path.delimiter+process.env.PATH,TRADA_TEST_CONTAINER_STATE:root}}).trim() : (command, args) => {
      const joined = [command, ...args].join(' ')
      if (joined.includes(' cat -- ')) return 'FIXTURE=1'
      if (joined.includes('FragmentPath')) return path.join(unitDir, `${app}.service`)
      if (joined.includes('DropInPaths')) return ''
      if (joined.includes('WorkingDirectory')) return previous
      if (joined.includes('ActiveState')) return 'active'
      if (joined.includes('MainPID')) return '4242'
      if (joined.includes('readlink -f')) return previous
      throw new Error(`unexpected runtime command: ${joined}`)
    })
  }
  const plan = { mode: 'app', apps: [...new Set([...backendApps, ...frontendApps])], backendApps, frontendApps, runtimeCommit: commit, expectedBackends, expectedFrontendCommits: Object.fromEntries(frontendApps.map((app) => [app, commit])) }
  await writeFile(path.join(rollbackRoot, 'frontend-plan.json'), `${JSON.stringify(plan)}\n`)
  await writeFile(path.join(root, 'nginx.conf'), nginxSource)
  const harness = path.join(root, 'harness.sh')
  await executable(harness, `#!/usr/bin/env bash
set -euo pipefail
checkpoint() {
  printf '%s\\n' "$1" >> "$TRADA_TEST_EVENTS"
  [[ "${'$'}{TRADA_TEST_CHECKPOINT_FAIL:-}" != "$1" ]] || exit 44
  [[ "${'$'}{TRADA_TEST_CHECKPOINT_SIGNAL:-}" != "$1" ]] || kill -TERM "$$"
  [[ "${'$'}{TRADA_TEST_CHECKPOINT_SIGKILL:-}" != "$1" ]] || kill -KILL "$$"
}
wait_for_expenses_health() { printf 'health:%s\\n' "$1" >> "$TRADA_TEST_EVENTS"; [[ "${'$'}{TRADA_TEST_FAIL_HEALTH:-}" != "$1" ]]; }
wait_for_http_status() { printf 'health:%s\\n' "$1" >> "$TRADA_TEST_EVENTS"; [[ "${'$'}{TRADA_TEST_FAIL_HEALTH:-}" != "$1" ]]; }
terminate_stoka_guard_child() { :; }
release_stoka_deploy_locks() { :; }
acquire_stoka_deploy_locks() { fixture_stoka_lock_acquired=1; }
run_with_stoka_lock_watchdog() {
  [[ "${'$'}{fixture_stoka_lock_acquired:-0}" == 1 ]] || return 98
  "$@"
}
source "$TRADA_TEST_CONTROLLER"
try_app_release
`)
  const environment = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    TRADA_TEST_CONTROLLER: controller,
    TRADA_TEST_CONTAINER_STATE: root,
    stoka_lock_pid:'',stoka_env_file: envFile,stoka_project:'stoka',stoka_static_parent:path.join(root,'stoka-static'),stoka_stable_image:'fixture-stoka:live',
    TRADA_TEST_EVENTS: events,
    TRADA_TEST_NPM_LOG: npmLog,
    TRADA_TEST_SERVICE_EVENTS: serviceEvents,
    TRADA_TEST_SYSTEMCTL_LOG: systemctlLog,
    TRADA_TEST_UNIT_DIR: unitDir,
    TRADA_TEST_CANDIDATE_COMMIT: candidateCommit, TRADA_TEST_HEALTH_ONCE: path.join(root, 'health-failed-once'),
    release_root: releaseRoot,
    deploy_root: deployRoot,
    rollback_root: rollbackRoot,
    previous_active_release: previous,
    release_id: 'test-release',
    confirmed_release_head: candidateCommit,
    public_origin: 'https://fixture.invalid', remote_root: path.join(root, 'remote-root'),
    deployment_backups_root: path.join(deployRoot, 'backups'), deployment_backup_stage: path.join(deployRoot, 'backups', '.stage-test-release'), deployment_backup_root: path.join(deployRoot, 'backups', 'test-release'),
    capability_env_file: capabilityEnvFile,
    buttercheck_data_dir: path.join(root, 'buttercheck-data'), buttercheck_sqlite_path: path.join(root, 'buttercheck-data/buttercheck-permissions.sqlite'), buttercheck_web_root: path.join(root, 'buttercheck-web'),
    systemd_unit_dir: unitDir, nginx_site: path.join(root, 'nginx.conf'),
    formdesk_auth_bridge_env_file: envFile, seal_auth_bridge_env_file: envFile, expenses_env_file: envFile,
    formdesk_sqlite_path: path.join(root, 'formdesk.sqlite'), seal_sqlite_path: path.join(root, 'seal.sqlite'), expenses_sqlite_path: path.join(root, 'expenses.sqlite'), calculator_sqlite_path: path.join(root, 'calculator.sqlite'),
    folio_sqlite_path: path.join(root, 'folio.sqlite'),
    label_sqlite_path: path.join(root, 'label.sqlite'), label_env_file: envFile,
    passauth_data_dir: path.join(root, 'passauth-data'), formdesk_data_dir: path.join(root, 'formdesk-data'), seal_storage_dir: path.join(root, 'seal-data'), expenses_data_dir: path.join(root, 'expenses-data'), expenses_storage_dir: path.join(root, 'expenses-files'), richer_storage_dir: path.join(root, 'richer-data'), richer_backup_dir: path.join(root, 'richer-backups'), calculator_data_dir: path.join(root, 'calculator-data'),
    folio_data_dir: path.join(root, 'folio-data'), folio_web_root: path.join(root, 'folio-web'),
    label_data_dir: path.join(root, 'label-data'), label_web_root: path.join(root, 'label-web'),
    trada_selector_root: path.join(root, 'selector'),
    ...Object.fromEntries(apps.map((app) => [`${app}_web_root`, www[app]])),
    ...Object.fromEntries(apps.map((app) => [`TRADA_TEST_${app.toUpperCase()}_ROOT`, www[app]])),
  }
  return { root, deployRoot, releaseRoot, rollbackRoot, previous, unitDir, www, events, serviceEvents, environment, expectedBackends }
}

function run(fixture, overrides = {}) {
  return spawnSync('bash', [path.join(fixture.root, 'harness.sh')], { encoding: 'utf8', env: { ...fixture.environment, ...overrides } })
}

async function unitRoot(fixture, app) { return (await readFile(path.join(fixture.unitDir, `${app}.service`), 'utf8')).match(/^WorkingDirectory=(.*)$/m)[1] }
async function label(root) { return readFile(path.join(root, 'index.html'), 'utf8') }
async function contentsOrEmpty(file) { return readFile(file, 'utf8').catch(() => '') }

test('Expenses backend-only release keeps every frontend and unrelated service untouched', async () => {
  const fixture = await createFixture()
  try {
    const result = run(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, new RegExp(`TRADA_DEPLOY_RESULT app - expenses ${candidateCommit}`))
    assert.equal(await unitRoot(fixture, 'expenses'), fixture.releaseRoot)
    assert.equal(await unitRoot(fixture, 'calculator'), fixture.previous)
    assert.equal(await contentsOrEmpty(fixture.serviceEvents), 'stop:expenses\nstart:expenses\n')
    for (const app of apps) assert.match(await label(fixture.www[app]), new RegExp(`${app} baseline`))
    const state = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.equal(state.backends.expenses.commit, candidateCommit)
    assert.deepEqual(state.frontends, {})
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('Expenses frontend and backend release commits both surfaces together', async () => {
  const fixture = await createFixture({ frontendApps: ['expenses'] })
  try {
    const result = run(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(await unitRoot(fixture, 'expenses'), fixture.releaseRoot)
    assert.match(await label(fixture.www.expenses), /expenses candidate/)
    assert.match(await label(fixture.www.seal), /seal baseline/)
    const state = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.equal(state.backends.expenses.commit, candidateCommit)
    assert.equal(state.frontends.expenses.commit, candidateCommit)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('a second App health failure restores the complete selected backend batch', async () => {
  const fixture = await createFixture({ backendApps: ['expenses', 'calculator'], frontendApps: ['expenses', 'calculator'] })
  try {
    const result = run(fixture, { TRADA_TEST_FAIL_HEALTH: 'app-calculator' })
    assert.notEqual(result.status, 0, result.stderr)
    assert.equal(await unitRoot(fixture, 'expenses'), fixture.previous)
    assert.equal(await unitRoot(fixture, 'calculator'), fixture.previous)
    assert.match(await label(fixture.www.expenses), /expenses baseline/)
    assert.match(await label(fixture.www.calculator), /calculator baseline/)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
    await readFile(path.join(fixture.deployRoot, 'app-pending'))
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('a fault after App state persistence restores the prior overlay and old service', async () => {
  const fixture = await createFixture({ frontendApps: ['expenses'] })
  try {
    const prior = { schemaVersion: 2, runtimeCommit: commit, runtimeRelease: 'previous', inventory: inventory(commit), frontends: {}, backends: fixture.expectedBackends }
    await writeFile(path.join(fixture.deployRoot, 'frontend-source.json'), `${JSON.stringify(prior)}\n`)
    const result = run(fixture, { TRADA_TEST_CHECKPOINT_FAIL: 'app-after-state' })
    assert.equal(result.status, 44, result.stderr)
    assert.deepEqual(JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8')), prior)
    assert.equal(await unitRoot(fixture, 'expenses'), fixture.previous)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'app-pending')), /ENOENT/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('SIGTERM rolls back, while a hard interruption retains app-pending and blocks a retry', async () => {
  const terminated = await createFixture({ frontendApps: ['expenses'] })
  try {
    const result = run(terminated, { TRADA_TEST_CHECKPOINT_SIGNAL: 'app-backend-expenses' })
    assert.equal(result.status, 143, result.stderr)
    assert.equal(await unitRoot(terminated, 'expenses'), terminated.previous)
    await assert.rejects(readFile(path.join(terminated.deployRoot, 'app-pending')), /ENOENT/)
  } finally { await rm(terminated.root, { recursive: true, force: true }) }

  const killed = await createFixture({ frontendApps: ['expenses'] })
  try {
    const first = run(killed, { TRADA_TEST_CHECKPOINT_SIGKILL: 'app-backend-expenses' })
    assert.equal(first.signal, 'SIGKILL')
    assert.equal(await unitRoot(killed, 'expenses'), killed.releaseRoot)
    await readFile(path.join(killed.deployRoot, 'app-pending'))
    const retry = run(killed)
    assert.notEqual(retry.status, 0)
    await readFile(path.join(killed.deployRoot, 'app-pending'))
    assert.equal(await unitRoot(killed, 'expenses'), killed.releaseRoot)
  } finally { await rm(killed.root, { recursive: true, force: true }) }
})

test('a schema gate refusal blocks the App release before controller mutation', async () => {
  const fixture = await createFixture()
  try {
    const result = run(fixture, { TRADA_TEST_SCHEMA_FAIL: '1' })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /one human confirmation/)
    assert.equal(await unitRoot(fixture, 'expenses'), fixture.previous)
    assert.equal(await contentsOrEmpty(fixture.serviceEvents), '')
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'app-pending')), /ENOENT/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('a backup failure restores the selected old service and preserves existing state', async () => {
  const fixture = await createFixture({ frontendApps: ['expenses'] })
  try {
    const result = run(fixture, { TRADA_TEST_BACKUP_FAIL: '1' })
    assert.notEqual(result.status, 0)
    assert.equal(await unitRoot(fixture, 'expenses'), fixture.previous)
    assert.equal(await contentsOrEmpty(fixture.serviceEvents), 'stop:expenses\nstop:expenses\nstart:expenses\n')
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'app-pending')), /ENOENT/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('private SQLite or env target drift refuses an explicit App scope before stopping services', async () => {
  for (const key of ['expenses_sqlite_path', 'expenses_env_file', 'expenses_storage_dir']) {
    const fixture = await createFixture()
    try {
      await writeFile(path.join(fixture.releaseRoot, '.trada-app-scope'), 'expenses\n')
      const result = run(fixture, { [key]: path.join(fixture.root, `changed-${key}`) })
      assert.notEqual(result.status, 0)
      assert.match(result.stdout, /"mode":"blocked","apps":\["expenses"\],"reasons":\["app-runtime-configuration-review-required"\]/)
      assert.match(result.stderr, /configuration drift|configuration changed/)
      assert.equal(await contentsOrEmpty(fixture.serviceEvents), '')
      assert.equal(await readFile(fixture.environment.nginx_site, 'utf8'), nginxSource)
      await assert.rejects(readFile(path.join(fixture.deployRoot, 'app-pending')), /ENOENT/)
    } finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('Folio candidate unit is derived from trada-folio.service', async () => {
  const fixture = await createFixture()
  try {
    const plan = path.join(fixture.root, 'folio-plan.json')
    const output = path.join(fixture.root, 'folio.candidate.service')
    const unit = path.join(fixture.unitDir, 'trada-folio.service')
    await writeFile(unit, `[Service]\nWorkingDirectory=${fixture.previous}\nExecStart=/usr/bin/npm --workspace ./backend/apps/folio run start\n`)
    await writeFile(plan, `${JSON.stringify({ expectedBackends: { folio: { root: fixture.previous, config: { unitDir: fixture.unitDir } } } })}\n`)
    const result = spawnSync(process.execPath, [artifacts, 'backend-unit', plan, 'folio', fixture.releaseRoot, output], { encoding: 'utf8', env: fixture.environment })
    assert.equal(result.status, 0, result.stderr)
    assert.match(await readFile(output, 'utf8'), new RegExp(`WorkingDirectory=${fixture.releaseRoot}`))
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('a failure after reopening routes preserves the committed candidate and recovery journal', async () => {
  const fixture = await createFixture({ frontendApps: ['expenses'] })
  try {
    const result = run(fixture, { TRADA_TEST_CHECKPOINT_FAIL: 'app-maintenance-released' })
    assert.equal(result.status, 44, result.stderr)
    assert.equal(await unitRoot(fixture, 'expenses'), fixture.releaseRoot)
    assert.match(await label(fixture.www.expenses), /candidate/)
    assert.equal(JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'))).backends.expenses.commit, candidateCommit)
    assert.equal((await readFile(path.join(fixture.rollbackRoot, 'app-committed'), 'utf8')).trim(), candidateCommit)
    await readFile(path.join(fixture.deployRoot, 'app-pending'))
    assert.equal(await readFile(fixture.environment.nginx_site, 'utf8'), nginxSource)
    assert.equal(await contentsOrEmpty(fixture.serviceEvents), 'stop:expenses\nstart:expenses\n')
    assert.match(result.stderr, /No code rollback/)
    const inspection = spawnSync(process.execPath, [artifacts, 'inspect-app-pending', fixture.deployRoot], { encoding: 'utf8', env: fixture.environment })
    assert.equal(inspection.status, 0, inspection.stderr)
    assert.equal(JSON.parse(inspection.stdout).committed, true)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})


test('scoped prebuilt Stoka controller imports, rechecks receipt before switch, and never falls back on failure',async()=>{
 for(const failure of ['', 'load', 'verify']){
  const f=await createFixture({backendApps:['stoka']})
  try{
   await writeFile(path.join(f.releaseRoot,'.trada-app-scope'),'stoka')
   await mkdir(path.join(f.releaseRoot,'.trada-images'))
   await writeFile(path.join(f.releaseRoot,'.trada-images/stoka.image.tar.gz'),'fixture archive')
   await writeFile(path.join(f.releaseRoot,'.trada-images-request.json'),JSON.stringify({schemaVersion:1,sourceCommit:candidateCommit,manifestSha256:'f'.repeat(64)}))
   // The real Python validator has archive/daemon regressions. This boundary
   // fixture exercises the actual controller's request, ordering and rollback.
   await writeFile(path.join(f.releaseRoot,'trada/tooling/scripts/ops/prebuilt-container-bundle.py'),`import json,os,pathlib,sys
args=sys.argv[1:]
phase='load' if '--load-app' in args else 'verify'
root=pathlib.Path(os.environ['TRADA_TEST_CONTAINER_STATE'])
with (root/'prebuilt-events.log').open('a') as log: log.write(phase+'\\n')
assert args[args.index('--apps')+1]=='stoka'
if phase=='load':
 pathlib.Path(args[args.index('--journal')+1]).write_text('attempt')
else:
 assert not (pathlib.Path(args[args.index('--bundle')+1])/'stoka.image.tar.gz').exists()
 assert pathlib.Path(args[args.index('--receipt')+1]).read_text()
if os.environ.get('TRADA_TEST_PREBUILT_FAIL')==phase: sys.exit(81)
print(json.dumps({'verified':True}))
`)
   const result=run(f,{TRADA_TEST_PREBUILT_FAIL:failure})
   const docker=await contentsOrEmpty(path.join(f.root,'docker-events.log'))
   const events=await contentsOrEmpty(path.join(f.root,'prebuilt-events.log'))
   assert.doesNotMatch(docker,/^build /m)
   if(!failure){assert.equal(result.status,0,result.stderr);assert.equal(events,'load\nverify\n');assert.match(docker,/image tag trada-stoka-candidate:test-release fixture-stoka:live/)}
   if(failure){assert.notEqual(result.status,0);assert.doesNotMatch(docker,/image tag trada-stoka-candidate:test-release fixture-stoka:live/);assert.ok(await contentsOrEmpty(path.join(f.rollbackRoot,'stoka-prebuilt-attempt.json')))}
  }finally{await rm(f.root,{recursive:true,force:true})}
 }
})

test('one confirmed inline schema change proceeds and retains recovery state on failure', async () => {
  for (const fail of [false, true]) {
    const fixture=await createFixture()
    try {
      const identity=JSON.parse(await readFile(path.join(fixture.releaseRoot,'.trada-release.json'),'utf8'))
      await writeFile(path.join(fixture.releaseRoot,'.trada-confirm-risky-change'),identity.source.commit)
      const result=run(fixture,{TRADA_TEST_SCHEMA_FAIL:'1',...(fail ? {TRADA_TEST_FAIL_HEALTH:'app-expenses'} : {})})
      if (!fail) assert.equal(result.status,0,result.stderr)
      else {
        assert.notEqual(result.status,0)
        assert.match(result.stderr,/No automatic code or database rollback/)
        await readFile(path.join(fixture.deployRoot,'app-pending'))
        assert.equal(await unitRoot(fixture,'expenses'),fixture.releaseRoot)
      }
    } finally { await rm(fixture.root,{recursive:true,force:true}) }
  }
})

// 完整入口仍会生成按应用差异计划；该计划不能把完整发布降回局部发布。
test('explicit full release bypasses app mutation even when its source plan is app', async () => {
  const f = await createFixture()
  try {
    await writeFile(path.join(f.releaseRoot, '.trada-force-full'), '')
    const result = run(f)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(await contentsOrEmpty(f.events), '')
    assert.equal(await contentsOrEmpty(f.npmLog), '')
    assert.equal(await contentsOrEmpty(f.serviceEvents), '')
    assert.equal(await unitRoot(f, 'expenses'), f.previous)
  } finally { await rm(f.root, { recursive: true, force: true }) }
})

test('App release with frontend carries previous hashed assets into live and records retainedAssets in overlay state', async () => {
  const fixture = await createFixture({ frontendApps: ['expenses'] })
  try {
    for (const dir of [fixture.www.expenses, path.join(fixture.previous, 'frontend', 'apps', 'expenses', 'dist')]) {
      await mkdir(path.join(dir, 'assets'), { recursive: true })
      await writeFile(path.join(dir, 'assets', 'chunk-aaaa1111.js'), 'old expenses chunk\n')
      await writeFile(path.join(dir, 'assets', 'favicon.svg'), '<svg>old</svg>\n')
    }
    const result = run(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(await readFile(path.join(fixture.www.expenses, 'assets', 'chunk-aaaa1111.js'), 'utf8'), 'old expenses chunk\n')
    await assert.rejects(readFile(path.join(fixture.www.expenses, 'assets', 'favicon.svg')), /ENOENT/)
    const state = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.deepEqual(state.frontends.expenses.retainedAssets, ['assets/chunk-aaaa1111.js'])
    assert.ok(state.frontends.expenses.artifacts['assets/chunk-aaaa1111.js'])
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})
