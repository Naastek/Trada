import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const controller = fileURLToPath(new URL('./deploy-frontend-remote.sh', import.meta.url))
const artifacts = fileURLToPath(new URL('./frontend-release-artifacts.mjs', import.meta.url))
const planner = fileURLToPath(new URL('./frontend-release-plan.mjs', import.meta.url))
const frontendApps = ['passauth', 'formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label']
const runtimeCommit = 'a'.repeat(40)

function sourceInventory(commit, files, nginxHash) {
  return {
    schemaVersion: 1,
    commit,
    files,
    nginxHash,
  }
}

function sourceFile(app, revision) {
  const workspace = app === 'passauth' ? 'platform' : app
  return { [`frontend/apps/${workspace}/src/App.tsx`]: `100644:${revision.repeat(40)}` }
}

function sourceFiles(apps, revision) {
  return Object.assign({}, ...apps.map((app) => sourceFile(app, revision)))
}

function sharedUiSource(revision) {
  return { 'trada/design-system/src/styles/foundation.css': `100644:${revision.repeat(40)}` }
}

function manifest() {
  return {
    schemaVersion: 1,
    apps: [
      { key: 'passauth', kind: 'platform-host', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/platform', sourceRoots: ['src', 'static'] }, backend: { workspace: 'backend/apps/platform', sourceRoots: ['server'] } },
      ...frontendApps.filter((key) => key !== 'passauth').map((key) => ({ key, kind: 'business-app', runtimeEnabled: true, frontend: { workspace: `frontend/apps/${key}`, sourceRoots: ['src'] }, backend: { workspace: `backend/apps/${key}`, sourceRoots: ['server'] } })),
    ],
  }
}

async function executable(filename, contents) {
  await writeFile(filename, contents)
  await chmod(filename, 0o755)
}

async function writeStatic(root, app, commit, label) {
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'index.html'), `<html>${label}</html>\n`)
  await writeFile(path.join(root, 'main.js'), `${label}\n`)
  await writeFile(path.join(root, 'release-metadata.json'), `${JSON.stringify({
    source: { commit, dirty: false },
    app: { key: app },
  })}\n`)
}

async function writeRelease(releaseRoot, inventory) {
  await mkdir(path.join(releaseRoot, 'trada', 'tooling', 'scripts', 'ops'), { recursive: true })
  await mkdir(path.join(releaseRoot, 'trada', 'foundation', 'shared', 'src'), { recursive: true })
  const designSystem = path.join(releaseRoot, 'trada/design-system')
  await mkdir(designSystem, { recursive: true })
  await Promise.all([
    writeFile(path.join(designSystem, 'package.json'), JSON.stringify({
      name: '@trada/ui', scripts: { build: 'fixture-build' },
    })),
    ...manifest().apps.map(async app => {
      const workspace = path.join(releaseRoot, app.frontend.workspace)
      await mkdir(workspace, { recursive: true })
      await writeFile(path.join(workspace, 'package.json'), JSON.stringify({
        name: `fixture-${app.key}`,
        dependencies: { '@trada/ui': `file:${path.relative(workspace, designSystem)}` },
      }))
    }),
    readFile('trada/tooling/scripts/verification-dependencies.mjs').then(contents=>writeFile(path.join(releaseRoot,'trada/tooling/scripts/verification-dependencies.mjs'),contents)),
    readFile('trada/tooling/scripts/path-ownership.mjs').then((contents) => writeFile(path.join(releaseRoot, 'trada/tooling/scripts/path-ownership.mjs'), contents)),
    ...['app-release-bundle.mjs', 'app-release-build.mjs', 'release-build-runner.mjs', 'release-dependency-context.mjs','app-release-plan.mjs', 'verify-candidate-source.mjs', 'app-release-runtime.mjs', 'folio-runtime-fence.mjs', 'folio-read-model-cutover.mjs', 'public-static-files.mjs', 'tooling-release-state.mjs', 'verify-preserved-nginx-locations.mjs', 'trada-maintenance-page.mjs'].map((file) => readFile(path.join('trada/tooling/scripts/ops', file)).then((contents) => writeFile(path.join(releaseRoot, 'trada/tooling/scripts/ops', file), contents))),
    writeFile(path.join(releaseRoot, '.trada-source.json'), `${JSON.stringify(inventory)}\n`),
    writeFile(path.join(releaseRoot, '.trada-release.json'), `${JSON.stringify({ source: { commit: inventory.commit, dirty: false } })}\n`),
    writeFile(path.join(releaseRoot, 'trada', 'foundation', 'shared', 'src', 'app-manifest.json'), `${JSON.stringify(manifest())}\n`),
    readFile(artifacts).then((contents) => writeFile(path.join(releaseRoot, 'trada', 'tooling', 'scripts', 'ops', 'frontend-release-artifacts.mjs'), contents)),
    readFile('trada/tooling/scripts/ops/frontend-release-build.mjs').then((contents) => writeFile(path.join(releaseRoot, 'trada', 'tooling', 'scripts', 'ops', 'frontend-release-build.mjs'), contents)),
    readFile(planner).then((contents) => writeFile(path.join(releaseRoot, 'trada', 'tooling', 'scripts', 'ops', 'frontend-release-plan.mjs'), contents)),
  ])
}

