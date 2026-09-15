import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const workflowPath = fileURLToPath(new URL('../../../.github/workflows/verify.yml', import.meta.url))

const checkoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1'
const setupNodeSha = '820762786026740c76f36085b0efc47a31fe5020'

test('PR verification workflow is least-privilege, pinned, and deploy-free', async () => {
  const workflow = await readFile(workflowPath, 'utf8')

  assert.match(workflow, /^on:\n  pull_request:\n/m)
  assert.doesNotMatch(workflow, /workflow_dispatch|push:|schedule:/)
  assert.match(workflow, /^permissions:\n  contents: read\n/m)
  assert.match(workflow, /^concurrency:\n  group: verify-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}\n/m)

  assert.match(workflow, new RegExp(`actions/checkout@${checkoutSha}`))
  assert.match(workflow, /fetch-depth: 0/)
  assert.match(workflow, /persist-credentials: false/)
  assert.match(workflow, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/)
  assert.match(workflow, new RegExp(`actions/setup-node@${setupNodeSha}`))
  assert.match(workflow, /node-version: 22\.16\.0/)
  assert.match(workflow, /cache: npm/)
  assert.match(workflow, /- run: npm ci/)
  assert.match(workflow, /apt-get install -y poppler-utils/)

  assert.match(workflow, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/)
  assert.match(workflow, /test -n "\$BASE_SHA"/)
  assert.match(workflow, /git cat-file -e "\$BASE_SHA\^\{commit\}"/)
  assert.match(workflow, /npm run verify:affected -- --base "\$BASE_SHA"/)

  assert.doesNotMatch(workflow, /\bdeploy-production\b/i)
  assert.doesNotMatch(workflow, /\bsecrets\./i)
  assert.doesNotMatch(workflow, /\b(?:ssh|rsync|scp)\b/i)
  assert.doesNotMatch(workflow, /\b(?:curl|wget)\b/i)
})
