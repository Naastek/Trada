import { spawn } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { productionHead } from './deploy-production-fixtures.mjs'

export function runRemoteAsync(fixture, extraEnv = {}) {
  const child = spawn('bash', ['trada/tooling/scripts/ops/deploy-production-remote.sh', ...fixture.args], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PATH: `${fixture.bin}:${process.env.PATH ?? ''}`,
      TRADA_SYSTEMD_UNIT_DIR: fixture.units,
      TRADA_FOLIO_ENV_FILE: fixture.folioEnv,
      TRADA_LABEL_ENV_FILE: fixture.labelEnv,
      TRADA_PACTA_ENV_FILE: fixture.pactaEnv,
      TRADA_PACTA_DATA_DIR: path.join(fixture.root, 'pacta-data'),
      TRADA_PACTA_STORAGE_DIR: path.join(fixture.root, 'pacta-data/files'),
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
  return {
    web: await Promise.all(Object.values(fixture.web).map((directory) => readFile(path.join(directory, 'index.txt'), 'utf8'))),
    units: await Promise.all(['passauth', 'formdesk', 'seal', 'expenses', 'calculator', 'trada-folio'].map((service) => (
      readFile(path.join(fixture.units, `${service}.service`), 'utf8')
        .catch((error) => error?.code === 'ENOENT' ? null : Promise.reject(error))
    ))),
    env: await readFile(path.join(fixture.remoteRoot, 'backend/apps/stoka/.env'), 'utf8'),
    nginx: await readFile(fixture.nginx, 'utf8'),
    sealEnabled: (await readFile(path.join(fixture.state, 'enabled-seal'), 'utf8')).trim(),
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
