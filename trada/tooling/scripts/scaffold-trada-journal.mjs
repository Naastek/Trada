import { readdir } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path from 'node:path'

import { isRecord, json, validateCurrentManifest, validateLabel } from './scaffold-trada-input.mjs'
import { callBoundary, identitiesEqual, readNoFollow, sha256, writeDurableNewFile } from './scaffold-trada-fs.mjs'
import { closeDirectoryFdMutation, finishDirectoryFdMutation, prepareDirectoryFdMutation } from './scaffold-trada-fs-transaction.mjs'
import { renderFiles } from './scaffold-trada-templates.mjs'
import { captureOwnedInventory } from './scaffold-trada-transaction-inventory.mjs'

const transactionRootRelativePath = '.codex-local/scaffold-transactions'

const journalGenerationPattern = /^journal\.(\d{6})\.json$/

const ownershipMarkerFileName = 'ownership.json'

const transactionPhaseRank = {
  staged: 0,
  'frontend-committed': 1,
  'backend-committed': 2,
  'manifest-committed': 3,
  'root-package-committed': 4,
  'artifacts-committed': 5,
  'checks-complete': 6,
}

function journalFromPlan(plan, operationId) {
  return {
    schemaVersion: 1,
    generation: 0,
    operationId,
    phase: 'staged',
    nextAction: 'frontend-workspace',
    entry: plan.entry,
    requestDigest: sha256(json(plan.entry)),
    files: [...plan.files],
    manifestSource: plan.manifestSource,
    manifestDigest: sha256(plan.manifestSource),
    nextManifestSource: plan.nextManifestSource,
    nextManifestDigest: sha256(plan.nextManifestSource),
    rootPackageSource: plan.rootPackageSource,
    rootPackageDigest: sha256(plan.rootPackageSource),
    nextRootPackageSource: plan.nextRootPackageSource,
    nextRootPackageDigest: sha256(plan.nextRootPackageSource),
    manifestArtifacts: plan.manifestArtifacts,
    manifestArtifactDirectories: plan.manifestArtifactDirectories ?? [],
    directoryIdentities: plan.directoryIdentities,
  }
}

function canonicalCasArtifactDigests(journal) {
  const artifacts = (journal.manifestArtifacts ?? []).flatMap((artifact, index) => artifact.originalMissing
    ? [
        [`cas/artifact-${index}.next`, artifact.nextDigest],
        [`cas/rollback-artifact-${index}.old`, artifact.nextDigest],
      ]
    : [
        [`cas/artifact-${index}.old`, artifact.originalDigest],
        [`cas/artifact-${index}.next`, artifact.nextDigest],
        [`cas/rollback-artifact-${index}.old`, artifact.nextDigest],
        [`cas/rollback-artifact-${index}.next`, artifact.originalDigest],
      ])
  return new Map([
    ['cas/manifest.old', sha256(journal.manifestSource)],
    ['cas/manifest.next', sha256(journal.nextManifestSource)],
    ['cas/root-package.old', sha256(journal.rootPackageSource)],
    ['cas/root-package.next', sha256(journal.nextRootPackageSource)],
    ['cas/rollback-manifest.old', sha256(journal.nextManifestSource)],
    ['cas/rollback-manifest.next', sha256(journal.manifestSource)],
    ['cas/rollback-root-package.old', sha256(journal.nextRootPackageSource)],
    ['cas/rollback-root-package.next', sha256(journal.rootPackageSource)],
    ...artifacts,
  ])
}

function journalGenerationFileName(generation) {
  return `journal.${String(generation).padStart(6, '0')}.json`
}

async function persistJournal(root, transactionRelativePath, journal, hooks) {
  const relativePath = `${transactionRelativePath}/${journalGenerationFileName(journal.generation)}`
  if (journal.generation === 0) {
    await writeDurableNewFile(root, relativePath, json(journal))
  } else {
    const source = json(journal)
    const stagingRelativePath = `.codex-local/scaffold-journal-staging/${journal.operationId}-${journal.generation}-${randomBytes(6).toString('hex')}.json`
    const publishRelativePath = `.codex-local/scaffold-publish-staging/journal-${journal.operationId}-${journal.generation}-${randomBytes(6).toString('hex')}.json`
    await writeDurableNewFile(root, stagingRelativePath, source)
    await writeDurableNewFile(root, publishRelativePath, source)
    const mutation = await prepareDirectoryFdMutation({
      root,
      sourceRelativePath: publishRelativePath,
      destinationRelativePath: relativePath,
      expectedDestinationParentIdentity: journal.transactionDirectoryIdentity,
    })
    let delegated = false
    try {
      await callBoundary(hooks, 'journal:after-next-durable-before-commit', {
        root,
        transactionRelativePath,
        generation: journal.generation,
        phase: journal.phase,
        nextAction: journal.nextAction,
        stagingRelativePath,
      })
      delegated = true
      await finishDirectoryFdMutation(mutation, 'rename')
    } finally {
      if (!delegated) await closeDirectoryFdMutation(mutation).catch(() => undefined)
    }
  }
}

