import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { createAppMaintenanceNginx, maintenanceApps } from './create-app-maintenance-nginx.mjs'

import { maintenanceContentType, maintenanceResponse } from './trada-maintenance-page.mjs'

const generator = new URL('./create-app-maintenance-nginx.mjs', import.meta.url)
const verifier = new URL('./verify-preserved-nginx-locations.mjs', import.meta.url)
const template = await readFile(new URL('../../../../docs/ops/nginx-trada-dual-app.conf', import.meta.url), 'utf8')
const manifest = JSON.parse(await readFile(new URL('../../../foundation/shared/src/app-manifest.json', import.meta.url), 'utf8'))
const runtimeBusinessApps = manifest.apps
  .filter((app) => app.runtimeEnabled && app.kind === 'business-app')
  .map((app) => app.key)

function appLocations(app) {
  return `
  location = /trada/${app} { return 200; }
  location /trada/${app}/ { return 200; }
  location /trada/${app}/api/ { return 200; }
  location /trada/${app}/assets/ { return 200; }`
}

function removeGate(source, apps) {
  return (Array.isArray(apps) ? apps : [apps]).reduce(
    (candidate, app) => {
      const marker = `\n    # TRADA_APP_MAINTENANCE_GATE:${app}\n    `
      return candidate
        .replaceAll(`${marker}default_type ${maintenanceContentType};\n    ${maintenanceResponse};\n`, '')
        .replaceAll(`${marker}return 503;\n`, '')
    }, source,
  )
}

async function verifyBothWays(live, candidate) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'trada-app-nginx-'))
  try {
    const livePath = path.join(directory, 'live.conf'); const candidatePath = path.join(directory, 'candidate.conf')
    await Promise.all([writeFile(livePath, live), writeFile(candidatePath, candidate)])
    for (const [left, right] of [[livePath, candidatePath], [candidatePath, livePath]]) {
      const result = spawnSync(process.execPath, [verifier.pathname, left, right], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
}

test('gates every existing Expenses location, including the exact App root, without changing other bytes', async () => {
  const candidate = createAppMaintenanceNginx(template, ['expenses', 'calculator'])
  assert.equal((candidate.match(/TRADA_APP_MAINTENANCE_GATE:expenses/g) ?? []).length, 6)
  assert.equal((candidate.match(/TRADA_APP_MAINTENANCE_GATE:calculator/g) ?? []).length, 6)
  assert.match(candidate, /location = \/trada\/expenses \{\n    # TRADA_APP_MAINTENANCE_GATE:expenses\n    default_type "text\/html; charset=utf-8";\n    return 503 "<!doctype html>/)
  assert.match(candidate, /location \/trada\/expenses\/api\/ \{\n    # TRADA_APP_MAINTENANCE_GATE:expenses\n    return 503;/)
  assert.doesNotMatch(candidate, /TRADA_APP_MAINTENANCE_GATE:seal/)
  assert.ok(candidate.includes('location /trada/seal/api/ {\n        proxy_pass http://127.0.0.1:8792/api/;'))
  assert.equal(removeGate(candidate, ['expenses', 'calculator']), template)
  await verifyBothWays(template, candidate)
})

test('gates every ButterCheck route while preserving its no-buffer upload contract', async () => {
  const candidate = createAppMaintenanceNginx(template, ['buttercheck'])
  assert.equal((candidate.match(/TRADA_APP_MAINTENANCE_GATE:buttercheck/g) ?? []).length, 6)
  assert.match(candidate, /location \/trada\/buttercheck\/api\/ \{\n    # TRADA_APP_MAINTENANCE_GATE:buttercheck\n    return 503;/)
  assert.match(candidate, /proxy_request_buffering off;/)
  assert.match(candidate, /proxy_buffering off;/)
  assert.equal(removeGate(candidate, 'buttercheck'), template)
  await verifyBothWays(template, candidate)
})

test('supports every runtime-enabled business App and gates only the requested App locations', () => {
  assert.deepEqual([...maintenanceApps].sort(), [...runtimeBusinessApps].sort())
  const live = `server {${runtimeBusinessApps.map(appLocations).join('')}\n}`

  for (const app of runtimeBusinessApps) {
    const candidate = createAppMaintenanceNginx(live, app)
    assert.equal((candidate.match(new RegExp(`TRADA_APP_MAINTENANCE_GATE:${app}`, 'g')) ?? []).length, 4)
    assert.match(candidate, new RegExp(`location = /trada/${app.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')} \\{\\n    # TRADA_APP_MAINTENANCE_GATE:${app}`))
    assert.match(candidate, new RegExp(`location /trada/${app.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}/api/ \\{\\n    # TRADA_APP_MAINTENANCE_GATE:${app}`))
    for (const otherApp of runtimeBusinessApps.filter((candidateApp) => candidateApp !== app)) {
      assert.doesNotMatch(candidate, new RegExp(`TRADA_APP_MAINTENANCE_GATE:${otherApp}`))
    }
    assert.equal(removeGate(candidate, app), live)
  }
})

test('the CLI writes a private candidate and rejects unknown, absent, or duplicate targets', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'trada-app-nginx-cli-'))
  try {
    const live = path.join(directory, 'live.conf'); const candidate = path.join(directory, 'candidate.conf')
    await writeFile(live, template)
    const result = spawnSync(process.execPath, [generator.pathname, live, candidate, 'expenses', 'calculator'], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.match(await readFile(candidate, 'utf8'), /TRADA_APP_MAINTENANCE_GATE:expenses/)
    assert.match(await readFile(candidate, 'utf8'), /TRADA_APP_MAINTENANCE_GATE:calculator/)
    assert.throws(() => createAppMaintenanceNginx(template, 'passauth'), /unsupported/)
    assert.throws(() => createAppMaintenanceNginx(template, 'unknown-app'), /unsupported/)
    assert.throws(() => createAppMaintenanceNginx(template, 'future-app'), /unsupported/)
    assert.throws(() => createAppMaintenanceNginx(createAppMaintenanceNginx(template, 'expenses'), 'expenses'), /already contains/)
    assert.throws(() => createAppMaintenanceNginx('server { location /trada/seal/ { return 200; } }', 'expenses'), /exact and prefix/)
    assert.throws(() => createAppMaintenanceNginx(`server { location = /trada/expenses { return 200; } location /trada/expenses/ { return 200; } location ~ ^/trada/(.*) { return 200; } }`, 'expenses'), /ambiguous regex/)
    assert.throws(() => createAppMaintenanceNginx(`server { location = /trada/expenses { return 200; } location /trada/expenses/ { return 200; } location ~* ^/trada/EXPENSES/ { return 200; } }`, 'expenses'), /ambiguous regex/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})


test('rejects unanchored asset regex and partial prefixes that could bypass the gate', () => {
  for (const regex of [String.raw`\.js$`, '^/trada/exp.*', '^/cogentia/.*|^/trada/expenses/']) {
    const source = `server { location = /trada/expenses { return 200; } location /trada/expenses/ { return 200; } location ~ ${regex} { return 200; } }`
    assert.throws(() => createAppMaintenanceNginx(source, ['expenses']), /ambiguous regex/)
  }
})


test('a child API prefix cannot substitute for the complete App prefix', () => {
  assert.throws(() => createAppMaintenanceNginx('server { location = /trada/expenses { return 200; } location /trada/expenses/api/ { return 200; } }', ['expenses']), /exact and prefix/)
})
