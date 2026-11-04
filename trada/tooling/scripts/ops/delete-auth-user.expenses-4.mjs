import { eraseAccountCapabilities, validateCapabilityTables } from './account-capability-erasure.mjs'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  writeSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  pathEntryExistsNoFollow,
  readPrivateRegularFileStable,
  securePrivateDirectory,
  verifyStokaPostgresPlainDump,
  verifyStokaPostgresPlainDumpFile,
} from './backup-integrity.mjs'
import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'
import { normalizeAuthUserId, pgLiteral, stokaAuthSqlExpression, stokaPseudonymSqlExpression, pseudonymizedAuthUserId, buildStokaTargetSnapshotSql, buildStokaSummarySql, buildStokaOperationLogScrubSql, buildStokaRetiredModelAuditScrubSql, buildStokaApplySql } from './delete-auth-user.stoka-sql.mjs'
import { STOKA_USER_REFERENCE_CONTRACT, stokaUserReferenceDiscoveryFromSql, stokaUserReferenceContractExpression, buildStokaUserReferenceContractSql, stokaUserReferenceContract, assertStokaUserReferenceContract, assertStokaErasureSummary } from './delete-auth-user.stoka-contract.mjs'


import { EXPENSES_QUARANTINE_JOURNAL_NAME, EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION, REMOVING_OPERATION_PREFIX, TERMINAL_ENTRY_PREFIX, TERMINAL_MARKER_PREFIX, scalar } from './delete-auth-user-core.mjs'
import { assertRegularFileIdentityNoFollow, captureAndSanitizeFinalFile, createPrivateFileAt, expensesAnchoredEntryPath, expensesFileHash, expensesInodeGroupId, expensesTargetFingerprint, expensesTargetSnapshot, finalEntryExpectation, inspectExpensesRegularFileNoFollow, linkVerifiedFinalEntry, lstatIfExistsNoFollow, renameVerifiedFinalEntry, runFinalEntryMutation, sameFileIdentity, terminalEntryName, withExpensesAnchoredFileLocations, withExpensesDirectoryChain } from './delete-auth-user.expenses-1.mjs'
import { assertExpensesOperationManagedLinks, captureExpensesTerminalOnlyOperation, emitExpensesQuarantinePhase, journalEntryPaths, noReplaceLinkMove } from './delete-auth-user.expenses-2.mjs'
import { expensesJournalRowState, expensesTargetSnapshotIsEmpty, finalEntryExpectationMatchesFile, isLegacyExpensesReceiptAccountJournal, markExpensesTerminalEntryCaptured, persistExpensesQuarantineJournal, prepareExpensesTerminalNlinkTransition, reserveExpensesTerminalEntry, sanitizeVerifiedTerminalFile, settleExpensesTerminalNlinkTransition } from './delete-auth-user.expenses-3.mjs'

function unlinkExpensesFileAndFsync(
  operation,
  filePath,
  label,
  beforeStorageMutation,
  expectedFile = null,
  { recordTerminalEntry = true } = {},
) {
  return withExpensesAnchoredFileLocations(
    operation.storageDir,
    [{
      expectedParentIdentity: path.dirname(filePath) === operation.directory
        ? operation.directoryIdentity
        : null,
      filePath,
      label,
    }],
    { allowTestPathFallback: operation.allowTestPathFallback },
    ([location]) => {
      const capturedFile = expectedFile ?? inspectExpensesRegularFileNoFollow(location.path, label)
      const tombstoneName = terminalEntryName()
      if (recordTerminalEntry) {
        reserveExpensesTerminalEntry(
          operation,
          tombstoneName,
          capturedFile,
          capturedFile.identity.nlink === 1n ? 'capture-sanitize' : 'retain',
        )
      }
      beforeStorageMutation?.({ phase: 'before-unlink', filePath })
      location.chain.verify()
      let tombstonePath
      if (capturedFile.identity.nlink === 1n) {
        tombstonePath = captureAndSanitizeFinalFile({
          beforeStorageMutation,
          expected: finalEntryExpectation(capturedFile),
          label,
          location,
          operation,
          tombstoneName,
        })
      } else {
        tombstonePath = expensesAnchoredEntryPath(
          location.chain,
          tombstoneName,
          `${label} retained terminal tombstone`,
        )
        renameVerifiedFinalEntry({
          destinationLocation: {
            chain: location.chain,
            name: tombstoneName,
            path: tombstonePath,
          },
          expected: finalEntryExpectation(capturedFile),
          sourceLocation: location,
        })
        beforeStorageMutation?.({ filePath: tombstonePath, phase: 'after-terminal-capture' })
      }
      operation.terminalFilePaths ??= []
      operation.terminalFilePaths.push(tombstonePath)
      if (recordTerminalEntry) {
        markExpensesTerminalEntryCaptured(
          operation,
          tombstoneName,
          capturedFile.identity.nlink === 1n ? 'marker' : 'retained',
        )
      }
      if (lstatIfExistsNoFollow(location.path)) throw new Error(`${label} still exists after capture`)
      return tombstonePath
    },
  )
}

