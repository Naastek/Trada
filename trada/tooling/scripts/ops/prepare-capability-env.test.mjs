import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { prepareCapabilityEnv } from './prepare-capability-env.mjs'
test('copies only the internal credential to an exclusive private environment and refuses drift', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'capability-env-'))
  const source = path.join(root, 'platform.env'), destination = path.join(root, 'capabilities/internal.env')
  try {
    chmodSync(root, 0o755)
    const token = 'a'.repeat(64)
    writeFileSync(source, `TRADA_INTERNAL_TOKEN=${token}\nUNRELATED_SECRET=must-not-copy\n`, { mode: 0o600 })
    prepareCapabilityEnv(source, destination)
    assert.equal(readFileSync(destination, 'utf8'), `TRADA_INTERNAL_TOKEN=${token}\n`)
    assert.equal(statSync(destination).mode & 0o777, 0o600)
    assert.equal(statSync(root).mode & 0o777, 0o755)
    prepareCapabilityEnv(source, destination)
    writeFileSync(source, `TRADA_INTERNAL_TOKEN=${'b'.repeat(64)}\n`)
    assert.throws(() => prepareCapabilityEnv(source, destination), /reconciliation/)
    assert.equal(readFileSync(destination, 'utf8'), `TRADA_INTERNAL_TOKEN=${token}\n`)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
