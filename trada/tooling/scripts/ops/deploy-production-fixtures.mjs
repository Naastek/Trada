import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import { readFileSync } from 'node:fs'
import {chmod, mkdir, mkdtemp, readFile, realpath, symlink, writeFile} from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'

export const launcherUrl = new URL('./deploy-production.sh', import.meta.url)

export const remoteUrl = new URL('./deploy-production-remote.sh', import.meta.url)

export const deployBackupScript = path.join('trada', 'tooling', 'scripts', 'ops', 'create-deploy-backups.mjs')


export const realGit = execFileSync('bash', ['-lc', 'command -v git'], { encoding: 'utf8' }).trim()

export const productionHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

export const deploymentHelpers = ['prebuilt-container-bundle.py', '../verification-dependencies.mjs', 'release-dependency-context.mjs', 'frontend-release-plan.mjs', 'frontend-release-artifacts.mjs', 'frontend-release-build.mjs', 'release-build-runner.mjs', 'deploy-frontend-remote.sh', 'verify-candidate-source.mjs', 'app-release-plan.mjs', 'app-release-bundle.mjs', 'app-release-build.mjs', 'app-release-runtime.mjs', 'container-runtime-proof.mjs', 'app-release-schema.mjs', 'tooling-release-state.mjs', 'create-app-maintenance-nginx.mjs', 'deploy-app-remote.sh', 'create-deploy-backups.mjs', 'prepare-capability-env.mjs', 'verify-release-coverage.mjs', 'release-coverage.json', 'backup-integrity.mjs', 'create-trada-maintenance-nginx.mjs', 'verify-preserved-nginx-locations.mjs', 'install-nginx-config.sh', 'passauth-production-preflight.mjs', 'feishu-identity-storage.mjs', 'feishu-identity-lifecycle.mjs', 'bootstrap-feishu-identity.mjs', 'expenses-production-preflight.mjs', 'folio-production-preflight.mjs', 'folio-read-model-cutover.mjs', 'folio-read-model-deploy.sh', 'folio-release-retention.mjs', 'stoka-projection-lock.py', 'folio-read-model-probe.mjs', 'public-static-files.mjs', 'folio-runtime-fence.mjs']

export async function copyDeploymentHelpers(destination) {
  await mkdir(destination, { recursive: true })
  for (const filename of deploymentHelpers) {
    await writeFile(path.join(destination, filename), await readFile(new URL(filename, remoteUrl)))
  }
}

export function productionDeployArgs(head = productionHead) {
  return ['trada/tooling/scripts/ops/deploy-production.sh', '--confirm-production-head', head]
}

