import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { assertRuntimeConfig, backendArtifacts, captureBackend, verifyBackendEntries, rewriteBackendUnit } from './app-release-runtime.mjs'
import { appCleanupPlan, assertAppScope, atomicJson, parseReleaseResult } from './frontend-release-artifacts.mjs'

const commit = 'a'.repeat(40)
function fixture(t) {
  const temporary = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'trada-app-runtime-')))
  t.after(() => rmSync(temporary, { recursive: true, force: true }))
  const deployRoot = path.join(temporary, 'deploy')
  const root = path.join(deployRoot, 'releases', 'full-a')
  const unitDir = path.join(temporary, 'units')
  const save = (file, data) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, data) }
  save(path.join(root, '.trada-release.json'), JSON.stringify({ source: { commit, dirty: false } }))
  save(path.join(root, 'package.json'), '{}')
  save(path.join(root, 'package-lock.json'), '{"version":1}')
  save(path.join(root, 'backend/apps/expenses/package.json'), JSON.stringify({ dependencies: { '@trada/shared': 'file:../../../trada/foundation/shared' } }))
  save(path.join(root, 'backend/apps/expenses/dist-server/server/index.js'), 'export const version = 1')
  save(path.join(root, 'trada/foundation/shared/package.json'), '{}')
  save(path.join(root, 'trada/foundation/shared/dist/appManifest.js'), 'export const manifest = 1')
  const envFile = path.join(temporary, 'expenses.env')
  const sqlitePath = path.join(temporary, 'expenses.sqlite')
  const storageDir = path.join(temporary, 'expenses-files')
  save(path.join(unitDir, 'expenses.service'), `[Service]\nWorkingDirectory=${root}\nEnvironment=\"SQLITE_PATH=${sqlitePath}\"\nEnvironment=\"EXPENSES_STORAGE_DIR=${storageDir}\"\nEnvironmentFile=${envFile}\nExecStart=/usr/bin/npm --workspace ./backend/apps/expenses run start\nReadWritePaths=\"${path.dirname(sqlitePath)}\" \"${storageDir}\" /tmp\n`)
  const config = { unitDir, envFile, project: '', staticParent: '', imageName: '', sqlitePath, storageDir, backupDir: '' }
  const state = { cwd: root, active: 'active', dropins: '', env: 'fixture only', image: `sha256:${'b'.repeat(64)}`, imageCommit: commit, running: true }
  const run = (command, args) => {
    assert.equal(command, 'sudo')
    if (args[0] === 'cat') return state.env
    if (args[0] === 'systemctl') {
      const property = args.find((arg) => arg.startsWith('--property=')).slice(11)
      const properties = { FragmentPath: path.join(unitDir, 'expenses.service'), DropInPaths: state.dropins, WorkingDirectory: root, ActiveState: state.active, MainPID: '101' }
      return properties[property]
    }
    if (args[0] === 'readlink') return state.cwd
    if (args[0] === 'env' && args.includes('ps')) return 'a'.repeat(64)
    if (args[0] === 'env' && args.includes('config')) return '{"fixture":"compose"}'
    if (args[0] === 'docker' && args[1] === 'inspect') return JSON.stringify([{ State: { Running: state.running }, Image: state.image }])
    if (args[0] === 'docker' && args[1] === 'image') return JSON.stringify([{ Config: { Labels: { 'org.opencontainers.image.revision': state.imageCommit } } }])
    throw new Error(`Unexpected command ${command} ${args.join(' ')}`)
  }
  return { temporary, root, deployRoot, unitDir, config, state, run, save }
}

test('backend identity proves running cwd, unit, env, App bytes and shared runtime dependencies', (t) => {
  const f = fixture(t)
  const entry = captureBackend(f.root, 'expenses', commit, f.config, f.run)
  verifyBackendEntries({ expenses: entry }, f.deployRoot, f.run)
  f.state.cwd = path.join(f.root, 'old')
  assert.throws(() => verifyBackendEntries({ expenses: entry }, f.deployRoot, f.run), /process/)
  f.state.cwd = f.root
  f.state.env = 'changed fixture'
  assert.throws(() => verifyBackendEntries({ expenses: entry }, f.deployRoot, f.run), /drift/)
  f.state.env = 'fixture only'
  f.save(path.join(f.root, 'trada/foundation/shared/dist/appManifest.js'), 'changed shared runtime')
  assert.throws(() => verifyBackendEntries({ expenses: entry }, f.deployRoot, f.run), /drift/)
})

