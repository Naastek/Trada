import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

function dependencySections(manifest: PackageManifest): Record<string, string>[] {
  return [
    manifest.dependencies ?? {},
    manifest.devDependencies ?? {},
    manifest.optionalDependencies ?? {},
    manifest.peerDependencies ?? {},
  ]
}

describe('FormDesk domain ownership', () => {
  it('declares FormDesk ownership and only allows the two FormDesk adapters to depend on it', async () => {
    const packageManifest = await readManifest('packages/formdesk-domain/package.json')

    expect(packageManifest.trada).toEqual({
      ownerApp: 'formdesk',
      allowedConsumers: [...allowedConsumerManifests].sort(),
    })

    const files = await collectFiles(repoRoot)
    const invalidManifestConsumers: string[] = []
    const invalidSourceConsumers: string[] = []

    for (const absolutePath of files) {
      const relativePath = normalizeRelativePath(path.relative(repoRoot, absolutePath))

      if (path.basename(absolutePath) === 'package.json') {
        const manifest = JSON.parse(await readFile(absolutePath, 'utf8')) as PackageManifest
        const dependsOnDomain = dependencySections(manifest).some((dependencies) => packageName in dependencies)

        if (dependsOnDomain && !allowedConsumerManifests.has(relativePath)) {
          invalidManifestConsumers.push(relativePath)
        }
      }

      if (!sourceExtensions.has(path.extname(absolutePath))) continue
      const source = await readFile(absolutePath, 'utf8')
      if (!source.includes(packageName)) continue
      if (governanceEvidenceFiles.has(relativePath)) continue
      if (!allowedConsumerSourceRoots.some((root) => relativePath.startsWith(root))) {
        invalidSourceConsumers.push(relativePath)
      }
    }

    expect(invalidManifestConsumers).toEqual([])
    expect(invalidSourceConsumers).toEqual([])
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
