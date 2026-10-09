import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('prebuilt bundle verifies payload identity and rejects unsafe import archives', () => {
  const result = spawnSync('python3', ['-B', fileURLToPath(new URL('./prebuilt-container-bundle.test.py', import.meta.url))], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})
