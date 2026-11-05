import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { evaluateAppManifestArtifacts } from '../../foundation/shared/scripts/generate-app-manifest.mjs'

import { json, manifestRelativePath } from './scaffold-trada-input.mjs'
import { canonicalCasArtifactDigests, journalGenerationFileName, ownershipMarkerFileName, readJournal, transactionPhaseRank, transactionRootRelativePath } from './scaffold-trada-journal.mjs'
import { assertNoSymlink, assertStableDirectory, authenticateOwnershipMarker, callBoundary, directoryIdentity, ensureDirectory, optionalLstat, readNoFollow, sha256 } from './scaffold-trada-fs.mjs'
import { identityBoundRenameDirectory } from './scaffold-trada-fs-transaction.mjs'
import { fileDigestNoFollow, listWorkspaceFiles, planFromJournal, retainAuthenticatedTransaction, validateManifestArtifactDirectoryStates, workspaceMatchesPlan, workspaceTreeMatchesPlan } from './scaffold-trada-transaction-inventory.mjs'
import { finishTransaction, rollbackTransaction, verificationFromJournal } from './scaffold-trada-transaction.mjs'

async function validateOwnedTransaction(root, transactionRelativePath, ownershipTokens, allowedPhases) {
  await assertNoSymlink(root, transactionRelativePath)
  const operationName = path.posix.basename(transactionRelativePath)
  const operationId = operationName.startsWith('.completed-')
    ? operationName.slice('.completed-'.length)
    : operationName.startsWith('.rolled-back-')
      ? operationName.slice('.rolled-back-'.length)
      : operationName
  const markerPath = path.join(root, transactionRelativePath, ownershipMarkerFileName)
  let markerFile
  try {
    markerFile = await readNoFollow(markerPath)
  } catch (error) {
    throw new Error(`Scaffold refuses transaction without a readable ownership marker: ${transactionRelativePath}`, { cause: error })
  }
  authenticateOwnershipMarker(markerFile.source, operationId, ownershipTokens)
  const journal = await readJournal(root, transactionRelativePath, operationId)
  if (journal.ownershipMarkerDigest !== markerFile.digest) {
    throw new Error(`Scaffold transaction ownership marker does not match its journal: ${operationId}`)
  }
  if (!allowedPhases.includes(journal.phase)) {
    throw new Error(`Scaffold transaction phase ${journal.phase} is invalid for this operation: ${operationId}`)
  }
  await assertStableDirectory(root, transactionRelativePath, journal.transactionDirectoryIdentity)
  await validateManifestArtifactDirectoryStates(root, transactionRelativePath, journal)

  const expectedFiles = [
    `${transactionRelativePath}/${ownershipMarkerFileName}`,
    ...Array.from(
      { length: journal.generation + 1 },
      (_, generation) => `${transactionRelativePath}/${journalGenerationFileName(generation)}`,
    ),
    ...journal.ownedInventory.map((item) => `${transactionRelativePath}/${item.path}`),
  ].sort()
  const actualFiles = await listWorkspaceFiles(root, transactionRelativePath)
  let transitionedInventoryPrefix
  let acceptedRollbackTransition = false
  let acceptedCasTransition
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    const transitionLayer = journal.phase === 'staged' && journal.nextAction === 'frontend-workspace'
      ? 'frontend'
      : journal.phase === 'frontend-committed' && journal.nextAction === 'backend-workspace'
        ? 'backend'
        : undefined
    if (transitionLayer) {
      const plan = planFromJournal(root, journal)
      const workspace = plan.entry[transitionLayer].workspace
      const transitionedFiles = expectedFiles
        .filter((relativePath) => !relativePath.startsWith(`${transactionRelativePath}/stage/${workspace}/`))
      const visibleWorkspace = await optionalLstat(path.join(root, workspace))
      if (
        visibleWorkspace?.isDirectory() &&
        JSON.stringify(actualFiles) === JSON.stringify(transitionedFiles) &&
        await workspaceMatchesPlan(plan, workspace)
      ) {
        transitionedInventoryPrefix = `stage/${workspace}/`
      }
    }
    const rollbackLayer = journal.phase === 'rolling-back' && journal.nextAction === 'quarantine-frontend'
      ? 'frontend'
      : journal.phase === 'rolling-back' && journal.nextAction === 'quarantine-backend'
        ? 'backend'
        : undefined
    if (!transitionedInventoryPrefix && rollbackLayer) {
      const plan = planFromJournal(root, journal)
      const workspace = plan.entry[rollbackLayer].workspace
      const rollbackWorkspace = `${transactionRelativePath}/rollback/${rollbackLayer}`
      const rollbackFiles = [...plan.files]
        .filter(([relativePath]) => relativePath.startsWith(`${workspace}/`))
        .map(([relativePath]) => `${rollbackWorkspace}${relativePath.slice(workspace.length)}`)
      const transitionedFiles = [...expectedFiles, ...rollbackFiles].sort()
      if (
        JSON.stringify(actualFiles) === JSON.stringify(transitionedFiles) &&
        await workspaceTreeMatchesPlan(plan, rollbackWorkspace, workspace)
      ) {
        acceptedRollbackTransition = true
      }
    }
    if (!transitionedInventoryPrefix && !acceptedRollbackTransition) {
      const allowedCasArtifacts = canonicalCasArtifactDigests(journal)
      for (const [ownedPath, digest] of allowedCasArtifacts) {
        if (!ownedPath.endsWith('.old')) continue
        const nextPath = ownedPath.replace(/\.old$/, '.next')
        const isMissingOriginalRetirement = /^cas\/rollback-artifact-\d+\.old$/.test(ownedPath) &&
          journal.manifestArtifacts[Number(/rollback-artifact-(\d+)/.exec(ownedPath)?.[1])]?.originalMissing === true
        if (!isMissingOriginalRetirement && !journal.ownedInventory.some((item) => item.path === nextPath)) continue
        const transitionedFiles = [...expectedFiles, `${transactionRelativePath}/${ownedPath}`].sort()
        if (JSON.stringify(actualFiles) !== JSON.stringify(transitionedFiles)) continue
        if (await fileDigestNoFollow(path.join(root, transactionRelativePath, ownedPath)) === digest) {
          acceptedCasTransition = ownedPath
          break
        }
      }
    }
    if (!transitionedInventoryPrefix && !acceptedRollbackTransition && !acceptedCasTransition) {
      throw new Error(`Scaffold transaction has an unexpected or incomplete phase inventory: ${operationId}`)
    }
  }
  for (const item of journal.ownedInventory) {
    if (transitionedInventoryPrefix && item.path.startsWith(transitionedInventoryPrefix)) continue
    const digest = await fileDigestNoFollow(path.join(root, transactionRelativePath, item.path))
    if (digest !== item.digest) {
      throw new Error(`Scaffold transaction owned file changed after journaling: ${item.path}`)
    }
  }
  await assertStableDirectory(root, transactionRelativePath, journal.transactionDirectoryIdentity)
  return journal
}

