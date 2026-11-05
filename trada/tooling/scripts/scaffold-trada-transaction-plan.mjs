import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { regenerateAppManifestArtifacts } from '../../foundation/shared/scripts/generate-app-manifest.mjs'

import { assertNoSymlink, directoryIdentity, optionalLstat, readNoFollow, relativeParent, sha256 } from './scaffold-trada-fs.mjs'

async function listRegularFilesUnder(root, relativePath) {
  const files = []
  async function visit(currentRelativePath) {
    for (const entry of await readdir(path.join(root, currentRelativePath), { withFileTypes: true })) {
      const entryRelativePath = path.posix.join(currentRelativePath, entry.name)
      if (entry.isDirectory()) await visit(entryRelativePath)
      else if (entry.isFile()) files.push(entryRelativePath)
      else throw new Error(`Manifest artifact staging contains an unsupported entry: ${entryRelativePath}`)
    }
  }
  await visit(relativePath)
  return files.sort()
}

async function assertManifestArtifactStagingTreeSafe(root, label) {
  async function visit(currentRelativePath) {
    const current = currentRelativePath ? path.join(root, currentRelativePath) : root
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const entryRelativePath = currentRelativePath
        ? path.posix.join(currentRelativePath, entry.name)
        : entry.name
      if (entry.isDirectory()) await visit(entryRelativePath)
      else if (!entry.isFile()) {
        throw new Error(`Manifest artifact staging ${label} contains a symbolic link or unsupported entry: ${entryRelativePath}`)
      }
    }
  }
  await visit('')
}

async function prepareManifestArtifactPlan(plan) {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'trada-scaffold-artifacts-'))
  const temporarySharedRoot = path.join(temporaryRoot, 'shared')
  const repositorySharedRoot = path.join(plan.root, 'trada/foundation/shared')
  const repositoryContractsRoot = path.join(plan.root, 'trada/foundation/contracts')
  const contractsStat = await optionalLstat(repositoryContractsRoot)
  if (contractsStat && (contractsStat.isSymbolicLink() || !contractsStat.isDirectory())) {
    throw new Error('Manifest artifact contracts root is not a real directory')
  }
  const hasContracts = Boolean(contractsStat?.isDirectory() && !contractsStat.isSymbolicLink())
  const temporaryContractsRoot = hasContracts ? path.join(temporaryRoot, 'contracts') : undefined
  try {
    await cp(repositorySharedRoot, temporarySharedRoot, {
      recursive: true,
      dereference: false,
      verbatimSymlinks: true,
    })
    if (hasContracts) {
      await cp(repositoryContractsRoot, temporaryContractsRoot, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
      })
    }
    await assertManifestArtifactStagingTreeSafe(temporarySharedRoot, 'shared copy')
    if (temporaryContractsRoot) {
      await assertManifestArtifactStagingTreeSafe(temporaryContractsRoot, 'contracts copy')
    }
    await writeFile(path.join(temporarySharedRoot, 'src/app-manifest.json'), plan.nextManifestSource)
    await regenerateAppManifestArtifacts(temporarySharedRoot, {
      contractsRoot: temporaryContractsRoot,
    })

    const stagedPaths = [
      ['trada/foundation/shared/src/appManifest.generated.ts', path.join(temporarySharedRoot, 'src/appManifest.generated.ts')],
      ...await listRegularFilesUnder(temporarySharedRoot, 'dist').then((files) => files.map((relativePath) => [
        `trada/foundation/shared/${relativePath}`,
        path.join(temporarySharedRoot, relativePath),
      ])),
    ]
    if (temporaryContractsRoot) {
      stagedPaths.push(
        ['trada/foundation/contracts/src/appManifest.generated.ts', path.join(temporaryContractsRoot, 'src/appManifest.generated.ts')],
        ...await listRegularFilesUnder(temporaryContractsRoot, 'dist').then((files) => files.map((relativePath) => [
          `trada/foundation/contracts/${relativePath}`,
          path.join(temporaryContractsRoot, relativePath),
        ])),
      )
    }

    const artifacts = []
    const parentStates = new Map()
    for (const [relativePath, stagedPath] of stagedPaths) {
      await assertNoSymlink(plan.root, relativePath)
      const parentRelativePath = relativeParent(relativePath)
      let parentState = parentStates.get(parentRelativePath)
      if (!parentState) {
        const segments = parentRelativePath.split('/').filter(Boolean)
        let existingAncestorRelativePath = ''
        let missingParentRelativePath
        for (const segment of segments) {
          const candidate = existingAncestorRelativePath
            ? `${existingAncestorRelativePath}/${segment}`
            : segment
          const candidateStat = await optionalLstat(path.join(plan.root, candidate))
          if (!candidateStat) {
            missingParentRelativePath = candidate
            break
          }
          if (candidateStat.isSymbolicLink() || !candidateStat.isDirectory()) {
            throw new Error(`Manifest artifact parent is not a real directory: ${candidate}`)
          }
          existingAncestorRelativePath = candidate
        }
        parentState = {
          parentOriginallyMissing: Boolean(missingParentRelativePath),
          parentIdentity: missingParentRelativePath
            ? null
            : await directoryIdentity(plan.root, parentRelativePath),
          missingParentRelativePath: missingParentRelativePath ?? null,
          existingAncestorRelativePath,
          existingAncestorIdentity: await directoryIdentity(plan.root, existingAncestorRelativePath),
        }
        parentStates.set(parentRelativePath, parentState)
      }
      let original
      try {
        original = await readNoFollow(path.join(plan.root, relativePath))
      } catch (error) {
        if (!error || typeof error !== 'object' || error.code !== 'ENOENT') throw error
      }
      const nextSource = await readFile(stagedPath, 'utf8')
      if (original?.source === nextSource) continue
      artifacts.push({
        relativePath,
        originalMissing: !original,
        originalSource: original?.source ?? null,
        originalDigest: original?.digest ?? null,
        nextSource,
        nextDigest: sha256(nextSource),
        parentOriginallyMissing: parentState.parentOriginallyMissing,
        parentIdentity: parentState.parentIdentity,
        missingParentRelativePath: parentState.missingParentRelativePath,
        missingParentGroup: null,
        existingAncestorRelativePath: parentState.existingAncestorRelativePath,
        existingAncestorIdentity: parentState.existingAncestorIdentity,
      })
    }
    return artifacts.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}

export { prepareManifestArtifactPlan }
