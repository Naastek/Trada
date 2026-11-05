import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { aggregateScripts, appendAggregateScript, assertNoManifestCollision, isRecord, json, manifestRelativePath, readJsonFile, validateCurrentManifest, workspacePatternCovers } from './scaffold-trada-input.mjs'
import { assertInsideRoot, assertNoSymlink, directoryIdentity, optionalLstat } from './scaffold-trada-fs.mjs'
import { preflightWorkspaceVerification } from './scaffold-trada-verify.mjs'
import { renderFiles, scaffoldEntryFromInput } from './scaffold-trada-templates.mjs'
import { prepareManifestArtifactPlan } from './scaffold-trada-transaction-plan.mjs'
import { finishTransaction, prepareTransaction, rollbackTransaction } from './scaffold-trada-transaction.mjs'
import { recoverPendingTransactions } from './scaffold-trada-transaction-recovery.mjs'
import { acquireScaffoldLock, releaseScaffoldLock } from './scaffold-trada-lock.mjs'

const defaultRepositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

export async function planTradaAppScaffold({ root = defaultRepositoryRoot, input }) {
  const requestedRoot = path.resolve(root)
  const requestedRootStat = await lstat(requestedRoot)
  if (requestedRootStat.isSymbolicLink()) throw new Error(`Scaffold root may not be a symbolic link: ${requestedRoot}`)
  const repositoryRoot = await realpath(requestedRoot)
  const entry = scaffoldEntryFromInput(input)
  const { key } = entry

  for (const managedPath of [
    'package.json',
    manifestRelativePath,
    'trada/foundation/shared/tsconfig.json',
    'trada/design-system',
    'trada/tooling/config-presets',
    entry.frontend.workspace,
    entry.backend.workspace,
  ]) {
    const absolute = path.resolve(repositoryRoot, managedPath)
    assertInsideRoot(repositoryRoot, absolute)
    await assertNoSymlink(repositoryRoot, managedPath)
  }
  for (const workspace of [entry.frontend.workspace, entry.backend.workspace]) {
    if (await optionalLstat(path.join(repositoryRoot, workspace))) {
      throw new Error(`Scaffold target already exists: ${workspace}`)
    }
  }

  const [{ source: manifestSource, value: manifestValue }, { source: rootPackageSource, value: rootPackageValue }] = await Promise.all([
    readJsonFile(path.join(repositoryRoot, manifestRelativePath), 'App manifest'),
    readJsonFile(path.join(repositoryRoot, 'package.json'), 'Root package manifest'),
  ])
  const manifest = validateCurrentManifest(manifestValue)
  assertNoManifestCollision(manifest, entry)
  if (!isRecord(rootPackageValue) || !Array.isArray(rootPackageValue.workspaces) || !isRecord(rootPackageValue.scripts)) {
    throw new Error('Root package manifest must declare workspaces and scripts')
  }
  if (rootPackageValue.workspaces.some((workspace) => typeof workspace !== 'string' || !workspace.trim())) {
    throw new Error('Root package workspaces must contain only non-empty strings')
  }

  const nextManifest = structuredClone(manifest)
  nextManifest.apps.push(entry)
  const nextRootPackage = structuredClone(rootPackageValue)
  const workspaces = nextRootPackage.workspaces
  for (const workspace of [entry.frontend.workspace, entry.backend.workspace]) {
    if (!workspacePatternCovers(workspaces, workspace)) workspaces.push(workspace)
  }
  if (Object.hasOwn(nextRootPackage.scripts, `dev:${key}`)) {
    throw new Error(`Root package script dev:${key} already exists`)
  }
  nextRootPackage.scripts[`dev:${key}`] = `concurrently -k "npm --workspace ./${entry.backend.workspace} run dev" "npm --workspace ./${entry.frontend.workspace} run dev"`
  for (const { names, layer, commandFor } of aggregateScripts) {
    const scriptName = names.find((name) => Object.hasOwn(nextRootPackage.scripts, name)) ?? names[0]
    const workspace = layer === 'frontend' ? entry.frontend.workspace : entry.backend.workspace
    appendAggregateScript(nextRootPackage.scripts, scriptName, commandFor(workspace, scriptName))
  }

  const files = renderFiles(entry)
  const directoryIdentities = {
    root: await directoryIdentity(repositoryRoot),
    frontendApps: await directoryIdentity(repositoryRoot, 'frontend/apps'),
    backendApps: await directoryIdentity(repositoryRoot, 'backend/apps'),
    sharedSource: await directoryIdentity(repositoryRoot, 'trada/foundation/shared/src'),
  }
  return {
    root: repositoryRoot,
    entry,
    files,
    filePaths: [...files.keys()],
    manifestSource,
    rootPackageSource,
    nextManifestSource: json(nextManifest),
    nextRootPackageSource: json(nextRootPackage),
    directoryIdentities,
  }
}