async function promoteCreatingTransaction(root, creatingRelativePath, operationId, ownershipTokens, hooks) {
  const markerRelativePath = `${creatingRelativePath}/${ownershipMarkerFileName}`
  let markerFile
  try {
    markerFile = await readNoFollow(path.join(root, markerRelativePath))
  } catch (error) {
    throw new Error(`Scaffold refuses foreign creating transaction without a readable ownership marker: ${creatingRelativePath}`, { cause: error })
  }
  authenticateOwnershipMarker(markerFile.source, operationId, ownershipTokens)
  const journal = await readJournal(root, creatingRelativePath, operationId)
  if (journal.phase !== 'staged' || journal.ownershipMarkerDigest !== markerFile.digest) {
    throw new Error(`Scaffold creating transaction marker or journal does not match: ${operationId}`)
  }
  await assertStableDirectory(root, creatingRelativePath, journal.transactionDirectoryIdentity)

  const expectedFiles = [
    markerRelativePath,
    ...Array.from(
      { length: journal.generation + 1 },
      (_, generation) => `${creatingRelativePath}/${journalGenerationFileName(generation)}`,
    ),
    ...journal.ownedInventory.map((item) => `${creatingRelativePath}/${item.path}`),
  ].sort()
  const actualFiles = await listWorkspaceFiles(root, creatingRelativePath)
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error(`Scaffold creating transaction has an unexpected or incomplete file inventory: ${operationId}`)
  }
  for (const item of journal.ownedInventory) {
    const digest = await fileDigestNoFollow(path.join(root, creatingRelativePath, item.path))
    if (digest !== item.digest) {
      throw new Error(`Scaffold creating transaction owned file changed after journaling: ${item.path}`)
    }
  }

  const plan = planFromJournal(root, journal)
  for (const layer of ['frontend', 'backend']) {
    const stagedWorkspace = `${creatingRelativePath}/stage/${plan.entry[layer].workspace}`
    await assertStableDirectory(root, stagedWorkspace, journal.stagedDirectoryIdentities[layer])
    if (!(await workspaceTreeMatchesPlan(plan, stagedWorkspace, plan.entry[layer].workspace))) {
      throw new Error(`Scaffold creating transaction has invalid ${layer} staged content: ${operationId}`)
    }
  }

  const transactionRelativePath = `${transactionRootRelativePath}/${operationId}`
  const creatingIdentity = journal.transactionDirectoryIdentity
  const transactionRootIdentity = await directoryIdentity(root, transactionRootRelativePath)
  await identityBoundRenameDirectory({
    root,
    sourceRelativePath: creatingRelativePath,
    destinationRelativePath: transactionRelativePath,
    expectedSourceIdentity: creatingIdentity,
    expectedSourceParentIdentity: transactionRootIdentity,
    expectedDestinationParentIdentity: transactionRootIdentity,
    async beforeMutation() {
      await callBoundary(hooks, 'transaction:before-journal-rename', { root, transactionRelativePath })
      await assertStableDirectory(root, transactionRootRelativePath, transactionRootIdentity)
      await assertStableDirectory(root, creatingRelativePath, creatingIdentity)
      if (await optionalLstat(path.join(root, transactionRelativePath))) {
        throw new Error(`Scaffold transaction target appeared concurrently: ${operationId}`)
      }
    },
  })
  return { journal, transactionRelativePath }
}