async function installMocks(bin) {
  await executable(path.join(bin, 'sudo'), '#!/usr/bin/env bash\nif [[ "${1:-}" == -u && "${2:-}" == www-data ]]; then shift 2; fi\nexec "$@"\n')
  await executable(path.join(bin, 'rm'), `#!/usr/bin/env bash
set -euo pipefail
for value in "$@"; do
  if [[ -n "${'$'}{TRADA_TEST_FAIL_CLEANUP_PATH:-}" && "$value" == "$TRADA_TEST_FAIL_CLEANUP_PATH" ]]; then
    echo 'fixture cleanup failure' >&2
    exit 75
  fi
done
exec /bin/rm "$@"
`)
  await executable(path.join(bin, 'rsync'), `#!/usr/bin/env bash
set -euo pipefail
source="${'$'}{@: -2:1}"
destination="${'$'}{@: -1}"
[[ "$destination" == "$TRADA_TEST_ROOT"/* ]] || exit 92
mkdir -p "$destination"
cp -a "$source/." "$destination/"
`)
  await executable(path.join(bin, 'npm'), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$TRADA_TEST_NPM_LOG"
for app in passauth formdesk stoka seal expenses richer calculator folio buttercheck label; do
  workspace="$app"
  [[ "$app" != passauth ]] || workspace=platform
  if [[ "$*" == *"./frontend/apps/$workspace"* && "$*" == *build:workspace* ]]; then
    if [[ "${'$'}{TRADA_TEST_NPM_FAIL_APP:-}" == "$app" ]]; then exit 41; fi
    if [[ "${'$'}{TRADA_TEST_NPM_PAUSE_APP:-}" == "$app" ]]; then
      printf '%s' "$$" > "$TRADA_TEST_BUILD_STARTED"
      while :; do date +%s%N > "$TRADA_TEST_BUILD_HEARTBEAT"; sleep 0.1; done
    fi
    output="$PWD/frontend/apps/$workspace/dist"
    mkdir -p "$output"
    printf '<html>%s candidate</html>\n' "$app" > "$output/index.html"
    printf '%s candidate\n' "$app" > "$output/main.js"
    if [[ -n "${'$'}{TRADA_TEST_ASSET_HASH:-}" ]]; then
      mkdir -p "$output/assets"
      printf 'chunk %s %s\n' "$app" "$TRADA_TEST_ASSET_HASH" > "$output/assets/app-$TRADA_TEST_ASSET_HASH.js"
    fi
    printf '{"source":{"commit":"%s","dirty":false},"app":{"key":"%s"}}\n' "$TRADA_TEST_CANDIDATE_COMMIT" "$app" > "$output/release-metadata.json"
    if [[ "$app" == passauth ]]; then
      selector_output="$PWD/frontend/apps/platform/dist-selector"
      mkdir -p "$selector_output"
      printf '<html>selector candidate</html>\n' > "$selector_output/index.html"
      printf 'selector install candidate\n' > "$selector_output/install.js"
    fi
  fi
done
`)
  await executable(path.join(bin, 'curl'), `#!/usr/bin/env bash
set -euo pipefail
url="${'$'}{!#}"
if [[ "$url" == */api/bootstrap ]]; then exit 0; fi
if [[ "$url" == */api/auth/me ]]; then exit 0; fi
path_part="${'$'}{url#*/trada/}"
if [[ "$url" == */trada/ ]]; then
  root="$TRADA_TEST_SELECTOR_ROOT"
  file="index.html"
elif [[ "$path_part" != */* || "$path_part" == fonts/* ]]; then
  root="$TRADA_TEST_SELECTOR_ROOT"
  file="$path_part"
else
  app="${'$'}{path_part%%/*}"
  file="${'$'}{path_part#*/}"
  case "$app" in
    passauth) root="$TRADA_TEST_PASSAUTH_ROOT" ;;
    formdesk) root="$TRADA_TEST_FORMDESK_ROOT" ;;
    stoka) root="$TRADA_TEST_STOKA_ROOT" ;;
    seal) root="$TRADA_TEST_SEAL_ROOT" ;;
    expenses) root="$TRADA_TEST_EXPENSES_ROOT" ;;
    richer) root="$TRADA_TEST_RICHER_ROOT" ;;
    calculator) root="$TRADA_TEST_CALCULATOR_ROOT" ;;
    folio) root="$TRADA_TEST_FOLIO_ROOT" ;;
    buttercheck) root="$TRADA_TEST_BUTTERCHECK_ROOT" ;;
    label) root="$TRADA_TEST_LABEL_ROOT" ;;
    *) exit 93 ;;
  esac
fi
if [[ -n "${'$'}{TRADA_TEST_BAD_PUBLIC_AFTER:-}" && -e "${'$'}{TRADA_TEST_BAD_PUBLIC_AFTER}" ]]; then
  printf 'wrong public bytes\n'
else
  cat "$root/$file"
fi
`)
}

async function writeSelectorStatic(root, label) {
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'index.html'), `<html>${label}</html>\n`)
  await writeFile(path.join(root, 'install.js'), `${label} install\n`)
}

async function createFixture({ changedApps = ['richer'], candidateCommit = 'c'.repeat(40), sharedUi = false, baselineFilesOverride = null, candidateFilesOverride = null } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'trada-frontend-remote-')))
  const bin = path.join(root, 'bin')
  const deployRoot = path.join(root, 'deploy')
  const rollbackRoot = path.join(deployRoot, 'rollbacks', 'test-release')
  const previous = path.join(root, 'runtime-release')
  const releaseRoot = path.join(root, 'candidate-release')
  const webRoots = Object.fromEntries(frontendApps.map((key) => [key, path.join(root, 'www', key)]))
  const nginxSite = path.join(root, 'nginx.conf')
  await mkdir(bin, { recursive: true })
  await mkdir(deployRoot, { recursive: true })
  await mkdir(rollbackRoot, { recursive: true })
  await installMocks(bin)

  await writeFile(nginxSite, 'server { return 204; }\n')
  const nginxHash = `sha256:${createHash('sha256').update(await readFile(nginxSite)).digest('hex')}`
  const baselineFiles = baselineFilesOverride ?? (sharedUi ? sharedUiSource('1') : sourceFiles(changedApps, '1'))
  const candidateFiles = candidateFilesOverride ?? (sharedUi ? sharedUiSource('2') : sourceFiles(changedApps, '2'))
  await writeRelease(previous, sourceInventory(runtimeCommit, baselineFiles, nginxHash))
  await writeRelease(releaseRoot, sourceInventory(candidateCommit, candidateFiles, nginxHash))
  for (const key of frontendApps) {
    const workspace = key === 'passauth' ? 'platform' : key
    await writeStatic(webRoots[key], key, runtimeCommit, `${key} baseline`)
    await writeStatic(path.join(previous, 'frontend', 'apps', workspace, 'dist'), key, runtimeCommit, `${key} baseline`)
  }
  await writeSelectorStatic(path.join(root, 'www', 'selector'), 'selector baseline')
  await writeSelectorStatic(path.join(previous, 'frontend', 'apps', 'platform', 'dist-selector'), 'selector baseline')

  const events = path.join(root, 'events.log')
  const npmLog = path.join(root, 'npm.log')
  const backendCurrent = path.join(root, 'backend-current')
  await writeFile(backendCurrent, 'runtime-backend-release\n')
  const badPublicAfter = path.join(root, 'bad-public-after-swap')
  const harness = path.join(root, 'harness.sh')
  await executable(harness, `#!/usr/bin/env bash