function removeExpensesQuarantineAtomicTemps(operation) {
  let journalIdentity = assertRegularFileIdentityNoFollow(
    operation.journalPath,
    'Expenses quarantine journal',
  )
  const hasJournalAlias = (operation.controlTempPaths ?? []).some((controlTempPath) => {
    const identity = assertRegularFileIdentityNoFollow(
      controlTempPath,
      'Expenses quarantine atomic temporary file',
    )
    return sameFileIdentity(journalIdentity, identity)
  })
  if (hasJournalAlias) {
    persistExpensesQuarantineJournal(operation)
    journalIdentity = assertRegularFileIdentityNoFollow(
      operation.journalPath,
      'Expenses quarantine journal',
    )
  }
  for (const controlTempPath of operation.controlTempPaths ?? []) {
    const tempIdentity = assertRegularFileIdentityNoFollow(
      controlTempPath,
      'Expenses quarantine atomic temporary file',
    )
    if (!sameFileIdentity(journalIdentity, tempIdentity) && tempIdentity.nlink !== 1n) {
      const accountedLinks = readdirSync(operation.directory).filter((name) => {
        const identity = lstatIfExistsNoFollow(path.join(operation.directory, name))
        return sameFileIdentity(identity, tempIdentity)
      }).length
      if (BigInt(accountedLinks) !== tempIdentity.nlink) {
        throw new Error('Expenses quarantine atomic temporary file has an unsafe hard link')
      }
    }
    unlinkExpensesFileAndFsync(
      operation,
      controlTempPath,
      'Expenses quarantine atomic temporary file',
      operation.beforeStorageMutation,
    )
  }
  operation.controlTempPaths = []
  const stableJournal = assertRegularFileIdentityNoFollow(
    operation.journalPath,
    'Expenses quarantine journal',
  )
  if (stableJournal.nlink !== 1n) {
    throw new Error('Expenses quarantine journal retains an unsafe hard link after recovery')
  }
}

function removeExpensesQuarantineOperation(operation) {
  const stagedName = `${REMOVING_OPERATION_PREFIX}${operation.journal?.operationId ?? 'orphan'}-${randomUUID()}`
  const stagedDirectory = path.join(operation.root, stagedName)
  operation.beforeStorageMutation?.({
    directory: operation.directory,
    phase: 'before-operation-rmdir',
  })
  withExpensesDirectoryChain(
    operation.storageDir,
    operation.root,
    {
      allowTestPathFallback: operation.allowTestPathFallback,
      expectedTargetIdentity: operation.rootIdentity,
      label: 'Expenses quarantine root',
    },
    (rootChain) => {
      runFinalEntryMutation({
        destinationChain: rootChain,
        destinationName: stagedName,
        expected: finalEntryExpectation(
          { identity: operation.directoryIdentity },
          { includeLinkCount: false },
        ),
        kind: 'directory',
        operation: 'capture-directory',
        sourceChain: rootChain,
        sourceName: path.basename(operation.directory),
      })
    },
  )
  operation.directory = stagedDirectory
  operation.journalPath = path.join(stagedDirectory, EXPENSES_QUARANTINE_JOURNAL_NAME)
  operation.controlTempPaths = (operation.controlTempPaths ?? []).map(
    (filePath) => path.join(stagedDirectory, path.basename(filePath)),
  )
  operation.terminalFilePaths = (operation.terminalFilePaths ?? []).map(
    (filePath) => path.join(stagedDirectory, path.basename(filePath)),
  )

  withExpensesDirectoryChain(
    operation.storageDir,
    operation.directory,
    {
      allowTestPathFallback: operation.allowTestPathFallback,
      expectedTargetIdentity: operation.directoryIdentity,
      label: 'Expenses staged quarantine operation directory',
    },
    (operationChain) => {
        for (const name of readdirSync(operationChain.target.mutationPath)) {
          if (name.startsWith(TERMINAL_ENTRY_PREFIX)) continue
          if (
            name !== EXPENSES_QUARANTINE_JOURNAL_NAME &&
            !(name.startsWith(`.${EXPENSES_QUARANTINE_JOURNAL_NAME}.`) && name.endsWith('.tmp'))
          ) {
            throw new Error('Expenses quarantine operation still contains recoverable files')
          }
          const entryPath = expensesAnchoredEntryPath(
            operationChain,
            name,
            'Expenses quarantine control file',
          )
          const controlFile = inspectExpensesRegularFileNoFollow(
            entryPath,
            'Expenses quarantine control file',
          )
          if (controlFile.identity.nlink !== 1n) {
            throw new Error('Expenses quarantine control file has an unsafe hard link')
          }
          operation.beforeStorageMutation?.({ phase: 'before-control-unlink', filePath: path.join(operation.directory, name) })
          unlinkExpensesFileAndFsync(
            operation,
            path.join(operation.directory, name),
            'Expenses quarantine control file',
            operation.beforeStorageMutation,
            controlFile,
            { recordTerminalEntry: false },
          )
          operation.beforeStorageMutation?.({
            phase: 'after-control-capture',
            filePath: path.join(operation.directory, name),
          })
        }
        for (const name of readdirSync(operationChain.target.mutationPath)) {
          if (!name.startsWith(TERMINAL_ENTRY_PREFIX)) {
            throw new Error('Expenses quarantine operation still contains recoverable files')
          }
          const terminalPath = expensesAnchoredEntryPath(
            operationChain,
            name,
            'Expenses terminal entry',
          )
          const terminalIdentity = assertRegularFileIdentityNoFollow(
            terminalPath,
            'Expenses terminal entry',
          )
          if ((terminalIdentity.mode & 0o077n) !== 0n) {
            throw new Error('Expenses terminal entry is not private')
          }
        }
        operationChain.verify()
    },
  )

  captureExpensesTerminalOnlyOperation(operation)
}

