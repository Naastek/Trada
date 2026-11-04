// @vitest-environment node
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest'
import { RUNTIME_ENABLED_APPS, type RuntimeEnabledAppKey } from '../src/appManifest.ts'
import { APP_RELEASE_VERSIONS, compareReleaseVersions, formatAppReleaseVersionLabel,
  formatTradaReleaseVersionLabel, getAppReleaseMetadata, getAppReleaseVersion, getReleaseHistory,
  getReleaseVersionState, isReleaseVersion, parseReleaseMetadata, RELEASE_METADATA,
  RELEASE_METADATA_SOURCE_IS_FALLBACK, TRADA_RELEASE_VERSION, type ReleaseVersionState } from '../src/releaseVersions.ts'
import { classifyReleasePaths, inferReleaseBump, loadArchivedReleaseMetadata,
  resolveReleaseMetadata, serializeReleaseMetadata } from '../../../tooling/scripts/release/resolve-release-metadata.mjs'
import { prepareContainerRelease } from '../../../tooling/scripts/release/prepare-container-release.mjs'
import { withContainerReleaseContext } from '../../../tooling/scripts/release/build-container-release.mjs'

const snapshotPath = join(dirname(fileURLToPath(import.meta.url)), 'releaseVersionSnapshot.json')
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const temporaryDirectories: string[] = []
const CURRENT_RELEASE_CONFIGURATION = {
  policy: 'trada/foundation/shared/releaseVersionPolicy.json',
  manifest: 'trada/foundation/shared/src/app-manifest.json',
  sharedRoot: 'trada/foundation/shared',
  uiRoot: 'trada/design-system',
}
const LEGACY_RELEASE_CONFIGURATION = {
  policy: 'packages/shared/releaseVersionPolicy.json',
  manifest: 'packages/shared/src/app-manifest.json',
  sharedRoot: 'packages/shared',
  uiRoot: 'frontend/packages/ui',
}
function canonical(state: ReleaseVersionState) {
  return { trada: state.trada, apps: Object.fromEntries(Object.entries(state.apps).sort(([a], [b]) => a.localeCompare(b))) }
}
function git(root: string, ...args: string[]) { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim() }
function write(root: string, path: string, contents: string) {
  const target = join(root, path); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, contents, 'utf8')
}
function commit(root: string, subject: string) { git(root, 'add', '.'); git(root, 'commit', '-m', subject, '-m', 'Release-Note-Zh: 验证版本记录生成。'); return git(root, 'rev-parse', 'HEAD') }
async function waitUntil(predicate: () => boolean, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Condition was not met within ${timeoutMs}ms`)
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25))
  }
}
function waitForChildExit(child: ChildProcessWithoutNullStreams, timeoutMs = 5_000) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error(`Child did not exit within ${timeoutMs}ms`)), timeoutMs)
    child.once('error', (error) => { clearTimeout(timer); rejectPromise(error) })
    child.once('exit', (code, signal) => { clearTimeout(timer); resolvePromise({ code, signal }) })
  })
}
function processExists(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}
function makeRepo({ legacyChanges = false, configuration = CURRENT_RELEASE_CONFIGURATION } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'trada-release-test-')); temporaryDirectories.push(root)
  git(root, 'init', '--initial-branch=main'); git(root, 'config', 'user.email', 'release-test@example.invalid'); git(root, 'config', 'user.name', 'Release Test')
  write(root, '.gitignore', '.trada-release.json\n')
  write(root, configuration.manifest, JSON.stringify({ schemaVersion: 1, apps: [
    { key: 'passauth', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/platform' }, backend: { workspace: 'backend/apps/platform' } },
    { key: 'stoka', runtimeEnabled: true, frontend: { workspace: 'frontend/apps/stoka' }, backend: { workspace: 'backend/apps/stoka' } },
  ] }))
  write(root, 'docs/history.md', 'legacy start\n'); const legacyStart = commit(root, 'docs: introduce displayed versions')
  if (legacyChanges) {
    write(root, 'backend/apps/stoka/legacy.ts', 'export const legacy = 1\n'); commit(root, 'fix(stoka): first legacy change')
    write(root, 'docs/history.md', 'legacy documentation\n'); commit(root, 'docs: legacy note')
    write(root, `${configuration.uiRoot}/legacy.ts`, 'export const legacy = true\n'); commit(root, 'feat: shared legacy change')
  }
  write(root, 'backend/apps/stoka/server.ts', 'export const generation = 0\n'); const baseline = commit(root, 'feat(stoka): legacy unnumbered change')
  write(root, configuration.policy, JSON.stringify({ schemaVersion: 1, legacyHistoryAfterCommit: legacyStart,
    baselineCommit: baseline, baselineVersion: '1.0.0', allAppsPaths: [`${configuration.sharedRoot}/`, `${configuration.uiRoot}/`],
    ignoredPaths: [configuration.policy], appPaths: {} }))
  commit(root, 'chore: record release baseline')
  return { root }
}
function enableIndependentVersions(root: string, configuration = CURRENT_RELEASE_CONFIGURATION) {
  const path = join(root, configuration.policy)
  const policy = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...policy, appBumpMode: 'independent',
    legacyHistoryPolicyCommit: git(root, 'rev-parse', 'HEAD'),
    ignoredPaths: [...policy.ignoredPaths,
      'trada/tooling/scripts/release/', 'trada/tooling/scripts/ops/', 'trada/tooling/config-presets/',
      'scripts/release/', 'scripts/ops/', 'tooling/config-presets/'] }))
  return commit(root, 'chore: enable independent app versions')
}
function enableScopedAppNotes(root: string) {
  enableIndependentVersions(root)
  const path = join(root, CURRENT_RELEASE_CONFIGURATION.policy)
  const policy = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...policy, appNotesMode: 'scoped' }))
  return commit(root, 'chore: scope user-facing App releases')
}
function commitAppNote(root: string, subject: string, notes: string) {
  git(root, 'add', '.')
  git(root, 'commit', '-m', subject, '-m', notes)
  return git(root, 'rev-parse', 'HEAD')
}
function migrateReleaseConfiguration(root: string) {
  const policy = JSON.parse(readFileSync(join(root, LEGACY_RELEASE_CONFIGURATION.policy), 'utf8'))
  write(root, CURRENT_RELEASE_CONFIGURATION.manifest, readFileSync(join(root, LEGACY_RELEASE_CONFIGURATION.manifest), 'utf8'))
  write(root, CURRENT_RELEASE_CONFIGURATION.policy, JSON.stringify({ ...policy,
    allAppsPaths: policy.allAppsPaths.map((path: string) => {
      if (path === `${LEGACY_RELEASE_CONFIGURATION.sharedRoot}/`) return `${CURRENT_RELEASE_CONFIGURATION.sharedRoot}/`
      if (path === `${LEGACY_RELEASE_CONFIGURATION.uiRoot}/`) return `${CURRENT_RELEASE_CONFIGURATION.uiRoot}/`
      return path
    }),
    ignoredPaths: policy.ignoredPaths.map((path: string) => path === LEGACY_RELEASE_CONFIGURATION.policy
      ? CURRENT_RELEASE_CONFIGURATION.policy : path) }))
  rmSync(join(root, LEGACY_RELEASE_CONFIGURATION.sharedRoot), { recursive: true, force: true })
  return commit(root, 'chore: migrate shared foundation')
}
afterEach(() => { for (const path of temporaryDirectories.splice(0)) rmSync(path, { recursive: true, force: true }) })

describe('release version runtime interface', () => {
  it('uses baseline metadata only without build-time injection', () => {
    expect(RELEASE_METADATA_SOURCE_IS_FALLBACK).toBe(true)
    expect(RELEASE_METADATA.source.commit).toBe('886600e7243894437a6b2cbc080b1eba7722c09a')
    expect(getReleaseHistory()).toEqual([]); expect(getAppReleaseMetadata('stoka').version).toBe('1.0.0')
  })
  it('uses semver for Trada and every runtime-enabled App', () => {
    expect(isReleaseVersion(TRADA_RELEASE_VERSION)).toBe(true)
    expect(Object.keys(APP_RELEASE_VERSIONS).sort()).toEqual(RUNTIME_ENABLED_APPS.map((app) => app.key).sort())
    for (const app of RUNTIME_ENABLED_APPS) expect(getAppReleaseVersion(app.key)).toBe(APP_RELEASE_VERSIONS[app.key])
    expectTypeOf<keyof typeof APP_RELEASE_VERSIONS>().toEqualTypeOf<RuntimeEnabledAppKey>()
  })
  it('rejects invalid versions and metadata', () => {
    for (const value of ['2026.09.02', 'v1.0.0', '1.0', '01.0.0', '1.0.0-beta']) expect(isReleaseVersion(value)).toBe(false)
    expect(() => parseReleaseMetadata({ schemaVersion: 1 })).toThrow(/schema version/i)
  })
  it('formats and compares semantic versions', () => {
    expect(formatAppReleaseVersionLabel('1.2.3')).toBe('v1.2.3'); expect(formatTradaReleaseVersionLabel('1.2.3')).toBe('Trada v1.2.3')
    expect(compareReleaseVersions('1.0.1', '1.0.0')).toBe(1); expect(compareReleaseVersions('1.1.0', '1.0.9')).toBe(1)
    expect(compareReleaseVersions('1.0.0', '1.0.0')).toBe(0); expect(compareReleaseVersions('1.0.0', '2.0.0')).toBe(-1)
  })
  it('keeps fallback snapshot pinned to the audited baseline', () => {
    expect(canonical(getReleaseVersionState())).toEqual(canonical(JSON.parse(readFileSync(snapshotPath, 'utf8')) as ReleaseVersionState))
  })
})

describe('deterministic release metadata engine', () => {
  it('upgrades only Apps with their own notes even when a shared file changes', () => {
    const { root } = makeRepo(); enableScopedAppNotes(root)
    const before = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    write(root, 'trada/design-system/src/shell.tsx', 'export const shell = 1\n')
    const revision = commitAppNote(root, 'fix: improve navigation', 'Release-Note-Zh: [stoka] 修复库存页面切换后筛选条件丢失的问题。')
    const result = resolveReleaseMetadata({ repoRoot: root, revision, includeWorkingTree: false })
    expect(result.apps.stoka.version).toBe('1.0.1')
    expect(result.apps.passauth).toEqual(before.apps.passauth)
    expect(result.history[0]).toMatchObject({ apps: ['stoka'], appSubjects: { stoka: '修复库存页面切换后筛选条件丢失的问题。' } })
    expect(resolveReleaseMetadata({ repoRoot: root, revision, includeWorkingTree: false })).toEqual(result)
    write(root, '.trada-release.json', serializeReleaseMetadata(result))
    expect(loadArchivedReleaseMetadata({ repoRoot: root, expectedRevision: revision })).toEqual(result)
  })
  it('keeps per-App notes separate and preserves the numbered history before adoption', () => {
    const { root } = makeRepo(); const prior = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    enableScopedAppNotes(root)
    write(root, 'frontend/apps/stoka/App.tsx', '库存筛选\n')
    write(root, 'frontend/apps/platform/App.tsx', '账号搜索\n')
    const revision = commitAppNote(root, 'feat: improve workspaces', [
      'Release-Note-Zh: [stoka] 可按仓库筛选库存。',
      'Release-Note-Zh: [passauth] 可按姓名搜索账号。',
    ].join('\n'))
    const result = resolveReleaseMetadata({ repoRoot: root, revision, includeWorkingTree: false })
    expect(result.history[0].appSubjects).toEqual({ stoka: '可按仓库筛选库存。', passauth: '可按姓名搜索账号。' })
    expect(result.history.slice(1)).toEqual(prior.history)
    expect(result.apps.stoka.version).toBe('1.1.0')
    expect(result.apps.passauth.version).toBe('1.1.0')
  })
  it('does not upgrade any App for declared internal maintenance', () => {
    const { root } = makeRepo(); enableScopedAppNotes(root)
    const before = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    write(root, 'backend/apps/stoka/server.ts', 'export const internal = true\n')
    const revision = commitAppNote(root, 'refactor(stoka): simplify storage', 'Release-Internal: [stoka] 整理存储实现，未调整用户功能或界面。')
    const after = resolveReleaseMetadata({ repoRoot: root, revision, includeWorkingTree: false })
    expect(after.apps).toEqual(before.apps)
    expect(after.trada).toEqual(before.trada)
    expect(after.history).toEqual(before.history)
    expect(after.source.commit).toBe(revision)
  })
  it('rejects a global summary or a note about an unrelated App', () => {
    const { root } = makeRepo(); enableScopedAppNotes(root)
    write(root, 'backend/apps/stoka/server.ts', 'export const updated = true\n')
    let revision = commitAppNote(root, 'fix(stoka): repair filter', 'Release-Note-Zh: 修复库存筛选的问题。')
    expect(() => resolveReleaseMetadata({ repoRoot: root, revision, includeWorkingTree: false })).toThrow(/requires App update notes/)
    git(root, 'commit', '--amend', '-m', 'fix(stoka): repair filter', '-m', 'Release-Note-Zh: [passauth] 可按姓名搜索账号。')
    revision = git(root, 'rev-parse', 'HEAD')
    expect(() => resolveReleaseMetadata({ repoRoot: root, revision, includeWorkingTree: false })).toThrow(/no corresponding runtime change/)
  })
  it('inherits separate App notes from merged commits and counts the merge once', () => {
    const { root } = makeRepo(); enableScopedAppNotes(root)
    git(root, 'checkout', '-b', 'feature')
    write(root, 'backend/apps/stoka/server.ts', 'export const updated = true\n')
    commitAppNote(root, 'feat(stoka): add filter', 'Release-Note-Zh: [stoka] 可按仓库筛选库存。')
    git(root, 'checkout', 'main')
    write(root, 'docs/parallel.md', '文档\n'); commit(root, 'docs: parallel change')
    git(root, 'merge', '--no-ff', 'feature', '-m', 'Merge feature')
    const result = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    expect(result.apps.stoka.version).toBe('1.1.0')
    expect(result.apps.passauth.version).toBe('1.0.0')
    expect(result.history[0].appSubjects).toEqual({ stoka: '可按仓库筛选库存。' })
  })
  it('keeps development changes unnumbered until their App release notes are committed', () => {
    const { root } = makeRepo(); enableScopedAppNotes(root)
    const before = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    write(root, 'frontend/apps/stoka/App.tsx', '库存筛选\n')
    const development = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: true })
    expect(development.apps).toEqual(before.apps)
    expect(development.trada).toEqual(before.trada)
    expect(development.source.dirty).toBe(true)
    expect(development.history[0].kind).toBe('development')
  })
  it('keeps inherited notes for other Apps when the merge supplies one App note', () => {
    const { root } = makeRepo(); enableScopedAppNotes(root)
    git(root, 'checkout', '-b', 'feature')
    write(root, 'backend/apps/stoka/server.ts', 'export const updated = true\n')
    write(root, 'frontend/apps/platform/App.tsx', '账号搜索\n')
    commitAppNote(root, 'feat: improve workspaces', 'Release-Note-Zh: [stoka] 可按仓库筛选库存。\nRelease-Note-Zh: [passauth] 可按姓名搜索账号。')
    git(root, 'checkout', 'main')
    write(root, 'docs/parallel.md', '文档\n'); commit(root, 'docs: parallel change')
    git(root, 'merge', '--no-ff', 'feature', '-m', 'Merge feature', '-m', 'Release-Note-Zh: [stoka] 库存列表可选择仓库。\nRelease-Internal: 整理合并记录。')
    const result = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    expect(result.history[0].appSubjects).toEqual({ stoka: '库存列表可选择仓库。', passauth: '可按姓名搜索账号。' })
  })
  it('runs the archived CLI through a symlinked directory and writes the confirmed metadata', () => {
    const { root } = makeRepo()
    const archive = mkdtempSync(join(tmpdir(), 'trada-release-cli-'))
    temporaryDirectories.push(archive)
    const script = 'trada/tooling/scripts/release/resolve-release-metadata.mjs'
    write(archive, script, readFileSync(join(repositoryRoot, script), 'utf8'))
    const alias = join(archive, 'linked-release')
    symlinkSync(join(archive, 'trada/tooling/scripts/release'), alias, 'dir')
    const output = join(archive, 'metadata.json')
    const head = git(root, 'rev-parse', 'HEAD')
    execFileSync(process.execPath, [join(alias, 'resolve-release-metadata.mjs'),
      '--repo-root', root, '--revision', head, '--write', output])
    expect(existsSync(output)).toBe(true)
    expect(JSON.parse(readFileSync(output, 'utf8')).source).toMatchObject({ commit: head, dirty: false })
  })

  it('uses the repository root when executed from the canonical tooling path', () => {
    const { root } = makeRepo()
    const script = 'trada/tooling/scripts/release/resolve-release-metadata.mjs'
    write(root, script, readFileSync(join(repositoryRoot, script), 'utf8'))
    const output = join(root, 'metadata.json')
    const head = git(root, 'rev-parse', 'HEAD')
    execFileSync(process.execPath, [join(root, script), '--revision', head, '--write', output])
    expect(JSON.parse(readFileSync(output, 'utf8')).source).toMatchObject({ commit: head, dirty: false })
  })
  it('routes the root compatibility CLI to the canonical history resolver', () => {
    const { root } = makeRepo({ configuration: LEGACY_RELEASE_CONFIGURATION })
    const output = join(root, 'metadata.json')
    const head = git(root, 'rev-parse', 'HEAD')
    execFileSync(process.execPath, [join(repositoryRoot, 'trada/tooling/scripts/release/resolve-release-metadata.mjs'),
      '--repo-root', root, '--revision', head, '--write', output])
    expect(JSON.parse(readFileSync(output, 'utf8')).source).toMatchObject({ commit: head, dirty: false })
  })
  it('maps shared runtime changes to all Apps but ignores release infrastructure, tests and docs', () => {
    const manifest = JSON.parse(readFileSync(join(repositoryRoot, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
    const policy = JSON.parse(readFileSync(join(repositoryRoot, 'trada/foundation/shared/releaseVersionPolicy.json'), 'utf8'))
    const apps = manifest.apps.filter((app: { runtimeEnabled: boolean }) => app.runtimeEnabled)
    const expected = RUNTIME_ENABLED_APPS.map((app) => app.key)
    for (const path of [
      'trada/design-system/src/shell.tsx',
      'frontend/integrations/feishuIdentity/index.tsx',
      'trada/foundation/shared/src/browserTransport.ts',
      'package-lock.json',
    ]) {
      expect(classifyReleasePaths([path], { apps, policy }), path).toEqual(expected)
    }
    for (const path of ['trada/tooling/scripts/release/resolve-release-metadata.mjs', 'trada/tooling/scripts/ops/deploy-production.sh',
      'trada/tooling/config-presets/release.ts', 'scripts/release/resolve-release-metadata.mjs',
      'scripts/ops/deploy-production.sh', 'tooling/config-presets/release.ts', 'trada/foundation/shared/releaseVersionPolicy.json',
      'trada/foundation/shared/test/releaseVersions.test.ts', 'frontend/apps/richer/README.md',
      'backend/apps/stoka/tests/integration/concurrency.postgres.test.ts',
      'frontend/apps/platform/src/ReleaseVersion.test.tsx', 'trada/design-system/test/shell.test.mjs']) {
      expect(classifyReleasePaths([path], { apps, policy }), path).toEqual([])
    }
  })
  it('classifies app workspaces and shared paths', () => {
    const apps = [{ key: 'passauth', frontend: { workspace: 'frontend/apps/platform' }, backend: { workspace: 'backend/apps/platform' } },
      { key: 'stoka', frontend: { workspace: 'frontend/apps/stoka' }, backend: { workspace: 'backend/apps/stoka' } }]
    const policy = { allAppsPaths: ['trada/foundation/shared/'], appPaths: { stoka: ['packages/stoka-domain/'] } }
    expect(classifyReleasePaths(['backend/apps/stoka/server.ts'], { apps, policy })).toEqual(['stoka'])
    expect(classifyReleasePaths(['trada/foundation/shared/src/value.ts'], { apps, policy })).toEqual(['passauth', 'stoka'])
    expect(classifyReleasePaths(['docs/readme.md'], { apps, policy })).toEqual([])
  })
  it('supports patch, conventional minor, and breaking major', () => {
    expect(inferReleaseBump('fix(stoka): repair import')).toBe('patch'); expect(inferReleaseBump('feat(stoka): add preview')).toBe('minor')
    expect(inferReleaseBump('feat(stoka)!: replace contract')).toBe('major')
    expect(inferReleaseBump('chore: migrate\n\nBREAKING CHANGE: new file format')).toBe('major')
    expect(inferReleaseBump('fix: repair\n\nRelease-Bump: minor')).toBe('minor')
  })
  it('is stable per commit, versions backend-only changes, and numbers the legacy baseline', () => {
    const { root } = makeRepo(); write(root, 'backend/apps/stoka/server.ts', 'export const generation = 1\n')
    const hash = commit(root, 'fix(stoka): update backend only')
    const first = resolveReleaseMetadata({ repoRoot: root, revision: hash, includeWorkingTree: false })
    expect(first).toEqual(resolveReleaseMetadata({ repoRoot: root, revision: hash, includeWorkingTree: false }))
    expect(first.trada.version).toBe('1.0.1'); expect(first.apps.stoka.version).toBe('1.0.1'); expect(first.apps.passauth.version).toBe('1.0.0')
    expect(first.history[0]).toMatchObject({ kind: 'numbered', commit: hash, bump: 'patch' })
    expect(first.history.at(-1)).toMatchObject({ kind: 'numbered', tradaVersion: '1.0.0', appVersions: { stoka: '1.0.0' }, bump: null })
  })
  it('backfills every legacy row with stable platform and affected-App numbers', () => {
    const { root } = makeRepo({ legacyChanges: true })
    const before = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    const legacy = [...before.history].reverse()
    expect(legacy.map((entry) => entry.tradaVersion)).toEqual(['0.0.1', '0.0.2', '0.0.3', '1.0.0'])
    expect(legacy.map((entry) => entry.appVersions)).toEqual([
      { stoka: '0.0.1' }, {}, { passauth: '0.0.1', stoka: '0.0.2' }, { stoka: '1.0.0' },
    ])
    for (const entry of legacy) {
      expect(entry.kind).toBe('numbered')
      expect(entry.bump).toBeNull()
      expect(entry.committedAt).toBe(git(root, 'show', '-s', '--format=%aI', entry.commit!))
      expect(entry.originalSubject).toBe(git(root, 'show', '-s', '--format=%s', entry.commit!))
      expect(entry.subject).toBe('验证版本记录生成。')
      expect(entry.shortCommit).toBe(entry.commit!.slice(0, 8))
      expect(Object.keys(entry.appVersions)).toEqual(entry.apps)
    }
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = 2\n')
    commit(root, 'feat(stoka): later change')
    const after = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    expect(after.history.filter((entry) => entry.bump === null)).toEqual(before.history)
    expect(after.apps.stoka.version).toBe('1.1.0')
    expect(after.apps.passauth.version).toBe('1.0.0')
    expect(after.history.some((entry) => entry.kind === 'unnumbered')).toBe(false)
  })
  it('requires Chinese notes for new English titles and retains the original title', () => {
    const { root } = makeRepo()
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = 3\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'fix(stoka): repair import')
    expect(() => resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })).toThrow(/Release-Note-Zh/)
    git(root, 'commit', '--amend', '-m', 'fix(stoka): repair import', '-m', 'Release-Note-Zh: 修复订单导入错误。')
    const metadata = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    expect(metadata.history[0]).toMatchObject({ subject: '修复订单导入错误。', originalSubject: 'fix(stoka): repair import', bump: 'patch' })
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = 4\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'feat(stoka): 增加同步预览')
    const chinese = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    expect(chinese.history[0]).toMatchObject({ subject: '增加同步预览', bump: 'minor' })
  })
  it('rejects English-only explicit notes and shows local development in Chinese', () => {
    const { root } = makeRepo()
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = 5\n')
    expect(resolveReleaseMetadata({ repoRoot: root }).history[0].subject).toBe('本地开发修改，尚未提交。')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'fix(stoka): 修复导入', '-m', 'Release-Note-Zh: Fix import')
    expect(() => resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })).toThrow(/Release-Note-Zh/)
  })
  it('rejects mostly English notes even when a Chinese character is appended', () => {
    const { root } = makeRepo()
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = 6\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'fix(stoka): repair import（修）')
    expect(() => resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })).toThrow(/Release-Note-Zh/)
    for (const note of ['Fix import 修', 'Fix import 修复']) {
      git(root, 'commit', '--amend', '-m', 'fix(stoka): repair import', '-m', `Release-Note-Zh: ${note}`)
      expect(() => resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })).toThrow(/Release-Note-Zh/)
    }
    git(root, 'commit', '--amend', '-m', 'fix(stoka): repair import', '-m', 'Release-Note-Zh: 修复 Stoka 的 PDF 导出与 API 校验。')
    expect(resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false }).history[0].subject).toBe('修复 Stoka 的 PDF 导出与 API 校验。')
  })
  it('reads policy and manifest from the requested commit in exact-revision mode', () => {
    const { root } = makeRepo(); const hash = git(root, 'rev-parse', 'HEAD')
    const committed = resolveReleaseMetadata({ repoRoot: root, revision: hash, includeWorkingTree: false })
    const policyPath = join(root, 'trada/foundation/shared/releaseVersionPolicy.json')
    const policy = JSON.parse(readFileSync(policyPath, 'utf8'))
    writeFileSync(policyPath, JSON.stringify({ ...policy, baselineVersion: '9.0.0' }), 'utf8')
    expect(resolveReleaseMetadata({ repoRoot: root, revision: hash, includeWorkingTree: false })).toEqual(committed)
  })
  it('preserves legacy revisions and versions the foundation migration normally', () => {
    const { root } = makeRepo({ configuration: LEGACY_RELEASE_CONFIGURATION })
    const independent = enableIndependentVersions(root, LEGACY_RELEASE_CONFIGURATION)
    const beforeMigration = resolveReleaseMetadata({ repoRoot: root, revision: independent, includeWorkingTree: false })
    const migration = migrateReleaseConfiguration(root)

    expect(resolveReleaseMetadata({ repoRoot: root, revision: independent, includeWorkingTree: false })).toEqual(beforeMigration)
    const migrated = resolveReleaseMetadata({ repoRoot: root, revision: migration, includeWorkingTree: false })
    expect(migrated.trada.version).toBe('1.0.1')
    expect(migrated.apps.passauth.version).toBe('1.0.1')
    expect(migrated.apps.stoka.version).toBe('1.0.1')
    expect(migrated.history[0]).toMatchObject({ commit: migration, bump: 'patch', apps: ['passauth', 'stoka'],
      appVersions: { passauth: '1.0.1', stoka: '1.0.1' } })
  })
  it('does not fall back to legacy policy or manifest when the foundation copy is damaged', () => {
    const policyRepo = makeRepo({ configuration: LEGACY_RELEASE_CONFIGURATION })
    write(policyRepo.root, CURRENT_RELEASE_CONFIGURATION.policy, '{')
    const corruptedPolicy = commit(policyRepo.root, 'chore: add corrupted foundation policy')
    expect(() => resolveReleaseMetadata({ repoRoot: policyRepo.root, revision: corruptedPolicy, includeWorkingTree: false }))
      .toThrow(/release version policy .*trada\/foundation\/shared\/releaseVersionPolicy\.json.*invalid JSON/i)

    const manifestRepo = makeRepo({ configuration: LEGACY_RELEASE_CONFIGURATION })
    write(manifestRepo.root, CURRENT_RELEASE_CONFIGURATION.policy,
      readFileSync(join(manifestRepo.root, LEGACY_RELEASE_CONFIGURATION.policy), 'utf8'))
    write(manifestRepo.root, CURRENT_RELEASE_CONFIGURATION.manifest, '{')
    const corruptedManifest = commit(manifestRepo.root, 'chore: add corrupted foundation manifest')
    expect(() => resolveReleaseMetadata({ repoRoot: manifestRepo.root, revision: corruptedManifest, includeWorkingTree: false }))
      .toThrow(/App manifest .*trada\/foundation\/shared\/src\/app-manifest\.json.*invalid JSON/i)
  })
  it('fails closed when neither release configuration layout exists in a revision', () => {
    const { root } = makeRepo({ configuration: LEGACY_RELEASE_CONFIGURATION })
    rmSync(join(root, LEGACY_RELEASE_CONFIGURATION.sharedRoot), { recursive: true, force: true })
    const missing = commit(root, 'chore: remove release configuration')
    expect(() => resolveReleaseMetadata({ repoRoot: root, revision: missing, includeWorkingTree: false }))
      .toThrow(/checked trada\/foundation\/shared\/releaseVersionPolicy\.json and packages\/shared\/releaseVersionPolicy\.json/i)
  })
  it('counts a conflicted branch merge once when its resolved tree reaches the mainline', () => {
    const { root } = makeRepo()
    git(root, 'branch', 'feature')
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = "main"\n')
    const mainFix = commit(root, 'fix(stoka): update mainline')
    const beforeMerge = resolveReleaseMetadata({ repoRoot: root, revision: mainFix, includeWorkingTree: false })
    expect(beforeMerge.apps.stoka.version).toBe('1.0.1')

    git(root, 'checkout', 'feature')
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = "feature-one"\n')
    commit(root, 'feat(stoka): branch change one')
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = "feature-two"\n')
    const branchTip = commit(root, 'fix(stoka): branch change two')
    git(root, 'checkout', 'main')
    expect(() => git(root, 'merge', '--no-ff', 'feature', '-m', "Merge branch 'feature'\n\nRelease-Note-Zh: 合并功能更新。")).toThrow()
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = "resolved"\n')
    git(root, 'add', 'backend/apps/stoka/server.ts')
    git(root, 'commit', '--no-edit')
    const mergeCommit = git(root, 'rev-parse', 'HEAD')

    const afterMerge = resolveReleaseMetadata({ repoRoot: root, revision: mergeCommit, includeWorkingTree: false })
    expect(afterMerge.apps.stoka.version).toBe('1.1.0')
    expect(afterMerge.trada.version).toBe('1.1.0')
    expect(afterMerge.history.filter((entry) => entry.kind === 'numbered' && entry.bump !== null)).toEqual([
      expect.objectContaining({ commit: mergeCommit, bump: 'minor', apps: ['stoka'] }),
      expect.objectContaining({ commit: mainFix, bump: 'patch', appVersions: { stoka: '1.0.1' } }),
    ])
    expect(afterMerge.history.some((entry) => entry.commit === branchTip)).toBe(false)
  })
  it('carries a breaking side-branch bump into one ordinary mainline merge event', () => {
    const { root } = makeRepo()
    git(root, 'checkout', '-b', 'breaking-feature')
    write(root, 'backend/apps/stoka/breaking.ts', 'export const contract = 2\n')
    const branchTip = commit(root, 'feat(stoka)!: replace branch contract')
    git(root, 'checkout', 'main')
    git(root, 'merge', '--no-ff', 'breaking-feature', '-m', "Merge branch 'breaking-feature'\n\nRelease-Note-Zh: 合并接口调整。")
    const mergeCommit = git(root, 'rev-parse', 'HEAD')

    const metadata = resolveReleaseMetadata({ repoRoot: root, revision: mergeCommit, includeWorkingTree: false })
    expect(metadata.trada.version).toBe('2.0.0')
    expect(metadata.apps.stoka.version).toBe('2.0.0')
    expect(metadata.history.filter((entry) => entry.kind === 'numbered' && entry.bump !== null)).toEqual([
      expect.objectContaining({ commit: mergeCommit, bump: 'major', apps: ['stoka'] }),
    ])
    expect(metadata.history.some((entry) => entry.commit === branchTip)).toBe(false)
  })
  it('preserves the historical all-App minor rule before independent versioning is enabled', () => {
    const { root } = makeRepo(); write(root, 'trada/foundation/shared/src/shared.ts', 'export const shared = true\n')
    const metadata = resolveReleaseMetadata({ repoRoot: root, revision: commit(root, 'feat(shared): add metadata'), includeWorkingTree: false })
    expect(metadata.trada.version).toBe('1.1.0'); expect(metadata.apps.passauth.version).toBe('1.1.0'); expect(metadata.apps.stoka.version).toBe('1.1.0')
  })
  it('keeps published history and old revisions unchanged when adopting independent versions', () => {
    const { root } = makeRepo({ legacyChanges: true })
    write(root, 'trada/design-system/src/shell.tsx', 'export const shell = 1\n')
    const publishedCommit = commit(root, 'feat: shared release')
    const published = resolveReleaseMetadata({ repoRoot: root, revision: publishedCommit, includeWorkingTree: false })
    const transition = enableIndependentVersions(root)
    const current = resolveReleaseMetadata({ repoRoot: root, revision: transition, includeWorkingTree: false })
    expect(current.history).toEqual(published.history)
    expect(current.apps).toEqual(published.apps)
    expect(current.trada).toEqual(published.trada)
    expect(resolveReleaseMetadata({ repoRoot: root, revision: publishedCommit, includeWorkingTree: false })).toEqual(published)
  })
  it('does not change App versions or lastChangedCommit for infrastructure and test-only commits', () => {
    const { root } = makeRepo(); enableIndependentVersions(root)
    const before = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    write(root, 'trada/tooling/scripts/release/tool.mjs', 'export const tool = 1\n')
    write(root, 'trada/foundation/shared/test/shared.test.ts', 'export const test = 1\n')
    write(root, 'backend/apps/stoka/server.test.ts', 'export const test = 1\n')
    write(root, 'frontend/apps/platform/README.md', '更新说明\n')
    const after = resolveReleaseMetadata({ repoRoot: root, revision: commit(root, 'feat: release tooling'), includeWorkingTree: false })
    expect(after.apps).toEqual(before.apps)
    expect(after.trada).toEqual(before.trada)
    expect(after.history).toEqual(before.history)
  })
  it('rejects editing or removing a pinned historical classification in later commits and development', () => {
    const { root } = makeRepo({ legacyChanges: true }); const transition = enableIndependentVersions(root)
    const path = join(root, 'trada/foundation/shared/releaseVersionPolicy.json')
    const policy = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify({ ...policy, legacyHistoryPolicyCommit: transition }))
    expect(() => resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: true })).toThrow(/legacy history policy cannot change/)
    const changed = commit(root, 'chore: change history classification')
    expect(() => resolveReleaseMetadata({ repoRoot: root, revision: changed, includeWorkingTree: false })).toThrow(/legacy history policy cannot change/)
    git(root, 'checkout', '--detach', transition)
    delete policy.legacyHistoryPolicyCommit
    writeFileSync(path, JSON.stringify(policy))
    const removed = commit(root, 'chore: remove history classification')
    expect(() => resolveReleaseMetadata({ repoRoot: root, revision: removed, includeWorkingTree: false })).toThrow(/legacy history policy cannot change/)
  })
  it('gives a mixed App feature and shared fix separate bump levels without resetting other Apps', () => {
    const { root } = makeRepo(); enableIndependentVersions(root)
    write(root, 'backend/apps/platform/server.ts', 'export const generation = 1\n')
    commit(root, 'fix(passauth): repair authentication')
    write(root, 'backend/apps/stoka/feature.ts', 'export const feature = 1\n')
    write(root, 'trada/design-system/src/shell.tsx', 'export const shell = 1\n')
    const metadata = resolveReleaseMetadata({ repoRoot: root, revision: commit(root, 'feat(stoka): add order view and fix shared spacing'), includeWorkingTree: false })
    expect(metadata.apps.stoka.version).toBe('1.1.0')
    expect(metadata.apps.passauth.version).toBe('1.0.2')
    expect(metadata.trada.version).toBe('1.1.0')
    write(root, 'backend/apps/stoka/feature.ts', 'export const feature = 2\n')
    const next = resolveReleaseMetadata({ repoRoot: root, revision: commit(root, 'fix(stoka): repair order view'), includeWorkingTree: false })
    expect(next.apps.stoka.version).toBe('1.1.1')
    expect(next.apps.passauth).toEqual(metadata.apps.passauth)
  })
  it('uses shared patches by default, but honors an explicit shared feature or breaking release', () => {
    const { root } = makeRepo(); enableIndependentVersions(root)
    write(root, 'trada/foundation/shared/src/shared.ts', 'export const shared = 1\n')
    const patch = resolveReleaseMetadata({ repoRoot: root, revision: commit(root, 'feat(shared): add helper'), includeWorkingTree: false })
    expect(patch.apps.passauth.version).toBe('1.0.1')
    expect(patch.apps.stoka.version).toBe('1.0.1')
    expect(patch.trada.version).toBe('1.0.1')
    write(root, 'trada/foundation/shared/src/shared.ts', 'export const shared = 2\n')
    const minor = resolveReleaseMetadata({ repoRoot: root, revision: commit(root, 'feat(shared): add shared feature\n\nRelease-Bump: minor'), includeWorkingTree: false })
    expect(minor.apps.passauth.version).toBe('1.1.0')
    expect(minor.apps.stoka.version).toBe('1.1.0')
    write(root, 'trada/foundation/shared/src/shared.ts', 'export const shared = 3\n')
    const major = resolveReleaseMetadata({ repoRoot: root, revision: commit(root, 'feat(shared)!: replace shared contract'), includeWorkingTree: false })
    expect(major.apps.passauth.version).toBe('2.0.0')
    expect(major.apps.stoka.version).toBe('2.0.0')
  })
  it('keeps an App-scoped breaking change local while explicitly declared shared breaking upgrades consumers', () => {
    const { root } = makeRepo(); enableIndependentVersions(root)
    write(root, 'backend/apps/stoka/contract.ts', 'export const contract = 2\n')
    write(root, 'trada/design-system/src/shell.css', '.shell { padding: 12px }\n')
    const local = resolveReleaseMetadata({ repoRoot: root, revision: commit(root, 'feat(stoka)!: replace order contract and fix spacing'), includeWorkingTree: false })
    expect(local.apps.stoka.version).toBe('2.0.0')
    expect(local.apps.passauth.version).toBe('1.0.1')
    write(root, 'trada/foundation/shared/src/shared.ts', 'export const sharedContract = 2\n')
    const shared = resolveReleaseMetadata({ repoRoot: root, revision: commit(root, 'feat(stoka)!: adopt new shared contract\n\nRelease-Bump: major'), includeWorkingTree: false })
    expect(shared.apps.stoka.version).toBe('3.0.0')
    expect(shared.apps.passauth.version).toBe('2.0.0')
  })
  it('inherits Chinese notes from introduced commits when a GitHub-style merge has none', () => {
    const { root } = makeRepo()
    const mainline = git(root, 'rev-parse', 'HEAD')
    git(root, 'checkout', '-b', 'feature')
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = "feature"\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'fix(stoka): repair import', '-m', 'Release-Note-Zh: 修复订单导入错误。')
    const branchTip = git(root, 'rev-parse', 'HEAD')
    git(root, 'checkout', 'main')
    git(root, 'merge', '--no-ff', 'feature', '-m', `Merge ${branchTip} into ${mainline}`)
    const metadata = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    expect(metadata.history[0]).toMatchObject({
      originalSubject: `Merge ${branchTip} into ${mainline}`,
      subject: '修复订单导入错误。',
    })
  })
  it('keeps merge bump evidence local to each App even when another branch change is breaking', () => {
    const { root } = makeRepo(); enableIndependentVersions(root)
    git(root, 'checkout', '-b', 'mixed-feature')
    write(root, 'backend/apps/stoka/breaking.ts', 'export const contract = 2\n')
    commit(root, 'feat(stoka)!: replace order contract')
    write(root, 'backend/apps/platform/server.ts', 'export const generation = 1\n')
    commit(root, 'fix(passauth): repair session state')
    git(root, 'checkout', 'main')
    git(root, 'merge', '--no-ff', 'mixed-feature', '-m', 'feat: merge mixed feature\n\nRelease-Note-Zh: 合并订单与会话更新。')
    const metadata = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    expect(metadata.apps.stoka.version).toBe('2.0.0')
    expect(metadata.apps.passauth.version).toBe('1.0.1')
    expect(metadata.trada.version).toBe('2.0.0')
  })
  it('computes one prospective patch and fingerprint for dirty development changes', () => {
    const { root } = makeRepo(); write(root, 'frontend/apps/stoka/App.tsx', 'export const state = 1\n')
    const first = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: true })
    expect(first.source).toMatchObject({ kind: 'development', dirty: true }); expect(first.source.workingTreeHash).toMatch(/^[0-9a-f]{64}$/)
    expect(first.trada.version).toBe('1.0.1'); expect(first.apps.stoka.version).toBe('1.0.1')
    write(root, 'frontend/apps/stoka/App.tsx', 'export const state = 2\n')
    const second = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: true })
    expect(second.trada.version).toBe('1.0.1'); expect(second.source.workingTreeHash).not.toBe(first.source.workingTreeHash)
  })
  it('loads Gitless metadata only when integrity and revision match', () => {
    const { root } = makeRepo(); const metadata = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
    const archive = mkdtempSync(join(tmpdir(), 'trada-release-archive-test-')); temporaryDirectories.push(archive)
    write(archive, 'trada/foundation/shared/src/app-manifest.json', readFileSync(join(root, 'trada/foundation/shared/src/app-manifest.json'), 'utf8'))
    write(archive, '.trada-release.json', serializeReleaseMetadata(metadata))
    expect(loadArchivedReleaseMetadata({ repoRoot: archive, expectedRevision: metadata.source.commit })).toEqual(metadata)
    const originalPath = process.env.PATH
    try {
      process.env.PATH = ''
      expect(resolveReleaseMetadata({ repoRoot: archive, expectedRevision: metadata.source.commit })).toEqual(metadata)
    } finally {
      process.env.PATH = originalPath
    }
    expect(() => loadArchivedReleaseMetadata({ repoRoot: archive, expectedRevision: '0'.repeat(40) })).toThrow(/does not match/)
    write(archive, '.trada-release.json', serializeReleaseMetadata({ ...metadata, trada: { version: '9.9.9' } }))
    expect(() => loadArchivedReleaseMetadata({ repoRoot: archive })).toThrow(/integrity check failed/)
  })
})

describe('container release preparation', () => {
  it('writes metadata for the exact clean HEAD without changing Git', () => {
    const { root } = makeRepo()
    const head = git(root, 'rev-parse', 'HEAD')
    const statusBefore = git(root, 'status', '--short')
    const prepared = prepareContainerRelease({ repoRoot: root })
    const stored = JSON.parse(readFileSync(join(root, '.trada-release.json'), 'utf8'))

    expect(prepared.outputPath).toBe(join(root, '.trada-release.json'))
    expect(prepared.metadata.source).toMatchObject({ commit: head, dirty: false, kind: 'git' })
    expect(stored).toEqual(prepared.metadata)
    expect(git(root, 'status', '--short')).toBe(statusBefore)
  })

  it('refuses dirty source and removes previously generated metadata', () => {
    const { root } = makeRepo()
    prepareContainerRelease({ repoRoot: root })
    const metadataPath = join(root, '.trada-release.json')
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = "dirty"\n')

    expect(() => prepareContainerRelease({ repoRoot: root })).toThrow(/removed stale \.trada-release\.json/i)
    expect(() => readFileSync(metadataPath, 'utf8')).toThrow()
  })

  it('never deletes an unrecognized user file while refusing dirty source', () => {
    const { root } = makeRepo()
    const metadataPath = join(root, '.trada-release.json')
    writeFileSync(metadataPath, 'user-owned contents\n', 'utf8')
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = "dirty"\n')

    expect(() => prepareContainerRelease({ repoRoot: root })).toThrow(/clean working tree/i)
    expect(readFileSync(metadataPath, 'utf8')).toBe('user-owned contents\n')
  })
})

describe('immutable container release context', () => {
  it('archives the clean HEAD and isolates it from later checkout changes', async () => {
    const { root } = makeRepo()
    const head = git(root, 'rev-parse', 'HEAD')
    const committedSource = readFileSync(join(root, 'backend/apps/stoka/server.ts'), 'utf8')
    let contextPath = ''

    const result = await withContainerReleaseContext({ repoRoot: root, appKey: 'stoka' }, async ({
      context, metadata, dockerfile,
    }) => {
      contextPath = context
      expect(metadata.source).toMatchObject({ commit: head, dirty: false })
      expect(dockerfile).toBe(join(context, 'backend/apps/stoka/Dockerfile'))
      expect(readFileSync(join(context, 'backend/apps/stoka/server.ts'), 'utf8')).toBe(committedSource)
      expect(JSON.parse(readFileSync(join(context, '.trada-release.json'), 'utf8')).source.commit).toBe(head)

      write(root, 'backend/apps/stoka/server.ts', 'export const generation = "changed-during-build"\n')
      expect(readFileSync(join(context, 'backend/apps/stoka/server.ts'), 'utf8')).toBe(committedSource)
      return 'built-from-archive'
    })

    expect(result).toBe('built-from-archive')
    expect(existsSync(contextPath)).toBe(false)
  })

  it('cleans the archived context when the build callback throws', async () => {
    const { root } = makeRepo()
    let contextPath = ''

    await expect(withContainerReleaseContext({ repoRoot: root, appKey: 'stoka' }, async ({ context }) => {
      contextPath = context
      expect(existsSync(context)).toBe(true)
      throw new Error('synthetic build failure')
    })).rejects.toThrow(/synthetic build failure/)

    expect(existsSync(contextPath)).toBe(false)
  })

  it('rejects an initially dirty checkout without invoking the build callback', async () => {
    const { root } = makeRepo()
    write(root, 'backend/apps/stoka/server.ts', 'export const generation = "already-dirty"\n')
    let callbackCalled = false

    await expect(withContainerReleaseContext({ repoRoot: root, appKey: 'stoka' }, async () => {
      callbackCalled = true
    })).rejects.toThrow(/clean working tree/i)

    expect(callbackCalled).toBe(false)
  })

  it('forwards SIGTERM during archive extraction and removes the child and temporary context', async () => {
    const { root } = makeRepo()
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'trada-release-signal-test-'))
    temporaryDirectories.push(fixtureRoot)
    const bin = join(fixtureRoot, 'bin')
    const contextParent = join(fixtureRoot, 'contexts')
    const tarPidPath = join(fixtureRoot, 'tar.pid')
    const tarTerminatedPath = join(fixtureRoot, 'tar-terminated')
    const dockerInvokedPath = join(fixtureRoot, 'docker-invoked')
    mkdirSync(bin)
    mkdirSync(contextParent)
    const fakeTar = join(bin, 'tar')
    const fakeDocker = join(bin, 'docker')
    writeFileSync(fakeTar, `#!/usr/bin/env node
const fs = require('node:fs')
fs.writeFileSync(process.env.TRADA_TEST_TAR_PID, String(process.pid))
process.on('SIGTERM', () => {
  fs.writeFileSync(process.env.TRADA_TEST_TAR_TERMINATED, 'yes')
  process.exit(143)
})
setInterval(() => {}, 1_000)
`, 'utf8')
    writeFileSync(fakeDocker, `#!/usr/bin/env node
require('node:fs').writeFileSync(process.env.TRADA_TEST_DOCKER_INVOKED, 'yes')
process.exit(99)
`, 'utf8')
    chmodSync(fakeTar, 0o755)
    chmodSync(fakeDocker, 0o755)

    const wrapper = spawn(process.execPath, [
      join(repositoryRoot, 'trada/tooling/scripts/release/build-container-release.mjs'),
      '--repo-root', root,
      '--app', 'stoka',
      '--target', 'build',
    ], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        TMPDIR: contextParent,
        TRADA_TEST_TAR_PID: tarPidPath,
        TRADA_TEST_TAR_TERMINATED: tarTerminatedPath,
        TRADA_TEST_DOCKER_INVOKED: dockerInvokedPath,
      },
    })
    const exitPromise = waitForChildExit(wrapper)
    let tarPid: number | null = null
    let stderr = ''
    wrapper.stderr.setEncoding('utf8')
    wrapper.stderr.on('data', (chunk) => { stderr += chunk })

    try {
      await waitUntil(() => existsSync(tarPidPath))
      tarPid = Number(readFileSync(tarPidPath, 'utf8'))
      expect(Number.isInteger(tarPid) && tarPid > 0).toBe(true)
      expect(readdirSync(contextParent).some((entry) => entry.startsWith('trada-container-release-'))).toBe(true)

      expect(wrapper.kill('SIGTERM')).toBe(true)
      const exited = await exitPromise
      expect(exited, stderr).toEqual({ code: 143, signal: null })
      await waitUntil(() => tarPid !== null && !processExists(tarPid))
      expect(existsSync(tarTerminatedPath)).toBe(true)
      expect(readdirSync(contextParent).filter((entry) => entry.startsWith('trada-container-release-'))).toEqual([])
      expect(existsSync(dockerInvokedPath)).toBe(false)
    } finally {
      if (wrapper.exitCode === null && wrapper.signalCode === null) wrapper.kill('SIGKILL')
      if (tarPid !== null && processExists(tarPid)) process.kill(tarPid, 'SIGKILL')
    }
  }, 15_000)
})
