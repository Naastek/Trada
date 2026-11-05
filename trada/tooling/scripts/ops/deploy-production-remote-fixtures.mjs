import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { createTradaMaintenanceNginx } from './create-trada-maintenance-nginx.mjs'
import { deployFixture, productionHead, executable } from './deploy-production-fixtures.mjs'

export function runRemoteAsync(fixture, extraEnv = {}) {
  const child = spawn('bash', ['trada/tooling/scripts/ops/deploy-production-remote.sh', ...fixture.args], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fixture.bin}:${process.env.PATH ?? ''}`,
      TRADA_SYSTEMD_UNIT_DIR: fixture.units,
      TRADA_FOLIO_ENV_FILE: fixture.folioEnv,
      TRADA_LABEL_ENV_FILE: fixture.labelEnv,
      TRADA_TEST_STATE: fixture.state,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const completion = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal, stderr, stdout }))
  })
  return { child, completion }
}

export async function waitForPath(pathname, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await stat(pathname)
      return
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Timed out waiting for fixture path: ${pathname}`)
}

export async function liveSnapshot(fixture) {
  const fapiaoruleUnit = await readFile(path.join(fixture.units, 'fapiaorule.service'), 'utf8')
    .catch((error) => error?.code === 'ENOENT' ? null : Promise.reject(error))
  const fapiaoruleActive = await readFile(path.join(fixture.state, 'active-fapiaorule'), 'utf8')
    .then(() => true)
    .catch((error) => error?.code === 'ENOENT' ? false : Promise.reject(error))
  const fapiaoruleStatic = await readFile(path.join(fixture.fapiaoruleWeb, 'index.txt'), 'utf8')
    .catch((error) => error?.code === 'ENOENT' ? null : Promise.reject(error))
  return {
    web: await Promise.all(Object.values(fixture.web).map((directory) => readFile(path.join(directory, 'index.txt'), 'utf8'))),
    units: await Promise.all(['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'trada-folio'].map((service) => (
      readFile(path.join(fixture.units, `${service}.service`), 'utf8')
        .catch((error) => error?.code === 'ENOENT' ? null : Promise.reject(error))
    ))),
    fapiaoruleUnit,
    fapiaoruleActive,
    fapiaoruleStatic,
    env: await readFile(path.join(fixture.remoteRoot, 'backend/apps/stoka/.env'), 'utf8'),
    nginx: await readFile(fixture.nginx, 'utf8'),
    sealEnabled: (await readFile(path.join(fixture.state, 'enabled-seal'), 'utf8')).trim(),
    fapiaoruleEnabled: await readFile(path.join(fixture.state, 'enabled-fapiaorule'), 'utf8')
      .then((value) => value.trim())
      .catch((error) => error?.code === 'ENOENT' ? 'not-found' : Promise.reject(error)),
    expensesEnabled: (await readFile(path.join(fixture.state, 'enabled-expenses'), 'utf8')).trim(),
    calculatorEnabled: await readFile(path.join(fixture.state, 'enabled-calculator'), 'utf8')
      .then((value) => value.trim())
      .catch((error) => error?.code === 'ENOENT' ? 'not-found' : Promise.reject(error)),
    folioEnabled: await readFile(path.join(fixture.state, 'enabled-trada-folio'), 'utf8')
      .then((value) => value.trim())
      .catch((error) => error?.code === 'ENOENT' ? 'not-found' : Promise.reject(error)),
    dockerImage: (await readFile(path.join(fixture.state, 'docker-image'), 'utf8')).trim(),
  }
}

