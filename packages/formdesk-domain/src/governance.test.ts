import { execFile } from 'node:child_process'
import { lstat, mkdtemp, mkdir, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

const packageName = '@trada/formdesk-domain'
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(packageRoot, '../..')
const allowedConsumerManifests = new Set([
  'backend/apps/formdesk/package.json',
  'frontend/apps/formdesk/package.json',
])
const allowedConsumerSourceRoots = [
  'backend/apps/formdesk/',
  'frontend/apps/formdesk/',
  'packages/formdesk-domain/',
]
// Guard declarations contain the package name as policy data, not runtime imports.
const governanceEvidenceFiles = new Set([
  'trada/tooling/scripts/check-boundaries.mjs',
  'trada/tooling/scripts/check-boundaries.test.mjs',
])
const ignoredDirectories = new Set([
  '.git',
  '.codex-local',
  '.private',
  'coverage',
  'dist',
  'dist-server',
  'node_modules',
])
const sourceExtensions = new Set(['.cjs', '.js', '.jsx', '.mjs', '.ts', '.tsx'])
const execFileAsync = promisify(execFile)

type PackageManifest = {
  name?: string
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  trada?: {
    ownerApp?: string
    allowedConsumers?: string[]
  }
}

function normalizeRelativePath(value: string): string {
  return value.split(path.sep).join('/')
}

async function readManifest(relativePath: string): Promise<PackageManifest> {
  return JSON.parse(await readFile(path.join(repoRoot, relativePath), 'utf8')) as PackageManifest
}

async function collectFiles(directory: string, files: string[] = []): Promise<string[]> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue

    const absolutePath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      await collectFiles(absolutePath, files)
    } else {
      files.push(absolutePath)
    }
  }

  return files
}

