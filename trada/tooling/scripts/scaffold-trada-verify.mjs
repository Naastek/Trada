import { accessSync, constants as fsConstants, readFileSync, statSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { evaluateDependencyBoundaries } from './check-boundaries.mjs'
import { evaluateAppManifestArtifacts } from '../../foundation/shared/scripts/generate-app-manifest.mjs'

import { manifestRelativePath, validateCurrentManifest } from './scaffold-trada-input.mjs'
import { directoryFdMutationProgram } from './scaffold-trada-fs-transaction.mjs'
import { advisoryLockProgram } from './scaffold-trada-lock.mjs'
import { assertNoSymlink, callBoundary, readNoFollow } from './scaffold-trada-fs.mjs'
import { manifestArtifactEvaluationOptions } from './scaffold-trada-transaction-recovery.mjs'

const execFileAsync = promisify(execFile)

let directoryFdMutationPython

const workspaceVerificationModules = [
  '@eslint/js',
  '@testing-library/jest-dom',
  '@testing-library/jest-dom/vitest',
  '@testing-library/react',
  '@trada/ui/motion.css',
  '@trada/ui/shell',
  '@trada/ui/states',
  '@trada/ui/styles.css',
  '@trada/ui/surfaces',
  '@types/express/package.json',
  '@types/node/package.json',
  '@types/react/package.json',
  '@types/react-dom/package.json',
  '@types/supertest/package.json',
  '@vitejs/plugin-react',
  'concurrently',
  'eslint',
  'eslint-plugin-react-hooks',
  'eslint-plugin-react-refresh',
  'express',
  'globals',
  'jsdom',
  'lucide-react',
  'react',
  'react/jsx-runtime',
  'react-dom/client',
  'supertest',
  'tsx',
  'typescript',
  'typescript-eslint',
  'vite',
  'vitest',
  'vitest/config',
]

function resolveWorkspaceVerificationToolchain(root) {
  const targetRequire = createRequire(path.join(root, 'package.json'))
  const missing = []
  for (const specifier of workspaceVerificationModules) {
    try {
      const resolved = targetRequire.resolve(specifier)
      if (!statSync(resolved).isFile()) throw new Error('not a regular file')
      accessSync(resolved, fsConstants.R_OK)
    } catch (error) {
      if (error && typeof error === 'object' && (error.code === 'MODULE_NOT_FOUND' || error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED')) {
        missing.push(specifier)
        continue
      }
      throw error
    }
  }
  if (missing.length > 0) {
    throw new Error(`Workspace verification toolchain is unavailable; no files were written. Missing: ${missing.join(', ')}`)
  }
  const executablePackages = {
    typescript: 'tsc',
    eslint: 'eslint',
    vite: 'vite',
    vitest: 'vitest',
    tsx: 'tsx',
    concurrently: 'concurrently',
  }
  const executables = {}
  for (const [packageName, binaryName] of Object.entries(executablePackages)) {
    const packageJsonPath = targetRequire.resolve(`${packageName}/package.json`)
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
    const relativeExecutable = typeof packageJson.bin === 'string'
      ? packageJson.bin
      : packageJson.bin?.[binaryName]
    if (typeof relativeExecutable !== 'string' || !relativeExecutable) {
      throw new Error(`Workspace verification toolchain is unavailable; no files were written. Missing ${binaryName} executable declaration`)
    }
    executables[binaryName] = path.resolve(path.dirname(packageJsonPath), relativeExecutable)
  }
  for (const [name, executable] of Object.entries(executables)) {
    try {
      if (!statSync(executable).isFile()) throw new Error('not a regular file')
      accessSync(executable, fsConstants.R_OK)
    } catch (error) {
      throw new Error(`Workspace verification toolchain is unavailable; no files were written. Invalid ${name}: ${executable}`, { cause: error })
    }
  }
  return {
    tscPath: executables.tsc,
    eslintPath: executables.eslint,
  }
}

function resolvePathExecutable(name) {
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!directory) continue
    const candidate = path.resolve(directory, name)
    try {
      if (!statSync(candidate).isFile()) continue
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // Continue searching the target process PATH.
    }
  }
  return undefined
}

