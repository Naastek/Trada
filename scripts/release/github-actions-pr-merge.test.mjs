import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { resolveReleaseMetadata } from './resolve-release-metadata.mjs'

const temporaryDirectories = []

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
}

function write(root, relativePath, contents) {
  const target = join(root, relativePath)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, contents, 'utf8')
}

function commit(root, subject) {
  git(root, 'add', '.')
  git(root, 'commit', '-m', subject, '-m', 'Release-Note-Zh: 验证版本记录生成。')
  return git(root, 'rev-parse', 'HEAD')
}

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'trada-gha-merge-'))
  temporaryDirectories.push(root)
  git(root, 'init', '--initial-branch=main')
  git(root, 'config', 'user.email', 'release-test@example.invalid')
  git(root, 'config', 'user.name', 'Release Test')
  write(root, '.gitignore', '.trada-release.json\n')
  write(root, 'packages/shared/src/app-manifest.json', JSON.stringify({
    schemaVersion: 1,
    apps: [
      {
        key: 'stoka',
        runtimeEnabled: true,
        frontend: { workspace: 'frontend/apps/stoka' },
        backend: { workspace: 'backend/apps/stoka' },
      },
    ],
  }))
  write(root, 'docs/history.md', 'legacy start\n')
  const legacyStart = commit(root, 'docs: introduce displayed versions')
  write(root, 'backend/apps/stoka/server.ts', 'export const generation = 0\n')
  const baseline = commit(root, 'feat(stoka): legacy unnumbered change')
  write(root, 'packages/shared/releaseVersionPolicy.json', JSON.stringify({
    schemaVersion: 1,
    legacyHistoryAfterCommit: legacyStart,
    baselineCommit: baseline,
    baselineVersion: '1.0.0',
    allAppsPaths: ['packages/shared/'],
    ignoredPaths: ['packages/shared/releaseVersionPolicy.json', 'scripts/release/'],
    appPaths: {},
  }))
  commit(root, 'chore: record release baseline')
  return root
}

test('GitHub Actions pull_request merge checkouts use the branch head for release notes', () => {
  const root = makeRepo()
  git(root, 'checkout', '-b', 'feature')
  write(root, 'backend/apps/stoka/server.ts', 'export const generation = 1\n')
  const head = commit(root, 'feat(stoka): add branch feature')
  git(root, 'checkout', 'main')
  const base = git(root, 'rev-parse', 'HEAD')
  git(root, 'merge', '--no-ff', 'feature', '-m', `Merge ${head} into ${base}`)
  const mergeCommit = git(root, 'rev-parse', 'HEAD')

  const fromHead = resolveReleaseMetadata({ repoRoot: root, revision: head, includeWorkingTree: false })
  const fromMerge = resolveReleaseMetadata({ repoRoot: root, revision: mergeCommit, includeWorkingTree: true })

  assert.equal(fromMerge.source.commit, head)
  assert.equal(fromMerge.apps.stoka.version, fromHead.apps.stoka.version)
  assert.equal(fromMerge.trada.version, fromHead.trada.version)
  assert.equal(fromMerge.history[0]?.commit, head)
  assert.match(fromMerge.history[0]?.subject ?? '', /验证版本记录生成/)
})

test('ordinary merge commits still require their own Chinese update note', () => {
  const root = makeRepo()
  git(root, 'checkout', '-b', 'feature')
  write(root, 'backend/apps/stoka/server.ts', 'export const generation = 1\n')
  commit(root, 'feat(stoka): add branch feature')
  git(root, 'checkout', 'main')
  git(root, 'merge', '--no-ff', 'feature', '-m', "Merge branch 'feature'")
  const mergeCommit = git(root, 'rev-parse', 'HEAD')
  assert.throws(
    () => resolveReleaseMetadata({ repoRoot: root, revision: mergeCommit, includeWorkingTree: false }),
    /requires a Chinese update note/,
  )
})

test.after(() => {
  for (const root of temporaryDirectories) rmSync(root, { recursive: true, force: true })
})