async function manifestArtifactEvaluationOptions(root) {
  const contractsRoot = path.join(root, 'trada/foundation/contracts')
  const contractsStat = await optionalLstat(contractsRoot)
  if (!contractsStat) return { contractsRoot: undefined, includeSharedDist: true, includeContractsDist: false }
  if (contractsStat.isSymbolicLink() || !contractsStat.isDirectory()) {
    throw new Error('Manifest artifact contracts root is not a real directory')
  }
  return { contractsRoot, includeSharedDist: true, includeContractsDist: true }
}

async function assertCompletedTransactionLiveState(plan) {
  for (const layer of ['frontend', 'backend']) {
    const workspace = plan.entry[layer].workspace
    if (!(await workspaceTreeMatchesPlan(plan, workspace, workspace))) {
      throw new Error(`Completed scaffold live ${layer} workspace no longer matches its transaction`)
    }
  }
  for (const [relativePath, expectedSource] of [
    [manifestRelativePath, plan.nextManifestSource],
    ['package.json', plan.nextRootPackageSource],
    ...plan.manifestArtifacts.map((artifact) => [artifact.relativePath, artifact.nextSource]),
  ]) {
    let current
    try {
      current = await readNoFollow(path.join(plan.root, relativePath))
    } catch (error) {
      throw new Error(`Completed scaffold live artifact is missing or unsafe: ${relativePath}`, { cause: error })
    }
    if (current.source !== expectedSource) {
      throw new Error(`Completed scaffold live artifact no longer matches its transaction: ${relativePath}`)
    }
  }
  const artifacts = await evaluateAppManifestArtifacts(
    path.join(plan.root, 'trada/foundation/shared'),
    await manifestArtifactEvaluationOptions(plan.root),
  )
  if (!artifacts.ok) {
    throw new Error(`Completed scaffold live generated artifacts are stale: ${artifacts.staleFiles.join(', ')}`)
  }
}

