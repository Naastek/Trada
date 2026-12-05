// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import {
  bumpVersion,
  classifyCommitBump,
  classifyReleasePaths,
  loadArchivedReleaseMetadata,
  resolveReleaseMetadata,
  serializeReleaseMetadata,
} from '../../../tooling/scripts/release/resolve-release-metadata.mjs'
import {
  classifyAppReleaseUpdate,
  compareReleaseVersions,
  parseAppReleaseIdentity,
  parseReleaseMetadata,
  probeAppReleaseUpdate,
  resolveAppReleaseMetadataUrl,
} from '../src/releaseVersions.ts'
import { RUNTIME_ENABLED_APPS } from '../src/appManifest.ts'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'trada-identity-')); roots.push(root)
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  const write = (path: string, value: unknown) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), typeof value === 'string' ? value : JSON.stringify(value))
  }
  git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid')
  const apps = RUNTIME_ENABLED_APPS
  write('trada/foundation/shared/src/app-manifest.json', { apps })
  write('frontend/apps/stoka/src/example.ts', 'export const value = 1\n')
  git('add', '.'); git('commit', '-qm', 'chore: initialize identity')
  const baseline = git('rev-parse', 'HEAD')
  write('trada/foundation/shared/releaseVersionPolicy.json', {
    schemaVersion: 1,
    baselineCommit: baseline,
    trada: { version: '1.2.3' },
    apps: Object.fromEntries(apps.map(app => [app.key, { version: '1.0.0', lastChangedCommit: baseline, lastChangedAt: '2026-01-01T00:00:00Z' }])),
    allAppsPaths: ['trada/design-system/'],
    ignoredPaths: ['trada/foundation/shared/releaseVersionPolicy.json', 'trada/tooling/scripts/ops/'],
    sharedPaths: {
      'frontend/integrations/folioCatalog/': ['folio', 'formdesk', 'richer', 'stoka', 'label'],
      'packages/trada-core-db/': ['folio', 'formdesk', 'richer', 'stoka'],
      'packages/document-text/': ['expenses'],
    },
    appPaths: {},
  })
  git('add', '.'); git('commit', '-qm', 'chore: pin version identity')
  return { root, git, write }
}

it('evolves semantic versions by commit type (feat -> minor with patch reset, fix/perf/refactor -> patch, breaking -> major)', () => {
  const { root, git, write } = fixture()
  write('frontend/apps/stoka/src/example.ts', 'export const value = 2\n')
  git('add', '.'); git('commit', '-qm', 'fix(stoka): fix rounding')
  let identity = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
  expect(identity.trada.version).toBe('1.2.4')
  expect(identity.apps.stoka.version).toBe('1.0.1')
  expect(identity.apps.seal.version).toBe('1.0.0')

  write('frontend/apps/stoka/src/example.ts', 'export const value = 3\n')
  git('add', '.'); git('commit', '-qm', 'feat(stoka): add batch import')
  identity = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
  expect(identity.trada.version).toBe('1.3.0')
  expect(identity.apps.stoka.version).toBe('1.1.0')
  expect(identity.apps.seal.version).toBe('1.0.0')

  write('frontend/apps/stoka/src/example.ts', 'export const value = 4\n')
  git('add', '.'); git('commit', '-qm', 'perf(stoka): memoize table rows')
  identity = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
  expect(identity.trada.version).toBe('1.3.1')
  expect(identity.apps.stoka.version).toBe('1.1.1')

  write('frontend/apps/stoka/src/example.ts', 'export const value = 5\n')
  git('add', '.'); git('commit', '-qm', 'feat(stoka)!: replace legacy api')
  identity = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
  expect(identity.trada.version).toBe('2.0.0')
  expect(identity.apps.stoka.version).toBe('2.0.0')
  expect(identity.apps.seal.version).toBe('1.0.0')
  expect(identity).not.toHaveProperty('history')
  expect(parseReleaseMetadata(identity).source.commit).toBe(identity.source.commit)
})

