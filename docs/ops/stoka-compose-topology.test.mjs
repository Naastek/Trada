import './postgres-logging.test.mjs'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const compose = readFileSync(new URL('../../backend/apps/stoka/docker-compose.yml', import.meta.url), 'utf8')

test('stoka connects to Core PG via CORE_DATABASE_URL, stoka schema, and richer_default network', () => {
  assert.match(compose, /DATABASE_URL:\s+\$\{CORE_DATABASE_URL:-\$\{DATABASE_URL:\?DATABASE_URL or CORE_DATABASE_URL is required\}\}/)
  assert.match(compose, /STOKA_DB_SCHEMA:\s+\$\{STOKA_DB_SCHEMA:-stoka\}/)
  assert.match(compose, /name:\s+\$\{TRADA_CORE_PG_NETWORK:-richer_default\}/)
  assert.doesNotMatch(compose, /^\s+postgres:\s*$/m)
})
const dockerfile = readFileSync(new URL('../../backend/apps/stoka/Dockerfile', import.meta.url), 'utf8')
const envExample = readFileSync(new URL('../../backend/apps/stoka/.env.example', import.meta.url), 'utf8')

test('Stoka Docker build receives the same archived version metadata as the host build', () => {
  assert.match(compose, /TRADA_RELEASE_COMMIT:\s+\$\{TRADA_RELEASE_COMMIT:-\}/)
  assert.match(dockerfile, /TRADA_RELEASE_COMMIT must be the full Git SHA/)
  assert.match(dockerfile, /^COPY trada\/tooling\/scripts\/release \.\/trada\/tooling\/scripts\/release$/m)
  assert.match(dockerfile, /^COPY \.trada-release\.json \.\/\.trada-release\.json$/m)
  assert.match(dockerfile, /^ARG TRADA_RELEASE_COMMIT$/m)
  assert.match(dockerfile, /^ENV TRADA_RELEASE_COMMIT=\$TRADA_RELEASE_COMMIT$/m)
})

test('Stoka compose port follows the centralized topology default through STOKA_PORT', () => {
  assert.match(compose, /PORT:\s+\$\{STOKA_PORT:-3000\}/)
  assert.match(compose, /"127\.0\.0\.1:\$\{STOKA_PORT:-3000\}:\$\{STOKA_PORT:-3000\}"/)
  assert.match(envExample, /^STOKA_PORT=3000$/m)
})

test('Stoka backend image does not rebuild or embed the separately released frontend', () => {
  assert.doesNotMatch(dockerfile, /VITE_API_BASE_PATH/)
  assert.doesNotMatch(dockerfile, /frontend\/apps\/stoka/)
  assert.doesNotMatch(dockerfile, /trada\/design-system/)
  assert.doesNotMatch(dockerfile, /FRONTEND_DIST_PATH/)
  assert.doesNotMatch(dockerfile, /npm --workspace \.\/frontend\/apps\/stoka run build/)
})

test('Stoka mounts a stable host parent read-only and resolves the replaceable live child', () => {
  assert.match(compose, /FRONTEND_DIST_PATH:\s+\/app\/frontend-static\/live/)
  assert.match(compose, /source:\s+\$\{STOKA_STATIC_PARENT:\?STOKA_STATIC_PARENT is required\}/)
  assert.match(compose, /target:\s+\/app\/frontend-static/)
  assert.match(compose, /read_only:\s+true/)
  assert.match(compose, /create_host_path:\s+false/)
  assert.doesNotMatch(compose, /source:\s+\$\{STOKA_STATIC_PARENT[^\n]*\}\/live/)
})

test('Stoka production image includes every local backend-kit workspace dependency', () => {
  assert.match(dockerfile, /^FROM node:24-bookworm AS build/m)
  assert.doesNotMatch(dockerfile, /apt-get|deb\.debian\.org|mirrors\.aliyun\.com/)
  assert.match(dockerfile, /^COPY trada\/tooling\/config-presets \.\/trada\/tooling\/config-presets$/m)

  for (const packageName of ['contracts', 'shared', 'backend-kit']) {
    assert.match(
      dockerfile,
      new RegExp(`^COPY trada/foundation/${packageName}/package\\.json \\./trada/foundation/${packageName}/package\\.json$`, 'm'),
    )
    assert.match(
      dockerfile,
      new RegExp(`^COPY trada/foundation/${packageName} \\./trada/foundation/${packageName}$`, 'm'),
    )
    assert.match(
      dockerfile,
      new RegExp(`^COPY --from=build /app/trada/foundation/${packageName}/dist \\./trada/foundation/${packageName}/dist$`, 'm'),
    )
  }
})

test('Stoka application container exposes a bounded API healthcheck', () => {
  const appService = compose.match(/^  app:\n([\s\S]*?)(?=^  [a-z][\w-]*:|^volumes:)/m)?.[0] ?? ''

  assert.match(appService, /healthcheck:/)
  assert.match(appService, /127\.0\.0\.1:\$\{STOKA_PORT:-3000\}\/api\/health/)
  assert.match(appService, /timeout:\s+5s/)
  assert.match(appService, /retries:\s+\d+/)
})

test('Stoka production compose requires an explicit PassAuth mode and the template selects required mode', () => {
  assert.match(compose, /PLATFORM_AUTH_MODE:\s+\$\{PLATFORM_AUTH_MODE:\?PLATFORM_AUTH_MODE is required\}/)
  assert.doesNotMatch(compose, /PLATFORM_AUTH_MODE:\s+\$\{PLATFORM_AUTH_MODE:-bridge\}/)
  assert.match(envExample, /^PLATFORM_AUTH_MODE=required$/m)
})

test('required-mode Stoka does not require a retained legacy admin password', () => {
  assert.match(compose, /INITIAL_ADMIN_PASSWORD:\s+\$\{STOKA_INITIAL_ADMIN_PASSWORD:-\}/)
  assert.doesNotMatch(compose, /STOKA_INITIAL_ADMIN_PASSWORD:\?STOKA_INITIAL_ADMIN_PASSWORD is required/)
  assert.match(envExample, /^STOKA_INITIAL_ADMIN_PASSWORD=$/m)
})