async function preflightWorkspaceVerification(root) {
  const toolchain = resolveWorkspaceVerificationToolchain(root)
  try {
    const sharedPackage = JSON.parse((await readNoFollow(path.join(root, 'trada/foundation/shared/package.json'))).source)
    for (const [specifier, sourcePath] of [
      ['./appManifest', 'trada/foundation/shared/src/appManifest.ts'],
      ['./runtimeTopology', 'trada/foundation/shared/src/runtimeTopology.ts'],
    ]) {
      if (!sharedPackage.exports?.[specifier]?.default || !sharedPackage.exports?.[specifier]?.types) {
        throw new Error(`missing ${specifier} export`)
      }
      await assertNoSymlink(root, sourcePath)
      await readNoFollow(path.join(root, sourcePath))
    }
  } catch (error) {
    throw new Error('Workspace verification Shared source contract is unavailable; no files were written', { cause: error })
  }
  for (const relativePath of [
    'trada/tooling/config-presets/eslint.js',
    'trada/tooling/config-presets/tsconfig/node-app.json',
    'trada/tooling/config-presets/tsconfig/react-app.json',
    'trada/tooling/config-presets/vite.ts',
  ]) {
    try {
      await assertNoSymlink(root, relativePath)
      await readNoFollow(path.join(root, relativePath))
    } catch (error) {
      throw new Error(`Workspace verification preset is unavailable; no files were written: ${relativePath}`, { cause: error })
    }
  }
  const pythonExecutable = resolvePathExecutable('python3')
  if (!pythonExecutable) {
    throw new Error('Atomic directory-fd mutation runtime is unavailable; no files were written: python3')
  }
  try {
    await Promise.all([
      execFileAsync(pythonExecutable, ['-c', directoryFdMutationProgram, 'probe']),
      execFileAsync(pythonExecutable, ['-c', advisoryLockProgram, 'probe']),
    ])
  } catch (error) {
    throw new Error('Atomic scaffold runtime lacks verified no-replace-renameat or fcntl.flock support; no files were written', { cause: error })
  }
  directoryFdMutationPython = pythonExecutable
  return toolchain
}

async function runWorkspaceVerificationCommand(label, executable, arguments_, cwd) {
  try {
    await execFileAsync(process.execPath, [executable, ...arguments_], {
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
      maxBuffer: 10 * 1024 * 1024,
      timeout: 45_000,
    })
  } catch (error) {
    const details = [error?.stdout, error?.stderr]
      .filter((output) => typeof output === 'string' && output.trim())
      .join('\n')
    throw new Error(`${label} failed${details ? `:\n${details}` : ''}`, { cause: error })
  }
}