function detachExpensesRestoredHardLink(
  operation,
  entry,
  originalPath,
  quarantinePath,
  { deferOldInodeSanitization = false } = {},
) {
  return withExpensesAnchoredFileLocations(
    operation.storageDir,
    [
      { filePath: originalPath, label: 'Expenses recovery original' },
      {
        expectedParentIdentity: operation.directoryIdentity,
        filePath: quarantinePath,
        label: 'Expenses recovery duplicate',
      },
    ],
    { allowTestPathFallback: operation.allowTestPathFallback },
    ([originalLocation, quarantineLocation]) => {
      const original = inspectExpensesRegularFileNoFollow(
        originalLocation.path,
        'Expenses recovery original',
      )
      const quarantine = inspectExpensesRegularFileNoFollow(
        quarantineLocation.path,
        'Expenses recovery duplicate',
      )
      if (
        !sameFileIdentity(original.identity, quarantine.identity) ||
        original.sha256 !== entry.sha256 ||
        quarantine.sha256 !== entry.sha256
      ) {
        throw new Error('Expenses recovery duplicate no longer matches its original')
      }

      operation.beforeStorageMutation?.({ phase: 'before-unlink', filePath: quarantinePath })
      const retainedName = terminalEntryName()
      reserveExpensesTerminalEntry(operation, retainedName, quarantine, 'retain')
      const retainedPath = expensesAnchoredEntryPath(
        quarantineLocation.chain,
        retainedName,
        'Expenses recovery retained terminal duplicate',
      )
      renameVerifiedFinalEntry({
        destinationLocation: {
          chain: quarantineLocation.chain,
          name: retainedName,
          path: retainedPath,
        },
        expected: finalEntryExpectation(quarantine),
        sourceLocation: quarantineLocation,
      })
      operation.terminalFilePaths ??= []
      operation.terminalFilePaths.push(retainedPath)
      operation.beforeStorageMutation?.({ filePath: retainedPath, phase: 'after-terminal-capture' })
      markExpensesTerminalEntryCaptured(operation, retainedName, 'retained')

      const copyName = `.trada-restore-copy-${randomUUID()}`
      const copyPath = expensesAnchoredEntryPath(
        originalLocation.chain,
        copyName,
        'Expenses recovery detached copy',
      )
      let sourceDescriptor
      let copyExpected = null
      try {
        sourceDescriptor = openSync(originalLocation.path, constants.O_RDONLY | constants.O_NOFOLLOW)
        const heldOriginal = fstatSync(sourceDescriptor, { bigint: true })
        if (!sameFileIdentity(heldOriginal, original.identity)) {
          throw new Error('Expenses recovery original changed before detached copy')
        }
        const copyContents = readFileSync(sourceDescriptor)
        const heldOriginalAfterRead = fstatSync(sourceDescriptor, { bigint: true })
        if (
          !sameFileIdentity(heldOriginal, heldOriginalAfterRead) ||
          heldOriginal.size !== heldOriginalAfterRead.size ||
          heldOriginal.mtimeNs !== heldOriginalAfterRead.mtimeNs
        ) {
          throw new Error('Expenses recovery original changed while detached copy bytes were read')
        }
        const createdExpectation = createPrivateFileAt(
          originalLocation.chain,
          copyName,
          copyContents,
        )
        closeSync(sourceDescriptor)
        sourceDescriptor = undefined
        copyExpected = inspectExpensesRegularFileNoFollow(
          copyPath,
          'Expenses recovery detached copy',
        )
        if (
          !finalEntryExpectationMatchesFile(createdExpectation, copyExpected) ||
          copyExpected.sha256 !== entry.sha256
        ) {
          copyExpected = null
          throw new Error('Expenses recovery detached copy hash mismatch')
        }
        runFinalEntryMutation({
          destinationChain: originalLocation.chain,
          destinationName: originalLocation.name,
          expected: finalEntryExpectation(copyExpected),
          expectedDestination: finalEntryExpectation(original),
          operation: 'exchange-verified',
          sourceChain: originalLocation.chain,
          sourceName: copyName,
        })
        const oldOriginalAtCopy = inspectExpensesRegularFileNoFollow(
          copyPath,
          'Expenses detached former original',
        )
        if (!sameFileIdentity(oldOriginalAtCopy.identity, original.identity)) {
          throw new Error('Expenses detached former original identity mismatch')
        }
        const sanitizedName = terminalEntryName()
        reserveExpensesTerminalEntry(
          operation,
          sanitizedName,
          oldOriginalAtCopy,
          deferOldInodeSanitization ? 'retain' : 'capture-sanitize',
        )
        const sanitizedPath = expensesAnchoredEntryPath(
          quarantineLocation.chain,
          sanitizedName,
          'Expenses detached duplicate terminal entry',
        )
        runFinalEntryMutation({
          destinationChain: quarantineLocation.chain,
          destinationName: sanitizedName,
          expected: finalEntryExpectation(oldOriginalAtCopy),
          operation: deferOldInodeSanitization ? 'rename-verified' : 'capture-sanitize',
          sourceChain: originalLocation.chain,
          sourceName: copyName,
        })
        operation.terminalFilePaths.push(sanitizedPath)
        operation.beforeStorageMutation?.({ filePath: sanitizedPath, phase: 'after-terminal-capture' })
        markExpensesTerminalEntryCaptured(
          operation,
          sanitizedName,
          deferOldInodeSanitization ? 'retained' : 'marker',
        )
        const detachedOriginal = inspectExpensesRegularFileNoFollow(
          originalLocation.path,
          'Expenses detached recovery original',
        )
        if (detachedOriginal.sha256 !== entry.sha256 || detachedOriginal.identity.nlink !== 1n) {
          throw new Error('Expenses detached recovery original failed verification')
        }
        entry.inodeGroupId = expensesInodeGroupId(detachedOriginal.identity)
        entry.managedLinkCount = 1
        return {
          oldExpected: oldOriginalAtCopy,
          oldInodeGroupId: expensesInodeGroupId(oldOriginalAtCopy.identity),
          terminalPaths: [retainedPath, sanitizedPath],
        }
      } finally {
        if (sourceDescriptor !== undefined) closeSync(sourceDescriptor)
        if (lstatIfExistsNoFollow(copyPath)) {
          if (!copyExpected) {
            throw new Error('Expenses detached recovery copy has no captured identity')
          }
          const cleanupName = terminalEntryName()
          reserveExpensesTerminalEntry(operation, cleanupName, copyExpected, 'capture-sanitize')
          const cleanupPath = expensesAnchoredEntryPath(
            quarantineLocation.chain,
            cleanupName,
            'Expenses detached recovery copy terminal entry',
          )
          runFinalEntryMutation({
            destinationChain: quarantineLocation.chain,
            destinationName: cleanupName,
            expected: finalEntryExpectation(copyExpected),
            operation: 'capture-sanitize',
            sourceChain: originalLocation.chain,
            sourceName: copyName,
          })
          operation.terminalFilePaths.push(cleanupPath)
          markExpensesTerminalEntryCaptured(operation, cleanupName, 'marker')
        }
      }
    },
  )
}