it('uses the highest bump level across merged branch commits and ignores docs, tests and ops scripts', () => {
  const { root, git, write } = fixture()
  write('docs/notes.md', '# notes\n')
  write('frontend/apps/stoka/src/example.test.ts', 'export {}\n')
  write('trada/tooling/scripts/ops/check.mjs', 'console.log(1)\n')
  git('add', '.'); git('commit', '-qm', 'feat(ops): update docs, tests and ops')
  let identity = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
  expect(identity.trada.version).toBe('1.2.3')
  expect(identity.apps.stoka.version).toBe('1.0.0')

  const mainBranch = git('rev-parse', '--abbrev-ref', 'HEAD')
  git('checkout', '-qb', 'feature/stoka-upgrade')
  write('frontend/apps/stoka/src/example.ts', 'export const value = 10\n')
  git('add', '.'); git('commit', '-qm', 'feat(stoka): upgrade layout')
  write('frontend/apps/stoka/src/example.ts', 'export const value = 11\n')
  git('add', '.'); git('commit', '-qm', 'fix(stoka): adjust spacing')
  git('checkout', '-q', mainBranch)
  git('merge', '--no-ff', '-q', '-m', 'Merge feature/stoka-upgrade into main', 'feature/stoka-upgrade')

  identity = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
  expect(identity.trada.version).toBe('1.3.0')
  expect(identity.apps.stoka.version).toBe('1.1.0')
  expect(identity.apps.calculator.version).toBe('1.0.0')
})

it('links shared modules only to their actual consumer apps without bumping unrelated apps', () => {
  const { root, git, write } = fixture()
  write('frontend/integrations/folioCatalog/Editor.tsx', 'export const Editor = () => null\n')
  git('add', '.'); git('commit', '-qm', 'feat(folio): add shared entity editor')
  const identity = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
  expect(identity.trada.version).toBe('1.3.0')
  for (const consumer of ['folio', 'formdesk', 'richer', 'stoka', 'label'] as const) {
    expect(identity.apps[consumer].version).toBe('1.1.0')
  }
  for (const unrelated of ['passauth', 'seal', 'expenses', 'calculator'] as const) {
    expect(identity.apps[unrelated].version).toBe('1.0.0')
  }
})

it('keeps committed versions while fingerprinting local modifications', () => {
  const { root, write } = fixture()
  const before = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
  write('frontend/apps/stoka/src/example.ts', 'export const value = 3\n')
  const dirty = resolveReleaseMetadata({ repoRoot: root })
  expect(dirty.source.dirty).toBe(true)
  expect(dirty.source.workingTreeHash).toMatch(/^[a-f0-9]{64}$/)
  expect(dirty.apps).toEqual(before.apps)
})

it('ignores .ai-memory/ changes in working tree dirty checks while still catching real and lookalike paths', () => {
  const { root, git, write } = fixture()
  write('.ai-memory/roles/Builder-Neon.md', '# initial\n')
  git('add', '.ai-memory/roles/Builder-Neon.md')
  git('commit', '-qm', 'chore: add tracked memory fixture')

  // Modifying tracked .ai-memory/ or adding untracked .ai-memory/ files must stay clean
  write('.ai-memory/roles/Builder-Neon.md', '# updated\n')
  write('.ai-memory/roles/NewAgent.md', '# untracked\n')
  const withMemoryOnly = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: true })
  expect(withMemoryOnly.source.dirty).toBe(false)
  expect(withMemoryOnly.source.kind).toBe('git')
  expect(withMemoryOnly.source.workingTreeHash).toBeNull()

  // Lookalike prefix outside .ai-memory/ must still mark dirty
  write('.ai-memory-extra/config.json', '{"x":1}\n')
  const withLookalike = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: true })
  expect(withLookalike.source.dirty).toBe(true)
  expect(withLookalike.source.kind).toBe('development')
  rmSync(join(root, '.ai-memory-extra'), { recursive: true, force: true })

  // Nested .ai-memory/ under an app workspace must still mark dirty
  write('frontend/apps/stoka/.ai-memory/note.md', '# nested\n')
  const withNested = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: true })
  expect(withNested.source.dirty).toBe(true)
  rmSync(join(root, 'frontend/apps/stoka/.ai-memory'), { recursive: true, force: true })

  // Real code change alongside .ai-memory/ must mark dirty with a hash independent of .ai-memory/ edits
  write('frontend/apps/stoka/src/example.ts', 'export const value = 99\n')
  const dirtyA = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: true })
  expect(dirtyA.source.dirty).toBe(true)
  write('.ai-memory/roles/Builder-Neon.md', '# changed again\n')
  const dirtyB = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: true })
  expect(dirtyB.source.dirty).toBe(true)
  expect(dirtyB.source.workingTreeHash).toBe(dirtyA.source.workingTreeHash)
})