async function verifyGeneratedWorkspaces(plan, transactionRelativePath, hooks) {
  const toolchain = resolveWorkspaceVerificationToolchain(plan.root)
  const frontendRoot = path.join(plan.root, plan.entry.frontend.workspace)
  const backendRoot = path.join(plan.root, plan.entry.backend.workspace)
  const verificationRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-scaffold-verification-'))
  try {
    await runWorkspaceVerificationCommand(
      'Generated frontend TypeScript check',
      toolchain.tscPath,
      ['-p', 'tsconfig.app.json', '--noEmit', '--incremental', 'false', '--pretty', 'false'],
      frontendRoot,
    )
    await runWorkspaceVerificationCommand(
      'Generated backend TypeScript build',
      toolchain.tscPath,
      ['-p', 'tsconfig.json', '--outDir', path.join(verificationRoot, 'backend-dist'), '--incremental', 'false', '--pretty', 'false'],
      backendRoot,
    )
    await runWorkspaceVerificationCommand('Generated frontend lint', toolchain.eslintPath, ['.'], frontendRoot)
    await runWorkspaceVerificationCommand('Generated backend lint', toolchain.eslintPath, ['.'], backendRoot)

    const viteModuleUrl = pathToFileURL(createRequire(path.join(plan.root, 'package.json')).resolve('vite')).href
    const viteConfigProbePath = path.join(verificationRoot, 'vite-config-probe.mjs')
    const viteConfigProbe = `import { loadConfigFromFile } from ${JSON.stringify(viteModuleUrl)}

const loaded = await loadConfigFromFile(
  { command: 'serve', mode: 'test', isSsrBuild: false, isPreview: false },
  ${JSON.stringify(path.join(frontendRoot, 'vite.config.ts'))},
)
const config = loaded?.config
if (!config || typeof config !== 'object' || !config.server?.proxy || !config.test) {
  throw new Error('Generated Vite config is missing its proxy or test contract')
}
`
    await writeFile(viteConfigProbePath, viteConfigProbe, { flag: 'wx', mode: 0o600 })
    await runWorkspaceVerificationCommand(
      'Generated frontend Vite config load',
      viteConfigProbePath,
      [],
      frontendRoot,
    )
    await callBoundary(hooks, 'verification:after-vite-config-load', { root: plan.root, transactionRelativePath })

    const viteBuildProbePath = path.join(verificationRoot, 'vite-production-build.mjs')
    const viteBuildProbe = `import { build } from ${JSON.stringify(viteModuleUrl)}

await build({
  configFile: ${JSON.stringify(path.join(frontendRoot, 'vite.config.ts'))},
  logLevel: 'silent',
  build: {
    outDir: ${JSON.stringify(path.join(verificationRoot, 'frontend-dist'))},
    emptyOutDir: true,
  },
})
`
    await writeFile(viteBuildProbePath, viteBuildProbe, { flag: 'wx', mode: 0o600 })
    await runWorkspaceVerificationCommand(
      'Generated frontend Vite production build',
      viteBuildProbePath,
      [],
      frontendRoot,
    )

    return {
      verified: true,
      verificationLevel: 'workspace',
      workspaceVerification: {
        status: 'passed',
        checks: [
          'frontend-typescript',
          'backend-typescript-build',
          'frontend-eslint',
          'backend-eslint',
          'vite-config-load',
          'vite-production-build',
        ],
      },
    }
  } finally {
    await rm(verificationRoot, { recursive: true, force: true })
  }
}

async function verifyGeneratedScaffold(plan, transactionRelativePath, hooks) {
  const manifest = validateCurrentManifest(JSON.parse(await readFile(path.join(plan.root, manifestRelativePath), 'utf8')))
  const entry = manifest.apps.find((candidate) => candidate.key === plan.entry.key)
  if (!entry || entry.runtimeEnabled !== false || entry.grantable !== false || entry.kind !== 'business-app') {
    throw new Error('Generated manifest contract is missing or enabled unexpectedly')
  }
  for (const [relativePath, expected] of plan.files) {
    const actual = await readFile(path.join(plan.root, relativePath), 'utf8')
    if (actual !== expected) throw new Error(`Generated file failed verification: ${relativePath}`)
  }
  for (const artifact of plan.manifestArtifacts) {
    const actual = await readNoFollow(path.join(plan.root, artifact.relativePath))
    if (actual.source !== artifact.nextSource || actual.digest !== artifact.nextDigest) {
      throw new Error(`Generated manifest artifact failed exact verification: ${artifact.relativePath}`)
    }
  }
  const artifacts = await evaluateAppManifestArtifacts(
    path.join(plan.root, 'trada/foundation/shared'),
    await manifestArtifactEvaluationOptions(plan.root),
  )
  if (!artifacts.ok) throw new Error(`Generated manifest artifacts are stale: ${artifacts.staleFiles.join(', ')}`)
  const boundaries = await evaluateDependencyBoundaries({ repoRoot: plan.root })
  if (!boundaries.ok) {
    throw new Error(`Generated App violates architecture boundaries: ${JSON.stringify(boundaries.violations)}`)
  }
  return {
    architectureVerified: true,
    ...await verifyGeneratedWorkspaces(plan, transactionRelativePath, hooks),
  }
}

export { directoryFdMutationPython, preflightWorkspaceVerification, verifyGeneratedScaffold }
