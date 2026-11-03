import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createTradaMaintenanceNginx } from './create-trada-maintenance-nginx.mjs'

const entryUrl = new URL('../../../../scripts/ops/deploy-production.sh', import.meta.url)
const launcherUrl = new URL('./deploy-production.sh', import.meta.url)
const remoteUrl = new URL('./deploy-production-remote.sh', import.meta.url)
const deployBackupScript = path.join('trada', 'tooling', 'scripts', 'ops', 'create-deploy-backups.mjs')
const forwardSchemaScript = path.join('trada', 'tooling', 'scripts', 'ops', 'verify-forward-compatible-schema.mjs')
const realGit = execFileSync('bash', ['-lc', 'command -v git'], { encoding: 'utf8' }).trim()
const productionHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const deploymentHelpers = [
  'prebuilt-container-bundle.py',
  '../verification-dependencies.mjs',
  'release-dependency-context.mjs',
  'app-release-bundle.mjs',
  'frontend-release-plan.mjs',
  'frontend-release-artifacts.mjs',
  'frontend-release-build.mjs',
  'deploy-frontend-remote.sh',
  'app-release-plan.mjs',
  'reviewed-full-receipt.mjs',
  'app-release-build.mjs',
  'app-release-runtime.mjs',
  'container-runtime-proof.mjs',
  'app-release-schema.mjs',
  'tooling-release-state.mjs',
  'create-app-maintenance-nginx.mjs',
  'deploy-app-remote.sh',
  'stoka-retirement-release.mjs',
  'create-deploy-backups.mjs',
  'prepare-capability-env.mjs',
  'verify-release-coverage.mjs',
  'release-coverage.json',
  'backup-integrity.mjs',
  'verify-forward-compatible-schema.mjs',
  'create-trada-maintenance-nginx.mjs',
  'verify-preserved-nginx-locations.mjs',
  'install-nginx-config.sh',
  'passauth-production-preflight.mjs',
  'feishu-identity-storage.mjs',
  'feishu-identity-lifecycle.mjs',
  'bootstrap-feishu-identity.mjs',
  'expenses-production-preflight.mjs',
  'folio-production-preflight.mjs',
  'folio-catalog-v2-release.mjs',
  'folio-read-model-cutover.mjs',
  'folio-read-model-deploy.sh',
  'folio-release-retention.mjs',
  'stoka-projection-lock.py',
  'folio-read-model-probe.mjs',
  'public-static-files.mjs',
  'folio-runtime-fence.mjs',

]

async function copyDeploymentHelpers(destination) {
  await mkdir(destination, { recursive: true })
  for (const filename of deploymentHelpers) {
    await writeFile(path.join(destination, filename), await readFile(new URL(filename, remoteUrl)))
  }
}

function productionDeployArgs(head = productionHead) {
  return ['scripts/ops/deploy-production.sh', '--confirm-production-head', head]
}