set -euo pipefail
checkpoint() {
  printf '%s\n' "$1" >> "$TRADA_TEST_EVENTS"
  if [[ "${'$'}{TRADA_TEST_CHECKPOINT_FAIL:-}" == "$1" ]]; then exit 44; fi
  if [[ "${'$'}{TRADA_TEST_CHECKPOINT_SIGNAL:-}" == "$1" ]]; then kill -TERM "$$"; fi
  if [[ "${'$'}{TRADA_TEST_CHECKPOINT_SIGKILL:-}" == "$1" ]]; then kill -KILL "$$"; fi
  if [[ "${'$'}{TRADA_TEST_MARK_BAD_AFTER:-}" == "$1" ]]; then touch "$TRADA_TEST_BAD_PUBLIC_AFTER"; fi
}
wait_for_http_status() {
  printf 'http:%s:%s:%s\n' "$1" "$2" "$3" >> "$TRADA_TEST_EVENTS"
  local actual="${'$'}{TRADA_TEST_HTTP_STATUS:-401}"
  [[ "$2" != */trada/passauth/api/auth/me ]] || actual=200
  case "$2" in */trada/stoka/api/auth/me|*/trada/expenses/api/bootstrap) actual=404 ;; esac
  [[ "$actual" == "$3" ]]
}
source "$TRADA_TEST_CONTROLLER"
try_frontend_release
`)

  const environment = {
    ...process.env,
    PATH: `${bin}:/opt/homebrew/opt/node@22/bin:${process.env.PATH ?? ''}`,
    TRADA_TEST_ROOT: root,
    TRADA_TEST_CONTROLLER: controller,
    TRADA_TEST_EVENTS: events,
    TRADA_TEST_NPM_LOG: npmLog,
    TRADA_TEST_CANDIDATE_COMMIT: candidateCommit,
    TRADA_TEST_BAD_PUBLIC_AFTER: badPublicAfter,
    release_root: releaseRoot,
    deploy_root: deployRoot,
    rollback_root: rollbackRoot,
    previous_active_release: previous,
    release_id: 'test-release',
    confirmed_release_head: candidateCommit,
    public_origin: 'https://frontend.fixture.invalid',
    remote_root: path.join(root, 'remote-root'),
    passauth_data_dir: path.join(root, 'data', 'passauth'),
    formdesk_data_dir: path.join(root, 'data', 'formdesk'),
    seal_storage_dir: path.join(root, 'data', 'seal'),
    expenses_data_dir: path.join(root, 'data', 'expenses'),
    richer_storage_dir: path.join(root, 'data', 'richer'),
    richer_backup_dir: path.join(root, 'data', 'richer-backups'),
    calculator_data_dir: path.join(root, 'data', 'calculator'),
    folio_data_dir: path.join(root, 'data', 'folio'),
    label_data_dir: path.join(root, 'data', 'label'),
    formdesk_sqlite_path: path.join(root, 'data', 'formdesk.sqlite'),
    seal_sqlite_path: path.join(root, 'data', 'seal.sqlite'),
    expenses_sqlite_path: path.join(root, 'data', 'expenses.sqlite'),
    calculator_sqlite_path: path.join(root, 'data', 'calculator.sqlite'),
    folio_sqlite_path: path.join(root, 'data', 'folio.sqlite'),
    label_sqlite_path: path.join(root, 'data', 'label.sqlite'),
    nginx_site: nginxSite,
    passauth_web_root: path.join(root, 'www', 'passauth'),
    trada_selector_root: path.join(root, 'www', 'selector'),
    formdesk_web_root: webRoots.formdesk,
    stoka_web_root: webRoots.stoka,
    seal_web_root: webRoots.seal,
    expenses_web_root: webRoots.expenses,
    richer_web_root: webRoots.richer,
    calculator_web_root: webRoots.calculator,
    folio_web_root: webRoots.folio,
    buttercheck_web_root: webRoots.buttercheck,
    label_web_root: webRoots.label,
    TRADA_TEST_PASSAUTH_ROOT: webRoots.passauth,
    TRADA_TEST_SELECTOR_ROOT: path.join(root, 'www', 'selector'),
    TRADA_TEST_FORMDESK_ROOT: webRoots.formdesk,
    TRADA_TEST_STOKA_ROOT: webRoots.stoka,
    TRADA_TEST_SEAL_ROOT: webRoots.seal,
    TRADA_TEST_EXPENSES_ROOT: webRoots.expenses,
    TRADA_TEST_RICHER_ROOT: webRoots.richer,
    TRADA_TEST_CALCULATOR_ROOT: webRoots.calculator,
    TRADA_TEST_FOLIO_ROOT: webRoots.folio,
    TRADA_TEST_BUTTERCHECK_ROOT: webRoots.buttercheck,
    TRADA_TEST_LABEL_ROOT: webRoots.label,
  }
  return { backendCurrent, badPublicAfter, deployRoot, environment, events, nginxHash, npmLog, previous, releaseRoot, rollbackRoot, root, webRoots }
}

function runFixture(fixture, extraEnvironment = {}) {
  return spawnSync('bash', [path.join(fixture.root, 'harness.sh')], {
    encoding: 'utf8',
    env: { ...fixture.environment, ...extraEnvironment },
  })
}

async function staticLabel(root) {
  return readFile(path.join(root, 'index.html'), 'utf8')
}

async function contentsOrEmpty(file) {
  return readFile(file, 'utf8').catch(() => '')
}

test('blocked, tooling, and implicit full frontend plans stop before build or public mutation', async () => {
  const cases = [
    {
      name: 'blocked baseline',
      prepare: async (fixture) => writeFile(path.join(fixture.previous, '.trada-source.json'), '{invalid'),
      expected: /production-source-baseline-unavailable/,
    },
    {
      name: 'tooling-only plan',
      prepare: async (fixture) => writeRelease(
        fixture.releaseRoot,
        sourceInventory('c'.repeat(40), {
          ...sourceFile('richer', '1'),
          'trada/tooling/scripts/ops/deploy-frontend-remote.sh': `100644:${'3'.repeat(40)}`,
        }, fixture.nginxHash),
      ),
      expected: /deployment-tools-changed/,
    },
    {
      name: 'implicit full plan',
      prepare: async (fixture) => writeFile(
        path.join(fixture.releaseRoot, 'trada', 'tooling', 'scripts', 'ops', 'frontend-release-artifacts.mjs'),
        "process.stdout.write('{\\\"mode\\\":\\\"full\\\",\\\"apps\\\":[],\\\"reasons\\\":[\\\"fixture-full\\\"]}\\n')\n",
      ),
      expected: /fixture-full/,
    },
  ]
  for (const entry of cases) {
    const fixture = await createFixture()
    try {
      await entry.prepare(fixture)
      const result = runFixture(fixture)
      assert.equal(result.status, 1, `${entry.name}: ${result.stderr}\n${result.stdout}`)
      assert.match(`${result.stdout}\n${result.stderr}`, entry.expected)
      assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
      assert.equal(await contentsOrEmpty(fixture.npmLog), '')
      await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('a noop frontend plan emits its receipt without building or mutating release state', async () => {
  const fixture = await createFixture()
  try {
    await writeRelease(fixture.releaseRoot, sourceInventory('c'.repeat(40), sourceFiles(['richer'], '1'), fixture.nginxHash))
    const result = runFixture(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), `{"mode":"noop","apps":[],"reasons":["no-source-changes"],"runtimeCommit":"${runtimeCommit}","expectedFrontendCommits":{}}\nTRADA_DEPLOY_RESULT noop - ${'c'.repeat(40)}`)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
    assert.equal(await contentsOrEmpty(fixture.npmLog), '')
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('an explicit full marker remains a handoff to the full controller without frontend mutation', async () => {
  const fixture = await createFixture()
  try {
    await writeFile(path.join(fixture.releaseRoot, '.trada-force-full'), '')
    const result = runFixture(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /"mode":"full","apps":\[\],"reasons":\["explicit-full-release"\]/)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
    assert.equal(await contentsOrEmpty(fixture.npmLog), '')
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('ordinary full requires no receipt; migrations require one exact-commit confirmation', async () => {
  for (const file of ['backend/apps/platform/server/routes.ts','backend/apps/seal/server/db/migrate.ts','unowned/config.json']) {
    const fixture=await createFixture()
    try {
      await writeFile(path.join(fixture.releaseRoot,'.trada-force-full'),'')
      const sourcePath=path.join(fixture.releaseRoot,'.trada-source.json')
      const source=JSON.parse(await readFile(sourcePath,'utf8'))
      source.files[file]=`100644:${'3'.repeat(40)}`
      // Materialize exact candidate bytes to exercise the real source check.
      for (const name of Object.keys(source.files)) {
        const bytes=Buffer.from(`fixture ${name}\n`)
        await mkdir(path.dirname(path.join(fixture.releaseRoot,name)),{recursive:true})
        await writeFile(path.join(fixture.releaseRoot,name),bytes)
        source.files[name]=`100644:${createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')}`
      }
      await writeFile(sourcePath,JSON.stringify(source))
      if (file.includes('migrate')) {
        assert.match(runFixture(fixture).stderr,/one human confirmation/)
        await writeFile(path.join(fixture.releaseRoot,'.trada-confirm-risky-change'),'wrong-commit')
        assert.notEqual(runFixture(fixture).status,0)
        await writeFile(path.join(fixture.releaseRoot,'.trada-confirm-risky-change'),source.commit)
      }
      const result=runFixture(fixture)
      assert.equal(result.status,0,result.stderr)
      if (file.includes('migrate')) {
        await writeFile(path.join(fixture.releaseRoot,file),'tampered')
        assert.match(runFixture(fixture).stderr,/differs from inventory/)
      }
      assert.equal(await contentsOrEmpty(fixture.npmLog),'')
    } finally { await rm(fixture.root,{recursive:true,force:true}) }
  }
})

