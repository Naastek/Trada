import { randomBytes } from 'node:crypto'
import path from 'node:path'

import { isRecord, manifestRelativePath } from './scaffold-trada-input.mjs'
import { journalFromPlan, ownershipMarkerFileName, persistJournal, transactionPhaseRank, transactionRootRelativePath, updateJournal } from './scaffold-trada-journal.mjs'
import { assertNoSymlink, assertStableDirectory, callBoundary, createDirectoryExclusive, createOwnershipMarker, directoryIdentity, ensureDirectory, optionalLstat, relativeParent, sha256, writeDurableNewFile } from './scaffold-trada-fs.mjs'
import { compareAndSwapFile, currentSourceStatus, identityBoundRenameDirectory, retireCreatedFile } from './scaffold-trada-fs-transaction.mjs'
import { captureOwnedInventory, listWorkspaceFiles, planFromJournal, retainAuthenticatedTransaction, stageMissingManifestArtifactParents, workspaceMatchesPlan, workspaceTreeMatchesPlan, writeStagedFiles } from './scaffold-trada-transaction-inventory.mjs'
import { promoteCreatingTransaction, validateOwnedTransaction } from './scaffold-trada-transaction-recovery.mjs'
import { activateScaffoldLockToken } from './scaffold-trada-lock.mjs'
import { verifyGeneratedScaffold } from './scaffold-trada-verify.mjs'

async function ensureWorkspaceCommitted({ plan, journal, transactionRelativePath, layer, hooks }) {
  const workspace = plan.entry[layer].workspace
  const destination = path.join(plan.root, workspace)
  const stagedWorkspace = `${transactionRelativePath}/stage/${workspace}`
  const stagedAbsolute = path.join(plan.root, stagedWorkspace)
  const destinationStat = await optionalLstat(destination)
  const stagedStat = await optionalLstat(stagedAbsolute)
  if (destinationStat) {
    await assertNoSymlink(plan.root, workspace)
    if (!destinationStat.isDirectory() || !(await workspaceMatchesPlan(plan, workspace))) {
      throw new Error(`Existing ${layer} workspace does not match the pending scaffold transaction`)
    }
    if (stagedStat) throw new Error(`Pending ${layer} workspace exists in both staging and destination`)
    const committedPhase = `${layer}-committed`
    if (transactionPhaseRank[journal.phase] < transactionPhaseRank[committedPhase]) {
      await updateJournal(
        plan.root,
        transactionRelativePath,
        journal,
        committedPhase,
        layer === 'frontend' ? 'backend-workspace' : 'manifest',
        hooks,
      )
    }
    return
  }
  if (!stagedStat || !stagedStat.isDirectory()) {
    throw new Error(`Pending ${layer} workspace is missing from staging and destination`)
  }

  const parentRelative = path.posix.dirname(workspace)
  const expectedParent = layer === 'frontend'
    ? plan.directoryIdentities.frontendApps
    : plan.directoryIdentities.backendApps
  const expectedStagedWorkspace = journal.stagedDirectoryIdentities?.[layer]
  await updateJournal(plan.root, transactionRelativePath, journal, journal.phase, `${layer}-workspace`, hooks)
  await identityBoundRenameDirectory({
    root: plan.root,
    sourceRelativePath: stagedWorkspace,
    destinationRelativePath: workspace,
    expectedSourceIdentity: expectedStagedWorkspace,
    expectedDestinationParentIdentity: expectedParent,
    async beforeMutation() {
      await callBoundary(hooks, `${layer}-workspace:before-rename`, { root: plan.root, workspace })
      await assertStableDirectory(plan.root, parentRelative, expectedParent)
      await assertStableDirectory(plan.root, stagedWorkspace, expectedStagedWorkspace)
      if (!(await workspaceTreeMatchesPlan(plan, stagedWorkspace, workspace))) {
        throw new Error(`Pending ${layer} workspace failed staged-content verification`)
      }
      if (await optionalLstat(destination)) throw new Error(`Scaffold target appeared concurrently: ${workspace}`)
    },
  })
  await assertStableDirectory(plan.root, parentRelative, expectedParent)
  if (!(await workspaceMatchesPlan(plan, workspace))) throw new Error(`Committed ${layer} workspace failed verification`)
  await callBoundary(hooks, `${layer}-workspace:after-rename-before-journal`, { root: plan.root, workspace })
  await updateJournal(plan.root, transactionRelativePath, journal, `${layer}-committed`, layer === 'frontend' ? 'backend-workspace' : 'manifest', hooks)
  await callBoundary(hooks, `${layer}-workspace:committed`, { root: plan.root, workspace })
}

