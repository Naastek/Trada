// The user-guide prototype is a review artifact, but it must still build.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

test('the user-guide prototype builds', async t => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), 'trada-prototype-'))
  t.after(() => rm(outDir, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, [
    path.join(root, 'node_modules/vite/bin/vite.js'), 'build',
    '--config', path.join(root, 'docs/prototypes/user-guide/vite.config.mjs'),
    '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error',
  ], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})