function detachExpensesLegacyHardLinkGroup(operation, entries) {
  const legacyGroupId = entries[0].legacyInodeGroupId ?? entries[0].inodeGroupId
  if (entries.some((entry) => (
    entry.legacyInodeGroupId && entry.legacyInodeGroupId !== legacyGroupId
  ))) {
    throw new Error('Expenses legacy hard-link recovery journal has conflicting group identities')
  }
  let states = entries.map((entry) => {
    const paths = journalEntryPaths(operation, entry)
    const original = lstatIfExistsNoFollow(paths.originalPath)
    const quarantine = lstatIfExistsNoFollow(paths.quarantinePath)
    return { entry, ...paths, original, quarantine }
  })
  const hasLegacyPair = states.some(({ original, quarantine }) => (
    original && quarantine && sameFileIdentity(original, quarantine)
  ))
  const hasDurableLegacyIntent = entries.some((entry) => entry.legacyInodeGroupId)
  if (!hasLegacyPair && !hasDurableLegacyIntent) {
    return false
  }
  if (entries.some((entry) => entry.legacyInodeGroupId !== legacyGroupId)) {
    for (const entry of entries) entry.legacyInodeGroupId = legacyGroupId
    persistExpensesQuarantineJournal(operation)
  }

  for (const state of states) {
    const { entry, originalPath, quarantinePath } = state
    let original = lstatIfExistsNoFollow(originalPath)
    let quarantine = lstatIfExistsNoFollow(quarantinePath)
    if (!original && quarantine) {
      if (
        !quarantine.isFile() || quarantine.isSymbolicLink() ||
        expensesFileHash(quarantinePath) !== entry.sha256
      ) {
        throw new Error('Expenses legacy recovery found an invalid quarantine-only entry')
      }
      noReplaceLinkMove({
        beforeStorageMutation: operation.beforeStorageMutation,
        destinationPath: originalPath,
        expectedHash: entry.sha256,
        operation,
        sourcePath: quarantinePath,
      })
      original = lstatIfExistsNoFollow(originalPath)
      quarantine = null
    }
    if (original && !quarantine) {
      const currentGroupId = expensesInodeGroupId(original)
      if (currentGroupId !== legacyGroupId) {
        if (
          entry.inodeGroupId !== currentGroupId ||
          original.nlink !== 1n ||
          expensesFileHash(originalPath) !== entry.sha256
        ) {
          throw new Error('Expenses detached legacy original no longer matches its journal')
        }
        continue
      }
      withExpensesAnchoredFileLocations(
        operation.storageDir,
        [
          { filePath: originalPath, label: 'Expenses legacy recovery original' },
          {
            expectedParentIdentity: operation.directoryIdentity,
            filePath: quarantinePath,
            label: 'Expenses legacy recovery duplicate',
          },
        ],
        { allowTestPathFallback: operation.allowTestPathFallback },
        ([originalLocation, quarantineLocation]) => {
          const source = inspectExpensesRegularFileNoFollow(
            originalLocation.path,
            'Expenses legacy recovery original',
          )
          if (
            expensesInodeGroupId(source.identity) !== legacyGroupId ||
            source.sha256 !== entry.sha256
          ) {
            throw new Error('Expenses legacy recovery original left its authenticated inode group')
          }
          prepareExpensesTerminalNlinkTransition(
            operation,
            source.identity,
            source.identity.nlink + 1n,
          )
          linkVerifiedFinalEntry({
            destinationLocation: quarantineLocation,
            expected: finalEntryExpectation(source),
            sourceLocation: originalLocation,
          })
          operation.beforeStorageMutation?.({
            phase: 'after-legacy-duplicate-link',
            sourcePath: originalPath,
            destinationPath: quarantinePath,
          })
          const linked = inspectExpensesRegularFileNoFollow(
            originalLocation.path,
            'Expenses legacy recovery linked original',
          )
          settleExpensesTerminalNlinkTransition(operation, linked.identity)
        },
      )
    } else if (!original && !quarantine) {
      throw new Error('Expenses legacy recovery is missing both managed file paths')
    }
  }

  states = entries.map((entry) => {
    const paths = journalEntryPaths(operation, entry)
    const original = lstatIfExistsNoFollow(paths.originalPath)
    const quarantine = lstatIfExistsNoFollow(paths.quarantinePath)
    return { entry, ...paths, original, quarantine }
  })
  const pendingStates = states.filter(({ original }) => (
    original && expensesInodeGroupId(original) === legacyGroupId
  ))
  if (
    states.some(({ entry, original, quarantine, originalPath }) => (
      !original?.isFile() || original.isSymbolicLink() ||
      expensesFileHash(originalPath) !== entry.sha256 ||
      (
        expensesInodeGroupId(original) !== legacyGroupId &&
        (quarantine || original.nlink !== 1n || entry.inodeGroupId !== expensesInodeGroupId(original))
      )
    )) ||
    pendingStates.some(({ entry, original, quarantine, quarantinePath }) => (
      !quarantine?.isFile() || quarantine.isSymbolicLink() ||
      !sameFileIdentity(original, quarantine) ||
      expensesFileHash(quarantinePath) !== entry.sha256
    ))
  ) {
    throw new Error(
      'Expenses legacy multi-entry hard-link recovery has mixed state; refusing to sanitize any inode',
    )
  }

  const detached = pendingStates.map(({ entry, originalPath, quarantinePath }) => (
    detachExpensesRestoredHardLink(
      operation,
      entry,
      originalPath,
      quarantinePath,
      { deferOldInodeSanitization: true },
    )
  ))
  const oldGroupIds = new Set(detached.map((result) => result.oldInodeGroupId))
  if (oldGroupIds.size > 1 || (oldGroupIds.size === 1 && !oldGroupIds.has(legacyGroupId))) {
    throw new Error('Expenses legacy hard-link group changed identity while detaching originals')
  }
  const terminalPaths = operation.journal.terminalEntries
    .filter((record) => (
      expensesInodeGroupId({ dev: BigInt(record.dev), ino: BigInt(record.ino) }) === legacyGroupId &&
      lstatIfExistsNoFollow(path.join(operation.directory, record.name))
    ))
    .map((record) => path.join(operation.directory, record.name))
  if (!terminalPaths.length) {
    throw new Error('Expenses legacy hard-link group has no authenticated terminal aliases')
  }
  withExpensesAnchoredFileLocations(
    operation.storageDir,
    terminalPaths.map((filePath) => ({
      expectedParentIdentity: operation.directoryIdentity,
      filePath,
      label: 'Expenses detached legacy hard-link terminal entry',
    })),
    { allowTestPathFallback: operation.allowTestPathFallback },
    (locations) => {
      const inspected = locations.map((location) => ({
        location,
        file: inspectExpensesRegularFileNoFollow(
          location.path,
          'Expenses detached legacy hard-link terminal entry',
        ),
      }))
      const groupIds = new Set(inspected.map(({ file }) => expensesInodeGroupId(file.identity)))
      if (
        groupIds.size !== 1 ||
        !groupIds.has(legacyGroupId) ||
        inspected[0].file.identity.nlink !== BigInt(inspected.length)
      ) {
        throw new Error(
          'Expenses detached legacy hard-link inode retains an unexplained non-terminal link',
        )
      }
      settleExpensesTerminalNlinkTransition(operation, inspected[0].file.identity)
      sanitizeVerifiedTerminalFile({
        beforeStorageMutation: operation.beforeStorageMutation,
        expected: finalEntryExpectation(inspected[0].file),
        location: inspected[0].location,
        operation,
      })
    },
  )
  for (const { entry } of states) entry.phase = 'restored'
  for (const { entry } of states) delete entry.legacyInodeGroupId
  persistExpensesQuarantineJournal(operation)
  return true
}

