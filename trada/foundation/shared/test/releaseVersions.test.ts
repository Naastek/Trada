// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveReleaseMetadata, loadArchivedReleaseMetadata, serializeReleaseMetadata } from '../../../tooling/scripts/release/resolve-release-metadata.mjs'
import { compareReleaseVersions, parseReleaseMetadata } from '../src/releaseVersions.ts'
import { RUNTIME_ENABLED_APPS } from '../src/appManifest.ts'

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
  write('trada/foundation/shared/releaseVersionPolicy.json', { baselineCommit: baseline, trada: { version: '1.2.3' },
    apps: Object.fromEntries(apps.map(app => [app.key, { version: '1.0.0', lastChangedCommit: baseline, lastChangedAt: '2026-01-01T00:00:00Z' }])),
    allAppsPaths: ['trada/design-system/'], ignoredPaths: [], appPaths: {} })
  git('add', '.'); git('commit', '-qm', 'chore: pin version identity')
  return { root, git, write }
}
it('generates deterministic identity without reading or requiring commit descriptions', () => {
  const { root, git, write } = fixture()
  write('frontend/apps/stoka/src/example.ts', 'export const value = 2\n')
  git('add', '.'); git('commit', '-qm', 'fix: change value')
  const options = { repoRoot: root, includeWorkingTree: false }
  const identity = resolveReleaseMetadata(options)
  expect(resolveReleaseMetadata(options)).toEqual(identity)
  expect(identity.source.commit).toBe(git('rev-parse', 'HEAD'))
  expect(identity.apps.stoka.version).toBe('1.0.1')
  expect(identity.apps.seal.version).toBe('1.0.0')
  expect(identity).not.toHaveProperty('history')
  expect(parseReleaseMetadata(identity).source.commit).toBe(identity.source.commit)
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
it('compares semantic version identities numerically', () => {
  expect(compareReleaseVersions('1.2.9', '1.2.10')).toBe(-1)
  expect(compareReleaseVersions('2.0.0', '1.9.9')).toBe(1)
})
