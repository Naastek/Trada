import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('backup content store preserves completed backup closures and fails closed', { timeout: 120_000 }, () => {
  const result = spawnSync('python3', ['-B', fileURLToPath(new URL('./backup-content-store.test.py', import.meta.url))], {
    encoding: 'utf8', timeout: 110_000, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  })
  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stderr, /Ran [1-9][0-9]* tests? in /)
  assert.match(result.stderr, /\nOK\s*$/)
  assert.doesNotMatch(result.stderr, /skipped=/)
})
