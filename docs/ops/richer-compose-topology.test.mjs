import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const compose = await readFile(new URL('../../backend/apps/richer/docker-compose.yml', import.meta.url), 'utf8')

test('richer passes the Folio consumer address and shared attachment directory into its isolated container', () => {
  assert.match(compose, /FOLIO_API_BASE_URL:\s+\$\{FOLIO_API_BASE_URL:-\}/)
  assert.match(compose, /FOLIO_STORAGE_DIR:\s+\/app\/folio-files/)
  assert.match(compose, /source:\s+\$\{FOLIO_STORAGE_DIR:-\/var\/lib\/folio\/files\}/)
  assert.match(compose, /target:\s+\/app\/folio-files/)
})
const dockerfile = await readFile(new URL('../../backend/apps/richer/Dockerfile', import.meta.url), 'utf8')
const stokaDockerfile = await readFile(new URL('../../backend/apps/stoka/Dockerfile', import.meta.url), 'utf8')
const migrationEntrypoint = await readFile(new URL('../../backend/apps/richer/server/db/migrate.ts', import.meta.url), 'utf8')
const backup = await readFile(new URL('../../backend/apps/richer/scripts/backup-production.sh', import.meta.url), 'utf8')
const restore = await readFile(new URL('../../backend/apps/richer/scripts/restore-production.sh', import.meta.url), 'utf8')

test('Richer has dedicated PostgreSQL, storage and loopback network identities', () => {
  assert.match(compose, /POSTGRES_DB:\s+\$\{RICHER_DATABASE_NAME:-richer\}/)
  assert.match(compose, /POSTGRES_USER:\s+\$\{RICHER_DATABASE_USER:-richer_app\}/)
  assert.match(compose, /RICHER_POSTGRES_PASSWORD:\?RICHER_POSTGRES_PASSWORD is required/)
  assert.match(compose, /richer-postgres-data:\/var\/lib\/postgresql\/data/)
  assert.match(compose, /RICHER_STORAGE_DIR:\?RICHER_STORAGE_DIR is required\}:\/app\/storage/)
  assert.match(compose, /RICHER_BACKUP_DIR:\?RICHER_BACKUP_DIR is required\}:\/app\/backups/)
  assert.match(compose, /RICHER_BACKUP_DIR:\s+\/app\/backups/)
  assert.match(compose, /127\.0\.0\.1:\$\{RICHER_PORT:-8795\}:8795/)
  assert.doesNotMatch(compose, /stoka_db-data|stoka_backups|127\.0\.0\.1:3000/)
  assert.notEqual(
    compose.match(/RICHER_STORAGE_DIR:\?RICHER_STORAGE_DIR is required\}:(\/app\/[^\s]+)/)?.[1],
    compose.match(/RICHER_BACKUP_DIR:\?RICHER_BACKUP_DIR is required\}:(\/app\/[^\s]+)/)?.[1],
  )
})

test('Richer container verifies PassAuth through the host gateway in required mode', () => {
  assert.match(compose, /PLATFORM_AUTH_MODE:\s+required/)
  assert.match(compose, /PLATFORM_AUTH_VERIFY_URL:\s+http:\/\/host\.docker\.internal\/internal\/passauth\/module-access/)
  assert.match(compose, /PLATFORM_SESSION_COOKIE_NAME:\s+passauth_session/)
  assert.match(compose, /host\.docker\.internal:host-gateway/)
  assert.doesNotMatch(compose, /PLATFORM_AUTH_VERIFY_URL:\s+http:\/\/127\.0\.0\.1/)
})

test('Richer injects Qwen configuration without embedding a secret', () => {
  assert.match(compose, /QWEN_API_KEY:\s+\$\{QWEN_API_KEY:-\}/)
  assert.match(compose, /QWEN_BASE_URL:\s+\$\{QWEN_BASE_URL:-https:\/\/dashscope\.aliyuncs\.com\/compatible-mode\/v1\}/)
  assert.doesNotMatch(compose, /QWEN_API_KEY:\s+(?:sk-|[A-Za-z0-9_-]{24,})/)
})

test('Richer image runs generated migrations before the compiled server', () => {
  assert.match(dockerfile, /node dist-server\/server\/db\/migrate\.js && exec node dist-server\/server\/index\.js/)
  assert.match(dockerfile, /COPY --from=build \/app\/backend\/apps\/richer\/drizzle/)
  assert.match(migrationEntrypoint, /path\.resolve\(process\.cwd\(\), 'drizzle'\)/)
  assert.doesNotMatch(migrationEntrypoint, /import\.meta\.url/)
  assert.doesNotMatch(dockerfile, /tsx\s/)
})