function restoreExpensesJournalOperation(operation) {
  assertExpensesOperationManagedLinks(operation)
  const processedEntries = new Set()
  const groups = new Map()
  for (const entry of operation.journal.entries) {
    const groupId = entry.legacyInodeGroupId ?? entry.inodeGroupId
    const group = groups.get(groupId) ?? []
    group.push(entry)
    groups.set(groupId, group)
  }
  for (const entries of groups.values()) {
    if (entries.length < 2) continue
    if (detachExpensesLegacyHardLinkGroup(operation, entries)) {
      for (const entry of entries) processedEntries.add(entry)
      assertExpensesOperationManagedLinks(operation)
    }
  }
  for (let index = operation.journal.entries.length - 1; index >= 0; index -= 1) {
    const entry = operation.journal.entries[index]
    if (processedEntries.has(entry)) continue
    const { originalPath, quarantinePath } = journalEntryPaths(operation, entry)
    const originalIdentity = lstatIfExistsNoFollow(originalPath)
    const quarantineIdentity = lstatIfExistsNoFollow(quarantinePath)

    if (originalIdentity && quarantineIdentity) {
      if (
        !originalIdentity.isFile() || originalIdentity.isSymbolicLink() ||
        !quarantineIdentity.isFile() || quarantineIdentity.isSymbolicLink() ||
        !sameFileIdentity(originalIdentity, quarantineIdentity) ||
        expensesFileHash(originalPath) !== entry.sha256 ||
        expensesFileHash(quarantinePath) !== entry.sha256
      ) {
        throw new Error('Expenses quarantine recovery found a conflicting no-replace destination')
      }
      detachExpensesRestoredHardLink(operation, entry, originalPath, quarantinePath)
    } else if (originalIdentity) {
      if (
        !originalIdentity.isFile() || originalIdentity.isSymbolicLink() ||
        expensesFileHash(originalPath) !== entry.sha256
      ) {
        throw new Error('Expenses quarantine recovery found an invalid original file')
      }
    } else if (quarantineIdentity) {
      if (
        !quarantineIdentity.isFile() || quarantineIdentity.isSymbolicLink() ||
        expensesFileHash(quarantinePath) !== entry.sha256
      ) {
        throw new Error('Expenses quarantine recovery found an invalid quarantined file')
      }
      noReplaceLinkMove({
        beforeStorageMutation: operation.beforeStorageMutation,
        destinationPath: originalPath,
        expectedHash: entry.sha256,
        operation,
        sourcePath: quarantinePath,
      })
    } else {
      throw new Error('Expenses quarantine recovery is missing both file copies')
    }

    assertExpensesOperationManagedLinks(operation)
    entry.phase = 'restored'
    persistExpensesQuarantineJournal(operation)
  }
  operation.journal.phase = 'restored'
  persistExpensesQuarantineJournal(operation)
  removeExpensesQuarantineOperation(operation)
}