test('single-app release swaps only the selected static tree and preserves the backend current release', async () => {
  const fixture = await createFixture()
  try {
    const result = runFixture(fixture)
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer candidate/)
    assert.match(await staticLabel(fixture.webRoots.seal), /seal baseline/)
    assert.equal(await readFile(fixture.backendCurrent, 'utf8'), 'runtime-backend-release\n')
    const state = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.deepEqual(state.lastFrontendRelease.apps, ['richer'])
    assert.equal(state.runtimeCommit, runtimeCommit)
    assert.match(await staticLabel(path.join(fixture.root, 'www', '.richer.frontend-previous-test-release')), /richer baseline/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('a later App release accumulates the stored source overlay and preserves the first App static release', async () => {
  const fixture = await createFixture({ changedApps: ['richer'], candidateCommit: 'c'.repeat(40) })
  try {
    assert.equal(runFixture(fixture).status, 0)
    const second = path.join(fixture.root, 'candidate-seal')
    const richerAfterFirst = sourceFile('richer', '2')
    await writeRelease(second, sourceInventory('d'.repeat(40), { ...richerAfterFirst, ...sourceFile('seal', '2') }, fixture.nginxHash))
    await mkdir(fixture.rollbackRoot)
    const result = runFixture({ ...fixture, releaseRoot: second, environment: { ...fixture.environment, release_root: second, confirmed_release_head: 'd'.repeat(40), TRADA_TEST_CANDIDATE_COMMIT: 'd'.repeat(40) } })
    assert.equal(result.status, 0, result.stderr)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer candidate/)
    assert.match(await staticLabel(fixture.webRoots.seal), /seal candidate/)
    const state = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.deepEqual(state.lastFrontendRelease.apps, ['seal'])
    assert.equal(state.inventory.commit, 'd'.repeat(40))
    assert.equal(state.frontends.richer.commit, 'c'.repeat(40))
    assert.equal(state.frontends.seal.commit, 'd'.repeat(40))
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('a frontend build failure leaves all public files and source state untouched', async () => {
  const fixture = await createFixture({ changedApps: ['formdesk', 'richer'] })
  try {
    const result = runFixture(fixture, { TRADA_TEST_NPM_FAIL_APP: 'richer' })
    assert.notEqual(result.status, 0)
    assert.match(await staticLabel(fixture.webRoots.formdesk), /formdesk baseline/)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.root, 'www', '.formdesk.frontend-previous-test-release', 'index.html')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.root, 'www', '.richer.frontend-previous-test-release', 'index.html')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('controller termination during a build drains its worker before leaving public files untouched', { timeout: 20000 }, async () => {
  const fixture = await createFixture()
  const heartbeat = path.join(fixture.root, 'build-heartbeat')
  const started = path.join(fixture.root, 'build-started')
  const child = spawn('bash', [path.join(fixture.root, 'harness.sh')], {
    env: { ...fixture.environment, TRADA_TEST_NPM_PAUSE_APP: 'richer', TRADA_TEST_BUILD_STARTED: started, TRADA_TEST_BUILD_HEARTBEAT: heartbeat },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (data) => { output += data })
  child.stderr.on('data', (data) => { output += data })
  const completion = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })))
  try {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await readFile(heartbeat, 'utf8').catch(() => '')) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    await readFile(heartbeat, 'utf8')
    child.kill('SIGTERM')
    assert.deepEqual(await completion, { code: 143, signal: null }, output)
    const lastBeat = await readFile(heartbeat, 'utf8')
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(await readFile(heartbeat, 'utf8'), lastBeat)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-pending')), /ENOENT/)
  } finally {
    if (child.exitCode === null) { child.kill('SIGTERM'); await completion }
    await rm(fixture.root, { recursive: true, force: true })
  }
})

for (const [name, environment, expectedStatus] of [
  ['checkpoint failure', { TRADA_TEST_CHECKPOINT_FAIL: 'frontend-after-old-move' }, 44],
  ['termination signal', { TRADA_TEST_CHECKPOINT_SIGNAL: 'frontend-after-old-move' }, 143],
]) {
  test(`${name} after the live tree rename rolls the original tree back`, async () => {
    const fixture = await createFixture()
    try {
      const result = runFixture(fixture, environment)
      assert.equal(result.status, expectedStatus, result.stderr)
      assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
      await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
      await assert.rejects(readFile(path.join(fixture.root, 'deploy', 'frontend-pending')), /ENOENT/)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })
}

for (const [name, environment, expectedStatus] of [
  ['checkpoint failure', { TRADA_TEST_CHECKPOINT_FAIL: 'frontend-after-swap-richer' }, 44],
  ['termination signal', { TRADA_TEST_CHECKPOINT_SIGNAL: 'frontend-after-swap-richer' }, 143],
]) {
  test(`${name} on the second App swap rolls the entire batch back`, async () => {
    const fixture = await createFixture({ changedApps: ['formdesk', 'richer'] })
    try {
      const result = runFixture(fixture, environment)
      assert.equal(result.status, expectedStatus, result.stderr)
      assert.match(await staticLabel(fixture.webRoots.formdesk), /formdesk baseline/)
      assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
      await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
      await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-pending')), /ENOENT/)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })
}

test('SIGKILL after the first batch swap leaves swapped and unswapped surfaces inspectable and blocks another release', async () => {
  const fixture = await createFixture({ changedApps: ['formdesk', 'richer'] })
  try {
    const result = runFixture(fixture, { TRADA_TEST_CHECKPOINT_SIGKILL: 'frontend-after-swap-formdesk' })
    assert.equal(result.signal, 'SIGKILL')
    assert.match(await staticLabel(fixture.webRoots.formdesk), /formdesk candidate/)
    assert.match(await staticLabel(path.join(fixture.root, 'www', '.formdesk.frontend-previous-test-release')), /formdesk baseline/)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
    const inspection = spawnSync(process.execPath, [
      path.join(fixture.releaseRoot, 'trada', 'tooling', 'scripts', 'ops', 'frontend-release-artifacts.mjs'),
      'inspect-pending',
      fixture.deployRoot,
    ], { encoding: 'utf8' })
    assert.equal(inspection.status, 0, inspection.stderr)
    const pending = JSON.parse(inspection.stdout)
    assert.deepEqual(pending.surfaces.map(({ app }) => app), ['formdesk', 'richer'])
    assert.equal(pending.surfaces[0].liveMatchesCandidate, true)
    assert.equal(pending.surfaces[0].backupMatchesPrevious, true)
    assert.equal(pending.surfaces[1].liveMatchesPrevious, true)
    assert.equal(pending.surfaces[1].liveMatchesCandidate, false)
    assert.equal(pending.surfaces[1].backupMatchesPrevious, false)
    const retry = runFixture(fixture)
    assert.notEqual(retry.status, 0)
    assert.match(retry.stderr, /interrupted frontend cutover/i)
    assert.match(await staticLabel(fixture.webRoots.formdesk), /formdesk candidate/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('a multi-App release builds once per selected App, swaps the batch, and writes one batch state', async () => {
  const fixture = await createFixture({ changedApps: ['formdesk', 'richer'] })
  try {
    const result = runFixture(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.match(await staticLabel(fixture.webRoots.formdesk), /formdesk candidate/)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer candidate/)
    assert.match(await staticLabel(fixture.webRoots.seal), /seal baseline/)
    const state = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.deepEqual(state.lastFrontendRelease.apps, ['formdesk', 'richer'])
    assert.deepEqual(state.lastFrontendRelease.surfaces.map(({ app }) => app), ['formdesk', 'richer'])
    const builds = (await readFile(fixture.npmLog, 'utf8')).trim().split('\n')
    assert.equal(builds.filter((line) => line.startsWith('ci --include=dev --include-workspace-root=false --prefer-offline')).length, 1)
    assert.equal(builds.filter((line) => line.includes('./trada/design-system') && line.includes('build')).length, 1)
    assert.equal(builds.filter((line) => line.includes('build:workspace')).length, 2)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('a shared UI source release rebuilds all ten App surfaces and updates the selector root', async () => {
  const fixture = await createFixture({ sharedUi: true })
  try {
    const result = runFixture(fixture)
    assert.equal(result.status, 0, result.stderr)
    for (const app of frontendApps) assert.match(await staticLabel(fixture.webRoots[app]), new RegExp(`${app} candidate`))
    assert.match(await staticLabel(path.join(fixture.root, 'www', 'selector')), /selector candidate/)
    const state = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.deepEqual(state.lastFrontendRelease.apps, frontendApps)
    assert.equal(state.selector.live, path.join(fixture.root, 'www', 'selector'))
    assert.equal(state.selector.commit, 'c'.repeat(40))
    const npmCalls = (await readFile(fixture.npmLog, 'utf8')).trim().split('\n')
    assert.equal(npmCalls.filter((line) => line.startsWith('ci --include=dev --include-workspace-root=false --prefer-offline')).length, 1)
    assert.equal(npmCalls.filter((line) => line.includes('./trada/design-system') && line.includes('build')).length, 1)
    assert.deepEqual(npmCalls.filter((line) => line.includes('build:workspace')).map((line) => line.match(/\.\/frontend\/apps\/([^ ]+)/)?.[1]).sort(), frontendApps.map((app) => app === 'passauth' ? 'platform' : app).sort())
    const httpChecks = await readFile(fixture.events, 'utf8')
    for (const app of frontendApps) {
      const path = app === 'passauth' ? '/trada/passauth/api/passauth/accounts' : app === 'stoka' ? '/trada/stoka/api/me' : app === 'expenses' ? '/trada/expenses/api/rules/state' : `/trada/${app}/api/bootstrap`
      assert.match(httpChecks, new RegExp(`frontend-protected-api-${app}:https://frontend\\.fixture\\.invalid${path}:401`))
    }
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('a first Stoka frontend release without an established static root blocks before mutation', async () => {
  const fixture = await createFixture({ changedApps: ['stoka'] })
  try {
    const result = runFixture(fixture, { stoka_web_root: '' })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stdout, /"mode":"blocked","apps":\[\],"reasons":\["stoka-static-baseline-unavailable"\]/)
    assert.match(await staticLabel(fixture.webRoots.stoka), /stoka baseline/)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('a pre-existing frontend stage remains intact when the batch refuses to claim it', async () => {
  const fixture = await createFixture()
  try {
    const stage = path.join(fixture.root, 'www', '.richer.frontend-stage-test-release')
    await mkdir(stage)
    await writeFile(path.join(stage, 'owned-by-another-release'), 'preserve\n')
    const result = runFixture(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Frontend stage or backup already exists/)
    assert.equal(await readFile(path.join(stage, 'owned-by-another-release'), 'utf8'), 'preserve\n')
    assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('a mismatched public artifact after swap rolls the original static tree back', async () => {
  const fixture = await createFixture()
  try {
    const result = runFixture(fixture, { TRADA_TEST_MARK_BAD_AFTER: 'frontend-after-swap' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Public artifact mismatch/)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('a failure after writing source state restores the prior state and static tree', async () => {
  const fixture = await createFixture()
  try {
    const priorState = {
      schemaVersion: 1,
      runtimeCommit,
      runtimeRelease: path.basename(fixture.previous),
      inventory: sourceInventory(runtimeCommit, sourceFile('richer', '1'), fixture.nginxHash),
      frontends: {},
      lastFrontendRelease: { app: 'richer', commit: runtimeCommit, backup: '/prior/backup', live: fixture.webRoots.richer },
    }
    await writeFile(path.join(fixture.deployRoot, 'frontend-source.json'), `${JSON.stringify(priorState)}\n`)
    const result = runFixture(fixture, { TRADA_TEST_CHECKPOINT_FAIL: 'frontend-after-state' })
    assert.equal(result.status, 44, result.stderr)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
    assert.deepEqual(JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8')), priorState)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-pending')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('a live Nginx hash mismatch is rejected before public static files or source state change', async () => {
  const fixture = await createFixture()
  try {
    await writeFile(fixture.environment.nginx_site, 'server { return 503; }\n')
    const result = runFixture(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Live Nginx differs from the confirmed source baseline/)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
    await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('post-commit cleanup failure keeps the new live version, state, and one result marker', async () => {
  const fixture = await createFixture()
  try {
    const result = runFixture(fixture, { TRADA_TEST_FAIL_CLEANUP_PATH: fixture.releaseRoot })
    assert.equal(result.status, 0, result.stderr)
    assert.equal((result.stdout.match(/^TRADA_DEPLOY_RESULT /gm) ?? []).length, 1)
    assert.match(result.stderr, /release is committed; temporary artifact cleanup needs attention/i)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer candidate/)
    const state = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.equal(state.lastFrontendRelease.commit, 'c'.repeat(40))
    assert.match(await staticLabel(path.join(fixture.root, 'www', '.richer.frontend-previous-test-release')), /richer baseline/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('a later pre-swap failure preserves the preceding successful backup and source state', async () => {
  const fixture = await createFixture({ candidateCommit: 'c'.repeat(40) })
  try {
    assert.equal(runFixture(fixture, { release_id: 'first-release' }).status, 0)
    const firstBackup = path.join(fixture.root, 'www', '.richer.frontend-previous-first-release')
    const stateBefore = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    const second = path.join(fixture.root, 'candidate-richer-next')
    await writeRelease(second, sourceInventory('d'.repeat(40), sourceFile('richer', '3'), fixture.nginxHash))
    await mkdir(fixture.rollbackRoot)
    const result = runFixture({
      ...fixture,
      releaseRoot: second,
      environment: {
        ...fixture.environment,
        release_root: second,
        release_id: 'next-release',
        confirmed_release_head: 'd'.repeat(40),
        TRADA_TEST_CANDIDATE_COMMIT: 'd'.repeat(40),
      },
    }, { TRADA_TEST_CHECKPOINT_FAIL: 'frontend-before-swap' })
    assert.equal(result.status, 44, result.stderr)
    assert.match(await staticLabel(fixture.webRoots.richer), /richer candidate/)
    assert.match(await staticLabel(firstBackup), /richer baseline/)
    await assert.rejects(readFile(path.join(fixture.root, 'www', '.richer.frontend-previous-next-release', 'index.html')), /ENOENT/)
    assert.deepEqual(JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8')), stateBefore)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('unrecognized backup, overlapping static roots, and pending cutovers are rejected before public mutation', async () => {
  const cases = [
    ['backup', async (fixture) => mkdir(path.join(fixture.root, 'www', '.richer.frontend-previous-test-release'))],
    ['overlap', async (fixture) => { fixture.environment.seal_web_root = fixture.webRoots.richer }],
    ['pending', async (fixture) => writeFile(path.join(fixture.deployRoot, 'frontend-pending'), 'interrupted\n')],
  ]
  for (const [name, prepare] of cases) {
    const fixture = await createFixture()
    try {
      await prepare(fixture)
      const result = runFixture(fixture)
      assert.notEqual(result.status, 0, name)
      assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/, name)
      await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/, name)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

async function installPersistentFolioFence(fixture, phase = 'active') {
  const state = path.join(fixture.root, 'folio-fence')
  await mkdir(state)
  const phases = phase === 'recovery-required' ? ['prepared', phase]
    : ['prepared', 'initializing', 'validating', 'active'].slice(0, ['prepared', 'initializing', 'validating', 'active'].indexOf(phase) + 1)
  const journal = path.join(state, 'pending.json')
  await writeFile(journal, JSON.stringify({ schemaVersion: 1, phase, commit: runtimeCommit,
    sourceIdentity: 'b'.repeat(64), backupDigest: 'd'.repeat(64), history: phases.map(phase => ({ phase })),
    releasePath: fixture.previous, previousRelease: fixture.previous, sqlitePath: path.join(state, 'folio.sqlite') }), { mode: 0o644 })
  const harness = path.join(fixture.root, 'harness.sh')
  const guard = fileURLToPath(new URL('./folio-read-model-deploy.sh', import.meta.url))
  await writeFile(harness, (await readFile(harness, 'utf8')).replace('source "$TRADA_TEST_CONTROLLER"',
    `require_systemd_unquoted_path() { [[ "$2" == /* ]]; }\nfolio_v2_cutover=0\nsource "${guard}"\nfolio_read_model_preflight\nsource "$TRADA_TEST_CONTROLLER"`)
    + '\nfolio_read_model_require_backend_mode\nprintf "backend-path-reached\\n"\n')
  fixture.environment.TRADA_FOLIO_CUTOVER_DIR = state
  return journal
}

for (const phase of ['active', 'prepared', 'initializing', 'validating', 'recovery-required', 'malformed']) {
  test(`persistent Folio fence ${phase}: frontend release respects journal before mutation`, async () => {
    const fixture = await createFixture({ changedApps: ['passauth'] })
    try {
      const journal = await installPersistentFolioFence(fixture, phase === 'malformed' ? 'active' : phase)
      if (phase === 'malformed') await writeFile(journal, '{invalid')
      const before = await readFile(journal, 'utf8')
      const result = runFixture(fixture)
      if (phase === 'active') {
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /TRADA_DEPLOY_RESULT frontend passauth/)
        assert.match(await staticLabel(fixture.webRoots.passauth), /passauth candidate/)
        assert.match(await contentsOrEmpty(fixture.npmLog), /build:workspace/)
      } else {
        assert.notEqual(result.status, 0, result.stdout)
        assert.equal(await contentsOrEmpty(fixture.npmLog), '')
        assert.match(await staticLabel(fixture.webRoots.passauth), /passauth baseline/)
      }
      assert.equal(await readFile(journal, 'utf8'), before)
      assert.equal(await readFile(fixture.backendCurrent, 'utf8'), 'runtime-backend-release\n')
      assert.doesNotMatch(result.stdout, /backend-path-reached/)
    } finally { await rm(fixture.root, { recursive: true, force: true }) }
  })
}

for (const full of [false, true]) {
  test(`persistent Folio fence ${full ? 'blocks full release' : 'allows unrelated backend'} after scope planning`, async () => {
    const fixture = await createFixture()
    try {
      await installPersistentFolioFence(fixture)
      // Isolate the gate after a trusted planner result. Backend identity and
      // source-plan validation have their own integration suites.
      await writeFile(path.join(fixture.releaseRoot, 'trada/tooling/scripts/ops/frontend-release-artifacts.mjs'),
        `if(!['plan', 'plan-full'].includes(process.argv[2])) process.exit(93); console.log(JSON.stringify({mode:'app',apps:['expenses'],backendApps:['expenses'],frontendApps:[],reasons:[]}))`)
      if (full) await writeFile(path.join(fixture.releaseRoot, '.trada-force-full'), '')
      const result = runFixture(fixture)
      assert.equal(result.status === 0, !full, result.stderr)
      if (full) { assert.match(result.stderr, /persistently fenced/); assert.doesNotMatch(result.stdout, /backend-path-reached/) }
      else { assert.doesNotMatch(result.stderr, /persistently fenced/); assert.match(result.stdout, /backend-path-reached/) }
      assert.equal(await contentsOrEmpty(fixture.npmLog), '')
    } finally { await rm(fixture.root, { recursive: true, force: true }) }
  })
}

test('core-pg Folio with historical active journal and no drop-in fence allows normal --full release', async () => {
  const fixture = await createFixture()
  try {
    await installPersistentFolioFence(fixture, 'active')
    const folioEnv = path.join(fixture.root, 'folio.env')
    const unitDir = path.join(fixture.root, 'units')
    await mkdir(unitDir, { recursive: true })
    await writeFile(folioEnv, 'DATABASE_URL=postgresql://folio:secret@127.0.0.1:5432/richer\n')
    await writeFile(path.join(fixture.releaseRoot, 'trada/tooling/scripts/ops/frontend-release-artifacts.mjs'),
      `if(!['plan', 'plan-full'].includes(process.argv[2])) process.exit(93); console.log(JSON.stringify({mode:'full',apps:[],backendApps:[],frontendApps:[],reasons:[]}))`)
    await writeFile(path.join(fixture.releaseRoot, '.trada-force-full'), '')
    const harness = path.join(fixture.root, 'harness.sh')
    await writeFile(harness, (await readFile(harness, 'utf8')).replace('folio_v2_cutover=0',
      `folio_v2_cutover=0\nfolio_env_file=${JSON.stringify(folioEnv)}\nsystemd_unit_dir=${JSON.stringify(unitDir)}`))
    const result = runFixture(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(result.stderr, /persistently fenced/)
    assert.match(result.stdout, /backend-path-reached/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

for (const matches of [true, false]) {
  test(`scoped Folio backend gate ${matches ? 'accepts' : 'rejects'} the planned journal binding`, async () => {
    const fixture = await createFixture()
    try {
      const journal = await installPersistentFolioFence(fixture)
      const plan = { mode: 'app', apps: ['folio'], backendApps: ['folio'], frontendApps: [],
        expectedBackends: { folio: { readModelFence: { journalPath: matches ? journal : journal + '.other', journalBinding: { phase: 'active' } } } } }
      await writeFile(path.join(fixture.releaseRoot, 'trada/tooling/scripts/ops/frontend-release-artifacts.mjs'),
        `if(process.argv[2]!=='plan') process.exit(93); console.log(${JSON.stringify(JSON.stringify(plan))})`)
      const result = runFixture(fixture)
      assert.equal(result.status, matches ? 0 : 1, result.stderr)
      assert.equal(result.stdout.includes('backend-path-reached'), matches)
    } finally { await rm(fixture.root, { recursive: true, force: true }) }
  })
}

test('production controller keeps journal validation before frontend and backend gate before backend execution', async () => {
  const source = await readFile(new URL('./deploy-production-remote.sh', import.meta.url), 'utf8')
  const preflight = source.indexOf('\nfolio_read_model_preflight\n')
  const frontend = source.indexOf('\ntry_frontend_release\n')
  const gate = source.indexOf('\nfolio_read_model_require_backend_mode\n')
  const backend = source.indexOf('\ntry_app_release\n')
  assert.ok(preflight > 0 && preflight < frontend && frontend < gate && gate < backend)
})

for (const failBuild of [false,true]) test(`mixed tools install independently of frontend build ${failBuild?'failure':'success'}`,async()=>{
 const f=await createFixture()
 try {
  const releases=path.join(f.deployRoot,'releases');await mkdir(releases)
  const previous=path.join(releases,'previous'),candidate=path.join(releases,'candidate')
  await rename(f.previous,previous);await rename(f.releaseRoot,candidate)
  const tool='trada/tooling/scripts/ops/example.mjs',contents='export const value=1\n'
  await writeFile(path.join(candidate,tool),contents)
  const inventoryFile=path.join(candidate,'.trada-source.json'),inventory=JSON.parse(await readFile(inventoryFile,'utf8'))
  inventory.files[tool]='100644:'+createHash('sha1').update('blob '+Buffer.byteLength(contents)+'\0'+contents).digest('hex')
  await writeFile(inventoryFile,JSON.stringify(inventory))
  const fixture={...f,previous,releaseRoot:candidate,environment:{...f.environment,previous_active_release:previous,release_root:candidate,...(failBuild?{TRADA_TEST_NPM_FAIL_APP:'richer'}:{})}}
  const result=runFixture(fixture)
  assert.equal(result.status===0,!failBuild,result.stderr)
  const tools=JSON.parse(await readFile(path.join(f.deployRoot,'tooling-source.json'),'utf8'))
  assert.equal(tools.toolRoot,candidate)
  assert.equal(await readFile(path.join(candidate,tool),'utf8'),contents)
  assert.equal(tools.files[tool],inventory.files[tool])
  assert.match(await staticLabel(f.webRoots.seal),/seal baseline/)
  assert.match(await staticLabel(f.webRoots.richer),failBuild?/richer baseline/:/richer candidate/)
 }finally{await rm(f.root,{recursive:true,force:true})}
})

test('consecutive frontend releases retain only N-1 hashed assets, pass drift checks, and purge N-2 assets on N+1', async () => {
  const fixture = await createFixture({ changedApps: ['richer'], candidateCommit: 'c'.repeat(40) })
  try {
    // Seed V1 in both immutable previous release dist and live with a hashed chunk and an unhashed favicon.
    for (const dir of [fixture.webRoots.richer, path.join(fixture.previous, 'frontend', 'apps', 'richer', 'dist')]) {
      await mkdir(path.join(dir, 'assets'), { recursive: true })
      await writeFile(path.join(dir, 'assets', 'app-1111aaaa.js'), 'v1 chunk\n')
      await writeFile(path.join(dir, 'assets', 'favicon.svg'), '<svg>v1</svg>\n')
    }

    // Release V2: carries V1 hashed chunk, drops unhashed favicon (not in V2 dist), records retainedAssets.
    const r2 = runFixture(fixture, { release_id: 'release-v2', TRADA_TEST_ASSET_HASH: '2222bbbb' })
    assert.equal(r2.status, 0, r2.stderr)
    assert.equal(await readFile(path.join(fixture.webRoots.richer, 'assets', 'app-2222bbbb.js'), 'utf8'), 'chunk richer 2222bbbb\n')
    assert.equal(await readFile(path.join(fixture.webRoots.richer, 'assets', 'app-1111aaaa.js'), 'utf8'), 'v1 chunk\n')
    await assert.rejects(readFile(path.join(fixture.webRoots.richer, 'assets', 'favicon.svg')), /ENOENT/)
    const stateV2 = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.deepEqual(stateV2.frontends.richer.retainedAssets, ['assets/app-1111aaaa.js'])
    assert.ok(stateV2.frontends.richer.artifacts['assets/app-1111aaaa.js'])
    assert.ok(stateV2.frontends.richer.artifacts['assets/app-2222bbbb.js'])

    // Release V3: accepts V2 overlay state without frontend-state-invalid, carries V2 chunk, purges V1 chunk.
    const third = path.join(fixture.root, 'candidate-v3')
    await writeRelease(third, sourceInventory('d'.repeat(40), sourceFile('richer', '3'), fixture.nginxHash))
    const rollbackV3 = path.join(fixture.deployRoot, 'rollbacks', 'release-v3')
    await mkdir(rollbackV3, { recursive: true })
    const r3 = runFixture({
      ...fixture,
      releaseRoot: third,
      environment: {
        ...fixture.environment,
        release_root: third,
        rollback_root: rollbackV3,
        release_id: 'release-v3',
        confirmed_release_head: 'd'.repeat(40),
        TRADA_TEST_CANDIDATE_COMMIT: 'd'.repeat(40),
        TRADA_TEST_ASSET_HASH: '3333cccc',
      },
    })
    assert.equal(r3.status, 0, r3.stderr)
    assert.equal(await readFile(path.join(fixture.webRoots.richer, 'assets', 'app-3333cccc.js'), 'utf8'), 'chunk richer 3333cccc\n')
    assert.equal(await readFile(path.join(fixture.webRoots.richer, 'assets', 'app-2222bbbb.js'), 'utf8'), 'chunk richer 2222bbbb\n')
    await assert.rejects(readFile(path.join(fixture.webRoots.richer, 'assets', 'app-1111aaaa.js')), /ENOENT/)
    const stateV3 = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.deepEqual(stateV3.frontends.richer.retainedAssets, ['assets/app-2222bbbb.js'])
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('first scoped frontend release after a full release refuses live chunk tampering or unexpected hashed assets', async () => {
  for (const kind of ['modified', 'unexpected']) {
    const fixture = await createFixture({ changedApps: ['richer'], candidateCommit: 'c'.repeat(40) })
    try {
      for (const dir of [fixture.webRoots.richer, path.join(fixture.previous, 'frontend', 'apps', 'richer', 'dist')]) {
        await mkdir(path.join(dir, 'assets'), { recursive: true })
        await writeFile(path.join(dir, 'assets', 'app-1111aaaa.js'), 'v1 chunk\n')
      }
      if (kind === 'modified') {
        await writeFile(path.join(fixture.webRoots.richer, 'assets', 'app-1111aaaa.js'), 'tampered chunk\n')
      } else {
        await writeFile(path.join(fixture.webRoots.richer, 'assets', 'injected-deadbeef.js'), 'rogue chunk\n')
      }
      const result = runFixture(fixture, { TRADA_TEST_ASSET_HASH: '2222bbbb' })
      assert.notEqual(result.status, 0, kind)
      assert.match(result.stderr, /drifted from baseline release/, kind)
      assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/, kind)
      await assert.rejects(readFile(path.join(fixture.deployRoot, 'frontend-source.json')), /ENOENT/, kind)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('rollback and SIGKILL pending inspection stay consistent when previous hashed assets are carried over', async () => {
  const rolledBack = await createFixture({ changedApps: ['richer'], candidateCommit: 'c'.repeat(40) })
  try {
    for (const dir of [rolledBack.webRoots.richer, path.join(rolledBack.previous, 'frontend', 'apps', 'richer', 'dist')]) {
      await mkdir(path.join(dir, 'assets'), { recursive: true })
      await writeFile(path.join(dir, 'assets', 'app-1111aaaa.js'), 'v1 chunk\n')
    }
    const failed = runFixture(rolledBack, { TRADA_TEST_ASSET_HASH: '2222bbbb', TRADA_TEST_CHECKPOINT_FAIL: 'frontend-after-swap' })
    assert.equal(failed.status, 44, failed.stderr)
    assert.equal(await readFile(path.join(rolledBack.webRoots.richer, 'assets', 'app-1111aaaa.js'), 'utf8'), 'v1 chunk\n')
    await assert.rejects(readFile(path.join(rolledBack.webRoots.richer, 'assets', 'app-2222bbbb.js')), /ENOENT/)
    await assert.rejects(readFile(path.join(rolledBack.deployRoot, 'frontend-source.json')), /ENOENT/)
  } finally {
    await rm(rolledBack.root, { recursive: true, force: true })
  }

  const killed = await createFixture({ changedApps: ['richer'], candidateCommit: 'c'.repeat(40) })
  try {
    for (const dir of [killed.webRoots.richer, path.join(killed.previous, 'frontend', 'apps', 'richer', 'dist')]) {
      await mkdir(path.join(dir, 'assets'), { recursive: true })
      await writeFile(path.join(dir, 'assets', 'app-1111aaaa.js'), 'v1 chunk\n')
    }
    const result = runFixture(killed, { TRADA_TEST_ASSET_HASH: '2222bbbb', TRADA_TEST_CHECKPOINT_SIGKILL: 'frontend-after-swap-richer' })
    assert.equal(result.signal, 'SIGKILL')
    const inspection = spawnSync(process.execPath, [
      path.join(killed.releaseRoot, 'trada', 'tooling', 'scripts', 'ops', 'frontend-release-artifacts.mjs'),
      'inspect-pending',
      killed.deployRoot,
    ], { encoding: 'utf8' })
    assert.equal(inspection.status, 0, inspection.stderr)
    const pending = JSON.parse(inspection.stdout)
    assert.equal(pending.surfaces[0].liveMatchesCandidate, true)
    assert.equal(pending.surfaces[0].backupMatchesPrevious, true)
  } finally {
    await rm(killed.root, { recursive: true, force: true })
  }
})

test('platform static launcher change hot-swaps both passauth and /trada/ selector without touching other apps', async () => {
  const fixture = await createFixture({
    baselineFilesOverride: { 'frontend/apps/platform/static/install.js': `100644:${'1'.repeat(40)}` },
    candidateFilesOverride: { 'frontend/apps/platform/static/install.js': `100644:${'2'.repeat(40)}` },
  })
  try {
    const result = runFixture(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.match(await staticLabel(fixture.webRoots.passauth), /passauth candidate/)
    assert.match(await staticLabel(path.join(fixture.root, 'www', 'selector')), /selector candidate/)
    assert.equal(await readFile(path.join(fixture.root, 'www', 'selector', 'install.js'), 'utf8'), 'selector install candidate\n')
    assert.match(await staticLabel(fixture.webRoots.richer), /richer baseline/)
    const state = JSON.parse(await readFile(path.join(fixture.deployRoot, 'frontend-source.json'), 'utf8'))
    assert.deepEqual(state.lastFrontendRelease.apps, ['passauth'])
    assert.equal(state.selector.live, path.join(fixture.root, 'www', 'selector'))
    assert.equal(state.selector.commit, 'c'.repeat(40))
    assert.ok(state.selector.artifacts['index.html'])
    assert.ok(state.selector.artifacts['install.js'])
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('selector public mismatch after swap rolls back both selector and passauth, and SIGKILL exposes selector recovery state', async () => {
  const rolledBack = await createFixture({
    baselineFilesOverride: { 'frontend/apps/platform/static/index.html': `100644:${'1'.repeat(40)}` },
    candidateFilesOverride: { 'frontend/apps/platform/static/index.html': `100644:${'2'.repeat(40)}` },
  })
  try {
    const result = runFixture(rolledBack, { TRADA_TEST_MARK_BAD_AFTER: 'frontend-after-swap-selector' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Public (?:selector )?artifact mismatch/)
    assert.match(await staticLabel(rolledBack.webRoots.passauth), /passauth baseline/)
    assert.match(await staticLabel(path.join(rolledBack.root, 'www', 'selector')), /selector baseline/)
    await assert.rejects(readFile(path.join(rolledBack.deployRoot, 'frontend-source.json')), /ENOENT/)
  } finally {
    await rm(rolledBack.root, { recursive: true, force: true })
  }

  const killed = await createFixture({
    baselineFilesOverride: { 'frontend/apps/platform/static/index.html': `100644:${'1'.repeat(40)}` },
    candidateFilesOverride: { 'frontend/apps/platform/static/index.html': `100644:${'2'.repeat(40)}` },
  })
  try {
    const result = runFixture(killed, { TRADA_TEST_CHECKPOINT_SIGKILL: 'frontend-after-swap-selector' })
    assert.equal(result.signal, 'SIGKILL')
    const inspection = spawnSync(process.execPath, [
      path.join(killed.releaseRoot, 'trada', 'tooling', 'scripts', 'ops', 'frontend-release-artifacts.mjs'),
      'inspect-pending',
      killed.deployRoot,
    ], { encoding: 'utf8' })
    assert.equal(inspection.status, 0, inspection.stderr)
    const pending = JSON.parse(inspection.stdout)
    assert.equal(pending.selector.liveMatchesCandidate, true)
    assert.equal(pending.selector.backupMatchesPrevious, true)
  } finally {
    await rm(killed.root, { recursive: true, force: true })
  }
})

test('selector artifact drift blocks a subsequent frontend release', async () => {
  const fixture = await createFixture({
    baselineFilesOverride: { 'frontend/apps/platform/static/install.js': `100644:${'1'.repeat(40)}` },
    candidateFilesOverride: { 'frontend/apps/platform/static/install.js': `100644:${'2'.repeat(40)}` },
  })
  try {
    const first = runFixture(fixture)
    assert.equal(first.status, 0, first.stderr)
    await writeFile(path.join(fixture.root, 'www', 'selector', 'install.js'), 'manual drift\n')
    const secondRoot = path.join(fixture.root, 'candidate-release-2')
    const secondCommit = 'd'.repeat(40)
    await writeRelease(secondRoot, sourceInventory(secondCommit, { 'frontend/apps/platform/static/install.js': `100644:${'3'.repeat(40)}` }, fixture.nginxHash))
    const secondRollback = path.join(fixture.deployRoot, 'rollbacks', 'test-release-2')
    await mkdir(secondRollback, { recursive: true })
    const second = runFixture(fixture, {
      release_root: secondRoot,
      rollback_root: secondRollback,
      release_id: 'test-release-2',
      confirmed_release_head: secondCommit,
      TRADA_TEST_CANDIDATE_COMMIT: secondCommit,
    })
    assert.equal(second.status, 1)
    assert.match(second.stdout, /"mode":"blocked".*"frontend-state-invalid"/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})
