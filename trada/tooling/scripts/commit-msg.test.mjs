import assert from 'node:assert/strict'
import test from 'node:test'

import { isPrimarilyChinese, releaseNotes, requiresReleaseNote, validateCommitMessage } from './git/commit-msg.mjs'

test('requires Chinese release notes only for runtime App paths', () => {
  assert.equal(requiresReleaseNote(['backend/apps/expenses/server/createApp.ts']), true)
  assert.equal(requiresReleaseNote(['frontend/apps/stoka/src/App.tsx']), true)
  assert.equal(requiresReleaseNote(['trada/foundation/shared/src/moduleAccess.ts']), true)
  assert.equal(requiresReleaseNote(['backend/integrations/feishu-ingress/src/router.ts']), true)
  assert.equal(requiresReleaseNote(['backend/integrations/feishu-ingress/src/router.test.ts']), false)
  assert.equal(requiresReleaseNote(['frontend/integrations/feishuIdentity/FeishuSettingsDialog.tsx']), true)
  assert.equal(requiresReleaseNote(['package.json']), true)
  assert.equal(requiresReleaseNote(['docs/ops/scoped-release.md']), false)
  assert.equal(requiresReleaseNote(['backend/apps/stoka/tests/integration/env.test.ts']), false)
  assert.equal(requiresReleaseNote(['trada/tooling/scripts/ops/deploy-preflight.mjs']), false)
})

test('accepts an explicit Chinese release note on an English subject', () => {
  const message = 'fix(expenses): refresh state after upload\n\nRelease-Note-Zh: 修复报销附件上传后状态未刷新的问题。\n'
  assert.deepEqual(releaseNotes(message), ['修复报销附件上传后状态未刷新的问题。'])
  assert.equal(validateCommitMessage(message, ['backend/apps/expenses/server/createApp.ts']), null)
})

test('accepts a Chinese subject without a duplicate note', () => {
  assert.equal(validateCommitMessage('修复报销附件上传后的状态刷新', ['backend/apps/expenses/server/createApp.ts']), null)
})

test('rejects runtime changes without a Chinese note', () => {
  const error = validateCommitMessage('fix(expenses): refresh state after upload', ['backend/apps/expenses/server/createApp.ts'])
  assert.match(error, /Release-Note-Zh/)
})

test('does not require a note for documentation, tests or tooling', () => {
  assert.equal(validateCommitMessage('docs: update release guide', ['docs/ops/release-quickstart.md']), null)
  assert.equal(validateCommitMessage('test: cover release plan', ['backend/apps/stoka/tests/env.test.ts']), null)
  assert.equal(validateCommitMessage('chore(tooling): add preflight', ['trada/tooling/scripts/ops/deploy-preflight.mjs']), null)
})

test('merge commits inherit release notes from their introduced commits', () => {
  assert.equal(validateCommitMessage('Merge branch x', ['backend/apps/expenses/server/createApp.ts'], { merge: true }), null)
})

test('Chinese detection ignores product and technical abbreviations', () => {
  assert.equal(isPrimarilyChinese('修复 Trada PDF 导出的状态刷新'), true)
  assert.equal(isPrimarilyChinese('fix Trada PDF export state'), false)
})
