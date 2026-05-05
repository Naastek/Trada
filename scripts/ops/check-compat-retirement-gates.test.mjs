import assert from 'node:assert/strict'
import test from 'node:test'

import { evaluateCompatRetirementGates } from './check-compat-retirement-gates.mjs'

test('compatibility retirement remains blocked until production gates are observed', async () => {
  const report = await evaluateCompatRetirementGates({ repoRoot: process.cwd() })

  assert.equal(report.ready, false)
  assert.equal(report.gates.length, 9)
  assert.equal(report.gates.every((gate) => gate.status === 'blocked'), true)
  assert.equal(report.compatibilitySurfaces.every((surface) => surface.status === 'present'), true)
  assert.match(
    report.gates.find((gate) => gate.id === 'root-formdesk-api-no-observed-use')?.reason ?? '',
    /production access logs/,
  )
})