test('identity runtime dependencies are proven for Seal and Expenses and reject drift', (t) => {
  const f = fixture(t)
  for (const app of ['seal', 'expenses']) {
    f.save(path.join(f.root, `backend/apps/${app}/package.json`), JSON.stringify({ dependencies: {
      '@trada/feishu-identity': 'file:../../../packages/feishu-identity',
    } }))
    f.save(path.join(f.root, `backend/apps/${app}/dist-server/server/index.js`), 'export const app = true')
  }
  f.save(path.join(f.root, 'packages/feishu-identity/package.json'), '{"type":"module"}')
  for (const name of ['client', 'store', 'types']) {
    f.save(path.join(f.root, `packages/feishu-identity/dist/${name}.js`), `export const ${name} = true`)
  }
  for (const app of ['seal', 'expenses']) {
    const artifacts = backendArtifacts(f.root, app)
    assert.ok(artifacts['packages/feishu-identity/package.json'])
    for (const name of ['client', 'store', 'types']) assert.ok(artifacts[`packages/feishu-identity/dist/${name}.js`])
  }
  const entry = captureBackend(f.root, 'expenses', commit, f.config, f.run)
  verifyBackendEntries({ expenses: entry }, f.deployRoot, f.run)
  f.save(path.join(f.root, 'packages/feishu-identity/dist/client.js'), 'changed identity reader')
  assert.throws(() => verifyBackendEntries({ expenses: entry }, f.deployRoot, f.run), /drift/)
  f.save(path.join(f.root, 'backend/apps/expenses/package.json'), JSON.stringify({ dependencies: {
    '@trada/unapproved': 'file:../../../packages/unapproved',
  } }))
  assert.throws(() => backendArtifacts(f.root, 'expenses'), /outside approved packages/)
})

test('controller paths and the systemd data bindings must match the recorded runtime', (t) => {
  const f = fixture(t)
  assertRuntimeConfig('expenses', f.config, { ...f.config })
  assert.throws(
    () => assertRuntimeConfig('expenses', f.config, { ...f.config, sqlitePath: path.join(f.temporary, 'other.sqlite') }),
    /controller configuration drift/,
  )
  assert.throws(
    () => captureBackend(f.root, 'expenses', commit, { ...f.config, envFile: path.join(f.temporary, 'other.env') }, f.run),
    /systemd configuration/,
  )
  const legacy = Object.fromEntries(Object.entries(f.config).filter(([key]) => key !== 'sqlitePath'))
  assert.throws(() => assertRuntimeConfig('expenses', legacy, f.config), /Invalid backend runtime configuration/)
})

test('Folio backend identity binds trada-folio.service to its SQLite path and immutable release', (t) => {
  const f = fixture(t)
  f.save(path.join(f.root, 'backend/apps/folio/package.json'), JSON.stringify({ dependencies: { '@trada/shared': 'file:../../../trada/foundation/shared' } }))
  f.save(path.join(f.root, 'backend/apps/folio/dist-server/server/index.js'), 'export const folio = true')
  const sqlitePath = path.join(f.temporary, 'folio.sqlite')
  const storageDir = path.join(f.temporary, 'folio-data')
  const envFile = path.join(f.temporary, 'folio.env')
  const unit = path.join(f.unitDir, 'trada-folio.service')
  f.save(unit, `[Service]\nWorkingDirectory=${f.root}\nEnvironment="SQLITE_PATH=${sqlitePath}"\nEnvironmentFile=${envFile}\nExecStart=/usr/bin/npm --workspace ./backend/apps/folio run start\nReadWritePaths="${storageDir}" /tmp\n`)
  const config = { ...f.config, envFile, sqlitePath, storageDir }
  const run = (command, args) => {
    if (args[0] === 'systemctl') {
      assert.equal(args[2], 'trada-folio.service')
      if (args.includes('--property=FragmentPath')) return unit
    }
    return f.run(command, args)
  }
  const entry = captureBackend(f.root, 'folio', commit, config, run)
  assert.equal(typeof entry.envHash, 'string')
  verifyBackendEntries({ folio: entry }, f.deployRoot, run)
  assert.throws(() => assertRuntimeConfig('folio', config, { ...config, sqlitePath: f.config.sqlitePath }), /drift/)
})

test('Label backend identity binds its private env and SQLite path to trada-label.service', (t) => {
  const f = fixture(t)
  f.save(path.join(f.root, 'backend/apps/label/package.json'), JSON.stringify({ dependencies: { '@trada/shared': 'file:../../../trada/foundation/shared' } }))
  f.save(path.join(f.root, 'backend/apps/label/dist-server/server/index.js'), 'export const label = true')
  const sqlitePath = path.join(f.temporary, 'label-data', 'label.sqlite')
  const storageDir = path.dirname(sqlitePath)
  const envFile = path.join(f.temporary, 'label.env')
  const unit = path.join(f.unitDir, 'trada-label.service')
  f.save(unit, `[Service]\nWorkingDirectory=${f.root}\nEnvironment="SQLITE_PATH=${sqlitePath}"\nEnvironmentFile=${envFile}\nExecStart=/usr/bin/npm --workspace ./backend/apps/label run start\nReadWritePaths="${storageDir}" /tmp\n`)
  const config = { ...f.config, envFile, sqlitePath, storageDir }
  const run = (command, args) => {
    if (args[0] === 'systemctl') {
      assert.equal(args[2], 'trada-label.service')
      if (args.includes('--property=FragmentPath')) return unit
    }
    return f.run(command, args)
  }
  const entry = captureBackend(f.root, 'label', commit, config, run)
  verifyBackendEntries({ label: entry }, f.deployRoot, run)
  assert.throws(() => assertRuntimeConfig('label', config, { ...config, envFile: f.config.envFile }), /drift/)
})