test('Richer image builds its runtime dependency closure without the OCR package', () => {
  assert.match(dockerfile, /^FROM node:24-bookworm AS build/m)
  assert.match(dockerfile, /COPY trada\/foundation\/contracts\/package\.json \.\/trada\/foundation\/contracts\/package\.json/)
  assert.match(dockerfile, /RUN npm ci[^\n]*--workspace \.\/trada\/foundation\/contracts/)
  assert.match(dockerfile, /COPY trada\/foundation\/contracts \.\/trada\/foundation\/contracts/)
  assert.match(dockerfile, /RUN npm --workspace \.\/trada\/foundation\/contracts run build/)
  assert.match(dockerfile, /COPY --from=build \/app\/trada\/foundation\/contracts\/dist \.\/trada\/foundation\/contracts\/dist/)
  assert.doesNotMatch(dockerfile, /packages\/document-text/)

  const runtimeStage = dockerfile.split('FROM node:24-slim AS runtime')[1] ?? ''
  assert.match(runtimeStage, /COPY trada\/foundation\/contracts\/package\.json \.\/trada\/foundation\/contracts\/package\.json/)
  assert.match(runtimeStage, /RUN npm ci[^\n]*--workspace \.\/trada\/foundation\/contracts/)
  assert.match(runtimeStage, /COPY --from=build \/app\/trada\/foundation\/contracts\/dist \.\/trada\/foundation\/contracts\/dist/)
  assert.doesNotMatch(runtimeStage, /packages\/document-text/)
})

test('Richer and Stoka build without runtime apt network dependencies', () => {
  for (const candidate of [dockerfile, stokaDockerfile]) {
    assert.match(candidate, /^FROM node:24-bookworm AS build/m)
    assert.doesNotMatch(candidate, /apt-get|deb\.debian\.org|mirrors\.aliyun\.com/)
    assert.match(candidate, /FROM node:24-slim AS runtime/)
  }
})

test('Richer backup uses a verified consistent PostgreSQL snapshot and stable attachment inventory', () => {
  assert.match(backup, /pg_dump[\s\S]*--format=custom[\s\S]*--serializable-deferrable/)
  assert.match(backup, /pg_restore --list/)
  assert.match(backup, /attachments-before\.json/)
  assert.match(backup, /cmp -s "\$stage\/attachments-before\.json" "\$stage\/attachments-manifest\.json"/)
  assert.match(backup, /backup-manifest\.mjs" finalize/)
  assert.doesNotMatch(backup, /docker compose down|down -v/)
})

test('Richer restore requires confirmation, pre-restore backup and transactional database replacement', () => {
  assert.match(restore, /RESTORE_RICHER:\$backup_id/)
  assert.match(restore, /backup-production\.sh" "\$env_file" "\$pre_restore"/)
  assert.match(restore, /pg_restore[\s\S]*--single-transaction/)
  assert.match(restore, /verify-storage[\s\S]*harden-storage/)
  assert.match(restore, /Richer remains stopped; verified pre-restore backup/)
  assert.doesNotMatch(restore, /docker compose down|down -v/)
})


test('Richer Docker build receives the same archived version metadata as the host build', () => {
  assert.match(compose, /TRADA_RELEASE_COMMIT:\s+\$\{TRADA_RELEASE_COMMIT:-\}/)
  assert.match(dockerfile, /TRADA_RELEASE_COMMIT must be the full Git SHA/)
  assert.match(dockerfile, /^COPY trada\/tooling\/scripts\/release \.\/trada\/tooling\/scripts\/release$/m)
  assert.match(dockerfile, /^COPY \.trada-release\.json \.\/\.trada-release\.json$/m)
  assert.match(dockerfile, /^ARG TRADA_RELEASE_COMMIT$/m)
  assert.match(dockerfile, /^ENV TRADA_RELEASE_COMMIT=\$TRADA_RELEASE_COMMIT$/m)
})


test('container backend images do not rebuild or embed separately released frontends', () => {
  for (const [name, source] of [['richer', dockerfile], ['stoka', stokaDockerfile]]) {
    const buildStage = source.split(/^FROM .+ AS runtime$/m)[0]
    assert.doesNotMatch(buildStage, new RegExp(`npm --workspace \\./frontend/apps/${name} run build`), `${name} container should compile only its backend`)
    assert.doesNotMatch(source.split('FROM node:24-slim AS runtime')[1] ?? '', /frontend\/integrations/)
  }
})