async function updateJournal(root, transactionRelativePath, journal, phase, nextAction, hooks) {
  journal.phase = phase
  journal.nextAction = nextAction
  journal.ownedInventory = await captureOwnedInventory(root, transactionRelativePath)
  journal.generation += 1
  await persistJournal(root, transactionRelativePath, journal, hooks)
}

function validateJournalContents(journal, transactionRelativePath, expectedOperationId = path.posix.basename(transactionRelativePath)) {
  if (!isRecord(journal) || journal.schemaVersion !== 1 || !Array.isArray(journal.files) || !isRecord(journal.entry)) {
    throw new Error(`Invalid scaffold transaction journal: ${transactionRelativePath}`)
  }
  const operationId = expectedOperationId
  if (!Number.isInteger(journal.generation) || journal.generation < 0 || journal.generation > 999_999) {
    throw new Error(`Scaffold transaction journal has an invalid generation: ${transactionRelativePath}`)
  }
  if (journal.operationId !== operationId || !/^[a-z][a-z0-9-]*-\d+-[a-f0-9]{12}$/.test(operationId)) {
    throw new Error(`Scaffold transaction journal has an invalid operation identity: ${transactionRelativePath}`)
  }
  for (const [sourceField, digestField] of [
    ['manifestSource', 'manifestDigest'],
    ['nextManifestSource', 'nextManifestDigest'],
    ['rootPackageSource', 'rootPackageDigest'],
    ['nextRootPackageSource', 'nextRootPackageDigest'],
  ]) {
    if (typeof journal[sourceField] !== 'string' || journal[digestField] !== sha256(journal[sourceField])) {
      throw new Error(`Scaffold transaction journal failed its ${sourceField} integrity check`)
    }
  }
  if (!Array.isArray(journal.manifestArtifacts)) {
    throw new Error('Scaffold transaction journal is missing its manifest artifact inventory')
  }
  const manifestArtifactPaths = new Set()
  for (const artifact of journal.manifestArtifacts) {
    if (
      !isRecord(artifact) ||
      typeof artifact.relativePath !== 'string' ||
      !/^trada\/foundation\/(shared|contracts)\/(src\/appManifest\.generated\.ts|dist\/[A-Za-z0-9._/-]+)$/.test(artifact.relativePath) ||
      artifact.relativePath.split('/').some((segment) => segment === '' || segment === '.' || segment === '..') ||
      manifestArtifactPaths.has(artifact.relativePath) ||
      typeof artifact.originalMissing !== 'boolean' ||
      (artifact.originalMissing
        ? artifact.originalSource !== null || artifact.originalDigest !== null
        : typeof artifact.originalSource !== 'string' || artifact.originalDigest !== sha256(artifact.originalSource)) ||
      typeof artifact.nextSource !== 'string' ||
      artifact.nextDigest !== sha256(artifact.nextSource) ||
      typeof artifact.parentOriginallyMissing !== 'boolean' ||
      typeof artifact.existingAncestorRelativePath !== 'string' ||
      artifact.existingAncestorRelativePath.split('/').some((segment) => segment === '.' || segment === '..') ||
      !artifact.existingAncestorIdentity ||
      typeof artifact.existingAncestorIdentity.dev !== 'string' ||
      typeof artifact.existingAncestorIdentity.ino !== 'string' ||
      (artifact.parentOriginallyMissing
        ? !artifact.originalMissing ||
          typeof artifact.missingParentRelativePath !== 'string' ||
          !artifact.missingParentRelativePath ||
          !Number.isInteger(artifact.missingParentGroup) ||
          artifact.missingParentGroup < 0
        : artifact.missingParentRelativePath !== null || artifact.missingParentGroup !== null) ||
      !artifact.parentIdentity ||
      typeof artifact.parentIdentity.dev !== 'string' ||
      typeof artifact.parentIdentity.ino !== 'string'
    ) {
      throw new Error('Scaffold transaction journal contains an invalid manifest artifact inventory')
    }
    manifestArtifactPaths.add(artifact.relativePath)
  }
  if (!Array.isArray(journal.manifestArtifactDirectories)) {
    throw new Error('Scaffold transaction journal is missing its manifest artifact parent inventory')
  }
  for (const [index, directory] of journal.manifestArtifactDirectories.entries()) {
    if (
      !isRecord(directory) ||
      directory.index !== index ||
      typeof directory.liveRelativePath !== 'string' ||
      !/^trada\/foundation\/(shared|contracts)\/[A-Za-z0-9._/-]+$/.test(directory.liveRelativePath) ||
      directory.liveRelativePath.split('/').some((segment) => !segment || segment === '.' || segment === '..') ||
      directory.stagedRelativePath !== `cas/missing-parent-${index}` ||
      directory.retainedRelativePath !== `cas/rollback-missing-parent-${index}` ||
      typeof directory.existingAncestorRelativePath !== 'string' ||
      !directory.existingAncestorIdentity ||
      typeof directory.existingAncestorIdentity.dev !== 'string' ||
      typeof directory.existingAncestorIdentity.ino !== 'string' ||
      !directory.stagedIdentity ||
      typeof directory.stagedIdentity.dev !== 'string' ||
      typeof directory.stagedIdentity.ino !== 'string' ||
      !isRecord(directory.directoryIdentities) ||
      !identitiesEqual(directory.directoryIdentities[''], directory.stagedIdentity)
    ) {
      throw new Error('Scaffold transaction journal contains an invalid missing manifest parent inventory')
    }
    for (const [relativeDirectory, identity] of Object.entries(directory.directoryIdentities)) {
      if (
        (relativeDirectory && relativeDirectory.split('/').some((segment) => !segment || segment === '.' || segment === '..')) ||
        !isRecord(identity) ||
        typeof identity.dev !== 'string' ||
        typeof identity.ino !== 'string'
      ) {
        throw new Error('Scaffold transaction journal contains invalid missing manifest parent identities')
      }
    }
    const groupedArtifacts = journal.manifestArtifacts.filter((artifact) => artifact.missingParentGroup === index)
    if (
      groupedArtifacts.length === 0 ||
      groupedArtifacts.some((artifact) => artifact.missingParentRelativePath !== directory.liveRelativePath)
    ) {
      throw new Error('Scaffold transaction journal missing-parent groups do not match their artifacts')
    }
  }
  if (journal.manifestArtifacts.some(
    (artifact) => artifact.parentOriginallyMissing &&
      !journal.manifestArtifactDirectories[artifact.missingParentGroup],
  )) {
    throw new Error('Scaffold transaction journal references an unknown missing manifest parent group')
  }

  const entry = journal.entry
  validateCurrentManifest({ schemaVersion: 1, apps: [entry] })
  validateLabel(entry.label)
  if (
    entry.technicalKey !== entry.key ||
    entry.kind !== 'business-app' ||
    entry.lifecycle !== 'active' ||
    entry.runtimeEnabled !== false ||
    entry.grantable !== false ||
    entry.frontend.workspace !== `frontend/apps/${entry.key}` ||
    entry.frontend.packageName !== `@trada/${entry.key}-web` ||
    JSON.stringify(entry.frontend.sourceRoots) !== '["src"]' ||
    entry.backend.workspace !== `backend/apps/${entry.key}` ||
    entry.backend.packageName !== `@trada/${entry.key}-api` ||
    JSON.stringify(entry.backend.sourceRoots) !== '["server"]'
  ) {
    throw new Error('Scaffold transaction journal contains a non-canonical generated App entry')
  }
  if (journal.requestDigest !== sha256(json(entry))) {
    throw new Error('Scaffold transaction journal request digest does not match its App entry')
  }

  const expectedFiles = renderFiles(entry)
  if (journal.files.length !== expectedFiles.size) {
    throw new Error('Scaffold transaction journal contains an unexpected generated-file list')
  }
  const seenFiles = new Set()
  for (const file of journal.files) {
    if (!Array.isArray(file) || file.length !== 2 || typeof file[0] !== 'string' || typeof file[1] !== 'string') {
      throw new Error('Scaffold transaction journal contains an invalid generated-file entry')
    }
    const [relativePath, source] = file
    if (seenFiles.has(relativePath) || expectedFiles.get(relativePath) !== source) {
      throw new Error(`Scaffold transaction journal contains unexpected generated content: ${relativePath}`)
    }
    seenFiles.add(relativePath)
  }
  for (const identityName of ['root', 'frontendApps', 'backendApps', 'sharedSource']) {
    const identity = journal.directoryIdentities?.[identityName]
    if (!identity || typeof identity.dev !== 'string' || typeof identity.ino !== 'string') {
      throw new Error(`Scaffold transaction journal is missing directory identity: ${identityName}`)
    }
  }
  for (const layer of ['frontend', 'backend']) {
    const identity = journal.stagedDirectoryIdentities?.[layer]
    if (!identity || typeof identity.dev !== 'string' || typeof identity.ino !== 'string') {
      throw new Error(`Scaffold transaction journal is missing staged directory identity: ${layer}`)
    }
  }
  if (typeof journal.ownershipMarkerDigest !== 'string' || !/^[a-f0-9]{64}$/.test(journal.ownershipMarkerDigest)) {
    throw new Error('Scaffold transaction journal is missing its ownership marker digest')
  }
  const transactionIdentity = journal.transactionDirectoryIdentity
  if (!transactionIdentity || typeof transactionIdentity.dev !== 'string' || typeof transactionIdentity.ino !== 'string') {
    throw new Error('Scaffold transaction journal is missing its transaction directory identity')
  }
  const phaseActions = {
    staged: ['frontend-workspace'],
    'frontend-committed': ['backend-workspace'],
    'backend-committed': ['manifest'],
    'manifest-committed': ['root-package'],
    'root-package-committed': ['manifest-artifacts'],
    'artifacts-committed': ['verify'],
    'checks-complete': ['cleanup'],
    conflict: ['manual-recovery'],
    'rolling-back': ['restore-managed-files', 'quarantine-frontend', 'quarantine-backend', 'finalize-rollback'],
    'rollback-ready': ['cleanup'],
  }
  if (!phaseActions[journal.phase]?.includes(journal.nextAction)) {
    throw new Error(`Scaffold transaction journal has an invalid phase/action pair: ${journal.phase}/${journal.nextAction}`)
  }
  if (!Array.isArray(journal.ownedInventory)) {
    throw new Error('Scaffold transaction journal is missing its owned file inventory')
  }
  const inventoryPaths = new Set()
  for (const item of journal.ownedInventory) {
    if (
      !isRecord(item) ||
      typeof item.path !== 'string' ||
      !item.path ||
      item.path.startsWith('/') ||
      item.path.includes('\\') ||
      item.path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..') ||
      journalGenerationPattern.test(item.path) ||
      item.path === ownershipMarkerFileName ||
      typeof item.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(item.digest) ||
      inventoryPaths.has(item.path)
    ) {
      throw new Error('Scaffold transaction journal contains an invalid owned file inventory')
    }
    inventoryPaths.add(item.path)
  }

  const layerInventory = (layer, location) => {
    if (location === 'absent') return []
    const workspace = entry[layer].workspace
    return [...expectedFiles]
      .filter(([relativePath]) => relativePath.startsWith(`${workspace}/`))
      .map(([relativePath, source]) => ({
        path: location === 'stage'
          ? `stage/${relativePath}`
          : `rollback/${layer}${relativePath.slice(workspace.length)}`,
        digest: sha256(source),
      }))
  }
  const canonicalInventory = (frontend, backend) => [
    ...layerInventory('frontend', frontend),
    ...layerInventory('backend', backend),
  ].sort((left, right) => left.path.localeCompare(right.path))
  const canonicalCandidates = {
    staged: [canonicalInventory('stage', 'stage')],
    'frontend-committed': [canonicalInventory('absent', 'stage')],
    'backend-committed': [canonicalInventory('absent', 'absent')],
    'manifest-committed': [canonicalInventory('absent', 'absent')],
    'root-package-committed': [canonicalInventory('absent', 'absent')],
    'artifacts-committed': [canonicalInventory('absent', 'absent')],
    'checks-complete': [canonicalInventory('absent', 'absent')],
    conflict: [
      canonicalInventory('stage', 'stage'),
      canonicalInventory('absent', 'stage'),
      canonicalInventory('absent', 'absent'),
    ],
    'rolling-back': [
      canonicalInventory('stage', 'stage'),
      canonicalInventory('absent', 'stage'),
      canonicalInventory('absent', 'absent'),
      canonicalInventory('rollback', 'stage'),
      canonicalInventory('rollback', 'absent'),
      canonicalInventory('rollback', 'rollback'),
    ],
    'rollback-ready': [
      canonicalInventory('stage', 'stage'),
      canonicalInventory('rollback', 'stage'),
      canonicalInventory('rollback', 'rollback'),
    ],
  }[journal.phase]
  const allowedCasArtifacts = canonicalCasArtifactDigests(journal)
  const casInventory = journal.ownedInventory.filter((item) => item.path.startsWith('cas/'))
  if (casInventory.some((item) => allowedCasArtifacts.get(item.path) !== item.digest)) {
    throw new Error('Scaffold transaction journal contains a non-canonical CAS artifact')
  }
  const actualInventory = journal.ownedInventory
    .filter((item) => !item.path.startsWith('cas/'))
    .sort((left, right) => left.path.localeCompare(right.path))
  if (!canonicalCandidates?.some((candidate) => JSON.stringify(candidate) === JSON.stringify(actualInventory))) {
    throw new Error(`Scaffold transaction journal has a non-canonical ${journal.phase} file inventory`)
  }
}