async function gitCandidateFiles(root: string): Promise<string[]> {
  // The repo-wide ownership guard checks actual source candidates, including
  // untracked work and tracked files that match a later ignore rule. Physical
  // traversal would also visit ignored output trees and dangling symlinks.
  const { stdout } = await execFileAsync('git', [
    '-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--',
  ], { maxBuffer: 16 * 1024 * 1024 })
  const files: string[] = []
  for (const relativePath of stdout.split('\0').filter(Boolean)) {
    const absolutePath = path.join(root, relativePath)
    try {
      await lstat(absolutePath)
      files.push(absolutePath)
    } catch (error) {
      // The Git index retains a normally deleted file until staged. lstat
      // observes the link itself, so a dangling source symlink still reaches
      // readFile and fails instead of being silently omitted.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return files
}

function dependencySections(manifest: PackageManifest): Record<string, string>[] {
  return [
    manifest.dependencies ?? {},
    manifest.devDependencies ?? {},
    manifest.optionalDependencies ?? {},
    manifest.peerDependencies ?? {},
  ]
}

async function invalidConsumers(root: string): Promise<{ manifests: string[]; sources: string[] }> {
  const manifests: string[] = []
  const sources: string[] = []

  for (const absolutePath of await gitCandidateFiles(root)) {
    const relativePath = normalizeRelativePath(path.relative(root, absolutePath))

    if (path.basename(absolutePath) === 'package.json') {
      const manifest = JSON.parse(await readFile(absolutePath, 'utf8')) as PackageManifest
      const dependsOnDomain = dependencySections(manifest).some((dependencies) => packageName in dependencies)

      if (dependsOnDomain && !allowedConsumerManifests.has(relativePath)) manifests.push(relativePath)
    }

    if (!sourceExtensions.has(path.extname(absolutePath))) continue
    const source = await readFile(absolutePath, 'utf8')
    if (!source.includes(packageName) || governanceEvidenceFiles.has(relativePath)) continue
    if (!allowedConsumerSourceRoots.some((allowedRoot) => relativePath.startsWith(allowedRoot))) {
      sources.push(relativePath)
    }
  }

  return { manifests: manifests.sort(), sources: sources.sort() }
}

describe('FormDesk domain ownership', () => {
  it('declares FormDesk ownership and only allows the two FormDesk adapters to depend on it', async () => {
    const packageManifest = await readManifest('packages/formdesk-domain/package.json')

    expect(packageManifest.trada).toEqual({
      ownerApp: 'formdesk',
      allowedConsumers: [...allowedConsumerManifests].sort(),
    })

    const consumers = await invalidConsumers(repoRoot)
    expect(consumers.manifests).toEqual([])
    expect(consumers.sources).toEqual([])
  })

  it('scans untracked and tracked-ignored consumers without visiting ignored output links', async () => {
    const fixture = await mkdtemp(path.join(tmpdir(), 'trada-domain-governance-'))
    try {
      await execFileAsync('git', ['-C', fixture, 'init', '-q'])
      await writeFile(path.join(fixture, '.gitignore'), 'output/\nlegacy/\n')
      await mkdir(path.join(fixture, 'output'), { recursive: true })
      await symlink('missing-package.json', path.join(fixture, 'output', 'package.json'))
      await mkdir(path.join(fixture, 'new-app', 'src'), { recursive: true })
      await writeFile(path.join(fixture, 'new-app', 'src', 'consumer.ts'), `import '${packageName}/intake'\n`)
      await mkdir(path.join(fixture, 'legacy'), { recursive: true })
      await writeFile(path.join(fixture, 'legacy', 'package.json'), JSON.stringify({ dependencies: { [packageName]: 'file:../packages/formdesk-domain' } }))
      await execFileAsync('git', ['-C', fixture, 'add', '-f', 'legacy/package.json'])
      await writeFile(path.join(fixture, 'deleted.ts'), `import '${packageName}/intake'\n`)
      await execFileAsync('git', ['-C', fixture, 'add', 'deleted.ts'])
      await unlink(path.join(fixture, 'deleted.ts'))

      const candidates = (await gitCandidateFiles(fixture)).map((file) => normalizeRelativePath(path.relative(fixture, file)))
      expect(candidates).not.toContain('output/package.json')
      expect(candidates).not.toContain('deleted.ts')
      expect(candidates).toContain('new-app/src/consumer.ts')
      expect(candidates).toContain('legacy/package.json')
      expect(await invalidConsumers(fixture)).toEqual({
        manifests: ['legacy/package.json'],
        sources: ['new-app/src/consumer.ts'],
      })
      await symlink('missing.ts', path.join(fixture, 'broken.ts'))
      await expect(invalidConsumers(fixture)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(fixture, { recursive: true, force: true })
    }
  })

  it('keeps runtime source pure and dependency-free', async () => {
    const packageManifest = await readManifest('packages/formdesk-domain/package.json')
    expect(packageManifest.dependencies ?? {}).toEqual({})

    const runtimeFiles = (await collectFiles(path.join(packageRoot, 'src')))
      .filter((file) => sourceExtensions.has(path.extname(file)) && !file.endsWith('.test.ts'))

    for (const runtimeFile of runtimeFiles) {
      const source = await readFile(runtimeFile, 'utf8')
      const externalImports = Array.from(source.matchAll(/(?:from\s+|import\s*\()(['"])([^'"]+)\1/g))
        .map((match) => match[2])
        .filter((specifier) => !specifier.startsWith('.'))
      expect(externalImports, normalizeRelativePath(path.relative(repoRoot, runtimeFile))).toEqual([])
    }
  })

  it('uses one root-owned compiler watcher for FormDesk development', async () => {
    const rootManifest = await readManifest('package.json')
    const domainManifest = await readManifest('packages/formdesk-domain/package.json')
    const frontendManifest = await readManifest('frontend/apps/formdesk/package.json')
    const backendManifest = await readManifest('backend/apps/formdesk/package.json')
    const rootDev = rootManifest.scripts?.['dev:formdesk'] ?? ''
    const rootDesignDev = rootManifest.scripts?.['dev:design:formdesk'] ?? ''

    expect(domainManifest.scripts?.dev).toMatch(/tsc .*--watch/)
    expect(rootDev.match(/packages\/formdesk-domain run build/g) ?? []).toHaveLength(1)
    expect(rootDev.match(/packages\/formdesk-domain run dev/g) ?? []).toHaveLength(1)
    expect(rootDesignDev.match(/packages\/formdesk-domain run build/g) ?? []).toHaveLength(1)
    expect(rootDesignDev.match(/packages\/formdesk-domain run dev/g) ?? []).toHaveLength(1)
    expect(frontendManifest.scripts?.dev).not.toContain('packages/formdesk-domain')
    expect(backendManifest.scripts?.dev).not.toContain('packages/formdesk-domain')
  })

  it('includes the domain lifecycle in root build, lint, and test verification', async () => {
    const rootManifest = await readManifest('package.json')
    const scripts = rootManifest.scripts ?? {}

    expect(scripts['build:packages']).toContain('packages/formdesk-domain run build')
    expect(scripts['lint:packages']).toContain('packages/formdesk-domain run lint')
    expect(scripts['test:formdesk-domain']).toContain('packages/formdesk-domain run test:run')
    expect(scripts['test:packages']).toContain('npm run test:packages:prepared')
    expect(scripts['test:packages:prepared']).toContain('packages/formdesk-domain run test:run')
    expect(scripts['test:ops']).toContain('npm run test:packages')
    expect(scripts['verify:architecture']).toContain('npm run test:packages')
  })
})