function sanitizeCommittedExpensesManagedTerminalGroups(operation) {
  const expectedGroups = new Set(operation.journal.entries.map((entry) => entry.inodeGroupId))
  const terminalNames = readdirSync(operation.directory)
    .filter((name) => name.startsWith(TERMINAL_ENTRY_PREFIX))
  if (!terminalNames.length) return
  withExpensesAnchoredFileLocations(
    operation.storageDir,
    terminalNames.map((name) => ({
      expectedParentIdentity: operation.directoryIdentity,
      filePath: path.join(operation.directory, name),
      label: 'Expenses committed terminal file',
    })),
    { allowTestPathFallback: operation.allowTestPathFallback },
    (locations) => {
      const groups = new Map()
      for (const location of locations) {
        const inspected = inspectExpensesRegularFileNoFollow(
          location.path,
          'Expenses committed terminal file',
        )
        const groupId = expensesInodeGroupId(inspected.identity)
        const group = groups.get(groupId) ?? { inspected, locations: [] }
        group.locations.push(location)
        groups.set(groupId, group)
      }
      for (const [groupId, group] of groups) {
        if (!expectedGroups.has(groupId)) continue
        if (group.inspected.identity.nlink !== BigInt(group.locations.length)) {
          throw new Error('Expenses committed terminal inode has an unexplained external hard link')
        }
        if (group.inspected.sha256 === createHash('sha256').update(TERMINAL_MARKER_PREFIX).digest('hex')) {
          continue
        }
        sanitizeVerifiedTerminalFile({
          beforeStorageMutation: operation.beforeStorageMutation,
          expected: finalEntryExpectation(group.inspected),
          location: group.locations[0],
          operation,
        })
      }
    },
  )
  assertExpensesOperationManagedLinks(operation)
}