async function commitJsonFile({
  plan,
  journal,
  transactionRelativePath,
  relativePath,
  originalSource,
  nextSource,
  parentIdentity,
  boundaryName,
  nextPhase,
  nextAction,
  hooks,
}) {
  const status = await currentSourceStatus(path.join(plan.root, relativePath), originalSource, nextSource)
  if (status === 'concurrent') throw new Error(`${relativePath} contains a concurrent edit; transaction preserved`)
  if (status === 'original' || status === 'missing') {
    await compareAndSwapFile({
      root: plan.root,
      transactionRelativePath,
      journal,
      relativePath,
      expectedSource: originalSource,
      nextSource,
      parentIdentity,
      boundaryName,
      hooks,
    })
  }
  if (transactionPhaseRank[journal.phase] < transactionPhaseRank[nextPhase]) {
    await updateJournal(plan.root, transactionRelativePath, journal, nextPhase, nextAction, hooks)
    await callBoundary(hooks, `${boundaryName}:committed`, { root: plan.root, relativePath })
  }
}

function verificationFromJournal(journal) {
  const verification = journal.verification
  if (
    !isRecord(verification) ||
    verification.verified !== true ||
    verification.architectureVerified !== true ||
    verification.verificationLevel !== 'workspace' ||
    !isRecord(verification.workspaceVerification) ||
    verification.workspaceVerification.status !== 'passed'
  ) {
    throw new Error('Scaffold checks-complete journal is missing its successful workspace verification')
  }
  return verification
}

async function cleanupVerifiedTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens, verification) {
  journal.verification = verification
  if (journal.phase !== 'checks-complete') {
    await updateJournal(root, transactionRelativePath, journal, 'checks-complete', 'cleanup', hooks)
  }
  await callBoundary(hooks, 'transaction:checks-complete', { root, transactionRelativePath, verification })
  journal = await validateOwnedTransaction(root, transactionRelativePath, ownershipTokens, ['checks-complete'])
  const completedRelativePath = `${transactionRootRelativePath}/.completed-${journal.operationId}`
  const transactionRootIdentity = await assertStableDirectory(root, transactionRootRelativePath)
  if (await optionalLstat(path.join(root, completedRelativePath))) {
    throw new Error(`Completed scaffold transaction marker already exists: ${journal.operationId}`)
  }
  await assertStableDirectory(root, transactionRelativePath, journal.transactionDirectoryIdentity)
  await identityBoundRenameDirectory({
    root,
    sourceRelativePath: transactionRelativePath,
    destinationRelativePath: completedRelativePath,
    expectedSourceIdentity: journal.transactionDirectoryIdentity,
    expectedSourceParentIdentity: transactionRootIdentity,
    expectedDestinationParentIdentity: transactionRootIdentity,
  })
  await callBoundary(hooks, 'transaction:cleanup-committed', { root, transactionRelativePath: completedRelativePath, verification })
  await retainAuthenticatedTransaction({
    root,
    transactionRelativePath: completedRelativePath,
    ownershipTokens,
    allowedPhases: ['checks-complete'],
    hooks,
    finalBoundary: 'transaction:after-final-validate-before-retain',
  })
}

async function ensureManifestArtifactDirectoryCommitted(plan, journal, transactionRelativePath, directory, hooks) {
  const stagedRelativePath = `${transactionRelativePath}/${directory.stagedRelativePath}`
  const liveRelativePath = directory.liveRelativePath
  const [stagedStat, liveStat] = await Promise.all([
    optionalLstat(path.join(plan.root, stagedRelativePath)),
    optionalLstat(path.join(plan.root, liveRelativePath)),
  ])
  if (liveStat) {
    if (stagedStat || liveStat.isSymbolicLink() || !liveStat.isDirectory()) {
      throw new Error(`Manifest artifact parent appeared concurrently: ${liveRelativePath}`)
    }
    await assertStableDirectory(plan.root, liveRelativePath, directory.stagedIdentity)
    return
  }
  if (!stagedStat || stagedStat.isSymbolicLink() || !stagedStat.isDirectory()) {
    throw new Error(`Staged manifest artifact parent is missing or unsafe: ${stagedRelativePath}`)
  }
  await assertStableDirectory(plan.root, stagedRelativePath, directory.stagedIdentity)
  await assertStableDirectory(
    plan.root,
    directory.existingAncestorRelativePath,
    directory.existingAncestorIdentity,
  )
  const sourceParentRelativePath = relativeParent(stagedRelativePath)
  const sourceParentIdentity = await directoryIdentity(plan.root, sourceParentRelativePath)
  await identityBoundRenameDirectory({
    root: plan.root,
    sourceRelativePath: stagedRelativePath,
    destinationRelativePath: liveRelativePath,
    expectedSourceIdentity: directory.stagedIdentity,
    expectedSourceParentIdentity: sourceParentIdentity,
    expectedDestinationParentIdentity: directory.existingAncestorIdentity,
  })
  await callBoundary(hooks, `manifest-parent-${directory.index}:after-rename-before-journal`, {
    root: plan.root,
    relativePath: liveRelativePath,
  })
  await updateJournal(plan.root, transactionRelativePath, journal, journal.phase, journal.nextAction, hooks)
}

