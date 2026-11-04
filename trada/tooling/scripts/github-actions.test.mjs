import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const workflow = await readFile(new URL('../../../.github/workflows/verify.yml', import.meta.url), 'utf8')
const scripts = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')).scripts

test('verification workflow runs four lanes and requires all results', () => {
  assert.deepEqual([...workflow.matchAll(/^  (\w+):$/gm)].map(m => m[1]).slice(-5), ['shared', 'web', 'api', 'ops', 'verify'])
  assert.match(workflow, /needs: \[shared, web, api, ops\]/)
  assert.match(workflow, /if: always\(\)/)
  assert.match(workflow, /pull_request:/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /cron:/)
  assert.match(workflow, /TRADA_FILE_SIZE_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \|\| github\.sha \}\}/)
  for (const line of workflow.split('\n').filter(line => line.includes('uses:'))) assert.match(line, /@[a-f0-9]{40}$/)
  for (const match of workflow.matchAll(/npm run ([\w:-]+)/g)) assert.ok(scripts[match[1]], `missing ${match[1]}`)
  const script = workflow.split('        run: |\n').at(-1).split('\n').map(line => line.replace(/^          /, '')).join('\n')
  const run = env => spawnSync('bash', ['-c', script], { env: { ...process.env, SHARED: 'success', WEB: 'success', API: 'success', OPS: 'success', ...env } }).status
  assert.equal(run({}), 0)
  for (const lane of ['SHARED', 'WEB', 'API', 'OPS']) for (const result of ['failure', 'cancelled', 'skipped']) assert.notEqual(run({ [lane]: result }), 0)
})

const checkoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1'

test('prebuilt rehearsal uses separate cold consumer, trusted same-run digest and no production access', async () => {
  const workflow = await readFile(new URL('../../../.github/workflows/prebuilt-release.yml', import.meta.url), 'utf8')
  assert.match(workflow, /contents: read/)
  assert.doesNotMatch(workflow, /secrets\.|\b(?:ssh|rsync|scp)\b|pull_request_target/)
  assert.match(workflow, /consumer:\n    needs: producer/)
  assert.match(workflow, /MANIFEST_SHA: \$\{\{ needs.producer.outputs.manifest-sha256 \}\}/)
  for (const line of workflow.split('\n').filter(line => line.includes('uses:'))) assert.match(line, /@[0-9a-f]{40}$/)
  assert.match(workflow, /version: v29\.1\.3/)
  assert.match(workflow, /"containerd-snapshotter":true/)
  assert.match(workflow, /node-version: 24\.19\.0/)
  assert.ok(workflow.indexOf('measurement before artifact download') < workflow.indexOf('actions/download-artifact@'))
  assert.ok(workflow.indexOf('Finish capacity measurement') < workflow.indexOf('docker pull postgres:16'))
  const script = await readFile(new URL('./diagnostics/prebuilt-rehearsal.py', import.meta.url), 'utf8')
  assert.match(script, /Consumer daemon must start with no images/)
  assert.match(script, /Source|sourceAllocatedBytes/)
})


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
