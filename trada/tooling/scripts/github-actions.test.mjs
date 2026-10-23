import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const workflowPath = fileURLToPath(new URL('../../../.github/workflows/verify.yml', import.meta.url))

const checkoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1'
const setupNodeSha = '820762786026740c76f36085b0efc47a31fe5020'

test('PR and main push verification use read-only pinned actions without deployment access', async () => {
  const workflow = await readFile(workflowPath, 'utf8')

  assert.match(workflow, /^on:\n  pull_request:\n  push:\n    branches: \[main\]\n/m)
  assert.doesNotMatch(workflow, /workflow_dispatch|schedule:|pull_request_target/)
  assert.match(workflow, /^permissions:\n  contents: read\n/m)
  assert.match(workflow, /^concurrency:\n  group: verify-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}\n/m)
  assert.match(workflow, /^  verification:\n    runs-on: ubuntu-latest\n    timeout-minutes: 120\n    env:\n      TRADA_FILE_SIZE_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \}\}\n    steps:\n/m)

  const checkoutSteps = workflow.split('      - uses: actions/checkout@').slice(1)
  assert.equal(checkoutSteps.length, 2)
  assert.match(checkoutSteps[0], new RegExp(`^${checkoutSha}\\n        if: github.event_name == 'pull_request'`))
  assert.match(checkoutSteps[0], /fetch-depth: 0/)
  assert.match(checkoutSteps[0], /persist-credentials: false/)
  assert.match(checkoutSteps[0], /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/)
  assert.match(checkoutSteps[1], new RegExp(`^${checkoutSha}\\n        if: github.event_name == 'push'`))
  assert.match(checkoutSteps[1], /fetch-depth: 0/)
  assert.match(checkoutSteps[1], /persist-credentials: false/)
  assert.match(checkoutSteps[1], /ref: \$\{\{ github\.sha \}\}/)
  assert.match(workflow, new RegExp(`actions/setup-node@${setupNodeSha}`))
  assert.match(workflow, /node-version: 22\.16\.0/)
  assert.match(workflow, /cache: npm/)
  for (const line of workflow.split('\n').filter(line => line.includes('uses:'))) assert.match(line, /@[0-9a-f]{40}$/)
  const lockDryRun = workflow.indexOf('- run: npm ci --dry-run --ignore-scripts\n')
  const realInstall = workflow.indexOf('- run: npm ci\n')
  assert.ok(lockDryRun >= 0 && realInstall > lockDryRun)
  assert.match(workflow, /apt-get install -y poppler-utils fonts-liberation/)
  const sizeCheck = workflow.indexOf('- run: npm run check:file-size\n')
  assert.ok(sizeCheck > realInstall)

  const prStep = workflow.split('      - name: Verify pull request changes\n')[1]?.split('      - name: Verify main push\n')[0]
  assert.ok(prStep)
  assert.match(prStep, /if: github\.event_name == 'pull_request'/)
  assert.match(prStep, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/)
  assert.match(prStep, /set -euo pipefail/)
  assert.match(prStep, /test -n "\$BASE_SHA"/)
  assert.match(prStep, /\[\[ ! "\$BASE_SHA" =~ \^0\+\$ \]\]/)
  assert.match(prStep, /git cat-file -e "\$BASE_SHA\^\{commit\}"/)
  assert.match(prStep, /npm run verify:affected -- --base "\$BASE_SHA"/)
  assert.doesNotMatch(prStep, /verify:full/)

  const pushStep = workflow.split('      - name: Verify main push\n')[1]
  assert.ok(pushStep)
  assert.match(pushStep, /if: github\.event_name == 'push'/)
  assert.match(pushStep, /run: npm run verify:full/)
  assert.doesNotMatch(pushStep, /verify:affected/)

  assert.doesNotMatch(workflow, /\bdeploy-production\b/i)
  assert.doesNotMatch(workflow, /\bsecrets\./i)
  assert.doesNotMatch(workflow, /\b(?:ssh|rsync|scp)\b/i)
  assert.doesNotMatch(workflow, /\b(?:curl|wget)\b/i)
})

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