function journalsShareImmutableTransaction(left, right) {
  return [
    'operationId',
    'entry',
    'requestDigest',
    'files',
    'manifestSource',
    'manifestDigest',
    'nextManifestSource',
    'nextManifestDigest',
    'rootPackageSource',
    'rootPackageDigest',
    'nextRootPackageSource',
    'nextRootPackageDigest',
    'manifestArtifacts',
    'manifestArtifactDirectories',
    'directoryIdentities',
    'stagedDirectoryIdentities',
    'ownershipMarkerDigest',
    'transactionDirectoryIdentity',
  ].every((field) => JSON.stringify(left[field]) === JSON.stringify(right[field]))
}

function isDurableJournalSuccessor(current, next) {
  if (next.generation !== current.generation + 1) return false
  if (!journalsShareImmutableTransaction(current, next)) return false
  if (current.phase === next.phase) {
    if (current.phase !== 'rolling-back') return current.nextAction === next.nextAction
    const rollbackActions = ['restore-managed-files', 'quarantine-frontend', 'quarantine-backend', 'finalize-rollback']
    const currentAction = rollbackActions.indexOf(current.nextAction)
    const nextAction = rollbackActions.indexOf(next.nextAction)
    return currentAction >= 0 && (nextAction === currentAction || nextAction === currentAction + 1)
  }
  if (next.phase === 'rolling-back' || next.phase === 'conflict') {
    return current.phase === 'rolling-back' || Object.hasOwn(transactionPhaseRank, current.phase)
  }
  if (current.phase === 'rolling-back' && next.phase === 'rollback-ready') return true
  const currentRank = transactionPhaseRank[current.phase]
  const nextRank = transactionPhaseRank[next.phase]
  return Number.isInteger(currentRank) && nextRank === currentRank + 1
}