async function retainMissingManifestArtifactDirectory(plan, journal, transactionRelativePath, directory, hooks) {
  const stagedRelativePath = `${transactionRelativePath}/${directory.stagedRelativePath}`
  const liveRelativePath = directory.liveRelativePath
  const retainedRelativePath = `${transactionRelativePath}/${directory.retainedRelativePath}`
  const [stagedStat, liveStat, retainedStat] = await Promise.all([
    optionalLstat(path.join(plan.root, stagedRelativePath)),
    optionalLstat(path.join(plan.root, liveRelativePath)),
    optionalLstat(path.join(plan.root, retainedRelativePath)),
  ])
  if (retainedStat) {
    if (stagedStat || liveStat || retainedStat.isSymbolicLink() || !retainedStat.isDirectory()) {
      throw new Error(`Retained manifest artifact parent has an ambiguous state: ${directory.liveRelativePath}`)
    }
    await assertStableDirectory(plan.root, retainedRelativePath, directory.stagedIdentity)
    return
  }
  const sourceRelativePath = liveStat ? liveRelativePath : stagedRelativePath
  const sourceStat = liveStat ?? stagedStat
  if (!sourceStat || (stagedStat && liveStat) || sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
    throw new Error(`Manifest artifact parent cannot be safely retained: ${directory.liveRelativePath}`)
  }
  if ((await listWorkspaceFiles(plan.root, sourceRelativePath)).length > 0) {
    throw new Error(`Manifest artifact parent contains FOREIGN or unretired files: ${directory.liveRelativePath}`)
  }
  await assertStableDirectory(plan.root, sourceRelativePath, directory.stagedIdentity)
  const sourceParentRelativePath = relativeParent(sourceRelativePath)
  const destinationParentRelativePath = relativeParent(retainedRelativePath)
  const [sourceParentIdentity, destinationParentIdentity] = await Promise.all([
    directoryIdentity(plan.root, sourceParentRelativePath),
    directoryIdentity(plan.root, destinationParentRelativePath),
  ])
  await identityBoundRenameDirectory({
    root: plan.root,
    sourceRelativePath,
    destinationRelativePath: retainedRelativePath,
    expectedSourceIdentity: directory.stagedIdentity,
    expectedSourceParentIdentity: sourceParentIdentity,
    expectedDestinationParentIdentity: destinationParentIdentity,
  })
  await callBoundary(hooks, `rollback-manifest-parent-${directory.index}:after-rename-before-journal`, {
    root: plan.root,
    relativePath: directory.liveRelativePath,
  })
  await updateJournal(plan.root, transactionRelativePath, journal, journal.phase, journal.nextAction, hooks)
}

