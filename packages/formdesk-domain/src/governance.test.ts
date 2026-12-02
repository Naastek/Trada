import { createHash } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { lstat, mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

type ArchiveInventory = { schemaVersion: number; commit: string; nginxHash: string; files: Record<string, string> }
function createInventory(sourceRoot: string, commit: string, nginxPath: string): ArchiveInventory {
  const lsTree = execFileSync('git', ['-C', sourceRoot, 'ls-tree', '-r', '-z', commit], { encoding: 'utf8' })
  const files: Record<string, string> = {}
  for (const entry of lsTree.split('\0').filter(Boolean)) {
    const [meta, filePath] = entry.split('\t')
    const [mode, , hash] = meta.split(' ')
    files[filePath] = `${mode}:${hash}`
  }
  const nginxHash = 'sha256:' + createHash('sha256').update(execFileSync('cat', [nginxPath])).digest('hex')
  return { schemaVersion: 1, commit, nginxHash, files }
}
function validateInventory(inventory: ArchiveInventory): ArchiveInventory {
  const entries = Object.entries(inventory.files ?? {})
  if (entries.length === 0) throw new Error('Archive inventory must not be empty')
  for (const [filePath] of entries) {
    if (filePath.startsWith('/') || filePath.split('/').includes('..')) {
      throw new Error(`Archive inventory path must be a safe repository-relative path: ${filePath}`)
    }
  }
  return inventory
}

const packageName = '@trada/formdesk-domain'
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(packageRoot, '../..')
const allowedConsumerManifests = new Set([
  'backend/apps/formdesk/package.json',
  'backend/apps/pacta/package.json',
  'frontend/apps/formdesk/package.json',
  'frontend/apps/pacta/package.json',
  'packages/logistics-pdf-renderer/package.json',
])
const allowedConsumerSourceRoots = [
  'backend/apps/formdesk/',
  'backend/apps/pacta/',
  'frontend/apps/formdesk/',
  'frontend/apps/pacta/',
  'frontend/integrations/logisticsDocumentPreview/',
  'frontend/integrations/logisticsDraftWorkbench/',
  'packages/formdesk-domain/',
  'packages/logistics-pdf-renderer/',
]
// Guard declarations contain the package name as policy data, not runtime imports.
const governanceEvidenceFiles = new Set([
  'trada/tooling/scripts/check-boundaries.mjs',
  'trada/tooling/scripts/check-boundaries.test.mjs',
  'trada/tooling/scripts/path-ownership.mjs',
  'trada/tooling/scripts/path-ownership.test.mjs',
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
  let hasGitMetadata = false
  try {
    await lstat(path.join(root, '.git'))
    hasGitMetadata = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  // Formal releases are git archives. Their source inventory is generated from
  // the confirmed Git tree, so it retains tracked files even under ignored paths.
  if (!hasGitMetadata) return archiveCandidateFiles(root)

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

async function archiveCandidateFiles(root: string): Promise<string[]> {
  for (const name of ['.trada-source.json', '.trada-release.json']) {
    if (!(await lstat(path.join(root, name))).isFile()) throw new Error(`${name} must be a regular file`)
  }
  const inventory = validateInventory(JSON.parse(await readFile(path.join(root, '.trada-source.json'), 'utf8')))
  const release = JSON.parse(await readFile(path.join(root, '.trada-release.json'), 'utf8')) as { source?: { commit?: string } }
  if (release.source?.commit !== inventory.commit) throw new Error('Release source commit does not match the archive inventory')

  const canonicalRoot = await realpath(root)
  const files: string[] = []
  for (const relativePath of Object.keys(inventory.files)) {
    const absolutePath = path.join(root, relativePath)
    // This guard owns manifests and source. The production transport deliberately
    // removes non-source files such as .env.example from the full Git inventory.
    if (path.basename(absolutePath) !== 'package.json' && !sourceExtensions.has(path.extname(absolutePath))) continue
    await lstat(absolutePath) // A missing source is corruption, not an unstaged deletion.
    const target = await realpath(absolutePath)
    const relativeTarget = path.relative(canonicalRoot, target)
    if (path.isAbsolute(relativeTarget) || relativeTarget === '..' || relativeTarget.startsWith(`..${path.sep}`)) {
      throw new Error(`Source file resolves outside the release archive: ${relativePath}`)
    }
    if (!(await stat(absolutePath)).isFile()) throw new Error(`Source is not a regular file: ${relativePath}`)
    files.push(absolutePath)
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

  it('checks the confirmed source inventory in a real release archive without Git metadata', async () => {
    const fixture = await mkdtemp(path.join(tmpdir(), 'trada-domain-archive-'))
    const sourceRoot = path.join(fixture, 'source')
    const archiveRoot = path.join(fixture, 'archive')
    try {
      await mkdir(sourceRoot)
      await mkdir(archiveRoot)
      await execFileAsync('git', ['-C', sourceRoot, 'init', '-q'])
      await writeFile(path.join(sourceRoot, '.gitignore'), 'legacy/\n')
      await writeFile(path.join(sourceRoot, '.env.example'), 'FIXTURE_ONLY=example\n')
      await writeFile(path.join(sourceRoot, 'nginx.conf'), '# isolated archive fixture\n')
      await mkdir(path.join(sourceRoot, 'legacy'))
      await writeFile(path.join(sourceRoot, 'legacy', 'package.json'), JSON.stringify({ dependencies: { [packageName]: '*' } }))
      await writeFile(path.join(sourceRoot, 'consumer.ts'), `import '${packageName}/intake'\n`)
      await execFileAsync('git', ['-C', sourceRoot, 'add', '-f', '.'])
      await execFileAsync('git', ['-C', sourceRoot, '-c', 'user.name=Archive Fixture', '-c', 'user.email=archive@example.invalid', 'commit', '-qm', 'Create archive fixture'])
      const { stdout } = await execFileAsync('git', ['-C', sourceRoot, 'rev-parse', 'HEAD'])
      const commit = stdout.trim()
      const inventory = createInventory(sourceRoot, commit, path.join(sourceRoot, 'nginx.conf'))
      const archivePath = path.join(fixture, 'source.tar')
      await execFileAsync('git', ['-C', sourceRoot, 'archive', '--format=tar', `--output=${archivePath}`, commit])
      await execFileAsync('tar', ['-xf', archivePath, '-C', archiveRoot])
      // The production transport removes environment files after git archive.
      await unlink(path.join(archiveRoot, '.env.example'))
      const inventoryPath = path.join(archiveRoot, '.trada-source.json')
      const releasePath = path.join(archiveRoot, '.trada-release.json')
      await writeFile(inventoryPath, JSON.stringify(inventory))
      await writeFile(releasePath, JSON.stringify({ source: { commit } }))

      await expect(lstat(path.join(archiveRoot, '.git'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await invalidConsumers(archiveRoot)).toEqual({ manifests: ['legacy/package.json'], sources: ['consumer.ts'] })

      await writeFile(releasePath, JSON.stringify({ source: { commit: '0'.repeat(40) } }))
      await expect(invalidConsumers(archiveRoot)).rejects.toThrow('source commit')
      await writeFile(releasePath, JSON.stringify({ source: { commit } }))
      await writeFile(inventoryPath, JSON.stringify({ ...inventory, files: { ...inventory.files, '../outside.ts': `100644:${'0'.repeat(40)}` } }))
      await expect(invalidConsumers(archiveRoot)).rejects.toThrow('safe repository-relative path')
      await writeFile(inventoryPath, JSON.stringify({ ...inventory, files: {} }))
      await expect(invalidConsumers(archiveRoot)).rejects.toThrow('must not be empty')
      await writeFile(inventoryPath, JSON.stringify(inventory))
      const manifestPath = path.join(archiveRoot, 'legacy', 'package.json')
      const manifestContents = await readFile(manifestPath)
      await unlink(manifestPath)
      await expect(invalidConsumers(archiveRoot)).rejects.toMatchObject({ code: 'ENOENT' })
      await writeFile(manifestPath, manifestContents)
      await unlink(path.join(archiveRoot, 'consumer.ts'))
      await expect(invalidConsumers(archiveRoot)).rejects.toMatchObject({ code: 'ENOENT' })
      await symlink(path.join(sourceRoot, 'consumer.ts'), path.join(archiveRoot, 'consumer.ts'))
      await expect(invalidConsumers(archiveRoot)).rejects.toThrow('outside the release archive')
      await unlink(path.join(archiveRoot, 'consumer.ts'))
      await symlink('missing.ts', path.join(archiveRoot, 'consumer.ts'))
      await expect(invalidConsumers(archiveRoot)).rejects.toMatchObject({ code: 'ENOENT' })
      await unlink(inventoryPath)
      await expect(invalidConsumers(archiveRoot)).rejects.toMatchObject({ code: 'ENOENT' })
      await writeFile(inventoryPath, JSON.stringify(inventory))
      await writeFile(path.join(archiveRoot, '.git'), 'invalid Git metadata\n')
      await expect(invalidConsumers(archiveRoot)).rejects.toThrow('git')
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

  it('keeps one root-owned compiler watcher and the root build chain', async () => {
    const rootManifest = await readManifest('package.json')
    const domainManifest = await readManifest('packages/formdesk-domain/package.json')
    const frontendManifest = await readManifest('frontend/apps/formdesk/package.json')
    const backendManifest = await readManifest('backend/apps/formdesk/package.json')
    const rootDev = rootManifest.scripts?.['dev:formdesk'] ?? ''

    expect(domainManifest.scripts?.dev).toMatch(/tsc .*--watch/)
    expect(rootDev.match(/packages\/formdesk-domain run build/g) ?? []).toHaveLength(1)
    expect(rootDev.match(/packages\/formdesk-domain run dev/g) ?? []).toHaveLength(1)
    expect(frontendManifest.scripts?.dev).not.toContain('packages/formdesk-domain')
    expect(backendManifest.scripts?.dev).not.toContain('packages/formdesk-domain')

    const scripts = rootManifest.scripts ?? {}
    expect(scripts['check:architecture']).toContain('verify-architecture.mjs')
    expect(scripts.build).toContain('npm run build:packages')
    expect(scripts['build:packages']).toContain('packages/formdesk-domain run build')
    expect(scripts['lint:packages']).toContain('packages/formdesk-domain run lint')
    expect(scripts['test:packages']).toContain('packages/formdesk-domain run test:run')
  })

})