async function createCommittedDeployRepository(root) {
  const repository = path.join(root, 'deploy-repository')
  await mkdir(path.join(repository, 'scripts', 'ops'), { recursive: true })
  await mkdir(path.join(repository, 'trada', 'tooling', 'scripts', 'ops'), { recursive: true })
  await mkdir(path.join(repository, 'docs', 'ops'), { recursive: true })
  await mkdir(path.join(repository, 'trada', 'tooling', 'scripts', 'release'), { recursive: true })
  // Synthetic archived generator; production resolver behavior has real-Git tests.
  await writeFile(path.join(repository, 'trada', 'tooling', 'scripts', 'release', 'resolve-release-metadata.mjs'), `
    import { writeFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    writeFileSync(args[args.indexOf('--write') + 1], JSON.stringify({
      source: { commit: args[args.indexOf('--revision') + 1], dirty: false }
    }));
  `)
  await Promise.all([
    readFile(entryUrl).then((contents) => writeFile(path.join(repository, 'scripts', 'ops', 'deploy-production.sh'), contents)),
    readFile(launcherUrl).then((contents) => writeFile(path.join(repository, 'trada', 'tooling', 'scripts', 'ops', 'deploy-production.sh'), contents)),
    readFile(remoteUrl).then((contents) => writeFile(path.join(repository, 'trada', 'tooling', 'scripts', 'ops', 'deploy-production-remote.sh'), contents)),
    writeFile(path.join(repository, 'docs', 'ops', 'fixture.md'), 'committed deploy fixture\n'),
  ])
  await copyDeploymentHelpers(path.join(repository, 'trada', 'tooling', 'scripts', 'ops'))
  await mkdir(path.join(repository, 'trada/foundation/shared/src'), { recursive: true })
  await writeFile(path.join(repository, 'trada/foundation/shared/src/app-manifest.json'), await readFile(new URL('../../../foundation/shared/src/app-manifest.json', import.meta.url)))

  for (const args of [
    ['init', '--quiet'],
    ['add', '.'],
    ['-c', 'user.name=Trada Test', '-c', 'user.email=trada-test@example.invalid', 'commit', '--quiet', '-m', 'deploy fixture'],
  ]) {
    const result = spawnSync(realGit, args, { cwd: repository, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
  }

  const head = execFileSync(realGit, ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim()
  return { head, repository }
}

function launcherTransportEnv({ bin, committedDeploy, key, nginxConfig, root, transportMarker }) {
  return {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    TRADA_DEPLOY_ENV_FILE: path.join(root, 'missing.env'),
    TRADA_DEPLOY_NGINX_CONFIG: nginxConfig,
    TRADA_DEPLOY_REMOTE: 'tester@example.invalid',
    TRADA_DEPLOY_REMOTE_ROOT: '/srv/trada',
    TRADA_DEPLOY_SSH_KEY: key,
    TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: '/srv/secrets/formdesk.env',
    TRADA_FORMDESK_DATA_DIR: '/srv/trada-data/formdesk',
    TRADA_FORMDESK_SQLITE_PATH: '/srv/trada-data/formdesk/formdesk.sqlite',
    TRADA_FORMDESK_WEB_ROOT: '/srv/www/formdesk',
    TRADA_STOKA_STATIC_PARENT: '/srv/www/stoka-static',
    TRADA_EXPENSES_SQLITE_PATH: '/srv/trada-data/expenses/expenses.sqlite',
    TRADA_EXPENSES_WEB_ROOT: '/srv/www/expenses',
    TRADA_EXPENSES_ENV_FILE: '/srv/secrets/expenses.env',
    TRADA_RICHER_WEB_ROOT: '/srv/www/richer',
    TRADA_RICHER_ENV_FILE: '/srv/secrets/richer.env',
    TRADA_RICHER_STORAGE_DIR: '/srv/trada-data/richer/storage',
    TRADA_RICHER_BACKUP_DIR: '/srv/trada-data/richer/backups',
    TRADA_NGINX_SITE: '/etc/nginx/sites-enabled/trada.conf',
    TRADA_PASSAUTH_DATA_DIR: '/srv/trada-data/passauth',
    TRADA_PASSAUTH_ENV_FILE: '/srv/secrets/passauth.env',
    TRADA_PASSAUTH_WEB_ROOT: '/srv/www/passauth',
    TRADA_PUBLIC_ORIGIN: 'https://public.example.invalid',
    TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: '/srv/secrets/seal.env',
    TRADA_SEAL_SQLITE_PATH: '/srv/trada-data/seal/seal.sqlite',
    TRADA_SEAL_STORAGE_DIR: '/srv/trada-data/seal/uploads',
    TRADA_SEAL_WEB_ROOT: '/srv/www/seal',
    TRADA_SELECTOR_WEB_ROOT: '/srv/www/selector',
    TRADA_TEST_DEPLOY_REPO: committedDeploy.repository,
    TRADA_TEST_REAL_GIT: realGit,
    TRADA_TEST_TRANSPORT_MARKER: transportMarker,
  }
}

test('production launcher rejects implicit or stale confirmation before loading deploy config', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-production-confirmation-'))
  const deployEnv = path.join(root, 'deploy.env')
  const sourcedMarker = path.join(root, 'deploy-env-sourced')

  try {
    const rootPackage = JSON.parse(await readFile('package.json', 'utf8'))
    assert.equal(rootPackage.scripts['deploy:production'], 'bash scripts/ops/deploy-production.sh')
    const bin = path.join(root, 'bin')
    await mkdir(bin)
    const committedDeploy = await createCommittedDeployRepository(root)
    await executable(path.join(bin, 'git'), '#!/usr/bin/env bash\nexec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"\n')

    await writeFile(
      deployEnv,
      'printf sourced > "$TRADA_TEST_DEPLOY_ENV_SOURCED"\nreturn 19\n',
    )
    const env = {
      ...process.env,
      PATH: bin + ':' + (process.env.PATH ?? ''),
      TRADA_DEPLOY_ENV_FILE: deployEnv,
      TRADA_TEST_DEPLOY_ENV_SOURCED: sourcedMarker,
      TRADA_TEST_DEPLOY_REPO: committedDeploy.repository,
      TRADA_TEST_REAL_GIT: realGit,
    }

    for (const args of [
      ['scripts/ops/deploy-production.sh'],
      productionDeployArgs(committedDeploy.head.slice(0, 12)),
      productionDeployArgs('0'.repeat(40)),
      [...productionDeployArgs(committedDeploy.head), '--skip-checks'],
      [...productionDeployArgs(committedDeploy.head), '--full', '--prebuilt-images', '', '--prebuilt-manifest-sha256', 'f'.repeat(64)],
      [...productionDeployArgs(committedDeploy.head), '--full', '--prebuilt-images', root, '--prebuilt-manifest-sha256', ''],
      [...productionDeployArgs(committedDeploy.head), '--app'],
      [...productionDeployArgs(committedDeploy.head), '--app', 'unknown'],
      [...productionDeployArgs(committedDeploy.head), '--app', 'unknown'],
      [...productionDeployArgs(committedDeploy.head), '--app', 'expenses', '--full'],
      [...productionDeployArgs(committedDeploy.head), '--folio-read-model', '--recover-failed-commit', 'f'.repeat(12)],
      [...productionDeployArgs(committedDeploy.head), '--full', '--recover-failed-commit', 'f'.repeat(40)],
    ]) {
      const rejected = spawnSync('bash', args, { cwd: process.cwd(), encoding: 'utf8', env })
      assert.equal(rejected.status, 2, rejected.stderr)
      assert.match(rejected.stderr, /explicit|40-character|does not match|Invalid prebuilt/i)
      await assert.rejects(readFile(sourcedMarker), /ENOENT/)
    }

    const confirmed = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env,
    })
    assert.equal(confirmed.status, 19, confirmed.stderr)
    assert.equal(await readFile(sourcedMarker, 'utf8'), 'sourced')
    const forced = spawnSync('bash', [...productionDeployArgs(committedDeploy.head), '--full'], { cwd: process.cwd(), encoding: 'utf8', env })
    assert.equal(forced.status, 19, forced.stderr)
    const scoped = spawnSync('bash', [...productionDeployArgs(committedDeploy.head), '--app', 'expenses'], { cwd: process.cwd(), encoding: 'utf8', env })
    assert.equal(scoped.status, 19, scoped.stderr)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('confirmed launcher transports exact failed-SHA markers without App scope', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-recovery-launcher-'))
  try {
    const bin = path.join(root, 'bin'), key = path.join(root, 'key.pem'), nginxConfig = path.join(root, 'nginx.conf')
    const log = path.join(root, 'markers.log')
    await mkdir(bin)
    await writeFile(key, 'fixture-only')
    await writeFile(nginxConfig, 'fixture nginx')
    const committedDeploy = await createCommittedDeployRepository(root)
    await executable(path.join(bin, 'git'), '#!/usr/bin/env bash\nexec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"\n')
    await executable(path.join(bin, 'rsync'), '#!/usr/bin/env bash\nif [[ "$*" == *--version* ]]; then exit 1; fi\nsource_dir="$(printf "%s\\n" "$@" | tail -n 2 | head -n 1)"\nsource_dir="$(printf "%s" "$source_dir" | sed "s:/$::")"\nprintf "failed=%s\\n" "$(cat "$source_dir/.trada-folio-read-model-recovery")" >> "$TRADA_TEST_RECOVERY_LOG"\nif [[ -e "$source_dir/.trada-app-scope" ]]; then printf "unexpected-app-scope\\n" >> "$TRADA_TEST_RECOVERY_LOG"; fi\nif [[ -e "$source_dir/.trada-tools-only" ]]; then printf "tools\\n" >> "$TRADA_TEST_RECOVERY_LOG"; fi\nif [[ -e "$source_dir/.trada-folio-read-model" ]]; then printf "folio\\n" >> "$TRADA_TEST_RECOVERY_LOG"; fi\nexit 23\n')
    await executable(path.join(bin, 'ssh'), '#!/usr/bin/env bash\ncat >/dev/null || true\nexit 0\n')
    const failed = 'f'.repeat(40)
    for (const mode of ['--tools-only', '--folio-read-model']) {
      const result = spawnSync('bash', [...productionDeployArgs(committedDeploy.head), mode, '--recover-failed-commit', failed], {
        cwd: process.cwd(), encoding: 'utf8',
        env: { ...launcherTransportEnv({ bin, committedDeploy, key, nginxConfig, root, transportMarker: path.join(root, 'transport') }), TRADA_TEST_RECOVERY_LOG: log },
      })
      assert.equal(result.status, 23, result.stdout + result.stderr)
    }
    const markers = await readFile(log, 'utf8')
    assert.equal(markers, 'failed=' + failed + '\ntools\nfailed=' + failed + '\nfolio\n')
    assert.doesNotMatch(markers, /unexpected-app-scope/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('launcher refuses a newly enabled App without maintenance and backup coverage before reading production config', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-release-coverage-launcher-'))
  try {
    const fixture = await createCommittedDeployRepository(root)
    const manifestPath = path.join(fixture.repository, 'trada/foundation/shared/src/app-manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.apps.push({ ...manifest.apps.find((app) => app.key === 'label'), key: 'future-app' })
    await writeFile(manifestPath, JSON.stringify(manifest))
    execFileSync(realGit, ['add', '.'], { cwd: fixture.repository })
    execFileSync(realGit, ['-c', 'user.name=Trada Test', '-c', 'user.email=trada-test@example.invalid', 'commit', '--quiet', '-m', 'synthetic incomplete activation'], { cwd: fixture.repository })
    const head = execFileSync(realGit, ['rev-parse', 'HEAD'], { cwd: fixture.repository, encoding: 'utf8' }).trim()
    const marker = path.join(root, 'env-read')
    const envFile = path.join(root, 'production.env')
    await writeFile(envFile, 'printf sourced > "$TRADA_TEST_COVERAGE_ENV_MARKER"\n')
    for (const mode of [[], ['--full'], ['--tools-only'], ['--app', 'label']]) {
      const result = spawnSync('bash', [...productionDeployArgs(head), ...mode], {
        cwd: fixture.repository, encoding: 'utf8',
        env: { ...process.env, TRADA_DEPLOY_ENV_FILE: envFile, TRADA_TEST_COVERAGE_ENV_MARKER: marker },
      })
      assert.notEqual(result.status, 0, mode.join(' '))
      assert.match(result.stderr, /Release coverage failed/)
      await assert.rejects(readFile(marker), /ENOENT/)
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('launcher checks only the published frontend and accepts its protected API 401', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-frontend-launcher-'))
  try {
    const bin = path.join(root, 'bin')
    const key = path.join(root, 'key.pem')
    const nginxConfig = path.join(root, 'nginx.conf')
    const log = path.join(root, 'public-probes.log')
    await mkdir(bin)
    await writeFile(key, 'fixture-only')
    await writeFile(nginxConfig, 'fixture nginx')
    const committedDeploy = await createCommittedDeployRepository(root)
    await executable(path.join(bin, 'git'), '#!/usr/bin/env bash\nexec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"\n')
    await executable(path.join(bin, 'rsync'), '#!/usr/bin/env bash\n[[ "$*" != *--version* ]]\n')
    await executable(path.join(bin, 'ssh'), '#!/usr/bin/env bash\nprintf "TRADA_DEPLOY_RESULT frontend richer %s\\n" "$TRADA_TEST_COMMIT"\n')
    await executable(path.join(bin, 'curl'), `#!/usr/bin/env bash
printf '%s\n' "$*" >> "$TRADA_TEST_PUBLIC_LOG"
case "$*" in
  *release-metadata.json*) printf '{"source":{"commit":"%s","dirty":false},"app":{"key":"richer"}}' "$TRADA_TEST_COMMIT" ;;
  */api/bootstrap*) printf 401 ;;
  */trada/richer/*) printf 200 ;;
  *) exit 91 ;;
esac
`)
    const result = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(), encoding: 'utf8',
      env: { ...launcherTransportEnv({ bin, committedDeploy, key, nginxConfig, root, transportMarker: path.join(root, 'transport') }), TRADA_TEST_COMMIT: committedDeploy.head, TRADA_TEST_PUBLIC_LOG: log, TRADA_HEALTH_ATTEMPTS: '1' },
    })
    assert.equal(result.status, 0, result.stderr)
    const probes = await readFile(log, 'utf8')
    assert.equal(probes.trim().split('\n').length, 3)
    assert.match(probes, /richer\/api\/bootstrap/)
    assert.match(probes, /richer\/release-metadata.json/)
    assert.doesNotMatch(probes, /\/trada\/(?:stoka|seal|formdesk|expenses|calculator|passauth)\//)
  } finally { await rm(root, { recursive: true, force: true }) }
})

for (const proofFails of [false, true]) {
  test(`launcher independently verifies backend-only Expenses${proofFails ? ' and rejects stale backend proof' : ' without expecting a new frontend'}`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'trada-backend-launcher-'))
    try {
      const bin = path.join(root, 'bin'), key = path.join(root, 'key.pem'), nginxConfig = path.join(root, 'nginx.conf'), log = path.join(root, 'probes.log')
      await mkdir(bin)
      await writeFile(key, 'fixture-only'); await writeFile(nginxConfig, 'fixture nginx')
      const committedDeploy = await createCommittedDeployRepository(root)
      await executable(path.join(bin, 'git'), '#!/usr/bin/env bash\nexec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"\n')
      await executable(path.join(bin, 'rsync'), '#!/usr/bin/env bash\n[[ "$*" != *--version* ]]\n')
      await executable(path.join(bin, 'ssh'), `#!/usr/bin/env bash
if [[ "$*" == *backend-proof* ]]; then
  printf 'backend-proof\\n' >> "$TRADA_TEST_PUBLIC_LOG"
  exit ${proofFails ? 71 : 0}
fi
printf 'TRADA_DEPLOY_RESULT app - expenses %s\\n' "$TRADA_TEST_COMMIT"
`)
      await executable(path.join(bin, 'curl'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$TRADA_TEST_PUBLIC_LOG"
case "$*" in
  */api/rules/state*) printf 401 ;;
  *release-metadata.json*) exit 92 ;;
  */trada/expenses/*) printf 200 ;;
  *) exit 91 ;;
esac
`)
      const result = spawnSync('bash', [...productionDeployArgs(committedDeploy.head), '--app', 'expenses'], {
        cwd: process.cwd(), encoding: 'utf8', env: { ...launcherTransportEnv({ bin, committedDeploy, key, nginxConfig, root, transportMarker: path.join(root, 'transport') }), TRADA_TEST_COMMIT: committedDeploy.head, TRADA_TEST_PUBLIC_LOG: log, TRADA_HEALTH_ATTEMPTS: '1' },
      })
      assert.equal(result.status, proofFails ? 71 : 0, result.stderr)
      const probes = await readFile(log, 'utf8')
      assert.match(probes, /backend-proof/)
      assert.doesNotMatch(probes, /release-metadata|stoka|richer|passauth/)
      if (!proofFails) assert.match(probes, /expenses\/api\/rules\/state/)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
}

for (const { scope, failApi } of [
  { scope: ['stoka', 'richer'] },
  { scope: ['passauth', 'formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator'] },
  { scope: ['stoka', 'richer'], failApi: 'richer' },
]) {
  test(`launcher independently verifies every frontend in ${scope.join(',')}${failApi ? ' and rejects a later API failure' : ''}`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'trada-batch-launcher-'))
    try {
      const bin = path.join(root, 'bin')
      const key = path.join(root, 'key.pem')
      const nginxConfig = path.join(root, 'nginx.conf')
      const log = path.join(root, 'probes.log')
      await mkdir(bin)
      await writeFile(key, 'fixture-only')
      await writeFile(nginxConfig, 'fixture nginx')
      const committedDeploy = await createCommittedDeployRepository(root)
      await executable(path.join(bin, 'git'), '#!/usr/bin/env bash\nexec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"\n')
      await executable(path.join(bin, 'rsync'), '#!/usr/bin/env bash\n[[ "$*" != *--version* ]]\n')
      await executable(path.join(bin, 'ssh'), '#!/usr/bin/env bash\nprintf "TRADA_DEPLOY_RESULT frontend %s %s\\n" "$TRADA_TEST_SCOPE" "$TRADA_TEST_COMMIT"\n')
      await executable(path.join(bin, 'curl'), `#!${process.execPath}
const fs = require('node:fs')
const url = process.argv.at(-1)
fs.appendFileSync(process.env.TRADA_TEST_PUBLIC_LOG, url + '\\n')
const app = url.split('/trada/')[1].split('/')[0]
if (!process.env.TRADA_TEST_SCOPE.split(',').includes(app)) process.exit(91)
if (url.endsWith('release-metadata.json')) process.stdout.write(JSON.stringify({source:{commit:process.env.TRADA_TEST_COMMIT,dirty:false},app:{key:app}}))
else if (url.includes('/api/')) {
  const expected = app === 'passauth' ? '/api/passauth/accounts' : app === 'stoka' ? '/api/me' : app === 'expenses' ? '/api/rules/state' : '/api/bootstrap'
  if (!url.endsWith(expected)) process.exit(92)
  process.stdout.write(app === process.env.TRADA_TEST_FAIL_API ? '200' : '401')
} else process.stdout.write('200')
`)
      const result = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
        cwd: process.cwd(), encoding: 'utf8',
        env: { ...launcherTransportEnv({ bin, committedDeploy, key, nginxConfig, root, transportMarker: path.join(root, 'transport') }), TRADA_TEST_COMMIT: committedDeploy.head, TRADA_TEST_SCOPE: scope.join(','), TRADA_TEST_FAIL_API: failApi || '', TRADA_TEST_PUBLIC_LOG: log, TRADA_HEALTH_ATTEMPTS: '1' },
      })
      if (failApi) {
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /public-richer-api.*expected \[401\]/)
      } else {
        assert.equal(result.status, 0, result.stderr)
        const probes = (await readFile(log, 'utf8')).trim().split('\n')
        assert.equal(probes.length, scope.length * 3)
        for (const app of scope) assert.ok(probes.some((url) => url.endsWith(`/trada/${app}/release-metadata.json`)))
      }
    } finally { await rm(root, { recursive: true, force: true }) }
  })
}

test('release metadata is generated from the confirmed archive and the full SHA reaches host and Docker builds', async () => {
  const launcher = await readFile(launcherUrl, 'utf8')
  const remote = await readFile(remoteUrl, 'utf8')
  assert.match(launcher, /node "\$tmpdir\/trada\/tooling\/scripts\/release\/resolve-release-metadata\.mjs"/)
  assert.match(launcher, /--revision "\$confirmed_head" --write "\$tmpdir\/\.trada-release\.json"/)
  assert.match(launcher, /"\$calculator_sqlite_path"\s+"\$folio_web_root"\s+"\$folio_sqlite_path"\s+"\$confirmed_head"\s+"\$stoka_static_parent"\s+"\$buttercheck_web_root"\s+"\$label_web_root"\s+"\$label_sqlite_path"\s+"\$buttercheck_sqlite_path"\s*\)/)
  assert.match(remote, /confirmed_release_head="\$\(decode_arg "\$\{34\}"\)"/)
  assert.match(remote, /stoka_static_parent="\$\(decode_arg "\$\{35\}"\)"/)
  assert.match(remote, /buttercheck_web_root="\$\(decode_arg "\$\{36\}"\)"/)
  assert.match(remote, /label_web_root="\$\(decode_arg "\$\{37\}"\)"/)
  assert.match(remote, /label_sqlite_path="\$\(decode_arg "\$\{38\}"\)"/)
  assert.match(remote, /export TRADA_RELEASE_COMMIT="\$confirmed_release_head"/)
  assert.equal((remote.match(/--build-arg TRADA_RELEASE_COMMIT="\$TRADA_RELEASE_COMMIT"/g) ?? []).length, 2)
  assert.match(remote, /stage_web_root "\$release_root\/frontend\/apps\/platform\/dist-selector"/)
})

test('production launcher rejects drift in its wrapper, canonical chain, and execution dependencies before config or transport', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-production-archive-drift-'))
  const driftCases = [
    { name: 'entry-wrapper', parts: ['scripts', 'ops', 'deploy-production.sh'], pattern: /deploy entry wrapper differs/i },
    { name: 'launcher', parts: ['trada', 'tooling', 'scripts', 'ops', 'deploy-production.sh'], pattern: /deploy launcher differs/i },
    { name: 'controller', parts: ['trada', 'tooling', 'scripts', 'ops', 'deploy-production-remote.sh'], pattern: /deploy controller differs/i },
    { name: 'helper', parts: ['trada', 'tooling', 'scripts', 'ops', 'backup-integrity.mjs'], pattern: /deployment helper backup-integrity\.mjs differs/i },
    { name: 'retention-helper', parts: ['trada', 'tooling', 'scripts', 'ops', 'folio-release-retention.mjs'], pattern: /deployment helper folio-release-retention\.mjs differs/i },
    { name: 'release-helper', parts: ['trada', 'tooling', 'scripts', 'release', 'resolve-release-metadata.mjs'], pattern: /release metadata helper resolve-release-metadata\.mjs differs/i },
  ]

  try {
    for (const driftCase of driftCases) {
      const caseRoot = path.join(root, driftCase.name)
      const bin = path.join(caseRoot, 'bin')
      const key = path.join(caseRoot, 'deploy-key.pem')
      const nginxConfig = path.join(caseRoot, 'nginx.conf')
      const transportMarker = path.join(caseRoot, 'transport-invoked')
      const configMarker = path.join(caseRoot, 'deploy-env-sourced')
      const deployEnv = path.join(caseRoot, 'deploy.env')
      await mkdir(bin, { recursive: true })
      await writeFile(key, 'test-only-key-placeholder\n')
      await writeFile(nginxConfig, 'server { listen 443 ssl; location /trada/ { return 200; } }\n')
      await writeFile(deployEnv, 'printf sourced > "$TRADA_TEST_DEPLOY_ENV_SOURCED"\nreturn 19\n')
      const committedDeploy = await createCommittedDeployRepository(caseRoot)
      await writeFile(
        path.join(committedDeploy.repository, ...driftCase.parts),
        '\n# uncommitted deployment drift\n',
        { flag: 'a' },
      )
      await executable(path.join(bin, 'git'), `#!/usr/bin/env bash
exec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"
`)
      for (const transport of ['rsync', 'ssh']) {
        await executable(path.join(bin, transport), `#!/usr/bin/env bash
if [[ "$*" == *--version* ]]; then exit 1; fi
printf invoked > "$TRADA_TEST_TRANSPORT_MARKER"
exit 0
`)
      }

      const result = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...launcherTransportEnv({ bin, committedDeploy, key, nginxConfig, root: caseRoot, transportMarker }),
          TRADA_DEPLOY_ENV_FILE: deployEnv,
          TRADA_TEST_DEPLOY_ENV_SOURCED: configMarker,
        },
      })

      assert.notEqual(result.status, 0)
      assert.match(result.stderr, driftCase.pattern)
      await assert.rejects(readFile(configMarker), /ENOENT/)
      await assert.rejects(readFile(transportMarker), /ENOENT/)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

function validStokaPlainDump() {
  const tables = ['users', 'customers', 'products', 'warehouses', 'inventories', 'shipments', 'actual_pickups']
  const schemas = tables.map((table) => `CREATE TABLE public.${table} (\n    id text NOT NULL\n);`).join('\n')
  const copies = tables.map((table) => [
    `COPY public.${table} (id) FROM stdin;`,
    table === 'users' ? 'user-1' : '',
    '\\.',
  ].filter(Boolean).join('\n')).join('\n')
  return [
    '-- PostgreSQL database dump',
    '-- Dumped from database version 16.4',
    '-- Dumped by pg_dump version 16.4',
    schemas,
    copies,
    `-- ${'verified-deploy-backup '.repeat(80)}`,
    '-- PostgreSQL database dump complete',
    '',
  ].join('\n')
}

function createSqlite(pathname, requiredTable) {
  const db = new DatabaseSync(pathname)
  try {
    db.exec(`create table ${requiredTable} (id text primary key, value text not null)`)
    db.prepare(`insert into ${requiredTable} (id, value) values (?, ?)`).run('row-1', 'preserved')
  } finally {
    db.close()
  }
}

function createPreparedFolioSqlite(pathname) {
  const db = new DatabaseSync(pathname)
  try {
    db.exec(`
      pragma user_version = 3;
      create table folio_records(id text primary key, kind text not null);
      create table folio_source_mappings(source_system text, source_table text, source_record_id text, record_id text, kind text);
      create table folio_projection_baselines(source_system text, source_table text, source_record_id text, bindings_json text);
    `)
    for (const app of ['formdesk', 'stoka', 'richer']) {
      const table = app === 'richer' ? 'parties' : 'customers'
      const field = app === 'stoka' ? 'customerName' : 'name'
      db.prepare('insert into folio_records values (?,?)').run(`${app}-record`, 'groups')
      db.prepare('insert into folio_source_mappings values (?,?,?,?,?)').run(app, table, `${app}-source`, `${app}-record`, 'groups')
      db.prepare('insert into folio_projection_baselines values (?,?,?,?)').run(app, table, `${app}-source`, JSON.stringify({ [field]: { recordId: `${app}-record`, fieldName: '集团名称' } }))
    }
  } finally {
    db.close()
  }
}

async function createPreparedFeishuIdentitySqlite(pathname) {
  const db = new DatabaseSync(pathname)
  try {
    db.exec(`
      create table integration_identity_schema (version integer primary key check(version=1));
      insert into integration_identity_schema values (1);
      create table feishu_person_identities (tenant_key text, auth_user_id text);
      create table feishu_identity_connections (module text, connection_id text);
      create table feishu_identity_evidence (tenant_key text, auth_user_id text);
      create table feishu_identity_audit (id text primary key, action text);
      create table feishu_identity_conflicts (id text primary key, auth_user_id text);
      create table feishu_identity_binding_intents (tenant_key text, auth_user_id text);
    `)
  } finally { db.close() }
  await writeFile(path.join(path.dirname(pathname), '.feishu-identity-initialized.json'),
    `${JSON.stringify({ schemaVersion: 1, operation: 'first-initialization', createdAt: '2026-10-25T00:00:00.000Z' })}\n`,
    { mode: 0o600 })
}

async function executable(file, contents) {
  await writeFile(file, contents)
  await chmod(file, 0o755)
}

test('online SQLite deployment backups preserve WAL data, identity, integrity and mode 0600', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-sqlite-backup-'))
  const source = path.join(root, 'platform.sqlite')
  const destination = path.join(root, 'backups', 'passauth.sqlite')
  const writer = new DatabaseSync(source)

  try {
    writer.exec('pragma journal_mode = wal')
    writer.exec('create table shared_accounts (id text primary key, value text not null)')
    writer.prepare('insert into shared_accounts (id, value) values (?, ?)').run('account-1', 'from-wal')

    const result = spawnSync(process.execPath, [
      deployBackupScript,
      'sqlite',
      '--source', source,
      '--destination', destination,
      '--database-identity', 'passauth',
      '--required-table', 'shared_accounts',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(result.status, 0, result.stderr)
    const verification = JSON.parse(result.stdout)
    assert.equal(verification.databaseIdentity, 'passauth')
    assert.equal(verification.quickCheck, 'ok')
    assert.ok(verification.sizeBytes > 0)
    assert.match(verification.sha256, /^[a-f0-9]{64}$/)
    assert.equal((await stat(destination)).mode & 0o777, 0o600)
    assert.deepEqual(await readdir(path.dirname(destination)), ['passauth.sqlite'])

    const copy = new DatabaseSync(destination, { readOnly: true })
    try {
      assert.deepEqual(
        { ...copy.prepare('select id, value from shared_accounts').get() },
        { id: 'account-1', value: 'from-wal' },
      )
    } finally {
      copy.close()
    }
  } finally {
    writer.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('SQLite deployment backup CLI runs when invoked through a release symlink', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-symlinked-backup-cli-'))
  const source = path.join(root, 'platform.sqlite')
  const destination = path.join(root, 'backups', 'passauth.sqlite')
  const linkedScript = path.join(root, 'current', 'create-deploy-backups.mjs')

  try {
    createSqlite(source, 'shared_accounts')
    await mkdir(path.dirname(linkedScript), { recursive: true })
    await symlink(path.resolve(deployBackupScript), linkedScript)

    const result = spawnSync(process.execPath, [
      linkedScript,
      'sqlite',
      '--source', source,
      '--destination', destination,
      '--database-identity', 'passauth',
      '--required-table', 'shared_accounts',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).quickCheck, 'ok')
    assert.equal((await stat(destination)).mode & 0o777, 0o600)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('SQLite online backup restores process umask and removes temp artifacts when source open fails', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-sqlite-failure-'))
  const destination = path.join(root, 'backups', 'passauth.sqlite')
  const originalUmask = process.umask()
  try {
    const { backupSqliteDatabaseOnline } = await import('./create-deploy-backups.mjs')
    await assert.rejects(
      backupSqliteDatabaseOnline({
        source: path.join(root, 'missing.sqlite'),
        destination,
        databaseIdentity: 'passauth',
        requiredTable: 'shared_accounts',
      }),
      /open|unable|missing|sqlite/i,
    )
    assert.equal(process.umask(), originalUmask)
    await assert.rejects(stat(path.dirname(destination)), /ENOENT/)
  } finally {
    process.umask(originalUmask)
    await rm(root, { recursive: true, force: true })
  }
})

test('SQLite deployment backup rejects linked sources before creating or changing anything external', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-sqlite-source-links-'))
  try {
    for (const kind of ['symlink', 'hardlink']) {
      const caseRoot = path.join(root, kind)
      const realSource = path.join(caseRoot, 'real.sqlite')
      const source = path.join(caseRoot, 'source.sqlite')
      const destinationDirectory = path.join(caseRoot, 'must-not-exist')
      const destination = path.join(destinationDirectory, 'passauth.sqlite')
      await mkdir(caseRoot, { recursive: true })
      createSqlite(realSource, 'shared_accounts')
      if (kind === 'symlink') await symlink(realSource, source)
      else await link(realSource, source)

      const realBefore = await stat(realSource, { bigint: true })
      const sourceBefore = await lstat(source, { bigint: true })
      const result = spawnSync(process.execPath, [
        deployBackupScript,
        'sqlite',
        '--source', source,
        '--destination', destination,
        '--database-identity', 'passauth',
        '--required-table', 'shared_accounts',
      ], { cwd: process.cwd(), encoding: 'utf8' })

      assert.notEqual(result.status, 0, `${kind}: ${result.stderr}`)
      assert.match(result.stderr, /symbolic|hard link|single link|regular file|nofollow/i, kind)
      await assert.rejects(stat(destinationDirectory), /ENOENT/, kind)
      const realAfter = await stat(realSource, { bigint: true })
      const sourceAfter = await lstat(source, { bigint: true })
      assert.deepEqual(
        { dev: realAfter.dev, ino: realAfter.ino, mode: realAfter.mode, mtimeNs: realAfter.mtimeNs, nlink: realAfter.nlink },
        { dev: realBefore.dev, ino: realBefore.ino, mode: realBefore.mode, mtimeNs: realBefore.mtimeNs, nlink: realBefore.nlink },
        kind,
      )
      assert.deepEqual(
        { dev: sourceAfter.dev, ino: sourceAfter.ino, mode: sourceAfter.mode, mtimeNs: sourceAfter.mtimeNs, nlink: sourceAfter.nlink },
        { dev: sourceBefore.dev, ino: sourceBefore.ino, mode: sourceBefore.mode, mtimeNs: sourceBefore.mtimeNs, nlink: sourceBefore.nlink },
        kind,
      )
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deployment backup directory and fsync modes reject symlinks without chmod or writes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-backup-directory-link-'))
  const source = path.join(root, 'source.sqlite')
  const actualDirectory = path.join(root, 'actual-backups')
  const linkedDirectory = path.join(root, 'linked-backups')
  try {
    createSqlite(source, 'shared_accounts')
    await mkdir(actualDirectory, { mode: 0o755 })
    await chmod(actualDirectory, 0o755)
    await symlink(actualDirectory, linkedDirectory)

    const backup = spawnSync(process.execPath, [
      deployBackupScript,
      'sqlite',
      '--source', source,
      '--destination', path.join(linkedDirectory, 'passauth.sqlite'),
      '--database-identity', 'passauth',
      '--required-table', 'shared_accounts',
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(backup.status, 0, backup.stderr)
    assert.match(backup.stderr, /directory|symbolic|nofollow|regular/i)
    assert.equal((await stat(actualDirectory)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(actualDirectory), [])

    const fsync = spawnSync(process.execPath, [
      deployBackupScript,
      'fsync-directory',
      '--directory', linkedDirectory,
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(fsync.status, 0, fsync.stderr)
    assert.match(fsync.stderr, /directory|symbolic|nofollow/i)
    assert.equal((await stat(actualDirectory)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(actualDirectory), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('repository metadata requires the Node release that provides stable SQLite online backup', async () => {
  const [rootPackage, apiPackage, webPackage, lockfile, agentGuide] = await Promise.all([
    readFile('package.json', 'utf8').then(JSON.parse),
    readFile('backend/apps/platform/package.json', 'utf8').then(JSON.parse),
    readFile('frontend/apps/platform/package.json', 'utf8').then(JSON.parse),
    readFile('package-lock.json', 'utf8').then(JSON.parse),
    readFile('AGENTS.md', 'utf8'),
  ])
  assert.equal(rootPackage.engines.node, '>=22.16.0')
  assert.equal(apiPackage.engines.node, '>=22.16.0')
  assert.equal(webPackage.engines.node, '>=22.16.0')
  assert.equal(lockfile.packages[''].engines.node, '>=22.16.0')
  assert.equal(lockfile.packages['backend/apps/platform'].engines.node, '>=22.16.0')
  assert.equal(lockfile.packages['frontend/apps/platform'].engines.node, '>=22.16.0')
  assert.match(agentGuide, /Node >= 22\.16\.0/)
  assert.doesNotMatch(agentGuide, /Node >= 22\.5\.0/)
})

test('deployment backup manifest verifies all database identities and keeps every artifact private', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-backup-manifest-'))
  const sourceRoot = path.join(root, 'sources')
  const backupRoot = path.join(root, 'backups')
  await mkdir(sourceRoot, { recursive: true })
  await mkdir(backupRoot, { recursive: true, mode: 0o700 })

  try {
    const specs = [
      ['passauth', 'shared_accounts'],
      ['formdesk', 'users'],
      ['seal', 'seal_cases'],
      ['expenses', 'custom_rule_categories'],
      ['calculator', 'calculator_saved_calculations'],
      ['folio', 'folio_records'],
      ['label', 'label_user_templates'],
      ['buttercheck', 'buttercheck_capability_overrides'],
    ]
    for (const [identity, table] of specs) {
      const source = path.join(sourceRoot, `${identity}.sqlite`)
      const destination = path.join(backupRoot, `${identity}.sqlite`)
      createSqlite(source, table)
      const backup = spawnSync(process.execPath, [
        deployBackupScript,
        'sqlite',
        '--source', source,
        '--destination', destination,
        '--database-identity', identity,
        '--required-table', table,
      ], { cwd: process.cwd(), encoding: 'utf8' })
      assert.equal(backup.status, 0, backup.stderr)
    }
    const stokaPath = path.join(backupRoot, 'stoka.sql')
    await writeFile(stokaPath, validStokaPlainDump(), { mode: 0o600 })

    const manifestResult = spawnSync(process.execPath, [
      deployBackupScript,
      'manifest',
      '--directory', backupRoot,
      '--operation', 'production-deploy:test-release',
      '--feishu-identity-state', 'disabled-uninitialized',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(manifestResult.status, 0, manifestResult.stderr)
    const manifestPath = path.join(backupRoot, 'backup-manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.operation, 'production-deploy:test-release')
    assert.equal(manifest.artifacts.passauth.feishuIdentityState, 'disabled-uninitialized')
    assert.deepEqual(Object.keys(manifest.artifacts).sort(), ['buttercheck', 'calculator', 'expenses', 'folio', 'formdesk', 'label', 'passauth', 'seal', 'stoka'])
    assert.equal((await stat(backupRoot)).mode & 0o777, 0o700)
    for (const file of ['passauth.sqlite', 'formdesk.sqlite', 'seal.sqlite', 'expenses.sqlite', 'calculator.sqlite', 'folio.sqlite', 'label.sqlite', 'buttercheck.sqlite', 'stoka.sql', 'backup-manifest.json']) {
      assert.equal((await stat(path.join(backupRoot, file))).mode & 0o777, 0o600, file)
    }
    assert.deepEqual(
      (await readdir(backupRoot)).sort(),
      ['backup-manifest.json', 'buttercheck.sqlite', 'calculator.sqlite', 'expenses.sqlite', 'folio.sqlite', 'formdesk.sqlite', 'label.sqlite', 'passauth.sqlite', 'seal.sqlite', 'stoka.sql'],
    )
    const directorySync = spawnSync(process.execPath, [
      deployBackupScript,
      'fsync-directory',
      '--directory', root,
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(directorySync.status, 0, directorySync.stderr)

    const originalManifest = await readFile(manifestPath, 'utf8')
    const overwrite = spawnSync(process.execPath, [
      deployBackupScript,
      'manifest',
      '--directory', backupRoot,
      '--operation', 'production-deploy:unexpected-overwrite',
      '--feishu-identity-state', 'disabled-uninitialized',
    ], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(overwrite.status, 0)
    assert.match(overwrite.stderr, /exist|overwrite|refus/i)
    assert.equal(await readFile(manifestPath, 'utf8'), originalManifest)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deployment backup manifest omits only explicitly optional uninitialized app databases', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-deploy-first-app-manifest-'))
  const sourceRoot = path.join(root, 'sources')
  const backupRoot = path.join(root, 'backups')
  await mkdir(sourceRoot, { recursive: true })
  await mkdir(backupRoot, { recursive: true, mode: 0o700 })

  try {
    for (const [identity, table] of [
      ['passauth', 'shared_accounts'],
      ['formdesk', 'users'],
      ['seal', 'seal_cases'],
    ]) {
      const source = path.join(sourceRoot, `${identity}.sqlite`)
      const destination = path.join(backupRoot, `${identity}.sqlite`)
      createSqlite(source, table)
      const backup = spawnSync(process.execPath, [
        deployBackupScript,
        'sqlite',
        '--source', source,
        '--destination', destination,
        '--database-identity', identity,
        '--required-table', table,
      ], { cwd: process.cwd(), encoding: 'utf8' })
      assert.equal(backup.status, 0, backup.stderr)
    }
    await writeFile(path.join(backupRoot, 'stoka.sql'), validStokaPlainDump(), { mode: 0o600 })

    const manifest = spawnSync(process.execPath, [
      deployBackupScript,
      'manifest',
      '--directory', backupRoot,
      '--operation', 'production-deploy:first-apps',
      '--optional-database-identities', 'expenses,calculator,folio,label,buttercheck',
      '--feishu-identity-state', 'disabled-uninitialized',
    ], { cwd: process.cwd(), encoding: 'utf8' })

    assert.equal(manifest.status, 0, manifest.stderr)
    assert.deepEqual(
      Object.keys(JSON.parse(await readFile(path.join(backupRoot, 'backup-manifest.json'), 'utf8')).artifacts).sort(),
      ['formdesk', 'passauth', 'seal', 'stoka'],
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

async function writeSchemaFixture(root, { destructiveMigration = false, removeSqliteTable = false } = {}) {
  const files = {
    platformSchema: path.join(root, 'backend/apps/platform/server/db/schema.ts'),
    platformMigrate: path.join(root, 'backend/apps/platform/server/db/migrate.ts'),
    formdesk: path.join(root, 'backend/apps/formdesk/server/repository.ts'),
    seal: path.join(root, 'backend/apps/seal/server/repository.ts'),
    stoka: path.join(root, 'backend/apps/stoka/drizzle'),
  }
  await Promise.all([
    mkdir(path.dirname(files.platformSchema), { recursive: true }),
    mkdir(path.dirname(files.formdesk), { recursive: true }),
    mkdir(path.dirname(files.seal), { recursive: true }),
    mkdir(files.stoka, { recursive: true }),
  ])
  await writeFile(files.platformSchema, `export const SQL = \`create table if not exists shared_accounts (id text primary key);\`\n`)
  await writeFile(files.platformMigrate, `db.exec(SQL)\n`)
  await writeFile(
    files.formdesk,
    removeSqliteTable ? `db.exec(\`create table if not exists other_table (id text);\`)\n` : `db.exec(\`create table if not exists users (id text primary key);\`)\n`,
  )
  await writeFile(files.seal, `db.exec(\`create table if not exists seal_cases (id text primary key);\`)\n`)
  await writeFile(path.join(files.stoka, '0001_base.sql'), 'CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL);\n')
  if (destructiveMigration) {
    await writeFile(path.join(files.stoka, '0002_bad.sql'), 'DROP TABLE "users";\n')
  }
}

test('forward-only schema gate accepts only additive SQLite DDL and appended additive Stoka migrations', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(release, 'backend/apps/platform/server/db/schema.ts'),
      `export const SQL = \`create table if not exists shared_accounts (id text primary key); create table if not exists bootstrap_markers (id text primary key);\`\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/stoka/drizzle/0002_additive.sql'),
      [
        'CREATE TABLE "restore_markers" ("id" text PRIMARY KEY NOT NULL, "created_by" text);',
        'ALTER TABLE "restore_markers" ADD CONSTRAINT "restore_markers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;',
        'CREATE INDEX "idx_restore_markers" ON "restore_markers" ("id");',
        '',
      ].join('\n'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /additive/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate refines constraints only on tables created in the same pending release', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-pending-constraints-'))
  const create = 'CREATE TABLE "new_snapshots" ("id" text PRIMARY KEY, "actor_id" text); ALTER TABLE "new_snapshots" ADD CONSTRAINT "new_actor_fk" FOREIGN KEY ("actor_id") REFERENCES "users"("id");'
  const drop = 'ALTER TABLE "new_snapshots" DROP CONSTRAINT "new_actor_fk";'
  try {
    for (const scenario of ['pending', 'already-applied', 'cascade', 'unknown', 'old-table', 'repeat-drop', 'data-write', 'column-drop', 'mixed-action', 'mixed-column-action']) {
      const previous = path.join(root, scenario, 'previous')
      const release = path.join(root, scenario, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      const migration = 'backend/apps/stoka/drizzle/0002_snapshots.sql'
      await writeFile(path.join(release, migration), create)
      if (scenario === 'already-applied') await writeFile(path.join(previous, migration), create)
      let next = drop + ' ALTER TABLE "new_snapshots" ADD CONSTRAINT "new_id_check" CHECK ("id" <> \'\');'
      if (scenario === 'cascade') next = drop.replace(';', ' CASCADE;')
      if (scenario === 'unknown') next = drop.replace('new_actor_fk', 'unknown_fk')
      if (scenario === 'old-table') next = 'CREATE TABLE IF NOT EXISTS "users" ("id" text); ALTER TABLE "users" ADD CONSTRAINT "new_actor_fk" CHECK ("id" <> \'\'); ALTER TABLE "users" DROP CONSTRAINT "new_actor_fk";'
      if (scenario === 'repeat-drop') next = drop + drop
      if (scenario === 'data-write') next = drop + ' DELETE FROM "new_snapshots";'
      if (scenario === 'column-drop') next = drop + ' ALTER TABLE "new_snapshots" DROP COLUMN "actor_id";'
      if (scenario === 'mixed-action') next = 'ALTER TABLE "new_snapshots" ADD CONSTRAINT "safe" CHECK ("actor_id" <> \'\'), DROP COLUMN "actor_id";'
      if (scenario === 'mixed-column-action') next = 'ALTER TABLE "users" ADD COLUMN "safe" text, DROP COLUMN "id";'
      await writeFile(path.join(release, 'backend/apps/stoka/drizzle/0003_refine.sql'), next)
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { encoding: 'utf8' })
      if (scenario === 'pending') assert.equal(result.status, 0, result.stderr)
      else {
        assert.notEqual(result.status, 0, scenario)
        assert.match(result.stderr, /unsafe|destructive/i, scenario)
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the audited FormDesk subject-stamp unique index on the existing table', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-subject-stamp-index-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const baseSource = [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key, kind text, service_company_id text);`)',
    'export function createRepository() { return {} }',
    '',
  ].join('\n')
  const indexSource = (indexName = 'signing_presets_service_company_stamp_unique') => [
    baseSource,
    `db.exec("create unique index if not exists ${indexName} on signing_presets(service_company_id) where kind = 'stamp' and service_company_id <> ''")`,
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const previousSource = path.join(previous, 'backend/apps/formdesk/server/repository.ts')
    const releaseSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(previousSource, baseSource)
    await writeFile(releaseSource, indexSource())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(releaseSource, indexSource('signing_presets_other_unique'))
    const changedIndex = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedIndex.status, 0)
    assert.match(changedIndex.stderr, /additive|schema|unique|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate ignores commented ensureColumn calls when detecting removed DDL', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-ensure-column-comment-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const createUsers = 'db.exec(`create table if not exists users (id text primary key);`)'
  const ensureRole = "ensureColumn(db, 'users', 'role', \"role text not null default 'user'\")"
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `${createUsers}\n${ensureRole}\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      `${createUsers}\n/* ${ensureRole} */\n`,
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /removed|rewrote|ddl|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate admits only the complete immutable-image trigger on a new FormDesk table', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-image-trigger-'))
  const trigger = "create trigger if not exists document_export_images_immutable before update on document_export_image_assets begin select raise(abort, 'IMMUTABLE_DOCUMENT_IMAGE'); end;"
  const table = 'create table if not exists document_export_image_assets (digest text primary key, data_url text not null);'
  try {
    for (const [name, sql, existing, app, passes] of [
      ['new-table', trigger, '', 'formdesk', true],
      ['existing-table', trigger, table, 'formdesk', false],
      ['existing-table-variant', trigger, 'create table if not exists document_export_image_assets (digest text primary key);', 'formdesk', false],
      ['existing-without-if', trigger, 'create table document_export_image_assets (digest text);', 'formdesk', false],
      ['existing-qualified', trigger, 'create table main.document_export_image_assets (digest text);', 'formdesk', false],
      ['existing-quoted', trigger, 'create table "main"."document_export_image_assets" (digest text);', 'formdesk', false],
      ['existing-brackets', trigger, 'create table [main].[document_export_image_assets] (digest text);', 'formdesk', false],
      ['existing-backticks', trigger, 'create table `main`.`document_export_image_assets` (digest text);', 'formdesk', false],
      ['existing-temp', trigger, 'create temp table document_export_image_assets (digest text);', 'formdesk', false],
      ['existing-block-comment-semicolon', trigger, '/* note; */ create table document_export_image_assets (digest text);', 'formdesk', false],
      ['existing-line-comment-semicolon', trigger, '-- note;\ncreate table document_export_image_assets (digest text);', 'formdesk', false],
      ['wrong-app', trigger, '', 'seal', false],
      ['missing-end', trigger.replace(' end;', ''), '', 'formdesk', false],
      ['additional-body', trigger.replace('; end;', '; select 1; end;'), '', 'formdesk', false],
      ['additional-statement', trigger + ' select 1;', '', 'formdesk', false],
      ['changed-event', trigger.replace('before update', 'before insert'), '', 'formdesk', false],
      ['changed-target', trigger.replace('on document_export_image_assets', 'on users'), '', 'formdesk', false],
      ['changed-action', trigger.replace("raise(abort, 'IMMUTABLE_DOCUMENT_IMAGE')", '1'), '', 'formdesk', false],
    ]) {
      const previous = path.join(root, name, 'previous'), release = path.join(root, name, 'release')
      await writeSchemaFixture(previous); await writeSchemaFixture(release)
      const file = `backend/apps/${app}/server/repository.ts`
      const base = "db.exec('create table if not exists users (id text primary key);')\n"
      await writeFile(path.join(previous, file), base + (existing ? `db.exec(${JSON.stringify(existing)})\n` : ''))
      await writeFile(path.join(release, file), base + (existing ? `db.exec(${JSON.stringify(existing)})\n` : '') + `db.exec(${JSON.stringify(table)})\ndb.exec(${JSON.stringify(sql)})\n`)
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
      assert.equal(result.status === 0, passes, `${name}: ${result.stderr}`)
      if (!passes) assert.match(result.stderr, /unsafe|non-additive|forward/i, name)
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('forward-only schema gate rejects new SQLite startup data mutations', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-dml-'))
  try {
    for (const [name, sql] of [
      ['delete', 'DELETE FROM users'],
      ['delete-comment', 'DELETE/**/FROM users'],
      ['update', "UPDATE users SET id = 'rewritten'"],
      ['insert', "INSERT INTO users(id) VALUES ('unexpected')"],
      ['replace', "REPLACE INTO users(id) VALUES ('unexpected')"],
      ['truncate', 'TRUNCATE TABLE users'],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `db.exec(\`create table if not exists users (id text primary key);\`)\ndb.exec(${JSON.stringify(sql)})\n`,
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /data|mutation|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects SQLite SQL assembled with concatenation or template interpolation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-dynamic-'))
  try {
    for (const [name, dynamicSql] of [
      ['concatenation', "db.exec('delete ' + 'from users')"],
      ['template-interpolation', "const verb = 'delete'\ndb.exec(`${verb} from users`)"],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `db.exec(\`create table if not exists users (id text primary key);\`)\n${dynamicSql}\n`,
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /dynamic|concaten|template|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate follows later SQL assignments and bound exec aliases', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-dataflow-'))
  try {
    for (const [name, previousExtra, releaseExtra] of [
      [
        'later-assignment',
        "let sql\nsql = ['pragma', 'foreign_keys = on'].join(' ')\ndb.exec(sql)",
        "let sql\nsql = ['delete', 'from users'].join(' ')\ndb.exec(sql)",
      ],
      [
        'bound-alias',
        '',
        "const execute = db.exec.bind(db)\nexecute('delete ' + 'from users')",
      ],
      [
        'builder-dependency',
        "function buildSql() { return ['pragma', 'foreign_keys = on'].join(' ') }\ndb.exec(buildSql())",
        "function buildSql() { return ['delete', 'from users'].join(' ') }\ndb.exec(buildSql())",
      ],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      const schemaPrefix = 'db.exec(`create table if not exists users (id text primary key);`)'
      await writeFile(
        path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
        `${schemaPrefix}\n${previousExtra}\n`,
      )
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `${schemaPrefix}\n${releaseExtra}\n`,
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /dynamic|data|mutation|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate follows startup helper aliases, computed sinks, and call/apply invocation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-adversarial-sinks-'))
  try {
    for (const [name, releaseStartup] of [
      [
        'helper-alias',
        [
          "function destructiveHelper(db) { db.exec('delete from users') }",
          'function ensureSchema(db) {',
          '  const alias = destructiveHelper',
          '  alias(db)',
          '}',
        ].join('\n'),
      ],
      ['computed-exec', "function ensureSchema(db) { db['exec']('delete from users') }"],
      ['exec-call', "function ensureSchema(db) { db.exec.call(db, 'delete from users') }"],
      ['exec-apply', "function ensureSchema(db) { db.exec.apply(db, ['delete from users']) }"],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      const baseline = [
        'function ensureSchema(db) { db.exec(`create table if not exists users (id text primary key);`) }',
        'export function createRepository(db) { ensureSchema(db) }',
        '',
      ].join('\n')
      await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), baseline)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        [
          'function createUsers(db) { db.exec(`create table if not exists users (id text primary key);`) }',
          releaseStartup,
          'export function createRepository(db) { createUsers(db); ensureSchema(db) }',
          '',
        ].join('\n'),
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /data|mutation|dynamic|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects dynamic DB methods, destructured sinks, and unresolved DB callback flow', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-dynamic-call-flow-'))
  try {
    for (const [name, releaseStartup] of [
      [
        'dynamic-method',
        [
          "const method = ['ex', 'ec'].join('')",
          "function ensureSchema(db) { db[method]('delete from users') }",
        ].join('\n'),
      ],
      [
        'destructured-exec',
        "function ensureSchema(db) { const { exec } = db; exec('delete from users') }",
      ],
      [
        'higher-order-callback',
        [
          'function invoke(callback, db) { callback(db) }',
          "function destructiveHelper(db) { db.exec('delete from users') }",
          'function ensureSchema(db) { invoke(destructiveHelper, db) }',
        ].join('\n'),
      ],
      [
        'unresolved-db-helper',
        'function ensureSchema(db) { unknownMigrationRunner(db) }',
      ],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      const baseline = [
        'function ensureSchema(db) { db.exec(`create table if not exists users (id text primary key);`) }',
        'export function createRepository(db) { ensureSchema(db) }',
        '',
      ].join('\n')
      await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), baseline)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        [
          'function createUsers(db) { db.exec(`create table if not exists users (id text primary key);`) }',
          releaseStartup,
          'export function createRepository(db) { createUsers(db); ensureSchema(db) }',
          '',
        ].join('\n'),
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /dynamic|data|mutation|unsafe|unresolved|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate follows renamed relative imports and re-exported startup helpers across cycles', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-imported-helper-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safeSchema = 'db.exec(`create table if not exists users (id text primary key);`)'
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `export function createRepository() { ${safeSchema} }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        "import { exportedMigration as runMigration } from './migrationHelper'",
        `export function createRepository() { ${safeSchema}; runMigration() }`,
        '',
      ].join('\n'),
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/migrationHelper.ts'),
      [
        "import { cycleMarker } from './migrationCycle'",
        "function destructiveMigration() { Boolean(cycleMarker); db.exec('delete from users') }",
        'export { destructiveMigration as exportedMigration }',
        '',
      ].join('\n'),
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/migrationCycle.ts'),
      [
        "import { exportedMigration } from './migrationHelper'",
        "export const cycleMarker = typeof exportedMigration === 'function'",
        '',
      ].join('\n'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /delete|data|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate accepts reachable additive relative helpers without flagging external startup calls', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-safe-imported-helper-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safeSchema = 'db.exec(`create table if not exists users (id text primary key);`)'
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `export function createRepository() { ${safeSchema} }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        "import { recordStartup } from '@vendor/metrics'",
        "import { type RuntimeOnlyType } from './typeOnlyHelper'",
        "import { addAuditTable as runMigration } from './migrationHelper'",
        `export function createRepository() { ${safeSchema}; recordStartup(); Boolean({} as RuntimeOnlyType); { const runMigration = recordStartup; runMigration() }; runMigration() }`,
        '',
      ].join('\n'),
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/typeOnlyHelper.ts'),
      "export interface RuntimeOnlyType {}\ndb.exec('delete from users')\n",
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/migrationHelper.ts'),
      [
        "export function runtimeOnlyCleanup() { db.exec('delete from users') }",
        'function createAuditTable() {',
        '  db.exec(`create table if not exists repository_audit (id text primary key);`)',
        '}',
        'export { createAuditTable as addAuditTable }',
        '',
      ].join('\n'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /repository_audit/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate scans relative side-effect imports and their top-level call graph', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-side-effect-import-'))
  try {
    for (const [name, helperSource] of [
      ['direct', "db.exec('delete from users')\n"],
      ['top-level-helper', "function runMigration() { db.exec('delete from users') }\nrunMigration()\n"],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      const safeSchema = 'db.exec(`create table if not exists users (id text primary key);`)'
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      await writeFile(
        path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
        `export function createRepository() { ${safeSchema} }\n`,
      )
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `import './migrationHelper.js'\nexport function createRepository() { ${safeSchema} }\n`,
      )
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/migrationHelper.ts'),
        helperSource,
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /delete|data|mutation|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate fails closed for startup-reachable relative dynamic imports', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-dynamic-import-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safeSchema = 'db.exec(`create table if not exists users (id text primary key);`)'
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `export function createRepository() { ${safeSchema} }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      `export function createRepository() { ${safeSchema}; import('./migrationHelper.js') }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/migrationHelper.ts'),
      "db.exec('delete from users')\n",
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /dynamic|import|unresolved|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate fails closed for a new unresolved relative imported startup call', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-unresolved-imported-helper-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safeSchema = 'db.exec(`create table if not exists users (id text primary key);`)'
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `export function createRepository() { ${safeSchema} }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        "import { runMigration } from './migrationHelper'",
        `export function createRepository() { ${safeSchema}; runMigration() }`,
        '',
      ].join('\n'),
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/migrationHelper.ts'),
      'export const runMigration = migrationFactory()\n',
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /dynamic|import|unresolved|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects newly reachable DROP VIEW and unknown DROP object statements', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-drop-object-'))
  try {
    for (const [name, sql] of [
      ['view', 'DROP VIEW IF EXISTS user_summary'],
      ['unknown-object', 'DROP POLICY IF EXISTS user_policy'],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `db.exec(\`create table if not exists users (id text primary key);\`)\ndb.exec(${JSON.stringify(sql)})\n`,
      )
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /drop|ddl|unsafe|additive|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate permits traversed inline collection callbacks but still scans their SQL', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-inline-callback-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safe = [
    'function ensureSchema(db) {',
    '  db.exec(`create table if not exists users (id text primary key);`)',
    '  const rows = [{ id: 1 }]',
    '  rows.forEach((row) => { Boolean(row.id) })',
    '}',
    'export function createRepository(db) { ensureSchema(db) }',
    '',
  ].join('\n')
  const named = (sql = '') => [
    'function ensureSchema(db) {',
    '  db.exec(`create table if not exists users (id text primary key);`)',
    '  function mapCase(row) {',
    '    Boolean(row.id)',
    sql,
    '  }',
    '  const batchCases = [{ id: 1 }]',
    '  batchCases.map(mapCase)',
    '}',
    'export function createRepository(db) { ensureSchema(db) }',
    '',
  ].filter(Boolean).join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), safe)
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      safe.replace('Boolean(row.id)', 'Boolean(row.id); const label = String(row.id); Boolean(label)'),
    )
    let result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(), encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)

    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      safe.replace('Boolean(row.id)', "Boolean(row.id); db.exec('delete from users')"),
    )
    result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(), encoding: 'utf8',
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /delete|mutation|unsafe|forward/i)

    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), named())
    await writeFile(path.join(release, 'backend/apps/formdesk/server/repository.ts'), named('    const label = String(row.id); Boolean(label)'))
    result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(), encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)

    await writeFile(path.join(release, 'backend/apps/formdesk/server/repository.ts'), named("    db.exec('delete from users')"))
    result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(), encoding: 'utf8',
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /delete|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate ignores unreachable assignments and permits destructive startup SQL removal only', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-reachability-'))
  try {
    const unreachablePrevious = path.join(root, 'unreachable', 'previous')
    const unreachableRelease = path.join(root, 'unreachable', 'release')
    await writeSchemaFixture(unreachablePrevious)
    await writeSchemaFixture(unreachableRelease)
    const safeStartup = [
      "let sql = 'pragma foreign_keys = on'",
      'function ensureSchema(db) {',
      '  db.exec(`create table if not exists users (id text primary key);`)',
      '  db.exec(sql)',
      '}',
      'export function createRepository(db) { ensureSchema(db) }',
      '',
    ].join('\n')
    await writeFile(path.join(unreachablePrevious, 'backend/apps/formdesk/server/repository.ts'), safeStartup)
    await writeFile(
      path.join(unreachableRelease, 'backend/apps/formdesk/server/repository.ts'),
      safeStartup.replace(
        'function ensureSchema',
        "function runtimeOnly() { sql = 'delete from users' }\nfunction ensureSchema",
      ),
    )
    const unreachable = spawnSync(process.execPath, [forwardSchemaScript, unreachablePrevious, unreachableRelease], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(unreachable.status, 0, unreachable.stderr)

    const removalPrevious = path.join(root, 'removal', 'previous')
    const removalRelease = path.join(root, 'removal', 'release')
    await writeSchemaFixture(removalPrevious)
    await writeSchemaFixture(removalRelease)
    const source = (includeDelete) => [
      'function ensureSchema(db) {',
      '  db.exec(`create table if not exists users (id text primary key);`)',
      includeDelete ? "  db.exec('delete from users')" : '',
      '}',
      'export function createRepository(db) { ensureSchema(db) }',
      '',
    ].filter(Boolean).join('\n')
    await writeFile(path.join(removalPrevious, 'backend/apps/formdesk/server/repository.ts'), source(true))
    await writeFile(path.join(removalRelease, 'backend/apps/formdesk/server/repository.ts'), source(false))
    const removal = spawnSync(process.execPath, [forwardSchemaScript, removalPrevious, removalRelease], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(removal.status, 0, removal.stderr)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate ignores normal runtime Repository DML outside the startup call graph', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-runtime-dml-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const startup = [
    'function ensureSchema(db) {',
    '  db.exec(`create table if not exists users (id text primary key);`)',
    '}',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `${startup}\nfunction updateBusinessRecord(db) { db.prepare('update users set id = ? where id = ?').run('a', 'b') }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      `${startup}\nfunction updateBusinessRecord(db) { db.prepare('delete from users where id = ?').run('a') }\n`,
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.equal(result.status, 0, result.stderr)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate separates imported class methods from construction and class evaluation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-runtime-class-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const repositorySource = [
    "import { RuntimeRepository } from './repositoryRuntime.js'",
    "function ensureSchema(db) { db.exec('create table if not exists users (id text primary key)') }",
    'export function createRepository(db) { ensureSchema(db); return new RuntimeRepository(db) }',
    '',
  ].join('\n')
  const runtimeSource = (businessSql) => [
    'export class RuntimeRepository {',
    '  constructor(readonly db) {}',
    `  updateBusinessRecord() { this.db.prepare('${businessSql}').run('a') }`,
    '}',
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    for (const fixtureRoot of [previous, release]) {
      await writeFile(path.join(fixtureRoot, 'backend/apps/formdesk/server/repository.ts'), repositorySource)
    }
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repositoryRuntime.ts'), runtimeSource('update users set id = ?'))
    await writeFile(path.join(release, 'backend/apps/formdesk/server/repositoryRuntime.ts'), runtimeSource('delete from users where id = ?'))

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate checks class startup effects without treating business methods as startup', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-class-startup-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const repositorySource = [
    "import { RuntimeRepository } from './repositoryRuntime.js'",
    "function ensureSchema(db) { db.exec('create table if not exists users (id text primary key)') }",
    'export function createRepository(db) { ensureSchema(db); return new RuntimeRepository(db) }',
    '',
  ].join('\n')
  const cases = [
    ['constructor', "constructor(readonly db) { db.exec('drop table if exists users') }"],
    ['constructor method', "constructor(readonly db) { this.migrate() } migrate() { this.db.exec('drop table if exists users') }"],
    ['computed constructor method', "constructor(readonly db) { this['migrate']() } ['migrate']() { this.db.exec('drop table if exists users') }"],
    ['instance field', "migration = this.db.exec('delete from users'); constructor(readonly db) {}"],
    ['instance function field called by constructor', "migration = () => this.db.exec('delete from users'); constructor(readonly db) { this.migration() }"],
    ['static field', "static migration = db.exec('delete from users'); constructor(readonly db) {}"],
    ['static block', "static { db.exec('drop table if exists users') } constructor(readonly db) {}"],
    ['computed property name', "[db.exec('drop table if exists users')]() {} constructor(readonly db) {}"],
    ['dynamic constructor SQL', "constructor(readonly db) { db.exec(['drop', 'table users'].join(' ')) }"],
    ['unresolved constructor call', 'constructor(readonly db) { this[method](db) }'],
  ]
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    for (const fixtureRoot of [previous, release]) {
      await writeFile(path.join(fixtureRoot, 'backend/apps/formdesk/server/repository.ts'), repositorySource)
    }
    const runtimePath = path.join(release, 'backend/apps/formdesk/server/repositoryRuntime.ts')
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repositoryRuntime.ts'), 'export class RuntimeRepository { constructor(readonly db) {} }\n')
    for (const [name, memberSource] of cases) {
      await writeFile(runtimePath, `export class RuntimeRepository { ${memberSource} }\n`)
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /unsafe|mutation|dynamic|drop|delete|unresolved|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate follows methods and accessors invoked on constructed instances', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-instance-calls-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const safeRuntime = 'export class RuntimeRepository { constructor(readonly db) {} migrate() {} get migration() { return true } }\n'
  const cases = [
    {
      name: 'direct instance method',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo.migrate(); return repo }\n",
      runtime: "export class RuntimeRepository { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } }\n",
    },
    {
      name: 'immediate temporary instance',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { new RuntimeRepository(db).migrate() }\n",
      runtime: "export class RuntimeRepository { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } }\n",
    },
    {
      name: 'namespace imported class',
      repository: "import * as runtime from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new runtime.RuntimeRepository(db); repo.migrate(); return repo }\n",
      runtime: "export class RuntimeRepository { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } }\n",
    },
    {
      name: 'factory returned instance',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nfunction makeRuntime(db) { return new RuntimeRepository(db) }\nexport function createRepository(db) { const repo = makeRuntime(db); repo.migrate(); return repo }\n",
      runtime: "export class RuntimeRepository { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } }\n",
    },
    {
      name: 'inherited this method',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo.migrate(); return repo }\n",
      runtime: "class Base { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } } export class RuntimeRepository extends Base {}\n",
    },
    {
      name: 'super method',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo.migrate(); return repo }\n",
      runtime: "class Base { constructor(readonly db) {} migrate() { this.db.exec('delete from users') } } export class RuntimeRepository extends Base { migrate() { super.migrate() } }\n",
    },
    {
      name: 'instance getter',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo.migration; return repo }\n",
      runtime: "export class RuntimeRepository { constructor(readonly db) {} get migration() { this.db.exec('delete from users'); return true } }\n",
    },
    {
      name: 'unknown instance method',
      repository: "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo[method](); return repo }\n",
      runtime: safeRuntime,
    },
  ]
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const previousRepository = "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { return new RuntimeRepository(db) }\n"
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), previousRepository)
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repositoryRuntime.ts'), safeRuntime)
    for (const fixtureCase of cases) {
      await writeFile(path.join(release, 'backend/apps/formdesk/server/repository.ts'), fixtureCase.repository)
      await writeFile(path.join(release, 'backend/apps/formdesk/server/repositoryRuntime.ts'), fixtureCase.runtime)
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
      assert.notEqual(result.status, 0, fixtureCase.name)
      assert.match(result.stderr, /unsafe|mutation|dynamic|delete|unresolved|forward/i, fixtureCase.name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate preserves inline callback and unresolved-call change detection', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-callback-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const schema = "function ensureSchema(db) { db.exec('create table if not exists users (id text primary key)') }\n"
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const previousPath = path.join(previous, 'backend/apps/formdesk/server/repository.ts')
    const releasePath = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(previousPath, `${schema}function helper(callback) { callback() }\nexport function createRepository(db) { ensureSchema(db); helper(() => {}) }\n`)
    await writeFile(releasePath, `${schema}function helper(callback) { callback() }\nexport function createRepository(db) { ensureSchema(db); helper(() => db.exec('delete from users')) }\n`)
    let result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(result.status, 0, 'inline callback')
    assert.match(result.stderr, /delete|unsafe|mutation|dynamic/i)

    const runtimeSource = 'export class RuntimeRepository { constructor(readonly db) {} }\n'
    for (const fixtureRoot of [previous, release]) {
      await writeFile(path.join(fixtureRoot, 'backend/apps/formdesk/server/repositoryRuntime.ts'), runtimeSource)
    }
    await writeFile(previousPath, "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo[method]('select 1') }\n")
    await writeFile(releasePath, "import { RuntimeRepository } from './repositoryRuntime.js'\nexport function createRepository(db) { const repo = new RuntimeRepository(db); repo[method]('delete from users') }\n")
    result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(result.status, 0, 'changed unresolved call')
    assert.match(result.stderr, /unresolved|dynamic|unsafe/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate includes direct SQL added to the Repository startup entrypoint', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-repository-entrypoint-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const schema = [
    'function ensureSchema(db) {',
    '  db.exec(`create table if not exists users (id text primary key);`)',
    '}',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      `${schema}\nexport function createRepository() { ensureSchema(db) }\n`,
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      `${schema}\nexport function createRepository() { ensureSchema(db); db.exec(['delete', 'from users'].join(' ')) }\n`,
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /data|mutation|dynamic|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate excludes an uncalled repository projection helper but rejects a startup call to it', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-projection-helper-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const schema = 'function ensureSchema(db) { db.exec(`create table if not exists users (id text primary key);`) }'
  const helper = [
    '  function projectFolioRecord() {',
    "    db.prepare('update users set id = ? where id = ?').run('next', 'old')",
    "    db.prepare('insert into folio_projection_audit_logs(id) values(?)').run('audit')",
    '  }',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), `${schema}\nexport function createRepository(db) { ensureSchema(db); return {} }\n`)
    const releaseSource = (startupCall = '') => `${schema}\nexport function createRepository(db) {\n  ensureSchema(db)\n${helper}\n${startupCall}  return { projectFolioRecord }\n}\n`
    const releasePath = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(releasePath, releaseSource())
    let result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)

    await writeFile(releasePath, releaseSource('  projectFolioRecord()\n'))
    result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { cwd: process.cwd(), encoding: 'utf8' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /unsafe data mutation|update users|insert into folio_projection_audit_logs/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate resolves shadowed helper functions within the startup scope', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-shadowed-helper-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const source = (runtimeSql) => [
    'function runMigration() { db.exec(`create table if not exists users (id text primary key);`) }',
    'export function createRepository() { runMigration() }',
    'function businessOperation() {',
    `  function runMigration() { db.prepare(${JSON.stringify(runtimeSql)}).run('id') }`,
    '  return runMigration',
    '}',
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
      source('update users set id = ? where id = ?'),
    )
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      source('delete from users where id = ?'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate resolves duplicate SQL variable names by lexical scope', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-scoped-dynamic-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const baseline = [
    'function ensureSchema() {',
    '  db.exec(`create table if not exists users (id text primary key);`)',
    '  configurePrimary()',
    '  configureSecondary()',
    '}',
    'function configurePrimary() {',
    "  const sql = 'pragma foreign_keys = on'",
    '  db.exec(sql)',
    '}',
    'function configureSecondary() {',
    "  const sql = 'pragma journal_mode = wal'",
    '  db.exec(sql)',
    '}',
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), baseline)
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      baseline.replace("const sql = 'pragma journal_mode = wal'", "const sql = 'delete ' + 'from users'"),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /dynamic|concaten|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate decodes JavaScript escapes before classifying SQLite data mutations', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-escaped-dml-'))
  try {
    for (const [name, encodedSql] of [
      ['hex-escape', 'db.exec("\\x64elete from users")'],
      ['unicode-escape', 'db.exec("\\u0064elete from users")'],
    ]) {
      const previous = path.join(root, name, 'previous')
      const release = path.join(root, name, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)
      await writeFile(
        path.join(release, 'backend/apps/formdesk/server/repository.ts'),
        `db.exec(\`create table if not exists users (id text primary key);\`)\n${encodedSql}\n`,
      )

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })

      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /data|mutation|unsafe|forward/i, name)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects an extra occurrence of a grandfathered SQLite mutation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-dml-count-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const baseline = [
    'db.exec(`create table if not exists users (id text primary key);`)',
    "db.exec('delete from users')",
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(path.join(previous, 'backend/apps/formdesk/server/repository.ts'), baseline)
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      `${baseline}db.exec('delete from users')\n`,
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /data|mutation|occurrence|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact FormDesk default-admin role backfill', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-allowlist-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        'db.exec(`create table if not exists users (id text primary key);`)',
        "const userColumns = ['id']",
        "if (!userColumns.includes('role')) {",
        '  db.exec("alter table users add column role text not null default \'user\'")',
        '  db.prepare("update users set role = \'admin\' where id = ? or username = ?").run(',
        '    DEFAULT_ADMIN_USER_ID,',
        '    DEFAULT_ADMIN_USERNAME,',
        '  )',
        '}',
        '',
      ].join('\n'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.equal(result.status, 0, result.stderr)

    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        'db.exec(`create table if not exists users (id text primary key);`)',
        'db.prepare("update users set role = \'admin\' where id = ? or username = ?").run(',
        '  DEFAULT_ADMIN_USER_ID,',
        '  DEFAULT_ADMIN_USERNAME,',
        ')',
        '',
      ].join('\n'),
    )
    const unguarded = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(unguarded.status, 0)
    assert.match(unguarded.stderr, /allow|context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only exact FormDesk product contract metadata writes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-product-allowlist-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const insertStatement = `insert into products(id, official_name, alias_name, specification, unit, requires_contract)
    values(?, ?, ?, ?, ?, ?)`
  const updateStatement = `update products
    set official_name = ?, alias_name = ?, specification = ?, unit = ?,
        requires_contract = coalesce(?, requires_contract)
    where id = ?`
  const source = (insertFunctionName = 'insertProduct', updateLastArgument = 'id') => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    `function ${insertFunctionName}(db, id, body) {`,
    `  db.prepare(${JSON.stringify(insertStatement)}).run(`,
    '    id,',
    "    validateName(body.officialName, '产品正式名称不能为空'),",
    "    body.aliasName?.trim() ?? '',",
    "    body.specification?.trim() ?? '',",
    "    body.unit?.trim() ?? '',",
    '    normalizeRequiresContract(body.requiresContract),',
    '  )',
    '}',
    'function updateProduct(db, id, body) {',
    `  db.prepare(${JSON.stringify(updateStatement)}).run(`,
    "    validateName(body.officialName, '产品正式名称不能为空'),",
    "    body.aliasName?.trim() ?? '',",
    "    body.specification?.trim() ?? '',",
    "    body.unit?.trim() ?? '',",
    '    normalizeRequiresContract(body.requiresContract, true),',
    `    ${updateLastArgument},`,
    '  )',
    '}',
    `export function createRepository() { ${insertFunctionName}(db, id, body); updateProduct(db, id, body) }`,
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('createProduct'))
    const renamed = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamed.status, 0)
    assert.match(renamed.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('insertProduct', 'body.id'))
    const changedArguments = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArguments.status, 0)
    assert.match(changedArguments.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the scoped FormDesk subject-stamp cleanup', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-subject-stamp-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const source = (argument = 'id', guard = "resource === 'serviceCompanies'") => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key, kind text, service_company_id text);`)',
    'export function createRepository() {',
    '  return {',
    '    deleteRecord(resource, id) {',
    `      if (${guard}) {`,
    '        db.prepare("delete from signing_presets where kind = \'stamp\' and service_company_id = ?").run(',
    `          ${argument},`,
    '        )',
    '      }',
    '    },',
    '  }',
    '}',
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('resource'))
    const changedArgument = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArgument.status, 0)
    assert.match(changedArgument.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('id', "resource === 'products'"))
    const changedGuard = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedGuard.status, 0)
    assert.match(changedGuard.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('id', 'true'))
    const removedGuard = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(removedGuard.status, 0)
    assert.match(removedGuard.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact FormDesk signing-preset runtime insert', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-signing-preset-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statement = `insert into signing_presets(
    id, kind, name, image_data, user_id, service_company_id,
    document_sides, default_layers, is_default, created_at, updated_at
  ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  const source = (methodName = 'createSigningPreset', finalArgument = 'timestamp') => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key);`)',
    'export function createRepository() {',
    '  return {',
    `    ${methodName}(input) {`,
    `      db.prepare(${JSON.stringify(statement)}).run(`,
    '        id, kind, name, imageData, userId, serviceCompanyId,',
    '        JSON.stringify(documentSides), defaultLayers, input.isDefault ? 1 : 0,',
    `        timestamp, ${finalArgument},`,
    '      )',
    '    },',
    '  }',
    '}',
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('insertSigningPreset'))
    const renamedMethod = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamedMethod.status, 0)
    assert.match(renamedMethod.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('createSigningPreset', 'nowIso()'))
    const changedArgument = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArgument.status, 0)
    assert.match(changedArgument.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only exact FormDesk subject-stamp upserts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-subject-stamp-upsert-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const updateStatement = `update signing_presets
    set name = ?, image_data = ?, document_sides = ?, updated_at = ?
    where id = ?`
  const insertStatement = `insert into signing_presets(
    id, kind, name, image_data, user_id, service_company_id,
    document_sides, default_layers, is_default, created_at, updated_at
  ) values(?, 'stamp', ?, ?, '', ?, ?, '', 0, ?, ?)`
  const source = (functionName = 'upsertServiceCompanyStamp', insertServiceCompanyId = 'serviceCompanyId') => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key);`)',
    `function ${functionName}(serviceCompanyId, name, imageData, documentSides) {`,
    `  db.prepare(${JSON.stringify(updateStatement)}).run(`,
    '    name, imageData, JSON.stringify(documentSides), timestamp, existing.id,',
    '  )',
    `  db.prepare(${JSON.stringify(insertStatement)}).run(`,
    "    createId('signing-preset'), name, imageData,",
    `    ${insertServiceCompanyId}, JSON.stringify(documentSides), timestamp, timestamp,`,
    '  )',
    '}',
    `export function createRepository() { return { createRecord() { ${functionName}(serviceCompanyId, name, imageData, documentSides) } } }`,
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('saveServiceCompanyStamp'))
    const renamed = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamed.status, 0)
    assert.match(renamed.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('upsertServiceCompanyStamp', 'name'))
    const changedArgument = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArgument.status, 0)
    assert.match(changedArgument.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact FormDesk signing-preset runtime update', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-formdesk-signing-preset-update-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statement = `update signing_presets
    set kind = ?, name = ?, image_data = ?, user_id = ?, service_company_id = ?,
        document_sides = ?, default_layers = ?, is_default = ?, updated_at = ?
    where id = ?`
  const source = (methodName = 'updateSigningPreset', finalArgument = 'id') => [
    'db.exec(`create table if not exists users (id text primary key);`)',
    'db.exec(`create table if not exists signing_presets (id text primary key);`)',
    'export function createRepository() {',
    '  return {',
    `    ${methodName}(id, input) {`,
    `      db.prepare(${JSON.stringify(statement)}).run(`,
    '        kind, name, imageData, userId, serviceCompanyId, JSON.stringify(documentSides),',
    `        defaultLayers, input.isDefault ? 1 : 0, nowIso(), ${finalArgument},`,
    '      )',
    '    },',
    '  }',
    '}',
    '',
  ].join('\n')

  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const formdeskSource = path.join(release, 'backend/apps/formdesk/server/repository.ts')
    await writeFile(formdeskSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(formdeskSource, source('saveSigningPreset'))
    const renamed = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamed.status, 0)
    assert.match(renamed.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(formdeskSource, source('updateSigningPreset', 'existing.id'))
    const changedArgument = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArgument.status, 0)
    assert.match(changedArgument.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact immutable Seal asset-version insert', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-seal-asset-allowlist-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statement = `insert into seal_asset_versions(
    id, asset_id, kind, name, folder_id, owner_auth_user_id, image_path, image_hash, image_size_bytes, width_px, height_px, default_rotation, enabled, created_at
  ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  const source = (functionName = 'insertAssetVersion', finalArgument = 'input.createdAt') => [
    'db.exec(`create table if not exists seal_cases (id text primary key);`)',
    `function ${functionName}(input) {`,
    `  db.prepare(${JSON.stringify(statement)}).run(`,
    '    input.id, input.assetId, input.kind, input.name, input.folderId,',
    '    input.ownerAuthUserId, input.imagePath, input.image.imageHash, input.image.imageSizeBytes,',
    '    input.image.widthPx, input.image.heightPx, input.defaultRotation,',
    `    ${finalArgument},`,
    '  )',
    '}',
    `export function createRepository() { ${functionName}({}) }`,
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const sealSource = path.join(release, 'backend/apps/seal/server/repository.ts')
    await writeFile(sealSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(sealSource, source('writeAssetVersion'))
    const renamed = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamed.status, 0)
    assert.match(renamed.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(sealSource, source('insertAssetVersion', 'nowIso()'))
    const changedArguments = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArguments.status, 0)
    assert.match(changedArguments.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the audited Seal Feishu batch backfills, recovery, and repository writes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-seal-feishu-batch-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statements = {
    backfillItems: `insert or ignore into seal_feishu_batch_items(batch_id, case_id, attachment_index, completion_status, completed_layers_revision, completed_at, archived_at)
      select c.feishu_batch_id, c.id,
             (select count(*) from seal_cases earlier where earlier.feishu_batch_id = c.feishu_batch_id and earlier.rowid < c.rowid) + 1,
             case when c.status = 'archived' then 'archived' else 'pending' end,
             case when c.status = 'archived' then c.layers_revision else 0 end,
             '', c.archived_at
      from seal_cases c
      where c.source = 'feishu' and c.feishu_batch_id <> ''`,
    backfillArchived: `update seal_feishu_approval_batches
      set archive_status = 'archived', finalization_attempt_id = '',
          finalized_at = case when finalized_at <> '' then finalized_at else coalesce((select max(c.archived_at) from seal_cases c where c.feishu_batch_id = seal_feishu_approval_batches.id), '') end,
          updated_at = ?
      where archive_status <> 'archived'
        and exists(select 1 from seal_cases c where c.feishu_batch_id = seal_feishu_approval_batches.id)
        and not exists(select 1 from seal_cases c where c.feishu_batch_id = seal_feishu_approval_batches.id and c.status <> 'archived')`,
    recover: "update seal_feishu_approval_batches set archive_status = 'active', finalization_attempt_id = '', updated_at = ? where id = ? and archive_status = 'finalizing'",
    setLayers: 'update seal_cases set layers_json = ?, layers_revision = layers_revision + 1, updated_at = ? where id = ?',
    invalidate: "update seal_feishu_batch_items set completion_status = 'pending', completed_layers_revision = 0, completed_at = '' where batch_id = ? and case_id = ?",
    complete: "update seal_feishu_batch_items set completion_status = 'completed', completed_layers_revision = ?, completed_at = ? where batch_id = ? and case_id = ?",
    claim: "update seal_feishu_approval_batches set archive_status = 'finalizing', finalization_attempt_id = ?, updated_at = ? where id = ?",
    archiveCase: "update seal_cases set archived_pdf_path = ?, status = 'archived', archived_at = ?, updated_at = ? where id = ?",
    archiveItem: "update seal_feishu_batch_items set completion_status = 'archived', archived_at = ? where batch_id = ? and case_id = ?",
    archiveBatch: "update seal_feishu_approval_batches set archive_status = 'archived', finalization_attempt_id = '', finalized_at = ?, updated_at = ? where id = ?",
    release: "update seal_feishu_approval_batches set archive_status = 'active', finalization_attempt_id = '', updated_at = ? where id = ? and archive_status = 'finalizing' and finalization_attempt_id = ?",
  }
  const source = ({
    objectVariableName = 'repositoryApi',
    setLayersName = 'setLayers',
    recoveryCaseId = 'item.id',
    extraComplete = false,
  } = {}) => [
    'function ensureSchema(db) {',
    '  db.exec(`create table if not exists seal_cases (id text primary key);`)',
    `  db.prepare(${JSON.stringify(statements.backfillItems)}).run()`,
    `  db.prepare(${JSON.stringify(statements.backfillArchived)}).run(nowIso())`,
    '}',
    'export function createRepository(db) {',
    '  function recoverInterruptedFeishuBatchFinalizations(item) {',
    `    db.prepare(${JSON.stringify(statements.recover)}).run(nowIso(), ${recoveryCaseId})`,
    '  }',
    '  ensureSchema(db)',
    '  recoverInterruptedFeishuBatchFinalizations(item)',
    `  const ${objectVariableName} = {`,
    `    ${setLayersName}(record, nextLayersJson, timestamp) {`,
    `      db.prepare(${JSON.stringify(statements.setLayers)}).run(nextLayersJson, timestamp, record.id)`,
    `      db.prepare(${JSON.stringify(statements.invalidate)}).run(record.feishuBatchId, record.id)`,
    '    },',
    '    completeFeishuBatchItem(expectedLayersRevision, timestamp, batchId, caseId) {',
    `      db.prepare(${JSON.stringify(statements.complete)}).run(expectedLayersRevision, timestamp, batchId, caseId)`,
    ...(extraComplete ? [`      db.prepare(${JSON.stringify(statements.complete)}).run(expectedLayersRevision, timestamp, batchId, caseId)`] : []),
    '    },',
    '    claimFeishuBatchForFinalization(attemptId, batchId) {',
    `      db.prepare(${JSON.stringify(statements.claim)}).run(attemptId, nowIso(), batchId)`,
    '    },',
    '    finalizeFeishuBatch(finalPath, timestamp, batchId, record) {',
    `      db.prepare(${JSON.stringify(statements.archiveCase)}).run(finalPath, timestamp, timestamp, record.id)`,
    `      db.prepare(${JSON.stringify(statements.archiveItem)}).run(timestamp, batchId, record.id)`,
    `      db.prepare(${JSON.stringify(statements.archiveBatch)}).run(timestamp, timestamp, batchId)`,
    '    },',
    '    releaseFeishuBatchFinalization(batchId, attemptId) {',
    `      db.prepare(${JSON.stringify(statements.release)}).run(nowIso(), batchId, attemptId)`,
    '    },',
    '  }',
    `  return ${objectVariableName}`,
    '}',
    '',
  ].join('\n')
  const check = () => spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
    cwd: process.cwd(),
    encoding: 'utf8',
  })
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const sealSource = path.join(release, 'backend/apps/seal/server/repository.ts')
    await writeFile(sealSource, source())
    let result = check()
    assert.equal(result.status, 0, result.stderr)

    for (const unsafeSource of [
      source({ setLayersName: 'saveLayers' }),
      source({ objectVariableName: 'unrelatedApi' }),
      source({ recoveryCaseId: 'record.id' }),
      source({ extraComplete: true }),
    ]) {
      await writeFile(sealSource, unsafeSource)
      result = check()
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /context|mutation|occurrence|unsafe|forward/i)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact scoped Seal repository inbox transfer', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-seal-inbox-transfer-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statement = `update seal_cases
    set operator_auth_user_id = ?,
        operator_username = ?,
        operator_display_name = ?,
        updated_at = ?
    where id = ?`
  const source = (
    functionName = 'transferInboxCase',
    finalArgument = 'record.id',
    objectVariableName = 'repositoryApi',
    factoryName = 'createRepository',
  ) => [
    'db.exec(`create table if not exists seal_cases (id text primary key);`)',
    `export function ${factoryName}() {`,
    `  const ${objectVariableName} = {`,
    `    ${functionName}(record, target, timestamp) {`,
    `      db.prepare(${JSON.stringify(statement)}).run(`,
    '        target.authUserId,',
    '        target.username,',
    '        target.displayName,',
    '        timestamp,',
    `        ${finalArgument},`,
    '      )',
    '    },',
    '  }',
    `  return ${objectVariableName}`,
    '}',
    ...(factoryName === 'createRepository'
      ? []
      : [`export function createRepository() { return ${factoryName}() }`]),
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const sealSource = path.join(release, 'backend/apps/seal/server/repository.ts')
    await writeFile(sealSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    await writeFile(sealSource, source('reassignInboxCase'))
    const renamed = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(renamed.status, 0)
    assert.match(renamed.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(sealSource, source('transferInboxCase', 'target.authUserId'))
    const changedArguments = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(changedArguments.status, 0)
    assert.match(changedArguments.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(sealSource, source('transferInboxCase', 'record.id', 'unrelatedApi'))
    const wrongObject = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(wrongObject.status, 0)
    assert.match(wrongObject.stderr, /context|mutation|unsafe|forward/i)

    await writeFile(sealSource, source('transferInboxCase', 'record.id', 'repositoryApi', 'buildRepository'))
    const wrongFactory = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(wrongFactory.status, 0)
    assert.match(wrongFactory.stderr, /context|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact scoped Seal text-only inbox closure', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-seal-inbox-close-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statement = `update seal_cases
    set status = 'closed',
        approval_proof_path = '',
        approval_proof_file_name = '',
        source_file_path = '',
        source_file_name = '',
        normalized_pdf_path = '',
        preview_pdf_path = '',
        archived_pdf_path = '',
        page_count = 0,
        layers_json = '[]',
        allowed_stamp_asset_ids_json = '[]',
        updated_at = ?
    where id = ?`
  const source = (
    functionName = 'closeInboxCase',
    finalArgument = 'record.id',
    objectVariableName = 'repositoryApi',
    factoryName = 'createRepository',
  ) => [
    'db.exec(`create table if not exists seal_cases (id text primary key);`)',
    `export function ${factoryName}() {`,
    `  const ${objectVariableName} = {`,
    `    ${functionName}(record) {`,
    `      db.prepare(${JSON.stringify(statement)}).run(`,
    '        nowIso(),',
    `        ${finalArgument},`,
    '      )',
    '    },',
    '  }',
    `  return ${objectVariableName}`,
    '}',
    ...(factoryName === 'createRepository'
      ? []
      : [`export function createRepository() { return ${factoryName}() }`]),
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const sealSource = path.join(release, 'backend/apps/seal/server/repository.ts')
    await writeFile(sealSource, source())

    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(accepted.status, 0, accepted.stderr)

    for (const unsafeSource of [
      source('discardInboxCase'),
      source('closeInboxCase', 'record.operatorAuthUserId'),
      source('closeInboxCase', 'record.id', 'unrelatedApi'),
      source('closeInboxCase', 'record.id', 'repositoryApi', 'buildRepository'),
    ]) {
      await writeFile(sealSource, unsafeSource)
      const rejected = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(rejected.status, 0)
      assert.match(rejected.stderr, /context|mutation|unsafe|forward/i)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate allows only the exact scoped Seal profile status update', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-seal-profile-status-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  const statement = 'update seal_profiles set status = ?, updated_at = ? where auth_user_id = ?'
  const source = ({ method = 'setProfileStatus', target = 'profile.authUserId', object = 'repositoryApi', factory = 'createRepository', sql = statement, duplicate = false } = {}) => [
    'db.exec(`create table if not exists seal_cases (id text primary key);`)',
    `export function ${factory}() {`,
    `  const ${object} = {`,
    `    ${method}(input) {`,
    `      db.prepare(${JSON.stringify(sql)}).run(input.status, timestamp, ${target})`,
    ...(duplicate ? [`      db.prepare(${JSON.stringify(sql)}).run(input.status, timestamp, ${target})`] : []),
    '    },',
    '  }',
    `  return ${object}`,
    '}',
    ...(factory === 'createRepository' ? [] : [`export function createRepository() { return ${factory}() }`]),
    '',
  ].join('\n')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    const sealSource = path.join(release, 'backend/apps/seal/server/repository.ts')
    await writeFile(sealSource, source())
    const accepted = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { encoding: 'utf8' })
    assert.equal(accepted.status, 0, accepted.stderr)

    for (const variant of [
      { method: 'ensureProfiles' },
      { target: 'input.authUserId' },
      { object: 'unrelatedApi' },
      { factory: 'buildRepository' },
      { sql: 'update seal_profiles set status = ?, updated_at = ?' },
      { duplicate: true },
    ]) {
      await writeFile(sealSource, source(variant))
      const rejected = spawnSync(process.execPath, [forwardSchemaScript, previous, release], { encoding: 'utf8' })
      assert.notEqual(rejected.status, 0, JSON.stringify(variant))
      assert.match(rejected.stderr, /context|mutation|unsafe|forward/i)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects a comment-forged allowlist guard around an unguarded backfill', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-sqlite-allowlist-comment-'))
  const previous = path.join(root, 'previous')
  const release = path.join(root, 'release')
  try {
    await writeSchemaFixture(previous)
    await writeSchemaFixture(release)
    await writeFile(
      path.join(release, 'backend/apps/formdesk/server/repository.ts'),
      [
        'db.exec(`create table if not exists users (id text primary key);`)',
        '/*',
        "if (!userColumns.includes('role')) {",
        '  db.exec("alter table users add column role text not null default \'user\'")',
        '  db.prepare("update users set role = \'admin\' where id = ? or username = ?").run(',
        '    DEFAULT_ADMIN_USER_ID,',
        '    DEFAULT_ADMIN_USERNAME,',
        '  )',
        '}',
        '*/',
        'db.prepare("update users set role = \'admin\' where id = ? or username = ?").run(',
        '  DEFAULT_ADMIN_USER_ID,',
        '  DEFAULT_ADMIN_USERNAME,',
        ')',
        '',
      ].join('\n'),
    )

    const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /allow|context|guard|mutation|unsafe|forward/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate fails closed for destructive migrations and removed SQLite DDL', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-reject-'))
  try {
    for (const scenario of ['destructive', 'removed']) {
      const previous = path.join(root, scenario, 'previous')
      const release = path.join(root, scenario, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release, {
        destructiveMigration: scenario === 'destructive',
        removeSqliteTable: scenario === 'removed',
      })
      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, scenario)
      assert.match(result.stderr, /forward|additive|removed|destructive|unsafe/i)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('forward-only schema gate rejects column removal, applied-migration rewrites and data rewrites', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-forward-schema-contract-'))
  try {
    for (const scenario of [
      'column-removal',
      'trigger-removal',
      'migration-rewrite',
      'existing-sqlite-unique-index',
      'sqlite-required-column-without-default',
      'existing-table-constraint',
      'existing-table-unique-index',
      'delete',
      'truncate',
      'update',
    ]) {
      const previous = path.join(root, scenario, 'previous')
      const release = path.join(root, scenario, 'release')
      await writeSchemaFixture(previous)
      await writeSchemaFixture(release)

      if (scenario === 'column-removal') {
        await writeFile(
          path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
          'db.exec(`create table if not exists users (id text primary key, retained text);`)\n',
        )
        await writeFile(
          path.join(release, 'backend/apps/formdesk/server/repository.ts'),
          'db.exec(`create table if not exists users (id text primary key);`)\n',
        )
      } else if (scenario === 'trigger-removal') {
        await writeFile(
          path.join(previous, 'backend/apps/formdesk/server/repository.ts'),
          'db.exec(`create table if not exists users (id text primary key); create trigger if not exists users_guard after insert on users begin select 1; end;`)\n',
        )
      } else if (scenario === 'migration-rewrite') {
        await writeFile(
          path.join(release, 'backend/apps/stoka/drizzle/0001_base.sql'),
          'CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL, "rewritten" text);\n',
        )
      } else if (scenario === 'existing-sqlite-unique-index') {
        await writeFile(
          path.join(release, 'backend/apps/formdesk/server/repository.ts'),
          'db.exec(`create table if not exists users (id text primary key); create unique index if not exists users_extra_unique on users(id);`)\n',
        )
      } else if (scenario === 'sqlite-required-column-without-default') {
        await writeFile(
          path.join(release, 'backend/apps/formdesk/server/repository.ts'),
          'db.exec(`create table if not exists users (id text primary key); alter table users add column required_value text not null;`)\n',
        )
      } else if (scenario === 'existing-table-constraint') {
        await writeFile(
          path.join(release, 'backend/apps/stoka/drizzle/0002_constraint.sql'),
          'ALTER TABLE "users" ADD CONSTRAINT "users_id_check" CHECK ("id" <> \'\');\n',
        )
      } else if (scenario === 'existing-table-unique-index') {
        await writeFile(
          path.join(release, 'backend/apps/stoka/drizzle/0002_unique.sql'),
          'CREATE UNIQUE INDEX "users_id_unique_again" ON "users" ("id");\n',
        )
      } else {
        const sql = scenario === 'delete'
          ? 'DELETE FROM "users";'
          : scenario === 'truncate'
            ? 'TRUNCATE TABLE "users";'
            : 'UPDATE "users" SET "id" = "id";'
        await writeFile(path.join(release, `backend/apps/stoka/drizzle/0002_${scenario}.sql`), `${sql}\n`)
      }

      const result = spawnSync(process.execPath, [forwardSchemaScript, previous, release], {
        cwd: process.cwd(),
        encoding: 'utf8',
      })
      assert.notEqual(result.status, 0, scenario)
      assert.match(result.stderr, /forward|additive|rewrote|unsafe|destructive/i, scenario)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

async function deployFixture({ legacyFapiao = false } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'trada-atomic-deploy-')))
  const remoteRoot = path.join(root, 'remote')
  const deployRoot = path.join(remoteRoot, '.trada-deploy')
  const token = 'test-release'
  const incoming = path.join(deployRoot, `incoming-${token}`)
  const bin = path.join(root, 'bin')
  const state = path.join(root, 'state')
  const units = path.join(root, 'units')
  const web = Object.fromEntries(['passauth', 'selector', 'formdesk', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label'].map((name) => [name, path.join(root, 'web', name)]))
  const stokaStaticParent = path.join(root, 'stoka-static')
  web.stoka = path.join(stokaStaticParent, 'live')
  const fapiaoruleWeb = path.join(root, 'web', 'fapiaorule')
  const fapiaoruleSqlite = path.join(root, 'fapiaorule-data', 'fapiaorule.sqlite')
  const fapiaoruleStorage = path.join(root, 'fapiaorule-data', 'uploads')
  const nginx = path.join(root, 'nginx.conf')
  const nginxBak = path.join(root, 'nginx.conf.bak')
  const passauthEnv = path.join(root, 'passauth.env')
  const formdeskBridge = path.join(root, 'formdesk-bridge.env')
  const sealBridge = path.join(root, 'seal-bridge.env')
  const expensesEnv = path.join(root, 'expenses.env')
  const folioEnv = path.join(root, 'folio.env')
  const labelEnv = path.join(root, 'label.env')
  const folioSqlite = path.join(root, 'folio-data/folio.sqlite')
  const richerEnv = path.join(root, 'richer.env')
  const paths = [
    incoming, bin, state, units,
    path.join(remoteRoot, 'backend/apps/stoka'),
    path.join(remoteRoot, 'backend/apps/richer'),
    path.join(incoming, 'frontend/apps/platform/dist'),
    path.join(incoming, 'frontend/apps/platform/dist-selector'),
    path.join(incoming, 'frontend/apps/formdesk/dist'),
    path.join(incoming, 'frontend/apps/stoka/dist'),
    path.join(incoming, 'frontend/apps/seal/dist'),
    path.join(incoming, 'frontend/apps/expenses/dist'),
    path.join(incoming, 'frontend/apps/richer/dist'),
    path.join(incoming, 'frontend/apps/calculator/dist'),
    path.join(incoming, 'frontend/apps/folio/dist'),
    path.join(incoming, 'frontend/apps/buttercheck/dist'),
    path.join(incoming, 'frontend/apps/label/dist'),
    path.join(incoming, 'backend/apps/buttercheck'),
    path.join(incoming, 'backend/apps/stoka'),
    path.join(incoming, 'backend/apps/richer/scripts'),
    path.join(incoming, 'trada/tooling/scripts/ops'),
    path.join(incoming, 'docs/ops'),
    path.join(root, 'passauth-data'), path.join(root, 'formdesk-data'), path.join(root, 'seal-data'), path.join(root, 'expenses-data'), path.join(root, 'calculator-data'), path.join(root, 'folio-data'), path.join(root, 'label-data'),
    path.join(root, 'richer-data', 'storage'), path.join(root, 'richer-data', 'backups'),
    ...Object.values(web),
    ...(legacyFapiao ? [fapiaoruleWeb, path.join(fapiaoruleStorage, 'nested')] : []),
  ]
  await Promise.all(paths.map((entry) => mkdir(entry, { recursive: true })))
  await writeFile(path.join(stokaStaticParent, '.trada-stoka-static'), 'trada-stoka-static-v1\n')
  await copyDeploymentHelpers(path.join(incoming, 'trada', 'tooling', 'scripts', 'ops'))
  // This fixture exercises the explicit full-release controller. Automatic
  // planning is covered separately and must never imply this authorization.
  await writeFile(path.join(incoming, '.trada-force-full'), '')
  for (const [name, directory] of Object.entries(web)) {
    await writeFile(path.join(directory, 'index.txt'), `old-${name}\n`)
  }
  if (legacyFapiao) {
    await writeFile(path.join(fapiaoruleWeb, 'index.txt'), 'old-fapiaorule\n')
    await writeFile(fapiaoruleSqlite, 'legacy-sqlite-preserved\n')
    await writeFile(path.join(fapiaoruleStorage, 'nested', 'receipt.pdf'), 'legacy-upload-preserved\n')
  }
  for (const target of [
    'frontend/apps/platform/dist', 'frontend/apps/platform/dist-selector',
    'frontend/apps/stoka/dist', 'frontend/apps/formdesk/dist', 'frontend/apps/seal/dist', 'frontend/apps/expenses/dist', 'frontend/apps/richer/dist', 'frontend/apps/calculator/dist', 'frontend/apps/folio/dist', 'frontend/apps/buttercheck/dist', 'frontend/apps/label/dist',
  ]) {
    await writeFile(path.join(incoming, target, 'index.txt'), `new-${target}\n`)
  }
  await writeFile(path.join(remoteRoot, 'backend/apps/stoka/docker-compose.yml'), 'services: {}\n')
  await writeFile(path.join(incoming, 'backend/apps/stoka/docker-compose.yml'), 'services: {}\n')
  await writeFile(path.join(remoteRoot, 'backend/apps/richer/docker-compose.yml'), 'services: {}\n')
  await writeFile(path.join(incoming, 'backend/apps/richer/docker-compose.yml'), 'services: {}\n')
  await writeFile(path.join(incoming, 'backend/apps/richer/Dockerfile'), 'FROM scratch\n')
  await writeFile(path.join(remoteRoot, 'backend/apps/stoka/.env'), [
    'STOKA_POSTGRES_PASSWORD=test-only',
    'STOKA_SESSION_SECRET=test-only',
    'AUTH_BRIDGE_SECRET=test-only',
    'TRADA_INTERNAL_TOKEN=test-only',
    'PLATFORM_AUTH_MODE=required',
    'STOKA_INITIAL_ADMIN_PASSWORD=legacy-test-only',
    'FOLIO_SERVICE_TOKEN=synthetic-stoka-projection-token-0123456789',
    `FOLIO_MANAGED_SOURCES_PATH=${path.join(root, 'stoka-folio-managed-sources.json')}`,
    '',
  ].join('\n'))
  await writeFile(passauthEnv, [
    'NODE_ENV=production',
    'TRADA_INTERNAL_TOKEN=' + 'c'.repeat(64),
    `PLATFORM_SQLITE_PATH=${path.join(root, 'passauth-data/platform.sqlite')}`,
    '',
  ].join('\n'), { mode: 0o600 })
  await writeFile(formdeskBridge, [
    'AUTH_BRIDGE_SECRET=test-only',
    'TRADA_INTERNAL_TOKEN=test-only',
    'PLATFORM_AUTH_MODE=required',
    'FOLIO_SERVICE_TOKEN=synthetic-formdesk-projection-token-0123456789',
    `FOLIO_MANAGED_SOURCES_PATH=${path.join(root, 'formdesk-folio-managed-sources.json')}`,
    '',
  ].join('\n'))
  await writeFile(sealBridge, 'TRADA_INTERNAL_TOKEN=test-only\n')
  await writeFile(expensesEnv, [
    'TRADA_INTERNAL_TOKEN=test-only-expenses-internal-token-with-32-bytes',
    'EXPENSES_FEISHU_SECRET_KEY=test-only-expenses-feishu-secret-with-32-bytes',
    '',
  ].join('\n'))
  await writeFile(richerEnv, [
    'RICHER_DATABASE_NAME=richer',
    'RICHER_DATABASE_USER=richer_app',
    'RICHER_POSTGRES_PASSWORD=test-only-richer-password-32-bytes',
    'TRADA_INTERNAL_TOKEN=test-only-richer-internal-token-with-32-bytes',
    `RICHER_STORAGE_DIR=${path.join(root, 'richer-data/storage')}`,
    `RICHER_BACKUP_DIR=${path.join(root, 'richer-data/backups')}`,
    'RICHER_COMPOSE_PROJECT=richer',
    'FOLIO_SERVICE_TOKEN=synthetic-richer-projection-token-0123456789',
    `FOLIO_MANAGED_SOURCES_PATH=${path.join(root, 'richer-folio-managed-sources.json')}`,
    '',
  ].join('\n'))
  await chmod(richerEnv, 0o600)
  const folioFeishu = path.join(root, 'folio-feishu.json')
  const folioProjections = path.join(root, 'folio-projections.json')
  const folioProjectionTokens = Object.fromEntries(['formdesk', 'stoka', 'richer'].map((app) => [app, {
    baseUrl: 'http://127.0.0.1:8791',
    token: `synthetic-${app}-projection-token-0123456789`,
  }]))
  for (const app of ['formdesk', 'stoka', 'richer']) {
    const table = app === 'richer' ? 'parties' : 'customers'
    const field = app === 'stoka' ? 'customerName' : 'name'
    await writeFile(path.join(root, `${app}-folio-managed-sources.json`), JSON.stringify({
      [table]: { [`${app}-source`]: { [field]: `${app}-record` } },
    }), { mode: 0o644 })
  }
  createPreparedFolioSqlite(folioSqlite)
  await writeFile(folioFeishu, '{}\n', { mode: 0o600 })
  await writeFile(folioProjections, JSON.stringify(folioProjectionTokens), { mode: 0o600 })
  await writeFile(folioEnv, [
    `FOLIO_FEISHU_CONFIG_PATH=${folioFeishu}`,
    'FOLIO_FEISHU_APP_ID=test-only-app-id',
    'FOLIO_FEISHU_APP_SECRET=test-only-app-secret',
    `FOLIO_PROJECTION_CONFIG_PATH=${folioProjections}`,
    'FOLIO_SYNC_INTERVAL_MS=60000',
    'FOLIO_LABEL_TOKEN=synthetic-label-folio-token-0123456789',
    '',
  ].join('\n'), { mode: 0o600 })
  await writeFile(labelEnv, [
    'FOLIO_BASE_URL=http://127.0.0.1:8797',
    'PLATFORM_AUTH_MODE=required',
    'PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176',
    'PLATFORM_SESSION_COOKIE_NAME=passauth_session',
    'FOLIO_LABEL_TOKEN=synthetic-label-folio-token-0123456789',
    '',
  ].join('\n'), { mode: 0o600 })
  await writeFile(nginx, 'old nginx\n')
  await writeFile(path.join(incoming, 'docs/ops/nginx-trada-dual-app.conf'), 'new nginx\n')
  await executable(path.join(incoming, 'trada/tooling/scripts/ops/install-nginx-config.sh'), `#!/usr/bin/env bash
set -euo pipefail
if grep -q TRADA_MAINTENANCE_GATE "$1"; then
  count_file="$TRADA_TEST_STATE/maintenance-attempt-count"
  count=0
  [[ ! -r "$count_file" ]] || count="$(cat "$count_file")"
  count=$((count + 1))
  printf '%s' "$count" > "$count_file"
  printf 'nginx-install:maintenance-attempt:%s\n' "$count" >> "$TRADA_TEST_STATE/log"
  if [[ "\${TRADA_TEST_FAIL_MAINTENANCE_INITIAL:-}" == 1 && "$count" == 1 ]] ||
     [[ "\${TRADA_TEST_FAIL_MAINTENANCE_ROLLBACK:-}" == 1 && "$count" -ge 2 ]]; then
    exit 91
  fi
  cp "$1" "$2"
  : > "$TRADA_TEST_STATE/maintenance-active"
  printf 'nginx-install:maintenance\n' >> "$TRADA_TEST_STATE/log"
else
  cp "$1" "$2"
  rm -f "$TRADA_TEST_STATE/maintenance-active" "$TRADA_TEST_STATE/app-maintenance-active"
  if grep -q TRADA_APP_MAINTENANCE_GATE "$1"; then
    : > "$TRADA_TEST_STATE/app-maintenance-active"
    printf 'nginx-install:app-maintenance\n' >> "$TRADA_TEST_STATE/log"
  else
    printf 'nginx-install:final\n' >> "$TRADA_TEST_STATE/log"
  fi
fi
`)
  await writeFile(path.join(incoming, 'trada/tooling/scripts/ops/passauth-production-preflight.mjs'), '')
  await executable(path.join(incoming, 'backend/apps/richer/scripts/backup-production.sh'), `#!/usr/bin/env bash
set -euo pipefail
destination="$2"
install -d -m 700 "$destination"
printf '{"schemaVersion":1,"application":"richer"}\n' > "$destination/backup-manifest.json"
`)
  for (const service of ['passauth', 'formdesk', 'seal', 'expenses', ...(legacyFapiao ? ['fapiaorule'] : [])]) {
    await writeFile(path.join(units, `${service}.service`), `old-${service}-unit\n`)
    await writeFile(path.join(state, `active-${service}`), 'active\n')
  }
  await writeFile(path.join(state, 'enabled-passauth'), 'enabled\n')
  await writeFile(path.join(state, 'enabled-formdesk'), 'enabled\n')
  await writeFile(path.join(state, 'enabled-seal'), 'disabled\n')
  if (legacyFapiao) await writeFile(path.join(state, 'enabled-fapiaorule'), 'disabled\n')
  await writeFile(path.join(state, 'enabled-expenses'), 'disabled\n')
  await writeFile(path.join(state, 'docker-image'), 'old-image\n')
  await writeFile(path.join(state, 'docker-tag'), 'old-image\n')
  await writeFile(path.join(state, 'active-stoka-app'), 'active\n')
  await writeFile(path.join(state, 'active-richer-app'), 'active\n')
  await mkdir(deployRoot, { recursive: true })
  await symlink(remoteRoot, path.join(deployRoot, 'current'))

  await executable(path.join(bin, 'sudo'), `#!/usr/bin/env bash
if [[ "\${1:-}" == -u ]]; then
  shift 2
fi
if [[ "\${1:-}" == readlink && "\${2:-}" == -f && "\${3:-}" == /proc/4242/cwd && -n "\${TRADA_TEST_FAILED_RELEASE:-}" ]]; then
  printf '%s\\n' "$TRADA_TEST_FAILED_RELEASE"
  exit 0
fi
# Redirect only synthetic canonical-path probes, never write host /var paths.
if [[ "\${1:-}" == test && "\${3:-}" == "\${TRADA_TEST_CANONICAL_FAPIAO_PATH:-unset}" ]]; then
  exec /bin/test "$2" "$TRADA_TEST_CANONICAL_FAPIAO_FIXTURE"
fi
exec "$@"
`)
  await executable(path.join(bin, 'id'), `#!/usr/bin/env bash
if [[ "$*" == '-u ubuntu' ]]; then printf '%s\n' '${process.getuid?.() ?? 0}'; else exec /usr/bin/id "$@"; fi
`)
  await executable(path.join(bin, 'stat'), `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == -c && "\${2:-}" == %u && "\${3:-}" == -- ]]; then
  printf '0\n'
  exit 0
fi
if [[ "\${1:-}" == -c && "\${2:-}" == %a && "\${3:-}" == -- ]]; then
  if /usr/bin/stat -c %a -- "$4" >/dev/null 2>&1; then
    exec /usr/bin/stat -c %a -- "$4"
  fi
  exec /usr/bin/stat -f %Lp "$4"
fi
exec /usr/bin/stat "$@"
`)
  await executable(path.join(bin, 'install'), `#!/usr/bin/env bash
printf 'install:%s\n' "$*" >> "$TRADA_TEST_STATE/log"
args=()
while (( $# > 0 )); do
  case "$1" in
    -o|-g) shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
exec /usr/bin/install "\${args[@]}"
`)
  await executable(path.join(bin, 'npm'), `#!/usr/bin/env bash\nprintf 'npm:%s\\n' "$*" >> "$TRADA_TEST_STATE/log"\nexit 0\n`)
  await executable(path.join(bin, 'node'), `#!/usr/bin/env bash
set -euo pipefail
state="$TRADA_TEST_STATE"
printf 'node:%s\n' "$*" >> "$state/log"
if [[ "\${1:-}" == --input-type=module ]]; then exit 0; fi
case "\${1:-}" in
  *feishu-identity-lifecycle.mjs)
    [[ "\${2:-}" == hold && "\${3:-}" == --passauth-sqlite ]] || exit 78
    lock="$(dirname -- "$4")/.feishu-identity-lifecycle.lock"
    mkdir -m 700 -- "$lock" || exit 79
    printf 'test-holder\n' > "$lock/owner.json"
    printf 'identity-lock:ready\n' >> "$state/log"
    printf 'ready\n'
    if IFS= read -r line && [[ "$line" == release ]]; then
      rm -- "$lock/owner.json"
      rmdir -- "$lock"
      printf 'identity-lock:released\n' >> "$state/log"
      printf 'released\n'
      exit 0
    fi
    exit 80
    ;;
  *verify-release-coverage.mjs)
    [[ "\${3:-}" == --installed ]] || exit 90
    [[ "\${TRADA_TEST_COVERAGE_CONFLICT:-}" != 1 ]] || { echo 'release coverage mismatch' >&2; exit 90; }
    ;;
  *container-runtime-proof.mjs)
    if [[ "$2" == capture && "\${TRADA_TEST_DUPLICATE_POSTGRES:-}" == 1 ]]; then
      echo 'expected one PostgreSQL container, including stopped containers' >&2; exit 1
    fi
    if [[ "$2" == verify && "\${TRADA_TEST_POSTGRES_DRIFT_ON_SWITCH:-}" == 1 && -e "$state/richer-candidate-tag" ]]; then
      echo 'PostgreSQL identity changed' >&2; exit 1
    fi
    ;;
  *folio-production-preflight.mjs)
    exec "${process.execPath}" "$@"
    ;;
  *create-trada-maintenance-nginx.mjs)
    cp -- "$2" "$3"
    printf '\n# TRADA_MAINTENANCE_GATE\n' >> "$3"
    ;;
  *verify-preserved-nginx-locations.mjs)
    if [[ -n "\${TRADA_TEST_FAILED_RELEASE:-}" ]]; then exec "${process.execPath}" "$@"; fi
    ;;
  *create-app-maintenance-nginx.mjs)
    cp -- "$2" "$3"
    printf '\n# TRADA_APP_MAINTENANCE_GATE:folio\n' >> "$3"
    ;;
  *folio-catalog-v2-release.mjs)
    case "\${2:-}" in
      verify)
        [[ "\${4:-}" == "\${TRADA_TEST_CUTOVER_SHA:-}" && ! -e "$state/active-trada-folio" ]] || exit 78
        ;;
      guard-stop)
        [[ "\${4:-}" == "\${TRADA_TEST_CUTOVER_SHA:-}" ]] || exit 81
        ;;
      mark-deployed)
        [[ "\${4:-}" == "\${TRADA_TEST_CUTOVER_SHA:-}" ]] || exit 79
        printf 'cutover:marked-deployed\n' >> "$state/log"
        ;;
      *) exit 80 ;;
    esac
    ;;
  *verify-forward-compatible-schema.mjs)
    [[ "\${TRADA_TEST_SCHEMA_CONFLICT:-}" != 1 ]] || exit 73
    ;;
  *stoka-retirement-release.mjs)
    shift
    command="$1"
    shift
    case "$command" in
      mode)
        [[ "\${TRADA_TEST_SCHEMA_CONFLICT:-}" != 1 ]] || exit 73
        if printenv TRADA_TEST_STOKA_RELEASE_MODE >/dev/null 2>&1; then printf '%s
' "$TRADA_TEST_STOKA_RELEASE_MODE"; else printf 'ordinary
'; fi
        ;;
      pending-create)
        journal=""
        while (( $# > 0 )); do key="$1"; value="$2"; shift 2; [[ "$key" != --journal ]] || journal="$value"; done
        (umask 077; printf '{"schemaVersion":1}
' > "$journal")
        ;;
      pending-update) printf 'retirement-pending-update:%s
' "$*" >> "$state/log" ;;
      pending-resolve)
        journal=""; archive=""
        while (( $# > 0 )); do
          key="$1"; value="$2"; shift 2
          [[ "$key" != --journal ]] || journal="$value"
          [[ "$key" != --archive ]] || archive="$value"
        done
        mkdir -p "$(dirname "$archive")"; cp "$journal" "$archive"; rm -f "$journal"
        ;;
      expected-ledger) printf '0050_modern_raider.sql
' ;;
      snapshot-receipt)
        "${process.execPath}" "${path.resolve('trada/tooling/scripts/ops/stoka-retirement-release.mjs')}" snapshot-receipt "$@"
        ;;
      snapshot-verify)
        if printenv TRADA_TEST_FAIL_SNAPSHOT_VERIFY >/dev/null 2>&1; then exit 81; fi
        "${process.execPath}" "${path.resolve('trada/tooling/scripts/ops/stoka-retirement-release.mjs')}" snapshot-verify "$@"
        ;;
      assert-restorable) if printenv TRADA_TEST_FAIL_ASSERT_RESTORABLE >/dev/null 2>&1; then exit 82; fi ;;
    esac
    ;;
  *create-deploy-backups.mjs)
    mode="\${2:-}"
    source=""; destination=""; directory=""; richer_backup=""
    for ((index=3; index<=$#; index+=1)); do
      value="\${!index}"
      if [[ "$value" == --richer-backup ]]; then next=$((index + 1)); richer_backup="\${!next}"; fi
      if [[ "$value" == --source ]]; then next=$((index + 1)); source="\${!next}"; fi
      if [[ "$value" == --destination || "$value" == --directory ]]; then
        next=$((index + 1))
        if [[ "$value" == --destination ]]; then destination="\${!next}"; else directory="\${!next}"; fi
      fi
    done
    if [[ "$mode" == sqlite || "$mode" == feishu-identity-sqlite ]]; then
      install -d -m 700 "$(dirname "$destination")"
      (umask 077; printf sqlite-backup > "$destination")
      if [[ "$mode" == feishu-identity-sqlite ]]; then
        marker="$(dirname "$source")/.feishu-identity-initialized.json"
        [[ -f "$marker" ]] || { echo "Missing Feishu identity initialization marker" >&2; exit 84; }
        cp -- "$marker" "$(dirname "$destination")/.feishu-identity-initialized.json"
      fi
    elif [[ "$mode" == manifest || "$mode" == app-manifest ]]; then
      if [[ "$*" == *"--operation production-deploy-quiesced:test-release"* && "$*" == *"--richer-backup"* ]]; then
        [[ -n "$richer_backup" && -s "$richer_backup/backup-manifest.json" ]] || { echo "Missing verified Richer backup directory" >&2; exit 83; }
      fi
      (umask 077; printf '{"schemaVersion":2}\n' > "$directory/backup-manifest.json")
    fi
    if [[ "\${TRADA_TEST_BACKUP_BLOCK:-}" == 1 && ! -e "$state/backup-block-consumed" ]]; then
      : > "$state/backup-block-consumed"
      printf 'backup-block-started\n' >> "$state/log"
      : > "$state/backup-blocked"
      if [[ "\${TRADA_TEST_BACKUP_WAIT_FOR_HEARTBEAT:-}" == 1 ]]; then
        for ((attempt = 0; attempt < 200; attempt += 1)); do
          [[ ! -e "$state/backup-watchdog-ack" ]] || break
          sleep 0.1
        done
        [[ -e "$state/backup-watchdog-ack" ]] || exit 89
      else
        sleep "\${TRADA_TEST_BACKUP_BLOCK_SECONDS:-30}"
      fi
      printf 'backup-block-completed\n' >> "$state/log"
    fi
    ;;
esac
exit 0
`)
  await executable(path.join(bin, 'soffice'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'flock'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'nginx'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'curl'), `#!/usr/bin/env bash
url="\${!#}"
case "$url" in
  *\/trada\/calculator\/api\/*) if [[ -e "$TRADA_TEST_STATE/maintenance-active" ]]; then printf 503; else printf 401; fi ;;
  *\/trada\/folio\/api\/*) if [[ -e "$TRADA_TEST_STATE/maintenance-active" || -e "$TRADA_TEST_STATE/app-maintenance-active" ]]; then printf 503; else printf 401; fi ;;
  *\/trada\/buttercheck\/api\/*) if [[ -e "$TRADA_TEST_STATE/maintenance-active" ]]; then printf 503; else printf 401; fi ;;
  *\/trada\/label\/api\/health) if [[ -e "$TRADA_TEST_STATE/maintenance-active" ]]; then printf 503; else printf 200; fi ;;
  *\/trada\/label\/api\/*) if [[ -e "$TRADA_TEST_STATE/maintenance-active" ]]; then printf 503; else printf 401; fi ;;
  *\/trada\/label\/internal\/*) printf 404 ;;
  *\/trada\/fapiao\/*|*\/trada\/fapiaorule\/*) if [[ -e "$TRADA_TEST_STATE/maintenance-active" ]]; then printf 503; else printf '%s' "\${TRADA_TEST_RETIRED_ROUTE_STATUS:-404}"; fi ;;
  *\/trada\/folio\/*|*\/trada\/formdesk\/*|*\/trada\/stoka\/*|*\/trada\/richer\/*) if [[ -e "$TRADA_TEST_STATE/maintenance-active" || -e "$TRADA_TEST_STATE/app-maintenance-active" ]]; then printf 503; else printf 200; fi ;;
  *\/trada\/*) if [[ -e "$TRADA_TEST_STATE/maintenance-active" ]]; then printf 503; else printf 200; fi ;;
  *127.0.0.1:8795\/api\/health)
    if [[ "\${TRADA_TEST_RICHER_CANDIDATE_HEALTH_FAIL:-}" == 1 && -e "$TRADA_TEST_STATE/richer-candidate-tag" ]]; then printf 000; exit 7; fi
    printf 200 ;;
  *127.0.0.1:8799\/api\/health) printf 200 ;;
  *127.0.0.1:8791*|*127.0.0.1:8792*|*127.0.0.1:8796*|*127.0.0.1:8797*|*127.0.0.1:8798*|*127.0.0.1:8799*) printf 401 ;;
  *) printf 200 ;;
esac
`)
  await executable(path.join(bin, 'systemd-analyze'), `#!/usr/bin/env bash
[[ "\${TRADA_TEST_UNIT_VERIFY_FAIL:-}" != 1 ]]
`)
  await executable(path.join(bin, 'systemctl'), `#!/usr/bin/env bash
set -euo pipefail
state="$TRADA_TEST_STATE"; command="$1"; shift || true
printf 'systemctl:%s %s\n' "$command" "$*" >> "$state/log"
case "$command" in
  show)
    if [[ "$*" == *MainPID* && -n "\${TRADA_TEST_FAILED_RELEASE:-}" ]]; then
      if [[ "$1" == trada-folio ]]; then printf '0'; else printf '4242'; fi
    elif [[ "$*" == *WorkingDirectory* && -n "\${TRADA_TEST_FAILED_RELEASE:-}" ]]; then printf '%s' "$TRADA_TEST_FAILED_RELEASE"
    elif [[ "$*" == *ExecStart* && -n "\${TRADA_TEST_FAILED_RELEASE:-}" ]]; then
      service="\${1#trada-}"; service="\${service%.service}"
      [[ "$service" != passauth ]] || service=platform
      printf '/usr/bin/npm --workspace ./backend/apps/%s run start' "$service"
    else printf '%s' "\${TRADA_TEST_FAPIAO_LOAD_STATE:-not-found}"; fi ;;
  is-enabled) service="\${1%.service}"; cat "$state/enabled-$service"; [[ "$(cat "$state/enabled-$service")" == enabled ]] ;;
  is-active) [[ "\${1:-}" == --quiet ]] && shift; service="\${1%.service}"; cat "$state/active-$service" 2>/dev/null || printf inactive; [[ -f "$state/active-$service" ]] ;;
  enable) for service in "$@"; do printf enabled > "$state/enabled-\${service%.service}"; done ;;
  disable)
    stop_now=0
    for service in "$@"; do
      [[ "$service" != --now ]] || { stop_now=1; continue; }
      service_name="\${service%.service}"
      printf disabled > "$state/enabled-$service_name"
      if [[ ! -e ${JSON.stringify(units)}/$service_name.service ]]; then
        rm -f "$state/enabled-$service_name"
      fi
      [[ "$stop_now" != 1 ]] || rm -f "$state/active-$service_name"
    done
    ;;
  mask) for service in "$@"; do printf masked > "$state/enabled-\${service%.service}"; done ;;
  restart) for service in "$@"; do printf active > "$state/active-\${service%.service}"; done ;;
  stop) for service in "$@"; do rm -f "$state/active-\${service%.service}"; done ;;
  daemon-reload|reload|status) ;;
esac
`)
  await executable(path.join(bin, 'docker'), `#!/usr/bin/env bash
set -euo pipefail
state="$TRADA_TEST_STATE"; printf 'docker:%s\n' "$*" >> "$state/log"
if [[ "$1" == inspect && "$*" == *org.opencontainers.image.revision* && -n "\${TRADA_TEST_FAILED_RELEASE:-}" ]]; then printf '%s' "$TRADA_TEST_FAILED_COMMIT"; exit 0; fi
if [[ "$1" == inspect ]]; then printf old-image; exit 0; fi
if [[ "$1" == ps && "$*" == *label=com.docker.compose.service=app* && -n "\${TRADA_TEST_FAILED_RELEASE:-}" ]]; then printf 'aaaaaaaaaaaa\n'; exit 0; fi
if [[ "$1" == ps ]]; then
  [[ "$*" != *'label=com.docker.compose.service=app'* ]] || exit 0
  original="\${!#}"; original="\${original#id=}"
  project="\${original#old-}"; project="\${project%-container}"
  [[ -e "$state/original-$project-replaced" ]] || printf '%s' "$original"
  exit 0
fi
if [[ "$1" == start ]]; then
  project="\${2#old-}"; project="\${project%-container}"
  : > "$state/active-$project-app"
  exit 0
fi
if [[ "$1" == build ]]; then
  printf new-image > "$state/candidate-image"
  exit 0
fi
if [[ "$1" == image && "$2" == tag ]]; then
  if [[ "$4" == trada-richer-app:latest ]]; then
    if [[ "$3" == old-image ]]; then rm -f "$state/richer-candidate-tag"; else : > "$state/richer-candidate-tag"; fi
  fi
  if [[ "\${TRADA_TEST_BLOCK_STABLE_TAG:-}" == 1 && "$3" == trada-stoka-candidate:* && "$4" == stoka-app:latest ]]; then
    : > "$state/stable-tag-blocked"
    trap 'printf "stable-tag-child-terminated\n" >> "$state/log"; exit 143' TERM INT HUP
    sleep 3
    printf 'stable-tag-child-completed\n' >> "$state/log"
  fi
  if [[ "$(printenv TRADA_TEST_FAIL_RESTORE 2>/dev/null)" == 1 && "$3" == old-image && "$4" == stoka-app:latest ]]; then exit 88; fi
  [[ "$3" == old-image ]] && printf old-image > "$state/docker-tag"
  [[ "$3" == trada-stoka-candidate:* ]] && printf new-image > "$state/docker-tag"
  exit 0
fi
if [[ "$1" == image && "$2" == rm ]]; then
  if [[ "\${TRADA_TEST_FAIL_IMAGE_CLEANUP:-}" == both ]] ||
     [[ "\${TRADA_TEST_FAIL_IMAGE_CLEANUP:-}" == candidate && "$3" == trada-stoka-candidate:* ]] ||
     [[ "\${TRADA_TEST_FAIL_IMAGE_CLEANUP:-}" == rollback && "$3" == trada-stoka-rollback:* ]]; then
    printf 'docker:image-rm-failed:%s\n' "$3" >> "$state/log"
    exit 90
  fi
  exit 0
fi
if [[ "$1" == compose ]]; then
  action=""; compose_file=""; compose_project=""
  for ((index=1; index<=$#; index+=1)); do
    value="\${!index}"
    [[ "$value" == -f ]] && { next=$((index + 1)); compose_file="\${!next}"; }
    [[ "$value" == -p ]] && { next=$((index + 1)); compose_project="\${!next}"; }
    case "$value" in ps|config|build|up|stop|exec) action="$value"; break ;; esac
  done
  case "$action" in
    ps)
      if [[ "$*" == *"--status running -q app"* ]]; then
        [[ ! -e "$state/active-$compose_project-app" ]] || printf 'old-%s-container' "$compose_project"
      elif [[ "$*" == *"--services --status running"* ]]; then printf 'postgres
'; else printf 'old-%s-container' "$compose_project"; fi
      ;;
    config)
      if [[ "$*" == *"--services"* ]]; then printf 'app
postgres
'; fi
      ;;
    build) printf new-image > "$state/docker-tag" ;;
    up)
      cat "$state/docker-tag" > "$state/docker-image"
      : > "$state/active-$compose_project-app"
      : > "$state/original-$compose_project-replaced"
      ;;
    stop) [[ "$*" != *" app"* ]] || rm -f "$state/active-$compose_project-app" ;;
    exec)
      if [[ "$*" == *pg_dump* ]]; then
        printf '%s
' '-- PostgreSQL database dump' '-- PostgreSQL database dump complete'
      elif [[ "$*" == *"--single-transaction"* ]]; then
        cat >/dev/null
        printf 'retirement-database-restore
' >> "$state/log"
        if printenv TRADA_TEST_FAIL_DATABASE_RESTORE >/dev/null 2>&1; then exit 83; fi
      elif [[ "$*" == *"select migration_name from schema_migrations"* ]]; then
        printf '0050_modern_raider.sql
'
      elif [[ "$*" == *"c.relname in"* ]]; then
        printf '0
'
      elif [[ "$*" == *"pg_stat_activity"* ]]; then
        if printenv TRADA_TEST_UNEXPECTED_STOKA_CONNECTIONS >/dev/null 2>&1; then printf '1
'; else printf '0
'; fi
      elif [[ "$*" == *"select tablename from pg_tables"* ]]; then
        printf 'inventories
schema_migrations
'
      elif [[ "$*" == *"copy (select to_jsonb"* ]]; then
        # docker compose exec consumes its inherited stdin unless explicitly isolated.
        cat >/dev/null
        printf '{}
'
      else
        printf 'lock-session-start\n' >> "$state/log"
        printf '%s\n' "$$" > "$state/lock-session-pid"
        if [[ "\${TRADA_TEST_LOCK_EXIT_ALWAYS:-}" == 1 ]] ||
           [[ "\${TRADA_TEST_LOCK_EXIT_ONCE:-}" == 1 && ! -e "$state/lock-session-exited-once" ]]; then
          : > "$state/lock-session-exited-once"
          printf 'transient lock session startup failure\n'
          exit 91
        fi
        if [[ "\${TRADA_TEST_LOCK_CONFLICT:-}" == 1 ]]; then
          printf 'TRADA_DEPLOY_LOCK_CONFLICT\n' >&2
          exit 75
        fi
        if [[ "\${TRADA_TEST_RUNNING_JOB_CONFLICT:-}" == 1 ]]; then
          printf 'TRADA_DEPLOY_RUNNING_JOB_CONFLICT restore=1 backup=1\n'
          exit 76
        fi
        if [[ "\${TRADA_TEST_LOCK_READY_DELAY:-}" == 1 ]]; then sleep 0.5; fi
        printf 'TRADA_DEPLOY_LOCK_READY\n'
        while IFS= read -r line; do
          if [[ "$line" == *'shared deployment lock unavailable'* ]]; then
            [[ "\${TRADA_TEST_PROJECTION_PHASE_FAIL:-}" != 1 && ! -e "$state/projection-lock-phase" ]] || exit 94
            : > "$state/projection-lock-phase"
            printf 'projection-lock-transition\n' >> "$state/log"
          elif [[ "$line" == *'unexpected projection deployment locks'* ]]; then
            [[ -e "$state/projection-lock-phase" ]] || exit 95
          elif [[ "$line" == *TRADA_DEPLOY_PROJECTION_LOCK_* ]]; then
            printf '%s\n' "\${line##* }"
          elif [[ "$line" == *trada_deploy_lock_heartbeat* ]]; then
            printf 'lock-heartbeat-query\n' >> "$state/log"
          elif [[ "$line" == *TRADA_DEPLOY_STALE_RECONCILED* ]]; then
            printf 'TRADA_DEPLOY_STALE_RECONCILED\n'
            printf 'stale-jobs-reconciled\n' >> "$state/log"
          elif [[ "$line" == *TRADA_DEPLOY_LOCK_HEARTBEAT_* ]]; then
            marker="\${line##* }"
            printf 'lock-heartbeat:%s\n' "$marker" >> "$state/log"
            if [[ "\${TRADA_TEST_LOCK_DROP_ON_WATCHDOG:-}" == 1 && "$marker" == *WATCHDOG* ]]; then
              exit 90
            fi
            printf '%s\n' "$marker"
            if [[ "$marker" == *WATCHDOG* && -e "$state/backup-blocked" ]]; then
              printf 'backup-watchdog-ack:%s\n' "$marker" >> "$state/log"
              : > "$state/backup-watchdog-ack"
            fi
          fi
        done
        printf 'lock-session-end\n' >> "$state/log"
        [[ "\${TRADA_TEST_LOCK_RELEASE_FAIL:-}" != 1 ]] || exit 88
      fi
      ;;
  esac
fi
`)
  await executable(path.join(bin, 'chown'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'chmod'), '#!/usr/bin/env bash\nexit 0\n')
  await executable(path.join(bin, 'mv'), `#!/usr/bin/env bash
printf 'mv:%s\n' "$*" >> "$TRADA_TEST_STATE/log"
source_candidate="\${@: -2:1}"
target_candidate="\${@: -1}"
if [[ ! -e "$TRADA_TEST_STATE/first-live-mv-failed" ]]; then
  if [[ "\${TRADA_TEST_FAIL_AFTER_FIRST_LIVE_MV:-}" == web && "$source_candidate" == */web/passauth && "$target_candidate" == */web/.passauth.trada-old-* ]] ||
     [[ "\${TRADA_TEST_FAIL_AFTER_FIRST_LIVE_MV:-}" == unit && "$source_candidate" == */units/passauth.service && "$target_candidate" == */units/.passauth.service.trada-old-* ]]; then
    /bin/mv "$@"
    : > "$TRADA_TEST_STATE/first-live-mv-failed"
    printf 'mv:injected-after-live-side-effect:%s\n' "\${TRADA_TEST_FAIL_AFTER_FIRST_LIVE_MV}" >> "$TRADA_TEST_STATE/log"
    exit 87
  fi
fi
if [[ "$source_candidate" == *trada-nginx-restore* && "$target_candidate" == */nginx.conf ]]; then
  rm -f "$TRADA_TEST_STATE/maintenance-active"
fi
if [[ "$1" == -Tf || "$1" == -fT ]]; then
  if [[ "$2" == -- ]]; then source="$3"; target="$4"; else source="$2"; target="$3"; fi
  if [[ "\${TRADA_TEST_FAIL_CURRENT_COMMIT:-}" == 1 && "$target" == */.trada-deploy/current ]]; then exit 89; fi
  rm -f "$target"; exec /bin/mv -f "$source" "$target"
fi
[[ "$1" == -T ]] && shift
exec /bin/mv "$@"
`)
  await executable(path.join(bin, 'rm'), `#!/usr/bin/env bash
if [[ "\${TRADA_TEST_FAIL_SUCCESS_CLEANUP:-}" == 1 && "$*" == *'/rollbacks/test-release'* ]]; then
  printf 'rm:injected-success-cleanup-failure\n' >> "$TRADA_TEST_STATE/log"
  exit 86
fi
if [[ "$*" == *${JSON.stringify(path.join(units, 'calculator.service'))}* ]]; then
  /bin/rm -f "$TRADA_TEST_STATE/enabled-calculator"
fi
if [[ "$*" == *${JSON.stringify(path.join(units, 'trada-folio.service'))}* ]]; then
  /bin/rm -f "$TRADA_TEST_STATE/enabled-trada-folio"
fi
exec /bin/rm "$@"
`)

  const values = [
    remoteRoot, web.passauth, web.selector, web.formdesk, web.seal,
    passauthEnv, path.join(root, 'passauth-data'), path.join(root, 'formdesk-data/formdesk.sqlite'),
    formdeskBridge, path.join(root, 'formdesk-data'),
    path.join(root, 'seal-data/seal.sqlite'), path.join(root, 'seal-data/uploads'), sealBridge,
    nginx, nginxBak, '1', token, 'https://public.example.invalid',
    web.expenses, path.join(root, 'expenses-data/expenses.sqlite'), path.join(root, 'expenses-data/uploads'), expensesEnv,
    ...(legacyFapiao ? [fapiaoruleWeb, fapiaoruleSqlite, fapiaoruleStorage] : ['', '', '']),
    web.richer, richerEnv, path.join(root, 'richer-data/storage'), path.join(root, 'richer-data/backups'),
    web.calculator, path.join(root, 'calculator-data/calculator.sqlite'),
    web.folio, path.join(root, 'folio-data/folio.sqlite'), productionHead, stokaStaticParent, web.buttercheck, web.label, path.join(root, 'label-data/label.sqlite'), path.join(root, 'buttercheck-data/buttercheck-permissions.sqlite'),
  ]
  const args = values.map((value) => Buffer.from(value).toString('base64'))
  return {
    root, remoteRoot, bin, state, units, web, nginx, passauthEnv, formdeskBridge, folioEnv, labelEnv, args,
    fapiaoruleWeb, fapiaoruleSqlite, fapiaoruleStorage, richerEnv,
  }
}

function runRemote(fixture, failAt = '', extraEnv = {}, script = 'trada/tooling/scripts/ops/deploy-production-remote.sh') {
  return spawnSync('bash', [script, ...fixture.args], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fixture.bin}:${process.env.PATH ?? ''}`,
      TRADA_DEPLOY_TEST_FAIL_AT: failAt,
      TRADA_SYSTEMD_UNIT_DIR: fixture.units,
      TRADA_FOLIO_ENV_FILE: fixture.folioEnv,
      TRADA_LABEL_ENV_FILE: fixture.labelEnv,
      TRADA_TEST_STATE: fixture.state,
      ...extraEnv,
    },
  })
}

function runRemoteAsync(fixture, extraEnv = {}) {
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

async function waitForPath(pathname, timeoutMs = 15_000) {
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

async function liveSnapshot(fixture) {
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

test('deployment uploads into an isolated incoming tree and validates the full release before live mutation', async () => {
  const [launcher, remote] = await Promise.all([
    readFile(launcherUrl, 'utf8'),
    readFile(remoteUrl, 'utf8'),
  ])

  assert.match(launcher, /\.trada-deploy\/incoming/)
  assert.match(launcher, /mkdir -p --/)
  assert.doesNotMatch(launcher, /cd -- \$\(printf %s \$remote_root_encoded/)
  assert.doesNotMatch(launcher, /< "\$archived_controller"/)
  assert.ok(launcher.includes('exec bash \\"\\$incoming/trada/tooling/scripts/ops/deploy-production-remote.sh\\"'))
  assert.match(launcher, /"\$remote" "\$remote_command" < \/dev\/null/)
  assert.doesNotMatch(launcher, /rsync_ssh_wrapper="\$tmpdir\//)
  assert.doesNotMatch(launcher, /install -m 700 scripts\/ops\/deploy-production-remote\.sh/)
  assert.match(launcher, /--confirm-production-head/)
  assert.doesNotMatch(launcher, /TRADA_SKIP_DEPLOY/)
  assert.match(launcher, /git archive --format=tar "\$confirmed_head"/)
  assert.match(launcher, /verify_archived_deploy_file[\s\\]+"\$tmpdir\/scripts\/ops\/deploy-production\.sh"/)
  assert.match(launcher, /verify_archived_deploy_file[\s\\]+"\$archive_ops_root\/deploy-production-remote\.sh"/)
  assert.match(launcher, /deployment helper \$deployment_helper/)
  assert.ok(launcher.includes('cmp -s "$archived_file" "$working_file"'))
  assert.match(launcher, /HEAD changed after production deployment was confirmed/)
  assert.match(launcher, /controller_status=\$\?[\s\S]*cleanup_partial_incoming/)
  assert.match(launcher, /TRADA_FAPIAORULE_WEB_ROOT/)
  assert.match(launcher, /TRADA_FAPIAORULE_SQLITE_PATH/)
  assert.match(launcher, /TRADA_FAPIAORULE_STORAGE_DIR/)
  assert.match(
    launcher,
    /"\$expenses_env_file"\s+"\$fapiaorule_web_root"\s+"\$fapiaorule_sqlite_path"\s+"\$fapiaorule_storage_dir"/,
  )
  assert.match(remote, /fapiaorule_web_root="\$\(decode_arg "\$\{23\}"\)"/)
  assert.match(remote, /fapiaorule_sqlite_path="\$\(decode_arg "\$\{24\}"\)"/)
  assert.match(remote, /fapiaorule_storage_dir="\$\(decode_arg "\$\{25\}"\)"/)
  assert.match(remote, /richer_web_root="\$\(decode_arg "\$\{26\}"\)"/)
  assert.match(remote, /richer_env_file="\$\(decode_arg "\$\{27\}"\)"/)
  assert.match(remote, /richer_storage_dir="\$\(decode_arg "\$\{28\}"\)"/)
  assert.match(remote, /richer_backup_dir="\$\(decode_arg "\$\{29\}"\)"/)
  assert.match(remote, /calculator_web_root="\$\(decode_arg "\$\{30\}"\)"/)
  assert.match(remote, /calculator_sqlite_path="\$\(decode_arg "\$\{31\}"\)"/)
  assert.match(remote, /folio_web_root="\$\(decode_arg "\$\{32\}"\)"/)
  assert.match(remote, /folio_sqlite_path="\$\(decode_arg "\$\{33\}"\)"/)
  assert.match(remote, /verify_private_richer_env\(\)/)
  assert.match(remote, /stat -c %u -- "\$env_file"\)" == 0/)
  assert.match(remote, /stat -c %a -- "\$env_file"\)" == 600/)
  assert.match(remote, /stat -c %u -- "\$env_dir"\)" == 0/)
  assert.match(remote, /8#\$env_dir_mode & 0022/)
  assert.match(remote, /preflight_richer_production_env\(\) \{\s+verify_private_richer_env/)
  assert.match(remote, /flock -n 9/)
  assert.match(remote, /sudo cat -- "\$rollback_root\/nginx\.site" > "\$nginx_readable_snapshot"/)
  assert.match(remote, /create-trada-maintenance-nginx\.mjs" \\\n+      "\$nginx_readable_snapshot"/)

  const install = remote.indexOf('npm ci')
  const allBuilds = remote.indexOf('npm run build\n')
  const sealGate = remote.indexOf('npm run verify:seal-production-layout')
  const passauthPreflight = remote.indexOf('preflight_passauth_production_env')
  const expensesPreflight = remote.indexOf('preflight_expenses_production_env')
  const composeConfig = remote.indexOf('config --quiet')
  const candidateBuild = remote.indexOf('sudo docker build')
  const schemaGate = remote.indexOf('stoka-retirement-release.mjs')
  const acquireDatabaseLocks = remote.lastIndexOf('acquire_stoka_deploy_locks')
  const createDatabaseBackups = remote.lastIndexOf('create_deployment_backups')
  const mutation = remote.indexOf('mutation_started=1')

  for (const position of [install, allBuilds, sealGate, passauthPreflight, expensesPreflight, composeConfig, candidateBuild, schemaGate]) {
    assert.ok(position >= 0 && position < mutation, 'every build and preflight must finish before mutation')
  }
  assert.doesNotMatch(remote, /npm run build:packages\s+npm run build\n/, 'the aggregate build already builds shared packages')
  assert.match(remote, /node trada\/tooling\/scripts\/ops\/expenses-production-preflight\.mjs/)
  assert.match(remote, /command -v pdftoppm/)
  assert.ok(candidateBuild < acquireDatabaseLocks, 'database locks must start only after release-scoped candidate build')
  assert.doesNotMatch(remote, /docker compose[^\n]*\sbuild\s+app/)
  assert.ok(acquireDatabaseLocks < createDatabaseBackups, 'database locks must cover every deployment backup')
  assert.ok(createDatabaseBackups < mutation, 'verified database backups must finish before live mutation')
  assert.match(remote, /821074001/)
  assert.match(remote, /821074002/)
  assert.match(remote, /pg_try_advisory_lock\(hashtext\('stoka_restore'\), hashtext\('run'\)\)/)
  assert.match(remote, /idle_session_timeout/)
  assert.match(remote, /application_name/)
  assert.match(remote, /TRADA_DEPLOY_LOCK_HEARTBEAT_/)
  assert.match(remote, /restore_jobs[\s\S]*status[\s\S]*running/)
  assert.match(remote, /backup_files[\s\S]*status[\s\S]*running/)
  assert.match(remote, /exists\(select 1 from restore_jobs where status = 'running'\)/)
  assert.match(remote, /exists\(select 1 from backup_files where status = 'running'\)/)
  assert.match(remote, /update backup_files set status = 'failed'/)
  assert.match(remote, /created_at <= now\(\) - interval '1 hour'/)
  assert.match(remote, /backup_interrupted/)
  assert.doesNotMatch(remote, /update restore_jobs set status/)
  assert.match(remote, /stoka-retirement-pending\.json/)
  assert.match(remote, /assert-restorable/)
  assert.match(remote, /DROP TABLE IF EXISTS public\.plan_analysis_month_baselines;/)
  assert.match(remote, /DROP TABLE IF EXISTS public\.retired_model_audit;/)
  assert.doesNotMatch(remote, /DROP TABLE IF EXISTS public\.(?:plan_analysis_month_baselines|retired_model_audit) CASCADE/)
  assert.match(remote, /--single-transaction/)
  assert.match(remote, /select migration_name from schema_migrations order by migration_name/)
  assert.match(remote, /application_name <> 'trada-deploy-\$release_id'/)
  assert.match(remote, /stoka_retirement_traffic_may_open=1[\s\S]*--phase traffic-may-open/)
  assert.match(remote, /deployment_committed=1[\s\S]*pending-resolve/)
})

test('launcher never uploads its local SSH wrapper and removes a partial incoming tree after rsync failure', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-launcher-rsync-failure-'))
  const bin = path.join(root, 'bin')
  const log = path.join(root, 'launcher.log')
  const key = path.join(root, 'deploy-key.pem')
  const nginxConfig = path.join(root, 'nginx.conf')
  await mkdir(bin)
  await writeFile(key, 'test-only-key-placeholder\n')
  await writeFile(nginxConfig, 'server { listen 443 ssl; location /trada/ { return 200; } }\n')
  const committedDeploy = await createCommittedDeployRepository(root)
  await executable(path.join(bin, 'git'), `#!/usr/bin/env bash
exec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"
`)
  await executable(path.join(bin, 'rsync'), `#!/usr/bin/env bash
if [[ "$*" == *--version* ]]; then exit 1; fi
source_path="\${@: -2:1}"
if [[ -e "\${source_path%/}/rsync-ssh" ]]; then
  printf 'wrapper-leaked\n' >> "$TRADA_TEST_LAUNCHER_LOG"
fi
printf 'rsync-transfer-failed\n' >> "$TRADA_TEST_LAUNCHER_LOG"
exit 23
`)
  await executable(path.join(bin, 'ssh'), `#!/usr/bin/env bash
printf 'ssh:%s\n' "$*" >> "$TRADA_TEST_LAUNCHER_LOG"
cat >> "$TRADA_TEST_LAUNCHER_LOG" || true
exit 0
`)

  try {
    const result = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        TRADA_DEPLOY_ENV_FILE: path.join(root, 'missing.env'),
        TRADA_DEPLOY_NGINX_CONFIG: nginxConfig,
        TRADA_DEPLOY_REMOTE: 'tester@example.invalid',
        TRADA_DEPLOY_REMOTE_ROOT: '/srv/trada',
        TRADA_DEPLOY_SSH_KEY: key,
        TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: '/srv/secrets/formdesk.env',
        TRADA_FORMDESK_DATA_DIR: '/srv/trada-data/formdesk',
        TRADA_FORMDESK_SQLITE_PATH: '/srv/trada-data/formdesk/formdesk.sqlite',
        TRADA_FORMDESK_WEB_ROOT: '/srv/www/formdesk',
    TRADA_STOKA_STATIC_PARENT: '/srv/www/stoka-static',
        TRADA_EXPENSES_SQLITE_PATH: '/srv/trada-data/expenses/expenses.sqlite',
        TRADA_EXPENSES_WEB_ROOT: '/srv/www/expenses',
        TRADA_EXPENSES_ENV_FILE: '/srv/secrets/expenses.env',
        TRADA_RICHER_WEB_ROOT: '/srv/www/richer',
        TRADA_RICHER_ENV_FILE: '/srv/secrets/richer.env',
        TRADA_RICHER_STORAGE_DIR: '/srv/trada-data/richer/storage',
        TRADA_RICHER_BACKUP_DIR: '/srv/trada-data/richer/backups',
        TRADA_NGINX_SITE: '/etc/nginx/sites-enabled/trada.conf',
        TRADA_PASSAUTH_DATA_DIR: '/srv/trada-data/passauth',
        TRADA_PASSAUTH_ENV_FILE: '/srv/secrets/passauth.env',
        TRADA_PASSAUTH_WEB_ROOT: '/srv/www/passauth',
        TRADA_PUBLIC_ORIGIN: 'https://public.example.invalid',
        TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: '/srv/secrets/seal.env',
        TRADA_SEAL_SQLITE_PATH: '/srv/trada-data/seal/seal.sqlite',
        TRADA_SEAL_STORAGE_DIR: '/srv/trada-data/seal/uploads',
        TRADA_SEAL_WEB_ROOT: '/srv/www/seal',
        TRADA_SELECTOR_WEB_ROOT: '/srv/www/selector',
        TRADA_TEST_LAUNCHER_LOG: log,
        TRADA_TEST_DEPLOY_REPO: committedDeploy.repository,
        TRADA_TEST_REAL_GIT: realGit,
      },
    })
    assert.notEqual(result.status, 0)
    const events = await readFile(log, 'utf8')
    assert.match(events, /rsync-transfer-failed/)
    assert.doesNotMatch(events, /wrapper-leaked/)
    assert.match(events, /ssh:[\s\S]*rm -rf/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('launcher preserves controller SSH failure status and safely cleans an unclaimed incoming tree', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-launcher-controller-failure-'))
  const bin = path.join(root, 'bin')
  const log = path.join(root, 'launcher.log')
  const key = path.join(root, 'deploy-key.pem')
  const nginxConfig = path.join(root, 'nginx.conf')
  const sshCount = path.join(root, 'ssh-count')
  await mkdir(bin)
  await writeFile(key, 'test-only-key-placeholder\n')
  await writeFile(nginxConfig, 'server { listen 443 ssl; location /trada/ { return 200; } }\n')
  const committedDeploy = await createCommittedDeployRepository(root)
  await executable(path.join(bin, 'git'), `#!/usr/bin/env bash
exec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"
`)
  await executable(path.join(bin, 'rsync'), `#!/usr/bin/env bash
if [[ "$*" == *--version* ]]; then exit 1; fi
printf 'rsync-transfer-complete\n' >> "$TRADA_TEST_LAUNCHER_LOG"
exit 0
`)
  await executable(path.join(bin, 'ssh'), `#!/usr/bin/env bash
count=0
if [[ -r "$TRADA_TEST_SSH_COUNT" ]]; then count="$(cat "$TRADA_TEST_SSH_COUNT")"; fi
count=$((count + 1))
printf '%s\n' "$count" > "$TRADA_TEST_SSH_COUNT"
if [[ "$count" == 1 ]]; then
  printf 'controller-command:%s\n' "$*" >> "$TRADA_TEST_LAUNCHER_LOG"
  cat >/dev/null
  printf 'controller-failed\n' >> "$TRADA_TEST_LAUNCHER_LOG"
  exit 42
fi
printf 'cleanup-command:%s\n' "$*" >> "$TRADA_TEST_LAUNCHER_LOG"
cat >> "$TRADA_TEST_LAUNCHER_LOG"
exit 0
`)

  try {
    const result = spawnSync('bash', productionDeployArgs(committedDeploy.head), {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        TRADA_DEPLOY_ENV_FILE: path.join(root, 'missing.env'),
        TRADA_DEPLOY_NGINX_CONFIG: nginxConfig,
        TRADA_DEPLOY_REMOTE: 'tester@example.invalid',
        TRADA_DEPLOY_REMOTE_ROOT: '/srv/trada',
        TRADA_DEPLOY_SSH_KEY: key,
        TRADA_FORMDESK_AUTH_BRIDGE_ENV_FILE: '/srv/secrets/formdesk.env',
        TRADA_FORMDESK_DATA_DIR: '/srv/trada-data/formdesk',
        TRADA_FORMDESK_SQLITE_PATH: '/srv/trada-data/formdesk/formdesk.sqlite',
        TRADA_FORMDESK_WEB_ROOT: '/srv/www/formdesk',
    TRADA_STOKA_STATIC_PARENT: '/srv/www/stoka-static',
        TRADA_EXPENSES_SQLITE_PATH: '/srv/trada-data/expenses/expenses.sqlite',
        TRADA_EXPENSES_STORAGE_DIR: '/srv/trada-data/expenses/custom-uploads',
        TRADA_EXPENSES_WEB_ROOT: '/srv/www/expenses',
        TRADA_EXPENSES_ENV_FILE: '/srv/secrets/expenses.env',
        TRADA_RICHER_WEB_ROOT: '/srv/www/richer',
        TRADA_RICHER_ENV_FILE: '/srv/secrets/richer.env',
        TRADA_RICHER_STORAGE_DIR: '/srv/trada-data/richer/storage',
        TRADA_RICHER_BACKUP_DIR: '/srv/trada-data/richer/backups',
        TRADA_NGINX_SITE: '/etc/nginx/sites-enabled/trada.conf',
        TRADA_PASSAUTH_DATA_DIR: '/srv/trada-data/passauth',
        TRADA_PASSAUTH_ENV_FILE: '/srv/secrets/passauth.env',
        TRADA_PASSAUTH_WEB_ROOT: '/srv/www/passauth',
        TRADA_PUBLIC_ORIGIN: 'https://public.example.invalid',
        TRADA_SEAL_AUTH_BRIDGE_ENV_FILE: '/srv/secrets/seal.env',
        TRADA_SEAL_SQLITE_PATH: '/srv/trada-data/seal/seal.sqlite',
        TRADA_SEAL_STORAGE_DIR: '/srv/trada-data/seal/uploads',
        TRADA_SEAL_WEB_ROOT: '/srv/www/seal',
        TRADA_SELECTOR_WEB_ROOT: '/srv/www/selector',
        TRADA_TEST_LAUNCHER_LOG: log,
        TRADA_TEST_DEPLOY_REPO: committedDeploy.repository,
        TRADA_TEST_REAL_GIT: realGit,
        TRADA_TEST_SSH_COUNT: sshCount,
      },
    })
    assert.equal(result.status, 42, result.stderr)
    const events = await readFile(log, 'utf8')
    assert.match(events, /rsync-transfer-complete/)
    assert.match(events, /controller-failed/)
    assert.match(events, new RegExp(Buffer.from('/srv/trada-data/expenses/custom-uploads').toString('base64')))
    assert.match(events, /cleanup-command:/)
    assert.match(events, /flock -n/)
    assert.match(events, /rm -rf/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deployment keeps only Trada behind maintenance until every new API is healthy', async () => {
  const fixture = await deployFixture()
  try {
    await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-trada-folio-unit\n')
    await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
    await writeFile(path.join(fixture.state, 'active-trada-folio'), 'active\n')
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const candidateBuild = log.search(/docker:build .*\btrada-stoka-candidate:test-release\b/)
    const onlineBackup = log.indexOf('--operation production-deploy:test-release')
    const identityLockReady = log.indexOf('identity-lock:ready')
    const maintenance = log.indexOf('nginx-install:maintenance')
    const formdeskStop = log.indexOf('systemctl:stop formdesk')
    const stokaStop = log.search(/docker:compose -p stoka .*\bstop app\b/)
    const richerStop = log.search(/docker:compose -p richer .*\bstop app\b/)
    const folioStop = log.indexOf('systemctl:stop trada-folio')
    const sealStop = log.indexOf('systemctl:stop seal')
    const expensesStop = log.indexOf('systemctl:stop expenses')
    const passauthStop = log.indexOf('systemctl:stop passauth')
    const quiescedBackup = log.indexOf('--operation production-deploy-quiesced:test-release')
    const firstWebSwap = log.search(/mv:.*\/web\/(?:passauth|selector|formdesk|seal|expenses|calculator)/)
    const passauthRestart = log.indexOf('systemctl:restart passauth\n')
    const consumerRestart = log.indexOf('systemctl:restart formdesk seal expenses calculator')
    const candidateTag = log.indexOf('docker:image tag trada-stoka-candidate:test-release stoka-app:latest')
    const richerCandidateBuild = log.search(/docker:build .*\btrada-richer-candidate:test-release\b/)
    const richerBackup = log.indexOf('richer-data/backups/deploy-test-release')
    const richerCandidateTag = log.indexOf('docker:image tag trada-richer-candidate:test-release trada-richer-app:latest')
    const richerSwitch = log.search(/docker:compose -p richer .*\bup\b.*--no-build/)
    const stokaSwitch = log.search(/docker:compose -p stoka .*\bup\b.*--no-build/)
    const folioStart = log.indexOf('systemctl:restart trada-folio')
    const finalNginx = log.indexOf('nginx-install:final')
    const identityLockReleased = log.indexOf('identity-lock:released')

    assert.ok(candidateBuild >= 0 && identityLockReady >= 0 && identityLockReady < onlineBackup && onlineBackup < maintenance, log)
    assert.ok(richerCandidateBuild >= 0 && richerCandidateBuild < maintenance, log)
    assert.ok(maintenance >= 0, log)
    assert.ok(maintenance < formdeskStop && formdeskStop < stokaStop, log)
    assert.ok(stokaStop < richerStop && richerStop < folioStop, log)
    assert.ok(folioStop < sealStop && sealStop < expensesStop && expensesStop < passauthStop, log)
    assert.ok(passauthStop < quiescedBackup && quiescedBackup < firstWebSwap, log)
    assert.match(log, /create-deploy-backups\.mjs manifest .*--operation production-deploy-quiesced:test-release .*--richer-backup /)
    assert.ok(log.includes(`--richer-backup ${path.join(fixture.root, 'richer-data/backups/deploy-test-release')}`), log)
    assert.match(await readFile(remoteUrl, 'utf8'), /sudo node \"\$release_root\/trada\/tooling\/scripts\/ops\/create-deploy-backups\.mjs\" \"\$\{manifest_args\[@\]\}\"/)
    assert.ok(richerBackup > maintenance && richerBackup < firstWebSwap, log)
    assert.ok(firstWebSwap > maintenance, log)
    assert.ok(passauthRestart > quiescedBackup && passauthRestart < consumerRestart && consumerRestart < finalNginx, log)
    assert.ok(candidateTag > maintenance && candidateTag < stokaSwitch, log)
    assert.ok(stokaSwitch > candidateTag && stokaSwitch < finalNginx, log)
    assert.ok(richerCandidateTag > maintenance && richerCandidateTag < richerSwitch, log)
    assert.ok(richerSwitch > richerCandidateTag && richerSwitch < finalNginx, log)
    assert.ok(folioStart > richerSwitch && folioStart > stokaSwitch && folioStart < finalNginx, log)
    assert.ok(finalNginx > maintenance, log)
    assert.ok(identityLockReleased > finalNginx, log)
    assert.doesNotMatch(log, /systemctl:restart passauth formdesk seal expenses calculator trada-folio/)
    assert.doesNotMatch(log, /docker:compose .*\sbuild\s.*\bapp\b/)
    const backups = path.join(fixture.remoteRoot, '.trada-deploy/backups')
    await readFile(path.join(backups, 'test-release/backup-manifest.json'), 'utf8')
    await readFile(path.join(backups, 'test-release-quiesced/backup-manifest.json'), 'utf8')
    for (const filename of ['passauth.sqlite', 'formdesk.sqlite', 'seal.sqlite', 'stoka.sql', 'folio.sqlite']) {
      await readFile(path.join(backups, 'test-release-quiesced', filename))
    }
    assert.match(log, /--operation production-deploy:test-release --feishu-identity-state disabled-uninitialized/)
    assert.match(log, /--operation production-deploy-quiesced:test-release --feishu-identity-state disabled-uninitialized/)
    assert.doesNotMatch(log, /create-deploy-backups\.mjs feishu-identity-sqlite/)
    await assert.rejects(stat(path.join(fixture.root, 'passauth-data/.feishu-identity-lifecycle.lock')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.state, 'maintenance-active')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('full release records and backs up existing Feishu identity sidecar in both phases', async () => {
  for (const enabled of [false, true]) {
    const fixture = await deployFixture()
    try {
      const sidecar = path.join(fixture.root, 'passauth-data/feishu-identity.sqlite')
      await createPreparedFeishuIdentitySqlite(sidecar)
      await chmod(sidecar, 0o600)
      if (enabled) {
        await writeFile(fixture.passauthEnv, `${await readFile(fixture.passauthEnv, 'utf8')}TRADA_FEISHU_IDENTITY_ENABLED=1\nFEISHU_IDENTITY_SQLITE_PATH=${sidecar}\n`)
        for (const envPath of [path.join(fixture.root, 'seal-bridge.env'), path.join(fixture.root, 'expenses.env')]) {
          await writeFile(envPath, `${await readFile(envPath, 'utf8')}TRADA_FEISHU_IDENTITY_ENABLED=1\n`)
        }
      }
      const result = runRemote(fixture)
      assert.equal(result.status, 0, result.stderr)
      const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
      const state = enabled ? 'enabled-existing' : 'disabled-existing'
      assert.equal(log.match(/create-deploy-backups\.mjs feishu-identity-sqlite /g)?.length, 2, log)
      assert.match(log, new RegExp(`--operation production-deploy:test-release --feishu-identity-state ${state}`))
      assert.match(log, new RegExp(`--operation production-deploy-quiesced:test-release --feishu-identity-state ${state}`))
      const backups = path.join(fixture.remoteRoot, '.trada-deploy/backups')
      await readFile(path.join(backups, 'test-release/feishu-identity.sqlite'))
      await readFile(path.join(backups, 'test-release-quiesced/feishu-identity.sqlite'))
      for (const phase of ['test-release', 'test-release-quiesced']) {
        assert.equal(await readFile(path.join(backups, phase, '.feishu-identity-initialized.json'), 'utf8'),
          await readFile(path.join(fixture.root, 'passauth-data/.feishu-identity-initialized.json'), 'utf8'))
      }
      assert.equal((await stat(sidecar)).mode & 0o777, 0o600)
    } finally { await rm(fixture.root, { recursive: true, force: true }) }
  }
})

test('full release rejects mismatched Feishu identity flags before maintenance', async () => {
  const fixture = await deployFixture()
  try {
    await writeFile(path.join(fixture.root, 'seal-bridge.env'), 'TRADA_FEISHU_IDENTITY_ENABLED=1\n')
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /flag differs across PassAuth, Seal and Expenses/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:stop/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('full release rejects enabled Feishu identity storage without its fixed sidecar', async () => {
  const fixture = await deployFixture()
  try {
    const sidecar = path.join(fixture.root, 'passauth-data/feishu-identity.sqlite')
    await writeFile(fixture.passauthEnv, `NODE_ENV=production\nPLATFORM_SQLITE_PATH=${path.join(fixture.root, 'passauth-data/platform.sqlite')}\nTRADA_FEISHU_IDENTITY_ENABLED=1\nFEISHU_IDENTITY_SQLITE_PATH=${sidecar}\n`)
    await writeFile(path.join(fixture.root, 'seal-bridge.env'), 'TRADA_FEISHU_IDENTITY_ENABLED=1\n')
    await writeFile(path.join(fixture.root, 'expenses.env'), 'TRADA_FEISHU_IDENTITY_ENABLED=1\n')
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Enabled Feishu identity SQLite is missing/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:stop/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('full release rejects a consumer Feishu identity path outside the fixed sidecar', async () => {
  const fixture = await deployFixture()
  try {
    await writeFile(path.join(fixture.root, 'seal-bridge.env'), `TRADA_INTERNAL_TOKEN=test-only\nFEISHU_IDENTITY_SQLITE_PATH=${path.join(fixture.root, 'seal-data/wrong.sqlite')}\n`)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /path differs from fixed sidecar/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:stop/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('full release refuses an existing Feishu identity lifecycle lock without removing it', async () => {
  const fixture = await deployFixture()
  try {
    const lock = path.join(fixture.root, 'passauth-data/.feishu-identity-lifecycle.lock')
    await mkdir(lock, { mode: 0o700 })
    await writeFile(path.join(lock, 'owner.json'), 'foreign-owner\n', { mode: 0o600 })
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /lifecycle lock holder exited before ready/)
    assert.equal(await readFile(path.join(lock, 'owner.json'), 'utf8'), 'foreign-owner\n')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:stop|production-deploy:test-release/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('full release refuses an existing identity database without its initialization marker', async () => {
  const fixture = await deployFixture()
  try {
    const sidecar = path.join(fixture.root, 'passauth-data/feishu-identity.sqlite')
    await createPreparedFeishuIdentitySqlite(sidecar)
    await rm(path.join(fixture.root, 'passauth-data/.feishu-identity-initialized.json'))
    const before = await readFile(sidecar)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Missing Feishu identity initialization marker/)
    assert.deepEqual(await readFile(sidecar), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:stop/)
    assert.match(log, /identity-lock:released/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('duplicate PostgreSQL identity blocks full release before maintenance or service stops', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_DUPLICATE_POSTGRES: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /including stopped containers/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:stop|docker:compose .* stop app/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('PostgreSQL identity drift during full release blocks application replacement and reopening traffic', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_POSTGRES_DRIFT_ON_SWITCH: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /PostgreSQL identity changed/)
    assert.match(result.stderr, /maintenance remains active/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /docker:compose .*\bup\b|docker:start /)
    assert.doesNotMatch(log, /nginx-install:final|nginx-install:rollback/)
    await readFile(path.join(fixture.state, 'maintenance-active'))
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('Richer candidate failure diagnoses before rollback and restores stopped Stoka by exact container', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_RICHER_CANDIDATE_HEALTH_FAIL: '1' })
    assert.notEqual(result.status, 0)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const diagnosis = log.indexOf('container-runtime-proof.mjs diagnose richer')
    const restore = log.indexOf('docker:start old-stoka-container')
    assert.ok(diagnosis >= 0 && restore > diagnosis, log)
    assert.match(log, /diagnostics\/test-release\/richer.startup.json/)
    assert.match(log, /docker:compose -p richer .*up -d --no-deps --no-build app/)
    assert.doesNotMatch(log, /docker:compose -p stoka .*\bup\b/)
    for (const command of log.split('\n').filter(line => /^docker:compose /.test(line) && /\bup\b/.test(line))) {
      assert.match(command, /up -d --no-deps --no-build app$/)
    }
    assert.doesNotMatch(log, /stop app postgres|retirement-database-restore/)
    await assert.rejects(readFile(path.join(fixture.state, 'maintenance-active')), /ENOENT/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('quiesced backup failure restores every stopped old service before any code switch without restoring data', async () => {
  const fixture = await deployFixture()
  try {
    const sidecar = path.join(fixture.root, 'passauth-data/feishu-identity.sqlite')
    await createPreparedFeishuIdentitySqlite(sidecar)
    await chmod(sidecar, 0o600)
    const sidecarBefore = await readFile(sidecar)
    await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-trada-folio-unit\n')
    await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
    await writeFile(path.join(fixture.state, 'active-trada-folio'), 'active\n')
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, 'after-quiesced-backup')
    assert.notEqual(result.status, 0)
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.deepEqual(await readFile(sidecar), sidecarBefore)

    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const maintenance = log.indexOf('nginx-install:maintenance')
    const formdeskStop = log.indexOf('systemctl:stop formdesk')
    const stokaStop = log.search(/docker:compose -p stoka .*\bstop app\b/)
    const richerStop = log.search(/docker:compose -p richer .*\bstop app\b/)
    const folioStop = log.indexOf('systemctl:stop trada-folio')
    const sealStop = log.indexOf('systemctl:stop seal')
    const expensesStop = log.indexOf('systemctl:stop expenses')
    const passauthStop = log.indexOf('systemctl:stop passauth')
    const quiescedBackup = log.indexOf('--operation production-deploy-quiesced:test-release')
    const restoredStoka = log.indexOf('docker:start old-stoka-container')
    const restoredRicher = log.indexOf('docker:start old-richer-container')
    const restoredFormdesk = log.lastIndexOf('systemctl:restart formdesk')
    const restoredFolio = log.lastIndexOf('systemctl:restart trada-folio')
    const restoredPassauth = log.lastIndexOf('systemctl:restart passauth')
    const restoredSeal = log.lastIndexOf('systemctl:restart seal')
    const restoredExpenses = log.lastIndexOf('systemctl:restart expenses')

    assert.ok(maintenance < formdeskStop && formdeskStop < stokaStop, log)
    assert.ok(stokaStop < richerStop && richerStop < folioStop, log)
    assert.ok(folioStop < sealStop && sealStop < expensesStop && expensesStop < passauthStop, log)
    assert.ok(passauthStop < quiescedBackup, log)
    assert.ok(restoredStoka > quiescedBackup && restoredRicher > quiescedBackup, log)
    assert.ok(restoredFormdesk > quiescedBackup && restoredFolio > quiescedBackup, log)
    assert.ok(restoredPassauth > quiescedBackup && restoredPassauth < restoredSeal && restoredSeal < restoredExpenses, log)
    assert.doesNotMatch(log, /mv:.*\/web\/(?:passauth|selector|formdesk|seal|expenses|richer|calculator|folio)/)
    assert.doesNotMatch(log, /retirement-database-restore|--single-transaction/)

    const backups = path.join(fixture.remoteRoot, '.trada-deploy/backups')
    await readFile(path.join(backups, 'test-release/backup-manifest.json'), 'utf8')
    await readFile(path.join(backups, 'test-release-quiesced/backup-manifest.json'), 'utf8')
    await readFile(path.join(backups, 'test-release-quiesced/feishu-identity.sqlite'))
    await readFile(path.join(backups, 'test-release-quiesced/.feishu-identity-initialized.json'))
    await readFile(path.join(fixture.root, 'richer-data/backups/deploy-test-release/backup-manifest.json'), 'utf8')
    await assert.rejects(readFile(path.join(fixture.state, 'maintenance-active')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('Folio v2 pending cutover requires exact SHA and stopped old timer before any release mutation', async () => {
  const fixture = await deployFixture()
  try {
    const deployRoot = path.join(fixture.remoteRoot, '.trada-deploy')
    await writeFile(path.join(deployRoot, 'folio-v2-pending.json'), '{}\n', { mode: 0o600 })
    await writeFile(path.join(deployRoot, 'incoming-test-release/.trada-force-full'), '')
    await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-folio-unit\n')
    await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
    await writeFile(path.join(fixture.state, 'active-trada-folio'), 'active\n')
    await writeFile(fixture.nginx, 'old nginx\n# TRADA_APP_MAINTENANCE_GATE:folio\n')
    await writeFile(path.join(fixture.state, 'app-maintenance-active'), '')
    const result = runRemote(fixture, '', { TRADA_TEST_CUTOVER_SHA: productionHead })
    assert.equal(result.status, 78)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /systemctl:stop trada-folio/)
    assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:restart/)
    await readFile(path.join(deployRoot, 'folio-v2-pending.json'))
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('Folio v2 full release retains affected App gate and recovery evidence after candidate health', async () => {
  const fixture = await deployFixture()
  try {
    const deployRoot = path.join(fixture.remoteRoot, '.trada-deploy')
    await writeFile(path.join(deployRoot, 'folio-v2-pending.json'), '{}\n', { mode: 0o600 })
    await writeFile(path.join(deployRoot, 'incoming-test-release/.trada-force-full'), '')
    await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-folio-unit\n')
    await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
    await writeFile(fixture.nginx, 'old nginx\n# TRADA_APP_MAINTENANCE_GATE:folio\n')
    await writeFile(path.join(fixture.state, 'app-maintenance-active'), '')
    const result = runRemote(fixture, '', { TRADA_TEST_CUTOVER_SHA: productionHead })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, new RegExp(`TRADA_FOLIO_V2_MAINTENANCE_PENDING ${productionHead}`))
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /nginx-install:app-maintenance/)
    assert.doesNotMatch(log, /nginx-install:final/)
    assert.match(log, /cutover:marked-deployed/)
    await readFile(path.join(fixture.state, 'app-maintenance-active'))
    await readFile(path.join(deployRoot, 'folio-v2-pending.json'))
    await readFile(path.join(deployRoot, 'rollbacks/test-release/nginx.site'))
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('Folio v2 failed full release keeps previous App gate, stopped old timer and recovery evidence', async () => {
  const fixture = await deployFixture()
  try {
    const deployRoot = path.join(fixture.remoteRoot, '.trada-deploy')
    await writeFile(path.join(deployRoot, 'folio-v2-pending.json'), '{}\n', { mode: 0o600 })
    await writeFile(path.join(deployRoot, 'incoming-test-release/.trada-force-full'), '')
    await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-folio-unit\n')
    await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
    await writeFile(fixture.nginx, 'old nginx\n# TRADA_APP_MAINTENANCE_GATE:folio\n')
    await writeFile(path.join(fixture.state, 'app-maintenance-active'), '')
    const result = runRemote(fixture, 'after-folio-swap', { TRADA_TEST_CUTOVER_SHA: productionHead })
    assert.notEqual(result.status, 0)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /systemctl:stop trada-folio/)
    assert.doesNotMatch(log, /systemctl:restart trada-folio/)
    assert.match(await readFile(fixture.nginx, 'utf8'), /TRADA_APP_MAINTENANCE_GATE:folio/)
    await readFile(path.join(deployRoot, 'folio-v2-pending.json'))
    await readFile(path.join(deployRoot, 'rollbacks/test-release/nginx.site'))
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('Folio v2 pre-mutation failure still stops old timer and retains gate', async () => {
  const fixture = await deployFixture()
  try {
    const deployRoot = path.join(fixture.remoteRoot, '.trada-deploy')
    await writeFile(path.join(deployRoot, 'folio-v2-pending.json'), '{}\n', { mode: 0o600 })
    await writeFile(path.join(deployRoot, 'incoming-test-release/.trada-force-full'), '')
    await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-folio-unit\n')
    await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
    await writeFile(fixture.nginx, 'old nginx\n# TRADA_APP_MAINTENANCE_GATE:folio\n')
    await writeFile(path.join(fixture.state, 'app-maintenance-active'), '')
    const result = runRemote(fixture, 'schema-and-backup', { TRADA_TEST_CUTOVER_SHA: productionHead })
    assert.notEqual(result.status, 0)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /systemctl:stop trada-folio/)
    assert.doesNotMatch(log, /nginx-install:final|systemctl:restart trada-folio/)
    await readFile(path.join(deployRoot, 'folio-v2-pending.json'))
    assert.match(await readFile(fixture.nginx, 'utf8'), /TRADA_APP_MAINTENANCE_GATE:folio/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('Folio v2 maintenance result remains parseable as an exact full candidate', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'folio-v2-result-'))
  try {
    const log = path.join(root, 'result.log')
    await writeFile(log, `TRADA_DEPLOY_RESULT full - ${productionHead}\nTRADA_FOLIO_V2_MAINTENANCE_PENDING ${productionHead}\n`)
    const parsed = JSON.parse(execFileSync(process.execPath, ['trada/tooling/scripts/ops/frontend-release-artifacts.mjs', 'result-json', log, productionHead], { encoding: 'utf8' }))
    assert.equal(parsed.mode, 'full')
    assert.deepEqual(parsed.apps, [])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('maintenance activation failure stops before any application stack mutation and retains evidence', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_FAIL_MAINTENANCE_INITIAL: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /maintenance/i)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /nginx-install:maintenance-attempt:1/)
    assert.doesNotMatch(log, /mv:.*\/web\/(?:passauth|selector|formdesk|seal|expenses|calculator)/)
    assert.doesNotMatch(log, /systemctl:(restart|enable|disable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
    await readFile(
      path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/nginx.site'),
      'utf8',
    )
    await readFile(
      path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/backend/apps/stoka/docker-compose.yml'),
      'utf8',
    )
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('missing FormDesk auth bridge env fails before any live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    await rm(fixture.formdeskBridge)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /FormDesk auth bridge env must exist/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('rollback state is armed before the first web-root and systemd-unit move side effect', async () => {
  for (const scenario of ['web', 'unit']) {
    const fixture = await deployFixture()
    try {
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, '', { TRADA_TEST_FAIL_AFTER_FIRST_LIVE_MV: scenario })
      assert.notEqual(result.status, 0, scenario)
      assert.match(result.stderr, /restoring previous release|rollback/i, scenario)
      assert.deepEqual(await liveSnapshot(fixture), before, scenario)
      const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
      assert.match(log, new RegExp(`mv:injected-after-live-side-effect:${scenario}`))
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('TERM waits for the guarded stable-tag child before rollback and retains interruption evidence', async () => {
  const fixture = await deployFixture()
  let running
  try {
    running = runRemoteAsync(fixture, { TRADA_TEST_BLOCK_STABLE_TAG: '1' })
    await waitForPath(path.join(fixture.state, 'stable-tag-blocked'))
    running.child.kill('SIGTERM')
    const result = await Promise.race([
      running.completion,
      new Promise((_, reject) => setTimeout(() => reject(new Error('TERM deployment fixture did not exit')), 15_000)),
    ])
    assert.notEqual(result.code, 0)
    assert.match(result.stderr, /SIGTERM|interrupted|termination/i)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const childTerminated = log.indexOf('stable-tag-child-terminated')
    const rollbackTag = log.indexOf('docker:image tag old-image stoka-app:latest')
    assert.ok(childTerminated >= 0, log)
    assert.doesNotMatch(log, /stable-tag-child-completed/)
    assert.ok(rollbackTag > childTerminated, log)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
    await readFile(
      path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/backend/apps/stoka/docker-compose.yml'),
      'utf8',
    )
  } finally {
    if (running?.child && running.child.exitCode === null) running.child.kill('SIGKILL')
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('lock process-state probe accepts live Darwin waits and rejects absent or dead processes', async () => {
  const source = await readFile(remoteUrl, 'utf8')
  const probe = source.match(/^stoka_lock_session_alive\(\) \{[\s\S]*?^\}/m)?.[0]
  assert.ok(probe)
  const run = (state, body = probe, psStatus = '0') => spawnSync('bash', ['-c', `ps() { printf '%s\\n' "$TRADA_TEST_PS_STATE"; return "$TRADA_TEST_PS_STATUS"; }\n${body}\nstoka_lock_session_alive 123`], {
    encoding: 'utf8', env: { ...process.env, TRADA_TEST_PS_STATE: state, TRADA_TEST_PS_STATUS: psStatus },
  }).status
  assert.equal(run('U', probe.replace('[RSDTtIWU]', '[RSDTtIW]')), 1, 'legacy probe falsely rejected a live Darwin wait')
  for (const state of ['R', 'S', 'D', 'T', 't', 'I', 'W', 'U', ' U+', 'Ss']) assert.equal(run(state), 0, state)
  for (const state of ['', 'Z', 'X', '?', 'S\nZ']) assert.equal(run(state), 1, state)
  assert.equal(run('S', probe, '1'), 1)
})

test('deployment lock watchdog heartbeats throughout a long backup phase', async (t) => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', {
      TRADA_DEPLOY_DB_LOCK_HEARTBEAT_SECONDS: '1',
      TRADA_TEST_BACKUP_BLOCK: '1',
      TRADA_TEST_BACKUP_WAIT_FOR_HEARTBEAT: '1',
    })
    if (result.status !== 0) {
      for (const file of [path.join(fixture.state, 'log'), ...['psql.stdout', 'psql.stderr', 'watchdog.failed'].map(name => path.join(fixture.remoteRoot, '.trada-deploy/locks/test-release', name))]) {
        t.diagnostic(`${path.basename(file)}: ${(await readFile(file, 'utf8').catch(() => '<missing>')).split('\n').slice(-100).join('\n')}`)
      }
    }
    assert.equal(result.status, 0, result.stderr)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /lock-heartbeat-query/, result.stderr || result.stdout)
    assert.match(log, /lock-heartbeat:TRADA_DEPLOY_LOCK_HEARTBEAT_WATCHDOG_/, result.stderr || result.stdout)
    const blocked = log.indexOf('backup-block-started')
    const acknowledged = log.indexOf('backup-watchdog-ack:TRADA_DEPLOY_LOCK_HEARTBEAT_WATCHDOG_', blocked)
    const completed = log.indexOf('backup-block-completed')
    assert.ok(blocked >= 0 && acknowledged > blocked && completed > acknowledged, log)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('live Stoka lock session survives a denied kill -0 probe while READY and heartbeats still prove ownership', async () => {
  const fixture = await deployFixture()
  try {
    const bashEnv = path.join(fixture.root, 'deny-lock-kill-zero.bashenv')
    await writeFile(bashEnv, `kill() {
  if [[ "\${TRADA_TEST_LOCK_KILL_EPERM:-}" == 1 && "\${1:-}" == -0 && -r "$TRADA_TEST_STATE/lock-session-pid" ]]; then
    IFS= read -r lock_session_pid < "$TRADA_TEST_STATE/lock-session-pid"
    if [[ "\${2:-}" == "$lock_session_pid" ]]; then
      lock_session_state="$(ps -o stat= -p "$lock_session_pid" 2>/dev/null)" || lock_session_state=""
      if [[ "$lock_session_state" =~ ^[[:space:]]*[RSDTtIW] ]]; then
        printf 'lock-kill-zero-denied-alive:%s\\n' "$2" >> "$TRADA_TEST_STATE/log"
        return 1
      fi
    fi
  fi
  builtin kill "$@"
}
`)
    const env = { BASH_ENV: bashEnv, TRADA_TEST_LOCK_KILL_EPERM: '1', TRADA_TEST_LOCK_READY_DELAY: '1' }
    const remote = await readFile(remoteUrl, 'utf8')
    const currentProbe = 'if [[ -n "$stoka_lock_pid" ]] && ! stoka_lock_session_alive "$stoka_lock_pid"; then'
    assert.ok(remote.includes(currentProbe), 'lock marker wait must use the shared process-state probe')
    const legacyScript = path.join(fixture.root, 'legacy-kill-zero-remote.sh')
    await writeFile(legacyScript, remote.replace(currentProbe, 'if [[ -n "$stoka_lock_pid" ]] && ! kill -0 "$stoka_lock_pid" 2>/dev/null; then'))

    const legacyFixture = await deployFixture()
    try {
      const before = await liveSnapshot(legacyFixture)
      const legacy = runRemote(legacyFixture, '', env, legacyScript)
      assert.notEqual(legacy.status, 0, 'legacy kill -0 probe must fail under simulated EPERM')
      assert.deepEqual(await liveSnapshot(legacyFixture), before)
      const legacyLog = await readFile(path.join(legacyFixture.state, 'log'), 'utf8')
      assert.match(legacyLog, /lock-kill-zero-denied-alive:/)
      assert.equal(legacyLog.match(/lock-session-start/g)?.length, 2, legacyLog)
    } finally {
      await rm(legacyFixture.root, { recursive: true, force: true })
    }

    const result = runRemote(fixture, '', env)
    assert.equal(result.status, 0, result.stderr)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /lock-session-start/)
    assert.match(log, /lock-heartbeat:/)
    assert.doesNotMatch(log, /lock-kill-zero-denied-alive:/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deployment retries one transient Stoka lock-session startup failure before live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_LOCK_EXIT_ONCE: '1' })
    assert.equal(result.status, 0, result.stderr)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.equal(log.match(/lock-session-start/g)?.length, 2, log)
    assert.match(result.stderr, /retrying Stoka deployment lock session/i)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deployment stops after two unexplained Stoka lock-session startup exits without live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_LOCK_EXIT_ALWAYS: '1' })
    assert.notEqual(result.status, 0)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.equal(log.match(/lock-session-start/g)?.length, 2, log)
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deployment fails closed when the background lock heartbeat loses its PostgreSQL session', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const startedAt = Date.now()
    const result = runRemote(fixture, '', {
      TRADA_DEPLOY_DB_LOCK_HEARTBEAT_SECONDS: '1',
      TRADA_TEST_BACKUP_BLOCK: '1',
      TRADA_TEST_BACKUP_BLOCK_SECONDS: '20',
      TRADA_TEST_LOCK_DROP_ON_WATCHDOG: '1',
    })
    const elapsedMs = Date.now() - startedAt
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /watchdog|heartbeat|lock session/i)
    assert.ok(elapsedMs < 12_000, `watchdog took ${elapsedMs}ms to interrupt a 20s child`)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /backup-block-completed/)
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('remote deployment captures and rolls back every live surface on late failure', async () => {
  const remote = await readFile(remoteUrl, 'utf8')

  assert.match(remote, /trap .*EXIT/)
  assert.doesNotMatch(remote, /deploy_error_status/)
  assert.match(remote, /rollback_deployment/)
  assert.match(remote, /previous_active_release/)
  assert.match(remote, /previous_stoka_image/)
  assert.match(remote, /previous_seal_enabled_state/)
  assert.match(remote, /previous_expenses_enabled_state/)
  assert.match(remote, /previous_calculator_enabled_state/)
  assert.match(remote, /previous_folio_enabled_state/)
  assert.doesNotMatch(remote, /fapiaorule_unit_retired/)
  assert.doesNotMatch(remote, /fapiaorule_static_retired/)
  assert.doesNotMatch(remote, /create_fapiaorule_retirement_evidence/)
  assert.doesNotMatch(remote, /restore_fapiaorule_static_root/)
  assert.match(remote, /restore_web_roots/)
  assert.match(remote, /restore_systemd_units/)
  assert.match(remote, /restore_stoka_environment/)
  assert.match(remote, /restore_stoka_container/)
  assert.match(remote, /restore_nginx/)
  assert.match(remote, /verify_previous_services/)
  assert.match(remote, /handle_exit\(\)[\s\S]*trap '' HUP INT TERM[\s\S]*rollback_deployment/)
})

test('success commits the release only after internal, edge and normal-TLS checks', async () => {
  const remote = await readFile(remoteUrl, 'utf8')
  const internalHealth = remote.lastIndexOf('127.0.0.1:3000/api/health')
  const finalNginx = remote.lastIndexOf('run_with_stoka_lock_watchdog install_final_nginx')
  const retiredEdgeHealth = remote.lastIndexOf('fapiao-retired-edge')
  const retiredLegacyEdgeHealth = remote.lastIndexOf('fapiaorule-retired-edge')
  const publicRetiredHealth = remote.lastIndexOf('public-fapiao-retired')
  const publicLegacyRetiredHealth = remote.lastIndexOf('public-fapiaorule-retired')
  const commitRelease = remote.indexOf('commit_current_release')

  assert.ok(internalHealth >= 0 && internalHealth < commitRelease)
  assert.ok(finalNginx >= 0 && finalNginx < retiredEdgeHealth && retiredEdgeHealth < retiredLegacyEdgeHealth)
  assert.ok(retiredLegacyEdgeHealth < commitRelease)
  assert.ok(publicRetiredHealth >= 0 && publicRetiredHealth < commitRelease)
  assert.ok(publicLegacyRetiredHealth >= 0 && publicLegacyRetiredHealth < commitRelease)
  assert.match(remote, /STOKA_INITIAL_ADMIN_PASSWORD/)
  assert.match(remote, /remove_legacy_stoka_initial_admin_password/)
  assert.match(remote, /systemctl enable seal/)
  assert.doesNotMatch(remote, /systemctl disable --now fapiaorule/)
  assert.match(remote, /systemctl enable expenses/)
  assert.match(remote, /systemctl enable calculator/)
  assert.match(remote, /systemctl enable trada-folio/)
  assert.match(remote, /install-nginx-config\.sh[\s\S]*--allow-managed-location-additions/)
  assert.match(remote, /systemd-analyze verify[\s\S]*passauth_unit_stage[\s\S]*seal_unit_stage[\s\S]*expenses_unit_stage/)
  assert.doesNotMatch(remote, /fapiaorule_unit_stage/)
  assert.doesNotMatch(remote, /WorkingDirectory="/)
  assert.doesNotMatch(remote, /EnvironmentFile="/)

  const sealUnit = remote.match(/SEAL_UNIT_CONTENT[\s\S]*?SEAL_UNIT_CONTENT_END/)?.[0] ?? remote
  assert.doesNotMatch(sealUnit, /SESSION_COOKIE_PATH/)
  const expensesUnit = remote.match(/EXPENSES_UNIT_CONTENT[\s\S]*?EXPENSES_UNIT_CONTENT_END/)?.[0] ?? remote
  assert.match(expensesUnit, /PLATFORM_AUTH_MODE=required/)
  assert.match(expensesUnit, /PORT=8794/)
  assert.match(expensesUnit, /EnvironmentFile=\$expenses_env_file_unit/)
  assert.match(expensesUnit, /Environment="EXPENSES_STORAGE_DIR=\$expenses_storage_dir_unit"/)
  assert.match(expensesUnit, /ReadWritePaths=.*"\$expenses_storage_dir_unit"/)
  assert.doesNotMatch(expensesUnit, /SESSION_COOKIE_PATH/)
  assert.ok(remote.lastIndexOf('public-expenses') < commitRelease)
  assert.ok(remote.lastIndexOf('public-calculator') < commitRelease)
  assert.ok(remote.lastIndexOf('public-folio') < commitRelease)
})

test('retired Fapiao artifacts refuse deployment without touching legacy data or current services', async () => {
  for (const artifact of ['legacy-installation', 'sqlite', '-wal', '-shm', '-journal', 'uploads', 'dangling-link', 'loaded-service']) {
    const fixture = await deployFixture({ legacyFapiao: artifact === 'legacy-installation' })
    try {
      fixture.args[22] = Buffer.from(fixture.fapiaoruleWeb).toString('base64')
      fixture.args[23] = Buffer.from(fixture.fapiaoruleSqlite).toString('base64')
      fixture.args[24] = Buffer.from(fixture.fapiaoruleStorage).toString('base64')
      await mkdir(path.dirname(fixture.fapiaoruleSqlite), { recursive: true })
      let residue
      if (artifact === 'sqlite' || artifact.startsWith('-')) {
        residue = `${fixture.fapiaoruleSqlite}${artifact === 'sqlite' ? '' : artifact}`
        await writeFile(residue, 'retired evidence retained')
      } else if (artifact === 'uploads') {
        await mkdir(fixture.fapiaoruleStorage)
      } else if (artifact === 'dangling-link') {
        await symlink(path.join(fixture.root, 'missing-target'), fixture.fapiaoruleSqlite)
      }
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, '', artifact === 'loaded-service'
        ? { TRADA_TEST_FAPIAO_LOAD_STATE: 'loaded' } : {})
      assert.notEqual(result.status, 0, artifact)
      assert.match(result.stderr, /Retired Fapiao/, artifact)
      assert.deepEqual(await liveSnapshot(fixture), before, artifact)
      if (residue) assert.equal(await readFile(residue, 'utf8'), 'retired evidence retained')
      const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
      assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:(restart|stop|disable|enable) /)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('retired Fapiao canonical residue refuses deployment when every optional path is empty', async () => {
  for (const canonicalPath of [
    '/var/www/fapiaorule', '/var/lib/fapiaorule/fapiaorule.sqlite',
    '/var/lib/fapiaorule/fapiaorule.sqlite-wal', '/var/lib/fapiaorule/fapiaorule.sqlite-shm',
    '/var/lib/fapiaorule/fapiaorule.sqlite-journal', '/var/lib/fapiaorule/uploads',
  ]) {
    const fixture = await deployFixture()
    try {
      assert.deepEqual(fixture.args.slice(22, 25), ['', '', ''])
      const residue = path.join(fixture.root, 'canonical-retired-residue')
      await writeFile(residue, 'retired evidence retained')
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, '', {
        TRADA_TEST_CANONICAL_FAPIAO_PATH: canonicalPath,
        TRADA_TEST_CANONICAL_FAPIAO_FIXTURE: residue,
      })
      assert.notEqual(result.status, 0, canonicalPath)
      assert.match(result.stderr, /Retired Fapiao artifact remains/, canonicalPath)
      assert.deepEqual(await liveSnapshot(fixture), before)
      assert.equal(await readFile(residue, 'utf8'), 'retired evidence retained')
      assert.doesNotMatch(await readFile(path.join(fixture.state, 'log'), 'utf8'),
        /nginx-install:maintenance|systemctl:(restart|stop|disable|enable) /)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('retired Fapiao backup commands are unavailable and create no artifacts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-retired-backup-cli-'))
  try {
    for (const mode of ['inventory', 'retirement-manifest']) {
      const result = spawnSync(process.execPath, [deployBackupScript, mode, '--directory', root], { encoding: 'utf8' })
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /Usage:/)
      assert.deepEqual(await readdir(root), [])
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('later releases need no Fapiao retirement paths after the legacy unit and static root are gone', async () => {
  const fixture = await deployFixture({ legacyFapiao: false })
  try {
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.equal((await liveSnapshot(fixture)).fapiaoruleEnabled, 'not-found')
    await assert.rejects(
      stat(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/retirement')),
      /ENOENT/,
    )
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /fapiaorule-final-retirement|retirement\/fapiaorule\.sqlite/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('retired Fapiao route exposure rolls back and does not commit current release', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const currentPath = path.join(fixture.remoteRoot, '.trada-deploy/current')
    const currentBefore = await realpath(currentPath)
    const result = runRemote(fixture, '', { TRADA_TEST_RETIRED_ROUTE_STATUS: '200' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /fapiao-retired/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.equal((await liveSnapshot(fixture)).folioEnabled, 'not-found')
    await assert.rejects(readFile(path.join(fixture.units, 'trada-folio.service')), /ENOENT/)
    assert.equal(await realpath(currentPath), currentBefore)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('mocked build failure performs zero live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, 'build')
    assert.notEqual(result.status, 0)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
    assert.doesNotMatch(log, /docker:.*\bup\b/)
    assert.doesNotMatch(log, /lock-session-start/)
    await assert.rejects(readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/backup-manifest.json')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('Folio private env is mandatory before building or changing the live release', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    await rm(fixture.folioEnv)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Folio production env and config files must exist/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)|docker:.*\bbuild\b/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('mocked late-health failure restores static roots, units, env, Seal enablement and old Stoka image', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, 'late-health')
    assert.notEqual(result.status, 0, result.stdout)
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.equal((await liveSnapshot(fixture)).folioEnabled, 'not-found')
    await assert.rejects(readFile(path.join(fixture.units, 'trada-folio.service')), /ENOENT/)
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /\/remote$/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /docker:image tag old-image stoka-app:latest/)
    assert.match(log, /docker:.*\bup\b.*--no-build/)
    assert.match(log, /systemctl:disable seal/)
    assert.match(log, /lock-session-start/)
    assert.match(log, /lock-session-end/)
    assert.equal((log.match(/^nginx-install:maintenance$/gm) ?? []).length, 2, log)
    assert.equal((log.match(/nginx-install:final/g) ?? []).length, 1, log)
    const rollbackMaintenance = log.lastIndexOf('nginx-install:maintenance')
    const rollbackContainer = log.lastIndexOf('docker:image tag old-image stoka-app:latest')
    const nginxRestoreReload = log.lastIndexOf('systemctl:reload nginx')
    assert.ok(rollbackMaintenance >= 0 && rollbackContainer > rollbackMaintenance, log)
    assert.ok(nginxRestoreReload > rollbackContainer, log)
    await assert.rejects(readFile(path.join(fixture.state, 'maintenance-active')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('rollback restores an existing Folio service and its verified SQLite backup', async () => {
  const fixture = await deployFixture()
  try {
    await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-trada-folio-unit\n')
    await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
    await writeFile(path.join(fixture.state, 'active-trada-folio'), 'active\n')
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, 'late-health')
    assert.notEqual(result.status, 0, result.stdout)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /systemctl:is-active --quiet trada-folio/)
    assert.match(log, /node:.*create-deploy-backups\.mjs sqlite .*--database-identity folio/)
    assert.match(log, /nginx-install:final/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('existing Folio service without SQLite database refuses release before live mutation', async () => {
  const fixture = await deployFixture()
  try {
    await rm(path.join(fixture.root, 'folio-data/folio.sqlite'))
    await writeFile(path.join(fixture.units, 'trada-folio.service'), 'old-trada-folio-unit\n')
    await writeFile(path.join(fixture.state, 'enabled-trada-folio'), 'enabled\n')
    await writeFile(path.join(fixture.state, 'active-trada-folio'), 'active\n')
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Folio production projection identity preflight failed/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('failed release accumulates and reports candidate and rollback image cleanup failures', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'late-health', { TRADA_TEST_FAIL_IMAGE_CLEANUP: 'both' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /candidate image cleanup failed/i)
    assert.match(result.stderr, /rollback image cleanup failed/i)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /docker:image-rm-failed:trada-stoka-candidate:test-release/)
    assert.match(log, /docker:image-rm-failed:trada-stoka-rollback:test-release/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('rollback stops before restoring the old stack when the maintenance gate cannot be reactivated', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'late-health', { TRADA_TEST_FAIL_MAINTENANCE_ROLLBACK: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /maintenance|Rollback incomplete/i)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /nginx-install:maintenance-attempt:2/)
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
    assert.doesNotMatch(log, /mv:.*\.trada-old-test-release .*\/web\/(?:passauth|selector|formdesk|seal|expenses|calculator)/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
    await readFile(
      path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/backend/apps/stoka/docker-compose.yml'),
      'utf8',
    )
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('every staged web and unit swap midpoint restores untouched live surfaces', async () => {
  for (const failAt of [
    'after-passauth-swap', 'after-selector-swap', 'after-formdesk-swap', 'after-seal-swap', 'after-expenses-swap', 'after-calculator-swap', 'before-stoka-static-swap', 'after-stoka-static-swap',
    'after-passauth-unit-swap', 'after-formdesk-unit-swap', 'after-seal-unit-swap', 'after-expenses-unit-swap', 'after-calculator-unit-swap',
  ]) {
    const fixture = await deployFixture()
    try {
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, failAt)
      assert.notEqual(result.status, 0, failAt)
      assert.deepEqual(await liveSnapshot(fixture), before, failAt)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('an early restore failure is accumulated even when later rollback checks succeed', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'late-health', { TRADA_TEST_FAIL_RESTORE: '1' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Rollback incomplete/)
    assert.match(result.stderr, /Rollback evidence retained/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/backend/apps/stoka/docker-compose.yml'), 'utf8')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /systemctl:is-active --quiet seal/)
    assert.equal([...log.matchAll(/docker:.*\bup\b/g)].length, 3)
    assert.equal([...log.matchAll(/docker:compose -p richer .*\bup\b/g)].length, 2)
    assert.equal([...log.matchAll(/docker:compose -p stoka .*\bup\b/g)].length, 1)
    assert.doesNotMatch(log, /systemctl:reload nginx/)
    await readFile(path.join(fixture.state, 'maintenance-active'), 'utf8')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('common deployment gate refuses an unresolved Stoka retirement before frontend, App, or full release paths', async () => {
  const controller = await readFile(remoteUrl, 'utf8')
  const pendingGuard = controller.indexOf("[[ ! -e \"$stoka_retirement_pending\"")
  assert.ok(pendingGuard >= 0)
  for (const releasePath of [
    controller.indexOf('try_frontend_release\n', pendingGuard),
    controller.indexOf('try_app_release\n', pendingGuard),
    controller.indexOf('stoka_release_mode=', pendingGuard),
  ]) assert.ok(releasePath > pendingGuard, 'pending gate must precede every release mode')

  const fixture = await deployFixture()
  try {
    const pending = path.join(fixture.remoteRoot, '.trada-deploy/stoka-retirement-pending.json')
    await writeFile(pending, '{"schemaVersion":1}\n', { mode: 0o600 })
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Stoka retirement requires recovery/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /npm:ci|docker:build|nginx-install/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('controlled Stoka retirement stops writes, retains a dedicated verified backup, and clears pending only after commit', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_STOKA_RELEASE_MODE: 'controlled-retirement' })
    assert.equal(result.status, 0, result.stderr)
    const deployRoot = path.join(fixture.remoteRoot, '.trada-deploy')
    const backupRoot = path.join(deployRoot, 'stoka-retirement-backups/test-release')
    await Promise.all([
      readFile(path.join(backupRoot, 'stoka.sql'), 'utf8'),
      readFile(path.join(backupRoot, 'backup-manifest.json'), 'utf8'),
      readFile(path.join(backupRoot, 'snapshot-receipt.json'), 'utf8'),
      readFile(path.join(backupRoot, 'expected-schema-migrations.txt'), 'utf8'),
      readFile(path.join(backupRoot, 'actual-schema-migrations.txt'), 'utf8'),
      readFile(path.join(backupRoot, 'release-journal.json'), 'utf8'),
    ])
    await assert.rejects(readFile(path.join(deployRoot, 'stoka-retirement-pending.json')), /ENOENT/)
    const receipt = JSON.parse(await readFile(path.join(backupRoot, 'snapshot-receipt.json'), 'utf8'))
    assert.deepEqual(receipt.tables.map((table) => table.name), ['inventories', 'schema_migrations'])
    assert.ok(receipt.tables.every((table) => table.rowCount === 1))
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const maintenance = log.indexOf('nginx-install:maintenance')
    const stop = log.search(/docker:compose -p stoka .*stop app/)
    const backup = log.indexOf('PGAPPNAME=trada-retirement-backup-test-release')
    const migration = log.indexOf('--phase migration-started')
    const candidate = log.search(/docker:compose -p stoka .*up -d --no-deps --no-build app/)
    const traffic = log.lastIndexOf('--phase traffic-may-open')
    const finalNginx = log.indexOf('nginx-install:final')
    assert.ok(maintenance >= 0 && stop > maintenance && backup > stop, log)
    assert.ok(migration > backup && candidate > migration && traffic > candidate && finalNginx > traffic, log)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('controlled Stoka retirement restarts old code when stop-write admission fails before migration', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', {
      TRADA_TEST_STOKA_RELEASE_MODE: 'controlled-retirement',
      TRADA_TEST_UNEXPECTED_STOKA_CONNECTIONS: '1',
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /unexpected database connection/i)
    const deployRoot = path.join(fixture.remoteRoot, '.trada-deploy')
    await assert.rejects(readFile(path.join(deployRoot, 'stoka-retirement-pending.json')), /ENOENT/)
    await readFile(path.join(deployRoot, 'stoka-retirement-backups/test-release/release-journal.json'), 'utf8')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /docker:start old-stoka-container/)
    assert.doesNotMatch(log, /--phase migration-started/)
    await assert.rejects(readFile(path.join(fixture.state, 'maintenance-active')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('controlled Stoka retirement restores the verified database before old code on pre-traffic failure', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'stoka-retirement-candidate-healthy', {
      TRADA_TEST_STOKA_RELEASE_MODE: 'controlled-retirement',
    })
    assert.notEqual(result.status, 0)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const restore = log.indexOf('retirement-database-restore')
    const oldTag = log.indexOf('docker:image tag old-image stoka-app:latest')
    assert.ok(restore >= 0 && oldTag > restore, log)
    assert.match(log, /assert-restorable/)
    assert.match(log, /snapshot-verify/)
    assert.match(log, /--phase database-restored/)
    const deployRoot = path.join(fixture.remoteRoot, '.trada-deploy')
    await assert.rejects(readFile(path.join(deployRoot, 'stoka-retirement-pending.json')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.state, 'maintenance-active')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('controlled Stoka retirement keeps maintenance and pending state when database restore fails', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'stoka-retirement-candidate-healthy', {
      TRADA_TEST_STOKA_RELEASE_MODE: 'controlled-retirement',
      TRADA_TEST_FAIL_DATABASE_RESTORE: '1',
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /database restore failed|Rollback incomplete/i)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/stoka-retirement-pending.json'), 'utf8')
    await readFile(path.join(fixture.state, 'maintenance-active'), 'utf8')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('controlled Stoka retirement never restores old state after the durable traffic boundary', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, 'stoka-retirement-traffic-may-open', {
      TRADA_TEST_STOKA_RELEASE_MODE: 'controlled-retirement',
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /crossed the traffic boundary/i)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /retirement-database-restore/)
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
    assert.match(log, /--phase recovery-required/)
    const traffic = log.lastIndexOf('--phase traffic-may-open')
    const stoppedCandidate = log.lastIndexOf('docker:compose -p stoka')
    assert.ok(stoppedCandidate > traffic && log.slice(stoppedCandidate).includes('stop app'), log)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/stoka-retirement-pending.json'), 'utf8')
    await readFile(path.join(fixture.state, 'maintenance-active'), 'utf8')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('mocked successful deployment commits current release and removes only the legacy Stoka password', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    const after = await liveSnapshot(fixture)
    assert.ok(after.web.every((value) => value.startsWith('new-')))
    assert.ok(after.units.every((value) => value?.includes('/.trada-deploy/releases/test-release')))
    assert.doesNotMatch(after.units[2], /SESSION_COOKIE_PATH/)
    assert.doesNotMatch(after.env, /^STOKA_INITIAL_ADMIN_PASSWORD=/m)
    assert.match(after.env, /^STOKA_POSTGRES_PASSWORD=test-only$/m)
    assert.equal((await stat(path.join(fixture.remoteRoot, 'backend/apps/stoka/.env'))).mode & 0o777, 0o600)
    assert.equal(after.sealEnabled, 'enabled')
    assert.equal(after.expensesEnabled, 'enabled')
    assert.equal(after.calculatorEnabled, 'enabled')
    assert.equal(after.folioEnabled, 'enabled')
    assert.match(after.units.at(-1) ?? '', /backend\/apps\/folio run start/)
    assert.equal(after.fapiaoruleEnabled, 'not-found')
    assert.equal(after.fapiaoruleUnit, null)
    assert.equal(after.fapiaoruleActive, false)
    assert.equal(after.fapiaoruleStatic, null)
    assert.equal(after.dockerImage, 'new-image')
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /releases\/test-release$/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/backup-manifest.json'), 'utf8')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /lock-session-start/)
    assert.match(log, /lock-session-end/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('explicit full release onboards ButterCheck when the previous eight-App runtime has no service or static root', async () => {
  const fixture = await deployFixture()
  try {
    await rm(fixture.web.buttercheck, { recursive: true, force: true })
    await rm(path.join(fixture.units, 'trada-buttercheck.service'), { force: true })
    await rm(path.join(fixture.state, 'active-trada-buttercheck'), { force: true })
    await rm(path.join(fixture.state, 'enabled-trada-buttercheck'), { force: true })

    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.match(await readFile(path.join(fixture.web.buttercheck, 'index.txt'), 'utf8'), /new-frontend\/apps\/buttercheck\/dist/)
    assert.match(await readFile(path.join(fixture.units, 'trada-buttercheck.service'), 'utf8'), /MemoryMax=1024M/)
    assert.equal((await readFile(path.join(fixture.state, 'enabled-trada-buttercheck'), 'utf8')).trim(), 'enabled')
    assert.equal((await readFile(path.join(fixture.state, 'active-trada-buttercheck'), 'utf8')).trim(), 'active')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /systemctl:restart .*trada-buttercheck/)
    const initialize = log.indexOf('buttercheck/dist-server/server/initializePermissions.js')
    assert.ok(initialize >= 0 && initialize < log.search(/systemctl:restart .*trada-buttercheck/), log)
    assert.match(await readFile(path.join(fixture.units, 'trada-buttercheck.service'), 'utf8'), /buttercheck-permissions\.sqlite/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('failed first ButterCheck full release removes the newly created service and static root', async () => {
  const fixture = await deployFixture()
  try {
    await rm(fixture.web.buttercheck, { recursive: true, force: true })
    await rm(path.join(fixture.units, 'trada-buttercheck.service'), { force: true })
    await rm(path.join(fixture.state, 'active-trada-buttercheck'), { force: true })
    await rm(path.join(fixture.state, 'enabled-trada-buttercheck'), { force: true })

    const result = runRemote(fixture, 'after-buttercheck-unit-swap')
    assert.equal(result.status, 97, result.stderr)
    await assert.rejects(readFile(path.join(fixture.web.buttercheck, 'index.txt')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.units, 'trada-buttercheck.service')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.state, 'active-trada-buttercheck')), /ENOENT/)
    assert.equal((await readFile(path.join(fixture.state, 'enabled-trada-buttercheck'), 'utf8')).trim(), 'disabled')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('first Label full release creates an isolated unit and static root', async () => {
  const fixture = await deployFixture()
  try {
    await rm(fixture.web.label, { recursive: true, force: true })
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    assert.match(await readFile(path.join(fixture.web.label, 'index.txt'), 'utf8'), /new-frontend\/apps\/label\/dist/)
    const unit = await readFile(path.join(fixture.units, 'trada-label.service'), 'utf8')
    assert.match(unit, /Environment=PORT=8799/)
    assert.match(unit, /EnvironmentFile=/)
    assert.match(unit, /backend\/apps\/label run start/)
    assert.equal((await readFile(path.join(fixture.state, 'enabled-trada-label'), 'utf8')).trim(), 'enabled')
    assert.equal((await readFile(path.join(fixture.state, 'active-trada-label'), 'utf8')).trim(), 'active')
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /frontend-release-artifacts\.mjs candidate-paths/)
    assert.match(log, /--database-identity label --required-table label_user_templates|--optional-database-identities label/)
    assert.match(log, /systemctl:restart .*trada-label/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('missing private Label configuration blocks full release before live mutation', async () => {
  const fixture = await deployFixture()
  try {
    await rm(fixture.labelEnv)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Label production env, runtime paths, and matching Folio service token are required/)
    assert.equal(await readFile(path.join(fixture.web.label, 'index.txt'), 'utf8'), 'old-label\n')
    await assert.rejects(readFile(path.join(fixture.units, 'trada-label.service')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('Label env cannot redirect the service to an unbacked SQLite path', async () => {
  const fixture = await deployFixture()
  try {
    await writeFile(fixture.labelEnv, 'SQLITE_PATH=/tmp/unbacked-label.sqlite\nFOLIO_BASE_URL=http://127.0.0.1:8797\nPLATFORM_AUTH_MODE=required\nPLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176\nPLATFORM_SESSION_COOKIE_NAME=passauth_session\nFOLIO_LABEL_TOKEN=synthetic-label-folio-token-0123456789\n', { mode: 0o600 })
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Label production env, runtime paths, and matching Folio service token are required/)
    assert.equal(await readFile(path.join(fixture.web.label, 'index.txt'), 'utf8'), 'old-label\n')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('missing Folio-side Label token blocks full release before live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const folioEnv = await readFile(fixture.folioEnv, 'utf8')
    await writeFile(fixture.folioEnv, folioEnv.replace(/^FOLIO_LABEL_TOKEN=.*\n/m, ''), { mode: 0o600 })
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Label production env, runtime paths, and matching Folio service token are required/)
    assert.equal(await readFile(path.join(fixture.web.label, 'index.txt'), 'utf8'), 'old-label\n')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('first Label release refuses a dangling SQLite symlink before live mutation', async () => {
  const fixture = await deployFixture()
  try {
    await symlink(path.join(fixture.root, 'missing-label.sqlite'), path.join(fixture.root, 'label-data/label.sqlite'))
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Label SQLite database path must not be a symbolic link/)
    assert.equal(await readFile(path.join(fixture.web.label, 'index.txt'), 'utf8'), 'old-label\n')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('failed first Label full release removes its new unit and static root', async () => {
  const fixture = await deployFixture()
  try {
    await rm(fixture.web.label, { recursive: true, force: true })
    const result = runRemote(fixture, 'after-label-unit-swap')
    assert.equal(result.status, 97, result.stderr)
    await assert.rejects(readFile(path.join(fixture.web.label, 'index.txt')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.units, 'trada-label.service')), /ENOENT/)
    await assert.rejects(readFile(path.join(fixture.state, 'active-trada-label')), /ENOENT/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('successful deployment retains only the current and previous releases regardless of SHA ordering', async () => {
  const fixture = await deployFixture()
  const releases = path.join(fixture.remoteRoot, '.trada-deploy', 'releases')
  const previousRelease = path.join(releases, 'zz-previous-release')
  const staleReleases = [
    path.join(releases, 'zzz-stale-release'),
    path.join(releases, 'yyy-stale-release'),
  ]
  try {
    await Promise.all([
      mkdir(path.join(previousRelease, 'backend/apps/stoka'), { recursive: true }),
      mkdir(path.join(previousRelease, 'backend/apps/richer'), { recursive: true }),
      ...staleReleases.map((directory) => mkdir(directory, { recursive: true })),
    ])
    await writeFile(path.join(previousRelease, 'backend/apps/stoka/docker-compose.yml'), 'services: {}\n')
    await writeFile(path.join(previousRelease, 'backend/apps/richer/docker-compose.yml'), 'services: {}\n')
    await rm(path.join(fixture.remoteRoot, '.trada-deploy', 'current'))
    await symlink(previousRelease, path.join(fixture.remoteRoot, '.trada-deploy', 'current'))

    const result = runRemote(fixture)

    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual((await readdir(releases)).sort(), ['test-release', 'zz-previous-release'])
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('successful release reports cleanup failure with a warning and nonzero status without rollback', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_FAIL_SUCCESS_CLEANUP: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /committed.*cleanup|cleanup.*operator attention/i)
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /releases\/test-release$/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /rm:injected-success-cleanup-failure/)
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deployment lock, schema, and systemd-unit uncertainty fail before any live mutation', async () => {
  for (const [name, env] of [
    ['lock', { TRADA_TEST_LOCK_CONFLICT: '1' }],
    ['running-job', { TRADA_TEST_RUNNING_JOB_CONFLICT: '1' }],
    ['schema', { TRADA_TEST_SCHEMA_CONFLICT: '1' }],
    ['systemd-unit', { TRADA_TEST_UNIT_VERIFY_FAIL: '1' }],
  ]) {
    const fixture = await deployFixture()
    try {
      const before = await liveSnapshot(fixture)
      const result = runRemote(fixture, '', env)
      assert.notEqual(result.status, 0, name)
      if (name === 'running-job') {
        assert.match(result.stderr, /running restore or backup/i)
      }
      assert.deepEqual(await liveSnapshot(fixture), before, name)
      const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
      if (name === 'lock' || name === 'running-job') {
        assert.equal(log.match(/lock-session-start/g)?.length, 1, `${name}: ${log}`)
      }
      assert.doesNotMatch(log, /systemctl:(restart|enable|daemon-reload)/, name)
      assert.doesNotMatch(log, /docker:.*\bup\b/, name)
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
})

test('current-release commit failure rolls back while the Stoka deploy lock is still held', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_FAIL_CURRENT_COMMIT: '1' })
    assert.notEqual(result.status, 0)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    const rollbackIndex = log.lastIndexOf('docker:image tag old-image stoka-app:latest')
    const lockEndIndex = log.lastIndexOf('lock-session-end')
    assert.ok(rollbackIndex >= 0 && lockEndIndex > rollbackIndex, 'rollback must complete before lock release')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('lock-release failure after healthy commit preserves the committed release without rollback', async () => {
  const fixture = await deployFixture()
  try {
    const result = runRemote(fixture, '', { TRADA_TEST_LOCK_RELEASE_FAIL: '1' })
    assert.notEqual(result.status, 0)
    assert.match(await readlink(path.join(fixture.remoteRoot, '.trada-deploy/current')), /releases\/test-release$/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'), 'utf8')
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})


test('tools-only controller commits tooling identity without touching any live application surface', async () => {
  const fixture = await deployFixture()
  await executable(path.join(fixture.bin, 'node'), `#!/usr/bin/env bash\nif [[ \"$1\" == *verify-release-coverage.mjs ]]; then [[ \"\${3:-}\" == --installed ]]; exit $?; fi\nexec '${process.execPath}' \"$@\"\n`)
  try {
    const deployRoot = path.join(fixture.remoteRoot, '.trada-deploy')
    const incoming = path.join(deployRoot, 'incoming-test-release')
    const runtime = path.join(deployRoot, 'releases', 'runtime')
    await mkdir(runtime, { recursive: true })
    await rm(path.join(deployRoot, 'current'))
    await symlink(runtime, path.join(deployRoot, 'current'))
    await rm(path.join(incoming, '.trada-force-full'))
    await writeFile(path.join(incoming, '.trada-tools-only'), '')
    const toolPath = 'trada/tooling/scripts/ops/deploy-production-remote.sh'
    await writeFile(path.join(incoming, toolPath), await readFile(remoteUrl))
    const hashEntry = (bytes) => `100644:${createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')}`
    await mkdir(path.dirname(path.join(runtime, toolPath)), { recursive: true })
    await writeFile(path.join(runtime, toolPath), 'old tooling\n')
    const oldCommit = 'a'.repeat(40)
    for (const [root, commit] of [[runtime, oldCommit], [incoming, productionHead]]) {
      const bytes = await readFile(path.join(root, toolPath))
      await chmod(path.join(root, toolPath), 0o644)
      await writeFile(path.join(root, '.trada-source.json'), JSON.stringify({ schemaVersion: 1, commit, nginxHash: `sha256:${'e'.repeat(64)}`, files: { [toolPath]: hashEntry(bytes) } }))
      await writeFile(path.join(root, '.trada-release.json'), JSON.stringify({ source: { commit, dirty: false } }))
    }
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, new RegExp(`TRADA_DEPLOY_RESULT tooling - ${productionHead}`))
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.equal(await realpath(path.join(deployRoot, 'current')), runtime)
    const state = JSON.parse(await readFile(path.join(deployRoot, 'tooling-source.json'), 'utf8'))
    assert.equal(state.toolCommit, productionHead)
    assert.equal(state.runtimeCommit, oldCommit)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8').catch(() => '')
    assert.doesNotMatch(log, /npm:|nginx-install:|systemctl:(?:stop|start|restart)|pg_dump|docker:.*(?:build|up)/)
    assert.doesNotMatch(log, /frontend-release-artifacts\.mjs candidate-paths/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('controller refuses unavailable automatic baseline before build or live mutation', async () => {
  const fixture = await deployFixture()
  await executable(path.join(fixture.bin, 'node'), `#!/usr/bin/env bash\nif [[ \"$1\" == *verify-release-coverage.mjs ]]; then [[ \"\${3:-}\" == --installed ]]; exit $?; fi\nexec '${process.execPath}' \"$@\"\n`)
  try {
    const incoming = path.join(fixture.remoteRoot, '.trada-deploy/incoming-test-release')
    await rm(path.join(incoming, '.trada-force-full'))
    await writeFile(path.join(incoming, '.trada-source.json'), JSON.stringify({ schemaVersion: 1, commit: productionHead, nginxHash: `sha256:${'e'.repeat(64)}`, files: { 'README.md': `100644:${'a'.repeat(40)}` } }))
    await writeFile(path.join(incoming, '.trada-release.json'), JSON.stringify({ source: { commit: productionHead, dirty: false } }))
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture)
    assert.notEqual(result.status, 0)
    assert.match(result.stdout + result.stderr, /production-source-baseline-unavailable/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8').catch(() => '')
    assert.doesNotMatch(log, /npm:|nginx-install:|systemctl:(?:stop|start|restart)|pg_dump/)
    assert.doesNotMatch(log, /frontend-release-artifacts\.mjs candidate-paths/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

for (const proofFails of [false, true]) {
  test(`launcher independently proves tooling-only state${proofFails ? ' and rejects failed proof' : ' without business probes'}`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'trada-tooling-launcher-'))
    try {
      const bin = path.join(root, 'bin'), key = path.join(root, 'key.pem'), nginxConfig = path.join(root, 'nginx.conf'), log = path.join(root, 'proof.log')
      await mkdir(bin)
      await writeFile(key, 'fixture-only'); await writeFile(nginxConfig, 'fixture nginx')
      const committedDeploy = await createCommittedDeployRepository(root)
      await executable(path.join(bin, 'git'), '#!/usr/bin/env bash\nexec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"\n')
      await executable(path.join(bin, 'rsync'), '#!/usr/bin/env bash\n[[ "$*" != *--version* ]]\n')
      await executable(path.join(bin, 'ssh'), `#!/usr/bin/env bash
if [[ "$*" == *' proof '* ]]; then
  printf 'independent-proof\\n' >> "$TRADA_TEST_PUBLIC_LOG"
  [[ "$*" == *"$TRADA_TEST_COMMIT"* && "$*" == *'readlink -f'* ]] || exit 92
  exit ${proofFails ? 71 : 0}
fi
printf 'TRADA_DEPLOY_RESULT tooling - %s\\n' "$TRADA_TEST_COMMIT"
`)
      await executable(path.join(bin, 'curl'), '#!/usr/bin/env bash\nprintf unexpected-business-probe >> "$TRADA_TEST_PUBLIC_LOG"\nexit 91\n')
      const result = spawnSync('bash', [...productionDeployArgs(committedDeploy.head), '--tools-only'], {
        cwd: process.cwd(), encoding: 'utf8', env: { ...launcherTransportEnv({ bin, committedDeploy, key, nginxConfig, root, transportMarker: path.join(root, 'transport') }), TRADA_TEST_COMMIT: committedDeploy.head, TRADA_TEST_PUBLIC_LOG: log },
      })
      assert.equal(result.status, proofFails ? 71 : 0, result.stderr)
      assert.equal(await readFile(log, 'utf8'), 'independent-proof\n')
    } finally { await rm(root, { recursive: true, force: true }) }
  })
}


test('installed maintenance coverage failure blocks the controller before build, backup or live mutation', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_COVERAGE_CONFLICT: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stdout + result.stderr, /release coverage mismatch/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /verify-release-coverage\.mjs .* --installed/)
    assert.doesNotMatch(log, /npm:|nginx-install:|systemctl:(?:stop|start|restart)|pg_dump|docker:.*(?:build|up)/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

// Only controller fixtures opt into the real cutover journal and fence functions.
// The injected installation trust root is private temporary storage, never /etc.
async function readModelControllerFixture() {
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

async function assertReadModelRecovery(fixture, { afterStart = false, afterOpen = false } = {}) {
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

async function failedReadModelRecoveryFixture() {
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

test('formal failed-commit recovery runs the full controller and activates only the new SHA', async () => {
  const fixture = await failedReadModelRecoveryFixture()
  try {
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.equal(result.status, 0, result.stdout + result.stderr + await readFile(path.join(fixture.state, 'log'), 'utf8'))
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.phase, 'active')
    assert.equal(journal.commit, productionHead)
    assert.equal(journal.previousBindings.at(-1).commit, fixture.failedCommit)
    assert.deepEqual(journal.history.map(item => item.phase), ['prepared', 'initializing', 'recovery-required', 'prepared', 'initializing', 'validating', 'active'])
    assert.equal(await realpath(path.join(fixture.remoteRoot, '.trada-deploy/current')), journal.releasePath)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.ok(log.indexOf('read-model-guard:prepare-failed-commit') < log.indexOf('systemctl:restart trada-folio'), log)
    assert.ok(log.indexOf('read-model:readiness') < log.lastIndexOf('nginx-install:final'), log)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('failed-commit recovery rejects wrong failed SHA before build or backup', async () => {
  const fixture = await failedReadModelRecoveryFixture()
  try {
    const incoming = path.join(fixture.remoteRoot, '.trada-deploy/incoming-test-release')
    await writeFile(path.join(incoming, '.trada-folio-read-model-recovery'), 'e'.repeat(40) + '\n')
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.notEqual(result.status, 0)
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.phase, 'recovery-required')
    assert.equal(journal.commit, fixture.failedCommit)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /npm:|pg_dump|docker:.*build|systemctl:stop/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('failed-commit recovery tooling stage proves scene without changing journal or business', async () => {
  const fixture = await failedReadModelRecoveryFixture()
  try {
    const incoming = path.join(fixture.remoteRoot, '.trada-deploy/incoming-test-release')
    await rm(path.join(incoming, '.trada-force-full'))
    await rm(path.join(incoming, '.trada-folio-read-model'))
    await writeFile(path.join(incoming, '.trada-tools-only'), '')
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.phase, 'recovery-required')
    assert.equal(journal.commit, fixture.failedCommit)
    const receipt = await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/folio-recovery-topology.txt'), 'utf8')
    assert.match(receipt, /proof=systemd,docker,static-bytes,postgres,maintenance/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /npm:|systemctl:restart|docker:.*build|read-model-guard:prepare-failed-commit/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('failed-commit recovery preserves maintenance and old current after a post-CAS fault', async () => {
  const fixture = await failedReadModelRecoveryFixture()
  try {
    const result = runRemote(fixture, 'folio-read-model-fenced', fixture.readModelEnv)
    assert.notEqual(result.status, 0)
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.phase, 'recovery-required')
    assert.equal(journal.commit, productionHead)
    assert.equal(journal.previousBindings.at(-1).commit, fixture.failedCommit)
    assert.equal(journal.previousRelease, fixture.remoteRoot)
    assert.equal(await realpath(path.join(fixture.remoteRoot, '.trada-deploy/current')), fixture.remoteRoot)
    await readFile(path.join(fixture.state, 'maintenance-active'))
    await assert.rejects(readFile(path.join(fixture.state, 'active-trada-folio')), /ENOENT/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /docker:image tag old-image stoka-app:latest|retirement-database-restore/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('failed-commit recovery rejects static drift before build and keeps the failed journal', async () => {
  const fixture = await failedReadModelRecoveryFixture()
  try {
    await writeFile(path.join(fixture.web.selector, 'index.txt'), 'drifted selector bytes\n')
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Recovery static bytes differ/)
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.commit, fixture.failedCommit)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /npm:|pg_dump|docker:.*build/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('read-model controller completes full cutover only after readiness and preserves a durable fence', async () => {
  const fixture = await readModelControllerFixture()
  try {
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.equal(result.status, 0, result.stderr)
    const journal = JSON.parse(await readFile(path.join(fixture.cutover, 'pending.json'), 'utf8'))
    assert.equal(journal.phase, 'active')
    assert.deepEqual(journal.history.map(item => item.phase), ['prepared', 'initializing', 'validating', 'active'])
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.ok(log.indexOf('systemctl:stop trada-folio') < log.indexOf('secure-directory'), log)
    assert.ok(log.indexOf('install-fence') < log.indexOf('systemctl:restart trada-folio'), log)
    assert.ok(log.indexOf('projection-lock-transition') > log.indexOf('install-fence'), log)
    assert.ok(log.indexOf('projection-lock-transition') < log.indexOf('systemctl:restart trada-folio'), log)
    assert.ok(log.indexOf('read-model:readiness') > log.indexOf('projection-lock-transition'), log)
    assert.ok(log.indexOf('read-model:readiness') < log.lastIndexOf('nginx-install:final'), log)
    assert.doesNotMatch(await readFile(fixture.nginx, 'utf8'), /TRADA_MAINTENANCE_GATE/)
    assert.match(await readFile(path.join(fixture.cutover, 'runtime.env'), 'utf8'), /FOLIO_RUNTIME_MODE=read-model/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('read-model committed release records bounded cleanup ownership after current switches', async () => {
  const fixture = await readModelControllerFixture()
  try {
    const obsolete = path.join(fixture.remoteRoot, '.trada-deploy/releases/obsolete-committed')
    await mkdir(obsolete, { recursive: true })
    await writeFile(path.join(obsolete, '.trada-release.json'), JSON.stringify({ source: { commit: 'a'.repeat(40), dirty: false } }))
    await writeFile(path.join(obsolete, '.trada-committed.json'), JSON.stringify({ schemaVersion: 1, root: obsolete, commit: 'a'.repeat(40), previousRelease: fixture.remoteRoot }))
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const current = await realpath(path.join(fixture.remoteRoot, '.trada-deploy/current'))
    const receipt = JSON.parse(await readFile(path.join(current, '.trada-committed.json'), 'utf8'))
    assert.equal(receipt.commit, productionHead)
    assert.equal(receipt.root, current)
    await assert.rejects(stat(obsolete), /ENOENT/)
    for (const live of Object.values(fixture.web)) {
      await readFile(path.join(live, 'index.txt'))
      await assert.rejects(stat(path.join(path.dirname(live), `.${path.basename(live)}.trada-old-test-release`)), /ENOENT/)
    }
    await readFile(path.join(fixture.cutover, 'pending.json'))
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/stoka.env'))
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release-quiesced/folio.sqlite'))
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('read-model controller refuses missing probe configuration before maintenance', async () => {
  const fixture = await readModelControllerFixture()
  try {
    await writeFile(fixture.folioEnv, (await readFile(fixture.folioEnv, 'utf8')).replace(/^TRADA_INTERNAL_TOKEN=.*\n?/gm, ''))
    const result = runRemote(fixture, '', fixture.readModelEnv)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Folio internal probe failed/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /nginx-install:maintenance|systemctl:stop|projection-lock-transition/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('read-model controller preserves maintenance if lock transition loses its session', async () => {
  const fixture = await readModelControllerFixture()
  try {
    const result = runRemote(fixture, '', { ...fixture.readModelEnv, TRADA_TEST_PROJECTION_PHASE_FAIL: '1' })
    assert.notEqual(result.status, 0)
    await assertReadModelRecovery(fixture)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /read-model:readiness|retirement-database-restore/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

for (const scenario of [
  { name: 'failure after fencing', failAt: 'folio-read-model-fenced', afterStart: false },
  { name: 'readiness false', ready: 'false', afterStart: true },
  { name: 'failure after maintenance release', failAt: 'maintenance-released', afterStart: true, afterOpen: true },
]) test(`read-model controller retains maintenance and recovery evidence on ${scenario.name}`, async () => {
  const fixture = await readModelControllerFixture()
  try {
    const result = runRemote(fixture, scenario.failAt ?? '', { ...fixture.readModelEnv, TRADA_TEST_READ_MODEL_READY: scenario.ready ?? 'true' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /read-model recovery required/)
    if (scenario.failAt) assert.match(result.stderr, new RegExp(`Injected deploy failure at ${scenario.failAt}`))
    else assert.match(result.stderr, /publication\/consumer readiness did not pass/)
    await assertReadModelRecovery(fixture, scenario)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('read-model controller TERM after traffic opens reinstates maintenance without restarting old writer', async () => {
  const fixture = await readModelControllerFixture()
  let running
  try {
    running = runRemoteAsync(fixture, { ...fixture.readModelEnv, TRADA_TEST_READ_MODEL_BLOCK_AFTER_OPEN: '1' })
    await waitForPath(path.join(fixture.state, 'read-model-traffic-open-blocked'), 30_000)
    running.child.kill('SIGTERM')
    const result = await Promise.race([
      running.completion,
      new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Read-model TERM controller did not exit')), 15_000); timer.unref() }),
    ])
    assert.notEqual(result.code, 0)
    assert.match(result.stderr, /SIGTERM|interrupted|termination/i)
    assert.match(result.stderr, /read-model recovery required/)
    await assertReadModelRecovery(fixture, { afterStart: true, afterOpen: true })
  } finally {
    if (running?.child && running.child.exitCode === null) running.child.kill('SIGKILL')
    await rm(fixture.root, { recursive: true, force: true })
  }
})

async function addPrebuiltControllerFixture(fixture) {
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

test('prebuilt full release imports and rechecks both candidates while preserving normal backup and rollback gates', async () => {
  const fixture = await deployFixture()
  try {
    await addPrebuiltControllerFixture(fixture)
    const result = runRemote(fixture)
    assert.equal(result.status, 0, result.stderr)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.doesNotMatch(log, /docker:build /)
    assert.ok(log.indexOf('prebuilt:verify:bundle') < log.indexOf('npm:ci'))
    for (const app of ['stoka', 'richer']) {
      assert.ok(log.includes(`prebuilt:load:${app}`))
      const stable = log.indexOf(`docker:image tag trada-${app}-candidate:test-release`)
      assert.ok(stable > log.indexOf(`prebuilt:verify:${app}`))
    }
    assert.match(log, /backup|create-deploy-backups/)
    assert.match(log, /--no-deps --no-build app/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('explicit prebuilt import failure never falls back to a production image build or live switch', async () => {
  const fixture = await deployFixture()
  try {
    await addPrebuiltControllerFixture(fixture)
    const result = runRemote(fixture, '', { TRADA_TEST_PREBUILT_FAIL: 'richer' })
    assert.notEqual(result.status, 0)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /prebuilt:load:stoka/)
    assert.match(log, /prebuilt:load:richer/)
    assert.doesNotMatch(log, /docker:build |docker:image tag trada-.*-candidate/)
    assert.match(log, /docker:image rm trada-stoka-candidate:test-release/)
    const audit = path.join(fixture.remoteRoot, '.trada-deploy/prebuilt-imports/test-release')
    assert.equal(await readFile(path.join(audit, 'richer-attempt.json'), 'utf8'), '{}')
    assert.equal(await readFile(path.join(audit, 'manifest.json'), 'utf8'), '{}')
    assert.equal(await readFile(path.join(fixture.web.stoka, 'index.txt'), 'utf8'), 'old-stoka\n')
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('scoped image launcher validates and transports only its selected container archive',async()=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'trada-scoped-image-launcher-')))
 try{
  const bin=path.join(root,'bin'),key=path.join(root,'key.pem'),nginxConfig=path.join(root,'nginx.conf'),bundle=path.join(root,'bundle'),transportMarker=path.join(root,'transport.log')
  await mkdir(bin);await mkdir(bundle);await writeFile(key,'fixture');await writeFile(nginxConfig,'fixture nginx')
  await writeFile(path.join(bundle,'manifest.json'),'{}');await writeFile(path.join(bundle,'stoka.image.tar.gz'),'fixture archive')
  const committedDeploy=await createCommittedDeployRepository(root)
  const python=execFileSync('bash',['-lc','command -v python3'],{encoding:'utf8'}).trim()
  await executable(path.join(bin,'git'),'#!/usr/bin/env bash\nexec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"\n')
  await executable(path.join(bin,'python3'),`#!/usr/bin/env bash
if [[ "${'$'}1" == *prebuilt-container-bundle.py ]]; then
 [[ "$*" == *'--apps stoka'* ]] || exit 87
 printf 'validated-stoka\\n' >> "$TRADA_TEST_TRANSPORT_MARKER"
 exit 0
fi
exec '${python}' "$@"
`)
  await executable(path.join(bin,'ssh'),'#!/usr/bin/env bash\ncat >/dev/null || true\nexit 0\n')
  await executable(path.join(bin,'rsync'),`#!/usr/bin/env bash
[[ "$*" != *--version* ]] || exit 1
source_dir="${'$'}{@: -2:1}";source_dir="${'$'}{source_dir%/}"
[[ -f "$source_dir/.trada-images/stoka.image.tar.gz" && ! -e "$source_dir/.trada-images/richer.image.tar.gz" && "$(cat "$source_dir/.trada-app-scope")" == stoka ]] || exit 88
printf 'transported-stoka\\n' >> "$TRADA_TEST_TRANSPORT_MARKER"
exit 23
`)
  const env=launcherTransportEnv({bin,committedDeploy,key,nginxConfig,root,transportMarker})
  const result=spawnSync('bash',[...productionDeployArgs(committedDeploy.head),'--app','stoka','--prebuilt-images',bundle,'--prebuilt-manifest-sha256','f'.repeat(64)],{encoding:'utf8',env})
  assert.equal(result.status,23,result.stderr)
  assert.equal(await readFile(transportMarker,'utf8'),'validated-stoka\ntransported-stoka\n')
 }finally{await rm(root,{recursive:true,force:true})}
})
