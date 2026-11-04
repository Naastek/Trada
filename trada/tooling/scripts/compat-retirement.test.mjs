// Retirement guard for compatibility surfaces that must never come back.
// These are source-level assertions: live behaviour is covered by the App tests.
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

async function runtimeSources(directory) {
  const entries = await readdir(path.join(root, directory), { recursive: true })
  return entries
    .filter(entry => /\.(?:ts|mjs)$/.test(entry) && !/\.test\.ts$/.test(entry))
    .map(entry => path.join(root, directory, entry))
}

async function expectAbsent({ id, directory, file, patterns }) {
  const files = file ? [path.join(root, file)] : await runtimeSources(directory)
  const hits = []
  for (const source of files) {
    const body = await readFile(source, 'utf8')
    for (const pattern of patterns) if (body.includes(pattern)) hits.push(`${path.relative(root, source)}: ${pattern}`)
  }
  assert.deepEqual(hits, [], `${id} compatibility surface returned`)
}

test('retired account and routing compatibility surfaces stay absent', async () => {
  await expectAbsent({
    id: 'root-api-proxy', file: 'docs/ops/nginx-trada-dual-app.conf',
    patterns: ['location /api/', 'location = /api', 'location ^~ /api'],
  })
  await expectAbsent({
    id: 'formdesk-local-account-management', directory: 'backend/apps/formdesk/server',
    patterns: ['rejectLocalAccountManagement', '已迁移到 PassAuth'],
  })
  await expectAbsent({
    id: 'stoka-module-permissions-compat', directory: 'backend/apps/stoka/server',
    patterns: ['platform_module_permissions_update'],
  })
  await expectAbsent({
    id: 'shared-password-aliases', file: 'backend/apps/platform/server/db/schema.ts',
    patterns: ['shared_password_aliases'],
  })
})
