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
import { launcherUrl, remoteUrl, createCommittedDeployRepository, executable, productionDeployArgs, realGit, deployFixture, runRemote, createPreparedFeishuIdentitySqlite, writeSchemaFixture, productionHead } from './deploy-production-fixtures.mjs'
import { liveSnapshot, runRemoteAsync, waitForPath } from './deploy-production-remote-fixtures.mjs'

async function prepareReviewedMigration(fixture) {
  const { createMigrationReviewedReceipt } = await import('./reviewed-migration-release.mjs')
  const { createRequire } = await import('node:module')
  const oldRoot = fixture.remoteRoot
  const candidate = path.join(oldRoot, '.trada-deploy/incoming-test-release')
  for (const root of [oldRoot, candidate]) {
    await writeSchemaFixture(root)
    const dir = path.join(root, 'trada/foundation/shared/src')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'app-manifest.json'), await readFile('trada/foundation/shared/src/app-manifest.json'))
  }
  const changed = 'backend/apps/stoka/drizzle/0002_add.sql'
  await writeFile(path.join(candidate, changed), 'CREATE TABLE "extra" ("id" text PRIMARY KEY NOT NULL);\n')
  const files = ['backend/apps/platform/server/db/schema.ts', 'backend/apps/platform/server/db/migrate.ts', 'backend/apps/formdesk/server/repository.ts', 'backend/apps/seal/server/repository.ts', 'backend/apps/stoka/drizzle/0001_base.sql', 'backend/apps/richer/drizzle/0001_base.sql', 'trada/foundation/shared/src/app-manifest.json']
  const nginxHash = `sha256:${createHash('sha256').update(await readFile(fixture.nginx)).digest('hex')}`
  async function inventory(root, commit, paths) {
    const entries = {}
    for (const file of paths) {
      const bytes = await readFile(path.join(root, file))
      entries[file] = `100644:${createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')}`
    }
    return { schemaVersion: 1, commit, files: entries, nginxHash }
  }
  const previous = 'a'.repeat(40)
  const before = await inventory(oldRoot, previous, files), after = await inventory(candidate, productionHead, [...files, changed])
  const manifest = JSON.parse(await readFile(path.join(candidate, files.at(-1)), 'utf8'))
  const readers = [oldRoot, candidate].map(root => file => readFileSync(path.join(root, file)))
  const receipt = createMigrationReviewedReceipt(previous, before, after, manifest, [changed], readers, process.cwd())
  for (const [root, value] of [[oldRoot, before], [candidate, after]]) {
    await writeFile(path.join(root, '.trada-source.json'), JSON.stringify(value))
    await writeFile(path.join(root, '.trada-release.json'), JSON.stringify({ source: { commit: value.commit, dirty: false } }))
  }
  await writeFile(path.join(candidate, '.trada-reviewed-full.json'), JSON.stringify(receipt))
  await writeFile(path.join(candidate, '.trada-folio-read-model'), '')
  await mkdir(path.join(oldRoot, 'node_modules'), { recursive: true })
  await symlink(path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')), path.join(oldRoot, 'node_modules/typescript'))
  const cutover = path.join(fixture.root, 'folio-cutover')
  await mkdir(cutover)
  await writeFile(path.join(cutover, 'pending.json'), JSON.stringify({ schemaVersion: 1, phase: 'active', runtimeMode: 'primary', primaryBackupInitialized: true, commit: previous, sourceIdentity: 'b'.repeat(64), backupDigest: 'c'.repeat(64), releasePath: oldRoot, previousRelease: oldRoot, sqlitePath: path.join(fixture.root, 'folio-data/folio.sqlite'), history: ['prepared', 'initializing', 'validating', 'active'].map(phase => ({ phase })) }))
  return { candidate, changed, env: { TRADA_TEST_REAL_REVIEW_GATE: '1', TRADA_FOLIO_CUTOVER_DIR: cutover } }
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
  assert.match(launcher, /verify_archived_deploy_file[\s\\]+"\$archive_ops_root\/deploy-production\.sh"/)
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
  const passauthPreflight = remote.indexOf('preflight_passauth_production_env')
  const expensesPreflight = remote.indexOf('preflight_expenses_production_env')
  const composeConfig = remote.indexOf('config --quiet')
  const candidateBuild = remote.indexOf('sudo docker build')
  const acquireDatabaseLocks = remote.lastIndexOf('acquire_stoka_deploy_locks')
  const createDatabaseBackups = remote.lastIndexOf('create_deployment_backups')
  const mutation = remote.indexOf('mutation_started=1')

  for (const position of [install, allBuilds, passauthPreflight, expensesPreflight, composeConfig, candidateBuild]) {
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

test('reviewed migration backup failure retains maintenance and evidence in the full controller', async () => {
  const fixture = await deployFixture()
  try {
    const { env } = await prepareReviewedMigration(fixture)
    const before = await liveSnapshot(fixture)
    const database = path.join(fixture.root, 'folio-data/folio.sqlite')
    const databaseBefore = await readFile(database)
    const result = runRemote(fixture, '', { ...env, TRADA_TEST_FAIL_QUIESCED_BACKUP: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /synthetic quiesced backup failure/, result.stderr)
    assert.match(result.stderr, /retaining gate and evidence/, result.stderr)
    const after = await liveSnapshot(fixture)
    assert.match(after.nginx, /TRADA_MAINTENANCE_GATE/)
    assert.deepEqual({ ...after, nginx: before.nginx }, before)
    assert.deepEqual(await readFile(database), databaseBefore)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /flock:acquired/)
    assert.match(log, /flock:contender-blocked/)
    assert.match(log, /--operation production-deploy-quiesced:test-release/)
    assert.match(log, /nginx-install:maintenance/)
    assert.doesNotMatch(log, /retirement-database-restore|--single-transaction|nginx-install:final|docker:start old-/)
    await readFile(path.join(fixture.state, 'maintenance-active'))
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/releases/test-release/.trada-reviewed-full.json'))
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/rollbacks/test-release/frontend-plan.json'))
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/backup-manifest.json'))
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/.stage-test-release-quiesced/backup-manifest.json'))
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('reviewed migration receipt is revalidated under the controller lock', async () => {
  const fixture = await deployFixture()
  try {
    const { candidate, changed, env } = await prepareReviewedMigration(fixture)
    await writeFile(path.join(candidate, changed), 'DROP TABLE users;\n')
    const result = runRemote(fixture, '', env)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /drifted|differs/, result.stderr)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /flock:acquired/)
    assert.match(log, /flock:contender-blocked/)
    assert.doesNotMatch(log, /nginx-install:maintenance|create-deploy-backups\.mjs|systemctl:stop/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('reviewed migration reaches the real Folio fence after both backups', async () => {
  const fixture = await deployFixture()
  try {
    const { env } = await prepareReviewedMigration(fixture)
    const result = runRemote(fixture, '', env)
    assert.equal(result.status, 1, result.stdout + result.stderr)
    assert.match(result.stderr, /Root installation required/)
    assert.match(result.stderr, /Folio read-model recovery required/)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /flock:acquired/)
    assert.match(log, /--operation production-deploy:test-release/)
    assert.match(log, /--operation production-deploy-quiesced:test-release/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/backup-manifest.json'))
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release-quiesced/backup-manifest.json'))
    await readFile(path.join(fixture.state, 'maintenance-active'))
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
})

test('ordinary full controller rolls back service state when the quiesced backup command fails', async () => {
  const fixture = await deployFixture()
  try {
    const before = await liveSnapshot(fixture)
    const database = path.join(fixture.root, 'folio-data/folio.sqlite')
    const databaseBefore = await readFile(database)
    const result = runRemote(fixture, '', { TRADA_TEST_FAIL_QUIESCED_BACKUP: '1' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /synthetic quiesced backup failure/)
    assert.deepEqual(await liveSnapshot(fixture), before)
    assert.deepEqual(await readFile(database), databaseBefore)
    const log = await readFile(path.join(fixture.state, 'log'), 'utf8')
    assert.match(log, /flock:acquired/)
    assert.match(log, /--operation production-deploy-quiesced:test-release/)
    assert.match(log, /docker:start old-stoka-container/)
    assert.doesNotMatch(log, /retirement-database-restore|--single-transaction/)
    await readFile(path.join(fixture.remoteRoot, '.trada-deploy/backups/test-release/backup-manifest.json'))
    await assert.rejects(readFile(path.join(fixture.state, 'maintenance-active')), /ENOENT/)
  } finally { await rm(fixture.root, { recursive: true, force: true }) }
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