async function finishTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens) {
  journal = await validateOwnedTransaction(
    root,
    transactionRelativePath,
    ownershipTokens,
    Object.keys(transactionPhaseRank),
  )
  const plan = planFromJournal(root, journal)
  if (journal.phase === 'checks-complete') {
    const verification = verificationFromJournal(journal)
    await cleanupVerifiedTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens, verification)
    return { mode: 'recovered', entry: plan.entry, files: plan.filePaths, ...verification }
  }
  await assertStableDirectory(root, '', plan.directoryIdentities.root)
  await ensureWorkspaceCommitted({ plan, journal, transactionRelativePath, layer: 'frontend', hooks })
  await ensureWorkspaceCommitted({ plan, journal, transactionRelativePath, layer: 'backend', hooks })
  await commitJsonFile({
    plan,
    journal,
    transactionRelativePath,
    relativePath: manifestRelativePath,
    originalSource: plan.manifestSource,
    nextSource: plan.nextManifestSource,
    parentIdentity: plan.directoryIdentities.sharedSource,
    boundaryName: 'manifest',
    nextPhase: 'manifest-committed',
    nextAction: 'root-package',
    hooks,
  })
  await commitJsonFile({
    plan,
    journal,
    transactionRelativePath,
    relativePath: 'package.json',
    originalSource: plan.rootPackageSource,
    nextSource: plan.nextRootPackageSource,
    parentIdentity: plan.directoryIdentities.root,
    boundaryName: 'root-package',
    nextPhase: 'root-package-committed',
    nextAction: 'manifest-artifacts',
    hooks,
  })

  if (transactionPhaseRank[journal.phase] < transactionPhaseRank['artifacts-committed']) {
    await updateJournal(root, transactionRelativePath, journal, journal.phase, 'manifest-artifacts', hooks)
    await callBoundary(hooks, 'manifest-artifacts:before-regenerate', { root })
    for (const directory of plan.manifestArtifactDirectories) {
      await ensureManifestArtifactDirectoryCommitted(plan, journal, transactionRelativePath, directory, hooks)
    }
    for (const [index, artifact] of plan.manifestArtifacts.entries()) {
      const status = await currentSourceStatus(
        path.join(root, artifact.relativePath),
        artifact.originalMissing ? undefined : artifact.originalSource,
        artifact.nextSource,
      )
      if (status === 'concurrent') {
        throw new Error(`${artifact.relativePath} contains a concurrent edit; manifest artifact transaction preserved`)
      }
      if (status === 'original' || status === 'missing') {
        await compareAndSwapFile({
          root,
          transactionRelativePath,
          journal,
          relativePath: artifact.relativePath,
          expectedSource: artifact.originalMissing ? undefined : artifact.originalSource,
          nextSource: artifact.nextSource,
          parentIdentity: artifact.parentIdentity,
          boundaryName: `artifact-${index}`,
          hooks,
        })
      }
    }
    await updateJournal(root, transactionRelativePath, journal, 'artifacts-committed', 'verify', hooks)
    await callBoundary(hooks, 'manifest-artifacts:committed', { root })
  }
  await callBoundary(hooks, 'transaction:before-verify', { root, transactionRelativePath })
  const verification = await verifyGeneratedScaffold(plan, transactionRelativePath, hooks)
  await cleanupVerifiedTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens, verification)
  return { mode: 'recovered', entry: plan.entry, files: plan.filePaths, ...verification }
}

async function quarantineWorkspace(plan, transactionRelativePath, layer, hooks) {
  const workspace = plan.entry[layer].workspace
  const target = path.join(plan.root, workspace)
  const rollbackTarget = `${transactionRelativePath}/rollback/${layer}`
  const rollbackStat = await optionalLstat(path.join(plan.root, rollbackTarget))
  if (!(await optionalLstat(target))) {
    if (rollbackStat && !(await workspaceTreeMatchesPlan(plan, rollbackTarget, workspace))) {
      throw new Error(`Rollback quarantine contains changed ${layer} workspace content`)
    }
    return
  }
  if (!(await workspaceMatchesPlan(plan, workspace))) {
    throw new Error(`${workspace} changed concurrently; refusing rollback deletion`)
  }
  if (rollbackStat) throw new Error(`Rollback quarantine target already exists: ${layer}`)
  const parentRelative = path.posix.dirname(workspace)
  const parentIdentity = layer === 'frontend'
    ? plan.directoryIdentities.frontendApps
    : plan.directoryIdentities.backendApps
  await ensureDirectory(plan.root, `${transactionRelativePath}/rollback`)
  const rollbackIdentity = await directoryIdentity(plan.root, `${transactionRelativePath}/rollback`)
  const workspaceIdentity = await directoryIdentity(plan.root, workspace)
  await assertStableDirectory(plan.root, parentRelative, parentIdentity)
  await assertStableDirectory(plan.root, `${transactionRelativePath}/rollback`, rollbackIdentity)
  if (await optionalLstat(path.join(plan.root, rollbackTarget))) {
    throw new Error(`Rollback quarantine target already exists: ${layer}`)
  }
  await identityBoundRenameDirectory({
    root: plan.root,
    sourceRelativePath: workspace,
    destinationRelativePath: rollbackTarget,
    expectedSourceIdentity: workspaceIdentity,
    expectedSourceParentIdentity: parentIdentity,
    expectedDestinationParentIdentity: rollbackIdentity,
  })
  await callBoundary(hooks, `rollback-${layer}:after-rename-before-journal`, { root: plan.root, workspace })
}