it('verifies archived identity and rejects wrong commits and corruption', () => {
  const { root, write } = fixture()
  const identity = resolveReleaseMetadata({ repoRoot: root, includeWorkingTree: false })
  write('.trada-release.json', serializeReleaseMetadata(identity))
  expect(loadArchivedReleaseMetadata({ repoRoot: root, expectedRevision: identity.source.commit })).toEqual(identity)
  const archive = mkdtempSync(join(tmpdir(), 'trada-archive-')); roots.push(archive)
  mkdirSync(join(archive, 'trada/foundation/shared/src'), { recursive: true })
  writeFileSync(join(archive, 'trada/foundation/shared/src/app-manifest.json'), JSON.stringify({ apps: RUNTIME_ENABLED_APPS }))
  writeFileSync(join(archive, '.trada-release.json'), serializeReleaseMetadata(identity))
  expect(resolveReleaseMetadata({ repoRoot: archive, expectedRevision: identity.source.commit })).toEqual(identity)
  expect(() => loadArchivedReleaseMetadata({ repoRoot: root, expectedRevision: 'a'.repeat(40) })).toThrow(/does not match/)
  write('.trada-release.json', { ...identity, trada: { version: '9.9.9' } })
  expect(() => loadArchivedReleaseMetadata({ repoRoot: root })).toThrow(/integrity/)
})

it('classifies commit bump levels, bumps versions, and matches repo shared policy consumers', () => {
  expect(classifyCommitBump(['fix(ui): align icon'])).toBe('patch')
  expect(classifyCommitBump(['feat(folio): add tab', 'fix(folio): typo'])).toBe('minor')
  expect(classifyCommitBump(['refactor: drop v1\n\nBREAKING CHANGE: removed endpoint'])).toBe('major')
  expect(bumpVersion('1.11.4', 'minor')).toBe('1.12.0')
  expect(bumpVersion('1.12.0', 'patch')).toBe('1.12.1')
  expect(bumpVersion('1.12.1', 'major')).toBe('2.0.0')

  const repoPolicy = JSON.parse(readFileSync(join(REPO_ROOT, 'trada/foundation/shared/releaseVersionPolicy.json'), 'utf8'))
  expect(classifyReleasePaths(['frontend/integrations/folioCatalog/Modal.tsx'], { apps: RUNTIME_ENABLED_APPS, policy: repoPolicy }))
    .toEqual(['formdesk', 'stoka', 'seal', 'richer', 'folio', 'label', 'pacta'])
  expect(classifyReleasePaths(['packages/trada-core-db/src/schema.ts'], { apps: RUNTIME_ENABLED_APPS, policy: repoPolicy }))
    .toEqual(['formdesk', 'stoka', 'seal', 'richer', 'folio', 'pacta'])
  expect(classifyReleasePaths(['packages/document-text/src/ocr.ts'], { apps: RUNTIME_ENABLED_APPS, policy: repoPolicy }))
    .toEqual(['expenses'])
  expect(classifyReleasePaths(['trada/foundation/shared/releaseVersionPolicy.json', 'docs/development.md'], { apps: RUNTIME_ENABLED_APPS, policy: repoPolicy }))
    .toEqual([])
})

it('compares semantic version identities numerically', () => {
  expect(compareReleaseVersions('1.2.9', '1.2.10')).toBe(-1)
  expect(compareReleaseVersions('2.0.0', '1.9.9')).toBe(1)
})