async function readJournal(root, transactionRelativePath, expectedOperationId) {
  const entries = await readdir(path.join(root, transactionRelativePath), { withFileTypes: true })
  const generations = entries
    .filter((entry) => entry.isFile() && journalGenerationPattern.test(entry.name))
    .map((entry) => ({
      name: entry.name,
      generation: Number(journalGenerationPattern.exec(entry.name)[1]),
    }))
    .sort((left, right) => left.generation - right.generation)
  if (generations.length === 0) {
    throw new Error(`Scaffold transaction has no durable journal generations: ${transactionRelativePath}`)
  }

  let journal
  for (let index = 0; index < generations.length; index += 1) {
    const generation = generations[index]
    if (generation.generation !== index) {
      throw new Error(`Scaffold transaction journal generations are not contiguous: ${transactionRelativePath}`)
    }
    const durable = await readNoFollow(path.join(root, transactionRelativePath, generation.name))
    const candidate = JSON.parse(durable.source)
    validateJournalContents(candidate, transactionRelativePath, expectedOperationId)
    if (candidate.generation !== generation.generation || durable.source !== json(candidate)) {
      throw new Error(`Scaffold transaction journal generation is not canonical: ${generation.name}`)
    }
    if (journal && !isDurableJournalSuccessor(journal, candidate)) {
      throw new Error(`Scaffold transaction journal generation is not a durable successor: ${generation.name}`)
    }
    journal = candidate
  }
  return journal
}

export { canonicalCasArtifactDigests, journalFromPlan, journalGenerationFileName, journalGenerationPattern, ownershipMarkerFileName, persistJournal, readJournal, transactionPhaseRank, transactionRootRelativePath, updateJournal }