async function rollbackTransaction(root, transactionRelativePath, journal, hooks, ownershipTokens) {
  journal = await validateOwnedTransaction(
    root,
    transactionRelativePath,
    ownershipTokens,
    [...Object.keys(transactionPhaseRank), 'rolling-back'],
  )
  const plan = planFromJournal(root, journal)
  if (journal.phase !== 'rolling-back') {
    await updateJournal(root, transactionRelativePath, journal, 'rolling-back', 'restore-managed-files', hooks)
  }
  const rootStatus = await currentSourceStatus(path.join(root, 'package.json'), plan.rootPackageSource, plan.nextRootPackageSource)
  const manifestStatus = await currentSourceStatus(path.join(root, manifestRelativePath), plan.manifestSource, plan.nextManifestSource)
  const artifactStatuses = await Promise.all(plan.manifestArtifacts.map((artifact) => currentSourceStatus(
    path.join(root, artifact.relativePath),
    artifact.originalMissing ? undefined : artifact.originalSource,
    artifact.nextSource,
  )))
  if (rootStatus === 'concurrent' || manifestStatus === 'concurrent' || artifactStatuses.includes('concurrent')) {
    await updateJournal(root, transactionRelativePath, journal, 'conflict', 'manual-recovery', hooks)
    throw new Error('Scaffold rollback stopped because a managed package, manifest, or generated artifact contains concurrent edits; journal and workspaces were preserved')
  }
  for (let index = plan.manifestArtifacts.length - 1; index >= 0; index -= 1) {
    const artifact = plan.manifestArtifacts[index]
    if (artifact.originalMissing && artifactStatuses[index] === 'next') {
      await retireCreatedFile({
        root,
        transactionRelativePath,
        journal,
        relativePath: artifact.relativePath,
        expectedSource: artifact.nextSource,
        parentIdentity: artifact.parentIdentity,
        boundaryName: `rollback-artifact-${index}`,
        hooks,
      })
    } else if (!artifact.originalMissing && (artifactStatuses[index] === 'next' || artifactStatuses[index] === 'missing')) {
      await compareAndSwapFile({
        root,
        transactionRelativePath,
        journal,
        relativePath: artifact.relativePath,
        expectedSource: artifact.nextSource,
        nextSource: artifact.originalSource,
        parentIdentity: artifact.parentIdentity,
        boundaryName: `rollback-artifact-${index}`,
        hooks,
      })
    }
  }
  for (const directory of [...plan.manifestArtifactDirectories].reverse()) {
    await retainMissingManifestArtifactDirectory(plan, journal, transactionRelativePath, directory, hooks)
  }
  if (rootStatus === 'next' || rootStatus === 'missing') {
    await compareAndSwapFile({
      root,
      transactionRelativePath,
      journal,
      relativePath: 'package.json',
      expectedSource: plan.nextRootPackageSource,
      nextSource: plan.rootPackageSource,
      parentIdentity: plan.directoryIdentities.root,
      boundaryName: 'rollback-root-package',
      hooks,
    })
  }
  if (manifestStatus === 'next' || manifestStatus === 'missing') {
    await compareAndSwapFile({
      root,
      transactionRelativePath,
      journal,
      relativePath: manifestRelativePath,
      expectedSource: plan.nextManifestSource,
      nextSource: plan.manifestSource,
      parentIdentity: plan.directoryIdentities.sharedSource,
      boundaryName: 'rollback-manifest',
      hooks,
    })
  }
  const rollbackActions = ['restore-managed-files', 'quarantine-frontend', 'quarantine-backend', 'finalize-rollback']
  if (rollbackActions.indexOf(journal.nextAction) < rollbackActions.indexOf('quarantine-frontend')) {
    await updateJournal(root, transactionRelativePath, journal, 'rolling-back', 'quarantine-frontend', hooks)
  }
  await quarantineWorkspace(plan, transactionRelativePath, 'frontend', hooks)
  if (rollbackActions.indexOf(journal.nextAction) < rollbackActions.indexOf('quarantine-backend')) {
    await updateJournal(root, transactionRelativePath, journal, 'rolling-back', 'quarantine-backend', hooks)
  }
  await quarantineWorkspace(plan, transactionRelativePath, 'backend', hooks)
  if (rollbackActions.indexOf(journal.nextAction) < rollbackActions.indexOf('finalize-rollback')) {
    await updateJournal(root, transactionRelativePath, journal, 'rolling-back', 'finalize-rollback', hooks)
  }
  await updateJournal(root, transactionRelativePath, journal, 'rollback-ready', 'cleanup', hooks)
  await callBoundary(hooks, 'rollback:before-cleanup', { root, transactionRelativePath })
  const rolledBackRelativePath = `${transactionRootRelativePath}/.rolled-back-${journal.operationId}`
  if (await optionalLstat(path.join(root, rolledBackRelativePath))) {
    throw new Error(`Rolled-back scaffold transaction marker already exists: ${journal.operationId}`)
  }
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
    finalBoundary: 'rollback:after-final-validate-before-retain',
  })
}