test('ButterCheck backend identity binds the stateless trada-buttercheck unit without database paths', (t) => {
  const f = fixture(t)
  f.save(path.join(f.root, 'backend/apps/buttercheck/package.json'), JSON.stringify({ dependencies: { '@trada/shared': 'file:../../../trada/foundation/shared' } }))
  f.save(path.join(f.root, 'backend/apps/buttercheck/dist-server/server/index.js'), 'export const buttercheck = true')
  const unit = path.join(f.unitDir, 'trada-buttercheck.service')
  f.save(unit, `[Service]\nWorkingDirectory=${f.root}\nEnvironment=NODE_ENV=production\nEnvironment=HOST=127.0.0.1\nEnvironment=PORT=8798\nEnvironment=PLATFORM_AUTH_MODE=required\nEnvironment=PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176\nEnvironment=PLATFORM_SESSION_COOKIE_NAME=passauth_session\nEnvironment=BUTTERCHECK_MAX_MEMORY_MIB=256\nExecStart=/usr/bin/npm --workspace ./backend/apps/buttercheck run start\nReadWritePaths=/tmp\nMemoryMax=1024M\nMemorySwapMax=0\nLimitCORE=0\n`)
  const config = { unitDir: f.unitDir, envFile: '', project: '', staticParent: '', imageName: '', sqlitePath: '', storageDir: '', backupDir: '' }
  const run = (command, args) => {
    if (args[0] === 'systemctl') {
      assert.equal(args[2], 'trada-buttercheck.service')
      if (args.includes('--property=FragmentPath')) return unit
    }
    return f.run(command, args)
  }
  const entry = captureBackend(f.root, 'buttercheck', commit, config, run)
  assert.equal(entry.envHash, null)
  verifyBackendEntries({ buttercheck: entry }, f.deployRoot, run)
  assert.throws(() => assertRuntimeConfig('buttercheck', config, { ...config, sqlitePath: f.config.sqlitePath }), /stateless/)
})

test('reject inactive units, drop-ins, symlink artifacts and source identity mismatches', (t) => {
  const f = fixture(t)
  f.state.active = 'inactive'
  assert.throws(() => captureBackend(f.root, 'expenses', commit, f.config, f.run), /not active/)
  f.state.active = 'active'; f.state.dropins = '/unexpected.conf'
  assert.throws(() => captureBackend(f.root, 'expenses', commit, f.config, f.run), /topology/)
  f.state.dropins = ''
  assert.throws(() => captureBackend(f.root, 'expenses', 'b'.repeat(40), f.config, f.run), /identity/)
  symlinkSync('index.js', path.join(f.root, 'backend/apps/expenses/dist-server/server/alias.js'))
  assert.throws(() => backendArtifacts(f.root, 'expenses'), /symlink/)
})

test('container identity is the running immutable image with matching revision, not a mutable tag', (t) => {
  const f = fixture(t)
  const config = { ...f.config, project: 'stoka', staticParent: path.join(f.temporary, 'static'), imageName: 'stoka-app:latest', sqlitePath: '', storageDir: '', backupDir: '' }
  const entry = captureBackend(f.root, 'stoka', commit, config, f.run)
  verifyBackendEntries({ stoka: entry }, f.deployRoot, f.run)
  f.state.image = `sha256:${'c'.repeat(64)}`
  assert.throws(() => verifyBackendEntries({ stoka: entry }, f.deployRoot, f.run), /drift/)
  f.state.imageCommit = 'b'.repeat(40)
  assert.throws(() => captureBackend(f.root, 'stoka', commit, config, f.run), /commit/)
  f.state.running = false
  assert.throws(() => captureBackend(f.root, 'stoka', commit, config, f.run), /running/)
})