it('parses public app release identity, ignores mismatched apps or invalid payloads, and classifies feature vs patch updates', () => {
  const commitA = 'a'.repeat(40)
  const commitB = 'b'.repeat(40)
  const remoteIdentity = parseAppReleaseIdentity({
    schemaVersion: 1,
    source: {
      kind: 'git',
      commit: commitB,
      shortCommit: commitB.slice(0, 8),
      committedAt: '2026-11-26T10:00:00Z',
      dirty: false,
      workingTreeHash: null,
    },
    trada: { version: '1.50.0' },
    app: {
      key: 'stoka',
      version: '1.3.0',
      lastChangedCommit: commitB,
      lastChangedAt: '2026-11-26T10:00:00Z',
    },
  }, 'stoka')

  expect(remoteIdentity).not.toBeNull()
  expect(parseAppReleaseIdentity({ ...remoteIdentity, app: { ...remoteIdentity!.app, key: 'expenses' } }, 'stoka')).toBeNull()
  expect(parseAppReleaseIdentity('<html>fallback</html>', 'stoka')).toBeNull()

  expect(classifyAppReleaseUpdate(
    { appKey: 'stoka', version: '1.2.4', lastChangedCommit: commitA, sourceDirty: false, sourceKind: 'git' },
    remoteIdentity!,
  )).toEqual({
    appKey: 'stoka',
    currentVersion: '1.2.4',
    nextVersion: '1.3.0',
    updateKind: 'feature',
    nextCommit: commitB,
    sourceCommit: commitB,
  })

  const patchRemote = parseAppReleaseIdentity({
    ...remoteIdentity!,
    app: { ...remoteIdentity!.app, version: '1.2.5' },
  }, 'stoka')!
  expect(classifyAppReleaseUpdate(
    { appKey: 'stoka', version: '1.2.4', lastChangedCommit: commitA, sourceDirty: false, sourceKind: 'git' },
    patchRemote,
  )?.updateKind).toBe('patch')

  // Unchanged app version & unchanged lastChangedCommit must not trigger when only another app changed source.commit.
  const unchangedApp = parseAppReleaseIdentity({
    ...remoteIdentity!,
    app: { ...remoteIdentity!.app, version: '1.2.4', lastChangedCommit: commitA },
  }, 'stoka')!
  expect(classifyAppReleaseUpdate(
    { appKey: 'stoka', version: '1.2.4', lastChangedCommit: commitA, sourceDirty: false, sourceKind: 'git' },
    unchangedApp,
  )).toBeNull()
})

it('resolves release-metadata.json URL across /trada/<app>/ and standalone origins and probes safely', async () => {
  expect(resolveAppReleaseMetadataUrl('stoka', '/trada/stoka/')).toBe('/trada/stoka/release-metadata.json')
  expect(resolveAppReleaseMetadataUrl('passauth', '/trada/account-center')).toBe('/trada/passauth/release-metadata.json')
  expect(resolveAppReleaseMetadataUrl('stoka', '/workbench/deep-link')).toBe('/release-metadata.json')

  const commitA = 'a'.repeat(40)
  const commitB = 'b'.repeat(40)
  const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = []
  const update = await probeAppReleaseUpdate({
    appKey: 'folio',
    currentVersion: '1.1.0',
    lastChangedCommit: commitA,
    sourceDirty: false,
    sourceKind: 'git',
    pathname: '/trada/folio/',
    fetchImpl: async (input, init) => {
      calls.push({ input, init })
      return new Response(JSON.stringify({
        schemaVersion: 1,
        source: { kind: 'git', commit: commitB, shortCommit: commitB.slice(0, 8), committedAt: '2026-11-26T10:00:00Z', dirty: false, workingTreeHash: null },
        trada: { version: '1.50.0' },
        app: { key: 'folio', version: '1.1.1', lastChangedCommit: commitB, lastChangedAt: '2026-11-26T10:00:00Z' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    },
  })

  expect(calls[0]?.input).toBe('/trada/folio/release-metadata.json')
  expect(calls[0]?.init?.cache).toBe('no-store')
  expect(update?.updateKind).toBe('patch')
  expect(update?.nextVersion).toBe('1.1.1')

  const nonJson = await probeAppReleaseUpdate({
    appKey: 'folio',
    currentVersion: '1.1.0',
    pathname: '/trada/folio/',
    fetchImpl: async () => new Response('<!doctype html>', { status: 200 }),
  })
  expect(nonJson).toBeNull()
})
