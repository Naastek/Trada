import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

import { isPrimarilyChinese, releaseNotes, requiresReleaseNote, validateCommitMessage } from './git/commit-msg.mjs'

test('requires Chinese release notes only for runtime App paths', () => {
  assert.equal(requiresReleaseNote(['backend/apps/expenses/server/createApp.ts']), true)
  assert.equal(requiresReleaseNote(['frontend/apps/stoka/src/App.tsx']), true)
  assert.equal(requiresReleaseNote(['trada/foundation/shared/src/moduleAccess.ts']), true)
  assert.equal(requiresReleaseNote(['backend/integrations/feishu-ingress/src/router.ts']), true)
  assert.equal(requiresReleaseNote(['backend/integrations/feishu-ingress/src/router.test.ts']), false)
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

const scopedContext = {
  apps: ['passauth', 'stoka'].map((key) => ({ key,
    frontend: { workspace: `frontend/apps/${key === 'passauth' ? 'platform' : key}` },
    backend: { workspace: `backend/apps/${key === 'passauth' ? 'platform' : key}` } })),
  policy: { appBumpMode: 'independent', appNotesMode: 'scoped', allAppsPaths: ['trada/design-system/', 'package.json'], appPaths: {} },
}
test('scoped policy requires the current App note and rejects a global summary', () => {
  const paths = ['backend/apps/stoka/server.ts']
  const options = { releaseContext: scopedContext }
  assert.equal(validateCommitMessage('fix: filter\n\nRelease-Note-Zh: [stoka] 修复库存筛选的问题。', paths, options), null)
  assert.match(validateCommitMessage('fix: filter\n\nRelease-Note-Zh: 修复库存筛选的问题。', paths, options), /requires App update notes/)
  assert.match(validateCommitMessage('fix: filter\n\nRelease-Note-Zh: [passauth] 修复账号搜索的问题。', paths, options), /no corresponding runtime change/)
  assert.match(validateCommitMessage('fix: filter\n\nRelease-Note-Zh: [missing] 修复筛选的问题。', paths, options), /unknown release App/)
})
test('scoped policy requires coverage for directly changed Apps and accepts explained internal work', () => {
  const options = { releaseContext: scopedContext }
  const note = 'fix: filter\n\nRelease-Note-Zh: [stoka] 修复库存筛选的问题。'
  const paths = ['frontend/apps/stoka/App.tsx', 'backend/apps/platform/server.ts']
  assert.match(validateCommitMessage(note, paths, options), /missing App update notes for passauth/)
  assert.match(validateCommitMessage(`${note}\nRelease-Internal: 账号服务仅整理内部实现。`, paths, options), /missing App update notes for passauth/)
  assert.equal(validateCommitMessage(`${note}\nRelease-Internal: [passauth] 账号服务仅整理内部实现。`, paths, options), null)
  assert.equal(validateCommitMessage('chore: maintain\n\nRelease-Internal: 只维护测试命令，未调整功能或界面。', ['package.json'], options), null)
  assert.match(validateCommitMessage('chore: maintain\n\nRelease-Internal: internal only', ['package.json'], options), /Chinese reason/)
  assert.match(validateCommitMessage('fix: filter\n\nRelease-Note-Zh: [stoka] Fix filter', paths, options), /Chinese App update note/)
  assert.equal(requiresReleaseNote(['frontend/integrations/feishuIdentity/FeishuSettingsDialog.tsx']), true)
})

test('real hook uses staged policy, covers deletions and runs through macOS temporary path aliases', () => {
  const root = mkdtempSync(join(tmpdir(), 'trada-app-note-hook-'))
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: 'pipe' })
  const write = (path, value) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), value) }
  try {
    git('init', '--initial-branch=main')
    git('config', 'user.email', 'app-notes@example.invalid')
    git('config', 'user.name', 'App Notes Fixture')
    for (const path of ['trada/tooling/scripts/git/commit-msg.mjs', 'trada/tooling/scripts/release/resolve-release-metadata.mjs']) write(path, readFileSync(join(repoRoot, path)))
    const policyPath = 'trada/foundation/shared/releaseVersionPolicy.json'
    write(policyPath, JSON.stringify(scopedContext.policy))
    write('trada/foundation/shared/src/app-manifest.json', JSON.stringify({ apps: scopedContext.apps.map((app) => ({ ...app, runtimeEnabled: true })) }))
    write('backend/apps/stoka/server.ts', 'export const filter = true\n')
    git('add', '.')
    git('-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'fixture baseline')
    write('backend/apps/stoka/server.ts', 'export const filter = false\n')
    git('add', 'backend/apps/stoka/server.ts')
    write(policyPath, JSON.stringify({ appNotesMode: 'legacy' }))
    const run = (message) => {
      write('message.txt', message)
      return spawnSync(process.execPath, [join(root, 'trada/tooling/scripts/git/commit-msg.mjs'), join(root, 'message.txt')], { encoding: 'utf8' })
    }
    assert.equal(run('fix: filter\n\nRelease-Note-Zh: 修复库存筛选的问题。').status, 1)
    assert.equal(run('fix: filter\n\nRelease-Note-Zh: [stoka] 修复库存筛选的问题。').status, 0)
    git('rm', '-f', 'backend/apps/stoka/server.ts')
    assert.equal(run('fix: remove filter').status, 1)
    assert.equal(run('fix: remove filter\n\nRelease-Note-Zh: [stoka] 移除不再使用的库存筛选入口。').status, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('shared engineering changes without App notes neither block nor invent App releases', async () => {
  const { validateAppReleaseNotes } = await import('./release/resolve-release-metadata.mjs')
  for (const paths of [['package.json'], ['trada/design-system/src/Button.tsx']]) {
    assert.deepEqual(validateAppReleaseNotes('refactor(tooling): simplify checks', paths, scopedContext), {})
    assert.equal(validateCommitMessage('refactor(tooling): simplify checks', paths, { releaseContext: scopedContext }), null)
  }
  assert.deepEqual(validateAppReleaseNotes('fix(ui): adjust button\n\nRelease-Note-Zh: [stoka] 修复按钮显示问题。', ['trada/design-system/src/Button.tsx'], scopedContext), { stoka: '修复按钮显示问题。' })
})
