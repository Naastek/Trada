import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isPrimarilyChinese,
  parseEnvFile,
  parseRemoteState,
  suggestDeployCommand,
  toolingOnlyState,
} from './ops/deploy-preflight.mjs'

const SHA = 'a'.repeat(40)
const production = { online: true, releaseCommit: SHA, journal: null, maintenanceGates: 0, deployLockUsers: 0 }

test('parses quoted and exported deploy environment values', () => {
  const env = parseEnvFile([
    'TRADA_DEPLOY_REMOTE="ubuntu@example"',
    "export TRADA_DEPLOY_SSH_KEY='/tmp/key with spaces.pem'",
    'TRADA_DEPLOY_SSH_PORT=22',
  ].join('\n'))
  assert.equal(env.TRADA_DEPLOY_REMOTE, 'ubuntu@example')
  assert.equal(env.TRADA_DEPLOY_SSH_KEY, '/tmp/key with spaces.pem')
  assert.equal(env.TRADA_DEPLOY_SSH_PORT, '22')
})

test('parses the tab-separated production state', () => {
  const state = parseRemoteState([SHA, '/opt/trada/current', 'active', SHA, '0', '0'].join('\t') + '\n')
  assert.equal(state.releaseCommit, SHA)
  assert.deepEqual(state.journal, { phase: 'active', commit: SHA })
  assert.equal(state.maintenanceGates, 0)
  assert.equal(state.deployLockUsers, 0)
  assert.equal(parseRemoteState([SHA, '/opt/trada/current', '', '', '0', '0'].join('\t')).journal, null)
})

test('recognizes Chinese release notes without counting product names', () => {
  assert.equal(isPrimarilyChinese('修复 Expense 上传后的状态刷新'), true)
  assert.equal(isPrimarilyChinese('fix(expenses): refresh state after upload'), false)
  assert.equal(isPrimarilyChinese('Trada PDF'), false)
})

test('classifies documentation, tests and tooling as non-runtime changes', () => {
  assert.deepEqual(toolingOnlyState(['docs/ops/readme.md', 'trada/docs/development.md'], SHA, SHA),
    { tooling: false, docsOnly: true, toolsOnly: false })
  assert.deepEqual(toolingOnlyState(['docs/ops/readme.md', 'trada/tooling/scripts/ops/deploy-preflight.mjs'], SHA, SHA),
    { tooling: true, docsOnly: false, toolsOnly: true })
  assert.deepEqual(toolingOnlyState(['frontend/apps/stoka/src/App.tsx'], SHA, SHA),
    { tooling: false, docsOnly: false, toolsOnly: false })
})

test('suggests a scoped app release for one-app changes', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: ['business-backend-source'] },
    production,
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, true)
  assert.match(result.command, /--app expenses$/)
})

test('uses the current HEAD rather than the production baseline for confirmation', () => {
  const head = 'b'.repeat(40)
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: ['business-backend-source'] },
    production,
    noteError: null,
    dirty: false,
    baseline: SHA,
    head,
    toolingState: null,
  })
  assert.match(result.command, new RegExp('--confirm-production-head ' + head + ' --app expenses$'))
})

test('suggests a frontend release without a mode flag', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'frontend', apps: ['stoka'], reasons: ['business-frontend-source'] },
    production,
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, true)
  assert.equal(result.command, 'npm run deploy:production -- --confirm-production-head ' + SHA)
})

test('suggests read-model full release when production is fenced', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'blocked', apps: [], reasons: ['shared-runtime-changed'] },
    production: { ...production, journal: { phase: 'active', commit: SHA } },
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, true)
  assert.match(result.command, /--folio-read-model$/)
  assert.equal(result.maintenance, true)
})

test('suggests plain full release when production has no read-model journal', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'blocked', apps: [], reasons: ['configuration-or-root-dependency-changed'] },
    production,
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, true)
  assert.match(result.command, /--full$/)
})

test('suggests recovery for a failed read-model commit', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'blocked', apps: [], reasons: ['shared-runtime-changed'] },
    production: { ...production, journal: { phase: 'recovery-required', commit: SHA } },
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, true)
  assert.match(result.command, /--recover-failed-commit [a-f0-9]{40}$/)
})

test('blocks release when a commit lacks Release-Note-Zh', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: [] },
    production,
    noteError: 'Release metadata: commit ' + SHA + ' requires a Chinese update note',
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, false)
  assert.match(result.blockers.join('\n'), /Release-Note-Zh/)
})

test('blocks release from a dirty worktree', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: [] },
    production,
    noteError: null,
    dirty: true,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, false)
  assert.match(result.blockers.join('\n'), /工作区不干净/)
})

test('does not require production deployment for documentation-only changes', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'noop', apps: [], reasons: [] },
    production,
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: { tooling: false, docsOnly: true, toolsOnly: false },
  })
  assert.equal(result.ready, true)
  assert.equal(result.command, null)
})
