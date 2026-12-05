import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  evaluateArchitectureGuards,
  findHardcodedPublicIpv4,
  findNonViteFrontendEnvVars,
} from './architecture-guards.mjs'

async function put(root, rel, content) {
  const full = path.join(root, rel)
  await mkdir(path.dirname(full), { recursive: true })
  await writeFile(full, content, 'utf8')
}

test('findHardcodedPublicIpv4 flags public IPs while allowing RFC1918, loopback, RFC5737, and version strings', () => {
  const allowed = [
    'http://127.0.0.1:5176',
    'http://10.0.0.5:8080',
    'http://172.16.4.2',
    'http://192.168.1.10',
    'https://192.0.2.15/callback',
    'https://198.51.100.7/demo',
    'https://203.0.113.42/test',
    'User-Agent: Chrome/124.0.6367.207',
    'version: 118.2.3.4',
    '0.0.0.0 / 255.255.255.0',
  ].join('\n')
  assert.deepEqual(findHardcodedPublicIpv4(allowed), [])

  const leaked = 'production host: http://43.138.99.201/trada/\n'
  assert.deepEqual(findHardcodedPublicIpv4(leaked), [{ line: 1, ip: '43.138.99.201' }])
})

test('findNonViteFrontendEnvVars allows VITE_* and rejects non-VITE_* keys', () => {
  assert.deepEqual(
    findNonViteFrontendEnvVars('# comment\nVITE_API_BASE=/api\nSECRET_KEY=123\n'),
    [{ line: 3, key: 'SECRET_KEY' }],
  )
})

test('evaluateArchitectureGuards enforces env, tracked secrets, public IP, docs naming, and drizzle immutability', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'trada-arch-guards-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const originalSql = 'CREATE TABLE demo (id text PRIMARY KEY);\n'
  const hash = createHash('sha256').update(originalSql).digest('hex')

  await put(root, 'frontend/apps/pacta/.env.example', 'VITE_APP_NAME=pacta\n')
  await put(root, 'docs/architecture/current-repo-map.md', '# Repo map\n')
  await put(root, 'backend/apps/richer/drizzle/0000_init.sql', originalSql)
  await put(
    root,
    'trada/tooling/scripts/drizzle-baseline-hashes.json',
    JSON.stringify({ schemaVersion: 1, files: { 'backend/apps/richer/drizzle/0000_init.sql': hash } }),
  )

  const clean = evaluateArchitectureGuards({
    repoRoot: root,
    trackedFiles: [
      'frontend/apps/pacta/.env.example',
      'docs/architecture/current-repo-map.md',
      'backend/apps/richer/drizzle/0000_init.sql',
    ],
  })
  assert.equal(clean.ok, true, JSON.stringify(clean.violations))

  // Inject violations for every rule
  await put(root, 'frontend/apps/pacta/.env.example', 'VITE_APP_NAME=pacta\nDATABASE_URL=postgres://x\n')
  await put(root, 'backend/apps/platform/.env.production', 'SESSION_SECRET=abc\n')
  await put(root, 'certs/server.pem', '-----BEGIN PRIVATE KEY-----\n')
  await put(root, 'backend/apps/seal/data/seal.sqlite', 'sqlite')
  await put(root, 'docs/integrations/demo.md', 'host=43.138.99.201\n')
  await put(root, 'docs/architecture/migration-plan.md', '# Plan\n')
  await put(root, 'backend/apps/richer/drizzle/0000_init.sql', `${originalSql}-- tampered\n`)

  const bad = evaluateArchitectureGuards({
    repoRoot: root,
    trackedFiles: [
      'frontend/apps/pacta/.env.example',
      'backend/apps/platform/.env.production',
      'certs/server.pem',
      'backend/apps/seal/data/seal.sqlite',
      'docs/integrations/demo.md',
      'docs/architecture/migration-plan.md',
      'backend/apps/richer/drizzle/0000_init.sql',
    ],
  })
  assert.equal(bad.ok, false)
  const rules = new Set(bad.violations.map((v) => v.rule))
  for (const expectedRule of [
    'frontend-env-vite-prefix-only',
    'repo-no-env-production',
    'repo-no-private-key',
    'repo-no-sqlite-binary',
    'repo-no-hardcoded-public-ip',
    'docs-no-plan-or-report',
    'drizzle-migration-immutable',
  ]) {
    assert.ok(rules.has(expectedRule), `expected violation rule ${expectedRule}, got ${[...rules].join(', ')}`)
  }
})