async function prepareTransaction(plan, hooks, lock) {
  await activateScaffoldLockToken(plan.root, lock)
  await ensureDirectory(plan.root, transactionRootRelativePath)
  const operationId = `${plan.entry.key}-${Date.now()}-${randomBytes(6).toString('hex')}`
  const creatingName = `.creating-${operationId}`
  const creatingRelativePath = `${transactionRootRelativePath}/${creatingName}`
  const bootstrapRelativePath = `.codex-local/scaffold-bootstrap-${operationId}`
  const privateRootIdentity = await directoryIdentity(plan.root, '.codex-local')
  const transactionRootIdentity = await directoryIdentity(plan.root, transactionRootRelativePath)
  await createDirectoryExclusive(
    plan.root,
    '.codex-local',
    path.posix.basename(bootstrapRelativePath),
    0o700,
    privateRootIdentity,
  )
  const ownershipMarkerSource = createOwnershipMarker(operationId, lock.token)
  await writeDurableNewFile(
    plan.root,
    `${bootstrapRelativePath}/${ownershipMarkerFileName}`,
    ownershipMarkerSource,
  )
  await callBoundary(hooks, 'transaction:bootstrap-marker-durable-before-journal', {
    root: plan.root,
    bootstrapRelativePath,
  })
  await writeStagedFiles(plan.root, bootstrapRelativePath, plan.files)
  await stageMissingManifestArtifactParents(plan, bootstrapRelativePath)
  const journal = journalFromPlan(plan, operationId)
  journal.ownershipMarkerDigest = sha256(ownershipMarkerSource)
  journal.transactionDirectoryIdentity = await directoryIdentity(plan.root, bootstrapRelativePath)
  journal.stagedDirectoryIdentities = {
    frontend: await directoryIdentity(plan.root, `${bootstrapRelativePath}/stage/${plan.entry.frontend.workspace}`),
    backend: await directoryIdentity(plan.root, `${bootstrapRelativePath}/stage/${plan.entry.backend.workspace}`),
  }
  journal.ownedInventory = await captureOwnedInventory(plan.root, bootstrapRelativePath)
  await persistJournal(plan.root, bootstrapRelativePath, journal, hooks)
  await identityBoundRenameDirectory({
    root: plan.root,
    sourceRelativePath: bootstrapRelativePath,
    destinationRelativePath: creatingRelativePath,
    expectedSourceIdentity: journal.transactionDirectoryIdentity,
    expectedSourceParentIdentity: privateRootIdentity,
    expectedDestinationParentIdentity: transactionRootIdentity,
    async beforeMutation() {
      await callBoundary(hooks, 'transaction:before-bootstrap-publish', {
        root: plan.root,
        bootstrapRelativePath,
        creatingRelativePath,
      })
      await assertStableDirectory(plan.root, '.codex-local', privateRootIdentity)
      await assertStableDirectory(plan.root, transactionRootRelativePath, transactionRootIdentity)
      if (await optionalLstat(path.join(plan.root, creatingRelativePath))) {
        throw new Error(`Scaffold bootstrap target appeared concurrently: ${operationId}`)
      }
    },
  })
  const promoted = await promoteCreatingTransaction(
    plan.root,
    creatingRelativePath,
    operationId,
    lock.ownershipTokens,
    hooks,
  )
  const { transactionRelativePath } = promoted
  await callBoundary(hooks, 'transaction:journal-prepared', { root: plan.root, transactionRelativePath })
  return promoted
}

export { finishTransaction, prepareTransaction, rollbackTransaction, verificationFromJournal }