test('systemd rewrite preserves service policy, updates working directory, and upgrades legacy npm ExecStart to direct node', () => {
  const legacy = '[Service]\nWorkingDirectory=/releases/a\nEnvironmentFile=/private/config\nExecStart=/usr/bin/npm --workspace ./backend/apps/expenses run start\nRestart=always\n'
  const direct = '[Service]\nWorkingDirectory=/releases/a\nEnvironmentFile=/private/config\nExecStart=/usr/bin/node ./backend/apps/expenses/dist-server/server/index.js\nRestart=always\n'
  const expected = '[Service]\nWorkingDirectory=/releases/b\nEnvironmentFile=/private/config\nExecStart=/usr/bin/node ./backend/apps/expenses/dist-server/server/index.js\nRestart=always\n'
  assert.equal(rewriteBackendUnit(legacy, 'expenses', '/releases/a', '/releases/b'), expected)
  assert.equal(rewriteBackendUnit(direct, 'expenses', '/releases/a', '/releases/b'), expected)
  assert.throws(() => rewriteBackendUnit(`${direct}WorkingDirectory=/evil\n`, 'expenses', '/releases/a', '/releases/b'), /Unrecognized/)
  assert.throws(() => rewriteBackendUnit(direct, 'expenses', '/releases/a', '/releases/%n'), /Unsafe/)
  assert.throws(() => rewriteBackendUnit(direct, 'seal', '/releases/a', '/releases/b'), /Unrecognized/)
})

test('scope upper bound refuses full or multi-App release and result distinguishes front/back', () => {
  assertAppScope({ mode: 'app', apps: ['expenses'] }, 'expenses')
  assert.throws(() => assertAppScope({ mode: 'full', apps: [] }, 'expenses'), /refusing/)
  assert.throws(() => assertAppScope({ mode: 'app', apps: ['expenses', 'stoka'] }, 'expenses'), /refusing/)
  const line = `TRADA_DEPLOY_RESULT app - expenses ${commit}`
  assert.deepEqual(parseReleaseResult(line, commit), { mode: 'app', apps: ['expenses'], frontendApps: [], backendApps: ['expenses'] })
  assert.throws(() => parseReleaseResult(`${line}\n${line}`, commit), /ambiguous/)
  assert.throws(() => parseReleaseResult(`TRADA_DEPLOY_RESULT app - passauth ${commit}`, commit), /scope/)
  assert.throws(() => parseReleaseResult(line, 'b'.repeat(40)), /commit/)
})

test('cleanup retains full anchor and each active/rollback backend; deletes only owned obsolete releases', (t) => {
  const f = fixture(t)
  symlinkSync(f.root, path.join(f.deployRoot, 'current'))
  const releases = path.dirname(f.root)
  const make = (name, owned) => {
    const root = path.join(releases, name)
    mkdirSync(root)
    if (owned) atomicJson(path.join(root, '.trada-app-release.json'), { schemaVersion: 1, root, rollbackRoot: path.join(f.deployRoot, 'rollbacks', name), apps: ['expenses'] })
    return root
  }
  const active = make('app-c', true), rollback = make('app-b', true), obsolete = make('app-a', true)
  make('unknown', false)
  const plan = appCleanupPlan(f.deployRoot, { backends: { expenses: { root: active } }, backendRollbacks: { expenses: { root: rollback, rollbackRoot: path.join(f.deployRoot, 'rollbacks', 'app-c') } } })
  assert.deepEqual(plan.roots, [obsolete])
  assert.throws(() => appCleanupPlan(f.deployRoot, { backends: { expenses: { root: f.temporary } } }), /Unsafe/)
})

test('capability environment is independently bound to runtime identity', (t) => {
  const f = fixture(t)
  f.config.capabilityEnvFile = path.join(f.temporary, 'capabilities/internal.env')
  const unit = path.join(f.unitDir, 'expenses.service')
  f.save(unit, `[Service]\nWorkingDirectory=${f.root}\nEnvironment="SQLITE_PATH=${f.config.sqlitePath}"\nEnvironment="EXPENSES_STORAGE_DIR=${f.config.storageDir}"\nEnvironmentFile=${f.config.envFile}\nEnvironmentFile=${f.config.capabilityEnvFile}\nExecStart=/usr/bin/npm --workspace ./backend/apps/expenses run start\nReadWritePaths="${path.dirname(f.config.sqlitePath)}" "${f.config.storageDir}" /tmp\n`)
  let capabilityEnvironment = 'TRADA_INTERNAL_TOKEN=fixture-before'
  const run = (command, args) => args[0] === 'cat' && args.at(-1) === f.config.capabilityEnvFile ? capabilityEnvironment : f.run(command, args)
  const entry = captureBackend(f.root, 'expenses', commit, f.config, run)
  verifyBackendEntries({ expenses: entry }, f.deployRoot, run)
  capabilityEnvironment = 'TRADA_INTERNAL_TOKEN=fixture-after'
  assert.throws(() => verifyBackendEntries({ expenses: entry }, f.deployRoot, run), /identity|changed|drift|match/i)
})
