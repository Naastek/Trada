import { constants as fsConstants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import path from 'node:path'

import { journalGenerationPattern, ownershipMarkerFileName } from './scaffold-trada-journal.mjs'
import { assertNoSymlink, callBoundary, directoryIdentity, ensureDirectory, identitiesEqual, optionalLstat, readNoFollow, relativeParent, sha256, writeDurableNewFile } from './scaffold-trada-fs.mjs'
import { validateOwnedTransaction } from './scaffold-trada-transaction-recovery.mjs'

function planFromJournal(root, journal) {
  return {
    root,
    entry: journal.entry,
    files: new Map(journal.files),
    filePaths: journal.files.map(([relativePath]) => relativePath),
    manifestSource: journal.manifestSource,
    rootPackageSource: journal.rootPackageSource,
    nextManifestSource: journal.nextManifestSource,
    nextRootPackageSource: journal.nextRootPackageSource,
    manifestArtifacts: journal.manifestArtifacts,
    manifestArtifactDirectories: journal.manifestArtifactDirectories,
    directoryIdentities: journal.directoryIdentities,
  }
}

async function writeStagedFiles(root, transactionRelativePath, files) {
  for (const [relativePath, source] of files) {
    await writeDurableNewFile(root, `${transactionRelativePath}/stage/${relativePath}`, source)
  }
}

async function stageMissingManifestArtifactParents(plan, bootstrapRelativePath) {
  const missingRoots = [...new Set(plan.manifestArtifacts
    .map((artifact) => artifact.missingParentRelativePath)
    .filter(Boolean))]
    .sort()
  const groups = []
  for (const [index, liveRelativePath] of missingRoots.entries()) {
    const artifacts = plan.manifestArtifacts.filter(
      (artifact) => artifact.missingParentRelativePath === liveRelativePath,
    )
    const first = artifacts[0]
    const stagedRelativePath = `cas/missing-parent-${index}`
    const retainedRelativePath = `cas/rollback-missing-parent-${index}`
    await ensureDirectory(plan.root, `${bootstrapRelativePath}/${stagedRelativePath}`)
    for (const artifact of artifacts) {
      const artifactParent = relativeParent(artifact.relativePath)
      const nestedParent = path.posix.relative(liveRelativePath, artifactParent)
      if (nestedParent.startsWith('../../../') || path.posix.isAbsolute(nestedParent)) {
        throw new Error(`Manifest artifact parent escaped its missing root: ${artifact.relativePath}`)
      }
      if (nestedParent) {
        await ensureDirectory(plan.root, `${bootstrapRelativePath}/${stagedRelativePath}/${nestedParent}`)
      }
      artifact.parentIdentity = await directoryIdentity(
        plan.root,
        nestedParent
          ? `${bootstrapRelativePath}/${stagedRelativePath}/${nestedParent}`
          : `${bootstrapRelativePath}/${stagedRelativePath}`,
      )
      artifact.missingParentGroup = index
    }
    const directoryIdentities = {}
    for (const relativeDirectory of [
      '',
      ...await listWorkspaceDirectories(plan.root, `${bootstrapRelativePath}/${stagedRelativePath}`).then(
        (directories) => directories.map((directory) =>
          path.posix.relative(`${bootstrapRelativePath}/${stagedRelativePath}`, directory)),
      ),
    ]) {
      directoryIdentities[relativeDirectory] = await directoryIdentity(
        plan.root,
        relativeDirectory
          ? `${bootstrapRelativePath}/${stagedRelativePath}/${relativeDirectory}`
          : `${bootstrapRelativePath}/${stagedRelativePath}`,
      )
    }
    groups.push({
      index,
      liveRelativePath,
      stagedRelativePath,
      retainedRelativePath,
      existingAncestorRelativePath: first.existingAncestorRelativePath,
      existingAncestorIdentity: first.existingAncestorIdentity,
      stagedIdentity: directoryIdentities[''],
      directoryIdentities,
    })
  }
  plan.manifestArtifactDirectories = groups
}

async function listWorkspaceFiles(root, workspace) {
  const files = []
  async function visit(relativeDirectory) {
    await assertNoSymlink(root, relativeDirectory)
    for (const entry of await readdir(path.join(root, relativeDirectory), { withFileTypes: true })) {
      const relativePath = path.posix.join(relativeDirectory, entry.name)
      const entryStat = await lstat(path.join(root, relativePath))
      if (entryStat.isSymbolicLink()) throw new Error(`Scaffold workspace contains a symbolic link: ${relativePath}`)
      if (entryStat.isDirectory()) await visit(relativePath)
      else if (entryStat.isFile()) files.push(relativePath)
      else throw new Error(`Scaffold workspace contains an unsupported filesystem entry: ${relativePath}`)
    }
  }
  await visit(workspace)
  return files.sort()
}

async function listWorkspaceDirectories(root, workspace) {
  const directories = []
  async function visit(relativeDirectory) {
    await assertNoSymlink(root, relativeDirectory)
    for (const entry of await readdir(path.join(root, relativeDirectory), { withFileTypes: true })) {
      const relativePath = path.posix.join(relativeDirectory, entry.name)
      const entryStat = await lstat(path.join(root, relativePath))
      if (entryStat.isSymbolicLink()) throw new Error(`Scaffold workspace contains a symbolic link: ${relativePath}`)
      if (entryStat.isDirectory()) {
        directories.push(relativePath)
        await visit(relativePath)
      } else if (!entryStat.isFile()) {
        throw new Error(`Scaffold workspace contains an unsupported filesystem entry: ${relativePath}`)
      }
    }
  }
  await visit(workspace)
  return directories.sort()
}

async function fileDigestNoFollow(file) {
  const handle = await open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  try {
    const [source, fileStat] = await Promise.all([handle.readFile(), handle.stat()])
    if (!fileStat.isFile()) throw new Error(`Expected a regular file: ${file}`)
    return sha256(source)
  } finally {
    await handle.close()
  }
}

async function captureOwnedInventory(root, transactionRelativePath) {
  const prefixLength = transactionRelativePath.length + 1
  const inventory = []
  for (const relativePath of await listWorkspaceFiles(root, transactionRelativePath)) {
    const ownedPath = relativePath.slice(prefixLength)
    if (journalGenerationPattern.test(ownedPath) || ownedPath === ownershipMarkerFileName) continue
    inventory.push({
      path: ownedPath,
      digest: await fileDigestNoFollow(path.join(root, relativePath)),
    })
  }
  return inventory
}

function expectedOwnedTransactionDirectories(journal) {
  const directories = new Set([
    'stage',
    'stage/frontend',
    'stage/frontend/apps',
    'stage/backend',
    'stage/backend/apps',
  ])
  for (const item of journal.ownedInventory) {
    let parent = path.posix.dirname(item.path)
    while (parent !== '.') {
      directories.add(parent)
      parent = path.posix.dirname(parent)
    }
  }
  if (journal.phase === 'rollback-ready') {
    for (const directory of journal.manifestArtifactDirectories ?? []) {
      for (const relativeDirectory of Object.keys(directory.directoryIdentities)) {
        directories.add(relativeDirectory
          ? `${directory.retainedRelativePath}/${relativeDirectory}`
          : directory.retainedRelativePath)
      }
    }
  }
  if (journal.ownedInventory.some((item) => item.path.startsWith('rollback/'))) directories.add('rollback')
  return [...directories].sort()
}

async function validateManifestArtifactDirectoryStates(root, transactionRelativePath, journal) {
  for (const directory of journal.manifestArtifactDirectories ?? []) {
    const locations = {
      staged: `${transactionRelativePath}/${directory.stagedRelativePath}`,
      live: directory.liveRelativePath,
      retained: `${transactionRelativePath}/${directory.retainedRelativePath}`,
    }
    const present = []
    for (const [location, relativePath] of Object.entries(locations)) {
      const value = await optionalLstat(path.join(root, relativePath))
      if (!value) continue
      if (value.isSymbolicLink() || !value.isDirectory()) {
        throw new Error(`Scaffold missing-parent location is not a real directory: ${relativePath}`)
      }
      present.push([location, relativePath])
    }
    if (present.length !== 1) {
      throw new Error(`Scaffold missing-parent directory has an ambiguous ownership state: ${directory.liveRelativePath}`)
    }
    const [location, relativePath] = present[0]
    const allowedLocations = journal.phase === 'rollback-ready'
      ? ['retained']
      : ['artifacts-committed', 'checks-complete'].includes(journal.phase)
        ? ['live']
        : journal.phase === 'rolling-back' || journal.phase === 'conflict'
          ? ['staged', 'live', 'retained']
          : ['staged', 'live']
    if (!allowedLocations.includes(location)) {
      throw new Error(`Scaffold missing-parent directory is in an invalid ${location} state for ${journal.phase}`)
    }
    const actualDirectories = [
      '',
      ...await listWorkspaceDirectories(root, relativePath).then((directories) => directories.map(
        (candidate) => path.posix.relative(relativePath, candidate),
      )),
    ].sort()
    const expectedDirectories = Object.keys(directory.directoryIdentities).sort()
    if (JSON.stringify(actualDirectories) !== JSON.stringify(expectedDirectories)) {
      throw new Error(`Scaffold missing-parent directory tree changed concurrently: ${directory.liveRelativePath}`)
    }
    for (const relativeDirectory of expectedDirectories) {
      const actualIdentity = await directoryIdentity(
        root,
        relativeDirectory ? `${relativePath}/${relativeDirectory}` : relativePath,
      )
      if (!identitiesEqual(actualIdentity, directory.directoryIdentities[relativeDirectory])) {
        throw new Error(`Scaffold missing-parent directory identity changed: ${directory.liveRelativePath}`)
      }
    }
    const files = await listWorkspaceFiles(root, relativePath)
    if (location !== 'live' && files.length > 0) {
      throw new Error(`Scaffold retained missing-parent directory unexpectedly contains files: ${relativePath}`)
    }
    if (location === 'live') {
      const expectedFiles = new Map(journal.manifestArtifacts
        .filter((artifact) => artifact.missingParentGroup === directory.index)
        .map((artifact) => [
          `${relativePath}/${path.posix.relative(directory.liveRelativePath, artifact.relativePath)}`,
          artifact.nextDigest,
        ]))
      for (const file of files) {
        if (expectedFiles.get(file) !== await fileDigestNoFollow(path.join(root, file))) {
          throw new Error(`Scaffold missing-parent directory contains a FOREIGN file: ${file}`)
        }
      }
    }
  }
}

async function validateOwnedTransactionDirectories(root, transactionRelativePath, journal) {
  const prefixLength = transactionRelativePath.length + 1
  const actual = (await listWorkspaceDirectories(root, transactionRelativePath))
    .map((relativePath) => relativePath.slice(prefixLength))
    .sort()
  const expected = expectedOwnedTransactionDirectories(journal)
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Scaffold transaction has an unexpected or incomplete directory inventory: ${journal.operationId}`)
  }
  const identities = new Map()
  for (const relativePath of expected) {
    identities.set(relativePath, await directoryIdentity(root, `${transactionRelativePath}/${relativePath}`))
  }
  return identities
}

async function retainAuthenticatedTransaction({
  root,
  transactionRelativePath,
  ownershipTokens,
  allowedPhases,
  hooks,
  finalBoundary,
}) {
  let journal = await validateOwnedTransaction(root, transactionRelativePath, ownershipTokens, allowedPhases)
  await validateOwnedTransactionDirectories(root, transactionRelativePath, journal)
  await callBoundary(hooks, finalBoundary, { root, transactionRelativePath })
  journal = await validateOwnedTransaction(root, transactionRelativePath, ownershipTokens, allowedPhases)
  await validateOwnedTransactionDirectories(root, transactionRelativePath, journal)
  return journal
}

async function workspaceTreeMatchesPlan(plan, actualWorkspace, plannedWorkspace) {
  const expectedEntries = [...plan.files].filter(([relativePath]) => relativePath.startsWith(`${plannedWorkspace}/`))
  const actualFiles = await listWorkspaceFiles(plan.root, actualWorkspace)
  const expectedFiles = expectedEntries
    .map(([relativePath]) => `${actualWorkspace}${relativePath.slice(plannedWorkspace.length)}`)
    .sort()
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) return false
  for (const [relativePath, source] of expectedEntries) {
    const actualRelativePath = `${actualWorkspace}${relativePath.slice(plannedWorkspace.length)}`
    if ((await readNoFollow(path.join(plan.root, actualRelativePath))).source !== source) return false
  }
  return true
}

async function workspaceMatchesPlan(plan, workspace) {
  return workspaceTreeMatchesPlan(plan, workspace, workspace)
}

export { captureOwnedInventory, fileDigestNoFollow, listWorkspaceFiles, planFromJournal, retainAuthenticatedTransaction, stageMissingManifestArtifactParents, validateManifestArtifactDirectoryStates, workspaceMatchesPlan, workspaceTreeMatchesPlan, writeStagedFiles }