function cleanupCommittedExpensesJournalOperation(
  operation,
  { onQuarantinePhase } = {},
) {
  assertExpensesOperationManagedLinks(operation)
  for (let index = 0; index < operation.journal.entries.length; index += 1) {
    const entry = operation.journal.entries[index]
    const { originalPath, quarantinePath } = journalEntryPaths(operation, entry)
    const originalIdentity = lstatIfExistsNoFollow(originalPath)
    const quarantineIdentity = lstatIfExistsNoFollow(quarantinePath)
    if (originalIdentity) {
      throw new Error('Expenses committed quarantine recovery found an unexpected original file')
    }
    if (quarantineIdentity) {
      if (
        !quarantineIdentity.isFile() || quarantineIdentity.isSymbolicLink() ||
        expensesFileHash(quarantinePath) !== entry.sha256
      ) {
        throw new Error('Expenses committed quarantine recovery found an invalid quarantined file')
      }
      unlinkExpensesFileAndFsync(
        operation,
        quarantinePath,
        'Expenses committed quarantine file',
        operation.beforeStorageMutation,
      )
      emitExpensesQuarantinePhase(onQuarantinePhase, 'quarantine-file-cleaned', index)
    }
    assertExpensesOperationManagedLinks(operation)
    entry.phase = 'cleaned'
    persistExpensesQuarantineJournal(operation)
  }
  sanitizeCommittedExpensesManagedTerminalGroups(operation)
  operation.journal.phase = 'complete'
  persistExpensesQuarantineJournal(operation)
  removeExpensesQuarantineOperation(operation)
}