async function recoverCompletedTransaction(root, transactionRelativePath, operationId, hooks, ownershipTokens, requestedEntry) {
  const journal = await validateOwnedTransaction(root, transactionRelativePath, ownershipTokens, ['checks-complete'])
  if (journal.operationId !== operationId) throw new Error('Completed scaffold transaction identity mismatch')
  const plan = planFromJournal(root, journal)
  if (plan.entry.key === requestedEntry.key) {
    if (
      journal.requestDigest !== sha256(json(requestedEntry)) ||
      json(plan.entry) !== json(requestedEntry)
    ) {
      throw new Error(`Completed scaffold request does not match the retained ${requestedEntry.key} transaction`)
    }
    await assertCompletedTransactionLiveState(plan)
  }
  const verification = verificationFromJournal(journal)
  await callBoundary(hooks, 'recovery:before-completed-cleanup', { root, transactionRelativePath })
  await retainAuthenticatedTransaction({
    root,
    transactionRelativePath,
    ownershipTokens,
    allowedPhases: ['checks-complete'],
    hooks,
    finalBoundary: 'recovery:after-final-validate-before-retain',
  })
  return { mode: 'recovered', entry: plan.entry, files: plan.filePaths, ...verification }
}

async function recoverPendingTransactions(root, hooks, ownershipTokens, requestedEntry) {
  await ensureDirectory(root, transactionRootRelativePath)
  const recovered = []
  for (const entry of await readdir(path.join(root, transactionRootRelativePath), { withFileTypes: true })) {
    const transactionRelativePath = `${transactionRootRelativePath}/${entry.name}`
    const entryStat = await lstat(path.join(root, transactionRelativePath))
    if (entryStat.isSymbolicLink()) throw new Error(`Scaffold transaction path is a symbolic link: ${entry.name}`)
    if (!entryStat.isDirectory()) throw new Error(`Unsupported scaffold transaction entry: ${entry.name}`)
    if (entry.name.startsWith('.creating-')) {
      const operationId = entry.name.slice('.creating-'.length)
      const promoted = await promoteCreatingTransaction(
        root,
        transactionRelativePath,
        operationId,
        ownershipTokens,
        hooks,
      )
      recovered.push(await finishTransaction(
        root,
        promoted.transactionRelativePath,
        promoted.journal,
        hooks,
        ownershipTokens,
      ))
      continue
    }
    if (entry.name.startsWith('.completed-')) {
      recovered.push(await recoverCompletedTransaction(
        root,
        transactionRelativePath,
        entry.name.slice('.completed-'.length),
        hooks,
        ownershipTokens,
        requestedEntry,
      ))
      continue
    }
    if (entry.name.startsWith('.rolled-back-')) {
      await retainAuthenticatedTransaction({
        root,
        transactionRelativePath,
        ownershipTokens,
        allowedPhases: ['rollback-ready'],
        hooks,
        finalBoundary: 'rollback-tombstone:validate',
      })
      continue
    }
    const journal = await validateOwnedTransaction(
      root,
      transactionRelativePath,
      ownershipTokens,
      [...Object.keys(transactionPhaseRank), 'rolling-back', 'rollback-ready'],
    )
    if (journal.phase === 'rolling-back') {
      await rollbackTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens)
      continue
    }
    if (journal.phase === 'rollback-ready') {
      const rolledBackRelativePath = `${transactionRootRelativePath}/.rolled-back-${journal.operationId}`
      if (await optionalLstat(path.join(root, rolledBackRelativePath))) {
        throw new Error(`Rolled-back scaffold transaction marker already exists: ${journal.operationId}`)
      }
      await assertStableDirectory(root, transactionRelativePath, journal.transactionDirectoryIdentity)
      const transactionRootIdentity = await directoryIdentity(root, transactionRootRelativePath)
      await identityBoundRenameDirectory({
        root,
        sourceRelativePath: transactionRelativePath,
        destinationRelativePath: rolledBackRelativePath,
        expectedSourceIdentity: journal.transactionDirectoryIdentity,
        expectedSourceParentIdentity: transactionRootIdentity,
        expectedDestinationParentIdentity: transactionRootIdentity,
      })
      await retainAuthenticatedTransaction({
        root,
        transactionRelativePath: rolledBackRelativePath,
        ownershipTokens,
        allowedPhases: ['rollback-ready'],
        hooks,
        finalBoundary: 'rollback-recovery:after-final-validate-before-retain',
      })
      continue
    }
    recovered.push(await finishTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens))
  }
  return recovered
}

export { manifestArtifactEvaluationOptions, promoteCreatingTransaction, recoverPendingTransactions, validateOwnedTransaction }