export async function runTradaAppScaffold({ root = defaultRepositoryRoot, input, write = false, testHooks }) {
  if (!write) {
    const plan = await planTradaAppScaffold({ root, input })
    return {
      mode: 'dry-run',
      entry: plan.entry,
      files: plan.filePaths,
      architectureVerified: false,
      verified: false,
      verificationLevel: 'plan-only',
    }
  }
  const requestedRoot = path.resolve(root)
  const requestedRootStat = await lstat(requestedRoot)
  if (requestedRootStat.isSymbolicLink()) throw new Error(`Scaffold root may not be a symbolic link: ${requestedRoot}`)
  const repositoryRoot = await realpath(requestedRoot)
  const requestedEntry = scaffoldEntryFromInput(input)
  await preflightWorkspaceVerification(repositoryRoot)
  const lock = await acquireScaffoldLock(repositoryRoot, testHooks)
  try {
    const recovered = await recoverPendingTransactions(repositoryRoot, testHooks, lock.ownershipTokens, requestedEntry)
    const recoveredRequested = recovered.find((result) => result.entry.key === input?.key)
    if (recoveredRequested) return recoveredRequested
    const plan = await planTradaAppScaffold({ root: repositoryRoot, input })
    plan.manifestArtifacts = await prepareManifestArtifactPlan(plan)
    const { journal, transactionRelativePath } = await prepareTransaction(plan, testHooks, lock)
    try {
      const result = await finishTransaction(
        repositoryRoot,
        transactionRelativePath,
        journal,
        testHooks,
        lock.ownershipTokens,
      )
      return { ...result, mode: 'write' }
    } catch (error) {
      try {
        await rollbackTransaction(
          repositoryRoot,
          transactionRelativePath,
          journal,
          testHooks,
          lock.ownershipTokens,
        )
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Scaffold failed and automatic rollback stopped safely')
      }
      throw error
    }
  } finally {
    await releaseScaffoldLock(repositoryRoot, lock)
  }
}

function usage() {
  return `Usage:
  npm run scaffold:app -- --key <lowercase-key> --label <label> --port <port> \\
    --public-path </trada/key/> --api-path </trada/key/api> [--write] [--root <path>]

The default mode is dry-run. Only --write creates files. Generated Apps remain
runtimeEnabled=false and grantable=false and receive no deployment wiring.`
}

function parseCli(argv) {
  const values = {}
  let write = false
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--write') {
      write = true
      continue
    }
    if (argument === '--help' || argument === '-h') return { help: true }
    const field = {
      '--key': 'key',
      '--label': 'label',
      '--port': 'port',
      '--public-path': 'publicBasePath',
      '--api-path': 'apiBasePath',
      '--root': 'root',
    }[argument]
    if (!field) throw new Error(`Unknown option: ${argument}`)
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`${argument} requires a value`)
    values[field] = value
    index += 1
  }
  return {
    help: false,
    write,
    root: values.root,
    input: {
      key: values.key,
      label: values.label,
      port: values.port,
      publicBasePath: values.publicBasePath,
      apiBasePath: values.apiBasePath,
    },
  }
}

async function main() {
  const options = parseCli(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }
  const killBoundary = process.env.TRADA_SCAFFOLD_TEST_KILL_AT
  const failBoundary = process.env.TRADA_SCAFFOLD_TEST_FAIL_AT
  const testHooks = killBoundary || failBoundary
    ? {
        onBoundary(name) {
          if (name === killBoundary) process.kill(process.pid, 'SIGKILL')
          if (name === failBoundary) throw new Error(`Induced scaffold failure at ${name}`)
        },
      }
    : undefined
  const result = await runTradaAppScaffold({ ...options, testHooks })
  const verificationLabel = result.verified
    ? 'workspace build, lint, and architecture verified'
    : 'not yet verified'
  const resultLabel = result.mode === 'write'
    ? `Scaffold written (${verificationLabel})`
    : result.mode === 'recovered'
      ? `Scaffold transaction recovered (${verificationLabel})`
      : 'Dry-run scaffold plan'
  console.log(`${resultLabel}: ${result.entry.key}`)
  console.log(`Manifest: runtimeEnabled=${result.entry.runtimeEnabled}, grantable=${result.entry.grantable}`)
  for (const file of result.files) console.log(`- ${file}`)
  if (result.mode === 'dry-run') console.log('No files were written. Re-run with --write after reviewing this plan.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