function preserveExpensesRecoveryRequiredJournal(operation) {
  if (!operation) return
  assertExpensesOperationManagedLinks(operation)
  operation.journal.phase = 'recovery-required'
  persistExpensesQuarantineJournal(operation)
  assertExpensesOperationManagedLinks(operation)
}

function recoverPendingExpensesQuarantine({
  db,
  normalized,
  onQuarantinePhase,
  operations,
}) {
  if (operations.length > 1) {
    throw new Error('Expenses account erasure found multiple pending quarantine operations; refusing ambiguous recovery')
  }
  const operation = operations[0]
  if (!operation) return { committedSummary: null, restored: false }
  if (operation.stagedTerminalOnly) {
    captureExpensesTerminalOnlyOperation(operation)
    return { committedSummary: null, restored: false }
  }
  if (operation.orphaned) {
    removeExpensesQuarantineOperation(operation)
    return { committedSummary: null, restored: false }
  }
  if (operation.journal.targetPseudonym !== pseudonymizedAuthUserId(normalized)) {
    throw new Error('Expenses quarantine journal target identity does not match this account')
  }

  const { expected, present } = expensesJournalRowState(db, operation, normalized)
  const legacyReceiptAccountJournal = isLegacyExpensesReceiptAccountJournal(operation.journal)
  const legacyMultiConnectionJournal = (
    operation.journal.schemaVersion !== EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION
  )
  if (present === expected) {
    if (
      expensesTargetFingerprint(db, normalized, {
        includeReceiptAccounts: !legacyReceiptAccountJournal,
        includeMultiConnection: !legacyMultiConnectionJournal,
      }) !== operation.journal.targetFingerprint
    ) {
      throw new Error('Expenses quarantine recovery target rows no longer match the journal fingerprint')
    }
    removeExpensesQuarantineAtomicTemps(operation)
    restoreExpensesJournalOperation(operation)
    return { committedSummary: null, restored: true }
  }
  const targetRowsAreEmpty = legacyReceiptAccountJournal
    ? Object.values(
      Object.fromEntries(
        Object.entries(expensesTargetSnapshot(db, normalized))
          .filter(([key]) => key !== 'feishuReceiptAccounts'),
      ),
    ).every((rows) => rows.length === 0)
    : expensesTargetSnapshotIsEmpty(db, normalized)
  if (present === 0 && targetRowsAreEmpty) {
    const legacyReceiptAccountCount = legacyReceiptAccountJournal
      ? scalar(
        db,
        'select count(*) as value from expenses_feishu_receipt_accounts where auth_user_id = ?',
        [normalized],
      )
      : 0
    if (legacyReceiptAccountCount) {
      db.prepare(
        'delete from expenses_feishu_receipt_accounts where auth_user_id = ?',
      ).run(normalized)
    }
    removeExpensesQuarantineAtomicTemps(operation)
    cleanupCommittedExpensesJournalOperation(operation, { onQuarantinePhase })
    return {
      committedSummary: {
        ...operation.journal.summary,
        ...(legacyReceiptAccountJournal
          ? { feishuReceiptAccounts: legacyReceiptAccountCount }
          : {}),
      },
      restored: false,
    }
  }
  throw new Error(
    'Expenses quarantine recovery found mixed or identity-mismatched SQLite target row state; refusing file changes',
  )
}

export { unlinkExpensesFileAndFsync, removeExpensesQuarantineAtomicTemps, removeExpensesQuarantineOperation, detachExpensesRestoredHardLink, detachExpensesLegacyHardLinkGroup, restoreExpensesJournalOperation, sanitizeCommittedExpensesManagedTerminalGroups, cleanupCommittedExpensesJournalOperation, preserveExpensesRecoveryRequiredJournal, recoverPendingExpensesQuarantine }