// Only controller fixtures opt into the real cutover journal and fence functions.
// The injected installation trust root is private temporary storage, never /etc.
export async function readModelControllerFixture() {
  const fixture = await deployFixture()
  const incoming = path.join(fixture.remoteRoot, '.trada-deploy/incoming-test-release')
  const cutover = path.join(fixture.root, 'cutover')
  await writeFile(path.join(incoming, '.trada-folio-read-model'), '')
  await writeFile(path.join(incoming, '.trada-release.json'), JSON.stringify({ source: { commit: productionHead, dirty: false } }))
  // Runtime capture is stubbed by deployFixture; retain a real inventory for
  // the source-retention planner while its path/identity checks stay real.
  await writeFile(path.join(incoming, '.trada-backends.json'), JSON.stringify({ schemaVersion: 1,
    backends: { folio: { root: path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release') } } }))
  for (const envFile of [fixture.folioEnv, fixture.passauthEnv]) {
    const contents = (await readFile(envFile, 'utf8')).replace(/^TRADA_INTERNAL_TOKEN=.*\n?/gm, '')
    await writeFile(envFile, `${contents}\nTRADA_INTERNAL_TOKEN=${'a'.repeat(64)}\n`)
  }
  await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-trada-folio-unit\n')
  await writeFile(path.join(fixture.state, 'active-trada-folio'), 'active\n')
  await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
  const adapter = path.join(fixture.root, 'cutover-adapter.mjs')
  await writeFile(adapter, `
import { pathToFileURL } from 'node:url'
const [guard, command, ...args] = process.argv.slice(2)
const options = Object.fromEntries(Array.from({ length: args.length / 2 }, (_, i) => [args[i * 2].slice(2), args[i * 2 + 1]]))
const api = await import(pathToFileURL(guard).href)
const trust = { root: ${JSON.stringify(fixture.root)}, uid: process.getuid(), gid: process.getgid() }
if (command === 'secure-directory') api.secureDirectory(options.directory, trust)
else if (command === 'install-fence') api.installFence({ journal: options.journal, guard: options.guard, dropIn: options['drop-in'], runtimeEnv: options['runtime-env'], database: options.database, source: options.source }, trust)
else throw Error('Unexpected privileged fixture command')
`)
  // This is a simulated Linux controller. Darwin reports a 512-byte minimum;
  // the production helper's Linux PIPE_BUF and real SQL are exercised in CI.
  const realPython = spawnSync('which', ['python3'], { encoding: 'utf8' }).stdout.trim()
  const phaseAdapter = path.join(fixture.root, 'phase-adapter.py')
  await writeFile(phaseAdapter, `import sys, os, importlib.util
sys.dont_write_bytecode=True
helper=sys.argv.pop(1)
spec=importlib.util.spec_from_file_location('phase',helper)
phase=importlib.util.module_from_spec(spec);spec.loader.exec_module(phase)
if sys.platform == 'darwin': phase.os.fpathconf=lambda fd,key:4096
phase.main()
`)
  await executable(path.join(fixture.bin, 'python3'), `#!/usr/bin/env bash
if [[ "\${1:-}" == *stoka-projection-lock.py ]]; then exec ${JSON.stringify(realPython)} ${JSON.stringify(phaseAdapter)} "$@"; fi
exec ${JSON.stringify(realPython)} "$@"
`)
  await executable(path.join(fixture.bin, 'node-fixture'), await readFile(path.join(fixture.bin, 'node'), 'utf8'))
  await executable(path.join(fixture.bin, 'node'), `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  *folio-read-model-probe.mjs)
    if [[ "\${2:-}" == preflight ]]; then exec ${JSON.stringify(process.execPath)} "$@"; fi
    [[ "\${2:-}" == wait && "\${4:-}" == 180 && -e "$TRADA_TEST_STATE/projection-lock-phase" && -e "$TRADA_TEST_STATE/active-trada-folio" ]] || exit 95
    printf 'read-model:readiness\\n' >> "$TRADA_TEST_STATE/log"
    : > "$TRADA_TEST_STATE/read-model-ready-probed"
    [[ "\${TRADA_TEST_READ_MODEL_READY:-true}" == true ]] || exit 1
    printf '{"ready":true}\\n'; exit 0 ;;

  *folio-read-model-cutover.mjs|*/cutover/guard.mjs)
    printf 'read-model-guard:%s\\n' "$*" >> "$TRADA_TEST_STATE/log"
    case "\${2:-}" in
      secure-directory|install-fence) exec ${JSON.stringify(process.execPath)} ${JSON.stringify(adapter)} "$@" ;;
      *) exec ${JSON.stringify(process.execPath)} "$@" ;;
    esac ;;
  *folio-release-retention.mjs)
    exec ${JSON.stringify(process.execPath)} "$@" ;;
  -e)
    if [[ "$*" == *'Release retention:'* ]]; then exec ${JSON.stringify(process.execPath)} "$@"; fi ;;
  --input-type=module)
    if [[ "$*" == *createFeishuReadClient* ]]; then printf '%s\\n' '${'b'.repeat(64)}'; exit 0; fi
    if [[ "$*" == *readFileSync* || "$*" == *process.stdin* || "$*" == *RECOVERY_STATE* ]]; then exec ${JSON.stringify(process.execPath)} "$@"; fi ;;
esac
exec ${JSON.stringify(path.join(fixture.bin, 'node-fixture'))} "$@"
`)
  await executable(path.join(fixture.bin, 'curl-fixture'), await readFile(path.join(fixture.bin, 'curl'), 'utf8'))
  await executable(path.join(fixture.bin, 'curl'), `#!/usr/bin/env bash
set -euo pipefail
url="\${!#}"
if [[ "$url" == http://127.0.0.1:8797/internal/read-model/status ]]; then
  printf 'read-model:readiness\\n' >> "$TRADA_TEST_STATE/log"
  : > "$TRADA_TEST_STATE/read-model-ready-probed"
  printf '{"ready":%s}\\n' "\${TRADA_TEST_READ_MODEL_READY:-true}"
  exit 0
fi
if [[ "\${TRADA_TEST_READ_MODEL_BLOCK_AFTER_OPEN:-}" == 1 && -e "$TRADA_TEST_STATE/read-model-ready-probed" && ! -e "$TRADA_TEST_STATE/maintenance-active" ]]; then
  : > "$TRADA_TEST_STATE/read-model-traffic-open-blocked"
  trap 'exit 143' TERM
  sleep 30 & wait $!
fi
exec ${JSON.stringify(path.join(fixture.bin, 'curl-fixture'))} "$@"
`)
  return { ...fixture, cutover, readModelEnv: { TRADA_FOLIO_CUTOVER_DIR: cutover } }
}

export async function assertReadModelRecovery(fixture, { afterStart = false, afterOpen = false } = {}) {
  const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
  assert.equal(journal.phase, 'recovery-required')
  assert.equal(journal.sourceIdentity, 'b'.repeat(64))
  assert.equal(journal.commit, productionHead)
  assert.match(await readFile(fixture.nginx, 'utf8'), /TRADA_MAINTENANCE_GATE/)
  await assert.rejects(readFile(path.join(fixture.state, 'active-trada-folio')), /ENOENT/)
  const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
  const restarts = log.match(/systemctl:restart trada-folio\n/g) ?? []
  assert.equal(restarts.length, afterStart ? 1 : 0, log)
  assert.doesNotMatch(log, /systemctl:restart passauth formdesk seal expenses calculator trada-folio/)
  assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
  if (afterOpen) assert.ok(log.lastIndexOf('nginx-install:maintenance') > log.indexOf('nginx-install:final'), log)
  await readFile(path.join(journal.releasePath, '.trada-release.json'))
  await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release-quiesced/folio.sqlite'))
  const manifest = await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release-quiesced/backup-manifest.json'))
  assert.equal(journal.backupDigest, createHash('sha256').update(manifest).digest('hex'))
  await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'))
  assert.match(await readFile(path.join(fixture.units, 'trada-folio.service.d/90-read-model-fence.conf'), 'utf8'), /ExecStartPre=.*guard.mjs assert-start/)
}

export async function failedReadModelRecoveryFixture() {
  const fixture = await readModelControllerFixture()
  const incoming = path.join(fixture.remoteRoot, '.trada-deploy/incoming-test-release')
  const failedCommit = 'f'.repeat(40)
  const failedRelease = path.join(fixture.remoteRoot, '.trada-deploy/releases/failed-read-model')
  await mkdir(path.join(failedRelease, 'trada/tooling/scripts/ops'), { recursive: true })
  await writeFile(path.join(failedRelease, '.trada-release.json'), JSON.stringify({ source: { commit: failedCommit, dirty: false } }))
  await writeFile(path.join(failedRelease, '.trada-retained-backend-roots'), fixture.remoteRoot + '\n')
  const guard = await readFile(path.join(incoming, 'trada/tooling/scripts/ops/folio-read-model-cutover.mjs'))
  await writeFile(path.join(failedRelease, 'trada/tooling/scripts/ops/folio-read-model-cutover.mjs'), guard)
  await mkdir(fixture.cutover, { recursive: true })
  await writeFile(path.join(fixture.cutover, 'guard.mjs'), guard)
  await writeFile(path.join(fixture.cutover, 'runtime.env'), 'FOLIO_RUNTIME_MODE=read-model\n')
  await mkdir(path.join(fixture.units, 'trada-folio.service.d'), { recursive: true })
  await writeFile(path.join(fixture.units, 'trada-folio.service.d/90-read-model-fence.conf'), '[Service]\nExecStartPre=/usr/bin/node guard.mjs\n')
  await writeFile(path.join(fixture.cutover, 'pending.json'), JSON.stringify({
    schemaVersion: 1, phase: 'recovery-required', commit: failedCommit, releasePath: failedRelease,
    previousRelease: fixture.remoteRoot, sqlitePath: path.join(fixture.root, 'folio-data/folio.sqlite'),
    sourceIdentity: 'b'.repeat(64), backupDigest: 'c'.repeat(64),
    history: [{ phase: 'prepared' }, { phase: 'initializing' }, { phase: 'recovery-required' }],
  }))
  await writeFile(path.join(incoming, '.trada-folio-read-model-recovery'), failedCommit + '\n')
  for (const [source, live] of [
    ['frontend/apps/platform/dist', fixture.web.passauth], ['frontend/apps/platform/dist-selector', fixture.web.selector],
    ['frontend/apps/formdesk/dist', fixture.web.formdesk], ['frontend/apps/stoka/dist', fixture.web.stoka],
    ['frontend/apps/seal/dist', fixture.web.seal], ['frontend/apps/expenses/dist', fixture.web.expenses],
    ['frontend/apps/richer/dist', fixture.web.richer], ['frontend/apps/calculator/dist', fixture.web.calculator],
    ['frontend/apps/folio/dist', fixture.web.folio], ['frontend/apps/buttercheck/dist', fixture.web.buttercheck],
    ['frontend/apps/label/dist', fixture.web.label],
  ]) {
    await mkdir(path.join(failedRelease, source), { recursive: true })
    const bytes = await readFile(path.join(incoming, source, 'index.txt'))
    await writeFile(path.join(failedRelease, source, 'index.txt'), bytes)
    await writeFile(path.join(live, 'index.txt'), bytes)
  }
  const failedRollback = path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/failed-read-model')
  await mkdir(failedRollback, { recursive: true })
  for (const app of ['stoka', 'richer']) await writeFile(path.join(failedRollback, `${app}.postgres.json`), '{"fixture":true}\n')
  const normalNginx = 'server {\n  listen 443 ssl;\n  location /shared-service/ { proxy_pass http://shared; }\n  location /trada/ { proxy_pass http://trada; }\n}\n'
  await writeFile(fixture.nginx, createTradaMaintenanceNginx(normalNginx))
  await writeFile(path.join(incoming, 'docs/ops/nginx-trada-dual-app.conf'), normalNginx)
  await writeFile(path.join(fixture.state, 'maintenance-active'), '')
  for (const service of ['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'trada-buttercheck', 'trada-label']) {
    await writeFile(path.join(fixture.state, 'active-' + service), 'active\n')
  }
  await rm(path.join(fixture.state, 'active-trada-folio'))
  return { ...fixture, failedCommit, failedRelease, readModelEnv: { ...fixture.readModelEnv, TRADA_TEST_FAILED_RELEASE: failedRelease, TRADA_TEST_FAILED_COMMIT: failedCommit } }
}

export async function addPrebuiltControllerFixture(fixture) {
  const incoming = path.join(fixture.remoteRoot, '.trada-deploy/incoming-test-release')
  await mkdir(path.join(incoming, '.trada-images'))
  await writeFile(path.join(incoming, '.trada-images-request.json'), JSON.stringify({
    schemaVersion: 1, sourceCommit: productionHead, manifestSha256: 'a'.repeat(64),
  }))
  await writeFile(path.join(incoming, '.trada-images/manifest.json'), '{}')
  for (const app of ['stoka', 'richer']) await writeFile(path.join(incoming, '.trada-images', `${app}.image.tar.gz`), 'owned-transport')
  // Archive and daemon equivalence have separate real Python fixture tests.
  // This controller fixture isolates ordering, propagation and rollback gates.
  await writeFile(path.join(incoming, 'trada/tooling/scripts/ops/prebuilt-container-bundle.py'), `
import json, os, sys
from pathlib import Path
args=sys.argv[1:]
def get(name): return args[args.index(name)+1] if name in args else None
assert get('--commit') == '${productionHead}'
assert get('--manifest-sha256') == '${'a'.repeat(64)}'
app=get('--load-app') or get('--verify-app') or 'bundle'
phase='load' if get('--load-app') else 'verify'
with (Path(os.environ['TRADA_TEST_STATE'])/'log').open('a') as log: log.write('prebuilt:'+phase+':'+app+'\\n')
if get('--journal'): Path(get('--journal')).write_text('{}')
if os.environ.get('TRADA_TEST_PREBUILT_FAIL') == app and phase == 'load': raise SystemExit(85)
if get('--verify-app'): assert Path(get('--receipt')).is_file()
print(json.dumps({'verified':True}))
`)
}
