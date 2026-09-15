// @vitest-environment node
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  evaluateAppManifestArtifacts,
  regenerateAppManifestArtifacts,
  renderGeneratedAppManifest,
  renderGeneratedContractModuleKeys,
  writeAppManifestArtifacts,
} from '../scripts/generate-app-manifest.mjs'

const sharedRoot = fileURLToPath(new URL('..', import.meta.url))
const evaluateFullArtifacts = (packageRoot: string, contractsRoot: string) =>
  evaluateAppManifestArtifacts(packageRoot, {
    contractsRoot,
    includeSharedDist: true,
    includeContractsDist: true,
  })
const sha256 = (source: string) => createHash('sha256').update(source).digest('hex')

describe('app manifest generated artifacts', () => {
  it('keeps the Contracts build independent from test compilation and hoisted tooling', async () => {
    const [contractsManifest, contractsTsconfig, sharedManifest, rootManifest] = await Promise.all([
      readFile(path.join(sharedRoot, '../contracts/package.json'), 'utf8').then(JSON.parse),
      readFile(path.join(sharedRoot, '../contracts/tsconfig.json'), 'utf8').then(JSON.parse),
      readFile(path.join(sharedRoot, 'package.json'), 'utf8').then(JSON.parse),
      readFile(path.join(sharedRoot, '../../../package.json'), 'utf8').then(JSON.parse),
    ])

    expect(contractsManifest.devDependencies).toMatchObject({
      typescript: '~5.9.3',
      vitest: '^4.1.2',
    })
    expect(contractsTsconfig.exclude).toContain('src/**/*.test.ts')
    expect(contractsManifest.scripts.build).toBe('node ../shared/scripts/generate-app-manifest.mjs --regenerate')
    expect(sharedManifest.scripts.build).toBe('node scripts/generate-app-manifest.mjs --regenerate')
    expect(rootManifest.scripts['build:packages']).toMatch(/^node trada\/foundation\/shared\/scripts\/generate-app-manifest\.mjs --regenerate/)
    expect(rootManifest.scripts['build:packages']).not.toMatch(/packages\/(contracts|shared) run build/)
  })

  it('detects stale source, JSON, and emitted consumer artifacts, then regenerates them', async () => {
    const packageRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-app-manifest-'))
    const contractsRoot = path.join(packageRoot, 'contracts')
    try {
      await cp(path.join(sharedRoot, 'src'), path.join(packageRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, 'tsconfig.json'), path.join(packageRoot, 'tsconfig.json'))
      await cp(path.join(sharedRoot, '../contracts/src'), path.join(contractsRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, '../contracts/tsconfig.json'), path.join(contractsRoot, 'tsconfig.json'))
      await mkdir(path.join(packageRoot, 'dist'), { recursive: true })
      await mkdir(path.join(contractsRoot, 'dist'), { recursive: true })
      const source = await readFile(path.join(packageRoot, 'src', 'app-manifest.json'), 'utf8')
      await writeFile(path.join(packageRoot, 'src', 'appManifest.generated.ts'), '// stale\n')
      await writeFile(path.join(packageRoot, 'dist', 'app-manifest.json'), '{}\n')
      await writeFile(path.join(contractsRoot, 'src', 'appManifest.generated.ts'), '// stale contract keys\n')

      const result = await evaluateFullArtifacts(packageRoot, contractsRoot)

      expect(result.ok).toBe(false)
      expect(result.staleFiles).toEqual(expect.arrayContaining([
        'src/appManifest.generated.ts',
        'dist/app-manifest.json',
        'dist/appManifest.generated.js',
        'dist/appManifest.generated.d.ts',
        'dist/appManifest.js',
        'dist/appManifest.d.ts',
        'dist/runtimeTopology.js',
        'dist/runtimeTopology.d.ts',
        'dist/moduleAccess.js',
        'dist/moduleAccess.d.ts',
        'dist/browserTransport.js',
        'dist/browserTransport.d.ts',
        'dist/navigationState.js',
        'dist/navigationState.d.ts',
        'trada/foundation/contracts/src/appManifest.generated.ts',
      ]))
      expect(renderGeneratedAppManifest(source)).toContain('as const')
      expect(renderGeneratedContractModuleKeys(source)).toContain('TRADA_MODULE_KEY_DTOS')

      await regenerateAppManifestArtifacts(packageRoot, { contractsRoot })
      expect(await evaluateFullArtifacts(packageRoot, contractsRoot)).toEqual({ ok: true, staleFiles: [] })

      await writeFile(path.join(contractsRoot, 'dist/index.js'), '// stale contracts runtime\n')
      expect((await evaluateFullArtifacts(packageRoot, contractsRoot)).staleFiles).toContain(
        'trada/foundation/contracts/dist/index.js',
      )
      await regenerateAppManifestArtifacts(packageRoot, { contractsRoot })
      expect(await evaluateFullArtifacts(packageRoot, contractsRoot)).toEqual({ ok: true, staleFiles: [] })

      await writeFile(path.join(packageRoot, 'dist', 'appManifest.js'), '// stale runtime consumer\n')
      await writeFile(path.join(packageRoot, 'dist', 'moduleAccess.d.ts'), '// stale type consumer\n')
      await writeFile(path.join(packageRoot, 'dist', 'browserTransport.js'), '// stale browser export\n')
      await writeFile(path.join(packageRoot, 'dist', 'navigationState.d.ts'), '// stale navigation type export\n')
      const staleConsumers = await evaluateFullArtifacts(packageRoot, contractsRoot)
      expect(staleConsumers.staleFiles).toEqual(expect.arrayContaining([
        'dist/appManifest.js',
        'dist/moduleAccess.d.ts',
        'dist/browserTransport.js',
        'dist/navigationState.d.ts',
      ]))
      expect(staleConsumers.staleFiles).not.toContain('src/appManifest.generated.ts')
      expect(staleConsumers.staleFiles).not.toContain('dist/app-manifest.json')

      await regenerateAppManifestArtifacts(packageRoot, { contractsRoot })
      expect(await evaluateFullArtifacts(packageRoot, contractsRoot)).toEqual({ ok: true, staleFiles: [] })

      const supersededBrowserTransport = await readFile(path.join(packageRoot, 'dist/browserTransport.js'), 'utf8')
      await rm(path.join(packageRoot, 'src', 'browserTransport.ts'))
      await regenerateAppManifestArtifacts(packageRoot, { contractsRoot })
      expect(await evaluateFullArtifacts(packageRoot, contractsRoot)).toEqual({ ok: true, staleFiles: [] })
      await expect(readFile(path.join(packageRoot, 'dist/browserTransport.js'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(readFile(path.join(packageRoot, 'dist/browserTransport.d.ts'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      const terminalRoot = path.join(packageRoot, '.codex-local/manifest-generator-terminal')
      const retiredBrowserArtifacts = (await readdir(terminalRoot)).filter((name) =>
        /^shared--dist%2FbrowserTransport\.js--retired--[0-9a-f]{64}--[0-9a-f]{16}\.superseded$/.test(name),
      )
      expect(retiredBrowserArtifacts).toHaveLength(1)
      const retiredBrowserPath = path.join(terminalRoot, retiredBrowserArtifacts[0])
      const [retiredSource, retiredMetadata] = await Promise.all([
        readFile(retiredBrowserPath, 'utf8'),
        stat(retiredBrowserPath),
      ])
      expect(retiredMetadata.isFile()).toBe(true)
      expect(retiredMetadata.nlink).toBe(1)
      expect(sha256(retiredSource)).toBe(sha256(supersededBrowserTransport))
      expect(retiredSource).toBe(supersededBrowserTransport)
    } finally {
      await rm(packageRoot, { recursive: true, force: true })
    }
    // Four regenerations plus six full evaluations each spawn isolated tsc runs.
    // GitHub-hosted runners spend ~30s here, which is the previous hard limit.
  }, 120_000)

  it('records package path, role, digest, and operation provenance for same-name terminal artifacts', async () => {
    const packageRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-app-manifest-provenance-'))
    const contractsRoot = path.join(packageRoot, 'contracts')
    try {
      await cp(path.join(sharedRoot, 'src'), path.join(packageRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, 'tsconfig.json'), path.join(packageRoot, 'tsconfig.json'))
      await cp(path.join(sharedRoot, '../contracts/src'), path.join(contractsRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, '../contracts/tsconfig.json'), path.join(contractsRoot, 'tsconfig.json'))
      await writeAppManifestArtifacts(packageRoot, { contractsRoot })

      const sharedOldPath = path.join(packageRoot, 'dist/appManifest.generated.js')
      const contractsOldPath = path.join(contractsRoot, 'dist/appManifest.generated.js')
      const [sharedOld, contractsOld] = await Promise.all([
        readFile(sharedOldPath, 'utf8'),
        readFile(contractsOldPath, 'utf8'),
      ])
      await Promise.all([
        writeFile(path.join(packageRoot, 'dist/obsolete.js'), 'shared obsolete\n'),
        writeFile(path.join(contractsRoot, 'dist/obsolete.js'), 'contracts obsolete\n'),
      ])
      const manifestPath = path.join(packageRoot, 'src/app-manifest.json')
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      manifest.apps[0].grantable = !manifest.apps[0].grantable
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

      await regenerateAppManifestArtifacts(packageRoot, { contractsRoot })

      const terminalRoot = path.join(packageRoot, '.codex-local/manifest-generator-terminal')
      const entries = await readdir(terminalRoot)
      const expected = [
        ['shared', 'dist%2FappManifest.generated.js', 'old', sha256(sharedOld), 'old'],
        ['contracts', 'dist%2FappManifest.generated.js', 'old', sha256(contractsOld), 'old'],
        ['shared', 'dist%2Fobsolete.js', 'retired', sha256('shared obsolete\n'), 'superseded'],
        ['contracts', 'dist%2Fobsolete.js', 'retired', sha256('contracts obsolete\n'), 'superseded'],
      ] as const
      const operationIds = new Set<string>()
      for (const [role, encodedPath, disposition, digest, suffix] of expected) {
        const prefix = `${role}--${encodedPath}--${disposition}--${digest}--`
        const matches = entries.filter((entry) => entry.startsWith(prefix) && entry.endsWith(`.${suffix}`))
        expect(matches).toHaveLength(1)
        const operationId = matches[0].slice(prefix.length, -`.${suffix}`.length)
        expect(operationId).toMatch(/^[0-9a-f]{16}$/)
        operationIds.add(operationId)
      }
      expect([...operationIds]).toHaveLength(1)
    } finally {
      await rm(packageRoot, { recursive: true, force: true })
    }
  }, 30_000)

  it('builds both package dist trees from a clean checkout without precreating managed parents', async () => {
    const packageRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-app-manifest-clean-'))
    const contractsRoot = path.join(packageRoot, 'contracts')
    try {
      await cp(path.join(sharedRoot, 'src'), path.join(packageRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, 'tsconfig.json'), path.join(packageRoot, 'tsconfig.json'))
      await cp(path.join(sharedRoot, '../contracts/src'), path.join(contractsRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, '../contracts/tsconfig.json'), path.join(contractsRoot, 'tsconfig.json'))

      await writeAppManifestArtifacts(packageRoot, { contractsRoot })

      expect(await evaluateFullArtifacts(packageRoot, contractsRoot)).toEqual({ ok: true, staleFiles: [] })
      expect(await readFile(path.join(packageRoot, 'dist/appManifest.js'), 'utf8')).toContain('getTradaApp')
      expect(await readFile(path.join(contractsRoot, 'dist/index.js'), 'utf8')).toBeTruthy()
    } finally {
      await rm(packageRoot, { recursive: true, force: true })
    }
  }, 30_000)

  it('checks tracked Shared dist by default without requiring ignored Contracts dist', async () => {
    const packageRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-app-manifest-check-defaults-'))
    const contractsRoot = path.join(packageRoot, 'contracts')
    try {
      await cp(path.join(sharedRoot, 'src'), path.join(packageRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, 'tsconfig.json'), path.join(packageRoot, 'tsconfig.json'))
      await cp(path.join(sharedRoot, '../contracts/src'), path.join(contractsRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, '../contracts/tsconfig.json'), path.join(contractsRoot, 'tsconfig.json'))
      await writeAppManifestArtifacts(packageRoot, { contractsRoot })
      await rm(path.join(contractsRoot, 'dist'), { recursive: true })

      expect(await evaluateAppManifestArtifacts(packageRoot, { contractsRoot })).toEqual({ ok: true, staleFiles: [] })

      await writeFile(path.join(packageRoot, 'dist/runtimeTopology.js'), '// stale tracked shared output\n')
      const stale = await evaluateAppManifestArtifacts(packageRoot, { contractsRoot })
      expect(stale.ok).toBe(false)
      expect(stale.staleFiles).toContain('dist/runtimeTopology.js')
      expect(stale.staleFiles.some((file) => file.startsWith('trada/foundation/contracts/dist/'))).toBe(false)
    } finally {
      await rm(packageRoot, { recursive: true, force: true })
    }
  }, 30_000)

  it('never follows managed source, target, or parent symlinks during direct regeneration', async () => {
    for (const attack of ['target', 'parent'] as const) {
      const packageRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-app-manifest-symlink-'))
      const outside = await mkdtemp(path.join(os.tmpdir(), 'trada-app-manifest-outside-'))
      try {
        await cp(path.join(sharedRoot, 'src'), path.join(packageRoot, 'src'), { recursive: true })
        await cp(path.join(sharedRoot, 'tsconfig.json'), path.join(packageRoot, 'tsconfig.json'))
        await mkdir(path.join(packageRoot, 'dist'))
        await writeFile(path.join(outside, 'sentinel'), 'unchanged\n')
        if (attack === 'target') {
          await unlink(path.join(packageRoot, 'src/appManifest.generated.ts'))
          await symlink(path.join(outside, 'sentinel'), path.join(packageRoot, 'src/appManifest.generated.ts'))
        } else {
          await rm(path.join(packageRoot, 'dist'), { recursive: true })
          await symlink(outside, path.join(packageRoot, 'dist'))
        }

        await expect(regenerateAppManifestArtifacts(packageRoot, { contractsRoot: undefined })).rejects.toThrow(
          /symbolic link|real directory/i,
        )
        expect(await readFile(path.join(outside, 'sentinel'), 'utf8')).toBe('unchanged\n')
        expect(await readdir(outside)).toEqual(['sentinel'])
      } finally {
        await rm(packageRoot, { recursive: true, force: true })
        await rm(outside, { recursive: true, force: true })
      }
    }
  })

  it('atomically restores a foreign target that appears after the final snapshot', async () => {
    const packageRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-app-manifest-foreign-'))
    const target = path.join(packageRoot, 'dist/app-manifest.json')
    let attacked = false
    try {
      await cp(path.join(sharedRoot, 'src'), path.join(packageRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, 'tsconfig.json'), path.join(packageRoot, 'tsconfig.json'))
      await cp(path.join(sharedRoot, 'dist'), path.join(packageRoot, 'dist'), { recursive: true })
      await writeFile(target, 'OLD BEFORE PRE-EXCHANGE ATTACK\n')

      await expect(regenerateAppManifestArtifacts(packageRoot, {
        contractsRoot: undefined,
        testHooks: {
          async onBoundary(name: string, context: { target: string }) {
            if (name !== 'artifact:after-snapshot-before-exchange' || context.target !== target || attacked) return
            attacked = true
            await writeFile(target, 'FOREIGN\n')
          },
        },
      })).rejects.toThrow(/foreign target restored|changed concurrently/i)

      expect(attacked).toBe(true)
      expect(await readFile(target, 'utf8')).toBe('FOREIGN\n')
    } finally {
      await rm(packageRoot, { recursive: true, force: true })
    }
  })

  it('preserves a FOREIGN replacement introduced after exchange without unlinking old or expected recovery', async () => {
    const packageRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-app-manifest-after-exchange-'))
    const target = path.join(packageRoot, 'dist/app-manifest.json')
    const oldSource = 'OLD EXPECTED\n'
    const foreignSource = 'FOREIGN AFTER EXCHANGE\n'
    let attacked = false
    try {
      await cp(path.join(sharedRoot, 'src'), path.join(packageRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, 'tsconfig.json'), path.join(packageRoot, 'tsconfig.json'))
      await cp(path.join(sharedRoot, 'dist'), path.join(packageRoot, 'dist'), { recursive: true })
      await writeFile(target, oldSource)

      await expect(regenerateAppManifestArtifacts(packageRoot, {
        contractsRoot: undefined,
        testHooks: {
          async onBoundary(name: string, context: { target: string }) {
            if (name !== 'artifact:after-exchange-before-verify' || context.target !== target || attacked) return
            attacked = true
            await writeFile(target, foreignSource)
          },
        },
      })).rejects.toThrow(/FOREIGN preserved|target changed concurrently/i)

      expect(attacked).toBe(true)
      expect(await readFile(target, 'utf8')).toBe(foreignSource)
      const terminalRoot = path.join(packageRoot, '.codex-local/manifest-generator-terminal')
      const terminalSources = await Promise.all((await readdir(terminalRoot)).map((name) =>
        readFile(path.join(terminalRoot, name), 'utf8'),
      ))
      expect(terminalSources).toContain(oldSource)

      await regenerateAppManifestArtifacts(packageRoot, { contractsRoot: undefined })
      expect(await readFile(target, 'utf8')).toBe(await readFile(path.join(packageRoot, 'src/app-manifest.json'), 'utf8'))
      const recoveredTerminalSources = await Promise.all((await readdir(terminalRoot)).map((name) =>
        readFile(path.join(terminalRoot, name), 'utf8'),
      ))
      expect(recoveredTerminalSources).toContain(foreignSource)
    } finally {
      await rm(packageRoot, { recursive: true, force: true })
    }
  }, 30_000)

  it('fails final verification when the manifest source drifts during private regeneration', async () => {
    const packageRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-app-manifest-source-drift-'))
    let drifted = false
    try {
      await cp(path.join(sharedRoot, 'src'), path.join(packageRoot, 'src'), { recursive: true })
      await cp(path.join(sharedRoot, 'tsconfig.json'), path.join(packageRoot, 'tsconfig.json'))
      await cp(path.join(sharedRoot, 'dist'), path.join(packageRoot, 'dist'), { recursive: true })
      const sourcePath = path.join(packageRoot, 'src/app-manifest.json')
      const publishedPath = path.join(packageRoot, 'dist/app-manifest.json')
      const publishedBefore = await readFile(publishedPath, 'utf8')

      await expect(writeAppManifestArtifacts(packageRoot, {
        contractsRoot: undefined,
        testHooks: {
          async onBoundary(name: string) {
            if (name !== 'regeneration:after-private-build-before-publish' || drifted) return
            drifted = true
            const manifest = JSON.parse(await readFile(sourcePath, 'utf8'))
            manifest.concurrentMarker = true
            await writeFile(sourcePath, `${JSON.stringify(manifest, null, 2)}\n`)
          },
        },
      })).rejects.toThrow(/changed.*before publish/i)
      expect(drifted).toBe(true)
      expect(await readFile(publishedPath, 'utf8')).toBe(publishedBefore)
    } finally {
      await rm(packageRoot, { recursive: true, force: true })
    }
  })
})
