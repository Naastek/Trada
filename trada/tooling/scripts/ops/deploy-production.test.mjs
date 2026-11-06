import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createTradaMaintenanceNginx } from './create-trada-maintenance-nginx.mjs'
import { createCommittedDeployRepository, executable, realGit, productionDeployArgs, launcherTransportEnv, launcherUrl, remoteUrl } from './deploy-production-fixtures.mjs'

test('production launcher rejects implicit or stale confirmation before loading deploy config', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-production-confirmation-'))
  const deployEnv = path.join(root, 'deploy.env')
  const sourcedMarker = path.join(root, 'deploy-env-sourced')

  try {
    const rootPackage = JSON.parse(await readFile('package.json', 'utf8'))
    assert.equal(rootPackage.scripts['deploy:production'], 'bash trada/tooling/scripts/ops/deploy-production.sh')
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
      ['trada/tooling/scripts/ops/deploy-production.sh'],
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

test('production launcher rejects drift in its canonical chain and execution dependencies before config or transport', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-production-archive-drift-'))
  const driftCases = [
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

test('launcher archive carries migration receipt to the remote source gate', async () => {
  const { createInventory } = await import('./frontend-release-plan.mjs')
  const { createMigrationReviewedReceipt } = await import('./reviewed-migration-release.mjs')
  const { writeSchemaFixture } = await import('./deploy-production-fixtures.mjs')
  const { createRequire } = await import('node:module')
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-migration-launcher-'))
  try {
    const bin = path.join(root, 'bin'), key = path.join(root, 'key'), nginx = path.join(root, 'nginx.conf')
    await mkdir(bin); await writeFile(key, 'fixture'); await writeFile(nginx, 'fixture nginx')
    const fixture = await createCommittedDeployRepository(root), repo = fixture.repository
    await writeSchemaFixture(repo)
    const git = (...args) => execFileSync(realGit, ['-C', repo, ...args], { encoding: 'utf8' }).trim()
    git('add', '.'); git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','baseline')
    const previous = git('rev-parse', 'HEAD')
    const sql = 'backend/apps/stoka/drizzle/0002_add.sql'
    await writeFile(path.join(repo, sql), 'CREATE TABLE "extra" ("id" text PRIMARY KEY NOT NULL);\n')
    git('add', '.'); git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','candidate')
    fixture.head = git('rev-parse', 'HEAD')
    const before = createInventory(repo, previous, nginx), after = createInventory(repo, fixture.head, nginx)
    const manifest = JSON.parse(await readFile(path.join(repo, 'trada/foundation/shared/src/app-manifest.json')))
    const reader = (file, entry) => execFileSync(realGit, ['-C', repo, 'cat-file', 'blob', entry.split(':')[1]])
    const receipt = createMigrationReviewedReceipt(previous, before, after, manifest, [sql], [reader, reader], process.cwd())
    const receiptFile = path.join(root, 'receipt.json'); await writeFile(receiptFile, JSON.stringify(receipt))
    const runtime = path.join(root, 'runtime'), rollback = path.join(root, 'rollback'), deploy = path.join(root, 'deploy')
    await mkdir(runtime); await mkdir(rollback); await mkdir(deploy)
    const archive = spawnSync(realGit, ['-C', repo, 'archive', previous], { encoding: null })
    assert.equal(archive.status, 0)
    const unpack = spawnSync('tar', ['-xf', '-', '-C', runtime], { input: archive.stdout }); assert.equal(unpack.status, 0)
    await writeFile(path.join(runtime, '.trada-source.json'), JSON.stringify(before))
    await writeFile(path.join(runtime, '.trada-release.json'), JSON.stringify({ source: { commit: previous, dirty: false } }))
    await mkdir(path.join(runtime, 'node_modules'))
    await symlink(path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')), path.join(runtime, 'node_modules/typescript'))
    const journal = path.join(root, 'journal.json'); await writeFile(journal, JSON.stringify({phase:'active',runtimeMode:'primary',primaryBackupInitialized:true}))
    const gate = path.join(root, 'gate.sh')
    await writeFile(gate, `#!/usr/bin/env bash\nset -euo pipefail\nrelease_root="$1"\nprevious_active_release="$TEST_RUNTIME"\ndeploy_root="$TEST_DEPLOY"\nrollback_root="$TEST_ROLLBACK"\nconfirmed_release_head="$TEST_HEAD"\nfolio_read_model_journal="$TEST_JOURNAL"\nnginx_site="$TEST_NGINX"\npassauth_web_root="$TEST_RUNTIME"; formdesk_web_root="$TEST_RUNTIME"; stoka_web_root="$TEST_RUNTIME"; seal_web_root="$TEST_RUNTIME"; expenses_web_root="$TEST_RUNTIME"; richer_web_root="$TEST_RUNTIME"; calculator_web_root="$TEST_RUNTIME"; folio_web_root="$TEST_RUNTIME"; buttercheck_web_root="$TEST_RUNTIME"; label_web_root="$TEST_RUNTIME"\nsudo() { "$@"; }\nsource "$release_root/trada/tooling/scripts/ops/deploy-frontend-remote.sh"\ntry_frontend_release\n`)
    await executable(path.join(bin, 'git'), '#!/usr/bin/env bash\nexec "$TRADA_TEST_REAL_GIT" -C "$TRADA_TEST_DEPLOY_REPO" "$@"\n')
    await executable(path.join(bin, 'ssh'), '#!/usr/bin/env bash\ncat >/dev/null || true\nexit 0\n')
    await executable(path.join(bin, 'rsync'), '#!/usr/bin/env bash\nif [[ "$*" == *--version* ]]; then exit 1; fi\nsource_dir="${@: -2:1}"\nif [[ "${TEST_TAMPER:-}" == 1 ]]; then printf "DROP TABLE users;\\n" > "${source_dir%/}/backend/apps/stoka/drizzle/0002_add.sql"; fi\nbash "$TEST_GATE" "${source_dir%/}" || exit $?\nexit 23\n')
    const result = spawnSync('bash', [...productionDeployArgs(fixture.head), '--folio-read-model', '--reviewed-full', receiptFile], {
      encoding:'utf8', cwd:process.cwd(), env:{...launcherTransportEnv({bin, committedDeploy:fixture, key, nginxConfig:nginx, root, transportMarker:path.join(root,'transport')}), TEST_RUNTIME:runtime, TEST_DEPLOY:deploy, TEST_ROLLBACK:rollback, TEST_HEAD:fixture.head, TEST_JOURNAL:journal, TEST_NGINX:nginx, TEST_GATE:gate},
    })
    assert.equal(result.status, 23, result.stdout + result.stderr)
    const plan = JSON.parse(await readFile(path.join(rollback, 'frontend-plan.json'), 'utf8'))
    assert.equal(plan.reviewPurpose, 'forward-migration'); assert.equal(plan.mode, 'full')
    const common = { ...launcherTransportEnv({bin, committedDeploy:fixture, key, nginxConfig:nginx, root, transportMarker:path.join(root,'transport')}), TEST_RUNTIME:runtime, TEST_DEPLOY:deploy, TEST_ROLLBACK:rollback, TEST_HEAD:fixture.head, TEST_JOURNAL:journal, TEST_NGINX:nginx, TEST_GATE:gate }
    const tampered = spawnSync('bash', [...productionDeployArgs(fixture.head), '--folio-read-model', '--reviewed-full', receiptFile], { encoding:'utf8', cwd:process.cwd(), env:{...common, TEST_TAMPER:'1'} })
    assert.notEqual(tampered.status, 23); assert.match(tampered.stderr, /drifted/)
    const wrong = spawnSync('bash', [...productionDeployArgs(fixture.head), '--full', '--reviewed-full', receiptFile], { encoding:'utf8', cwd:process.cwd(), env:common })
    assert.equal(wrong.status, 2); assert.match(wrong.stderr, /purpose and release mode mismatch/)
    await writeFile(journal, JSON.stringify({phase:'active',runtimeMode:'primary',primaryBackupInitialized:false}))
    const uninitialized = spawnSync('bash', [...productionDeployArgs(fixture.head), '--folio-read-model', '--reviewed-full', receiptFile], { encoding:'utf8', cwd:process.cwd(), env:common })
    assert.notEqual(uninitialized.status, 23); assert.match(uninitialized.stderr, /initialized active Folio primary/)
  } finally { await rm(root, { recursive:true, force:true }) }
})

test('reviewed migration failure during maintenance retains evidence without rollback', async () => {
  const remote = await readFile(remoteUrl, 'utf8')
  const handler = remote.match(/^handle_exit\(\) \{[\s\S]*?^\}/m)?.[0]
  assert.ok(handler)
  const script = `set -u\n${handler}\nterminate_stoka_guard_child(){ :; }\nrollback_deployment(){ echo ROLLBACK; }\ncleanup_failed_release(){ echo CLEANUP; }\nrelease_identity_lifecycle_lock(){ :; }\nfolio_read_model_preserve_failure(){ echo FENCED; }\ndeployment_stage=backup; deployment_stage_start=0; deployment_timing_start=0; current_release_link=/nonexistent; release_root=/candidate; rollback_root=/evidence; deployment_backups_root=/backup; deployment_committed=0; folio_read_model_fenced=0; maintenance_activation_failed=0; reviewed_migration_release=1; maintenance_active=1; mutation_started=1; deployment_interrupted=0; stoka_lock_pid=''; stoka_lock_input_fd=''\nhandle_exit 42\n`
  const result = spawnSync('bash', ['-c', script], { encoding:'utf8' })
  assert.equal(result.status, 42)
  assert.match(result.stderr, /retaining gate and evidence/)
  assert.match(result.stderr, /evidence retained/)
  assert.doesNotMatch(result.stdout, /ROLLBACK|CLEANUP/)
})
