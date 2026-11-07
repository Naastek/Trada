import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'


const workflow = await readFile(new URL('../../../.github/workflows/verify.yml', import.meta.url), 'utf8')
const scripts = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')).scripts

test('CI uses the affected CLI without duplicate full lanes', () => {
  assert.match(workflow, /npm run verify:affected -- --base/)
  assert.match(workflow, /fetch-depth: 0/)
  assert.doesNotMatch(workflow, /npm run (?:test:ops:integration|build:packages|verify:release)/)
  for (const line of workflow.split('\n').filter(line => line.includes('uses:'))) assert.match(line, /@[a-f0-9]{40}$/)
})

const checkoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1'

test('deployment protocol uses only disposable PostgreSQL and never production credentials', async () => {
  const workflow = await readFile(new URL('../../../.github/workflows/deploy-protocol.yml', import.meta.url), 'utf8')
  assert.match(workflow, /^on:\n  pull_request:/m)
  assert.match(workflow, /^permissions:\n  contents: read/m)
  assert.match(workflow, /image: postgres:16/)
  assert.match(workflow, /127\.0\.0\.1:5432:5432/)
  assert.match(workflow, /timeout-minutes: 5/)
  assert.match(workflow, /TRADA_PROTOCOL_POSTGRES_FIXTURE: '1'/)
  assert.match(workflow, /persist-credentials: false/)
  assert.match(workflow, new RegExp(`actions/checkout@${checkoutSha}`))
  assert.doesNotMatch(workflow, /secrets\.|pull_request_target|workflow_dispatch|\b(?:ssh|rsync|scp)\b/)
})