export async function createCommittedDeployRepository(root) {
  const repository = path.join(root, 'deploy-repository')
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

export function launcherTransportEnv({ bin, committedDeploy, key, nginxConfig, root, transportMarker }) {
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

export function validStokaPlainDump() {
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

export function createSqlite(pathname, requiredTable) {
  const db = new DatabaseSync(pathname)
  try {
    db.exec(`create table ${requiredTable} (id text primary key, value text not null)`)
    db.prepare(`insert into ${requiredTable} (id, value) values (?, ?)`).run('row-1', 'preserved')
  } finally {
    db.close()
  }
}

export function createPreparedFolioSqlite(pathname) {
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

export async function createPreparedFeishuIdentitySqlite(pathname) {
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

export async function executable(file, contents) {
  await writeFile(file, contents)
  await chmod(file, 0o755)
}

export async function writeSchemaFixture(root, { destructiveMigration = false, removeSqliteTable = false } = {}) {
  const files = {
    platformSchema: path.join(root, 'backend/apps/platform/server/db/schema.ts'),
    platformMigrate: path.join(root, 'backend/apps/platform/server/db/migrate.ts'),
    formdesk: path.join(root, 'backend/apps/formdesk/server/repository.ts'),
    seal: path.join(root, 'backend/apps/seal/server/repository.ts'),
    stoka: path.join(root, 'backend/apps/stoka/drizzle'),
    richer: path.join(root, 'backend/apps/richer/drizzle'),
  }
  await Promise.all([
    mkdir(path.dirname(files.platformSchema), { recursive: true }),
    mkdir(path.dirname(files.formdesk), { recursive: true }),
    mkdir(path.dirname(files.seal), { recursive: true }),
    mkdir(files.stoka, { recursive: true }),
    mkdir(files.richer, { recursive: true }),
  ])
  await writeFile(files.platformSchema, `export const SQL = \`create table if not exists shared_accounts (id text primary key);\`\n`)
  await writeFile(files.platformMigrate, `db.exec(SQL)\n`)
  await writeFile(
    files.formdesk,
    removeSqliteTable ? `db.exec(\`create table if not exists other_table (id text);\`)\n` : `db.exec(\`create table if not exists users (id text primary key);\`)\n`,
  )
  await writeFile(files.seal, `db.exec(\`create table if not exists seal_cases (id text primary key);\`)\n`)
  await writeFile(path.join(files.richer, '0001_base.sql'), 'CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL);\n')
  await writeFile(path.join(files.stoka, '0001_base.sql'), 'CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL);\n')
  if (destructiveMigration) {
    await writeFile(path.join(files.stoka, '0002_bad.sql'), 'DROP TABLE "users";\n')
  }
}

export async function deployFixture({ legacyFapiao = false } = {}) {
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
if [[ "\${TRADA_TEST_REAL_REVIEW_GATE:-}" == 1 ]]; then
  case "\${1:-}" in
    *frontend-release-artifacts.mjs)
      if [[ "\${2:-}" == plan ]]; then
        /usr/bin/python3 -c 'import fcntl,sys; f=open(sys.argv[1],"r");
try: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
except BlockingIOError: sys.exit(0)
sys.exit("deployment flock was not held")' "$4/../../deploy.lock"
        printf 'flock:contender-blocked\n' >> "$state/log"
        exec "${process.execPath}" "$@"
      fi
      [[ "\${2:-}" != nginx ]] || exec "${process.execPath}" "$@" ;;
    *folio-read-model-cutover.mjs|-e|-p) exec "${process.execPath}" "$@" ;;
    --input-type=module) [[ "\${2:-}" != -e ]] || exec "${process.execPath}" "$@" ;;
  esac
fi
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
    if [[ -n "\${TRADA_TEST_FAILED_RELEASE:-}" ]]; then exec "${process.execPath}" "$@"; fi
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
      if [[ "\${TRADA_TEST_FAIL_QUIESCED_BACKUP:-}" == 1 && "$*" == *"--operation production-deploy-quiesced:test-release"* ]]; then
        echo 'synthetic quiesced backup failure' >&2; exit 86
      fi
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
  // macOS has flock(2), but no flock(1). Lock the inherited descriptor so the
  // controller itself keeps the kernel lock for its entire lifetime.
  await executable(path.join(bin, 'flock'), `#!/usr/bin/python3
import fcntl, os, sys
assert sys.argv[1] == '-n'
try:
    fcntl.flock(int(sys.argv[2]), fcntl.LOCK_EX | fcntl.LOCK_NB)
    with open(os.path.join(os.environ['TRADA_TEST_STATE'], 'log'), 'a') as log:
        log.write('flock:acquired\\n')
except BlockingIOError:
    sys.exit(1)
`)
  // The test sandbox denies ps(1); retain the controller's liveness checks
  // using a signal-zero probe against the synthetic service process.
  await executable(path.join(bin, 'ps'), `#!/usr/bin/env bash
[[ "$1" == -o && "$2" == stat= && "$3" == -p ]] || exit 2
builtin kill -0 "$4" 2>/dev/null || exit 1
printf 'S\\n'
`)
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

export function runRemote(fixture, failAt = '', extraEnv = {}, script = 'trada/tooling/scripts/ops/deploy-production-remote.sh') {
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
