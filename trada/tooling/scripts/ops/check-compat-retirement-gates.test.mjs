import assert from 'node:assert/strict'
import test from 'node:test'

import { evaluateCompatRetirementGates } from './check-compat-retirement-gates.mjs'

test('compatibility retirement gates stay green after old runtime surfaces are retired', async () => {
  const report = await evaluateCompatRetirementGates({ repoRoot: process.cwd() })

  assert.equal(report.ready, true)
  assert.equal(report.compatibilitySurfaces.every((surface) => surface.status === 'retired'), true)
  assert.deepEqual(
    report.compatibilitySurfaces.map((surface) => surface.id),
    [
      'root-formdesk-api-compat',
      'formdesk-users-410',
      'stoka-users-410',
      'formdesk-impersonation-410',
      'stoka-module-permissions-compat',
      'shared-password-aliases',
    ],
  )
})
